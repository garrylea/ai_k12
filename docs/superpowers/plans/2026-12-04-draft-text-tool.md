# 草稿白板文本工具 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在草稿白板中加入可写 Markdown + LaTeX + HTML + SVG 的文本元素，支持原位输入、渲染、双击编辑、选中移动/删除、复制粘贴、撤销重做与判题快照。

**Architecture:** 文本以 `DraftText { id, x, y, source }` 存入草稿 store 与历史快照；渲染用 DOM 覆盖层（贴图之上、canvas 之下）复用 `markdown.tsx` 的管线；命中/移动/选中仍由 canvas 统一处理；输入用原位浮层 textarea；快照用 canvas 纯文本近似。

**Tech Stack:** React 18 + TypeScript + Vitest + Testing Library；react-markdown / remark-math / remark-gfm / rehype-raw / rehype-katex（均已安装，不新增依赖）。

## Global Constraints

- 不新增 npm 依赖；不新增服务端接口/数据库字段。
- UI 不使用 emoji；图标必须是线性 SVG；颜色只用 `apps/web/style.md` §2 的 token（`var(--brand-500)` 等）。
- 文本层 `pointer-events: none`；所有命中/拖动仍由 canvas 处理。
- 写时复制：任何修改 `DraftText` 的操作必须产生新数组 + 新对象，已进历史的文本对象只读。
- `Ctrl/Cmd+R` 不绑定；撤销只绑 `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` / `Ctrl+Y`。
- 输入法组合中的 `Enter` 不得提交（`isComposing` / `keyCode === 229`）。
- 草稿文本视为不可信 HTML，必须经 `rehypeSanitizeDraftText` 清洗。
- 每个任务结束跑对应测试并单独提交；最终跑 Web 全量测试、`npm run build`、`npm run lint`。
- 交付给用户的验证/修复命令最终只能留一条（本计划内部步骤可多条）。

---

### Task 1: 数据模型、store、历史与纯函数

**Files:**
- Modify: `apps/web/src/components/business/draft-store.ts`
- Modify: `apps/web/src/components/business/draft-history.ts`
- Create: `apps/web/src/components/business/draft-text.ts`
- Test: `apps/web/src/components/business/draft-store.test.ts`（新建）
- Test: `apps/web/src/components/business/draft-text.test.ts`（新建）

**Interfaces:**
- Consumes: 无。
- Produces:
  - `DraftText { id: string; x: number; y: number; source: string }`
  - `getDraftTexts(key: string): DraftText[]`
  - `setDraftTexts(key: string, texts: DraftText[]): void`
  - `DraftState { strokes: Stroke[]; images: DraftImage[]; texts: DraftText[] }`
  - `DEFAULT_TEXT_WIDTH = 280`、`DEFAULT_TEXT_HEIGHT = 40`
  - `newDraftTextId(): string`
  - `sourceToPlainText(source: string): string`
  - `copyPlainTextToClipboard(text: string): Promise<void>`

- [ ] **Step 1: 写失败测试（store + history）**

新建 `apps/web/src/components/business/draft-store.test.ts`：

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearDraft, getDraftTexts, setDraftTexts, type DraftText,
} from './draft-store';
import {
  initHistory, pushState, undo, redo, getHistory, clearHistory,
} from './draft-history';

const text = (id: string): DraftText => ({ id, x: 10, y: 20, source: `**${id}**` });

describe('draft-store：文本缓存', () => {
  beforeEach(() => clearDraft('q1'));

  it('按题保存并读取文本', () => {
    setDraftTexts('q1', [text('t1')]);
    expect(getDraftTexts('q1')).toEqual([text('t1')]);
    expect(getDraftTexts('q2')).toEqual([]);
  });

  it('clearDraft 同时清文本与历史', () => {
    setDraftTexts('q1', [text('t1')]);
    initHistory('q1', { strokes: [], images: [], texts: [text('t1')] });
    clearDraft('q1');
    expect(getDraftTexts('q1')).toEqual([]);
    expect(getHistory('q1')).toBeUndefined();
  });
});

