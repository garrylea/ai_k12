import { Injectable, Logger, HttpException, Optional } from '@nestjs/common';
import { QuestionsRepository, MainErrorBooksRepository, QuestionSelfAssessmentsRepository, UploadedFilesRepository } from '../../database/repositories/index.js';
import { QuestionStructuringCapability } from '../../ai-core/capabilities/question-structuring.capability.js';
import { JudgmentCapability } from '../../ai-core/capabilities/judgment.capability.js';
import {
  readUploadedImageDataUrl,
  resolveQuestionImages,
} from '../../common/utils/answer-image.util.js';
import { ExplanationCacheService } from './explanation-cache.service.js';
import { MaterialDocService } from './material-doc.service.js';
import { MasteryService } from './mastery.service.js';
import { PointsService, type AwardResult } from '../points/points.service.js';
import { EventsService } from '../analytics/events.service.js';
import { computeContentHash } from '../../common/utils/content-hash.util.js';
import { evaluateDictation, type DictationDiffOp } from '../../common/utils/normalize-chinese.util.js';
import { subjectCodeOf } from '../../common/subject-config.js';
import { SUBJECTIVE_QUESTION_TYPES } from '../../common/question-types.js';
import { JudgeModeService, type JudgeMode } from './judge-mode.service.js';
import type { JudgeConsent } from '../../common/utils/judge-consent.util.js';
import type { QuestionRow } from '../../database/repositories/types.js';

/** 仅走 exact 比对的客观题：选项/判断标签形式固定，可靠，不等即判错。
 *  fill_blank 答案形式多样（如 2/3 vs \frac{2}{3}），命中时单独处理：归一化相等走 exact，不等走 AI 复核。 */
const EXACT_ONLY_TYPES = new Set(['choice', 'multi_choice', 'true_false']);

/** 数学题型归类（2026-12-21）：几综/圆综按证明题，代综按代数计算，新定义/简答按简答。 */
export type JudgmentQuestionType = 'proof' | 'calculation' | 'short_answer';
export function judgmentQuestionTypeFor(questionType?: string | null): JudgmentQuestionType {
  switch (questionType) {
    case 'proof':
    case 'geometry_synthesis':
    case 'circle_synthesis':
      return 'proof';
    case 'short_answer':
    case 'new_definition':
      return 'short_answer';
    default:
      return 'calculation';
  }
}

/** 主观题（解答/证明/数学四类综合题）：self_assess 模式下不判对错，学生对照参考答案自评。 */
export const SUBJECTIVE_TYPES = new Set<string>(SUBJECTIVE_QUESTION_TYPES);

/** 主观题判题模式：self_assess（默认，学生自评）| ai（现有 JudgmentCapability 判对错，
 *  预留国产模型能力提升后切回——只改环境变量，代码路径全保留）。 */
export type SubjectiveJudgeMode = 'self_assess' | 'ai';
export function subjectiveJudgeMode(): SubjectiveJudgeMode {
  return process.env.JUDGE_SUBJECTIVE_MODE === 'ai' ? 'ai' : 'self_assess';
}

