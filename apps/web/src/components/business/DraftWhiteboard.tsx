import { useEffect, useRef, useState, useCallback, type MutableRefObject } from 'react';
import { useThemeStore } from '@/store/themeStore';
import {
  getDraft, setDraft, getDraftImages, setDraftImages, getDraftTexts, setDraftTexts,
  type Stroke, type DraftImage, type DraftPoint, type DraftText,
} from './draft-store';
import {
  initHistory, pushState, amendState, undo as undoHistory, redo as redoHistory, canUndo, canRedo,
  type DraftState,
} from './draft-history';
import {
  type CompassState, angleAt, handlePos, hitHandle, normalizeAngle, sampleArc, sampleCircle,
  MIN_R, DEFAULT_R, TAP_SLOP, MIN_SWEEP,
} from './draft-compass';
import { DraftImageLayer } from './DraftImageLayer';
import { fileToDraftImage, draftImageFromSrc, isEditableTarget } from './draft-image-utils';
import { registerDropTarget } from './draft-image-drag';
import { strokePivots, strokeFrameCorners, nearestPivot, type PivotCandidate, type ShapePivots } from './draft-shape-pivots';
import {
  imageBounds, imageCorner, imageCorners, imagePivots, pointInImage, rotateImageAround,
  type ImageCorner,
} from './draft-image-geometry';
import { rotateHandleForFrame, hitRotateHandle, ROTATE_HANDLE_R } from './draft-rotate-handle';
import { drawStroke, drawStrokes, renderDraftSnapshot } from './draft-render';
import { DraftTextLayer } from './DraftTextLayer';
import { DraftTextEditor } from './DraftTextEditor';
import {
  copyPlainTextToClipboard, DEFAULT_TEXT_HEIGHT, DEFAULT_TEXT_WIDTH, newDraftTextId,
  sourceToPlainText,
} from './draft-text';
import { fitFunctionCurve, fitInversePair } from './draft-curve-fit';

type Tool = 'pen' | 'dot' | 'eraser' | 'select' | 'compass' | 'line' | 'rect' | 'ellipse' | 'triangle' | 'text';

/** 工具快捷键（草稿区聚焦时的单字母键）。Ctrl/Cmd+R 是重做，纯 R 是矩形，仅在有修饰键时按重做处理。 */
const TOOL_SHORTCUTS: Readonly<Record<string, Tool>> = {
  b: 'pen',
  a: 'select',
  x: 'line',
  t: 'text',
  c: 'ellipse',
  e: 'eraser',
  s: 'triangle',
  r: 'rect',
  d: 'dot',
};

/** 方向键微移选区的 1px 位移 */
const ARROW_NUDGE: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** 拖拽成形的图形工具（直线/矩形/椭圆），共用同一手势骨架 */
type ShapeKind = 'line' | 'rect' | 'ellipse';
const SHAPE_TOOLS: ReadonlySet<Tool> = new Set<Tool>(['line', 'rect', 'ellipse']);

/** scroll-y 活动指针的过期时长：超过这个时间没动、又没收到抬起事件，视为已不在屏幕上。
 *  手写笔场景里手掌/侧键的 down 可能到了、up 被系统吞掉，这条记录会一直卡在表里。 */
const STALE_POINTER_MS = 2000;

/** 手写笔光标：斜握钢笔图标（白底 + 深色描边，浅色/夜间浅灰画板上都看得清），
 *  热点 (3,21) 对齐笔尖；浏览器不支持自定义光标时回退十字准星。 */
const PEN_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">'
  + '<path d="M3 21l1.6-4.4L15.9 5.3l2.8 2.8L7.4 19.4 3 21z" fill="#ffffff" stroke="#1f2937" stroke-width="1.4" stroke-linejoin="round"/>'
  + '<path d="M4.6 16.6l2.8 2.8" stroke="#1f2937" stroke-width="1.4" stroke-linecap="round"/>'
  + '</svg>',
)}") 3 21, crosshair`;

/** 橡皮光标：空心圆圈（用光标形状提示「擦到哪儿」），直径跟随属性条的橡皮大小 —— 圆圈就是实际擦除范围，
 *  调大调小在画布上立刻看得见；白色打底保证深色/浅色画板上都看得见；
 *  热点在圆心，与笔形光标一样带 crosshair 兜底 */
function eraserCursor(size: number): string {
  const r = Math.max(1, size / 2);
  const pad = 3; // 描边留白：不留的话圆环会被光标图裁掉半边
  const box = Math.ceil(2 * (r + pad));
  const c = box / 2;
  return `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box}" height="${box}" viewBox="0 0 ${box} ${box}">`
    + `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="#ffffff" stroke-width="4"/>`
    + `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="#1f2937" stroke-width="1.6"/>`
    + '</svg>',
  )}") ${c} ${c}, crosshair`;
}

/** 图形工具光标：空心圆环 + 圆心实心小点（定位落笔起点），不画十字线。
 *  圆心点默认红色（无描边）；指针下方已有红色（笔迹/贴图）时换成亮黄点 + 深灰描边，红线上也能看清。
 *  热点在圆心 (12,12)，外圈白底描边保证深浅画板都看得清。 */
function shapeCursor(dotColor: string, dotStroke?: string): string {
  const dot = dotStroke
    ? `<circle cx="12" cy="12" r="2" fill="${dotColor}" stroke="${dotStroke}" stroke-width="1"/>`
    : `<circle cx="12" cy="12" r="2" fill="${dotColor}"/>`;
  return `url("data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">'
    + '<circle cx="12" cy="12" r="7" stroke="#ffffff" stroke-width="4"/>'
    + '<circle cx="12" cy="12" r="7" stroke="#1f2937" stroke-width="1.5"/>'
    + dot
    + '</svg>',
  )}") 12 12, crosshair`;
}
const CROSSHAIR_CURSOR = shapeCursor('#dc2626'); // 圆心红点（非红底，不描边）
const CROSSHAIR_CURSOR_YELLOW_DOT = shapeCursor('#fde047', '#4b5563'); // 圆心亮黄点（红底上，深灰描边）

/** 使用圆环光标（非笔/橡皮/文本/系统光标）的工具，也是唯一需要检测指针下方是否红色的工具组 */
const SHAPE_CURSOR_TOOLS: ReadonlySet<Tool> = new Set<Tool>(['dot', 'compass', 'line', 'rect', 'ellipse', 'triangle']);

/** 像素是否算「红」：红通道明显高于绿/蓝且绿蓝接近（排除橙色/肤色），带透明度门槛（抗锯齿/PNG 透明） */
function isRedPixel(r: number, g: number, b: number, a: number): boolean {
  return a >= 96 && r >= 100 && r - Math.max(g, b) >= 60 && Math.abs(g - b) <= 24;
}

/** 各工具的画布光标（手写笔用笔形光标，橡皮用圆圈圈出擦除范围，图形工具用圆环+圆心点对齐落点） */
function cursorForTool(t: Tool, eraserSize: number, shapeDotRed = true): string {
  if (t === 'select') return 'default';
  if (t === 'text') return 'text';
  if (t === 'eraser') return eraserCursor(eraserSize);
  if (t === 'pen') return PEN_CURSOR;
  return shapeDotRed ? CROSSHAIR_CURSOR : CROSSHAIR_CURSOR_YELLOW_DOT;
}

/** 这次复制的内容是否来自草稿之外（题干选字 / 输入框里选中文字）。
 *  是则 Ctrl/Cmd+C 必须交给浏览器原生复制，并作废草稿内部剪贴板 ——
 *  否则后一次复制不会替换前一条，Ctrl/Cmd+V 会粘出上一条复制的图形/文本。 */
function isExternalTextCopy(target: EventTarget | null, root: HTMLElement | null): boolean {
  const el = target as HTMLInputElement | HTMLTextAreaElement | null;
  if (
    el && isEditableTarget(target) && typeof el.selectionStart === 'number'
    && el.selectionStart !== el.selectionEnd
  ) {
    return true;
  }
  const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
  if (!root || !sel || sel.isCollapsed || sel.rangeCount === 0) return false;
  return !root.contains(sel.getRangeAt(0).commonAncestorContainer);
}

/** 取消草稿外的文字高亮。浏览器不会因为点画布/按钮就取消题干和答题框里的选字，
 *  高亮会一直留着，导致之后在草稿里按 Ctrl/Cmd+C 被上面判成「复制外面的文字」，
 *  笔迹/文本复制被静默吞掉（内部剪贴板还会被清空）。在草稿里落笔时顺手收掉外部选区，
 *  恢复「点别处即取消选字」的常规行为。 */
