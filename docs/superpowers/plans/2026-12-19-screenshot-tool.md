# 系统截图工具（Ctrl/Cmd+Shift+X）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Web 与 Electron 桌面壳内提供 `Ctrl/Cmd+Shift+X` 整屏截图（选区、完整标注、撤销/重做），完成后把选区 PNG 按原始分辨率复制到系统剪贴板。

**Architecture:** 前端新增 `apps/web/src/screenshot/` 模块：纯函数几何/标注/渲染 + 取图与剪贴板适配 + 常驻 `keyGuard` 键盘接管 + `ScreenshotHost`/`ScreenshotOverlay`，挂载在 `App.tsx` 根级。Electron 主进程新增 `apps/desktop/lib/screenshot.js`（依赖注入、可单测），经 `preload.js` 暴露两个窄接口，全部 handler 做 sender + 主 frame + origin 校验。

**Tech Stack:** React 18 + TypeScript + Tailwind（Vite/Vitest/jsdom）；Electron 44（`desktopCapturer` / `clipboard` / `nativeImage` / `screen` / `systemPreferences`）+ vitest（Node）。

**Spec:** `docs/superpowers/specs/2026-12-19-screenshot-tool-design.md`（v3，已确认）

## Global Constraints

- 截图结果**只写系统剪贴板**：不自动插入输入框、不下载、不上传网络、不做贴图浮窗。
- 选区与所有标注**统一存原图源像素坐标**（小数），导出按原始分辨率裁剪。
- 预览与导出必须调用同一套绘制函数（`paintComposite` / `drawAnnotation`），马赛克按块大小作用于当前合成画面。
- 截图层 `z-[999]`；`ToastContainer` 必须提高到 `z-[1000]`，失败 toast 必须可见。
- 截图打开期间键盘由 `keyGuard` 的 window 捕获监听独占：**DOM/React 层收不到 keydown**，所有键语义（含文字输入框 Enter/Esc、Tab 焦点循环）都走注册回调分发；文字输入框内 `stopImmediatePropagation` 后**不 preventDefault** 普通输入键，保留原生输入与输入法。
- 热键 `(Ctrl || Meta) + Shift + X`；忽略 `repeat` / `isComposing` / `keyCode === 229`。
- Web 仅 `localhost`/`HTTPS` 可用；非安全上下文直接提示「当前浏览器环境需通过 HTTPS 或 localhost 访问才能截屏，请使用 PC App」，不做降级。
- Web 写剪贴板必须在用户手势同步调用栈内 `new ClipboardItem({ 'image/png': blobPromise })` 并立即 `clipboard.write`（Safari 要求），中间不能 await。
- Electron：`MAX_DATA_URL_CHARS = 64 * 1024 * 1024` 字符（约 48 MiB 二进制）；截屏返回前与写剪贴板共用该上限；两个 IPC handler 都必须先执行 `isTrustedSender`：`event.sender === win.webContents`、`event.senderFrame` 非空且 `parent === null`（不用对象引用相等）、`new URL(frame.url).origin === new URL(WEB_URL).origin`。
- Electron `preload.js` 只新增 `captureScreen` / `writeClipboardImage` 两个窄接口；不暴露 `require`/`fs`/路径/任意 IPC。
- `apps/web` 测试 `globals: false`：多用例文件自行 `afterEach(cleanup)`；新增桌面 `lib/*.js` 必须进 `apps/desktop/scripts/verify-asar.js` 的 `REQUIRED`。
- 无 emoji、线性 SVG 图标；不改 kiosk 锁定/守护逻辑；`config.json` 自建服务器逃逸口保持原状（不额外保护、不在 App 内披露路径）。
- 提交粒度：每个 Task 完成即跑对应测试并 commit。

---

### Task 1: 类型定义与几何纯函数

**Files:**
- Create: `apps/web/src/screenshot/types.ts`
- Create: `apps/web/src/screenshot/geometry.ts`
- Test: `apps/web/src/screenshot/geometry.test.ts`

**Interfaces:**
- Consumes: 无
- Produces: `Point`、`Rect`、`ToolId`、`Annotation` 联合类型、`CapturedScreen`、`CaptureOutcome`、`CaptureErrorCode`、`TOOL_IDS`、`ANNOTATION_COLORS`、`STROKE_WIDTHS`、`StrokeKey`；`geometry.ts` 的 `fitStage`、`pointerToSource`、`sourceToCss`、`sourceThreshold`、`minSelectionSize`、`rectFromDrag`、`resizeSelection`、`moveSelection`、`containsPoint`、`dimensionLabel`、`cropRect`、`HandleId`、`HANDLE_IDS`、`TAP_CSS_PX`、`SELECT_CLICK_CSS_PX`

- [ ] **Step 1: 写失败测试** `apps/web/src/screenshot/geometry.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import {
  cropRect, dimensionLabel, fitStage, minSelectionSize, moveSelection,
  pointerToSource, rectFromDrag, resizeSelection, sourceToCss,
} from './geometry';

describe('geometry', () => {
  it('fitStage 按 contain 缩放并居中', () => {
    expect(fitStage(2000, 1000, 1000, 800)).toEqual({
      scale: 0.5, cssWidth: 1000, cssHeight: 500, left: 0, top: 150,
    });
    expect(fitStage(2000, 1000, 1000, 500)).toEqual({
      scale: 0.5, cssWidth: 1000, cssHeight: 500, left: 0, top: 0,
    });
  });

  it('pointerToSource / sourceToCss 往返一致并 clamp', () => {
    const fit = fitStage(2000, 1000, 1000, 800);
    const box = { left: fit.left, top: fit.top, width: fit.cssWidth, height: fit.cssHeight };
    expect(pointerToSource(500, 400, box, 2000, 1000)).toEqual({ x: 1000, y: 500 });
    expect(pointerToSource(-10, 9999, box, 2000, 1000)).toEqual({ x: 0, y: 1000 });
    expect(sourceToCss({ x: 1000, y: 500 }, fit, 2000, 1000)).toEqual({ x: 500, y: 400 });
  });

  it('按缩放比换算源像素阈值', () => {
    expect(minSelectionSize(0.5)).toBe(20);
    expect(minSelectionSize(2)).toBe(5);
    expect(minSelectionSize(100)).toBe(4); // 至少 4 源像素
  });

  it('rectFromDrag 归一化、clamp、补齐最小尺寸', () => {
    const bounds = { width: 100, height: 100 };
    expect(rectFromDrag({ x: 80, y: 90 }, { x: 20, y: 30 }, bounds, 4)).toEqual({
      x: 20, y: 30, w: 60, h: 60,
    });
    expect(rectFromDrag({ x: 98, y: 98 }, { x: 100, y: 100 }, bounds, 6)).toEqual({
      x: 94, y: 94, w: 6, h: 6,
    });
  });

  it('resizeSelection 固定对边并限制最小尺寸与边界', () => {
    const sel = { x: 10, y: 10, w: 30, h: 20 };
    const bounds = { width: 100, height: 100 };
    expect(resizeSelection(sel, 'e', { x: 80, y: 0 }, bounds, 5)).toEqual({ x: 10, y: 10, w: 70, h: 20 });
    expect(resizeSelection(sel, 'w', { x: 90, y: 0 }, bounds, 5)).toEqual({ x: 35, y: 10, w: 5, h: 20 });
    expect(resizeSelection(sel, 'nw', { x: 0, y: 0 }, bounds, 5)).toEqual({ x: 0, y: 0, w: 40, h: 30 });
    expect(resizeSelection(sel, 'se', { x: 200, y: 200 }, bounds, 5)).toEqual({ x: 10, y: 10, w: 90, h: 90 });
  });

  it('moveSelection 不能移出边界', () => {
    expect(moveSelection({ x: 10, y: 10, w: 20, h: 20 }, 5, -5, { width: 50, height: 50 }))
      .toEqual({ x: 15, y: 5, w: 20, h: 20 });
    expect(moveSelection({ x: 10, y: 10, w: 20, h: 20 }, 100, 100, { width: 50, height: 50 }))
      .toEqual({ x: 30, y: 30, w: 20, h: 20 });
  });

  it('dimensionLabel 四舍五入；cropRect 取整并 clamp', () => {
    expect(dimensionLabel({ x: 0, y: 0, w: 639.6, h: 479.2 })).toBe('640 × 479');
    expect(cropRect({ x: -5, y: 990, w: 100, h: 30 }, 2000, 1000)).toEqual({ x: 0, y: 990, w: 100, h: 10 });
    expect(cropRect({ x: 1999, y: 0, w: 0, h: 10 }, 2000, 1000)).toEqual({ x: 1999, y: 0, w: 1, h: 10 });
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/screenshot/geometry.test.ts`
Expected: FAIL — `Failed to resolve import "./geometry"`。

- [ ] **Step 3: 实现 `types.ts` 与 `geometry.ts`**

`apps/web/src/screenshot/types.ts`：

```ts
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
```

`apps/web/src/screenshot/geometry.ts`：

```ts
import type { Point, Rect } from './types';

export const MIN_SELECTION_CSS_PX = 10;
export const TAP_CSS_PX = 3;
export const SELECT_CLICK_CSS_PX = 4;

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const HANDLE_IDS: HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export interface StageFit {
  scale: number;
  cssWidth: number;
  cssHeight: number;
  left: number;
  top: number;
}

export interface ImageBox { left: number; top: number; width: number; height: number; }

export function clampNumber(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}

export function fitStage(srcW: number, srcH: number, viewportW: number, viewportH: number): StageFit {
  const scale = Math.min(viewportW / srcW, viewportH / srcH);
  const cssWidth = srcW * scale;
  const cssHeight = srcH * scale;
  return { scale, cssWidth, cssHeight, left: (viewportW - cssWidth) / 2, top: (viewportH - cssHeight) / 2 };
}

export function pointerToSource(
  clientX: number, clientY: number, box: ImageBox, srcW: number, srcH: number,
): Point {
  const x = box.width > 0 ? ((clientX - box.left) / box.width) * srcW : 0;
  const y = box.height > 0 ? ((clientY - box.top) / box.height) * srcH : 0;
  return { x: clampNumber(x, 0, srcW), y: clampNumber(y, 0, srcH) };
}

export function sourceToCss(point: Point, fit: StageFit, srcW: number, srcH: number): Point {
  return {
    x: fit.left + (point.x / srcW) * fit.cssWidth,
    y: fit.top + (point.y / srcH) * fit.cssHeight,
  };
}

export function sourceThreshold(cssPx: number, scale: number): number {
  return scale > 0 ? cssPx / scale : cssPx;
}

export function minSelectionSize(scale: number): number {
  return Math.max(4, Math.round(MIN_SELECTION_CSS_PX / scale));
}

export function rectFromDrag(
  start: Point, current: Point, bounds: { width: number; height: number }, minSize: number,
): Rect {
  let x = clampNumber(Math.min(start.x, current.x), 0, bounds.width);
  let y = clampNumber(Math.min(start.y, current.y), 0, bounds.height);
  let w = clampNumber(Math.abs(current.x - start.x), minSize, bounds.width);
  let h = clampNumber(Math.abs(current.y - start.y), minSize, bounds.height);
  if (x + w > bounds.width) x = Math.max(0, bounds.width - w);
  if (y + h > bounds.height) y = Math.max(0, bounds.height - h);
  return { x, y, w, h };
}

export function resizeSelection(
  sel: Rect, handle: HandleId, point: Point,
  bounds: { width: number; height: number }, minSize: number,
): Rect {
  let left = sel.x;
  let top = sel.y;
  let right = sel.x + sel.w;
  let bottom = sel.y + sel.h;
  const px = clampNumber(point.x, 0, bounds.width);
  const py = clampNumber(point.y, 0, bounds.height);
  if (handle.includes('w')) left = clampNumber(px, 0, right - minSize);
  if (handle.includes('e')) right = clampNumber(px, left + minSize, bounds.width);
  if (handle.includes('n')) top = clampNumber(py, 0, bottom - minSize);
  if (handle.includes('s')) bottom = clampNumber(py, top + minSize, bounds.height);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function moveSelection(
  sel: Rect, dx: number, dy: number, bounds: { width: number; height: number },
): Rect {
  return {
    x: clampNumber(sel.x + dx, 0, Math.max(0, bounds.width - sel.w)),
    y: clampNumber(sel.y + dy, 0, Math.max(0, bounds.height - sel.h)),
    w: sel.w,
    h: sel.h,
  };
}

export function containsPoint(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
}

export function dimensionLabel(sel: Rect): string {
  return `${Math.round(sel.w)} × ${Math.round(sel.h)}`;
}

export function cropRect(sel: Rect, width: number, height: number): Rect {
  const x = Math.min(Math.max(Math.round(sel.x), 0), Math.max(0, width - 1));
  const y = Math.min(Math.max(Math.round(sel.y), 0), Math.max(0, height - 1));
  return {
    x,
    y,
    w: Math.min(Math.max(Math.round(sel.w), 1), width - x),
    h: Math.min(Math.max(Math.round(sel.h), 1), height - y),
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/screenshot/geometry.test.ts`
Expected: PASS（7 tests）。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/screenshot/types.ts apps/web/src/screenshot/geometry.ts apps/web/src/screenshot/geometry.test.ts
git commit -m "feat(screenshot): 截图类型与几何纯函数"
```

---

### Task 2: 标注构造、撤销重做历史与箭头/文字工具函数

**Files:**
- Create: `apps/web/src/screenshot/annotations.ts`
- Test: `apps/web/src/screenshot/annotations.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `types.ts`
- Produces: `makeAnnotationId`、`normalizeBox`、`buildRect`、`buildEllipse`、`buildArrow`、`buildBrush`、`buildText`、`buildMosaic`、`arrowHeadGeometry`、`splitTextLines`、`effectiveStroke`、`effectiveFontSize`、`effectiveMosaicBlock`、`emptyHistory`、`pushAnnotation`、`undoHistory`、`redoHistory`、`HistoryState`、`HISTORY_LIMIT`

