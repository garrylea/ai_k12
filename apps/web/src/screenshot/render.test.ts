import { describe, expect, it, vi } from 'vitest';
import { buildArrow, buildMosaic, buildRect, buildText } from './annotations';
import { drawAnnotation, paintComposite, renderSelectionToCanvas, canvasToBlob } from './render';
import type { Annotation } from './types';

type FakeCtx = Record<string, unknown>;

function makeCtx() {
  const ctx: FakeCtx = {
    calls: [] as string[],
    clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(),
    beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), strokeRect: vi.fn(), stroke: vi.fn(),
    ellipse: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
    fillText: vi.fn(), imageSmoothingEnabled: true, lineWidth: 1, strokeStyle: '',
    fillStyle: '', font: '', textBaseline: '', lineCap: '', lineJoin: '',
  };
  return ctx;
}

function makeCanvasFactory(ctx: FakeCtx) {
  const canvases: Array<{ width: number; height: number; ctx: FakeCtx; toBlob: unknown }> = [];
  const createCanvas = ((w: number, h: number) => {
    const c = {
      width: w, height: h, ctx,
      getContext: () => ctx,
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['x'], { type: 'image/png' })),
    };
    canvases.push(c as never);
    return c as unknown as HTMLCanvasElement;
  }) as unknown as (w: number, h: number) => HTMLCanvasElement;
  return { createCanvas, canvases };
}

describe('render', () => {
  it('paintComposite 先画底图，再按 clip 裁剪依次画标注', () => {
    const ctx = makeCtx();
    const { createCanvas } = makeCanvasFactory(ctx);
    const canvas = { width: 200, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const anno = buildRect({ x: 10, y: 10 }, { x: 50, y: 40 }, '#F5222D', 4);
    paintComposite(canvas, { base: { fake: true } as unknown as CanvasImageSource, width: 200, height: 100, annotations: [anno], clip: { x: 5, y: 5, w: 60, h: 50 }, createCanvas });
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 200, 100);
    expect(ctx.drawImage).toHaveBeenCalledWith({ fake: true }, 0, 0, 200, 100);
    expect(ctx.rect).toHaveBeenCalledWith(5, 5, 60, 50);
    expect(ctx.clip).toHaveBeenCalled();
    expect(ctx.strokeRect).toHaveBeenCalledWith(10, 10, 40, 30);
    expect(ctx.lineWidth).toBe(4);
    expect(ctx.strokeStyle).toBe('#F5222D');
  });

  it('drawAnnotation 覆盖各标注类型（含文字多行与马赛克临时画布）', () => {
    const ctx = makeCtx();
    const { createCanvas, canvases } = makeCanvasFactory(ctx);
    const canvas = { width: 200, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const annos: Annotation[] = [
      buildArrow({ x: 0, y: 0 }, { x: 40, y: 0 }, '#fff', 4),
      buildText({ x: 1, y: 2 }, 'a\nb', '#fff', 20)!,
      buildMosaic({ x: 0, y: 0 }, { x: 40, y: 20 }, 10),
    ];
    for (const a of annos) drawAnnotation(ctx as unknown as CanvasRenderingContext2D, canvas, a, createCanvas);
    expect(ctx.moveTo).toHaveBeenCalled();
    expect(ctx.fillText).toHaveBeenCalledWith('a', 1, 2);
    expect(ctx.fillText).toHaveBeenCalledWith('b', 1, 2 + 20 * 1.35);
    expect(canvases.some((c) => c.width === 4 && c.height === 2)).toBe(true); // ceil(40/10) x ceil(20/10)
    expect(ctx.imageSmoothingEnabled).toBe(false);
  });

  it('零面积马赛克不调用 drawImage（真实 canvas 会抛 IndexSizeError），合法马赛克照常绘制', () => {
    const ctx = makeCtx();
    const { createCanvas } = makeCanvasFactory(ctx);
    const strictDrawImage = vi.fn((...args: unknown[]) => {
      const dims = args.length === 9 ? [args[3], args[4], args[7], args[8]]
        : args.length === 5 ? [args[3], args[4]]
          : [];
      if (dims.some((d) => typeof d === 'number' && d <= 0)) throw new Error('IndexSizeError');
    });
    ctx.drawImage = strictDrawImage;
    const canvas = { width: 200, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const zeroArea = [
      buildMosaic({ x: 10, y: 10 }, { x: 60, y: 10 }, 10), // 水平拖拽 → h=0
      buildMosaic({ x: 10, y: 10 }, { x: 10, y: 60 }, 10), // 垂直拖拽 → w=0
      buildMosaic({ x: 10, y: 10 }, { x: 10, y: 10 }, 10), // 点 → 0×0
    ];
    for (const a of zeroArea) {
      expect(() => drawAnnotation(ctx as unknown as CanvasRenderingContext2D, canvas, a, createCanvas)).not.toThrow();
    }
    expect(strictDrawImage).not.toHaveBeenCalled();

    expect(() => drawAnnotation(
      ctx as unknown as CanvasRenderingContext2D,
      canvas,
      buildMosaic({ x: 0, y: 0 }, { x: 40, y: 20 }, 10),
      createCanvas,
    )).not.toThrow();
    expect(strictDrawImage).toHaveBeenCalledTimes(2);
  });

  it('renderSelectionToCanvas 在完整合成后按取整选区裁剪输出', () => {
    const ctx = makeCtx();
    const { createCanvas, canvases } = makeCanvasFactory(ctx);
    const out = renderSelectionToCanvas({
      base: { fake: true } as unknown as CanvasImageSource,
      width: 200, height: 100,
      annotations: [],
      selection: { x: 10.4, y: 20.6, w: 50.2, h: 30.1 },
      createCanvas,
    });
    expect(canvases.map((c) => [c.width, c.height])).toEqual([[200, 100], [50, 30]]);
    expect(ctx.drawImage).toHaveBeenLastCalledWith(canvases[0], 10, 21, 50, 30, 0, 0, 50, 30);
    expect(out.width).toBe(50);
  });

  it('canvasToBlob 返回 PNG Blob，null 时 reject', async () => {
    const ok = { toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['ok'])) } as unknown as HTMLCanvasElement;
    expect((await canvasToBlob(ok)).size).toBe(2);
    const bad = { toBlob: (cb: (b: Blob | null) => void) => cb(null) } as unknown as HTMLCanvasElement;
    await expect(canvasToBlob(bad)).rejects.toThrow('toBlob failed');
  });
});
