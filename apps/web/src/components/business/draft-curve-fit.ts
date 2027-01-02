/** 草稿白板手写曲线识别与纠正（纯几何，无 DOM/React，便于单测）。
 *
 *  要求（2027-01-02 用户）：学生用涂鸦笔画二次函数 / 反比例函数图象时往往不平滑、不对称，
 *  抬笔后自动识别轨迹并按最小二乘拟合，替换为同一轨迹上的平滑函数曲线。
 *  - 二次函数（竖轴）：y = a(x - xm)² + b(x - xm) + c；顶点在笔画 x 范围内，天然左右对称。
 *  - 反比例函数：y = v + k/(x - h)，即中心在 (h, v)、渐近线平行坐标轴的直角双曲线；
 *    单支独立拟合；若前一笔恰好是另一支，可联合拟合共享 (h, v, k)，两支天然关于 (h, v) 中心对称。
 *
 *  识别门槛宁严勿松：草稿手写笔还承担演算文字，只有同时满足
 *  「x 单调（函数图象）/ 尺寸够大 / 残差够小 / 相对直线拟合有显著弯曲 / 非圆弧」才替换，
 *  拿不准（两个模型都像）就保持原笔迹不动。 */
import type { DraftPoint } from './draft-store';

export type FunctionCurveKind = 'quadratic' | 'inverse';

export interface CurveCorrection {
  kind: FunctionCurveKind;
  /** 拟合后按弧长均匀采样的平滑点列（方向与原始笔迹一致，pressure 固定 0.5） */
  points: DraftPoint[];
}

export interface InversePairCorrection {
  first: DraftPoint[];
  second: DraftPoint[];
  /** 两支共享的双曲线参数 y = v + k / (x - h)，对称中心 (h, v) */
  h: number;
  v: number;
  k: number;
}

interface Pt {
  x: number;
  y: number;
}

/** 手写点数下限：低于此不参与识别（鼠标快速一拖可能只有 5~10 个 pointermove 采样点） */
const MIN_POINTS = 5;
/** 笔迹总长下限（CSS px）：过滤文字/数字/标点等小笔画 */
const MIN_PATH_LENGTH = 70;
/** 包围盒对角线下限（CSS px） */
const MIN_SPAN = 45;
/** 横向跨度下限（CSS px）：函数图象必须有明显的 x 走向 */
const MIN_X_SPAN = 30;
/** x 单调性比例下限：|净 x 位移| / 总横向路程；来回绕圈/闭合图形直接淘汰 */
const MIN_MONOTONIC_RATIO = 0.8;
/** 拟合前按弧长重采样步长（CSS px）：避免书写快慢导致点密度不均、顶点权重偏大 */
const FIT_RESAMPLE_STEP = 4;
/** 纠正后曲线采样步长（CSS px）：与圆规弧采样一致 */
const OUTPUT_SAMPLE_STEP = 3;
/** 残差容忍（CSS px）：随笔画包围盒对角线放大，封顶 16px（允许学生手画粗糙，但锯齿/怪线） */
function residualTolerance(span: number): number {
  return Math.min(16, Math.max(5, 0.06 * span));
}
/** 弯曲显著性下限（CSS px）：拟合曲线相对端点弦/直线拟合的最大偏离，排除近似直线被硬掰成曲线 */
function minCurvatureDeviation(span: number): number {
  return Math.max(8, 0.05 * span);
}
/** 相对直线拟合的残差改善要求：曲线拟合残差必须降到直线残差的 65% 以下 */
const MAX_LINEAR_RESIDUAL_RATIO = 0.65;
/** 两个模型都过门槛时，胜者残差须至少低 25%，否则视为形态模糊、不替换 */
const MODEL_WIN_MARGIN = 0.75;
/** 二次模型结构上不成立（如单侧弧）时，反比例模型残差须比二次拟合低至少 15% 才认作双曲线分支 */
const INVERSE_OVER_QUAD_MAX_RATIO = 0.85;
/** 拟合 x（竖直轴）二次 / 双曲线时的最小二乘数值下限 */
const EPS = 1e-9;

interface Prepared {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  xSpan: number;
  ySpan: number;
  span: number;
  /** 原始笔迹是否从右往左画（输出采样点需按原方向返回） */
  reversed: boolean;
  resampled: Pt[];
}

