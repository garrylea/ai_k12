export interface Point { x: number; y: number; }
export interface Rect { x: number; y: number; w: number; h: number; }

export const TOOL_IDS = ['select', 'rect', 'ellipse', 'arrow', 'brush', 'text', 'mosaic'] as const;
export type ToolId = (typeof TOOL_IDS)[number];

export const ANNOTATION_COLORS = ['#F5222D', '#FFD400', '#22C55E', '#2563EB', '#FFFFFF', '#111827'] as const;
export const STROKE_WIDTHS = { thin: 2, medium: 4, thick: 7 } as const;
export type StrokeKey = keyof typeof STROKE_WIDTHS;

interface BaseAnno { id: string; color: string; }
export interface RectAnno extends BaseAnno { type: 'rect'; x: number; y: number; w: number; h: number; stroke: number; }
export interface EllipseAnno extends BaseAnno { type: 'ellipse'; x: number; y: number; w: number; h: number; stroke: number; }
export interface ArrowAnno extends BaseAnno { type: 'arrow'; from: Point; to: Point; stroke: number; }
export interface BrushAnno extends BaseAnno { type: 'brush'; points: Point[]; stroke: number; }
export interface TextAnno extends BaseAnno { type: 'text'; x: number; y: number; text: string; fontSize: number; }
export interface MosaicAnno extends BaseAnno { type: 'mosaic'; x: number; y: number; w: number; h: number; block: number; }

export type Annotation = RectAnno | EllipseAnno | ArrowAnno | BrushAnno | TextAnno | MosaicAnno;

export interface CapturedScreen {
  dataUrl: string;
  width: number;
  height: number;
}

export type CaptureErrorCode =
  | 'unsupported-insecure'
  | 'cancelled'
  | 'permission-denied'
  | 'bridge-unavailable'
  | 'too-large'
  | 'failed';

export type CaptureOutcome =
  | { ok: true; screen: CapturedScreen }
  | { ok: false; code: CaptureErrorCode };
