import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MutableRefObject } from 'react';
import { cleanup, render, fireEvent, waitFor } from '@testing-library/react';
import { DraftWhiteboard } from './DraftWhiteboard';
import { rotateHandleFor } from './draft-rotate-handle';
import { clearDraft, getDraft, getDraftImages, getDraftTexts, setDraftImages } from './draft-store';
import { beginImageDrag } from './draft-image-drag';

/**
 * 草稿白板「选中」工具的起手判定回归测试。
 *
 * 背景：选中工具的起手容差曾与橡皮共用（墨迹半宽之外再放宽 8px，手写笔 2px 线宽即 10px）。
 * 手写笔迹短促密集，贴着笔画 10px 以内起手拖框会被判成「抓住这条笔画」，
 * 整个手势变成拖动那条笔画——框选矩形根本不出现，一条笔迹也框不住。
 */

interface RectRec { x: number; y: number; w: number; h: number; dashed: boolean }
interface ArcRec { x: number; y: number; r: number }
interface PathRec { points: Array<{ x: number; y: number }>; dashed: boolean }

let rects: RectRec[] = [];
let arcs: ArcRec[] = [];
let paths: PathRec[] = [];
let texts: string[] = [];
let dash: number[] = [];
let transforms: number[][] = [];
/** 图形光标颜色检测读取的像素（[r,g,b,a]），用例里可改它模拟指针下方颜色 */
let sampledRgba: number[] = [0, 0, 0, 0];

beforeEach(() => {
  rects = [];
  arcs = [];
  paths = [];
  texts = [];
  dash = [];
  transforms = [];
  sampledRgba = [0, 0, 0, 0];
  clearDraft('q1');

  // jsdom 无 canvas 2d：用记录型 stub 顶替，只关心「最终重绘画了哪些虚线框/旋钮/读数」
  let curPath: Array<{ x: number; y: number }> = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    clearRect() {}, setTransform(...args: number[]) { transforms.push(args); },
    beginPath() { curPath = []; },
    arc(x: number, y: number, r: number) { arcs.push({ x, y, r }); },
    fill() {}, quadraticCurveTo() {},
    moveTo(x: number, y: number) { curPath.push({ x, y }); },
    lineTo(x: number, y: number) { curPath.push({ x, y }); },
    stroke() { if (curPath.length >= 2) paths.push({ points: curPath.slice(), dashed: dash.length > 0 }); },
    save() {}, restore() {}, fillRect() {}, fillText(text: string) { texts.push(text); },
    setLineDash(segs: number[]) { dash = segs ?? []; },
    strokeRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, dashed: dash.length > 0 });
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) out.set(sampledRgba, i * 4);
      return { data: out } as ImageData;
    },
  }) as unknown as CanvasRenderingContext2D);

  // jsdom 未实现指针捕获 / ResizeObserver
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => {}, configurable: true });
  Object.defineProperty(Element.prototype, 'releasePointerCapture', { value: () => {}, configurable: true });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
    class { observe() {} disconnect() {} };
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); cleanup(); });

/** 渲染白板，返回 canvas 与容器（jsdom 的 getBoundingClientRect 全 0 → clientX/Y 即画布坐标） */
function setup() {
  const { container } = render(<DraftWhiteboard questionId="q1" />);
  const canvas = container.querySelector('canvas')!;
  return { container, canvas };
}

/** 用画笔写一条水平线 */
function penLine(canvas: Element, y: number) {
  fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: y });
  fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: y });
  fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: y });
}

/** 用矩形工具画 (100,100)-(200,160) */
function rectShape(container: Element, canvas: Element) {
  pickTool(container, '矩形');
  fireEvent.pointerDown(canvas, { pointerId: 17, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(canvas, { pointerId: 17, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: 160 });
  fireEvent.pointerUp(canvas, { pointerId: 17, pointerType: 'mouse', clientX: 200, clientY: 160 });
}

function pickTool(container: Element, titlePrefix: string) {
  fireEvent.click(container.querySelector(`button[title^="${titlePrefix}"]`)!);
}

/** 选中工具：从 from 拖框到 to，返回「抬起落定」那一帧画出的虚线框 */
function dragSelect(canvas: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'mouse', button: 0, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: to[0], clientY: to[1] });
  rects = []; // 只看抬起后落定那一帧（框选矩形 / 选中框都在这一帧画）
  fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'mouse', clientX: to[0], clientY: to[1] });
  return rects.filter((r) => r.dashed);
}

/** 选中框 = 笔迹包围盒外扩 4px（水平线的包围盒高 0 → 取 1 兜底，故高 9） */
const boxOf = (y: number) => ({ x: 96, y: y - 4, w: 108, h: 9, dashed: true });

describe('草稿白板：选中工具起手判定', () => {
  it('贴着笔画 6px 起手拖框：应正常框选，不该被抢成拖动笔画', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);   // 笔迹 A
    penLine(canvas, 160);   // 笔迹 B
    pickTool(container, '选中');

    // 起手点 (150,94) 距 A 只有 6px：容差宽时会被判成「抓住 A」，整个手势变成拖走 A
    const boxes = dragSelect(canvas, [150, 94], [260, 220]);

    // 拖框覆盖 A、B → 两条都该被框住，且都还在原位（不是被拖走后的位置）
    expect(boxes).toEqual(expect.arrayContaining([boxOf(100), boxOf(160)]));
  });

  it('按在笔画线上拖动：仍是移动整条笔画（收紧容差不能把「拖动」也弄丢）', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    pickTool(container, '选中');

    // 起手点 (150,100) 正压在笔迹 A 上，拖动 (100,80) → A 跟着走
    const boxes = dragSelect(canvas, [150, 100], [250, 180]);

    expect(boxes).toContainEqual({ ...boxOf(100), x: 196, y: 176 });
  });

  it('橡皮容差保持宽松：离笔画 8px 擦过仍能整条擦掉', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);

    pickTool(container, '橡皮');
    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 150, clientY: 108 });
    fireEvent.pointerUp(canvas, { pointerId: 3, pointerType: 'mouse', clientX: 150, clientY: 108 });

    // 回到选中工具，从空白处框住整片：只剩 B，A 已被擦掉
    pickTool(container, '选中');
    const boxes = dragSelect(canvas, [50, 50], [300, 300]);

    expect(boxes).toEqual(expect.arrayContaining([boxOf(160)]));
    expect(boxes).not.toEqual(expect.arrayContaining([boxOf(100)]));
  });
});

describe('草稿白板：键盘微移与工具快捷键', () => {
  const undoKey = () => fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
  const redoKey = (init: { ctrlKey?: boolean; metaKey?: boolean } = { ctrlKey: true }) =>
    fireEvent.keyDown(document, { key: 'r', ...init });
  const press = (key: string, init: Record<string, unknown> = {}) => fireEvent.keyDown(document.body, { key, ...init });
  const toolPressed = (container: Element, titlePrefix: string) =>
    container.querySelector(`button[title^="${titlePrefix}"]`)!.getAttribute('aria-pressed') === 'true';

  function selectAll(canvas: Element, container: Element) {
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);
  }

  it('选中后方向键每次移动 1px（四向）', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    selectAll(canvas, container);
    const pts = () => getDraft('q1')[0].points;

    press('ArrowLeft');
    expect(pts()[0]).toMatchObject({ x: 99, y: 100 });
    expect(pts()[1]).toMatchObject({ x: 199, y: 100 });
    press('ArrowUp');
    expect(pts()[0]).toMatchObject({ x: 99, y: 99 });
    press('ArrowRight');
    expect(pts()[0]).toMatchObject({ x: 100, y: 99 });
    press('ArrowDown');
    expect(pts()[0]).toMatchObject({ x: 100, y: 100 });
  });

  it('方向键微移可撤销、Ctrl/Cmd+R 重做', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    selectAll(canvas, container);
    press('ArrowLeft');
    expect(getDraft('q1')[0].points[0].x).toBe(99);

    undoKey();
    expect(getDraft('q1')[0].points[0].x).toBe(100);
    redoKey({ ctrlKey: true });
    expect(getDraft('q1')[0].points[0].x).toBe(99);

    undoKey();
    redoKey({ metaKey: true });
    expect(getDraft('q1')[0].points[0].x).toBe(99);
  });

  it('按住方向键连发只记一步：撤销一次回到微移前', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    selectAll(canvas, container);

    press('ArrowRight');
    press('ArrowRight', { repeat: true });
    press('ArrowRight', { repeat: true });
    expect(getDraft('q1')[0].points[0].x).toBe(103);

    undoKey();
    expect(getDraft('q1')[0].points[0].x).toBe(100);
  });

  it('没有选区时方向键不拦截页面滚动', () => {
    const { canvas } = setup();
    penLine(canvas, 100);
    const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(canvas).toBeTruthy();
  });

  it('B/A/X/T/C/E/S/R/D 切换对应工具，输入框内不抢按键', () => {
    const { container } = setup();
    expect(toolPressed(container, '手写笔')).toBe(true);

    press('x');
    expect(toolPressed(container, '直线')).toBe(true);
    press('r');
    expect(toolPressed(container, '矩形')).toBe(true);
    press('c');
    expect(toolPressed(container, '椭圆')).toBe(true);
    press('e');
    expect(toolPressed(container, '橡皮')).toBe(true);
    press('d');
    expect(toolPressed(container, '点（')).toBe(true);
    press('s');
    expect(toolPressed(container, '三角形')).toBe(true);
    press('t');
    expect(toolPressed(container, '文本')).toBe(true);
    press('a');
    expect(toolPressed(container, '选中')).toBe(true);
    press('b');
    expect(toolPressed(container, '手写笔')).toBe(true);

    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 't' });
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    expect(toolPressed(container, '手写笔')).toBe(true);
    input.remove();
  });
});

