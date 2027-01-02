import { describe, it, expect } from 'vitest';
import { fitFunctionCurve, fitInversePair } from './draft-curve-fit';

type Pt = { x: number; y: number };

/** 手画二次曲线：y = 0.004(x-150)² + 40，x∈[50,250]，叠加抖动与左臂不对称变形 */
function noisyParabola(): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= 120; i++) {
    const t = i / 120;
    const x = 50 + 200 * t;
    let y = 0.004 * (x - 150) ** 2 + 40;
    // 左臂额外抬起：模拟手画左右不对称
    if (x < 150) y += 0.08 * (150 - x) * (1 - Math.sin(t * 3));
    y += 6 * Math.sin(i * 1.7) + 3 * Math.cos(i * 3.1);
    out.push({ x, y });
  }
  return out;
}

/** 手画二次曲线（干净，便于验证拟合后就是标准抛物线） */
function cleanParabola(): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= 120; i++) {
    const x = 50 + 200 * (i / 120);
    out.push({ x, y: 0.004 * (x - 150) ** 2 + 40 });
  }
  return out;
}

/** 手画反比例单支：y = 100 + 8000/(x-200)，x∈[228,338]（x>200 分支） */
function noisyHyperbola(noise = 6): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= 140; i++) {
    const x = 228 + 110 * (i / 140);
    const y = 100 + 8000 / (x - 200) + noise * Math.sin(i * 1.3) + noise * 0.4 * Math.cos(i * 2.7);
    out.push({ x, y });
  }
  return out;
}

function cleanHyperbolaOneBranch(): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= 140; i++) {
    const x = 228 + 110 * (i / 140);
    out.push({ x, y: 100 + 8000 / (x - 200) });
  }
  return out;
}