function solve3(matrix: number[][], rhs: number[]): [number, number, number] | null {
  const m = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    if (Math.abs(m[pivot][col]) < EPS) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    const p = m[col][col];
    for (let j = col; j < 4; j++) m[col][j] /= p;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = m[r][col];
      for (let j = col; j < 4; j++) m[r][j] -= factor * m[col][j];
    }
  }
  return [m[0][3], m[1][3], m[2][3]];
}

/** 折线按弧长均匀重采样（保留首尾端点与原始顺序） */
function resamplePolyline(points: ReadonlyArray<Pt>, step: number, minCount: number, maxCount: number): Pt[] {
  if (points.length === 0) return [];
  if (points.length === 1) return [{ ...points[0] }];
  const lengths: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const total = lengths[lengths.length - 1];
  if (total < 1e-6) return points.map((p) => ({ x: p.x, y: p.y }));
  const count = Math.max(minCount, Math.min(maxCount, Math.round(total / step) + 1));
  const out: Pt[] = [];
  let seg = 1;
  for (let k = 0; k < count; k++) {
    const target = (total * k) / (count - 1);
    while (seg < points.length - 1 && lengths[seg] < target) seg++;
    const l0 = lengths[seg - 1];
    const l1 = lengths[seg];
    const t = l1 === l0 ? 0 : (target - l0) / (l1 - l0);
    out.push({
      x: points[seg - 1].x + (points[seg].x - points[seg - 1].x) * t,
      y: points[seg - 1].y + (points[seg].y - points[seg - 1].y) * t,
    });
  }
  return out;
}

/** 形状级前置筛选：点数/尺寸/x 单调，然后按弧长重采样供拟合 */
function prepare(points: ReadonlyArray<Pt>): Prepared | null {
  const n = points.length;
  if (n < MIN_POINTS) return null;
  let pathLength = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLength += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
  }
  const xSpan = maxX - minX;
  const ySpan = maxY - minY;
  const span = Math.hypot(xSpan, ySpan);
  if (pathLength < MIN_PATH_LENGTH || span < MIN_SPAN || xSpan < MIN_X_SPAN) return null;
  let travelX = 0;
  for (let i = 1; i < n; i++) travelX += Math.abs(points[i].x - points[i - 1].x);
  if (travelX <= 0) return null;
  const netX = points[n - 1].x - points[0].x;
  if (Math.abs(netX) / travelX < MIN_MONOTONIC_RATIO) return null;
  const resampled = resamplePolyline(points, FIT_RESAMPLE_STEP, 8, 400);
  if (resampled.length < 8) return null;
  return { minX, maxX, minY, maxY, xSpan, ySpan, span, reversed: netX < 0, resampled };
}

interface LinearFit {
  rmse: number;
}

function fitLine(pts: ReadonlyArray<Pt>): LinearFit | null {
  const n = pts.length;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
    sxx += p.x * p.x;
    sxy += p.x * p.y;
  }
  const den = n * sxx - sx * sx;
  if (Math.abs(den) < EPS) return null;
  const a = (n * sxy - sx * sy) / den;
  const b = (sy - a * sx) / n;
  let sse = 0;
  for (const p of pts) {
    const e = p.y - (a * p.x + b);
    sse += e * e;
  }
  return { rmse: Math.sqrt(sse / n) };
}

interface QuadraticFit {
  /** y = A (x - xm)² + B (x - xm) + C */
  A: number;
  xm: number;
  f: (x: number) => number;
  rmse: number;
  vertexX: number;
}

function fitQuadratic(pts: ReadonlyArray<Pt>): QuadraticFit | null {
  const n = pts.length;
  let mx = 0;
  for (const p of pts) mx += p.x;
  mx /= n;
  const AX = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const B = [0, 0, 0];
  for (const p of pts) {
    const t = p.x - mx;
    const t2 = t * t;
    const y = p.y;
    const feat = [t2, t, 1];
    const target = [t2 * y, t * y, y];
    for (let i = 0; i < 3; i++) {
      B[i] += target[i];
      for (let j = 0; j < 3; j++) AX[i][j] += feat[i] * feat[j];
    }
  }
  const sol = solve3(AX, B);
  if (!sol) return null;
  const [A, Bcoef, C] = sol;
  if (!Number.isFinite(A) || !Number.isFinite(Bcoef) || !Number.isFinite(C)) return null;
  const f = (x: number) => {
    const t = x - mx;
    return A * t * t + Bcoef * t + C;
  };
  let sse = 0;
  for (const p of pts) {
    const e = p.y - f(p.x);
    if (!Number.isFinite(e)) return null;
    sse += e * e;
  }
  const vertexX = Math.abs(A) < EPS ? Infinity : mx - Bcoef / (2 * A);
  return { A, xm: mx, f, rmse: Math.sqrt(sse / n), vertexX };
}