function clearExternalTextSelection(root: HTMLElement | null): void {
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  if (
    active && (!root || !root.contains(active)) && isEditableTarget(active)
    && typeof active.selectionStart === 'number'
    && active.selectionStart !== active.selectionEnd
  ) {
    const caret = active.selectionEnd;
    if (caret !== null) {
      active.selectionStart = caret;
      active.selectionEnd = caret;
    }
  }
  const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  if (root && root.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
  sel.removeAllRanges();
}

/** 草稿内部剪贴板：笔迹点坐标 / 文本源码。系统剪贴板里只放一个标记（文本复制时放源码），
 *  粘贴时校验系统剪贴板仍是这次复制的内容才用缓存 —— 截图或外部复制会覆盖剪贴板，旧缓存自然失效。
 *  这样内外部共用同一个「最后一次复制生效」的语义。 */
type InternalClipboard =
  | { id: string; kind: 'strokes'; strokes: Stroke[] }
  | { id: string; kind: 'text'; source: string; x: number; y: number };

/** 标记用零宽字符包住：万一粘到别的应用里也看不见；前后缀固定，便于从剪贴板文本里认出来。 */
const CLIP_MARK_HEAD = '\u200B\u200C';
const CLIP_MARK_TAIL = '\u200C\u200B';
const CLIP_MARK_TAG = 'draft-copy:';

/** 这次内部复制写进系统剪贴板的文本：笔迹放零宽标记；文本放源码本身（外部应用粘到的是正常文字）。 */
function internalClipboardText(payload: InternalClipboard): string {
  if (payload.kind === 'text') return payload.source;
  return `${CLIP_MARK_HEAD}${CLIP_MARK_TAG}${payload.id}${CLIP_MARK_TAIL}`;
}

/** 从系统剪贴板文本里认出内部笔迹标记；不是内部复制返回 null */
function clipboardMarkerId(text: string): string | null {
  if (!text.startsWith(CLIP_MARK_HEAD)) return null;
  const end = text.indexOf(CLIP_MARK_TAIL, CLIP_MARK_HEAD.length);
  if (end < 0) return null;
  const tag = text.slice(CLIP_MARK_HEAD.length, end);
  if (!tag.startsWith(CLIP_MARK_TAG)) return null;
  return tag.slice(CLIP_MARK_TAG.length);
}

/** 去掉零宽标记，留下可当普通文本粘的内容（缓存失效时别把标记粘成文本） */
function stripClipboardMarker(text: string): string {
  if (!text.startsWith(CLIP_MARK_HEAD)) return text;
  const end = text.indexOf(CLIP_MARK_TAIL, CLIP_MARK_HEAD.length);
  if (end < 0) return text;
  return text.slice(end + CLIP_MARK_TAIL.length);
}

/** 内部复制 id：crypto.randomUUID 仅安全上下文可用，局域网 HTTP 下退回随机串 */
function newClipboardId(): string {
  const c: Crypto | undefined = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  return `clip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 笔迹线宽（CSS px）：恒定线宽细线（钢笔感），属性条未调前的默认值 */
const INK_WIDTH = 2;

/** 属性条线宽滑杆范围（CSS px） */
const LINE_WIDTH_MIN = 1;
const LINE_WIDTH_MAX = 8;
const LINE_WIDTH_STEP = 0.5;

/** 橡皮直径范围（CSS px）：选中橡皮时线宽滑杆改调它（同一个滑杆，标签/读数跟着换）。
 *  小橡皮（6）擦密集笔画不误伤，大橡皮（60）擦大面积不用来回蹭；默认 20 ≈ 原来的手感（2px 笔迹外扩 10px）。 */
const ERASER_SIZE_MIN = 6;
const ERASER_SIZE_MAX = 60;
const ERASER_SIZE_STEP = 2;
const ERASER_SIZE_DEFAULT = 20;

/** 属性条墨色。`value = null` = 不写死颜色、跟随主题墨色（日间深 / 夜间浅，永远看得见）；
 *  其余为固定色，日夜主题下都保持原色（判题快照是白底，也照原色导出）。 */
const INK_COLORS: ReadonlyArray<{ key: string; label: string; value: string | null; swatch: string }> = [
  { key: 'black', label: '黑色', value: null, swatch: '#111827' },
  { key: 'red', label: '红色', value: '#dc2626', swatch: '#dc2626' },
  { key: 'green', label: '绿色', value: '#16a34a', swatch: '#16a34a' },
  { key: 'blue', label: '蓝色', value: '#2563eb', swatch: '#2563eb' },
];

/** 颜色快捷键 1/2/3/4 → 黑/红/绿/蓝；值直接取 INK_COLORS，避免两处颜色漂移 */
const INK_COLOR_SHORTCUTS: Readonly<Record<string, string | null>> = {
  '1': INK_COLORS[0].value,
  '2': INK_COLORS[1].value,
  '3': INK_COLORS[2].value,
  '4': INK_COLORS[3].value,
};

/** 绘笔属性（颜色 / 线宽 / 线型）：属性条写入、手势与重绘读取，只影响之后新画的笔迹 */
interface InkStyle {
  color: string | null;
  width: number;
  dashed: boolean;
}

const DEFAULT_INK_STYLE: InkStyle = { color: null, width: INK_WIDTH, dashed: false };

/** 按当前属性造一条笔迹：黑色/实线是「缺省」——不写字段，渲染时随主题墨色与实线走 */
function makeStroke(
  points: DraftPoint[],
  style: InkStyle,
  opts?: { center?: DraftPoint; size?: number },
): Stroke {
  const stroke: Stroke = { points, size: opts?.size ?? style.width };
  if (style.color) stroke.color = style.color;
  if (style.dashed) stroke.dash = true;
  if (opts?.center) stroke.center = opts.center;
  return stroke;
}

/** 圆心标记点半径（CSS px）：与圆规参考层的圆心锚点同尺寸，保持「画的圆心」和「预览的圆心」观感一致 */
const CENTER_DOT_R = 3;

/** 「点」工具直径（CSS px）：落点是一根单点笔迹，渲染半径 = DOT_SIZE / 2（drawStroke 对单点笔迹按 size/2 画实心圆） */
const DOT_SIZE = 10;

/** 橡皮的擦除半径 = 橡皮直径 / 2（属性条可调），再加笔迹半宽：圆圈光标压到哪条笔迹，哪条就整条擦掉。
 *  不要再退回「固定外扩 8px」——那样橡皮手感与大小无关，小笔画密集处一擦就误伤。 */

/** 选中工具的起手命中容差（CSS px）：从墨迹边缘只外扩 3px（手写笔线宽 2px → 共 4px 判定）。
 *  起手判定要严格：手写笔迹短促密集，容差一宽（曾与橡皮共用 10px），贴着笔画拖框会被判成
 *  「抓住这条笔画」，整个手势变成拖动那条笔画，框选矩形根本不出现、一条笔迹也框不住。
 *  橡皮的宽松判定不受影响。 */
const SELECT_HIT_SLOP = 3;

/** 点到线段距离平方（避免开方） */
function distToSegmentSq(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const ex = x1 + t * dx - px;
  const ey = y1 + t * dy - py;
  return ex * ex + ey * ey;
}

/** 是否命中某条笔迹：点到笔迹中心线的最近距离 ≤ threshold。
 *  容差由调用方给，两处语义不同：
 *  - 橡皮：`橡皮直径 / 2 + stroke.size / 2`（按可见圆圈，见上）；
 *  - 选中起手（点选/起手拖框）：`stroke.size / 2 + SELECT_HIT_SLOP`（严格，见常量注释）。 */
function hitStroke(stroke: Stroke, x: number, y: number, threshold: number): boolean {
  const pts = stroke.points;
  if (pts.length === 1) {
    const d = (pts[0].x - x) ** 2 + (pts[0].y - y) ** 2;
    return d <= threshold * threshold;
  }
  for (let i = 1; i < pts.length; i++) {
    if (distToSegmentSq(x, y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= threshold * threshold) {
      return true;
    }
  }
  return false;
}

/** 闭合图形判定：首尾点重合（矩形/椭圆/三角形/圆规圆都采样闭合回起点；直线/手写/弧是开口的） */
function isClosedStroke(pts: ReadonlyArray<DraftPoint>): boolean {
  if (pts.length < 8) return false;
  const a = pts[0];
  const b = pts[pts.length - 1];
  return Math.hypot(a.x - b.x, a.y - b.y) <= 2;
}

/** 射线法判点在多边形内部。
 *  为什么选中需要它：矩形/圆/三角是**空心轮廓**，只按「离墨迹 ≤4px」判定的话必须正好点在那条 2px
 *  细线上才选得中；直线整个对象就是那条线，所以"直线好选、闭合图形点不动"。 */
function pointInPolygon(x: number, y: number, pts: ReadonlyArray<DraftPoint>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 笔画包围盒（选中框/框选相交判定用；点数为 0 的笔画不会出现在笔迹数组中） */
function strokeBounds(s: Stroke): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of s.points) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  // 单点笔迹（点工具/手写笔点按）没有长度，按墨迹半径 size/2 外扩，否则「点」会被选中虚线框切掉
  if (s.points.length === 1) {
    const r = s.size / 2;
    x0 -= r; y0 -= r; x1 += r; y1 += r;
  }
  return { x0, y0, x1, y1 };
}

/** 深拷贝单条笔迹（点对象与圆心标记都新建）。
 *  写时复制用：已经进了历史快照的 Stroke 视为只读，原地改坐标的手势必须先克隆。 */
function cloneStroke(s: Stroke): Stroke {
  return {
    ...s,
    points: s.points.map((p) => ({ ...p })),
    ...(s.center ? { center: { ...s.center } } : {}),
  };
}

function cloneStrokeOffset(s: Stroke, dx: number, dy: number): Stroke {
  const clone = cloneStroke(s);
  for (const p of clone.points) {
    p.x += dx;
    p.y += dy;
  }
  if (clone.center) {
    clone.center.x += dx;
    clone.center.y += dy;
  }
  return clone;
}

/** 选中笔迹的并集包围盒（null = 没有选中笔迹） */
function unionStrokeBounds(sel: Iterable<Stroke>): { x0: number; y0: number; x1: number; y1: number } | null {
  let out: { x0: number; y0: number; x1: number; y1: number } | null = null;
  for (const s of sel) {
    const b = strokeBounds(s);
    if (!out) out = { ...b };
    else {
      out.x0 = Math.min(out.x0, b.x0);
      out.y0 = Math.min(out.y0, b.y0);
      out.x1 = Math.max(out.x1, b.x1);
      out.y1 = Math.max(out.y1, b.y1);
    }
  }
  return out;
}

/** Shift 吸附步长 15° */
const ROTATE_SNAP = Math.PI / 12;
/** 旋转手势的拖动阈值（px）：按下到移动不超过它视为点按（微抖不记成一次旋转、不落盘） */
const ROTATE_MOVE_SLOP = 3;
/** 指针进枢轴周围这个半径时方位角变化无意义：只跟踪方位不累计角度，避免穿过枢轴瞬跳 180° */
const ROTATE_PIVOT_DEAD_ZONE = 8;
/** 选中框相对图形外沿的外扩量（CSS px） */
const SELECTION_FRAME_PAD = 4;
/** 选中移动的净位移下限（px）：拖出去又拖回原位（净位移小于它）不算一次移动，不记历史 */
const MIN_MOVE_PX = 0.5;

interface FramePoint {
  x: number;
  y: number;
}

/** 轴对齐包围盒 → 外扩 4px 的 4 角显示框（与旧 strokeRect 同口径，含零宽高取 1px 兜底） */
function aabbFrame(b: { x0: number; y0: number; x1: number; y1: number }): FramePoint[] {
  const x0 = b.x0 - SELECTION_FRAME_PAD;
  const y0 = b.y0 - SELECTION_FRAME_PAD;
  const x1 = b.x0 + Math.max(b.x1 - b.x0, 1) + SELECTION_FRAME_PAD;
  const y1 = b.y0 + Math.max(b.y1 - b.y0, 1) + SELECTION_FRAME_PAD;
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

/** 单条笔迹的选中显示框：直线/矩形按自身朝向，其它用 AABB。
 *  2 点且无中点标记的是手写笔两指点划（不是直线工具），仍按 AABB 画。 */
function strokeDisplayFrame(s: Stroke): FramePoint[] {
  if (!(s.points.length === 2 && !s.center)) {
    const oriented = strokeFrameCorners(s.points, SELECTION_FRAME_PAD);
    if (oriented) return oriented;
  }
  return aabbFrame(strokeBounds(s));
}

/** 单张贴图的选中显示框：按贴图旋转角定向，外扩 2px（与旧虚线框一致） */
function imageDisplayFrame(im: DraftImage): FramePoint[] {
  return imageCorners({ ...im, x: im.x - 2, y: im.y - 2, w: im.w + 4, h: im.h + 4 });
}

/** 当前选中笔迹/贴图的定向显示框（4 角顺时针）——静态选中重绘、旋转起手冻结、手柄定位共用同一口径 */
function selectionDisplayFrames(
  strokes: ReadonlySet<Stroke>,
  images: DraftImage[],
  selectedImageIds: ReadonlySet<string>,
): FramePoint[][] {
  const frames: FramePoint[][] = [];
  for (const s of strokes) frames.push(strokeDisplayFrame(s));
  for (const im of images) {
    if (selectedImageIds.has(im.id)) frames.push(imageDisplayFrame(im));
  }
  return frames;
}

/** 把一组框整体绕 (cx, cy) 旋转 angle（旋转期间显示框随手势刚性旋转，不再按 AABB 重排） */
function rotateFrames(frames: ReadonlyArray<ReadonlyArray<FramePoint>>, cx: number, cy: number, angle: number): FramePoint[][] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return frames.map((f) => f.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  }));
}

function rotateVec(v: { x: number; y: number }, angle: number): { x: number; y: number } {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos };
}

/** 角度读数保留 0.1°（整数时不带小数） */
function formatAngleDeg(deg: number): string {
  const r = Math.round(deg * 10) / 10;
  return `${r}°`;
}

/** 旋转中心的候选点与命中判定在 `draft-shape-pivots.ts`（纯几何）：
 *  直线 = 两端 + 中点，矩形 = 中心 + 四角，其它图形没有候选（仍绕选区包围盒中心）。
 *  中心点是**空间中的一个点**，不是图形上的锚：绕端点/角点转时该点不动。 */
/** 候选点视觉半径 / 命中半径（CSS px）：命中比视觉大一倍多，手指点得着 */
const PIVOT_DOT_R = 4.5;
const PIVOT_HIT = 16;

interface RotateGesture {
  kind: 'rotate';
  cx: number;
  cy: number;
  /** 上一次指针方位角（增量累计用：每次取与上一次的最短有符号差累加） */
  lastAngle: number;
  /** 累计未吸附角（rad）；total 为按 Shift 吸附后的生效角 */
  rawTotal: number;
  /** 当前生效累计角（rad，已吸附） */
  total: number;
  /** 起手指针位置 / 是否拖动超过阈值（未拖动按点按处理，不记历史） */
  startX: number;
  startY: number;
  moved: boolean;
  items: Array<{
    stroke: Stroke;
    /** 起手时的点坐标（每帧从它重算，避免逐帧累积误差） */
    ox: number[];
    oy: number[];
    oc?: { x: number; y: number };
  }>;
  /** 选中贴图的起手快照（每帧从它重算：贴图对象不可原地改，历史快照里的是旧引用） */
  origImages: Map<string, DraftImage>;
  /** 起手冻结的定向显示框：旋转期间整体绕枢轴刚性旋转，不再每帧按 AABB 重排 */
  frames: FramePoint[][];
  /** 起手手柄中心/连线接点相对枢轴的向量：随 total 刚性旋转，不再换边/夹取导致跳位 */
  handleVec: { x: number; y: number };
  edgeVec: { x: number; y: number };
}

/** 旋转中心选择记住「哪条笔迹 / 哪张贴图 + 哪个空间坐标点」。
 *  坐标而非候选点编号：图形/贴图转过一次后角点的“名字”会换位，坐标点不会。
 *  笔迹用对象身份，贴图用 id；选区换了别的对象自动失配、退回默认中心。 */
type RotatePivotChoice =
  | { kind: 'stroke'; stroke: Stroke; x: number; y: number }
  | { kind: 'image'; id: string; x: number; y: number };

/** 文本输入框状态：id=null 新建；id 有值 = 编辑已有文本（此时该文本在层里隐藏） */
interface EditingText {
  id: string | null;
  x: number;
  y: number;
  source: string;
  width: number;
}

/** 双击文本的判定窗口（ms）：鼠标双击与触屏双击轻点共用 */
const TEXT_DOUBLE_TAP_MS = 350;

/** scroll-y 初始虚拟纸高 = 可视高 × 该系数（2 屏：视口下方先预留一屏空白） */
const SCROLL_Y_FACTOR = 2;
/** scroll-y 虚拟纸面始终在可视视口下方保留的空白比例（按可视高算）：手动滚到下方时提前加长，不在笔尖下长纸 */
const SCROLL_Y_AHEAD_RATIO = 1;
/** 拖出/加长时在指针下方额外保留的余地（比例，按可视高算） */
const SCROLL_Y_POINTER_MARGIN_RATIO = 0.25;
/** 导出快照时内容下方留白（CSS px） */
const SNAPSHOT_BOTTOM_PAD = 16;

/** 选中集初始值（模块级常量，避免每次渲染新 Set 触发贴图层不必要更新） */
const EMPTY_SET: ReadonlySet<never> = new Set();

const PenIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 19l7-7 3 3-7 7-3-3z" />
    <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
    <path d="M2 2l7.586 7.586" />
    <circle cx="11" cy="11" r="2" />
  </svg>
);

/** 文本工具：线性 T */
const TextIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 5h14" />
    <path d="M12 5v14" />
    <path d="M9 19h6" />
  </svg>
);

const EraserIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 20H7L3 16a1 1 0 0 1 0-1.4L13.6 4a1 1 0 0 1 1.4 0l5 5a1 1 0 0 1 0 1.4L12 18" />
  </svg>
);

const TrashIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const UndoIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h9a6 6 0 0 1 0 12h-3" />
  </svg>
);

const RedoIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m15 14 5-5-5-5" />
    <path d="M20 9h-9a6 6 0 0 0 0 12h3" />
  </svg>
);

/** 选中工具（光标箭头） */
const SelectIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z" />
  </svg>
);

/** 点工具（实心圆点 = 几何作图里的「点」标记） */
const DotIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="4" fill="currentColor" />
  </svg>
);

/** 直线工具（两端带端点的斜线） */
const LineIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="5" y1="19" x2="19" y2="5" />
    <circle cx="5" cy="19" r="1.5" />
    <circle cx="19" cy="5" r="1.5" />
  </svg>
);

/** 属性条：实线（细横线） */
const SolidLineIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <line x1="4" y1="12" x2="20" y2="12" />
  </svg>
);

/** 属性条：虚线 */
const DashedLineIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <line x1="4" y1="12" x2="20" y2="12" strokeDasharray="4 3" />
  </svg>
);

/** 矩形工具 */
const RectIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="4" y="6" width="16" height="12" rx="1" />
  </svg>
);

/** 椭圆工具 */
const EllipseIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <ellipse cx="12" cy="12" rx="8" ry="6" />
  </svg>
);

/** 三角形工具（三顶点带锚点） */
const TriangleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 5L21 19H3z" />
    <circle cx="12" cy="5" r="1.5" />
    <circle cx="21" cy="19" r="1.5" />
    <circle cx="3" cy="19" r="1.5" />
  </svg>
);

/** 三角形状态机：idle(未起笔) → placing(已放 1~2 顶点，橡皮筋跟手) → adjust(3 顶点齐，可拖拽调整) */
interface TriVert { x: number; y: number }
type TriangleState =
  | { phase: 'idle' }
  | { phase: 'placing'; verts: TriVert[]; cursor: { x: number; y: number } }
  | { phase: 'adjust'; verts: [TriVert, TriVert, TriVert] };

/** 底边 (ax,ay)-(bx,by) 的等边三角形第三顶点；side=+1/-1 为底边两侧 */
function equilateralPoint(ax: number, ay: number, bx: number, by: number, side: 1 | -1): { x: number; y: number } {
  const h = Math.sqrt(3) / 2;
  return {
    x: (ax + bx) / 2 - side * (by - ay) * h,
    y: (ay + by) / 2 + side * (bx - ax) * h,
  };
}

/** 靠近指针一侧的等边顶点（Shift 等边约束：顶点取对面边的等边点，落在指针所在一侧） */
function nearestEquilateral(a: TriVert, b: TriVert, px: number, py: number): { x: number; y: number } {
  const p1 = equilateralPoint(a.x, a.y, b.x, b.y, 1);
  const p2 = equilateralPoint(a.x, a.y, b.x, b.y, -1);
  return Math.hypot(p1.x - px, p1.y - py) <= Math.hypot(p2.x - px, p2.y - py) ? p1 : p2;
}

/** 直线 Shift 吸附：方向吸附到最近的 45° 倍数（0/45/90/135°），长度取投影（落点在手势方向上的正投影） */
function snapLineAngle(x0: number, y0: number, x1: number, y1: number): { x: number; y: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return { x: x1, y: y1 };
  const snapped = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: x0 + len * Math.cos(snapped), y: y0 + len * Math.sin(snapped) };
}

/** 矩形/椭圆 Shift 约束：包围盒修正为正方形（取 |dx|/|dy| 较大者，保持拖拽方向象限） */
function squareBox(x0: number, y0: number, x1: number, y1: number): { x: number; y: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const s = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: x0 + Math.sign(dx || 1) * s, y: y0 + Math.sign(dy || 1) * s };
}

/** 闭合多边形采样：沿边按 ~3px 弦长加密 + 末点闭合（矩形/三角形共用）。
 *  不能只采顶点——drawStroke 的「中点二次贝塞尔」平滑会让稀疏拐角点沦为控制点被曲线绕过，
 *  拐角各被削掉约 1/4 边长（正方形看起来成大圆角方块）；加密后拐角仅剩笔迹级微圆。 */
function sampleClosedPolygon(vertices: { x: number; y: number }[]): DraftPoint[] {
  const n = vertices.length;
  if (n === 0) return [];
  const points: DraftPoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const m = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 3));
    for (let j = 0; j < m; j++) {
      const t = j / m;
      points.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, pressure: 0.5 });
    }
  }
  const first = vertices[0];
  points.push({ x: first.x, y: first.y, pressure: 0.5 }); // 末点闭合回起点
  return points;
}

/** 椭圆采样：轴对齐包围盒内参数化椭圆，弦长 ~1.5px 自适应 + 最少 64 点封底，末点闭合 */
function sampleEllipse(x0: number, y0: number, x1: number, y1: number): DraftPoint[] {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const rx = Math.abs(x1 - x0) / 2;
  const ry = Math.abs(y1 - y0) / 2;
  if (rx < 0.5 && ry < 0.5) return [{ x: cx, y: cy, pressure: 0.5 }];
  const r = Math.max(rx, ry);
  const step = Math.max((2 * Math.PI) / 64, 2 * Math.asin(Math.min(0.75, r / 2) / Math.max(r, 1)));
  const n = Math.max(64, Math.ceil((2 * Math.PI) / step));
  const points: DraftPoint[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (2 * Math.PI * i) / n;
    points.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a), pressure: 0.5 });
  }
  return points;
}

/** 图形手势（直线/矩形/椭圆共用骨架）的预览与提交点列：Shift 约束在此统一生效。
 *  center：直线标线段中点（与正圆圆心标记同款实心点）；椭圆仅按住 Shift（正圆）时标圆心；
 *  矩形不标中心。 */
function shapeCommitPoints(
  kind: 'line' | 'rect' | 'ellipse',
  g: { x0: number; y0: number; x1: number; y1: number; shift: boolean },
): { points: DraftPoint[]; center?: DraftPoint } {
  if (kind === 'line') {
    const end = g.shift ? snapLineAngle(g.x0, g.y0, g.x1, g.y1) : { x: g.x1, y: g.y1 };
    return {
      points: [
        { x: g.x0, y: g.y0, pressure: 0.5 },
        { x: end.x, y: end.y, pressure: 0.5 },
      ],
      center: { x: (g.x0 + end.x) / 2, y: (g.y0 + end.y) / 2, pressure: 0.5 },
    };
  }
  const corner = g.shift ? squareBox(g.x0, g.y0, g.x1, g.y1) : { x: g.x1, y: g.y1 };
  if (kind === 'rect') {
    return {
      points: sampleClosedPolygon([
        { x: g.x0, y: g.y0 }, { x: corner.x, y: g.y0 },
        { x: corner.x, y: corner.y }, { x: g.x0, y: corner.y },
      ]),
    };
  }
  const points = sampleEllipse(g.x0, g.y0, corner.x, corner.y);
  if (!g.shift) return { points };
  return {
    points,
    center: { x: (g.x0 + corner.x) / 2, y: (g.y0 + corner.y) / 2, pressure: 0.5 },
  };
}

/** 圆规（制图双脚圆规：顶部铰链 + 双腿 + 底部画出的弧） */
const CompassIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="4.5" r="1.5" />
    <path d="M12 6.5L8.5 18.5" />
    <path d="M12 6.5L15.5 18.5" />
    <path d="M5 15A8 8 0 0 0 19 15" />
  </svg>
);

/**
 * 圆规参考层（仅 compass 工具激活时叠加在笔迹之上）：
 * 虚线参考圆 + 圆心→手柄半径线 + 圆心/手柄锚点；placing/resizing 手柄旁显示半径数值；
 * drawing 时用笔迹同款 drawStroke 画弧实时预览（视觉上即「正在画出」）。
 */
function drawCompassOverlay(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  c: CompassState,
  handleAngle: number,
  ink: string,
  style: InkStyle,
): void {
  if (c.phase === 'idle') return;
  const guide = (getComputedStyle(canvas).getPropertyValue('--text-tertiary') || '#999').trim();
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = guide;
  ctx.fillStyle = ink;
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.arc(c.cx, c.cy, Math.max(c.r, 0.5), 0, Math.PI * 2);
  ctx.stroke();
  const h = handlePos(c, handleAngle);
  ctx.beginPath();
  ctx.moveTo(c.cx, c.cy);
  ctx.lineTo(h.x, h.y);
  ctx.stroke();
  ctx.setLineDash([]);
  // 圆心锚点用浅灰（与提交后笔迹上的圆心标记同色同尺寸，预览与落地一致）；半径手柄保持 ink 色
  ctx.fillStyle = guide;
  ctx.beginPath();
  ctx.arc(c.cx, c.cy, CENTER_DOT_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(h.x, h.y, 4.5, 0, Math.PI * 2);
  ctx.fill();
  if (c.phase === 'drawing' && Math.abs(c.sweep) > 1e-9) {
    // 实时预览与提交同属性（颜色/线宽/线型），所见即所得
    drawStroke(ctx, makeStroke(sampleArc(c, c.a0, c.sweep), { ...style, color: style.color ?? ink }));
  }
  if (c.phase === 'placing' || c.phase === 'resizing') {
    ctx.fillStyle = guide;
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${Math.round(c.r)}`, h.x + 8, h.y - 8);
  }
  ctx.restore();
}

/** 4 个角点是否轴对齐矩形（是则用 strokeRect 画，保持省事且单测桩可记录） */
function isAxisAlignedFrame(f: ReadonlyArray<FramePoint>): boolean {
  for (let i = 0; i < f.length; i++) {
    const a = f[i];
    const b = f[(i + 1) % f.length];
    if (Math.abs(a.x - b.x) > 0.01 && Math.abs(a.y - b.y) > 0.01) return false;
  }
  return true;
}

/**
 * 选中层（仅 select 工具激活时叠加）：选中元素（笔画/贴图）的定向虚线框 + 框选拖拽矩形
 * + 选区旋转手柄。旋转手势进行中传入的是「起手冻结的框绕枢轴旋转后的结果」，
 * 手柄/标签也随框刚性旋转，不再随 AABB 伸缩或上下换边。
 * 笔画平移/旋转改的是「起手时克隆出来的副本」的点列坐标（原位改写，不建新数组）——
 * 历史快照里的元素对象只读，撤销靠的就是它们不被改动，所以起手必须先克隆。
 */
function drawSelectionOverlay(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  frames: ReadonlyArray<ReadonlyArray<FramePoint>>,
  selectedTextBounds: Array<{ x: number; y: number; w: number; h: number }>,
  marquee: { startX: number; startY: number; x: number; y: number } | null,
  rotate: {
    handle: { x: number; y: number; edgeX: number; edgeY: number };
    deg: number | null;
    /** 旋转中心候选点（null = 当前选区不支持改中心） */
    pivots: PivotCandidate[] | null;
    /** 当前生效的中心点坐标（默认选区中心；点选候选点后就是那个点） */
    activePivot: { x: number; y: number } | null;
  } | null,
): void {
  const brand = (getComputedStyle(canvas).getPropertyValue('--brand-500') || '#ff6b35').trim();
  ctx.save();
  ctx.strokeStyle = brand;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (const f of frames) {
    if (f.length < 2) continue;
    if (isAxisAlignedFrame(f)) {
      const xs = f.map((p) => p.x);
      const ys = f.map((p) => p.y);
      const x0 = Math.min(...xs);
      const y0 = Math.min(...ys);
      ctx.strokeRect(x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0);
    } else {
      ctx.beginPath();
      ctx.moveTo(f[0].x, f[0].y);
      for (let i = 1; i < f.length; i++) ctx.lineTo(f[i].x, f[i].y);
      ctx.lineTo(f[0].x, f[0].y);
      ctx.stroke();
    }
  }
  for (const b of selectedTextBounds) {
    ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
  }
  if (marquee) {
    const x0 = Math.min(marquee.startX, marquee.x);
    const y0 = Math.min(marquee.startY, marquee.y);
    const w = Math.abs(marquee.x - marquee.startX);
    const h = Math.abs(marquee.y - marquee.startY);
    ctx.fillStyle = brand;
    ctx.globalAlpha = 0.06;
    ctx.fillRect(x0, y0, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeRect(x0, y0, w, h);
  }
  if (rotate) {
    const { handle, deg, pivots, activePivot } = rotate;
    const bg = (getComputedStyle(canvas).getPropertyValue('--learn-card-bg') || '#fff').trim();
    ctx.strokeStyle = brand;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    // 连线：从框边接点沿着到旋钮的方向画到旋钮边缘
    const ldx = handle.x - handle.edgeX;
    const ldy = handle.y - handle.edgeY;
    const llen = Math.hypot(ldx, ldy) || 1;
    ctx.beginPath();
    ctx.moveTo(handle.edgeX, handle.edgeY);
    ctx.lineTo(handle.x - (ldx / llen) * ROTATE_HANDLE_R, handle.y - (ldy / llen) * ROTATE_HANDLE_R);
    ctx.stroke();
    // 旋钮：实心圆 + 中心小孔（视觉上像可抓的把手，与普通控制点区分）
    ctx.beginPath();
    ctx.arc(handle.x, handle.y, ROTATE_HANDLE_R, 0, Math.PI * 2);
    ctx.fillStyle = brand;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(handle.x, handle.y, 2, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    // 中心点候选：空心圆 = 可选，实心带小孔 = 当前生效（与旋钮同款但要小一号，别抢焦点）。
    // 用坐标比对而不是候选 id：矩形转过一次后角点的"名字"会换位，坐标不会。
    if (pivots) {
      for (const p of pivots) {
        const active = !!activePivot && Math.hypot(p.x - activePivot.x, p.y - activePivot.y) < 0.75;
        ctx.beginPath();
        ctx.arc(p.x, p.y, PIVOT_DOT_R, 0, Math.PI * 2);
        ctx.fillStyle = active ? brand : bg;
        ctx.fill();
        ctx.strokeStyle = brand;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        if (active) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 1.5, 0, Math.PI * 2);
          ctx.fillStyle = bg;
          ctx.fill();
        }
      }
    }
    if (deg !== null) {
      ctx.fillStyle = (getComputedStyle(canvas).getPropertyValue('--text-tertiary') || '#999').trim();
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(formatAngleDeg(deg), handle.x + 10, handle.y - 10);
    }
  }
  ctx.restore();
}