describe('draft-curve-fit：手写曲线识别与纠正', () => {
  it('干净的二次曲线识别为 quadratic，输出点落在同一抛物线上且左右对称', () => {
    const res = fitFunctionCurve(cleanParabola());
    expect(res?.kind).toBe('quadratic');
    const pts = res!.points;
    expect(pts.length).toBeGreaterThan(20);
    // 方向保持左→右
    expect(pts[0].x).toBeLessThan(pts[pts.length - 1].x);
    expect(pts[0].x).toBeCloseTo(50, 0);
    expect(pts[pts.length - 1].x).toBeCloseTo(250, 0);
    for (const p of pts) {
      expect(Math.abs(p.y - (0.004 * (p.x - 150) ** 2 + 40))).toBeLessThan(0.5);
    }
    // 顶点 x=150 两侧对称：取距离顶点相同 dx 的两点，y 应相等
    const left = pts.find((p) => p.x > 90)!;
    const right = pts.find((p) => p.x > 205)!;
    const dxL = 150 - left.x;
    const dxR = right.x - 150;
    expect(Math.abs(dxL - dxR)).toBeLessThan(4);
    expect(Math.abs(left.y - right.y)).toBeLessThan(5);
  });

  it('抖动且左右不对称的手画二次曲线也能识别，纠正为平滑抛物线', () => {
    const res = fitFunctionCurve(noisyParabola());
    expect(res?.kind).toBe('quadratic');
    const pts = res!.points;
    // 纠正后不再有手抖毛刺：相邻点的二阶差分应稳定（拟合抛物线二阶导为常数）
    const xs = pts.map((p) => p.x);
    expect(xs[0]).toBeLessThan(xs[xs.length - 1]);
    // 用输出点检查它确实落在某条抛物线上（三个等距点的二阶差分一致）
    const n = pts.length;
    const i0 = Math.floor(n * 0.15);
    const i1 = Math.floor(n * 0.5);
    const i2 = Math.floor(n * 0.85);
    const [p0, p1, p2] = [pts[i0], pts[i1], pts[i2]];
    // 三点求过它们的抛物线系数（Vandermonde 行列式）
    const x0 = p0.x, x1 = p1.x, x2 = p2.x;
    const denom = (x0 - x1) * (x0 - x2) * (x1 - x2);
    expect(Math.abs(denom)).toBeGreaterThan(1e-6);
    const a = (x2 * (p1.y - p0.y) + x1 * (p0.y - p2.y) + x0 * (p2.y - p1.y)) / denom;
    expect(a).toBeGreaterThan(0.002); // 明显弯曲的开口向上抛物线（屏幕坐标向下）
    // 对称轴位置 x_v = 顶点附近；验证所有输出点都贴这条抛物线
    const b = (x2 * x2 * (p0.y - p1.y) + x1 * x1 * (p2.y - p0.y) + x0 * x0 * (p1.y - p2.y)) / denom;
    const c = (x1 * x2 * (x1 - x2) * p0.y + x2 * x0 * (x2 - x0) * p1.y + x0 * x1 * (x0 - x1) * p2.y) / denom;
    for (const p of pts) {
      expect(Math.abs(a * p.x * p.x + b * p.x + c - p.y)).toBeLessThan(0.2);
    }
  });

  it('鼠标快速一拖的小而稀疏点列（7 个点、100×35）也能纠正为抛物线', () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      const u = t * 2 - 1;
      pts.push({ x: 100 + 100 * t, y: 80 + 35 * (u < 0 ? 0.8 : 1) * u * u });
    }
    const res = fitFunctionCurve(pts);
    expect(res?.kind).toBe('quadratic');
    const out = res!.points;
    expect(out.length).toBeGreaterThan(15);
    const p0 = out[0], p1 = out[Math.floor(out.length / 2)], p2 = out[out.length - 1];
    const denom = (p0.x - p1.x) * (p0.x - p2.x) * (p1.x - p2.x);
    const a = (p2.x * (p1.y - p0.y) + p1.x * (p0.y - p2.y) + p0.x * (p2.y - p1.y)) / denom;
    const b = (p2.x * p2.x * (p0.y - p1.y) + p1.x * p1.x * (p2.y - p0.y) + p0.x * p0.x * (p1.y - p2.y)) / denom;
    const c = (p1.x * p2.x * (p1.x - p2.x) * p0.y + p2.x * p0.x * (p2.x - p0.x) * p1.y + p0.x * p1.x * (p0.x - p1.x) * p2.y) / denom;
    for (const p of out) {
      expect(Math.abs(a * p.x * p.x + b * p.x + c - p.y)).toBeLessThan(0.5);
    }
  });

  it('单支反比例函数也能平滑纠正，识别为 inverse', () => {
    const res = fitFunctionCurve(noisyHyperbola());
    expect(res?.kind).toBe('inverse');
    const pts = res!.points;
    expect(pts.length).toBeGreaterThan(30);
    // 纠正后应该非常贴近光滑的双曲线分支（用已知原函数近似校验，允许拟合中心轻微偏移）
    let maxErr = 0;
    for (const p of pts) {
      const ideal = 100 + 8000 / (p.x - 200);
      maxErr = Math.max(maxErr, Math.abs(p.y - ideal));
    }
    expect(maxErr).toBeLessThan(8);
  });

  it('干净反比例分支拟合后精确落在双曲线上', () => {
    const res = fitFunctionCurve(cleanHyperbolaOneBranch());
    expect(res?.kind).toBe('inverse');
    for (const p of res!.points) {
      expect(Math.abs(p.y - (100 + 8000 / (p.x - 200)))).toBeLessThan(0.5);
    }
  });

  it('贴近渐近线的陡峭反比例分支：纠正输出精确落在拟合双曲线上（不切角）', () => {
    // y = 100 + 4000/(x-200)，x∈[202,302]：x=202 处 dx=2，曲线极陡。
    // 固定步长均匀 x 采样在陡端欠采样，弧长重采样若沿弦插值 y 就会「切角」，输出点偏离双曲线。
    // 判据：从输出点反解双曲线参数，所有点须精确落在同一条 (x-h)(y-v)=k 上（弦插值会到 ~1e-2）。
    const f = (x: number) => 100 + 4000 / (x - 200);
    const pts: Pt[] = [];
    for (let i = 0; i <= 200; i++) {
      const x = 202 + 100 * (i / 200);
      pts.push({ x, y: f(x) });
    }
    const res = fitFunctionCurve(pts);
    expect(res?.kind).toBe('inverse');
    const all = res!.points;
    expect(all.length).toBeGreaterThan(30);
    // (x-h)(y-v)=k 展开为 xy = v·x + h·y + (k-hv)，对 [x,y,1] 线性最小二乘解出 v、h、k-hv
    const n = all.length;
    let Sx = 0, Sy = 0, Sz = 0, Sxx = 0, Sxy = 0, Syy = 0, Sxz = 0, Syz = 0;
    for (const p of all) {
      const z = p.x * p.y;
      Sx += p.x; Sy += p.y; Sz += z;
      Sxx += p.x * p.x; Sxy += p.x * p.y; Syy += p.y * p.y;
      Sxz += p.x * z; Syz += p.y * z;
    }
    const M = [[Sxx, Sxy, Sx, Sxz], [Sxy, Syy, Sy, Syz], [Sx, Sy, n, Sz]];
    for (let c = 0; c < 3; c++) {
      let piv = c;
      for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      [M[c], M[piv]] = [M[piv], M[c]];
      const d = M[c][c];
      for (let j = c; j < 4; j++) M[c][j] /= d;
      for (let r = 0; r < 3; r++) if (r !== c) {
        const fa = M[r][c];
        for (let j = c; j < 4; j++) M[r][j] -= fa * M[c][j];
      }
    }
    const v = M[0][3], h = M[1][3], k = M[2][3] + h * v;
    let maxRel = 0;
    for (const p of all) maxRel = Math.max(maxRel, Math.abs((p.x - h) * (p.y - v) - k) / Math.abs(k));
    expect(maxRel).toBeLessThan(1e-6);
  });

  it('从右往左画的曲线纠正后方向保持不变', () => {
    const pts = [...noisyHyperbola()].reverse();
    const res = fitFunctionCurve(pts);
    expect(res?.kind).toBe('inverse');
    const out = res!.points;
    expect(out[0].x).toBeGreaterThan(out[out.length - 1].x);
    expect(out[0].x).toBeGreaterThan(out[out.length - 2].x);
  });

  it('直线、绕圈、波浪、手写小笔画不被误判为函数曲线', () => {
    // 近似直线（带轻微抖动）
    const line: Pt[] = [];
    for (let i = 0; i <= 100; i++) {
      line.push({ x: 50 + 200 * (i / 100), y: 100 + 20 * (i / 100) + 1.2 * Math.sin(i) });
    }
    expect(fitFunctionCurve(line)).toBeNull();

    // 绕圈（x 先增后减，不是单值函数）
    const circle: Pt[] = [];
    for (let i = 0; i <= 160; i++) {
      const ang = (i / 160) * Math.PI * 2;
      circle.push({ x: 150 + 80 * Math.cos(ang), y: 150 + 80 * Math.sin(ang) });
    }
    expect(fitFunctionCurve(circle)).toBeNull();

    // 波浪线（弯曲方向反复变化）
    const wavy: Pt[] = [];
    for (let i = 0; i <= 140; i++) {
      const x = 40 + 260 * (i / 140);
      wavy.push({ x, y: 150 + 30 * Math.sin(i / 12) + 20 * Math.cos(i / 5) });
    }
    expect(fitFunctionCurve(wavy)).toBeNull();

    // 手写小号曲线（尺寸太小，不当作函数图象）
    const small: Pt[] = [];
    for (let i = 0; i <= 40; i++) {
      const x = 100 + 40 * (i / 40);
      small.push({ x, y: 100 + 0.05 * (x - 120) ** 2 });
    }
    expect(fitFunctionCurve(small)).toBeNull();

    // 尖锐折线（V 字勾 / 大勾号）：即使二次拟合残差能过，也不能当成抛物线
    const segment = (a: Pt, b: Pt): Pt[] => {
      const out: Pt[] = [];
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
      return out;
    };
    const vWide = [...segment({ x: 40, y: 140 }, { x: 140, y: 200 }), ...segment({ x: 140, y: 200 }, { x: 300, y: 110 }).slice(1)];
    expect(fitFunctionCurve(vWide)).toBeNull();
    const vShallow = [...segment({ x: 40, y: 120 }, { x: 140, y: 190 }), ...segment({ x: 140, y: 190 }, { x: 280, y: 150 }).slice(1)];
    expect(fitFunctionCurve(vShallow)).toBeNull();
  });

  it('手画半圆弧不会被当成抛物线纠正（圆弧拟合明显更好时拒绝）', () => {
    const arc: Pt[] = [];
    for (let i = 0; i <= 120; i++) {
      const ang = Math.PI + (Math.PI * i) / 120;
      arc.push({ x: 150 + 80 * Math.cos(ang), y: 150 + 80 * Math.sin(ang) });
    }
    expect(fitFunctionCurve(arc)).toBeNull();
  });

  it('两支反比例函数联合纠正：共享同一组 (h,v,k)，两支关于中心对称', () => {
    const h = 200;
    const v = 300;
    const k = 6000;
    const left: Pt[] = [];
    for (let i = 0; i <= 100; i++) {
      const x = 80 + 90 * (i / 100);
      left.push({ x, y: v + k / (x - h) + 4 * Math.sin(i * 1.2) });
    }
    const right: Pt[] = [];
    for (let i = 0; i <= 110; i++) {
      const x = 230 + 100 * (i / 110);
      // 右支故意整体上移并加弯曲：单独拟合会左右不对称
      right.push({ x, y: v + k / (x - h) + 8 * Math.sin(i * 1.1) + 12 });
    }
    const pair = fitInversePair(left, right);
    expect(pair).not.toBeNull();
    expect(Math.abs(pair!.h - h)).toBeLessThan(5);
    expect(Math.abs(pair!.v - v)).toBeLessThan(15);
    expect(Math.abs(pair!.k - k) / k).toBeLessThan(0.12);
    // 两支输出点都精确落在同一双曲线上 → 天然中心对称
    for (const p of [...pair!.first, ...pair!.second]) {
      const prod = (p.x - pair!.h) * (p.y - pair!.v);
      expect(Math.abs(prod - pair!.k) / Math.abs(pair!.k)).toBeLessThan(1e-4);
    }
    // 左支 x < h、右支 x > h
    expect(pair!.first.every((p) => p.x < pair!.h)).toBe(true);
    expect(pair!.second.every((p) => p.x > pair!.h)).toBe(true);
  });

  it('两支在同侧时不做联动拟合', () => {
    const h = 200;
    const v = 300;
    const k = 6000;
    const a: Pt[] = [];
    const b: Pt[] = [];
    for (let i = 0; i <= 100; i++) {
      const x1 = 230 + 50 * (i / 100);
      const x2 = 290 + 50 * (i / 100);
      a.push({ x: x1, y: v + k / (x1 - h) });
      b.push({ x: x2, y: v + k / (x2 - h) });
    }
    expect(fitInversePair(a, b)).toBeNull();
  });
});