- [ ] **Step 1: 写失败测试** `apps/web/src/screenshot/annotations.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import {
  arrowHeadGeometry, buildArrow, buildBrush, buildEllipse, buildMosaic, buildRect, buildText,
  effectiveFontSize, effectiveMosaicBlock, effectiveStroke, emptyHistory, pushAnnotation,
  redoHistory, splitTextLines, undoHistory,
} from './annotations';

describe('annotation builders', () => {
  it('矩形/椭圆按归一化外接框构造并带 id', () => {
    const r = buildRect({ x: 50, y: 40 }, { x: 10, y: 20 }, '#F5222D', 8);
    expect(r).toMatchObject({ type: 'rect', x: 10, y: 20, w: 40, h: 20, color: '#F5222D', stroke: 8 });
    expect(r.id).toBeTruthy();
    expect(buildEllipse({ x: 0, y: 0 }, { x: 10, y: 10 }, '#FFD400', 4)).toMatchObject({ type: 'ellipse', w: 10, h: 10 });
  });

  it('箭头/画笔/马赛克/文字构造与空值过滤', () => {
    expect(buildArrow({ x: 0, y: 0 }, { x: 30, y: 40 }, '#fff', 4)).toMatchObject({ type: 'arrow', to: { x: 30, y: 40 } });
    expect(buildBrush([{ x: 1, y: 1 }], '#fff', 4)).toBeNull();
    expect(buildBrush([{ x: 1, y: 1 }, { x: 2, y: 2 }], '#fff', 4)?.points).toHaveLength(2);
    expect(buildText({ x: 5, y: 6 }, '   \n  ', '#fff', 36)).toBeNull();
    expect(buildText({ x: 5, y: 6 }, ' 注意\n第1行 ', '#fff', 36)).toMatchObject({ type: 'text', text: '注意\n第1行', fontSize: 36 });
    expect(buildMosaic({ x: 10, y: 10 }, { x: 0, y: 0 }, 20)).toMatchObject({ type: 'mosaic', x: 0, y: 0, w: 10, h: 10, block: 20 });
  });

  it('箭头头部几何与源像素换算', () => {
    const head = arrowHeadGeometry({ x: 0, y: 0 }, { x: 100, y: 0 }, 4);
    expect(head.tip).toEqual({ x: 100, y: 0 });
    expect(head.base).toEqual({ x: 84, y: 0 });
    expect(head.left.x).toBe(84);
    expect(head.right.x).toBe(84);
    expect(head.left.y).toBeCloseTo(8.8);
    expect(splitTextLines('a\nb')).toEqual(['a', 'b']);
    expect(effectiveStroke(4, 0.5)).toBe(8);
    expect(effectiveFontSize(0.5)).toBe(36);
    expect(effectiveMosaicBlock(0.5)).toBe(20);
    expect(effectiveMosaicBlock(10)).toBe(4);
  });
});

describe('history', () => {
  it('push/undo/redo 与重做栈清空', () => {
    const a = buildRect({ x: 0, y: 0 }, { x: 10, y: 10 }, '#fff', 4);
    const b = buildRect({ x: 5, y: 5 }, { x: 20, y: 20 }, '#fff', 4);
    let h = emptyHistory();
    h = pushAnnotation(h, a);
    h = pushAnnotation(h, b);
    expect(h.annotations).toHaveLength(2);
    h = undoHistory(h);
    expect(h.annotations).toEqual([a]);
    h = undoHistory(h);
    expect(h.annotations).toEqual([]);
    expect(undoHistory(h)).toBe(h);
    h = redoHistory(h);
    expect(h.annotations).toEqual([a]);
    h = pushAnnotation(h, b);
    expect(h.redoStack).toEqual([]);
    expect(h.annotations).toEqual([a, b]);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/screenshot/annotations.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 3: 实现 `annotations.ts`**

```ts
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/screenshot/annotations.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/screenshot/annotations.ts apps/web/src/screenshot/annotations.test.ts
git commit -m "feat(screenshot): 标注构造与撤销重做历史"
```

---

### Task 3: 合成渲染、马赛克与选区导出

**Files:**
- Create: `apps/web/src/screenshot/render.ts`
- Test: `apps/web/src/screenshot/render.test.ts`

**Interfaces:**
- Consumes: Task 1 `types.ts`、`geometry.ts` 的 `cropRect`、Task 2 `annotations.ts` 的 `arrowHeadGeometry`、`splitTextLines`
- Produces: `CanvasFactory`、`createHtmlCanvas`、`drawAnnotation`、`paintComposite`、`renderSelectionToCanvas`、`canvasToBlob`

- [ ] **Step 1: 写失败测试** `apps/web/src/screenshot/render.test.ts`

```ts
import { describe, expect, it, vi } from 'vitest';
import { buildArrow, buildMosaic, buildRect, buildText } from './annotations';
import { drawAnnotation, paintComposite, renderSelectionToCanvas, canvasToBlob } from './render';
import type { Annotation } from './types';

type FakeCtx = Record<string, unknown>;

function makeCtx() {
  const ctx: FakeCtx = {
    calls: [] as string[],
    clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(),
    beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), strokeRect: vi.fn(), stroke: vi.fn(),
    ellipse: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
    fillText: vi.fn(), imageSmoothingEnabled: true, lineWidth: 1, strokeStyle: '',
    fillStyle: '', font: '', textBaseline: '', lineCap: '', lineJoin: '',
  };
  return ctx;
}

function makeCanvasFactory(ctx: FakeCtx) {
  const canvases: Array<{ width: number; height: number; ctx: FakeCtx; toBlob: any }> = [];
  const createCanvas = ((w: number, h: number) => {
    const c = {
      width: w, height: h, ctx,
      getContext: () => ctx,
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['x'], { type: 'image/png' })),
    };
    canvases.push(c as never);
    return c as unknown as HTMLCanvasElement;
  }) as unknown as (w: number, h: number) => HTMLCanvasElement;
  return { createCanvas, canvases };
}

describe('render', () => {
  it('paintComposite 先画底图，再按 clip 裁剪依次画标注', () => {
    const ctx = makeCtx();
    const { createCanvas } = makeCanvasFactory(ctx);
    const canvas = { width: 200, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const anno = buildRect({ x: 10, y: 10 }, { x: 50, y: 40 }, '#F5222D', 4);
    paintComposite(canvas, { base: { fake: true } as unknown as CanvasImageSource, width: 200, height: 100, annotations: [anno], clip: { x: 5, y: 5, w: 60, h: 50 }, createCanvas });
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 200, 100);
    expect(ctx.drawImage).toHaveBeenCalledWith({ fake: true }, 0, 0, 200, 100);
    expect(ctx.rect).toHaveBeenCalledWith(5, 5, 60, 50);
    expect(ctx.clip).toHaveBeenCalled();
    expect(ctx.strokeRect).toHaveBeenCalledWith(10, 10, 40, 30);
    expect(ctx.lineWidth).toBe(4);
    expect(ctx.strokeStyle).toBe('#F5222D');
  });

  it('drawAnnotation 覆盖各标注类型（含文字多行与马赛克临时画布）', () => {
    const ctx = makeCtx();
    const { createCanvas, canvases } = makeCanvasFactory(ctx);
    const canvas = { width: 200, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const annos: Annotation[] = [
      buildArrow({ x: 0, y: 0 }, { x: 40, y: 0 }, '#fff', 4),
      buildText({ x: 1, y: 2 }, 'a\nb', '#fff', 20),
      buildMosaic({ x: 0, y: 0 }, { x: 40, y: 20 }, 10),
    ];
    for (const a of annos) drawAnnotation(ctx, canvas, a, createCanvas);
    expect(ctx.moveTo).toHaveBeenCalled();
    expect(ctx.fillText).toHaveBeenCalledWith('a', 1, 2);
    expect(ctx.fillText).toHaveBeenCalledWith('b', 1, 2 + 20 * 1.35);
    expect(canvases.some((c) => c.width === 4 && c.height === 2)).toBe(true); // ceil(40/10) x ceil(20/10)
    expect(ctx.imageSmoothingEnabled).toBe(false);
  });

  it('renderSelectionToCanvas 在完整合成后按取整选区裁剪输出', () => {
    const ctx = makeCtx();
    const { createCanvas, canvases } = makeCanvasFactory(ctx);
    const out = renderSelectionToCanvas({
      base: { fake: true } as unknown as CanvasImageSource,
      width: 200, height: 100,
      annotations: [],
      selection: { x: 10.4, y: 20.6, w: 50.2, h: 30.1 },
      createCanvas,
    });
    expect(canvases.map((c) => [c.width, c.height])).toEqual([[200, 100], [50, 30]]);
    expect(ctx.drawImage).toHaveBeenLastCalledWith(canvases[0], 10, 21, 50, 30, 0, 0, 50, 30);
    expect(out.width).toBe(50);
  });

  it('canvasToBlob 返回 PNG Blob，null 时 reject', async () => {
    const ok = { toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['ok'])) } as unknown as HTMLCanvasElement;
    expect((await canvasToBlob(ok)).size).toBe(2);
    const bad = { toBlob: (cb: (b: Blob | null) => void) => cb(null) } as unknown as HTMLCanvasElement;
    await expect(canvasToBlob(bad)).rejects.toThrow('toBlob failed');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/screenshot/render.test.ts`
Expected: FAIL — `render.ts` 不存在。

- [ ] **Step 3: 实现 `render.ts`**

```ts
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/screenshot/render.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/screenshot/render.ts apps/web/src/screenshot/render.test.ts
git commit -m "feat(screenshot): 合成渲染、马赛克与选区导出"
```

---

### Task 4: 取图适配层、剪贴板适配层与桌面桥类型

**Files:**
- Create: `apps/web/src/screenshot/capture.ts`
- Create: `apps/web/src/screenshot/clipboard.ts`
- Test: `apps/web/src/screenshot/capture.test.ts`
- Test: `apps/web/src/screenshot/clipboard.test.ts`
- Modify: `apps/web/src/kiosk/desktopBridge.ts`

**Interfaces:**
- Consumes: Task 1 `types.ts`
- Produces: `captureScreen()`、`createScreenCapture(envGetter)`、`captureErrorMessage(code)`、`writePngToClipboard(blobPromise)`、`createClipboardWriter(envGetter)`、`blobToDataUrl(blob)`、`ScreenshotCopyError`；`desktopBridge.ts` 增加 `captureScreen?` / `writeClipboardImage?` 与 `DesktopCaptureResult` 类型

- [ ] **Step 1: 写失败测试**

`apps/web/src/screenshot/capture.test.ts`：

```ts
import { describe, expect, it, vi } from 'vitest';
import { captureErrorMessage, createScreenCapture } from './capture';

function fakeStream() {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }], getVideoTracks: () => [{ stop }] } as unknown as MediaStream;
  return { stream, stop };
}

