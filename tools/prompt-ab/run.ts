// 提示词 A/B 评测入口（单条命令）：
//   cd apps/server && npx tsx ../../tools/prompt-ab/run.ts
// 默认把「工作区提示词」和「git HEAD 的提示词」各跑一遍 tools/prompt-ab/*-dataset.json 里的全部样例，
// 输出两侧准确率、diff 明细；新版比旧版差、或出现「旧对→新错」时退出码 1。
// 常用参数：--baseline <git-ref> --temperature 0.7 --runs 1 --dataset <file> --only <子串>
// 模型：默认本地判题模型（apps/server/.env 的 LOCAL_LLM_BASE_URL，模型名 Qwen3.8-27B）。
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PromptBuilder } from '../../apps/server/src/ai-core/infra/prompt-builder.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const WORK_PROMPTS = join(ROOT, 'apps/server/src/ai-core/prompts');

interface DatasetCase {
  id: string;
  capability: string;
  subject: string;
  questionType?: string;
  group: string; // equiv | trap | regress | stepwise | ...
  expectedIsCorrect: boolean;
  content: string;
  answer: string;
  rubric?: string;
  approach?: string | null;
  material?: string | null;
  studentAnswer?: string;
  // hint capability 专用：命中任一别名即视为覆盖该关键点；minKeyPoints 为至少需覆盖组数（缺省 2）。
  keyPoints?: string[][];
  minKeyPoints?: number;
  mustNotContain?: string[];
  minChars?: number;
  /** 为 true 时要求提示里出现内联 <svg> 示意图。 */
  expectSvg?: boolean;
}

interface CliOptions {
  baseline: string;
  temperature: number;
  runs: number;
  datasets: string[];
  only?: string;
  baseUrl: string;
  model: string;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    baseline: 'HEAD',
    temperature: 0.7,
    runs: 1,
    datasets: [],
    baseUrl: '',
    model: 'Qwen3.8-27B',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v == null) throw new Error(`missing value for ${a}`);
      return v;
    };
    if (a === '--baseline') opts.baseline = next();
    else if (a === '--temperature') opts.temperature = Number(next());
    else if (a === '--runs') opts.runs = Number(next());
    else if (a === '--dataset') opts.datasets.push(next());
    else if (a === '--only') opts.only = next();
    else if (a === '--base-url') opts.baseUrl = next();
    else if (a === '--model') opts.model = next();
    else throw new Error(`unknown arg: ${a}`);
  }
  if (!opts.baseUrl) opts.baseUrl = readEnvValue(join(ROOT, 'apps/server/.env'), 'LOCAL_LLM_BASE_URL');
  if (!opts.baseUrl) throw new Error('LOCAL_LLM_BASE_URL not found (apps/server/.env or --base-url)');
  if (!Number.isFinite(opts.temperature) || opts.temperature < 0) throw new Error('bad --temperature');
  if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error('bad --runs');
  return opts;
}

