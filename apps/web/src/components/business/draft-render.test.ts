import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { drawStrokes, renderDraftSnapshot } from './draft-render';

/**
 * 草稿渲染纯函数：`drawStrokes` 与 `renderDraftSnapshot`。
 *
 * jsdom 没有 canvas 2d 实现，`getContext` 返回 null、`toDataURL` 未实现 ——
 * 这里用记录型 stub 顶替 ctx，只断言「画了哪些调用」与「导出的 data URL / 质量参数」。
 */

interface CtxRecord {
  ops: string[];
  calls: Array<{ op: string; args: unknown[] }>;
  fills: string[];
  /** 每次 fill() 时的 fillStyle —— 用于钉住「填充用的不是铺底白色」 */
  fillStylesAtFill: string[];
  lineWidths: number[];
  /** 每次 setLineDash 的节拍（空数组 = 实线） */
  dashes: number[][];
  /** 每次 stroke() 时的 strokeStyle —— 用于钉住「彩色笔迹不污染下一条」 */
  strokeStylesAtStroke: string[];
}

function makeCtx(): { ctx: CanvasRenderingContext2D; rec: CtxRecord } {
  const rec: CtxRecord = { ops: [], calls: [], fills: [], fillStylesAtFill: [], lineWidths: [], dashes: [], strokeStylesAtStroke: [] };
  let fillStyle = '#000';
  let strokeStyle = '';
  const push = (op: string) => (...args: unknown[]) => {
    rec.ops.push(op);
    rec.calls.push({ op, args });
  };
  const ctx = {
    beginPath: push('begin'),
    arc: push('arc'),
    moveTo: push('move'),
    quadraticCurveTo: push('quad'),
    lineTo: push('line'),
    stroke: (...args: unknown[]) => {
      rec.ops.push('stroke');
      rec.calls.push({ op: 'stroke', args });
      rec.strokeStylesAtStroke.push(strokeStyle);
    },
    fill: (...args: unknown[]) => {
      rec.ops.push('fill');
      rec.calls.push({ op: 'fill', args });
      rec.fillStylesAtFill.push(fillStyle);
    },
    fillRect: push('fillRect'),
    drawImage: push('drawImage'),
    scale: push('scale'),
    translate: push('translate'),
    rotate: push('rotate'),
    save: push('save'),
    restore: push('restore'),
    fillText: push('fillText'),
    measureText: (s: string) => ({ width: s.length * 8 }),
    font: '',
    textBaseline: 'top',
    setLineDash: (segs: number[]) => { rec.dashes.push([...(segs ?? [])]); },
    lineCap: 'butt',
    lineJoin: 'miter',
    set lineWidth(v: number) { rec.lineWidths.push(v); },
    get lineWidth() { return rec.lineWidths[rec.lineWidths.length - 1] ?? 1; },
    set fillStyle(v: string) { fillStyle = v; rec.fills.push(v); },
    get fillStyle() { return fillStyle; },
    set strokeStyle(v: string) { strokeStyle = v; },
    get strokeStyle() { return strokeStyle; },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, rec };
}