describe('captureScreen', () => {
  it('Web 非安全上下文直接返回 unsupported-insecure，不调用 getDisplayMedia', async () => {
    const getDisplayMedia = vi.fn();
    const capture = createScreenCapture(() => ({ secureContext: false, getDisplayMedia, grabFrame: vi.fn() }));
    await expect(capture()).resolves.toEqual({ ok: false, code: 'unsupported-insecure' });
    expect(getDisplayMedia).not.toHaveBeenCalled();
    expect(captureErrorMessage('unsupported-insecure')).toContain('HTTPS');
  });

  it('Web 成功时返回抓帧结果并停止所有 track', async () => {
    const { stream, stop } = fakeStream();
    const grabFrame = vi.fn().mockResolvedValue({ dataUrl: 'data:image/png;base64,AA', width: 800, height: 600 });
    const capture = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockResolvedValue(stream),
      grabFrame,
    }));
    await expect(capture()).resolves.toEqual({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 800, height: 600 } });
    expect(grabFrame).toHaveBeenCalledWith(stream);
    expect(stop).toHaveBeenCalled();
  });

  it('Web 抓帧异常也停止 track；NotAllowedError 归 cancelled', async () => {
    const a = fakeStream();
    const failed = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockResolvedValue(a.stream),
      grabFrame: vi.fn().mockRejectedValue(new Error('boom')),
    }));
    await expect(failed()).resolves.toEqual({ ok: false, code: 'failed' });
    expect(a.stop).toHaveBeenCalled();

    const b = fakeStream();
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const cancelled = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockRejectedValue(denied),
      grabFrame: vi.fn(),
    }));
    await expect(cancelled()).resolves.toEqual({ ok: false, code: 'cancelled' });
  });

  it('桌面桥：缺方法 → bridge-unavailable；透传结果与错误码', async () => {
    const missing = createScreenCapture(() => ({ bridge: { isDesktop: true, setStudentMode: vi.fn() } as never, secureContext: false, grabFrame: vi.fn() }));
    await expect(missing()).resolves.toEqual({ ok: false, code: 'bridge-unavailable' });

    const okBridge = { isDesktop: true as const, setStudentMode: vi.fn(), captureScreen: vi.fn().mockResolvedValue({ ok: true, dataUrl: 'data:image/png;base64,BB', width: 1440, height: 900 }) };
    const capture = createScreenCapture(() => ({ bridge: okBridge, secureContext: false, grabFrame: vi.fn() }));
    await expect(capture()).resolves.toEqual({ ok: true, screen: { dataUrl: 'data:image/png;base64,BB', width: 1440, height: 900 } });

    const deniedBridge = { isDesktop: true as const, setStudentMode: vi.fn(), captureScreen: vi.fn().mockResolvedValue({ ok: false, code: 'permission-denied' }) };
    const denied = createScreenCapture(() => ({ bridge: deniedBridge, secureContext: false, grabFrame: vi.fn() }));
    await expect(denied()).resolves.toEqual({ ok: false, code: 'permission-denied' });
    expect(captureErrorMessage('permission-denied')).toContain('屏幕录制');
  });
});
```

`apps/web/src/screenshot/clipboard.test.ts`：

```ts
import { describe, expect, it, vi } from 'vitest';
import { createClipboardWriter, ScreenshotCopyError } from './clipboard';

