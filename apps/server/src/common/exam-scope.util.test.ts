import { describe, expect, it } from 'vitest';
import {
  InvalidExamScopeError,
  examPracticeTitle,
  examScopeOf,
  parseScopeQuestionNos,
  parseSessionQuestionIdList,
  selectedScopeKey,
} from './exam-scope.util.js';

describe('exam-scope.util', () => {
  it('selectedScopeKey 去重升序并生成 scope_key', () => {
    expect(selectedScopeKey([26, 12, 26])).toBe('selected:12,26');
    expect(examScopeOf('full')).toBe('full');
    expect(examScopeOf('selected:12,26')).toBe('selected');
    expect(parseScopeQuestionNos('selected:26,12')).toEqual([12, 26]);
    expect(parseScopeQuestionNos('full')).toEqual([]);
  });

  it('parseSessionQuestionIdList：null 为整卷，兼容字符串/数组，非法抛错', () => {
    expect(parseSessionQuestionIdList(null)).toBeNull();
    expect(parseSessionQuestionIdList('[3, 1, 3]')).toEqual([1, 3]);
    expect(parseSessionQuestionIdList([2, 1])).toEqual([1, 2]);
    for (const bad of ['{bad', '[]', '{}', [0], ['x'], [], [true], ['5'], [[5]]]) {
      expect(() => parseSessionQuestionIdList(bad)).toThrow(InvalidExamScopeError);
    }
  });

  it('examPracticeTitle：整卷原样；选题带题号摘要并截断到 120 字', () => {
    expect(examPracticeTitle('2025 海淀一模', 'full')).toBe('2025 海淀一模');
    expect(examPracticeTitle('2025 海淀一模', 'selected:12,26'))
      .toBe('选题测试：2025 海淀一模 · 第 12、26 题');
    expect(examPracticeTitle('卷', 'selected:1,2,3,4,5,6,7,8'))
      .toBe('选题测试：卷 · 第 1、2、3 等 8 题');
    const long = '长'.repeat(200);
    expect(examPracticeTitle(long, 'selected:1').length).toBe(120);
  });
});