interface HyperbolaFit {
  h: number;
  v: number;
  k: number;
  f: (x: number) => number;
  rmse: number;
}

function hyperbolaRmse(f: (x: number) => number, h: number, pts: ReadonlyArray<Pt>): number | null {
  let sse = 0;
  for (const p of pts) {
    if (Math.abs(p.x - h) < 1e-6) return null;
    const e = p.y - f(p.x);
    if (!Number.isFinite(e)) return null;
    sse += e * e;
  }
  return Math.sqrt(sse / pts.length);
}

function fitHyperbola(pts: ReadonlyArray<Pt>): HyperbolaFit | null {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  // 线性化初值：(x - h)(y - v) = k 展开后 (x-mx)(y-my) = P(x-mx) + Q(y-my) + R
  // 其中 h = Q + mx，v = P + my
  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const B = [0, 0, 0];
  for (const p of pts) {
    const u = p.x - mx;
    const w = p.y - my;
    const feat = [u, w, 1];
    const target = u * w;
    for (let i = 0; i < 3; i++) {
      B[i] += feat[i] * target;
      for (let j = 0; j < 3; j++) A[i][j] += feat[i] * feat[j];
    }
  }
  const sol = solve3(A, B);
  if (!sol) return null;
  const [P, Q] = sol;
  let h = Q + mx;
  let v = P + my;
  if (!Number.isFinite(h) || !Number.isFinite(v)) return null;
  // 给定 h、v 时 k 的最小二乘解
  let num = 0;
  let den = 0;
  for (const p of pts) {
    const dx = p.x - h;
    if (Math.abs(dx) < 1e-6) return null;
    const dy = p.y - v;
    num += dy / dx;
    den += 1 / (dx * dx);
  }
  if (Math.abs(den) < EPS) return null;
  let k = num / den;
  if (!Number.isFinite(k)) return null;
  // Gauss-Newton 在 y 残差空间精修 (h, v, k)
  for (let iter = 0; iter < 20; iter++) {
    const JtJ = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    const Jtr = [0, 0, 0];
    let minSep = Infinity;
    for (const p of pts) {
      const dx = p.x - h;
      if (Math.abs(dx) < 1e-6) return null;
      minSep = Math.min(minSep, Math.abs(dx));
      const f = v + k / dx;
      const r = p.y - f;
      const J = [k / (dx * dx), 1, 1 / dx];
      for (let i = 0; i < 3; i++) {
        Jtr[i] += J[i] * r;
        for (let j = 0; j < 3; j++) JtJ[i][j] += J[i] * J[j];
      }
    }
    for (let i = 0; i < 3; i++) JtJ[i][i] *= 1.0001;
    const delta = solve3(JtJ, Jtr);
    if (!delta) break;
    let alpha = 1;
    const maxHStep = Math.max(0.5, minSep * 0.3);
    if (Math.abs(delta[0]) > maxHStep) alpha = Math.min(alpha, maxHStep / Math.abs(delta[0]));
    h += alpha * delta[0];
    v += alpha * delta[1];
    k += alpha * delta[2];
    if (
      Number.isFinite(h) && Number.isFinite(v) && Number.isFinite(k)
      && Math.abs(delta[0]) < 1e-4 && Math.abs(delta[1]) < 1e-4 && Math.abs(delta[2]) < 1e-3
    ) {
      break;
    }
  }
  if (!Number.isFinite(h) || !Number.isFinite(v) || !Number.isFinite(k)) return null;
  const f = (x: number) => v + k / (x - h);
  const rmse = hyperbolaRmse(f, h, pts);
  if (rmse === null) return null;
  return { h, v, k, f, rmse };
}

interface CircleFit {
  rmse: number;
}

