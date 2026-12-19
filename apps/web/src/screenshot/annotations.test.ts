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
