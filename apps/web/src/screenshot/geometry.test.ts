import { describe, expect, it } from 'vitest';
import {
  containsPoint, cropRect, dimensionLabel, fitStage, minSelectionSize, moveSelection,
  pointerToSource, rectFromDrag, resizeSelection, sourceThreshold, sourceToCss,
} from './geometry';

describe('geometry', () => {
  it('fitStage 按 contain 缩放并居中', () => {
    expect(fitStage(2000, 1000, 1000, 800)).toEqual({
      scale: 0.5, cssWidth: 1000, cssHeight: 500, left: 0, top: 150,
    });
    expect(fitStage(2000, 1000, 1000, 500)).toEqual({
      scale: 0.5, cssWidth: 1000, cssHeight: 500, left: 0, top: 0,
    });
  });

  it('pointerToSource / sourceToCss 往返一致并 clamp', () => {
    const fit = fitStage(2000, 1000, 1000, 800);
    const box = { left: fit.left, top: fit.top, width: fit.cssWidth, height: fit.cssHeight };
    expect(pointerToSource(500, 400, box, 2000, 1000)).toEqual({ x: 1000, y: 500 });
    expect(pointerToSource(-10, 9999, box, 2000, 1000)).toEqual({ x: 0, y: 1000 });
    expect(sourceToCss({ x: 1000, y: 500 }, fit, 2000, 1000)).toEqual({ x: 500, y: 400 });
  });

  it('按缩放比换算源像素阈值', () => {
    expect(minSelectionSize(0.5)).toBe(20);
    expect(minSelectionSize(2)).toBe(5);
    expect(minSelectionSize(100)).toBe(4); // 至少 4 源像素
  });

  it('rectFromDrag 归一化、clamp、补齐最小尺寸', () => {
    const bounds = { width: 100, height: 100 };
    expect(rectFromDrag({ x: 80, y: 90 }, { x: 20, y: 30 }, bounds, 4)).toEqual({
      x: 20, y: 30, w: 60, h: 60,
    });
    expect(rectFromDrag({ x: 98, y: 98 }, { x: 100, y: 100 }, bounds, 6)).toEqual({
      x: 94, y: 94, w: 6, h: 6,
    });
  });

  it('resizeSelection 固定对边并限制最小尺寸与边界', () => {
    const sel = { x: 10, y: 10, w: 30, h: 20 };
    const bounds = { width: 100, height: 100 };
    expect(resizeSelection(sel, 'e', { x: 80, y: 0 }, bounds, 5)).toEqual({ x: 10, y: 10, w: 70, h: 20 });
    expect(resizeSelection(sel, 'w', { x: 90, y: 0 }, bounds, 5)).toEqual({ x: 35, y: 10, w: 5, h: 20 });
    expect(resizeSelection(sel, 'nw', { x: 0, y: 0 }, bounds, 5)).toEqual({ x: 0, y: 0, w: 40, h: 30 });
    expect(resizeSelection(sel, 'se', { x: 200, y: 200 }, bounds, 5)).toEqual({ x: 10, y: 10, w: 90, h: 90 });
  });

  it('moveSelection 不能移出边界', () => {
    expect(moveSelection({ x: 10, y: 10, w: 20, h: 20 }, 5, -5, { width: 50, height: 50 }))
      .toEqual({ x: 15, y: 5, w: 20, h: 20 });
    expect(moveSelection({ x: 10, y: 10, w: 20, h: 20 }, 100, 100, { width: 50, height: 50 }))
      .toEqual({ x: 30, y: 30, w: 20, h: 20 });
  });

  it('containsPoint 含边界，边界外一点即 false', () => {
    const rect = { x: 10, y: 20, w: 30, h: 40 };
    expect(containsPoint(rect, { x: 10, y: 20 })).toBe(true);
    expect(containsPoint(rect, { x: 40, y: 60 })).toBe(true);
    expect(containsPoint(rect, { x: 25, y: 40 })).toBe(true);
    expect(containsPoint(rect, { x: 9.99, y: 20 })).toBe(false);
    expect(containsPoint(rect, { x: 40.01, y: 20 })).toBe(false);
    expect(containsPoint(rect, { x: 10, y: 60.01 })).toBe(false);
  });

  it('sourceThreshold 按缩放比换算并防御 0/负缩放', () => {
    expect(sourceThreshold(3, 0.5)).toBe(6);
    expect(sourceThreshold(3, 2)).toBe(1.5);
    expect(sourceThreshold(3, 0)).toBe(3);
    expect(sourceThreshold(3, -1)).toBe(3);
  });

  it('dimensionLabel 四舍五入；cropRect 取整并 clamp', () => {
    expect(dimensionLabel({ x: 0, y: 0, w: 639.6, h: 479.2 })).toBe('640 × 479');
    expect(cropRect({ x: -5, y: 990, w: 100, h: 30 }, 2000, 1000)).toEqual({ x: 0, y: 990, w: 100, h: 10 });
    expect(cropRect({ x: 1999, y: 0, w: 0, h: 10 }, 2000, 1000)).toEqual({ x: 1999, y: 0, w: 1, h: 10 });
  });
});