describe('草稿白板：撤销 / 重做', () => {
  const undoKey = () => fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
  const redoKey = () => fireEvent.keyDown(document, { key: 'z', ctrlKey: true, shiftKey: true });

  it('Ctrl+Z 撤销一笔、Ctrl+Shift+Z 重做', () => {
    const { canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);
    expect(getDraft('q1')).toHaveLength(2);

    undoKey();
    expect(getDraft('q1')).toHaveLength(1);
    redoKey();
    expect(getDraft('q1')).toHaveLength(2);
  });

  it('Ctrl+Y 也能重做', () => {
    const { canvas } = setup();
    penLine(canvas, 100);
    undoKey();
    fireEvent.keyDown(document, { key: 'y', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(1);
  });

  it('手写笔抬手事件丢失后画下一笔：两笔各记一步，撤销只退后一笔', () => {
    // 回归：fit 模式原先只在 scroll-y 分支落笔前收尾上一笔。手写笔离开感应区时 pointerup 可能丢失，
    // 上一笔留在 strokesRef 却没进历史，与下一笔合成同一个快照 —— 一次撤销把画板另一头的那笔也退掉。
    const { canvas } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 7, pointerType: 'pen', button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(canvas, { pointerId: 7, pointerType: 'pen', buttons: 1, clientX: 160, clientY: 90 });
    fireEvent.pointerMove(canvas, { pointerId: 7, pointerType: 'pen', buttons: 1, clientX: 220, clientY: 60 });
    // 抬手事件丢失（真实手写笔离开感应区时会出现）：不派发 pointerUp

    fireEvent.pointerDown(canvas, { pointerId: 7, pointerType: 'pen', button: 0, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(canvas, { pointerId: 7, pointerType: 'pen', buttons: 1, clientX: 180, clientY: 340 });
    fireEvent.pointerUp(canvas, { pointerId: 7, pointerType: 'pen', clientX: 180, clientY: 340 });
    expect(getDraft('q1')).toHaveLength(2);

    undoKey();
    expect(getDraft('q1')).toHaveLength(1); // 只退后一笔，另一头那笔还在
    undoKey();
    expect(getDraft('q1')).toHaveLength(0);
  });

  it('一次橡皮划过擦掉两条，撤销一次全部回来', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);
    pickTool(container, '橡皮');

    fireEvent.pointerDown(canvas, { pointerId: 4, pointerType: 'mouse', button: 0, clientX: 150, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 4, pointerType: 'mouse', buttons: 1, clientX: 150, clientY: 160 });
    fireEvent.pointerUp(canvas, { pointerId: 4, pointerType: 'mouse', clientX: 150, clientY: 160 });
    expect(getDraft('q1')).toHaveLength(0);

    undoKey();
    expect(getDraft('q1')).toHaveLength(2);
  });

  it('橡皮拖拽途中按 Ctrl+Z 不撤销（抬手记一步后才生效）', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    pickTool(container, '橡皮');

    // 按下即擦掉这一条，但手势还在进行中（没有 pointerup）
    fireEvent.pointerDown(canvas, { pointerId: 7, pointerType: 'mouse', button: 0, clientX: 150, clientY: 100 });
    expect(getDraft('q1')).toHaveLength(0);

    undoKey();
    expect(getDraft('q1')).toHaveLength(0); // 手势进行中：撤销被忽略，不会把这一批笔画整批恢复

    fireEvent.pointerUp(canvas, { pointerId: 7, pointerType: 'mouse', clientX: 150, clientY: 100 });
    undoKey();
    expect(getDraft('q1')).toHaveLength(1); // 抬手记了一步，撤销回到擦除前
  });

  it('橡皮擦除被第二指触发的两指平移打断：擦除仍记一步，再写一笔后撤销回到擦除后态', () => {
    // 回归：scroll-y 下第二指（手掌误触）进入平移会清掉 eraserActiveRef，
    // 旧 pointerup 只在 active 为真时才冲历史，这次擦除永远不入栈；下一笔的 pushHistory 把擦除前后合成一个快照，
    // 撤销一次会直接复活已擦掉的内容。
    const { container } = render(<DraftWhiteboard questionId="q1" scrollMode="scroll-y" />);
    const canvas = container.querySelector('canvas')!;
    penLine(canvas, 100);
    penLine(canvas, 160);
    pickTool(container, '橡皮');

    fireEvent.pointerDown(canvas, { pointerId: 11, pointerType: 'touch', button: 0, clientX: 150, clientY: 100 });
    expect(getDraft('q1')).toHaveLength(1);
    // 手掌落下：两指齐下进入平移，打断橡皮
    fireEvent.pointerDown(canvas, { pointerId: 12, pointerType: 'touch', button: 0, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(canvas, { pointerId: 11, pointerType: 'touch', buttons: 1, clientX: 150, clientY: 120 });
    fireEvent.pointerUp(canvas, { pointerId: 11, pointerType: 'touch', clientX: 150, clientY: 120 });
    fireEvent.pointerUp(canvas, { pointerId: 12, pointerType: 'touch', clientX: 300, clientY: 300 });
    expect(getDraft('q1')).toHaveLength(1);

    pickTool(container, '手写笔');
    penLine(canvas, 200);
    expect(getDraft('q1')).toHaveLength(2);

    undoKey();
    expect(getDraft('q1')).toHaveLength(1); // 回到擦除后的 1 条，不是擦除前的 2 条
  });

  it('scroll-y 两指平移打断手写笔：已拖出的笔迹单独记一步，再写一笔后撤销只退后一笔', () => {
    // 复核 code-review 报的「平移取消路径保留多点笔迹却不入历史」：落笔入口的 settleInterruptedStroke
    // 会先收尾上一笔（多点→finishPenStroke 记一步），平移分支拿到的 drawingRef 已是 false。
    const { container } = render(<DraftWhiteboard questionId="q1" scrollMode="scroll-y" />);
    const canvas = container.querySelector('canvas')!;
    // 第一根手指画一条多点笔迹（不抬手）
    fireEvent.pointerDown(canvas, { pointerId: 11, pointerType: 'touch', button: 0, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(canvas, { pointerId: 11, pointerType: 'touch', buttons: 1, clientX: 160, clientY: 90 });
    fireEvent.pointerMove(canvas, { pointerId: 11, pointerType: 'touch', buttons: 1, clientX: 220, clientY: 60 });
    // 第二根手指落下触发两指平移，打断第一笔（落笔入口的 settleInterruptedStroke 先收尾第一笔）
    fireEvent.pointerDown(canvas, { pointerId: 12, pointerType: 'touch', button: 0, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(canvas, { pointerId: 11, pointerType: 'touch', clientX: 220, clientY: 60 });
    fireEvent.pointerUp(canvas, { pointerId: 12, pointerType: 'touch', clientX: 300, clientY: 300 });
    expect(getDraft('q1')).toHaveLength(1); // 第一笔保留且已入历史

    penLine(canvas, 200); // 再写一笔
    expect(getDraft('q1')).toHaveLength(2);
    undoKey();
    expect(getDraft('q1')).toHaveLength(1); // 只退后一笔，第一笔还在（若未入历史会两笔一起退掉）
  });

  it('橡皮抬手事件丢失后写下一笔：擦除单独记一步，撤销不会复活已擦内容', () => {
    // 与「手写笔抬手丢失」同源：橡皮 pointerup 没到，擦除状态只在内存未入栈；
    // 下一次落笔必须先把脏橡皮手势冲成一步，否则和下一笔合成同一快照，撤销越级回到擦除前。
    const { container, canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);
    pickTool(container, '橡皮');

    fireEvent.pointerDown(canvas, { pointerId: 4, pointerType: 'pen', button: 0, clientX: 150, clientY: 100 });
    expect(getDraft('q1')).toHaveLength(1);
    // 抬手事件丢失，不派发 pointerUp

    pickTool(container, '手写笔');
    penLine(canvas, 200);
    expect(getDraft('q1')).toHaveLength(2);

    undoKey();
    expect(getDraft('q1')).toHaveLength(1); // 回到擦除后的 1 条
  });

  it('贴图缩放手势进行中不响应撤销，手势结束才生效', () => {
    setDraftImages('q1', [{ id: 'i1', src: '/assets/x.png', x: 10, y: 20, w: 100, h: 60 }]);
    const { container, canvas } = setup();
    penLine(canvas, 200);
    pickTool(container, '选中');

    // 点选贴图（中心 60,50）→ 四角控制点出现
    fireEvent.pointerDown(canvas, { pointerId: 8, pointerType: 'mouse', button: 0, clientX: 60, clientY: 50 });
    fireEvent.pointerUp(canvas, { pointerId: 8, pointerType: 'mouse', clientX: 60, clientY: 50 });

    const corner = container.querySelector('[data-corner="se"]')!;
    expect(corner).toBeTruthy();
    fireEvent.pointerDown(corner, { pointerId: 9, clientX: 110, clientY: 80 });
    undoKey();
    expect(getDraft('q1')).toHaveLength(1); // 手势进行中：撤销被忽略

    fireEvent.pointerUp(corner, { pointerId: 9, clientX: 110, clientY: 80 });
    undoKey();
    expect(getDraft('q1')).toHaveLength(0); // 手势结束：撤销生效
  });

  it('缩放手势中手柄消失（选区被清）后撤销恢复可用', () => {
    setDraftImages('q1', [{ id: 'i1', src: '/assets/x.png', x: 10, y: 20, w: 100, h: 60 }]);
    const { container, canvas } = setup();
    penLine(canvas, 200);
    pickTool(container, '选中');

    fireEvent.pointerDown(canvas, { pointerId: 8, pointerType: 'mouse', button: 0, clientX: 60, clientY: 50 });
    fireEvent.pointerUp(canvas, { pointerId: 8, pointerType: 'mouse', clientX: 60, clientY: 50 });
    fireEvent.pointerDown(container.querySelector('[data-corner="se"]')!, { pointerId: 9, clientX: 110, clientY: 80 });

    // 第二指/手掌点空白 → 清空选区，控制点被卸载，缩放手势收不到 pointerup
    fireEvent.pointerDown(canvas, { pointerId: 10, pointerType: 'touch', button: 0, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(canvas, { pointerId: 10, pointerType: 'touch', clientX: 300, clientY: 300 });
    expect(container.querySelector('[data-corner="se"]')).toBeNull();

    undoKey();
    expect(getDraft('q1')).toHaveLength(0); // 门闩已释放，撤销不再静默失效
  });

  it('选中拖动后撤销，点坐标回到原位', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);

    fireEvent.pointerDown(canvas, { pointerId: 6, pointerType: 'mouse', button: 0, clientX: 150, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 6, pointerType: 'mouse', buttons: 1, clientX: 250, clientY: 180 });
    fireEvent.pointerUp(canvas, { pointerId: 6, pointerType: 'mouse', clientX: 250, clientY: 180 });
    expect(getDraft('q1')[0].points[0].x).toBeCloseTo(200, 5);
    expect(getDraft('q1')[0].points[0].y).toBeCloseTo(180, 5);

    undoKey();
    expect(getDraft('q1')[0].points[0].x).toBeCloseTo(100, 5);
    expect(getDraft('q1')[0].points[0].y).toBeCloseTo(100, 5);
  });

  it('拖动后回到原点不记历史：撤销直接回到上一步', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);

    // 按下笔画 → 拖出去 (+60,+40) → 又拖回起手点 → 抬手：净位移 0，不该记一步空步
    fireEvent.pointerDown(canvas, { pointerId: 8, pointerType: 'mouse', button: 0, clientX: 150, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 8, pointerType: 'mouse', buttons: 1, clientX: 210, clientY: 140 });
    fireEvent.pointerMove(canvas, { pointerId: 8, pointerType: 'mouse', buttons: 1, clientX: 150, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 8, pointerType: 'mouse', clientX: 150, clientY: 100 });

    // 最后一次真实操作是那一笔：撤销应回到空板（若记了空步，这里会剩 1 条笔迹）
    undoKey();
    expect(getDraft('q1')).toHaveLength(0);
  });

  it('清空可撤销', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    fireEvent.click(container.querySelector('button[title="清空草稿"]')!);
    expect(getDraft('q1')).toHaveLength(0);
    undoKey();
    expect(getDraft('q1')).toHaveLength(1);
  });

  it('输入框里按 Ctrl+Z 不动草稿', () => {
    const { canvas } = setup();
    penLine(canvas, 100);
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(1);
    input.remove();
  });

  it('撤销按钮初始禁用，画一笔后可用', () => {
    const { container, canvas } = setup();
    const btn = () => container.querySelector('button[aria-label^="撤销"]') as HTMLButtonElement;
    expect(btn().disabled).toBe(true);
    penLine(canvas, 100);
    expect(btn().disabled).toBe(false);
  });

  it('手写笔手势被 pointercancel / lostpointercapture 打断：每笔也各记一步，撤销只退最后一笔', () => {
    const { canvas } = setup();
    penLine(canvas, 100); // 第一笔正常抬手
    expect(getDraft('q1')).toHaveLength(1);

    // 第二笔：落笔后被系统打断（手写板驱动/系统手势接管时 pointerup 可能不来）
    fireEvent.pointerDown(canvas, { pointerId: 31, pointerType: 'pen', button: 0, clientX: 100, clientY: 160 });
    fireEvent.pointerMove(canvas, { pointerId: 31, pointerType: 'pen', buttons: 1, clientX: 180, clientY: 160 });
    fireEvent.pointerCancel(canvas, { pointerId: 31, pointerType: 'pen', clientX: 180, clientY: 160 });
    expect(getDraft('q1')).toHaveLength(2); // 笔画已落盘，不能只是画面上有、历史里没有

    // 第三笔：捕获丢失（元素被移除/被别的元素抢走），同样必须记一步
    fireEvent.pointerDown(canvas, { pointerId: 32, pointerType: 'pen', button: 0, clientX: 100, clientY: 220 });
    fireEvent.pointerMove(canvas, { pointerId: 32, pointerType: 'pen', buttons: 1, clientX: 180, clientY: 220 });
    fireEvent.lostPointerCapture(canvas, { pointerId: 32, pointerType: 'pen', clientX: 180, clientY: 220 });
    expect(getDraft('q1')).toHaveLength(3);

    undoKey();
    expect(getDraft('q1')).toHaveLength(2); // 若漏记，这一步会连带把前两笔一起退掉
    undoKey();
    expect(getDraft('q1')).toHaveLength(1);
    undoKey();
    expect(getDraft('q1')).toHaveLength(0);
  });
});

describe('草稿白板：scroll-y 陈旧指针清理（手写笔画几笔后画不了）', () => {
  const setupScrollY = () => {
    const { container } = render(<DraftWhiteboard questionId="q1" scrollMode="scroll-y" />);
    return container.querySelector('canvas')!;
  };

  const stroke = (canvas: Element, id: number, pointerType: string, y: number) => {
    fireEvent.pointerDown(canvas, { pointerId: id, pointerType, button: 0, clientX: 100, clientY: y });
    fireEvent.pointerMove(canvas, { pointerId: id, pointerType, buttons: 1, clientX: 200, clientY: y });
    fireEvent.pointerUp(canvas, { pointerId: id, pointerType, clientX: 200, clientY: y });
  };

  it('鼠标对照：同一个 pointerId 连续落笔始终正常', () => {
    const canvas = setupScrollY();
    stroke(canvas, 1, 'mouse', 100);
    stroke(canvas, 1, 'mouse', 160);
    expect(getDraft('q1')).toHaveLength(2);
  });

  it('手掌误触的指针抬起事件丢失后，手写笔后续落笔不再被吞', () => {
    const canvas = setupScrollY();
    // 手掌（touch）按下，但它的 up/cancel 永远不来：表里留下一个不属于笔尖的 pointerId
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'touch', button: 0, clientX: 50, clientY: 50 });
    stroke(canvas, 1, 'pen', 100);
    stroke(canvas, 1, 'pen', 160);
    expect(getDraft('q1')).toHaveLength(2);
  });

  it('真实两指仍是平移手势：第三指按下不起笔，两指松开后落笔恢复', () => {
    const canvas = setupScrollY();
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'touch', button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'touch', button: 0, clientX: 60, clientY: 80 });
    stroke(canvas, 4, 'touch', 120);
    expect(getDraft('q1')).toHaveLength(0); // 平移态吞掉落笔
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'touch' });
    fireEvent.pointerUp(canvas, { pointerId: 3, pointerType: 'touch' });
    stroke(canvas, 1, 'pen', 200);
    expect(getDraft('q1')).toHaveLength(1);
  });

  it('超时且没收到抬手的陈旧指针会被清掉，不阻塞后续落笔', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const canvas = setupScrollY();
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'touch', button: 0, clientX: 50, clientY: 50 });
    // up 丢失；5 秒后再落一指，旧的 touch 记录应已过期被清理
    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
    stroke(canvas, 3, 'touch', 100);
    expect(getDraft('q1')).toHaveLength(1);
  });
});