/** 圆的 Kasa 拟合：只用来识别「这其实是一段圆弧」，避免手画圆弧被硬掰成抛物线 */
function fitCircle(pts: ReadonlyArray<Pt>): CircleFit | null {
  const n = pts.length;
  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const B = [0, 0, 0];
  for (const p of pts) {
    const feat = [p.x, p.y, 1];
    const target = p.x * p.x + p.y * p.y;
    for (let i = 0; i < 3; i++) {
      B[i] += feat[i] * target;
      for (let j = 0; j < 3; j++) A[i][j] += feat[i] * feat[j];
    }
  }
  const sol = solve3(A, B);
  if (!sol) return null;
  const [aa, bb, cc] = sol;
  const cx = aa / 2;
  const cy = bb / 2;
  const r2 = cc + cx * cx + cy * cy;
  if (!Number.isFinite(r2) || r2 <= 0) return null;
  const r = Math.sqrt(r2);
  let sse = 0;
  for (const p of pts) {
    const d = Math.hypot(p.x - cx, p.y - cy) - r;
    sse += d * d;
  }
  return { rmse: Math.sqrt(sse / n) };
}

/** 两段折线的最优拟合残差（在 15%–85% 位置选折点）：用来识破「V」字勾/大勾号这类尖锐折线。
 *  光滑抛物线/双曲线的两段直线近似残差明显大于曲线拟合残差；V 形几乎为 0。 */
function bestTwoLineRmse(pts: ReadonlyArray<Pt>): number | null {
  const n = pts.length;
  if (n < 8) return null;
  const lineSse = (from: number, to: number): number | null => {
    const m = to - from;
    if (m < 2) return null;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let k = from; k < to; k++) {
      const p = pts[k];
      sx += p.x;
      sy += p.y;
      sxx += p.x * p.x;
      sxy += p.x * p.y;
    }
    const den = m * sxx - sx * sx;
    if (Math.abs(den) < EPS) return null;
    const a = (m * sxy - sx * sy) / den;
    const b = (sy - a * sx) / m;
    let sse = 0;
    for (let k = from; k < to; k++) {
      const e = pts[k].y - (a * pts[k].x + b);
      sse += e * e;
    }
    return sse;
  };
  let best = Infinity;
  const lo = Math.max(2, Math.floor(n * 0.15));
  const hi = Math.min(n - 3, Math.floor(n * 0.85));
  const step = Math.max(1, Math.floor(n / 40));
  for (let i = lo; i <= hi; i += step) {
    const left = lineSse(0, i);
    const right = lineSse(i, n);
    if (left === null || right === null) continue;
    const rmse = Math.sqrt((left + right) / n);
    if (rmse < best) best = rmse;
  }
  return Number.isFinite(best) ? best : null;
}

/** 拟合曲线在 [x0, x1] 上偏离两端点连线的最大 y 距离（弯曲可见性判据） */
function maxChordDeviation(f: (x: number) => number, x0: number, x1: number): number {
  const fa = f(x0);
  const fb = f(x1);
  if (!Number.isFinite(fa) || !Number.isFinite(fb)) return 0;
  let maxDev = 0;
  const steps = 96;
  for (let i = 1; i < steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = f(x);
    if (!Number.isFinite(y)) return 0;
    const chord = fa + ((fb - fa) * i) / steps;
    const d = Math.abs(y - chord);
    if (d > maxDev) maxDev = d;
  }
  return maxDev;
}

interface QuadraticEvaluation {
  fit: QuadraticFit;
  tol: number;
}

function evaluateQuadratic(prep: Prepared, fit: QuadraticFit, line: LinearFit): QuadraticEvaluation | null {
  const tol = residualTolerance(prep.span);
  if (Math.abs(fit.A) < EPS) return null;
  if (fit.rmse > tol || fit.rmse > MAX_LINEAR_RESIDUAL_RATIO * line.rmse) return null;
  if (fit.vertexX < prep.minX - 0.05 * prep.xSpan || fit.vertexX > prep.maxX + 0.05 * prep.xSpan) return null;
  const sagitta = Math.abs(fit.A) * (prep.xSpan / 2) ** 2;
  if (sagitta < minCurvatureDeviation(prep.span)) return null;
  // 必须是完整抛物线：顶点两侧都有实打实的「臂」（排除单侧弧被二次函数勉强贴合，
  // 也排除反比例单支——它的二次拟合顶点总是贴在一端，另一臂只有几像素）
  const vertexY = fit.f(fit.vertexX);
  const armLeft = Math.abs(fit.f(prep.minX) - vertexY);
  const armRight = Math.abs(fit.f(prep.maxX) - vertexY);
  if (Math.min(armLeft, armRight) < Math.max(4, 0.08 * Math.max(armLeft, armRight))) return null;
  const twoLine = bestTwoLineRmse(prep.resampled);
  if (twoLine !== null && twoLine < 0.35 * fit.rmse) return null;
  return { fit, tol };
}

