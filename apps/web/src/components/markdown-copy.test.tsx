// 回归测试：页面复制 → Markdown + LaTeX（markdown-copy.ts + rehypeWrapMathSource）。
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import ReactMarkdown from 'react-markdown';
import { afterEach, describe, expect, it } from 'vitest';
import {
  preprocessMarkdown,
  markdownRemarkPlugins,
  markdownRehypePlugins,
  markdownComponents,
} from './markdown';
import { domToMarkdown, installMarkdownCopyHandler } from './markdown-copy';

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

function Markdown({ source }: { source: string }) {
  return createElement(
    ReactMarkdown,
    {
      remarkPlugins: markdownRemarkPlugins,
      rehypePlugins: markdownRehypePlugins,
      components: markdownComponents,
    },
    preprocessMarkdown(source),
  );
}

function selectContents(el: Element) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function dispatchCopy(target: EventTarget) {
  const data: Record<string, string> = {};
  const evt = new Event('copy', { bubbles: true, cancelable: true }) as Event & {
    clipboardData?: { setData: (type: string, value: string) => void };
  };
  Object.defineProperty(evt, 'clipboardData', {
    value: { setData: (type: string, value: string) => { data[type] = value; } },
  });
  target.dispatchEvent(evt);
  return { evt, data };
}

describe('复制转 Markdown + LaTeX', () => {
  it('公式节点带 data-tex 原始源码（行内 span / 块级 div）', () => {
    const { container } = render(
      createElement(Markdown, { source: '已知 $x^2+1=0$。\n\n$$\n\\frac{1}{2}\n$$' }),
    );
    const inline = container.querySelector('span[data-tex]');
    const display = container.querySelector('div[data-tex]');
    expect(inline?.getAttribute('data-tex')).toBe('x^2+1=0');
    expect(display?.getAttribute('data-tex')?.trim()).toBe('\\frac{1}{2}');
    expect(container.querySelector('.katex')).not.toBeNull();
  });

  it('序列化标题、加粗、列表、图片、代码、表格与公式', () => {
    const source = [
      '## 题目',
      '',
      '已知 $x^2+1=0$，求 **值**。',
      '',
      '- 第一项',
      '- 第二项',
      '',
      '![图](questions/a.png)',
      '',
      '```js',
      'const a = 1;',
      '```',
      '',
      '| 列1 | 列2 |',
      '| --- | --- |',
      '| A | B |',
      '',
      '$$',
      '\\frac{1}{2}',
      '$$',
    ].join('\n');
    const { container } = render(createElement(Markdown, { source }));
    const md = domToMarkdown(container);
    expect(md).toContain('## 题目');
    expect(md).toContain('已知 $x^2+1=0$，求 **值**。');
    expect(md).toContain('- 第一项\n- 第二项');
    expect(md).toContain('![图](/assets/questions/a.png)');
    expect(md).toContain('```js\nconst a = 1;\n```');
    expect(md).toContain('| 列1 | 列2 |\n| --- | --- |\n| A | B |');
    expect(md).toContain('$$\n\\frac{1}{2}\n$$');
  });

  it('copy 事件：text/plain 写 Markdown，text/html 保留富文本', () => {
    const uninstall = installMarkdownCopyHandler(document);
    try {
      const { container } = render(
        createElement(Markdown, { source: '求 $a+b$ 的值。\n\n$$\n\\frac{1}{2}\n$$' }),
      );
      selectContents(container);
      const { evt, data } = dispatchCopy(container);
      expect(evt.defaultPrevented).toBe(true);
      expect(data['text/plain']).toBe('求 $a+b$ 的值。\n\n$$\n\\frac{1}{2}\n$$');
      expect(data['text/html']).toContain('katex');
    } finally {
      uninstall();
    }
  });

  it('contenteditable 内不拦截，保持浏览器默认复制', () => {
    const uninstall = installMarkdownCopyHandler(document);
    try {
      const { container } = render(
        createElement('div', { contentEditable: true, 'data-testid': 'editable' }, '求 $a+b$'),
      );
      const editable = container.querySelector('[data-testid="editable"]')!;
      selectContents(editable);
      const { evt, data } = dispatchCopy(editable);
      expect(evt.defaultPrevented).toBe(false);
      expect(data['text/plain']).toBeUndefined();
    } finally {
      uninstall();
    }
  });
});