describe('clipboard writer', () => {
  it('Web 在构造函数返回前同步构造 ClipboardItem 并发起 write（Safari 要求）', async () => {
    let resolveBlob!: (b: Blob) => void;
    const blobPromise = new Promise<Blob>((resolve) => { resolveBlob = resolve; });
    const itemCtor = vi.fn((items: Record<string, Promise<Blob>>) => items as never);
    const write = vi.fn().mockResolvedValue(undefined);
    const writer = createClipboardWriter(() => ({ ClipboardItemCtor: itemCtor as never, write }));
    const writePromise = writer(blobPromise);
    // 此时 blobPromise 尚未 resolve，但 write 必须已被同步调用
    expect(itemCtor).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(itemCtor.mock.calls[0][0]['image/png']).toBe(blobPromise);
    resolveBlob(new Blob(['x'], { type: 'image/png' }));
    await expect(writePromise).resolves.toBeUndefined();
  });

  it('Web 缺 API 或 write reject 抛 ScreenshotCopyError', async () => {
    const noApi = createClipboardWriter(() => ({}));
    await expect(noApi(Promise.resolve(new Blob()))).rejects.toBeInstanceOf(ScreenshotCopyError);
    const fail = createClipboardWriter(() => ({
      ClipboardItemCtor: vi.fn() as never,
      write: vi.fn().mockRejectedValue(new Error('denied')),
    }));
    await expect(fail(Promise.resolve(new Blob()))).rejects.toThrow('复制失败：浏览器未允许写入剪贴板');
  });

  it('Electron 走桥：blob → dataURL → writeClipboardImage；{ok:false} 抛错', async () => {
    const bridge = { isDesktop: true as const, setStudentMode: vi.fn(), writeClipboardImage: vi.fn().mockResolvedValue({ ok: true }) };
    const blobToDataUrl = vi.fn().mockResolvedValue('data:image/png;base64,CC');
    const ok = createClipboardWriter(() => ({ bridge, blobToDataUrl }));
    await expect(ok(Promise.resolve(new Blob()))).resolves.toBeUndefined();
    expect(blobToDataUrl).toHaveBeenCalled();
    expect(bridge.writeClipboardImage).toHaveBeenCalledWith('data:image/png;base64,CC');

    bridge.writeClipboardImage.mockResolvedValue({ ok: false });
    const failed = createClipboardWriter(() => ({ bridge, blobToDataUrl }));
    await expect(failed(Promise.resolve(new Blob()))).rejects.toThrow('复制失败，请重试');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/screenshot/capture.test.ts src/screenshot/clipboard.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 3: 修改 `desktopBridge.ts` 并实现 `capture.ts` / `clipboard.ts`**

`apps/web/src/kiosk/desktopBridge.ts`（仅改类型声明与导出类型，保留现有全部函数与注释）：

```ts
export type DesktopCaptureResult =
  | { ok: true; dataUrl: string; width: number; height: number }
  | { ok: false; code: 'permission-denied' | 'empty' | 'forbidden' | 'too-large' | 'error'; message?: string };

/** preload 经 `contextBridge` 暴露的接口（见 `apps/desktop/preload.js`）。 */
export interface K12DesktopBridge {
  /** 驱动主进程进/出 kiosk。渲染层是唯一发起方。**语义是「学生模式」，与锁定窗口无关**。 */
  setStudentMode: (on: boolean) => void;
  isDesktop: true;
  /** 截图窄接口（2026-12-19）：主进程校验 sender+origin，取当前显示器 PNG。 */
  captureScreen?: () => Promise<DesktopCaptureResult>;
  /** 截图窄接口：只接受 PNG data URL，主进程校验后写入系统剪贴板。 */
  writeClipboardImage?: (dataUrl: string) => Promise<{ ok: boolean }>;
}
```

`apps/web/src/screenshot/capture.ts`：

```ts
import type { K12DesktopBridge } from '@/kiosk/desktopBridge';
import type { CaptureErrorCode, CaptureOutcome, CapturedScreen } from './types';

export interface ScreenCaptureEnv {
  bridge?: K12DesktopBridge;
  secureContext: boolean;
  getDisplayMedia?: (constraints?: MediaStreamConstraints) => Promise<MediaStream>;
  grabFrame: (stream: MediaStream) => Promise<CapturedScreen>;
}

async function grabScreenFrame(stream: MediaStream): Promise<CapturedScreen> {
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('no video track');
  let bitmap: ImageBitmap | null = null;
  const ImageCaptureCtor = (window as unknown as {
    ImageCapture?: new (t: MediaStreamTrack) => { grabFrame: () => Promise<ImageBitmap> };
  }).ImageCapture;
  if (ImageCaptureCtor) {
    try {
      bitmap = await new ImageCaptureCtor(track).grabFrame();
    } catch {
      bitmap = null;
    }
  }
  if (!bitmap) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    try {
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('video metadata failed'));
      });
      await video.play();
      await new Promise<void>((resolve) => {
        const rvfc = (video as unknown as { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
        if (rvfc) {
          const timer = setTimeout(resolve, 300);
          rvfc.call(video, () => { clearTimeout(timer); resolve(); });
        } else {
          setTimeout(resolve, 50);
        }
      });
      if (!video.videoWidth || !video.videoHeight) throw new Error('empty video frame');
      bitmap = await createImageBitmap(video);
    } finally {
      video.pause();
      video.srcObject = null;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close?.();
    throw new Error('no 2d context');
  }
  ctx.drawImage(bitmap, 0, 0);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close?.();
  return { dataUrl: canvas.toDataURL('image/png'), width, height };
}

function defaultEnv(): ScreenCaptureEnv {
  const bridge = typeof window !== 'undefined' ? window.k12Desktop : undefined;
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  const getDisplayMedia = media && typeof media.getDisplayMedia === 'function'
    ? media.getDisplayMedia.bind(media)
    : undefined;
  return {
    bridge,
    secureContext: typeof window !== 'undefined' && window.isSecureContext === true,
    getDisplayMedia: getDisplayMedia as ScreenCaptureEnv['getDisplayMedia'],
    grabFrame: grabScreenFrame,
  };
}

export function createScreenCapture(getEnv: () => ScreenCaptureEnv = defaultEnv) {
  return async function captureScreen(): Promise<CaptureOutcome> {
    const env = getEnv();
    if (env.bridge) {
      if (typeof env.bridge.captureScreen !== 'function') return { ok: false, code: 'bridge-unavailable' };
      try {
        const result = await env.bridge.captureScreen();
        if (!result) return { ok: false, code: 'failed' };
        if (result.ok) {
          return { ok: true, screen: { dataUrl: result.dataUrl, width: result.width, height: result.height } };
        }
        const code: CaptureErrorCode = result.code === 'permission-denied' || result.code === 'too-large'
          ? result.code
          : 'failed';
        return { ok: false, code };
      } catch {
        return { ok: false, code: 'failed' };
      }
    }
    if (!env.secureContext || !env.getDisplayMedia) return { ok: false, code: 'unsupported-insecure' };
    let stream: MediaStream | null = null;
    try {
      // 必须同步调用 getDisplayMedia（在任何 await 之前），保留用户手势激活。
      const pending = env.getDisplayMedia({ video: { displaySurface: 'monitor' } as MediaTrackConstraints, audio: false });
      stream = await pending;
      const screen = await env.grabFrame(stream);
      return { ok: true, screen };
    } catch (err) {
      const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
      if (name === 'NotAllowedError' || name === 'AbortError') return { ok: false, code: 'cancelled' };
      return { ok: false, code: 'failed' };
    } finally {
      if (stream) {
        try {
          stream.getTracks().forEach((track) => track.stop());
        } catch {
          /* 清理失败不影响结果 */
        }
      }
    }
  };
}

export const captureScreen = createScreenCapture();

export function captureErrorMessage(code: CaptureErrorCode): string {
  if (code === 'unsupported-insecure') return '当前浏览器环境需通过 HTTPS 或 localhost 访问才能截屏，请使用 PC App';
  if (code === 'bridge-unavailable') return '桌面端截图功能未就绪，请重启 PC App';
  if (code === 'permission-denied') return '无法截屏：请在系统设置 → 隐私与安全性 → 屏幕录制中允许本应用，然后重试';
  if (code === 'too-large') return '截屏图片过大，无法复制到剪贴板';
  return '截屏失败，请重试';
}
```

`apps/web/src/screenshot/clipboard.ts`：

```ts
import type { K12DesktopBridge } from '@/kiosk/desktopBridge';

export class ScreenshotCopyError extends Error {}

type ClipboardItemCtor = new (items: Record<string, Blob | Promise<Blob>>) => ClipboardItem;

export interface ClipboardEnv {
  bridge?: K12DesktopBridge;
  ClipboardItemCtor?: ClipboardItemCtor;
  write?: (items: ClipboardItem[]) => Promise<void>;
  blobToDataUrl?: (blob: Blob) => Promise<string>;
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read blob failed'));
    reader.readAsDataURL(blob);
  });
}

function defaultEnv(): ClipboardEnv {
  const bridge = typeof window !== 'undefined' ? window.k12Desktop : undefined;
  if (bridge) return { bridge, blobToDataUrl };
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  const ClipboardItemCtor = typeof ClipboardItem !== 'undefined'
    ? (ClipboardItem as unknown as ClipboardItemCtor)
    : undefined;
  const write = clipboard && typeof clipboard.write === 'function'
    ? clipboard.write.bind(clipboard) as ClipboardEnv['write']
    : undefined;
  return { ClipboardItemCtor, write };
}

export function createClipboardWriter(getEnv: () => ClipboardEnv = defaultEnv) {
  return function writePngToClipboard(blobPromise: Promise<Blob>): Promise<void> {
    const env = getEnv();
    if (env.bridge) {
      const bridge = env.bridge;
      if (typeof bridge.writeClipboardImage !== 'function') {
        return Promise.reject(new ScreenshotCopyError('复制失败，请重试'));
      }
      const toDataUrl = env.blobToDataUrl ?? blobToDataUrl;
      return (async () => {
        try {
          const blob = await blobPromise;
          const dataUrl = await toDataUrl(blob);
          const result = await bridge.writeClipboardImage!(dataUrl);
          if (!result || result.ok !== true) throw new ScreenshotCopyError('复制失败，请重试');
        } catch (err) {
          if (err instanceof ScreenshotCopyError) throw err;
          throw new ScreenshotCopyError('复制失败，请重试');
        }
      })();
    }
    // Web：必须在本函数同步调用栈内构造 ClipboardItem 并调用 write（Safari 的 transient activation 要求）。
    if (!env.write || !env.ClipboardItemCtor) {
      return Promise.reject(new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板'));
    }
    try {
      const item = new env.ClipboardItemCtor({ 'image/png': blobPromise });
      const pending = env.write([item]);
      return pending.then(undefined, () => {
        throw new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板');
      });
    } catch {
      return Promise.reject(new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板'));
    }
  };
}

export const writePngToClipboard = createClipboardWriter();
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/screenshot/capture.test.ts src/screenshot/clipboard.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/kiosk/desktopBridge.ts apps/web/src/screenshot/capture.ts apps/web/src/screenshot/clipboard.ts apps/web/src/screenshot/capture.test.ts apps/web/src/screenshot/clipboard.test.ts
git commit -m "feat(screenshot): 取图与剪贴板适配层（Safari 同步 ClipboardItem）"
```

---

### Task 5: 常驻键盘接管 `keyGuard`

**Files:**
- Create: `apps/web/src/screenshot/keyGuard.ts`
- Test: `apps/web/src/screenshot/keyGuard.test.ts`

**Interfaces:**
- Consumes: 无
- Produces: `ScreenshotKeyHandlers`（`isOpen` / `onStart` / `onOverlayKey` / `onTextCommit` / `onTextCancel` / `onTab`）、`isScreenshotHotkey`、`installScreenshotKeyGuard(): () => void`、`registerScreenshotKeyHandlers(next): () => void`

- [ ] **Step 1: 写失败测试** `apps/web/src/screenshot/keyGuard.test.ts`

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installScreenshotKeyGuard, registerScreenshotKeyHandlers, type ScreenshotKeyHandlers } from './keyGuard';

function keyEvent(init: Partial<KeyboardEventInit> & { key: string; code?: string }) {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
}

describe('keyGuard', () => {
  let removeGuard: () => void;
  let unregister: () => void;
  let handlers: ScreenshotKeyHandlers;

  beforeEach(() => {
    handlers = {
      isOpen: vi.fn(() => false),
      onStart: vi.fn(),
      onOverlayKey: vi.fn(),
      onTextCommit: vi.fn(),
      onTextCancel: vi.fn(),
      onTab: vi.fn(),
    };
    removeGuard = installScreenshotKeyGuard();
    unregister = registerScreenshotKeyHandlers(handlers);
  });

  afterEach(() => {
    unregister();
    removeGuard();
    document.body.innerHTML = '';
  });

  it('空闲态命中 Ctrl/Cmd+Shift+X：阻止默认、阻止后续监听、调用 onStart；忽略 repeat', () => {
    const latePage = vi.fn();
    window.addEventListener('keydown', latePage, true);
    const e = keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(latePage).not.toHaveBeenCalled();
    expect(handlers.onStart).toHaveBeenCalledTimes(1);

    window.dispatchEvent(keyEvent({ key: 'x', code: 'KeyX', metaKey: true, shiftKey: true, repeat: true }));
    expect(handlers.onStart).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', latePage, true);
  });

  it('未注册回调时热键静默忽略（不 preventDefault）', () => {
    unregister();
    const e = keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(handlers.onStart).not.toHaveBeenCalled();
  });

  it('打开期间阻断页面捕获监听与 overlay 内 DOM/React 监听，所有键交 onOverlayKey', () => {
    handlers.isOpen = () => true;
    const pageCapture = vi.fn();
    window.addEventListener('keydown', pageCapture, true);
    const button = document.createElement('button');
    const buttonListener = vi.fn();
    button.addEventListener('keydown', buttonListener);
    document.body.appendChild(button);
    const e = keyEvent({ key: 'a' });
    button.dispatchEvent(e);
    expect(pageCapture).not.toHaveBeenCalled();
    expect(buttonListener).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
    expect(handlers.onOverlayKey).toHaveBeenCalledWith(e);
    window.removeEventListener('keydown', pageCapture, true);
  });

  it('文字输入框：普通键不 preventDefault 且不调 onOverlayKey；Enter 提交、Shift+Enter 换行、组合态不提交；Esc 取消；Tab 焦点', () => {
    handlers.isOpen = () => true;
    const wrap = document.createElement('div');
    wrap.setAttribute('data-screenshot-text-input', 'true');
    const textarea = document.createElement('textarea');
    wrap.appendChild(textarea);
    document.body.appendChild(wrap);
    const textareaListener = vi.fn();
    textarea.addEventListener('keydown', textareaListener);

    const letter = keyEvent({ key: 'a' });
    textarea.dispatchEvent(letter);
    expect(letter.defaultPrevented).toBe(false);
    expect(textareaListener).not.toHaveBeenCalled();
    expect(handlers.onOverlayKey).not.toHaveBeenCalled();

    const enter = keyEvent({ key: 'Enter' });
    textarea.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(handlers.onTextCommit).toHaveBeenCalledTimes(1);

    const shiftEnter = keyEvent({ key: 'Enter', shiftKey: true });
    textarea.dispatchEvent(shiftEnter);
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(handlers.onTextCommit).toHaveBeenCalledTimes(1);

    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    textarea.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    expect(handlers.onTextCommit).toHaveBeenCalledTimes(1);

    const esc = keyEvent({ key: 'Escape' });
    textarea.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(handlers.onTextCancel).toHaveBeenCalledTimes(1);

    const tab = keyEvent({ key: 'Tab' });
    textarea.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(handlers.onTab).toHaveBeenCalledWith(1, true);

    const shiftTab = keyEvent({ key: 'Tab', shiftKey: true });
    textarea.dispatchEvent(shiftTab);
    expect(handlers.onTab).toHaveBeenLastCalledWith(-1, true);
  });

  it('StrictMode 式双注册/清理幂等；Tab 非文字目标 prevented 并交 onTab', () => {
    handlers.isOpen = () => true;
    const h2 = { ...handlers, onOverlayKey: vi.fn() };
    const cleanup2 = registerScreenshotKeyHandlers(h2);
    unregister(); // 旧 cleanup 不得清掉新注册
    const div = document.createElement('div');
    document.body.appendChild(div);
    const tab = keyEvent({ key: 'Tab' });
    div.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(h2.onTab).toHaveBeenCalledWith(1, false);
    cleanup2();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/screenshot/keyGuard.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 3: 实现 `keyGuard.ts`**

```ts
export interface ScreenshotKeyHandlers {
  /** 截图层生命周期非 idle（capturing/editing/copying）时为 true。 */
  isOpen: () => boolean;
  onStart: () => void;
  /** 非文字输入目标的键（keyGuard 已 stopImmediatePropagation + preventDefault；Tab 已单独走 onTab）。 */
  onOverlayKey: (event: KeyboardEvent) => void;
  onTextCommit: () => void;
  onTextCancel: () => void;
  onTab: (direction: 1 | -1, fromTextInput: boolean) => void;
}

let handlers: ScreenshotKeyHandlers | null = null;
let removeListener: (() => void) | null = null;

export function isScreenshotHotkey(e: KeyboardEvent): boolean {
  if (e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return false;
  return e.code === 'KeyX' || e.key.toLowerCase() === 'x';
}

function isInTextInput(target: EventTarget | null): boolean {
  return Boolean(
    target && typeof target === 'object' && 'closest' in target
      && (target as Element).closest('[data-screenshot-text-input]'),
  );
}

function handleKeydown(e: KeyboardEvent): void {
  if (!handlers) return;
  if (!handlers.isOpen()) {
    if (isScreenshotHotkey(e)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      handlers.onStart();
    }
    return;
  }
  // 打开态：先阻断同目标后续监听、document/window 冒泡、目标节点和 React root；DOM/React 层收不到本次 keydown。
  e.stopImmediatePropagation();
  if (isInTextInput(e.target)) {
    if (e.key === 'Tab') {
      e.preventDefault();
      handlers.onTab(e.shiftKey ? -1 : 1, true);
      return;
    }
    const composing = e.isComposing || e.keyCode === 229;
    if (composing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handlers.onTextCommit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      handlers.onTextCancel();
      return;
    }
    // 其余键不 preventDefault：字符输入 / Shift+Enter / 输入法 / 原生编辑键走浏览器默认动作。
    return;
  }
  e.preventDefault();
  if (e.key === 'Tab') {
    handlers.onTab(e.shiftKey ? -1 : 1, false);
    return;
  }
  handlers.onOverlayKey(e);
}

/**
 * 在 main.tsx 渲染前调用一次。幂等；应用里常驻不卸载。
 * 返回值仅供测试清理（app 代码忽略返回值）。
 */
export function installScreenshotKeyGuard(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (removeListener) return removeListener;
  const listener = (e: KeyboardEvent) => handleKeydown(e);
  window.addEventListener('keydown', listener, true);
  const remove = () => {
    window.removeEventListener('keydown', listener, true);
    if (removeListener === remove) removeListener = null;
  };
  removeListener = remove;
  return remove;
}

export function registerScreenshotKeyHandlers(next: ScreenshotKeyHandlers): () => void {
  handlers = next;
  return () => {
    if (handlers === next) handlers = null;
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/screenshot/keyGuard.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/screenshot/keyGuard.ts apps/web/src/screenshot/keyGuard.test.ts
git commit -m "feat(screenshot): 常驻 window 捕获键盘接管 keyGuard"
```

---

### Task 6: 截图编辑层 `<ScreenshotOverlay>`

**Files:**
- Create: `apps/web/src/screenshot/ScreenshotOverlay.tsx`
- Test: `apps/web/src/screenshot/ScreenshotOverlay.test.tsx`

**Interfaces:**
- Consumes: Task 1–5 的全部模块（`types` / `geometry` / `annotations` / `render` / `ScreenshotKeyApi` 定义在本文件导出给 Host）
- Produces: `ScreenshotOverlayProps`、`ScreenshotKeyApi`、`ScreenshotOverlay`

- [ ] **Step 1: 写失败测试** `apps/web/src/screenshot/ScreenshotOverlay.test.tsx`

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { ScreenshotOverlay, type ScreenshotKeyApi } from './ScreenshotOverlay';

class FakeImage {
  onload: (() => void) | null = null;
  width = 2000;
  height = 1000;
  set src(_v: string) { queueMicrotask(() => this.onload?.()); }
}

const fakeCtx = {
  clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(),
  beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), strokeRect: vi.fn(), stroke: vi.fn(),
  ellipse: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
  fillText: vi.fn(), imageSmoothingEnabled: true, lineWidth: 1, strokeStyle: '', fillStyle: '',
  font: '', textBaseline: '', lineCap: '', lineJoin: '',
};

beforeEach(() => {
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('PointerEvent', class PointerEventPolyfill extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  });
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 500, configurable: true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['x'], { type: 'image/png' })));
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const SCREEN = { dataUrl: 'data:image/png;base64,AA', width: 2000, height: 1000 };

function setup() {
  const apiRef = createRef<ScreenshotKeyApi>();
  const onComplete = vi.fn();
  const onCancel = vi.fn();
  const view = render(<ScreenshotOverlay screen={SCREEN} copying={false} apiRef={apiRef} onComplete={onComplete} onCancel={onCancel} />);
  return { ...view, apiRef, onComplete, onCancel };
}

async function waitReady(container: HTMLElement) {
  await waitFor(() => expect((container.querySelector('canvas') as HTMLCanvasElement)?.width).toBe(2000));
}

function dragSelect(container: HTMLElement) {
  const stage = container.querySelector('[data-screenshot-stage]')!;
  fireEvent.pointerDown(stage, { clientX: 100, clientY: 50, pointerId: 1 });
  fireEvent.pointerMove(stage, { clientX: 300, clientY: 200, pointerId: 1 });
  fireEvent.pointerUp(stage, { clientX: 300, clientY: 200, pointerId: 1 });
}

describe('ScreenshotOverlay', () => {
  it('拖选显示源像素尺寸与工具栏；Esc/Enter 分别取消与完成', async () => {
    const { container, apiRef, onComplete, onCancel } = setup();
    await waitReady(container);
    dragSelect(container);
    expect(container.textContent).toContain('400 × 300');
    expect(container.querySelector('[data-screenshot-toolbar]')).toBeTruthy();
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onCancel).toHaveBeenCalled();
    apiRef.current!.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
    const canvas = onComplete.mock.calls[0][0] as HTMLCanvasElement;
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(300);
  });

  it('矩形工具可添加标注、撤销/重做按钮状态变化', async () => {
    const { container, getByLabelText } = setup();
    await waitReady(container);
    dragSelect(container);
    const undoBtn = getByLabelText('撤销') as HTMLButtonElement;
    const redoBtn = getByLabelText('重做') as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(true);
    fireEvent.click(getByLabelText('矩形'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 150, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(stage, { clientX: 250, clientY: 160, pointerId: 2 });
    fireEvent.pointerUp(stage, { clientX: 250, clientY: 160, pointerId: 2 });
    expect(undoBtn.disabled).toBe(false);
    fireEvent.click(undoBtn);
    expect(undoBtn.disabled).toBe(true);
    expect(redoBtn.disabled).toBe(false);
    fireEvent.click(redoBtn);
    expect(undoBtn.disabled).toBe(false);
  });

  it('文字工具经 apiRef 回调提交/取消（不依赖 DOM 键盘事件）', async () => {
    const { container, getByLabelText, apiRef } = setup();
    await waitReady(container);
    dragSelect(container);
    fireEvent.click(getByLabelText('文字'));
    const stage = container.querySelector('[data-screenshot-stage]')!;
    fireEvent.pointerDown(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    fireEvent.pointerUp(stage, { clientX: 180, clientY: 120, pointerId: 3 });
    const textarea = container.querySelector('[data-screenshot-text-input]') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    fireEvent.change(textarea, { target: { value: '注意' } });
    apiRef.current!.commitText();
    await waitFor(() => expect(container.querySelector('[data-screenshot-text-input]')).toBeNull());
    expect((getByLabelText('撤销') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.pointerDown(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    fireEvent.pointerUp(stage, { clientX: 200, clientY: 130, pointerId: 4 });
    apiRef.current!.cancelText();
    await waitFor(() => expect(container.querySelector('[data-screenshot-text-input]')).toBeNull());
  });

  it('窗口 resize 后源像素选区不变；focusNext 在层内循环焦点', async () => {
    const { container, apiRef } = setup();
    await waitReady(container);
    dragSelect(container);
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(container.textContent).toContain('400 × 300'));

    const outside = document.createElement('button');
    outside.textContent = 'outside';
    document.body.appendChild(outside);
    for (let i = 0; i < 6; i += 1) {
      apiRef.current!.focusNext(1, false);
      expect(container.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(outside);
    }
    apiRef.current!.focusNext(-1, false);
    expect(container.contains(document.activeElement)).toBe(true);
    outside.remove();
  });
});
```

注：焦点环路由 Host 把 keyGuard 的 `onTab` 转发到 `apiRef.focusNext`，keyGuard 本身的回调口径在 Task 5 已测。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/screenshot/ScreenshotOverlay.test.tsx`
Expected: FAIL — 组件不存在。

- [ ] **Step 3: 实现 `ScreenshotOverlay.tsx`**

```tsx
import {
  useCallback, useEffect, useMemo, useRef, useState,
  type MutableRefObject, type PointerEvent as ReactPointerEvent,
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

interface Props {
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

export function ScreenshotOverlay({ screen, copying, apiRef, onComplete, onCancel }: Props) {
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

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const draftRef = useRef<Annotation | null>(null);
  const minSel = minSelectionSize(fit.scale);
  const stroke = effectiveStroke(STROKE_WIDTHS[strokeKey], fit.scale);
  const tapSource = sourceThreshold(TAP_CSS_PX, fit.scale);
  const clickSource = sourceThreshold(SELECT_CLICK_CSS_PX, fit.scale);
  const updateDraft = useCallback((next: Annotation | null) => {
    draftRef.current = next;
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
      draftRef.current = null;
      setDraft(null);
      setTextEdit(null);
    };
    window.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    ro?.observe(document.documentElement);
    return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); };
  }, []);

  useEffect(() => { rootRef.current?.focus(); }, []);

  const toSource = (clientX: number, clientY: number): Point => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return pointerToSource(clientX, clientY, { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, screen.width, screen.height);
  };

  const commitText = useCallback(() => {
    const edit = latest.current.textEdit;
    if (!edit) return;
    const anno = buildText(edit.point, edit.value, latest.current.color, effectiveFontSize(latest.current.fit.scale));
    setTextEdit(null);
    if (anno) setHistory((prev) => pushAnnotation(prev, anno));
  }, []);

  const cancelText = useCallback(() => { setTextEdit(null); }, []);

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

  const doUndo = () => setHistory((prev) => undoHistory(prev));
  const doRedo = () => setHistory((prev) => redoHistory(prev));

  const handleKey = useCallback((e: KeyboardEvent) => {
    const cur = latest.current;
    if (cur.copying) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') { onCancel(); return; }
    if (e.key === 'Enter') { finish(); return; }
    if (mod && key === 'c') { finish(); return; }
    if (mod && key === 'z') { if (e.shiftKey) setHistory((prev) => redoHistory(prev)); else setHistory((prev) => undoHistory(prev)); return; }
    if (mod && key === 'y') { setHistory((prev) => redoHistory(prev)); }
  }, [finish, onCancel]);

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
    const target = e.target as HTMLElement;
    if (target.closest('[data-screenshot-text-input]')) return;
    if (textEdit) { commitText(); return; }
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    const p = toSource(e.clientX, e.clientY);
    const handleAttr = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as HandleId | undefined;
    const cur = latest.current;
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
    const p = toSource(e.clientX, e.clientY);
    const cur = latest.current;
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
    const g = gestureRef.current;
    gestureRef.current = null;
    if (!g) return;
    if (g.kind === 'shape') {
      const p = toSource(e.clientX, e.clientY);
      const finalDraft = draftRef.current;
      if (finalDraft) {
        const moved = Math.max(Math.abs(p.x - g.start.x), Math.abs(p.y - g.start.y));
        const valid = g.tool === 'brush' ? g.points.length >= 2 : moved >= tapSource;
        if (valid) setHistory((prev) => pushAnnotation(prev, finalDraft));
      }
      updateDraft(null);
    }
  };

  const onStagePointerCancel = () => { gestureRef.current = null; updateDraft(null); };

  const selCss = selection ? {
    left: sourceToCss({ x: selection.x, y: selection.y }, fit, screen.width, screen.height),
    width: (selection.w / screen.width) * fit.cssWidth,
    height: (selection.h / screen.height) * fit.cssHeight,
  } : null;

  const toolbarPos = selCss ? (() => {
    const centerX = selCss.left.x + selCss.width / 2;
    const left = Math.min(Math.max(centerX, 190), Math.max(190, viewport.w - 190));
    const below = selCss.left.y + selCss.height + 8;
    const top = below + 56 <= viewport.h ? below : Math.max(8, selCss.left.y - 56);
    return { left, top };
  })() : null;

  const textCss = textEdit ? sourceToCss(textEdit.point, fit, screen.width, screen.height) : null;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-screenshot-overlay
      className="fixed inset-0 z-[999] bg-black outline-none select-none"
      style={{ touchAction: 'none' }}
    >
      <div
        data-screenshot-stage
        className="absolute inset-0 cursor-crosshair"
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerCancel}
        onDoubleClick={() => { if (!latest.current.textEdit && latest.current.selection) finish(); }}
      >
        <canvas
          ref={canvasRef}
          style={{
            position: 'absolute',
            left: fit.left,
            top: fit.top,
            width: fit.cssWidth,
            height: fit.cssHeight,
            cursor: !selection ? 'crosshair' : tool === 'select' ? 'default' : 'crosshair',
          }}
        />
        {selCss && (
          <>
            <div
              className="pointer-events-none absolute"
              style={{
                left: selCss.left.x, top: selCss.left.y, width: selCss.width, height: selCss.height,
                boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)', border: '1px solid #FF6B35',
              }}
            />
            <div
              data-testid="selection-size-label"
              className="pointer-events-none absolute rounded bg-black/75 px-1.5 py-0.5 text-[11px] leading-4 text-white"
              style={{ left: selCss.left.x, top: Math.max(0, selCss.left.y - 22) }}
            >
              {dimensionLabel(selection!)}
            </div>
            {HANDLE_IDS.map((id) => {
              const pos = HANDLE_POS[id];
              return (
                <div
                  key={id}
                  data-handle={id}
                  className="absolute h-2 w-2 rounded-sm border border-[#FF6B35] bg-white"
                  style={{
                    left: selCss.left.x + selCss.width * pos.l - 4,
                    top: selCss.left.y + selCss.height * pos.t - 4,
                    cursor: pos.cursor,
                    touchAction: 'none',
                  }}
                />
              );
            })}
          </>
        )}
        {textEdit && textCss && (
          <textarea
            data-screenshot-text-input="true"
            autoFocus
            value={textEdit.value}
            onChange={(e) => setTextEdit((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
            style={{
              position: 'absolute', left: textCss.x, top: textCss.y, fontSize: 18,
              color, background: 'rgba(0,0,0,0.65)', border: '1px dashed #FF6B35', padding: '2px 4px',
              minWidth: 120, outline: 'none', resize: 'none', lineHeight: 1.35,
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
          data-screenshot-toolbar
          className="absolute z-[1000] flex -translate-x-1/2 items-center gap-1 rounded-lg border border-white/10 bg-[#1F1F1F] px-2 py-1.5 text-white shadow-xl"
          style={{ left: toolbarPos.left, top: toolbarPos.top }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {TOOL_BUTTONS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-label={t.label}
              title={t.label}
              aria-pressed={tool === t.id}
              onClick={() => setTool(t.id)}
              className={`flex h-8 w-8 items-center justify-center rounded ${tool === t.id ? 'bg-[#FF6B35] text-white' : 'text-white/85 hover:bg-white/10'}`}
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
              onClick={() => setColor(c)}
              className={`h-5 w-5 rounded-full border ${color === c ? 'border-white ring-2 ring-white/60' : 'border-white/30'}`}
              style={{ background: c }}
            />
          ))}
          <span className="mx-1 h-5 w-px bg-white/15" />
          {(Object.keys(STROKE_WIDTHS) as StrokeKey[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-label={`线宽 ${k}`}
              aria-pressed={strokeKey === k}
              onClick={() => setStrokeKey(k)}
              className={`flex h-8 w-7 items-center justify-center rounded ${strokeKey === k ? 'bg-white/20' : 'hover:bg-white/10'}`}
            >
              <span className="rounded-full bg-white" style={{ width: STROKE_WIDTHS[k] + 2, height: STROKE_WIDTHS[k] + 2 }} />
            </button>
          ))}
          <span className="mx-1 h-5 w-px bg-white/15" />
          <button type="button" aria-label="撤销" title="撤销" disabled={history.undoStack.length === 0} onClick={doUndo} className="flex h-8 w-8 items-center justify-center rounded text-white/85 hover:bg-white/10 disabled:opacity-35">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3" /></svg>
          </button>
          <button type="button" aria-label="重做" title="重做" disabled={history.redoStack.length === 0} onClick={doRedo} className="flex h-8 w-8 items-center justify-center rounded text-white/85 hover:bg-white/10 disabled:opacity-35">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3" /></svg>
          </button>
          <span className="mx-1 h-5 w-px bg-white/15" />
          <button type="button" aria-label="取消截图" title="取消截图" onClick={onCancel} className="h-8 rounded px-3 text-sm text-white/85 hover:bg-white/10">取消</button>
          <button type="button" aria-label="完成截图" title="完成截图" disabled={copying} onClick={finish} className="h-8 rounded bg-[#FF6B35] px-3 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
            {copying ? '复制中…' : '完成'}
          </button>
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/screenshot/ScreenshotOverlay.test.tsx`
Expected: PASS。若 jsdom 不支持 `PointerEvent`，在测试文件顶部加 `class PointerEvent extends MouseEvent { pointerId = 1; constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; } } vi.stubGlobal('PointerEvent', PointerEvent);` 后重跑。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/screenshot/ScreenshotOverlay.tsx apps/web/src/screenshot/ScreenshotOverlay.test.tsx
git commit -m "feat(screenshot): 截图悬浮层（选区/标注/文字/马赛克/工具栏）"
```

---

### Task 7: 根级宿主 `ScreenshotHost`、挂载与 Toast 层级

**Files:**
- Create: `apps/web/src/screenshot/ScreenshotHost.tsx`
- Create: `apps/web/src/screenshot/ScreenshotHost.test.tsx`
- Create: `apps/web/src/components/base/Toast.test.tsx`
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/main.tsx`
- Modify: `apps/web/src/components/base/Toast.tsx`

**Interfaces:**
- Consumes: Task 4–6 的 `captureScreen` / `captureErrorMessage` / `writePngToClipboard` / `ScreenshotCopyError` / `installScreenshotKeyGuard` / `registerScreenshotKeyHandlers` / `ScreenshotOverlay` / `ScreenshotKeyApi` / `canvasToBlob`
- Produces: `ScreenshotHost` 组件；`App` 根挂载；`main.tsx` 在渲染前安装 keyGuard

- [ ] **Step 1: 写失败测试**

`apps/web/src/screenshot/ScreenshotHost.test.tsx`：

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { captureScreen } from './capture';
import { ScreenshotCopyError, writePngToClipboard } from './clipboard';
import { ScreenshotHost } from './ScreenshotHost';
import { installScreenshotKeyGuard } from './keyGuard';
import { ToastContainer } from '@/components/base/Toast';

vi.mock('./capture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./capture')>()),
  captureScreen: vi.fn(),
}));
vi.mock('./clipboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./clipboard')>()),
  writePngToClipboard: vi.fn(),
}));
vi.mock('./ScreenshotOverlay', () => ({
  ScreenshotOverlay: ({ apiRef, onComplete, onCancel }: any) => {
    const canvas = { toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })) } as unknown as HTMLCanvasElement;
    apiRef.current = {
      handleKey: (e: KeyboardEvent) => { if (e.key === 'Enter') onComplete(canvas); },
      commitText: () => {}, cancelText: () => {}, focusNext: () => {},
    };
    return <div data-testid="fake-overlay"><button onClick={onCancel}>取消</button></div>;
  },
}));