describe('草稿白板：scroll-y 固定视口 / 虚拟纸面 / 底边停画', () => {
  const renderScrollBoard = () => {
    const ro: { cb: (() => void) | null } = { cb: null };
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: () => void) { ro.cb = cb; }
      observe() {}
      disconnect() {}
    };
    const { container } = render(<DraftWhiteboard questionId="q1" scrollMode="scroll-y" />);
    const wrap = container.querySelector('.overflow-y-auto') as HTMLElement;
    const board = wrap.firstElementChild as HTMLElement;
    const canvas = wrap.querySelector('canvas')!;
    Object.defineProperty(wrap, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(wrap, 'clientHeight', { configurable: true, value: 600 });
    const viewport = () => ({
      left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
    wrap.getBoundingClientRect = viewport;
    // 固定视口 canvas（sticky）：rect 不随 scrollTop 移动，世界 y = 视口内 y + scrollTop
    canvas.getBoundingClientRect = viewport;
    // 真实滚动几何：scrollTop 夹在 [0, 纸高 - 视口高]
    let scrollTop = 0;
    Object.defineProperty(wrap, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => {
        const paperH = parseInt(board.style.height, 10) || 1200;
        scrollTop = Math.min(Math.max(0, v), Math.max(0, paperH - 600));
      },
    });
    ro.cb?.();
    return { container, wrap, board, canvas, fireResize: () => ro.cb?.() };
  };

  /** 手动 rAF 队列：用于断言贴底作画不再挂自动滚动帧 */
  function installRaf() {
    const queue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => { queue.delete(id); }));
    return {
      frame(ts: number) {
        const entries = Array.from(queue.values());
        queue.clear();
        for (const cb of entries) cb(ts);
      },
      pending: () => queue.size,
    };
  }

  it('初始为视口高 canvas + 两屏虚拟纸面；在视口底部书写不在笔尖下改纸高/位图', () => {
    const { board, canvas } = renderScrollBoard();
    expect(board.style.height).toBe('1200px');
    // canvas 随内容原生滚动（不再 sticky），与图片/文本共享同一滚动变换
    expect(canvas.className).toContain('absolute');
    expect(canvas.className).not.toContain('sticky');
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(600);
    expect(canvas.style.height).toBe('600px');

    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 520 });
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 160, clientY: 560 });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', clientX: 160, clientY: 560 });
    expect(board.style.height).toBe('1200px');
    expect(canvas.height).toBe(600);
    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraft('q1')[0].points.at(-1)?.y).toBe(560);
  });

  it('旋转手势指针划到视口底边下方：不按底边夹取，角度继续准确跟随', () => {
    const { container, canvas } = renderScrollBoard();
    pickTool(container, '直线');
    fireEvent.pointerDown(canvas, { pointerId: 31, pointerType: 'mouse', button: 0, clientX: 100, clientY: 520 });
    fireEvent.pointerMove(canvas, { pointerId: 31, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: 520 });
    fireEvent.pointerUp(canvas, { pointerId: 31, pointerType: 'mouse', clientX: 200, clientY: 520 });
    pickTool(container, '选中');
    dragSelect(canvas, [50, 450], [300, 560]);

    // 手柄在 (150,460)，枢轴 (150,520)：指针拖到视口底边下方 (350,700)
    fireEvent.pointerDown(canvas, { pointerId: 32, pointerType: 'mouse', button: 0, clientX: 150, clientY: 460 });
    fireEvent.pointerMove(canvas, { pointerId: 32, pointerType: 'mouse', buttons: 1, clientX: 350, clientY: 700 });
    fireEvent.pointerUp(canvas, { pointerId: 32, pointerType: 'mouse', clientX: 350, clientY: 700 });

    const total = Math.atan2(180, 200) - -Math.PI / 2;
    const cos = Math.cos(total);
    const sin = Math.sin(total);
    const pts = getDraft('q1')[0].points;
    expect(pts[0].x).toBeCloseTo(150 + -50 * cos, 2);
    expect(pts[0].y).toBeCloseTo(520 + -50 * sin, 2);
    expect(pts[1].x).toBeCloseTo(150 + 50 * cos, 2);
    expect(pts[1].y).toBeCloseTo(520 + 50 * sin, 2);
  });

  it('滚动后按整屏提前延长虚拟纸面占位层，canvas 位图尺寸不变；已延长的不被 resize 缩回', () => {
    const { wrap, board, canvas, fireResize } = renderScrollBoard();
    wrap.scrollTop = 120;
    fireEvent.scroll(wrap);
    expect(board.style.height).toBe('1800px');
    expect(canvas.height).toBe(600);

    fireResize();
    expect(board.style.height).toBe('1800px');
    expect(canvas.height).toBe(600);
  });

  it('画布按 scrollTop 平移绘制（setTransform）+ 世界坐标 top 随内容原生滚动，不重设 canvas 像素高度', () => {
    const { wrap, canvas } = renderScrollBoard();
    transforms = [];
    wrap.scrollTop = 120;
    fireEvent.scroll(wrap);
    const dpr = window.devicePixelRatio || 1;
    expect(transforms.at(-1)).toEqual([dpr, 0, 0, dpr, 0, -120 * dpr]);
    expect(canvas.style.top).toBe('120px');
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(600);
  });

  it('坐标换算：滚动后同一屏幕点映射到 世界 y = 视口内 y + scrollTop（基准取 wrap 而非滞后的 canvas rect）', () => {
    const { wrap, canvas } = renderScrollBoard();
    wrap.scrollTop = 200;
    fireEvent.scroll(wrap);
    // canvas 随滚动移动（或重绘滞后时 top 尚未追上），其自身 rect 会偏移；坐标换算必须稳定按 wrap 视口算
    canvas.getBoundingClientRect = () => ({
      left: 0, top: -50, right: 400, bottom: 550, width: 400, height: 600, x: 0, y: -50, toJSON: () => ({}),
    }) as DOMRect;
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 150, clientY: 120 });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', clientX: 150, clientY: 120 });
    const pts = getDraft('q1')[0].points;
    expect(pts[0]).toMatchObject({ x: 100, y: 300 });
    expect(pts.at(-1)).toMatchObject({ x: 150, y: 320 });
  });

  it('滚到下方后拖入题干图：落点按世界坐标（+scrollTop），不被视口高夹回顶部', async () => {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 400;
      naturalHeight = 300;
      set src(_v: string) { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
    const { wrap, canvas } = renderScrollBoard();
    Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 600 });
    wrap.scrollTop = 300;
    fireEvent.scroll(wrap);

    beginImageDrag({ src: '/assets/q.png', pointerId: 9, clientX: 200, clientY: 250 });
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 200, clientY: 250 });
    await waitFor(() => expect(getDraftImages('q1')).toHaveLength(1));
    const img = getDraftImages('q1')[0];
    expect(img.w).toBe(240);
    expect(img.h).toBe(180);
    // 落点世界 y = 250 + 300 = 550，图高 180 → y = 460（若用视口高 600 夹取会被夹到 420）
    expect(img.x).toBe(80);
    expect(img.y).toBe(460);
  });

  it('按住拖到视口底边并继续拖出视口：不自动滚动，笔迹停在可视底边', () => {
    const { wrap, board, canvas } = renderScrollBoard();
    const { pending } = installRaf();

    // 悬停（未按下）贴底：不启动
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: 'mouse', buttons: 0, clientX: 100, clientY: 590 });
    expect(pending()).toBe(0);
    expect(wrap.scrollTop).toBe(0);

    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'mouse', button: 0, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 100, clientY: 590 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 120, clientY: 660 });
    // 不再挂自动滚动帧，滚动条不动、纸面不在笔尖下延长
    expect(pending()).toBe(0);
    expect(wrap.scrollTop).toBe(0);
    expect(board.style.height).toBe('1200px');

    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'mouse', clientX: 120, clientY: 660 });
    const pts = getDraft('q1')[0].points;
    expect(pts.at(-1)).toMatchObject({ x: 120, y: 600 });
  });

  it('选中工具框选贴底也不自动滚动', () => {
    const { container, wrap, canvas } = renderScrollBoard();
    const { pending } = installRaf();
    pickTool(container, '选中');
    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 50, clientY: 300 });
    fireEvent.pointerMove(canvas, { pointerId: 3, pointerType: 'mouse', buttons: 1, clientX: 50, clientY: 590 });
    expect(pending()).toBe(0);
    expect(wrap.scrollTop).toBe(0);
    fireEvent.pointerUp(canvas, { pointerId: 3, pointerType: 'mouse', clientX: 50, clientY: 590 });
  });

  it('手动滚动后，新落点按实时 scrollTop 换算世界坐标（可继续向下画）', () => {
    const { wrap, canvas } = renderScrollBoard();
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 120, clientY: 590 });
    // 未滚动：拖出视口底边被夹在可视底边 600
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 130, clientY: 660 });
    expect(wrap.scrollTop).toBe(0);
    // 人手滚动露出下面的白板后，同一底边位置映射到更下方的世界坐标
    wrap.scrollTop = 150;
    fireEvent.scroll(wrap);
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 140, clientY: 590 });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', clientX: 140, clientY: 590 });
    const pts = getDraft('q1')[0].points;
    expect(pts.at(-2)).toMatchObject({ x: 130, y: 600 });
    expect(pts.at(-1)).toMatchObject({ x: 140, y: 740 });
  });

  it('直线工具：拖到视口底边下方停在底边；手动滚动后下方可继续画', () => {
    const { container, wrap, canvas } = renderScrollBoard();
    pickTool(container, '直线');
    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 100, clientY: 500 });
    fireEvent.pointerMove(canvas, { pointerId: 3, pointerType: 'mouse', buttons: 1, clientX: 180, clientY: 660 });
    fireEvent.pointerUp(canvas, { pointerId: 3, pointerType: 'mouse', clientX: 180, clientY: 660 });
    expect(wrap.scrollTop).toBe(0);
    const first = getDraft('q1')[0];
    expect(first.points[0]).toMatchObject({ x: 100, y: 500 });
    expect(first.points.at(-1)).toMatchObject({ x: 180, y: 600 });

    wrap.scrollTop = 200;
    fireEvent.scroll(wrap);
    fireEvent.pointerDown(canvas, { pointerId: 4, pointerType: 'mouse', button: 0, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(canvas, { pointerId: 4, pointerType: 'mouse', buttons: 1, clientX: 240, clientY: 590 });
    fireEvent.pointerUp(canvas, { pointerId: 4, pointerType: 'mouse', clientX: 240, clientY: 590 });
    const second = getDraft('q1')[1];
    expect(second.points.at(-1)).toMatchObject({ x: 240, y: 790 });
  });
});