/**
 * 三角形参考层（仅 triangle 工具激活时叠加）：
 * placing：已定边实线 + 末顶点→光标虚线橡皮筋 + 顶点锚点；
 * adjust：三边实线预览（与提交同款 sampleClosedPolygon，WYSIWYG）+ 顶点锚点（可拖拽提示）。
 */
function drawTriangleOverlay(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  t: TriangleState,
  ink: string,
  style: InkStyle,
): void {
  if (t.phase === 'idle') return;
  const guide = (getComputedStyle(canvas).getPropertyValue('--text-tertiary') || '#999').trim();
  const preview = { ...style, color: style.color ?? ink };
  ctx.save();
  ctx.fillStyle = ink;
  if (t.phase === 'placing') {
    if (t.verts.length >= 2) {
      // 已定边：实线（与最终观感一致）
      drawStroke(ctx, makeStroke(t.verts.map((v) => ({ ...v, pressure: 0.5 })), preview));
    }
    const last = t.verts[t.verts.length - 1];
    if (t.cursor) {
      // 橡皮筋：末顶点 → 光标（虚线参考）
      ctx.strokeStyle = guide;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(t.cursor.x, t.cursor.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  } else {
    // adjust：整三角形实线预览（提交同款采样）
    drawStroke(ctx, makeStroke(sampleClosedPolygon(t.verts), preview));
  }
  for (const v of t.verts) {
    ctx.beginPath();
    ctx.arc(v.x, v.y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function DraftWhiteboard({
  questionId,
  scrollMode = 'fit',
  persist = true,
  snapshotRef,
}: {
  questionId: string;
  scrollMode?: 'fit' | 'scroll-y';
  persist?: boolean;
  /** 父组件取快照的出口：挂载后写入一个「导出当前草稿为 JPEG data URL」的函数（空草稿 → null），卸载时清空 */
  snapshotRef?: MutableRefObject<(() => Promise<string | null>) | null>;
}) {
  const [tool, setTool] = useState<Tool>('pen');
  const toolRef = useRef<Tool>('pen'); // redraw（dep-free）读工具态判断是否画圆规参考层
  // 属性条（墨色 / 线宽 / 线型）：state 供控制条渲染，ref 供 dep-free 的 redraw 与指针手势读取
  const [inkColor, setInkColor] = useState<string | null>(DEFAULT_INK_STYLE.color);
  const [lineWidth, setLineWidth] = useState<number>(DEFAULT_INK_STYLE.width);
  const [lineDashed, setLineDashed] = useState<boolean>(DEFAULT_INK_STYLE.dashed);
  // 橡皮直径：与笔迹线宽各存一份，滑杆按工具切换绑定（见属性条）；ref 供 dep-free 的擦除手势读取
  const [eraserSize, setEraserSize] = useState<number>(ERASER_SIZE_DEFAULT);
  // 图形光标圆心点颜色：指针下方是红色时切亮黄点（否则红点），state 供样式渲染、ref 供事件同步时去重
  const [shapeDotRed, setShapeDotRed] = useState(true);
  const shapeDotRedRef = useRef(true);
  const eraserSizeRef = useRef(ERASER_SIZE_DEFAULT);
  const styleRef = useRef<InkStyle>(DEFAULT_INK_STYLE);
  const strokesRef = useRef<Stroke[]>([]);
  const drawingRef = useRef(false);
  /** 本次橡皮手势是否真的擦掉过笔画（一次划过擦多条只记一步历史） */
  const eraserDirtyRef = useRef(false);
  /** 橡皮拖拽进行中（按下未抬手）：供 gestureBusy 判断，拖拽途中不响应撤销 */
  const eraserActiveRef = useRef(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  /** scroll-y 虚拟纸高（世界坐标 CSS px）：只影响占位层/滚动条，画布位图恒为视口大小，只增不减 */
  const paperHeightRef = useRef(0);
  /** 最近一次重绘采用的 scrollTop：同帧重复滚动通知时不重复全量重绘 */
  const renderedScrollTopRef = useRef(0);
  // 两指平移（仅 scroll-y 模式）：活动指针表（pointerId -> clientY / 类型 / 最后活动时间）+ 平移标志 + 上一帧质心 clientY
  const activePointersRef = useRef<Map<number, { y: number; type: string; at: number }>>(new Map());
  /** 当前落笔的手写笔 pointerId：它抬起前，后续 touch 触点属于手掌/指腹，绝不能拿来起第二笔或触发两指平移 */
  const activePenPointerIdRef = useRef<number | null>(null);
  const panRef = useRef(false);
  const panLastYRef = useRef(0);
  // 圆规状态机：state 供控制条渲染（提示文案/半径读数），ref 供指针手势与 redraw 读写（连续更新不拿旧闭包）
  const [compass, setCompass] = useState<CompassState>({ phase: 'idle' });
  const compassRef = useRef<CompassState>({ phase: 'idle' });
  // 半径记忆（点按放置沿用上次半径 = 拿起预先张好的圆规）、手柄锚角、画弧手势起点（点按/拖动判定）
  const compassLastRRef = useRef(DEFAULT_R);
  const compassHandleAngleRef = useRef(0);
  const compassDownRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  // 图形手势（直线/矩形/椭圆共用骨架）：按下定锚点、拖出终点/对角；Shift 约束（直线吸附 45° 倍数，
  // 矩形/椭圆转正方形/正圆）；moved 过点按阈值才成形；kind 记录起手工具（手势中切工具不串形）
  const shapeGestureRef = useRef<{
    kind: ShapeKind; x0: number; y0: number; x1: number; y1: number; moved: boolean; shift: boolean;
  } | null>(null);
  // 三角形状态机：state 供控制条渲染（提示文案/确认按钮），ref 供手势与 redraw 读写；
  // triDragRef = 正在拖拽微调的顶点下标（放置时按下即放、拖动微调；adjust 态拖顶点手柄调整）
  const [triangle, setTriangle] = useState<TriangleState>({ phase: 'idle' });
  const triangleRef = useRef<TriangleState>({ phase: 'idle' });
  const triDragRef = useRef<number | null>(null);
  // 选中工具：选区（笔画按对象引用、图片按 id）。图片选集另有 state 镜像（驱动贴图层选中态/控制点）；
  // 笔画选中框画在 canvas 上（redraw 读 ref），无需 state。手势态：拖动移动 / 空白框选 / 旋转手柄，
  // 拖动带图片原位快照（按手势起点绝对定位，防逐帧增量取整漂移）
  const [selectedImageIds, setSelectedImageIds] = useState<ReadonlySet<string>>(EMPTY_SET);
  const selectedStrokesRef = useRef<Set<Stroke>>(new Set());
  const selectedImageIdsRef = useRef<Set<string>>(new Set());
  const selectedTextIdsRef = useRef<Set<string>>(new Set());
  // 文本元素：state 驱动 DOM 层渲染，ref 给 dep-free 的 redraw / 手势读取
  const [texts, setTexts] = useState<DraftText[]>([]);
  const textsRef = useRef<DraftText[]>([]);
  const textElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const textTapRef = useRef<{ id: string; at: number } | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<EditingText | null>(null);
  const editingRef = useRef<EditingText | null>(null);
  /** 草稿内部剪贴板缓存；只在系统剪贴板仍持有对应标记/源码时才生效 */
  const internalClipboardRef = useRef<InternalClipboard | null>(null);
  /** 本次 Ctrl/Cmd+C 要写的内部内容：keydown 先登记，copy 事件里写系统剪贴板 */
  const pendingCopyRef = useRef<InternalClipboard | null>(null);
  /** 笔迹连续粘贴按 10/20/30px 递增偏移 */
  const pasteGenerationRef = useRef(0);
  const textPasteGenerationRef = useRef(0);
  /** 正在用 Clipboard API / execCommand 把草稿内容写进系统剪贴板：其中的 copy 事件不算「草稿外复制」 */
  const programmaticCopyRef = useRef(false);
  const selectGestureRef = useRef<
    | { kind: 'move'; startX: number; startY: number; lastX: number; lastY: number; moved: boolean; pivotPick: { x: number; y: number } | null; origImages: Map<string, { x: number; y: number }>; origTexts: Map<string, { x: number; y: number }>; hitTextId: string | null; blankInside: boolean }
    | { kind: 'marquee'; startX: number; startY: number; x: number; y: number }
    | RotateGesture
    | null
  >(null);
  /** 旋转中心的选择：记住「哪条笔迹 / 哪张贴图 + 哪个空间坐标点」。
   *  用坐标而不是候选点编号：图形/贴图转过一次后角点的编号会换位，坐标点不会（绕角点转时该点本来就不动）。
   *  选区换了别的对象就自动失配、退回默认中心；
   *  笔迹移动/旋转会克隆，那两个手势里会把它改挂到克隆上；贴图用 id，旋转生成新对象也不失配。 */
  const rotatePivotRef = useRef<RotatePivotChoice | null>(null);
  const themeMode = useThemeStore((s) => s.mode);
  /** 方向键微移「按住连发」的会话：同一次按住里的重复事件只 amend 当前步，不新增撤销步 */
  const nudgeSessionRef = useRef<{ key: string; questionId: string; recorded: boolean } | null>(null);
  /** 拖拽悬停在画布上：落点高亮（拖进草稿时让学生看见「松手会放这里」） */
  const [dropHover, setDropHover] = useState(false);

  // 切题竞态防护：在途图片解码（FileReader/Image，几百 ms）期间切题，放弃插入避免污染新题视图/覆写旧题 store
  const questionIdRef = useRef(questionId);
  useEffect(() => { questionIdRef.current = questionId; }, [questionId]);

  /** 只用第二个返回值触发重渲染：历史本体在模块级 Map，按钮可用态渲染时现算（canUndo/canRedo） */
  const [, bumpHistory] = useState(0);

  /** 记一步：内容与当前态相同（引用全同）时 pushState 返回 false，按钮不会误亮 */
  const pushHistory = useCallback(() => {
    if (pushState(questionId, {
      strokes: strokesRef.current,
      images: imagesRef.current,
      texts: textsRef.current,
    })) {
      bumpHistory((v) => v + 1);
    }
  }, [questionId]);

  const flushEraserHistory = useCallback(() => {
    if (!eraserDirtyRef.current) return;
    eraserDirtyRef.current = false;
    pushHistory();
  }, [pushHistory]);

  /** 文本层挂载的 DOM 元素：用于读取实际宽高（选中框/框选/快照） */
  const registerTextEl = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) textElsRef.current.set(id, el);
    else textElsRef.current.delete(id);
  }, []);

  /** 文本包围盒：x/y 是数据坐标，宽高以已挂载 DOM 为准。
   *  jsdom/首帧 offsetWidth 为 0，用 || 退回常量（?? 不会命中 0）。 */
  const textBounds = (t: DraftText) => {
    const el = textElsRef.current.get(t.id);
    return {
      x: t.x,
      y: t.y,
      w: el?.offsetWidth || DEFAULT_TEXT_WIDTH,
      h: el?.offsetHeight || DEFAULT_TEXT_HEIGHT,
    };
  };

  /** 画板可视尺寸（CSS px）：旋转旋钮的夹取边界。只读 ref，dep-free 的 redraw 也是同一口径。
   *  scroll-y 下夹取范围是虚拟纸面尺寸（世界坐标高度），不是视口高度。 */
  const boardSize = () => {
    const c = canvasRef.current;
    const wrap = wrapRef.current;
    if (scrollMode === 'scroll-y') {
      const viewH = Math.max(1, Math.round(wrap?.clientHeight ?? 0));
      const h = paperHeightRef.current || Math.round(viewH * SCROLL_Y_FACTOR);
      return { w: c?.clientWidth ?? wrap?.clientWidth ?? 0, h };
    }
    return { w: c?.clientWidth ?? 0, h: c?.clientHeight ?? 0 };
  };

  /** 选中笔迹 + 选中贴图（旋转后取旋转包围盒）的并集包围盒；旋转手柄定位/命中用 */
  const selectionBounds = (): { x0: number; y0: number; x1: number; y1: number } | null => {
    let out = selectedStrokesRef.current.size ? unionStrokeBounds(selectedStrokesRef.current) : null;
    for (const im of imagesRef.current) {
      if (!selectedImageIdsRef.current.has(im.id)) continue;
      const b = imageBounds(im);
      if (!out) out = { ...b };
      else {
        out.x0 = Math.min(out.x0, b.x0);
        out.y0 = Math.min(out.y0, b.y0);
        out.x1 = Math.max(out.x1, b.x1);
        out.y1 = Math.max(out.y1, b.y1);
      }
    }
    return out;
  };

  /** 旋转手柄定位/命中用的框：单选直接用该元素定向框；多选用选区并集 AABB 框 */
  const selectionHandleFrame = (): FramePoint[] | null => {
    const fs = selectionDisplayFrames(selectedStrokesRef.current, imagesRef.current, selectedImageIdsRef.current);
    if (fs.length === 0) return null;
    if (fs.length === 1) return fs[0];
    const b = selectionBounds();
    return b ? aabbFrame(b) : null;
  };

  /** 单选一个可旋转对象（单条笔迹 / 单张贴图）时的旋转中心候选点；多选返回 null */
  const selectionPivots = ():
    | { kind: 'stroke'; stroke: Stroke; pivots: ShapePivots }
    | { kind: 'image'; id: string; pivots: ShapePivots }
    | null => {
    const strokes = selectedStrokesRef.current;
    const imageIds = selectedImageIdsRef.current;
    if (imageIds.size === 0 && strokes.size === 1) {
      const [only] = strokes;
      const pivots = strokePivots(only.points);
      return pivots ? { kind: 'stroke', stroke: only, pivots } : null;
    }
    if (strokes.size === 0 && imageIds.size === 1) {
      const [id] = imageIds;
      const im = imagesRef.current.find((v) => v.id === id);
      return im ? { kind: 'image', id, pivots: imagePivots(im) } : null;
    }
    return null;
  };

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    // 先按物理像素清整张视口位图；再把世界坐标按 DPR + scrollTop 映射到视口（固定视口不重设 canvas 尺寸）
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scrollY = scrollMode === 'scroll-y' ? (wrapRef.current?.scrollTop ?? 0) : 0;
    renderedScrollTopRef.current = scrollY;
    // scroll-y：canvas 自身放在世界坐标的 scrollY 处随内容原生滚动（不再 sticky），
    // 与图片/文本共享同一个滚动变换，避免 Mac 触控板合成滚动时 DOM 先动、canvas 重绘晚一帧导致相对晃动。
    canvas.style.top = scrollMode === 'scroll-y' ? `${scrollY}px` : '';
    ctx.setTransform(dpr, 0, 0, dpr, 0, -scrollY * dpr);
    const ink = (getComputedStyle(canvas).getPropertyValue('--text-primary') || '#333').trim();
    const style = styleRef.current;
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    const viewH = wrapRef.current?.clientHeight ?? canvas.clientHeight;
    // scroll-y：只绘制与可视窗口相交的笔迹（纸面可无限长，避免每帧遍历/描画屏幕外内容）
    const drawableStrokes = scrollMode === 'scroll-y' && viewH > 0
      ? strokesRef.current.filter((s) => {
          let minY = Infinity;
          let maxY = -Infinity;
          for (const pt of s.points) {
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
          return maxY >= scrollY - 32 && minY <= scrollY + viewH + 32;
        })
      : strokesRef.current;
    drawStrokes(ctx, drawableStrokes);
    if (toolRef.current === 'compass') {
      drawCompassOverlay(ctx, canvas, compassRef.current, compassHandleAngleRef.current, ink, style);
    }
    if (toolRef.current === 'select') {
      const g = selectGestureRef.current;
      const selB = selectionBounds();
      // 单选的直线/矩形/三角形/贴图给出候选中心点；选了哪个点记在 ref 里（换对象自动失配 → 退回默认中心）
      const selP = selectionPivots();
      const choice = rotatePivotRef.current;
      const chosen = selP && choice && (
        (selP.kind === 'stroke' && choice.kind === 'stroke' && choice.stroke === selP.stroke)
        || (selP.kind === 'image' && choice.kind === 'image' && choice.id === selP.id)
      ) ? { x: choice.x, y: choice.y } : null;
      const activePivot = chosen
        ?? selP?.pivots.defaultCenter
        ?? (selB ? { x: (selB.x0 + selB.x1) / 2, y: (selB.y0 + selB.y1) / 2 } : null);
      const selectedTextBounds = Array.from(selectedTextIdsRef.current)
        .map((id) => {
          const t = textsRef.current.find((v) => v.id === id);
          return t ? textBounds(t) : null;
        })
        .filter((b): b is { x: number; y: number; w: number; h: number } => b !== null);
      const textSelected = selectedTextIdsRef.current.size > 0;
      const baseFrames = selectionDisplayFrames(
        selectedStrokesRef.current, imagesRef.current, selectedImageIdsRef.current,
      );
      const rotating = g && g.kind === 'rotate' ? g : null;
      // 旋转手势进行中：框与手柄按起手冻结的几何整体绕枢轴刚性旋转，不再每帧吃 AABB
      const drawnFrames = rotating
        ? rotateFrames(rotating.frames, rotating.cx, rotating.cy, rotating.total)
        : baseFrames;
      let handleView: { x: number; y: number; edgeX: number; edgeY: number } | null = null;
      if (selB && !textSelected) {
        if (rotating) {
          const hp = rotateVec(rotating.handleVec, rotating.total);
          const ep = rotateVec(rotating.edgeVec, rotating.total);
          handleView = {
            x: rotating.cx + hp.x, y: rotating.cy + hp.y,
            edgeX: rotating.cx + ep.x, edgeY: rotating.cy + ep.y,
          };
        } else {
          const handleFrame = baseFrames.length === 1
            ? baseFrames[0]
            : (baseFrames.length > 1 && selB ? aabbFrame(selB) : null);
          if (handleFrame) {
            const h = rotateHandleForFrame(handleFrame, {
              w: canvas.clientWidth,
              h: scrollMode === 'scroll-y'
                ? (paperHeightRef.current || Math.round(Math.max(1, wrapRef.current?.clientHeight ?? 0) * SCROLL_Y_FACTOR))
                : canvas.clientHeight,
            });
            handleView = { x: h.x, y: h.y, edgeX: h.edgeX, edgeY: h.edgeY };
          }
        }
      }
      drawSelectionOverlay(
        ctx, canvas, drawnFrames,
        selectedTextBounds,
        g && g.kind === 'marquee' ? g : null,
        selB && !textSelected && handleView
          ? {
              handle: handleView,
              deg: rotating ? (rotating.total * 180) / Math.PI : null,
              pivots: selP?.pivots.candidates ?? null,
              activePivot,
            }
          : null,
      );
    }
    if (SHAPE_TOOLS.has(toolRef.current)) {
      // 图形实时预览：与最终提交同款实线（WYSIWYG），Shift 约束与圆心标记同步生效
      const g = shapeGestureRef.current;
      if (g && g.moved) {
        const out = shapeCommitPoints(g.kind, g);
        drawStroke(ctx, makeStroke(out.points, { ...style, color: style.color ?? ink }, { center: out.center }));
      }
    }
    if (toolRef.current === 'triangle') {
      drawTriangleOverlay(ctx, canvas, triangleRef.current, ink, style);
    }
  }, [scrollMode]);

  /** 手写笔收尾：pointerdown 时笔画已经追加进 strokesRef，必须让 pointerup / pointercancel /
   *  lostpointercapture 三条路径都把它落盘并记一步。任何一条漏记，笔画就留在数组和画面上却不在历史里，
   *  下一笔 push 时会把它和下一笔合成一个状态，撤销一次连带退掉多笔（手写板/触控笔的 cancel 更常见）。
   *  落定前先尝试曲线纠正：手写笔迹被识别为二次函数 / 反比例函数曲线时，按原轨迹最小二乘拟合并替换为
   *  平滑采样点；反比例函数若与附近一笔能构成同一双曲线的另一支，两支联动重拟合保持中心对称。 */
  const finishPenStroke = useCallback(() => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const strokes = strokesRef.current;
    const idx = strokes.length - 1;
    const last = idx >= 0 ? strokes[idx] : undefined;
    if (last && last.points.length > 2) {
      const fit = fitFunctionCurve(last.points);
      if (fit) {
        const next = strokes.slice();
        const replaced = new Map<Stroke, Stroke>();
        const correctedLast = { ...last, points: fit.points };
        next[idx] = correctedLast;
        replaced.set(last, correctedLast);
        if (fit.kind === 'inverse') {
          for (let j = idx - 1; j >= Math.max(0, idx - 4); j--) {
            const other = next[j];
            if (!other || other.points.length <= 2) continue;
            const pair = fitInversePair(other.points, fit.points);
            if (pair) {
              const newOther = { ...other, points: pair.first };
              const newLast = { ...last, points: pair.second };
              next[j] = newOther;
              next[idx] = newLast;
              replaced.set(other, newOther);
              replaced.set(last, newLast);
              break;
            }
          }
        }
        strokesRef.current = next;
        // 选区与旋转中心按引用持有笔迹：被替换的笔迹必须 old→new 重映射，否则切回选中工具后
        // 选中框画在旧对象上（幽灵框），Delete/微移/拖动/旋转全按引用 miss（与 applyNudge 同口径）。
        const sel = selectedStrokesRef.current;
        if (sel.size) {
          let changed = false;
          const remapped = new Set<Stroke>();
          for (const s of sel) {
            const n = replaced.get(s);
            if (n) { remapped.add(n); changed = true; } else { remapped.add(s); }
          }
          if (changed) selectedStrokesRef.current = remapped;
        }
        const pivot = rotatePivotRef.current;
        if (pivot?.kind === 'stroke') {
          const n = replaced.get(pivot.stroke);
          if (n) rotatePivotRef.current = { kind: 'stroke', stroke: n, x: pivot.x, y: pivot.y };
        }
        redraw();
      }
    }
    if (persist) setDraft(questionId, strokesRef.current);
    pushHistory();
  }, [persist, questionId, pushHistory, redraw]);

  // 贴图：React state 渲染 + ref 镜像（异步插入/连续更新不拿旧闭包）；persist 时同步落 draft-store；
  // 图片被删除（删除钮/Delete 键）后同步从选区清掉 + 重绘（否则 canvas 上残留已删图片的选中框）
  const [images, setImages] = useState<DraftImage[]>([]);
  const imagesRef = useRef<DraftImage[]>([]);
  const updateImages = useCallback((updater: (prev: DraftImage[]) => DraftImage[]) => {
    const next = updater(imagesRef.current);
    imagesRef.current = next;
    setImages(next);
    if (persist) setDraftImages(questionId, next);
    const sel = selectedImageIdsRef.current;
    if (sel.size) {
      const alive = new Set(next.filter((im) => sel.has(im.id)).map((im) => im.id));
      if (alive.size !== sel.size) {
        selectedImageIdsRef.current = alive;
        setSelectedImageIds(alive);
      }
    }
    // 贴图几何变了（缩放/旋转/移动）必须重绘：canvas 上的选中虚线框、旋转中心候选点、
    // 旋转手柄都是按 imagesRef 现算画上去的，不重绘会停在旧位置形成「残影」
    redraw();
  }, [persist, questionId, redraw]);

  /** 文本全量更新：ref 镜像 + state + 落 store；文本被删除后同步从选区清掉 */
  const updateTexts = useCallback((updater: (prev: DraftText[]) => DraftText[]) => {
    const next = updater(textsRef.current);
    textsRef.current = next;
    setTexts(next);
    if (persist) setDraftTexts(questionId, next);
    const sel = selectedTextIdsRef.current;
    if (sel.size) {
      const alive = new Set(next.filter((t) => sel.has(t.id)).map((t) => t.id));
      if (alive.size !== sel.size) {
        selectedTextIdsRef.current = alive;
        redraw();
      }
    }
  }, [persist, questionId, redraw]);

  // 粘贴/拖入入口：可视区中央落点，多张级联偏移 16px 防完全重叠
  const insertImages = useCallback(async (files: File[]) => {
    const wrap = wrapRef.current;
    if (!wrap || files.length === 0) return;
    const currentQ = questionIdRef.current;
    const viewport = {
      left: 0,
      top: scrollMode === 'scroll-y' ? wrap.scrollTop : 0,
      width: wrap.clientWidth,
      height: wrap.clientHeight,
    };
    let inserted = 0;
    for (let i = 0; i < files.length; i++) {
      const img = await fileToDraftImage(files[i], wrap.clientWidth, viewport);
      if (questionIdRef.current !== currentQ) return; // 切题了，放弃在途插入（不记历史，避免把新题状态写进旧题）
      if (i > 0) { img.x += i * 16; img.y += i * 16; }
      updateImages((prev) => [...prev, img]);
      inserted += 1;
    }
    if (inserted > 0) pushHistory();
  }, [scrollMode, updateImages, pushHistory]);

  /** 题干图拖入：按松手点插入一张贴图（落点是贴图中心），一次拖入记一步历史 */
  const insertImageFromSrc = useCallback(async (src: string, at: { x: number; y: number }) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const currentQ = questionIdRef.current;
    const wrap = wrapRef.current;
    // scroll-y 画布位图恒为视口高，夹取上界要用虚拟纸高（否则滚动到下方时落点被夹回视口顶）
    const boardH = scrollMode === 'scroll-y'
      ? (paperHeightRef.current || Math.round(Math.max(1, wrap?.clientHeight ?? 0) * SCROLL_Y_FACTOR))
      : canvas.clientHeight;
    let img: DraftImage;
    try {
      img = await draftImageFromSrc(src, canvas.clientWidth, boardH, at);
    } catch {
      console.warn('[draft] 图片解码失败，已跳过', src);
      return;
    }
    if (questionIdRef.current !== currentQ) return; // 切题了：丢弃在途插入
    updateImages((prev) => [...prev, img]);
    pushHistory();
  }, [scrollMode, updateImages, pushHistory]);

  // 剪贴板粘贴：组件随抽屉/面板条件挂载，监听生命周期 = 草稿可见期；
  // 焦点在输入框时放行（正常粘贴文本），只拦图片文件
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      // 系统剪贴板里仍是内部笔迹标记时才让统一粘贴监听处理；标记没了说明已被图片/外部复制覆盖
      const markerId = clipboardMarkerId(e.clipboardData?.getData('text/plain') ?? '');
      const cached = internalClipboardRef.current;
      const internalStrokePaste = tool === 'select'
        && !!markerId && cached?.kind === 'strokes' && cached.id === markerId;
      if (internalStrokePaste) return;
      if (isEditableTarget(e.target)) return;
      const file = Array.from(e.clipboardData?.items ?? [])
        .find((it) => it.kind === 'file' && it.type.startsWith('image/'))
        ?.getAsFile();
      if (!file) return;
      e.preventDefault();
      void insertImages([file]);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [insertImages, tool]);

  // 圆规状态更新：ref + state 同步 + 重绘（参考层读 ref）
  const updateCompass = useCallback((next: CompassState) => {
    compassRef.current = next;
    setCompass(next);
    redraw();
  }, [redraw]);

  // 图形工具产出（弧/整圆/直线，后续矩形/椭圆/三角形同）提交：与手写笔迹同管道（渲染/橡皮/持久化）
  // center：直线 = 线段中点标记；圆规整圆 / Shift 正圆 = 圆心标记；其余图形不传
  const commitShapeStroke = useCallback((points: DraftPoint[], center?: DraftPoint) => {
    // 颜色/线宽/线型跟着属性条落进笔迹本身（之后改属性不影响已画的）
    const stroke = makeStroke(points, styleRef.current, { center });
    // 追加必须换新数组：原地 push 会连历史快照里的同一个数组一起改，撤销就「没反应」了
    strokesRef.current = [...strokesRef.current, stroke];
    if (persist) setDraft(questionId, strokesRef.current);
    redraw();
    pushHistory();
  }, [persist, questionId, redraw, pushHistory]);

  // —— 圆规单指针状态机（board 坐标；交互规范见设计文档 §3.1）——
  const compassDown = (x: number, y: number) => {
    const c = compassRef.current;
    if (c.phase === 'placing' || c.phase === 'resizing' || c.phase === 'drawing') return; // 手势中忽略新指针
    if (c.phase === 'idle') {
      compassDownRef.current = { x, y, moved: false };
      updateCompass({ phase: 'placing', cx: x, cy: y, r: 0 });
      return;
    }
    if (hitHandle(c, compassHandleAngleRef.current, x, y)) {
      updateCompass({ ...c, phase: 'resizing' });
    } else {
      compassDownRef.current = { x, y, moved: false };
      updateCompass({ ...c, phase: 'drawing', a0: angleAt(c.cx, c.cy, x, y), sweep: 0 });
    }
  };

  const compassMove = (x: number, y: number) => {
    const c = compassRef.current;
    if (c.phase === 'placing' || c.phase === 'resizing') {
      // 拖动调半径：手柄锚角跟手；resizing 即时 clamp，placing 落定时再判定
      compassHandleAngleRef.current = angleAt(c.cx, c.cy, x, y);
      const dist = Math.hypot(x - c.cx, y - c.cy);
      const r = c.phase === 'resizing' ? Math.max(MIN_R, dist) : dist;
      updateCompass({ ...c, r });
      return;
    }
    if (c.phase !== 'drawing') return;
    const d = compassDownRef.current;
    if (!d) return;
    if (!d.moved) {
      if (Math.hypot(x - d.x, y - d.y) <= TAP_SLOP) return; // 还在点按容差内，未开始画
      // 越过点按阈值，画弧真正开始：起点角取此刻指针方位，手柄随起点
      d.moved = true;
      const a0 = angleAt(c.cx, c.cy, x, y);
      compassHandleAngleRef.current = a0;
      updateCompass({ ...c, a0, sweep: 0 });
      return;
    }
    // 扫过角按最短角差方向累积（可来回改向）；当前累计角 = a0 + sweep
    const ang = angleAt(c.cx, c.cy, x, y);
    const sweep = c.sweep + normalizeAngle(ang - (c.a0 + c.sweep));
    if (Math.abs(sweep) >= 2 * Math.PI) {
      // 扫满一周：自动闭合成整圆并提交（整圆带圆心标记）
      commitShapeStroke(sampleCircle(c), { x: c.cx, y: c.cy, pressure: 0.5 });
      updateCompass({ ...c, phase: 'ready' });
      return;
    }
    updateCompass({ ...c, sweep });
  };

  const compassUp = (x: number, y: number) => {
    const c = compassRef.current;
    if (c.phase === 'placing') {
      // 拖出有效半径则记忆；未拖出（点按）沿用上次记忆半径
      const r = c.r >= MIN_R ? c.r : compassLastRRef.current;
      compassLastRRef.current = r;
      compassHandleAngleRef.current = angleAt(c.cx, c.cy, x, y);
      updateCompass({ phase: 'ready', cx: c.cx, cy: c.cy, r });
      return;
    }
    if (c.phase === 'resizing') {
      compassLastRRef.current = c.r;
      compassHandleAngleRef.current = angleAt(c.cx, c.cy, x, y);
      updateCompass({ ...c, phase: 'ready' });
      return;
    }
    if (c.phase === 'drawing') {
      const d = compassDownRef.current;
      if (d && !d.moved) {
        // 点按：搬移圆心、半径保持（拿起圆规换位置，等半径多弧作图）
        updateCompass({ phase: 'ready', cx: d.x, cy: d.y, r: c.r });
        return;
      }
      if (Math.abs(c.sweep) >= MIN_SWEEP) commitShapeStroke(sampleArc(c, c.a0, c.sweep));
      updateCompass({ ...c, phase: 'ready' });
    }
  };

  // 系统打断（pointercancel / 丢失捕获 / 两指平移接管）：手势取消——进行中的弧不提交，回 ready
  const cancelCompass = () => {
    const c = compassRef.current;
    if (c.phase === 'placing') {
      const r = c.r >= MIN_R ? c.r : compassLastRRef.current;
      compassLastRRef.current = r;
      updateCompass({ phase: 'ready', cx: c.cx, cy: c.cy, r });
    } else if (c.phase === 'resizing' || c.phase === 'drawing') {
      updateCompass({ ...c, phase: 'ready' });
    }
  };

  // —— 图形工具（直线/矩形/椭圆）：按下定锚点，拖动实时预览（WYSIWYG 实线），抬手采样提交 Stroke ——
  // （直线 = 两点笔画，矩形 = 四角折线闭合，椭圆 = 参数化采样；橡皮/选中/主题管道全复用）

  const shapeDown = (kind: ShapeKind, x: number, y: number) => {
    shapeGestureRef.current = { kind, x0: x, y0: y, x1: x, y1: y, moved: false, shift: false };
  };

  const shapeMove = (x: number, y: number, shiftKey: boolean) => {
    const g = shapeGestureRef.current;
    if (!g) return;
    if (!g.moved) {
      if (Math.hypot(x - g.x0, y - g.y0) <= TAP_SLOP) return; // 还在点按容差内，未成形
      g.moved = true;
    }
    g.x1 = x; g.y1 = y; g.shift = shiftKey;
    redraw();
  };

  const shapeUp = () => {
    const g = shapeGestureRef.current;
    shapeGestureRef.current = null;
    if (g && g.moved) {
      const out = shapeCommitPoints(g.kind, g);
      commitShapeStroke(out.points, out.center);
    } else {
      redraw(); // 未成形（点按）：清掉可能的空预览
    }
  };

  const cancelShape = () => {
    if (!shapeGestureRef.current) return;
    shapeGestureRef.current = null;
    redraw();
  };

  // —— 三角形工具：点放置顶点（按下即放、拖动微调），三点齐后拖顶点调整，确认提交 ——

  const updateTriangle = useCallback((next: TriangleState) => {
    triangleRef.current = next;
    setTriangle(next);
    redraw();
  }, [redraw]);

  /** 顶点手柄命中半径（px） */
  const TRI_HANDLE_HIT = 14;

  /** 拖拽调整某顶点（placing/adjust 态共用）；adjust 态 Shift = 取对面边等边点（靠指针一侧） */
  const moveTriangleVertex = (index: number, x: number, y: number, shiftKey: boolean) => {
    const t = triangleRef.current;
    if (t.phase === 'idle') return;
    const verts = t.verts.map((v) => ({ ...v }));
    if (shiftKey && t.phase === 'adjust') {
      const others = verts.filter((_, i) => i !== index);
      verts[index] = nearestEquilateral(others[0], others[1], x, y);
    } else {
      verts[index] = { x, y };
    }
    updateTriangle(t.phase === 'placing'
      ? { phase: 'placing', verts, cursor: { x, y } }
      : { phase: 'adjust', verts: [verts[0], verts[1], verts[2]] });
  };

  const triangleDown = (x: number, y: number, shiftKey: boolean) => {
    const t = triangleRef.current;
    if (t.phase === 'adjust') {
      // 拖顶点手柄调整（空白处按下忽略：调整期只动顶点，确认走控制条/Enter）
      for (let i = 0; i < 3; i++) {
        if (Math.hypot(t.verts[i].x - x, t.verts[i].y - y) <= TRI_HANDLE_HIT) {
          triDragRef.current = i;
          const canvas = canvasRef.current;
          if (canvas) canvas.style.cursor = 'grabbing';
          moveTriangleVertex(i, x, y, shiftKey);
          return;
        }
      }
      return;
    }
    // placing / idle（视作 0 顶点的 placing）：放下一个顶点，按下即放、拖动继续微调该顶点，抬手固定
    const verts = [...(t.phase === 'placing' ? t.verts : []), { x, y }];
    triDragRef.current = verts.length - 1;
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = 'grabbing';
    if (verts.length < 3) {
      updateTriangle({ phase: 'placing', verts, cursor: { x, y } });
    } else {
      // 第三顶点：Shift = 底边等边点（靠指针一侧），后续拖拽中按住 Shift 持续吸附
      if (shiftKey) verts[2] = nearestEquilateral(verts[0], verts[1], x, y);
      updateTriangle({ phase: 'adjust', verts: [verts[0], verts[1], verts[2]] });
    }
  };

  const triangleMove = (x: number, y: number, shiftKey: boolean) => {
    const t = triangleRef.current;
    if (t.phase === 'idle') return;
    const d = triDragRef.current;
    if (d !== null) {
      moveTriangleVertex(d, x, y, shiftKey);
      return;
    }
    if (t.phase === 'placing') updateTriangle({ ...t, cursor: { x, y } }); // 橡皮筋跟手
  };

  const triangleUp = () => {
    triDragRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = shapeDotRedRef.current ? CROSSHAIR_CURSOR : CROSSHAIR_CURSOR_YELLOW_DOT;
  };

  /** 确认提交：三点采样为闭合笔画（与矩形同款加密防削角），回 idle */
  const confirmTriangle = useCallback(() => {
    const t = triangleRef.current;
    if (t.phase !== 'adjust') return;
    commitShapeStroke(sampleClosedPolygon(t.verts));
    triDragRef.current = null;
    updateTriangle({ phase: 'idle' });
  }, [commitShapeStroke, updateTriangle]);

  const resetTriangle = useCallback(() => {
    triDragRef.current = null;
    updateTriangle({ phase: 'idle' });
  }, [updateTriangle]);

  // —— 选中工具：点选 / Shift 加选 / 框选 / 拖动移动（笔画与贴图统一，board 坐标）——

  const setSelection = useCallback((
    strokes: Set<Stroke>,
    imageIds: Set<string>,
    textIds: Set<string> = new Set(),
  ) => {
    selectedStrokesRef.current = strokes;
    selectedImageIdsRef.current = imageIds;
    selectedTextIdsRef.current = textIds;
    setSelectedImageIds(imageIds);
    redraw();
  }, [redraw]);

  const closeEditing = useCallback(() => {
    editingRef.current = null;
    setEditing(null);
  }, []);

  const openNewText = useCallback((x: number, y: number) => {
    const canvas = canvasRef.current;
    const boardW = canvas?.clientWidth ?? DEFAULT_TEXT_WIDTH + 16;
    const width = Math.min(DEFAULT_TEXT_WIDTH, Math.max(120, boardW - 16));
    const next: EditingText = {
      id: null,
      x: Math.min(Math.max(0, x), Math.max(0, boardW - width)),
      y: Math.max(0, y),
      source: '',
      width,
    };
    editingRef.current = next;
    setEditing(next);
  }, []);

  const openExistingText = useCallback((id: string) => {
    const text = textsRef.current.find((t) => t.id === id);
    if (!text) return;
    const canvas = canvasRef.current;
    const boardW = canvas?.clientWidth ?? DEFAULT_TEXT_WIDTH + 16;
    const el = textElsRef.current.get(id);
    const width = Math.min(
      DEFAULT_TEXT_WIDTH,
      Math.max(120, el?.offsetWidth || DEFAULT_TEXT_WIDTH, boardW - text.x - 8),
    );
    const next: EditingText = { id, x: text.x, y: text.y, source: text.source, width };
    editingRef.current = next;
    setEditing(next);
  }, []);

  /** 确认输入：空内容 = 新建取消 / 编辑时删除；已有文本内容未变只关闭不记历史 */
  const commitEditing = useCallback((value?: string) => {
    const current = editingRef.current;
    if (!current) return;
    const source = value ?? current.source;
    closeEditing();
    if (!source.trim()) {
      if (current.id) {
        updateTexts((prev) => prev.filter((t) => t.id !== current.id));
        pushHistory();
      }
      return;
    }
    if (current.id) {
      const old = textsRef.current.find((t) => t.id === current.id);
      if (!old || old.source === source) return;
      updateTexts((prev) => prev.map((t) => (t.id === current.id ? { ...t, source } : t)));
      redraw(); // 文本高度可能变化，选中框要按新 DOM 尺寸重画
      pushHistory();
      return;
    }
    const created: DraftText = { id: newDraftTextId(), x: current.x, y: current.y, source };
    updateTexts((prev) => [...prev, created]);
    setSelection(new Set(), new Set(), new Set([created.id]));
    pushHistory();
  }, [closeEditing, pushHistory, redraw, setSelection, updateTexts]);

  /** 贴图四角缩放进行中（DraftImageLayer 内部手势，父级只能靠回调感知） */
  const imageResizeRef = useRef(false);
  /** 有手势在进行时不响应撤销（否则会把半截手势写进历史） */
  const gestureBusy = useCallback(() => (
    drawingRef.current
    || eraserActiveRef.current
    || editingRef.current !== null
    || imageResizeRef.current
    || selectGestureRef.current !== null
    || shapeGestureRef.current !== null
    || triDragRef.current !== null
    || compassRef.current.phase === 'placing'
    || compassRef.current.phase === 'resizing'
    || compassRef.current.phase === 'drawing'
  ), []);

  /** Safari 等浏览器在「没有 DOM 选区」时按 Cmd+C 可能不派发 copy 事件（草稿笔迹选中就是没有 DOM 选区）：
   *  下一个宏任务还没等到 copy 事件，就自己把内部内容写进系统剪贴板，保证“最后一次复制生效”。 */
  const schedulePendingCopyFallback = useCallback((pending: InternalClipboard) => {
    window.setTimeout(() => {
      if (pendingCopyRef.current !== pending) return; // copy 事件已处理
      pendingCopyRef.current = null;
      internalClipboardRef.current = pending;
      programmaticCopyRef.current = true;
      void copyPlainTextToClipboard(internalClipboardText(pending)).finally(() => {
        programmaticCopyRef.current = false;
      });
    }, 0);
  }, []);

  // Ctrl/Cmd+C：选中文本优先复制源码；否则复制选中的笔迹/图形。
  // 真正的“写系统剪贴板”发生在 copy 事件里（keydown 不 preventDefault）：
  // 这样系统剪贴板永远只有一份内容，截图/外部复制会自然覆盖内部标记。
  // 文本输入框打开时保留原生复制；复制本身不占历史。
  useEffect(() => {
    if (tool !== 'select') return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'c') return;
      if (gestureBusy()) return;
      if (editingRef.current) return; // 文本输入框打开时保留原生复制

      // 在草稿外选了字（题干/答题框）再按 Ctrl/Cmd+C：走浏览器原生复制，
      // 同时作废内部剪贴板，保证这次复制真正替换掉之前复制的图形/文本。
      if (isExternalTextCopy(e.target, wrapRef.current)) {
        internalClipboardRef.current = null;
        return;
      }

      const textIds = selectedTextIdsRef.current;
      if (textIds.size > 0) {
        if (isEditableTarget(e.target)) return; // 输入框里复制原生文本
        const selected = textsRef.current.filter((t) => textIds.has(t.id));
        const source = selected.map((t) => t.source).join('\n\n');
        if (!source.trim()) return;
        const pending: InternalClipboard = {
          id: newClipboardId(),
          kind: 'text',
          source,
          x: Math.min(...selected.map((t) => t.x)),
          y: Math.min(...selected.map((t) => t.y)),
        };
        pendingCopyRef.current = pending;
        textPasteGenerationRef.current = 0;
        schedulePendingCopyFallback(pending);
        return;
      }

      if (selectedStrokesRef.current.size === 0) return;
      const pending: InternalClipboard = {
        id: newClipboardId(),
        kind: 'strokes',
        strokes: Array.from(selectedStrokesRef.current).map(cloneStroke),
      };
      pendingCopyRef.current = pending;
      pasteGenerationRef.current = 0;
      schedulePendingCopyFallback(pending);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tool, gestureBusy, schedulePendingCopyFallback]);

  // copy 事件才是真正写系统剪贴板的时机：有本次 keydown 登记的内部内容就覆盖成草稿数据；
  // 否则是用户在草稿外复制文字，内部缓存作废（系统剪贴板已经是新内容）。
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      if (programmaticCopyRef.current) return; // 兜底写入时自己触发的 copy 事件
      const pending = pendingCopyRef.current;
      if (pending) {
        pendingCopyRef.current = null;
        e.preventDefault();
        internalClipboardRef.current = pending;
        e.clipboardData?.setData('text/plain', internalClipboardText(pending));
        return;
      }
      if (isExternalTextCopy(e.target, wrapRef.current)) {
        internalClipboardRef.current = null;
      }
    };
    document.addEventListener('copy', onCopy);
    return () => document.removeEventListener('copy', onCopy);
  }, []);

  // 粘贴优先级：内部笔迹（标记仍在系统剪贴板里）→ 输入框原生 → 图片文件 → 内部文本 → 系统纯文本。
  // 文本粘贴不限工具：拿着笔/图形工具也能把复制来的文字直接粘成文本元素。
  // 内部内容只有在系统剪贴板仍持有对应标记/文本时才生效：截图或外部复制会覆盖剪贴板，旧内容自然失效。
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (gestureBusy()) return;

      const plainRaw = e.clipboardData?.getData('text/plain') ?? '';
      const markerId = clipboardMarkerId(plainRaw);
      const cached = internalClipboardRef.current;

      // 内部笔迹：即使焦点还在答题输入框，也优先粘贴图形（与既有行为一致）。
      if (markerId) {
        if (tool === 'select' && cached?.kind === 'strokes' && cached.id === markerId) {
          e.preventDefault();
          pasteGenerationRef.current += 1;
          const offset = pasteGenerationRef.current * 10;
          const pasted = cached.strokes.map((s) => cloneStrokeOffset(s, offset, offset));
          strokesRef.current = [...strokesRef.current, ...pasted];
          if (persist) setDraft(questionId, strokesRef.current);
          setSelection(new Set(pasted), new Set(), new Set());
          pushHistory();
          return;
        }
        // 标记对不上（刷新/切题/缓存已被覆盖）：别把零宽字符当文本粘出来
        internalClipboardRef.current = null;
        if (!stripClipboardMarker(plainRaw).trim()) {
          e.preventDefault();
          return;
        }
      } else if (cached?.kind === 'strokes') {
        internalClipboardRef.current = null; // 系统剪贴板已不是内部笔迹
      }

      if (isEditableTarget(e.target)) return; // 输入框/textarea 原生粘贴

      const items = Array.from(e.clipboardData?.items ?? []);
      if (items.some((it) => it.kind === 'file' && it.type.startsWith('image/'))) {
        internalClipboardRef.current = null; // 最后一次复制是图片，旧文本缓存作废
        return; // 图片监听处理
      }

      // 内部文本：系统剪贴板里的文字仍是复制时的源码，才按内部文本（带 20px 偏移）粘。
      if (cached?.kind === 'text' && plainRaw === cached.source && plainRaw.trim()) {
        e.preventDefault();
        textPasteGenerationRef.current += 1;
        const offset = textPasteGenerationRef.current * 20;
        const created: DraftText = {
          id: newDraftTextId(),
          x: Math.max(0, cached.x + offset),
          y: Math.max(0, cached.y + offset),
          source: cached.source,
        };
        updateTexts((prev) => [...prev, created]);
        setSelection(new Set(), new Set(), new Set([created.id]));
        pushHistory();
        return;
      }
      if (cached) internalClipboardRef.current = null; // 系统剪贴板已被外部内容覆盖

      const plain = markerId ? stripClipboardMarker(plainRaw) : plainRaw;
      if (!plain.trim()) return;
      e.preventDefault();
      const canvas = canvasRef.current;
      const wrap = wrapRef.current;
      const boardW = canvas?.clientWidth || DEFAULT_TEXT_WIDTH + 16;
      const width = Math.min(DEFAULT_TEXT_WIDTH, Math.max(120, boardW - 16));
      const at = lastPointerRef.current;
      const x0 = at?.x ?? Math.max(0, (boardW - width) / 2);
      const y0 = at?.y ?? (
        scrollMode === 'scroll-y'
          ? (wrap?.scrollTop ?? 0) + (wrap?.clientHeight ?? 0) / 2
          : (canvas?.clientHeight ?? 240) / 2
      );
      const created: DraftText = {
        id: newDraftTextId(),
        x: Math.min(Math.max(0, Math.round(x0)), Math.max(0, boardW - width)),
        y: Math.max(0, Math.round(y0)),
        source: plain,
      };
      updateTexts((prev) => [...prev, created]);
      setSelection(new Set(), new Set(), new Set([created.id]));
      pushHistory();
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [tool, gestureBusy, persist, questionId, setSelection, pushHistory, updateTexts, scrollMode]);

  /** 把历史快照写回视图与 store；选区必须清空——快照里是另一批对象引用 */
  const applyHistoryState = useCallback((snap: DraftState) => {
    strokesRef.current = snap.strokes;
    imagesRef.current = snap.images;
    textsRef.current = snap.texts;
    setImages(snap.images);
    setTexts(snap.texts);
    if (persist) {
      setDraft(questionId, snap.strokes);
      setDraftImages(questionId, snap.images);
      setDraftTexts(questionId, snap.texts);
    }
    setSelection(new Set(), new Set(), new Set());
  }, [persist, questionId, setSelection]);

  const doUndo = useCallback(() => {
    if (gestureBusy()) return;
    const snap = undoHistory(questionId);
    if (!snap) return;
    applyHistoryState(snap);
    bumpHistory((v) => v + 1);
  }, [gestureBusy, questionId, applyHistoryState]);

  const doRedo = useCallback(() => {
    if (gestureBusy()) return;
    const snap = redoHistory(questionId);
    if (!snap) return;
    applyHistoryState(snap);
    bumpHistory((v) => v + 1);
  }, [gestureBusy, questionId, applyHistoryState]);

  /** 选中元素微移（方向键）：与拖动手势同口径——笔迹先 cloneStroke 再平移（含圆心标记与旋转中心），
   *  贴图/文本夹在画板内（>=0）。返回是否真有元素发生位移。 */
  const applyNudge = useCallback((dx: number, dy: number): boolean => {
    const selS = selectedStrokesRef.current;
    const selI = selectedImageIdsRef.current;
    const selT = selectedTextIdsRef.current;
    if (selS.size === 0 && selI.size === 0 && selT.size === 0) return false;
    let changed = false;
    if (selS.size) {
      const cloneOf = new Map<Stroke, Stroke>();
      const next = strokesRef.current.map((s) => {
        if (!selS.has(s)) return s;
        const c = cloneStroke(s);
        for (const p of c.points) { p.x += dx; p.y += dy; }
        if (c.center) { c.center.x += dx; c.center.y += dy; }
        cloneOf.set(s, c);
        return c;
      });
      if (cloneOf.size) {
        strokesRef.current = next;
        selectedStrokesRef.current = new Set(cloneOf.values());
        const pivotChoice = rotatePivotRef.current;
        if (pivotChoice?.kind === 'stroke') {
          const clone = cloneOf.get(pivotChoice.stroke);
          if (clone) {
            rotatePivotRef.current = {
              kind: 'stroke', stroke: clone, x: pivotChoice.x + dx, y: pivotChoice.y + dy,
            };
          }
        }
        if (persist) setDraft(questionId, strokesRef.current);
        changed = true;
      }
    }
    if (selI.size) {
      let moved = false;
      const next = imagesRef.current.map((im) => {
        if (!selI.has(im.id)) return im;
        const x = Math.max(0, Math.round(im.x + dx));
        const y = Math.max(0, Math.round(im.y + dy));
        if (x === im.x && y === im.y) return im;
        moved = true;
        return { ...im, x, y };
      });
      if (moved) {
        updateImages(() => next);
        const pivotChoice = rotatePivotRef.current;
        if (pivotChoice?.kind === 'image' && selI.has(pivotChoice.id)) {
          rotatePivotRef.current = {
            kind: 'image', id: pivotChoice.id, x: pivotChoice.x + dx, y: pivotChoice.y + dy,
          };
        }
        changed = true;
      }
    }
    if (selT.size) {
      let moved = false;
      const next = textsRef.current.map((t) => {
        if (!selT.has(t.id)) return t;
        const x = Math.max(0, Math.round(t.x + dx));
        const y = Math.max(0, Math.round(t.y + dy));
        if (x === t.x && y === t.y) return t;
        moved = true;
        return { ...t, x, y };
      });
      if (moved) {
        updateTexts(() => next);
        changed = true;
      }
    }
    if (changed) redraw();
    return changed;
  }, [persist, questionId, redraw, updateImages, updateTexts]);

  /** 命中检测：笔画优先（canvas 恒绘制在贴图之上，视觉上层先命中），均从末位（最上层）向前找。
   *  笔迹用严格的起手容差（SELECT_HIT_SLOP）——宽判定会把「拖框框选」抢成「抓住这条笔画」。 */
  const hitElement = (x: number, y: number): { stroke: Stroke } | { imageId: string } | { textId: string } | null => {
    for (let i = strokesRef.current.length - 1; i >= 0; i--) {
      const s = strokesRef.current[i];
      if (hitStroke(s, x, y, s.size / 2 + SELECT_HIT_SLOP)) return { stroke: s };
      // 闭合图形（矩形/圆/三角）点内部也算命中：空心轮廓只有 2px 细边，点里面选不中会像"坏了"
      if (isClosedStroke(s.points) && pointInPolygon(x, y, s.points)) return { stroke: s };
    }
    // 文本层在贴图之上、canvas 之下：命中顺序与视觉层一致（笔迹 → 文本 → 贴图）
    for (let i = textsRef.current.length - 1; i >= 0; i--) {
      const t = textsRef.current[i];
      const b = textBounds(t);
      if (x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4) {
        return { textId: t.id };
      }
    }
    for (let i = imagesRef.current.length - 1; i >= 0; i--) {
      const im = imagesRef.current[i];
      if (pointInImage(im, x, y)) return { imageId: im.id };
    }
    return null;
  };

  /** 点是否落在任一选中元素的包围盒内（外扩 4px 容差）——选中元素的「包围盒整体」是抓取区：
   *  圆/矩形等空心图形的内部空腔也能拖动，悬停光标变抓手。 */
  const insideSelectionBounds = (x: number, y: number): boolean => {
    for (const s of selectedStrokesRef.current) {
      const b = strokeBounds(s);
      if (x >= b.x0 - 4 && x <= b.x1 + 4 && y >= b.y0 - 4 && y <= b.y1 + 4) return true;
    }
    for (const im of imagesRef.current) {
      if (!selectedImageIdsRef.current.has(im.id)) continue;
      const b = imageBounds(im);
      if (x >= b.x0 - 4 && x <= b.x1 + 4 && y >= b.y0 - 4 && y <= b.y1 + 4) return true;
    }
    for (const t of textsRef.current) {
      if (!selectedTextIdsRef.current.has(t.id)) continue;
      const b = textBounds(t);
      if (x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4) return true;
    }
    return false;
  };

  /** 起手旋转：先克隆选中笔迹（写时复制），再改克隆——历史快照里的旧对象必须保持不变；
   *  贴图不原地改，每帧从起手快照生成新对象（updateImages 落 store），历史里的旧对象同样不动。 */
  const startRotate = (x: number, y: number) => {
    const b = selectionBounds();
    // 中心点：单选一条笔迹/一张贴图且点选过候选点就用它；否则用形状/贴图自己的默认中心
    // （三角形是重心、贴图是中心，不是选区包围盒中心）
    const selP = selectionPivots();
    const choice = rotatePivotRef.current;
    const chosen = selP && choice && (
      (selP.kind === 'stroke' && choice.kind === 'stroke' && choice.stroke === selP.stroke)
      || (selP.kind === 'image' && choice.kind === 'image' && choice.id === selP.id)
    ) ? { x: choice.x, y: choice.y } : null;
    const fallback = selP?.pivots.defaultCenter ?? null;
    const cx = chosen ? chosen.x : fallback ? fallback.x : b ? (b.x0 + b.x1) / 2 : x;
    const cy = chosen ? chosen.y : fallback ? fallback.y : b ? (b.y0 + b.y1) / 2 : y;
    // 冻结起手时的定向显示框与手柄位置：旋转全程按它们绕枢轴刚性旋转（不再吃 AABB）
    const frames = selectionDisplayFrames(
      selectedStrokesRef.current, imagesRef.current, selectedImageIdsRef.current,
    );
    const handleFrame = frames.length === 1
      ? frames[0]
      : (frames.length > 1 && b ? aabbFrame(b) : null);
    const handle = handleFrame ? rotateHandleForFrame(handleFrame, boardSize()) : null;
    const cloneOf = new Map<Stroke, Stroke>();
    const items: RotateGesture['items'] = [];
    for (const s of selectedStrokesRef.current) {
      const clone = cloneStroke(s);
      cloneOf.set(s, clone);
      items.push({
        stroke: clone,
        ox: s.points.map((p) => p.x),
        oy: s.points.map((p) => p.y),
        oc: s.center ? { x: s.center.x, y: s.center.y } : undefined,
      });
    }
    strokesRef.current = strokesRef.current.map((s) => cloneOf.get(s) ?? s);
    // 克隆把对象换了：中心点选择要改挂到克隆上，否则转一次就退回默认中心
    if (selP?.kind === 'stroke' && chosen) {
      const clone = cloneOf.get(selP.stroke);
      rotatePivotRef.current = clone ? { kind: 'stroke', stroke: clone, x: chosen.x, y: chosen.y } : null;
    }
    const origImages = new Map(
      imagesRef.current
        .filter((im) => selectedImageIdsRef.current.has(im.id))
        .map((im) => [im.id, im] as const),
    );
    setSelection(new Set(items.map((it) => it.stroke)), new Set(origImages.keys()), new Set());
    selectGestureRef.current = {
      kind: 'rotate', cx, cy,
      lastAngle: angleAt(cx, cy, x, y),
      rawTotal: 0, total: 0,
      startX: x, startY: y, moved: false,
      items, origImages, frames,
      handleVec: handle ? { x: handle.x - cx, y: handle.y - cy } : { x: 0, y: -60 },
      edgeVec: handle ? { x: handle.edgeX - cx, y: handle.edgeY - cy } : { x: 0, y: -4 },
    };
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = 'grabbing';
  };

  const selectDown = (x: number, y: number, shiftKey: boolean) => {
    // 旋转手柄的命中优先于元素命中：手柄常常压在选择框外/贴图上方，否则会变成拖走底下那条笔画
    const selBounds = selectionBounds();
    if (selBounds && selectedTextIdsRef.current.size === 0) {
      const handleFrame = selectionHandleFrame();
      if (handleFrame && hitRotateHandle(handleFrame, x, y, boardSize())) {
        startRotate(x, y);
        return;
      }
    }
    const hit = hitElement(x, y);
    if (hit && 'stroke' in hit) {
      if (shiftKey) { // 加选/移出选区，不起移动手势
        const next = new Set(selectedStrokesRef.current);
        if (next.has(hit.stroke)) next.delete(hit.stroke); else next.add(hit.stroke);
        setSelection(next, selectedImageIdsRef.current, selectedTextIdsRef.current);
        return;
      }
      if (!selectedStrokesRef.current.has(hit.stroke)) setSelection(new Set([hit.stroke]), new Set(), new Set());
    } else if (hit && 'textId' in hit) {
      if (shiftKey) {
        const next = new Set(selectedTextIdsRef.current);
        if (next.has(hit.textId)) next.delete(hit.textId); else next.add(hit.textId);
        setSelection(selectedStrokesRef.current, selectedImageIdsRef.current, next);
        return;
      }
      if (!selectedTextIdsRef.current.has(hit.textId)) setSelection(new Set(), new Set(), new Set([hit.textId]));
    } else if (hit) {
      if (shiftKey) {
        const next = new Set(selectedImageIdsRef.current);
        if (next.has(hit.imageId)) next.delete(hit.imageId); else next.add(hit.imageId);
        setSelection(selectedStrokesRef.current, next, selectedTextIdsRef.current);
        return;
      }
      if (!selectedImageIdsRef.current.has(hit.imageId)) setSelection(new Set(), new Set([hit.imageId]), new Set());
    } else if (!insideSelectionBounds(x, y)) {
      // 空白且不在任何选中元素的包围盒内：框选待定（抬手位移不超阈值视为点按 → 清空选区）
      selectGestureRef.current = { kind: 'marquee', startX: x, startY: y, x, y };
      return;
    }
    // 点中元素或落在选中包围盒内（选中态已就绪）：起移动手势；
    // 移动会原地改点坐标：起手先克隆选中笔迹，历史快照里的旧对象保持不动。
    // 点选后没位移（g.moved 为 false）不记历史；克隆坐标与旧对象完全相同，视觉无差异。
    const cloneOf = new Map<Stroke, Stroke>();
    for (const s of selectedStrokesRef.current) cloneOf.set(s, cloneStroke(s));
    if (cloneOf.size) {
      strokesRef.current = strokesRef.current.map((s) => cloneOf.get(s) ?? s);
      selectedStrokesRef.current = new Set(cloneOf.values());
      // 中心点选择跟着克隆搬，移动之后还绕原来那个点转（贴图按 id 记，旋转生成新对象也不失配）
      const pivotChoice = rotatePivotRef.current;
      if (pivotChoice?.kind === 'stroke') {
        const pivotClone = cloneOf.get(pivotChoice.stroke);
        if (pivotClone) {
          rotatePivotRef.current = { kind: 'stroke', stroke: pivotClone, x: pivotChoice.x, y: pivotChoice.y };
        }
      }
    }
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = 'grabbing';
    // 图片原位快照——按手势起点绝对定位，避免逐帧增量取整漂移
    const origImages = new Map(
      imagesRef.current
        .filter((im) => selectedImageIdsRef.current.has(im.id))
        .map((im) => [im.id, { x: im.x, y: im.y }] as const),
    );
    // 文本原位快照：与图片同口径，按手势起点绝对定位，避免逐帧取整漂移
    const origTexts = new Map(
      textsRef.current
        .filter((t) => selectedTextIdsRef.current.has(t.id))
        .map((t) => [t.id, { x: t.x, y: t.y }] as const),
    );
    const hitTextId = hit && 'textId' in hit ? hit.textId : null;
    // 中心候选点压在图形/贴图上：按下时先记下「可能是在点中心」，
    // 抬手时按有没有位移分流——点一下换中心，拖动照常移动（否则中点那 32px 会吃掉“抓住图形拖走”）
    const selP = selectionPivots();
    const candidates = selP?.pivots.candidates ?? null;
    const picked = candidates ? nearestPivot(candidates, x, y, PIVOT_HIT) : null;
    const pivotPick = picked ? { x: picked.x, y: picked.y } : null;
    // blankInside：按在「选中包围盒内的空白」上。拖动照旧移动整块选区（抓取区），
    // 但**点按**（没位移）必须清掉选区 —— 否则包围盒盖住点按点时永远取消不了选中，
    // 而大图形/旋转过的图形包围盒常常铺满整块画板，学生就表现为「点哪都在拖图形」。
    selectGestureRef.current = {
      kind: 'move', startX: x, startY: y, lastX: x, lastY: y, moved: false,
      pivotPick, origImages, origTexts, hitTextId, blankInside: !hit,
    };
  };

  const selectMove = (x: number, y: number, shiftKey: boolean) => {
    const g = selectGestureRef.current;
    const canvas = canvasRef.current;
    if (!g) {
      // 悬停：落在中心候选点/选中包围盒/旋转手柄上给抓取提示（直接改 DOM 不走 React，避免逐帧重渲染）
      if (canvas) {
        const candidates = selectionPivots()?.pivots.candidates ?? null;
        const handleFrame = selectedTextIdsRef.current.size === 0 ? selectionHandleFrame() : null;
        const onHandle = !!handleFrame && hitRotateHandle(handleFrame, x, y, boardSize());
        if (candidates && nearestPivot(candidates, x, y, PIVOT_HIT)) canvas.style.cursor = 'pointer';
        else canvas.style.cursor = (onHandle || insideSelectionBounds(x, y)) ? 'grab' : 'default';
      }
      return;
    }
    if (g.kind === 'marquee') {
      g.x = x; g.y = y;
      redraw();
      return;
    }
    if (g.kind === 'rotate') {
      // 增量累计角：每次只取与上一次指针方位角的最短有符号差累加（支持任意角度/多圈、跨 ±180° 不翻号）。
      // 指针进枢轴死区时只跟踪方位不累计——穿过枢轴时方位角会瞬间翻 180°，不截断会让图形瞬跳。
      const pa = angleAt(g.cx, g.cy, x, y);
      if (Math.hypot(x - g.cx, y - g.cy) >= ROTATE_PIVOT_DEAD_ZONE) {
        g.rawTotal += normalizeAngle(pa - g.lastAngle);
      }
      g.lastAngle = pa;
      if (!g.moved && Math.hypot(x - g.startX, y - g.startY) > ROTATE_MOVE_SLOP) g.moved = true;
      const total = shiftKey ? Math.round(g.rawTotal / ROTATE_SNAP) * ROTATE_SNAP : g.rawTotal;
      g.total = total;
      const cos = Math.cos(total);
      const sin = Math.sin(total);
      for (const it of g.items) {
        for (let i = 0; i < it.stroke.points.length; i++) {
          const dx = it.ox[i] - g.cx;
          const dy = it.oy[i] - g.cy;
          it.stroke.points[i].x = g.cx + dx * cos - dy * sin;
          it.stroke.points[i].y = g.cy + dx * sin + dy * cos;
        }
        if (it.stroke.center && it.oc) {
          const dx = it.oc.x - g.cx;
          const dy = it.oc.y - g.cy;
          it.stroke.center.x = g.cx + dx * cos - dy * sin;
          it.stroke.center.y = g.cy + dx * sin + dy * cos;
        }
      }
      if (g.origImages.size) {
        const orig = g.origImages;
        updateImages((prev) => prev.map((im) => {
          const o = orig.get(im.id);
          return o ? rotateImageAround(o, g.cx, g.cy, total) : im;
        }));
      }
      redraw();
      return;
    }
    if (canvas) canvas.style.cursor = 'grabbing';
    const dx = x - g.lastX;
    const dy = y - g.lastY;
    if (dx === 0 && dy === 0) return;
    g.moved = true;
    g.lastX = x; g.lastY = y;
    // 笔画：点列原位平移（浮点增量，无取整误差；圆心标记随之一并平移）；
    // 贴图：快照 + 总位移绝对定位（负方向夹 0）
    for (const s of selectedStrokesRef.current) {
      for (const p of s.points) { p.x += dx; p.y += dy; }
      if (s.center) { s.center.x += dx; s.center.y += dy; }
    }
    // 旋转中心是空间点，得跟着图形/贴图一起平移，否则移动后中心落在旧位置
    const pivotChoice = rotatePivotRef.current;
    if (pivotChoice?.kind === 'stroke' && selectedStrokesRef.current.has(pivotChoice.stroke)) {
      pivotChoice.x += dx;
      pivotChoice.y += dy;
    } else if (pivotChoice?.kind === 'image' && selectedImageIdsRef.current.has(pivotChoice.id)) {
      pivotChoice.x += dx;
      pivotChoice.y += dy;
    }
    if (g.origImages.size) {
      const dxTotal = x - g.startX;
      const dyTotal = y - g.startY;
      const orig = g.origImages;
      updateImages((prev) => prev.map((im) => {
        const o = orig.get(im.id);
        return o
          ? { ...im, x: Math.max(0, Math.round(o.x + dxTotal)), y: Math.max(0, Math.round(o.y + dyTotal)) }
          : im;
      }));
    }
    if (g.origTexts.size) {
      const dxTotal = x - g.startX;
      const dyTotal = y - g.startY;
      const orig = g.origTexts;
      updateTexts((prev) => prev.map((t) => {
        const o = orig.get(t.id);
        return o
          ? { ...t, x: Math.max(0, Math.round(o.x + dxTotal)), y: Math.max(0, Math.round(o.y + dyTotal)) }
          : t;
      }));
    }
    redraw();
  };

  /** 框选落定：元素包围盒与框选矩形相交即选中（笔画 + 贴图 + 文本并集） */
  const applyMarqueeSelection = (startX: number, startY: number, x: number, y: number) => {
    const x0 = Math.min(startX, x), x1 = Math.max(startX, x);
    const y0 = Math.min(startY, y), y1 = Math.max(startY, y);
    const strokes = new Set<Stroke>();
    for (const s of strokesRef.current) {
      const b = strokeBounds(s);
      if (b.x0 <= x1 && b.x1 >= x0 && b.y0 <= y1 && b.y1 >= y0) strokes.add(s);
    }
    const imageIds = new Set<string>();
    for (const im of imagesRef.current) {
      const b = imageBounds(im);
      if (b.x0 <= x1 && b.x1 >= x0 && b.y0 <= y1 && b.y1 >= y0) imageIds.add(im.id);
    }
    const textIds = new Set<string>();
    for (const t of textsRef.current) {
      const b = textBounds(t);
      if (b.x <= x1 && b.x + b.w >= x0 && b.y <= y1 && b.y + b.h >= y0) textIds.add(t.id);
    }
    setSelection(strokes, imageIds, textIds);
  };

  /** 旋转未落定（点按/吸附归零）：把预览期间原地改过的笔画点和贴图还原回起手快照 */
  const revertRotate = (g: RotateGesture) => {
    for (const it of g.items) {
      for (let i = 0; i < it.stroke.points.length; i++) {
        it.stroke.points[i].x = it.ox[i];
        it.stroke.points[i].y = it.oy[i];
      }
      if (it.stroke.center && it.oc) {
        it.stroke.center.x = it.oc.x;
        it.stroke.center.y = it.oc.y;
      }
    }
    if (g.origImages.size) {
      updateImages((prev) => prev.map((im) => g.origImages.get(im.id) ?? im));
    }
  };

  const selectUp = (x: number, y: number) => {
    const g = selectGestureRef.current;
    if (!g) return;
    selectGestureRef.current = null;
    if (g.kind === 'rotate') {
      // 只有真正拖动过（>3px）且角度有效才算一次旋转：点按抖动不落盘、不记历史；
      // 贴图逐帧落过盘、笔画预览改过克隆点，未落定都要还原回起手快照
      if (g.moved && g.total !== 0) {
        if (persist) setDraft(questionId, strokesRef.current);
        pushHistory();
      } else {
        revertRotate(g);
      }
      const canvas = canvasRef.current;
      if (canvas) canvas.style.cursor = 'default';
      redraw();
      return;
    }
    if (g.kind === 'move') {
      // 双击文本（350ms 内两次点按同一文本）：进入编辑
      if (!g.moved && g.hitTextId) {
        const now = Date.now();
        const prev = textTapRef.current;
        if (prev && prev.id === g.hitTextId && now - prev.at <= TEXT_DOUBLE_TAP_MS) {
          textTapRef.current = null;
          openExistingText(g.hitTextId);
          return;
        }
        textTapRef.current = { id: g.hitTextId, at: now };
      }
      // 没位移又按在中心候选点上：这次手势是「选旋转中心」，不落盘、不记历史
      if (!g.moved && g.pivotPick) {
        const selP = selectionPivots();
        if (selP?.kind === 'stroke') {
          rotatePivotRef.current = { kind: 'stroke', stroke: selP.stroke, x: g.pivotPick.x, y: g.pivotPick.y };
        } else if (selP?.kind === 'image') {
          rotatePivotRef.current = { kind: 'image', id: selP.id, x: g.pivotPick.x, y: g.pivotPick.y };
        }
        redraw();
        const canvas = canvasRef.current;
        if (canvas) canvas.style.cursor = 'pointer';
        return;
      }
      // 没位移、按的是选中框内的空白：点按空白 = 取消选中（与「按在框外空白」同语义）
      if (!g.moved && g.blankInside) {
        textTapRef.current = null;
        setSelection(new Set(), new Set(), new Set());
        const canvas = canvasRef.current;
        if (canvas) canvas.style.cursor = 'default';
        return;
      }
      if (g.moved) {
        textTapRef.current = null;
        if (persist) setDraft(questionId, strokesRef.current); // 笔画平移落盘（贴图已随 updateImages 逐帧落盘）
        // 只有净位移够大才记历史：拖出去又拖回原位是空步，记了会让撤销「看起来没反应」
        if (Math.hypot(x - g.startX, y - g.startY) >= MIN_MOVE_PX) pushHistory();
      }
      const canvas = canvasRef.current;
      if (canvas) canvas.style.cursor = insideSelectionBounds(x, y) ? 'grab' : 'default';
      redraw();
      return;
    }
    if (Math.hypot(x - g.startX, y - g.startY) <= TAP_SLOP) {
      textTapRef.current = null;
      setSelection(new Set(), new Set(), new Set()); // 点按空白：清空选区
      return;
    }
    applyMarqueeSelection(g.startX, g.startY, x, y);
  };

  // 选中手势收尾（系统打断/丢失捕获/两指平移接管）：移动按当前位置落盘，旋转按当前角度落定；
  // 框选默认丢弃（两指平移接管），系统打断/丢捕获时传 true 按最后已知位置落定——
  // 手写板/触控笔在抬手前更容易收到 pointercancel / 丢捕获，静默丢弃会让已拖出的框选「选不中」。
  const cancelSelect = (commitMarquee = false) => {
    const g = selectGestureRef.current;
    if (!g) return;
    selectGestureRef.current = null;
    if (g.kind === 'marquee') {
      if (commitMarquee && Math.hypot(g.x - g.startX, g.y - g.startY) > TAP_SLOP) {
        applyMarqueeSelection(g.startX, g.startY, g.x, g.y);
        return;
      }
      redraw();
      return;
    }
    if (g.kind === 'rotate') {
      if (g.moved && g.total !== 0) {
        if (persist) setDraft(questionId, strokesRef.current);
        pushHistory();
      } else {
        revertRotate(g);
      }
      redraw();
      return;
    }
    if (g.kind === 'move' && g.moved) {
      textTapRef.current = null;
      if (persist) setDraft(questionId, strokesRef.current);
      // 同上：抬手（此处是最后一帧位置）净位移不足时是空步，不记历史
      if (Math.hypot(g.lastX - g.startX, g.lastY - g.startY) >= MIN_MOVE_PX) pushHistory();
    }
    redraw();
  };

  /** 点按贴图角点控制点（未拖动）：把它选为该贴图的旋转中心（仅单张选中图可改中心） */
  const pickImageCorner = (id: string, corner: ImageCorner) => {
    const selP = selectionPivots();
    if (selP?.kind !== 'image' || selP.id !== id) return;
    const im = imagesRef.current.find((v) => v.id === id);
    if (!im) return;
    const p = imageCorner(im, corner);
    rotatePivotRef.current = { kind: 'image', id, x: p.x, y: p.y };
    redraw();
  };

  /** scroll-y：确保虚拟纸面在「当前视口 + 预留空白」以及落笔点下方都够长。
   *  只改占位层高度（滚动条长度），绝不改 canvas 位图尺寸/内容坐标 —— 提前在视口下方留空白，
   *  笔尖附近不会触发布局变化；按整屏取整，避免滚动时滚动条逐像素抖动。 */
  const ensurePaperExtent = useCallback((pointerY?: number) => {
    if (scrollMode !== 'scroll-y') return;
    const wrap = wrapRef.current;
    const board = boardRef.current;
    if (!wrap || !board) return;
    const viewH = Math.max(1, Math.round(wrap.clientHeight));
    const scrollTop = wrap.scrollTop;
    const needed = Math.max(
      scrollTop + viewH + Math.round(viewH * SCROLL_Y_AHEAD_RATIO),
      pointerY !== undefined
        ? pointerY + Math.max(48, Math.round(viewH * SCROLL_Y_POINTER_MARGIN_RATIO))
        : 0,
    );
    if (paperHeightRef.current >= needed) return;
    const nextH = Math.max(
      Math.round(viewH * SCROLL_Y_FACTOR),
      Math.ceil(needed / viewH) * viewH,
    );
    if (nextH <= paperHeightRef.current) return;
    paperHeightRef.current = nextH;
    board.style.height = `${nextH}px`;
  }, [scrollMode]);

  // 尺寸：DPR 适配 + ResizeObserver。fit：canvas 贴合容器；
  // scroll-y：canvas 固定为视口大小（不再随纸高重设位图），纸高走虚拟占位层（只增不减）
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const board = boardRef.current;
    if (!wrap || !canvas) return;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(wrap.clientWidth));
      const h = Math.max(1, Math.round(wrap.clientHeight));
      if (scrollMode === 'scroll-y') {
        // 已被涂鸦/操作加长过的纸面不能被容器 resize 缩回去（否则下方笔迹被裁掉）
        const paperH = Math.max(Math.round(h * SCROLL_Y_FACTOR), paperHeightRef.current);
        paperHeightRef.current = paperH;
        if (board) board.style.height = `${paperH}px`;
        canvas.style.height = `${h}px`; // 视口高的画布随世界坐标 top 原生滚动；高度不随纸高变
      } else {
        canvas.style.height = '';
      }
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (scrollMode === 'scroll-y') ensurePaperExtent();
      redraw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [ensurePaperExtent, redraw, scrollMode]);

  // scroll-y：原生滚动（滚轮/拖动滚动条/程序设置）后同步平移 canvas 渲染，并按需提前延长虚拟纸面
  useEffect(() => {
    if (scrollMode !== 'scroll-y') return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onScroll = () => {
      ensurePaperExtent();
      if (renderedScrollTopRef.current !== wrap.scrollTop) redraw();
    };
    wrap.addEventListener('scroll', onScroll, { passive: true });
    return () => wrap.removeEventListener('scroll', onScroll);
  }, [ensurePaperExtent, redraw, scrollMode]);

  // 快照出口：供判题附草稿图。只读 ref（strokesRef/imagesRef 是最新态，闭包不会拿旧值）；
  // fit 模式取画板尺寸；scroll-y 取内容包围盒 + 留白（虚拟纸面预留的空白不进快照）。
  useEffect(() => {
    if (!snapshotRef) return;
    snapshotRef.current = async () => {
      // boardRef 只在 scroll-y 模式挂载（虚拟纸面占位层）；fit 模式下画板就是容器本身
      const board = boardRef.current ?? wrapRef.current;
      if (!board) return null;
      const width = board.clientWidth;
      let height = board.clientHeight;
      if (scrollMode === 'scroll-y') {
        let bottom = 0;
        for (const s of strokesRef.current) {
          for (const pt of s.points) bottom = Math.max(bottom, pt.y + s.size / 2);
        }
        for (const im of imagesRef.current) bottom = Math.max(bottom, imageBounds(im).y1);
        for (const t of textsRef.current) {
          const el = textElsRef.current.get(t.id);
          bottom = Math.max(bottom, t.y + (el?.offsetHeight || DEFAULT_TEXT_HEIGHT));
        }
        height = Math.max(1, Math.ceil(bottom + SNAPSHOT_BOTTOM_PAD));
      }
      // 尺寸只读一次：等待图片解码期间画板可能被滚动/改高度，重试时沿用同一坐标系，
      // 否则首张与重试张的 scale 不同、贴图位置会漂；文本按「学生看到的可见文本」导出
      const textBlocks = textsRef.current.map((t) => {
        const el = textElsRef.current.get(t.id);
        return {
          x: t.x,
          y: t.y,
          w: el?.offsetWidth || DEFAULT_TEXT_WIDTH,
          text: el?.innerText || el?.textContent || sourceToPlainText(t.source),
        };
      });
      const first = await renderDraftSnapshot({
        strokes: strokesRef.current,
        images: imagesRef.current,
        texts: textBlocks,
        width,
        height,
      });
      if (!first) return null;
      // data URL 字符串长度约等于字节数；超过 5MB 降质量重试一次
      if (first.length > 5 * 1024 * 1024) {
        return renderDraftSnapshot({
          strokes: strokesRef.current, images: imagesRef.current, texts: textBlocks,
          width, height, quality: 0.7,
        });
      }
      return first;
    };
    return () => { if (snapshotRef) snapshotRef.current = null; };
  }, [snapshotRef, scrollMode]);

  // scroll-y 下落点注册在固定视口 wrap 上（local 坐标即视口内坐标，加 scrollTop = 世界坐标）；
  // canvas 的 rect 会随滚动/重绘滞后一帧，不能当命中框。fit 模式 wrap 与 canvas 同框。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return registerDropTarget({
      el: scrollMode === 'scroll-y' ? (wrapRef.current ?? canvas) : canvas,
      onHover: setDropHover,
      onDrop: (src, pt) => {
        const scrollY = scrollMode === 'scroll-y' ? (wrapRef.current?.scrollTop ?? 0) : 0;
        void insertImageFromSrc(src, { x: pt.x, y: pt.y + scrollY });
      },
    });
  }, [insertImageFromSrc, scrollMode]);

  // 主题变化：笔迹颜色自适应（不存色值，重绘时读 CSS 变量）
  useEffect(() => { redraw(); }, [themeMode, redraw]);

  // 切题：persist 时加载该题草稿；persist=false 时清空本地笔迹（草稿不保存，切题即空）；圆规/选区重置
  useEffect(() => {
    strokesRef.current = persist ? getDraft(questionId) : [];
    imagesRef.current = persist ? getDraftImages(questionId) : [];
    textsRef.current = persist ? getDraftTexts(questionId) : [];
    setImages(imagesRef.current);
    setTexts(textsRef.current);
    compassRef.current = { phase: 'idle' };
    setCompass({ phase: 'idle' });
    shapeGestureRef.current = null;
    triangleRef.current = { phase: 'idle' };
    setTriangle({ phase: 'idle' });
    triDragRef.current = null;
    selectedStrokesRef.current = new Set();
    selectedImageIdsRef.current = new Set();
    selectedTextIdsRef.current = new Set();
    setSelectedImageIds(new Set());
    textElsRef.current.clear();
    textTapRef.current = null;
    closeEditing();
    selectGestureRef.current = null;
    internalClipboardRef.current = null;
    pendingCopyRef.current = null;
    pasteGenerationRef.current = 0;
    textPasteGenerationRef.current = 0;
    nudgeSessionRef.current = null;
    // 历史登记初始态：必须在任何 pushState 之前，否则第一笔会被当成初始态、撤销不到空板
    initHistory(questionId, {
      strokes: strokesRef.current,
      images: imagesRef.current,
      texts: textsRef.current,
    });
    if (scrollMode === 'scroll-y') {
      // 切题/重挂载时加载回来的旧草稿可能比初始虚拟纸面更长：按内容最低点先延长占位层
      let bottom = 0;
      for (const s of strokesRef.current) {
        for (const pt of s.points) bottom = Math.max(bottom, pt.y + s.size / 2);
      }
      for (const im of imagesRef.current) bottom = Math.max(bottom, imageBounds(im).y1);
      for (const t of textsRef.current) bottom = Math.max(bottom, t.y + DEFAULT_TEXT_HEIGHT);
      if (bottom > 0) ensurePaperExtent(bottom);
    }
    bumpHistory((v) => v + 1);
    redraw();
  }, [questionId, persist, redraw, closeEditing, scrollMode, ensurePaperExtent]);

  // 工具切换：同步 redraw 用的 toolRef 并重绘（圆规参考层随工具显隐；圆规状态本身保留——
  // 学生擦掉画歪的弧后切回继续画，符合「放下圆规再拿起」的心智）
  useEffect(() => {
    toolRef.current = tool;
    textTapRef.current = null; // 切工具后旧的双击计时不能跨工具命中
    redraw();
  }, [tool, redraw]);

  // 属性条（颜色/线宽/线型）变化：同步 dep-free 的 redraw 与手势读取的 ref，并重绘一次
  // （进行中的图形/圆规预览按新属性重画；已落笔的笔迹各自带属性，不受影响）
  useEffect(() => {
    styleRef.current = { color: inkColor, width: lineWidth, dashed: lineDashed };
    redraw();
  }, [inkColor, lineWidth, lineDashed, redraw]);

  // 橡皮大小只影响擦除命中与光标（不需要重绘），指针手势经 ref 读取
  useEffect(() => {
    eraserSizeRef.current = eraserSize;
  }, [eraserSize]);

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>, clampToView = true) => {
    const wrap = wrapRef.current;
    // scroll-y：canvas 随内容滚动、其 top 可能滞后于当前 scrollTop 一帧，坐标基准必须取固定视口 wrap
    const rect = (scrollMode === 'scroll-y' && wrap ? wrap : e.currentTarget).getBoundingClientRect();
    const scrollY = scrollMode === 'scroll-y' ? (wrap?.scrollTop ?? 0) : 0;
    let y = e.clientY - rect.top + scrollY;
    // scroll-y：作画不随边缘自动滚动，指针拖出视口底边时坐标夹在可视底边 ——
    // 画到底部就停住，想继续向下画必须手动滚动露出下面的白板（scrollTop 变大后底边随之下移）。
    // 「底边停画」只约束作画/移动类手势；旋转手势必须用未夹取的指针坐标，否则指针划到视口下方角度会卡住/跳变。
    if (clampToView && scrollMode === 'scroll-y' && wrap) {
      const viewH = wrap.clientHeight;
      const maxY = scrollY + viewH;
      if (viewH > 0 && y > maxY) y = maxY;
    }
    return {
      x: e.clientX - rect.left,
      y,
      pressure: e.pointerType === 'mouse' ? 0.5 : e.pressure || 0.5,
    };
  };

  const eraseAt = (x: number, y: number) => {
    // 命中半径 = 橡皮半径 + 笔迹半宽：与圆圈光标的可见范围一致，调小才真的能避让密集笔画
    const r = eraserSizeRef.current / 2;
    const strokesBefore = strokesRef.current.length;
    strokesRef.current = strokesRef.current.filter((s) => !hitStroke(s, x, y, r + s.size / 2));
    const strokesChanged = strokesRef.current.length !== strokesBefore;
    // 文本按可见包围盒整段擦除；下限沿用原来的 4px，小橡皮也能擦到字形边缘
    const textSlop = Math.max(4, r);
    const hitTextIds = new Set<string>();
    for (const t of textsRef.current) {
      const b = textBounds(t);
      if (x >= b.x - textSlop && x <= b.x + b.w + textSlop && y >= b.y - textSlop && y <= b.y + b.h + textSlop) {
        hitTextIds.add(t.id);
      }
    }
    if (hitTextIds.size) {
      updateTexts((prev) => prev.filter((t) => !hitTextIds.has(t.id)));
    }
    if (strokesChanged || hitTextIds.size) {
      eraserDirtyRef.current = true;
      // 被擦掉的笔画若在选区内，同步移出（防选中框残留）
      const sel = selectedStrokesRef.current;
      if (sel.size) {
        const alive = new Set(strokesRef.current.filter((s) => sel.has(s)));
        if (alive.size !== sel.size) {
          selectedStrokesRef.current = alive;
        }
      }
      if (persist && strokesChanged) setDraft(questionId, strokesRef.current);
      redraw();
    }
  };

  // 平移质心 = 活动指针 clientY 均值（client 坐标，与滚动/手指位移一致）
  const meanActiveY = () => {
    const ptrs = activePointersRef.current;
    let sum = 0;
    for (const p of ptrs.values()) sum += p.y;
    return ptrs.size === 0 ? 0 : sum / ptrs.size;
  };

  /** 新指针按下时若还有上一笔没抬手（它的 up 被系统吞了），先收掉，别和新一笔粘成一条。
   *  刚按下未成形的单点当误触丢弃；已经拖出的按正常收尾落盘+记一步。 */
  const settleInterruptedStroke = () => {
    if (!drawingRef.current) return;
    const strokes = strokesRef.current;
    const last = strokes[strokes.length - 1];
    if (last && last.points.length === 1) {
      strokesRef.current = strokes.slice(0, -1);
      if (persist) setDraft(questionId, strokesRef.current);
      drawingRef.current = false;
      redraw();
    } else {
      finishPenStroke();
    }
  };

  /** scroll-y：落笔前清掉「已经不在屏幕上」的指针记录。不清会被误数成两指齐下 →
   *  画布从此只滚不画、只有重开面板才好（手写笔场景手掌/侧键的 up 被系统吞掉时必现）。
   *  ① 掌贴拒绝：笔/鼠标按下时，touch 记录一律当手掌误触丢弃；笔未抬起时新 touch 也在四个指针入口直接忽略
   *     （真两指平移两根都是 touch，没有 activePen，不受影响）；
   *  ② 超时：太久没动、又没收到抬手的记录当已消失。 */
  const pruneStalePointers = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ptrs = activePointersRef.current;
    ptrs.delete(e.pointerId); // 同 ID 重按：先清自己的旧记录
    const now = Date.now();
    const palmReject = e.pointerType === 'pen' || e.pointerType === 'mouse';
    for (const [id, rec] of ptrs) {
      if ((palmReject && rec.type === 'touch') || now - rec.at > STALE_POINTER_MS) ptrs.delete(id);
    }
  };

  /** 采样指针正下方是否红色：先看 canvas 上的笔迹/图形预览，canvas 全透明处再看其下的贴图。
   *  供图形光标圆心点开关色（红底→亮黄点，其他→红点）。采样取指针周围约 2 CSS px，细线/抗锯齿也命中。 */
  const isRedUnderPointer = (clientX: number, clientY: number): boolean => {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const px = (clientX - rect.left) * scaleX;
    const py = (clientY - rect.top) * scaleY;
    const ctx = canvas.getContext('2d');
    if (ctx && typeof ctx.getImageData === 'function') {
      const rx = Math.max(1, Math.round(2 * scaleX));
      const ry = Math.max(1, Math.round(2 * scaleY));
      const x0 = Math.max(0, Math.floor(px - rx));
      const y0 = Math.max(0, Math.floor(py - ry));
      const w = Math.min(canvas.width - x0, rx * 2 + 1);
      const h = Math.min(canvas.height - y0, ry * 2 + 1);
      if (w > 0 && h > 0) {
        try {
          const data = ctx.getImageData(x0, y0, w, h).data;
          let coveredByInk = false;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 96) continue;
            if (isRedPixel(data[i], data[i + 1], data[i + 2], data[i + 3])) return true;
            if (data[i + 3] >= 128) coveredByInk = true;
          }
          // 上层有非红笔迹盖住 → 下层贴图被遮住，不再往下看
          if (coveredByInk) return false;
        } catch {
          // 读取失败（异常环境）按未命中继续看贴图
        }
      }
    }
    // 贴图在 canvas 之下：按草稿世界坐标逆旋转命中贴图，再采样原图像素
    const originEl = scrollMode === 'scroll-y' ? boardRef.current : wrapRef.current;
    if (!originEl) return false;
    const originRect = originEl.getBoundingClientRect();
    const wx = clientX - originRect.left;
    const wy = clientY - originRect.top;
    const imgs = imagesRef.current;
    for (let i = imgs.length - 1; i >= 0; i--) {
      const im = imgs[i];
      const dx = wx - (im.x + im.w / 2);
      const dy = wy - (im.y + im.h / 2);
      const cos = Math.cos(-(im.angle ?? 0));
      const sin = Math.sin(-(im.angle ?? 0));
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      if (Math.abs(lx) > im.w / 2 || Math.abs(ly) > im.h / 2) continue;
      let el: HTMLImageElement | null = null;
      for (const node of originEl.querySelectorAll<HTMLImageElement>('img[data-draft-image-id]')) {
        if (node.dataset.draftImageId === im.id) { el = node; break; }
      }
      if (!el || !el.complete || el.naturalWidth === 0 || el.naturalHeight === 0) return false;
      const sx = Math.floor(((lx + im.w / 2) / im.w) * el.naturalWidth);
      const sy = Math.floor(((ly + im.h / 2) / im.h) * el.naturalHeight);
      const rx = Math.max(1, Math.round((2 * el.naturalWidth) / im.w));
      const ry = Math.max(1, Math.round((2 * el.naturalHeight) / im.h));
      const sx0 = Math.max(0, sx - rx);
      const sy0 = Math.max(0, sy - ry);
      const sw = Math.min(el.naturalWidth - sx0, rx * 2 + 1);
      const sh = Math.min(el.naturalHeight - sy0, ry * 2 + 1);
      if (sw <= 0 || sh <= 0) return false;
      try {
        const tmp = document.createElement('canvas');
        tmp.width = sw;
        tmp.height = sh;
        const tctx = tmp.getContext('2d', { willReadFrequently: true });
        if (!tctx) return false;
        tctx.drawImage(el, sx0, sy0, sw, sh, 0, 0, sw, sh);
        const data = tctx.getImageData(0, 0, sw, sh).data;
        for (let j = 0; j < data.length; j += 4) {
          if (isRedPixel(data[j], data[j + 1], data[j + 2], data[j + 3])) return true;
        }
      } catch {
        // 跨域图片污染 canvas 等：读不了像素，按非红处理
      }
      return false;
    }
    return false;
  };

  /** 图形工具悬停/落笔时同步光标圆心点颜色（只在状态翻转时 setState，避免每帧重渲染） */
  const syncShapeCursor = (clientX: number, clientY: number) => {
    if (!SHAPE_CURSOR_TOOLS.has(tool)) return;
    const dotRed = !isRedUnderPointer(clientX, clientY);
    if (dotRed !== shapeDotRedRef.current) {
      shapeDotRedRef.current = dotRed;
      setShapeDotRed(dotRed);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const activePenId = activePenPointerIdRef.current;
    if (activePenId !== null && e.pointerId !== activePenId && e.pointerType === 'touch') return;
    syncShapeCursor(e.clientX, e.clientY);
    if (e.pointerType === 'pen') activePenPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 指针已失效时捕获会抛（NotFoundError）；不能让它中断落笔
    }
    // 上一次橡皮手势若丢了 pointerup（手写笔离开感应区/系统吞事件），擦除状态还只在内存里没进历史：
    // 必须先冲成一步，否则会和接下来这笔合成同一个快照，撤销一次连擦除前的旧内容一起复活。
    eraserActiveRef.current = false;
    flushEraserHistory();
    // 落笔前必须先收尾上一笔：手写笔离开感应区/系统吞掉 pointerup 时，上一笔已经画在画板上却没进历史，
    // 会和这一笔合成同一个快照 —— 撤销一次退掉两笔（两笔还可能在画板两端），看着像"撤销不按时间顺序"。
    // 这条不能只放在 scroll-y 分支里：fit 模式（答题弹窗/主线内嵌草稿）同样会丢 pointerup。
    settleInterruptedStroke();
    // scroll-y：每根落到画布的新指针都先记录（含第二根）；两指齐下进入平移，打断进行中的单指笔迹/圆规画弧
    if (scrollMode === 'scroll-y') {
      pruneStalePointers(e);
      const wasPanning = panRef.current;
      const prevCount = activePointersRef.current.size;
      activePointersRef.current.set(e.pointerId, { y: e.clientY, type: e.pointerType, at: Date.now() });
      if (!wasPanning && prevCount === 1 && activePointersRef.current.size === 2) {
        panRef.current = true;
        if (editingRef.current) closeEditing(); // 第一根手指可能刚打开文本输入框，第二根进入平移时收掉
        panLastYRef.current = meanActiveY();
        if (drawingRef.current) {
          // 取消进行中的单指笔画：只有刚按下未成形的单点笔迹才移除，已拖出的保留
          drawingRef.current = false;
          const strokes = strokesRef.current;
          const last = strokes[strokes.length - 1];
          if (last && last.points.length === 1) strokesRef.current = strokes.slice(0, -1);
          redraw();
        }
        if (compassRef.current.phase !== 'idle' && compassRef.current.phase !== 'ready') {
          cancelCompass(); // 平移打断画弧/调半径/放置：预览取消不提交，圆规保持 ready
        }
        if (selectGestureRef.current) {
          cancelSelect(); // 平移打断移动/框选：移动按当前位置落盘，框选丢弃
        }
        if (shapeGestureRef.current) {
          cancelShape(); // 平移打断画图形：预览取消不提交
        }
        if (triDragRef.current !== null) {
          triangleUp(); // 平移打断顶点拖拽：固定当前位置，状态保留
        }
        eraserActiveRef.current = false; // 平移接管橡皮拖拽：撤销不再被这个手势挡住（脏标记已在 pointerdown 开头冲成一步）
        return;
      }
      if (panRef.current) {
        // 只剩当前这一根（另一根的 up 丢了）却还在平移态：就地复位，继续正常落笔；
        // 真有两根及以上（第三指）才继续把这次按下当平移、不起笔
        if (activePointersRef.current.size < 2) panRef.current = false;
        else return;
      }
    }
    const p = pointFromEvent(e);
    ensurePaperExtent(p.y);
    lastPointerRef.current = { x: p.x, y: p.y };
    if (tool === 'text') {
      openNewText(p.x, p.y);
      return;
    }
    if (tool === 'eraser') {
      eraserActiveRef.current = true; // 拖拽开始：eraseAt 在 move 里持续擦，手势期间不响应撤销
      eraserDirtyRef.current = false; // 新手势：之前的脏标记已在抬手/取消时冲掉
      eraseAt(p.x, p.y);
      return;
    }
    if (tool === 'compass') {
      compassDown(p.x, p.y);
      return;
    }
    if (tool === 'select') {
      selectDown(p.x, p.y, e.shiftKey);
      return;
    }
    if (tool === 'line' || tool === 'rect' || tool === 'ellipse') {
      shapeDown(tool, p.x, p.y);
      return;
    }
    if (tool === 'triangle') {
      triangleDown(p.x, p.y, e.shiftKey);
      return;
    }
    if (tool === 'dot') {
      // 点：按下即落一个点（单点笔迹，size = 直径，渲染半径 size/2）。
      // 直径固定 DOT_SIZE（线宽滑杆只调线，不调「点」的大小）；颜色/线型照属性条走。
      // 复用 drawingRef → 两指平移会撤销这个还没抬手落定的点（与手写笔点按同策略）。
      drawingRef.current = true;
      strokesRef.current = [...strokesRef.current, makeStroke([p], styleRef.current, { size: DOT_SIZE })];
      if (persist) setDraft(questionId, strokesRef.current);
      redraw();
      return;
    }
    drawingRef.current = true;
    // 追加必须换新数组（写时复制）：原地 push 会连历史快照里的同一个数组一起改，撤销就「没反应」了
    strokesRef.current = [...strokesRef.current, makeStroke([p], styleRef.current)];
    redraw(); // 落笔即渲染：单点（点按）立即成点、连续笔画无"起笔延迟"
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activePenId = activePenPointerIdRef.current;
    if (activePenId !== null && e.pointerId !== activePenId && e.pointerType === 'touch') return;
    if (panRef.current) {
      activePointersRef.current.set(e.pointerId, { y: e.clientY, type: e.pointerType, at: Date.now() });
      const meanY = meanActiveY();
      const delta = meanY - panLastYRef.current;
      panLastYRef.current = meanY;
      // 内容跟随手指：wrap.scrollTop 实时读（边界由浏览器自动夹紧）；固定视口 canvas 需同步重绘
      const wrap = wrapRef.current;
      if (wrap) {
        wrap.scrollTop -= delta;
        ensurePaperExtent();
        redraw();
      }
      return;
    }
    const p = pointFromEvent(e, selectGestureRef.current?.kind !== 'rotate');
    ensurePaperExtent(p.y);
    syncShapeCursor(e.clientX, e.clientY);
    lastPointerRef.current = { x: p.x, y: p.y };
    if (tool === 'eraser') {
      if (e.buttons === 0) return; // 未按下不擦
      eraseAt(p.x, p.y);
      return;
    }
    if (tool === 'compass') {
      compassMove(p.x, p.y); // 非手势态（idle/ready）内部自动 no-op，悬停不触发重绘
      return;
    }
    if (tool === 'select') {
      selectMove(p.x, p.y, e.shiftKey); // 非手势态内部 no-op
      return;
    }
    if (tool === 'line' || tool === 'rect' || tool === 'ellipse') {
      shapeMove(p.x, p.y, e.shiftKey);
      return;
    }
    if (tool === 'triangle') {
      triangleMove(p.x, p.y, e.shiftKey);
      return;
    }
    if (tool === 'dot') return; // 点工具：落点已定，拖动不追加新点、也不连成线
    if (!drawingRef.current) return;
    const stroke = strokesRef.current[strokesRef.current.length - 1];
    // 残留态兜底：一笔还没抬手时被「清空/撤销」清掉了笔迹数组，别再往 undefined 上 push（否则每次 move 抛错、笔画不再跟手）
    if (!stroke) { drawingRef.current = false; return; }
    stroke.points.push(p);
    redraw();
  };

  const endPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (scrollMode !== 'scroll-y') return;
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) panRef.current = false;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activePenId = activePenPointerIdRef.current;
    if (activePenId !== null && e.pointerId !== activePenId && e.pointerType === 'touch') return;
    endPointer(e);
    const p = pointFromEvent(e);
    // 收尾按「起手时的手势」而不是「当前工具」：手势进行中被切走工具（触屏第二指/手掌点到工具条）时，
    // 旧写法只跑当前工具的分支，起手那个手势的 ref 永远留着 —— gestureBusy() 恒为 true，
    // 撤销/重做从此静默失效，移动过的坐标也只改了内存没落盘。各收尾函数对「无该手势」都是幂等的。
    finishPenStroke();
    // 不能只在 eraserActiveRef 为真时才冲：两指平移等路径会提前清掉 active，但本次擦除还没进历史，
    // 必须按脏标记收尾（对无橡皮手势幂等）。
    eraserActiveRef.current = false;
    flushEraserHistory();
    const c = compassRef.current;
    if (c.phase === 'placing' || c.phase === 'resizing' || c.phase === 'drawing') compassUp(p.x, p.y);
    if (selectGestureRef.current) selectUp(p.x, p.y);
    if (shapeGestureRef.current) shapeUp();
    if (triDragRef.current !== null) triangleUp();
    if (activePenId !== null && e.pointerId === activePenId) activePenPointerIdRef.current = null;
  };

  // 系统打断（来电/手势接管）或捕获丢失：指针从表中移除；手写笔迹已追加进数组，按落笔收尾记一步，
  // 否则它会成为「历史外的孤儿笔画」，与下一笔合成一步让撤销一次退掉多笔。图形同样按当前预览落定，
  // 手写笔在抬手瞬间被系统 cancel / 丢捕获时不能静默丢掉已经拖出的直线或矩形。
  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activePenId = activePenPointerIdRef.current;
    if (activePenId !== null && e.pointerId !== activePenId && e.pointerType === 'touch') return;
    endPointer(e);
    finishPenStroke();
    eraserActiveRef.current = false; // 系统打断橡皮拖拽：手势结束，撤销恢复可用
    flushEraserHistory(); // 对无橡皮手势幂等
    cancelCompass();
    cancelSelect(true); // 手写笔抬手前被系统 cancel：已拖出的框选按当前框落定
    shapeUp(); // 已拖出的直线/矩形按当前预览落定；手写笔在抬手瞬间被系统 cancel 时不能静默丢掉整个图形
    if (triDragRef.current !== null) triangleUp(); // 顶点拖拽固定当前位置（不丢已放的三角形）
    if (activePenId !== null && e.pointerId === activePenId) activePenPointerIdRef.current = null;
  };
  const handleLostPointerCapture = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activePenId = activePenPointerIdRef.current;
    if (activePenId !== null && e.pointerId !== activePenId && e.pointerType === 'touch') return;
    endPointer(e);
    // 捕获真的丢了（元素被移除/被别的元素抢走）时 pointerup 可能永远不来：
    // 与 pointercancel 同口径，按落笔收尾记一步（笔画已进数组，不记就会并入下一笔）
    finishPenStroke();
    eraserActiveRef.current = false; // 捕获丢失等同抬手：橡皮手势结束
    flushEraserHistory(); // 对无橡皮手势幂等
    cancelCompass(); // 正常抬手后此事件仍会触发，各 cancel 对无手势态幂等
    cancelSelect(true); // 同 pointercancel：捕获丢失时已拖出的框选按当前框落定
    shapeUp(); // 同 pointercancel：捕获丢失时提交已拖出的图形，未成形的点按仍由 shapeUp 清掉
    if (triDragRef.current !== null) triangleUp();
    if (activePenId !== null && e.pointerId === activePenId) activePenPointerIdRef.current = null;
  };

  const handleClear = () => {
    strokesRef.current = [];
    imagesRef.current = [];
    textsRef.current = [];
    setImages([]);
    setTexts([]);
    textElsRef.current.clear();
    textTapRef.current = null;
    closeEditing();
    if (persist) {
      setDraft(questionId, []);
      setDraftImages(questionId, []);
      setDraftTexts(questionId, []);
    }
    // 清空可能发生在另一个输入源还按着画布时（触屏第二指）：顺手结束进行中的笔/橡皮手势
    drawingRef.current = false;
    eraserActiveRef.current = false;
    eraserDirtyRef.current = false;
    updateCompass({ phase: 'idle' }); // 圆规一并重置（含重绘）
    shapeGestureRef.current = null;
    resetTriangle();
    selectGestureRef.current = null;
    nudgeSessionRef.current = null;
    setSelection(new Set(), new Set(), new Set());
    pushHistory();
  };

  // 选中工具：Delete/Backspace 删除选中元素；方向键 1px 微移（按住连发只替换当前步快照，撤销一次回到微移前）
  useEffect(() => {
    if (tool !== 'select') return;
    const onKey = (e: KeyboardEvent) => {
      const arrow = ARROW_NUDGE[e.key];
      if (arrow) {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (isEditableTarget(e.target)) return;
        const el = e.target as HTMLElement | null;
        if (el?.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range') return; // 滑杆方向键原生调值
        const selS = selectedStrokesRef.current;
        const selI = selectedImageIdsRef.current;
        const selT = selectedTextIdsRef.current;
        if (selS.size === 0 && selI.size === 0 && selT.size === 0) return;
        if (gestureBusy()) return;
        e.preventDefault();
        if (!applyNudge(arrow[0], arrow[1])) return;
        const session = nudgeSessionRef.current;
        if (e.repeat && session && session.key === e.key && session.questionId === questionId && session.recorded) {
          amendState(questionId, {
            strokes: strokesRef.current,
            images: imagesRef.current,
            texts: textsRef.current,
          });
        } else {
          pushHistory();
          nudgeSessionRef.current = { key: e.key, questionId, recorded: true };
        }
        return;
      }
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (isEditableTarget(e.target)) return;
      const selS = selectedStrokesRef.current;
      const selI = selectedImageIdsRef.current;
      const selT = selectedTextIdsRef.current;
      if (selS.size === 0 && selI.size === 0 && selT.size === 0) return;
      e.preventDefault();
      nudgeSessionRef.current = null;
      if (selS.size) {
        strokesRef.current = strokesRef.current.filter((s) => !selS.has(s));
        if (persist) setDraft(questionId, strokesRef.current);
      }
      if (selI.size) updateImages((prev) => prev.filter((im) => !selI.has(im.id)));
      if (selT.size) updateTexts((prev) => prev.filter((t) => !selT.has(t.id)));
      pushHistory();
      setSelection(new Set(), new Set(), new Set());
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tool, persist, questionId, updateImages, updateTexts, setSelection, pushHistory, applyNudge, gestureBusy]);

  // 工具快捷键：B 手写笔 / A 选中 / X 直线 / T 文本 / C 椭圆 / E 橡皮 / S 三角形 / R 矩形 / D 点。
  // 属性快捷键：V 实线/虚线切换 / 1 黑 / 2 红 / 3 绿 / 4 蓝 / W 增量、Q 减量（笔线宽 0.5、橡皮 5）。
  // 输入框内不抢按键；带 Ctrl/Cmd/Alt 的组合键不吃（如 Ctrl/Cmd+R 重做、Ctrl+V 粘贴）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      const next = TOOL_SHORTCUTS[key];
      if (next) {
        e.preventDefault();
        setTool(next);
        return;
      }
      if (key === 'v') {
        if (e.repeat) return;              // 长按不反复切换
        e.preventDefault();
        setLineDashed((prev) => !prev);
        return;
      }
      if (key in INK_COLOR_SHORTCUTS) {
        e.preventDefault();
        setInkColor(INK_COLOR_SHORTCUTS[key]);
        return;
      }
      if (key === 'w' || key === 'q') {
        e.preventDefault();
        const dir = key === 'w' ? 1 : -1;
        if (toolRef.current === 'eraser') {
          setEraserSize((prev) =>
            Math.min(ERASER_SIZE_MAX, Math.max(ERASER_SIZE_MIN, prev + dir * 5)));
        } else {
          setLineWidth((prev) =>
            Math.min(LINE_WIDTH_MAX, Math.max(LINE_WIDTH_MIN, prev + dir * LINE_WIDTH_STEP)));
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // 撤销/重做全局快捷键：Ctrl/Cmd+Z、Ctrl/Cmd+Shift+Z、Ctrl+Y、Ctrl/Cmd+R。
  // Ctrl/Cmd+R 按用户指定重做：Electron 主进程同时拦截默认菜单刷新并转发为页面 keydown。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;       // 在输入框里要撤销文字
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); return; }
      if ((key === 'z' && e.shiftKey) || key === 'y' || (key === 'r' && !e.shiftKey)) {
        e.preventDefault();
        doRedo();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [doUndo, doRedo]);

  // 三角形工具：Enter 确认提交 / Escape 重置（焦点在输入框或按钮等可交互元素上时放行，不抢按键）
  useEffect(() => {
    if (tool !== 'triangle') return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, button, a, [contenteditable]')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmTriangle();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        resetTriangle();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tool, confirmTriangle, resetTriangle]);

  // 圆规控制条操作：整圆（以当前圆心半径一键画整圆，带圆心标记）/ 重置（回未放置）
  const drawFullCircle = () => {
    const c = compassRef.current;
    if (c.phase !== 'ready') return;
    commitShapeStroke(sampleCircle(c), { x: c.cx, y: c.cy, pressure: 0.5 });
  };
  const resetCompass = () => updateCompass({ phase: 'idle' });

  // 画布元素：两种模式共用一份 JSX（refs/handlers/样式相同），差异只在套的外层容器。
  // scroll-y 下画布随世界坐标 top 原生滚动（高度在 resize 里设为视口高），按 scrollTop 平移绘制世界坐标；
  // 纸面只是一层可滚动的虚拟占位，书写的笔尖下不发生 canvas 重设/布局跳动。
  const canvasEl = (
    <canvas
      ref={canvasRef}
      className={scrollMode === 'scroll-y' ? 'absolute top-0 left-0 block w-full' : 'absolute inset-0 w-full h-full'}
      // 所有工具 canvas 都接管指针（贴图本体穿透，选中/拖动/缩放控制点由各自层接事件）；
      // scroll-y 两指平移走 canvas 指针逻辑（touch-action:none 拦截原生手势）
      style={{ touchAction: 'none', pointerEvents: 'auto', cursor: cursorForTool(tool, eraserSize, shapeDotRed) }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onPointerLeave={handlePointerUp}
    />
  );

  const toolBtn = (t: Tool, label: string, icon: React.ReactNode) => (
    <button
      onClick={() => setTool(t)}
      title={label}
      aria-label={label}
      aria-pressed={tool === t}
      className={`w-[38px] h-[38px] rounded-xl border flex items-center justify-center transition-colors ${
        tool === t
          ? 'border-[var(--brand-500)] bg-[var(--brand-100)] text-[var(--brand-500)]'
          : 'border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)]'
      }`}
    >
      {icon}
    </button>
  );

  /** 属性条小按钮（颜色 / 线型共用）：选中态品牌色描边 + 淡底，未选中低调。
   *  尺寸比工具条 38px 略小（属性是次要控件），但仍是能稳稳点中的热区 */
  const attrBtnClass = (active: boolean) =>
    `w-8 h-8 rounded-lg border flex items-center justify-center transition-colors ${
      active
        ? 'border-[var(--brand-500)] bg-[var(--brand-100)] text-[var(--brand-500)]'
        : 'border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)]'
    }`;

  return (
    <div
      className="h-full flex flex-col"
      onPointerDownCapture={() => clearExternalTextSelection(wrapRef.current)}
      onDragOver={(e) => { e.preventDefault(); }}
      onDrop={(e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
        void insertImages(files);
      }}
    >
      {/* 工具条（flex-wrap：40% 窄抽屉下按钮多时折行，不溢出） */}
      <div className="shrink-0 flex flex-wrap items-center gap-2 px-3 py-2 border-b border-[var(--bg-subtle)]">
        {toolBtn('pen', '手写笔（B）', <PenIcon />)}
        {toolBtn('text', '文本（T）（点画布输入 Markdown/LaTeX/HTML/SVG）', <TextIcon />)}
        {toolBtn('compass', '圆规', <CompassIcon />)}
        {toolBtn('dot', '点（D）（点按放置一个点）', <DotIcon />)}
        {toolBtn('line', '直线（X）（按住 Shift 吸附 45° 方向）', <LineIcon />)}
        {toolBtn('rect', '矩形（R）（按住 Shift 画正方形）', <RectIcon />)}
        {toolBtn('ellipse', '椭圆（C）（按住 Shift 画正圆）', <EllipseIcon />)}
        {toolBtn('triangle', '三角形（S）（三点成形，顶点可拖拽调整；Shift 等边）', <TriangleIcon />)}
        {toolBtn('eraser', '橡皮（E）', <EraserIcon />)}
        {toolBtn('select', '选中（A）（点选/框选，拖动移动，上方手柄旋转，Delete 删除，方向键微移）', <SelectIcon />)}
        <div className="flex-1" />
        <button
          onClick={doUndo}
          disabled={!canUndo(questionId)}
          title="撤销（Ctrl+Z）"
          aria-label="撤销（Ctrl+Z）"
          className="w-[38px] h-[38px] rounded-xl border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[var(--learn-card-bg)]"
        >
          <UndoIcon />
        </button>
        <button
          onClick={doRedo}
          disabled={!canRedo(questionId)}
          title="重做（Ctrl+R / Ctrl+Shift+Z）"
          aria-label="重做（Ctrl+R / Ctrl+Shift+Z）"
          className="w-[38px] h-[38px] rounded-xl border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[var(--learn-card-bg)]"
        >
          <RedoIcon />
        </button>
        <button
          onClick={handleClear}
          title="清空草稿"
          aria-label="清空草稿"
          className="w-[38px] h-[38px] rounded-xl border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)] transition-colors"
        >
          <TrashIcon />
        </button>
      </div>
      {/* 属性条：墨色（黑/红/绿/蓝）+ 线型（实线/虚线）+ 线宽滑杆。
          只作用于之后新画的笔迹，已画的不改；选中橡皮时滑杆改调橡皮大小（标签/读数跟着换）。
          flex-wrap：25% 窄宽度下折行，不把画布挤出去。 */}
      <div className="shrink-0 flex flex-wrap items-center gap-x-2.5 gap-y-2 px-3 py-1.5 border-b border-[var(--bg-subtle)]">
        <div className="flex items-center gap-1" role="group" aria-label="笔迹颜色">
          {INK_COLORS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setInkColor(c.value)}
              title={c.label}
              aria-label={c.label}
              aria-pressed={inkColor === c.value}
              className={attrBtnClass(inkColor === c.value)}
            >
              <span
                className="w-3.5 h-3.5 rounded-[2px]"
                style={{ backgroundColor: c.swatch, boxShadow: 'inset 0 0 0 1px rgba(127,127,127,0.45)' }}
              />
            </button>
          ))}
        </div>
        <span className="w-px h-4 bg-[var(--bg-subtle)]" aria-hidden="true" />
        <div className="flex items-center gap-1" role="group" aria-label="线型">
          <button
            type="button"
            onClick={() => setLineDashed(false)}
            title="实线"
            aria-label="实线"
            aria-pressed={!lineDashed}
            className={attrBtnClass(!lineDashed)}
          >
            <SolidLineIcon />
          </button>
          <button
            type="button"
            onClick={() => setLineDashed(true)}
            title="虚线"
            aria-label="虚线"
            aria-pressed={lineDashed}
            className={attrBtnClass(lineDashed)}
          >
            <DashedLineIcon />
          </button>
        </div>
        <span className="w-px h-4 bg-[var(--bg-subtle)]" aria-hidden="true" />
        <label className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)]">
          <span className="shrink-0">{tool === 'eraser' ? '橡皮' : '线宽'}</span>
          <input
            type="range"
            min={tool === 'eraser' ? ERASER_SIZE_MIN : LINE_WIDTH_MIN}
            max={tool === 'eraser' ? ERASER_SIZE_MAX : LINE_WIDTH_MAX}
            step={tool === 'eraser' ? ERASER_SIZE_STEP : LINE_WIDTH_STEP}
            value={tool === 'eraser' ? eraserSize : lineWidth}
            onChange={(e) => (tool === 'eraser' ? setEraserSize(Number(e.target.value)) : setLineWidth(Number(e.target.value)))}
            aria-label={tool === 'eraser' ? '橡皮大小' : '线宽'}
            className="w-20 accent-[var(--brand-500)]"
          />
          <span className="w-6 shrink-0 text-right tabular-nums">{tool === 'eraser' ? eraserSize : lineWidth}</span>
        </label>
      </div>
      {/* 画布区：相对定位容器——圆规/三角形的状态提示与操作以浮条压在其顶部。
          浮条不占布局高度，所以切工具、切换状态时画布尺寸不变，草稿区不会跳动。 */}
      <div
        className="flex-1 min-h-0 relative"
        style={dropHover ? { boxShadow: 'inset 0 0 0 2px var(--brand-500)' } : undefined}
      >
        {/* 圆规浮条：状态提示 + 半径读数 + 整圆/重置 */}
        {tool === 'compass' && (
          <div
            className="absolute top-2 left-2 right-2 z-20 flex items-center gap-2 rounded-lg border border-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-tertiary)]"
            style={{ backgroundColor: 'var(--learn-card-bg)', boxShadow: 'var(--shadow-card)' }}
          >
            <span className="flex-1 min-w-0 truncate">
              {compass.phase === 'idle' ? '点按放置圆规，按住拖动调整半径' : '拖动画弧，点按移动圆心，拖动手柄调半径'}
            </span>
            {compass.phase !== 'idle' && (
              <>
                <span className="shrink-0 tabular-nums">半径 {Math.round(compass.r)}</span>
                <button
                  type="button"
                  onClick={drawFullCircle}
                  title="以当前圆心和半径画整圆"
                  className="shrink-0 h-[28px] px-2.5 rounded-lg border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] hover:bg-[var(--bg-subtle)] transition-colors"
                >
                  整圆
                </button>
                <button
                  type="button"
                  onClick={resetCompass}
                  title="重新放置圆规"
                  className="shrink-0 h-[28px] px-2.5 rounded-lg border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] hover:bg-[var(--bg-subtle)] transition-colors"
                >
                  重置
                </button>
              </>
            )}
          </div>
        )}
        {/* 三角形浮条：状态提示 + 确认/重置（三点齐后才可确认） */}
        {tool === 'triangle' && (
          <div
            className="absolute top-2 left-2 right-2 z-20 flex items-center gap-2 rounded-lg border border-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-tertiary)]"
            style={{ backgroundColor: 'var(--learn-card-bg)', boxShadow: 'var(--shadow-card)' }}
          >
            <span className="flex-1 min-w-0 truncate">
              {triangle.phase === 'idle' && '依次点按放置三个顶点（按住拖动可微调落点）'}
              {triangle.phase === 'placing' && `已放 ${triangle.verts.length}/3 个顶点，继续点按（第三点按住 Shift = 等边）`}
              {triangle.phase === 'adjust' && '拖动顶点调整形状（Shift = 等边），Enter 或「确认」提交'}
            </span>
            {triangle.phase === 'adjust' && (
              <button
                type="button"
                onClick={confirmTriangle}
                title="提交当前三角形"
                className="shrink-0 h-[28px] px-2.5 rounded-lg border border-[var(--brand-500)] bg-[var(--brand-100)] text-[var(--brand-500)] hover:opacity-80 transition-colors"
              >
                确认
              </button>
            )}
            {triangle.phase !== 'idle' && (
              <button
                type="button"
                onClick={resetTriangle}
                title="重新放置顶点"
                className="shrink-0 h-[28px] px-2.5 rounded-lg border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] hover:bg-[var(--bg-subtle)] transition-colors"
              >
                重置
              </button>
            )}
          </div>
        )}
        {/* 手写画布：fit 直接贴容器；scroll-y 为世界坐标 top 随纸面原生滚动的视口高 canvas + 可滚动虚拟纸面占位层 */}
        {scrollMode === 'scroll-y' ? (
          <div ref={wrapRef} className="absolute inset-0 overflow-y-auto overflow-x-hidden">
            <div ref={boardRef} className="relative" style={{ width: '100%' }}>
              <DraftImageLayer key={questionId} images={images} onImagesChange={updateImages} selectedIds={selectedImageIds} handlesEnabled={tool === 'select'} onCommit={pushHistory} onGestureChange={(active) => { imageResizeRef.current = active; }} onCornerPick={pickImageCorner} />
              <DraftTextLayer texts={texts} hiddenId={editing?.id ?? null} onEl={registerTextEl} />
              {canvasEl}
              {editing && (
                <DraftTextEditor
                  key={editing.id ?? 'new'}
                  initial={editing.source}
                  x={editing.x}
                  y={editing.y}
                  width={editing.width}
                  onCommit={commitEditing}
                  onCancel={closeEditing}
                />
              )}
            </div>
          </div>
        ) : (
          <div ref={wrapRef} className="absolute inset-0">
            <DraftImageLayer key={questionId} images={images} onImagesChange={updateImages} selectedIds={selectedImageIds} handlesEnabled={tool === 'select'} onCommit={pushHistory} onGestureChange={(active) => { imageResizeRef.current = active; }} onCornerPick={pickImageCorner} />
            <DraftTextLayer texts={texts} hiddenId={editing?.id ?? null} onEl={registerTextEl} />
            {canvasEl}
            {editing && (
              <DraftTextEditor
                key={editing.id ?? 'new'}
                initial={editing.source}
                x={editing.x}
                y={editing.y}
                width={editing.width}
                onCommit={commitEditing}
                onCancel={closeEditing}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