describe('drawStrokes', () => {
  it('drawStrokes 画单点/多点为路径', () => {
    const { ctx, rec } = makeCtx();
    drawStrokes(ctx, [{ points: [{ x: 1, y: 2, pressure: 1 }], size: 10 }]);
    expect(rec.ops).toEqual(['begin', 'arc', 'fill']);
    rec.ops.length = 0;
    drawStrokes(ctx, [{ points: [{ x: 0, y: 0, pressure: 1 }, { x: 1, y: 1, pressure: 1 }], size: 2 }]);
    expect(rec.ops).toContain('stroke');
  });

  it('单点按 size/2 画实心圆点', () => {
    const { ctx, rec } = makeCtx();
    drawStrokes(ctx, [{ points: [{ x: 5, y: 6, pressure: 1 }], size: 10 }]);
    expect(rec.calls.find((c) => c.op === 'arc')?.args).toEqual([5, 6, 5, 0, Math.PI * 2]);
    expect(rec.lineWidths).toContain(10);
  });

  it('多点用「相邻中点」二次贝塞尔串线，末点直线收尾', () => {
    const { ctx, rec } = makeCtx();
    drawStrokes(ctx, [{
      points: [
        { x: 0, y: 0, pressure: 1 },
        { x: 10, y: 0, pressure: 1 },
        { x: 10, y: 10, pressure: 1 },
      ],
      size: 2,
    }]);
    expect(rec.ops).toEqual(['begin', 'move', 'quad', 'line', 'stroke']);
    expect(rec.calls.find((c) => c.op === 'quad')?.args).toEqual([10, 0, 10, 5]);
    expect(rec.calls.find((c) => c.op === 'line')?.args).toEqual([10, 10]);
  });

  it('带圆心的正圆在轮廓之后补圆心标记', () => {
    const { ctx, rec } = makeCtx();
    drawStrokes(ctx, [{
      points: [{ x: 0, y: 0, pressure: 1 }, { x: 10, y: 0, pressure: 1 }],
      size: 2,
      center: { x: 5, y: 5, pressure: 0.5 },
    }]);
    // begin/move/line/stroke + begin/arc/fill（圆心）
    expect(rec.ops).toEqual(['begin', 'move', 'line', 'stroke', 'begin', 'arc', 'fill']);
    expect(rec.calls.filter((c) => c.op === 'arc').map((c) => c.args)).toEqual([[5, 5, 3, 0, Math.PI * 2]]);
  });

  it('圆心/中点标记用浅灰填充，不与笔迹同色，且画完还原 fillStyle', () => {
    const { ctx, rec } = makeCtx();
    ctx.fillStyle = '#333'; // 调用方按主题设的墨色
    drawStrokes(ctx, [{
      points: [{ x: 0, y: 0, pressure: 1 }, { x: 10, y: 0, pressure: 1 }],
      size: 2,
      color: '#dc2626', // 彩色笔迹也不该把圆心点染红
      center: { x: 5, y: 5, pressure: 0.5 },
    }]);
    // 唯一一次 fill 是圆心点，固定浅灰（不被彩色笔迹染红）
    expect(rec.fillStylesAtFill).toEqual(['#9C8D80']);
    // 浅灰画完后 drawStrokes 收尾把 fillStyle 还原到底色，不外溢
    expect(ctx.fillStyle).toBe('#333');
  });

  it('空笔画数组什么都不画', () => {
    const { ctx, rec } = makeCtx();
    drawStrokes(ctx, []);
    expect(rec.ops).toEqual([]);
  });

  it('彩色笔迹用自己的颜色描线，下一条默认笔迹回到底色（不串色）', () => {
    const { ctx, rec } = makeCtx();
    ctx.strokeStyle = '#333'; // 白板按主题设的墨色
    const line = (y: number) => ({
      points: [{ x: 0, y, pressure: 1 }, { x: 10, y, pressure: 1 }],
      size: 2,
    });
    drawStrokes(ctx, [{ ...line(0), color: '#dc2626' }, line(10)]);
    expect(rec.strokeStylesAtStroke).toEqual(['#dc2626', '#333']);
  });

  it('虚线按线宽算节拍；实线笔迹与画完后都回到实线（不把虚线带给上层预览）', () => {
    const { ctx, rec } = makeCtx();
    const line = (y: number) => ({
      points: [{ x: 0, y, pressure: 1 }, { x: 10, y, pressure: 1 }],
      size: 2,
    });
    drawStrokes(ctx, [{ ...line(0), dash: true }, line(10)]);
    // 第一条虚线节拍 = [size×3, size×2]；第二条实线清空；画完再复位一次
    expect(rec.dashes).toEqual([[6, 4], [], []]);
  });
});