describe('草稿白板：题干图拖入', () => {
  it('落在松手点、宽 60%、可撤销', async () => {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 400;
      naturalHeight = 300;
      set src(_v: string) { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);

    const { container, canvas } = setup();
    Object.defineProperty(canvas, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(canvas, 'clientHeight', { value: 600, configurable: true });
    canvas.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;

    beginImageDrag({ src: '/assets/q.png', pointerId: 7, clientX: 200, clientY: 300 });
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 200, clientY: 300 });

    await waitFor(() => expect(getDraftImages('q1')).toHaveLength(1));
    const img = getDraftImages('q1')[0];
    expect(img.src).toBe('/assets/q.png');
    expect(img.w).toBe(240);
    expect(img.h).toBe(180);
    expect(img.x).toBe(80);
    expect(img.y).toBe(210);
    expect(container.querySelector('img[alt="草稿贴图"]')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftImages('q1')).toHaveLength(0);
  });
});

describe('草稿白板：旋转', () => {
  /** 用直线工具画一条精确水平线 (100,100)-(200,100) */
  function horizontalLine(container: Element, canvas: Element) {
    pickTool(container, '直线');
    fireEvent.pointerDown(canvas, { pointerId: 5, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 5, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 5, pointerType: 'mouse', clientX: 200, clientY: 100 });
  }

  it('直线落笔带中点标记：绕端点旋转后标记跟到新中点', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    expect(getDraft('q1')[0].center).toMatchObject({ x: 150, y: 100 });

    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);
    fireEvent.pointerDown(canvas, { pointerId: 51, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 51, pointerType: 'mouse', clientX: 100, clientY: 100 });
    dragHandleAround({ x: 100, y: 100 }, { x: 150, y: 40 }, canvas, 52);

    const s = getDraft('q1')[0];
    expect(s.center).toBeDefined();
    expect(s.center!.x).toBeCloseTo(100, 3);
    expect(s.center!.y).toBeCloseTo(150, 3);
  });

  it('选中后拖旋转手柄 90°：水平线变竖直线，撤销复原', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);   // 包围盒 x 100..200 / y 100 → 手柄 (150, 40)

    fireEvent.pointerDown(canvas, { pointerId: 9, pointerType: 'mouse', button: 0, clientX: 150, clientY: 40 });
    fireEvent.pointerMove(canvas, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 250, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 9, pointerType: 'mouse', clientX: 250, clientY: 100 });

    const pts = getDraft('q1')[0].points;
    expect(pts[0].x).toBeCloseTo(150, 0);
    expect(pts[0].y).toBeCloseTo(50, 0);
    expect(pts[1].x).toBeCloseTo(150, 0);
    expect(pts[1].y).toBeCloseTo(150, 0);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    const back = getDraft('q1')[0].points;
    expect(back[0].y).toBeCloseTo(100, 5);
    expect(back[1].x).toBeCloseTo(200, 5);
  });

  it('按住 Shift 吸附 15°：拖到 20° 位置吸收到 15°', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);

    // 起手角 -90°，拖到相对 +20° 的位置（极角 -70°）
    const r = 60;
    const endX = 150 + r * Math.cos((-70 * Math.PI) / 180);
    const endY = 100 + r * Math.sin((-70 * Math.PI) / 180);
    fireEvent.pointerDown(canvas, { pointerId: 10, pointerType: 'mouse', button: 0, clientX: 150, clientY: 40 });
    fireEvent.pointerMove(canvas, { pointerId: 10, pointerType: 'mouse', buttons: 1, shiftKey: true, clientX: endX, clientY: endY });
    fireEvent.pointerUp(canvas, { pointerId: 10, pointerType: 'mouse', clientX: endX, clientY: endY });

    const a = getDraft('q1')[0].points[0];
    const b = getDraft('q1')[0].points[1];
    const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    // 起手角 -90°，拖到 -70° → 原始 20°，Shift 吸附 15° → 线的方向从 0° 变成 15°
    expect(deg).toBeCloseTo(15, 0);
  });

  /** 绕 pivot 旋转 +90°，把手柄从当前极角拖到逆时针 90° 的位置（用极坐标算落点，避免四舍五入） */
  function dragHandleAround(pivot: { x: number; y: number }, handle: { x: number; y: number }, canvas: Element, pointerId: number) {
    const r = Math.hypot(handle.x - pivot.x, handle.y - pivot.y);
    const a0 = Math.atan2(handle.y - pivot.y, handle.x - pivot.x);
    const endX = pivot.x + r * Math.cos(a0 + Math.PI / 2);
    const endY = pivot.y + r * Math.sin(a0 + Math.PI / 2);
    fireEvent.pointerDown(canvas, { pointerId, pointerType: 'mouse', button: 0, clientX: handle.x, clientY: handle.y });
    fireEvent.pointerMove(canvas, { pointerId, pointerType: 'mouse', buttons: 1, clientX: endX, clientY: endY });
    fireEvent.pointerUp(canvas, { pointerId, pointerType: 'mouse', clientX: endX, clientY: endY });
    return { endX, endY };
  }

  it('直线可点选起点当旋转中心：绕起点转 90°，起点不动', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);

    // 点起点 (100,100)：只换旋转中心，不起移动/旋转手势
    fireEvent.pointerDown(canvas, { pointerId: 11, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 11, pointerType: 'mouse', clientX: 100, clientY: 100 });
    const before = getDraft('q1')[0].points;
    expect(before[0].x).toBeCloseTo(100, 5);
    expect(before[0].y).toBeCloseTo(100, 5);
    expect(before[1].x).toBeCloseTo(200, 5);

    dragHandleAround({ x: 100, y: 100 }, { x: 150, y: 40 }, canvas, 12);

    const pts = getDraft('q1')[0].points;
    expect(pts[0].x).toBeCloseTo(100, 3); // 起点是旋转中心，不动
    expect(pts[0].y).toBeCloseTo(100, 3);
    expect(pts[1].x).toBeCloseTo(100, 3); // 终点绕起点转 90° → (100,200)
    expect(pts[1].y).toBeCloseTo(200, 3);
  });

  it('点选中心点本身不记历史（撤销撤的是那条线）', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);

    fireEvent.pointerDown(canvas, { pointerId: 13, pointerType: 'mouse', button: 0, clientX: 200, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 13, pointerType: 'mouse', clientX: 200, clientY: 100 });

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(0);
  });

  it('转过一次后中心点选择仍保留：第二次仍绕起点转', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);

    fireEvent.pointerDown(canvas, { pointerId: 14, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 14, pointerType: 'mouse', clientX: 100, clientY: 100 });
    dragHandleAround({ x: 100, y: 100 }, { x: 150, y: 40 }, canvas, 15);

    // 现在线是竖直的 (100,100)-(100,200)，手柄在 (100,74)；再绕起点转 90°
    dragHandleAround({ x: 100, y: 100 }, { x: 100, y: 40 }, canvas, 16);

    const pts = getDraft('q1')[0].points;
    expect(pts[0].x).toBeCloseTo(100, 3);
    expect(pts[0].y).toBeCloseTo(100, 3);
    expect(pts[1].x).toBeCloseTo(0, 3);   // 终点 (100,200) 绕起点再转 90° → (0,100)
    expect(pts[1].y).toBeCloseTo(100, 3);
  });

  /** 用矩形工具画 (100,100)-(200,160) —— 定义在模块级，选中/旋转两组用例共用 */

  const bboxOfPoints = (pts: { x: number; y: number }[]) => ({
    x0: Math.min(...pts.map((p) => p.x)),
    x1: Math.max(...pts.map((p) => p.x)),
    y0: Math.min(...pts.map((p) => p.y)),
    y1: Math.max(...pts.map((p) => p.y)),
  });

  it('矩形默认绕中心转 90°：包围盒以中心对换宽高', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 220]);

    // 中心 (150,130) 是默认中心；旋钮在 (150,40)
    dragHandleAround({ x: 150, y: 130 }, { x: 150, y: 40 }, canvas, 18);

    const b = bboxOfPoints(getDraft('q1')[0].points);
    expect(b.x0).toBeCloseTo(120, 0);
    expect(b.x1).toBeCloseTo(180, 0);
    expect(b.y0).toBeCloseTo(80, 0);
    expect(b.y1).toBeCloseTo(180, 0);
  });

  it('矩形可点选角点当旋转中心：绕左上角转 90°，该角不动', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 220]);

    // 点左上角 (100,100) 当中心：只换中心，不移动
    fireEvent.pointerDown(canvas, { pointerId: 19, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 19, pointerType: 'mouse', clientX: 100, clientY: 100 });
    expect(bboxOfPoints(getDraft('q1')[0].points)).toMatchObject({ x0: 100, x1: 200, y0: 100, y1: 160 });

    dragHandleAround({ x: 100, y: 100 }, { x: 150, y: 40 }, canvas, 20);

    const b = bboxOfPoints(getDraft('q1')[0].points);
    expect(b.x0).toBeCloseTo(40, 0);
    expect(b.x1).toBeCloseTo(100, 0);
    expect(b.y0).toBeCloseTo(100, 0);
    expect(b.y1).toBeCloseTo(200, 0);
  });

  it('选了角点后移动矩形：中心跟着走，再旋转仍绕那个角', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 220]);

    fireEvent.pointerDown(canvas, { pointerId: 21, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 21, pointerType: 'mouse', clientX: 100, clientY: 100 });

    // 从底边中央拖 +50,+20（该点不在任何候选点命中半径内 → 走普通移动）
    fireEvent.pointerDown(canvas, { pointerId: 22, pointerType: 'mouse', button: 0, clientX: 150, clientY: 160 });
    fireEvent.pointerMove(canvas, { pointerId: 22, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: 180 });
    fireEvent.pointerUp(canvas, { pointerId: 22, pointerType: 'mouse', clientX: 200, clientY: 180 });

    // 移动后中心应在 (150,120)，旋钮在 (200,60)
    dragHandleAround({ x: 150, y: 120 }, { x: 200, y: 60 }, canvas, 23);

    const b = bboxOfPoints(getDraft('q1')[0].points);
    expect(b.x0).toBeCloseTo(90, 0);
    expect(b.x1).toBeCloseTo(150, 0);
    expect(b.y0).toBeCloseTo(120, 0);
    expect(b.y1).toBeCloseTo(220, 0);
  });

  /** 用三角形工具画 (100,100)-(200,100)-(100,160)；重心 (133.33,120) */
  function triangleShape(container: Element, canvas: Element) {
    pickTool(container, '三角形');
    for (const [x, y] of [[100, 100], [200, 100], [100, 160]] as const) {
      fireEvent.pointerDown(canvas, { pointerId: 41, pointerType: 'mouse', button: 0, clientX: x, clientY: y });
      fireEvent.pointerUp(canvas, { pointerId: 41, pointerType: 'mouse', clientX: x, clientY: y });
    }
    fireEvent.click(container.querySelector('button[title="提交当前三角形"]')!);
  }

  it('三角形默认绕重心转 90°（不是包围盒中心）', () => {
    const { container, canvas } = setup();
    triangleShape(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 220]);

    // 重心 (133.33,120)；旋钮在包围盒中心 x=150、y0=100 上方 60 → (150,40)
    dragHandleAround({ x: 400 / 3, y: 120 }, { x: 150, y: 40 }, canvas, 24);

    const b = bboxOfPoints(getDraft('q1')[0].points);
    expect(b.x0).toBeCloseTo(100 - 20 / 3, 0);
    expect(b.x1).toBeCloseTo(100 + 160 / 3, 0);
    expect(b.y0).toBeCloseTo(120 - 100 / 3, 0);
    expect(b.y1).toBeCloseTo(120 + 200 / 3, 0);
  });

  it('三角形可点选顶点当旋转中心：绕该顶点转 90°，顶点不动', () => {
    const { container, canvas } = setup();
    triangleShape(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 220]);

    fireEvent.pointerDown(canvas, { pointerId: 25, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 25, pointerType: 'mouse', clientX: 100, clientY: 100 });

    dragHandleAround({ x: 100, y: 100 }, { x: 150, y: 40 }, canvas, 26);

    const b = bboxOfPoints(getDraft('q1')[0].points);
    expect(b.x0).toBeCloseTo(40, 0);
    expect(b.x1).toBeCloseTo(100, 0);
    expect(b.y0).toBeCloseTo(100, 0);
    expect(b.y1).toBeCloseTo(200, 0);
  });

  it('旋转中手柄随手势绕枢轴刚性旋转，不按 AABB 换边跳位', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);
    // 手柄在 (150,40)，绕中点 (150,100) 转 35°：指针从 -90° 划到 -55°
    fireEvent.pointerDown(canvas, { pointerId: 61, pointerType: 'mouse', button: 0, clientX: 150, clientY: 40 });
    const a = (-55 * Math.PI) / 180;
    arcs = [];
    fireEvent.pointerMove(canvas, { pointerId: 61, pointerType: 'mouse', buttons: 1, clientX: 150 + 60 * Math.cos(a), clientY: 100 + 60 * Math.sin(a) });
    const handles = arcs.filter((c) => c.r === 6);
    expect(handles.length).toBeGreaterThan(0);
    const h = handles[handles.length - 1];
    const rad = (35 * Math.PI) / 180;
    expect(h.x).toBeCloseTo(150 + 60 * Math.sin(rad), 1);
    expect(h.y).toBeCloseTo(100 - 60 * Math.cos(rad), 1);
    expect(h.y).toBeLessThan(100); // 旧实现 AABB 顶边越过 48 后会突然翻到下方
    fireEvent.pointerUp(canvas, { pointerId: 61, pointerType: 'mouse', clientX: 150 + 60 * Math.cos(a), clientY: 100 + 60 * Math.sin(a) });
  });

  it('旋转角增量累计：连续转 270° 读数不翻号', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);
    fireEvent.pointerDown(canvas, { pointerId: 62, pointerType: 'mouse', button: 0, clientX: 150, clientY: 40 });
    texts = [];
    // 顺时针依次划到右/下/左（相对枢轴 0°→90°→180°），累计 +270°
    for (const [x, y] of [[210, 100], [150, 160], [90, 100]] as const) {
      fireEvent.pointerMove(canvas, { pointerId: 62, pointerType: 'mouse', buttons: 1, clientX: x, clientY: y });
    }
    expect(texts).toContain('270°');
    fireEvent.pointerUp(canvas, { pointerId: 62, pointerType: 'mouse', clientX: 90, clientY: 100 });
  });

  it('按下未拖动（≤3px）不算旋转：预览还原且不记历史', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);
    fireEvent.pointerDown(canvas, { pointerId: 63, pointerType: 'mouse', button: 0, clientX: 150, clientY: 40 });
    fireEvent.pointerMove(canvas, { pointerId: 63, pointerType: 'mouse', buttons: 1, clientX: 152, clientY: 41 });
    arcs = [];
    fireEvent.pointerUp(canvas, { pointerId: 63, pointerType: 'mouse', clientX: 152, clientY: 41 });
    // 落定后手柄回到原位（未拖动旋转）
    const handles = arcs.filter((c) => c.r === 6);
    expect(handles.length).toBeGreaterThan(0);
    expect(handles[handles.length - 1].x).toBeCloseTo(150, 1);
    expect(handles[handles.length - 1].y).toBeCloseTo(40, 1);
    // 没记旋转步：撤销一次直接撤掉画线
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(0);
  });

  it('旋转结束后单条直线选中框随线段朝向（画斜框，不再画轴对齐大 AABB）', () => {
    const { container, canvas } = setup();
    horizontalLine(container, canvas);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 200]);
    fireEvent.pointerDown(canvas, { pointerId: 64, pointerType: 'mouse', button: 0, clientX: 150, clientY: 40 });
    const a = (-60 * Math.PI) / 180; // 起点 -90° → -60°，转 +30°
    fireEvent.pointerMove(canvas, { pointerId: 64, pointerType: 'mouse', buttons: 1, clientX: 150 + 60 * Math.cos(a), clientY: 100 + 60 * Math.sin(a) });
    rects = [];
    paths = [];
    fireEvent.pointerUp(canvas, { pointerId: 64, pointerType: 'mouse', clientX: 150 + 60 * Math.cos(a), clientY: 100 + 60 * Math.sin(a) });
    expect(rects.filter((r) => r.dashed)).toHaveLength(0);
    const dashedPaths = paths.filter((p) => p.dashed && p.points.length >= 4);
    expect(dashedPaths.length).toBeGreaterThan(0);
    const frame = dashedPaths[dashedPaths.length - 1].points;
    const edge = { x: frame[1].x - frame[0].x, y: frame[1].y - frame[0].y };
    expect(Math.abs(edge.x)).toBeGreaterThan(1);
    expect(Math.abs(edge.y)).toBeGreaterThan(1);
  });

  it('贴图默认绕中心转 90°：angle 变化，撤销复原', () => {
    setDraftImages('q1', [{ id: 'i1', src: '/assets/x.png', x: 100, y: 100, w: 200, h: 100 }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    // 点选贴图：中心 (200,150)；包围盒 x100..300 / y100..200 → 旋转手柄 (200,42)
    fireEvent.pointerDown(canvas, { pointerId: 31, pointerType: 'mouse', button: 0, clientX: 200, clientY: 150 });
    fireEvent.pointerUp(canvas, { pointerId: 31, pointerType: 'mouse', clientX: 200, clientY: 150 });

    dragHandleAround({ x: 200, y: 150 }, { x: 200, y: 42 }, canvas, 32);

    const im = getDraftImages('q1')[0];
    expect(im.angle).toBeCloseTo(Math.PI / 2, 3);
    expect(im.x + im.w / 2).toBeCloseTo(200, 3);
    expect(im.y + im.h / 2).toBeCloseTo(150, 3);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftImages('q1')[0].angle ?? 0).toBe(0);
  });

  it('贴图可点选左上角当旋转中心：绕该角转 90°，该角不动', () => {
    setDraftImages('q1', [{ id: 'i1', src: '/assets/x.png', x: 100, y: 100, w: 200, h: 100 }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    fireEvent.pointerDown(canvas, { pointerId: 33, pointerType: 'mouse', button: 0, clientX: 200, clientY: 150 });
    fireEvent.pointerUp(canvas, { pointerId: 33, pointerType: 'mouse', clientX: 200, clientY: 150 });

    // 点按左上角缩放控制点（不拖动）→ 选它当旋转中心
    const nw = container.querySelector('[data-corner="nw"]')!;
    fireEvent.pointerDown(nw, { pointerId: 34, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(nw, { pointerId: 34, pointerType: 'mouse', clientX: 100, clientY: 100 });

    dragHandleAround({ x: 100, y: 100 }, { x: 200, y: 42 }, canvas, 35);

    const im = getDraftImages('q1')[0];
    expect(im.angle).toBeCloseTo(Math.PI / 2, 3);
    // 原中心 (200,150) 绕左上角 (100,100) 转 +90° → (50,200)
    expect(im.x + im.w / 2).toBeCloseTo(50, 3);
    expect(im.y + im.h / 2).toBeCloseTo(200, 3);
  });
});

describe('草稿白板：贴图缩放时选中层实时重绘', () => {
  it('拖动贴图角点缩放过程中 canvas 选中框按新尺寸重画（旧框不留残影）', () => {
    setDraftImages('q1', [{ id: 'i1', src: '/assets/x.png', x: 10, y: 20, w: 100, h: 60 }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    fireEvent.pointerDown(canvas, { pointerId: 71, pointerType: 'mouse', button: 0, clientX: 60, clientY: 50 });
    fireEvent.pointerUp(canvas, { pointerId: 71, pointerType: 'mouse', clientX: 60, clientY: 50 });

    const corner = container.querySelector('[data-corner="se"]')!;
    fireEvent.pointerDown(corner, { pointerId: 72, clientX: 110, clientY: 80 });
    rects = [];
    fireEvent.pointerMove(corner, { pointerId: 72, clientX: 140, clientY: 80 });
    // 宽 100→130、高 60→78；选中虚线框外扩 2px → x=8 y=18 w=134 h=82
    expect(rects).toContainEqual({ x: 8, y: 18, w: 134, h: 82, dashed: true });
    fireEvent.pointerUp(corner, { pointerId: 72, clientX: 140, clientY: 80 });
  });
});

describe('草稿白板：复制粘贴选中图形', () => {
  /** 模拟系统剪贴板：copy 写、paste 读；外部复制就是改 clipboardText */
  let clipboardText = '';
  beforeEach(() => { clipboardText = ''; });

  const selectRect = (container: Element, canvas: Element) => {
    pickTool(container, '选中');
    fireEvent.pointerDown(canvas, { pointerId: 51, pointerType: 'mouse', button: 0, clientX: 150, clientY: 130 });
    fireEvent.pointerUp(canvas, { pointerId: 51, pointerType: 'mouse', clientX: 150, clientY: 130 });
  };

  /** Ctrl/Cmd+C：keydown 登记内部内容 → 浏览器派发 copy 事件 → 写系统剪贴板 */
  const copy = (target: Element | Document = document) => {
    fireEvent.keyDown(target, { key: 'c', ctrlKey: true });
    const evt = new Event('copy', { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: unknown;
    };
    Object.defineProperty(evt, 'clipboardData', {
      value: { setData: (_type: string, value: string) => { clipboardText = value; } },
    });
    fireEvent(document, evt);
  };

  const paste = (
    target: EventTarget = document,
    items: Array<{ kind: string; type: string; getAsFile: () => File }> = [],
    text = clipboardText,
  ) => {
    clipboardText = text; // 默认沿用系统剪贴板当前内容；传 text 即模拟外部复制
    const evt = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData?: unknown;
    };
    Object.defineProperty(evt, 'clipboardData', { value: { items, getData: () => text } });
    return fireEvent(target as Element, evt);
  };

  it('复制矩形后粘贴：副本相对原图右下各偏移 10px', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);

    copy();
    paste();

    const [original, pasted] = getDraft('q1');
    expect(getDraft('q1')).toHaveLength(2);
    expect(pasted.points.map(({ x, y }) => ({ x, y }))).toEqual(
      original.points.map(({ x, y }) => ({ x: x + 10, y: y + 10 })),
    );
  });

  it('连续粘贴按 10px 递增，不会盖住上一份副本', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);

    copy();
    paste();
    paste();
    paste();

    expect(getDraft('q1').map((s) => s.points[0].x)).toEqual([100, 110, 120, 130]);
    expect(getDraft('q1').map((s) => s.points[0].y)).toEqual([100, 110, 120, 130]);
  });

  it('复制不占撤销步骤，一次粘贴可一次撤销', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);

    copy();
    paste();
    expect(getDraft('q1')).toHaveLength(2);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraft('q1')[0].points[0]).toMatchObject({ x: 100, y: 100 });
  });

  it('复制后移动原图形，粘贴仍从复制瞬间的位置偏移 10px', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);
    copy();

    fireEvent.pointerDown(canvas, { pointerId: 52, pointerType: 'mouse', button: 0, clientX: 150, clientY: 130 });
    fireEvent.pointerMove(canvas, { pointerId: 52, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: 180 });
    fireEvent.pointerUp(canvas, { pointerId: 52, pointerType: 'mouse', clientX: 200, clientY: 180 });

    paste();

    expect(getDraft('q1')[0].points[0]).toMatchObject({ x: 150, y: 150 });
    expect(getDraft('q1')[1].points[0]).toMatchObject({ x: 110, y: 110 });
  });

  it('选中图形后焦点仍留在输入框：Cmd/Ctrl+C/V 仍复制粘贴图形', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    copy(input);
    paste(input);

    expect(getDraft('q1')).toHaveLength(2);
    expect(getDraft('q1')[1].points[0]).toMatchObject({ x: 110, y: 110 });
    input.remove();
  });

  it('复制图形后截图：系统剪贴板已被图片覆盖，粘贴应插入图片而不是旧图形', () => {
    const readAsDataURL = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(() => {});
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);
    copy();

    const shot = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    // 截图后系统剪贴板里没有文本标记，只有图片
    paste(document, [{ kind: 'file', type: 'image/png', getAsFile: () => shot }], '');

    expect(getDraft('q1')).toHaveLength(1);
    expect(readAsDataURL).toHaveBeenCalled();
  });

  it('复制图形后外部复制文字：粘贴应粘文字，旧图形随剪贴板被覆盖', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);
    copy();

    paste(document, [], '外部文字');

    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraftTexts('q1')).toHaveLength(1);
    expect(getDraftTexts('q1')[0].source).toBe('外部文字');
  });

  it('草稿外选中题干文字再复制后粘贴：应粘文字，而不是上一条复制的图形', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    selectRect(container, canvas);
    copy(); // 内部图形剪贴板已有内容，且图形仍处于选中态

    // 用户转到左侧题干，选中一段文字后按 Cmd/Ctrl+C（选区落在草稿容器之外）
    const question = document.createElement('p');
    question.textContent = '题干文字';
    document.body.appendChild(question);
    const range = document.createRange();
    range.selectNodeContents(question);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    fireEvent.keyDown(document, { key: 'c', ctrlKey: true });
    paste(document, [], '题干文字');

    expect(getDraft('q1')).toHaveLength(1); // 没有粘出图形副本
    expect(getDraftTexts('q1')).toHaveLength(1);
    expect(getDraftTexts('q1')[0].source).toBe('题干文字');

    sel.removeAllRanges();
    question.remove();
  });

  it('题干文字的高亮仍在时回草稿选中图形：再复制粘贴仍是图形，不是题干文字', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);

    // 先在题干里选中文字并复制：复制不会取消高亮，选区会一直留在页面上
    const question = document.createElement('p');
    question.textContent = '题干文字';
    document.body.appendChild(question);
    const range = document.createRange();
    range.selectNodeContents(question);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    fireEvent.keyDown(document, { key: 'c', ctrlKey: true });

    // 回草稿选中图形再复制：旧高亮不应把这次 Ctrl+C 判成「复制外面的文字」
    selectRect(container, canvas);
    copy();
    paste(document); // 复制后系统剪贴板里应是笔迹标记，不是题干文字

    expect(getDraft('q1')).toHaveLength(2);
    expect(getDraftTexts('q1')).toHaveLength(0);

    sel.removeAllRanges();
    question.remove();
  });

  it('答题框里选中的字还在时，草稿内选中图形复制粘贴仍生效', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);

    const answer = document.createElement('textarea');
    answer.value = '我的作答';
    document.body.appendChild(answer);
    answer.focus();
    answer.setSelectionRange(0, 2);

    selectRect(container, canvas);
    copy(answer);
    paste(answer); // 复制后系统剪贴板里应是笔迹标记

    expect(getDraft('q1')).toHaveLength(2);
    expect(getDraftTexts('q1')).toHaveLength(0);

    answer.remove();
  });
});

