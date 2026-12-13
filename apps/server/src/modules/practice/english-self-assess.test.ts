import { describe, expect, it } from 'vitest';
import { selfAssessByMode } from '../exams/exams.service.js';

describe('英语自评由会话判题模式决定', () => {
  it('self_assess 模式：英语 short_answer 自评（不依赖 JUDGE_SUBJECTIVE_MODE）', () => {
    expect(selfAssessByMode('self_assess', 'short_answer')).toBe(true);
  });
  it('choice 在任何模式都不自评', () => {
    expect(selfAssessByMode('self_assess', 'choice')).toBe(false);
    expect(selfAssessByMode('local', 'choice')).toBe(false);
    expect(selfAssessByMode('cloud', 'choice')).toBe(false);
  });
});
