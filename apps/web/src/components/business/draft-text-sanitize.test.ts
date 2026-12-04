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
  rehypeSanitizeDraftText()(tree as never);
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