describe('draft-history：文本随快照撤销/重做', () => {
  beforeEach(() => clearHistory('q1'));

  it('pushState 把文本算进内容变化', () => {
    initHistory('q1', { strokes: [], images: [], texts: [] });
    expect(pushState('q1', { strokes: [], images: [], texts: [text('t1')] })).toBe(true);
    expect(undo('q1')?.texts).toEqual([]);
    expect(redo('q1')?.texts).toEqual([text('t1')]);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/draft-store.test.ts`
Expected: FAIL —— `getDraftTexts` 未导出 / `DraftState` 缺 `texts`。

- [ ] **Step 3: 实现 store 与历史**

`draft-store.ts` 在 `DraftImage` 之后追加：

```ts
/** 草稿文本：source 存用户原始输入（Markdown/LaTeX/HTML/SVG），渲染时再走 markdown 管线。
 *  不存宽高：宽度由 CSS 约束（max-width: 280px），高度自适应，命中/快照时读已挂载 DOM 的尺寸。 */
export interface DraftText {
  id: string;
  x: number;
  y: number;
  source: string;
}

const textStore = new Map<string, DraftText[]>();

export function getDraftTexts(key: string): DraftText[] {
  return textStore.get(key) ?? [];
}

export function setDraftTexts(key: string, texts: DraftText[]): void {
  textStore.set(key, texts);
}
```

`clearDraft` 内补一行 `textStore.delete(key);`（放在 `imageStore.delete(key);` 旁）。

`draft-history.ts`：

```ts
import type { Stroke, DraftImage, DraftText } from './draft-store';

export interface DraftState {
  strokes: Stroke[];
  images: DraftImage[];
  texts: DraftText[];
}
```

`pushState` 的去重条件改为：

```ts
if (
  sameArray(current.strokes, state.strokes)
  && sameArray(current.images, state.images)
  && sameArray(current.texts, state.texts)
) return false;
```

- [ ] **Step 4: 写失败测试（纯函数）**

新建 `apps/web/src/components/business/draft-text.test.ts`：

```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { sourceToPlainText, newDraftTextId, copyPlainTextToClipboard } from './draft-text';

describe('sourceToPlainText', () => {
  it('去掉 HTML 标签、块级闭合转换行、解码实体', () => {
    const out = sourceToPlainText('<p>第一行</p><p>a &amp; b</p><svg><text>图</text></svg>');
    expect(out).toContain('第一行');
    expect(out).toContain('a & b');
    expect(out).toContain('图');
    expect(out).not.toContain('<p>');
  });

  it('保留 Markdown/LaTeX 源码，不执行脚本', () => {
    const out = sourceToPlainText('**粗体** $x^2$ <script>bad()</script>');
    expect(out).toContain('**粗体**');
    expect(out).toContain('$x^2$');
    expect(out).not.toContain('bad()');
  });
});

describe('newDraftTextId / copyPlainTextToClipboard', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('生成非空且不重复的 id', () => {
    const a = newDraftTextId();
    const b = newDraftTextId();
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it('clipboard 不可用时不抛错', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    await expect(copyPlainTextToClipboard('x')).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 5: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/draft-text.test.ts`
Expected: FAIL —— 模块不存在。

- [ ] **Step 6: 实现 `draft-text.ts`**

```ts
/** 草稿文本纯函数：id、默认尺寸、源码转纯文本、写系统剪贴板。
 *  不依赖 React/DOM 渲染管线，方便在测试与快照导出里复用。 */

export const DEFAULT_TEXT_WIDTH = 280;
export const DEFAULT_TEXT_HEIGHT = 40;

/** 与图片 id 同款降级：crypto.randomUUID 仅安全上下文可用，局域网 HTTP 下退回随机串 */
export function newDraftTextId(): string {
  const c: Crypto | undefined = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  return `txt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 源码 → 可见纯文本（判题快照用）：
 *  先在块级标签闭合处补换行，再用 DOMParser 去掉标签、解码实体；DOMParser 不执行脚本。
 *  Markdown 标记与 LaTeX 源码保留（AI 能读懂 $...$），HTML 标签不进入快照。 */
export function sourceToPlainText(source: string): string {
  const withBreaks = source
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|pre|table|section|article)\s*>/gi, '\n');
  let text: string;
  if (typeof DOMParser === 'undefined') {
    text = withBreaks.replace(/<[^>]*>/g, '');
  } else {
    const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
    // textContent 会包含 script/style 的源码；先在解析后的文档里删掉危险节点。
    doc.querySelectorAll('script,style,iframe,object,embed,noscript,template').forEach((el) => el.remove());
    text = doc.body.textContent ?? '';
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/** 复制纯文本到系统剪贴板：优先 Clipboard API；不可用（HTTP 局域网/权限拒绝）时用
 *  textarea + execCommand 兜底；整体失败只 warn，不影响内部剪贴板。 */
export async function copyPlainTextToClipboard(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // 落到下面的兜底
  }
  const ta = document.createElement('textarea');
  try {
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
  } catch (err) {
    console.warn('[draft] 复制文本失败', err);
  } finally {
    // 无论 execCommand 是否可用都要移除，否则残留 textarea 会干扰后续查询/焦点
    ta.remove();
  }
}
```

- [ ] **Step 7: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/components/business/draft-store.test.ts src/components/business/draft-text.test.ts`
Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add apps/web/src/components/business/draft-store.ts apps/web/src/components/business/draft-history.ts apps/web/src/components/business/draft-text.ts apps/web/src/components/business/draft-store.test.ts apps/web/src/components/business/draft-text.test.ts
git commit -m "feat(draft): 文本元素数据模型与 store/历史"
```

---

### Task 2: 危险 HTML 清洗与草稿渲染管线

**Files:**
- Create: `apps/web/src/components/business/draft-text-sanitize.ts`
- Modify: `apps/web/src/components/markdown.tsx`
- Test: `apps/web/src/components/business/draft-text-sanitize.test.ts`（新建）

**Interfaces:**
- Consumes: 无。
- Produces:
  - `rehypeSanitizeDraftText(): (tree: HastNode) => void`
  - `draftMarkdownRehypePlugins: NonNullable<Options['rehypePlugins']>`（`markdown.tsx` 导出）

- [ ] **Step 1: 写失败测试**

新建 `apps/web/src/components/business/draft-text-sanitize.test.ts`：

```ts
import { describe, it, expect } from 'vitest';
import { rehypeSanitizeDraftText } from './draft-text-sanitize';

type Node = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
  value?: string;
};

const el = (tagName: string, properties: Record<string, unknown> = {}, children: Node[] = []): Node =>
  ({ type: 'element', tagName, properties, children });
const text = (value: string): Node => ({ type: 'text', value });

function run(tree: Node): Node {
  rehypeSanitizeDraftText()(tree);
  return tree;
}

describe('rehypeSanitizeDraftText', () => {
  it('删除 script/iframe/style 与所有 on* 属性', () => {
    const tree = run({
      type: 'root',
      children: [
        el('script', {}, [text('bad()')]),
        el('iframe', { src: 'https://x' }),
        el('style', {}, [text('body{display:none}')]),
        el('img', { src: 'https://x/a.png', onError: 'bad()', style: 'position:fixed' }),
      ],
    });
    expect(tree.children).toHaveLength(1);
    const img = tree.children![0];
    expect(img.tagName).toBe('img');
    expect(img.properties).not.toHaveProperty('onError');
    expect(img.properties).not.toHaveProperty('style');
  });

  it('去掉 javascript: 链接，保留普通链接与 data:image', () => {
    const tree = run({
      type: 'root',
      children: [
        el('a', { href: 'javascript:alert(1)' }, [text('x')]),
        el('a', { href: 'https://example.com' }, [text('ok')]),
        el('img', { src: 'data:image/png;base64,AAA' }),
        el('img', { src: 'data:text/html,<script>bad()</script>' }),
      ],
    });
    expect(tree.children![0].properties).not.toHaveProperty('href');
    expect(tree.children![1].properties?.href).toBe('https://example.com');
    expect(tree.children![2].properties?.src).toBe('data:image/png;base64,AAA');
    expect(tree.children![3].properties).not.toHaveProperty('src');
  });

  it('保留普通 HTML 与 SVG 几何元素', () => {
    const tree = run({
      type: 'root',
      children: [
        el('table', {}, [el('tr', {}, [el('td', {}, [text('1')])])]),
        el('svg', { viewBox: '0 0 10 10' }, [el('circle', { cx: '5', cy: '5', r: '4' })]),
      ],
    });
    expect(tree.children).toHaveLength(2);
    expect(tree.children![1].children![0].tagName).toBe('circle');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/draft-text-sanitize.test.ts`
Expected: FAIL —— 模块不存在。

- [ ] **Step 3: 实现清洗插件**

新建 `draft-text-sanitize.ts`：

```ts
/** 草稿文本的 rehype 清洗：输入可能来自系统剪贴板，按不可信 HTML 处理。
 *  在 rehype-raw 之后、KaTeX 之前运行；只用于草稿文本，不改变题面/解析的渲染管线。 */

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  value?: string;
}

/** 整棵删除的元素：可执行、可嵌入外部文档、可收集表单、可覆盖页面 */
const DROP_TAGS = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed',
  'link', 'meta', 'base', 'form', 'input', 'button', 'select', 'textarea',
  'template', 'noscript', 'video', 'audio', 'source', 'track',
]);

/** 直接删除的属性（style 不解析 CSS，避免 position:fixed/z-index 逃出画板） */
const DROP_ATTRS = new Set(['style', 'srcdoc', 'formaction', 'action', 'method', 'id']);

const URL_ATTRS = new Set(['href', 'src', 'xlinkHref', 'xlink:href']);

function isUnsafeUrl(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const s = v.replace(/[\u0000-\u0020]/g, '').toLowerCase();
  return s.startsWith('javascript:') || s.startsWith('vbscript:') || s.startsWith('data:text/html');
}

function cleanProperties(props: Record<string, unknown>): void {
  for (const key of Object.keys(props)) {
    const lower = key.toLowerCase();
    if (lower.startsWith('on') || DROP_ATTRS.has(key) || DROP_ATTRS.has(lower)) {
      delete props[key];
      continue;
    }
    if (URL_ATTRS.has(key) && isUnsafeUrl(props[key])) delete props[key];
  }
}

function walk(node: HastNode): void {
  if (node.properties) cleanProperties(node.properties);
  if (!node.children) return;
  node.children = node.children.filter((child) => {
    if (child.type === 'element' && child.tagName && DROP_TAGS.has(child.tagName.toLowerCase())) {
      return false;
    }
    walk(child);
    return true;
  });
}

export function rehypeSanitizeDraftText() {
  return (tree: HastNode): void => walk(tree);
}
```

- [ ] **Step 4: 接入 `markdown.tsx`**

在文件顶部 import 区加：

```ts
import { rehypeSanitizeDraftText } from './business/draft-text-sanitize';
```

在 `markdownRehypePlugins` 之后追加：

```ts
/** 草稿文本专用 rehype 管线：raw → 清洗 → 公式 → KaTeX → SVG 属性名。
 *  与题面管线的唯一差别是 rehypeRaw 后多一步 sanitize（草稿输入不可信）。 */
export const draftMarkdownRehypePlugins: NonNullable<Options['rehypePlugins']> = [
  rehypeRaw,
  rehypeSanitizeDraftText,
  rehypeMathInHtml,
  [rehypeKatex, { output: 'html' }],
  rehypeSvgAttrNames,
];
```

若 `tsc` 对 `rehypeSanitizeDraftText` 的 `HastNode` 参数与 `PluggableList` 不兼容（与现有 `rehypeMathInHtml` 同结构，通常不会），把该项写成 `rehypeSanitizeDraftText as typeof rehypeMathInHtml` 即可，不要放宽成 `any`。

- [ ] **Step 5: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/components/business/draft-text-sanitize.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/web/src/components/business/draft-text-sanitize.ts apps/web/src/components/business/draft-text-sanitize.test.ts apps/web/src/components/markdown.tsx
git commit -m "feat(draft): 文本 HTML 清洗与专用渲染管线"
```

---

### Task 3: 文本层与输入框组件

**Files:**
- Create: `apps/web/src/components/business/DraftTextLayer.tsx`
- Create: `apps/web/src/components/business/DraftTextEditor.tsx`
- Test: `apps/web/src/components/business/DraftTextLayer.test.tsx`（新建）
- Test: `apps/web/src/components/business/DraftTextEditor.test.tsx`（新建）

**Interfaces:**
- Consumes: `DraftText`、`draftMarkdownRehypePlugins`、`markdownRemarkPluginsWithBreaks`、`preprocessMarkdown`、`markdownComponents`、`MarkdownImg`、`DEFAULT_TEXT_WIDTH`。
- Produces:
  - `DraftTextLayer({ texts, hiddenId, onEl })`
    - `texts: DraftText[]`
    - `hiddenId: string | null`
    - `onEl: (id: string, el: HTMLDivElement | null) => void`
  - `DraftTextEditor({ initial, x, y, width, onCommit, onCancel })`
    - `initial: string`、`x/y/width: number`
    - `onCommit: (value: string) => void`
    - `onCancel: () => void`

- [ ] **Step 1: 写失败测试（文本层）**

新建 `apps/web/src/components/business/DraftTextLayer.test.tsx`：

```tsx
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { DraftTextLayer } from './DraftTextLayer';

afterEach(() => cleanup());

describe('DraftTextLayer', () => {
  it('渲染 Markdown / LaTeX / HTML / SVG', () => {
    const { container } = render(
      <DraftTextLayer
        texts={[{
          id: 't1', x: 10, y: 20,
          source: '**粗体** $x^2$ <b>HTML</b> <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
        }]}
        hiddenId={null}
        onEl={() => {}}
      />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('粗体');
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container.querySelector('b')?.textContent).toBe('HTML');
    expect(container.querySelector('svg circle')).not.toBeNull();
  });

  it('script/onerror/javascript 链接不进入 DOM', () => {
    const { container } = render(
      <DraftTextLayer
        texts={[{
          id: 't1', x: 0, y: 0,
          source: '<script>bad()</script><img src="x" onerror="bad()"><a href="javascript:bad()">x</a>',
        }]}
        hiddenId={null}
        onEl={() => {}}
      />,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('onerror')).toBeNull();
    expect(container.querySelector('a')?.getAttribute('href')).toBeNull();
  });

  it('hiddenId 对应的文本隐藏但保留布局', () => {
    const { container } = render(
      <DraftTextLayer
        texts={[{ id: 't1', x: 0, y: 0, source: '原文' }]}
        hiddenId="t1"
        onEl={() => {}}
      />,
    );
    const item = container.querySelector('[data-draft-text-id="t1"]') as HTMLElement;
    expect(item.style.visibility).toBe('hidden');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/DraftTextLayer.test.tsx`
Expected: FAIL —— 模块不存在。

- [ ] **Step 3: 实现 `DraftTextLayer.tsx`**

```tsx
import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  MarkdownImg, markdownComponents, markdownRemarkPluginsWithBreaks,
  draftMarkdownRehypePlugins, preprocessMarkdown,
} from '../markdown';
import type { DraftText } from './draft-store';
import { DEFAULT_TEXT_WIDTH } from './draft-text';

const draftTextComponents = {
  ...markdownComponents,
  img: ({ node: _node, ...rest }: { node?: unknown; src?: string; alt?: string }) => (
    <MarkdownImg {...rest} zoomable={false} />
  ),
};

/** 只依赖 source：拖动文本时父级频繁重渲染，memo 让 Markdown/KaTeX 不跟着重解析 */
const TextBody = memo(function TextBody({ source }: { source: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={markdownRemarkPluginsWithBreaks}
      rehypePlugins={draftMarkdownRehypePlugins}
      components={draftTextComponents}
    >
      {preprocessMarkdown(source)}
    </ReactMarkdown>
  );
});

export function DraftTextLayer({
  texts, hiddenId, onEl,
}: {
  texts: DraftText[];
  hiddenId: string | null;
  onEl: (id: string, el: HTMLDivElement | null) => void;
}) {
  return (
    <div className="absolute inset-0" style={{ pointerEvents: 'none' }}>
      {texts.map((t) => (
        <div
          key={t.id}
          data-draft-text-id={t.id}
          ref={(el) => onEl(t.id, el)}
          className="absolute md-prose"
          style={{
            left: t.x,
            top: t.y,
            width: 'max-content',
            maxWidth: DEFAULT_TEXT_WIDTH,
            color: 'var(--text-primary)',
            fontSize: 14,
            lineHeight: 1.6,
            wordBreak: 'break-word',
            pointerEvents: 'none',
            userSelect: 'none',
            visibility: hiddenId === t.id ? 'hidden' : undefined,
          }}
        >
          <TextBody source={t.source} />
        </div>
      ))}
    </div>
  );
}
```

- [ ] **Step 4: 写失败测试（输入框）**

新建 `apps/web/src/components/business/DraftTextEditor.test.tsx`：

```tsx
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { DraftTextEditor } from './DraftTextEditor';

afterEach(() => cleanup());

function setup(initial = '') {
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  const { container } = render(
    <DraftTextEditor initial={initial} x={10} y={20} width={280} onCommit={onCommit} onCancel={onCancel} />,
  );
  const ta = container.querySelector('textarea')!;
  return { ta, onCommit, onCancel };
}

describe('DraftTextEditor', () => {
  it('Enter 提交当前值，Shift+Enter 不提交', () => {
    const { ta, onCommit } = setup();
    fireEvent.change(ta, { target: { value: '第一行\n第二行' } });
    fireEvent.keyDown(ta, { key: 'Enter', shiftKey: true });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('第一行\n第二行');
  });

  it('输入法组合中的 Enter 不提交', () => {
    const { ta, onCommit } = setup();
    fireEvent.keyDown(ta, { key: 'Enter', keyCode: 229, isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('Esc 取消；点击确认按钮提交', () => {
    const { ta, onCommit, onCancel } = setup('原值');
    fireEvent.keyDown(ta, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.change(ta, { target: { value: '新值' } });
    fireEvent.click(document.querySelector('button[title="确认文本"]')!);
    expect(onCommit).toHaveBeenCalledWith('新值');
  });
});
```

- [ ] **Step 5: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/DraftTextEditor.test.tsx`
Expected: FAIL —— 模块不存在。

- [ ] **Step 6: 实现 `DraftTextEditor.tsx`**

```tsx
import { useEffect, useRef, useState } from 'react';

/** 原位文本输入框：Enter 确认、Shift+Enter 换行、Esc 取消；确认/取消按钮供 iPad 无键盘时使用。
 *  遮罩点击等同确认（空内容由父级按取消处理），避免点画布时误落笔。 */
export function DraftTextEditor({
  initial, x, y, width, onCommit, onCancel,
}: {
  initial: string;
  x: number;
  y: number;
  width: number;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(240, el.scrollHeight)}px`;
  }, [value]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      onCommit(value);
    }
  };

  return (
    <>
      <div
        className="absolute inset-0 z-20"
        onPointerDown={(e) => { e.preventDefault(); onCommit(value); }}
      />
      <div
        className="absolute z-30 rounded-xl border border-[var(--brand-500)] bg-[var(--learn-card-bg)] p-2 shadow-lg"
        style={{ left: x, top: y, width }}
      >
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          rows={3}
          placeholder="输入 Markdown / LaTeX / HTML / SVG"
          className="w-full resize-none rounded-lg border border-[var(--bg-subtle)] bg-[var(--bg-base)] px-2 py-1.5 text-sm leading-relaxed text-[var(--text-primary)] outline-none"
          style={{ fontFamily: 'var(--font-mono)', maxHeight: 240 }}
        />
        <div className="mt-1 flex items-center gap-2">
          <span className="flex-1 text-xs text-[var(--text-tertiary)]">Enter 确认 · Shift+Enter 换行</span>
          <button
            type="button"
            onClick={onCancel}
            title="取消文本"
            className="h-7 rounded-lg border border-[var(--bg-subtle)] px-2 text-xs text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onCommit(value)}
            title="确认文本"
            className="h-7 rounded-lg border border-[var(--brand-500)] bg-[var(--brand-100)] px-2 text-xs text-[var(--brand-500)]"
          >
            确认
          </button>
        </div>
      </div>
    </>
  );
}
```

- [ ] **Step 7: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/components/business/DraftTextLayer.test.tsx src/components/business/DraftTextEditor.test.tsx`
Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add apps/web/src/components/business/DraftTextLayer.tsx apps/web/src/components/business/DraftTextEditor.tsx apps/web/src/components/business/DraftTextLayer.test.tsx apps/web/src/components/business/DraftTextEditor.test.tsx
git commit -m "feat(draft): 文本渲染层与输入框"
```

---

### Task 4: 接入白板（工具、创建/编辑、选中/移动/删除/清空/历史）

**Files:**
- Modify: `apps/web/src/components/business/DraftWhiteboard.tsx`
- Test: `apps/web/src/components/business/DraftWhiteboard.text.test.tsx`（新建）

**Interfaces:**
- Consumes: Task 1/2/3 的全部导出；现有 `getDraftImages` / `setDraftImages` / `pushState` / `applyHistoryState` 模式。
- Produces: 白板内的文本状态与手势；不导出新 API。

- [ ] **Step 1: 写失败测试（创建/编辑/选中/删除/清空/撤销）**

新建 `apps/web/src/components/business/DraftWhiteboard.text.test.tsx`：

```tsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { DraftWhiteboard } from './DraftWhiteboard';
import { clearDraft, getDraftTexts, setDraftTexts } from './draft-store';

beforeEach(() => {
  clearDraft('q1');
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({
      clearRect() {}, setTransform() {}, beginPath() {}, arc() {}, fill() {},
      moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {},
      save() {}, restore() {}, fillRect() {}, fillText() {}, strokeRect() {},
      scale() {}, drawImage() {}, setLineDash() {},
      measureText: (s: string) => ({ width: s.length * 8 }),
    }),
  });
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => {}, configurable: true });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
    class { observe() {} disconnect() {} };
});

afterEach(() => { vi.restoreAllMocks(); cleanup(); });

function setup() {
  const { container } = render(<DraftWhiteboard questionId="q1" />);
  return { container, canvas: container.querySelector('canvas')! };
}

function pickTool(container: Element, titlePrefix: string) {
  fireEvent.click(container.querySelector(`button[title^="${titlePrefix}"]`)!);
}

function tapText(canvas: Element, x = 110, y = 110, pointerId = 2) {
  fireEvent.pointerDown(canvas, { pointerId, pointerType: 'mouse', button: 0, clientX: x, clientY: y });
  fireEvent.pointerUp(canvas, { pointerId, pointerType: 'mouse', clientX: x, clientY: y });
}

describe('草稿白板：文本工具', () => {
  it('点画布 → 输入 Markdown + Enter → 落库并渲染', () => {
    const { container, canvas } = setup();
    pickTool(container, '文本');
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 80, clientY: 60 });
    const ta = container.querySelector('textarea')!;
    fireEvent.change(ta, { target: { value: '**粗体** $x^2$' } });
    fireEvent.keyDown(ta, { key: 'Enter' });

    const texts = getDraftTexts('q1');
    expect(texts).toHaveLength(1);
    expect(texts[0].source).toContain('**粗体**');
    expect(container.querySelector('strong')?.textContent).toBe('粗体');
    expect(container.querySelector('.katex')).not.toBeNull();
  });

  it('空白内容 Enter 不创建；Esc 取消不创建', () => {
    const { container, canvas } = setup();
    pickTool(container, '文本');
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 80, clientY: 60 });
    fireEvent.keyDown(container.querySelector('textarea')!, { key: 'Enter' });
    expect(getDraftTexts('q1')).toHaveLength(0);

    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 80, clientY: 60 });
    fireEvent.keyDown(container.querySelector('textarea')!, { key: 'Escape' });
    expect(getDraftTexts('q1')).toHaveLength(0);
  });

  it('选中工具 350ms 内双击文本进入编辑；修改后 Enter 原地替换', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    tapText(canvas);
    tapText(canvas);

    const ta = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.value).toBe('原文');
    fireEvent.change(ta, { target: { value: '**新文**' } });
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(getDraftTexts('q1')).toHaveLength(1);
    expect(getDraftTexts('q1')[0].source).toBe('**新文**');
  });

  it('选中文本 Delete 删除；Ctrl+Z 撤销恢复', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    tapText(canvas);
    fireEvent.keyDown(document, { key: 'Delete' });
    expect(getDraftTexts('q1')).toHaveLength(0);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftTexts('q1')).toHaveLength(1);
  });

  it('拖动文本改变坐标，抬手后一步撤销回到原位', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'mouse', button: 0, clientX: 110, clientY: 110 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 150, clientY: 140 });
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'mouse', clientX: 150, clientY: 140 });
    expect(getDraftTexts('q1')[0].x).toBe(140);
    expect(getDraftTexts('q1')[0].y).toBe(130);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftTexts('q1')[0].x).toBe(100);
    expect(getDraftTexts('q1')[0].y).toBe(100);
  });

  it('清空按钮清空文本，撤销恢复', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container } = setup();
    fireEvent.click(container.querySelector('button[title="清空草稿"]')!);
    expect(getDraftTexts('q1')).toHaveLength(0);
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftTexts('q1')).toHaveLength(1);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/DraftWhiteboard.text.test.tsx`
Expected: FAIL —— 没有「文本」工具、`getDraftTexts` 未接入。

- [ ] **Step 3: 导入与工具类型**

`DraftWhiteboard.tsx` 顶部：

```ts
import {
  getDraft, setDraft, getDraftImages, setDraftImages, getDraftTexts, setDraftTexts,
  type Stroke, type DraftImage, type DraftPoint, type DraftText,
} from './draft-store';
import { DraftTextLayer } from './DraftTextLayer';
import { DraftTextEditor } from './DraftTextEditor';
import {
  DEFAULT_TEXT_HEIGHT, DEFAULT_TEXT_WIDTH, newDraftTextId,
} from './draft-text';
```

`Tool` 改为：

```ts
type Tool = 'pen' | 'dot' | 'eraser' | 'select' | 'compass' | 'line' | 'rect' | 'ellipse' | 'triangle' | 'text';
```

`cursorForTool` 增加：

```ts
if (t === 'text') return 'text';
```

新增图标（放在 `PenIcon` 附近）：

```tsx
/** 文本工具：线性 T */
const TextIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 5h14" />
    <path d="M12 5v14" />
    <path d="M9 19h6" />
  </svg>
);
```

- [ ] **Step 4: 状态与 ref**

在 `selectedImageIds` 附近加：

```ts
const [selectedTextIds, setSelectedTextIds] = useState<ReadonlySet<string>>(EMPTY_SET);
const selectedTextIdsRef = useRef<Set<string>>(new Set());
const [texts, setTexts] = useState<DraftText[]>([]);
const textsRef = useRef<DraftText[]>([]);
const textElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
const textTapRef = useRef<{ id: string; at: number } | null>(null);
const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
const [editing, setEditing] = useState<EditingText | null>(null);
const editingRef = useRef<EditingText | null>(null);
```

在组件外定义：

```ts
interface EditingText {
  id: string | null;
  x: number;
  y: number;
  source: string;
  width: number;
}
```

`pushHistory`：

```ts
const pushHistory = useCallback(() => {
  if (pushState(questionId, {
    strokes: strokesRef.current,
    images: imagesRef.current,
    texts: textsRef.current,
  })) {
    bumpHistory((v) => v + 1);
  }
}, [questionId]);
```

- [ ] **Step 5: `setSelection` / `updateTexts` / 尺寸读取**

把现有 `setSelection` 改为三参：

```ts
const setSelection = useCallback((
  strokes: Set<Stroke>,
  imageIds: Set<string>,
  textIds: Set<string> = new Set(),
) => {
  selectedStrokesRef.current = strokes;
  selectedImageIdsRef.current = imageIds;
  selectedTextIdsRef.current = textIds;
  setSelectedImageIds(imageIds);
  setSelectedTextIds(textIds);
  redraw();
}, [redraw]);
```

在 `updateImages` 之后加：

```ts
const updateTexts = useCallback((updater: (prev: DraftText[]) => DraftText[]) => {
  const next = updater(textsRef.current);
  textsRef.current = next;
  setTexts(next);
  if (persist) setDraftTexts(questionId, next);
  const sel = selectedTextIdsRef.current;
  if (sel.size) {
    const alive = new Set(next.filter((t) => sel.has(t.id)).map((t) => t.id));
    if (alive.size !== sel.size) {
      selectedTextIdsRef.current = alive;
      setSelectedTextIds(alive);
      redraw();
    }
  }
}, [persist, questionId, redraw]);
```

`textBounds` 放在 **`redraw` 之前**（`textElsRef` 声明之后）：`redraw` 的 useCallback 空依赖会捕获它，它只读 ref、不读 state，可以安全复用：

```ts
const textBounds = (t: DraftText) => {
  const el = textElsRef.current.get(t.id);
  return {
    x: t.x,
    y: t.y,
    // jsdom/首帧 offsetWidth 为 0，用 || 退回常量（?? 不会命中 0）
    w: el?.offsetWidth || DEFAULT_TEXT_WIDTH,
    h: el?.offsetHeight || DEFAULT_TEXT_HEIGHT,
  };
};
```

`registerTextEl`：

```ts
const registerTextEl = useCallback((id: string, el: HTMLDivElement | null) => {
  if (el) textElsRef.current.set(id, el);
  else textElsRef.current.delete(id);
}, []);
```

- [ ] **Step 6: 编辑器开关与提交**

在 `handleClear` 前加：

```ts
const closeEditing = useCallback(() => {
  editingRef.current = null;
  setEditing(null);
}, []);

