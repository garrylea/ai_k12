import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PaperPracticeRepository } from '../../database/repositories/paper-practice.repo.js';
import { PaperPracticeBatchRecordsRepository } from '../../database/repositories/paper-practice-batch-records.repo.js';
import type {
  PaperPracticeAnswerRow,
  PaperPracticeSessionRow,
} from '../../database/repositories/paper-practice.repo.js';
import { SpecialPracticeSessionsRepository } from '../../database/repositories/special-practice-sessions.repo.js';
import {
  materialPositionFor,
  paperTaskCode,
  SUBJECT_MATH,
  SUBJECT_PHYSICS,
} from '../../common/subject-config.js';
import { parseOptions } from '../../common/utils/parse-options.util.js';
import { PointsService } from '../points/points.service.js';
import {
  calculatePaperPracticeProgress,
  groupPaperQuestions,
  isPaperQuestionGroupComplete,
  selectNextPaperPracticeGroups,
  type PaperPracticeAnswerState,
  type PaperPracticeQuestionRow,
  type PaperQuestionGroup,
} from './paper-practice.logic.js';
import type {
  PaperPracticeBatchSize,
  PaperPracticeQuestionDto,
  PaperPracticeCompletionDto,
  PaperPracticeSessionDto,
  PaperPracticeStatusesDto,
  PaperPracticeBatchCompleteDto,
  PaperPracticeBatchCompleteResponseDto,
} from './dto/paper-practice.dto.js';

const PAPER_PRACTICE_SUBJECTS = new Set([SUBJECT_MATH, SUBJECT_PHYSICS]);

function isBatchSize(value: unknown): value is PaperPracticeBatchSize {
  return value === 1 || value === 2 || value === 3;
}

function normalizeBatchSize(value: number | null | undefined): PaperPracticeBatchSize {
  return isBatchSize(value) ? value : 2;
}

function moduleForSubject(subjectId: number): 'math_paper_practice' | 'physics_paper_practice' {
  return subjectId === SUBJECT_PHYSICS ? 'physics_paper_practice' : 'math_paper_practice';
}

function practiceTitle(title: string): string {
  return `分段练习：${title}`.slice(0, 120);
}

function answerMap(rows: PaperPracticeAnswerRow[]): Map<number, PaperPracticeAnswerState> {
  return new Map(rows.map((row) => [
    Number(row.question_id),
    {
      judgedAt: row.judged_at ? new Date(row.judged_at) : null,
      method: row.method,
      selfAssessState: row.self_assess_state,
    },
  ]));
}

function questionDto(groupQuestions: PaperQuestionGroup['questions']): PaperPracticeQuestionDto[] {
  return groupQuestions.map((q) => ({
    questionId: Number(q.questionId),
    questionNo: Number(q.questionNo),
    subNo: Number(q.subNo),
    text: q.text,
    type: q.type,
    options: parseOptions(q.options),
    materialText: q.materialText,
    materialUrl: q.materialUrl,
    materialPosition: materialPositionFor(q.subjectId),
    source: q.source,
  }));
}

@Injectable()
export class PaperPracticeService {
  private readonly logger = new Logger(PaperPracticeService.name);

  constructor(
    private readonly repo: PaperPracticeRepository,
    private readonly sessionsRepo: SpecialPracticeSessionsRepository,
    private readonly pointsService: PointsService,
    private readonly batchRecordsRepo: PaperPracticeBatchRecordsRepository,
  ) {}

  private assertSubject(subjectId: number): void {
    if (!PAPER_PRACTICE_SUBJECTS.has(Number(subjectId))) {
      throw new BadRequestException('分段练习仅支持数学和物理');
    }
  }

