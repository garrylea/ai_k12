import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { ScreenshotOverlay, type ScreenshotKeyApi } from './ScreenshotOverlay';

class FakeImage {
  onload: (() => void) | null = null;
  width = 2000;
  height = 1000;
  set src(_v: string) { queueMicrotask(() => this.onload?.()); }
}

const fakeCtx = {
  clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(),
  beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), strokeRect: vi.fn(), stroke: vi.fn(),
  ellipse: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
  fillText: vi.fn(), imageSmoothingEnabled: true, lineWidth: 1, strokeStyle: '', fillStyle: '',
  font: '', textBaseline: '', lineCap: '', lineJoin: '',
};

beforeEach(() => {
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('PointerEvent', class PointerEventPolyfill extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  });
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 500, configurable: true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['x'], { type: 'image/png' })));
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const SCREEN = { dataUrl: 'data:image/png;base64,AA', width: 2000, height: 1000 };

function setup(copying = false) {
  const apiRef = createRef<ScreenshotKeyApi>();
  const onComplete = vi.fn();
  const onCancel = vi.fn();
  const view = render(<ScreenshotOverlay screen={SCREEN} copying={copying} apiRef={apiRef} onComplete={onComplete} onCancel={onCancel} />);
  return { ...view, apiRef, onComplete, onCancel };
}

async function waitReady(container: HTMLElement) {
  await waitFor(() => expect((container.querySelector('canvas') as HTMLCanvasElement)?.width).toBe(2000));
}

function dragSelect(container: HTMLElement) {
  const stage = container.querySelector('[data-screenshot-stage]')!;
  fireEvent.pointerDown(stage, { clientX: 100, clientY: 50, pointerId: 1 });
  fireEvent.pointerMove(stage, { clientX: 300, clientY: 200, pointerId: 1 });
  fireEvent.pointerUp(stage, { clientX: 300, clientY: 200, pointerId: 1 });
}

function mockToolbarRect(width = 740, height = 48) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute?.('data-screenshot-toolbar')) {
      return { left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    }
    return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
}