const captureMock = vi.mocked(captureScreen);
const writeMock = vi.mocked(writePngToClipboard);

function pressHotkey() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
}
function pressEnter() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

describe('ScreenshotHost', () => {
  let removeGuard: () => void;
  beforeEach(() => {
    removeGuard = installScreenshotKeyGuard();
    captureMock.mockReset();
    writeMock.mockReset();
  });
  afterEach(() => { cleanup(); removeGuard(); });

  it('热键触发取图失败 → toast 提示，不打开截图层', async () => {
    captureMock.mockResolvedValue({ ok: false, code: 'unsupported-insecure' });
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByText(/当前浏览器环境需通过 HTTPS/)).toBeTruthy());
    expect(screen.queryByTestId('fake-overlay')).toBeNull();
  });

  it('成功进入编辑；Enter 复制成功后关闭并 toast 成功', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    writeMock.mockResolvedValue(undefined);
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressEnter();
    await waitFor(() => expect(screen.queryByTestId('fake-overlay')).toBeNull());
    expect(writeMock).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('截图已复制到剪贴板')).toBeInTheDocument());
  });

  it('复制失败保留截图层并显示错误 toast', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    writeMock.mockRejectedValue(new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板'));
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressEnter();
    await waitFor(() => expect(screen.getByText('复制失败：浏览器未允许写入剪贴板')).toBeInTheDocument());
    expect(screen.getByTestId('fake-overlay')).toBeTruthy();
  });

  it('重复热键在编辑态被忽略（不重复调用 captureScreen）', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressHotkey();
    expect(captureMock).toHaveBeenCalledTimes(1);
  });
});
```

`apps/web/src/components/base/Toast.test.tsx`：

```tsx
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { ToastContainer, toast } from './Toast';