function evaluateHyperbola(prep: Prepared, fit: HyperbolaFit, line: LinearFit): number | null {
  const tol = residualTolerance(prep.span);
  if (Math.abs(fit.k) < EPS) return null;
  if (fit.rmse > tol || fit.rmse > MAX_LINEAR_RESIDUAL_RATIO * line.rmse) return null;
  const h = fit.h;
  const v = fit.v;
  const hOutside = h <= prep.minX - 0.01 * prep.xSpan || h >= prep.maxX + 0.01 * prep.xSpan;
  const vOutside = v <= prep.minY - 0.005 * prep.ySpan || v >= prep.maxY + 0.005 * prep.ySpan;
  if (!hOutside || !vOutside) return null;
  const dev = maxChordDeviation(fit.f, prep.minX, prep.maxX);
  if (dev < minCurvatureDeviation(prep.span)) return null;
  const twoLine = bestTwoLineRmse(prep.resampled);
  if (twoLine !== null && twoLine < 0.35 * fit.rmse) return null;
  return tol;
}

/** 自适应细分采样：按「曲线中点偏离弦中点的矢高」递归二分，矢高 < SAGITTA_TOL 才停。
 *  固定步长均匀 x 网格在反比例渐近线附近极陡处会严重欠采样，弧长重采样沿弦走就「切角」
 *  （实测陡分支输出偏离真实曲线达 ~30px）；自适应细分保证密集折线处处贴合曲线。 */
const SAGITTA_TOL = 0.25;
const SUBDIVIDE_MAX_DEPTH = 20;
const DENSE_MAX_POINTS = 8192;

function sampleCurve(
  f: (x: number) => number,
  x0: number,
  x1: number,
  reversed: boolean,
): DraftPoint[] | null {
  if (!(x1 > x0)) return null;
  const y0 = f(x0);
  const y1 = f(x1);
  if (!Number.isFinite(y0) || !Number.isFinite(y1)) return null;
  const dense: Pt[] = [{ x: x0, y: y0 }];
  const subdivide = (xa: number, ya: number, xb: number, yb: number, depth: number): void => {
    const xm = (xa + xb) / 2;
    const ym = f(xm);
    const dev = Number.isFinite(ym) ? Math.abs(ym - (ya + yb) / 2) : 0;
    if (Number.isFinite(ym) && depth < SUBDIVIDE_MAX_DEPTH && dev > SAGITTA_TOL && dense.length < DENSE_MAX_POINTS) {
      subdivide(xa, ya, xm, ym, depth + 1);
      subdivide(xm, ym, xb, yb, depth + 1);
    } else {
      dense.push({ x: xb, y: yb });
    }
  };
  subdivide(x0, y0, x1, y1, 0);
  // 弧长重采样只用来定「按弧长均匀的 x 位置」；y 必须直接取 f(x)，不能沿密集折线的弦插值——
  // 弦插值会让输出点偏离拟合曲线（陡端切角），直接求值保证每个输出点精确落在曲线上。
  const spaced = resamplePolyline(dense, OUTPUT_SAMPLE_STEP, 24, 400);
  const out: Pt[] = [];
  for (const p of spaced) {
    const y = f(p.x);
    if (!Number.isFinite(y)) return null;
    out.push({ x: p.x, y });
  }
  if (reversed) out.reverse();
  return out.map((p) => ({ x: p.x, y: p.y, pressure: 0.5 }));
}

/** 单条手写笔迹识别：是二次函数曲线或反比例函数曲线时返回平滑采样点，否则返回 null。
 *  调用方只应传手写笔（非图形工具）的原始笔迹点列。 */
