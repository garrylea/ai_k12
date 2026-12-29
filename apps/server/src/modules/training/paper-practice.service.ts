import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PaperPracticeRepository } from '../../database/repositories/paper-practice.repo.js';
import { PaperPracticeBatchRecordsRepository } from '../../database/repositories/paper-practice-batch-records.repo.js';
import type {
  PaperPracticeAnswerRow,
  PaperPracticeSessionRow,
} from '../../database/repositories/paper-practice.repo.js';
import { SpecialPracticeSessionsRepository } from '../../database/repositories/special-practice-sessions.repo.js';
import {
  isPaperPracticeSubject,
  materialPositionFor,
  paperPracticeModuleFor,
  paperTaskCode,
  type PaperPracticeModule,
} from '../../common/subject-config.js';
import { parseOptions } from '../../common/utils/parse-options.util.js';
import { PointsService } from '../points/points.service.js';
import {
  calculatePaperPracticeProgress,
  defaultGroupDurationMinutes,
  groupPaperQuestions,
  isPaperQuestionGroupAnswered,
  isPaperQuestionGroupComplete,
  selectNextPaperPracticeGroups,
  type PaperPracticeAnswerState,
  type PaperPracticeQuestionRow,
  type PaperQuestionGroup,
} from './paper-practice.logic.js';
import type {
  PaperPracticeActiveGroupDto,
  PaperPracticeBatchSize,
  PaperPracticeGroupResultDto,
  PaperPracticeQuestionDto,
  PaperPracticeResultRecordDto,
  PaperPracticeCompletionDto,
  PaperPracticeSessionDto,
  PaperPracticeStatusesDto,
  PaperPracticeBatchCompleteDto,
  PaperPracticeBatchCompleteResponseDto,
} from './dto/paper-practice.dto.js';

const MAX_GROUP_DURATION_MINUTES = 300;

function parseActiveQuestionIds(raw: string | null | undefined): number[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);
}

function isBatchSize(value: unknown): value is PaperPracticeBatchSize {
  return value === 1 || value === 2 || value === 3;
}

