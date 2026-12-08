import { describe, expect, it } from 'vitest';
import { QUESTION_TYPES, isQuestionType } from './question-types';

describe('QUESTION_TYPES', () => {
  it('包含 multi_choice（物理多选）且保持 7 种题型', () => {
    expect(QUESTION_TYPES).toEqual([
      'choice', 'multi_choice', 'fill_blank', 'true_false',
      'short_answer', 'proof', 'calculation',
    ]);
    expect(isQuestionType('multi_choice')).toBe(true);
    expect(isQuestionType('true_false')).toBe(true);
    expect(isQuestionType('essay')).toBe(false);
    expect(isQuestionType(null)).toBe(false);
    expect(isQuestionType(1)).toBe(false);
  });
});
