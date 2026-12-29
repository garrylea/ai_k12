import type { AwardResult } from '../../points/points.service.js';

export type PaperPracticeBatchSize = 1 | 2 | 3;
export type PaperPracticeStatus = 'not_started' | 'in_progress' | 'completed';

export interface PaperPracticeQuestionDto {
  questionId: number;
  questionNo: number;
  subNo: number;
  text: string;
  type: string;
  options: unknown[] | null;
  materialText: string | null;
  materialUrl: string | null;
  materialPosition: string | null;
  source: string | null;
}

export interface PaperPracticeStartDto {
  paperId: number;
  batchSize: PaperPracticeBatchSize;
}

export interface PaperPracticeUpdateBatchSizeDto {
  batchSize: PaperPracticeBatchSize;
}

export interface PaperPracticeBatchCompleteDto {
  questionIds: number[];
}

export interface PaperPracticeBatchCompleteResponseDto {
  recordId: number;
  created: boolean;
}

export interface PaperPracticeStartGroupDto {
  /** 可选；不传用按题型累计的默认时长。 */
  durationMinutes?: number;
}

export interface PaperPracticeActiveGroupDto {
  questionIds: number[];
  deadlineAt: string;
  remainingSeconds: number;
}

export interface PaperPracticeResultRecordDto {
  questionId: number;
  isCorrect: boolean;
  method: string;
  studentAnswer: string;
  referenceAnswer: string | null;
  analysis: string | null;
  needsSelfAssess: boolean;
  selfAssessment: 'correct' | 'incorrect' | null;
}

export interface PaperPracticeGroupResultDto {
  timedOut: boolean;
  questions: PaperPracticeQuestionDto[];
  records: PaperPracticeResultRecordDto[];
}

export interface PaperPracticeStatusItemDto {
  paperId: number;
  status: PaperPracticeStatus;
  sessionId?: number;
  completedQuestionCount: number;
  totalQuestionCount: number;
}

export interface PaperPracticeStatusesDto {
  items: PaperPracticeStatusItemDto[];
}

export interface PaperPracticeSummaryDto {
  completedQuestionCount: number;
  totalQuestionCount: number;
  objectiveCorrectCount: number;
  objectiveTotalCount: number;
  selfAssessmentCount: number;
  unscoredCount: number;
}

export interface PaperPracticeSessionDto {
  sessionId: number;
  sessionUid: string;
  paperId: number;
  paperTitle: string;
  subjectId: number;
  status: 'in_progress' | 'completed';
  batchSize: PaperPracticeBatchSize;
  completedQuestionCount: number;
  totalQuestionCount: number;
  questions: PaperPracticeQuestionDto[];
  /** 下一组（尚未开始）的默认限时分钟数；没有下一组时不返回。 */
  defaultDurationMinutes?: number;
  /** 当前组正在计时作答时返回；questions 为当前组全部题目。 */
  activeGroup?: PaperPracticeActiveGroupDto;
  /** 当前组已作答记录（刷新/续做恢复用）。 */
  activeRecords?: PaperPracticeResultRecordDto[];
  /** 当前组已答完或超时自动交组，前端直接展示本组结果页。 */
  groupResult?: PaperPracticeGroupResultDto;
  needsCompletion: boolean;
  summary?: PaperPracticeSummaryDto;
}

export interface PaperPracticeCompletionDto {
  completed: true;
  summary: PaperPracticeSummaryDto;
  points?: AwardResult;
  pointsAwardFailed?: true;
}