describe('草稿白板：导出快照', () => {
  type UrlCall = { type: string; quality: number | undefined };

  // renderDraftSnapshot 需要比外层 stub 更完整的 ctx（fillRect / scale / drawImage）
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
      clearRect() {}, setTransform() {}, beginPath() {}, arc() {}, fill() {},
      moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {},
      save() {}, restore() {}, fillRect() {}, fillText() {},
      scale() {}, drawImage() {}, strokeRect() {}, setLineDash() {},
    }) as unknown as CanvasRenderingContext2D);
  });

  function mockDataUrl(next: (call: UrlCall, index: number) => string) {
    const calls: UrlCall[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type?: string, quality?: number) => {
      const call = { type: type ?? '', quality };
      calls.push(call);
      return next(call, calls.length - 1);
    });
    return calls;
  }

  function setupSnapshot() {
    const snapshotRef: MutableRefObject<(() => Promise<string | null>) | null> = { current: null };
    const view = render(<DraftWhiteboard questionId="q1" snapshotRef={snapshotRef} />);
    const canvas = view.container.querySelector('canvas')!;
    // jsdom 不做布局 → clientWidth/Height 恒为 0，而快照把尺寸 0 视为「无可导出内容」；
    // 这里给 fit 模式的画板（canvas 的父容器）一个真实尺寸，才能验到导出链路
    const board = canvas.parentElement!;
    Object.defineProperty(board, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(board, 'clientHeight', { configurable: true, value: 300 });
    return { snapshotRef, canvas, board, ...view };
  }

  it('挂载后可用：空板返回 null，有笔迹导出 JPEG 0.85，卸载清空 ref', async () => {
    const calls = mockDataUrl(() => 'data:image/jpeg;base64,AAA');
    const { snapshotRef, canvas, unmount } = setupSnapshot();

    expect(typeof snapshotRef.current).toBe('function');
    expect(await snapshotRef.current!()).toBeNull();

    penLine(canvas, 100);
    expect(await snapshotRef.current!()).toBe('data:image/jpeg;base64,AAA');
    expect(calls).toEqual([{ type: 'image/jpeg', quality: 0.85 }]);

    unmount();
    expect(snapshotRef.current).toBeNull();
  });

  it('首张数据超过 5MB 时按 0.7 质量重试一次', async () => {
    const huge = 'x'.repeat(5 * 1024 * 1024 + 1);
    const calls = mockDataUrl((_call, i) => (i === 0 ? huge : 'data:image/jpeg;base64,SMALL'));
    const { snapshotRef, canvas } = setupSnapshot();

    penLine(canvas, 100);
    expect(await snapshotRef.current!()).toBe('data:image/jpeg;base64,SMALL');
    expect(calls.map((c) => c.quality)).toEqual([0.85, 0.7]);
  });

  it('重试沿用首次读到的画板尺寸（不在 await 之后重读）', async () => {
    const sizes: Array<{ w: number; h: number }> = [];
    let n = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      sizes.push({ w: this.width, h: this.height });
      if (n++ === 0) {
        // 等图片解码期间画板被改宽：重试必须沿用同一坐标系（400×300），否则贴图位置会漂
        Object.defineProperty(board, 'clientWidth', { configurable: true, value: 800 });
        return 'x'.repeat(5 * 1024 * 1024 + 1);
      }
      return 'data:image/jpeg;base64,SMALL';
    });
    const { snapshotRef, canvas, board } = setupSnapshot();

    penLine(canvas, 100);
    await snapshotRef.current!();
    expect(sizes).toEqual([{ w: 400, h: 300 }, { w: 400, h: 300 }]);
  });

  it('scroll-y：高度取内容包围盒 + 留白，不把虚拟纸面预留的空白导进快照', async () => {
    const sizes: Array<{ w: number; h: number }> = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      sizes.push({ w: this.width, h: this.height });
      return 'data:image/jpeg;base64,AAA';
    });
    const snapshotRef: MutableRefObject<(() => Promise<string | null>) | null> = { current: null };
    const view = render(<DraftWhiteboard questionId="q1" scrollMode="scroll-y" snapshotRef={snapshotRef} />);
    const canvas = view.container.querySelector('canvas')!;
    const wrap = view.container.querySelector('.overflow-y-auto') as HTMLElement;
    const board = wrap.firstElementChild as HTMLElement;
    Object.defineProperty(board, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(board, 'clientHeight', { configurable: true, value: 1200 });

    penLine(canvas, 100); // 水平线 y=100、线宽 2 → 最低点 101；虚拟纸面仍预留到 1200
    expect(await snapshotRef.current!()).toBe('data:image/jpeg;base64,AAA');
    expect(sizes).toEqual([{ w: 400, h: 117 }]);
  });
});