const openNewText = useCallback((x: number, y: number) => {
  const canvas = canvasRef.current;
  const boardW = canvas?.clientWidth ?? DEFAULT_TEXT_WIDTH + 16;
  const width = Math.min(DEFAULT_TEXT_WIDTH, Math.max(120, boardW - 16));
  const next: EditingText = {
    id: null,
    x: Math.min(Math.max(0, x), Math.max(0, boardW - width)),
    y: Math.max(0, y),
    source: '',
    width,
  };
  editingRef.current = next;
  setEditing(next);
}, []);

const openExistingText = useCallback((id: string) => {
  const text = textsRef.current.find((t) => t.id === id);
  if (!text) return;
  const canvas = canvasRef.current;
  const boardW = canvas?.clientWidth ?? DEFAULT_TEXT_WIDTH + 16;
  const el = textElsRef.current.get(id);
  const width = Math.min(DEFAULT_TEXT_WIDTH, Math.max(120, el?.offsetWidth || DEFAULT_TEXT_WIDTH, boardW - text.x - 8));
  const next: EditingText = { id, x: text.x, y: text.y, source: text.source, width };
  editingRef.current = next;
  setEditing(next);
}, []);

const commitEditing = useCallback((value?: string) => {
  const current = editingRef.current;
  if (!current) return;
  const source = value ?? current.source;
  closeEditing();
  if (!source.trim()) {
    if (current.id) {
      updateTexts((prev) => prev.filter((t) => t.id !== current.id));
      pushHistory();
    }
    return;
  }
  if (current.id) {
    const old = textsRef.current.find((t) => t.id === current.id);
    if (!old || old.source === source) return;
    updateTexts((prev) => prev.map((t) => (t.id === current.id ? { ...t, source } : t)));
    pushHistory();
    return;
  }
  const created: DraftText = { id: newDraftTextId(), x: current.x, y: current.y, source };
  updateTexts((prev) => [...prev, created]);
  setSelection(new Set(), new Set(), new Set([created.id]));
  pushHistory();
}, [closeEditing, pushHistory, setSelection, updateTexts]);
```

- [ ] **Step 7: 命中、选中、移动、删除**

`hitElement` 返回类型加 `{ textId: string } | null`；在贴图循环之前插入：

```ts
for (let i = textsRef.current.length - 1; i >= 0; i--) {
  const t = textsRef.current[i];
  const b = textBounds(t);
  if (x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4) {
    return { textId: t.id };
  }
}
```

`insideSelectionBounds` 增加：

```ts
for (const t of textsRef.current) {
  if (!selectedTextIdsRef.current.has(t.id)) continue;
  const b = textBounds(t);
  if (x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4) return true;
}
```

旋转手柄抑制要同时作用于**命中**和**绘制**：`selectDown` 开头现有 `if (selBounds && hitRotateHandle(...))` 改为：

```ts
if (selBounds && selectedTextIdsRef.current.size === 0 && hitRotateHandle(selBounds, x, y, boardSize())) {
```

否则手柄虽然不画，透明命中区仍会把「拖文本」抢成旋转。

`setSelection` 的三参调用清单（逐个改，避免文本选区被意外清掉）：

- `selectDown` 两处 Shift 加选（笔迹 / 贴图）：第三参传 `selectedTextIdsRef.current`。
- `selectDown` 非 Shift 点选笔迹 / 贴图：第三参传 `new Set()`（清掉文本选区）。
- `selectUp` 空白点按、`handleClear`、Delete 删除、`applyHistoryState`：第三参传 `new Set()`。
- `selectUp` 框选：把框中的文本 id 集作为第三参。
- 图形粘贴 / `startRotate`：第三参传 `new Set()`（图形手势不携带文本）。

`selectGestureRef` 的 move 分支类型加：

```ts
hitTextId: string | null;
origTexts: Map<string, { x: number; y: number }>;
```

`selectDown`：
- 在 `hit && 'stroke' in hit` / `'imageId'` 之后加文本分支：

```ts
} else if (hit && 'textId' in hit) {
  if (shiftKey) {
    const next = new Set(selectedTextIdsRef.current);
    if (next.has(hit.textId)) next.delete(hit.textId); else next.add(hit.textId);
    setSelection(selectedStrokesRef.current, selectedImageIdsRef.current, next);
    return;
  }
  if (!selectedTextIdsRef.current.has(hit.textId)) {
    setSelection(new Set(), new Set(), new Set([hit.textId]));
  }
}
```

- 起手 move 手势时记录 `hitTextId` 与 `origTexts`：

```ts
const hitTextId = hit && 'textId' in hit ? hit.textId : null;
const origTexts = new Map(
  textsRef.current
    .filter((t) => selectedTextIdsRef.current.has(t.id))
    .map((t) => [t.id, { x: t.x, y: t.y }] as const),
);
selectGestureRef.current = {
  kind: 'move', startX: x, startY: y, lastX: x, lastY: y, moved: false,
  pivotPick, origImages, origTexts, hitTextId, blankInside: !hit,
};
```

`selectMove` 的 move 分支，在图片更新之后加：

```ts
if (g.origTexts.size) {
  const dxTotal = x - g.startX;
  const dyTotal = y - g.startY;
  const orig = g.origTexts;
  updateTexts((prev) => prev.map((t) => {
    const o = orig.get(t.id);
    return o ? { ...t, x: Math.max(0, Math.round(o.x + dxTotal)), y: Math.max(0, Math.round(o.y + dyTotal)) } : t;
  }));
}
```

`selectUp` 的 `g.kind === 'move'` 分支最前面加双击判定：

```ts
if (!g.moved && g.hitTextId) {
  const now = Date.now();
  const prev = textTapRef.current;
  if (prev && prev.id === g.hitTextId && now - prev.at <= 350) {
    textTapRef.current = null;
    openExistingText(g.hitTextId);
    return;
  }
  textTapRef.current = { id: g.hitTextId, at: now };
}
```

移动已移动则清双击记录：在 `if (g.moved)` 内加 `textTapRef.current = null;`。

`cancelSelect` 的 move 分支同样清 `textTapRef.current = null;`。

空白点按（`!g.moved && g.blankInside`）也要清 `textTapRef.current = null;` —— 否则「点文本 → 点空白 → 350ms 内再点文本」会被误判成双击。

Delete effect：
- 读取 `selT = selectedTextIdsRef.current`；
- 条件改为 `if (selS.size === 0 && selI.size === 0 && selT.size === 0) return;`
- 删除文本：

```ts
if (selT.size) updateTexts((prev) => prev.filter((t) => !selT.has(t.id)));
```
- effect 依赖数组补 `updateTexts`（现有为 `[tool, persist, questionId, updateImages, setSelection, pushHistory]`）。

`handleClear` 增加：

```ts
textsRef.current = [];
setTexts([]);
if (persist) setDraftTexts(questionId, []);
textElsRef.current.clear();
closeEditing();
textTapRef.current = null;
```

`setSelection(new Set(), new Set(), new Set())` 收尾。

`applyHistoryState`：

```ts
strokesRef.current = snap.strokes;
imagesRef.current = snap.images;
textsRef.current = snap.texts;
setImages(snap.images);
setTexts(snap.texts);
if (persist) {
  setDraft(questionId, snap.strokes);
  setDraftImages(questionId, snap.images);
  setDraftTexts(questionId, snap.texts);
}
setSelection(new Set(), new Set(), new Set());
```

切题 effect：

```ts
strokesRef.current = persist ? getDraft(questionId) : [];
imagesRef.current = persist ? getDraftImages(questionId) : [];
textsRef.current = persist ? getDraftTexts(questionId) : [];
setImages(imagesRef.current);
setTexts(textsRef.current);
selectedStrokesRef.current = new Set();
selectedImageIdsRef.current = new Set();
selectedTextIdsRef.current = new Set();
setSelectedImageIds(new Set());
setSelectedTextIds(new Set());
textElsRef.current.clear();
textTapRef.current = null;
closeEditing();
```

`initHistory(questionId, { strokes, images, texts })`。

- [ ] **Step 8: 画布手势入口与渲染**

`gestureBusy` 增加：

```ts
|| editingRef.current !== null
```

`handlePointerDown` 在 `const p = pointFromEvent(e);` 后、橡皮分支前加：

```ts
lastPointerRef.current = { x: p.x, y: p.y };
if (tool === 'text') {
  openNewText(p.x, p.y);
  return;
}
```

同时，在 scroll-y 两指平移接管的分支里（`panRef.current = true;` 之后）加 `if (editingRef.current) closeEditing();`：第一根手指可能刚打开了文本输入框，第二根手指进入平移时要把输入框收掉，避免「两指滚动画板却弹出输入框」。

`handlePointerMove` 在 `const p = pointFromEvent(e);` 后加 `lastPointerRef.current = { x: p.x, y: p.y };`。

`drawSelectionOverlay` 签名在 `selectedImageIds` 之后加 `selectedTextBounds: Array<{ x: number; y: number; w: number; h: number }>`（调用处同步插入该参数）；在绘制文本/贴图附近加：

```ts
for (const b of selectedTextBounds) {
  ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
}
```

`redraw` 的 select 分支：

```ts
const selectedTextBounds = Array.from(selectedTextIdsRef.current)
  .map((id) => {
    const t = textsRef.current.find((v) => v.id === id);
    return t ? textBounds(t) : null;
  })
  .filter((b): b is { x: number; y: number; w: number; h: number } => b !== null);
