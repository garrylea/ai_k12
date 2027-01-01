import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, InternalServerErrorException, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ExamPapersRepository } from '../../database/repositories/exam-papers.repo.js';
import type { PaperQuestionRow } from '../../database/repositories/exam-papers.repo.js';
// 注意：repo 类必须是值导入（非 import type）——NestJS DI 依赖
// emitDecoratorMetadata 的设计时类型，type-only import 运行时被擦除会导致
// 构造参数元数据退化为 Object、注入解析失败（ExamsModule 启动报错）。
import { ExamSessionsRepository } from '../../database/repositories/exam-sessions.repo.js';
import { MainErrorBooksRepository } from '../../database/repositories/main-error-books.repo.js';
import { QuestionSelfAssessmentsRepository } from '../../database/repositories/index.js';
import { JudgeCoreService } from '../practice/judge-core.service.js';
import { JudgeModeService } from '../practice/judge-mode.service.js';
import type { JudgeMode } from '../practice/judge-mode.service.js';
import { PointsService } from '../points/points.service.js';
import type { AwardResult } from '../points/points.service.js';
import { toPointsAwardDto } from '../points/dto/points.dto.js';
import type { EventsService } from '../analytics/events.service.js';
import { parseOptions } from '../../common/utils/parse-options.util.js';
import { asJudgeConsent, parseJudgeConsent } from '../../common/utils/judge-consent.util.js';
import { paperTaskCode, materialPositionFor } from '../../common/subject-config.js';
import { SUBJECTIVE_QUESTION_TYPES } from '../../common/question-types.js';
import {
  FULL_SCOPE_KEY,
  examScopeOf,
  parseScopeQuestionNos,
  parseSessionQuestionIdList,
  selectedScopeKey,
  type ExamScope,
} from '../../common/exam-scope.util.js';
import type { ExamSessionRow, ExamAnswerRow } from '../../database/repositories/exam-sessions.repo.js';
import type { ExamPaperDto, PaperDetailDto, PaperQueryDto } from './dto/paper-query.dto.js';
import type {
  ExamResultsDto, ExamSummaryDto, InProgressExamSessionDto, SessionCreatedDto, SessionCreateDto,
  SessionQuestionDto, SessionStateDto, SubmitAnswerDto,
} from './dto/session-create.dto.js';

/** 会话时长合法区间（分钟）。 */
const MIN_DURATION = 10;
const MAX_DURATION = 300;

/** 定时收卷：每分钟扫一次、过期后留 5 分钟宽限期再收；单轮最多处理 100 条。 */
const EXPIRED_SWEEP_INTERVAL_MS = 60_000;
const EXPIRED_SWEEP_BATCH_SIZE = 100;

/** 到点自动交卷的补交宽限期（秒）：前端倒计时归零时会先补交回答区里未提交的答案再收卷，
 *  该请求必然在 deadline 之后才到达；宽限期内照常保存供紧随的交卷补判，超过则按迟到作答拒绝。 */
const LATE_ANSWER_GRACE_MS = 30_000;

/** 客观题型：无论判题模式如何都走精确判题，绝不能退化为自评。 */
const EXACT_ONLY_TYPES = new Set(['choice', 'multi_choice', 'true_false']);

/** 真正主观的题型：自评模式下直接不判对错，交结果页对照参考答案自评。
 *  含数学四类综合题（几综/代综/新定义/圆综）；fill_blank/calculation 不在此列——它们必须
 *  先进 judgeQuestion 做归一化判等，只有不等且模式为 self_assess 时才降级自评。 */
const SUBJECTIVE_TYPES = new Set<string>(SUBJECTIVE_QUESTION_TYPES);

/** 自评模式 + 真正主观题型 -> 不判对错，交结果页对照参考答案自评。 */
export function selfAssessByMode(mode: 'local' | 'cloud' | 'self_assess', type: string): boolean {
  return mode === 'self_assess' && SUBJECTIVE_TYPES.has(type);
}

/**
 * 考试模块 service。
 *
 * Task 1：试卷列表 + 详情（白名单序列化，answer/explanation 一律剥离）。
 * Task 2：会话生命周期——创建/续考、单题提交（保存优先、后台判题）、交卷（幂等）、
 * 超时自动收卷、结果查询。
 *
 * 判题复用 JudgeCoreService（source='exam', sourceRefId=sessionId）：
 * 答错入错题本 / 答对清零由 JudgeCore 内部处理；本 service 只对
 * 「未作答按错计」与「补判失败」两类直接写 mainErrorRepo。
 */
