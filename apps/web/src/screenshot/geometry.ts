import type { Point, Rect } from './types';

export const MIN_SELECTION_CSS_PX = 10;
export const TAP_CSS_PX = 3;
export const SELECT_CLICK_CSS_PX = 4;

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const HANDLE_IDS: HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export interface StageFit {
  scale: number;
  cssWidth: number;
  cssHeight: number;
  left: number;
  top: number;
}

export interface ImageBox { left: number; top: number; width: number; height: number; }

export function clampNumber(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}

export function fitStage(srcW: number, srcH: number, viewportW: number, viewportH: number): StageFit {
  const scale = Math.min(viewportW / srcW, viewportH / srcH);
  const cssWidth = srcW * scale;
  const cssHeight = srcH * scale;
  return { scale, cssWidth, cssHeight, left: (viewportW - cssWidth) / 2, top: (viewportH - cssHeight) / 2 };
}

export function pointerToSource(
  clientX: number, clientY: number, box: ImageBox, srcW: number, srcH: number,
): Point {
  const x = box.width > 0 ? ((clientX - box.left) / box.width) * srcW : 0;
  const y = box.height > 0 ? ((clientY - box.top) / box.height) * srcH : 0;
  return { x: clampNumber(x, 0, srcW), y: clampNumber(y, 0, srcH) };
}

export function sourceToCss(point: Point, fit: StageFit, srcW: number, srcH: number): Point {
  return {
    x: fit.left + (point.x / srcW) * fit.cssWidth,
    y: fit.top + (point.y / srcH) * fit.cssHeight,
  };
}

export function sourceThreshold(cssPx: number, scale: number): number {
  return scale > 0 ? cssPx / scale : cssPx;
}

export function minSelectionSize(scale: number): number {
  return Math.max(4, Math.round(MIN_SELECTION_CSS_PX / scale));
}

export function rectFromDrag(
  start: Point, current: Point, bounds: { width: number; height: number }, minSize: number,
): Rect {
  let x = clampNumber(Math.min(start.x, current.x), 0, bounds.width);
  let y = clampNumber(Math.min(start.y, current.y), 0, bounds.height);
  let w = clampNumber(Math.abs(current.x - start.x), minSize, bounds.width);
  let h = clampNumber(Math.abs(current.y - start.y), minSize, bounds.height);
  if (x + w > bounds.width) x = Math.max(0, bounds.width - w);
  if (y + h > bounds.height) y = Math.max(0, bounds.height - h);
  return { x, y, w, h };
}

export function resizeSelection(
  sel: Rect, handle: HandleId, point: Point,
  bounds: { width: number; height: number }, minSize: number,
): Rect {
  let left = sel.x;
  let top = sel.y;
  let right = sel.x + sel.w;
  let bottom = sel.y + sel.h;
  const px = clampNumber(point.x, 0, bounds.width);
  const py = clampNumber(point.y, 0, bounds.height);
  if (handle.includes('w')) left = clampNumber(px, 0, right - minSize);
  if (handle.includes('e')) right = clampNumber(px, left + minSize, bounds.width);
  if (handle.includes('n')) top = clampNumber(py, 0, bottom - minSize);
  if (handle.includes('s')) bottom = clampNumber(py, top + minSize, bounds.height);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function moveSelection(
  sel: Rect, dx: number, dy: number, bounds: { width: number; height: number },
): Rect {
  return {
    x: clampNumber(sel.x + dx, 0, Math.max(0, bounds.width - sel.w)),
    y: clampNumber(sel.y + dy, 0, Math.max(0, bounds.height - sel.h)),
    w: sel.w,
    h: sel.h,
  };
}

export function containsPoint(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
}

export function dimensionLabel(sel: Rect): string {
  return `${Math.round(sel.w)} × ${Math.round(sel.h)}`;
}

export function cropRect(sel: Rect, width: number, height: number): Rect {
  const x = Math.min(Math.max(Math.round(sel.x), 0), Math.max(0, width - 1));
  const y = Math.min(Math.max(Math.round(sel.y), 0), Math.max(0, height - 1));
  return {
    x,
    y,
    w: Math.min(Math.max(Math.round(sel.w), 1), width - x),
    h: Math.min(Math.max(Math.round(sel.h), 1), height - y),
  };
}
