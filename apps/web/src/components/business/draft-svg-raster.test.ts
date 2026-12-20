import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isSvgSrc, rasterizeSvgElement, rasterizeSvgImageElement, svgToDataUrl } from './draft-svg-raster';

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeSvg(attrs: Record<string, string> = {}): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  return svg;
}

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_v: string) { queueMicrotask(() => this.onload?.()); }
}

describe('draft-svg-raster', () => {
  let canvasSizes: Array<{ w: number; h: number }> = [];
  let drawCalls: unknown[][] = [];

  beforeEach(() => {
    canvasSizes = [];
    drawCalls = [];
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      canvasSizes.push({ w: this.width, h: this.height });
      return { drawImage: (...args: unknown[]) => { drawCalls.push(args); } } as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,PNG');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('isSvgSrc：识别 .svg 后缀（含 query/hash）与 svg data URL', () => {
    expect(isSvgSrc('questions/fig.svg')).toBe(true);
    expect(isSvgSrc('/assets/FIG.SVG?v=2')).toBe(true);
    expect(isSvgSrc('fig.svg#a')).toBe(true);
    expect(isSvgSrc('data:image/svg+xml;charset=utf-8,<svg/>')).toBe(true);
    expect(isSvgSrc('questions/a.png')).toBe(false);
    expect(isSvgSrc('a.svg.png')).toBe(false);
  });

  it('svgToDataUrl：带 xmlns 与显式宽高，uri 解码后仍是原 SVG 内容', () => {
    const svg = makeSvg({ viewBox: '0 0 420 340', width: '420', height: '340' });
    const out = svgToDataUrl(svg)!;
    expect(out.width).toBe(420);
    expect(out.height).toBe(340);
    expect(out.dataUrl.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    const xml = decodeURIComponent(out.dataUrl.slice('data:image/svg+xml;charset=utf-8,'.length));
    expect(xml).toContain('viewBox="0 0 420 340"');
    expect(xml).toContain('width="420"');
    expect(xml).toContain('height="340"');
    expect(xml.match(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g)).toHaveLength(1);
  });

  it('svgToDataUrl：缺宽高时按 viewBox 补（只给一边按纵横比算另一边）', () => {
    const both = svgToDataUrl(makeSvg({ viewBox: '0 0 420 340' }))!;
    expect(both.width).toBe(420);
    expect(both.height).toBe(340);
    const onlyWidth = svgToDataUrl(makeSvg({ viewBox: '0 0 420 340', width: '210' }))!;
    expect(onlyWidth.width).toBe(210);
    expect(onlyWidth.height).toBe(170);
    const fallback = svgToDataUrl(makeSvg())!;
    expect(fallback.width).toBe(300);
    expect(fallback.height).toBe(150);
  });

  it('rasterizeSvgElement：2x 栅格化成 PNG，超 1600 等比封顶', async () => {
    const svg = makeSvg({ viewBox: '0 0 420 340', width: '420', height: '340' });
    expect(await rasterizeSvgElement(svg)).toBe('data:image/png;base64,PNG');
    expect(canvasSizes).toEqual([{ w: 840, h: 680 }]);
    expect(drawCalls[0].slice(1)).toEqual([0, 0, 840, 680]);

    canvasSizes = [];
    const huge = makeSvg({ viewBox: '0 0 2000 1000' });
    await rasterizeSvgElement(huge);
    expect(canvasSizes).toEqual([{ w: 1600, h: 800 }]);
  });

  it('rasterizeSvgElement：canvas 被污染（toDataURL 抛错）时 reject', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
      throw new Error('tainted');
    });
    await expect(rasterizeSvgElement(makeSvg({ viewBox: '0 0 10 10' }))).rejects.toThrow('tainted');
  });

  it('rasterizeSvgImageElement：直接按自然尺寸 2x 画成 PNG；无自然尺寸时 reject', async () => {
    const img = { naturalWidth: 100, naturalHeight: 50, width: 100, height: 50 } as HTMLImageElement;
    expect(await rasterizeSvgImageElement(img)).toBe('data:image/png;base64,PNG');
    expect(canvasSizes).toEqual([{ w: 200, h: 100 }]);
    const zero = { naturalWidth: 0, naturalHeight: 0, width: 0, height: 0 } as HTMLImageElement;
    await expect(rasterizeSvgImageElement(zero)).rejects.toThrow('no natural size');
  });
});
