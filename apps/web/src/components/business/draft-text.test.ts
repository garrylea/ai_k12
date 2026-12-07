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

  it('保留 Markdown/LaTeX 源码，不把脚本内容带进快照', () => {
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

  it('clipboard 不可用时不抛错，也不残留临时 textarea', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    const before = document.querySelectorAll('textarea').length;
    await expect(copyPlainTextToClipboard('x')).resolves.toBeUndefined();
    expect(document.querySelectorAll('textarea')).toHaveLength(before);
  });

  it('execCommand 兜底复制后还原焦点与输入框里的选字位置', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    const answer = document.createElement('textarea');
    answer.value = '我的作答';
    document.body.appendChild(answer);
    answer.focus();
    answer.setSelectionRange(1, 3);

    await copyPlainTextToClipboard('x');

    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.activeElement).toBe(answer);
    expect([answer.selectionStart, answer.selectionEnd]).toEqual([1, 3]);

    answer.remove();
    delete (document as unknown as { execCommand?: unknown }).execCommand;
  });
});
