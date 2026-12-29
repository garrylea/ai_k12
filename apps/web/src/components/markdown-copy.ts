// apps/web/src/components/markdown-copy.ts
//
// 页面复制 → Markdown + LaTeX：
//   - 监听全局 copy 事件，把选区 DOM 反向序列化成 Markdown（标题 / 加粗 / 列表 /
//     表格 / 代码块 / 图片 / 公式 $…$、$$…$$）；
//   - text/plain 写 Markdown 源码，text/html 保留原渲染 HTML（粘到 Word/飞书等
//     富文本编辑器保持排版，粘到纯文本编辑器得到 Markdown）；
//   - 公式源码来自 markdown.tsx 的 rehypeWrapMathSource 打在包装元素上的 data-tex；
//   - 输入框 / 文本域 / contenteditable 内不拦截，保持浏览器默认行为。
//
// 入口在 main.tsx 调一次 installMarkdownCopyHandler()。
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link']);

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav',
  'figure', 'figcaption', 'blockquote', 'ul', 'ol', 'pre', 'table', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dl', 'dt', 'dd',
]);

const EDITABLE_SELECTOR =
  'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

function tagNameOf(el: Element): string {
  return el.tagName.toLowerCase();
}

/** 行内包裹（**加粗** / *斜体* 等）：首尾空白移到标记外面，避免 `** 粗 **` 失效。 */
function wrapInline(marker: string, inner: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
  if (!m || !m[2]) return inner;
  return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
}

/** 公式节点：优先读 data-tex（markdown.tsx 包装层）；否则退回 MathML 的 TeX annotation。 */
function serializeMath(el: Element): string | null {
  const tex = el.getAttribute('data-tex');
  if (tex !== null) {
    const body = tex.trim();
    if (tagNameOf(el) === 'div') return `\n$$\n${body}\n$$\n\n`;
    return `$${body}$`;
  }
  if (el.classList.contains('katex')) {
    const annotation = el.querySelector('annotation[encoding="application/x-tex"]');
    const source = annotation?.textContent?.trim();
    if (!source) return '';
    const display = el.closest('.katex-display') !== null;
    return display ? `\n$$\n${source}\n$$\n\n` : `$${source}$`;
  }
  return null;
}

function serializeChildren(node: Node): string {
  let out = '';
  for (const child of Array.from(node.childNodes)) out += serializeNode(child);
  return out;
}

function serializeList(el: Element, ordered: boolean): string {
  const items: string[] = [];
  let index = ordered ? Number(el.getAttribute('start') || '1') || 1 : 1;
  for (const child of Array.from(el.children)) {
    if (tagNameOf(child) !== 'li') continue;
    const marker = ordered ? `${index}. ` : '- ';
    index += 1;
    const inner = serializeChildren(child).trim();
    const lines = inner.split('\n');
    const body = lines
      .map((line, i) => {
        if (i === 0) return marker + line;
        return line ? ' '.repeat(marker.length) + line : '';
      })
      .join('\n');
    items.push(body);
  }
  return items.length ? `${items.join('\n')}\n\n` : '';
}

function serializeTable(el: Element): string {
  // 合并单元格 / 嵌套表格：Markdown 表格表达不了，退回 HTML（Markdown 允许内嵌 HTML）。
  if (el.querySelector('table') || el.querySelector('[rowspan], [colspan]')) {
    return `${el.outerHTML}\n\n`;
  }
  const rows = Array.from(el.querySelectorAll('tr'));
  const matrix = rows
    .map((tr) =>
      Array.from(tr.children)
        .filter((c) => tagNameOf(c) === 'td' || tagNameOf(c) === 'th')
        .map((cell) =>
          serializeChildren(cell)
            .trim()
            .replace(/\n+/g, '<br>')
            .replace(/\|/g, '\\|'),
        ),
    )
    .filter((cells) => cells.length > 0);
  if (matrix.length === 0) return '';
  const cols = Math.max(...matrix.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(cols - r.length).fill('')];
  const lines = [
    `| ${pad(matrix[0]).join(' | ')} |`,
    `| ${Array(cols).fill('---').join(' | ')} |`,
    ...matrix.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
  ];
  return `${lines.join('\n')}\n\n`;
}

