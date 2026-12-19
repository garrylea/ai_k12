/** 贴图几何（纯几何，无 DOM/React，便于单测）。
 *
 *  贴图数据存 `x/y/w/h`（未旋转时的左上角与尺寸）+ `angle`（绕贴图中心顺时针，rad）。
 *  旋转绕任意指定中心时：中心点跟着转、`angle` 累加，`x/y` 始终保持「未旋转外框」的左上角，
 *  这样 DOM 用 `transform: rotate(angle)` 画出的位置与命中/包围盒/快照完全一致。
 */

import type { DraftImage } from './draft-store';
import type { PivotCandidate, ShapePivots } from './draft-shape-pivots';

export type ImageCorner = 'nw' | 'ne' | 'se' | 'sw';

export interface ImagePoint {
  x: number;
  y: number;
}

export interface ImageBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function imageAngle(im: Pick<DraftImage, 'angle'>): number {
  return im.angle ?? 0;
}

export function imageCenter(im: Pick<DraftImage, 'x' | 'y' | 'w' | 'h'>): ImagePoint {
  return { x: im.x + im.w / 2, y: im.y + im.h / 2 };
}

/** 旋转后的四个角（顺序 nw → ne → se → sw，世界坐标） */
export function imageCorners(im: DraftImage): ImagePoint[] {
  return (['nw', 'ne', 'se', 'sw'] as const).map((c) => imageCorner(im, c));
}

/** 单个角点的世界坐标（随 angle 旋转） */
export function imageCorner(im: DraftImage, corner: ImageCorner): ImagePoint {
  const c = imageCenter(im);
  const a = imageAngle(im);
  const sx = corner === 'ne' || corner === 'se' ? 1 : -1;
  const sy = corner === 'sw' || corner === 'se' ? 1 : -1;
  const lx = (sx * im.w) / 2;
  const ly = (sy * im.h) / 2;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return { x: c.x + lx * cos - ly * sin, y: c.y + lx * sin + ly * cos };
}

/** 贴图旋转后的轴对齐包围盒（用于选中框、旋转手柄定位、框选相交、滚动纸面底部） */
export function imageBounds(im: DraftImage): ImageBounds {
  if (imageAngle(im) === 0) {
    return { x0: im.x, y0: im.y, x1: im.x + im.w, y1: im.y + im.h };
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of imageCorners(im)) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

/** 点是否落在贴图内（先按 -angle 转回贴图局部坐标，再加 pad 外扩） */
export function pointInImage(im: DraftImage, x: number, y: number, pad = 0): boolean {
  const c = imageCenter(im);
  const a = imageAngle(im);
  const dx = x - c.x;
  const dy = y - c.y;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  return Math.abs(lx) <= im.w / 2 + pad && Math.abs(ly) <= im.h / 2 + pad;
}

/** 贴图的旋转中心候选点：中心 + 四角（与矩形图形一致，默认中心） */
export function imagePivots(im: DraftImage): ShapePivots {
  const center = imageCenter(im);
  const candidates: PivotCandidate[] = [
    { id: 'center', x: center.x, y: center.y },
    ...imageCorners(im).map((p, i) => ({ id: `corner-${i}`, x: p.x, y: p.y })),
  ];
  return { candidates, defaultCenter: center };
}

function normalizeAngle(a: number): number {
  const twoPi = Math.PI * 2;
  let r = a % twoPi;
  if (r > Math.PI) r -= twoPi;
  if (r <= -Math.PI) r += twoPi;
  return r;
}

/** 把贴图绕空间点 (px, py) 旋转 angle 弧度：贴图中心绕 pivot 公转 + 自身 angle 累加（刚性旋转） */
export function rotateImageAround(im: DraftImage, px: number, py: number, angle: number): DraftImage {
  if (angle === 0) return im;
  const c = imageCenter(im);
  const dx = c.x - px;
  const dy = c.y - py;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const nx = px + dx * cos - dy * sin;
  const ny = py + dx * sin + dy * cos;
  return {
    ...im,
    x: nx - im.w / 2,
    y: ny - im.h / 2,
    angle: normalizeAngle(imageAngle(im) + angle),
  };
}
