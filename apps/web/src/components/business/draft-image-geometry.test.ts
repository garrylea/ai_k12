import { describe, it, expect } from 'vitest';
import type { DraftImage } from './draft-store';
import {
  imageBounds, imageCenter, imageCorner, imageCorners, imagePivots, pointInImage, rotateImageAround,
} from './draft-image-geometry';

const IMG: DraftImage = { id: 'i1', src: '/assets/x.png', x: 100, y: 100, w: 200, h: 100 };

describe('贴图几何', () => {
  it('未旋转：中心/四角/包围盒与 x/y/w/h 一致', () => {
    expect(imageCenter(IMG)).toEqual({ x: 200, y: 150 });
    expect(imageCorners(IMG)).toEqual([
      { x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 200 }, { x: 100, y: 200 },
    ]);
    expect(imageBounds(IMG)).toEqual({ x0: 100, y0: 100, x1: 300, y1: 200 });
  });

  it('绕中心转 90°：四角跟着转，包围盒交换宽高', () => {
    const im = { ...IMG, angle: Math.PI / 2 };
    expect(imageCenter(im)).toEqual({ x: 200, y: 150 });
    const c = imageCorner(im, 'nw');
    expect(c.x).toBeCloseTo(250, 6);
    expect(c.y).toBeCloseTo(50, 6);
    const b = imageBounds(im);
    expect(b.x0).toBeCloseTo(150, 6);
    expect(b.x1).toBeCloseTo(250, 6);
    expect(b.y0).toBeCloseTo(50, 6);
    expect(b.y1).toBeCloseTo(250, 6);
  });

  it('命中判定按旋转后的矩形（转 90° 后原来的横向位置不再命中）', () => {
    const im = { ...IMG, angle: Math.PI / 2 };
    expect(pointInImage(im, 200, 150)).toBe(true);
    expect(pointInImage(im, 200, 55)).toBe(true);
    expect(pointInImage(im, 110, 150)).toBe(false);
  });

  it('旋转中心候选：中心 + 四角，默认中心', () => {
    const pivots = imagePivots(IMG);
    expect(pivots.defaultCenter).toEqual({ x: 200, y: 150 });
    expect(pivots.candidates).toHaveLength(5);
    expect(pivots.candidates[0]).toMatchObject({ id: 'center', x: 200, y: 150 });
    expect(pivots.candidates.slice(1).map((p) => [p.x, p.y])).toEqual([
      [100, 100], [300, 100], [300, 200], [100, 200],
    ]);
  });

  it('绕中心旋转：中心不动、角度累加', () => {
    const out = rotateImageAround(IMG, 200, 150, Math.PI / 2);
    expect(imageCenter(out).x).toBeCloseTo(200, 6);
    expect(imageCenter(out).y).toBeCloseTo(150, 6);
    expect(out.angle).toBeCloseTo(Math.PI / 2, 6);
  });

  it('绕角点旋转：该角保持不动，中心绕角点转', () => {
    const pivot = imageCorner(IMG, 'nw'); // (100,100)
    const out = rotateImageAround(IMG, pivot.x, pivot.y, Math.PI / 2);
    const corner = imageCorner(out, 'nw');
    expect(corner.x).toBeCloseTo(100, 6);
    expect(corner.y).toBeCloseTo(100, 6);
    // 原中心 (200,150) 绕 (100,100) 转 +90° → (50,200)
    expect(imageCenter(out).x).toBeCloseTo(50, 6);
    expect(imageCenter(out).y).toBeCloseTo(200, 6);
  });
});