const textSelected = selectedTextIdsRef.current.size > 0;
```

`drawSelectionOverlay(...)` 传入 `selectedTextBounds`；旋转对象改为：

```ts
selB && !textSelected
  ? { ... }
  : null
```

工具栏按钮放在手写笔之后：

```tsx
{toolBtn('text', '文本（点画布输入 Markdown/LaTeX/HTML/SVG）', <TextIcon />)}
```

画布区两支都加文本层与编辑器：

```tsx
<DraftTextLayer texts={texts} hiddenId={editing?.id ?? null} onEl={registerTextEl} />
```

放在 `<DraftImageLayer ... />` 之后、`{canvasEl}` 之前；编辑器放在 `{canvasEl}` 之后：

```tsx
{editing && (
  <DraftTextEditor
    key={editing.id ?? 'new'}
    initial={editing.source}
    x={editing.x}
    y={editing.y}
    width={editing.width}
    onCommit={commitEditing}
    onCancel={closeEditing}
  />
)}
```

- [ ] **Step 9: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/components/business/DraftWhiteboard.text.test.tsx`
Expected: PASS（如双击/拖动时序不稳，检查 `textTapRef` 是否在 `selectUp` 里记录、`textBounds` 是否用 `||` 处理 offset 0）。

- [ ] **Step 10: 跑既有草稿测试确认不回归**

