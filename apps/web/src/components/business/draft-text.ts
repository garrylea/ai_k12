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
  if (typeof document.execCommand !== 'function') return;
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