  async start(studentId: number, input: { paperId: number; batchSize: number }): Promise<{ sessionId: number }> {
    const paper = await this.repo.findPaper(input.paperId);
    if (!paper) throw new NotFoundException(`试卷不存在：${input.paperId}`);
    this.assertSubject(Number(paper.subject_id));
    if (!isBatchSize(input.batchSize)) {
      throw new BadRequestException('batchSize 仅允许 1 / 2 / 3');
    }

    const existing = await this.repo.findLatestSession(studentId, input.paperId);
    if (existing && !existing.completed_at) {
      await this.repo.updateBatchSize(Number(existing.id), studentId, input.batchSize);
      return { sessionId: Number(existing.id) };
    }

    const questions = await this.repo.findPaperQuestions(input.paperId);
    const groups = groupPaperQuestions(questions);
    if (groups.length === 0) {
      throw new BadRequestException('该试卷暂无可练习题目');
    }
    const attemptNo = (await this.repo.countSessions(studentId, input.paperId)) + 1;
    const sessionId = await this.sessionsRepo.createPaperPracticeSession({
      sessionUid: `paper-practice:${studentId}:${input.paperId}:${attemptNo}`,
      studentId,
      subjectId: Number(paper.subject_id),
      module: moduleForSubject(Number(paper.subject_id)),
      title: practiceTitle(paper.title),
      questionCount: groups.length,
      paperId: input.paperId,
      batchSize: input.batchSize,
    });
    return { sessionId };
  }

  async getSession(studentId: number, sessionId: number): Promise<PaperPracticeSessionDto> {
    const session = await this.repo.findSessionByIdOwned(sessionId, studentId);
    if (!session) throw new NotFoundException({ code: 1002, message: '分段练习会话不存在' });
    return this.toSessionDto(session);
  }

  async updateBatchSize(
    studentId: number,
    sessionId: number,
    batchSize: number,
  ): Promise<PaperPracticeSessionDto> {
    if (!isBatchSize(batchSize)) {
      throw new BadRequestException('batchSize 仅允许 1 / 2 / 3');
    }
    const affected = await this.repo.updateBatchSize(sessionId, studentId, batchSize);
    if (affected === 0) throw new NotFoundException({ code: 1002, message: '分段练习会话不存在' });
    return this.getSession(studentId, sessionId);
  }

  async resolveJudgeContext(
    studentId: number,
    input: { sessionUid?: string; subjectId: number; questionId: number },
  ): Promise<{
    sessionId: number;
    subjectId: number;
    module: 'math_paper_practice' | 'physics_paper_practice';
    title: string;
    questionCount: number;
  }> {
    if (!input.sessionUid) {
      throw new BadRequestException('分段练习判题必须携带 sessionUid');
    }
    const session = await this.repo.findSessionByUidOwned(input.sessionUid, studentId);
    if (!session) {
      throw new NotFoundException({ code: 1002, message: '分段练习会话不存在' });
    }
    if (session.completed_at) {
      throw new ConflictException({ code: 4101, message: '分段练习已完成，不能再作答' });
    }
    if (Number(session.subject_id) !== Number(input.subjectId)) {
      throw new BadRequestException('题目学科与分段练习不一致');
    }
    const belongs = await this.repo.questionBelongsToPaper(
      Number(session.paper_id),
      Number(input.questionId),
    );
    if (!belongs) {
      throw new BadRequestException('题目不在该分段练习试卷中');
    }
    return {
      sessionId: Number(session.id),
      subjectId: Number(session.subject_id),
      module: session.module,
      title: session.title ?? '',
      questionCount: Number(session.question_count),
    };
  }

  async statuses(studentId: number, subjectId: number): Promise<PaperPracticeStatusesDto> {
    this.assertSubject(subjectId);
    const papers = await this.repo.listPapers(subjectId);
    const sessions = await this.repo.listPaperPracticeSessions(studentId, subjectId);
    const latestByPaper = new Map<number, PaperPracticeSessionRow>();
    for (const session of sessions) {
      const paperId = Number(session.paper_id);
      const current = latestByPaper.get(paperId);
      if (!current || (current.completed_at != null && session.completed_at == null)) {
        latestByPaper.set(paperId, session);
      }
    }

    const items = [];
    for (const paper of papers) {
      const session = latestByPaper.get(Number(paper.id));
      if (!session) {
        items.push({
          paperId: Number(paper.id),
          status: 'not_started' as const,
          completedQuestionCount: 0,
          totalQuestionCount: 0,
        });
        continue;
      }
      const state = await this.toSessionDto(session);
      items.push({
        paperId: Number(paper.id),
        status: session.completed_at ? 'completed' as const : 'in_progress' as const,
        sessionId: Number(session.id),
        completedQuestionCount: state.completedQuestionCount,
        totalQuestionCount: state.totalQuestionCount,
      });
    }
    return { items };
  }