describe('草稿白板：选中工具的点选命中', () => {
  it('点在矩形内部也能选中（不必点在那条 2px 细边上）', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    pickTool(container, '选中');

    fireEvent.pointerDown(canvas, { pointerId: 31, pointerType: 'mouse', button: 0, clientX: 150, clientY: 130 });
    rects = [];
    fireEvent.pointerUp(canvas, { pointerId: 31, pointerType: 'mouse', clientX: 150, clientY: 130 });

    // 选中后应画出该笔迹的包围盒虚线框（100..200 / 100..160 外扩 4px）
    expect(rects.some((r) => r.dashed && r.x === 96 && r.y === 96)).toBe(true);
  });

  it('点在闭合图形外仍然不选中（不把整块画板都当命中区）', () => {
    const { container, canvas } = setup();
    rectShape(container, canvas);
    pickTool(container, '选中');

    fireEvent.pointerDown(canvas, { pointerId: 32, pointerType: 'mouse', button: 0, clientX: 320, clientY: 300 });
    rects = [];
    fireEvent.pointerUp(canvas, { pointerId: 32, pointerType: 'mouse', clientX: 320, clientY: 300 });

    expect(rects.some((r) => r.dashed)).toBe(false);
  });
});

describe('草稿白板：手写笔光标', () => {
  it('手写笔用笔形光标；图形工具用圆环+圆心红点光标（标出起点）', () => {
    const { container, canvas } = setup();
    // 默认工具即手写笔
    expect(canvas.style.cursor).toContain('data:image/svg+xml');
    expect(canvas.style.cursor).not.toBe('crosshair');

    pickTool(container, '直线');
    expect(canvas.style.cursor).toContain('data:image/svg+xml');
    expect(canvas.style.cursor).not.toBe('crosshair');
    const cursor = decodeURIComponent(canvas.style.cursor);
    expect(cursor).toContain('12 12'); // 热点对齐圆心
    expect(cursor).toContain('<circle cx="12" cy="12" r="7"'); // 圆环
    expect(cursor).toContain('<circle cx="12" cy="12" r="2" fill="#dc2626"/>'); // 圆心红点（无描边）
    expect(cursor).not.toContain('<path'); // 不画十字线
  });

  it('图形光标圆心点随指针下方颜色切换：红色→亮黄点，否则→红点', () => {
    const { container, canvas } = setup();
    // jsdom getBoundingClientRect 全 0，给个可采样尺寸（canvas.width/height 默认 300×150 → 比例 1）
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 300, bottom: 150, width: 300, height: 150, x: 0, y: 0, toJSON: () => ({}),
    });
    pickTool(container, '直线');
    const redCursor = decodeURIComponent(canvas.style.cursor);
    expect(redCursor).toContain('fill="#dc2626"');

    sampledRgba = [220, 38, 38, 255]; // 下方是红色笔迹
    fireEvent.pointerMove(canvas, { pointerId: 3, pointerType: 'mouse', clientX: 50, clientY: 50 });
    const yellowCursor = decodeURIComponent(canvas.style.cursor);
    expect(yellowCursor).toContain('<circle cx="12" cy="12" r="2" fill="#fde047" stroke="#4b5563" stroke-width="1"/>');
    expect(yellowCursor).not.toContain('fill="#dc2626"');

    sampledRgba = [255, 255, 255, 255]; // 下方是白底
    fireEvent.pointerMove(canvas, { pointerId: 3, pointerType: 'mouse', clientX: 60, clientY: 60 });
    expect(decodeURIComponent(canvas.style.cursor)).toContain('fill="#dc2626"');
  });

  it('橡皮用圆圈光标（圈出擦除范围），选中仍用系统光标', () => {
    const { container, canvas } = setup();
    pickTool(container, '橡皮');
    expect(canvas.style.cursor).toContain('data:image/svg+xml');
    expect(canvas.style.cursor).not.toBe('cell');
    pickTool(container, '选中');
    expect(canvas.style.cursor).toBe('default');
  });
});

