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