function serializeElement(el: Element): string {
  const tag = tagNameOf(el);
  if (SKIP_TAGS.has(tag)) return '';

  // 公式包装层（markdown.tsx rehypeWrapMathSource）：div=块级，span=行内。
  const math = serializeMath(el);
  if (math !== null) return math;

  switch (tag) {
    case 'br':
      return '\n';
    case 'hr':
      return '\n---\n\n';
    case 'img': {
      const src = el.getAttribute('src');
      if (!src) return '';
      const alt = el.getAttribute('alt') ?? '';
      return `![${alt}](${src})`;
    }
    case 'svg':
      // KaTeX 内部也用 svg 画根号/分数线，不能导出；只有题面几何插图（md-svg-figure）保留。
      if (el.classList.contains('md-svg-figure')) return `${el.outerHTML}\n\n`;
      return '';
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = Number(tag[1]);
      const text = serializeChildren(el).trim();
      return text ? `${'#'.repeat(level)} ${text}\n\n` : '';
    }
    case 'strong':
    case 'b':
      return wrapInline('**', serializeChildren(el));
    case 'em':
    case 'i':
      return wrapInline('*', serializeChildren(el));
    case 'del':
    case 's':
      return wrapInline('~~', serializeChildren(el));
    case 'code': {
      const text = el.textContent ?? '';
      return text ? `\`${text}\`` : '';
    }
    case 'pre': {
      // remark-math 的块级公式外面还包着一层 <pre>；里面是公式包装层时不能当代码块。
      if (el.querySelector('[data-tex], .katex')) return serializeChildren(el);
      const code = el.querySelector('code');
      const cls = code?.className ?? '';
      const lang = /language-([\w-]+)/.exec(cls)?.[1] ?? '';
      const text = (code?.textContent ?? el.textContent ?? '').replace(/\n$/, '');
      const fence = text.includes('```') ? '````' : '```';
      return `${fence}${lang}\n${text}\n${fence}\n\n`;
    }
    case 'a': {
      const href = el.getAttribute('href');
      const inner = serializeChildren(el);
      if (!href || /^javascript:/i.test(href)) return inner;
      return `[${inner.trim()}](${href})`;
    }
    case 'ul':
      return serializeList(el, false);
    case 'ol':
      return serializeList(el, true);
    case 'li': {
      const inner = serializeChildren(el).trim();
      return inner ? `- ${inner}\n` : '';
    }
    case 'blockquote': {
      const inner = serializeChildren(el).trim();
      if (!inner) return '';
      return `${inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')}\n\n`;
    }
    case 'table':
      return serializeTable(el);
    case 'figcaption': {
      const inner = serializeChildren(el).trim();
      return inner ? `${inner}\n\n` : '';
    }
    case 'figure': {
      const parts: string[] = [];
      for (const child of Array.from(el.childNodes)) {
        const s = serializeNode(child).trim();
        if (s) parts.push(s);
      }
      return parts.length ? `${parts.join('\n')}\n\n` : '';
    }
    case 'sup':
      return `<sup>${serializeChildren(el)}</sup>`;
    case 'sub':
      return `<sub>${serializeChildren(el)}</sub>`;
    case 'input':
      return '';
    default:
      break;
  }

  const inner = serializeChildren(el);
  if (BLOCK_TAGS.has(tag)) {
    const trimmed = inner.trim();
    return trimmed ? `${trimmed}\n\n` : '';
  }
  return inner;
}

function serializeNode(node: Node): string {
  if (node.nodeType === 3 /* TEXT_NODE */) {
    const value = node.nodeValue ?? '';
    // react-markdown 在块级元素之间会留下只含换行的文本节点，不能变成行首空格。
    if (!value.trim() && value.includes('\n')) return '';
    // 渲染后的软换行/缩进在浏览器里都是空白；Markdown 里归一成单个空格。
    // 真正的换行由 <br> 或块级元素边界产生。
    return value.replace(/\u00a0/g, ' ').replace(/[\t\r\n ]+/g, ' ');
  }
  if (node.nodeType === 1 /* ELEMENT_NODE */) return serializeElement(node as Element);
  if (node.nodeType === 11 /* DOCUMENT_FRAGMENT_NODE */) return serializeChildren(node);
  return '';
}

/** 把 DOM 子树 / 选区片段序列化为 Markdown + LaTeX 文本。 */
export function domToMarkdown(root: Node): string {
  return serializeNode(root)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 选区端点落在公式包装层内部时，把边界扩到整个公式，避免只拷到半截 KaTeX 字形。 */
function expandMathBoundaries(range: Range): Range {
  const r = range.cloneRange();
  const wrapOf = (node: Node): Element | null => {
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    return el?.closest('[data-tex]') ?? null;
  };
  const startWrap = wrapOf(r.startContainer);
  const endWrap = wrapOf(r.endContainer);
  try {
    if (startWrap && r.startContainer !== startWrap) r.setStartBefore(startWrap);
    if (endWrap && r.endContainer !== endWrap) r.setEndAfter(endWrap);
  } catch {
    return range;
  }
  return r;
}

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(EDITABLE_SELECTOR) !== null;
}

function isEditableRange(doc: Document, range: Range): boolean {
  const node = range.commonAncestorContainer;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (el?.closest(EDITABLE_SELECTOR)) return true;
  const sel = doc.getSelection();
  for (const n of [sel?.anchorNode, sel?.focusNode]) {
    if (!n) continue;
    const ne = n.nodeType === 1 ? (n as Element) : n.parentElement;
    if (ne?.closest(EDITABLE_SELECTOR)) return true;
  }
  return false;
}

/**
 * 安装全局复制拦截。返回卸载函数（测试用）。
 * 仅在存在非折叠选区、且不在输入框 / contenteditable 内时接管；其它情况走浏览器默认复制。
 */
export function installMarkdownCopyHandler(doc: Document = document): () => void {
  const onCopy = (e: ClipboardEvent) => {
    if (e.defaultPrevented || !e.clipboardData) return;
    if (isEditableTarget(e.target)) return;
    const sel = doc.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (isEditableRange(doc, range)) return;

    const adjusted = expandMathBoundaries(range);
    const md = domToMarkdown(adjusted.cloneContents());
    if (!md.trim()) return;

    // 富文本层保持原渲染 HTML（KaTeX/表格/图片样式不变）。
    const holder = doc.createElement('div');
    holder.appendChild(range.cloneContents());
    e.clipboardData.setData('text/plain', md);
    e.clipboardData.setData('text/html', holder.innerHTML);
    e.preventDefault();
  };
  doc.addEventListener('copy', onCopy);
  return () => doc.removeEventListener('copy', onCopy);
}