describe('草稿白板：属性条（墨色 / 线型 / 线宽）', () => {
  /** 属性条按钮按 aria-label 取（颜色与线型都是 aria-pressed 的单选组） */
  const pickAttr = (container: Element, label: string) => {
    fireEvent.click(container.querySelector(`button[aria-label="${label}"]`)!);
  };
  const setWidth = (container: Element, value: string) => {
    fireEvent.change(container.querySelector('input[aria-label="线宽"]')!, { target: { value } });
  };

  it('默认黑色实线 2px：笔迹不写死颜色，跟随主题墨色', () => {
    const { canvas } = setup();
    penLine(canvas, 100);
    const s = getDraft('q1')[0];
    expect(s.size).toBe(2);
    expect(s.color).toBeUndefined();
    expect(s.dash).toBeUndefined();
  });

  it('选红色 + 虚线 + 线宽 6 后，新笔迹带颜色/虚线/线宽', () => {
    const { container, canvas } = setup();
    pickAttr(container, '红色');
    pickAttr(container, '虚线');
    setWidth(container, '6');
    penLine(canvas, 100);

    const s = getDraft('q1')[0];
    expect(s.color).toBe('#dc2626');
    expect(s.dash).toBe(true);
    expect(s.size).toBe(6);
  });

  it('属性只影响之后画的笔迹，已画的保持原样', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100); // 黑实线
    pickAttr(container, '蓝色');
    pickAttr(container, '虚线');
    setWidth(container, '5');
    penLine(canvas, 160); // 蓝虚线

    const [first, second] = getDraft('q1');
    expect(first.color).toBeUndefined();
    expect(first.dash).toBeUndefined();
    expect(first.size).toBe(2);
    expect(second.color).toBe('#2563eb');
    expect(second.dash).toBe(true);
    expect(second.size).toBe(5);
  });

  it('图形工具也按当前属性落笔（矩形）', () => {
    const { container, canvas } = setup();
    pickAttr(container, '绿色');
    pickAttr(container, '虚线');
    setWidth(container, '4');
    rectShape(container, canvas);

    const s = getDraft('q1')[0];
    expect(s.color).toBe('#16a34a');
    expect(s.dash).toBe(true);
    expect(s.size).toBe(4);
  });

  it('切回「黑色 / 实线」：新笔迹恢复主题墨色与实线', () => {
    const { container, canvas } = setup();
    pickAttr(container, '红色');
    pickAttr(container, '虚线');
    penLine(canvas, 100);

    pickAttr(container, '黑色');
    pickAttr(container, '实线');
    penLine(canvas, 160);

    const second = getDraft('q1')[1];
    expect(second.color).toBeUndefined();
    expect(second.dash).toBeUndefined();
  });

  it('V 快捷键在实线/虚线间切换，落笔按当前线型', () => {
    const { canvas } = setup();
    const pressV = () => fireEvent.keyDown(document.body, { key: 'v' });

    pressV();
    penLine(canvas, 100);
    expect(getDraft('q1')[0].dash).toBe(true);

    pressV();
    penLine(canvas, 160);
    expect(getDraft('q1')[1].dash).toBeUndefined();
  });

  it('1/2/3/4 快捷键设黑/红/绿/蓝，落笔按当前颜色', () => {
    const { canvas } = setup();
    const press = (key: string) => fireEvent.keyDown(document.body, { key });

    press('2');
    penLine(canvas, 100);
    press('3');
    penLine(canvas, 130);
    press('4');
    penLine(canvas, 160);
    press('1');
    penLine(canvas, 190);

    expect(getDraft('q1').map((s) => s.color)).toEqual([
      '#dc2626', '#16a34a', '#2563eb', undefined,
    ]);
  });

  it('属性快捷键在输入框内不抢、带修饰键不吃（Ctrl+V 仍粘贴）', () => {
    const { container } = setup();
    const press = (key: string, init: Record<string, unknown> = {}) =>
      fireEvent.keyDown(document.body, { key, ...init });
    const solidPressed = () =>
      container.querySelector('button[aria-label="实线"]')!.getAttribute('aria-pressed') === 'true';

    expect(solidPressed()).toBe(true);
    press('v', { ctrlKey: true });
    expect(solidPressed()).toBe(true);
    press('v', { metaKey: true });
    expect(solidPressed()).toBe(true);

    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'v' });
    fireEvent.keyDown(input, { key: '2' });
    expect(solidPressed()).toBe(true);
    input.remove();
  });

  it('W/Q 每次增减线宽 0.5，卡在 1~8', () => {
    const { container } = setup();
    const press = (key: string) => fireEvent.keyDown(document.body, { key });
    const width = () => (container.querySelector('input[aria-label="线宽"]') as HTMLInputElement).value;

    expect(width()).toBe('2');
    press('w');
    expect(width()).toBe('2.5');
    press('q');
    expect(width()).toBe('2');

    for (let i = 0; i < 20; i++) press('w');
    expect(width()).toBe('8');
    for (let i = 0; i < 20; i++) press('q');
    expect(width()).toBe('1');
  });

  it('选中橡皮时 W/Q 每次增减橡皮大小 5，卡在 6~60', () => {
    const { container } = setup();
    const press = (key: string) => fireEvent.keyDown(document.body, { key });
    const size = () => (container.querySelector('input[aria-label="橡皮大小"]') as HTMLInputElement).value;

    pickTool(container, '橡皮');
    expect(size()).toBe('20');
    press('w');
    expect(size()).toBe('25');
    press('q');
    expect(size()).toBe('20');

    for (let i = 0; i < 20; i++) press('w');
    expect(size()).toBe('60');
    for (let i = 0; i < 20; i++) press('q');
    expect(size()).toBe('6');
  });
});

describe('草稿白板：橡皮大小（选中橡皮后滑杆改调橡皮直径）', () => {
  const eraserSlider = (c: Element) => c.querySelector('input[aria-label="橡皮大小"]') as HTMLInputElement;
  const setEraserSize = (c: Element, value: string) => {
    fireEvent.change(eraserSlider(c), { target: { value } });
  };
  const tapEraser = (canvas: Element, x: number, y: number) => {
    fireEvent.pointerDown(canvas, { pointerId: 61, pointerType: 'mouse', button: 0, clientX: x, clientY: y });
    fireEvent.pointerUp(canvas, { pointerId: 61, pointerType: 'mouse', clientX: x, clientY: y });
  };

  it('选中橡皮时滑杆改调橡皮大小，切回手写笔恢复线宽，两者互不影响', () => {
    const { container } = setup();
    expect(container.querySelector('input[aria-label="线宽"]')).toBeTruthy();

    pickTool(container, '橡皮');
    expect(container.querySelector('input[aria-label="线宽"]')).toBeNull();
    expect(eraserSlider(container).value).toBe('20');

    setEraserSize(container, '44');
    expect(eraserSlider(container).value).toBe('44');

    pickTool(container, '手写笔');
    const width = container.querySelector('input[aria-label="线宽"]') as HTMLInputElement;
    expect(width.value).toBe('2'); // 笔迹线宽没被橡皮大小带跑

    // 橡皮大小也保留：再切回橡皮还是 44
    pickTool(container, '橡皮');
    expect(eraserSlider(container).value).toBe('44');
  });

  it('小橡皮擦不到 8px 外的笔画，调大后同一位置一次擦掉两条', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);
    pickTool(container, '橡皮');

    setEraserSize(container, '6'); // 半径 3 + 笔迹半宽 1 = 4px，够不着 8px 外
    tapEraser(canvas, 150, 108);
    expect(getDraft('q1')).toHaveLength(2);

    setEraserSize(container, '60'); // 半径 30 + 1 = 31px，两条都在圈内
    tapEraser(canvas, 150, 130);
    expect(getDraft('q1')).toHaveLength(0);
  });

  it('橡皮光标圆圈跟着大小变（调大后光标图也变大）', () => {
    const { container, canvas } = setup();
    pickTool(container, '橡皮');
    const small = canvas.style.cursor;

    setEraserSize(container, '60');
    const big = canvas.style.cursor;

    expect(small).toContain('data:image/svg+xml');
    expect(big).toContain('data:image/svg+xml');
    expect(big).not.toBe(small);
  });
});

describe('草稿白板：手势进行中切工具（触屏第二指/手掌点到工具条）', () => {
  it('手写按下后切走工具再抬手：这一笔照样收尾落盘，撤销不被门闩挡住', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    expect(getDraft('q1')).toHaveLength(1);

    // 第一根手指还按在画布上，第二根手指点到了工具条（切到橡皮）
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'touch', button: 0, clientX: 120, clientY: 200 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: 'touch', buttons: 1, clientX: 160, clientY: 200 });
    pickTool(container, '橡皮');
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'touch', clientX: 160, clientY: 200 });

    // 进行中的那一笔按抬手位置收尾：既不丢掉，也不会永远挂在 gestureBusy 里
    expect(getDraft('q1')).toHaveLength(2);
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(0);
  });

  it('选中拖动中切走工具再抬手：位移落盘 + 可撤销', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    pickTool(container, '选中');

    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 150, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 3, pointerType: 'mouse', buttons: 1, clientX: 250, clientY: 180 });
    pickTool(container, '手写笔'); // 手势中切走
    fireEvent.pointerUp(canvas, { pointerId: 3, pointerType: 'mouse', clientX: 250, clientY: 180 });

    expect(getDraft('q1')[0].points[0].x).toBeCloseTo(200, 5);
    expect(getDraft('q1')[0].points[0].y).toBeCloseTo(180, 5);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')[0].points[0].x).toBeCloseTo(100, 5);
  });
});

describe('草稿白板：选中包围盒内的空白点按 = 取消选中', () => {
  it('包围盒盖住点按位置时也能取消，随后拖拽是框选而不是拖走图形', () => {
    const { container, canvas } = setup();
    pickTool(container, '直线');
    fireEvent.pointerDown(canvas, { pointerId: 5, pointerType: 'mouse', button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(canvas, { pointerId: 5, pointerType: 'mouse', buttons: 1, clientX: 580, clientY: 350 });
    fireEvent.pointerUp(canvas, { pointerId: 5, pointerType: 'mouse', clientX: 580, clientY: 350 });

    pickTool(container, '选中');
    // 点线中点选中（这条线铺满画板，包围盒几乎盖住整块画板）
    fireEvent.pointerDown(canvas, { pointerId: 6, pointerType: 'mouse', button: 0, clientX: 300, clientY: 185 });
    fireEvent.pointerUp(canvas, { pointerId: 6, pointerType: 'mouse', clientX: 300, clientY: 185 });

    // 点包围盒内部的空白：应取消选中（选中框消失）
    rects = [];
    fireEvent.pointerDown(canvas, { pointerId: 7, pointerType: 'mouse', button: 0, clientX: 560, clientY: 40 });
    fireEvent.pointerUp(canvas, { pointerId: 7, pointerType: 'mouse', clientX: 560, clientY: 40 });
    expect(rects.filter((r) => r.dashed)).toHaveLength(0);

    // 再从这块空白拖动：没有选区 → 是框选，不会把线拖走
    fireEvent.pointerDown(canvas, { pointerId: 8, pointerType: 'mouse', button: 0, clientX: 560, clientY: 40 });
    fireEvent.pointerMove(canvas, { pointerId: 8, pointerType: 'mouse', buttons: 1, clientX: 600, clientY: 80 });
    fireEvent.pointerUp(canvas, { pointerId: 8, pointerType: 'mouse', clientX: 600, clientY: 80 });

    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraft('q1')[0].points[0]).toMatchObject({ x: 20, y: 20 });
  });
});

describe('草稿白板：手写笔框选被系统打断', () => {
  const dragOut = (canvas: Element, pointerId: number, type: 'pen' | 'mouse' | 'touch') => {
    fireEvent.pointerDown(canvas, { pointerId, pointerType: type, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(canvas, { pointerId, pointerType: type, buttons: 1, clientX: 260, clientY: 220 });
    rects = [];
  };

  it('框选已拖出后收到 pointercancel：按当前框落定选中，不能静默丢掉', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);
    pickTool(container, '选中');

    dragOut(canvas, 51, 'pen');
    fireEvent.pointerCancel(canvas, { pointerId: 51, pointerType: 'pen', clientX: 260, clientY: 220 });

    expect(rects.filter((r) => r.dashed)).toEqual(expect.arrayContaining([boxOf(100), boxOf(160)]));
  });

  it('框选已拖出后丢捕获：同样按当前框落定选中', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);
    pickTool(container, '选中');

    dragOut(canvas, 52, 'mouse');
    fireEvent.lostPointerCapture(canvas, { pointerId: 52, pointerType: 'mouse', clientX: 260, clientY: 220 });

    expect(rects.filter((r) => r.dashed)).toEqual(expect.arrayContaining([boxOf(100), boxOf(160)]));
  });

  it('两指平移打断框选仍丢弃选区框（行为不变）', () => {
    const { container } = render(<DraftWhiteboard questionId="q1" scrollMode="scroll-y" />);
    const canvas = container.querySelector('canvas')!;
    penLine(canvas, 100);
    pickTool(container, '选中');

    dragOut(canvas, 53, 'touch');
    fireEvent.pointerDown(canvas, { pointerId: 54, pointerType: 'touch', button: 0, clientX: 90, clientY: 80 });
    fireEvent.pointerMove(canvas, { pointerId: 54, pointerType: 'touch', buttons: 1, clientX: 90, clientY: 120 });

    expect(rects.filter((r) => r.dashed)).toHaveLength(0);
  });
});

