/** 草稿渲染的纯函数层：白板实时重绘与「导出快照给判题」共用同一套笔迹绘制，
 *  避免两处渲染口径漂移（学生看到的草稿与判题看到的图必须是同一张）。 */

import type { Stroke, DraftImage } from './draft-store';

/** 圆心标记点半径（CSS px）：与圆规参考层的圆心锚点同尺寸，保持「画的圆心」和「预览的圆心」观感一致 */
const CENTER_DOT_R = 3;

/** 中心/中点标记点颜色：浅灰（对齐 --text-tertiary），刻意区别于墨色，
 *  避免黑点在画布上过于抢眼，但仍能辨认出中点位置。快照为脱离 DOM 的画板，取不到主题 token，故用定值。 */
const CENTER_DOT_COLOR = '#9C8D80';

/** 快照墨色。白板重绘由调用方按主题设色；快照固定白底，故必须显式设回墨色 ——
 *  否则 fillStyle 仍是铺底用的 '#fff'，单点笔迹与圆心点会被「白底画白点」吞掉（stroke 不受影响）。 */
const INK = '#000';

/** 虚线节拍（CSS px）：随线宽放大，细线也看得出断续；[实, 虚] 交替 */
function dashPattern(size: number): number[] {
  const unit = Math.max(2, size);
  return [unit * 3, unit * 2];
}

/**
 * 单条笔画平滑渲染（取代 perfect-freehand 填充轮廓画法）：
 * - 统一细线宽 + 圆头圆角（lineCap/lineJoin round），细且均匀；
 * - 用「顶点为控制点、相邻顶点中点为起止」的二次贝塞尔段串成连续曲线（C1 连续），
 *   曲线天然穿过相邻点中点 = 渲染期低通（抑制手抖高频抖动）；
 * - 输入侧不做 EWMA 前向平滑（之前 streamline 让笔尖滞后），最新采样点直接落笔 →
 *   渲染零跟手延迟。stroke.size 通常为 INK_WIDTH（「点」工具为 DOT_SIZE，单点笔迹取它当直径）。
 * - stroke.center 存在时（正圆圆心 / 线段中点）在轮廓之上补一个实心标记点。
 */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  const pts = stroke.points;
  if (pts.length === 0) return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = stroke.size;
  // 固定墨色只在笔迹自己有时覆盖（缺省跟随调用方设的主题墨色）；虚线节拍随线宽缩放
  if (stroke.color) {
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
  }
  ctx.setLineDash(stroke.dash ? dashPattern(stroke.size) : []);
  if (pts.length === 1) {
    // 单点（点一下）：画实心圆点
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, stroke.size / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
  ctx.stroke();
  if (stroke.center) {
    // 中心/中点标记：浅灰实心点（与笔迹色解耦，避免黑点抢眼）；画完还原 fillStyle 不外溢
    const prevFill = ctx.fillStyle;
    ctx.fillStyle = CENTER_DOT_COLOR;
    ctx.beginPath();
    ctx.arc(stroke.center.x, stroke.center.y, CENTER_DOT_R, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = prevFill;
  }
}

export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[]): void {
  // 逐条取色：彩色笔迹会把 ctx 的描边/填充色改掉，下一条「跟随主题」的笔迹必须换回来，
  // 否则「先画一笔红色、再画一笔黑色」的黑色会跟着变红。
  const baseStroke = ctx.strokeStyle;
  const baseFill = ctx.fillStyle;
  for (const s of strokes) {
    ctx.strokeStyle = s.color ?? baseStroke;
    ctx.fillStyle = s.color ?? baseFill;
    drawStroke(ctx, s);
  }
  ctx.strokeStyle = baseStroke;
  ctx.fillStyle = baseFill;
  // 虚线同样不外溢：上层图形/圆规预览自己会按需设 dash
  ctx.setLineDash([]);
}

/** 快照文本块：text 由白板从已渲染 DOM 的 innerText 取出（失败时退回源码去标签） */
export interface SnapshotText {
  x: number;
  y: number;
  w: number;
  text: string;
}

const TEXT_FONT = '14px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const TEXT_LINE_HEIGHT = 22;

/** 按宽度逐字符换行：中文/公式源码没有空格，按字符切最稳；英文单词可能被切开，判题可读即可 */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return [];
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const next = current + ch;
    if (current && ctx.measureText(next).width > maxWidth) {
      lines.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** 文本纯文本近似：黑字、按块宽换行、保留 \n；超出画板高度的行自然裁掉 */
function drawSnapshotTexts(
  ctx: CanvasRenderingContext2D,
  texts: SnapshotText[],
  boardHeight: number,
): void {
  ctx.save();
  ctx.fillStyle = INK;
  ctx.font = TEXT_FONT;
  ctx.textBaseline = 'top';
  for (const block of texts) {
    if (!block.text.trim()) continue;
    let y = block.y;
    for (const raw of block.text.split('\n')) {
      for (const line of wrapText(ctx, raw, Math.max(20, block.w))) {
        if (y > boardHeight) break;
        ctx.fillText(line, block.x, y);
        y += TEXT_LINE_HEIGHT;
      }
      if (y > boardHeight) break;
    }
  }
  ctx.restore();
}

/** 把图片解码成可 drawImage 的 Image 元素；失败（坏图/跨域拿不到）解析为 null，由调用方跳过 */
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => resolve(null);
    i.src = src;
  });
}

/**
 * 导出草稿快照（判题用图）：白底 JPEG。
 * - 笔迹与贴图都为空 → null（没有可看的草稿，调用方据此决定不附图）；
 * - 长边超过 maxEdge（默认 1600）等比缩小，避免大画板导出几 MB 的图；
 * - 先铺白底再画：夜间主题下笔迹可能是浅色，透明底会让浅色笔迹在白纸/深底上看不见。
 */
export async function renderDraftSnapshot(opts: {
  strokes: Stroke[]; images: DraftImage[]; texts?: SnapshotText[]; width: number; height: number;
  maxEdge?: number; quality?: number;
}): Promise<string | null> {
  const texts = opts.texts ?? [];
  if (opts.strokes.length === 0 && opts.images.length === 0 && texts.length === 0) return null;
  const width = opts.width;
  const height = opts.height;
  // 尺寸为 0（画板还没布局出来）时不产出 1×1 白图，直接视作无可导出内容
  if (width <= 0 || height <= 0) return null;
  const maxEdge = opts.maxEdge ?? 1600;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.scale(scale, scale);
  for (const img of opts.images) {
    const el = await loadImage(img.src);
    if (!el) continue;
    const angle = img.angle ?? 0;
    if (angle) {
      // 与页面 DOM 的 transform: rotate(angle) 同口径：绕贴图中心旋转
      ctx.save();
      ctx.translate(img.x + img.w / 2, img.y + img.h / 2);
      ctx.rotate(angle);
      ctx.drawImage(el, -img.w / 2, -img.h / 2, img.w, img.h);
      ctx.restore();
    } else {
      ctx.drawImage(el, img.x, img.y, img.w, img.h);
    }
  }
  // 与页面图层顺序一致：贴图 → 文本 → 笔迹
  drawSnapshotTexts(ctx, texts, height);
  drawStrokes(ctx, opts.strokes);
  try {
    return canvas.toDataURL('image/jpeg', opts.quality ?? 0.85);
  } catch {
    // 贴图跨域且没带 CORS 头会把画布标脏，toDataURL 抛 SecurityError —— 视作导不出
    return null;
  }
}
