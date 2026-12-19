import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  effectiveFontSize, effectiveMosaicBlock, effectiveStroke, buildArrow, buildBrush, buildEllipse,
  buildMosaic, buildRect, buildText, emptyHistory, pushAnnotation, redoHistory, undoHistory,
  type HistoryState,
} from './annotations';
import {
  containsPoint, dimensionLabel, fitStage, minSelectionSize, moveSelection, pointerToSource,
  rectFromDrag, resizeSelection, sourceThreshold, sourceToCss, TAP_CSS_PX, SELECT_CLICK_CSS_PX,
  type HandleId, HANDLE_IDS,
} from './geometry';
import { paintComposite, renderSelectionToCanvas } from './render';
import {
  ANNOTATION_COLORS, STROKE_WIDTHS, type Annotation, type CapturedScreen, type Point, type Rect,
  type StrokeKey, type ToolId,
} from './types';

export interface ScreenshotKeyApi {
  handleKey: (event: KeyboardEvent) => void;
  commitText: () => void;
  cancelText: () => void;
  focusNext: (direction: 1 | -1, fromTextInput: boolean) => void;
}

export interface ScreenshotOverlayProps {
  screen: CapturedScreen;
  copying: boolean;
  apiRef: MutableRefObject<ScreenshotKeyApi | null>;
  onComplete: (canvas: HTMLCanvasElement) => void;
  onCancel: () => void;
}

type Gesture =
  | { kind: 'new'; start: Point; cleared: boolean }
  | { kind: 'move'; start: Point; initial: Rect }
  | { kind: 'resize'; handle: HandleId; initial: Rect }
  | { kind: 'shape'; tool: 'rect' | 'ellipse' | 'arrow' | 'brush' | 'mosaic'; start: Point; points: Point[] };

