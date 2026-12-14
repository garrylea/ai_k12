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
  needsCompletion: boolean;
  summary?: PaperPracticeSummaryDto;
}

export interface PaperPracticeCompletionDto {
  completed: true;
  summary: PaperPracticeSummaryDto;
  points?: AwardResult;
  pointsAwardFailed?: true;
}
