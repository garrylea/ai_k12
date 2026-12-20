/** 题干 SVG → 草稿贴图的位图化（拖动起手时栅格化成 PNG data URL）。
 *
 *  草稿贴图后续要缩放/旋转/涂鸦/判题快照，草稿里统一只放位图：SVG 直接作为 `<img>`
 *  进草稿会引入 Safari 渲染差异、自然尺寸缺失、页面 CSS/字体依赖与 canvas 快照污染。
 *  起拖时把内嵌 `<svg>` 或 `<img src="...svg">` 画到离屏 canvas 导出 PNG，
 *  之后 draft-image-drag / draft-store 的既有链路一行都不用改。 */

/** 位图最大边上限（px）：与 draft-image-utils.MAX_EDGE 同口径 */
const MAX_EDGE = 1600;
/** 栅格化倍率：2x 保证草稿里放大仍清晰；超 MAX_EDGE 时等比缩回 */
const RASTER_SCALE = 2;

/** `<img src>` 是否 SVG 图片（内嵌 `<svg>` 由调用方识别） */
export function isSvgSrc(src: string): boolean {
  return /^\s*data:image\/svg\+xml/i.test(src) || /\.svg(?:[?#].*)?$/i.test(src);
}

function parseLength(v: string | null): number | null {
  if (!v) return null;
  // 百分比/em 等非绝对尺寸不算固有尺寸，退回 viewBox / 渲染框
  const m = /^\s*([0-9]*\.?[0-9]+)(?:px)?\s*$/.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 && Number.isFinite(n) ? n : null;
}

function parseViewBox(v: string | null): { width: number; height: number } | null {
  if (!v) return null;
  const nums = v.trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return null;
  const [, , width, height] = nums;
  return width > 0 && height > 0 ? { width, height } : null;
}

/** 内嵌 `<svg>` 的固有尺寸（px）：width/height 属性 → viewBox → 渲染框 → SVG 默认 300×150。
 *  缺一边时按 viewBox 纵横比补。 */
function intrinsicSize(svg: SVGSVGElement): { width: number; height: number } {
  let width = parseLength(svg.getAttribute('width'));
  let height = parseLength(svg.getAttribute('height'));
  const vb = parseViewBox(svg.getAttribute('viewBox'));
  if (vb) {
    if (width === null && height === null) {
      width = vb.width;
      height = vb.height;
    } else if (width === null) {
      width = (height! * vb.width) / vb.height;
    } else if (height === null) {
      height = (width * vb.height) / vb.width;
    }
  }
  if (width === null || height === null) {
    const rect = svg.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) {
      width = rect.width;
      height = rect.height;
    }
  }
  return {
    width: width ?? 300,
    height: height ?? 150,
  };
}

/** 内嵌 `<svg>` → SVG data URL。副本补 xmlns 与显式宽高：
 *  独立图片没有页面 CSS/容器尺寸可依，缺宽高时 `<img>` 拿不到自然尺寸。 */
export function svgToDataUrl(svg: SVGSVGElement): { dataUrl: string; width: number; height: number } | null {
  try {
    const { width, height } = intrinsicSize(svg);
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    let xml = new XMLSerializer().serializeToString(clone);
    // SVG 命名空间元素 XMLSerializer 会自动带 xmlns；非命名空间元素手动补一次（避免重复声明）
    if (!/\bxmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(xml)) {
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      xml = new XMLSerializer().serializeToString(clone);
    }
    return {
      dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`,
      width,
      height,
    };
  } catch {
    return null;
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = src;
  });
}

/** 解码后的图片 → 离屏 canvas → PNG data URL（按 RASTER_SCALE 放大、MAX_EDGE 封顶）。
 *  跨域图片画布被污染时 `toDataURL` 抛 SecurityError，调用方降级用原地址。 */
function drawToPng(img: CanvasImageSource, width: number, height: number): string {
  const scale = Math.min(RASTER_SCALE, MAX_EDGE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/png');
}

/** 内嵌 `<svg>` → PNG data URL。失败 reject（调用方可退回 SVG data URL 兜底）。 */
export async function rasterizeSvgElement(svg: SVGSVGElement): Promise<string> {
  const info = svgToDataUrl(svg);
  if (!info) throw new Error('svg serialize failed');
  const img = await loadImage(info.dataUrl);
  return drawToPng(img, info.width, info.height);
}

/** `<img src="...svg">` → PNG data URL（直接画已加载的 img；跨域污染或未加载时 reject）。 */
export async function rasterizeSvgImageElement(img: HTMLImageElement): Promise<string> {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error('image has no natural size');
  return drawToPng(img, w, h);
}
