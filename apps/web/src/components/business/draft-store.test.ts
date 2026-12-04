import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearDraft, getDraftTexts, setDraftTexts, type DraftText,
} from './draft-store';
import {
  initHistory, pushState, undo, redo, getHistory, clearHistory,
} from './draft-history';

const text = (id: string): DraftText => ({ id, x: 10, y: 20, source: `**${id}**` });

describe('draft-store：文本缓存', () => {
  beforeEach(() => clearDraft('q1'));

  it('按题保存并读取文本', () => {
    setDraftTexts('q1', [text('t1')]);
    expect(getDraftTexts('q1')).toEqual([text('t1')]);
    expect(getDraftTexts('q2')).toEqual([]);
  });

  it('clearDraft 同时清文本与历史', () => {
    setDraftTexts('q1', [text('t1')]);
    initHistory('q1', { strokes: [], images: [], texts: [text('t1')] });
    clearDraft('q1');
    expect(getDraftTexts('q1')).toEqual([]);
    expect(getHistory('q1')).toBeUndefined();
  });
});

describe('draft-history：文本随快照撤销/重做', () => {
  beforeEach(() => clearHistory('q1'));

  it('pushState 把文本算进内容变化', () => {
    initHistory('q1', { strokes: [], images: [], texts: [] });
    expect(pushState('q1', { strokes: [], images: [], texts: [text('t1')] })).toBe(true);
    expect(undo('q1')?.texts).toEqual([]);
    expect(redo('q1')?.texts).toEqual([text('t1')]);
  });
});