  async complete(studentId: number, sessionId: number): Promise<PaperPracticeCompletionDto> {
    const session = await this.repo.findSessionByIdOwned(sessionId, studentId);
    if (!session) throw new NotFoundException({ code: 1002, message: '分段练习会话不存在' });

    const [questions, answers] = await Promise.all([
      this.repo.findPaperQuestions(Number(session.paper_id)),
      this.repo.findAnswers(sessionId),
    ]);
    const groups = groupPaperQuestions(questions);
    const states = answerMap(answers);
    const progress = calculatePaperPracticeProgress(groups, states);
    if (groups.length === 0 || progress.completedQuestionCount !== progress.totalQuestionCount) {
      throw new ConflictException({ code: 1001, message: '整卷尚未完成，不能结算' });
    }

    const summary = this.buildSummary(questions, answers, progress);

    let points;
    let pointsAwardFailed = false;
    try {
      const awarded = await this.pointsService.award({
        studentId,
        taskCode: paperTaskCode(Number(session.subject_id)),
        dedupeKey: `paper-practice:${studentId}:${session.paper_id}`,
        refType: 'paper_practice',
        refId: sessionId,
      });
      points = {
        ...awarded,
        pointsAwarded: awarded.reason ? 0 : awarded.pointsAwarded,
      };
    } catch (err) {
      pointsAwardFailed = true;
      this.logger.warn(
        `paper practice points award failed (student=${studentId}, session=${sessionId}): ${err}`,
      );
    }

    if (!session.completed_at) {
      await this.repo.markCompleted(sessionId, studentId);
    }
    return {
      completed: true,
      summary,
      ...(points ? { points } : {}),
      ...(pointsAwardFailed ? { pointsAwardFailed: true as const } : {}),
    };
  }

  async recordCompletedBatch(
    studentId: number,
    sessionId: number,
    questionIds: number[],
  ): Promise<PaperPracticeBatchCompleteResponseDto> {
    const session = await this.repo.findSessionByIdOwned(sessionId, studentId);
    if (!session) throw new NotFoundException({ code: 1002, message: '分段练习会话不存在' });

    const requestedIds = [...new Set(questionIds)];
    if (requestedIds.length === 0) {
      throw new BadRequestException('questionIds 不能为空');
    }

    const [paper, rows, answers] = await Promise.all([
      this.repo.findPaper(Number(session.paper_id)),
      this.repo.findPaperQuestions(Number(session.paper_id)),
      this.repo.findAnswers(sessionId),
    ]);
    if (!paper) throw new NotFoundException(`试卷不存在：${session.paper_id}`);

    const requestedSet = new Set(requestedIds);
    const directlySelected = rows.filter((row) => requestedSet.has(Number(row.questionId)));
    if (directlySelected.length !== requestedSet.size) {
      throw new BadRequestException('questionIds 包含不属于该试卷的题目');
    }

    // 客户端可能只上报同题号的某一个小问；记录必须以“原卷题号组”为单位，
    // 自动补齐同一 question_no 下的全部小问，避免详情只回放半道题。
    const selectedQuestionNos = new Set(directlySelected.map((row) => Number(row.questionNo)));
    const batchGroups = groupPaperQuestions(
      rows.filter((row) => selectedQuestionNos.has(Number(row.questionNo))),
    );
    const states = answerMap(answers);
    if (batchGroups.some((group) => !isPaperQuestionGroupComplete(group, states))) {
      throw new ConflictException({ code: 1001, message: '本组尚未完成，不能生成练习记录' });
    }

    const batchQuestionIds = batchGroups
      .flatMap((group) => group.questions.map((q) => Number(q.questionId)))
      .sort((a, b) => a - b);
    const answerByQuestion = new Map(
      answers.map((answer) => [Number(answer.question_id), answer]),
    );
    const correctCount = batchGroups.filter((group) => group.questions.every(
      (q) => Number(answerByQuestion.get(Number(q.questionId))?.is_correct) === 1,
    )).length;
    const unscoredCount = batchGroups.filter((group) => group.questions.every(
      (q) => Number(q.hasAnswer) === 0,
    )).length;
    const startNo = batchGroups[0]!.questionNo;
    const endNo = batchGroups[batchGroups.length - 1]!.questionNo;
    const range = startNo === endNo ? `第 ${startNo} 题` : `第 ${startNo}–${endNo} 题`;
    const title = `分段练习：${paper.title} · ${range}`.slice(0, 120);

    const recorded = await this.batchRecordsRepo.createOrGet({
      sessionId,
      studentId,
      subjectId: Number(session.subject_id),
      paperId: Number(session.paper_id),
      batchKey: batchQuestionIds.join(','),
      title,
      questionIds: batchQuestionIds,
      totalCount: batchGroups.length,
      correctCount,
      unscoredCount,
    });
    return { recordId: recorded.id, created: recorded.created };
  }

