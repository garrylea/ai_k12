/**
 * 题库题型白名单。
 * - multi_choice：物理多选题（2026-12-08 补入）
 * - geometry_synthesis / algebra_synthesis / new_definition / circle_synthesis：
 *   数学新增「几综 / 代综 / 新定义 / 圆综」解答综合题（2026-12-20），code 与中考模型大类一致。
 */
export const QUESTION_TYPES = [
  'choice', 'multi_choice', 'fill_blank', 'true_false',
  'short_answer', 'proof', 'calculation',
  'geometry_synthesis', 'algebra_synthesis', 'new_definition', 'circle_synthesis',
] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

export function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === 'string' && (QUESTION_TYPES as readonly string[]).includes(value);
}

/** 主观题型：会话自评模式下不判对错；数学四类综合题按解答题处理（与 short_answer/proof 同口径）。 */
export const SUBJECTIVE_QUESTION_TYPES = [
  'short_answer', 'proof',
  'geometry_synthesis', 'algebra_synthesis', 'new_definition', 'circle_synthesis',
] as const;

export function isSubjectiveQuestionType(value: unknown): boolean {
  return typeof value === 'string'
    && (SUBJECTIVE_QUESTION_TYPES as readonly string[]).includes(value);
}
