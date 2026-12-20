import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, fireEvent, waitFor } from '@testing-library/react';
import { MarkdownImg, MarkdownSvg } from './markdown';
import { beginImageDrag, wasJustDragged } from './business/draft-image-drag';
import { rasterizeSvgElement, rasterizeSvgImageElement } from './business/draft-svg-raster';

vi.mock('./business/draft-image-drag', () => ({
  beginImageDrag: vi.fn(),
  wasJustDragged: vi.fn(() => false),
}));

vi.mock('./business/draft-svg-raster', () => ({
  isSvgSrc: (src: string) => /^\s*data:image\/svg\+xml/i.test(src) || /\.svg(?:[?#].*)?$/i.test(src),
  rasterizeSvgImageElement: vi.fn(async () => 'data:image/png;base64,RASTER-IMG'),
  rasterizeSvgElement: vi.fn(async () => 'data:image/png;base64,RASTER-SVG'),
  svgToDataUrl: vi.fn(() => ({ dataUrl: 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E', width: 10, height: 10 })),
}));

beforeEach(() => {
  vi.mocked(beginImageDrag).mockClear();
  vi.mocked(wasJustDragged).mockReturnValue(false);
  vi.mocked(rasterizeSvgImageElement).mockReset().mockResolvedValue('data:image/png;base64,RASTER-IMG');
  vi.mocked(rasterizeSvgElement).mockReset().mockResolvedValue('data:image/png;base64,RASTER-SVG');
});
afterEach(() => { cleanup(); });

describe('MarkdownImg 拖源', () => {
  it('位移不超过 10px 不触发拖拽；超过才触发，且 src 走 resolveAsset', () => {
    const { container } = render(<MarkdownImg src="questions/a.png" alt="" dragToDraft />);
    const img = container.querySelector('img')!;

    fireEvent.pointerDown(img, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(img, { pointerId: 1, pointerType: 'touch', clientX: 5, clientY: 5 });
    expect(beginImageDrag).not.toHaveBeenCalled();

    fireEvent.pointerMove(img, { pointerId: 1, pointerType: 'touch', clientX: 20, clientY: 0 });
    expect(beginImageDrag).toHaveBeenCalledWith({
      src: '/assets/questions/a.png', pointerId: 1, clientX: 20, clientY: 0,
    });
  });

  it('副指针（第二根手指/手掌）不能起拖，也不能抢走主指针的按下', () => {
    const { container } = render(<MarkdownImg src="questions/a.png" alt="" dragToDraft />);
    const img = container.querySelector('img')!;

    fireEvent.pointerDown(img, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 0, clientY: 0 });
    // 副指针移动：与按下时的 pointerId 不符，不触发拖拽
    fireEvent.pointerMove(img, { pointerId: 2, pointerType: 'touch', clientX: 40, clientY: 0 });
    expect(beginImageDrag).not.toHaveBeenCalled();

    // 主指针继续移动：仍然是同一次按下，正常起拖
    fireEvent.pointerMove(img, { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 0 });
    expect(beginImageDrag).toHaveBeenCalledWith({
      src: '/assets/questions/a.png', pointerId: 1, clientX: 40, clientY: 0,
    });
  });

  it('未开 dragToDraft 的图片不参与拖拽', () => {
    const { container } = render(<MarkdownImg src="questions/a.png" alt="" />);
    const img = container.querySelector('img')!;
    fireEvent.pointerDown(img, { pointerId: 1, isPrimary: true, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(img, { pointerId: 1, clientX: 40, clientY: 0 });
    expect(beginImageDrag).not.toHaveBeenCalled();
  });

  it('刚拖完的 click 不打开放大浮层', () => {
    vi.mocked(wasJustDragged).mockReturnValue(true);
    const { container } = render(<MarkdownImg src="questions/a.png" alt="" dragToDraft />);
    fireEvent.click(container.querySelector('img')!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('SVG 拖进草稿：先栅格化成 PNG', () => {
  const down = (el: Element, x = 0, y = 0) =>
    fireEvent.pointerDown(el, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y });
  const move = (el: Element, x: number, y = 0) =>
    fireEvent.pointerMove(el, { pointerId: 1, pointerType: 'touch', clientX: x, clientY: y });

  it('img 源为 SVG 时先栅格化，落拖用 PNG 而不是 .svg 地址', async () => {
    const { container } = render(<MarkdownImg src="questions/fig.svg" alt="" dragToDraft />);
    const img = container.querySelector('img')!;
    down(img);
    move(img, 30);
    await waitFor(() => expect(beginImageDrag).toHaveBeenCalledWith({
      src: 'data:image/png;base64,RASTER-IMG', pointerId: 1, clientX: 30, clientY: 0,
    }));
    expect(rasterizeSvgImageElement).toHaveBeenCalledWith(img);
  });

  it('SVG 栅格化失败时退回原地址（跨域画布污染等），不中断拖拽', async () => {
    vi.mocked(rasterizeSvgImageElement).mockRejectedValueOnce(new Error('tainted'));
    const { container } = render(<MarkdownImg src="questions/fig.svg" alt="" dragToDraft />);
    const img = container.querySelector('img')!;
    down(img);
    move(img, 30);
    await waitFor(() => expect(beginImageDrag).toHaveBeenCalledWith({
      src: '/assets/questions/fig.svg', pointerId: 1, clientX: 30, clientY: 0,
    }));
  });

  it('内嵌 <svg> 位移过阈值后栅格化成 PNG 再起拖', async () => {
    const { container } = render(<MarkdownSvg viewBox="0 0 10 10"><path d="M0 0" /></MarkdownSvg>);
    const svg = container.querySelector('svg')!;
    down(svg);
    move(svg, 5);
    expect(rasterizeSvgElement).not.toHaveBeenCalled();
    move(svg, 24);
    await waitFor(() => expect(beginImageDrag).toHaveBeenCalledWith({
      src: 'data:image/png;base64,RASTER-SVG', pointerId: 1, clientX: 24, clientY: 0,
    }));
  });

  it('栅格化是异步的：期间指针继续移动，起拖用最新位置', async () => {
    let resolveRaster!: (v: string) => void;
    vi.mocked(rasterizeSvgElement).mockReturnValueOnce(new Promise((r) => { resolveRaster = r; }));
    const { container } = render(<MarkdownSvg viewBox="0 0 10 10" />);
    const svg = container.querySelector('svg')!;
    down(svg);
    move(svg, 20);
    move(svg, 45);
    expect(beginImageDrag).not.toHaveBeenCalled();
    resolveRaster('data:image/png;base64,DELAYED');
    await waitFor(() => expect(beginImageDrag).toHaveBeenCalledWith({
      src: 'data:image/png;base64,DELAYED', pointerId: 1, clientX: 45, clientY: 0,
    }));
  });

  it('栅格化未完成就抬手：不再起拖', async () => {
    let resolveRaster!: (v: string) => void;
    vi.mocked(rasterizeSvgElement).mockReturnValueOnce(new Promise((r) => { resolveRaster = r; }));
    const { container } = render(<MarkdownSvg viewBox="0 0 10 10" />);
    const svg = container.querySelector('svg')!;
    down(svg);
    move(svg, 20);
    fireEvent.pointerUp(svg, { pointerId: 1, pointerType: 'touch', clientX: 20, clientY: 0 });
    resolveRaster('data:image/png;base64,LATE');
    await new Promise((r) => setTimeout(r, 0));
    expect(beginImageDrag).not.toHaveBeenCalled();
  });

  it('KaTeX 公式内部的 <svg> 不参与拖拽', async () => {
    const { container } = render(
      <div className="katex"><MarkdownSvg viewBox="0 0 10 10"><path d="M0 0" /></MarkdownSvg></div>,
    );
    const svg = container.querySelector('svg')!;
    down(svg);
    move(svg, 30);
    await new Promise((r) => setTimeout(r, 0));
    expect(rasterizeSvgElement).not.toHaveBeenCalled();
    expect(beginImageDrag).not.toHaveBeenCalled();
  });

  it('嵌套 <svg> 只由最内层起拖，不重复触发', async () => {
    const { container } = render(
      <MarkdownSvg viewBox="0 0 10 10">
        <MarkdownSvg viewBox="0 0 5 5"><path d="M0 0" /></MarkdownSvg>
      </MarkdownSvg>,
    );
    const outer = container.querySelector('svg')!;
    const inner = outer.querySelector('svg')!;
    down(inner);
    move(inner, 30);
    await waitFor(() => expect(beginImageDrag).toHaveBeenCalledTimes(1));
    expect(rasterizeSvgElement).toHaveBeenCalledTimes(1);
    expect(rasterizeSvgElement).toHaveBeenCalledWith(inner);
  });
});