@Injectable()
export class ExamsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExamsService.name);
  private expiredSweepTimer?: ReturnType<typeof setInterval>;
  private expiredSweepRunning = false;
  /** 后台判题任务按考试会话归组；交卷时必须先等这些任务落库，避免把在途题当未答。 */
  private readonly pendingJudges = new Map<number, Set<Promise<void>>>();
  /** 会话内逐题提交版本；只允许最新一次后台判题回填，防旧请求迟到覆盖重交答案。 */
  private readonly judgeVersions = new Map<number, Map<number, number>>();
  /** 后台提前交卷中的选题会话：重开新场时旧场异步收卷，新场立即创建返回。 */
  private readonly finalizingSessions = new Map<number, Promise<void>>();

  constructor(
    private readonly examPapersRepo: ExamPapersRepository,
    private readonly examSessionsRepo: ExamSessionsRepository,
    private readonly judgeCore: JudgeCoreService,
    private readonly mainErrorRepo: MainErrorBooksRepository,
    private readonly selfAssessRepo: QuestionSelfAssessmentsRepository,
    private readonly pointsService: PointsService,
    /** 埋点（Phase 2）：交卷打 exam_submitted。@Optional 让既有测试零参构造不炸。 */
    @Optional() private readonly events?: EventsService,
    /** 判题模式（local/cloud/self_assess）：缺依赖时按自评，既有 7 参构造不炸。 */
    @Optional() private readonly judgeMode?: JudgeModeService,
  ) {}

  onModuleInit(): void {
    if (this.expiredSweepTimer) return;
    this.expiredSweepTimer = setInterval(() => {
      void this.sweepExpiredSessions();
    }, EXPIRED_SWEEP_INTERVAL_MS);
    // 别让定时器拖住进程退出
    this.expiredSweepTimer.unref?.();
    // 启动立即扫一轮，清掉停服期间已过宽限期的挂起会话
    void this.sweepExpiredSessions();
  }

  onModuleDestroy(): void {
    if (this.expiredSweepTimer) {
      clearInterval(this.expiredSweepTimer);
      this.expiredSweepTimer = undefined;
    }
  }

  /**
   * 定时收卷：学生中途退出/关掉页面、未在截止点交卷时，deadline + 5 分钟后由服务端
   * 自动走与手动交卷相同的 finalizeSession（判分、错题本、积分、埋点）。
   * 单轮内逐条处理，单条失败只记日志不中断其余会话；上一轮未结束时跳过本轮。
   */
  async sweepExpiredSessions(): Promise<number> {
    if (this.expiredSweepRunning) return 0;
    this.expiredSweepRunning = true;
    let finalized = 0;
    try {
      const expired = await this.examSessionsRepo.findExpiredInProgress(EXPIRED_SWEEP_BATCH_SIZE);
      for (const session of expired) {
        if (this.finalizingSessions.has(session.id)) continue;
        try {
          await this.finalizeSession(session);
          finalized += 1;
        } catch (err) {
          this.logger.warn(
            `定时收卷失败（session=${session.id}）：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } catch (err) {
      this.logger.warn(
        `定时收卷扫描失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.expiredSweepRunning = false;
    }
    return finalized;
  }

  /** 试卷列表：透传筛选参数给 repo，行 -> ExamPaperDto 映射。 */
  async listPapers(query: PaperQueryDto): Promise<ExamPaperDto[]> {
    const rows = await this.examPapersRepo.findPapers(query);
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      year: row.year,
      district: row.district,
      examType: row.exam_type,
      gradeBand: row.grade_band,
      questionCount: row.question_count,
    }));
  }

  /** 试卷详情：题目元数据 + 推荐时长；试卷不存在 -> 404。 */
  async getPaperDetail(id: number): Promise<PaperDetailDto> {
    const paper = await this.examPapersRepo.findById(id);
    if (!paper) {
      throw new NotFoundException(`试卷不存在：${id}`);
    }
    const questions = await this.examPapersRepo.findQuestionsByPaperId(id);
    return {
      id: paper.id,
      title: paper.title,
      subjectId: Number(paper.subject_id),
      durationMinutes: computeRecommendedDuration(questions),
      questions: questions.map((q) => ({
        ...this.toSessionQuestion(q),
        hasAnswer: Number(q.hasAnswer) !== 0,
      })),
    };
  }

  /** 进行中会话（含整卷与选题测试），按 scope/题目范围计算题数。 */
  async listInProgress(studentId: number, paperId: number): Promise<{ items: InProgressExamSessionDto[] }> {
    if (!Number.isInteger(paperId) || paperId < 1) {
      throw new BadRequestException('paperId 须为正整数');
    }
    const sessions = (await this.examSessionsRepo.listInProgressByStudentPaper(studentId, paperId))
      .filter((s) => !this.finalizingSessions.has(s.id));
    const items: InProgressExamSessionDto[] = [];
    for (const session of sessions) {
      const questions = await this.loadSessionQuestions(session);
      items.push({
        sessionId: Number(session.id),
        ...this.scopeFields(session),
        durationMinutes: Number(session.duration_minutes),
        deadlineAt: session.deadline_at,
        remainingSeconds: Math.max(0, this.remainingSeconds(session)),
        questionCount: questions.length,
      });
    }
    return { items };
  }

  // ============================================================
  // Task 2：会话生命周期
  // ============================================================

  /** 开考/续考：同卷已有 in_progress 会话直接返回（不重置时长），否则新建。 */
  async createSession(studentId: number, dto: SessionCreateDto): Promise<SessionCreatedDto> {
    const paper = await this.examPapersRepo.findById(dto.paperId);
    if (!paper) throw new NotFoundException(`试卷不存在：${dto.paperId}`);
    const judgeConsent = parseJudgeConsent(dto.judgeConsent);
    const hasSelected = dto.questionNos !== undefined && dto.questionNos !== null;

    if (dto.finishInProgress !== undefined && typeof dto.finishInProgress !== 'boolean') {
      throw new BadRequestException('finishInProgress 须为布尔值');
    }
    if (dto.finishInProgress === true && !hasSelected) {
      throw new BadRequestException('finishInProgress 仅适用于选题测试');
    }

    if (!hasSelected) {
      const duration = dto.durationMinutes;
      if (!Number.isInteger(duration) || duration < MIN_DURATION || duration > MAX_DURATION) {
        throw new BadRequestException(`durationMinutes 仅允许 ${MIN_DURATION}-${MAX_DURATION} 的整数`);
      }
      const existing = await this.examSessionsRepo.findInProgressByStudentPaper(
        studentId, dto.paperId, FULL_SCOPE_KEY,
      );
      if (existing) {
        // 续考同样采用**本次**选择：前端每次开考都会带 judgeConsent，
        // 不更新会沿用上一次（甚至迁移前的 NULL），导致 allowed/denied 互相错位。
        if (judgeConsent) {
          await this.examSessionsRepo.updateJudgeConsent(existing.id, judgeConsent);
          existing.judge_consent = judgeConsent;
        }
        if (this.isExpired(existing)) {
          // 命中的 in_progress 会话已超时：先自动收卷（与 getSession 同语义）再返回
          // status='submitted'（前端 ExamRunPage 据此直接踢结果页），不新建会话
          await this.finalizeSession(existing);
          return {
            sessionId: existing.id, paperId: existing.paper_id, scope: 'full',
            paperTitle: paper.title, status: 'submitted',
            deadlineAt: existing.deadline_at, remainingSeconds: 0,
            questions: (await this.loadSessionQuestions(existing)).map((q) => this.toSessionQuestion(q)),
          };
        }
        return {
          sessionId: existing.id, paperId: existing.paper_id, scope: 'full',
          paperTitle: paper.title, deadlineAt: existing.deadline_at,
          remainingSeconds: this.remainingSeconds(existing),
          questions: (await this.loadSessionQuestions(existing)).map((q) => this.toSessionQuestion(q)),
        };
      }
      const deadlineAt = new Date(Date.now() + duration * 60000);
      const sessionId = await this.examSessionsRepo.create({
        studentId, paperId: dto.paperId, subjectId: paper.subject_id!,
        durationMinutes: duration, deadlineAt, judgeConsent: judgeConsent ?? null,
        scopeKey: FULL_SCOPE_KEY, questionIds: null,
      });
      const created = sessionRowStub(sessionId, dto.paperId, paper.subject_id!, FULL_SCOPE_KEY, null);
      return {
        sessionId, paperId: dto.paperId, scope: 'full', paperTitle: paper.title,
        deadlineAt, remainingSeconds: this.remainingSeconds({ deadline_at: deadlineAt }),
        questions: (await this.loadSessionQuestions(created)).map((q) => this.toSessionQuestion(q)),
      };
    }

    if (paper.subject_id !== 1 && paper.subject_id !== 4) {
      throw new BadRequestException('选题测试仅支持数学和物理');
    }
    const rawNos = dto.questionNos!;
    if (!Array.isArray(rawNos) || rawNos.length === 0
      || rawNos.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new BadRequestException('questionNos 须为非空正整数数组');
    }
    const duration = dto.durationMinutes;
    if (!Number.isInteger(duration) || duration < 5 || duration > 180) {
      throw new BadRequestException('选题测试时长仅允许 5–180 分钟');
    }
    const questionNos = [...new Set(rawNos)].sort((a, b) => a - b);
    const scopeKey = selectedScopeKey(questionNos);
    if (scopeKey.length > 512) throw new BadRequestException('选题数量过多');

    const allQuestions = await this.examPapersRepo.findQuestionsByPaperId(dto.paperId);
    const noSet = new Set(questionNos);
    const availableNos = new Set(allQuestions.map((q) => Number(q.questionNo)));
    if (questionNos.some((n) => !availableNos.has(n))) {
      throw new BadRequestException('题目不在该试卷题单中');
    }
    const selectedQuestions = allQuestions.filter((q) => noSet.has(Number(q.questionNo)));
    const questionIds = [...new Set(selectedQuestions.map((q) => Number(q.questionId)))].sort((a, b) => a - b);
    if (questionIds.length === 0) throw new BadRequestException('题目不在该试卷题单中');

    const createSelected = async (): Promise<SessionCreatedDto> => {
      const deadlineAt = new Date(Date.now() + duration * 60000);
      const sessionId = await this.examSessionsRepo.create({
        studentId, paperId: dto.paperId, subjectId: paper.subject_id!,
        durationMinutes: duration, deadlineAt, judgeConsent: judgeConsent ?? null,
        scopeKey, questionIds,
      });
      return {
        sessionId, paperId: dto.paperId, scope: 'selected', questionNos, paperTitle: paper.title,
        deadlineAt, remainingSeconds: this.remainingSeconds({ deadline_at: deadlineAt }),
        questions: selectedQuestions.map((q) => this.toSessionQuestion(q)),
      };
    };

    if (dto.finishInProgress === true) {
      const activeSelected = await this.examSessionsRepo.listInProgressSelected(studentId, dto.paperId);
      for (const active of activeSelected) {
        this.scheduleBackgroundFinalize(active);
      }
      return createSelected();
    }

    let existing = await this.examSessionsRepo.findInProgressByStudentPaper(
      studentId, dto.paperId, scopeKey,
    );
    if (existing && this.finalizingSessions.has(existing.id)) {
      existing = await this.waitBackgroundFinalizeAndReload(existing);
    }
    if (existing && existing.status === 'submitted') {
      return {
        sessionId: existing.id, paperId: existing.paper_id, scope: 'selected', questionNos,
        paperTitle: paper.title, status: 'submitted',
        deadlineAt: existing.deadline_at, remainingSeconds: 0,
        questions: (await this.loadSessionQuestions(existing)).map((q) => this.toSessionQuestion(q)),
      };
    }
    if (existing) {
      if (judgeConsent) {
        await this.examSessionsRepo.updateJudgeConsent(existing.id, judgeConsent);
        existing.judge_consent = judgeConsent;
      }
      if (this.isExpired(existing)) {
        await this.finalizeSession(existing);
        return {
          sessionId: existing.id, paperId: existing.paper_id, scope: 'selected', questionNos,
          paperTitle: paper.title, status: 'submitted',
          deadlineAt: existing.deadline_at, remainingSeconds: 0,
          questions: (await this.loadSessionQuestions(existing)).map((q) => this.toSessionQuestion(q)),
        };
      }
      return {
        sessionId: existing.id, paperId: existing.paper_id, scope: 'selected', questionNos,
        paperTitle: paper.title, deadlineAt: existing.deadline_at,
        remainingSeconds: this.remainingSeconds(existing),
        questions: (await this.loadSessionQuestions(existing)).map((q) => this.toSessionQuestion(q)),
      };
    }

    const otherActiveSelected = (await this.examSessionsRepo.listInProgressSelected(studentId, dto.paperId))
      .filter((s) => !this.finalizingSessions.has(s.id));
    const unexpired = otherActiveSelected.filter((s) => s.deadline_at.getTime() > Date.now());
    if (unexpired.length > 0) {
      throw new ConflictException({
        code: 4104,
        message: '本卷存在进行中的选题测试，请确认放弃后再开始新测试',
      });
    }
    for (const expired of otherActiveSelected) {
      await this.finalizeSession(expired);
    }

    return createSelected();
  }

  /** 会话状态（进行中）：题单 + 已答 map（只有 answerText，不泄露对错）+ 剩余秒数。超时自动收卷。 */
  async getSession(studentId: number, sessionId: number): Promise<SessionStateDto> {
    let session = await this.loadOwnedSession(studentId, sessionId);
    if (session.status === 'in_progress') {
      session = await this.waitBackgroundFinalizeAndReload(session);
    }
    const paper = await this.examPapersRepo.findById(session.paper_id);
    const paperTitle = paper?.title ?? '';
    const questions = (await this.loadSessionQuestions(session)).map((q) => this.toSessionQuestion(q));

    if (session.status === 'submitted') {
      const answers = await this.examSessionsRepo.findAnswersBySession(sessionId);
      return {
        sessionId,
        ...this.scopeFields(session),
        paperTitle,
        status: 'submitted',
        deadlineAt: session.deadline_at,
        remainingSeconds: 0,
        questions,
        answered: this.toAnsweredMap(answers),
      };
    }

    if (this.isExpired(session)) {
      // 发现超时 -> 服务端自动收卷（与手动交卷同一 finalize 逻辑）
      await this.finalizeSession(session);
      const answers = await this.examSessionsRepo.findAnswersBySession(sessionId);
      return {
        sessionId,
        ...this.scopeFields(session),
        paperTitle,
        status: 'submitted',
        deadlineAt: session.deadline_at,
        remainingSeconds: 0,
        questions,
        answered: this.toAnsweredMap(answers),
      };
    }

    const answers = await this.examSessionsRepo.findAnswersBySession(sessionId);
    return {
      sessionId,
      ...this.scopeFields(session),
      paperTitle,
      status: 'in_progress',
      deadlineAt: session.deadline_at,
      remainingSeconds: this.remainingSeconds(session),
      questions,
      answered: this.toAnsweredMap(answers),
    };
  }

  /**
   * 单题提交（保存优先、后台判题）：**先落「在途行」**（answerText + questionOrder，
   * is_correct NULL）并立即返回白名单 {saved:true}（对错只在 results 出现）。
   * judgeCore 在服务端后台运行（exact 即返，AI 最长 judgment 90s per-scene）并回填
   * 同一条作答；交卷/超时自动收卷先等待本场在途任务，异常或进程中断遗留的 NULL 行
   * 再由 finalizeSession 按「在途补判」处理。
   */
  async submitAnswer(studentId: number, sessionId: number, dto: SubmitAnswerDto): Promise<{ saved: true }> {
    const session = await this.loadOwnedSession(studentId, sessionId);

    if (session.status === 'submitted' || this.finalizingSessions.has(sessionId)) {
      throw new HttpException({ code: 4101, message: '考试已交卷，不能再作答' }, 409);
    }

    const questions = await this.loadSessionQuestions(session);
    const q = questions.find((x) => x.questionId === dto.questionId);
    if (!q) {
      throw new BadRequestException('题目不在本次考试题单中');
    }

    if (this.isExpired(session)) {
      // 到点自动交卷的补交请求在宽限期内照常保存，由紧随其后的交卷收卷并补判；
      // 超过宽限期才视为迟到作答：先自动收卷再 409（未作答按错计一并落库）。
      if (Date.now() - session.deadline_at.getTime() > LATE_ANSWER_GRACE_MS) {
        await this.finalizeSession(session);
        throw new HttpException({ code: 4102, message: '考试时间已到，已自动收卷' }, 409);
      }
    }

    // 在途行：is_correct NULL。判题在途窗口内自动收卷 -> finalize 走补判分支，不误判未作答
    await this.examSessionsRepo.upsertAnswer({
      sessionId,
      questionId: dto.questionId,
      questionOrder: q.questionNo,
      answerText: dto.answerText,
    });
    // 每次提交都 bump 版本：即使本次走自评早退，也要让此前在途的后台判题失效，
    // 否则旧结果会覆盖本次新作答。
    const judgeVersion = this.nextJudgeVersion(session.id, q.questionId);
    // 自评（按判题模式：自评模式下主观题不判题）：作答已落库；结果页对照参考答案自评。
    // 客观题恒走精确判题、不读判题模式——省掉一次本地探测。
    const mode = EXACT_ONLY_TYPES.has(q.type)
      ? ('self_assess' as const)
      : await this.resolveJudgeMode(session);
    if (selfAssessByMode(mode, q.type)) {
      await this.examSessionsRepo.upsertAnswer({
        sessionId,
        questionId: dto.questionId,
        questionOrder: q.questionNo,
        answerText: dto.answerText,
        isCorrect: null,
        method: 'self_assess',
        judgedAt: new Date(),
      });
      return { saved: true };
    }

    // HTTP 只负责确认答案已保存。模型判题在服务端后台继续，避免把模型延迟暴露为
    // 逐题“正在提交”；交卷前由 finalizeSession 等待在途任务，进程重启等丢失场景
    // 仍由 is_correct=NULL 的在途行走既有补判路径。
    this.trackPendingJudge(session.id, this.judgePersistedAnswer({
      session,
      questionId: q.questionId,
      questionOrder: q.questionNo,
      answerText: dto.answerText,
      judgeVersion,
    }));
    return { saved: true };
  }

  private nextJudgeVersion(sessionId: number, questionId: number): number {
    const versions = this.judgeVersions.get(sessionId) ?? new Map<number, number>();
    const next = (versions.get(questionId) ?? 0) + 1;
    versions.set(questionId, next);
    this.judgeVersions.set(sessionId, versions);
    return next;
  }

  private trackPendingJudge(sessionId: number, task: Promise<void>): void {
    const tasks = this.pendingJudges.get(sessionId) ?? new Set<Promise<void>>();
    tasks.add(task);
    this.pendingJudges.set(sessionId, tasks);
    const cleanup = () => {
      tasks.delete(task);
      if (tasks.size === 0 && this.pendingJudges.get(sessionId) === tasks) {
        this.pendingJudges.delete(sessionId);
        this.judgeVersions.delete(sessionId);
      }
    };
    void task.then(cleanup, cleanup);
  }

  /** 等待当前会话全部后台判题结束；循环一次以覆盖等待期间新加入的任务。 */
  private async waitForPendingJudges(sessionId: number): Promise<void> {
    while (true) {
      const tasks = Array.from(this.pendingJudges.get(sessionId) ?? []);
      if (tasks.length === 0) return;
      await Promise.allSettled(tasks);
    }
  }

  /** 后台判题并回填已保存的在途作答。失败只告警并保留 is_correct=NULL，交卷时统一补判。 */
  private async judgePersistedAnswer(input: {
    session: ExamSessionRow;
    questionId: number;
    questionOrder: number;
    answerText: string;
    judgeVersion: number;
  }): Promise<void> {
    const { session, questionId, questionOrder, answerText, judgeVersion } = input;
    const judgeConsent = asJudgeConsent(session.judge_consent);
    try {
      const out = await this.judgeCore.judgeQuestion({
        studentId: session.student_id,
        subjectId: session.subject_id,
        questionId,
        studentAnswer: answerText,
        source: 'exam',
        sourceRefId: session.id,
        judgeSessionKey: `exam:${session.id}`,
        // 本次考试的同意存在会话上；后台判题必须带它，否则本地离线会被判成自评。
        ...(judgeConsent ? { judgeConsent } : {}),
      });
      if (this.judgeVersions.get(session.id)?.get(questionId) !== judgeVersion) return;
      await this.examSessionsRepo.upsertAnswer({
        sessionId: session.id,
        questionId,
        questionOrder,
        answerText,
        isCorrect: out.isCorrect === null ? null : (out.isCorrect ? 1 : 0),
        score: out.score ?? null,
        method: out.method,
        analysis: out.analysis ?? null,
        errorType: out.errorType ?? null,
        judgedAt: new Date(),
      });
    } catch (err) {
      this.logger.warn(
        `background exam judge failed (student=${session.student_id}, session=${session.id}, question=${questionId}), `
        + `kept in-flight for finalize: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 交卷（幂等：已 submitted 直接重算汇总返回）。 */
  async submit(studentId: number, sessionId: number): Promise<ExamSummaryDto> {
    let session = await this.loadOwnedSession(studentId, sessionId);
    if (session.status === 'in_progress') {
      session = await this.waitBackgroundFinalizeAndReload(session);
    }
    if (session.status === 'submitted') {
      const questions = await this.loadSessionQuestions(session);
      const answers = await this.examSessionsRepo.findAnswersBySession(sessionId);
      // 分母来自 questions（只含 active+in_exam），统计同样限定在这批题内——
      // 题被停用后 answers 仍有历史行，不限定会算出 unscored > total。
      const subjectiveIds = new Set(
        questions.filter((q) => SUBJECTIVE_TYPES.has(q.type)).map((q) => q.questionId),
      );
      return {
        ...this.summarize(
          questions.length,
          answers,
          new Set(questions.map((q) => q.questionId)),
          subjectiveIds,
        ),
        ...this.scopeFields(session),
      };
    }
    return this.finalizeSession(session);
  }

  /** 结果页：仅 submitted 可查（in_progress 409）；items JOIN questions 带 explanation。 */
  async getResults(studentId: number, sessionId: number): Promise<ExamResultsDto> {
    let session = await this.loadOwnedSession(studentId, sessionId);
    if (session.status === 'in_progress') {
      session = await this.waitBackgroundFinalizeAndReload(session);
    }
    if (session.status !== 'submitted') {
      throw new HttpException({ code: 4103, message: '考试尚未交卷，暂无成绩' }, 409);
    }
    const allRows = await this.examSessionsRepo.findAnswersWithQuestions(sessionId);
    // 选题会话：先按当前会话题单硬校验（非法/空交集 500），再滤掉范围外历史行，
    // 防止脏 answer 行泄漏进 items/summary。整卷保持原口径，不按当前可考题过滤历史行。
    let rows = allRows;
    if (examScopeOf(session.scope_key ?? FULL_SCOPE_KEY) === 'selected') {
      const questions = await this.loadSessionQuestions(session);
      const allowedIds = new Set(questions.map((q) => q.questionId));
      rows = allRows.filter((row) => allowedIds.has(row.question_id));
    }
    // 自评状态恢复：主观题 self_assess 的题查该生最近一次自评；无参考答案的题不能自评，排除
    const selfAssessed = await this.selfAssessRepo.findLatestByStudentAndQuestionIds(
      studentId,
      rows.filter((r) => r.is_correct === null && r.method !== 'no_standard_answer')
        .map((r) => r.question_id),
    );
    const items = rows.map((row) => {
      const answerPresent = !!row.answer && String(row.answer).trim() !== '';
      // 契约以落库 method 为准：答案列后来补了内容、但交卷时已判「无参考答案」，仍为 false
      const hasStandardAnswer = answerPresent && row.method !== 'no_standard_answer';
      return {
        questionId: row.question_id,
        questionNo: row.question_order,
        subNo: Number(row.sub_no ?? 0),
        text: row.text,
        type: row.type,
        options: parseOptions(row.options),
        materialText: row.material_text ?? null,
        materialUrl: row.material_url ?? null,
        materialPosition: materialPositionFor(row.subject_id),
        answerText: row.answer_text,
        isCorrect: row.is_correct, // null = 主观题待自评 或 无参考答案
        method: row.method ?? null,
        hasStandardAnswer,
        analysis: row.analysis,
        explanation: row.explanation,
        answer: row.answer, // 参考答案（自评展示）
        // 不能由 isCorrect===null 推断：无参考答案的题同样为 NULL，但不该让学生对空白自评
        needsSelfAssessment: hasStandardAnswer && row.method === 'self_assess',
        selfAssessment: selfAssessed.get(row.question_id) ?? null,
      };
    });
    const subjectiveIds = new Set(
      rows.filter((row) => SUBJECTIVE_TYPES.has(row.type))
        .map((row) => row.question_id),
    );
    const summary = this.summarize(
      items.length,
      rows.map((row) => ({
        question_id: row.question_id,
        is_correct: row.is_correct,
        // findAnswersWithQuestions 未 SELECT ea.score，保持原 earned 口径（按 is_correct 折算）
        score: null,
        method: row.method,
      })),
      undefined,
      subjectiveIds,
    );
    return { ...summary, ...this.scopeFields(session), items };
  }

  // ============================================================
  // 内部
  // ============================================================

  /** 加载会话并做归属校验（防 IDOR）：不存在 404，非本人 403。 */
  private async loadOwnedSession(studentId: number, sessionId: number): Promise<ExamSessionRow> {
    const session = await this.examSessionsRepo.findById(sessionId);
    if (!session) {
      throw new NotFoundException(`考试会话不存在：${sessionId}`);
    }
    if (session.student_id !== studentId) {
      throw new ForbiddenException('无权访问该考试会话');
    }
    return session;
  }

  /** 解析会话判题模式：异常/缺依赖一律按自评兜底，绝不阻断保存/交卷。 */
  private async resolveJudgeMode(
    session: Pick<ExamSessionRow, 'id' | 'subject_id' | 'judge_consent'>,
  ): Promise<JudgeMode> {
    if (!this.judgeMode) return 'self_assess';
    try {
      return (await this.judgeMode.resolve(
        session.subject_id,
        `exam:${session.id}`,
        asJudgeConsent(session.judge_consent),
      )).mode;
    } catch (err) {
      this.logger.warn(`judge mode resolve failed (session=${session.id}): ${err}`);
      return 'self_assess';
    }
  }

  /**
   * 把旧选题会话的收卷挪到后台：重开新场不等待 AI 在途判题/逐题补判，立即建新场并返回。
   * 收卷完成前该会话从进行中列表隐藏、旧标签页作答按 4101 拒绝，状态/结果/交卷读取会等待它落定。
   */
  private scheduleBackgroundFinalize(session: ExamSessionRow): void {
    if (this.finalizingSessions.has(session.id)) return;
    const task = this.finalizeSession(session)
      .then(() => undefined)
      .catch((err) => {
        this.logger.error(
          `background exam finalize failed (session=${session.id}): ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        this.finalizingSessions.delete(session.id);
      });
    this.finalizingSessions.set(session.id, task);
  }

  /** 若会话正在后台提前交卷，等其落定并重读最新行；无后台任务时原样返回。 */
  private async waitBackgroundFinalizeAndReload(session: ExamSessionRow): Promise<ExamSessionRow> {
    const task = this.finalizingSessions.get(session.id);
    if (!task) return session;
    await task;
    const fresh = await this.examSessionsRepo.findById(session.id);
    return fresh ?? session;
  }

  /** 收卷核心（手动交卷与超时自动收卷共用）：
   *  无参考答案题落 no_standard_answer（不判不计、不入错题本、不要求自评）；
   *  自评模式下主观题（含未作答）直接落 self_assess，不按错计；
   *  填空/计算先由 judgeQuestion 归一化判等（不等才自评），非客观题未作答保持自评；
   *  客观题未作答按错计入错题本；在途题 judgeCore 补判，客观题失败按错计、非客观题降级自评；
   *  最后 markSubmitted 并汇总。 */
  private async finalizeSession(session: ExamSessionRow): Promise<ExamSummaryDto> {
    await this.waitForPendingJudges(session.id);
    this.judgeVersions.delete(session.id);
    const questions = await this.loadSessionQuestions(session);
    const answers = await this.examSessionsRepo.findAnswersBySession(session.id);
    const byQuestion = new Map(answers.map((a) => [a.question_id, a]));
    const mode = await this.resolveJudgeMode(session);
    const judgeConsent = asJudgeConsent(session.judge_consent);

    for (const q of questions) {
      // 1. 无参考答案（hasAnswer=0，如英语 974 卷 35 题全无答案）：优先级最高——
      //    既不能按错计，也不能落 self_assess 让学生对着空白答案自评。
      //    is_correct/score 均为 NULL，统计时从分母剔除（method 是唯一判据）。
      //    缺字段（undefined）按「有答案」处理（Number(undefined) !== 0），与
      //    writeExamErrorBookIfAnswerable 的「宁可入本」一致，避免数据不完整时静默抹题。
      if (Number(q.hasAnswer) === 0) {
        const a0 = byQuestion.get(q.questionId);
        await this.examSessionsRepo.upsertAnswer({
          sessionId: session.id,
          questionId: q.questionId,
          questionOrder: q.questionNo,
          answerText: a0?.answer_text ?? null,
          isCorrect: null,
          score: null,
          method: 'no_standard_answer',
          judgedAt: new Date(),
        });
        continue;
      }
      // 2. 自评模式：主观题（含未作答）直接落 self_assess，不判题不按错计，
      //    结果页对照参考答案自评；填空/计算继续走 judgeQuestion 判等。
      if (selfAssessByMode(mode, q.type)) {
        const a0 = byQuestion.get(q.questionId);
        // 已判出定论（如降级前模型判过）的结果不能被自评覆盖。
        if (a0 && a0.is_correct !== null) continue;
        await this.examSessionsRepo.upsertAnswer({
          sessionId: session.id,
          questionId: q.questionId,
          questionOrder: q.questionNo,
          answerText: a0?.answer_text ?? null,
          isCorrect: null,
          method: 'self_assess',
          judgedAt: new Date(),
        });
        continue;
      }
      const a = byQuestion.get(q.questionId);
      // 3. 非客观题未作答保持自评（含 fill_blank/calculation），不按错计。
      if (!EXACT_ONLY_TYPES.has(q.type) && (!a || (a.answer_text == null && a.is_correct == null))) {
        await this.examSessionsRepo.upsertAnswer({
          sessionId: session.id,
          questionId: q.questionId,
          questionOrder: q.questionNo,
          answerText: a?.answer_text ?? null,
          isCorrect: null,
          score: null,
          method: 'self_assess',
          judgedAt: new Date(),
        });
        continue;
      }
      // 4. 已落自评终态（降级/自评模式）不再补判。
      if (a && a.method === 'self_assess') continue;

      if (!a || (a.answer_text == null && a.is_correct == null)) {
        // 客观题未作答：按错计 + 入错题本（直接 mainErrorRepo.create，JudgeCore 不处理未作答场景）
        await this.examSessionsRepo.upsertAnswer({
          sessionId: session.id,
          questionId: q.questionId,
          questionOrder: q.questionNo,
          answerText: a?.answer_text ?? null,
          isCorrect: 0,
          score: 0,
          method: 'unanswered',
          judgedAt: new Date(),
        });
        await this.writeExamErrorBookIfAnswerable(session, q);
      } else if (a.is_correct == null && !a.method) {
        // 在途：judgeCore 补判；客观题失败按错计入错题本，非客观题降级自评。
        try {
          const out = await this.judgeCore.judgeQuestion({
            studentId: session.student_id,
            subjectId: session.subject_id,
            questionId: q.questionId,
            studentAnswer: a.answer_text!,
            source: 'exam',
            sourceRefId: session.id,
            judgeSessionKey: `exam:${session.id}`,
            ...(judgeConsent ? { judgeConsent } : {}),
          });
          await this.examSessionsRepo.upsertAnswer({
            sessionId: session.id,
            questionId: q.questionId,
            questionOrder: q.questionNo,
            answerText: a.answer_text,
            isCorrect: out.isCorrect === null ? null : (out.isCorrect ? 1 : 0),
            score: out.score ?? null,
            method: out.method,
            analysis: out.analysis ?? null,
            errorType: out.errorType ?? null,
            judgedAt: new Date(),
          });
        } catch {
          if (EXACT_ONLY_TYPES.has(q.type)) {
            // 客观题异常：保持旧「失败按错计」。
            await this.examSessionsRepo.upsertAnswer({
              sessionId: session.id,
              questionId: q.questionId,
              questionOrder: q.questionNo,
              answerText: a.answer_text,
              isCorrect: 0,
              score: 0,
              method: 'failed',
              judgedAt: new Date(),
            });
            await this.writeExamErrorBook(session, q.questionId);
          } else {
            // 非客观题异常：降级自评，不按错计。
            await this.examSessionsRepo.upsertAnswer({
              sessionId: session.id,
              questionId: q.questionId,
              questionOrder: q.questionNo,
              answerText: a.answer_text,
              isCorrect: null,
              score: null,
              method: 'self_assess',
              judgedAt: new Date(),
            });
          }
        }
      }
      // else：已判题（含单题提交时落库的结果），跳过
    }

    // 并发收卷（学生提交 / 到点懒收卷 / 后台定时扫描撞车）只让第一个把状态从
    // in_progress 迁到 submitted 的执行发分与埋点；后到者只汇总，不重复计分。
    const claimed = await this.examSessionsRepo.markSubmitted(session.id);
    const scope = this.scopeFields(session);
    const points = claimed === 0 || scope.scope !== 'full'
      ? undefined
      : toPointsAwardDto(await this.awardPaperPoints(session.student_id, session.id, session.subject_id));
    const finalAnswers = await this.examSessionsRepo.findAnswersBySession(session.id);
    // 埋点（Phase 2）：exam_submitted 的唯一收口在 finalizeSession——五条收卷路径
    // （submit / getSession 超时 / submitAnswer 超时 / createSession 撞过期 / 定时扫描）
    // 都只对 in_progress 会话执行本方法，且只有抢到状态迁移的那次发事件。
    // track fire-and-forget，异常自吞，绝不影响交卷主链路。
    if (claimed !== 0) {
      this.events?.track({
        event: 'exam_submitted',
        source: 'server',
        studentId: session.student_id,
        module: 'exam',
        refType: 'exam_session',
        refId: session.id,
        props: {
          paperId: session.paper_id,
          scope: scope.scope,
          ...(scope.scope === 'selected' ? { selectedQuestionCount: scope.questionNos!.length } : {}),
        },
      });
    }
    const subjectiveIds = new Set(
      questions.filter((q) => SUBJECTIVE_TYPES.has(q.type)).map((q) => q.questionId),
    );
    return {
      ...this.summarize(
        questions.length,
        finalAnswers,
        new Set(questions.map((q) => q.questionId)),
        subjectiveIds,
      ),
      ...scope,
      ...(points !== undefined ? { points } : {}),
    };
  }

  /** 交卷发分（学完一张卷）。刻意吞掉异常：积分是激励层，发分失败绝不能挡住交卷。
   *  `submit()` 已有「已 submitted 直接重算」的幂等判重，但本方法所在的 `finalizeSession`
   *  也会被超时自动收卷路径调用——`dedupe_key`（一个会话只能发一次）是第二道保险。 */
  private async awardPaperPoints(
    studentId: number,
    sessionId: number,
    subjectId: number,
  ): Promise<AwardResult | null> {
    try {
      return await this.pointsService.award({
        studentId,
        // 学科 -> 任务码查表（spec 2026-10-31 §3.1）：各学科各自独立口径
        taskCode: paperTaskCode(subjectId),
        dedupeKey: `paper:${sessionId}`,
        refType: 'exam_session',
        refId: sessionId,
      });
    } catch (err) {
      this.logger.warn(`awardPaperPoints failed (student=${studentId}, session=${sessionId}): ${err}`);
      return null;
    }
  }

  /** 未作答按错计入错题本；**无参考答案的题不入本**——否则错题练习再遇到它走空答案守卫，
   *  既不自评也不清零，学生在 App 里永远清不掉（物理 51/52/53 号卷即此情况）。
   *  finalizeSession 已在前置分支拦掉 `!hasAnswer` 的题，这里的 `hasAnswer === 0` 是二道防线：
   *  `hasAnswer` 是 MySQL 0/1 数，缺字段时不等于 0（宁可入本也不误伤有答案的题）。 */
  private async writeExamErrorBookIfAnswerable(
    session: ExamSessionRow,
    q: { questionId: number; hasAnswer?: number },
  ): Promise<void> {
    if (q.hasAnswer === 0) return;
    await this.writeExamErrorBook(session, q.questionId);
  }

  /** 考试来源错题本写入（未作答按错计 / 补判失败兜底共用）。
   *  find-or-create（镜像 judge-core）：该生该题已有未清错题（error_practice/前次考试等）
   *  时复用既有行，不重复 create。 */
  private async writeExamErrorBook(session: ExamSessionRow, questionId: number): Promise<void> {
    const existing = await this.mainErrorRepo.findUnclearedByStudentQuestionId(
      session.student_id,
      questionId,
    );
    if (existing) {
      return;
    }
    await this.mainErrorRepo.create({
      student_id: session.student_id,
      subject_id: session.subject_id,
      question_id: questionId,
      source: 'exam',
      source_ref_id: session.id,
      question_n: null,
      lesson_id: null,
      wrong_answer_text: null,
    });
  }

  /** 汇总：主观题（is_correct NULL 且 method!='no_standard_answer'）不计入对错；
   *  无参考答案题（method='no_standard_answer'）既不进对错、也不进主观题，直接从分母剔除。
   *  correctCount/accuracy 只算客观题（排除主观题型 id，模型判过的主观题也不计入），
   *  subjectiveCount/unscoredCount 单列。
   *
   *  `scopedQuestionIds` 存在时只统计这批题（= 当前题单）的答案：题交卷后被停用
   *  （is_active=0 / in_exam=0）时 exam_answers 仍有终态行，而分母 questions.length
   *  不含它——不限定范围会出现 unscored/subjective 大于 total、有效题数算成负数。
   *  `subjectiveQuestionIds` 标记主观题型（short_answer/proof），这些题的答案即使被
   *  模型判出对错也不得混入客观题正确率。
   *  `Math.max(0, …)` 只是兜底护栏，正常情况下范围内一题一行不会越界。 */
  private summarize(
    totalCount: number,
    answers: Array<Pick<ExamAnswerRow, 'question_id' | 'is_correct' | 'score' | 'method'>>,
    scopedQuestionIds?: Set<number>,
    subjectiveQuestionIds?: Set<number>,
  ): Omit<ExamSummaryDto, 'paperId' | 'scope' | 'questionNos'> {
    const scoped = scopedQuestionIds
      ? answers.filter((a) => scopedQuestionIds.has(a.question_id))
      : answers;
    const isSubjective = (id: number) => subjectiveQuestionIds?.has(id) ?? false;
    const unscoredCount = scoped.filter((a) => a.method === 'no_standard_answer').length;
    const effectiveTotal = Math.max(0, totalCount - unscoredCount);
    const subjectiveCount = scoped.filter(
      (a) => a.is_correct === null && a.method !== 'no_standard_answer',
    ).length;
    const objectiveAnswers = scoped.filter(
      (a) => !isSubjective(a.question_id) && a.method !== 'no_standard_answer' && a.is_correct !== null,
    );
    const objectiveCount = objectiveAnswers.length;
    const correctCount = objectiveAnswers.filter((a) => a.is_correct === 1).length;
    // 正确率按「得分比例」算：多选选对不全记 0.5（旧行没有 score 时退回 is_correct）
    const earned = objectiveAnswers.reduce(
      (sum, a) => sum + (a.score == null ? (a.is_correct === 1 ? 1 : 0) : Number(a.score)),
      0,
    );
    const partialCount = objectiveAnswers.filter(
      (a) => a.score != null && Number(a.score) > 0 && Number(a.score) < 1,
    ).length;
    const accuracy = objectiveCount > 0 ? Math.round((earned / objectiveCount) * 1000) / 10 : 0;
    return {
      correctCount,
      totalCount: effectiveTotal,
      accuracy,
      subjectiveCount,
      partialCount,
      unscoredCount,
      objectiveCount,
    };
  }

  /** 剩余秒数（deadline - now；超时为 0 或负值，由调用方决定收卷语义）。 */
  private remainingSeconds(session: Pick<ExamSessionRow, 'deadline_at'>): number {
    return Math.floor((session.deadline_at.getTime() - Date.now()) / 1000);
  }

  private isExpired(session: Pick<ExamSessionRow, 'deadline_at'>): boolean {
    return session.deadline_at.getTime() <= Date.now();
  }

  /** 会话范围字段（响应统一携带）：整卷无 questionNos，选题带题号数组。 */
  private scopeFields(session: ExamSessionRow): {
    paperId: number; scope: ExamScope; questionNos?: number[];
  } {
    const scopeKey = session.scope_key ?? FULL_SCOPE_KEY;
    const scope = examScopeOf(scopeKey);
    return scope === 'selected'
      ? { paperId: Number(session.paper_id), scope, questionNos: parseScopeQuestionNos(scopeKey) }
      : { paperId: Number(session.paper_id), scope };
  }

  /** 会话题单行（未映射）：按 session.question_ids 过滤当前可考题；非法/空交集直接 500。 */
  private async loadSessionQuestions(session: ExamSessionRow): Promise<PaperQuestionRow[]> {
    const all = await this.examPapersRepo.findQuestionsByPaperId(session.paper_id);
    let ids: number[] | null;
    try {
      ids = parseSessionQuestionIdList(session.question_ids);
    } catch (err) {
      this.logger.error(`invalid exam session question_ids (session=${session.id}): ${String(err)}`);
      throw new InternalServerErrorException('考试会话题目范围数据异常');
    }
    if (ids === null) return all;
    const set = new Set(ids);
    const scoped = all.filter((q) => set.has(Number(q.questionId)));
    if (scoped.length === 0) {
      this.logger.error(`empty exam session question scope (session=${session.id})`);
      throw new InternalServerErrorException('考试会话题目范围数据异常');
    }
    return scoped;
  }

  private toSessionQuestion(q: {
    questionId: number; questionNo: number; subNo: number; text: string; type: string;
    options: string | null; materialText: string | null; materialUrl: string | null;
    subjectId: number; source?: string | null;
  }): SessionQuestionDto {
    return {
      questionId: q.questionId,
      questionNo: q.questionNo,
      subNo: q.subNo ?? 0,
      text: q.text,
      type: q.type,
      options: parseOptions(q.options),
      materialText: q.materialText ?? null,
      materialUrl: q.materialUrl ?? null,
      materialPosition: materialPositionFor(q.subjectId),
      source: q.source ?? null,
    };
  }

  /** 已答 map：questionId -> {answerText}（只有作答文本，判题字段一律剥离）。 */
  private toAnsweredMap(answers: ExamAnswerRow[]): Record<number, { answerText: string | null }> {
    const map: Record<number, { answerText: string | null }> = {};
    for (const a of answers) {
      map[a.question_id] = { answerText: a.answer_text };
    }
    return map;
  }
}

/**
 * 会话行内存桩：新建会话后供 loadSessionQuestions 读取范围，不落库。
 */
function sessionRowStub(
  id: number, paperId: number, subjectId: number, scopeKey: string, questionIds: number[] | null,
): ExamSessionRow {
  const now = new Date();
  return {
    id, student_id: 0, paper_id: paperId, subject_id: subjectId, judge_consent: null,
    status: 'in_progress', duration_minutes: 0, started_at: now, deadline_at: now,
    submitted_at: null, created_at: now, updated_at: now,
    scope_key: scopeKey, question_ids: questionIds,
  };
}

/**
 * 推荐时长（纯函数，导出供测试/复用）：
 * choice/true_false 每题 1 分钟，其余（proof/short_answer/fill_blank...）每题 3 分钟；
 * 总和向上取整到 15 的倍数，clamp 到 [30, 180]。
 */
export function computeRecommendedDuration(questions: Array<{ type: string }>): number {
  let sum = 0;
  for (const q of questions) {
    sum += q.type === 'choice' || q.type === 'multi_choice' || q.type === 'true_false' ? 1 : 3;
  }
  const rounded = Math.ceil(sum / 15) * 15;
  return Math.min(180, Math.max(30, rounded));
}
