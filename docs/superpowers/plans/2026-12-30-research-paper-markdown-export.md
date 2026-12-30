# 教研试卷 Markdown 导出 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 教研试卷详情页通过导出图标按钮打开弹窗，勾选题目后下载单个内嵌本地图片的 Markdown 文件。

**Architecture:** 纯前端实现。`researchPaperExport.ts` 负责拼装 Markdown、内嵌公共材料与本地图片、生成文件名并触发下载；`ResearchPaperExportDialog.tsx` 负责题目勾选与错误态；`ResearchPaperDetailPage.tsx` 只挂载图标入口与弹窗。公共材料通过 `/assets/<materialUrl>` 读取，图片通过 `fetch` + `FileReader` 转 data URL，LaTeX/HTML/SVG 原样保留。

**Tech Stack:** React 18、TypeScript、Vite、Vitest + @testing-library/react（jsdom）、浏览器 `fetch`/`Blob`/`FileReader`/`URL.createObjectURL`。

## Global Constraints

- 纯前端，不新增后端接口，不改数据库、API 文档、`docs/api/openapi.yaml`。
- 只导出题面：公共材料、题干、私有材料、原位配图、选项；不导出答案、解析、思路、题型、来源、知识点。
- 每道题固定顺序：公共材料（`materialUrl`）→ 题干（`content`）→ 私有材料（`materialText`）→ 选项；公共材料每题重复输出，不做跨题去重。
- Markdown、LaTeX、原生 HTML、内联 SVG 原样保留，不调用 `preprocessMarkdown` / 渲染成 HTML。
- 单文件 `.md`；本地相对路径与 `/uploads/...` 图片转 base64 data URL 内嵌；`data:`、`http(s)://`、`//` 保持原样；内联 `<svg>` 不变。
- 任一本地公共材料或图片加载失败则中止导出、不下载残缺文件。
- 弹窗入口在试卷详情页右上角：线性 SVG 导出图标按钮，无文字、无 emoji；下载按钮也是线性 SVG 图标按钮。
- 弹窗打开默认全选；导出中禁止关闭弹窗；失败在弹窗内显示错误原因，点「确认」关闭并停留在当前详情页，不跳转试卷列表页。
- 题目表格保持 8 列，不加勾选列；试卷列表页 `ResearchPapersPage` 不改。
- 测试遵守 `globals: false`：测试文件显式从 `vitest` 导入，多用例文件必须 `afterEach(() => cleanup())`。
- 不修改当前工作区中其它无关改动（如 `tools/data-refinery/*`）。

## File Structure

- Create: `apps/web/src/pages/research/researchPaperExport.ts` — Markdown 拼装、图片内嵌、文件名与下载。
- Create: `apps/web/src/pages/research/ResearchPaperExportDialog.tsx` — 导出弹窗（全选/单选/导出中/错误态）。
- Create: `apps/web/src/pages/research/__tests__/researchPaperExport.test.ts` — 导出核心单测。
- Create: `apps/web/src/pages/research/__tests__/ResearchPaperExportDialog.test.tsx` — 弹窗交互单测。
- Modify: `apps/web/src/pages/research/ResearchPaperDetailPage.tsx` — 右上角导出图标按钮 + 条件挂载弹窗。
- Modify: `apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx` — 入口、禁用、打开/关闭弹窗、8 列不回归测试。
- Modify: `docs/K12智学系统-产品需求文档.md` — 教研职责补导出说明。
- Modify: `docs/UX-UI设计文档.md` — 补 5.17 节导出交互。
- Modify: `docs/ai-core-changelog.md` — 追加 2026-12-30 功能记录。

---

### Task 1: 导出核心模块 `researchPaperExport.ts`

**Files:**
- Create: `apps/web/src/pages/research/researchPaperExport.ts`
- Create: `apps/web/src/pages/research/__tests__/researchPaperExport.test.ts`

**Interfaces:**
- Consumes: `resolveAsset` from `@/components/markdown`；类型 `ResearchQuestionDetail` from `@/services/api`。
- Produces:
  - `ResearchPaperExportInput`: `{ paper: { id: number; title: string }; questions: ResearchExportQuestion[]; selectedIds?: readonly number[] }`
  - `ResearchExportDeps`: `{ fetchImpl?: typeof fetch; download?: (filename: string, blob: Blob) => void }`
  - `researchExportFilename(paper: { id: number; title: string }): string`
  - `buildResearchPaperMarkdown(input: ResearchPaperExportInput, deps?: ResearchExportDeps): Promise<string>`
  - `exportResearchPaperMarkdown(input: ResearchPaperExportInput, deps?: ResearchExportDeps): Promise<{ filename: string; questionCount: number }>`

- [ ] **Step 1: 写失败测试 `researchPaperExport.test.ts`**

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildResearchPaperMarkdown,
  exportResearchPaperMarkdown,
  researchExportFilename,
} from '../researchPaperExport';
import type { ResearchQuestionDetail } from '@/services/api';

