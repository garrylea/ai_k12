/** 题库题型白名单。multi_choice 为物理多选题（2026-12-08 补入）。 */
export const QUESTION_TYPES = [
  'choice', 'multi_choice', 'fill_blank', 'true_false',
  'short_answer', 'proof', 'calculation',
] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

export function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === 'string' && (QUESTION_TYPES as readonly string[]).includes(value);
}