function normalizeBatchSize(value: number | null | undefined): PaperPracticeBatchSize {
  return isBatchSize(value) ? value : 1;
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

function parseRecordQuestionIds(raw: number[] | string): number[] {
  try {
    const parsed = Array.isArray(raw) ? raw : JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is number => Number.isInteger(id) && id > 0)
      : [];
  } catch {
    return [];
  }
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
    if (!isPaperPracticeSubject(subjectId)) {
      throw new BadRequestException('分段练习仅支持数学、物理、道法和语文');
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
      module: paperPracticeModuleFor(Number(paper.subject_id))!,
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

  /**
   * 开始当前组计时：可选传入本组时长（不传用题型默认时长之和）。
   * 已有运行中的组时幂等返回当前会话状态；已过期的组由 getSession 路径自动交组。
   */
  async startGroup(
    studentId: number,
    sessionId: number,
    input: { durationMinutes?: number },
  ): Promise<PaperPracticeSessionDto> {
    const session = await this.repo.findSessionByIdOwned(sessionId, studentId);
    if (!session) throw new NotFoundException({ code: 1002, message: '分段练习会话不存在' });
    if (session.completed_at) {
      throw new ConflictException({ code: 4101, message: '分段练习已完成，不能再作答' });
    }
    if (parseActiveQuestionIds(session.paper_group_question_ids).length > 0) {
      return this.toSessionDto(session);
    }
    const [rows, answers] = await Promise.all([
      this.repo.findPaperQuestions(Number(session.paper_id)),
      this.repo.findAnswers(sessionId),
    ]);
    if (rows.length === 0) throw new BadRequestException('试卷暂无可练习题目');
    const groups = groupPaperQuestions(rows);
    const states = answerMap(answers);
    const nextGroups = selectNextPaperPracticeGroups(
      groups,
      states,
      normalizeBatchSize(session.paper_batch_size),
    );
    if (nextGroups.length === 0) return this.toSessionDto(session);

    const defaultMinutes = defaultGroupDurationMinutes(nextGroups);
    let minutes = defaultMinutes;
    if (input.durationMinutes !== undefined && input.durationMinutes !== null) {
      if (
        !Number.isInteger(input.durationMinutes)
        || input.durationMinutes < 1
        || input.durationMinutes > MAX_GROUP_DURATION_MINUTES
      ) {
        throw new BadRequestException(`本组时长仅允许 1-${MAX_GROUP_DURATION_MINUTES} 的整数分钟`);
      }
      minutes = input.durationMinutes;
    }
    const questionIds = [...new Set(
      nextGroups.flatMap((group) => group.questions.map((q) => Number(q.questionId))),
    )].sort((a, b) => a - b);
    const deadlineAt = new Date(Date.now() + minutes * 60000);
    const affected = await this.repo.startGroup(sessionId, studentId, questionIds, deadlineAt);
    if (affected === 0) throw new ConflictException({ code: 4101, message: '分段练习状态已变化，请刷新重试' });
    session.paper_group_question_ids = questionIds.join(',');
    session.paper_group_deadline_at = deadlineAt;
    session.paper_group_timed_out_at = null;
    return this.toSessionDto(session);
  }

  async resolveJudgeContext(
    studentId: number,
    input: { sessionUid?: string; subjectId: number; questionId: number },
    options: { purpose?: 'judge' | 'self_assess' } = {},
  ): Promise<{
    sessionId: number;
    subjectId: number;
    module: PaperPracticeModule;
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
    const activeIds = parseActiveQuestionIds(session.paper_group_question_ids);
    if (activeIds.length === 0) {
      throw new ConflictException({ code: 1001, message: '请先开始本组答题，再提交答案' });
    }
    if (!activeIds.includes(Number(input.questionId))) {
      throw new BadRequestException('题目不在当前答题组中');
    }
    if (session.paper_group_timed_out_at != null) {
      throw new ConflictException({ code: 4101, message: '本组时间已到，不能再作答' });
    }
    const deadline = session.paper_group_deadline_at
      ? new Date(session.paper_group_deadline_at).getTime()
      : null;
    if (options.purpose !== 'self_assess' && deadline != null && deadline <= Date.now()) {
      await this.finalizeActiveGroupIfExpired(session);
      throw new ConflictException({ code: 4102, message: '本组答题时间已到，已自动交组' });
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

    const [questions, answers, paper] = await Promise.all([
      this.repo.findPaperQuestions(Number(session.paper_id)),
      this.repo.findAnswers(sessionId),
      this.repo.findPaper(Number(session.paper_id)),
    ]);
    const groups = groupPaperQuestions(questions);
    const states = answerMap(answers);
    const progress = calculatePaperPracticeProgress(groups, states);
    if (groups.length === 0 || progress.completedQuestionCount !== progress.totalQuestionCount) {
      throw new ConflictException({ code: 1001, message: '整卷尚未完成，不能结算' });
    }
    try {
      await this.backfillMissingBatchRecords(
        session,
        paper?.title ?? session.title ?? '',
        questions,
        answers,
      );
    } catch (err) {
      this.logger.warn(
        `paper practice batch backfill failed (student=${studentId}, session=${sessionId}): ${err}`,
      );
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
    // 未自评按错题处理：先把本组待确认自评（default_incorrect / 旧 NULL 行）收口为错，
    // 再做完成度校验与批次记录，不强制学生逐题自评。
    const batchQuestionIds = [...new Set(
      batchGroups.flatMap((group) => group.questions.map((q) => Number(q.questionId))),
    )];
    const confirmed = await this.repo.confirmPendingSelfAssessForQuestions(sessionId, batchQuestionIds);
    const currentAnswers = confirmed > 0 ? await this.repo.findAnswers(sessionId) : answers;
    const states = answerMap(currentAnswers);
    if (batchGroups.some((group) => !isPaperQuestionGroupComplete(group, states))) {
      throw new ConflictException({ code: 1001, message: '本组尚未完成，不能生成练习记录' });
    }

    const recorded = await this.createBatchRecord(
      session,
      paper.title,
      batchGroups,
      currentAnswers,
    );
    // 本组记录确认即视为结束当前组（结果页“继续下一组”/“今天到这里”都会走到这里）。
    const activeIds = parseActiveQuestionIds(session.paper_group_question_ids);
    if (activeIds.length > 0) {
      const batchIds = new Set(
        batchGroups.flatMap((group) => group.questions.map((q) => Number(q.questionId))),
      );
      if (activeIds.every((id) => batchIds.has(id))) {
        await this.repo.clearGroup(sessionId, studentId);
      }
    }
    return { recordId: recorded.id, created: recorded.created };
  }

  /** 同一批题目（已按原卷题号组补齐）生成一条幂等批次记录。 */
  private async createBatchRecord(
    session: PaperPracticeSessionRow,
    paperTitle: string,
    batchGroups: PaperQuestionGroup[],
    answers: PaperPracticeAnswerRow[],
  ): Promise<{ id: number; created: boolean }> {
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
    const title = `分段练习：${paperTitle} · ${range}`.slice(0, 120);

    return this.batchRecordsRepo.createOrGet({
      sessionId: Number(session.id),
      studentId: Number(session.student_id),
      subjectId: Number(session.subject_id),
      paperId: Number(session.paper_id),
      batchKey: batchQuestionIds.join(','),
      title,
      questionIds: batchQuestionIds,
      totalCount: batchGroups.length,
      correctCount,
      unscoredCount,
    });
  }

  /**
   * 补齐已完成后未落库的批次记录（2026-12-26）。
   *
   * 批次记录原本只靠结果页「继续下一组」上报；学生点「今天到这里」、直接离开或
   * 关闭页面时该批永远不会写入，练习记录里就少了这几题。读取会话 / 结算整卷时
   * 按原卷题号顺序把已完成且未被任何批次覆盖的题组补写成批次记录（幂等）。
   */
  private async backfillMissingBatchRecords(
    session: PaperPracticeSessionRow,
    paperTitle: string,
    rows: PaperPracticeQuestionRow[],
    answers: PaperPracticeAnswerRow[],
  ): Promise<void> {
    const groups = groupPaperQuestions(rows);
    const states = answerMap(answers);
    const existing = await this.batchRecordsRepo.listBySession(Number(session.id));
    const recordedIds = new Set<number>();
    for (const record of existing) {
      for (const id of parseRecordQuestionIds(record.question_ids)) recordedIds.add(Number(id));
    }

    const batchSize = normalizeBatchSize(session.paper_batch_size);
    const chunks: PaperQuestionGroup[][] = [];
    let current: PaperQuestionGroup[] = [];
    let prevIndex = -2;
    groups.forEach((group, index) => {
      const complete = isPaperQuestionGroupComplete(group, states);
      const uncovered = group.questions.some((q) => !recordedIds.has(Number(q.questionId)));
      if (!complete || !uncovered) {
        if (current.length > 0) chunks.push(current);
        current = [];
        prevIndex = -2;
        return;
      }
      if (current.length >= batchSize || prevIndex !== index - 1) {
        if (current.length > 0) chunks.push(current);
        current = [];
      }
      current.push(group);
      prevIndex = index;
    });
    if (current.length > 0) chunks.push(current);

    for (const chunk of chunks) {
      await this.createBatchRecord(session, paperTitle, chunk, answers);
    }
  }

  /** 判题入口发现当前组已过截止时间：自动交组（幂等）后由调用方返回 409。 */
  private async finalizeActiveGroupIfExpired(session: PaperPracticeSessionRow): Promise<void> {
    const activeIds = new Set(parseActiveQuestionIds(session.paper_group_question_ids));
    if (activeIds.size === 0) return;
    const [rows, answers] = await Promise.all([
      this.repo.findPaperQuestions(Number(session.paper_id)),
      this.repo.findAnswers(Number(session.id)),
    ]);
    const activeRows = rows.filter((row) => activeIds.has(Number(row.questionId)));
    if (activeRows.length === 0) return;
    await this.finalizeActiveGroupTimeout(session, activeRows, answers);
  }

  /**
   * 本组超时自动交组：
   * - 已判定/已确认作答原样保留；
   * - 待确认自评（default_incorrect）按「不表态默认错」收口；
   * - 未作答题落终态：有标准答案记 method='not_answered'（不改写答案、不进错题本），
   *   无标准答案记 method='unanswered'（与既有空答案守卫口径一致）。
   */
  private async finalizeActiveGroupTimeout(
    session: PaperPracticeSessionRow,
    activeRows: PaperPracticeQuestionRow[],
    answers: PaperPracticeAnswerRow[],
  ): Promise<void> {
    const answerByQuestion = new Map(answers.map((row) => [Number(row.question_id), row]));
    for (const row of activeRows) {
      const questionId = Number(row.questionId);
      const answer = answerByQuestion.get(questionId);
      const judged = !!answer?.judged_at && answer.method != null && answer.method !== '';
      if (judged) {
        if (
          answer.method === 'self_assess'
          && answer.self_assess_state !== 'confirmed_correct'
          && answer.self_assess_state !== 'confirmed_incorrect'
        ) {
          await this.repo.confirmPendingSelfAssessOnTimeout(Number(session.id), questionId);
        }
        continue;
      }
      const hasStandardAnswer = Number(row.hasAnswer) !== 0;
      await this.repo.upsertTimeoutUnanswered({
        sessionId: Number(session.id),
        questionId,
        questionOrder: Number(row.questionNo),
        method: hasStandardAnswer ? 'not_answered' : 'unanswered',
        isCorrect: hasStandardAnswer ? 0 : null,
      });
    }
    await this.repo.markGroupTimedOut(Number(session.id), Number(session.student_id));
  }

  /** 把作答行整理成结果页记录；active running 时只带已作答行，结果页时带全组。 */
  private async buildResultRecords(
    activeRows: PaperPracticeQuestionRow[],
    answers: PaperPracticeAnswerRow[],
    answeredOnly: boolean,
  ): Promise<PaperPracticeResultRecordDto[]> {
    const answerByQuestion = new Map(answers.map((row) => [Number(row.question_id), row]));
    const referenceAnswers = await this.repo.findQuestionAnswersByIds(
      activeRows.map((row) => Number(row.questionId)),
    );
    const records: PaperPracticeResultRecordDto[] = [];
    for (const row of activeRows) {
      const questionId = Number(row.questionId);
      const answer = answerByQuestion.get(questionId);
      if (!answer) continue;
      const judged = !!answer.judged_at && answer.method != null && answer.method !== '';
      if (answeredOnly && !judged) continue;
      const method = answer.method ?? 'not_answered';
      const state = answer.self_assess_state;
      records.push({
        questionId,
        isCorrect: Number(answer.is_correct) === 1,
        method,
        studentAnswer: answer.answer_text ?? '',
        referenceAnswer: referenceAnswers.get(questionId) ?? null,
        analysis: answer.analysis ?? null,
        needsSelfAssess: method === 'self_assess'
          && state !== 'confirmed_correct'
          && state !== 'confirmed_incorrect',
        selfAssessment: state === 'confirmed_correct'
          ? 'correct'
          : state === 'confirmed_incorrect'
            ? 'incorrect'
            : null,
      });
    }
    return records;
  }

  private async toSessionDto(sessionInput: PaperPracticeSessionRow): Promise<PaperPracticeSessionDto> {
    let session = sessionInput;
    const [paper, rows, answers] = await Promise.all([
      this.repo.findPaper(Number(session.paper_id)),
      this.repo.findPaperQuestions(Number(session.paper_id)),
      this.repo.findAnswers(Number(session.id)),
    ]);
    if (rows.length === 0) {
      throw new BadRequestException('试卷暂无可练习题目');
    }
    try {
      await this.backfillMissingBatchRecords(
        session,
        paper?.title ?? session.title ?? '',
        rows,
        answers,
      );
    } catch (err) {
      this.logger.warn(
        `paper practice batch backfill failed (student=${session.student_id}, session=${session.id}): ${err}`,
      );
    }
    const groups = groupPaperQuestions(rows);
    const answerStates = answerMap(answers);
    const progress = calculatePaperPracticeProgress(groups, answerStates);
    const completed = session.completed_at != null;
    const base = {
      sessionId: Number(session.id),
      sessionUid: session.session_uid,
      paperId: Number(session.paper_id),
      paperTitle: paper?.title ?? session.title ?? '',
      subjectId: Number(session.subject_id),
      status: completed ? 'completed' as const : 'in_progress' as const,
      batchSize: normalizeBatchSize(session.paper_batch_size),
      completedQuestionCount: progress.completedQuestionCount,
      totalQuestionCount: progress.totalQuestionCount,
    };
    if (completed) {
      return {
        ...base,
        questions: [],
        needsCompletion: false,
        summary: this.buildSummary(rows, answers, progress),
      };
    }

    const activeIds = parseActiveQuestionIds(session.paper_group_question_ids);
    if (activeIds.length > 0) {
      const activeSet = new Set(activeIds);
      const activeRows = rows.filter((row) => activeSet.has(Number(row.questionId)));
      if (activeRows.length > 0) {
        const activeGroups = groupPaperQuestions(activeRows);
        const complete = activeGroups.every((group) => isPaperQuestionGroupComplete(group, answerStates));
        const allAnswered = activeGroups.every((group) => isPaperQuestionGroupAnswered(group, answerStates));
        const deadlineMs = session.paper_group_deadline_at
          ? new Date(session.paper_group_deadline_at).getTime()
          : null;
        const expired = deadlineMs != null && deadlineMs <= Date.now();

        if (!complete && !allAnswered && expired) {
          await this.finalizeActiveGroupTimeout(session, activeRows, answers);
          const freshAnswers = await this.repo.findAnswers(Number(session.id));
          const freshProgress = calculatePaperPracticeProgress(groups, answerMap(freshAnswers));
          const records = await this.buildResultRecords(activeRows, freshAnswers, false);
          return {
            ...base,
            completedQuestionCount: freshProgress.completedQuestionCount,
            totalQuestionCount: freshProgress.totalQuestionCount,
            questions: [],
            groupResult: {
              timedOut: true,
              questions: questionDto(activeRows),
              records,
            },
            needsCompletion: false,
          };
        }

        if (complete || allAnswered) {
          const records = await this.buildResultRecords(activeRows, answers, false);
          const groupResult: PaperPracticeGroupResultDto = {
            timedOut: session.paper_group_timed_out_at != null,
            questions: questionDto(activeRows),
            records,
          };
          return {
            ...base,
            questions: [],
            groupResult,
            needsCompletion: false,
          };
        }

        const activeRecords = await this.buildResultRecords(activeRows, answers, true);
        return {
          ...base,
          questions: questionDto(activeRows),
          activeGroup: {
            questionIds: activeRows.map((row) => Number(row.questionId)),
            deadlineAt: session.paper_group_deadline_at
              ? new Date(session.paper_group_deadline_at).toISOString()
              : new Date().toISOString(),
            remainingSeconds: deadlineMs != null
              ? Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000))
              : 0,
          },
          activeRecords,
          needsCompletion: false,
        };
      }
      // 当前组题目已不可用：清掉失效组状态，继续按下一组处理。
      await this.repo.clearGroup(Number(session.id), Number(session.student_id));
      session = {
        ...session,
        paper_group_question_ids: null,
        paper_group_deadline_at: null,
        paper_group_timed_out_at: null,
      };
    }

    const nextGroups = selectNextPaperPracticeGroups(
      groups,
      answerStates,
      normalizeBatchSize(session.paper_batch_size),
    );
    const needsCompletion = nextGroups.length === 0;
    return {
      ...base,
      questions: nextGroups.flatMap((group) => questionDto(group.questions)),
      ...(nextGroups.length > 0
        ? { defaultDurationMinutes: defaultGroupDurationMinutes(nextGroups) }
        : {}),
      needsCompletion,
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
