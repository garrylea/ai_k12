import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { DraftImageLayer } from './DraftImageLayer';

const IMG = { id: 'i1', src: '/assets/x.png', x: 10, y: 20, w: 100, h: 60 };

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => {}, configurable: true });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('DraftImageLayer', () => {
  it('用 src 渲染贴图', () => {
    const { container } = render(
      <DraftImageLayer images={[IMG]} onImagesChange={() => {}} selectedIds={new Set()} handlesEnabled={false} />,
    );
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/assets/x.png');
  });

  it('删除贴图后回调 onCommit', () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    const { container } = render(
      <DraftImageLayer images={[IMG]} onImagesChange={onChange} selectedIds={new Set(['i1'])} handlesEnabled onCommit={onCommit} />,
    );
    fireEvent.click(container.querySelector('button[aria-label="删除图片"]')!);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('缩放手势结束后回调 onCommit（未拖动也只在结束后调一次）', () => {
    const onCommit = vi.fn();
    const { container } = render(
      <DraftImageLayer images={[IMG]} onImagesChange={() => {}} selectedIds={new Set(['i1'])} handlesEnabled onCommit={onCommit} />,
    );
    const handle = container.querySelector('[data-corner="se"]')!;
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('缩放手势起止回调 onGestureChange（父级据此把手势算进撤销守卫）', () => {
    const onGesture = vi.fn();
    const { container } = render(
      <DraftImageLayer
        images={[IMG]}
        onImagesChange={() => {}}
        selectedIds={new Set(['i1'])}
        handlesEnabled
        onGestureChange={onGesture}
      />,
    );
    const handle = container.querySelector('[data-corner="se"]')!;
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(onGesture).toHaveBeenCalledWith(true);
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(onGesture).toHaveBeenCalledWith(false);
    expect(onGesture.mock.calls).toEqual([[true], [false]]);
  });

  it('手势中选区被清空：主动结束手势（否则父级撤销门闩永远卡死）', () => {
    const onGesture = vi.fn();
    const { container, rerender } = render(
      <DraftImageLayer images={[IMG]} onImagesChange={() => {}} selectedIds={new Set(['i1'])} handlesEnabled onGestureChange={onGesture} />,
    );
    fireEvent.pointerDown(container.querySelector('[data-corner="se"]')!, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(onGesture).toHaveBeenLastCalledWith(true);

    // 控制点随选区消失：pointerup / lostpointercapture 都到不了已卸载的节点
    rerender(
      <DraftImageLayer images={[IMG]} onImagesChange={() => {}} selectedIds={new Set()} handlesEnabled={false} onGestureChange={onGesture} />,
    );
    expect(onGesture).toHaveBeenLastCalledWith(false);
  });

  it('手势中整层卸载：主动结束手势', () => {
    const onGesture = vi.fn();
    const { container, unmount } = render(
      <DraftImageLayer images={[IMG]} onImagesChange={() => {}} selectedIds={new Set(['i1'])} handlesEnabled onGestureChange={onGesture} />,
    );
    fireEvent.pointerDown(container.querySelector('[data-corner="se"]')!, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(onGesture).toHaveBeenLastCalledWith(true);

    unmount();
    expect(onGesture).toHaveBeenLastCalledWith(false);
  });

  it('按 angle 绕中心旋转渲染', () => {
    const { container } = render(
      <DraftImageLayer images={[{ ...IMG, angle: Math.PI / 2 }]} onImagesChange={() => {}} selectedIds={new Set()} handlesEnabled={false} />,
    );
    const outer = container.querySelector('img')!.parentElement!;
    expect(outer.style.transform).toBe(`rotate(${Math.PI / 2}rad)`);
    expect(outer.style.transformOrigin).toBe('center center');
  });

  it('点按角点控制点（未拖动）回调 onCornerPick，不改尺寸', () => {
    const onChange = vi.fn();
    const onPick = vi.fn();
    const onCommit = vi.fn();
    const { container } = render(
      <DraftImageLayer
        images={[IMG]}
        onImagesChange={onChange}
        selectedIds={new Set(['i1'])}
        handlesEnabled
        onCommit={onCommit}
        onCornerPick={onPick}
      />,
    );
    const handle = container.querySelector('[data-corner="nw"]')!;
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 10, clientY: 20 });
    expect(onPick).toHaveBeenCalledWith('i1', 'nw');
    expect(onChange).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('点按角点带 1–2px 手指抖动仍判为点选旋转中心，不触发微缩放', () => {
    const onChange = vi.fn();
    const onPick = vi.fn();
    const { container } = render(
      <DraftImageLayer
        images={[IMG]}
        onImagesChange={onChange}
        selectedIds={new Set(['i1'])}
        handlesEnabled
        onCornerPick={onPick}
      />,
    );
    const handle = container.querySelector('[data-corner="se"]')!;
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 110, clientY: 80 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 111, clientY: 81 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 111, clientY: 81 });
    expect(onPick).toHaveBeenCalledWith('i1', 'se');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('四角缩放光标：左上/右下 nwse-resize，右上/左下 nesw-resize', () => {
    const { container } = render(
      <DraftImageLayer images={[IMG]} onImagesChange={() => {}} selectedIds={new Set(['i1'])} handlesEnabled />,
    );
    const cursorOf = (c: string) => (container.querySelector(`[data-corner="${c}"]`) as HTMLElement).style.cursor;
    expect(cursorOf('nw')).toBe('nwse-resize');
    expect(cursorOf('ne')).toBe('nesw-resize');
    expect(cursorOf('sw')).toBe('nesw-resize');
    expect(cursorOf('se')).toBe('nwse-resize');
  });

  it('旋转后光标随屏幕对角线方向换算（90° 后本地 sw 在屏幕左上，光标应为 nwse-resize）', () => {
    const { container } = render(
      <DraftImageLayer
        images={[{ ...IMG, angle: Math.PI / 2 }]}
        onImagesChange={() => {}}
        selectedIds={new Set(['i1'])}
        handlesEnabled
      />,
    );
    const cursorOf = (c: string) => (container.querySelector(`[data-corner="${c}"]`) as HTMLElement).style.cursor;
    expect(cursorOf('sw')).toBe('nwse-resize');
    expect(cursorOf('nw')).toBe('nesw-resize');
    expect(cursorOf('se')).toBe('nesw-resize');
    expect(cursorOf('ne')).toBe('nwse-resize');
  });

  it('旋转后的四角控制点与图片本体分层，控制层 z-10 不嵌在带 transform 的图片容器内', () => {
    const { container } = render(
      <DraftImageLayer
        images={[{ ...IMG, angle: Math.PI / 2 }]}
        onImagesChange={() => {}}
        selectedIds={new Set(['i1'])}
        handlesEnabled
      />,
    );
    const content = container.querySelector('img')!.parentElement!;
    const handle = container.querySelector('[data-corner="se"]')!;
    const controls = handle.closest('.z-10') as HTMLElement;
    // 图片本体的 transform 会创建层叠上下文：控件层必须在它外面且带 z-10，才能压过 canvas
    expect(controls).toBeTruthy();
    expect(content.contains(controls)).toBe(false);
    expect(controls.style.transform).toBe(content.style.transform);
    expect(controls.style.left).toBe(content.style.left);
    expect(controls.style.width).toBe(content.style.width);
  });

  it('旋转后拖角点缩放：沿贴图自身水平轴，固定对角锚点', () => {
    const onChange = vi.fn();
    const img = { ...IMG, angle: Math.PI / 2 };
    const { container } = render(
      <DraftImageLayer images={[img]} onImagesChange={onChange} selectedIds={new Set(['i1'])} handlesEnabled />,
    );
    const handle = container.querySelector('[data-corner="se"]')!;
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 0, clientY: 0 });
    // 转 90° 后，贴图局部 +x 朝屏幕下方 → 屏幕向下拖 20px = 宽 +20
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 0, clientY: 20 });
    const updater = onChange.mock.calls[0][0] as (prev: typeof img[]) => typeof img[];
    const next = updater([img])[0];
    expect(next.w).toBe(120);
    expect(next.h).toBe(72);
    expect(next.x + next.w / 2).toBeCloseTo(54, 6);
    expect(next.y + next.h / 2).toBeCloseTo(60, 6);
  });
});