Run: `cd apps/web && npx vitest run src/components/business/DraftWhiteboard.test.tsx src/components/business/DraftPanel.test.tsx`
Expected: PASS。

- [ ] **Step 11: 提交**

```bash
git add apps/web/src/components/business/DraftWhiteboard.tsx apps/web/src/components/business/DraftWhiteboard.text.test.tsx
git commit -m "feat(draft): 文本工具与选中编辑"
```

---

### Task 5: 文本复制粘贴与系统剪贴板

**Files:**
- Modify: `apps/web/src/components/business/DraftWhiteboard.tsx`
- Test: `apps/web/src/components/business/DraftWhiteboard.text.test.tsx`（追加）

**Interfaces:**
- Consumes: Task 1 的 `copyPlainTextToClipboard`、Task 4 的 `updateTexts` / `setSelection` / `pushHistory` / `lastPointerRef`。
- Produces: 无新导出；键盘/粘贴行为。

- [ ] **Step 1: 写失败测试**

在 `DraftWhiteboard.text.test.tsx` 追加：

```tsx
function dispatchPaste(text: string | null, items: Array<{ kind: string; type?: string }> = []) {
  const ev = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
    clipboardData: { items: unknown[]; getData: (t: string) => string };
  };
  ev.clipboardData = {
    items: items.map((it) => ({ ...it, getAsFile: () => null })),
    getData: () => text ?? '',
  };
  document.dispatchEvent(ev);
}

describe('草稿白板：文本复制粘贴', () => {
  it('选中文本 Ctrl+C / Ctrl+V：偏移 20px 生成副本，连续粘贴递增', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    tapText(canvas);
    fireEvent.keyDown(document, { key: 'c', ctrlKey: true });
    dispatchPaste(null);
    expect(getDraftTexts('q1')).toHaveLength(2);
    expect(getDraftTexts('q1')[1]).toMatchObject({ x: 120, y: 120, source: '原文' });

    dispatchPaste(null);
    expect(getDraftTexts('q1')).toHaveLength(3);
    expect(getDraftTexts('q1')[2]).toMatchObject({ x: 140, y: 140 });
  });

  it('系统剪贴板纯文本 Ctrl+V 生成文本元素', () => {
    const { container } = setup();
    pickTool(container, '选中');
    dispatchPaste('系统文本');
    expect(getDraftTexts('q1')).toHaveLength(1);
    expect(getDraftTexts('q1')[0].source).toBe('系统文本');
  });

  it('剪贴板含图片文件时不生成文本元素', () => {
    const { container } = setup();
    pickTool(container, '选中');
    dispatchPaste('', [{ kind: 'file', type: 'image/png' }]);
    expect(getDraftTexts('q1')).toHaveLength(0);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/DraftWhiteboard.text.test.tsx`
