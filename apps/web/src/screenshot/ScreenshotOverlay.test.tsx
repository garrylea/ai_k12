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

function setup() {
  const apiRef = createRef<ScreenshotKeyApi>();
  const onComplete = vi.fn();
  const onCancel = vi.fn();
  const view = render(<ScreenshotOverlay screen={SCREEN} copying={false} apiRef={apiRef} onComplete={onComplete} onCancel={onCancel} />);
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
});
