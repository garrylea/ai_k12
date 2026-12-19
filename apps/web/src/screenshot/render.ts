import { arrowHeadGeometry, splitTextLines } from './annotations';
import { cropRect } from './geometry';
import type { Annotation, Rect } from './types';

export type CanvasFactory = (width: number, height: number) => HTMLCanvasElement;

export function createHtmlCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function clampBox(x: number, y: number, w: number, h: number): Rect {
  return { x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h) };
}

export function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  anno: Annotation,
  createCanvas: CanvasFactory = createHtmlCanvas,
): void {
  if (anno.type === 'rect') {
    ctx.save();
    ctx.lineWidth = anno.stroke;
    ctx.strokeStyle = anno.color;
    ctx.strokeRect(anno.x, anno.y, anno.w, anno.h);
    ctx.restore();
    return;
  }
  if (anno.type === 'ellipse') {
    ctx.save();
    ctx.lineWidth = anno.stroke;
    ctx.strokeStyle = anno.color;
    ctx.beginPath();
    ctx.ellipse(anno.x + anno.w / 2, anno.y + anno.h / 2, Math.max(0, anno.w / 2), Math.max(0, anno.h / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (anno.type === 'arrow') {
    const head = arrowHeadGeometry(anno.from, anno.to, anno.stroke);
    ctx.save();
    ctx.lineWidth = anno.stroke;
    ctx.strokeStyle = anno.color;
    ctx.fillStyle = anno.color;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(anno.from.x, anno.from.y);
    ctx.lineTo(head.base.x, head.base.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(head.tip.x, head.tip.y);
    ctx.lineTo(head.left.x, head.left.y);
    ctx.lineTo(head.right.x, head.right.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }
  if (anno.type === 'brush') {
    if (anno.points.length < 2) return;
    ctx.save();
    ctx.lineWidth = anno.stroke;
    ctx.strokeStyle = anno.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(anno.points[0].x, anno.points[0].y);
    for (let i = 1; i < anno.points.length; i += 1) ctx.lineTo(anno.points[i].x, anno.points[i].y);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (anno.type === 'text') {
    ctx.save();
    ctx.fillStyle = anno.color;
    ctx.font = `${anno.fontSize}px sans-serif`;
    ctx.textBaseline = 'top';
    splitTextLines(anno.text).forEach((line, index) => {
      ctx.fillText(line, anno.x, anno.y + index * anno.fontSize * 1.35);
    });
    ctx.restore();
    return;
  }
  // mosaic
  const box = clampBox(anno.x, anno.y, anno.w, anno.h);
  if (box.w <= 0 || box.h <= 0) return;
  const bw = Math.max(1, Math.ceil(box.w / anno.block));
  const bh = Math.max(1, Math.ceil(box.h / anno.block));
  const temp = createCanvas(bw, bh);
  const tctx = temp.getContext('2d');
  if (!tctx) return;
  tctx.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, bw, bh);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(temp, 0, 0, bw, bh, box.x, box.y, box.w, box.h);
  ctx.restore();
}

export interface PaintOptions {
  base: CanvasImageSource;
  width: number;
  height: number;
  annotations: Annotation[];
  clip?: Rect | null;
  createCanvas?: CanvasFactory;
}

export function paintComposite(canvas: HTMLCanvasElement, options: PaintOptions): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const createCanvas = options.createCanvas ?? createHtmlCanvas;
  ctx.clearRect(0, 0, options.width, options.height);
  ctx.drawImage(options.base, 0, 0, options.width, options.height);
  ctx.save();
  if (options.clip) {
    ctx.beginPath();
    ctx.rect(options.clip.x, options.clip.y, options.clip.w, options.clip.h);
    ctx.clip();
  }
  for (const anno of options.annotations) {
    drawAnnotation(ctx, canvas, anno, createCanvas);
  }
  ctx.restore();
}

export function renderSelectionToCanvas(
  options: Omit<PaintOptions, 'clip'> & { selection: Rect },
): HTMLCanvasElement {
  const createCanvas = options.createCanvas ?? createHtmlCanvas;
  const crop = cropRect(options.selection, options.width, options.height);
  const full = createCanvas(options.width, options.height);
  paintComposite(full, { ...options, createCanvas, clip: crop });
  const out = createCanvas(crop.w, crop.h);
  const octx = out.getContext('2d');
  if (octx) octx.drawImage(full, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
  return out;
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('toBlob failed'));
    }, 'image/png');
  });
}
