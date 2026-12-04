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