afterEach(() => cleanup());

describe('ToastContainer', () => {
  it('显示 toast 且容器层级 z-[1000] 高于截图悬浮层 z-[999]', async () => {
    const { container } = render(<ToastContainer />);
    toast('error', '复制失败');
    await waitFor(() => expect(screen.getByText('复制失败')).toBeTruthy());
    expect(container.firstElementChild?.className).toContain('z-[1000]');
    expect(container.firstElementChild?.className).not.toContain('z-[100]');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/screenshot/ScreenshotHost.test.tsx src/components/base/Toast.test.tsx`
Expected: FAIL — `ScreenshotHost` 不存在 / Toast 层级断言失败。

- [ ] **Step 3: 实现 `ScreenshotHost.tsx` 并接入**

`apps/web/src/screenshot/ScreenshotHost.tsx`：

```tsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '@/components/base/Toast';
import { captureErrorMessage, captureScreen } from './capture';
import { ScreenshotCopyError, writePngToClipboard } from './clipboard';
import { registerScreenshotKeyHandlers } from './keyGuard';
import { canvasToBlob } from './render';
import { ScreenshotOverlay, type ScreenshotKeyApi } from './ScreenshotOverlay';
import type { CapturedScreen } from './types';

type Lifecycle = 'idle' | 'capturing' | 'editing' | 'copying';

/**
 * 根级截图宿主：挂 App.tsx 根节点（与 ToastContainer 同级）。
 * keyGuard 的热键/键盘事件都通过这里注册的回调分发；截图层打开时 DOM/React 层收不到 keydown。
 */
export function ScreenshotHost() {
  const lifecycleRef = useRef<Lifecycle>('idle');
  const mountedRef = useRef(true);
  const apiRef = useRef<ScreenshotKeyApi | null>(null);
  const [screen, setScreen] = useState<CapturedScreen | null>(null);
  const [open, setOpen] = useState(false);
  const [copying, setCopying] = useState(false);

  useEffect(() => () => { mountedRef.current = false; }, []);

  const start = useCallback(async () => {
    if (lifecycleRef.current !== 'idle') return;
    lifecycleRef.current = 'capturing';
    const outcome = await captureScreen();
    if (!mountedRef.current) return;
    if (outcome.ok) {
      setScreen(outcome.screen);
      setCopying(false);
      setOpen(true);
      lifecycleRef.current = 'editing';
      return;
    }
    lifecycleRef.current = 'idle';
    if (outcome.code === 'cancelled') return;
    toast('error', captureErrorMessage(outcome.code));
  }, []);

  const close = useCallback(() => {
    lifecycleRef.current = 'idle';
    setOpen(false);
    setCopying(false);
    setScreen(null);
  }, []);

  const handleComplete = useCallback((canvas: HTMLCanvasElement) => {
    if (lifecycleRef.current !== 'editing') return;
    lifecycleRef.current = 'copying';
    setCopying(true);
    // 必须在当前手势/按键调用栈里同步启动 toBlob 与 writePngToClipboard（Safari 要求）。
    const blobPromise = canvasToBlob(canvas);
    const writePromise = writePngToClipboard(blobPromise);
    void writePromise.then(() => {
      if (!mountedRef.current) return;
      lifecycleRef.current = 'idle';
      setOpen(false);
      setCopying(false);
      setScreen(null);
      toast('success', '截图已复制到剪贴板');
    }, (err: unknown) => {
      if (!mountedRef.current) return;
      lifecycleRef.current = 'editing';
      setCopying(false);
      toast('error', err instanceof ScreenshotCopyError ? err.message : '复制失败，请重试');
    });
  }, []);

  useEffect(() => registerScreenshotKeyHandlers({
    isOpen: () => lifecycleRef.current !== 'idle',
    onStart: () => { void start(); },
    onOverlayKey: (e) => apiRef.current?.handleKey(e),
    onTextCommit: () => apiRef.current?.commitText(),
    onTextCancel: () => apiRef.current?.cancelText(),
    onTab: (direction, fromTextInput) => apiRef.current?.focusNext(direction, fromTextInput),
  }), [start]);

  if (!open || !screen) return null;
  return (
    <ScreenshotOverlay
      screen={screen}
      copying={copying}
      apiRef={apiRef}
      onComplete={handleComplete}
      onCancel={close}
    />
  );
}
```

`apps/web/src/App.tsx`：引入并挂载：

```tsx
import { AppRouter } from '@/routes';
import { ToastContainer } from '@/components/base';
import { PointsToast } from '@/components/business/PointsToast';
import { JudgeConsentHost } from '@/components/business/JudgeConsentHost';
import { ScreenshotHost } from '@/screenshot/ScreenshotHost';

export default function App() {
  return (
    <>
      <AppRouter />
      <ToastContainer />
      <PointsToast />
      <JudgeConsentHost />
      <ScreenshotHost />
    </>
  );
}
```

`apps/web/src/main.tsx`：在渲染前安装 keyGuard：

```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/global.css';
import './styles/print.css';
import { installScreenshotKeyGuard } from './screenshot/keyGuard';

installScreenshotKeyGuard();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

`apps/web/src/components/base/Toast.tsx`：只改容器 class 的 `z-[100]` → `z-[1000]`：

```tsx
<div className="fixed top-4 left-1/2 -translate-x-1/2 z-[1000] flex flex-col gap-2 pointer-events-none">
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/screenshot/ScreenshotHost.test.tsx src/components/base/Toast.test.tsx`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/screenshot/ScreenshotHost.tsx apps/web/src/screenshot/ScreenshotHost.test.tsx apps/web/src/components/base/Toast.test.tsx apps/web/src/components/base/Toast.tsx apps/web/src/App.tsx apps/web/src/main.tsx
git commit -m "feat(screenshot): 根级截图宿主、全局挂载与 Toast 层级"
```

---

### Task 8: Electron 截图服务 `lib/screenshot.js`

**Files:**
- Create: `apps/desktop/lib/screenshot.js`
- Test: `apps/desktop/lib/screenshot.test.js`

**Interfaces:**
- Consumes: 无（依赖全部注入）
- Produces: `MAX_DATA_URL_CHARS`、`isTrustedSender(event, win, expectedUrlOrOrigin)`、`createScreenshotService(deps)` → `{ captureForWindow(win), writePngToClipboard(dataUrl) }`

- [ ] **Step 1: 写失败测试** `apps/desktop/lib/screenshot.test.js`

```js
import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createScreenshotService, isTrustedSender, MAX_DATA_URL_CHARS } = require('./screenshot.js');

function makeImage({ width = 2880, height = 1800, empty = false, dataUrl = 'data:image/png;base64,AAAA' } = {}) {
  return {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    toDataURL: () => dataUrl,
  };
}

function makeDeps(overrides = {}) {
  const win = { isDestroyed: () => false, getBounds: () => ({ x: 0, y: 0, width: 1440, height: 900 }) };
  const display = { id: 7, scaleFactor: 2, size: { width: 1440, height: 900 } };
  const source = { display_id: '7', thumbnail: makeImage() };
  const deps = {
    platform: 'win32',
    desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '8', thumbnail: makeImage() }, source]) },
    screen: { getDisplayMatching: vi.fn().mockReturnValue(display) },
    clipboard: { writeImage: vi.fn() },
    nativeImage: { createFromDataURL: vi.fn().mockReturnValue(makeImage({ width: 10, height: 10 })) },
    systemPreferences: { getMediaAccessStatus: vi.fn().mockReturnValue('granted') },
    log: vi.fn(),
    ...overrides,
  };
  return { deps, win, source };
}

