/** 选区旋转旋钮的位置与命中（纯几何，无 DOM/React，便于单测）。
 *
 *  为什么单独成模块：旋钮位置有两处消费者（canvas 重绘与起手命中判定），必须同一口径；
 *  平移到 `DraftWhiteboard.tsx` 里导出会破坏 fast refresh（该文件只应导出组件），
 *  本仓同类几何也都是独立模块（`draft-shape-pivots` / `draft-compass`）。
 *
 *  2026-12：旋钮改为挂在「定向显示框」上（单直线/矩形/贴图随图形朝向，其它为 AABB 框）。
 *  旧实现吃轴对齐包围盒，旋转时 AABB 每帧伸缩，旋钮跟着上下换边/被夹住瞬移；
 *  且水平线 AABB 高度为 0，旋钮距枢轴只有 26px（1px ≈ 2.2°）精度很差。
 *  现在：框的四条边里选最朝上的边（并列取更长的边）挂旋钮；外移距离 60px 保证力臂。
 */

/** 旋钮本体半径（CSS px） */
export const ROTATE_HANDLE_R = 6;
/** 旋钮离显示框外沿的距离（CSS px）：枢轴在框内 → 距枢轴恒 ≥ 60px（1px ≈ 0.95°） */
export const ROTATE_HANDLE_GAP = 60;
/** 命中半径 16px：手指够得着，又不至于抓到离枢轴太近的位置 */
const ROTATE_HANDLE_HIT = 16;
/** 显示框相对图形外沿的默认外扩量（CSS px）：与选中虚线框的 ±4 一致。
 *  框边已外扩 4，所以旋钮从框边再外移 GAP - 4 = 56，相对图形外沿正好是 GAP。 */
const FRAME_PAD = 4;
const SIDE_PAD = ROTATE_HANDLE_R + 4;

interface Pt {
  x: number;
  y: number;
}

export interface RotateHandle {
  x: number;
  y: number;
  /** 连线接在框上的点（框边中点） */
  edgeX: number;
  edgeY: number;
  /** 是否挂在框的下侧（用于测试/调试） */
  below: boolean;
}

interface FrameEdge {
  mx: number;
  my: number;
  nx: number;
  ny: number;
  len: number;
}

function edgeMidpointNormal(a: Pt, b: Pt): FrameEdge {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const len = Math.hypot(ex, ey);
  if (len === 0) return { mx: a.x, my: a.y, nx: 0, ny: -1, len: 0 };
  // 框角点按屏幕坐标顺时针排列 → 外法线 = (ey, -ex)
  return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, nx: ey / len, ny: -ex / len, len };
}

/** 旋钮挂在框上：选四条边里最朝上的（-ny 最大，并列取更长的边）；
 *  那条边上方放不下（旋钮贴到画板顶/越界）就换最朝下的边；最后把位置夹回画板。 */
export function rotateHandleForFrame(corners: ReadonlyArray<Pt>, bounds: { w: number; h: number }): RotateHandle {
  const edges: FrameEdge[] = [];
  for (let i = 0; i < corners.length; i++) {
    edges.push(edgeMidpointNormal(corners[i], corners[(i + 1) % corners.length]));
  }
  // 选最朝上的边（ny 最小）；朝上度相同（如 45° 时斜边与角边并列）取更长的边。
  const pickTop = (): FrameEdge => {
    let best = edges[0];
    for (let i = 1; i < edges.length; i++) {
      const e = edges[i];
      if (e.ny < best.ny - 1e-9 || (Math.abs(e.ny - best.ny) <= 1e-9 && e.len > best.len)) best = e;
    }
    return best;
  };
  // 最朝下（ny 最大）的边同理
  const pickBottom = (): FrameEdge => {
    let best = edges[0];
    for (let i = 1; i < edges.length; i++) {
      const e = edges[i];
      if (e.ny > best.ny + 1e-9 || (Math.abs(e.ny - best.ny) <= 1e-9 && e.len > best.len)) best = e;
    }
    return best;
  };
  const top = pickTop();
  const bottom = pickBottom();
  const outset = ROTATE_HANDLE_GAP - FRAME_PAD;
  const candidate = (e: FrameEdge) => ({
    x: e.mx + e.nx * outset,
    y: e.my + e.ny * outset,
  });
  // 上方放不下就换下方
  const chosen = candidate(top).y >= SIDE_PAD ? top : bottom;
  const c = candidate(chosen);
  const w = bounds.w > 0 ? bounds.w : Number.POSITIVE_INFINITY;
  const h = bounds.h > 0 ? bounds.h : Number.POSITIVE_INFINITY;
  const clamp = (v: number, max: number) => Math.min(Math.max(v, SIDE_PAD), Math.max(SIDE_PAD, max - SIDE_PAD));
  return {
    x: clamp(c.x, w),
    y: clamp(c.y, h),
    edgeX: chosen.mx,
    edgeY: chosen.my,
    below: chosen.ny > 0,
  };
}

/** 轴对齐包围盒的旋钮（兼容旧调用/测试）：内部转成外扩 4px 的框。 */
export function rotateHandleFor(
  b: { x0: number; y0: number; x1: number; y1: number },
  bounds: { w: number; h: number },
): RotateHandle {
  return rotateHandleForFrame([
    { x: b.x0 - FRAME_PAD, y: b.y0 - FRAME_PAD },
    { x: b.x1 + FRAME_PAD, y: b.y0 - FRAME_PAD },
    { x: b.x1 + FRAME_PAD, y: b.y1 + FRAME_PAD },
    { x: b.x0 - FRAME_PAD, y: b.y1 + FRAME_PAD },
  ], bounds);
}

export function hitRotateHandle(
  frame: ReadonlyArray<Pt>,
  x: number,
  y: number,
  bounds: { w: number; h: number },
): boolean {
  const h = rotateHandleForFrame(frame, bounds);
  return Math.hypot(h.x - x, h.y - y) <= ROTATE_HANDLE_HIT;
}
