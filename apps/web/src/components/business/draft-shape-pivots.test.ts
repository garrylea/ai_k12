import { describe, it, expect } from 'vitest';
import { convexHull, rectangleCorners, triangleCorners, strokePivots, strokeFrameCorners, nearestPivot } from './draft-shape-pivots';

type Pt = { x: number; y: number };

/** 与白板图形工具同款采样：沿各边按 ~3px 步长加密 + 末点闭合回起点 */
function samplePoly(v: [number, number][]): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < v.length; i++) {
    const a = v[i];
    const b = v[(i + 1) % v.length];
    const m = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
    for (let j = 0; j < m; j++) {
      pts.push({ x: a[0] + (b[0] - a[0]) * (j / m), y: a[1] + (b[1] - a[1]) * (j / m) });
    }
  }
  pts.push({ x: v[0][0], y: v[0][1] });
  return pts;
}

function sampleRect(x0: number, y0: number, x1: number, y1: number): Pt[] {
  return samplePoly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
}

/** 三角形 (100,100)-(200,100)-(100,160)：重心 (133.33,120)，包围盒中心 (150,130) —— 两者故意不同 */
function sampleTriangle(): Pt[] {
  return samplePoly([[100, 100], [200, 100], [100, 160]]);
}

function rotate(pts: Pt[], cx: number, cy: number, deg: number): Pt[] {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return pts.map((p) => ({
    x: cx + (p.x - cx) * c - (p.y - cy) * s,
    y: cy + (p.x - cx) * s + (p.y - cy) * c,
  }));
}

const sortPts = (pts: ReadonlyArray<Pt>) =>
  pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).sort();

describe('convexHull', () => {
  it('矩形采样点的凸包正好是四个角（共线点被剔除）', () => {
    const hull = convexHull(sampleRect(100, 100, 200, 160));
    expect(hull).toHaveLength(4);
  });

  it('椭圆采样点凸包顶点很多，不是四角', () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 64; i++) {
      const a = (2 * Math.PI * i) / 64;
      pts.push({ x: 150 + 80 * Math.cos(a), y: 130 + 40 * Math.sin(a) });
    }
    expect(convexHull(pts).length).toBeGreaterThan(4);
  });
});

describe('rectangleCorners', () => {
  it('轴对齐矩形：四角坐标正确', () => {
    const corners = rectangleCorners(sampleRect(100, 100, 200, 160));
    expect(corners).not.toBeNull();
    expect(sortPts(corners!)).toEqual(sortPts([
      { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 160 }, { x: 100, y: 160 },
    ]));
  });

  it('已旋转 30° 的矩形仍能认出，角点跟着转', () => {
    const pts = rotate(sampleRect(100, 100, 200, 160), 150, 130, 30);
    const corners = rectangleCorners(pts);
    expect(corners).not.toBeNull();
    const expected = rotate(
      [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 160 }, { x: 100, y: 160 }],
      150, 130, 30,
    );
    expect(sortPts(corners!)).toEqual(sortPts(expected));
  });

  it('平行四边形（四角不是直角）不算矩形', () => {
    const v: Pt[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 130, y: 60 }, { x: 30, y: 60 }];
    const pts: Pt[] = [];
    for (let i = 0; i < 4; i++) {
      const a = v[i];
      const b = v[(i + 1) % 4];
      const m = 40;
      for (let j = 0; j < m; j++) pts.push({ x: a.x + (b.x - a.x) * (j / m), y: a.y + (b.y - a.y) * (j / m) });
    }
    expect(rectangleCorners(pts)).toBeNull();
  });

  it('开口的 U 形不算矩形（缺一条边）', () => {
    const all = sampleRect(100, 100, 200, 160);
    // 只留左、下、右三条边（去掉 y≈100 的上边）
    const u = all.filter((p) => p.y > 101);
    expect(rectangleCorners(u)).toBeNull();
  });

  it('三角形不算矩形', () => {
    const v: Pt[] = [{ x: 100, y: 100 }, { x: 220, y: 100 }, { x: 100, y: 200 }];
    const pts: Pt[] = [];
    for (let i = 0; i < 3; i++) {
      const a = v[i];
      const b = v[(i + 1) % 3];
      const m = 40;
      for (let j = 0; j < m; j++) pts.push({ x: a.x + (b.x - a.x) * (j / m), y: a.y + (b.y - a.y) * (j / m) });
    }
    expect(rectangleCorners(pts)).toBeNull();
  });

  it('手写乱涂不算矩形', () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 200; i++) {
      pts.push({ x: 100 + i * 0.5, y: 130 + Math.sin(i / 3) * 40 + Math.cos(i / 7) * 12 });
    }
    expect(rectangleCorners(pts)).toBeNull();
  });
});