describe('screenshot service', () => {
  it('截当前窗口所在屏并按 scaleFactor 请求物理分辨率缩略图，返回 PNG 与尺寸', async () => {
    const { deps, win } = makeDeps();
    const service = createScreenshotService(deps);
    const result = await service.captureForWindow(win);
    expect(deps.screen.getDisplayMatching).toHaveBeenCalledWith(win.getBounds());
    expect(deps.desktopCapturer.getSources).toHaveBeenCalledWith({
      types: ['screen'], thumbnailSize: { width: 2880, height: 1800 }, fetchWindowIcons: false,
    });
    expect(result).toEqual({ ok: true, dataUrl: 'data:image/png;base64,AAAA', width: 2880, height: 1800 });
  });

  it('无 display_id 匹配但只有一个源时兜底；多源无匹配返回 empty', async () => {
    const one = makeDeps({ desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '', thumbnail: makeImage({ width: 100, height: 50 }) }]) } });
    await expect(createScreenshotService(one.deps).captureForWindow(one.win)).resolves.toMatchObject({ ok: true, width: 100 });
    const multi = makeDeps({ desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '8', thumbnail: makeImage() }, { display_id: '9', thumbnail: makeImage() }]) } });
    await expect(createScreenshotService(multi.deps).captureForWindow(multi.win)).resolves.toEqual({ ok: false, code: 'empty' });
  });

  it('macOS 无屏幕录制权限直接 permission-denied 不调用 desktopCapturer；空图归 permission-denied', async () => {
    const denied = makeDeps({ platform: 'darwin', systemPreferences: { getMediaAccessStatus: vi.fn().mockReturnValue('denied') } });
    await expect(createScreenshotService(denied.deps).captureForWindow(denied.win)).resolves.toEqual({ ok: false, code: 'permission-denied' });
    expect(denied.deps.desktopCapturer.getSources).not.toHaveBeenCalled();

    const empty = makeDeps({ platform: 'darwin', desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '7', thumbnail: makeImage({ empty: true }) }]) } });
    await expect(createScreenshotService(empty.deps).captureForWindow(empty.win)).resolves.toEqual({ ok: false, code: 'permission-denied' });
  });

  it('超长 dataUrl 返回 too-large；异常归 error 不抛', async () => {
    const huge = makeDeps({ desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '7', thumbnail: makeImage({ dataUrl: 'x'.repeat(MAX_DATA_URL_CHARS + 1) }) }]) } });
    await expect(createScreenshotService(huge.deps).captureForWindow(huge.win)).resolves.toEqual({ ok: false, code: 'too-large' });
    const err = makeDeps({ desktopCapturer: { getSources: vi.fn().mockRejectedValue(new Error('boom')) } });
    await expect(createScreenshotService(err.deps).captureForWindow(err.win)).resolves.toEqual({ ok: false, code: 'error' });
  });

  it('写剪贴板只接受合法 PNG data URL、限制长度且 nativeImage 非空', () => {
    const { deps } = makeDeps();
    const service = createScreenshotService(deps);
    expect(service.writePngToClipboard(123)).toEqual({ ok: false });
    expect(service.writePngToClipboard('data:image/jpeg;base64,AAAA')).toEqual({ ok: false });
    expect(service.writePngToClipboard('data:image/png;base64,' + 'A'.repeat(MAX_DATA_URL_CHARS))).toEqual({ ok: false });
    deps.nativeImage.createFromDataURL.mockReturnValueOnce(makeImage({ empty: true }));
    expect(service.writePngToClipboard('data:image/png;base64,AAAA')).toEqual({ ok: false });
    expect(deps.clipboard.writeImage).not.toHaveBeenCalled();
    expect(service.writePngToClipboard('data:image/png;base64,AAAA')).toEqual({ ok: true });
    expect(deps.clipboard.writeImage).toHaveBeenCalledTimes(1);
  });
});

describe('isTrustedSender', () => {
  const win = { isDestroyed: () => false, webContents: { id: 1 } };
  const event = (frame) => ({ sender: win.webContents, senderFrame: frame });
  const top = { parent: null, url: 'http://192.168.1.5:5173/student' };

  it('主窗口 + 主 frame(parent===null) + 同 origin 才通过', () => {
    expect(isTrustedSender(event(top), win, 'http://192.168.1.5:5173')).toBe(true);
  });

  it('拒绝不同 sender、空 frame、子 frame、非 http(s)、不同 origin/端口', () => {
    expect(isTrustedSender({ sender: {}, senderFrame: top }, win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event(null), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: {}, url: top.url }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: null, url: 'file:///tmp/a.html' }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: null, url: 'http://192.168.1.5:5174/' }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: null, url: 'https://evil.example/' }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event(top), null, 'http://192.168.1.5:5173')).toBe(false);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/desktop && npx vitest run lib/screenshot.test.js`
Expected: FAIL — `./screenshot.js` 不存在。

- [ ] **Step 3: 实现 `lib/screenshot.js`**

```js
'use strict';

/** PNG data URL 字符上限（base64 膨胀 4/3 → 约 48 MiB 二进制），截屏返回前与写剪贴板共用。 */
const MAX_DATA_URL_CHARS = 64 * 1024 * 1024;

/**
 * IPC 来源校验：主窗口 + 顶层主 frame（parent === null，不依赖对象引用相等）+ 生效服务器 origin。
 * @param {object} event ipcMain.handle 的 IpcMainInvokeEvent
 * @param {object|null} win 当前主窗口
 * @param {string} expectedUrlOrOrigin 生效服务器地址（WEB_URL）或其 origin
 */
function isTrustedSender(event, win, expectedUrlOrOrigin) {
  try {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    if (!event || event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame.parent !== null) return false;
    const url = new URL(frame.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.origin === new URL(expectedUrlOrOrigin).origin;
  } catch {
    return false;
  }
}

/**
 * 截图服务（依赖注入，便于单测）。不直接 require('electron')。
 */
function createScreenshotService({
  desktopCapturer,
  screen,
  clipboard,
  nativeImage,
  systemPreferences,
  log = () => {},
  platform = process.platform,
} = {}) {
  async function captureForWindow(win) {
    try {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
        return { ok: false, code: 'forbidden' };
      }
      if (platform === 'darwin' && systemPreferences && typeof systemPreferences.getMediaAccessStatus === 'function') {
        const status = systemPreferences.getMediaAccessStatus('screen');
        if (status === 'denied' || status === 'restricted') return { ok: false, code: 'permission-denied' };
      }
      const display = screen.getDisplayMatching(win.getBounds());
      const scale = display.scaleFactor || 1;
      const thumbnailSize = {
        width: Math.round(display.size.width * scale),
        height: Math.round(display.size.height * scale),
      };
      const sources = await desktopCapturer.getSources({
        types: ['screen'], thumbnailSize, fetchWindowIcons: false,
      });
      const source = sources.find((s) => String(s.display_id) === String(display.id))
        || (sources.length === 1 ? sources[0] : null);
      if (!source) return { ok: false, code: 'empty' };
      const image = source.thumbnail;
      const size = image && typeof image.getSize === 'function' ? image.getSize() : { width: 0, height: 0 };
      if (!image || (typeof image.isEmpty === 'function' && image.isEmpty()) || !size.width || !size.height) {
        return { ok: false, code: platform === 'darwin' ? 'permission-denied' : 'empty' };
      }
      const dataUrl = image.toDataURL();
      if (typeof dataUrl !== 'string' || dataUrl.length > MAX_DATA_URL_CHARS) {
        return { ok: false, code: 'too-large' };
      }
      return { ok: true, dataUrl, width: size.width, height: size.height };
    } catch (err) {
      log(`[screenshot] capture-error err=${err && err.message}`);
      return { ok: false, code: 'error' };
    }
  }

  function writePngToClipboard(dataUrl) {
    try {
      if (typeof dataUrl !== 'string') return { ok: false };
      if (!dataUrl.startsWith('data:image/png;base64,')) return { ok: false };
      if (dataUrl.length > MAX_DATA_URL_CHARS) return { ok: false };
      const image = nativeImage.createFromDataURL(dataUrl);
      const size = image && typeof image.getSize === 'function' ? image.getSize() : { width: 0, height: 0 };
      if (!image || image.isEmpty() || !size.width || !size.height) return { ok: false };
      clipboard.writeImage(image);
      return { ok: true };
    } catch (err) {
      log(`[screenshot] clipboard-error err=${err && err.message}`);
      return { ok: false };
    }
  }

  return { captureForWindow, writePngToClipboard };
}