describe('renderDraftSnapshot', () => {
  let rec: CtxRecord;
  let ctx: CanvasRenderingContext2D;
  let dataUrls: Array<{ type: string; quality: number | undefined }>;
  let sizes: Array<{ w: number; h: number }>;
  let dataUrlResult = 'data:image/jpeg;base64,AAA';

  beforeEach(() => {
    const made = makeCtx();
    ctx = made.ctx;
    rec = made.rec;
    dataUrls = [];
    sizes = [];
    dataUrlResult = 'data:image/jpeg;base64,AAA';

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
      this: HTMLCanvasElement,
      type?: string,
      quality?: number,
    ) {
      dataUrls.push({ type: type ?? '', quality });
      sizes.push({ w: this.width, h: this.height });
      return dataUrlResult;
    });
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('空内容返回 null', async () => {
    expect(await renderDraftSnapshot({ strokes: [], images: [], width: 100, height: 100 })).toBeNull();
  });

  it('只有贴图也算有内容（不返回 null）', async () => {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);

    const out = await renderDraftSnapshot({
      strokes: [], images: [{ id: 'i1', src: '/assets/x.png', x: 10, y: 20, w: 100, h: 60 }],
      width: 400, height: 300,
    });
    expect(out).toBe('data:image/jpeg;base64,AAA');
    expect(rec.calls.find((c) => c.op === 'drawImage')?.args).toEqual([expect.any(Object), 10, 20, 100, 60]);
  });

  it('旋转贴图按中心 rotate 后绘制（与页面 DOM transform 同口径）', async () => {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);

    await renderDraftSnapshot({
      strokes: [],
      images: [{ id: 'i1', src: '/assets/x.png', x: 10, y: 20, w: 100, h: 60, angle: Math.PI / 2 }],
      width: 400, height: 300,
    });
    expect(rec.calls.find((c) => c.op === 'translate')?.args).toEqual([60, 50]);
    expect(rec.calls.find((c) => c.op === 'rotate')?.args).toEqual([Math.PI / 2]);
    expect(rec.calls.find((c) => c.op === 'drawImage')?.args).toEqual([expect.any(Object), -50, -30, 100, 60]);
    expect(rec.ops).toContain('restore');
  });

  it('白底 + JPEG + 默认质量 0.85', async () => {
    const out = await renderDraftSnapshot({
      strokes: [{ points: [{ x: 0, y: 0, pressure: 1 }], size: 10 }],
      images: [], width: 400, height: 300,
    });
    expect(out).toBe('data:image/jpeg;base64,AAA');
    // 先铺白底，再按原尺寸画（400×300 不超 1600 → scale = 1）
    expect(rec.ops.slice(0, 2)).toEqual(['fillRect', 'scale']);
    expect(rec.calls[0].args).toEqual([0, 0, 400, 300]);
    expect(rec.calls[1].args).toEqual([1, 1]);
    expect(rec.fills[0]).toBe('#fff');
    // 铺底之后画笔画必须换回墨色，否则单点填充就是白点（白底上看不见）
    expect(rec.fillStylesAtFill).toEqual(['#000']);
    expect(dataUrls).toEqual([{ type: 'image/jpeg', quality: 0.85 }]);
    expect(sizes[0]).toEqual({ w: 400, h: 300 });
  });

  it('单点笔迹在白底之上用墨色填充', async () => {
    await renderDraftSnapshot({
      strokes: [{ points: [{ x: 5, y: 6, pressure: 1 }], size: 10 }],
      images: [], width: 100, height: 100,
    });
    const fillIdx = rec.ops.indexOf('fill');
    expect(fillIdx).toBeGreaterThan(rec.ops.indexOf('fillRect'));
    expect(rec.fillStylesAtFill).toEqual(['#000']);
  });

  it('正圆的圆心点用浅灰填充（不是白底残留，也不抢眼）', async () => {
    await renderDraftSnapshot({
      strokes: [{
        points: [{ x: 0, y: 0, pressure: 1 }, { x: 10, y: 0, pressure: 1 }],
        size: 2,
        center: { x: 5, y: 5, pressure: 0.5 },
      }],
      images: [], width: 100, height: 100,
    });
    // 唯一一次 fill 是圆心点（轮廓走 stroke），固定浅灰
    expect(rec.fillStylesAtFill).toEqual(['#9C8D80']);
  });

  it('画板尺寸为 0 时返回 null（不产出 1×1 白图）', async () => {
    const strokes = [{ points: [{ x: 0, y: 0, pressure: 1 }], size: 10 }];
    expect(await renderDraftSnapshot({ strokes, images: [], width: 0, height: 300 })).toBeNull();
    expect(await renderDraftSnapshot({ strokes, images: [], width: 400, height: 0 })).toBeNull();
    expect(dataUrls).toEqual([]);
  });

  it('画布被跨域贴图污染时返回 null 而不是抛错', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
      throw new DOMException('tainted', 'SecurityError');
    });
    const out = await renderDraftSnapshot({
      strokes: [{ points: [{ x: 0, y: 0, pressure: 1 }], size: 10 }],
      images: [], width: 100, height: 100,
    });
    expect(out).toBeNull();
  });

  it('长边超过 maxEdge 时等比缩小（默认 1600）', async () => {
    await renderDraftSnapshot({
      strokes: [{ points: [{ x: 0, y: 0, pressure: 1 }], size: 10 }],
      images: [], width: 3200, height: 1600,
    });
    expect(rec.calls[1].args).toEqual([0.5, 0.5]);
    expect(sizes[0]).toEqual({ w: 1600, h: 800 });
  });

  it('可指定 quality 与 maxEdge', async () => {
    await renderDraftSnapshot({
      strokes: [{ points: [{ x: 0, y: 0, pressure: 1 }], size: 10 }],
      images: [], width: 2000, height: 1000, maxEdge: 500, quality: 0.7,
    });
    expect(rec.calls[1].args).toEqual([0.25, 0.25]);
    expect(sizes[0]).toEqual({ w: 500, h: 250 });
    expect(dataUrls).toEqual([{ type: 'image/jpeg', quality: 0.7 }]);
  });

  it('贴图解码失败时跳过该图，仍导出笔迹', async () => {
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) { queueMicrotask(() => this.onerror?.()); }
    }
    vi.stubGlobal('Image', BrokenImage as unknown as typeof Image);

    const out = await renderDraftSnapshot({
      strokes: [{ points: [{ x: 0, y: 0, pressure: 1 }], size: 10 }],
      images: [{ id: 'i1', src: '/assets/broken.png', x: 0, y: 0, w: 10, h: 10 }],
      width: 100, height: 100,
    });
    expect(out).toBe('data:image/jpeg;base64,AAA');
    expect(rec.ops).not.toContain('drawImage');
  });

  it('只有文本也算有内容，并按行绘制', async () => {
    const out = await renderDraftSnapshot({
      strokes: [], images: [],
      texts: [{ x: 10, y: 20, w: 100, text: '第一行\n第二行' }],
      width: 400, height: 300,
    });
    expect(out).toBe('data:image/jpeg;base64,AAA');
    expect(rec.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]))
      .toEqual(['第一行', '第二行']);
  });

  it('文本为空字符串时不产生 fillText', async () => {
    await renderDraftSnapshot({
      strokes: [], images: [],
      texts: [{ x: 0, y: 0, w: 100, text: '   ' }],
      width: 100, height: 100,
    });
    expect(rec.calls.some((c) => c.op === 'fillText')).toBe(false);
  });
});
