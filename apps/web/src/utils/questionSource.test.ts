import { describe, expect, it } from 'vitest';
import { formatPaperQuestionNo, formatQuestionSource } from './questionSource';

describe('formatPaperQuestionNo', () => {
  it('无小问', () => expect(formatPaperQuestionNo(26)).toBe('试卷第 26 题'));
  it('有小问', () => expect(formatPaperQuestionNo(26, 1)).toBe('试卷第 26 题(1)'));
  it('subNo=0 当没有', () => expect(formatPaperQuestionNo(26, 0)).toBe('试卷第 26 题'));
  it('空值', () => expect(formatPaperQuestionNo(null)).toBeNull());
});

describe('formatQuestionSource', () => {
  it('卷名原样展示', () => {
    expect(formatQuestionSource('2025 海淀初三（上）期中')).toBe('2025 海淀初三（上）期中');
  });
  it('questions.source 的机器串映射为中文', () => {
    expect(formatQuestionSource('auxiliary')).toBe('专项补充题');
    expect(formatQuestionSource('freeform')).toBe('答疑录入');
    expect(formatQuestionSource('freeform_figure')).toBe('答疑录入');
    expect(formatQuestionSource('practice')).toBe('练习录入');
    expect(formatQuestionSource('remediation')).toBe('补偿练习');
    expect(formatQuestionSource('variation')).toBe('变式练习');
    expect(formatQuestionSource('history_practice')).toBe('同类型练习生成');
  });
  it('错题本 source 的剩余渠道也不显示内部英文串', () => {
    expect(formatQuestionSource('discuss')).toBe('主线讨论');
    expect(formatQuestionSource('exam')).toBe('真题考试');
    expect(formatQuestionSource('targeted')).toBe('专项练习');
    expect(formatQuestionSource('error_practice')).toBe('错题重练');
    expect(formatQuestionSource('paper_practice')).toBe('试卷分段练习');
  });
  it('空值返回 null', () => {
    expect(formatQuestionSource(null)).toBeNull();
    expect(formatQuestionSource(undefined)).toBeNull();
    expect(formatQuestionSource('')).toBeNull();
  });
});
