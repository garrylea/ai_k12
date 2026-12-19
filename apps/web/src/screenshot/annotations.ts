import type {
  Annotation, ArrowAnno, BrushAnno, EllipseAnno, MosaicAnno, Point, RectAnno, TextAnno,
} from './types';

export const HISTORY_LIMIT = 50;
export const TEXT_FONT_CSS_PX = 18;
export const MOSAIC_BLOCK_CSS_PX = 10;

export function makeAnnotationId(): string {
  const c = typeof crypto !== 'undefined' ? crypto : undefined;
  return typeof c?.randomUUID === 'function'
    ? c.randomUUID()
    : `anno-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function normalizeBox(a: Point, b: Point): { x: number; y: number; w: number; h: number } {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

export function buildRect(a: Point, b: Point, color: string, stroke: number): RectAnno {
  return { id: makeAnnotationId(), type: 'rect', ...normalizeBox(a, b), color, stroke };
}

export function buildEllipse(a: Point, b: Point, color: string, stroke: number): EllipseAnno {
  return { id: makeAnnotationId(), type: 'ellipse', ...normalizeBox(a, b), color, stroke };
}

export function buildArrow(from: Point, to: Point, color: string, stroke: number): ArrowAnno {
  return { id: makeAnnotationId(), type: 'arrow', from: { ...from }, to: { ...to }, color, stroke };
}

export function buildBrush(points: Point[], color: string, stroke: number): BrushAnno | null {
  if (points.length < 2) return null;
  return { id: makeAnnotationId(), type: 'brush', points: points.map((p) => ({ ...p })), color, stroke };
}

export function buildText(point: Point, text: string, color: string, fontSize: number): TextAnno | null {
  const value = text.trim();
  if (!value) return null;
  return { id: makeAnnotationId(), type: 'text', x: point.x, y: point.y, text: value, color, fontSize };
}

export function buildMosaic(a: Point, b: Point, block: number): MosaicAnno {
  return { id: makeAnnotationId(), type: 'mosaic', ...normalizeBox(a, b), block: Math.max(1, block), color: '#000000' };
}

export function arrowHeadGeometry(from: Point, to: Point, stroke: number) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.max(10, stroke * 4);
  const half = headLen * 0.55;
  const base = { x: to.x - ux * headLen, y: to.y - uy * headLen };
  const px = -uy;
  const py = ux;
  return {
    tip: to,
    base,
    left: { x: base.x + px * half, y: base.y + py * half },
    right: { x: base.x - px * half, y: base.y - py * half },
    headLen,
  };
}

export function splitTextLines(text: string): string[] {
  return text.split('\n');
}

export function effectiveStroke(cssPx: number, scale: number): number {
  return cssPx / (scale || 1);
}

export function effectiveFontSize(scale: number): number {
  return TEXT_FONT_CSS_PX / (scale || 1);
}

export function effectiveMosaicBlock(scale: number): number {
  return Math.max(4, Math.round(MOSAIC_BLOCK_CSS_PX / (scale || 1)));
}

export interface HistoryState {
  annotations: Annotation[];
  undoStack: Annotation[][];
  redoStack: Annotation[][];
}

export function emptyHistory(): HistoryState {
  return { annotations: [], undoStack: [], redoStack: [] };
}

export function pushAnnotation(state: HistoryState, anno: Annotation): HistoryState {
  return {
    annotations: [...state.annotations, anno],
    undoStack: [...state.undoStack, state.annotations].slice(-HISTORY_LIMIT),
    redoStack: [],
  };
}

export function undoHistory(state: HistoryState): HistoryState {
  if (state.undoStack.length === 0) return state;
  const prev = state.undoStack[state.undoStack.length - 1];
  return {
    annotations: prev,
    undoStack: state.undoStack.slice(0, -1),
    redoStack: [...state.redoStack, state.annotations].slice(-HISTORY_LIMIT),
  };
}

export function redoHistory(state: HistoryState): HistoryState {
  if (state.redoStack.length === 0) return state;
  const next = state.redoStack[state.redoStack.length - 1];
  return {
    annotations: next,
    undoStack: [...state.undoStack, state.annotations].slice(-HISTORY_LIMIT),
    redoStack: state.redoStack.slice(0, -1),
  };
}
