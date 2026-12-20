import { describe, expect, it } from 'vitest';
import { QUESTION_TYPES, isQuestionType, isSubjectiveQuestionType } from './question-types';

describe('QUESTION_TYPES', () => {
  it('包含 multi_choice（物理多选）与数学四类综合题，共 11 种题型', () => {
    expect(QUESTION_TYPES).toEqual([
      'choice', 'multi_choice', 'fill_blank', 'true_false',
      'short_answer', 'proof', 'calculation',
      'geometry_synthesis', 'algebra_synthesis', 'new_definition', 'circle_synthesis',
    ]);
    expect(isQuestionType('multi_choice')).toBe(true);
    expect(isQuestionType('true_false')).toBe(true);
    expect(isQuestionType('geometry_synthesis')).toBe(true);
    expect(isQuestionType('algebra_synthesis')).toBe(true);
    expect(isQuestionType('new_definition')).toBe(true);
    expect(isQuestionType('circle_synthesis')).toBe(true);
    expect(isQuestionType('essay')).toBe(false);
    expect(isQuestionType(null)).toBe(false);
    expect(isQuestionType(1)).toBe(false);
  });

  it('主观题型集合含 short_answer/proof 与数学四类综合题', () => {
    for (const t of [
      'short_answer', 'proof', 'geometry_synthesis', 'algebra_synthesis',
      'new_definition', 'circle_synthesis',
    ]) {
      expect(isSubjectiveQuestionType(t)).toBe(true);
    }
    for (const t of ['choice', 'multi_choice', 'true_false', 'fill_blank', 'calculation', 'essay', null]) {
      expect(isSubjectiveQuestionType(t)).toBe(false);
    }
  });
});