Expected: FAIL —— 复制/粘贴尚未接入。

- [ ] **Step 3: 剪贴板 ref 与复制**

在 `strokeClipboardRef` 附近加：

```ts
const textClipboardRef = useRef<{ source: string; x: number; y: number } | null>(null);
const textPasteGenerationRef = useRef(0);
```

复制 effect 改为：

```ts
useEffect(() => {
  if (tool !== 'select') return;
  const onKey = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (e.key.toLowerCase() !== 'c') return;
    if (gestureBusy()) return;
    if (editingRef.current) return; // 文本输入框打开时保留原生复制

    const textIds = selectedTextIdsRef.current;
    if (textIds.size > 0) {
      if (isEditableTarget(e.target)) return; // 输入框里复制原生文本
      e.preventDefault();
      const selected = textsRef.current.filter((t) => textIds.has(t.id));
      const source = selected.map((t) => t.source).join('\n\n');
      textClipboardRef.current = {
        source,
        x: Math.min(...selected.map((t) => t.x)),
        y: Math.min(...selected.map((t) => t.y)),
      };
      textPasteGenerationRef.current = 0;
      strokeClipboardRef.current = null;
      void copyPlainTextToClipboard(source);
      return;
    }

    if (selectedStrokesRef.current.size === 0) return;
    e.preventDefault();
    strokeClipboardRef.current = Array.from(selectedStrokesRef.current).map(cloneStroke);
    pasteGenerationRef.current = 0;
    textClipboardRef.current = null;
    textPasteGenerationRef.current = 0;
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}, [tool, gestureBusy]);
```

