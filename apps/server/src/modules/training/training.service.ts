import { Injectable, Logger, HttpException, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { JudgeCoreService } from '../practice/judge-core.service.js';
import { ExplanationCacheService } from '../practice/explanation-cache.service.js';
import { VariationGeneratorService } from './variation-generator.service.js';
import { MainErrorBooksRepository } from '../../database/repositories/main-error-books.repo.js';
import { QuestionsRepository } from '../../database/repositories/questions.repo.js';
import { KnowledgePointsRepository } from '../../database/repositories/knowledge-points.repo.js';
import { QuestionHintsRepository } from '../../database/repositories/question-hints.repo.js';
import { StudentHiddenQuestionsRepository } from '../../database/repositories/student-hidden-questions.repo.js';
import { AdminNotificationsRepository } from '../../database/repositories/admin-notifications.repo.js';
import { TrainingSessionsRepository } from '../../database/repositories/training-sessions.repo.js';
import { HintCapability } from '../../ai-core/capabilities/hint.capability.js';
import { PointsService } from '../points/points.service.js';
import type { AwardResult } from '../points/points.service.js';
import type { PointsAwardReason } from '../points/dto/points.dto.js';
import {
  ChinesePassagesRepository,
  buildDictationPrompt,
  toSentences,
  toKeyTerms,
} from '../../database/repositories/chinese-passages.repo.js';
import { DictationFeedbackCapability } from '../../ai-core/capabilities/dictation-feedback.capability.js';
import { InterpretationJudgeCapability } from '../../ai-core/capabilities/interpretation-judge.capability.js';
import { parseOptions } from '../../common/utils/parse-options.util.js';
import { collapseUnitVerdict, isCorrectOf } from '../../common/utils/special-practice.util.js';
import {
  targetedTaskCode,
  targetedSessionModule,
  subjectCodeOf,
  materialPositionFor,
  SUBJECT_MATH,
} from '../../common/subject-config.js';
import { MODEL_SPECIALS, type ModelSpecial } from './model-specials.js';
import { SpecialPracticeLogsRepository } from '../../database/repositories/special-practice-logs.repo.js';
import type { SpecialPracticeVerdict } from '../../database/repositories/special-practice-logs.repo.js';
import { SpecialPracticeSessionsRepository } from '../../database/repositories/special-practice-sessions.repo.js';
import { SpecialAnswerRecordsRepository } from '../../database/repositories/special-answer-records.repo.js';
import type { SpecialSessionModule } from '../../database/repositories/special-practice-sessions.repo.js';
import { SelfAssessmentSettlementService } from './self-assessment-settlement.service.js';
import { EventsService } from '../analytics/events.service.js';
import {
  evaluateDictation,
  normalizeChineseAnswer,
  stripPinyinAnnotation,
  type DictationDiffOp,
} from '../../common/utils/normalize-chinese.util.js';
import type { ErrorBookEntryDto, ErrorBookQueryDto } from './dto/error-book-query.dto.js';
import type { QuestionRow } from '../../database/repositories/types.js';
import type {
  DictationPassageListItem,
  DictationPassageContentItem,
  DictationQuestionItem,
  DictationJudgeResult,
} from './dto/dictation.dto.js';
import type {
  InterpretationPassageListItem,
  InterpretationPassageItem,
  InterpretationJudgeResult,
  InterpretationMethod,
  InterpretationTermJudgeItem,
  InterpretationSentenceJudgeItem,
} from './dto/interpretation.dto.js';
import {
  isPaperExamType,
  PAPER_EXAM_TYPES,
  paperExamTypeFilter,
  type PaperExamType,
} from './paper-position.js';
import { pickAwardTierKey } from './paper-type-tier.js';
import type { JudgeConsent } from '../../common/utils/judge-consent.util.js';

/** 试卷题号：一个「年级 + 学期」的卷面统计（题目清单接口与开练校验共用）。 */
export interface PaperPositionOption {
  grade: string;
  semester: string;
  examType: PaperExamType;
  paperCount: number;
  typicalQuestionCount: number;
}

/** 把 diff 渲染成一行可读文本，作为 LLM 错因输入：床前明月[光→先][漏:疑][多:啊]。 */
export function renderBodyDiff(ops: DictationDiffOp[]): string {
  return ops
    .map((op) => {
      if (op.type === 'equal') return op.text;
      if (op.type === 'wrong') return `[${op.expected}→${op.actual}]`;
      if (op.type === 'missing') return `[漏:${op.text}]`;
      return `[多:${op.text}]`;
    })
    .join('');
}

/**
 * 错题训练模块 service。
 *
 * 错题练习筛选列表（Task 1）+ 判题/仍错 bump（Task 2）+ 提示缓存（Task 3）
 * + 专项练习 KP 树 / 随机抽题（Task 8）。
 */
@Injectable()
export class TrainingService {
  private readonly logger = new Logger(TrainingService.name);

  constructor(
    private readonly mainErrorRepo: MainErrorBooksRepository,
    private readonly judgeCore: JudgeCoreService,
    private readonly questionsRepo: QuestionsRepository,
    private readonly knowledgePointsRepo: KnowledgePointsRepository,
    private readonly questionHintsRepo: QuestionHintsRepository,
    private readonly hint: HintCapability,
    private readonly hiddenRepo: StudentHiddenQuestionsRepository,
    private readonly explanationCache: ExplanationCacheService,
    private readonly notificationsRepo: AdminNotificationsRepository,
    private readonly dictationRepo: ChinesePassagesRepository,
    private readonly dictationFeedback: DictationFeedbackCapability,
    private readonly interpretationJudge: InterpretationJudgeCapability,
    private readonly pointsService: PointsService,
    private readonly trainingSessionsRepo: TrainingSessionsRepository,
    private readonly specialLogsRepo: SpecialPracticeLogsRepository,
    private readonly variationGenerator: VariationGeneratorService,
    private readonly events?: EventsService,
    /** 作答记录旁路写入（Task 3，2026-11-01）：判题成功后惰性建会话 + 写作答记录。
     *  @Optional 防 DI 坑：本 repo 是具体类（非接口），实际可注入；加 @Optional 是双保险，
     *  让既有测试 mock 构造（少传这两个参数）也能跑。 */
    @Optional() private readonly specialSessionsRepo?: SpecialPracticeSessionsRepository,
    @Optional() private readonly specialAnswersRepo?: SpecialAnswerRecordsRepository,
    /** 自评事务结算（Task 8，2026-11-26）：生产由 TrainingModule providers 注入；
     *  @Optional 仅为兼容既有测试直接 new 的构造调用（它们不触及 self-assess 路径）。 */
    @Optional() private readonly settlement?: SelfAssessmentSettlementService,
  ) {}

  /**
   * 默写 / 解释共用：按篇目体裁取档发一次分（甲类逐目标发分，spec §6.1/§7.2）。
   *
   * 三个口径：
   *   1. **一篇一天一次** —— 幂等键 `dict|interp:<studentId>:<passageId>:<todayKey>`，
   *      日期只取 `PointsService.todayKey()`（单一真源，勿在此重写日期格式化）。
   *   2. **体裁未标定不发分、不猜** —— `genre` 只认 `'poem'` / `'prose'`；`null` 或脏值
   *      回 `genre_unset`（spec §4.1 的人工标定前提），并留 warning 让未标定篇目可被发现。
   *   3. **发分失败绝不阻断判题** —— `award()` 抛错只记 warning，按未发分返回。
   *
   * 返回值只报**本次真正入账**的分：`duplicate`（同日重判）时 `award` 会带回首次分值，
   * 那是历史账，一律归 0 且不设 reason，避免前端弹假 `+N 分`（同 Task 10 `awardErrorFixOnClear`）。
   */
  private async awardByPassageGenre(input: {
    studentId: number;
    taskCode: 'cn_dictation' | 'cn_interpretation';
    dedupePrefix: 'dict' | 'interp';
    passageId: number;
    genre: string | null;
  }): Promise<{ pointsAwarded: number; awardReason?: PointsAwardReason }> {
    const { genre } = input;
    if (genre !== 'poem' && genre !== 'prose') {
      this.logger.warn(
        `points award skipped: genre unset (taskCode=${input.taskCode}, `
        + `passageId=${input.passageId}, genre=${String(genre)})`,
      );
      return { pointsAwarded: 0, awardReason: 'genre_unset' };
    }

    let award: AwardResult;
    try {
      award = await this.pointsService.award({
        studentId: input.studentId,
        taskCode: input.taskCode,
        tierKey: genre,
        dedupeKey: `${input.dedupePrefix}:${input.studentId}:${input.passageId}:${this.pointsService.todayKey()}`,
        refType: 'passage',
        refId: input.passageId,
      });
    } catch (err) {
      this.logger.warn(
        `points award failed (taskCode=${input.taskCode}, studentId=${input.studentId}, `
        + `passageId=${input.passageId}): ${err}`,
      );
      return { pointsAwarded: 0 };
    }

    // 干净成功才报分；duplicate 带回的是首次分值（历史账），归 0 且静默。
    if (!award.reason) return { pointsAwarded: award.pointsAwarded };
    if (award.reason === 'daily_limit' || award.reason === 'no_rule' || award.reason === 'tier_inactive') {
      return { pointsAwarded: 0, awardReason: award.reason };
    }
    return { pointsAwarded: 0 };
  }

  /** 错题练习筛选列表：调 repo 后按 errorBookId 聚合 kpIds，映射 DTO。 */
  async getErrorBookEntries(
    studentId: number,
    subjectId: number,
    filters: ErrorBookQueryDto,
  ): Promise<ErrorBookEntryDto[]> {
    const rows = await this.mainErrorRepo.findErrorBookEntries(studentId, subjectId, filters);
    // 同一错题多 KP 时 repo 返回多行（仅 kp_id 不同），按 id 聚合。
    const byId = new Map<number, ErrorBookEntryDto>();
    for (const row of rows) {
      const existing = byId.get(row.id);
      if (existing) {
        if (row.kp_id != null) existing.kpIds.push(row.kp_id);
        continue;
      }
      byId.set(row.id, {
        errorBookId: row.id,
        questionId: row.question_id,
        questionText: row.questionText ?? '',
        type: row.type,
        fullScore: row.full_score ?? null,
        level: row.level,
        createdAt: new Date(row.created_at).toISOString(),
        kpIds: row.kp_id != null ? [row.kp_id] : [],
        options: parseOptions(row.options),
        source: row.source ?? null,
        questionSource: row.question_source ?? null,
        questionNo: row.question_no ?? null,
        answerable: Number(row.answerable) === 1,
      });
    }
    return [...byId.values()];
  }

  /** 训练判题：JudgeCore 题中心变体的薄封装（source 由端点语义决定，不透传客户端任意值）。
   *  带 sessionUid 时旁路写作答记录（Task 3，2026-11-01）：module 由
   *  `targetedSessionModule(subjectId)` 决定（英语/道法各有专属值，未知学科回落 math_targeted）；
   *  写入失败只 warn、不阻断判题（与 special_practice_logs 同口径）。
   *  带 plannedQuestionIds 时（2026-11-06）再把整轮题单里**未作答**的题写成空行，
   *  历史详情才显示得出「未作答」。 */
  async judgeTraining(input: {
    studentId: number; questionId: number; subjectId: number; studentAnswer: string;
    source: 'targeted' | 'error_practice' | 'paper_practice';
    sessionUid?: string; title?: string; questionCount?: number; questionOrder?: number;
    plannedQuestionIds?: number[];
    sessionModule?: SpecialSessionModule;
    sourceRefId?: number | null;
    /** 单题重做（2026-11-06）：答对仍清零错题，但不发错题订正分（透传给 JudgeCore）。 */
    suppressErrorFixPoints?: boolean;
    /** 云端判题同意（会话级，2026-12-14）：原样透传给 JudgeCore。 */
    judgeConsent?: JudgeConsent;
  }) {
    // plannedQuestionIds 只是作答记录的入参，不能顺带喂给 JudgeCore（它不认这个字段）。
    const { plannedQuestionIds, sessionModule, sourceRefId, ...judgeInput } = input;
    // 精选题会话（Task 7）：记历史但不发积分。客户端的 suppressErrorFixPoints 不可信，
    // 服务端按 uid + student 查库定夺——命中 featured_publication_id 就强制压制订正分。
    // 普通 targeted/error_practice 不改调用形状（judgeInput 原样透传）。
    const featured = input.sessionUid
      ? await this.specialSessionsRepo?.isFeaturedSession(input.sessionUid, input.studentId)
      : false;
    const suppressErrorFixPoints = input.suppressErrorFixPoints === true || featured === true;
    // 默认错（Task 8）：带 uid 的主观题先按错回包，由 settlement 在单连接事务里落
    // 作答行/错题本/掌握度；judge-core 该分支不写掌握度、不记连错，避免重复记账。
    // exam 走 exams 模块、不经此处；训练轨三种来源只要带 uid 就进入默认错/作答历史链路。
    const useDefaultIncorrect = !!input.sessionUid;
    const result = await this.judgeCore.judgeQuestion({
      ...judgeInput, sourceRefId: sourceRefId ?? null, defaultIncorrect: useDefaultIncorrect,
      judgeSessionKey: input.sessionUid
        ? `sp:${input.studentId}:${input.sessionUid}`
        : `redo:${input.studentId}`,
      // 仅在需要压制且入参未带 true 时补写，避免改变普通会话的既有调用形状。
      ...(suppressErrorFixPoints && judgeInput.suppressErrorFixPoints !== true
        ? { suppressErrorFixPoints: true }
        : {}),
    });
    if (result.needsSelfAssessment && useDefaultIncorrect) {
      const module = sessionModule ?? (targetedSessionModule(input.subjectId) as SpecialSessionModule);
      const settled = await this.settlement!.submitDefaultIncorrect({
        studentId: input.studentId,
        subjectId: input.subjectId,
        questionId: input.questionId,
        answerText: input.studentAnswer,
        source: input.source,
        ...(input.sourceRefId != null ? { sourceRefId: input.sourceRefId } : {}),
        sessionUid: input.sessionUid!,
        session: { module, title: input.title ?? null, questionCount: input.questionCount ?? 0 },
        questionOrder: input.questionOrder ?? 1,
      });
      // settlement 已写作答行（self_assess_state=default_incorrect），跳过旧 upsertAnswer 旁路。
      return { ...result, errorBookId: settled.errorBookId };
    }
    // 旁路写作答记录：判题结果算出后、返回前。sessionUid 缺失 = 旧客户端，不写、不报错。
    if (input.sessionUid && this.specialSessionsRepo && this.specialAnswersRepo) {
      const module = sessionModule ?? (targetedSessionModule(input.subjectId) as SpecialSessionModule);
      try {
        const sessionId = await this.specialSessionsRepo.upsertSession({
          sessionUid: input.sessionUid,
          studentId: input.studentId,
          subjectId: input.subjectId,
          module,
          title: input.title ?? null,
          questionCount: input.questionCount ?? 0,
        });
        await this.specialAnswersRepo.upsertAnswer({
          sessionId,
          questionId: input.questionId,
          questionOrder: input.questionOrder ?? 1,
          answerText: input.studentAnswer,
          isCorrect: result.isCorrect,
          method: result.method ?? 'exact',
          analysis: result.analysis ?? null,
          judgedAt: new Date(),
        });
        // 整轮题单落库：**必须排在本行作答之后、且自己兜异常**——占位行是「锦上添花」，
        // 它失败绝不能把已经写成功的作答记录或判题结果顶掉（只 warn）。
        // 只写存在、在架（findByIds 已按 is_active=1 过滤）、同学科的题。
        // order 取**未过滤题单里的原始位次**：中间有题失效被跳过时，后一题不压缩题号
        // （upsertAnswer 的 ON DUPLICATE KEY UPDATE 不重写 question_order，压错就永久错）。
        if (plannedQuestionIds?.length && this.questionsRepo) {
          try {
            const rows = await this.questionsRepo.findByIds(plannedQuestionIds);
            const valid = new Set(rows.filter((q) => q.subject_id === input.subjectId).map((q) => q.id));
            const planned = plannedQuestionIds
              .map((id, i) => ({ questionId: id, order: i + 1 }))
              .filter((e) => valid.has(e.questionId));
            if (planned.length > 0) {
              await this.specialAnswersRepo.ensurePlannedQuestions(sessionId, planned);
            }
          } catch (err) {
            this.logger.warn(
              `special_answer_records 占位行写入失败（已忽略，不影响判题）: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      } catch (err) {
        this.logger.warn(
          `special_answer_records 写入失败（已忽略，不影响判题）: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return result;
  }

  /**
   * 专项会话完成端点（Task 9）：按 session_uid + student_id 置 completed_at。
   *  affectedRows=0（不存在 / 非本人 / 已完成）一律 404/1002，不区分原因防探测。
   */
  async completeSpecialSession(sessionUid: string, studentId: number): Promise<{ completed: true }> {
    const n = await this.specialSessionsRepo!.markCompletedByUid(sessionUid, studentId);
    if (n === 0) throw new NotFoundException({ code: 1002, message: '会话不存在或非本人' });
    return { completed: true };
  }

  /** 语文默写：配置页篇目清单（抽题池 = verified=1 且 memorize_required=1 且 is_active=1）。
   *  只出篇名 + 年级 + 册次——作者/朝代/正文都是判题答案字段，一律不下发。 */
  async listDictationPassages(): Promise<{ passages: DictationPassageListItem[] }> {
    const rows = await this.dictationRepo.findVerifiedForDictation();
    return {
      passages: rows.map((r) => ({
        passageId: r.id,
        workTitle: r.work_title,
        grade: r.grade ?? null,
        semester: r.semester,
      })),
    };
  }

  /**
   * 语文默写：所选篇目的原文（配置页「原文」卡片用）。
   * 只读、白名单字段；复用默写抽题池闸门（findVerifiedByIds）。
   * 与 listDictationPassages 分开：清单接口仍不下发作者/朝代/正文，只有学生主动勾选查看时才下发。
   */
  async getDictationPassageContents(
    passageIds: number[],
  ): Promise<{ passages: DictationPassageContentItem[] }> {
    const rows = await this.dictationRepo.findVerifiedByIds(passageIds);
    return {
      passages: rows.map((r) => ({
        passageId: r.id,
        workTitle: r.work_title,
        author: r.author,
        dynasty: r.dynasty,
        body: r.body,
      })),
    };
  }

  /**
   * 语文默写开练：指定篇目则按篇目出题（忽略年级/册次），否则按年级+册次（null=全部）随机抽。
   * 题项做白名单序列化——只出 passageId/prompt/workTitle/semester，作者/朝代/正文
   * 一律剥离（防答案泄露，与 startTargetedPractice 同规矩）。
   * 题面由篇名生成（`buildDictationPrompt`），**不再从 questions.content 取**。
   */
  async startDictation(input: {
    grade: string | null;
    semester: string | null;
    passageIds: number[] | null;
    count: number;
  }): Promise<{ questions: DictationQuestionItem[] }> {
    const rows = input.passageIds && input.passageIds.length > 0
      ? await this.dictationRepo.findVerifiedByIds(input.passageIds)
      : await this.dictationRepo.findRandomVerified(input.semester, input.grade, input.count);
    return {
      questions: rows.slice(0, input.count).map((r) => ({
        passageId: r.id,
        prompt: buildDictationPrompt(r.work_title),
        workTitle: r.work_title,
        semester: r.semester,
      })),
    };
  }

  /**
   * 语文默写判题：**纯程序**判对错（JudgeCore.judgeDictation），不等 LLM，
   * 且**不写任何学生状态**（独立化后不入错题本、不清零）——唯一的写入是积分流水
   * （甲类发分 `cn_dictation`，2026-09-17 起按体裁分档，一篇一天一次）。
   *
   * 2026-09-14 起错因文案与判题解耦：本方法只回判题结果（~25ms），
   * 答错时带 `feedbackPending=true`，由前端另调 generateDictationFeedback 取文案。
   * 解耦前错因 LLM 调用在关键路径上——本地 Qwen3.8-27B 是思考模型，
   * 一次错答要等 13–16 秒才看到对错，学生以为卡死。
   */
  async judgeDictation(input: {
    studentId: number;
    passageId: number;
    author: string;
    dynasty: string;
    body: string;
    sessionUid?: string;
    title?: string;
    questionCount?: number;
    questionOrder?: number;
  }): Promise<DictationJudgeResult> {
    const passage = await this.dictationRepo.findById(input.passageId);
    if (!passage) {
      throw new NotFoundException(`默写篇目不存在：${input.passageId}`);
    }

    const expected = { author: passage.author, dynasty: passage.dynasty, body: passage.body };
    const judged = await this.judgeCore.judgeDictation({
      expected,
      student: { author: input.author, dynasty: input.dynasty, body: input.body },
    });

    // 甲类发分（2026-09-17）：一篇一天一次，完成即给、不看对错。发分失败不影响判题。
    const award = await this.awardByPassageGenre({
      studentId: input.studentId,
      taskCode: 'cn_dictation',
      dedupePrefix: 'dict',
      passageId: passage.id,
      genre: passage.genre,
    });

    // 专项日志（Phase 1B）：默写的作答单位是「一篇」，一行记一篇。
    // errorCounted 口径：只有 incorrect 计错，unanswered/undetermined 不计——精神与英语的
    // progressDelta 一致（只算「确定错」），但实现必须是本文件这套：语文没有 off_target，
    // 也不该去 import 只吃英语五档枚举的 progressDelta。
    const dictationVerdict: SpecialPracticeVerdict = judged.isCorrect ? 'correct' : 'incorrect';
    try {
      await this.specialLogsRepo.insert({
        studentId: input.studentId,
        module: 'chinese_dictation',
        refType: 'passage',
        refId: passage.id,
        refKey: passage.work_title ?? null,
        sentenceIndex: null,
        verdict: dictationVerdict,
        isCorrect: isCorrectOf(dictationVerdict),
        errorCounted: dictationVerdict === 'incorrect',
        // sessionUid 本期恒 null：1B 不做「学习会话 ↔ 专项作答」串联，留列给后续。
        sessionUid: null,
      });
      // 埋点（Phase 2）：与 insert 同一作用域、只在其成功路径发；track 自吞异常，双保险不重复包。
      this.events?.track({
        event: 'special_unit_judged', source: 'server', studentId: input.studentId,
        module: 'chinese_dictation', refType: 'passage', refId: passage.id,
        props: { verdict: dictationVerdict },
      });
    } catch (err) {
      // 埋点绝不阻断判题：失败只 warn
      this.logger.warn('special_practice_logs 写入失败（已忽略，不影响判题）', err);
    }

    // 作答记录旁路写入（Task 3，2026-11-01）：sessionUid 缺失 = 旧客户端，不写、不报错。
    // answerText 用 JSON 序列化三字段（与 interpretation/meaning 同款结构化作答）。
    if (input.sessionUid && this.specialSessionsRepo && this.specialAnswersRepo) {
      try {
        const sessionId = await this.specialSessionsRepo.upsertSession({
          sessionUid: input.sessionUid,
          studentId: input.studentId,
          subjectId: 2, // 语文
          module: 'chinese_dictation',
          title: input.title ?? null,
          questionCount: input.questionCount ?? 0,
        });
        await this.specialAnswersRepo.upsertSpecialAnswer({
          sessionId,
          questionOrder: input.questionOrder ?? 1,
          refType: 'passage',
          refId: passage.id,
          sentenceIndex: null,
          answerText: JSON.stringify({ author: input.author, dynasty: input.dynasty, body: input.body }),
          isCorrect: judged.isCorrect,
          method: 'exact',
          judgedAt: new Date(),
        });
      } catch (err) {
        this.logger.warn(
          `special_answer_records 写入失败（已忽略，不影响判题）: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 显式构造返回，不用 spread：judged 带 method 字段，spread 进对象字面量会触发
    // TS 多余属性检查（DictationJudgeResult 未声明 method）。
    return {
      passageId: passage.id,
      isCorrect: judged.isCorrect,
      fields: judged.fields,
      bodyDiff: judged.bodyDiff,
      reference: expected,
      feedback: null,
      feedbackPending: !judged.isCorrect,
      pointsAwarded: award.pointsAwarded,
      awardReason: award.awardReason,
    };
  }

  /**
   * 语文默写错因文案（LLM，可选；判题后异步补取）。
   *
   * 只生成话术，**不碰判题**——独立化后判题不写任何学生状态，本方法同样只读篇目、只算差异。
   * 模型不可达/超时/两个模型都失败一律回 `feedback=null`，由前端显示兜底文案。
   */
  async generateDictationFeedback(input: {
    passageId: number;
    author: string;
    dynasty: string;
    body: string;
  }): Promise<{ feedback: string | null }> {
    const passage = await this.dictationRepo.findById(input.passageId);
    if (!passage) {
      throw new NotFoundException(`默写篇目不存在：${input.passageId}`);
    }

    const expected = { author: passage.author, dynasty: passage.dynasty, body: passage.body };
    const student = { author: input.author, dynasty: input.dynasty, body: input.body };
    const { fields, bodyDiff } = evaluateDictation(expected, student);

    try {
      const result = await this.dictationFeedback.generate({
        workTitle: passage.work_title,
        expected,
        student,
        fieldMatch: {
          author: fields.author.match,
          dynasty: fields.dynasty.match,
          body: fields.body.match,
        },
        bodyDiffText: renderBodyDiff(bodyDiff),
      });
      return { feedback: result.content || null };
    } catch (err) {
      this.logger.warn(`dictationFeedback.generate failed (passageId=${input.passageId}): ${err}`);
      return { feedback: null };
    }
  }

  // ==================== 语文古诗文专项：解释（翻译）（2026-09-16） ====================

  /** 解释专项配置页篇目清单（抽题池 = verified=1 且 is_active=1 且**内容就绪**）。
   *  只出篇名 + 年级 + 册次——释义/译文都是判题答案，一律不下发。 */
  async listInterpretationPassages(): Promise<{ passages: InterpretationPassageListItem[] }> {
    const rows = await this.dictationRepo.findVerifiedForInterpretation();
    return {
      passages: rows.map((r) => ({
        passageId: r.id,
        workTitle: r.work_title,
        grade: r.grade ?? null,
        semester: r.semester,
      })),
    };
  }

  /**
   * 解释专项开练：指定篇目则按篇目出题（忽略年级/册次），否则按年级+册次（null=全部）随机抽。
   *
   * **整篇所有句子一次下发**——前端才能把整篇铺出来、让学生看见上下文（三行对译不换页）。
   * 题项做白名单序列化：只出 passageId/workTitle/semester/sentences[].{index,text,terms}，
   * `gloss`（释义）/`translation`（译文）/`full_translation` 全部剥离（防答案泄露）。
   */
  async startInterpretation(input: {
    grade: string | null;
    semester: string | null;
    passageIds: number[] | null;
    count: number;
  }): Promise<{ passages: InterpretationPassageItem[] }> {
    const rows = input.passageIds && input.passageIds.length > 0
      ? await this.dictationRepo.findVerifiedByIdsForInterpretation(input.passageIds)
      : await this.dictationRepo.findRandomVerifiedForInterpretation(
          input.semester, input.grade, input.count,
        );

    const passages: InterpretationPassageItem[] = [];
    for (const r of rows) {
      const sentences = toSentences(r.sentences);
      // 防御：抽题池已按内容就绪过滤，但手工改库仍可能留下空句集；
      // 下发一篇没有任何句子的篇目会让前端渲染出空白卡片。
      if (sentences.length === 0) continue;
      const terms = toKeyTerms(r.key_terms);
      passages.push({
        passageId: r.id,
        workTitle: r.work_title,
        semester: r.semester,
        sentences: sentences.map((s, index) => ({
          index, // 用数组下标，不用存储值——存储的 sentenceIndex 只用于「term 挂哪句」
          text: s.text,
          terms: terms
            .filter((t) => t.sentenceIndex === index)
            .map((t) => ({
              term: t.term,                            // 原样（带注音），展示用
              plain: stripPinyinAnnotation(t.term),    // 去注音，前端高亮定位用
            })),
        })),
      });
    }
    // 指定篇目路径可能勾选多于 count 个，兜底截断（与 startDictation 同规矩）
    return { passages: passages.slice(0, input.count) };
  }

  /**
   * 解释专项判题：**逐句**判（字词 + 整句翻译），**纯读**、不写任何学生状态
   * （独立子系统：无错题本、无隐藏题、无提示缓存、无自评）——唯一的写入是积分流水
   * （甲类发分 `cn_interpretation`，2026-09-17 起按体裁分档、**整篇最后一句判完才发**一篇一次）。
   *
   * 顺序是刻意的：
   *   1. 程序短路掉能确定的项（空答案 → unanswered；归一化全等 → exact），**不进 LLM**；
   *   2. 剩下的待判项**打包一次**调用（同一句的字词 + 整句合成一次请求，省往返）；
   *   3. 模型漏项 / 整次失败 → 逐项 `undetermined`，**已判项不清空、不抛错**
   *      ——判题服务不可用不该让学生连「哪些已经对了」都看不到。
   */
  async judgeInterpretation(input: {
    studentId: number;
    passageId: number;
    sentenceIndex: number;
    terms: Array<{ term: string; answer: string }>;
    translation: string;
    sessionUid?: string;
    title?: string;
    questionCount?: number;
    questionOrder?: number;
  }): Promise<InterpretationJudgeResult> {
    const passage = await this.dictationRepo.findById(input.passageId);
    if (!passage) {
      throw new NotFoundException(`解释篇目不存在：${input.passageId}`);
    }

    const sentences = toSentences(passage.sentences);
    const std = sentences[input.sentenceIndex];
    if (!std) {
      throw new BadRequestException(`sentenceIndex 越界：${input.sentenceIndex}`);
    }
    const stdTerms = toKeyTerms(passage.key_terms).filter((t) => t.sentenceIndex === input.sentenceIndex);

    // 学生答案配对：同名取最后一条，多传的 term 忽略（服务端只认该句「应有」的字词）
    const answerByTerm = new Map<string, string>();
    for (const t of input.terms) answerByTerm.set(t.term.trim(), t.answer);
    const answerOf = (term: string) => answerByTerm.get(term.trim()) ?? '';

    // ---- 1. 程序短路 ----
    type TermSlot = InterpretationTermJudgeItem & { pending: boolean };
    const slots: TermSlot[] = stdTerms.map((t) => {
      const stu = answerOf(t.term);
      if (stu.trim() === '') {
        return { term: t.term, correct: false, method: 'unanswered', standard: t.gloss, comment: null, pending: false };
      }
      if (normalizeChineseAnswer(stu) === normalizeChineseAnswer(t.gloss)) {
        return { term: t.term, correct: true, method: 'exact', standard: t.gloss, comment: null, pending: false };
      }
      // 先占位为 undetermined：LLM 补判成功会覆盖，漏项/失败就保持 undetermined
      return { term: t.term, correct: null, method: 'undetermined', standard: t.gloss, comment: null, pending: true };
    });

    type SentenceSlot = InterpretationSentenceJudgeItem & { pending: boolean };
    let sentSlot: SentenceSlot;
    if (input.translation.trim() === '') {
      sentSlot = { correct: false, method: 'unanswered', standard: std.translation, comment: null, pending: false };
    } else if (normalizeChineseAnswer(input.translation) === normalizeChineseAnswer(std.translation)) {
      sentSlot = { correct: true, method: 'exact', standard: std.translation, comment: null, pending: false };
    } else {
      sentSlot = { correct: null, method: 'undetermined', standard: std.translation, comment: null, pending: true };
    }

    // ---- 2. 待判项打包一次调用 ----
    const pendingTerms = slots.filter((s) => s.pending);
    if (pendingTerms.length > 0 || sentSlot.pending) {
      try {
        const judged = await this.interpretationJudge.generate({
          workTitle: passage.work_title,
          sentence: std.text,
          standardTranslation: std.translation,
          studentTranslation: sentSlot.pending ? input.translation : null,
          terms: pendingTerms.map((s) => ({ term: s.term, gloss: s.standard, answer: answerOf(s.term) })),
        });

        for (const s of pendingTerms) {
          const hit = judged.terms.find((r) => r.term.trim() === s.term.trim());
          if (hit) {
            s.correct = hit.correct;
            s.method = 'ai';
            s.comment = hit.comment ?? null;
          }
          s.pending = false; // 漏项保持 undetermined
        }
        if (sentSlot.pending) {
          if (judged.sentence) {
            sentSlot.correct = judged.sentence.correct;
            sentSlot.method = 'ai';
            sentSlot.comment = judged.sentence.comment ?? null;
          }
          sentSlot.pending = false;
        }
      } catch (err) {
        this.logger.warn(
          `interpretationJudge.generate failed (passageId=${input.passageId}, sentenceIndex=${input.sentenceIndex}): ${err}`,
        );
        // 兜底：待判项全部保持 undetermined；**短路判出的项不受影响**
        for (const s of pendingTerms) s.pending = false;
        sentSlot.pending = false;
      }
    }

    const termItems: InterpretationTermJudgeItem[] = slots.map(({ pending: _pending, ...rest }) => rest);

    // 甲类发分（2026-09-17）：一篇一天一次、按体裁分档，且**整篇答完才发**。
    // 解释专项每句都可作答（管线为每句生成译文），所以触发点是**最后一句**；
    // 中间句返回 0 分且不设 reason（与含义专项的非末句语义一致）。若首句判完就发，
    // 学生只答第一句即可拿走整篇的分、再换一篇照做——幂等键只挡同篇重复，挡不住这种速刷。
    const isLastSentence = input.sentenceIndex === sentences.length - 1;
    const award = isLastSentence
      ? await this.awardByPassageGenre({
          studentId: input.studentId,
          taskCode: 'cn_interpretation',
          dedupePrefix: 'interp',
          passageId: passage.id,
          genre: passage.genre,
        })
      : null;

    // 专项日志（Phase 1B）：解释专项逐句作答，一行记一句；
    // 句级 verdict 由「字词项 + 翻译项」塌缩而来（不能只看 correct——unanswered 的项也是 false）。
    const interpretationVerdict = collapseUnitVerdict([...termItems, sentSlot]);
    try {
      await this.specialLogsRepo.insert({
        studentId: input.studentId,
        module: 'chinese_interpretation',
        refType: 'passage',
        refId: passage.id,
        refKey: passage.work_title ?? null,
        sentenceIndex: input.sentenceIndex,
        verdict: interpretationVerdict,
        isCorrect: isCorrectOf(interpretationVerdict),
        errorCounted: interpretationVerdict === 'incorrect',
        sessionUid: null,
      });
      // 埋点（Phase 2）：同上，insert 成功路径才发。
      this.events?.track({
        event: 'special_unit_judged', source: 'server', studentId: input.studentId,
        module: 'chinese_interpretation', refType: 'passage', refId: passage.id,
        props: { verdict: interpretationVerdict },
      });
    } catch (err) {
      this.logger.warn('special_practice_logs 写入失败（已忽略，不影响判题）', err);
    }

    // 作答记录旁路写入（Task 3，2026-11-01）：逐句作答，refType=passage，sentenceIndex 入库。
    // answerText 用 JSON 序列化 terms + translation（结构化、便于回放复盘）。
    if (input.sessionUid && this.specialSessionsRepo && this.specialAnswersRepo) {
      try {
        const sessionId = await this.specialSessionsRepo.upsertSession({
          sessionUid: input.sessionUid,
          studentId: input.studentId,
          subjectId: 2,
          module: 'chinese_interpretation',
          title: input.title ?? null,
          questionCount: input.questionCount ?? 0,
        });
        await this.specialAnswersRepo.upsertSpecialAnswer({
          sessionId,
          questionOrder: input.questionOrder ?? 1,
          refType: 'passage',
          refId: passage.id,
          sentenceIndex: input.sentenceIndex,
          answerText: JSON.stringify({ terms: input.terms, translation: input.translation }),
          isCorrect: isCorrectOf(interpretationVerdict),
          method: 'exact',
          judgedAt: new Date(),
        });
      } catch (err) {
        this.logger.warn(
          `special_answer_records 写入失败（已忽略，不影响判题）: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      passageId: passage.id,
      sentenceIndex: input.sentenceIndex,
      allCorrect: termItems.every((t) => t.correct === true) && sentSlot.correct === true,
      terms: termItems,
      sentence: {
        correct: sentSlot.correct,
        method: sentSlot.method,
        standard: sentSlot.standard,
        comment: sentSlot.comment,
      },
      // 整篇译文只在最后一句判完时给——提前给等于把整篇答案交出去
      fullTranslation: isLastSentence
        ? (passage.full_translation ?? null)
        : null,
      pointsAwarded: award?.pointsAwarded ?? 0,
      awardReason: award?.awardReason,
    };
  }

  /** 主观题自评：校验题目存在后委托 JudgeCore.recordSelfAssessment（留痕 + 错题本写入/清零）。
   *  带 sessionUid 的结算已改由 SelfAssessmentSettlementService 在事务内完成（Task 8 接入）。 */
  async selfAssess(input: {
    studentId: number; questionId: number; subjectId: number;
    assessment: 'correct' | 'incorrect';
    source: 'targeted' | 'error_practice' | 'paper_practice' | 'exam';
    sourceRefId?: number | null;
    sessionUid?: string;
    /** 单题重做（2026-11-06）：自评对仍清零错题，但不发错题订正分（透传给 JudgeCore）。 */
    suppressErrorFixPoints?: boolean;
    /** 分段练习判题失败题（从未落库）自评时补带的原作答与卷内题号。 */
    studentAnswer?: string;
    questionOrder?: number;
  }) {
    const q = await this.questionsRepo.findById(input.questionId);
    if (!q) {
      throw new NotFoundException(`题目不存在：${input.questionId}`);
    }
    let result: { errorBookId?: number };
    if (input.sessionUid && input.source !== 'exam') {
      // 带 uid 的训练轨自评：交 settlement 事务结算（状态机 + 幂等 + 掌握度回退同连接）。
      result = await this.settlement!.confirmSelfAssessment({
        studentId: input.studentId,
        subjectId: input.subjectId,
        questionId: input.questionId,
        assessment: input.assessment,
        source: input.source,
        sessionUid: input.sessionUid,
        ...(input.sourceRefId != null ? { sourceRefId: input.sourceRefId } : {}),
        ...(input.source === 'paper_practice' && typeof input.studentAnswer === 'string'
          ? { fallback: { studentAnswer: input.studentAnswer, questionOrder: input.questionOrder ?? 0 } }
          : {}),
      });
    } else {
      // 无 uid（旧客户端）/ exam：保持 recordSelfAssessment 旧语义。
      result = await this.judgeCore.recordSelfAssessment({ ...input, sourceRefId: input.sourceRefId ?? null });
    }
    return result;
  }

  /** 仍错 bump：错题重做仍答错时提升 level（镜像 PracticeService.bumpErrorLevels）。studentId 为归属校验（防 IDOR）。
   *  bump 成功升级后逐条 fire-and-forget 触发错题升级变式生成（PRD §7.10，2026-10-11）：
   *  仅训练轨此端点触发（主线 CleanupPhase 走 practice 版 bump 不经此处）；
   *  生成器内部做归属/清零/孤儿/pending 去重校验，失败只 warn 绝不影响 bump 返回。 */
  async bumpErrorLevels(errorBookIds: number[], studentId?: number): Promise<void> {
    await this.mainErrorRepo.bumpLevels(errorBookIds, studentId);
    if (studentId != null) {
      for (const id of errorBookIds) {
        void this.variationGenerator.generateForErrorItem(id, studentId);
      }
    }
  }

  /**
   * 训练「提示」：按以下顺序取：
   *   1) question_hints 题级缓存；
   *   2) 题目思路 questions.approach；
   *   两者都有时合并展示（带「提示」「解题思路」小标题；内容相同则只显示一份）；只有其一时直接返回；都不调 AI。
   *   3) 两者都没有 → 调 HintCapability 生成分步提示 → 同时写回 question_hints 与 questions.approach
   *      （都 best-effort，失败不阻断返回）。
   * 缓存是题级共享（不分学生）；题目不存在 -> 404；AI 失败 -> 503（code 5001）。
   */
  async getHint(input: { questionId: number }): Promise<{ hint: string; cached: boolean }> {
    // 0. 拿题面（训练题必来自题库，无题 404）
    const q = await this.questionsRepo.findById(input.questionId);
    if (!q) {
      throw new NotFoundException(`题目不存在：${input.questionId}`);
    }

    // 1. 题级提示缓存 + 题目思路（空白串视为无内容）；两者都有时合并展示
    const cachedRow = await this.questionHintsRepo.findByQuestionId(input.questionId);
    const cachedHint = cachedRow?.hint?.trim();
    const approach = q.approach?.trim();
    if (cachedHint && approach) {
      // 大模型生成的提示会同时写入两处，内容相同则去重只显示一份
      return {
        hint: cachedHint === approach
          ? cachedHint
          : `**提示**\n\n${cachedHint}\n\n**解题思路**\n\n${approach}`,
        cached: true,
      };
    }
    if (cachedHint) {
      return { hint: cachedHint, cached: true };
    }
    if (approach) {
      return { hint: approach, cached: true };
    }

    // 2. 都没有 -> AI 生成
    try {
      const result = await this.hint.generate({
        questionContent: q.content,
        // 2026-11-01：按题目学科取路由档位（此前写死 math，物化道走默认档）。
        subject: subjectCodeOf(q.subject_id),
      });
      const generatedHint = result.content;
      // 3. 写回题级提示缓存（失败不阻断返回，仅记日志）
      try {
        await this.questionHintsRepo.upsert(input.questionId, generatedHint);
      } catch (err) {
        this.logger.error(`questionHintsRepo.upsert failed (questionId=${input.questionId}): ${err}`);
      }
      // 4. 同时回填 questions.approach（仅当原值为空；失败不阻断返回，仅记日志）
      try {
        await this.questionsRepo.fillApproachIfEmpty(input.questionId, generatedHint);
      } catch (err) {
        this.logger.error(`questionsRepo.fillApproachIfEmpty failed (questionId=${input.questionId}): ${err}`);
      }
      return { hint: generatedHint, cached: false };
    } catch (err) {
      this.logger.error(`hint.generate failed: ${err}`);
      throw new HttpException(
        { code: 5001, message: '提示生成失败，请重试' },
        503,
      );
    }
  }

  /** 专项练习 KP 树：平铺列表透传（树形组装放前端）。 */
  async getKnowledgePoints(
    subjectId: number,
  ): Promise<Array<{
    id: number; name: string; parentKpId: number | null; gradeBand: string; questionCount: number;
  }>> {
    return this.knowledgePointsRepo.findBySubject(subjectId);
  }

  /** 学期排序用（API 只认 first/second）。 */
  private static readonly SEMESTER_ORDER: Record<string, number> = { first: 0, second: 1 };
  private static readonly PAPER_EXAM_ORDER = new Map(PAPER_EXAM_TYPES.map((t, i) => [t, i]));

  /**
   * 试卷题号：校验 + 选项聚合 + 众数（**轻量**，不跑题号计数）。
   *
   * 开练只需要 `typicalQuestionCount` 做题号范围校验，若走 `listPaperPositions`
   * 会顺带跑 `countPaperPositionQuestions`（全题号 GROUP BY + 四个相关 EXISTS）——
   * 那是给题号清单用的，开练一次也不用。两条路径共用本方法，区别只在要不要计数。
   *
   * 不传 grade/semester 只回选项清单，`option` 为 null。
   */
  private async resolvePaperOption(
    subjectId: number,
    grade?: string | null,
    semester?: string | null,
    examType?: string | null,
  ): Promise<{ options: PaperPositionOption[]; option: PaperPositionOption | null }> {
    if ((grade == null) !== (semester == null)) {
      throw new BadRequestException('grade 与 semester 必须同时出现');
    }
    if (semester != null && semester !== 'first' && semester !== 'second') {
      throw new BadRequestException('semester 仅允许 first | second');
    }
    if (examType != null && !isPaperExamType(examType)) {
      throw new BadRequestException(
        `examType 仅允许 ${PAPER_EXAM_TYPES.join(' | ')}`,
      );
    }
    if (examType != null && (grade == null || semester == null)) {
      throw new BadRequestException('examType 必须与 grade、semester 同时出现');
    }

    const rows = await this.questionsRepo.listPaperPositionOptions(subjectId);
    const grouped = new Map<string, {
      grade: string; semester: string; examType: PaperExamType;
      paperCount: number; counts: Map<number, number>;
    }>();
    for (const r of rows) {
      const qCount = Number(r.question_count);
      const papers = Number(r.papers);
      for (const stage of ['全部', r.exam_type]) {
        if (!isPaperExamType(stage)) continue;
        const key = `${r.grade}::${r.semester}::${stage}`;
        const g = grouped.get(key) ?? {
          grade: r.grade, semester: r.semester, examType: stage,
          paperCount: 0, counts: new Map<number, number>(),
        };
        g.paperCount += papers;
        g.counts.set(qCount, (g.counts.get(qCount) ?? 0) + papers);
        grouped.set(key, g);
      }
    }

    const options = Array.from(grouped.values())
      .sort((a, b) =>
        a.grade.localeCompare(b.grade)
        || (TrainingService.SEMESTER_ORDER[a.semester] ?? 9)
          - (TrainingService.SEMESTER_ORDER[b.semester] ?? 9)
        || (TrainingService.PAPER_EXAM_ORDER.get(a.examType) ?? 99)
          - (TrainingService.PAPER_EXAM_ORDER.get(b.examType) ?? 99))
      .map((g) => ({
        grade: g.grade,
        semester: g.semester,
        examType: g.examType,
        paperCount: g.paperCount,
        typicalQuestionCount: this.pickTypicalQuestionCount(g.counts),
      }));

    if (grade == null || semester == null) {
      return { options, option: null };
    }

    const selectedExamType = (examType ?? '全部') as PaperExamType;
    const option = options.find((o) =>
      o.grade === grade && o.semester === semester && o.examType === selectedExamType);
    if (!option) {
      throw new BadRequestException(
        selectedExamType === '全部'
          ? '该年级学期暂无试卷'
          : '该年级学期该考试阶段暂无试卷',
      );
    }
    return { options, option };
  }

  /**
   * 试卷题号：选项 + 题号清单。
   * 不传 grade/semester 只回选项；两者必须同时出现。
   * 题号列表固定为 1..typicalQuestionCount（该组合下卷面题数的众数，并列取较大），
   * 没有题的题号补 0，前端据此置灰。
   */
  async listPaperPositions(
    studentId: number,
    subjectId: number,
    grade?: string | null,
    semester?: string | null,
    examType?: string | null,
  ): Promise<{
    options: PaperPositionOption[];
    grade: string | null;
    semester: string | null;
    examType: PaperExamType | null;
    typicalQuestionCount: number | null;
    positions: Array<{ questionNo: number; total: number; wrongCount: number; untriedCount: number }>;
  }> {
    const { options, option } = await this.resolvePaperOption(subjectId, grade, semester, examType);

    if (!option || grade == null || semester == null) {
      return {
        options, grade: null, semester: null, examType: null,
        typicalQuestionCount: null, positions: [],
      };
    }

    const countRows = await this.questionsRepo.countPaperPositionQuestions(
      studentId, subjectId, grade, semester, paperExamTypeFilter(option.examType),
    );
    const byNo = new Map<number, { total: number; wrong_count: number; untried_count: number }>();
    for (const r of countRows) {
      byNo.set(Number(r.question_no), r);
    }
    const positions = Array.from({ length: option.typicalQuestionCount }, (_, i) => {
      const questionNo = i + 1;
      const r = byNo.get(questionNo);
      return {
        questionNo,
        total: Number(r?.total ?? 0),
        wrongCount: Number(r?.wrong_count ?? 0),
        untriedCount: Number(r?.untried_count ?? 0),
      };
    });

    return {
      options, grade, semester, examType: option.examType,
      typicalQuestionCount: option.typicalQuestionCount, positions,
    };
  }

  /** 卷长众数；并列取较大值（宁可多给题位，也不隐藏可练题）。 */
  private pickTypicalQuestionCount(counts: Map<number, number>): number {
    let best = 0;
    let bestPapers = -1;
    for (const [qCount, papers] of counts) {
      if (papers > bestPapers || (papers === bestPapers && qCount > best)) {
        best = qCount;
        bestPapers = papers;
      }
    }
    return best;
  }

  /** 模型微专题清单：白名单 + 该生可练题数（非数学返回空）。 */
  async listModelSpecials(
    studentId: number,
    subjectId: number,
  ): Promise<{ specials: Array<ModelSpecial & { questionCount: number }> }> {
    if (subjectId !== SUBJECT_MATH) return { specials: [] };
    const specials = await Promise.all(
      MODEL_SPECIALS.map(async (s) => ({
        ...s,
        questionCount: await this.questionsRepo.countModelSpecialQuestions(
          studentId, subjectId, s.category, s.model,
        ),
      })),
    );
    return { specials };
  }

  /**
   * 专项练习开练：按学科 + 知识点（可选题型）随机抽题，排除该生已标记「不再展示」的题。
   * 题单做白名单序列化——只出 questionId/text/type/options，answer/explanation
   * 等字段一律剥离（防答案泄露）；options 是 JSON 字符串，parse 成数组返回。
   * 抽不到题（含该专项题池全部被标记）返回空数组（空集合非错误，前端判空显示提示）。
   *
   * **乙类整批发分（2026-09-17）**：抽到题就建一条 `training_sessions`，前端做完调
   * `POST /api/training/sessions/:id/complete` 整批发分——「3 题 8 分」是打包价，
   * 逐题发分会退化成线性「每题 2 分」，把溢价设计抵消掉（spec §6.1）。
   * `tier_key` 用**学生选的档位**（控制器已用白名单校验过），`expected_count` 用
   * **后端实际抽到的题数**——题池不够时两者可以不等；发分按档位走规则，题数只作审计留痕。
   *
   * **一题都没抽到就不建会话**：0 题的会话也能 complete 拿走整档分，是个白送分的口子。
   *
   * **模型微专题（2026-11-15）**：传 `modelSpecial` 时改按模型标签抽题，会话 `ref_type='model'`；
   * 题数不足 `count` 直接 400（模型微专题是定量的「练这组题」，不像 KP 模式可少给几题）。
   *
   * **试卷题号（2026-11-18，2026-11-25 调整顺序）**：传 `paperPosition` 时按「年级 + 学期 + 题号」抽题，
   * 该生**从未做过 → 未清错题 → 做过里最久没碰的**，每池只补足剩余题数；
   * 会话 `ref_type='paper_position'`、`ref_id=题号`；
   * 三池加起来不足 `count` 同样 400（学生指定了题号，少给题等于练了别的卷面）。
   */
  async startTargetedPractice(input: {
    studentId: number;
    subjectId: number;
    kpId?: number | null;
    /** 模型微专题；与 kpId / paperPosition 三选一，控制器已校验。 */
    modelSpecial?: ModelSpecial | null;
    /** 试卷题号；与 kpId / modelSpecial 三选一，控制器已校验。 */
    paperPosition?: {
      grade: string;
      semester: 'first' | 'second';
      examType?: PaperExamType;
      questionNo: number;
    } | null;
    type: string | null;
    count: number;
  }): Promise<{
    questions: Array<{
      questionId: number; text: string; type: string;
      options: unknown[] | null; materialText: string | null; materialUrl: string | null;
      /** 小问序号（0=非小问）。 */
      subNo: number;
      /** 材料位置：'before'=题干上方；null=题干下方。 */
      materialPosition: string | null;
      /** 题目来源（questions.source）：专项作答页展示，便于溯源。 */
      source: string | null;
      /** 该题在原试卷中的题号（paper_questions.question_no；无卷关联时退回 questions.group_order）。 */
      questionNo: number | null;
    }>;
    /** 未抽到题时为 null（没有可完成的会话）。 */
    sessionId: number | null;
  }> {
    const paperPosition = input.paperPosition ?? null;
    let paperExamFilter: string | null = null;
    if (paperPosition) {
      // 只解析选项取卷长众数：开练不跑 countPaperPositionQuestions（题号清单才有用）。
      const { option } = await this.resolvePaperOption(
        input.subjectId, paperPosition.grade, paperPosition.semester,
        paperPosition.examType ?? '全部',
      );
      if (!option) {
        throw new BadRequestException('该年级学期暂无试卷');
      }
      if (paperPosition.questionNo < 1 || paperPosition.questionNo > option.typicalQuestionCount) {
        throw new BadRequestException(`题号超出卷面范围（1-${option.typicalQuestionCount}）`);
      }
      paperExamFilter = paperExamTypeFilter(option.examType);
    }
    const modelSpecial = input.modelSpecial ?? null;
    let rows: QuestionRow[];
    if (paperPosition) {
      // 做对过的题优先级降低：先抽从未做过的，再抽未清错题，最后才回头抽做过最久的。
      const untried = await this.questionsRepo.findPaperPositionUntriedQuestions(
        input.studentId, input.subjectId,
        paperPosition.grade, paperPosition.semester, paperPosition.questionNo, input.count,
        paperExamFilter,
      );
      const afterUntried = input.count - untried.length;
      const wrong = afterUntried > 0
        ? await this.questionsRepo.findPaperPositionWrongQuestions(
            input.studentId, input.subjectId,
            paperPosition.grade, paperPosition.semester, paperPosition.questionNo, afterUntried,
            paperExamFilter,
          )
        : [];
      const afterWrong = afterUntried - wrong.length;
      const answered = afterWrong > 0
        ? await this.questionsRepo.findPaperPositionAnsweredQuestions(
            input.studentId, input.subjectId,
            paperPosition.grade, paperPosition.semester, paperPosition.questionNo, afterWrong,
            paperExamFilter,
          )
        : [];
      rows = [...untried, ...wrong, ...answered];
    } else if (modelSpecial) {
      rows = await this.questionsRepo.findModelSpecialQuestions(
        input.studentId, input.subjectId, modelSpecial.category,
        modelSpecial.model, input.count,
      );
    } else {
      rows = await this.questionsRepo.findRandomByKpAndType(
        input.studentId,
        input.subjectId,
        input.kpId as number,
        input.type,
        input.count,
      );
    }
    // 模型专项是「这一组题练这个模型」、试卷题号是「这个题号的题全练」，
    // 题数不足都直接 400，不按 KP 模式降级成少几题。
    if ((modelSpecial || paperPosition) && rows.length < input.count) {
      throw new BadRequestException(
        paperPosition
          ? `该题号可练题数不足（当前 ${rows.length} 题）`
          : `题量超过可练题数（当前 ${rows.length} 题）`,
      );
    }
    const questions = rows.map((q) => ({
      questionId: q.id,
      text: q.content,
      type: q.type,
      options: parseOptions(q.options),
      materialText: q.material_text ?? null,
      materialUrl: q.material_url ?? null,
      subNo: Number(q.sub_no ?? 0),
      materialPosition: materialPositionFor(q.subject_id ?? input.subjectId),
      source: q.source ?? null,
      questionNo: q.question_no ?? null,
    }));

    // 建会话失败**只丢这一轮的积分，不能 500 掉开练**：积分是激励层，绝不能挡住学习路径。
    // 回 `sessionId: null`，前端照常出题（与「一题都没抽到」同一形状）。
    let sessionId: number | null = null;
    if (rows.length > 0) {
      try {
        const taskCode = targetedTaskCode(input.subjectId);
        sessionId = await this.trainingSessionsRepo.create({
          student_id: input.studentId,
          task_code: taskCode,
          subject_id: input.subjectId,
          tier_key: String(input.count),
          expected_count: rows.length,
          ref_type: paperPosition ? 'paper_position' : modelSpecial ? 'model' : 'question',
          ref_id: paperPosition ? paperPosition.questionNo : null,
        });
      } catch (err) {
        this.logger.warn(
          `training_sessions.create failed (taskCode=${targetedTaskCode(input.subjectId)}, studentId=${input.studentId}, tierKey=${input.count}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return { questions, sessionId };
  }

  /** 按题型专项：可勾选的试卷清单（仓储 snake_case → 前端 camelCase）。 */
  async listPaperTypePapers(studentId: number, subjectId: number) {
    const rows = await this.questionsRepo.listPaperTypePapers(studentId, subjectId);
    return {
      papers: rows.map((r) => ({
        id: Number(r.id),
        title: r.title,
        grade: r.grade,
        semester: r.semester,
        year: Number(r.year),
        examType: r.exam_type,
        district: r.district ?? null,
        availableCount: Number(r.available_count),
      })),
    };
  }

  /** 按题型专项：指定试卷集合下各题型可练数。 */
  async countPaperTypeQuestions(
    studentId: number,
    subjectId: number,
    paperIds: number[],
  ) {
    const unique = [...new Set(paperIds)];
    const existing = await this.questionsRepo.findExistingPaperIds(subjectId, unique);
    if (existing.length !== unique.length) {
      throw new BadRequestException('paperIds 含无效试卷');
    }
    const rows = await this.questionsRepo.countPaperTypeQuestions(studentId, subjectId, unique);
    const counts: Record<string, number> = {};
    let total = 0;
    for (const row of rows) {
      const n = Number(row.count);
      counts[row.type] = n;
      total += n;
    }
    return { counts, total };
  }

  /**
   * 按题型专项开练（2026-12-08）。
   *
   * 题池 = 勾选试卷里选中题型的全部题（做过的题不剔除，只按作答状态降到队尾）；同一题跨卷只留一次。
   * 题单排序由仓储完成；这里只做去重、上限、档位与建会话。
   * 会话建立失败只丢积分，不阻断作答（与 startTargetedPractice 同口径）。
   */
  async startPaperTypePractice(input: {
    studentId: number;
    subjectId: number;
    paperIds: number[];
    types: string[];
    enabledTiers: string[];
  }): Promise<{
    questions: Array<{
      questionId: number; text: string; type: string;
      options: unknown[] | null; materialText: string | null; materialUrl: string | null;
      subNo: number; materialPosition: string | null;
      source: string | null; questionNo: number | null;
    }>;
    sessionId: number | null;
  }> {
    const existing = await this.questionsRepo.findExistingPaperIds(
      input.subjectId, input.paperIds,
    );
    if (existing.length !== input.paperIds.length) {
      throw new BadRequestException('paperIds 含无效试卷');
    }

    const raw = await this.questionsRepo.findPaperTypeQuestions(
      input.studentId, input.subjectId, input.paperIds, input.types,
    );
    const seen = new Set<number>();
    const rows = raw.filter((row) => {
      const id = Number(row.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });

    if (rows.length === 0) {
      throw new BadRequestException('所选试卷与题型暂无可用题目');
    }
    if (rows.length > 300) {
      throw new BadRequestException('本次题单超过 300 题，请缩小题型或试卷范围');
    }

    const tierKey = pickAwardTierKey(rows.length, input.enabledTiers);
    if (tierKey == null) {
      throw new BadRequestException('可练题数不足以匹配任何已开启档位');
    }

    let sessionId: number | null = null;
    try {
      sessionId = await this.trainingSessionsRepo.create({
        student_id: input.studentId,
        task_code: targetedTaskCode(input.subjectId),
        subject_id: input.subjectId,
        tier_key: tierKey,
        expected_count: rows.length,
        ref_type: 'paper_type',
        ref_id: null,
      });
    } catch (err) {
      this.logger.warn(
        `paper type session create failed (student=${input.studentId}, subject=${input.subjectId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const questions = rows.map((q) => ({
      questionId: q.id,
      text: q.content,
      type: q.type,
      options: parseOptions(q.options),
      materialText: q.material_text ?? null,
      materialUrl: q.material_url ?? null,
      subNo: Number(q.sub_no ?? 0),
      materialPosition: materialPositionFor(q.subject_id ?? input.subjectId),
      source: q.source ?? null,
      questionNo: q.question_no ?? null,
    }));

    return { questions, sessionId };
  }

  /** 按板块专项：指定试卷集合下各板块可练数（规范派生表，每题只计一次）。 */
  async countPaperSectionQuestions(
    studentId: number,
    subjectId: number,
    paperIds: number[],
  ) {
    const unique = [...new Set(paperIds)];
    const existing = await this.questionsRepo.findExistingPaperIds(subjectId, unique);
    if (existing.length !== unique.length) {
      throw new BadRequestException('paperIds 含无效试卷');
    }
    const rows = await this.questionsRepo.countPaperSectionQuestions(studentId, subjectId, unique);
    const counts: Record<string, number> = {};
    let total = 0;
    for (const row of rows) {
      const n = Number(row.count);
      counts[row.block] = n;
      total += n;
    }
    return { counts, total };
  }

  /**
   * 按板块专项开练（2026-12-12）。
   *
   * 题池 = 勾选试卷里选中板块的全部题（规范派生表已每题一行，无需再去重）；
   * 排序由仓储完成；这里只做上限、档位与建会话。
   * 会话建立失败只丢积分，不阻断作答（与 startTargetedPractice 同口径）。
   */
  async startPaperSectionPractice(input: {
    studentId: number;
    subjectId: number;
    paperIds: number[];
    blocks: string[];
    enabledTiers: string[];
  }): Promise<{
    questions: Array<{
      questionId: number; text: string; type: string;
      options: unknown[] | null; materialText: string | null; materialUrl: string | null;
      subNo: number; materialPosition: string | null;
      source: string | null; questionNo: number | null;
    }>;
    sessionId: number | null;
  }> {
    const existing = await this.questionsRepo.findExistingPaperIds(
      input.subjectId, input.paperIds,
    );
    if (existing.length !== input.paperIds.length) {
      throw new BadRequestException('paperIds 含无效试卷');
    }

    const rows = await this.questionsRepo.findPaperSectionQuestions(
      input.studentId, input.subjectId, input.paperIds, input.blocks,
    );

    if (rows.length === 0) {
      throw new BadRequestException('所选试卷与板块暂无可用题目');
    }
    if (rows.length > 300) {
      throw new BadRequestException('本次题单超过 300 题，请缩小板块或试卷范围');
    }

    const tierKey = pickAwardTierKey(rows.length, input.enabledTiers);
    if (tierKey == null) {
      throw new BadRequestException('可练题数不足以匹配任何已开启档位');
    }

    let sessionId: number | null = null;
    try {
      sessionId = await this.trainingSessionsRepo.create({
        student_id: input.studentId,
        task_code: targetedTaskCode(input.subjectId),
        subject_id: input.subjectId,
        tier_key: tierKey,
        expected_count: rows.length,
        ref_type: 'paper_section',
        ref_id: null,
      });
    } catch (err) {
      this.logger.warn(
        `paper section session create failed (student=${input.studentId}, subject=${input.subjectId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const questions = rows.map((q) => ({
      questionId: q.id,
      text: q.content,
      type: q.type,
      options: parseOptions(q.options),
      materialText: q.material_text ?? null,
      materialUrl: q.material_url ?? null,
      subNo: Number(q.sub_no ?? 0),
      materialPosition: materialPositionFor(q.subject_id ?? input.subjectId),
      source: q.source ?? null,
      questionNo: q.question_no ?? null,
    }));

    return { questions, sessionId };
  }

  /**
   * 打印带答案：按题号批量取「答案 + 思路 + 解析」。
   *
   * 每题恒回一条、`answer` 恒为字符串（库里为空/题不存在/已停用 → 空串）；
   * `approach`/`explanation` 没有时回 null（与结果页「只读库」口径一致，不触发生成）。
   * 与开练题单分离，作答过程中不下发答案。
   */
  async getAnswers(questionIds: number[]): Promise<Array<{
    questionId: number;
    answer: string;
    approach: string | null;
    explanation: string | null;
  }>> {
    const rows = await this.questionsRepo.findAnswersByIds(questionIds);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return questionIds.map((id) => {
      const row = byId.get(id);
      return {
        questionId: id,
        answer: row?.answer ?? '',
        approach: row?.approach ?? null,
        explanation: row?.explanation ?? null,
      };
    });
  }

  /** 标记某题「不再展示」：校验题目存在（避免标记已删题），再 INSERT IGNORE 幂等写入。 */
  async markHidden(studentId: number, subjectId: number, questionId: number): Promise<void> {
    const q = await this.questionsRepo.findById(questionId);
    if (!q) {
      throw new NotFoundException(`题目不存在：${questionId}`);
    }
    await this.hiddenRepo.mark(studentId, subjectId, questionId);
  }

  /** 撤销单条标记（归属由 repo WHERE student_id 兜底）。 */
  async unmarkHidden(studentId: number, questionId: number): Promise<void> {
    await this.hiddenRepo.unmark(studentId, questionId);
  }

  /** 全部重置：清空该生所有不再展示标记。 */
  async unmarkAllHidden(studentId: number): Promise<void> {
    await this.hiddenRepo.unmarkAll(studentId);
  }

  /** 不再展示清单（按标记时间倒序）。 */
  async listHidden(studentId: number, subjectId: number) {
    return this.hiddenRepo.findAllByStudent(studentId, subjectId);
  }

  /** 批量拉思路/解析：**只读库**——有就给、没有给 null；不等待在途生成、不触发新生成。 */
  async getExplanations(ids: number[]): Promise<{
    explanations: Record<number, string | null>;
    approaches: Record<number, string | null>;
  }> {
    const clean = ids.filter((x) => Number.isInteger(x) && x > 0);
    return this.explanationCache.readExplanations(clean);
  }

  /** 单题解析（只读库）：有解析返回、没有返回 null；不等待在途生成、不触发新生成、不写通知。 */
  async waitForExplanation(questionId: number): Promise<{ explanation: string | null }> {
    const q = await this.questionsRepo.findById(questionId);
    return { explanation: q?.explanation?.trim() || null };
  }
}