function q(over: Partial<ResearchQuestionDetail> = {}): ResearchQuestionDetail {
  return {
    id: 1,
    questionNo: 1,
    type: 'choice',
    content: '题干',
    options: null,
    answer: 'A',
    explanation: null,
    approach: null,
    source: null,
    sourceYear: null,
    materialUrl: null,
    materialText: null,
    answerVerified: true,
    isActive: true,
    knowledgePoints: [],
    modelTags: [],
    ...over,
  };
}

function textRes(body: string, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as unknown as Response;
}

function imgRes(type = 'image/png', bytes = 'x'): Response {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob([bytes], { type }),
  } as unknown as Response;
}

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

describe('buildResearchPaperMarkdown 输出结构', () => {
  it('按公共材料→题干→私有材料→选项输出，题号含 subNo，公共材料每题重复', async () => {
    const fetchMock = vi.fn(async () => textRes('共享阅读材料正文'));
    const questions = [
      q({
        id: 1, questionNo: 12, subNo: 1,
        materialUrl: 'materials/chinese/demo/content.md',
        materialText: '私有材料甲', content: '题干甲',
        options: [{ label: 'A', text: '选项甲' }],
      }),
      q({
        id: 2, questionNo: 12, subNo: 2,
        materialUrl: 'materials/chinese/demo/content.md',
        materialText: '私有材料乙', content: '题干乙',
        options: [{ label: 'A', text: '选项乙' }],
      }),
    ];

    const md = await buildResearchPaperMarkdown(
      { paper: { id: 7, title: '真题卷' }, questions },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(md).toContain(
      '# 真题卷\n\n## 第 12(1) 题\n\n共享阅读材料正文\n\n题干甲\n\n私有材料甲\n\n**A.** 选项甲\n\n## 第 12(2) 题',
    );
    expect(md.match(/共享阅读材料正文/g)).toHaveLength(2);
    expect(md.indexOf('共享阅读材料正文')).toBeLessThan(md.indexOf('题干甲'));
    expect(md.indexOf('题干甲')).toBeLessThan(md.indexOf('私有材料甲'));
    expect(md.indexOf('私有材料甲')).toBeLessThan(md.indexOf('**A.** 选项甲'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('无材料无选项时只输出标题与题干', async () => {
    const md = await buildResearchPaperMarkdown({
      paper: { id: 1, title: '小卷' },
      questions: [q({ id: 3, questionNo: 5, content: '只有题干' })],
    });
    expect(md).toBe('# 小卷\n\n## 第 5 题\n\n只有题干\n');
  });

  it('LaTeX/HTML/SVG 原样保留，不输出答案、解析、思路', async () => {
    const raw = [
      '**加粗** $x^2$',
      '<table><tr><td>单元</td></tr></table>',
      '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
    ].join('\n');
    const md = await buildResearchPaperMarkdown({
      paper: { id: 1, title: '卷' },
      questions: [q({
        content: raw,
        answer: '秘密答案',
        explanation: '秘密解析',
        approach: '秘密思路',
      })],
    });
    expect(md).toContain(raw);
    expect(md).not.toContain('秘密答案');
    expect(md).not.toContain('秘密解析');
    expect(md).not.toContain('秘密思路');
  });
});

describe('buildResearchPaperMarkdown 图片内嵌', () => {
  it('四个来源的本地图片都内嵌为 data URL，data/http 外链保持不变', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/assets/materials/chinese/demo/content.md') {
        return textRes('公共 ![材料图](materials/chinese/demo/fig_01.jpg)');
      }
      if (url === '/assets/materials/chinese/demo/fig_01.jpg') return imgRes('image/jpeg', 'm');
      if (url === '/assets/questions/math/1/stem.png') return imgRes('image/png', 's');
      if (url === '/uploads/research/private.jpg') return imgRes('image/jpeg', 'p');
      if (url === '/assets/questions/math/1/opt.png') return imgRes('image/png', 'o');
      throw new Error(`unexpected fetch: ${url}`);
    });
    const questions = [q({
      materialUrl: 'materials/chinese/demo/content.md',
      materialText: '私有 ![私图](<questions/math/1/stem.png>)',
      content: [
        '题干 ![题图](questions/math/1/stem.png)',
        '<img src="/uploads/research/private.jpg" alt="上传图">',
        '![内联](data:image/png;base64,AAAA)',
        '![外链](https://example.com/a.png)',
      ].join('\n'),
      options: [{ label: 'A', text: '选项 ![](questions/math/1/opt.png)' }],
    })];

    const md = await buildResearchPaperMarkdown(
      { paper: { id: 1, title: '卷' }, questions },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(md).toContain('![材料图](data:image/jpeg;base64,bQ==)');
    expect(md).toContain('![题图](data:image/png;base64,cw==)');
    expect(md).toContain('![](data:image/png;base64,cw==)');
    expect(md).toContain('![私图](data:image/png;base64,cw==)');
    expect(md).toContain('<img src="data:image/jpeg;base64,cA==" alt="上传图">');
    expect(md).toContain('**A.** 选项 ![](data:image/png;base64,bw==)');
    expect(md).toContain('![内联](data:image/png;base64,AAAA)');
    expect(md).toContain('![外链](https://example.com/a.png)');
    const stemCalls = fetchMock.mock.calls.filter(([u]) => String(u) === '/assets/questions/math/1/stem.png');
    expect(stemCalls).toHaveLength(1);
  });

  it('公共材料读取失败 → reject，错误信息带题号与材料地址', async () => {
    const fetchMock = vi.fn(async () => textRes('', 404));
    await expect(buildResearchPaperMarkdown(
      {
        paper: { id: 1, title: '卷' },
        questions: [q({ id: 9, questionNo: 12, materialUrl: 'materials/chinese/bad/content.md' })],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    )).rejects.toThrow('第 12 题公共材料读取失败：HTTP 404（materials/chinese/bad/content.md）');
  });

  it('本地图片读取失败 → reject，错误信息带题号与解析后地址', async () => {
    const fetchMock = vi.fn(async () => textRes('', 404));
    await expect(buildResearchPaperMarkdown(
      {
        paper: { id: 1, title: '卷' },
        questions: [q({ id: 9, questionNo: 6, content: '看图 ![图](questions/math/1/missing.png)' })],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    )).rejects.toThrow('第 6 题题干图片加载失败：/assets/questions/math/1/missing.png（HTTP 404）');
  });
});

describe('文件名与导出下载', () => {
  it('清洗非法字符、超长截断、空标题回退', () => {
    expect(researchExportFilename({ id: 7, title: '期中/卷:*?' })).toBe('期中_卷___.md');
    expect(researchExportFilename({ id: 7, title: '   ' })).toBe('试卷-7.md');
    expect(researchExportFilename({ id: 7, title: 'a'.repeat(100) })).toBe(`${'a'.repeat(80)}.md`);
  });

  it('按 selectedIds 过滤、按卷内顺序输出并调用注入的 download', async () => {
    const download = vi.fn();
    const res = await exportResearchPaperMarkdown(
      {
        paper: { id: 7, title: '期中卷' },
        questions: [
          q({ id: 1, questionNo: 1, content: '第一题' }),
          q({ id: 2, questionNo: 2, content: '第二题' }),
        ],
        selectedIds: [2],
      },
      { download },
    );

    expect(res).toEqual({ filename: '期中卷.md', questionCount: 1 });
    expect(download).toHaveBeenCalledTimes(1);
    const [name, blob] = download.mock.calls[0] as [string, Blob];
    expect(name).toBe('期中卷.md');
    expect(blob.type).toBe('text/markdown;charset=utf-8');
    const md = await buildResearchPaperMarkdown({
      paper: { id: 7, title: '期中卷' },
      questions: [q({ id: 2, questionNo: 2, content: '第二题' })],
    });
    expect(md).toContain('第二题');
    expect(md).not.toContain('第一题');
  });

  it('未注入 download 时用临时 a 标签触发下载并回收 URL', async () => {
    const create = vi.fn(() => 'blob:md');
    const revoke = vi.fn();
    URL.createObjectURL = create as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revoke as unknown as typeof URL.revokeObjectURL;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      await exportResearchPaperMarkdown({
        paper: { id: 7, title: '卷' },
        questions: [q()],
      });
      expect(create).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith('blob:md');
    } finally {
      click.mockRestore();
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npm test -- researchPaperExport`
Expected: FAIL，`Failed to resolve import "../researchPaperExport"`。

- [ ] **Step 3: 实现 `researchPaperExport.ts`**

```ts
import { resolveAsset } from '@/components/markdown';
import type { ResearchQuestionDetail } from '@/services/api';

export interface ResearchExportPaper {
  id: number;
  title: string;
}

export type ResearchExportQuestion = Pick<
  ResearchQuestionDetail,
  'id' | 'questionNo' | 'subNo' | 'content' | 'options' | 'materialUrl' | 'materialText'
>;

export interface ResearchPaperExportInput {
  paper: ResearchExportPaper;
  questions: ResearchExportQuestion[];
  selectedIds?: readonly number[];
}

export interface ResearchExportDeps {
  fetchImpl?: typeof fetch;
  download?: (filename: string, blob: Blob) => void;
}

const IMAGE_REF_RE =
  /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["']([^"']*)["'])?\s*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const HTML_SRC_RE = /(\bsrc\s*=\s*)(["'])([^"']+)\2/i;
const EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function questionLabel(q: Pick<ResearchExportQuestion, 'questionNo' | 'subNo'>): string {
  return q.subNo ? `${q.questionNo}(${q.subNo})` : String(q.questionNo);
}

function isLocalRef(ref: string): boolean {
  return !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref);
}

function mimeFromUrl(url: string): string {
  const clean = url.split(/[?#]/, 1)[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? (EXT_MIME[clean.slice(dot)] ?? '') : '';
}

function blobToDataUrl(blob: Blob, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(`data:${mime};base64,${comma >= 0 ? result.slice(comma + 1) : ''}`);
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function readMaterialDoc(
  url: string,
  label: string,
  fetchImpl: typeof fetch,
  cache: Map<string, Promise<string>>,
): Promise<string> {
  const resolved = resolveAsset(url);
  let pending = cache.get(resolved);
  if (!pending) {
    pending = (async () => {
      const res = await fetchImpl(resolved, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.trim()) throw new Error('材料内容为空');
      return text;
    })();
    cache.set(resolved, pending);
  }
  try {
    return await pending;
  } catch (err) {
    cache.delete(resolved);
    throw new Error(`第 ${label} 题公共材料读取失败：${errText(err)}（${url}）`);
  }
}

async function imageRefToDataUrl(
  ref: string,
  ctx: string,
  fetchImpl: typeof fetch,
  cache: Map<string, Promise<string>>,
): Promise<string> {
  const resolved = resolveAsset(ref);
  let pending = cache.get(resolved);
  if (!pending) {
    pending = (async () => {
      const res = await fetchImpl(resolved, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob || blob.size === 0) throw new Error('空文件');
      const mime = ((blob.type || mimeFromUrl(resolved)).split(';')[0] ?? '').trim().toLowerCase();
      if (!mime.startsWith('image/')) throw new Error(`不是图片（${mime || 'unknown'}）`);
      return blobToDataUrl(blob, mime);
    })();
    cache.set(resolved, pending);
  }
  try {
    return await pending;
  } catch (err) {
    cache.delete(resolved);
    throw new Error(`${ctx}图片加载失败：${resolved}（${errText(err)}）`);
  }
}

async function embedImages(
  text: string,
  ctx: string,
  fetchImpl: typeof fetch,
  cache: Map<string, Promise<string>>,
): Promise<string> {
  if (!text || !/!\[|<img\b/i.test(text)) return text;
  let out = '';
  let lastIndex = 0;
  for (const match of text.matchAll(IMAGE_REF_RE)) {
    const start = match.index ?? 0;
    const full = match[0];
    out += text.slice(lastIndex, start);
    const alt = match[1];
    const ref = (match[2] || match[3] || match[5] || '').trim();
    if (!ref || !isLocalRef(ref)) {
      out += full;
      lastIndex = start + full.length;
      continue;
    }
    const dataUrl = await imageRefToDataUrl(ref, ctx, fetchImpl, cache);
    if (alt !== undefined && (match[2] || match[3])) {
      const title = match[4] ? ` "${match[4]}"` : '';
      out += `![${alt}](${dataUrl}${title})`;
    } else {
      out += full.replace(
        HTML_SRC_RE,
        (_m, prefix: string, quote: string) => `${prefix}${quote}${dataUrl}${quote}`,
      );
    }
    lastIndex = start + full.length;
  }
  out += text.slice(lastIndex);
  return out;
}

async function buildQuestionBlock(
  q: ResearchExportQuestion,
  fetchImpl: typeof fetch,
  docCache: Map<string, Promise<string>>,
  imageCache: Map<string, Promise<string>>,
): Promise<string> {
  const label = questionLabel(q);
  const blocks: string[] = [`## 第 ${label} 题`];
  const materialUrl = q.materialUrl?.trim();
  if (materialUrl) {
    const doc = await readMaterialDoc(materialUrl, label, fetchImpl, docCache);
    blocks.push(await embedImages(doc, `第 ${label} 题公共材料`, fetchImpl, imageCache));
  }
  if (q.content.trim()) {
    blocks.push(await embedImages(q.content, `第 ${label} 题题干`, fetchImpl, imageCache));
  }
  const privateMaterial = q.materialText?.trim() ? q.materialText : '';
  if (privateMaterial) {
    blocks.push(await embedImages(privateMaterial, `第 ${label} 题私有材料`, fetchImpl, imageCache));
  }
  for (const option of q.options ?? []) {
    const text = await embedImages(option.text, `第 ${label} 题选项 ${option.label}`, fetchImpl, imageCache);
    blocks.push(`**${option.label}.** ${text}`);
  }
  return blocks.join('\n\n');
}

export function researchExportFilename(paper: ResearchExportPaper): string {
  const cleaned = (paper.title ?? '')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .trim()
    .replace(/\.+$/g, '')
    .slice(0, 80)
    .trim()
    .replace(/\.+$/g, '');
  return `${cleaned || `试卷-${paper.id}`}.md`;
}

export async function buildResearchPaperMarkdown(
  input: ResearchPaperExportInput,
  deps: ResearchExportDeps = {},
): Promise<string> {
  const selected = input.selectedIds ? new Set(input.selectedIds) : null;
  const questions = selected
    ? input.questions.filter((q) => selected.has(q.id))
    : input.questions;
  if (questions.length === 0) throw new Error('未选择可导出的题目');

  const fetchImpl = deps.fetchImpl ?? fetch;
  const docCache = new Map<string, Promise<string>>();
  const imageCache = new Map<string, Promise<string>>();
  const blocks: string[] = [`# ${input.paper.title}`];
  for (const q of questions) {
    blocks.push(await buildQuestionBlock(q, fetchImpl, docCache, imageCache));
  }
  return `${blocks.join('\n\n')}\n`;
}

function defaultDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function exportResearchPaperMarkdown(
  input: ResearchPaperExportInput,
  deps: ResearchExportDeps = {},
): Promise<{ filename: string; questionCount: number }> {
  const selected = input.selectedIds ? new Set(input.selectedIds) : null;
  const questionCount = selected
    ? input.questions.filter((q) => selected.has(q.id)).length
    : input.questions.length;
  const markdown = await buildResearchPaperMarkdown(input, deps);
  const filename = researchExportFilename(input.paper);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  if (deps.download) deps.download(filename, blob);
  else defaultDownload(filename, blob);
  return { filename, questionCount };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npm test -- researchPaperExport`
Expected: PASS（全部 9 个用例通过）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/research/researchPaperExport.ts apps/web/src/pages/research/__tests__/researchPaperExport.test.ts
git commit -m "feat(web): add research paper markdown export builder"
```

---

### Task 2: 导出弹窗 `ResearchPaperExportDialog.tsx`

**Files:**
- Create: `apps/web/src/pages/research/ResearchPaperExportDialog.tsx`
- Create: `apps/web/src/pages/research/__tests__/ResearchPaperExportDialog.test.tsx`

**Interfaces:**
- Consumes: `exportResearchPaperMarkdown`、`ResearchExportPaper` from `./researchPaperExport`；`Modal` from `@/components/base`；`ResearchQuestionDetail` from `@/services/api`。
- Produces: `default function ResearchPaperExportDialog({ paper, questions, onClose }: ResearchPaperExportDialogProps)`。
- Props: `{ paper: { id: number; title: string }; questions: ResearchQuestionDetail[]; onClose: () => void }`。

- [ ] **Step 1: 写失败测试 `ResearchPaperExportDialog.test.tsx`**

```tsx
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ResearchPaperExportDialog from '../ResearchPaperExportDialog';
import { exportResearchPaperMarkdown } from '../researchPaperExport';
import type { ResearchQuestionDetail } from '@/services/api';

vi.mock('../researchPaperExport', () => ({
  exportResearchPaperMarkdown: vi.fn(),
}));

const exportMock = vi.mocked(exportResearchPaperMarkdown);

function q(over: Partial<ResearchQuestionDetail> = {}): ResearchQuestionDetail {
  return {
    id: 11,
    questionNo: 1,
    type: 'choice',
    content: '第一道题的题干内容',
    options: null,
    answer: 'A',
    explanation: null,
    approach: null,
    source: null,
    sourceYear: null,
    materialUrl: null,
    materialText: null,
    answerVerified: true,
    isActive: true,
    knowledgePoints: [],
    modelTags: [],
    ...over,
  };
}

const QUESTIONS = [
  q({ id: 11, questionNo: 1, content: '第一题' }),
  q({ id: 12, questionNo: 2, subNo: 1, content: '第二题' }),
  q({ id: 13, questionNo: 3, content: '第三题' }),
  q({ id: 14, questionNo: 4, content: '第四题' }),
];
const PAPER = { id: 7, title: '真题卷' };

function renderDialog(questions = QUESTIONS, onClose = vi.fn()) {
  render(<ResearchPaperExportDialog paper={PAPER} questions={questions} onClose={onClose} />);
  return { onClose };
}

beforeEach(() => {
  exportMock.mockReset().mockResolvedValue({ filename: '真题卷.md', questionCount: 4 });
});

afterEach(() => {
  cleanup();
});

describe('ResearchPaperExportDialog 选题', () => {
  it('打开默认全选，下载为图标按钮', () => {
    renderDialog();
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 4 / 共 4 题');
    expect((screen.getByTestId('export-select-all') as HTMLInputElement).checked).toBe(true);
    for (const question of QUESTIONS) {
      expect((screen.getByTestId(`export-question-${question.id}`) as HTMLInputElement).checked).toBe(true);
    }
    const download = screen.getByRole('button', { name: '下载' });
    expect(download.querySelector('svg')).not.toBeNull();
    expect(download).toHaveTextContent('');
    expect(screen.getByText('2(1)')).toBeInTheDocument();
  });

  it('部分勾选显示半选态；全不选时下载禁用；全选可切换', () => {
    renderDialog();
    fireEvent.click(screen.getByTestId('export-question-11'));
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 3 / 共 4 题');
    const all = screen.getByTestId('export-select-all') as HTMLInputElement;
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(true);

    fireEvent.click(all);
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 4 / 共 4 题');
    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);

    fireEvent.click(all);
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 0 / 共 4 题');
    expect(screen.getByTestId('export-download')).toBeDisabled();
  });

  it('部分勾选按卷内顺序传入 selectedIds（不按点击先后）', async () => {
    renderDialog();
    fireEvent.click(screen.getByTestId('export-question-12'));
    fireEvent.click(screen.getByTestId('export-question-14'));
    fireEvent.click(screen.getByTestId('export-question-11'));
    fireEvent.click(screen.getByTestId('export-question-13'));
    // 当前全不选；重新勾选顺序 13 → 11，Set 插入顺序为 13,11
    fireEvent.click(screen.getByTestId('export-question-13'));
    fireEvent.click(screen.getByTestId('export-question-11'));
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 2 / 共 4 题');

    fireEvent.click(screen.getByRole('button', { name: '下载' }));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    expect(exportMock).toHaveBeenCalledWith({
      paper: PAPER,
      questions: QUESTIONS,
      selectedIds: [11, 13],
    });
  });
});

describe('ResearchPaperExportDialog 导出状态', () => {
  it('导出中禁用下载与取消，点 X 不关闭；成功后关闭', async () => {
    let resolveExport!: () => void;
    exportMock.mockReturnValueOnce(new Promise<{ filename: string; questionCount: number }>((resolve) => {
      resolveExport = () => resolve({ filename: '真题卷.md', questionCount: 4 });
    }));
    const { onClose } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '下载' }));
    await waitFor(() => expect(screen.getByTestId('export-progress')).toBeInTheDocument());
    expect(screen.getByTestId('export-download')).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { resolveExport(); });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('失败时在弹窗内显示错误原因且不关闭，点确认后关闭', async () => {
    exportMock.mockRejectedValueOnce(new Error('第 2 题题干图片加载失败：/assets/a.png（HTTP 404）'));
    const { onClose } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '下载' }));
    const alert = await screen.findByTestId('export-error');
    expect(alert).toHaveTextContent('第 2 题题干图片加载失败：/assets/a.png（HTTP 404）');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '下载' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('export-error-confirm'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('非导出中取消关闭', () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npm test -- ResearchPaperExportDialog`
Expected: FAIL，`Failed to resolve import "../ResearchPaperExportDialog"`。

- [ ] **Step 3: 实现 `ResearchPaperExportDialog.tsx`**

```tsx
import { useEffect, useRef, useState } from 'react';
import { Modal } from '@/components/base';
import type { ResearchQuestionDetail } from '@/services/api';
import { exportResearchPaperMarkdown, type ResearchExportPaper } from './researchPaperExport';

export interface ResearchPaperExportDialogProps {
  paper: ResearchExportPaper;
  questions: ResearchQuestionDetail[];
  onClose: () => void;
}

function summarizeStem(content: string, maxLength = 80): string {
  const compact = content.replace(/\s+/g, ' ').trim();
  return compact.length > maxLength ? `${compact.slice(0, maxLength)}…` : compact;
}

function questionLabel(q: Pick<ResearchQuestionDetail, 'questionNo' | 'subNo'>): string {
  return q.subNo ? `${q.questionNo}(${q.subNo})` : String(q.questionNo);
}

export default function ResearchPaperExportDialog({
  paper,
  questions,
  onClose,
}: ResearchPaperExportDialogProps) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(
    () => new Set(questions.map((q) => q.id)),
  );
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const exportingRef = useRef(false);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const allSelected = questions.length > 0 && selectedIds.size === questions.length;
  const someSelected = selectedIds.size > 0 && !allSelected;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const requestClose = () => {
    if (exportingRef.current) return;
    onClose();
  };

  const toggleAll = () => {
    if (exportingRef.current) return;
    setSelectedIds(allSelected ? new Set() : new Set(questions.map((q) => q.id)));
  };

  const toggleOne = (id: number) => {
    if (exportingRef.current) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDownload = async () => {
    if (exportingRef.current || selectedIds.size === 0) return;
    exportingRef.current = true;
    setExporting(true);
    setError('');
    const orderedIds = questions.filter((q) => selectedIds.has(q.id)).map((q) => q.id);
    let ok = false;
    try {
      await exportResearchPaperMarkdown({ paper, questions, selectedIds: orderedIds });
      ok = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败');
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
    if (ok) onClose();
  };

  return (
    <Modal open onClose={requestClose} title="导出 Markdown" size="lg">
      <div data-testid="export-dialog" className="space-y-4">
        <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-gray-200">
          <label
            className="flex items-center gap-2 border-b border-gray-200 px-3 py-2 text-sm font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            <input
              ref={selectAllRef}
              type="checkbox"
              data-testid="export-select-all"
              checked={allSelected}
              disabled={exporting}
              onChange={toggleAll}
            />
            全选
          </label>
          {questions.map((q) => (
            <label
              key={q.id}
              className="flex items-start gap-2 border-b border-gray-100 px-3 py-2 text-sm last:border-b-0"
              style={{ color: 'var(--text-primary)' }}
            >
              <input
                type="checkbox"
                data-testid={`export-question-${q.id}`}
                checked={selectedIds.has(q.id)}
                disabled={exporting}
                onChange={() => toggleOne(q.id)}
                className="mt-1"
              />
              <span className="w-14 shrink-0 font-medium" style={{ color: 'var(--text-secondary)' }}>
                {questionLabel(q)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {summarizeStem(q.content)}
              </span>
            </label>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            data-testid="export-error"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 whitespace-pre-wrap"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <span data-testid="export-selected-count" className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            已选 {selectedIds.size} / 共 {questions.length} 题
          </span>

          {error ? (
            <button
              type="button"
              data-testid="export-error-confirm"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-[var(--brand-500)] text-white hover:opacity-90"
            >
              确认
            </button>
          ) : (
            <div className="flex items-center gap-2">
              {exporting && (
                <span data-testid="export-progress" className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  导出中…
                </span>
              )}
              <button
                type="button"
                onClick={requestClose}
                disabled={exporting}
                className="px-4 py-2 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="export-download"
                title="下载"
                aria-label="下载"
                disabled={selectedIds.size === 0 || exporting}
                onClick={() => void handleDownload()}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--brand-500)] text-white hover:opacity-90 disabled:opacity-40"
              >
                {exporting ? (
                  <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="2" opacity="0.3" />
                    <path d="M12 4a8 8 0 0 1 8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true"
                  >
                    <path d="M12 3v12" />
                    <path d="M7 11l5 5 5-5" />
                    <path d="M4 20h16" />
                  </svg>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npm test -- ResearchPaperExportDialog`
Expected: PASS（6 个用例通过）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/research/ResearchPaperExportDialog.tsx apps/web/src/pages/research/__tests__/ResearchPaperExportDialog.test.tsx
git commit -m "feat(web): add research paper export dialog"
```

---

### Task 3: 详情页导出图标入口接线

**Files:**
- Modify: `apps/web/src/pages/research/ResearchPaperDetailPage.tsx`
- Modify: `apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx`

**Interfaces:**
- Consumes: `ResearchPaperExportDialog` 默认导出，props `{ paper: { id: number; title: string }; questions: ResearchQuestionDetail[]; onClose: () => void }`。
- Produces: 详情页 `data-testid="paper-export"` 图标按钮（`aria-label="导出 Markdown"`），无题目时 disabled，点击后条件挂载弹窗。

- [ ] **Step 1: 在详情页测试中写失败用例**

在 `ResearchPaperDetailPage.test.tsx` 的 `vi.mock('@/pages/research/ResearchQuestionReferenceDialog', ...)` 之后追加弹窗替身：

```tsx
vi.mock('@/pages/research/ResearchPaperExportDialog', () => ({
  default: ({
    paper,
    questions,
    onClose,
  }: {
    paper: { id: number; title: string };
    questions: ResearchQuestionDetail[];
    onClose: () => void;
  }) => (
    <div role="dialog" data-testid="export-dialog-stub">
      <span data-testid="export-dialog-paper">{`${paper.id}:${paper.title}`}</span>
      <span data-testid="export-dialog-count">{questions.length}</span>
      <button onClick={onClose}>关闭导出对话框</button>
    </div>
  ),
}));
```

在文件末尾追加：

```tsx
describe('ResearchPaperDetailPage Markdown 导出入口', () => {
  it('右上角是带 SVG 的导出图标按钮，点击打开导出弹窗并可关闭', async () => {
    renderDetail();
    const button = await screen.findByTestId('paper-export');
    expect(button).toHaveAttribute('aria-label', '导出 Markdown');
    expect(button).toHaveAttribute('title', '导出 Markdown');
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.textContent).toBe('');

    fireEvent.click(button);
    const dialog = await screen.findByTestId('export-dialog-stub');
    expect(within(dialog).getByTestId('export-dialog-paper')).toHaveTextContent('7:真题卷 A');
    expect(within(dialog).getByTestId('export-dialog-count')).toHaveTextContent('1');

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭导出对话框' }));
    await waitFor(() => expect(screen.queryByTestId('export-dialog-stub')).not.toBeInTheDocument());
  });

  it('试卷无题目时导出按钮禁用', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [] }));
    renderDetail();
    await screen.findByTestId('detail-empty');
    expect(screen.getByTestId('paper-export')).toBeDisabled();
  });

  it('表格仍保持 8 列，不因导出增加勾选列', async () => {
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(8);
    expect(within(table).queryByTestId('export-select-all')).not.toBeInTheDocument();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npm test -- ResearchPaperDetailPage`
Expected: FAIL，`Unable to find an element by: [data-testid="paper-export"]`。

- [ ] **Step 3: 实现详情页接线**

在 `ResearchPaperDetailPage.tsx` 顶部导入：

```tsx
import ResearchPaperExportDialog from './ResearchPaperExportDialog';
```

组件内新增状态（放在 `editingTitle` 等状态附近）：

```tsx
const [exportOpen, setExportOpen] = useState(false);
```

把顶部操作区：

```tsx
{data && (
  <div className="ml-auto flex items-center gap-2">
    {renderEntryButtons('top')}
  </div>
)}
```

替换为：

```tsx
{data && (
  <div className="ml-auto flex items-center gap-2">
    <button
      type="button"
      data-testid="paper-export"
      aria-label="导出 Markdown"
      title="导出 Markdown"
      disabled={data.questions.length === 0}
      onClick={() => setExportOpen(true)}
      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
      style={{ color: 'var(--text-secondary)' }}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
        aria-hidden="true"
      >
        <path d="M14 4h6v6" />
        <path d="M20 4l-9 9" />
        <path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />
      </svg>
    </button>
    {renderEntryButtons('top')}
  </div>
)}
```

在文件末尾（`ConfirmDialog` 之后、根 `</div>` 之前）条件挂载弹窗：

```tsx
{exportOpen && data && (
  <ResearchPaperExportDialog
    paper={{ id: data.paper.id, title: data.paper.title }}
    questions={data.questions}
    onClose={() => setExportOpen(false)}
  />
)}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npm test -- ResearchPaperDetailPage`
Expected: PASS（原有全部用例 + 新增 3 条通过）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/research/ResearchPaperDetailPage.tsx apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx
git commit -m "feat(web): add export icon entry to research paper detail"
```

---

### Task 4: 文档同步与全量验证

**Files:**
- Modify: `docs/K12智学系统-产品需求文档.md`
- Modify: `docs/UX-UI设计文档.md`
- Modify: `docs/ai-core-changelog.md`

**Interfaces:**
- Consumes: Task 1–3 的已实现导出入口、弹窗与下载行为。
- Produces: 产品/UX/变更日志文档与新功能一致。

- [ ] **Step 1: 更新 PRD 教研职责**

在 `docs/K12智学系统-产品需求文档.md` 的「查看试卷内容」条目之后插入：

```markdown
- **导出试卷 Markdown（2026-12-30）**：试卷详情页右上角导出图标按钮打开「导出 Markdown」弹窗，按卷内顺序勾选题目（打开默认全选），点下载图标按钮导出单个 `.md`；只导题面（公共材料 → 题干 → 私有材料 → 原位配图 → 选项，公共材料每题重复），不导答案/解析/思路；本地配图内嵌 base64，LaTeX/HTML/SVG 原样保留，外链保持原地址；失败在弹窗内显示原因，点「确认」关闭并停留详情页。
```

- [ ] **Step 2: 更新 UX 文档**

在 `docs/UX-UI设计文档.md` 的 `## 6. 交互规范` 之前插入：

```markdown
### 5.17 教研试卷 Markdown 导出（2026-12-30）

- **入口**：教研试卷详情页右上角操作区（新增 / 引用旁）放线性 SVG 导出图标按钮（无文字），`title`/`aria-label` 为「导出 Markdown」；无题目时禁用。题目表格保持 8 列不变。
- **导出弹窗**：复用基础 `Modal`，标题「导出 Markdown」；题目按卷内顺序展示，每行复选框 + 题号 + 80 字题干摘要；顶部「全选」支持半选态，打开默认全选；底部显示「已选 N / 共 M 题」、文字「取消」与线性 SVG 下载图标按钮（`aria-label="下载"`）。
- **状态**：导出中下载按钮禁用并切换为旋转 spinner，旁侧显示「导出中…」，取消禁用且遮罩 / X 不可关闭；成功后关闭弹窗并停留详情页。
- **错误态**：失败不关闭弹窗，弹窗内显示错误原因（含题号/资源），底部切换为单个「确认」按钮；点击确认关闭弹窗，停留当前详情页，不跳转试卷列表页。
```

- [ ] **Step 3: 更新变更日志**

在 `docs/ai-core-changelog.md` 末尾追加：

```markdown
---

## 2026-12-30 · 教研试卷导出 Markdown

**需求**：教研员在试卷详情页可把全卷或勾选题目导出为单个 `.md` 文件，离线可读，保留题面里的 Markdown / LaTeX / HTML / SVG。

**改动**：

- 前端新增 `researchPaperExport.ts`：按公共材料（`materialUrl`）→ 题干 → 私有材料（`materialText`）→ 选项拼装 Markdown，公共材料每题重复；本地相对路径与 `/uploads/...` 位图经 `fetch` 转 base64 data URL 内嵌，`data:` / 外链原样保留，内联 SVG 不动；未调用渲染管线，LaTeX/HTML/SVG 原样输出；只导题面，不含答案/解析/思路；任一本地材料或图片读取失败即中止，不生成残缺文件。
- 前端新增 `ResearchPaperExportDialog.tsx`：打开默认全选、半选态、已选计数、下载图标按钮、导出中禁止关闭；失败在弹窗内显示原因，确认后关闭并停留详情页。
- 试卷详情页右上角新增导出图标按钮（无题目禁用），题目表格保持 8 列；试卷列表页不改。
- 同步更新 PRD 教研职责与 UX 文档 §5.17。

**验证**：`apps/web` 下 `npm test`、`npm run lint`、`npm run build` 全部通过。
```

- [ ] **Step 4: 全量验证**

Run:

```bash
cd apps/web && npm test && npm run lint && npm run build
```

Expected: 全部测试通过、lint 0 error、`tsc -b && vite build` 成功。

- [ ] **Step 5: 提交**

```bash
git add docs/K12智学系统-产品需求文档.md docs/UX-UI设计文档.md docs/ai-core-changelog.md
git commit -m "docs: document research paper markdown export"
```