module.exports = { MAX_DATA_URL_CHARS, isTrustedSender, createScreenshotService };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/desktop && npx vitest run lib/screenshot.test.js`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/lib/screenshot.js apps/desktop/lib/screenshot.test.js
git commit -m "feat(desktop): 截图服务（sender+origin 校验、多屏/权限/大小上限）"
```

---

### Task 9: Electron 主进程接线、preload 桥、打包清单与接线护栏

**Files:**
- Modify: `apps/desktop/main.js`
- Modify: `apps/desktop/preload.js`
- Modify: `apps/desktop/scripts/verify-asar.js`
- Create: `apps/desktop/screenshot.wiring.guard.test.js`

**Interfaces:**
- Consumes: Task 8 的 `createScreenshotService` / `isTrustedSender`
- Produces: IPC `screenshot:capture` / `screenshot:write-clipboard`；`window.k12Desktop.captureScreen` / `writeClipboardImage`；`verify-asar.js` `REQUIRED` 含 `lib/screenshot.js`

- [ ] **Step 1: 写失败护栏测试** `apps/desktop/screenshot.wiring.guard.test.js`

```js
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const mainSrc = readFileSync(path.join(DESKTOP, 'main.js'), 'utf8');
const preloadSrc = readFileSync(path.join(DESKTOP, 'preload.js'), 'utf8');
const require = createRequire(import.meta.url);
const { REQUIRED } = require('./scripts/verify-asar.js');

describe('screenshot wiring guard', () => {
  it('preload 只经 contextBridge 暴露两个截图窄接口', () => {
    expect(preloadSrc).toMatch(/captureScreen:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(\s*'screenshot:capture'\s*\)/);
    expect(preloadSrc).toMatch(/writeClipboardImage:\s*\(dataUrl\)\s*=>\s*ipcRenderer\.invoke\(\s*'screenshot:write-clipboard',\s*dataUrl\s*\)/);
    expect(preloadSrc).toMatch(/contextBridge\.exposeInMainWorld\(\s*'k12Desktop'/);
    expect(preloadSrc).not.toMatch(/require\(\s*'fs'\s*\)/);
  });

  it('main 引入服务并注册两个 IPC，每个 handler 都做 sender+origin 校验（传 WEB_URL）', () => {
    expect(mainSrc).toMatch(/require\(\s*'\.\/lib\/screenshot\.js'\s*\)/);
    expect(mainSrc).toMatch(/ipcMain\.handle\(\s*'screenshot:capture'\s*,\s*async\s*\(event\)\s*=>\s*\{[\s\S]*?isTrustedSender\(\s*event,\s*win,\s*WEB_URL\s*\)[\s\S]*?captureForWindow\(\s*win\s*\)/);
    expect(mainSrc).toMatch(/ipcMain\.handle\(\s*'screenshot:write-clipboard'\s*,\s*\(event,\s*dataUrl\)\s*=>\s*\{[\s\S]*?isTrustedSender\(\s*event,\s*win,\s*WEB_URL\s*\)[\s\S]*?writePngToClipboard\(\s*dataUrl\s*\)/);
    expect(mainSrc).toMatch(/desktopCapturer/);
    expect(mainSrc).toMatch(/clipboard/);
    expect(mainSrc).toMatch(/nativeImage/);
    expect(mainSrc).toMatch(/systemPreferences/);
  });

  it('出包必需清单包含 lib/screenshot.js', () => {
    expect(REQUIRED).toContain('lib/screenshot.js');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/desktop && npx vitest run screenshot.wiring.guard.test.js`
Expected: FAIL — preload/main 尚未接线、REQUIRED 缺 `lib/screenshot.js`。

- [ ] **Step 3: 修改 `main.js`、`preload.js`、`verify-asar.js`**

`apps/desktop/main.js`：

1. 顶部 require 改为：

```js
const {
  app, BrowserWindow, ipcMain, powerMonitor, screen,
  desktopCapturer, clipboard, nativeImage, systemPreferences,
} = require('electron');
```

2. 在其他 `lib/*.js` require 后加：

```js
const { createScreenshotService, isTrustedSender } = require('./lib/screenshot.js');
```

3. 与 `let win = null;` 附近加模块级变量：

```js
let screenshotService = null;
```

4. 在 `app.whenReady()` 内、`console.log(\`[shell] 加载地址: ${WEB_URL}\`);` 之后、`createWindow()` 之前插入：

```js
  screenshotService = createScreenshotService({
    desktopCapturer,
    screen,
    clipboard,
    nativeImage,
    systemPreferences,
    log: appendKioskLog,
    platform: process.platform,
  });

  // 截图 IPC：sender + 顶层主 frame（parent===null）+ origin 必须匹配当前生效 WEB_URL。
  // 失败直接拒绝、不采集屏幕、不读写剪贴板（spec §6.3.1）。
  ipcMain.handle('screenshot:capture', async (event) => {
    if (!isTrustedSender(event, win, WEB_URL)) return { ok: false, code: 'forbidden' };
    if (!screenshotService) return { ok: false, code: 'error' };
    return screenshotService.captureForWindow(win);
  });

  ipcMain.handle('screenshot:write-clipboard', (event, dataUrl) => {
    if (!isTrustedSender(event, win, WEB_URL)) return { ok: false };
    if (!screenshotService) return { ok: false };
    return screenshotService.writePngToClipboard(dataUrl);
  });
```

`apps/desktop/preload.js`：**保留原有全部注释（尤其是「信号语义是学生模式」「不要暴露 Node 能力」等约束说明）与 `k12Shell` 块**，只在其后补充截图窄接口例外说明，并在 `exposeInMainWorld('k12Desktop', ...)` 对象里追加两行：

```js
// 在原有 k12Desktop 注释末尾补充（不要删原文）：
// 唯一例外（截图 spec §6.3.1）：captureScreen / writeClipboardImage 两个有返回值的窄接口，
// 主进程对二者都做 sender + 主 frame(parent===null) + origin 与生效 WEB_URL 的比较，
// 只返回当前显示器 PNG / 只写 PNG data URL 到剪贴板；护栏测试钉住校验，改动必须保留。
contextBridge.exposeInMainWorld('k12Desktop', {
  setStudentMode: (on) => ipcRenderer.send('kiosk:set-student-mode', Boolean(on)),
  isDesktop: true,
  captureScreen: () => ipcRenderer.invoke('screenshot:capture'),
  writeClipboardImage: (dataUrl) => ipcRenderer.invoke('screenshot:write-clipboard', dataUrl),
});

// 原 k12Shell 块原样保留（pages/offline.html 重试信号，单向 send）
```

`apps/desktop/scripts/verify-asar.js`：在 `REQUIRED` 数组 `'lib/watchdog.js',` 后加：

```js
  'lib/screenshot.js',
```

- [ ] **Step 4: 运行桌面测试确认通过**

Run: `cd apps/desktop && npx vitest run`
Expected: PASS（新增护栏测试 + 既有桌面全部测试通过）。

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/main.js apps/desktop/preload.js apps/desktop/scripts/verify-asar.js apps/desktop/screenshot.wiring.guard.test.js
git commit -m "feat(desktop): 截图 IPC 接线、preload 窄桥与出包护栏"
```

---

### Task 10: 全量验证、变更日志与收尾

**Files:**
- Modify: `docs/ai-core-changelog.md`（按项目约定追加 2026-12-19 条目）

**Interfaces:**
- Consumes: Task 1–9 全部产出
- Produces: 通过全量测试与构建；changelog 记录

- [ ] **Step 1: 追加 changelog 条目**

在 `docs/ai-core-changelog.md` 顶部（或最新日期条目同格式处）加入：

```md
## 2026-12-19 系统截图工具（Ctrl/Cmd+Shift+X）

- Web + Electron 新增整屏截图：冻结屏幕、选区调整、矩形/椭圆/箭头/画笔/文字/马赛克、撤销/重做，完成后按原始分辨率导出 PNG 复制到系统剪贴板（spec `docs/superpowers/specs/2026-12-19-screenshot-tool-design.md`，PRD §8）。
- 键盘由 `apps/web/src/screenshot/keyGuard.ts` 在渲染前以 window 捕获监听独占，打开期间 DOM/React 层收不到 keydown，文字输入框 Enter/Esc 与 Tab 焦点循环均走回调分发；`ToastContainer` 提升到 `z-[1000]` 保证失败提示可见。
- Electron 主进程 `lib/screenshot.js` 新增截屏/写剪贴板服务，两个 IPC handler 均做 sender + `senderFrame.parent === null` + origin 与生效 `WEB_URL` 比较；`preload.js` 仅新增 `captureScreen` / `writeClipboardImage` 两个窄接口；`verify-asar.js` REQUIRED 增加 `lib/screenshot.js`。
- Web 剪贴板在用户手势同步链构造 Promise 版 `ClipboardItem`（Safari 要求）；非 localhost/HTTPS 明确提示改用 PC App。
```

- [ ] **Step 2: 全量测试与构建**

Run: `cd apps/web && npm test`
Expected: 全绿（含新增 screenshot 测试）。

Run: `cd apps/web && npm run build`
Expected: `tsc -b` 与 `vite build` 通过。

Run: `cd apps/desktop && npm test`
Expected: 全绿（含新增 lib/screenshot.test.js 与截图接线护栏）。

- [ ] **Step 3: 手动验收（按 spec §10.3，操作说明写进交付）**

- Web localhost（Chrome + Safari）：共享授权 → 框选/标注/文字/马赛克/撤销重做 → Enter 复制 → 粘贴到系统应用或作答区；Safari 剪贴板写入成功；失败场景 toast 在截图层上方可见。
- Web 非安全 HTTP（`http://192.168.x.x:5173`）：按热键提示 HTTPS / PC App，不弹共享。
- Electron dev / 打包态：学生 kiosk 下 Cmd/Ctrl+Shift+X 无选择器直接冻结整屏，Retina 输出分辨率正确，剪贴板可跨应用粘贴；macOS 未授权屏幕录制时提示路径；多屏截窗口所在屏；`preload` 改动后需重启壳。
- 中文输入法机器（搜狗/百度/微信输入法）实按热键验证可达性；如被占用，记录输入法与版本，后续另行立项加页内入口按钮。
- 原有 kiosk / 单点登录 / 考试页 / 草稿白板粘贴等流程回归正常。

- [ ] **Step 4: 提交收尾**

```bash
git add docs/ai-core-changelog.md
git commit -m "docs(changelog): 系统截图工具"
```
