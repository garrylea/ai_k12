/** GET /api/training/variations/me 的可选 query。 */
export interface VariationListQueryDto {
  /** 可选：只取某条错题条目的 pending 变式（错题本条目入口）。 */
  errorBookId?: number;
}

/** POST /api/training/variations/answers 入参。 */
export interface SubmitVariationAnswerDto {
  questionId: number;
  studentAnswer: string;
  /** 云端判题同意（会话级）：本地离线时只有 allowed 才走云端，缺省/denied 自评。 */
  judgeConsent?: 'allowed' | 'denied';
}

/** POST /api/training/variations/self-assess 入参。 */
export interface VariationSelfAssessDto {
  questionId: number;
  assessment: 'correct' | 'incorrect';
}
