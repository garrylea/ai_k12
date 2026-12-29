// apps/web/src/components/business/DraftImageLayer.tsx
// 草稿贴图层：渲染在 canvas 之下（DOM 序在前，笔迹恒覆盖图片可标注）。
// 图片本体 pointer-events:none —— 命中/选中/拖动由父级选中工具在 canvas 层统一处理；
// 选中图的四角等比缩放控制点与删除钮装在 z-10 覆盖层里压过 canvas（可点击），
// 选中态由父级 selectedIds 驱动（与笔画选区同一套）。
import { Fragment, useEffect, useRef } from 'react';
import type { DraftImage } from './draft-store';
import type { ImageCorner } from './draft-image-geometry';

/** 四角拖拽宽度下限（px） */
const MIN_SIZE = 40;

/** 点按与拖拽的分界（px）：手指/鼠标点一下常带 1–2px 抖动，
 *  不设迟滞会把「点角点选旋转中心」误判成微缩放，旋转中心就选不上 */
const TAP_SLOP = 3;

type Corner = ImageCorner;

interface Props {
  images: DraftImage[];
  /** 全量更新（updater 形式，父级持 ref 镜像避免异步闭包拿到旧数组）；父级负责 persist 落库 */
  onImagesChange: (updater: (prev: DraftImage[]) => DraftImage[]) => void;
  /** 父级选中工具驱动的选中图 id 集（空 = 无选中） */
  selectedIds: ReadonlySet<string>;
  /** true = 选中工具激活：渲染控制点/删除钮（其余情况整层穿透） */
  handlesEnabled: boolean;
  /** 一次「已完成」的改动（缩放手势结束 / 删除）后调用一次，供上层记一步历史 */
  onCommit?: () => void;
  /** 缩放手势起止（true = 手势进行中）：父级据此把手势算进 gestureBusy，途中不响应撤销 */
  onGestureChange?: (active: boolean) => void;
  /** 点按（未拖动）某个角点控制点：把它选为贴图的旋转中心（与图形候选点同语义） */
  onCornerPick?: (id: string, corner: Corner) => void;
}