export function fitFunctionCurve(points: ReadonlyArray<Pt>): CurveCorrection | null {
  const prep = prepare(points);
  if (!prep) return null;
  const line = fitLine(prep.resampled);
  if (!line || line.rmse < 1e-6) return null;

  const quadratic = fitQuadratic(prep.resampled);
  const hyperbola = fitHyperbola(prep.resampled);
  const quadEval = quadratic ? evaluateQuadratic(prep, quadratic, line) : null;
  const hypTol = hyperbola ? evaluateHyperbola(prep, hyperbola, line) : null;

  let kind: FunctionCurveKind | null = null;
  if (quadEval && hypTol !== null) {
    const qr = quadEval.fit.rmse;
    const hr = hyperbola!.rmse;
    if (qr <= MODEL_WIN_MARGIN * hr && qr < hr) kind = 'quadratic';
    else if (hr <= MODEL_WIN_MARGIN * qr && hr < qr) kind = 'inverse';
    else return null;
  } else if (quadEval) {
    kind = 'quadratic';
  } else if (hypTol !== null) {
    // 不完整抛物线（单侧臂）的二次拟合会和双曲线分支难分伯仲：若二次拟合残差与双曲线相当或更小，
    // 说明更像抛物线残段而不是反比例函数，宁可不替换
    if (quadratic && hyperbola!.rmse > INVERSE_OVER_QUAD_MAX_RATIO * quadratic.rmse) return null;
    kind = 'inverse';
  }
  if (!kind) return null;

  const bestRmse = kind === 'quadratic' ? quadEval!.fit.rmse : hyperbola!.rmse;
  const circle = fitCircle(prep.resampled);
  if (circle && circle.rmse <= 0.5 * bestRmse) return null;

  const sampled = kind === 'quadratic'
    ? sampleCurve(quadEval!.fit.f, prep.minX, prep.maxX, prep.reversed)
    : sampleCurve(hyperbola!.f, prep.minX, prep.maxX, prep.reversed);
  if (!sampled) return null;
  return { kind, points: sampled };
}

/** 反比例函数两支联动拟合：前一笔与当前笔共享同一组 (h, v, k)，纠正后天然关于 (h, v) 中心对称。
 *  只在两支分居渐近线 h 两侧、且 y 分居 v 上下两侧、共享拟合残差仍达标时返回。 */
export function fitInversePair(
  first: ReadonlyArray<Pt>,
  second: ReadonlyArray<Pt>,
): InversePairCorrection | null {
  const a = prepare(first);
  const b = prepare(second);
  if (!a || !b) return null;
  const combined = [...a.resampled, ...b.resampled];
  const fit = fitHyperbola(combined);
  if (!fit) return null;
  if (Math.abs(fit.k) < EPS) return null;

  const span = Math.hypot(
    Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX),
    Math.max(a.maxY, b.maxY) - Math.min(a.minY, b.minY),
  );
  const tol = residualTolerance(span);
  if (fit.rmse > tol) return null;

  // 两支必须分居渐近线 h 两侧（h 落在中间空隙里）
  const aLeft = a.maxX < b.minX;
  const bLeft = b.maxX < a.minX;
  if (!aLeft && !bLeft) return null;
  const left = aLeft ? a : b;
  const right = aLeft ? b : a;
  const xMargin = Math.max(1, 0.005 * (left.xSpan + right.xSpan));
  if (!(left.maxX <= fit.h - xMargin && right.minX >= fit.h + xMargin)) return null;

  // 两支 y 范围分居水平渐近线 v 上下两侧
  const vMargin = Math.max(1, 0.005 * (left.ySpan + right.ySpan));
  const vBetween = (left.maxY <= fit.v - vMargin && right.minY >= fit.v + vMargin)
    || (right.maxY <= fit.v - vMargin && left.minY >= fit.v + vMargin);
  if (!vBetween) return null;

  const leftLine = fitLine(left.resampled);
  const rightLine = fitLine(right.resampled);
  if (!leftLine || !rightLine) return null;
  const leftRmse = hyperbolaRmse(fit.f, fit.h, left.resampled);
  const rightRmse = hyperbolaRmse(fit.f, fit.h, right.resampled);
  if (leftRmse === null || rightRmse === null) return null;
  const leftTol = residualTolerance(left.span);
  const rightTol = residualTolerance(right.span);
  if (leftRmse > leftTol || rightRmse > rightTol) return null;
  if (leftRmse > MAX_LINEAR_RESIDUAL_RATIO * leftLine.rmse) return null;
  if (rightRmse > MAX_LINEAR_RESIDUAL_RATIO * rightLine.rmse) return null;

  const leftDev = maxChordDeviation(fit.f, left.minX, left.maxX);
  const rightDev = maxChordDeviation(fit.f, right.minX, right.maxX);
  if (leftDev < minCurvatureDeviation(left.span)) return null;
  if (rightDev < minCurvatureDeviation(right.span)) return null;

  const sampledA = sampleCurve(fit.f, a.minX, a.maxX, a.reversed);
  const sampledB = sampleCurve(fit.f, b.minX, b.maxX, b.reversed);
  if (!sampledA || !sampledB) return null;
  return { first: sampledA, second: sampledB, h: fit.h, v: fit.v, k: fit.k };
}
