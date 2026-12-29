import { describe, expect, it } from 'vitest';
import {
  calculatePaperPracticeProgress,
  defaultGroupDurationMinutes,
  groupPaperQuestions,
  isPaperQuestionGroupAnswered,
  selectNextPaperPracticeGroups,
  type PaperPracticeAnswerState,
  type PaperPracticeQuestionRow,
} from './paper-practice.logic.js';

function row(overrides: Partial<PaperPracticeQuestionRow> = {}): PaperPracticeQuestionRow {
  return {
    questionId: 1,
    questionNo: 1,
    subNo: 0,
    text: '题干',
    type: 'choice',
    options: null,
    materialText: null,
    materialUrl: null,
    subjectId: 1,
    hasAnswer: 1,
    source: null,
    ...overrides,
  };
}

function done(overrides: Partial<PaperPracticeAnswerState> = {}): PaperPracticeAnswerState {
  return {
    judgedAt: new Date('2026-12-02T10:00:00Z'),
    method: 'exact',
    selfAssessState: null,
    ...overrides,
  };
}

describe('paper-practice logic', () => {
  it('groups all sub-questions under one original question number', () => {
    const groups = groupPaperQuestions([
      row({ questionId: 1, questionNo: 26, subNo: 1 }),
      row({ questionId: 2, questionNo: 26, subNo: 2 }),
      row({ questionId: 3, questionNo: 27, subNo: 0 }),
    ]);

    expect(groups.map((g) => g.questionNo)).toEqual([26, 27]);
    expect(groups[0].questions.map((q) => q.questionId)).toEqual([1, 2]);
  });

  it('counts one completed original question only after every sub-question is judged', () => {
    const groups = groupPaperQuestions([
      row({ questionId: 1, questionNo: 26, subNo: 1 }),
      row({ questionId: 2, questionNo: 26, subNo: 2 }),
      row({ questionId: 3, questionNo: 27, subNo: 0 }),
    ]);

    expect(calculatePaperPracticeProgress(groups, new Map([
      [1, done()],
      [3, done()],
    ]))).toEqual({ completedQuestionCount: 1, totalQuestionCount: 2 });
  });

  it('does not count default-incorrect self-assessments until confirmed', () => {
    const groups = groupPaperQuestions([row({ questionId: 1, questionNo: 1 })]);

    expect(calculatePaperPracticeProgress(groups, new Map([
      [1, done({ method: 'self_assess', selfAssessState: 'default_incorrect' })],
    ])).completedQuestionCount).toBe(0);
    expect(calculatePaperPracticeProgress(groups, new Map([
      [1, done({ method: 'self_assess', selfAssessState: 'confirmed_incorrect' })],
    ])).completedQuestionCount).toBe(1);
  });

  it('still selects a group with an unconfirmed default-incorrect answer', () => {
    const groups = groupPaperQuestions([
      row({ questionId: 1, questionNo: 1 }),
      row({ questionId: 2, questionNo: 2 }),
    ]);

    const selected = selectNextPaperPracticeGroups(groups, new Map([
      [1, done({ method: 'self_assess', selfAssessState: 'default_incorrect' })],
    ]), 2);

    // spec：未确认的 default_incorrect 仍属未完成，会被重新抽到。
    expect(selected.map((g) => g.questionNo)).toEqual([1, 2]);
  });

  it('counts a submitted no-standard-answer row as completed', () => {
    const groups = groupPaperQuestions([row({ questionId: 1, questionNo: 1, hasAnswer: 0 })]);

    expect(calculatePaperPracticeProgress(groups, new Map([
      [1, done({ method: 'unanswered' })],
    ])).completedQuestionCount).toBe(1);
  });

  it('selects the first N incomplete original-question groups in paper order', () => {
    const groups = groupPaperQuestions([
      row({ questionId: 1, questionNo: 1 }),
      row({ questionId: 2, questionNo: 2 }),
      row({ questionId: 3, questionNo: 3 }),
    ]);

    const selected = selectNextPaperPracticeGroups(groups, new Map([
      [1, done()],
    ]), 2);

    expect(selected.map((g) => g.questionNo)).toEqual([2, 3]);
  });

  it('computes group default duration as sum of each original question type duration', () => {
    const groups = groupPaperQuestions([
      row({ questionId: 1, questionNo: 1, type: 'choice' }),
      row({ questionId: 2, questionNo: 2, type: 'fill_blank' }),
      row({ questionId: 3, questionNo: 3, type: 'new_definition' }),
    ]);

    expect(defaultGroupDurationMinutes(groups.slice(0, 2))).toBe(15);
    expect(defaultGroupDurationMinutes(groups.slice(2))).toBe(25);
    expect(defaultGroupDurationMinutes([
      ...groups.slice(0, 1),
      ...groupPaperQuestions([
        row({ questionId: 4, questionNo: 4, subNo: 1, type: 'proof' }),
        row({ questionId: 5, questionNo: 4, subNo: 2, type: 'proof' }),
      ]),
    ])).toBe(20);
  });

  it('treats an answered-but-unconfirmed self-assessment group as answered', () => {
    const [group] = groupPaperQuestions([row({ questionId: 1, questionNo: 1, type: 'proof' })]);

    expect(isPaperQuestionGroupAnswered(group, new Map([
      [1, done({ method: 'self_assess', selfAssessState: 'default_incorrect' })],
    ]))).toBe(true);
    expect(isPaperQuestionGroupAnswered(group, new Map())).toBe(false);
  });
});