const TOOL_BUTTONS: Array<{ id: ToolId; label: string; path: string }> = [
  { id: 'select', label: '选区/调整', path: 'M4 3l17 7-7 2-2 7L4 3z' },
  { id: 'rect', label: '矩形', path: 'M4 5h16v14H4z' },
  { id: 'ellipse', label: '椭圆', path: 'M12 5a8 7 0 1 0 0 14a8 7 0 1 0 0-14' },
  { id: 'arrow', label: '箭头', path: 'M4 20L20 4M14 4h6v6' },
  { id: 'brush', label: '画笔', path: 'M4 20c3-1 6-4 10-9l4-6-5 3-8 10z' },
  { id: 'text', label: '文字', path: 'M5 5h14M12 5v14M9 19h6' },
  { id: 'mosaic', label: '马赛克', path: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z' },
];

const HANDLE_POS: Record<HandleId, { l: number; t: number; cursor: string }> = {
  nw: { l: 0, t: 0, cursor: 'nwse-resize' },
  n: { l: 0.5, t: 0, cursor: 'ns-resize' },
  ne: { l: 1, t: 0, cursor: 'nesw-resize' },
  e: { l: 1, t: 0.5, cursor: 'ew-resize' },
  se: { l: 1, t: 1, cursor: 'nwse-resize' },
  s: { l: 0.5, t: 1, cursor: 'ns-resize' },
  sw: { l: 0, t: 1, cursor: 'nesw-resize' },
  w: { l: 0, t: 0.5, cursor: 'ew-resize' },
};

const HANDLE_HIT_CSS_PX = 16;
const HANDLE_VISUAL_CSS_PX = 8;
const TOOLBAR_FALLBACK_WIDTH = 740;
const TOOLBAR_FALLBACK_HEIGHT = 56;

export function ScreenshotOverlay({ screen, copying, apiRef, onComplete, onCancel }: ScreenshotOverlayProps) {
  const bounds = useMemo(() => ({ width: screen.width, height: screen.height }), [screen.width, screen.height]);
  const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const fit = useMemo(() => fitStage(screen.width, screen.height, viewport.w, viewport.h), [screen.width, screen.height, viewport]);
  const [baseImage, setBaseImage] = useState<HTMLImageElement | null>(null);
  const [history, setHistory] = useState<HistoryState>(() => emptyHistory());
  const [selection, setSelection] = useState<Rect | null>(null);
  const [tool, setTool] = useState<ToolId>('select');
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [strokeKey, setStrokeKey] = useState<StrokeKey>('medium');
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [textEdit, setTextEdit] = useState<{ point: Point; value: string } | null>(null);
  const [toolbarSize, setToolbarSize] = useState({ w: 0, h: 0 });

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const minSel = minSelectionSize(fit.scale);
  const stroke = effectiveStroke(STROKE_WIDTHS[strokeKey], fit.scale);
  const tapSource = sourceThreshold(TAP_CSS_PX, fit.scale);
  const clickSource = sourceThreshold(SELECT_CLICK_CSS_PX, fit.scale);
  const updateDraft = useCallback((next: Annotation | null) => {
    setDraft(next);
  }, []);

  // 最新状态供命令式 API 使用（apiRef 回调与指针事件不经过 React 合成事件）
  const latest = useRef({ history, selection, tool, color, stroke, draft, textEdit, fit, baseImage, copying });
  latest.current = { history, selection, tool, color, stroke, draft, textEdit, fit, baseImage, copying };

  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => { if (!cancelled) setBaseImage(img); };
    img.src = screen.dataUrl;
    return () => { cancelled = true; };
  }, [screen.dataUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !baseImage) return;
    canvas.width = screen.width;
    canvas.height = screen.height;
    const annos = draft ? [...history.annotations, draft] : history.annotations;
    paintComposite(canvas, { base: baseImage, width: screen.width, height: screen.height, annotations: annos, clip: selection });
  }, [baseImage, screen.width, screen.height, history.annotations, draft, selection]);

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      gestureRef.current = null;
      setDraft(null);
      setTextEdit(null);
    };
    window.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    ro?.observe(document.documentElement);
    return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); };
  }, []);

  useEffect(() => { rootRef.current?.focus(); }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const preventScroll = (e: Event) => e.preventDefault();
    root.addEventListener('wheel', preventScroll, { passive: false });
    root.addEventListener('touchmove', preventScroll, { passive: false });
    const body = document.body;
    const prevOverflow = body.style.overflow;
    const prevPaddingRight = body.style.paddingRight;
    const clientWidth = document.documentElement.clientWidth;
    const scrollbarWidth = clientWidth > 0 ? Math.max(0, window.innerWidth - clientWidth) : 0;
    body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      const computed = typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(body).paddingRight
        : '';
      const base = parseFloat(computed) || 0;
      body.style.paddingRight = `${base + scrollbarWidth}px`;
    }
    return () => {
      root.removeEventListener('wheel', preventScroll);
      root.removeEventListener('touchmove', preventScroll);
      body.style.overflow = prevOverflow;
      body.style.paddingRight = prevPaddingRight;
    };
  }, []);

  const hasSelection = selection !== null;
  useLayoutEffect(() => {
    if (!hasSelection) return;
    const el = toolbarRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setToolbarSize((prev) => (prev.w === rect.width && prev.h === rect.height ? prev : { w: rect.width, h: rect.height }));
      }
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => { ro?.disconnect(); };
  }, [hasSelection, viewport.w, viewport.h]);

  const toSource = (clientX: number, clientY: number): Point => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return pointerToSource(clientX, clientY, { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, screen.width, screen.height);
  };

  const commitText = useCallback(() => {
    const cur = latest.current;
    if (cur.copying) return;
    const edit = cur.textEdit;
    if (!edit) return;
    const anno = buildText(edit.point, edit.value, cur.color, effectiveFontSize(cur.fit.scale));
    if (anno) {
      const nextHistory = pushAnnotation(cur.history, anno);
      latest.current = { ...cur, history: nextHistory, textEdit: null };
      setHistory(nextHistory);
    } else {
      latest.current = { ...cur, textEdit: null };
    }
    setTextEdit(null);
    rootRef.current?.focus();
  }, []);

  const cancelText = useCallback(() => {
    if (latest.current.copying) return;
    latest.current = { ...latest.current, textEdit: null };
    setTextEdit(null);
    rootRef.current?.focus();
  }, []);

  const finish = useCallback(() => {
    const cur = latest.current;
    if (cur.copying || !cur.selection || !cur.baseImage) return;
    if (cur.textEdit) return;
    const canvas = renderSelectionToCanvas({
      base: cur.baseImage,
      width: screen.width,
      height: screen.height,
      annotations: cur.history.annotations,
      selection: cur.selection,
    });
    onComplete(canvas);
  }, [onComplete, screen.width, screen.height]);

  const applyHistory = useCallback((next: HistoryState) => {
    const cur = latest.current;
    if (cur.copying) return;
    if (next === cur.history) return;
    latest.current = { ...cur, history: next };
    setHistory(next);
  }, []);
  const doUndo = useCallback(() => {
    const cur = latest.current;
    if (cur.copying) return;
    applyHistory(undoHistory(cur.history));
  }, [applyHistory]);
  const doRedo = useCallback(() => {
    const cur = latest.current;
    if (cur.copying) return;
    applyHistory(redoHistory(cur.history));
  }, [applyHistory]);

  const runToolbarAction = useCallback((action: () => void) => {
    const cur = latest.current;
    if (cur.copying) return;
    if (cur.textEdit) commitText();
    action();
  }, [commitText]);

  const handleKey = useCallback((e: KeyboardEvent) => {
    const cur = latest.current;
    if (cur.copying) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') { onCancel(); return; }
    if (e.key === 'Enter') { finish(); return; }
    if (mod && key === 'c') { finish(); return; }
    if (mod && key === 'z') { if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && key === 'y') { doRedo(); }
  }, [doRedo, doUndo, finish, onCancel]);

  const focusNext = useCallback((direction: 1 | -1, fromTextInput: boolean) => {
    if (fromTextInput) commitText();
    const root = rootRef.current;
    if (!root) return;
    const list = Array.from(root.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
    if (list.length === 0) { root.focus(); return; }
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? list.indexOf(active as HTMLButtonElement) : -1;
    const next = idx === -1
      ? (direction > 0 ? 0 : list.length - 1)
      : (idx + direction + list.length) % list.length;
    list[next].focus();
  }, [commitText]);

  useEffect(() => {
    // 每次渲染更新 apiRef 指向最新闭包；cleanup 只清自己挂的那个。
    const api: ScreenshotKeyApi = { handleKey, commitText, cancelText, focusNext };
    apiRef.current = api;
    return () => { if (apiRef.current === api) apiRef.current = null; };
  }, [apiRef, handleKey, commitText, cancelText, focusNext]);

  const onStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const cur = latest.current;
    if (cur.copying || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-screenshot-text-input]')) return;
    if (cur.textEdit) { commitText(); return; }
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    const p = toSource(e.clientX, e.clientY);
    const handleAttr = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as HandleId | undefined;
    if (cur.selection && handleAttr) {
      gestureRef.current = { kind: 'resize', handle: handleAttr, initial: cur.selection };
      return;
    }
    if (cur.selection && cur.tool === 'select' && containsPoint(cur.selection, p)) {
      gestureRef.current = { kind: 'move', start: p, initial: cur.selection };
      return;
    }
    if (!cur.selection || cur.tool === 'select') {
      gestureRef.current = { kind: 'new', start: p, cleared: false };
      return;
    }
    if (!cur.selection || !containsPoint(cur.selection, p)) return;
    if (cur.tool === 'text') {
      setTextEdit({ point: p, value: '' });
      return;
    }
    gestureRef.current = { kind: 'shape', tool: cur.tool, start: p, points: [p] };
  };

  const onStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g) return;
    const cur = latest.current;
    if (cur.copying) return;
    const p = toSource(e.clientX, e.clientY);
    if (g.kind === 'new') {
      if (Math.max(Math.abs(p.x - g.start.x), Math.abs(p.y - g.start.y)) < clickSource) return;
      if (!g.cleared) { g.cleared = true; setHistory(emptyHistory()); }
      setSelection(rectFromDrag(g.start, p, bounds, minSel));
      return;
    }
    if (g.kind === 'move') {
      setSelection(moveSelection(g.initial, p.x - g.start.x, p.y - g.start.y, bounds));
      return;
    }
    if (g.kind === 'resize') {
      setSelection(resizeSelection(g.initial, g.handle, p, bounds, minSel));
      return;
    }
    const moved = Math.max(Math.abs(p.x - g.start.x), Math.abs(p.y - g.start.y));
    if (g.tool === 'brush') {
      const last = g.points[g.points.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) >= sourceThreshold(1, cur.fit.scale)) g.points.push(p);
      updateDraft(buildBrush(g.points, cur.color, cur.stroke));
      return;
    }
    if (moved < tapSource) { updateDraft(null); return; }
    if (g.tool === 'rect') updateDraft(buildRect(g.start, p, cur.color, cur.stroke));
    else if (g.tool === 'ellipse') updateDraft(buildEllipse(g.start, p, cur.color, cur.stroke));
    else if (g.tool === 'arrow') updateDraft(buildArrow(g.start, p, cur.color, cur.stroke));
    else if (g.tool === 'mosaic') updateDraft(buildMosaic(g.start, p, effectiveMosaicBlock(cur.fit.scale)));
  };

  const onStagePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const cur = latest.current;
    if (cur.copying) { gestureRef.current = null; updateDraft(null); return; }
    const g = gestureRef.current;
    gestureRef.current = null;
    if (!g) return;
    if (g.kind === 'shape') {
      const p = toSource(e.clientX, e.clientY);
      if (g.tool === 'brush') {
        const last = g.points[g.points.length - 1];
        if (last && Math.hypot(p.x - last.x, p.y - last.y) >= sourceThreshold(1, cur.fit.scale)) g.points.push(p);
        const finalBrush = buildBrush(g.points, cur.color, cur.stroke);
        const maxDist = g.points.reduce(
          (max, pt) => Math.max(max, Math.hypot(pt.x - g.start.x, pt.y - g.start.y)), 0,
        );
        if (finalBrush && maxDist >= tapSource) {
          setHistory((prev) => pushAnnotation(prev, finalBrush));
        }
      } else {
        const moved = Math.max(Math.abs(p.x - g.start.x), Math.abs(p.y - g.start.y));
        if (moved >= tapSource) {
          let finalAnno: Annotation | null = null;
          if (g.tool === 'rect') finalAnno = buildRect(g.start, p, cur.color, cur.stroke);
          else if (g.tool === 'ellipse') finalAnno = buildEllipse(g.start, p, cur.color, cur.stroke);
          else if (g.tool === 'arrow') finalAnno = buildArrow(g.start, p, cur.color, cur.stroke);
          else if (g.tool === 'mosaic') finalAnno = buildMosaic(g.start, p, effectiveMosaicBlock(cur.fit.scale));
          if (finalAnno) {
            const committed = finalAnno;
            const isZeroAreaMosaic = committed.type === 'mosaic' && (committed.w <= 0 || committed.h <= 0);
            if (!isZeroAreaMosaic) setHistory((prev) => pushAnnotation(prev, committed));
          }
        }
      }
      updateDraft(null);
    }
  };

  const onStagePointerCancel = () => { gestureRef.current = null; updateDraft(null); };

  const onStageDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const cur = latest.current;
    if (cur.copying || cur.textEdit || !cur.selection) return;
    const p = toSource(e.clientX, e.clientY);
    if (!containsPoint(cur.selection, p)) return;
    finish();
  };

  const selCss = selection ? {
    left: sourceToCss({ x: selection.x, y: selection.y }, fit, screen.width, screen.height),
    width: (selection.w / screen.width) * fit.cssWidth,
    height: (selection.h / screen.height) * fit.cssHeight,
  } : null;

  const toolbarPos = selCss ? (() => {
    const gap = 8;
    const maxAvailable = Math.max(0, viewport.w - gap * 2);
    const measuredW = toolbarSize.w > 0
      ? Math.min(toolbarSize.w, maxAvailable)
      : Math.min(TOOLBAR_FALLBACK_WIDTH, maxAvailable);
    const measuredH = toolbarSize.h > 0 ? toolbarSize.h : TOOLBAR_FALLBACK_HEIGHT;
    const halfW = measuredW / 2;
    const centerX = selCss.left.x + selCss.width / 2;
    const minLeft = halfW + gap;
    const maxLeft = Math.max(minLeft, viewport.w - halfW - gap);
    const left = Math.min(Math.max(centerX, minLeft), maxLeft);
    const below = selCss.left.y + selCss.height + gap;
    const above = selCss.left.y - gap - measuredH;
    const topRaw = below + measuredH <= viewport.h - gap ? below : above;
    const top = Math.max(gap, Math.min(topRaw, Math.max(gap, viewport.h - measuredH - gap)));
    return { left, top };
  })() : null;

  const textCss = textEdit ? sourceToCss(textEdit.point, fit, screen.width, screen.height) : null;
  const sizeLabelAbove = selCss ? selCss.left.y - 22 : 0;
  const sizeLabelTop = selCss
    ? (sizeLabelAbove >= 0 ? sizeLabelAbove : selCss.left.y + selCss.height + 4)
    : 0;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-screenshot-overlay
      className="fixed inset-0 z-[999] bg-black outline-none select-none"
      style={{ touchAction: 'none' }}
      onKeyDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        data-screenshot-stage
        className="absolute inset-0 cursor-crosshair"
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerCancel}
        onDoubleClick={onStageDoubleClick}
      >
        <canvas
          ref={canvasRef}
          style={{
            position: 'absolute',
            left: fit.left,
            top: fit.top,
            width: fit.cssWidth,
            height: fit.cssHeight,
            cursor: 'crosshair',
          }}
        />
        {selCss && (
          <>
            <div
              data-selection-mask="true"
              className="absolute"
              style={{
                left: selCss.left.x, top: selCss.left.y, width: selCss.width, height: selCss.height,
                boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)', border: '1px solid #FF6B35',
                cursor: tool === 'select' ? 'default' : 'crosshair',
                pointerEvents: copying ? 'none' : 'auto',
              }}
            />
            <div
              data-testid="selection-size-label"
              className="pointer-events-none absolute rounded bg-black/75 px-1.5 py-0.5 text-[11px] leading-4 text-white"
              style={{ left: selCss.left.x, top: sizeLabelTop }}
            >
              {dimensionLabel(selection!)}
            </div>
            {HANDLE_IDS.map((id) => {
              const pos = HANDLE_POS[id];
              return (
                <div
                  key={id}
                  data-handle={id}
                  className="absolute flex items-center justify-center"
                  style={{
                    left: selCss.left.x + selCss.width * pos.l - HANDLE_HIT_CSS_PX / 2,
                    top: selCss.left.y + selCss.height * pos.t - HANDLE_HIT_CSS_PX / 2,
                    width: HANDLE_HIT_CSS_PX,
                    height: HANDLE_HIT_CSS_PX,
                    cursor: pos.cursor,
                    touchAction: 'none',
                    pointerEvents: copying ? 'none' : 'auto',
                  }}
                >
                  <div
                    data-handle-visual="true"
                    className="pointer-events-none rounded-sm border border-[#FF6B35] bg-white"
                    style={{ width: HANDLE_VISUAL_CSS_PX, height: HANDLE_VISUAL_CSS_PX }}
                  />
                </div>
              );
            })}
          </>
        )}
        {textEdit && textCss && (
          <textarea
            data-screenshot-text-input="true"
            className="select-text"
            autoFocus
            value={textEdit.value}
            onChange={(e) => setTextEdit((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
            style={{
              position: 'absolute', left: textCss.x, top: textCss.y, fontSize: 18,
              color, background: 'rgba(0,0,0,0.65)', border: '1px dashed #FF6B35', padding: '2px 4px',
              minWidth: 120, outline: 'none', resize: 'none', lineHeight: 1.35,
              userSelect: 'text', WebkitUserSelect: 'text',
            }}
            rows={2}
          />
        )}
      </div>

      {!selection && (
        <div className="pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 rounded-full bg-black/70 px-4 py-1.5 text-xs text-white">
          拖拽选择区域，Esc 取消
        </div>
      )}

      {selection && toolbarPos && (
        <div
          ref={toolbarRef}
          data-screenshot-toolbar
          className="absolute z-[1000] flex -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-lg border border-white/10 bg-[#1F1F1F] px-2 py-1.5 text-white shadow-xl"
          style={{ left: toolbarPos.left, top: toolbarPos.top, maxWidth: Math.max(0, viewport.w - 16), flexWrap: 'wrap' }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {TOOL_BUTTONS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-label={t.label}
              title={t.label}
              aria-pressed={tool === t.id}
              disabled={copying}
              onClick={() => runToolbarAction(() => setTool(t.id))}
              className={`flex h-8 w-8 items-center justify-center rounded disabled:opacity-35 ${tool === t.id ? 'bg-[#FF6B35] text-white' : 'text-white/85 hover:bg-white/10'}`}
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={t.path} />
              </svg>
            </button>
          ))}
          <span className="mx-1 h-5 w-px bg-white/15" />
          {ANNOTATION_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`颜色 ${c}`}
              title={`颜色 ${c}`}
              aria-pressed={color === c}
              disabled={copying}
              onClick={() => runToolbarAction(() => setColor(c))}
              className={`h-5 w-5 rounded-full border disabled:opacity-35 ${color === c ? 'border-white ring-2 ring-white/60' : 'border-white/30'}`}
              style={{ background: c }}
            />
          ))}
          <span className="mx-1 h-5 w-px bg-white/15" />
          {(Object.keys(STROKE_WIDTHS) as StrokeKey[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-label={`线宽 ${k}`}
              title={`线宽 ${k}`}
              aria-pressed={strokeKey === k}
              disabled={copying}
              onClick={() => runToolbarAction(() => setStrokeKey(k))}
              className={`flex h-8 w-7 items-center justify-center rounded disabled:opacity-35 ${strokeKey === k ? 'bg-white/20' : 'hover:bg-white/10'}`}
            >
              <span className="rounded-full bg-white" style={{ width: STROKE_WIDTHS[k] + 2, height: STROKE_WIDTHS[k] + 2 }} />
            </button>
          ))}
          <span className="mx-1 h-5 w-px bg-white/15" />
          <button type="button" aria-label="撤销" title="撤销" disabled={copying || history.undoStack.length === 0} onClick={() => runToolbarAction(doUndo)} className="flex h-8 w-8 items-center justify-center rounded text-white/85 hover:bg-white/10 disabled:opacity-35">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3" /></svg>
          </button>
          <button type="button" aria-label="重做" title="重做" disabled={copying || history.redoStack.length === 0} onClick={() => runToolbarAction(doRedo)} className="flex h-8 w-8 items-center justify-center rounded text-white/85 hover:bg-white/10 disabled:opacity-35">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3" /></svg>
          </button>
          <span className="mx-1 h-5 w-px bg-white/15" />
          <button type="button" aria-label="取消截图" title="取消截图" disabled={copying} onClick={() => runToolbarAction(onCancel)} className="h-8 rounded px-3 text-sm text-white/85 hover:bg-white/10 disabled:opacity-35">取消</button>
          <button type="button" aria-label="完成截图" title="完成截图" disabled={copying} onClick={() => runToolbarAction(finish)} className="h-8 rounded bg-[#FF6B35] px-3 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
            {copying ? '复制中…' : '完成'}
          </button>
        </div>
      )}
    </div>
  );
}
