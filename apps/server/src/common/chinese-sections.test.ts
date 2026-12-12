import { describe, expect, it } from 'vitest';
import { SECTION_BLOCKS, isSectionBlock, SECTION_BLOCK_LABELS } from './chinese-sections.js';

describe('chinese-sections', () => {
  it('6 个板块码', () => {
    expect(SECTION_BLOCKS).toEqual([
      'basic', 'classical', 'famous_works', 'non_continuous', 'narrative', 'argumentative',
    ]);
  });
  it('白名单判定', () => {
    expect(isSectionBlock('basic')).toBe(true);
    expect(isSectionBlock('reading')).toBe(false);
    expect(isSectionBlock('writing')).toBe(false);
    expect(isSectionBlock('choice')).toBe(false);
  });
  it('标签齐全', () => {
    expect(SECTION_BLOCK_LABELS.non_continuous).toBe('非连续文本');
  });
});