  private async toSessionDto(session: PaperPracticeSessionRow): Promise<PaperPracticeSessionDto> {
    const [paper, rows, answers] = await Promise.all([
      this.repo.findPaper(Number(session.paper_id)),
      this.repo.findPaperQuestions(Number(session.paper_id)),
      this.repo.findAnswers(Number(session.id)),
    ]);
    if (rows.length === 0) {
      throw new BadRequestException('试卷暂无可练习题目');
    }
    const groups = groupPaperQuestions(rows);
    const answerStates = answerMap(answers);
    const progress = calculatePaperPracticeProgress(groups, answerStates);
    const completed = session.completed_at != null;
    const nextGroups = completed
      ? []
      : selectNextPaperPracticeGroups(
          groups,
          answerStates,
          normalizeBatchSize(session.paper_batch_size),
        );
    const needsCompletion = !completed && nextGroups.length === 0;
    return {
      sessionId: Number(session.id),
      sessionUid: session.session_uid,
      paperId: Number(session.paper_id),
      paperTitle: paper?.title ?? session.title ?? '',
      subjectId: Number(session.subject_id),
      status: completed ? 'completed' : 'in_progress',
      batchSize: normalizeBatchSize(session.paper_batch_size),
      completedQuestionCount: progress.completedQuestionCount,
      totalQuestionCount: progress.totalQuestionCount,
      questions: nextGroups.flatMap((group) => questionDto(group.questions)),
      needsCompletion,
      ...(completed ? { summary: this.buildSummary(rows, answers, progress) } : {}),
    };
  }

  private buildSummary(
    questions: PaperPracticeQuestionRow[],
    answers: PaperPracticeAnswerRow[],
    progress: { completedQuestionCount: number; totalQuestionCount: number },
  ) {
    const answerByQuestion = new Map(answers.map((row) => [Number(row.question_id), row]));
    const selfAssessmentCount = questions.filter(
      (q) => answerByQuestion.get(Number(q.questionId))?.method === 'self_assess',
    ).length;
    const unscoredCount = questions.filter((q) => Number(q.hasAnswer) === 0).length;
    const objectiveRows = questions.filter((q) => {
      const method = answerByQuestion.get(Number(q.questionId))?.method;
      return Number(q.hasAnswer) !== 0 && method !== 'self_assess';
    });
    return {
      completedQuestionCount: progress.completedQuestionCount,
      totalQuestionCount: progress.totalQuestionCount,
      objectiveCorrectCount: objectiveRows.filter(
        (q) => Number(answerByQuestion.get(Number(q.questionId))?.is_correct) === 1,
      ).length,
      objectiveTotalCount: objectiveRows.length,
      selfAssessmentCount,
      unscoredCount,
    };
  }
}