export function DraftImageLayer({ images, onImagesChange, selectedIds, handlesEnabled, onCommit, onGestureChange, onCornerPick }: Props) {
  const layerRef = useRef<HTMLDivElement>(null);
  // 缩放：corner 决定锚定对角（nw 锚 se、ne 锚 sw、sw 锚 ne、se 锚 nw）
  const resizeRef = useRef<{
    id: string; corner: Corner; startX: number; startY: number; moved: boolean;
    origX: number; origY: number; origW: number; origH: number; origAngle: number;
  } | null>(null);

  const patchImage = (id: string, patch: Partial<DraftImage>) =>
    onImagesChange((prev) => prev.map((im) => (im.id === id ? { ...im, ...patch } : im)));

  const startResize = (e: React.PointerEvent<HTMLDivElement>, img: DraftImage, corner: Corner) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeRef.current = {
      id: img.id, corner, startX: e.clientX, startY: e.clientY, moved: false,
      origX: img.x, origY: img.y, origW: img.w, origH: img.h, origAngle: img.angle ?? 0,
    };
    onGestureChange?.(true);
  };
  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = resizeRef.current;
    if (!r) return;
    const rawDx = e.clientX - r.startX;
    const rawDy = e.clientY - r.startY;
    if (!r.moved && Math.hypot(rawDx, rawDy) <= TAP_SLOP) return;
    r.moved = true;
    // 缩放只响应贴图自身水平轴的位移（旋转后按角度投影），垂直拖拽忽略——等比高度已由宽度决定
    const cos = Math.cos(r.origAngle);
    const sin = Math.sin(r.origAngle);
    const dxTotal = rawDx * cos + rawDy * sin;
    const east = r.corner === 'ne' || r.corner === 'se';
    const south = r.corner[0] === 's';
    const boardW = layerRef.current?.clientWidth || Infinity;
    const w = Math.min(Math.max(MIN_SIZE, Math.round(east ? r.origW + dxTotal : r.origW - dxTotal)), boardW);
    const h = Math.round((w / r.origW) * r.origH); // 等比
    let x: number;
    let y: number;
    if (r.origAngle === 0) {
      // 西/北角缩放会把 x/y 推向负值，夹到 0（只在右/下溢出由 board 裁切）
      x = Math.max(0, east ? r.origX : r.origX + (r.origW - w));
      y = Math.max(0, south ? r.origY : r.origY + (r.origH - h));
    } else {
      // 旋转后缩放：固定对角锚点的世界坐标不动，再按新尺寸反推中心（中心变了 x/y 跟着变）
      const anchor: Corner = r.corner === 'nw' ? 'se' : r.corner === 'ne' ? 'sw' : r.corner === 'sw' ? 'ne' : 'nw';
      const asx = anchor === 'ne' || anchor === 'se' ? 1 : -1;
      const asy = anchor === 'sw' || anchor === 'se' ? 1 : -1;
      const ocx = r.origX + r.origW / 2;
      const ocy = r.origY + r.origH / 2;
      const alx = (asx * r.origW) / 2;
      const aly = (asy * r.origH) / 2;
      const anchorX = ocx + alx * cos - aly * sin;
      const anchorY = ocy + alx * sin + aly * cos;
      const nlx = (asx * w) / 2;
      const nly = (asy * h) / 2;
      const ncx = anchorX - (nlx * cos - nly * sin);
      const ncy = anchorY - (nlx * sin + nly * cos);
      // 旋转后的未旋转外框左上角本就可以落在负坐标（旋转前旋转中心/角点已可能为负），不能夹回 0
      x = ncx - w / 2;
      y = ncy - h / 2;
    }
    patchImage(r.id, { x, y, w, h });
  };
  const endResize = () => {
    const r = resizeRef.current;
    if (!r) return;
    resizeRef.current = null;
    onGestureChange?.(false); // 上面的守卫保证只发一次（up/cancel/lostcapture 都会进来）
    if (!r.moved) onCornerPick?.(r.id, r.corner);
    onCommit?.();   // 缩放逐帧落 store，历史只在手势结束记一步
  };

  // 手势回调的稳定引用：卸载清理只能因「真的卸载」触发，不能因为父级每帧传新箭头函数而误跑
  const gestureCbRef = useRef(onGestureChange);
  gestureCbRef.current = onGestureChange;

  // 缩放手势进行中若手柄消失（选区被清空 / 切到别的工具）或整层卸载，pointerup / lostpointercapture
  // 到不了已卸载的节点，父级「手势进行中」的门闩会永远为 true —— 撤销/重做从此静默失效，
  // 直到下一次完成缩放才恢复。这里主动收尾。
  // 不调 onCommit：尺寸已逐帧落 store；且卸载可能是切题（历史键已换，落一步会写错题）。
  useEffect(() => {
    const active = resizeRef.current;
    if (!active) return;
    if (!handlesEnabled || !selectedIds.has(active.id)) {
      resizeRef.current = null;
      gestureCbRef.current?.(false);
    }
  }, [handlesEnabled, selectedIds]);

  useEffect(() => () => {
    if (!resizeRef.current) return;
    resizeRef.current = null;
    gestureCbRef.current?.(false);
  }, []);

  /** 缩放光标随贴图旋转：按「该角相对固定对角的对角线」在屏幕上的方向取 nwse/nesw。
   *  只看本地角名在旋转后会反（90° 后本地 sw 在屏幕左上，却还是 nesw 光标）。 */
  const resizeCursor = (corner: Corner, img: DraftImage): string => {
    const sx = corner === 'ne' || corner === 'se' ? 1 : -1;
    const sy = corner === 'sw' || corner === 'se' ? 1 : -1;
    const a = img.angle ?? 0;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const vx = sx * img.w * cos - sy * img.h * sin;
    const vy = sx * img.w * sin + sy * img.h * cos;
    return vx * vy >= 0 ? 'nwse-resize' : 'nesw-resize';
  };

  const handleStyle = (corner: Corner, img: DraftImage): React.CSSProperties => {
    const pos: Record<Corner, React.CSSProperties> = {
      nw: { left: -5, top: -5 },
      ne: { right: -5, top: -5 },
      sw: { left: -5, bottom: -5 },
      se: { right: -5, bottom: -5 },
    };
    // 空心方块：不盖住 canvas 上同位置的旋转中心候选点（中心+四角），
    // 选中某个角作旋转中心时能直接看到点变实心的反馈（实心方块会把候选点整个遮住）
    return {
      position: 'absolute', width: 10, height: 10, borderRadius: 2,
      boxSizing: 'border-box', border: '2px solid var(--brand-500)', background: 'transparent',
      cursor: resizeCursor(corner, img),
      ...pos[corner],
    };
  };

  return (
    <div ref={layerRef} className="absolute inset-0" style={{ pointerEvents: 'none' }}>
      {images.map((img) => {
        const selected = handlesEnabled && selectedIds.has(img.id);
        const angle = img.angle ?? 0;
        return (
          <Fragment key={img.id}>
            {/* 图片本体：transform 会创建独立层叠上下文，必须与控件层分开；
                留在 canvas 之下（DOM 序）笔迹才能恒覆盖图片可标注 */}
            <div
              style={{
                position: 'absolute', left: img.x, top: img.y, width: img.w, height: img.h,
                transform: angle ? `rotate(${angle}rad)` : undefined,
                transformOrigin: 'center center',
                pointerEvents: 'none',
              }}
              className={`rounded-lg ${selected ? 'border-2 border-[var(--brand-500)]' : 'border border-[var(--bg-subtle)]'}`}
            >
              <img
                src={img.src}
                alt="草稿贴图"
                data-draft-image-id={img.id}
                draggable={false}
                className="w-full h-full object-fill rounded-[inherit] pointer-events-none select-none"
              />
            </div>
            {selected && (
              /* 控制点覆盖层：z-10 压过 canvas（必须与旋转后的图片本体平级——若嵌在带 transform
                 的图片容器里，z-index 会被层叠上下文锁在 canvas 之下，旋转一次后四角缩放全部失效）。
                 覆盖层本体穿透，仅控制点/删除钮接事件 */
              <div
                className="absolute z-10"
                style={{
                  left: img.x, top: img.y, width: img.w, height: img.h,
                  transform: angle ? `rotate(${angle}rad)` : undefined,
                  transformOrigin: 'center center',
                  pointerEvents: 'none',
                }}
              >
                {(['nw', 'ne', 'sw', 'se'] as Corner[]).map((c) => (
                  <div
                    key={c}
                    data-corner={c}
                    style={{ ...handleStyle(c, img), touchAction: 'none', pointerEvents: 'auto' }}
                    onPointerDown={(e) => startResize(e, img, c)}
                    onPointerMove={onResizeMove}
                    onPointerUp={endResize}
                    onPointerCancel={endResize}
                    onLostPointerCapture={endResize}
                  />
                ))}
                {/* 删除钮（右上角） */}
                <button
                  type="button"
                  title="删除图片"
                  aria-label="删除图片"
                  onClick={() => {
                    onImagesChange((prev) => prev.filter((im) => im.id !== img.id));
                    onCommit?.();
                  }}
                  className="absolute w-6 h-6 rounded-full bg-[var(--learn-card-bg)] border border-[var(--bg-subtle)] flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--brand-500)] transition-colors"
                  // 收在右上角外侧（中心距角落对角 20px）：原位会整个盖住 ne 缩放控制点，
                  // 真机上点右上角/旋转后转到该位置的角会误触删除
                  style={{ top: -32, right: -32, touchAction: 'none', pointerEvents: 'auto' }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