- [ ] **Step 4: 统一粘贴 effect**

把现有「选中图形粘贴」effect 整体替换为：

```ts
useEffect(() => {
  // 文本粘贴不限工具：从别处复制一段纯文本，拿着笔/图形工具也能直接粘成文本元素。
  // 内部图形剪贴板仍只由「选中」工具消费。
  const onPaste = (e: ClipboardEvent) => {
    if (isEditableTarget(e.target)) return; // 输入框/textarea 原生粘贴
    if (gestureBusy()) return;

    const items = Array.from(e.clipboardData?.items ?? []);
    if (items.some((it) => it.kind === 'file' && it.type.startsWith('image/'))) return; // 图片监听处理

    const tc = textClipboardRef.current;
    if (tc) {
      e.preventDefault();
      textPasteGenerationRef.current += 1;
      const offset = textPasteGenerationRef.current * 20;
      const created: DraftText = {
        id: newDraftTextId(),
        x: Math.max(0, tc.x + offset),
        y: Math.max(0, tc.y + offset),
        source: tc.source,
      };
      updateTexts((prev) => [...prev, created]);
      setSelection(new Set(), new Set(), new Set([created.id]));
      pushHistory();
      return;
    }

    if (tool === 'select') {
      const copied = strokeClipboardRef.current;
      if (copied && copied.length > 0) {
        e.preventDefault();
        pasteGenerationRef.current += 1;
        const offset = pasteGenerationRef.current * 10;
        const pasted = copied.map((s) => cloneStrokeOffset(s, offset, offset));
        strokesRef.current = [...strokesRef.current, ...pasted];
        if (persist) setDraft(questionId, strokesRef.current);
        setSelection(new Set(pasted), new Set(), new Set());
        pushHistory();
        return;
      }
    }

    const plain = e.clipboardData?.getData('text/plain') ?? '';
    if (!plain.trim()) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const boardW = canvas?.clientWidth || DEFAULT_TEXT_WIDTH + 16;
    const width = Math.min(DEFAULT_TEXT_WIDTH, Math.max(120, boardW - 16));
    const at = lastPointerRef.current;
    const x0 = at?.x ?? Math.max(0, (boardW - width) / 2);
    const y0 = at?.y ?? (
      scrollMode === 'scroll-y'
        ? (wrap?.scrollTop ?? 0) + (wrap?.clientHeight ?? 0) / 2
        : (canvas?.clientHeight ?? 240) / 2
    );
    const created: DraftText = {
      id: newDraftTextId(),
      x: Math.min(Math.max(0, Math.round(x0)), Math.max(0, boardW - width)),
      y: Math.max(0, Math.round(y0)),
      source: plain,
    };
    updateTexts((prev) => [...prev, created]);
    setSelection(new Set(), new Set(), new Set([created.id]));
    pushHistory();
  };
  document.addEventListener('paste', onPaste);
  return () => document.removeEventListener('paste', onPaste);
}, [tool, gestureBusy, persist, questionId, setSelection, pushHistory, updateTexts, scrollMode]);
```

图片粘贴 effect 的内部剪贴板守卫改为（只在「选中/文本」工具下让内部内容优先；其它工具粘贴截图仍应插图片）：

```ts
const draftInternalPaste = (tool === 'select' || tool === 'text')
  && ((strokeClipboardRef.current?.length ?? 0) > 0 || textClipboardRef.current !== null);
if (draftInternalPaste) return;
```

并移除旧的 `draftShapePaste` 变量；该 effect 依赖数组已含 `tool`，无需新增。

切题 effect 增加：

```ts
textClipboardRef.current = null;
textPasteGenerationRef.current = 0;
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/components/business/DraftWhiteboard.text.test.tsx`
Expected: PASS。

- [ ] **Step 6: 跑既有图形复制粘贴测试**

Run: `cd apps/web && npx vitest run src/components/business/DraftWhiteboard.test.tsx -t "复制"`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/web/src/components/business/DraftWhiteboard.tsx apps/web/src/components/business/DraftWhiteboard.text.test.tsx
git commit -m "feat(draft): 文本复制粘贴与系统纯文本粘贴"
```

---

### Task 6: 判题快照包含文本

**Files:**
- Modify: `apps/web/src/components/business/draft-render.ts`
- Modify: `apps/web/src/components/business/DraftWhiteboard.tsx`
- Test: `apps/web/src/components/business/draft-render.test.ts`（追加）
- Test: `apps/web/src/components/business/DraftWhiteboard.text.test.tsx`（追加 snapshot 用例）

**Interfaces:**
- Consumes: `DEFAULT_TEXT_WIDTH`、`sourceToPlainText`、`textsRef`、`textElsRef`。
- Produces: `renderDraftSnapshot(opts & { texts?: SnapshotText[] })`；`SnapshotText { x, y, w, text }`。

- [ ] **Step 1: 写失败测试**

在 `draft-render.test.ts` 的 `makeCtx` 里补 `save/restore/fillText/measureText/font/textBaseline`：

```ts
save: push('save'),
restore: push('restore'),
fillText: push('fillText'),
measureText: (s: string) => ({ width: s.length * 8 }),
font: '',
textBaseline: 'top',
```

在 `describe('renderDraftSnapshot')` 追加：

```ts
it('只有文本也算有内容，并按行绘制', async () => {
  const out = await renderDraftSnapshot({
    strokes: [], images: [],
    texts: [{ x: 10, y: 20, w: 100, text: '第一行\n第二行' }],
    width: 400, height: 300,
  });
  expect(out).toBe('data:image/jpeg;base64,AAA');
  expect(rec.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]))
    .toEqual(['第一行', '第二行']);
});

it('文本为空字符串时不产生 fillText', async () => {
  await renderDraftSnapshot({
    strokes: [], images: [],
    texts: [{ x: 0, y: 0, w: 100, text: '   ' }],
    width: 100, height: 100,
  });
  expect(rec.calls.some((c) => c.op === 'fillText')).toBe(false);
});
```

在 `DraftWhiteboard.text.test.tsx` 追加快照用例（`beforeEach` 里补 `HTMLCanvasElement.prototype.toDataURL` 桩）：

```tsx
beforeEach(() => {
  // ...现有 getContext / ResizeObserver 桩不变
  Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
    configurable: true,
    value: () => 'data:image/jpeg;base64,TEXT',
  });
});

