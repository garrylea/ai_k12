/** 试卷题号可选的考试阶段；值直接对应 exam_papers.exam_type。 */
export const PAPER_EXAM_TYPES = ['全部', '期中', '期末', '模拟一', '模拟二', '零模'] as const;

export type PaperExamType = (typeof PAPER_EXAM_TYPES)[number];

export function isPaperExamType(value: unknown): value is PaperExamType {
  return typeof value === 'string' && (PAPER_EXAM_TYPES as readonly string[]).includes(value);
}

/** SQL 过滤值；“全部”不增加 exam_type 条件。 */
export function paperExamTypeFilter(examType: PaperExamType): string | null {
  return examType === '全部' ? null : examType;
}
