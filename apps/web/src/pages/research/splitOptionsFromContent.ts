/**
 * 从「题干 + 选项」混合文本中拆出选项。
 * 只在能确认连续 A→B→C（或 A→B→C→D）标记时拆；否则返回 null，调用方保持原文不动。
 * 道法/语文存在只有 A–C 三项的单选题（如第一单元/2026 卷），四选一之外也要认。
 * 注意：数据管线 question_splitter.split_options 的主流程仍只认连续 A–D 四元组、
 * 也无小问（subNo）豁免——本文件是它的超集（三项 + subNo），口径已不同；
 * 试卷基本只导入一次，管线保持不动。不处理图选项等特殊版式。
 */
export interface SplitOption {
  label: string;
  text: string;
}

export interface SplitOptionsResult {
  stem: string;
  options: SplitOption[];
}

interface OptionMark {
  start: number;
  end: number;
  label: string;
}

/** 三个标记体系分别找（同一题不会混用）：括号式 / 行内裸字母 / 独占行裸字母。 */
const MARK_PATTERNS: readonly RegExp[] = [
  /[（(]([A-Da-d])[）)]/g,
  /(?<![A-Za-z0-9])([A-D])[.．、，](?=\s*\S)/g,
  /^[ \t]*([A-D])[ \t]*[.．、，]?[ \t]*$/gm,
];

/** 第一个选项标记前若有小问号 (1)，说明 A–D 属于小问内部，不能抽成整题选项。 */
const SUB_QUESTION_RE = /(?:^|\n)[ \t]*[（(]?\s*1\s*[）)][ \t]*\S/;
/** 选项尾部残留一个没写内容的下一项标号（如 `C. 丙\nD.`）→ 视为残缺，不拆。 */
const DANGLING_OPTION_RE = /(?:^|\n)[ \t]*[A-Za-z][ \t]*[.．、，]?[ \t]*$/;

function findMarks(content: string, pattern: RegExp): OptionMark[] | null {
  const marks: OptionMark[] = [];
  for (const match of content.matchAll(pattern)) {
    const label = (match[1] ?? '').toUpperCase();
    const start = match.index;
    if (!label || start === undefined) continue;
    marks.push({ start, end: start + match[0].length, label });
  }
  // 四元组优先：题干里靠前的不完整 A,B,C（如引用选项字母）不能截胡后面完整的
  // A–D；先扫完整四元组，扫不到才退回三元组（三项单选题兜底）。
  for (let i = 0; i + 3 < marks.length; i += 1) {
    if (
      marks[i].label === 'A' &&
      marks[i + 1].label === 'B' &&
      marks[i + 2].label === 'C' &&
      marks[i + 3].label === 'D'
    ) {
      return marks.slice(i, i + 4);
    }
  }
  for (let i = 0; i + 2 < marks.length; i += 1) {
    if (marks[i].label === 'A' && marks[i + 1].label === 'B' && marks[i + 2].label === 'C') {
      return marks.slice(i, i + 3);
    }
  }
  return null;
}

function buildResult(
  content: string,
  marks: OptionMark[],
  subNo: number,
): SplitOptionsResult | null {
  const stem = content.slice(0, marks[0].start).trim();
  if (!stem) return null;
  // 小问记录（subNo>0）自己的题干就以 `(1)`/`(2)` 开头，不能拿它当「选项属于小问
  // 内部」的证据；剥掉本题自己的小问号后再做防误拆检查，其余括号照旧拦住。
  const guardStem = subNo > 0
    ? stem.replace(new RegExp(`^[ \\t]*[（(]\\s*${subNo}\\s*[）)][ \\t]*`), '')
    : stem;
  if (SUB_QUESTION_RE.test(guardStem)) return null;
  const options: SplitOption[] = marks.map((mark, i) => ({
    label: mark.label,
    text: content.slice(mark.end, i < marks.length - 1 ? marks[i + 1].start : content.length).trim(),
  }));
  if (options.some((option) => option.text === '')) return null;
  if (DANGLING_OPTION_RE.test(options[options.length - 1].text)) return null;
  return { stem, options };
}

export function splitOptionsFromContent(
  content: string,
  subNo = 0,
): SplitOptionsResult | null {
  // 完整四元组可能出现在后一套标记体系里（如题干括号式 (A)(B)(C) 引用 +
  // 选项裸字母 A–D），三元组结果只做兜底：所有 pattern 试完，四选项优先返回。
  let fallback: SplitOptionsResult | null = null;
  for (const pattern of MARK_PATTERNS) {
    const marks = findMarks(content, pattern);
    if (!marks) continue;
    const result = buildResult(content, marks, subNo);
    if (!result) continue;
    if (result.options.length === 4) return result;
    if (!fallback) fallback = result;
  }
  return fallback;
}