it('快照：只有文本时也返回图片', async () => {
  setDraftTexts('q1', [{ id: 't1', x: 10, y: 10, source: '**文字**' }]);
  const snapshotRef = { current: null as (() => Promise<string | null>) | null };
  const { container } = render(<DraftWhiteboard questionId="q1" snapshotRef={snapshotRef} />);
  // jsdom 不做布局：给画板父容器一个真实尺寸，否则快照按 0×0 直接返回 null
  const board = container.querySelector('canvas')!.parentElement!;
  Object.defineProperty(board, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(board, 'clientHeight', { configurable: true, value: 300 });
  expect(container.querySelector('strong')?.textContent).toBe('文字');
  await expect(snapshotRef.current!()).resolves.toBe('data:image/jpeg;base64,TEXT');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/draft-render.test.ts -t "文本"`
Expected: FAIL —— `texts` 参数不存在 / 空内容仍然返回 null。

- [ ] **Step 3: 实现快照纯文本绘制**

`draft-render.ts`：

```ts
export interface SnapshotText {
  x: number;
  y: number;
  w: number;
  text: string;
}

const TEXT_FONT = '14px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const TEXT_LINE_HEIGHT = 22;

/** 按宽度逐字符换行：中文/公式源码没有空格，按字符切最稳；英文单词可能被切开，判题可读即可 */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return [];
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const next = current + ch;
    if (current && ctx.measureText(next).width > maxWidth) {
      lines.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawSnapshotTexts(
  ctx: CanvasRenderingContext2D,
  texts: SnapshotText[],
  boardHeight: number,
): void {
  ctx.save();
  ctx.fillStyle = INK;
  ctx.font = TEXT_FONT;
  ctx.textBaseline = 'top';
  for (const block of texts) {
    let y = block.y;
    for (const raw of block.text.split('\n')) {
      for (const line of wrapText(ctx, raw, Math.max(20, block.w))) {
        if (y > boardHeight) break;
        ctx.fillText(line, block.x, y);
        y += TEXT_LINE_HEIGHT;
      }
      if (y > boardHeight) break;
    }
  }
  ctx.restore();
}
```

`renderDraftSnapshot` 参数加 `texts?: SnapshotText[]`；函数体顶部：

```ts
const texts = opts.texts ?? [];
if (opts.strokes.length === 0 && opts.images.length === 0 && texts.length === 0) return null;
```

绘制顺序改为：图片循环之后、`drawStrokes` 之前调用 `drawSnapshotTexts(ctx, texts, height);`。

- [ ] **Step 4: 白板传入文本**

`DraftWhiteboard.tsx` 的 snapshot effect 中，`width/height` 读取后计算：

```ts
const textBlocks = textsRef.current.map((t) => {
  const el = textElsRef.current.get(t.id);
  return {
    x: t.x,
    y: t.y,
    w: el?.offsetWidth || DEFAULT_TEXT_WIDTH,
    text: el?.innerText || el?.textContent || sourceToPlainText(t.source),
  };
});
```

两次 `renderDraftSnapshot` 调用都加 `texts: textBlocks`。import 增加 `sourceToPlainText`。

- [ ] **Step 5: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/components/business/draft-render.test.ts src/components/business/DraftWhiteboard.text.test.tsx`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/web/src/components/business/draft-render.ts apps/web/src/components/business/draft-render.test.ts apps/web/src/components/business/DraftWhiteboard.tsx apps/web/src/components/business/DraftWhiteboard.text.test.tsx
git commit -m "feat(draft): 判题快照包含文本纯文本"
```

---

### Task 7: 文档同步与全量验证

**Files:**
- Modify: `docs/K12智学系统-产品需求文档.md`（§7.12）
- Modify: `docs/constraints/做题入口.md`
- Modify: `docs/ai-core-changelog.md`

- [ ] **Step 1: 更新 PRD §7.12**

在「功能范围（第一版）」的「复制粘贴」之前插入「文本」条目：

```md
- **文本**：选中「文本」工具后点画布落点输入，支持 Markdown + LaTeX + HTML + SVG；`Enter` 确认、`Shift+Enter` 换行、`Esc` 取消；确认后按与题面一致管线渲染。选中工具下双击已有文本可再编辑。文本可点选、框选、拖动、Delete 删除、复制粘贴，不参与旋转。
```

在「复制粘贴」条目末尾补：

```md
选中文本时 `Ctrl/Cmd+C` 复制源码到系统剪贴板，`Ctrl/Cmd+V` 生成偏移副本；系统剪贴板里的纯文本也可直接粘贴成文本元素。
```

在「撤销/重做」条目把文本创建/编辑/移动/粘贴/删除列入每一步。

- [ ] **Step 2: 更新约束文档**

`docs/constraints/做题入口.md` 草稿白板段落补一条：

```md
- 草稿文本工具复用 `markdown.tsx` 的 Markdown + LaTeX + HTML + SVG 管线，但必须先经 `rehypeSanitizeDraftText` 清洗；文本层在贴图之上、canvas 之下（`pointer-events:none`），命中/移动仍由 canvas 统一处理；文本不参与旋转。
```

- [ ] **Step 3: 更新 changelog**

`docs/ai-core-changelog.md` 顶部按现有格式追加 2026-12-04 记录：文本工具、快捷键、复制粘贴优先级、快照纯文本口径、清洗规则、测试命令与结果。

- [ ] **Step 4: 全量验证**

```bash
cd apps/web && npm test
cd apps/web && npm run build
cd apps/web && npm run lint
```

Expected: 全绿；无新增 ESLint 错误。

- [ ] **Step 5: 提交**

```bash
git add docs/K12智学系统-产品需求文档.md docs/constraints/做题入口.md docs/ai-core-changelog.md
git commit -m "docs(draft): 文本工具 PRD、约束与变更记录"
```

---

## Self-Review

**Spec coverage:**
- §1 目标（工具、输入、渲染、双击、复制粘贴）→ Task 3/4/5。
- §3 数据模型/store/历史 → Task 1。
- §4 渲染管线/安全清洗 → Task 2/3。
- §5 工具与手势（创建/编辑/选中/移动/删除/清空/不旋转）→ Task 4。
- §6 复制粘贴与快捷键 → Task 5。
- §7 判题快照 → Task 6。
- §8 边界（IME、空内容、剪贴板不可用、切题）→ Task 3/4/5。
- §9 测试 → 每个任务内。
- §10 文档 → Task 7。
- §11 验收 → Task 7 全量验证 + 人工冒烟。

**Placeholder scan:** 无 TBD/TODO；每个代码步骤给出了实际实现或精确 diff 位置。

**Type consistency:**
- `DraftText` 字段 `id/x/y/source` 在 store、层、白板、快照中一致。
- `setSelection(strokes, imageIds, textIds)` 三参签名在 Task 4/5 统一。
- `renderDraftSnapshot` 的 `texts?: SnapshotText[]` 在 Task 6 两处调用一致。
- `DraftTextEditor` 的 `onCommit(value)` 与 `commitEditing(value?)` 一致。

**已知实现风险：**
- `selectUp` 的双击判定依赖 `textTapRef`；第一次点按抬手必须记录，第二次点按抬手命中。测试用同步事件，`Date.now()` 间隔为 0，能过；真机上 350ms 阈值符合双击手感。
- `DraftTextLayer` 内 `ReactMarkdown` 每次拖动父级重渲染，`TextBody` 的 `memo` 避免重新解析；若后续出现性能问题，先把 `texts.map` 拆成 `DraftTextItem`。
- 快照文本用 `innerText`，KaTeX 可见文本可能与页面布局不完全一致；这是本 spec 明确接受的「纯文本近似」口径。