describe('ScreenshotOverlay', () => {
  it('拖选显示源像素尺寸与工具栏；Esc/Enter 分别取消与完成', async () => {
    const { container, apiRef, onComplete, onCancel } = setup();
    await waitReady(container);
    dragSelect(container);
    expect(container.textContent).toContain('400 × 300');
    expect(container.querySelector('[data-screenshot-toolbar]')).toBeTruthy();
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onCancel).toHaveBeenCalled();
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    const canvas = onComplete.mock.calls[0][0] as HTMLCanvasElement;
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(300);
  });

  it('矩形工具可添加标注、撤销/重做按钮状态变化', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    const undoBtn = getByLabelText('撤销') as HTMLButtonElement;
    const redoBtn = getByLabelText('重做') as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(true);
    fireEvent.click(getByLabelText('矩形'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(stage, { clientX: 250, clientY: 160, pointerId: 2 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 160, pointerId: 2 });
    expect(undoBtn.disabled).toBe(false);
    fireEvent.click(undoBtn);
    expect(undoBtn.disabled).toBe(true);
    expect(redoBtn.disabled).toBe(false);
    fireEvent.click(redoBtn);
    expect(undoBtn.disabled).toBe(false);
  });

  it('文字工具经 apiRef 回调提交/取消（不依赖 DOM 键盘事件）', async () => {
    const { container, getByLabelText, apiRef } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('文字'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    fireEvent.pointerUp(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    const textarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    fireEvent.change(textarea, { target: { value: '注意' } });
    apiRef.current!.commitText();
    await waitFor(() => expect(container.querySelector('[data-screenshot-text-input]')).toBeNull());
    expect((getByLabelText('撤销') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.pointerDown(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    fireEvent.pointerUp(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    apiRef.current!.cancelText();
    await waitFor(() => expect(container.querySelector('[data-screenshot-text-input]')).toBeNull());
  });

  it('窗口 resize 后源像素选区不变；focusNext 在层内循环焦点', async () => {
    const { container, apiRef } = setup();
    await waitReady(container);
    dragSelect(container);
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(container.textContent).toContain('400 × 300'));

    const outside = document.createElement('button');
    outside.textContent = 'outside';
    document.body.appendChild(outside);
    for (let i = 0; i < 6; i += 1) {
      apiRef.current!.focusNext(1, false);
      expect(container.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(outside);
    }
    apiRef.current!.focusNext(-1, false);
    expect(container.contains(document.activeElement)).toBe(true);
    outside.remove();
  });

  it('工具栏按实测宽度 clamp 在视口内，窄视口限制最大宽度并换行', async () => {
    mockToolbarRect();
    const first = setup();
    await waitReady(first.container);
    const stage = first.container.querySelector('[data-screenshot-stage]')!;

    fireEvent.pointerDown(stage, { clientX: 10, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 60, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 60, clientY: 200, pointerId: 1 });
    const leftToolbar = first.container.querySelector('[data-screenshot-toolbar]') as HTMLElement;
    // 实测宽 740 → 半宽 370，左缘最小 378，视觉左缘 8px
    await waitFor(() => expect(parseFloat(leftToolbar.style.left)).toBeCloseTo(378, 1));
    expect(leftToolbar.style.maxWidth).toBe('984px');
    expect(leftToolbar.style.flexWrap).toBe('wrap');
    first.unmount();

    const second = setup();
    await waitReady(second.container);
    const stage2 = second.container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage2, { clientX: 900, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(stage2, { clientX: 990, clientY: 200, pointerId: 2 });
    fireEvent.pointerUp(stage2, { clientX: 990, clientY: 200, pointerId: 2 });
    const rightToolbar = second.container.querySelector('[data-screenshot-toolbar]') as HTMLElement;
    await waitFor(() => expect(parseFloat(rightToolbar.style.left)).toBeCloseTo(622, 1));
    second.unmount();

    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true });
    const narrow = setup();
    await waitReady(narrow.container);
    const stage3 = narrow.container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage3, { clientX: 10, clientY: 100, pointerId: 3 });
    fireEvent.pointerMove(stage3, { clientX: 60, clientY: 200, pointerId: 3 });
    fireEvent.pointerUp(stage3, { clientX: 60, clientY: 200, pointerId: 3 });
    const narrowToolbar = narrow.container.querySelector('[data-screenshot-toolbar]') as HTMLElement;
    await waitFor(() => expect(parseFloat(narrowToolbar.style.left)).toBeCloseTo(200, 1));
    expect(narrowToolbar.style.maxWidth).toBe('384px');
  });

  it('双击仅选区内触发完成，选区外忽略', async () => {
    const { container, onComplete } = setup();
    await waitReady(container);
    dragSelect(container);
    const stage = container.querySelector('[data-screenshot-stage]')!;

    fireEvent.doubleClick(stage, { clientX: 800, clientY: 400 });
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.doubleClick(stage, { clientX: 250, clientY: 150 });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('copying 期间锁定编辑、撤销重做、取消与完成', async () => {
    const { container, apiRef, onComplete, onCancel, getByLabelText, rerender } = setup();
    await waitReady(container);
    dragSelect(container);
    const maskBefore = (container.querySelector('[data-selection-mask]') as HTMLElement).style.left;

    rerender(<ScreenshotOverlay screen={SCREEN} copying apiRef={apiRef} onComplete={onComplete} onCancel={onCancel} />);

    const cancelBtn = getByLabelText('取消截图') as HTMLButtonElement;
    const completeBtn = getByLabelText('完成截图') as HTMLButtonElement;
    const rectBtn = getByLabelText('矩形') as HTMLButtonElement;
    const undoBtn = getByLabelText('撤销') as HTMLButtonElement;
    const redoBtn = getByLabelText('重做') as HTMLButtonElement;
    const colorBtn = getByLabelText('颜色 #F5222D') as HTMLButtonElement;
    const strokeBtn = getByLabelText('线宽 medium') as HTMLButtonElement;
    expect([cancelBtn, completeBtn, rectBtn, undoBtn, redoBtn, colorBtn, strokeBtn].every((b) => b.disabled)).toBe(true);

    fireEvent.click(rectBtn);
    expect(rectBtn.getAttribute('aria-pressed')).toBe('false');
    expect((getByLabelText('选区/调整') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(cancelBtn);
    fireEvent.click(completeBtn);
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Escape' }));
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onCancel).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();

    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 300, clientY: 150, pointerId: 5 });
    fireEvent.pointerMove(stage, { clientX: 360, clientY: 160, pointerId: 5 });
    fireEvent.pointerUp(stage, { clientX: 360, clientY: 160, pointerId: 5 });
    expect((container.querySelector('[data-selection-mask]') as HTMLElement).style.left).toBe(maskBefore);
    fireEvent.doubleClick(stage, { clientX: 250, clientY: 150 });
    expect(onComplete).not.toHaveBeenCalled();

    rerender(<ScreenshotOverlay screen={SCREEN} copying={false} apiRef={apiRef} onComplete={onComplete} onCancel={onCancel} />);
    expect((getByLabelText('矩形') as HTMLButtonElement).disabled).toBe(false);
    expect((getByLabelText('取消截图') as HTMLButtonElement).disabled).toBe(false);
  });

  it('文字输入中点击工具栏先提交文字再执行工具栏动作', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('文字'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    fireEvent.pointerUp(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    const textarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '注意' } });

    fireEvent.click(getByLabelText('矩形'));
    expect(container.querySelector('[data-screenshot-text-input]')).toBeNull();
    expect((getByLabelText('矩形') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
    expect((getByLabelText('撤销') as HTMLButtonElement).disabled).toBe(false);
  });

  it('文字输入中点击撤销/重做先提交文字再执行历史操作', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    const stage = container.querySelector('[data-screenshot-stage]')!;

    fireEvent.click(getByLabelText('矩形'));
    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(stage, { clientX: 250, clientY: 160, pointerId: 2 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 160, pointerId: 2 });

    fireEvent.click(getByLabelText('文字'));
    fireEvent.pointerDown(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    fireEvent.pointerUp(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    const textarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '注意' } });

    const undoBtn = getByLabelText('撤销') as HTMLButtonElement;
    const redoBtn = getByLabelText('重做') as HTMLButtonElement;
    fireEvent.click(undoBtn);
    // 文字先提交再被撤销：输入框关闭、可重做、画面上没有该文字
    expect(container.querySelector('[data-screenshot-text-input]')).toBeNull();
    expect(redoBtn.disabled).toBe(false);
    expect(fakeCtx.fillText).not.toHaveBeenCalledWith('注意', 360, 240);

    fakeCtx.fillText.mockClear();
    fireEvent.click(redoBtn);
    expect(fakeCtx.fillText).toHaveBeenCalledWith('注意', 360, 240);

    fireEvent.click(undoBtn);
    fireEvent.pointerDown(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    fireEvent.pointerUp(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    const secondTextarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
    fireEvent.change(secondTextarea, { target: { value: '新' } });
    expect(redoBtn.disabled).toBe(false);

    fakeCtx.fillText.mockClear();
    fireEvent.click(redoBtn);
    // 重做按钮点击时先提交当前文字（同时清空 redo 栈），输入框关闭且新文字保留
    expect(container.querySelector('[data-screenshot-text-input]')).toBeNull();
    expect(fakeCtx.fillText).toHaveBeenCalledWith('新', 400, 260);
    expect(redoBtn.disabled).toBe(true);
    expect(undoBtn.disabled).toBe(false);
  });

  it('点击输入框外只提交文字，不同时开启新的输入或动作', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('文字'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    fireEvent.pointerUp(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    const textarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '注意' } });

    fireEvent.pointerDown(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    fireEvent.pointerUp(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    expect(container.querySelector('[data-screenshot-text-input]')).toBeNull();
    expect((getByLabelText('撤销') as HTMLButtonElement).disabled).toBe(false);
    expect(container.textContent).toContain('400 × 300');
  });

  it('控制点命中热区 16×16 CSS px、视觉 8×8 CSS px，且命中热区可拖动调整', async () => {
    const { container } = setup();
    await waitReady(container);
    dragSelect(container);
    const handle = container.querySelector('[data-handle="nw"]') as HTMLElement;
    expect(handle.style.width).toBe('16px');
    expect(handle.style.height).toBe('16px');
    const visual = handle.querySelector('[data-handle-visual]') as HTMLElement;
    expect(visual.style.width).toBe('8px');
    expect(visual.style.height).toBe('8px');

    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(handle, { clientX: 93, clientY: 47, pointerId: 6 });
    fireEvent.pointerMove(stage, { clientX: 90, clientY: 40, pointerId: 6 });
    fireEvent.pointerUp(stage, { clientX: 90, clientY: 40, pointerId: 6 });
    expect(container.textContent).toContain('420 × 320');
  });

  it('画笔位移不足 3 CSS px 丢弃，超过阈值提交并包含抬起点', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('画笔'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    const undoBtn = getByLabelText('撤销') as HTMLButtonElement;

    fireEvent.pointerDown(stage, { clientX: 200, clientY: 150, pointerId: 7 });
    fireEvent.pointerMove(stage, { clientX: 202, clientY: 150, pointerId: 7 });
    fireEvent.pointerUp(stage, { clientX: 202, clientY: 150, pointerId: 7 });
    expect(undoBtn.disabled).toBe(true);

    fireEvent.pointerDown(stage, { clientX: 200, clientY: 150, pointerId: 8 });
    fireEvent.pointerMove(stage, { clientX: 203, clientY: 150, pointerId: 8 });
    fireEvent.pointerUp(stage, { clientX: 210, clientY: 150, pointerId: 8 });
    expect(undoBtn.disabled).toBe(false);
    expect(fakeCtx.lineTo).toHaveBeenCalledWith(420, 300);
  });

  it('形状在 pointerup 使用抬起坐标重建并提交', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('矩形'));
    const stage = container.querySelector('[data-screenshot-stage]')!;

    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(stage, { clientX: 200, clientY: 120, pointerId: 2 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 160, pointerId: 2 });
    expect(fakeCtx.strokeRect).toHaveBeenCalledWith(300, 200, 200, 120);
  });

  it('工具栏可访问属性、文字可选中、贴顶标签下移、光标与键盘冒泡兜底', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);

    const red = getByLabelText('颜色 #F5222D') as HTMLButtonElement;
    expect(red.getAttribute('title')).toBe('颜色 #F5222D');
    expect(red.getAttribute('aria-pressed')).toBe('true');
    expect((getByLabelText('颜色 #FFD400') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('false');
    const medium = getByLabelText('线宽 medium') as HTMLButtonElement;
    expect(medium.getAttribute('title')).toBe('线宽 medium');
    expect(medium.getAttribute('aria-pressed')).toBe('true');

    const canvas = container.querySelector('canvas') as HTMLCanvasElement;
    expect(canvas.style.cursor).toBe('crosshair');
    expect((container.querySelector('[data-selection-mask]') as HTMLElement).style.cursor).toBe('default');
    fireEvent.click(getByLabelText('矩形'));
    expect((container.querySelector('[data-selection-mask]') as HTMLElement).style.cursor).toBe('crosshair');

    fireEvent.click(getByLabelText('文字'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 180, clientY: 120, pointerId: 9 });
    fireEvent.pointerUp(stage, { clientX: 180, clientY: 120, pointerId: 9 });
    const textarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
    expect(textarea.className).toContain('select-text');
    expect(textarea.style.userSelect).toBe('text');

    const root = container.querySelector('[data-screenshot-overlay]') as HTMLElement;
    const docListener = vi.fn();
    document.addEventListener('keydown', docListener);
    try {
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    } finally {
      document.removeEventListener('keydown', docListener);
    }
    expect(docListener).not.toHaveBeenCalled();
  });

  it('零宽/零高马赛克拖拽被忽略（不提交、不抛错），有面积马赛克正常提交', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('马赛克'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    const undoBtn = getByLabelText('撤销') as HTMLButtonElement;

    // 水平拖拽 → h=0
    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 20 });
    fireEvent.pointerMove(stage, { clientX: 250, clientY: 100, pointerId: 20 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 100, pointerId: 20 });
    expect(undoBtn.disabled).toBe(true);

    // 垂直拖拽 → w=0
    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 21 });
    fireEvent.pointerMove(stage, { clientX: 150, clientY: 180, pointerId: 21 });
    fireEvent.pointerUp(stage, { clientX: 150, clientY: 180, pointerId: 21 });
    expect(undoBtn.disabled).toBe(true);

    // 有面积拖拽正常提交
    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 22 });
    fireEvent.pointerMove(stage, { clientX: 250, clientY: 180, pointerId: 22 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 180, pointerId: 22 });
    expect(undoBtn.disabled).toBe(false);
  });

  it('非主键不开始拖拽/标注，contextmenu 被阻止', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('矩形'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    const undoBtn = getByLabelText('撤销') as HTMLButtonElement;

    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 30, button: 2 });
    fireEvent.pointerMove(stage, { clientX: 250, clientY: 180, pointerId: 30, button: 2 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 180, pointerId: 30, button: 2 });
    expect(undoBtn.disabled).toBe(true);

    const ctx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    stage.dispatchEvent(ctx);
    expect(ctx.defaultPrevented).toBe(true);
  });

  it('挂载锁定 body 滚动并阻止 overlay wheel 默认滚动，卸载恢复原样式', async () => {
    document.body.style.overflow = 'auto';
    document.body.style.paddingRight = '5px';
    try {
      const { container, unmount } = setup();
      await waitReady(container);
      expect(document.body.style.overflow).toBe('hidden');
      const root = container.querySelector('[data-screenshot-overlay]') as HTMLElement;
      const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
      root.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(true);
      const touchMove = new Event('touchmove', { bubbles: true, cancelable: true });
      root.dispatchEvent(touchMove);
      expect(touchMove.defaultPrevented).toBe(true);
      unmount();
      expect(document.body.style.overflow).toBe('auto');
      expect(document.body.style.paddingRight).toBe('5px');
    } finally {
      document.body.style.overflow = '';
      document.body.style.paddingRight = '';
    }
  });

  it('文字输入提交/取消后焦点回到截图层根容器', async () => {
    const { container, getByLabelText, apiRef } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('文字'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    const root = container.querySelector('[data-screenshot-overlay]') as HTMLElement;

    const openText = (pointerId: number) => {
      fireEvent.pointerDown(stage, { clientX: 180, clientY: 120, pointerId });
      fireEvent.pointerUp(stage, { clientX: 180, clientY: 120, pointerId });
      const textarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
      expect(textarea).toBeTruthy();
      textarea.focus();
      expect(document.activeElement).toBe(textarea);
      return textarea;
    };

    const first = openText(40);
    fireEvent.change(first, { target: { value: '注意' } });
    apiRef.current!.commitText();
    await waitFor(() => expect(container.querySelector('[data-screenshot-text-input]')).toBeNull());
    expect(document.activeElement).toBe(root);

    const second = openText(41);
    fireEvent.change(second, { target: { value: '取消' } });
    apiRef.current!.cancelText();
    await waitFor(() => expect(container.querySelector('[data-screenshot-text-input]')).toBeNull());
    expect(document.activeElement).toBe(root);
  });

  it('快捷键撤销/重做同步更新最新历史（同 tick 内 Enter 使用最新标注）', async () => {
    const { container, getByLabelText, apiRef, onComplete } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('矩形'));
    const stage = container.querySelector('[data-screenshot-stage]')!;

    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 50 });
    fireEvent.pointerMove(stage, { clientX: 250, clientY: 160, pointerId: 50 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 160, pointerId: 50 });
    expect((getByLabelText('撤销') as HTMLButtonElement).disabled).toBe(false);

    fakeCtx.strokeRect.mockClear();
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(fakeCtx.strokeRect).not.toHaveBeenCalled();

    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true }));
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onComplete).toHaveBeenCalledTimes(2);
    expect(fakeCtx.strokeRect).toHaveBeenCalled();
  });

  it('选区贴近顶部时尺寸标签改放选区下方', async () => {
    const { container } = setup();
    await waitReady(container);
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 100, clientY: 0, pointerId: 10 });
    fireEvent.pointerMove(stage, { clientX: 300, clientY: 100, pointerId: 10 });
    fireEvent.pointerUp(stage, { clientX: 300, clientY: 100, pointerId: 10 });
    const label = container.querySelector('[data-testid="selection-size-label"]') as HTMLElement;
    expect(parseFloat(label.style.top)).toBeGreaterThan(0);
  });
});