describe('strokePivots', () => {
  it('直线：默认中点，候选 = 中点 + 两端', () => {
    const sp = strokePivots([{ x: 100, y: 100 }, { x: 200, y: 100 }])!;
    expect(sp.defaultCenter).toEqual({ x: 150, y: 100 });
    expect(sp.candidates).toEqual([
      { id: 'mid', x: 150, y: 100 },
      { id: 'start', x: 100, y: 100 },
      { id: 'end', x: 200, y: 100 },
    ]);
  });

  it('矩形：中心 + 四角，共 5 个候选，默认中心=矩形中心', () => {
    const sp = strokePivots(sampleRect(100, 100, 200, 160))!;
    expect(sp).not.toBeNull();
    expect(sp.candidates).toHaveLength(5);
    expect(sp.defaultCenter.x).toBeCloseTo(150, 6);
    expect(sp.defaultCenter.y).toBeCloseTo(130, 6);
    expect(sortPts(sp.candidates.filter((p) => p.id !== 'center'))).toEqual(sortPts([
      { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 160 }, { x: 100, y: 160 },
    ]));
  });

  it('三角形：重心 + 三个顶点，共 4 个候选，默认中心=重心（不是包围盒中心）', () => {
    const sp = strokePivots(sampleTriangle())!;
    expect(sp).not.toBeNull();
    expect(sp.candidates).toHaveLength(4);
    // 重心 = 三个顶点平均 = (133.33, 120)；包围盒中心是 (150,130)，两者不同
    expect(sp.defaultCenter.x).toBeCloseTo(400 / 3, 6);
    expect(sp.defaultCenter.y).toBeCloseTo(120, 6);
    expect(sortPts(sp.candidates.filter((p) => p.id !== 'center'))).toEqual(sortPts([
      { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 100, y: 160 },
    ]));
  });

  it('其它图形返回 null（仍绕包围盒中心）', () => {
    expect(strokePivots([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }])).toBeNull();
  });
});

describe('triangleCorners', () => {
  it('三角形三边采样：认得出来', () => {
    expect(triangleCorners(sampleTriangle())).not.toBeNull();
  });

  it('已旋转 30° 的三角形仍能认出', () => {
    expect(triangleCorners(rotate(sampleTriangle(), 150, 130, 30))).not.toBeNull();
  });

  it('矩形不是三角形', () => {
    expect(triangleCorners(sampleRect(100, 100, 200, 160))).toBeNull();
  });

  it('开口的 V 形（少一条边）不算三角形', () => {
    const v = sampleTriangle().filter((p) => !(p.y < 101 && p.x > 101));
    expect(triangleCorners(v)).toBeNull();
  });
});

describe('nearestPivot', () => {
  const pivots = [
    { id: 'a', x: 100, y: 100 },
    { id: 'b', x: 140, y: 100 },
  ];

  it('取最近且在命中半径内', () => {
    expect(nearestPivot(pivots, 106, 100, 16)?.id).toBe('a');
    expect(nearestPivot(pivots, 134, 100, 16)?.id).toBe('b');
  });

  it('超出半径返回 null', () => {
    expect(nearestPivot(pivots, 120, 100, 16)).toBeNull();
  });
});

describe('strokeFrameCorners', () => {
  it('水平直线 → 沿线段方向的窄框（外扩 pad）', () => {
    const f = strokeFrameCorners([{ x: 100, y: 100 }, { x: 200, y: 100 }], 4);
    expect(f).not.toBeNull();
    expect(sortPts(f!)).toEqual(sortPts([
      { x: 96, y: 96 }, { x: 204, y: 96 }, { x: 204, y: 104 }, { x: 96, y: 104 },
    ]));
  });

  it('轴对齐矩形 → 沿四边的外扩框', () => {
    const f = strokeFrameCorners(sampleRect(100, 100, 200, 160), 4);
    expect(f).not.toBeNull();
    expect(sortPts(f!)).toEqual(sortPts([
      { x: 96, y: 96 }, { x: 204, y: 96 }, { x: 204, y: 164 }, { x: 96, y: 164 },
    ]));
  });

  it('旋转 30° 后的矩形 → 框跟着矩形朝向转', () => {
    const pts = rotate(sampleRect(100, 100, 200, 160), 150, 130, 30);
    const f = strokeFrameCorners(pts, 4);
    expect(f).not.toBeNull();
    const expected = rotate(
      [{ x: 96, y: 96 }, { x: 204, y: 96 }, { x: 204, y: 164 }, { x: 96, y: 164 }],
      150, 130, 30,
    );
    expect(sortPts(f!)).toEqual(sortPts(expected));
  });

  it('手写乱涂/非直线非矩形返回 null（调用方仍用 AABB）', () => {
    expect(strokeFrameCorners([{ x: 0, y: 0 }, { x: 10, y: 15 }, { x: 25, y: 5 }, { x: 40, y: 30 }], 4)).toBeNull();
  });
});