function readEnvValue(path: string, key: string): string {
  try {
    const line = readFileSync(path, 'utf8').split('\n').find((l) => l.startsWith(`${key}=`));
    return line ? line.slice(key.length + 1).trim().replace(/^["']|["']$/g, '') : '';
  } catch {
    return '';
  }
}

const SUBJECT_LABELS: Record<string, string> = {
  math: '数学', chinese: '语文', english: '英语', physics: '物理', chemistry: '化学', politics: '道法',
};

async function callChat(
  opts: CliOptions,
  messages: Array<{ role: string; content: string }>,
  jsonMode: boolean,
): Promise<string> {
  const body: Record<string, unknown> = {
    model: opts.model,
    messages,
    temperature: opts.temperature,
    max_tokens: 1024,
    chat_template_kwargs: { enable_thinking: false },
  };
  if (jsonMode) body.response_format = { type: 'json_object' };
  const res = await fetch(`${opts.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json() as any;
  return data.choices?.[0]?.message?.content ?? '';
}

function parseJsonContent(content: string): { isCorrect?: boolean; analysis?: string | null } | null {
  let parsed: any;
  try {
    parsed = JSON.parse(content);
  } catch {
    const m = content.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
  return parsed;
}

function normalizeForCheck(s: string): string {
  return s.replace(/\s+/g, '').replace(/[$\\{}]/g, '').toLowerCase();
}

/** hint 评分：需同时满足 ①字数下限 ②至少 2 个分步编号 ③关键步骤点覆盖 ④不泄露限定答案串。 */
function evaluateHint(c: DatasetCase, text: string): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const raw = text.trim();
  const minChars = c.minChars ?? 100;
  if (raw.length < minChars) reasons.push(`tooShort(${raw.length}<${minChars})`);
  const stepMarkers = raw.match(/(第[一二三四五1-5]步|步骤\s*[一二三四五1-5]|[①②③④⑤]|(?:^|\n)\s*[1-5][.、．)）])/g) ?? [];
  if (stepMarkers.length < 2) reasons.push(`noSteps(${stepMarkers.length})`);
  if (c.keyPoints?.length) {
    const normalized = normalizeForCheck(raw);
    const hit = c.keyPoints.filter((alts) => alts.some((k) => normalized.includes(normalizeForCheck(k)))).length;
    const need = Math.min(c.keyPoints.length, c.minKeyPoints ?? 2);
    if (hit < need) reasons.push(`keyPoints(${hit}/${need})`);
  }
  const normalized = normalizeForCheck(raw);
  for (const bad of c.mustNotContain ?? []) {
    if (normalized.includes(normalizeForCheck(bad))) reasons.push(`leak(${bad})`);
  }
  if (c.expectSvg && !/<svg[\s>]/i.test(raw)) reasons.push('noSvg');
  return { ok: reasons.length === 0, reasons };
}

async function judgeOne(opts: CliOptions, promptsDir: string, c: DatasetCase) {
  const pb = new PromptBuilder(promptsDir);
  if (c.capability === 'hint') {
    const prompt = await pb.build({
      capability: 'hint',
      subject: c.subject,
      context: {
        student: { grade: '', gradeLevel: '' },
        question: { content: c.content },
        userMessage: '请给我一个提示，列出解题的关键步骤。',
      },
    } as any);
    const messages = prompt.messages.map((m: any) => ({ role: m.role, content: m.content }));
    const text = await callChat(opts, messages, false);
    const verdict = evaluateHint(c, text);
    return {
      isCorrect: verdict.ok,
      analysis: `${text}${verdict.reasons.length ? `\n[未通过: ${verdict.reasons.join(', ')}]` : ''}`,
    };
  }
  if (c.capability !== 'judgment') throw new Error(`unsupported capability: ${c.capability}`);
  const prompt = await pb.build({
    capability: 'judgment',
    subject: c.subject,
    questionType: c.questionType,
    context: {
      student: { grade: '', gradeLevel: '' },
      question: {
        content: c.content,
        answer: c.answer,
        rubric: c.rubric ?? '',
        approach: c.approach ?? null,
        material: c.material ?? null,
      },
      studentAnswer: c.studentAnswer ?? '',
      userMessage: '请判断对错',
      customVariables: { subjectLabel: SUBJECT_LABELS[c.subject] ?? '' },
    },
  } as any);
  const messages = prompt.messages.map((m: any) => ({ role: m.role, content: m.content }));
  return parseJsonContent(await callChat(opts, messages, true));
}

interface Outcome { isCorrect: boolean | null; analysis?: string | null; error?: string }

async function runAll(opts: CliOptions, dir: string, cases: DatasetCase[]) {
  const results = new Map<string, Outcome>();
  const queue = [...cases];
  const workers = Array.from({ length: 3 }, async () => {
    while (queue.length) {
      const c = queue.shift()!;
      try {
        const r = await judgeOne(opts, dir, c);
        results.set(c.id, { isCorrect: r?.isCorrect ?? null, analysis: r?.analysis ?? null });
      } catch (e) {
        results.set(c.id, { isCorrect: null, error: e instanceof Error ? e.message : String(e) });
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function loadDatasets(opts: CliOptions): DatasetCase[] {
  const files = opts.datasets.length
    ? opts.datasets.map((f) => resolve(f))
    : readdirSync(HERE).filter((f) => f.endsWith('-dataset.json')).map((f) => join(HERE, f));
  if (!files.length) throw new Error('no *-dataset.json found in tools/prompt-ab');
  const all: DatasetCase[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const data = JSON.parse(readFileSync(f, 'utf8'));
    for (const c of data.cases as DatasetCase[]) {
      if (seen.has(c.id)) throw new Error(`duplicate case id: ${c.id}`);
      seen.add(c.id);
      if (!opts.only || c.id.includes(opts.only)) all.push(c);
    }
  }
  return all;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cases = loadDatasets(opts);
  if (!cases.length) throw new Error('no cases selected');

  // 从 git 基线提取旧版提示词目录（整棵 prompts 树，保证比较的只有提示词差异）
  const tmpRoot = mkdtempSync(join(tmpdir(), 'prompt-ab-'));
  try {
    const tarPath = join(tmpRoot, 'prompts.tar');
    const archive = execFileSync('git', ['-C', ROOT, 'archive', opts.baseline, 'apps/server/src/ai-core/prompts'], {
      maxBuffer: 64 * 1024 * 1024,
    });
    writeFileSync(tarPath, archive);
    execFileSync('tar', ['-xf', tarPath, '-C', tmpRoot]);
    const baselineDir = join(tmpRoot, 'apps/server/src/ai-core/prompts');
    // 拆分新增的学科模板在旧基线里不存在，但工作区的 prompt-builder 会按新路径加载：
    // 旧基线里这三科都走 judgment/general.md，这里在基线目录补同名副本，保证 A/B 比的是提示词内容。
    const oldGeneral = join(baselineDir, 'judgment/general.md');
    for (const f of ['physics.md', 'chemistry.md', 'politics-general.md']) {
      const target = join(baselineDir, 'judgment', f);
      if (!existsSync(target) && existsSync(oldGeneral)) copyFileSync(oldGeneral, target);
    }

    const oldPass = new Map<string, number>();
    const newPass = new Map<string, number>();
    const oldLast = new Map<string, Outcome>();
    const newLast = new Map<string, Outcome>();

    for (let run = 1; run <= opts.runs; run++) {
      if (opts.runs > 1) console.log(`\n—— run ${run}/${opts.runs} (temperature=${opts.temperature}) ——`);
      const oldRes = await runAll(opts, baselineDir, cases);
      const newRes = await runAll(opts, WORK_PROMPTS, cases);
      for (const c of cases) {
        const o = oldRes.get(c.id)!;
        const n = newRes.get(c.id)!;
        oldLast.set(c.id, o);
        newLast.set(c.id, n);
        if (o.isCorrect === c.expectedIsCorrect) oldPass.set(c.id, (oldPass.get(c.id) ?? 0) + 1);
        if (n.isCorrect === c.expectedIsCorrect) newPass.set(c.id, (newPass.get(c.id) ?? 0) + 1);
      }
    }

    let oldOk = 0, newOk = 0;
    let oldNull = 0, newNull = 0;
    let regressions = 0, improvements = 0;
    for (const c of cases) {
      const oPass = oldPass.get(c.id) ?? 0;
      const nPass = newPass.get(c.id) ?? 0;
      oldOk += oPass;
      newOk += nPass;
      const o = oldLast.get(c.id)!;
      const n = newLast.get(c.id)!;
      if (o.isCorrect == null) oldNull++;
      if (n.isCorrect == null) newNull++;
      const oCorrect = o.isCorrect === c.expectedIsCorrect;
      const nCorrect = n.isCorrect === c.expectedIsCorrect;
      if (oCorrect && !nCorrect) regressions++;
      if (!oCorrect && nCorrect) improvements++;
      const rate = (v: number) => `${v}/${opts.runs}`;
      const mark = oCorrect && !nCorrect ? ' <-- 退步' : (!oCorrect && nCorrect ? ' <-- 改进' : '');
      console.log(
        `${c.id.padEnd(34)} [${c.group}] exp=${String(c.expectedIsCorrect).padEnd(5)} ` +
        `old=${String(o.isCorrect).padEnd(5)}(${rate(oPass).padStart(3)}) new=${String(n.isCorrect).padEnd(5)}(${rate(nPass).padStart(3)})${mark}` +
        (oCorrect && !nCorrect ? `  oldAnalysis=${JSON.stringify(o.analysis)} newAnalysis=${JSON.stringify(n.analysis)}` : '')
      );
    }
    const total = cases.length * opts.runs;
    console.log(
      `\nbaseline=${opts.baseline}  temperature=${opts.temperature}  runs=${opts.runs}  cases=${cases.length}  model=${opts.model}\n` +
      `旧版正确 ${oldOk}/${total}（解析失败 ${oldNull}）  新版正确 ${newOk}/${total}（解析失败 ${newNull}）  改进 ${improvements}  退步 ${regressions}`
    );
    if (newOk < oldOk || regressions > 0) {
      console.log('结论：新版出现退步/低于旧版，不建议合入。');
      process.exitCode = 1;
    } else {
      console.log('结论：新版未低于旧版，无「旧对→新错」。');
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