describe('草稿白板：手写笔图形手势被系统打断', () => {
  it('直线已拖出后收到 pointercancel：保留当前直线，不能静默丢掉', () => {
    const { container, canvas } = setup();
    pickTool(container, '直线');

    fireEvent.pointerDown(canvas, { pointerId: 41, pointerType: 'pen', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 41, pointerType: 'pen', buttons: 1, clientX: 200, clientY: 160 });
    fireEvent.pointerCancel(canvas, { pointerId: 41, pointerType: 'pen', clientX: 200, clientY: 160 });

    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraft('q1')[0].points).toEqual([
      expect.objectContaining({ x: 100, y: 100 }),
      expect.objectContaining({ x: 200, y: 160 }),
    ]);
  });

  it('矩形拖拽中手掌误触第二点：不把笔手势误判成两指平移', () => {
    const { container } = render(<DraftWhiteboard questionId="q1" scrollMode="scroll-y" />);
    const canvas = container.querySelector('canvas')!;
    pickTool(container, '矩形');

    fireEvent.pointerDown(canvas, { pointerId: 42, pointerType: 'pen', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 42, pointerType: 'pen', buttons: 1, clientX: 200, clientY: 160 });
    fireEvent.pointerDown(canvas, { pointerId: 43, pointerType: 'touch', button: 0, clientX: 300, clientY: 220 });
    fireEvent.pointerUp(canvas, { pointerId: 43, pointerType: 'touch', clientX: 300, clientY: 220 });
    fireEvent.pointerUp(canvas, { pointerId: 42, pointerType: 'pen', clientX: 200, clientY: 160 });

    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraft('q1')[0].points).toEqual(expect.arrayContaining([
      expect.objectContaining({ x: 100, y: 100 }),
      expect.objectContaining({ x: 200, y: 100 }),
      expect.objectContaining({ x: 200, y: 160 }),
      expect.objectContaining({ x: 100, y: 160 }),
    ]));
  });
});

describe('草稿白板：属性条滑杆不吞快捷键', () => {
  const slider = (c: Element) => c.querySelector('input[aria-label="线宽"]') as HTMLInputElement;

  it('滑杆聚焦时 Ctrl+Z 仍能撤销草稿', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);

    const el = slider(container);
    el.focus();
    expect(document.activeElement).toBe(el);

    fireEvent.keyDown(el, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(0);
  });

  it('滑杆聚焦时 Delete 仍能删除选中笔迹', () => {
    const { container, canvas } = setup();
    penLine(canvas, 100);
    penLine(canvas, 160);
    pickTool(container, '选中');
    dragSelect(canvas, [50, 50], [300, 250]);

    const el = slider(container);
    el.focus();
    fireEvent.keyDown(el, { key: 'Delete' });
    expect(getDraft('q1')).toHaveLength(0);
  });
});

describe('草稿白板：清空发生在落笔中途', () => {
  it('不抛错、不把笔画补回空画板', () => {
    const { container, canvas } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 9, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 150, clientY: 120 });
    fireEvent.click(container.querySelector('button[title="清空草稿"]')!);
    fireEvent.pointerMove(canvas, { pointerId: 9, pointerType: 'mouse', buttons: 1, clientX: 200, clientY: 140 });
    fireEvent.pointerUp(canvas, { pointerId: 9, pointerType: 'mouse', clientX: 200, clientY: 140 });

    expect(getDraft('q1')).toHaveLength(0);
  });
});

describe('草稿白板：旋转旋钮不出画板', () => {
  it('下方放不下时夹进画板底边（贴着底边的图形仍抓得到旋钮）', () => {
    const h = rotateHandleFor({ x0: 100, y0: 20, x1: 300, y1: 120 }, { w: 400, h: 140 });
    expect(h.below).toBe(true);
    expect(h.y).toBeLessThanOrEqual(140 - 10);
  });

  it('x 也夹进画板（图形有一半在画板外时）', () => {
    const h = rotateHandleFor({ x0: 500, y0: 100, x1: 700, y1: 160 }, { w: 300, h: 300 });
    expect(h.below).toBe(false);
    expect(h.x).toBeCloseTo(290, 5);
    expect(h.y).toBeCloseTo(40, 5);
  });

  it('画板尺寸未知（首帧）时不夹取', () => {
    const h = rotateHandleFor({ x0: 0, y0: 20, x1: 100, y1: 60 }, { w: 0, h: 0 });
    expect(h.y).toBeCloseTo(120, 5);
  });

  it('水平线手柄距枢轴 60px（1px ≈ 0.95°）', () => {
    const h = rotateHandleFor({ x0: 100, y0: 100, x1: 200, y1: 100 }, { w: 400, h: 400 });
    expect(h.x).toBeCloseTo(150, 5);
    expect(h.y).toBeCloseTo(40, 5);
    expect(Math.hypot(h.x - 150, h.y - 100)).toBeGreaterThanOrEqual(60 - 1e-9);
  });
});

describe('草稿白板：手写二次函数 / 反比例函数曲线自动纠正', () => {
  /** 用鼠标手写笔依次经过 pts（每点发一次 pointerMove） */
  function penPath(canvas: Element, pts: Array<[number, number]>, pointerId = 51) {
    fireEvent.pointerDown(canvas, { pointerId, pointerType: 'mouse', button: 0, clientX: pts[0][0], clientY: pts[0][1] });
    for (let i = 1; i < pts.length; i++) {
      fireEvent.pointerMove(canvas, { pointerId, pointerType: 'mouse', buttons: 1, clientX: pts[i][0], clientY: pts[i][1] });
    }
    const last = pts[pts.length - 1];
    fireEvent.pointerUp(canvas, { pointerId, pointerType: 'mouse', clientX: last[0], clientY: last[1] });
  }

  function roughParabola(): Array<[number, number]> {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= 80; i++) {
      const x = 40 + 160 * (i / 80);
      let y = 0.006 * (x - 120) ** 2 + 40;
      if (x < 120) y += 0.06 * (120 - x) * (1 - Math.sin(i * 0.15)); // 左臂歪一点
      y += 3 * Math.sin(i * 1.7);
      pts.push([x, y]);
    }
    return pts;
  }

  it('粗糙不对称的二次曲线抬笔后自动替换为平滑对称抛物线，且可一步撤销 / 重做', () => {
    const { canvas } = setup();
    const raw = roughParabola();
    penPath(canvas, raw);
    const strokes = getDraft('q1');
    expect(strokes).toHaveLength(1);
    const corrected = strokes[0].points;
    // 已替换：不再是原始抖动点列（输出按弧长均匀采样，点数与原始事件数不同）
    expect(corrected.length).toBeGreaterThan(20);
    expect(corrected.map((p) => [p.x, p.y])).not.toEqual(raw);
    // 输出点精确落在一条抛物线上（三个远端等距取点求系数，再验所有点）
    const pick = (frac: number) => corrected[Math.floor(frac * (corrected.length - 1))];
    const p0 = pick(0.15), p1 = pick(0.5), p2 = pick(0.85);
    const denom = (p0.x - p1.x) * (p0.x - p2.x) * (p1.x - p2.x);
    const a = (p2.x * (p1.y - p0.y) + p1.x * (p0.y - p2.y) + p0.x * (p2.y - p1.y)) / denom;
    const b = (p2.x * p2.x * (p0.y - p1.y) + p1.x * p1.x * (p2.y - p0.y) + p0.x * p0.x * (p1.y - p2.y)) / denom;
    const c = (p1.x * p2.x * (p1.x - p2.x) * p0.y + p2.x * p0.x * (p2.x - p0.x) * p1.y + p0.x * p1.x * (p0.x - p1.x) * p2.y) / denom;
    for (const p of corrected) {
      expect(Math.abs(a * p.x * p.x + b * p.x + c - p.y)).toBeLessThan(0.5);
    }

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(0);
    fireEvent.keyDown(document, { key: 'r', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraft('q1')[0].points).toEqual(corrected);
  });

  it('纠正保留落笔时的墨色与线型', () => {
    const { container, canvas } = setup();
    fireEvent.click(container.querySelector('button[title="红色"]')!);
    fireEvent.click(container.querySelector('button[title="虚线"]')!);
    penPath(canvas, roughParabola());
    const strokes = getDraft('q1');
    expect(strokes).toHaveLength(1);
    expect(strokes[0].color).toBe('#dc2626');
    expect(strokes[0].dash).toBe(true);
  });

  it('反比例函数两支先后画完自动联动纠正为中心对称', () => {
    const { canvas } = setup();
    const h = 160;
    const v = 180;
    const k = 4000;
    const left: Array<[number, number]> = [];
    for (let i = 0; i <= 60; i++) {
      const x = 60 + 70 * (i / 60);
      left.push([x, v + k / (x - h) + 2 * Math.sin(i * 1.1)]);
    }
    const right: Array<[number, number]> = [];
    for (let i = 0; i <= 70; i++) {
      const x = 190 + 70 * (i / 70);
      // 右支故意画歪（整体偏移 + 弯曲），单支拟合不会与左支共用中心
      right.push([x, v + k / (x - h) + 5 * Math.sin(i * 1.3) + 9]);
    }
    penPath(canvas, left, 61);
    expect(getDraft('q1')).toHaveLength(1);
    penPath(canvas, right, 62);
    const strokes = getDraft('q1');
    expect(strokes).toHaveLength(2);
    const lp = strokes[0].points;
    const rp = strokes[1].points;
    expect(Math.max(...lp.map((p) => p.x))).toBeLessThan(h);
    expect(Math.min(...rp.map((p) => p.x))).toBeGreaterThan(h);

    // 两支输出点应落在同一条双曲线 (x-cx)(y-cy)=K 上（共享中心 → 中心对称）
    // 展开为 xy = cy·x + cx·y + c，对全部点做线性最小二乘解出 cx、cy、K
    const all = [...lp, ...rp];
    const n = all.length;
    let Sx = 0, Sy = 0, Sz = 0, Sxx = 0, Sxy = 0, Syy = 0, Sxz = 0, Syz = 0;
    for (const p of all) {
      const z = p.x * p.y;
      Sx += p.x; Sy += p.y; Sz += z;
      Sxx += p.x * p.x; Sxy += p.x * p.y; Syy += p.y * p.y;
      Sxz += p.x * z; Syz += p.y * z;
    }
    const M = [
      [Sxx, Sxy, Sx, Sxz],
      [Sxy, Syy, Sy, Syz],
      [Sx, Sy, n, Sz],
    ];
    for (let col = 0; col < 3; col++) {
      let piv = col;
      for (let r = col + 1; r < 3; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      [M[col], M[piv]] = [M[piv], M[col]];
      const d = M[col][col];
      for (let j = col; j < 4; j++) M[col][j] /= d;
      for (let r = 0; r < 3; r++) if (r !== col) {
        const f = M[r][col];
        for (let j = col; j < 4; j++) M[r][j] -= f * M[col][j];
      }
    }
    const cy = M[0][3];
    const cx = M[1][3];
    const K = M[2][3] + cx * cy;
    let maxRel = 0;
    for (const p of all) {
      maxRel = Math.max(maxRel, Math.abs((p.x - cx) * (p.y - cy) - K) / Math.abs(K));
    }
    expect(maxRel).toBeLessThan(1e-4);

    // 撤销一步：退回只画左支（单支已纠正的平滑态）
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraft('q1')).toHaveLength(1);
  });

  it('普通手写直线不会被误纠正', () => {
    const { canvas } = setup();
    penLine(canvas, 100);
    expect(getDraft('q1')).toHaveLength(1);
    expect(getDraft('q1')[0].points).toHaveLength(2);
  });

  it('联动纠正替换已选中的旧笔后，选区跟随新对象（Delete 仍能删掉它）', () => {
    const { container, canvas } = setup();
    const h = 160;
    const v = 180;
    const k = 4000;
    const left: Array<[number, number]> = [];
    for (let i = 0; i <= 60; i++) {
      const x = 60 + 70 * (i / 60);
      left.push([x, v + k / (x - h) + 2 * Math.sin(i * 1.1)]);
    }
    const right: Array<[number, number]> = [];
    for (let i = 0; i <= 70; i++) {
      const x = 190 + 70 * (i / 70);
      right.push([x, v + k / (x - h) + 5 * Math.sin(i * 1.3) + 9]);
    }
    // 画左支（单支纠正）→ 用选中工具框住它
    penPath(canvas, left, 61);
    pickTool(container, '选中');
    dragSelect(canvas, [40, 30], [150, 160]);
    // 切回手写笔画右支：联动纠正把左支克隆替换成新对象（选区在切工具时不清空）
    pickTool(container, '手写笔');
    penPath(canvas, right, 62);
    expect(getDraft('q1')).toHaveLength(2);
    // 切回选中工具按 Delete：选区须已重映射到新左支，能把它删掉（旧引用会删不掉任何东西）
    pickTool(container, '选中');
    fireEvent.keyDown(document, { key: 'Delete' });
    expect(getDraft('q1')).toHaveLength(1);
  });
});