/** 答案归一：NFKC 全半角归一 + 去空白 + 去 $ + LaTeX \frac{a}{b}->a/b（递归）+ 转小写。 */
export function normalizeAnswer(s: string): string {
  let r = (s || '').normalize('NFKC').replace(/\s+/g, '').replace(/\$+/g, '');
  // \frac{a}{b} / \dfrac{a}{b} -> a/b（递归处理嵌套，使 2/3 与 \frac{2}{3} 归一相同）
  let prev: string;
  do {
    prev = r;
    r = r.replace(/\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2');
  } while (r !== prev);
  return r.toLowerCase();
}

/** 判断题答案归一：题库里「对/错」「正确/错误」「√/×」「T/F」「true/false」等多种写法并存，
 *  且 DB answer 不变，只在比对时把真假值统一到「对」/「错」；非真假值原样返回，避免误伤。 */
export function normalizeTrueFalseAnswer(s: string): string {
  const r = normalizeAnswer(s);
  if (['对', '正确', '√', '✓', '✔', 't', 'true'].includes(r)) return '对';
  if (['错', '错误', '×', '✕', '✗', '✘', 'x', 'f', 'false'].includes(r)) return '错';
  return r;
}

/**
 * 客观题答案比对。
 * 优先按 options 中的 isCorrect 标记判定（选择题）；
 * 若 options 解析失败或未命中，退化为归一化字符串相等比对。
 */
export function compareAnswer(studentAnswer: string, correctAnswer: string,
                              options: string | null, type?: string): boolean {
  const norm = type === 'true_false' ? normalizeTrueFalseAnswer : normalizeAnswer;
  const a = norm(studentAnswer);
  if (!a) return false;
  // 多选题（multi_choice）：答案是一组选项字母，顺序无关，"BD" 与 "DB" 等价。
  // 只对多选生效——单选/填空仍走严格相等，避免把 "ab" 这种填空答案误判成集合。
  if (type === 'multi_choice') {
    const set = (s: string) => [...new Set(s.split(''))].sort().join('');
    return set(a) === set(norm(correctAnswer));
  }
  if (options) {
    try {
      const opts = JSON.parse(options) as Array<{ label: string; isCorrect?: boolean }>;
      const picked = opts.find(o => norm(o.label) === a);
      // 仅当 options 显式标注 isCorrect 时用它判定；否则退化为与 correctAnswer 标签比对
      // （题库 choice 题常只存 answer="A" 而 options 无 isCorrect 标记）
      if (picked && typeof picked.isCorrect === 'boolean') return picked.isCorrect;
    } catch {
      /* fallthrough to string compare */
    }
  }
  return a === norm(correctAnswer);
}

/**
 * 多选题得分：1 = 全对；0.5 = 选对但不全（所有选中项都在正确集合里）；0 = 有错选/空答。
 * 卷面规则「全选对得 2 分、选对不全得 1 分、有错选不得分」按比例落到 0/0.5/1，
 * 不依赖每题满分（库里 full_score 大量为 NULL，按绝对分无法统一）。
 */
export function multiChoiceScore(studentAnswer: string, correctAnswer: string): number {
  const a = normalizeAnswer(studentAnswer);
  const b = normalizeAnswer(correctAnswer);
  if (!a) return 0;
  const picked = new Set(a.split(''));
  const right = new Set(b.split(''));
  for (const x of picked) if (!right.has(x)) return 0;   // 有错选
  return picked.size === right.size ? 1 : 0.5;           // 全对 / 选对不全
}

export interface JudgeInput {
  studentId: number;
  subjectId: number;
  cardId: number;
  lessonId: number;
  questionN: string;
  questionText: string;
  studentAnswer: string;
}

/** 道法简答题按标准答案采分点逐点核对的结果（只在该学科该题型判错时带出）。 */
export interface JudgePointFields {
  /** 学生答对的采分点 */
  hitPoints?: string[] | null;
  /** 学生缺少（未答到）的采分点 */
  missingPoints?: string[] | null;
  /** 学生答错的采分点 */
  wrongPoints?: string[] | null;
}

/**
 * 道法简答题逐点核对字段门控：只对 politics + short_answer 且判错时透传预测字段，
 * 其它学科/题型/判对一律返回空对象（不改变既有判题响应形状）。
 */
function politicsPointFields(
  subject: string,
  questionType: string | null | undefined,
  isCorrect: boolean,
  r: JudgePointFields,
): JudgePointFields {
  if (subject !== 'politics' || questionType !== 'short_answer' || isCorrect) return {};
  return {
    hitPoints: r.hitPoints ?? null,
    missingPoints: r.missingPoints ?? null,
    wrongPoints: r.wrongPoints ?? null,
  };
}

/** 提取判定结果里已带出的逐点字段（未带出的学科/题型不产生 key，避免污染响应形状）。 */
function pickPointFields(r: JudgePointFields): JudgePointFields {
  const out: JudgePointFields = {};
  if (r.hitPoints !== undefined) out.hitPoints = r.hitPoints;
  if (r.missingPoints !== undefined) out.missingPoints = r.missingPoints;
  if (r.wrongPoints !== undefined) out.wrongPoints = r.wrongPoints;
  return out;
}

export interface JudgeOutput extends JudgePointFields {
  questionId: number | null;
  /** null = 未判定（主观题 self_assess 待自评 / 客观题空答案不计对错） */
  isCorrect: boolean | null;
  method: 'exact' | 'ai' | 'self_assess' | 'unanswered';
  errorType: 'logic' | 'calculation' | 'format' | 'missing' | null;
  /** 模型判错时的出错原因（简答/证明等非客观题）；客观题 exact / 自评 / 未作答恒 null。 */
  analysis?: string | null;
  errorBookId: number | undefined;
  /**
   * 本次调用**实际入账**的积分（甲类逐目标发分，spec §7.2）。
   * 0 = 本次没有加分：答错 / `source='exam'` / 未清零（`cleared=0`）/ 无题库身份
   * （`questionId=null`）/ 幂等命中（`duplicate`，`PointsService.award` 会返回首次分值，
   * 但那是历史账、本次未入账）/ `daily_limit` / `no_rule` / `tier_inactive` / 发分失败。
   * 前端 `> 0` 弹 `+N 分` 轻反馈。
   */
  pointsAwarded: number;
  /**
   * 未发分原因（有值时可给差异化文案，无值静默）：
   * - `not_cleared`：答对但本无未清错题行（`cleared === 0`），没有可订正的错题，故不发分；
   * - `daily_limit` / `no_rule` / `tier_inactive`：透传 `PointsService.award` 的业务拒发原因。
   *
   * 注意 `duplicate` **不在枚举内**：幂等命中时本次没入账，`pointsAwarded=0` 且静默，
   * 不能给前端「+N 分」的假反馈。
   */
  awardReason?: 'daily_limit' | 'no_rule' | 'tier_inactive' | 'not_cleared';
  /** 主观题 self_assess 模式：前端据此渲染自评 UI。 */
  needsSelfAssessment?: boolean;
  /** 自评展示用（判题时一并带回，省一次往返）。 */
  referenceAnswer?: string | null;
  explanation?: string | null;
  /** 客观题空答案：该题暂无标准答案，不计对错（课堂练习守卫）。 */
  noStandardAnswer?: boolean;
  /** 客观题得分比例（0 / 0.5 / 1）：多选「选对不全」记 0.5；其余客观题 0 或 1。
   *  主观题/未判为空。考试汇总用（正确率 = 得分之和 / 客观题数）。 */
  score?: number | null;
}

export interface JudgeCoreQuestionInput {
  studentId: number;
  subjectId: number;
  questionId: number;        // 题中心：必传（训练题必来自题库）
  studentAnswer: string;
  source: string;            // 'targeted' | 'error_practice' | 'paper_practice' | 'exam' | 'remediation' | 'variation'
  sourceRefId?: number | null; // 考试传 session_id；practice 沿用现结构不经过此变体
  /** 会话级降级 key（服务端派生：sp:/exam:/redo:/variation:/remediation:）。 */
  judgeSessionKey?: string;
  /** 本次请求的云端判题同意（会话级，2026-12-14 起不再按学生存储）。
   *  本地离线时只有 consent='allowed' 才走云端，否则自评。 */
  judgeConsent?: JudgeConsent;
  /** 单题重做（历史记录重做 / 快速练习，2026-11-06）：清错误题照做，但不发 `error_fix`。
   *  客户端传入的布尔值，**不是安全边界**——置 true 只会压制调用者自己的订正分，
   *  没有越权面（题/错题归属仍全由 JWT + SQL 谓词守）。缺省/false 保持既有发分行为。 */
  suppressErrorFixPoints?: boolean;
  /** 默认错（2026-11-26 自评事务结算）：主观题路由 1c 先回 isCorrect=false，
   *  由调用方（训练轨，带 sessionUid）在事务里落作答行/错题本/掌握度。
   *  仅 targeted/error_practice 由调用方传 true；exam 永不传。
   *  **仅自评分支生效**：置 true 时本服务不写掌握度（finishJudge）、不记连错（trackAnswer），
   *  避免重复记账；模型成功判题时仍照常写掌握度/连错。 */
  defaultIncorrect?: boolean;
}

export interface JudgeDictationInput {
  expected: { author: string; dynasty: string; body: string };
  student: { author: string; dynasty: string; body: string };
}

export interface JudgeDictationOutput {
  isCorrect: boolean;
  method: 'exact';
  fields: { author: { match: boolean }; dynasty: { match: boolean }; body: { match: boolean } };
  bodyDiff: DictationDiffOp[];
}

/**
 * 判题核心：训练轨按会话模式分流（local/cloud/self_assess）+ 错题本写入/清零。
 * 从 PracticeService.judge 抽取，供 practice（card 中心）与训练模块（题中心）复用。
 * 不写 practice_results（card_id NOT NULL 的卡上下文持久化留在 PracticeService）。
 */
@Injectable()
export class JudgeCoreService {
  private readonly logger = new Logger(JudgeCoreService.name);

  constructor(
    private readonly questionsRepo: QuestionsRepository,
    private readonly mainErrorRepo: MainErrorBooksRepository,
    private readonly structuring: QuestionStructuringCapability,
    private readonly judgment: JudgmentCapability,
    private readonly explanationCache: ExplanationCacheService,
    private readonly selfAssessRepo: QuestionSelfAssessmentsRepository,
    private readonly pointsService: PointsService,
    private readonly masteryService: MasteryService,
    private readonly events?: EventsService, // 埋点 Phase 2：可选注入（旧测试不传即全 no-op；生产由 DI 提供）
    // 素材库文章读取（整篇材料题）：可选注入，未提供时退化为只用题内 material_text。
    @Optional() private readonly materialDoc?: MaterialDocService,
    // 训练/考试判题模式（本地/云端/自评）与会话级降级：可选注入，未提供时按自评。
    @Optional() private readonly judgeMode?: JudgeModeService,
    // 学生作答内嵌图片（手绘图 / 手写过程截图）的归属查询与读取；可选注入（旧测试/判题不触达图时省略）。
    @Optional() private readonly filesRepo?: UploadedFilesRepository,
  ) {}

  /**
   * 从学生作答 Markdown 中解析内嵌图片 → data URL，按出现顺序标 `作答图1..K`，
   * 并把原文中的图片引用替换成同名标签（无权/坏图/超限移除引用），避免模型同时看到 URL 引用与标签。
   * 只收属于当前学生、真实可读的图片；绝不阻断判题主链路。
   */
  private async resolveAnswerImages(
    studentId: number,
    studentAnswer: string,
  ): Promise<{ images: Array<{ label: string; dataUrl: string }>; text: string }> {
    if (!this.filesRepo) return { images: [], text: studentAnswer };
    const regex = /!\[[^\]]*\]\((\/uploads\/[^)\s]+)\)/g;
    const refs = [...studentAnswer.matchAll(regex)];
    if (refs.length === 0) return { images: [], text: studentAnswer };
    const images: Array<{ label: string; dataUrl: string }> = [];
    let out = '';
    let lastIndex = 0;
    for (const m of refs) {
      const start = m.index ?? 0;
      const full = m[0];
      out += studentAnswer.slice(lastIndex, start);
      lastIndex = start + full.length;
      const url = m[1];
      if (images.length >= 6) continue;
      let row: Awaited<ReturnType<UploadedFilesRepository['findByUrlAndOwner']>>;
      try {
        row = await this.filesRepo.findByUrlAndOwner(url, studentId);
      } catch (err) {
        this.logger.warn(`resolve answer image ownership failed (student=${studentId}): ${err}`);
        continue;
      }
      if (!row) continue;
      const dataUrl = await readUploadedImageDataUrl(row);
      if (!dataUrl) {
        this.logger.warn(`resolve answer image skipped (student=${studentId}, url=${url})`);
        continue;
      }
      const label = `作答图${images.length + 1}`;
      images.push({ label, dataUrl });
      out += `【${label}】`;
    }
    out += studentAnswer.slice(lastIndex);
    return { images, text: out };
  }

  /**
   * 交给模型的材料：整篇素材（material_url 指向的文件）+ 题内材料拼在一起。
   * `material_url` 自 2026-11-20 起承担整篇文章，`material_text` 只留题内片段；
   * 二者都有时按「先整篇、后题内」拼接，缺失任一段都不影响另一段。
   * 读文件失败返回 null（MaterialDocService 内部已 warn），绝不阻断判题。
   */
  private async resolveMaterial(q: Pick<QuestionRow, 'material_url' | 'material_text'> | null): Promise<string | null> {
    const docText = await this.materialDoc?.getText(q?.material_url ?? null);
    return [docText, q?.material_text].filter(Boolean).join('\n\n') || null;
  }

  /** 自评结果（模型不可用或模式为自评时统一出口）。 */
  private selfAssessOut(q: QuestionRow | null, questionId: number | null, defaultIncorrect?: boolean): JudgeOutput {
    return {
      questionId: questionId ?? q?.id ?? null,
      isCorrect: defaultIncorrect ? false : null,
      method: 'self_assess',
      errorType: null,
      analysis: null,
      errorBookId: undefined,
      needsSelfAssessment: true,
      referenceAnswer: q?.answer ?? null,
      explanation: q?.explanation ?? null,
      pointsAwarded: 0,
    };
  }

  /**
   * 自评出口：发 `self_assess_answered` 并收尾。
   * `defaultIncorrect=true` 时不 trackAnswer / 不 finishJudge（结算事务负责记账）；
   * 否则走掌握度回写。两处自评调用点共用，避免语义漂移。
   */
  private selfAssessAndFinish(
    q: QuestionRow,
    input: JudgeCoreQuestionInput,
    moduleName: string | null,
    defaultIncorrect?: boolean,
  ): JudgeOutput {
    const out = this.selfAssessOut(q, q.id, defaultIncorrect);
    this.events?.track({
      event: 'self_assess_answered', source: 'server', studentId: input.studentId,
      module: moduleName, refType: 'question', refId: input.questionId,
      props: { assessment: null },
    });
    if (defaultIncorrect) {
      // 不 trackAnswer（避免把未自评的默认错计进连错）、不 finishJudge
      // （掌握度交给 settlement 事务按每题 KP 记一次，避免重复写）。
      return out;
    }
    return this.finishJudge(input.studentId, out);
  }

  /**
   * 模型判题 + 会话级兜底。返回 null 表示应走自评。
   * 本地失败 -> 云端（若已同意且配置）-> 仍失败则标记 self_assess。
   */
  private async judgeModel(
    q: QuestionRow,
    input: JudgeCoreQuestionInput,
    mode: JudgeMode,
  ): Promise<
    ({ isCorrect: boolean; errorType: JudgeOutput['errorType']; analysis: string | null } & JudgePointFields) | null
  > {
    if (!this.judgeMode || mode === 'self_assess') return null;
    const media = await resolveQuestionImages([
      { text: q.content, prefix: '题图' },
      { text: q.answer, prefix: '答案图' },
      { text: q.explanation, prefix: '解析图' },
      { text: q.approach, prefix: '思路图' },
    ]);
    const [questionContent, standardAnswer, reference, approach] = media.texts;
    const answerMedia = await this.resolveAnswerImages(input.studentId, input.studentAnswer);
    const request = {
      questionContent: questionContent ?? q.content,
      standardAnswer: standardAnswer ?? (q.answer ?? ''),
      reference: reference ?? (q.explanation ?? ''),
      approach: approach || null,
      studentAnswer: answerMedia.text,
      subject: subjectCodeOf(q.subject_id),
      material: await this.resolveMaterial(q),
      questionType: judgmentQuestionTypeFor(q.type),
      images: [
        ...media.images,
        ...answerMedia.images,
      ],
    };
    const call = (prefer: 'local' | 'cloud') =>
      this.judgment.judge(request, { prefer, allowFallback: false });
    const normalize = (r: JudgePointFields & { isCorrect: boolean; errorType?: string | null; analysis?: string | null }) => ({
      isCorrect: r.isCorrect,
      errorType: (r.errorType ?? null) as JudgeOutput['errorType'],
      // 只有判错才把出错原因带给学生（判对不展示 analysis；模型偶尔仍回 analysis 也忽略）
      analysis: r.isCorrect ? null : (r.analysis?.trim() || null),
      // 道法简答题逐点核对：仅 politics+short_answer 且判错时透传，其它学科/题型无字段
      ...politicsPointFields(request.subject, request.questionType, r.isCorrect, r),
    });

    try {
      if (mode === 'local') {
        try {
          const r = await call('local');
          return normalize(r);
        } catch (localErr) {
          this.logger.warn(`judgment local failed (q=${q.id}): ${localErr}`);
          this.judgeMode.invalidateLocal(Number(q.subject_id));
          if (await this.judgeMode.cloudAllowed(Number(q.subject_id), input.judgeConsent)) {
            try {
              const r = await call('cloud');
              this.judgeMode.markDegraded(input.judgeSessionKey, 'cloud');
              return normalize(r);
            } catch (cloudErr) {
              this.logger.warn(`judgment cloud failed (q=${q.id}): ${cloudErr}`);
            }
          }
          this.judgeMode.markDegraded(input.judgeSessionKey, 'self_assess');
          return null;
        }
      }
      const r = await call('cloud');
      return normalize(r);
    } catch (err) {
      // 非本地分支的兜底：可能是云端判题失败，也可能是 cloudAllowed 等辅助调用抛错。
      this.logger.warn(`judgment failed (mode=${mode}, q=${q.id}): ${err}`);
      this.judgeMode.markDegraded(input.judgeSessionKey, 'self_assess');
      return null;
    }
  }

  // ---- 埋点 Phase 2（行为事件流）--------------------------------------------
  // 全部走 EventsService.track（fire-and-forget，吞异常），绝不影响判题主链路。

  /** source → 埋点 module 映射（brief §3②）；judgeForPractice 固定 mainline 不经此表。 */
  private static readonly SOURCE_MODULE: Record<string, string> = {
    targeted: 'training_targeted',
    error_practice: 'training_error_practice',
    paper_practice: 'training_targeted',
    remediation: 'training_error_practice',
    variation: 'training_error_practice',
    exam: 'exam',
  };

  private static moduleFor(source: string | undefined): string | null {
    return JudgeCoreService.SOURCE_MODULE[source ?? ''] ?? null;
  }

  /** 连错计数：进程内存 Map（重启清零可接受，埋点尽力而为）。 */
  private failStreak = new Map<string, number>();

  /**
   * answer_submitted 打点 + 连错计数挂接。
   * verdict 由 isCorrect/method 派生（JudgeOutput 无独立 verdict 字段）：
   * non-correct/incorrect（unanswered/undetermined）不进连错逻辑。
   * streakKey：input 有 cardId 用 `c<cardId>`，否则 `q<questionId>`，`:studentId` 收尾——
   * card 中心同一题在多卡出现时按卡隔离，题中心按题隔离。
   */
  private trackAnswer(studentId: number, moduleName: string | null, out: JudgeOutput, questionId: number | null, streakKey: string | null): void {
    // verdict 派生（母 spec §枚举 correct|incorrect|off_target|unanswered|undetermined；
    // off_target 本服务派生不出）：
    //   isCorrect=true -> correct；=false -> incorrect；
    //   空答案（method='unanswered'）-> unanswered（业务上算一次提交）；
    //   其余 isCorrect=null（理论不可达，兜底）-> undetermined。
    // unanswered 不进连错逻辑（非 incorrect 也不非 correct 分支）。
    const verdict = out.isCorrect === true ? 'correct' : out.isCorrect === false ? 'incorrect' : out.method === 'unanswered' ? 'unanswered' : 'undetermined';
    this.events?.track({
      event: 'answer_submitted', source: 'server', studentId,
      module: moduleName, refType: 'question', refId: questionId,
      props: { verdict, isCorrect: out.isCorrect ?? null, method: out.method ?? null },
    });
    if (!this.events || !streakKey) return;
    if (verdict === 'incorrect') {
      this.trackStreak(studentId, streakKey, moduleName, questionId);
    } else if (verdict === 'correct') {
      this.failStreak.delete(streakKey); // 答对重置连错
    }
  }

  private trackStreak(studentId: number, key: string, moduleName: string | null, questionId: number | null): void {
    if (!this.events) return;
    const next = (this.failStreak.get(key) ?? 0) + 1;
    if (next >= 3) {
      this.failStreak.set(key, 0); // 触发即清零：再错 3 次可再触发
      this.events.track({
        event: 'consecutive_failures', source: 'server', studentId,
        module: moduleName, refType: 'question', refId: questionId, props: { count: next },
      });
    } else {
      this.failStreak.set(key, next);
    }
  }

  /**
   * 题中心判题的**统一出口收尾**：把本次对错交给掌握度回写（spec §4.8）。
   *
   * 为什么放在出口、而不是「算出 isCorrect 之后」：
   *   空答案（路由 0）与主观题 self_assess 两条路径都是**早退**且 isCorrect=null，
   *   规则②「isCorrect 为 null 不写」统一由 `MasteryService` 内部守——
   *   调用点**不做**这个判断，否则同一条规则会有两份实现、早晚漂移。
   *
   * 为什么 `void` 而不是 `await`：判题是主链路，掌握度是派生数据，
   * 一次取 KP + N 次 UPSERT 的往返不该拖长学生等待（失败只 warn，见 MasteryService 规则④）。
   */
  private finishJudge(studentId: number, out: JudgeOutput): JudgeOutput {
    void this.masteryService.recordFromJudge({
      studentId,
      questionId: out.questionId,
      isCorrect: out.isCorrect,
    });
    return out;
  }

  /** 题中心判题（训练模块专用入口）。q 恒非空，无「未命中 AI+结构化」分支。 */
  async judgeQuestion(input: JudgeCoreQuestionInput): Promise<JudgeOutput> {
    const q = await this.questionsRepo.findById(input.questionId);
    if (!q) {
      // 题目不存在（999）：早退不打点——只有真提交到判题的作答才算 submitted。
      throw new HttpException({ code: 4004, message: '题目不存在' }, 400);
    }
    // 2026-11-14：做题入口的 freeform 题解禁进入错题练习/专项（原拦截已移除）。
    // 空答案守卫在下方，仍会挡住无标准答案的题。
    const moduleName = JudgeCoreService.moduleFor(input.source);
    const streakKey = `q${input.questionId}:${input.studentId}`;

    let isCorrect: boolean | null;
    let method: JudgeOutput['method'];
    let errorType: 'logic' | 'calculation' | 'format' | 'missing' | null = null;
    let analysis: string | null = null;
    /** 道法简答题逐点核对字段（仅该学科该题型模型判错时有值）。 */
    let pointFields: JudgePointFields = {};
    // 甲类逐目标发分（error_fix）：默认 0，仅清零确实命中未清行且非考试来源时改变。
    let pointsAwarded = 0;
    let awardReason: JudgeOutput['awardReason'];

    // 路由 0（判题体系重构）：空答案守卫（与 judgeForPractice 路由 0 条件一字不差）——
    // 训练抽题虽已过滤空答案（Task 4），但 error_practice 从错题本重抽不过滤：
    // 空答案题落到 AI 判定会产生无依据判错 + 错题 level 提升；主观题空答案则无
    // 参考答案可自评。不计对错、不入错题本、不触发解析生成。
    if (!q.answer || !q.answer.trim()) {
      const out: JudgeOutput = { questionId: q.id, isCorrect: null, method: 'unanswered', errorType: null, errorBookId: undefined, noStandardAnswer: true, pointsAwarded: 0 };
      this.trackAnswer(input.studentId, moduleName, out, q.id, streakKey);
      return this.finishJudge(input.studentId, out);
    }

    let score: number | undefined;
    if (EXACT_ONLY_TYPES.has(q.type)) {
      // 路由 1：choice/multi_choice/true_false -> exact 比对（标签形式固定，可靠）
      isCorrect = compareAnswer(input.studentAnswer, q.answer, q.options, q.type);
      score = q.type === 'multi_choice'
        ? multiChoiceScore(input.studentAnswer, q.answer)
        : (isCorrect ? 1 : 0);
      method = 'exact';
    } else if ((q.type === 'fill_blank' || q.type === 'calculation')
               && compareAnswer(input.studentAnswer, q.answer, q.options)) {
      // 路由 1b：fill_blank/calculation 归一化相等 -> exact 判对（省模型调用）。
      // 语文 fill_blank 也先做归一化短路（2026-12-13）；不等再按会话模式处理。
      isCorrect = true;
      method = 'exact';
    } else {
      // 只有非精确分支才解析模式：客观题/全等填空题不做本地探测。
      // resolve 失败按自评兜底（fail-safe），不打断判题。
      let mode: JudgeMode = 'self_assess';
      if (this.judgeMode) {
        try {
          mode = (await this.judgeMode.resolve(
            Number(q.subject_id), input.judgeSessionKey ?? null, input.judgeConsent,
          )).mode;
        } catch (err) {
          this.logger.warn(`judge mode resolve failed (q=${q.id}): ${err}`);
        }
      }
      if (mode === 'self_assess') {
        return this.selfAssessAndFinish(q, input, moduleName, input.defaultIncorrect);
      }
      // 模型判题（local/cloud）+ 会话级降级；返回 null 表示降级到自评。
      const judged = await this.judgeModel(q, input, mode);
      if (!judged) {
        return this.selfAssessAndFinish(q, input, moduleName, input.defaultIncorrect);
      }
      isCorrect = judged.isCorrect;
      errorType = judged.errorType;
      analysis = judged.analysis;
      pointFields = pickPointFields(judged);
      method = 'ai';
    }

    let errorBookId: number | undefined;

    // 补偿套题（2026-09-21，spec §6/§8）：套题自清零——不入错题本、不清零原错题、不发 error_fix
    //（原错题已按 §7.4 入本，套题内做错不重复记账）。掌握度回写保留（finishJudge，派生数据与判题来源无关）。
    if (input.source === 'remediation') {
      const out: JudgeOutput = { questionId: q.id, isCorrect, method, errorType, analysis, ...pointFields, errorBookId: undefined, pointsAwarded: 0, score, referenceAnswer: q.answer };
      this.trackAnswer(input.studentId, moduleName, out, q.id, streakKey);
      return this.finishJudge(input.studentId, out);
    }

    // 错题升级变式（PRD §7.10，2026-10-11）：纯加练完全隔离——不入错题本、不清零原错题、
    // 不发 error_fix（用户裁决，与补偿套题同口径）。掌握度回写保留（finishJudge）。
    if (input.source === 'variation') {
      const out: JudgeOutput = { questionId: q.id, isCorrect, method, errorType, analysis, ...pointFields, errorBookId: undefined, pointsAwarded: 0, score, referenceAnswer: q.answer };
      this.trackAnswer(input.studentId, moduleName, out, q.id, streakKey);
      return this.finishJudge(input.studentId, out);
    }

    if (!isCorrect) {
      // 答错 -> 入主线错题本（find-or-create，避免重复答错堆积）
      errorBookId = await this.writeErrorBookOrReuse({
        studentId: input.studentId,
        subjectId: input.subjectId,
        questionId: input.questionId,
        source: input.source,
        sourceRefId: input.sourceRefId,
      });
    } else {
      // 答对 -> 清零该题所有未清错题记录（不限 source；best-effort，失败不阻断）
      try {
        const cleared = await this.mainErrorRepo.clearUnclearedByStudentQuestionId(input.studentId, input.questionId);
        // source='exam' 排除：交卷补判在途题不得额外发订正分（考试分只由 math_paper 一次性给）。
        // suppressErrorFixPoints（单题重做）同款排除：清零照做、error_book_cleared 照发，只是不发分。
        // 「清掉几条 -> 发不发分」的判决统一在 awardErrorFixOnClear（与 card 路径同一实现）。
        if (input.source !== 'exam' && !input.suppressErrorFixPoints) {
          const award = await this.awardErrorFixOnClear(input.studentId, input.questionId, cleared);
          pointsAwarded = award.pointsAwarded;
          awardReason = award.awardReason;
        } else {
          this.trackCleared(input.studentId, input.questionId, cleared);
        }
      } catch (err) {
        this.logger.error(`clearUnclearedByStudentQuestionId failed (student=${input.studentId}, question=${input.questionId}): ${err}`);
      }
    }

    // referenceAnswer 对所有题型都下发（2026-12-01）：结果页要给客观错题直接显示
    // 「正确答案：C」。原先只有 self_assess 分支带它，客观题结果页只剩对错，
    // 而库里 88% 的客观题没有解析可展开 —— 学生永远看不到正确答案。
    const out: JudgeOutput = { questionId: q.id, isCorrect, method, errorType, analysis, ...pointFields, errorBookId, pointsAwarded, awardReason, score, referenceAnswer: q.answer };
    this.trackAnswer(input.studentId, moduleName, out, q.id, streakKey);
    return this.finishJudge(input.studentId, out);
  }

  /**
   * 语文古诗文默写判题：**纯程序化**，不调用任何 LLM，**不写任何学生状态**。
   *
   * 对错完全由「归一化后逐字段全等」决定（三项全对才算对）；正文错处由 LCS 差异定位。
   * 错因文案由调用方（TrainingService）在判题之后单独调 DictationFeedbackCapability，
   * 失败不影响本方法返回值。
   *
   * 2026-09-15 独立化：**不再查 questions、不再写/清错题本**。篇目身份与存在性由调用方
   * （TrainingService，走 ChinesePassagesRepository）负责——本方法现在只做纯函数判题。
   * 错题本的三项机制（重做—清零 / 级别递进 / 错题练习数据源）对篇目级作答都没有落点，
   * 见 docs/superpowers/specs/2026-09-15-chinese-interpretation-special-design.md §2。
   *
   * 不调用 ExplanationCacheService.ensureExplanation：文言文默写按句/字比对，
   * 解析由题库/其他链路负责（不再有「长答案直写」规则）。
   */
  async judgeDictation(input: JudgeDictationInput): Promise<JudgeDictationOutput> {
    // bodyDiff 已回投原文标点，学生看到的是带标点的整句，判对错口径不受影响。
    const { isCorrect, fields, bodyDiff } = evaluateDictation(input.expected, input.student);
    return { isCorrect, method: 'exact', fields, bodyDiff };
  }

  /** card 中心判题（PracticeService.judge 委托，行为保持）。q 可为 null -> AI + 结构化入库路径。 */
  async judgeForPractice(input: JudgeInput, q: QuestionRow | null): Promise<JudgeOutput> {
    let isCorrect: boolean | null;
    let method: JudgeOutput['method'];
    let errorType: 'logic' | 'calculation' | 'format' | 'missing' | null = null;
    let analysis: string | null = null;
    /** 道法简答题逐点核对字段（仅该学科该题型模型判错时有值）。 */
    let pointFields: JudgePointFields = {};
    // 甲类逐目标发分（error_fix）：card 路径同样参与（spec §6.5 明确「无论入口是错题专项
    // 还是主线清零阶段都走这一个函数」，主线清零 UI 正是这条 judgePractice 路径）。
    let pointsAwarded = 0;
    let awardReason: JudgeOutput['awardReason'];
    // 埋点：card 中心固定 mainline；连错按卡隔离（input.cardId 必有）
    const streakKey = `c${input.cardId}:${input.studentId}`;

    // 路由 0（判题体系重构）：空答案守卫（全题型，条件与 judgeQuestion 路由 0 一字不差）——
    // 客观题空答案会被判错污染错题本；主观题（short_answer/proof）空答案进路由 1c 只会
    // 返回空参考答案，学生无从自评。故统一不计对错、不入错题本、不触发解析生成。
    // practice_results 由 PracticeService 以 method='unanswered' 落行（保证课程完成
    // 门禁的作答覆盖计数不缺行）。
    if (q && (!q.answer || !q.answer.trim())) {
      const out: JudgeOutput = { questionId: q.id, isCorrect: null, method: 'unanswered', errorType: null, analysis: null, errorBookId: undefined, noStandardAnswer: true, pointsAwarded: 0 };
      this.trackAnswer(input.studentId, 'mainline', out, q.id, streakKey);
      return out;
    }

    if (q && EXACT_ONLY_TYPES.has(q.type)) {
      // 路由 1：choice/true_false 命中 -> exact 比对（标签形式固定，可靠）
      isCorrect = compareAnswer(input.studentAnswer, q.answer, q.options, q.type);
      method = 'exact';
    } else if (q && (q.type === 'fill_blank' || q.type === 'calculation') && compareAnswer(input.studentAnswer, q.answer, q.options)) {
      // 路由 1b：fill_blank/calculation 命中且归一化相等 -> exact 判对（省 AI）。
      // 不等则落到路由 2 走 AI，避免 2/3 vs \frac{2}{3} 等形式差异被误判错。
      isCorrect = true;
      method = 'exact';
    } else if (q && SUBJECTIVE_TYPES.has(q.type) && subjectiveJudgeMode() === 'self_assess') {
      // 路由 1c（判题体系重构 2026-09-09）：主观题 self_assess 模式 -> 不判对错。
      // 参考答案/解析随判题返回（前端当场展开自评）；错题本与清零由自评端点处理。
      // 埋点：同 judgeQuestion 路由 1c——只发 self_assess_answered，不发 answer_submitted。
      this.events?.track({
        event: 'self_assess_answered', source: 'server', studentId: input.studentId,
        module: 'mainline', refType: 'question', refId: q.id,
        props: { assessment: null },
      });
      return {
        questionId: q.id,
        isCorrect: null,
        method: 'self_assess',
        errorType: null,
        analysis: null,
        errorBookId: undefined,
        needsSelfAssessment: true,
        referenceAnswer: q.answer,
        explanation: q.explanation,
        pointsAwarded: 0,
      };
    } else {
      // 路由 2：fill_blank 不等 / short_answer / proof / 未命中 -> AI 判定
      const questionType = judgmentQuestionTypeFor(q?.type);
      // q 可能不存在（孤儿题）——回落 math 档，与无学科信息时的历史口径一致。
      const subject = q?.subject_id != null ? subjectCodeOf(q.subject_id) : 'math';
      // spec §11: AI 判定失败 -> 503，不进错题本，前端可区分处理。
      // 参考 ai.service.ts mapLLMError 的错误风格（code 5001, HTTP 503）。
      try {
        const media = q
          ? await resolveQuestionImages([
            { text: q.content, prefix: '题图' },
            { text: q.answer, prefix: '答案图' },
            { text: q.explanation, prefix: '解析图' },
            { text: q.approach, prefix: '思路图' },
          ])
          : { images: [], texts: [], skipped: 0 };
        const answerMedia = await this.resolveAnswerImages(input.studentId, input.studentAnswer);
        const result = await this.judgment.judge({
          questionContent: q ? (media.texts[0] ?? input.questionText) : input.questionText,
          standardAnswer: q?.answer != null ? (media.texts[1] ?? q.answer) : '',
          reference: q?.explanation != null ? (media.texts[2] ?? q.explanation) : '',
          approach: q?.approach ? (media.texts[3] || null) : null,
          studentAnswer: answerMedia.text,
          subject,
          // 2026-11-02：阅读理解/题内材料随题交给模型
          // 2026-11-20：整篇文章改由 material_url 指向的素材文件提供（读不到就只有题内材料）。
          material: await this.resolveMaterial(q),
          questionType,
          images: [
            ...media.images,
            ...answerMedia.images,
          ],
        });
        isCorrect = result.isCorrect;
        errorType = result.errorType ?? null;
        analysis = result.isCorrect ? null : (result.analysis?.trim() || null);
        // 道法简答题逐点核对：仅 politics+short_answer 且判错时带出
        pointFields = politicsPointFields(subject, questionType, result.isCorrect, result);
      } catch (err) {
        this.logger.error(`judgment.judge failed: ${err}`);
        throw new HttpException(
          { code: 5001, message: '判定失败，请重试' },
          503,
        );
      }
      method = 'ai';
    }

    let questionId: number | null = q?.id ?? null;
    let errorBookId: number | undefined;

    // 路由 3：答错 -> 入主线错题本（find-or-create，避免重复答错堆积；未入库的题先结构化 + 插题）
    if (!isCorrect) {
      // 判错 -> 触发解析缓存生成（fire-and-forget；ExplanationCacheService 已有解析跳过，无解析调模型生成）
      if (q) {
        this.explanationCache.ensureExplanation(q);
      }
      let questionCreated = false;
      if (!q) {
        // Important #1: structure/findOrCreate 失败不得阻断错题入库 --
        // catch 里记日志、questionId=null，继续往下执行 mainErrorRepo.create
        //（与 quality=poor 路径一致：wrong_answer_text 存题面）。
        try {
          const structured = await this.structuring.structure({
            rawInput: input.questionText,
            inputType: 'text',
            studentId: String(input.studentId),
            subjectHint: 'math',
          });
          if (structured.quality !== 'poor' && structured.content.trim().length > 0) {
            const created = await this.questionsRepo.findOrCreate({
              subject_id: input.subjectId,
              type: structured.type,
              difficulty: structured.difficulty,
              content: structured.content,
              options: structured.options ? JSON.stringify(structured.options) : null,
              answer: structured.answer,
              explanation: structured.explanation,
              source: 'practice',
              content_hash: computeContentHash(structured.content),
            });
            questionId = created.id;
            // 仅真正新建（created.created）时触发解析缓存生成：命中既有题时其解析由
            // 判错后对 DB 行 q 的 ensureExplanation 处理，避免重复入队。
            if (created.created) {
              this.explanationCache.ensureExplanation({ id: created.id, explanation: structured.explanation });
            }
            questionCreated = created.created;
          } else {
            questionId = null;
          }
        } catch (err) {
          this.logger.error(`structure/findOrCreate failed, falling back to questionId=null: ${err}`);
          questionId = null;
        }
      }
      // find-or-create：命中既有未清错题则复用（不重复 create）；否则新建（孤儿题回滚补偿仅新建分支）
      const existing = await this.mainErrorRepo.findUnclearedByStudentQuestion(
        input.studentId,
        questionId,
        input.cardId,
        input.questionText,
      );
      if (existing) {
        errorBookId = existing.id;
      } else {
        // Important #2: 孤儿题补偿 -- mainErrorRepo.create 失败时若刚创建了题，
        // 删除孤儿题再抛（镜像 ErrorBookService.insertQuestionAndAux）。
        try {
          errorBookId = await this.mainErrorRepo.create({
            student_id: input.studentId,
            subject_id: input.subjectId,
            question_id: questionId,
            source: 'practice',
            source_ref_id: input.cardId,
            question_n: input.questionN,
            lesson_id: input.lessonId,
            wrong_answer_text: questionId === null ? input.questionText : null,
          });
          // 埋点：仅新建分支计 error_book_added（同 writeErrorBookOrReuse 口径）
          this.events?.track({
            event: 'error_book_added', source: 'server', studentId: input.studentId,
            subjectId: input.subjectId, refType: 'question', refId: questionId,
          });
        } catch (err) {
          if (questionCreated && questionId !== null) {
            await this.questionsRepo.deleteById(questionId).catch(() => {});
          }
          throw err;
        }
      }
    } else {
      // 答对 -> 清零该题未清错题记录（展示掌握，影响跨课门禁计数；best-effort，失败不阻断）
      try {
        const cleared = await this.mainErrorRepo.clearUnclearedByStudentQuestion(
          input.studentId,
          questionId,
          input.cardId,
          input.questionText,
        );
        // 确实清掉一条未清错题 -> 发 error_fix（与题中心 judgeQuestion 同一判决函数）。
        // questionId=null（题库未命中、仅存题面）时 helper 刻意不发分，因为没有稳定幂等身份。
        const award = await this.awardErrorFixOnClear(input.studentId, questionId, cleared);
        pointsAwarded = award.pointsAwarded;
        awardReason = award.awardReason;
      } catch (err) {
        this.logger.error(`clearUnclearedByStudentQuestion failed (student=${input.studentId}, card=${input.cardId}, qn=${input.questionN}): ${err}`);
      }
    }

    const out: JudgeOutput = { questionId, isCorrect, method, errorType, analysis, ...pointFields, errorBookId, pointsAwarded, awardReason };
    this.trackAnswer(input.studentId, 'mainline', out, questionId, streakKey);
    return out;
  }

  /**
   * 清零之后按需发 `error_fix` 分（错题订正）——**所有清零入口的唯一发分判决**。
   * card 中心（`judgeForPractice` / `PracticeService.selfAssess`）与题中心（`judgeQuestion` /
   * `recordSelfAssessment`）都调它，避免各自复制「gate + 幂等键」逻辑（spec §6.5/§7.2）。
   *
   * `cleared` = 本次清零 SQL 的 `affectedRows`。两个条件，缺一不发：
   *   1. `cleared > 0`：「确实清掉了一条未清零的错题」。首次就答对（本无错题行）、
   *      已清零后再做对都是 `0`，不发分，并回 `not_cleared` 供前端差异化文案。
   *   2. `questionId != null`：只有题库题才有稳定身份拼幂等键。**仅存题面**的错题
   *      （`question_id` 为 null）**刻意不发分**——题面可被一次无关编辑改掉，用题面
   *      派生 key 等于给同一道错题发第二次分。见 spec §4.4/§6.5。
   *
   * 幂等键 `err:<studentId>:<questionId>:<todayKey>`：同日同题重判不重复发分，跨天可再次订正。
   * 日期只取 `PointsService.todayKey()`，不在此重写日期格式化（单一真源）。
   *
   * 返回值只报**本次真正入账**的分：`PointsService.award` 在幂等命中（`duplicate`）时
   * 会返回首次分值，那是历史账、本次未入账 —— 一律归 0，避免前端弹假 `+N 分`（Finding C1）。
   *
   * 刻意吞异常：积分是激励层，发分失败绝不能挡住判题（镜像 exams 的 awardPaperPoints）。
   */
  /**
   * error_book_cleared 打点（确实清掉 ≥1 条未清错题才发，clearedCount = affectedRows；
   * questionId 为 null 的「仅存题面」清零也发生了清零，照发、refId 记 null）。
   * 独立成助手：exam 来源跳过 awardErrorFixOnClear（不发分）但清零 SQL 照跑，
   * 事件必须照发——judgeQuestion / recordSelfAssessment 的 exam 分支也调它。
   */
  private trackCleared(studentId: number, questionId: number | null, cleared: number): void {
    if (cleared <= 0) return;
    this.events?.track({
      event: 'error_book_cleared', source: 'server', studentId,
      refType: 'question', refId: questionId,
      props: { clearedCount: cleared },
    });
  }

  async awardErrorFixOnClear(
    studentId: number,
    questionId: number | null,
    cleared: number,
  ): Promise<{ pointsAwarded: number; awardReason?: JudgeOutput['awardReason'] }> {
    if (cleared === 0) {
      // 无可订正目标（spec §7.2 枚举的 not_cleared）。
      return { pointsAwarded: 0, awardReason: 'not_cleared' };
    }
    this.trackCleared(studentId, questionId, cleared);
    if (questionId == null) {
      // 仅存题面的错题没有稳定幂等身份：不发分（宁可少发，也不发可被编辑绕过的第二次分）。
      this.logger.debug(
        `error_fix skipped: cleared=${cleared} but questionId is null (student=${studentId})`,
      );
      return { pointsAwarded: 0 };
    }

    const award = await this.awardErrorFix(studentId, questionId);
    // award 失败（null）时保持 0/undefined —— 积分失败绝不改变判题结果。
    if (!award) return { pointsAwarded: 0 };

    const result: { pointsAwarded: number; awardReason?: JudgeOutput['awardReason'] } = {
      // 只有干净成功（无 reason）才报 award.pointsAwarded。`duplicate` 会带首次分值回来，
      // 直接透传就是假分（Finding C1）；其它 reason 本就 pointsAwarded=0。
      pointsAwarded: award.reason ? 0 : award.pointsAwarded,
    };
    if (award.reason === 'daily_limit' || award.reason === 'no_rule' || award.reason === 'tier_inactive') {
      result.awardReason = award.reason;
    }
    return result;
  }

  /**
   * 错题订正发分（`error_fix`）的底层写账调用。业务判决见 `awardErrorFixOnClear`。
   *
   * 刻意吞异常：积分是激励层，发分失败绝不能挡住判题（镜像 exams 的 awardPaperPoints）。
   * 返回 `AwardResult`（含 `pointsAwarded` / `reason`）；发分失败返回 `null`
   * （调用方保持 pointsAwarded=0、awardReason 不设，判题照常返回）。
   */
  private async awardErrorFix(studentId: number, questionId: number): Promise<AwardResult | null> {
    try {
      return await this.pointsService.award({
        studentId,
        taskCode: 'error_fix',
        dedupeKey: `err:${studentId}:${questionId}:${this.pointsService.todayKey()}`,
        refType: 'question',
        refId: questionId,
      });
    } catch (err) {
      this.logger.warn(`awardErrorFix failed (student=${studentId}, question=${questionId}): ${err}`);
      return null;
    }
  }

  /** 错题本 find-or-create（题中心：命中未清行复用，否则新建）。judgeQuestion 答错与自评 incorrect 共用。 */
  private async writeErrorBookOrReuse(input: {
    studentId: number; subjectId: number; questionId: number;
    source: string; sourceRefId?: number | null;
  }): Promise<number> {
    const existing = await this.mainErrorRepo.findUnclearedByStudentQuestionId(input.studentId, input.questionId);
    if (existing) return existing.id;
    const created = await this.mainErrorRepo.create({
      student_id: input.studentId,
      subject_id: input.subjectId,
      question_id: input.questionId,
      source: input.source,
      source_ref_id: input.sourceRefId ?? null,
      question_n: null,
      lesson_id: null,
      wrong_answer_text: null,
    });
    // 埋点：仅 find-or-create 的**新建**分支计 error_book_added（复用既有未清行不算新增）
    this.events?.track({
      event: 'error_book_added', source: 'server', studentId: input.studentId,
      subjectId: input.subjectId, refType: 'question', refId: input.questionId,
    });
    return created;
  }

  /**
   * 主观题自评落库（self_assess 模式，训练/考试/课堂练习自评端点共用）：
   * 自评留痕（question_self_assessments）+ **掌握度回写**（2026-11-07 起）+
   * 错题本写入/清零——镜像判题的答错/答对路径，
   * 「错题清零」门禁因此零改动（主观题错题与客观题错题在 main_error_books 形态一致）。
   *
   * 自评对且**确实清掉未清错题**时按 `error_fix` 发分（走 `awardErrorFixOnClear` 同一判决）；
   * `source='exam'` 排除（考试分只由 math_paper 一次性给）。
   */
  async recordSelfAssessment(input: {
    studentId: number;
    subjectId: number;
    questionId: number;
    assessment: 'correct' | 'incorrect';
    source: string;
    sourceRefId?: number | null;
    /** 单题重做（2026-11-06）：自评对仍清零错题，但不发 `error_fix`。
     *  客户端传入的布尔值，**不是安全边界**——只压制调用者自己的订正分。缺省/false 行为不变。 */
    suppressErrorFixPoints?: boolean;
  }): Promise<{ errorBookId: number | undefined }> {
    await this.selfAssessRepo.create({
      studentId: input.studentId,
      questionId: input.questionId,
      assessment: input.assessment,
      source: input.source,
    });
    // 掌握度回写（2026-11-07 用户裁决：自评题也计入）。fire-and-forget，与 finishJudge 同口径：
    // 自评是主链路、掌握度是派生数据，写失败只 warn，绝不让自评接口失败。
    void this.masteryService.recordFromSelfAssessment({
      studentId: input.studentId,
      questionId: input.questionId,
      assessment: input.assessment,
    });
    if (input.assessment === 'incorrect') {
      const errorBookId = await this.writeErrorBookOrReuse({
        studentId: input.studentId,
        subjectId: input.subjectId,
        questionId: input.questionId,
        source: input.source,
        sourceRefId: input.sourceRefId,
      });
      return { errorBookId };
    }
    // 自评对 -> 清零（best-effort，失败不阻断）
    try {
      const cleared = await this.mainErrorRepo.clearUnclearedByStudentQuestionId(input.studentId, input.questionId);
      // source='exam'（考试结果页自评）与 judgeQuestion 同款排除：考试分只由 math_paper
      // 一次性给，自评答对不得冒出额外的订正分；但清零照发 error_book_cleared。
      // suppressErrorFixPoints（单题重做）同理：清零与事件照做，只是不发分。
      if (input.source !== 'exam' && !input.suppressErrorFixPoints) {
        await this.awardErrorFixOnClear(input.studentId, input.questionId, cleared);
      } else {
        this.trackCleared(input.studentId, input.questionId, cleared);
      }
    } catch (err) {
      this.logger.error(`clearUnclearedByStudentQuestionId failed (self-assess, student=${input.studentId}, question=${input.questionId}): ${err}`);
    }
    return { errorBookId: undefined };
  }
}
