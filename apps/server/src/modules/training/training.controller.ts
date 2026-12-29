import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Logger, NotFoundException, Optional, Param, ParseIntPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { TrainingService } from './training.service.js';
import { TrainingSessionsRepository } from '../../database/repositories/training-sessions.repo.js';
import { PointsService } from '../points/points.service.js';
import type { AwardResult } from '../points/points.service.js';
import { PointRulesService } from '../points/point-rules.service.js';
import type { EventsService } from '../analytics/events.service.js';
import { JwtAuthGuard, type JwtUser } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.js';
import { CurrentUser } from '../../common/decorators/current-user.js';
import type { ErrorBookQueryDto } from './dto/error-book-query.dto.js';
import type { JudgeTrainingDto } from './dto/judge-training.dto.js';
import type { SelfAssessTrainingDto } from './dto/self-assess.dto.js';
import { targetedTaskCode, SUBJECT_MATH, SUBJECT_CHINESE, isTargetedSubject } from '../../common/subject-config.js';
import { QUESTION_TYPES, isQuestionType } from '../../common/question-types.js';
import { isSectionBlock } from '../../common/chinese-sections.js';
import { findModelSpecial } from './model-specials.js';
import { PaperPracticeService } from './paper-practice.service.js';
import { isPaperExamType, PAPER_EXAM_TYPES, type PaperExamType } from './paper-position.js';
import { JudgeModeService } from '../practice/judge-mode.service.js';
import { parseJudgeConsent } from '../../common/utils/judge-consent.util.js';
import { ExplanationStreamService, ExplanationStreamError, isAbortError } from './explanation-stream.service.js';
import type { PreparedExplanationStream } from './explanation-stream.service.js';

/** 初中三个年级是当前内容管线的口径；不在白名单的值一律 400（与含义专项同口径）。 */
const CHINESE_GRADES = new Set(['七年级', '八年级', '九年级']);

@Controller('api/training')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('student')
export class TrainingController {
  private readonly logger = new Logger(TrainingController.name);

  constructor(
    private readonly trainingService: TrainingService,
    private readonly trainingSessionsRepo: TrainingSessionsRepository,
    private readonly pointsService: PointsService,
    private readonly pointRulesService: PointRulesService,
    /** 埋点（Phase 2）：hint 端点打 hint_requested。@Optional 让既有 4 参测试构造不炸。 */
    @Optional() private readonly events?: EventsService,
    /** 分段练习归属校验。@Optional 保持既有测试构造兼容；真实模块始终提供。 */
    @Optional() private readonly paperPractice?: PaperPracticeService,
    /** 判题模式（本地/云端/自评）。@Optional 保持既有测试构造兼容；
     *  真实模块经 PracticeModule 导出注入，勿在本模块重复 provide。 */
    @Optional() private readonly judgeModeService?: JudgeModeService,
    /** 按需解析流式生成（SSE）。@Optional 保持既有测试构造兼容；真实模块由 TrainingModule 提供。 */
    @Optional() private readonly explanationStreamService?: ExplanationStreamService,
  ) {}

  /** 判题模式（本地/云端/自评）+ 是否需要征求云端判题同意。 */
  @Get('judge-mode')
  async judgeMode(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @Query('refresh') refresh?: string,
  ) {
    if (!isTargetedSubject(subjectId)) throw new BadRequestException('subjectId 非法');
    // refresh=1：弹窗选择后强制重新探测本地（用户可能刚启动本地模型）。
    return this.judgeModeService!.status(subjectId, { forceProbe: refresh === '1' });
  }

  /** 错题练习筛选列表：subjectId 必填；from/to/type 可选 string，kpId 可选 number。 */
  @Get('error-book')
  async getErrorBookEntries(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('type') type?: string,
    @Query('kpId') kpIdStr?: string,
  ) {
    let kpId: number | undefined;
    if (kpIdStr !== undefined && kpIdStr !== '') {
      kpId = parseInt(kpIdStr, 10);
      if (Number.isNaN(kpId)) throw new BadRequestException('kpId 非法');
    }
    const filters: ErrorBookQueryDto = { from, to, type, kpId };
    return this.trainingService.getErrorBookEntries(user.sub, subjectId, filters);
  }

  /** 训练判题（题中心变体）：source 白名单校验，非训练来源一律 400。
   *  可选 `sessionId`（乙类会话）只用于累加 `judged_count` 审计留痕，不传也能判题，
   *  且**失败静默**——审计绝不该影响判题（spec §6.4/§7.2）。
   *  可选 `sessionUid`（Task 3，2026-11-01）：判题成功后旁路把作答写入
   *  `special_answer_records`，缺省不写、向后兼容；写入失败只 warn、不阻断判题。 */
  @Post('judge')
  async judge(@Body() dto: JudgeTrainingDto, @CurrentUser() user: JwtUser) {
    if (
      dto.source !== 'targeted'
      && dto.source !== 'error_practice'
      && dto.source !== 'paper_practice'
    ) {
      throw new BadRequestException('source 仅允许 targeted | error_practice | paper_practice');
    }
    const judgeConsent = parseJudgeConsent(dto.judgeConsent);
    const paperContext = dto.source === 'paper_practice'
      ? await this.paperPractice!.resolveJudgeContext(user.sub, {
          sessionUid: typeof dto.sessionUid === 'string' ? dto.sessionUid : undefined,
          subjectId: dto.subjectId,
          questionId: dto.questionId,
        }, { purpose: 'judge' })
      : null;
    const result = await this.trainingService.judgeTraining({
      studentId: user.sub,
      questionId: dto.questionId,
      subjectId: paperContext?.subjectId ?? dto.subjectId,
      studentAnswer: dto.studentAnswer,
      source: dto.source,
      sessionUid: typeof dto.sessionUid === 'string' ? dto.sessionUid : undefined,
      title: paperContext?.title ?? (typeof dto.title === 'string' ? dto.title : undefined),
      questionCount: paperContext?.questionCount
        ?? (typeof dto.questionCount === 'number' ? dto.questionCount : undefined),
      sessionModule: paperContext?.module,
      sourceRefId: paperContext?.sessionId,
      questionOrder: typeof dto.questionOrder === 'number' ? dto.questionOrder : undefined,
      // 未作答占位行（2026-11-06）：题单只认正整数，垃圾值不往下传（服务端还会按在架/同学科再筛）。
      plannedQuestionIds: Array.isArray(dto.plannedQuestionIds)
        ? dto.plannedQuestionIds.filter((n) => Number.isInteger(n) && n > 0)
        : undefined,
      // 单题重做（2026-11-06）：只接受真正的 true，其它值一律按不压制处理。
      suppressErrorFixPoints: dto.suppressErrorFixPoints === true,
      // 云端判题同意随请求携带（会话级）；缺省不带该字段，保持旧调用形状。
      ...(judgeConsent ? { judgeConsent } : {}),
    });
    // 判题完成后再记审计：放前面一旦抛错就会把判题结果顶掉。
    await this.recordSessionJudged(dto.sessionId, user.sub);
    return result;
  }

  /** 会话判题计数 +1（审计留痕）。非正整数 / 会话不存在 / 别人的 / 已完成的都静默跳过。 */
  private async recordSessionJudged(sessionId: number | undefined, studentId: number): Promise<void> {
    if (typeof sessionId !== 'number' || !Number.isInteger(sessionId) || sessionId < 1) return;
    try {
      await this.trainingSessionsRepo.incrementJudged(sessionId, studentId);
    } catch (err) {
      this.logger.warn(
        `training_sessions.incrementJudged failed (sessionId=${sessionId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 主观题学生自评（self_assess 模式）：incorrect 入错题本 / correct 清零；每次自评留痕。
   *  考试结果页自评 source='exam' + sourceRefId=sessionId。 */
  @Post('self-assess')
  async selfAssess(@Body() dto: SelfAssessTrainingDto, @CurrentUser() user: JwtUser) {
    if (
      dto.source !== 'targeted'
      && dto.source !== 'error_practice'
      && dto.source !== 'paper_practice'
      && dto.source !== 'exam'
    ) {
      throw new BadRequestException('source 仅允许 targeted | error_practice | paper_practice | exam');
    }
    if (dto.assessment !== 'correct' && dto.assessment !== 'incorrect') {
      throw new BadRequestException('assessment 仅允许 correct | incorrect');
    }
    if (!Number.isInteger(dto.questionId) || dto.questionId < 1 || !Number.isInteger(dto.subjectId) || dto.subjectId < 1) {
      throw new BadRequestException('questionId 与 subjectId 须为正整数');
    }
    if (dto.studentAnswer !== undefined && typeof dto.studentAnswer !== 'string') {
      throw new BadRequestException('studentAnswer 须为字符串');
    }
    if (dto.questionOrder !== undefined && (!Number.isInteger(dto.questionOrder) || dto.questionOrder < 0)) {
      throw new BadRequestException('questionOrder 须为非负整数');
    }
    const paperContext = dto.source === 'paper_practice'
      ? await this.paperPractice!.resolveJudgeContext(user.sub, {
          sessionUid: typeof dto.sessionUid === 'string' ? dto.sessionUid : undefined,
          subjectId: dto.subjectId,
          questionId: dto.questionId,
        }, { purpose: 'self_assess' })
      : null;
    return this.trainingService.selfAssess({
      studentId: user.sub,
      questionId: dto.questionId,
      subjectId: paperContext?.subjectId ?? dto.subjectId,
      assessment: dto.assessment,
      source: dto.source,
      sourceRefId: paperContext?.sessionId ?? dto.sourceRefId ?? null,
      sessionUid: typeof dto.sessionUid === 'string' ? dto.sessionUid : undefined,
      // 单题重做（2026-11-06）：只接受真正的 true，其它值一律按不压制处理。
      suppressErrorFixPoints: dto.suppressErrorFixPoints === true,
      studentAnswer: typeof dto.studentAnswer === 'string' ? dto.studentAnswer : undefined,
      questionOrder: Number.isInteger(dto.questionOrder) ? dto.questionOrder : undefined,
    });
  }

  /** 仍错 bump：错题重做仍答错时提升 level（镜像 practice 的 bump-error-levels）。传 user.sub 做归属校验（防 IDOR）。 */
  @Post('bump-error-levels')
  async bumpErrorLevels(
    @Body() dto: { errorBookIds: number[] },
    @CurrentUser() user: JwtUser,
  ) {
    return this.trainingService.bumpErrorLevels(dto.errorBookIds, user.sub);
  }

  /** 训练「提示」：question_hints 缓存 + 题目思路 questions.approach（都有则合并展示）→ 都没有则 AI 生成，并同时写回两处。 */
  @Post('hint')
  async hint(@Body() dto: { questionId: number }, @CurrentUser() user: JwtUser) {
    // 埋点（Phase 2，ops tier）：训练要提示。dto 只有 questionId、无 source 字段——
    // 不猜 targeted / error_practice，module 传 null（白名单外自动归 NULL，不报错）。
    this.events?.track({
      event: 'hint_requested',
      source: 'server',
      studentId: user.sub,
      module: null,
      refType: 'question',
      refId: dto.questionId ?? null,
    });
    return this.trainingService.getHint({ questionId: dto.questionId });
  }

  /** 专项练习 KP 树：平铺列表（树形组装放前端）。 */
  @Get('knowledge-points')
  async getKnowledgePoints(@Query('subjectId', ParseIntPipe) subjectId: number) {
    return this.trainingService.getKnowledgePoints(subjectId);
  }

  // ==================== 解析拉取（2026-09-08，判题解析缓存化） ====================

  /** 批量拉解析（末题后结果页）：ids 逗号分隔；**只读库**——有就给、没有给 null，
   *  不等待在途生成、不触发新生成（2026-11-28 用户口径）。仅主线课堂练习（card 中心）仍保留
   *  判错时的后台自动生成；训练/考试轨解析改为结果页按需流式生成（`explanation/stream`）。
   *  注意：须声明在 questions/:questionId/explanation-wait 之前（Nest 按声明顺序匹配，防 'explanations' 被 ':questionId' 吞掉）。 */
  @Get('questions/explanations')
  async getExplanations(@Query('ids') idsStr: string) {
    const ids = (idsStr ?? '').split(',').map((s) => parseInt(s, 10)).filter((n) => !Number.isNaN(n));
    return this.trainingService.getExplanations(ids);
  }

  /** 单题解析（只读库）：有解析返回、没有返回 null；不等待在途、不触发新生成、不写管理员通知。 */
  @Get('questions/:questionId/explanation-wait')
  async waitForExplanation(@Param('questionId', ParseIntPipe) questionId: number) {
    return this.trainingService.waitForExplanation(questionId);
  }

  /**
   * 按需解析流式生成（SSE）。显式 200（POST 默认 201）。
   * mode 校验（400/1001）最先完成；校验/免费路径（已有解析、长答案短路）在写 SSE 头之前完成：
   * 校验失败仍按普通 JSON 错误返回；done 路径直接写一条 done 事件结束。真正发起模型调用时
   * 占同题/每学生并发与频控。客户端断开（res close）abort 上游且不写库，finally 一定 release。
   * close 监听须在 await prepare 之前注册，prepare 期间断开也能立即收尾、不启动生成。
   */
  @Post('questions/:questionId/explanation/stream')
  @HttpCode(200)
  async streamExplanation(
    @Param('questionId', ParseIntPipe) questionId: number,
    @Body() dto: { mode?: unknown },
    @CurrentUser() user: JwtUser,
    @Res() res: Response,
  ) {
    if (dto?.mode !== 'local' && dto?.mode !== 'cloud') {
      throw new BadRequestException({ code: 1001, message: 'mode 仅允许 local | cloud' });
    }
    const service = this.explanationStreamService!;

    // 先注册 close 监听再 await prepare：prepare 期间客户端断开也要能感知。
    const abort = new AbortController();
    let finished = false;
    const onClose = () => {
      if (!finished) abort.abort();
    };
    res.on('close', onClose);

    let prepared: PreparedExplanationStream;
    try {
      prepared = await service.prepare({
        questionId,
        studentId: user.sub,
        mode: dto.mode,
      });
    } catch (err) {
      finished = true;
      res.off?.('close', onClose);
      throw err;
    }

    // prepare 期间客户端已断开/响应已结束：不写头、不启动生成；若 prepare 已登记 in-flight 则释放。
    if (abort.signal.aborted || res.destroyed || res.writableEnded) {
      finished = true;
      res.off?.('close', onClose);
      if (prepared.kind === 'stream') prepared.release();
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }

    try {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      if (prepared.kind === 'done') {
        if (!res.destroyed && !res.writableEnded) {
          res.write(`data: ${JSON.stringify({ type: 'done', ...prepared.payload })}\n\n`);
        }
        return;
      }

      for await (const ev of service.generate(prepared, abort.signal)) {
        if (abort.signal.aborted || res.destroyed || res.writableEnded) {
          abort.abort();
          break;
        }
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
    } catch (err) {
      if (!abort.signal.aborted && !isAbortError(err) && !res.destroyed && !res.writableEnded) {
        const payload = err instanceof ExplanationStreamError
          ? { type: 'error', code: err.code, message: err.message }
          : { type: 'error', code: 'generation_interrupted', message: '解析生成失败，请重试' };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    } finally {
      finished = true;
      res.off?.('close', onClose);
      if (prepared.kind === 'stream') prepared.release();
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  }

  /** 试卷题号选项 + 题号清单：subjectId 必填；grade/semester 同时给或同时不给。 */
  @Get('paper-positions')
  async getPaperPositions(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
    @Query('grade') grade?: string,
    @Query('semester') semester?: string,
    @Query('examType') examType?: string,
  ) {
    if (examType != null && !isPaperExamType(examType)) {
      throw new BadRequestException(`examType 仅允许 ${PAPER_EXAM_TYPES.join(' | ')}`);
    }
    return this.trainingService.listPaperPositions(
      user.sub, subjectId, grade ?? null, semester ?? null, examType ?? null,
    );
  }

  /** 按题型专项：该生可勾选的试卷 + 每卷可练数。 */
  @Get('paper-types/options')
  async getPaperTypeOptions(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
  ) {
    if (!isTargetedSubject(subjectId)) {
      throw new BadRequestException('subjectId 仅支持 1/2/3/4/5/9');
    }
    return this.trainingService.listPaperTypePapers(user.sub, subjectId);
  }

  /** 按题型专项：指定试卷集合下各题型可练数。 */
  @Get('paper-types/counts')
  async getPaperTypeCounts(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @Query('paperIds') paperIds: string | undefined,
    @CurrentUser() user: JwtUser,
  ) {
    if (!isTargetedSubject(subjectId)) {
      throw new BadRequestException('subjectId 仅支持 1/2/3/4/5/9');
    }
    return this.trainingService.countPaperTypeQuestions(
      user.sub, subjectId, parsePaperIdsQuery(paperIds),
    );
  }

  /** 按题型专项开练：服务端按真实题池算题数与积分档位，不信任前端预览。 */
  @Post('paper-types/start')
  async startPaperTypePractice(
    @Body() dto: { subjectId?: unknown; paperIds?: unknown; types?: unknown },
    @CurrentUser() user: JwtUser,
  ) {
    const subjectId = Number(dto?.subjectId);
    if (!Number.isInteger(subjectId) || !isTargetedSubject(subjectId)) {
      throw new BadRequestException('subjectId 仅支持 1/2/3/4/5/9');
    }
    const paperIds = parsePaperIdList(dto?.paperIds);
    const types = parseTypeList(dto?.types);

    const taskCode = targetedTaskCode(subjectId);
    const enabledTiers = await this.pointRulesService.listTierKeys(user.sub, taskCode);
    if (enabledTiers.length === 0) {
      throw new BadRequestException('家长未开启本学科专项档位');
    }

    return this.trainingService.startPaperTypePractice({
      studentId: user.sub, subjectId, paperIds, types, enabledTiers,
    });
  }

  /** 按板块专项（仅语文）：该生可勾选的试卷 + 每卷可练数。 */
  @Get('paper-sections/options')
  async getPaperSectionOptions(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
  ) {
    if (subjectId !== SUBJECT_CHINESE) {
      throw new BadRequestException('按板块仅支持语文 subjectId=2');
    }
    return this.trainingService.listPaperTypePapers(user.sub, subjectId);
  }

  /** 按板块专项（仅语文）：指定试卷集合下各板块可练数。 */
  @Get('paper-sections/counts')
  async getPaperSectionCounts(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @Query('paperIds') paperIds: string | undefined,
    @CurrentUser() user: JwtUser,
  ) {
    if (subjectId !== SUBJECT_CHINESE) {
      throw new BadRequestException('按板块仅支持语文 subjectId=2');
    }
    return this.trainingService.countPaperSectionQuestions(
      user.sub, subjectId, parsePaperIdsQuery(paperIds),
    );
  }

  /** 按板块专项开练（仅语文）：服务端按真实题池算题数与积分档位，不信任前端预览。 */
  @Post('paper-sections/start')
  async startPaperSectionPractice(
    @Body() dto: { subjectId?: unknown; paperIds?: unknown; blocks?: unknown },
    @CurrentUser() user: JwtUser,
  ) {
    const subjectId = Number(dto?.subjectId);
    if (subjectId !== SUBJECT_CHINESE) {
      throw new BadRequestException('按板块仅支持语文 subjectId=2');
    }
    const paperIds = parsePaperIdList(dto?.paperIds);
    const blocks = parseBlockList(dto?.blocks);

    const taskCode = targetedTaskCode(subjectId);
    const enabledTiers = await this.pointRulesService.listTierKeys(user.sub, taskCode);
    if (enabledTiers.length === 0) {
      throw new BadRequestException('家长未开启本学科专项档位');
    }

    return this.trainingService.startPaperSectionPractice({
      studentId: user.sub, subjectId, paperIds, blocks, enabledTiers,
    });
  }

  /** 模型微专题清单：白名单模型 + 该生可练题数（非数学返回空）。 */
  @Get('model-specials')
  async listModelSpecials(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
  ) {
    return this.trainingService.listModelSpecials(user.sub, subjectId);
  }

  /** 专项练习开练：count 必须是**家长已配的档位**（定案 7「档位即可选项」），再限 1-20 整数兜底；
   *  type 限白名单六值（含 null），越界/非法 400。返回体带 `sessionId`（乙类整批发分用）。
   *  studentId 从 JWT 取（用于排除该生已标记不再展示的题）。
   *
   *  白名单必须在服务层之前挡：范围校验放行 1-20 的任意整数，`count=13` 能绕过档位设计。
   *  `listTierKeys` 内部先 `ensureRules`，从未发过分的全新学生拿到默认档位而不是空数组。
   *
   *  **模型微专题（2026-11-15）**：`{category, model}`、`kpId` 与试卷题号三选一。模型模式只支持数学、
   *  不筛题型、题量受家长档位约束（不超过可练数，档位未开则 400）。
   *
   *  **试卷题号（2026-11-18，2026-11-28 开放其它学科）**：`{grade, semester, paperQuestionNo}`
   *  与 kpId / 模型三选一。支持学科 1/2/3/4/5/9、不筛题型；列表接口无卷返回空选项，
   *  开练时无卷由服务层 400。
   *  服务层信任控制器已校验，因此互斥与参数完整性判断必须留在这里。 */
  @Post('targeted/start')
  async startTargetedPractice(
    @Body() dto: {
      subjectId: number;
      kpId?: number;
      category?: string;
      model?: string;
      paperQuestionNo?: number;
      grade?: string;
      semester?: string;
      examType?: string;
      type: string | null;
      count: number;
    },
    @CurrentUser() user: JwtUser,
  ) {
    const hasKp = Number.isInteger(dto.kpId) && (dto.kpId as number) > 0;
    const hasCategory = typeof dto.category === 'string' && dto.category.trim() !== '';
    const hasModel = typeof dto.model === 'string' && dto.model.trim() !== '';
    const hasPaperNo = Number.isInteger(dto.paperQuestionNo) && (dto.paperQuestionNo as number) > 0;
    const hasGrade = typeof dto.grade === 'string' && dto.grade.trim() !== '';
    const hasSemester = typeof dto.semester === 'string' && dto.semester.trim() !== '';
    const hasExamType = typeof dto.examType === 'string' && dto.examType.trim() !== '';
    const hasPaperPosition = hasPaperNo || hasGrade || hasSemester || hasExamType;

    const modes = [hasKp, hasCategory || hasModel, hasPaperPosition].filter(Boolean).length;
    if (modes !== 1) {
      throw new BadRequestException('kpId、category+model 与 paperQuestionNo 必须三选一');
    }
    if (!hasKp && hasCategory !== hasModel) {
      throw new BadRequestException('category 与 model 必须同时出现');
    }
    if (hasPaperPosition) {
      if (!hasPaperNo || !hasGrade || !hasSemester) {
        throw new BadRequestException('paperQuestionNo、grade、semester 必须同时出现');
      }
      if (dto.semester !== 'first' && dto.semester !== 'second') {
        throw new BadRequestException('semester 仅允许 first | second');
      }
      if (dto.examType != null && !isPaperExamType(dto.examType)) {
        throw new BadRequestException(`examType 仅允许 ${PAPER_EXAM_TYPES.join(' | ')}`);
      }
      if (dto.type !== null && dto.type !== undefined) {
        throw new BadRequestException('试卷题号不支持题型筛选');
      }
    }

    const special = hasKp || hasPaperPosition
      ? null
      : findModelSpecial(dto.category, dto.model);
    if (!hasKp && !hasPaperPosition) {
      if (dto.subjectId !== SUBJECT_MATH) {
        throw new BadRequestException('模型专项仅支持数学');
      }
      if (!special) throw new BadRequestException('不支持的模型专项');
      if (dto.type !== null && dto.type !== undefined) {
        throw new BadRequestException('模型专项不支持题型筛选');
      }
    }

    const { count } = dto;
    const taskCode = targetedTaskCode(dto.subjectId);
    const allowed = await this.pointRulesService.listTierKeys(user.sub, taskCode);
    if (!hasKp && allowed.length === 0) {
      throw new BadRequestException('家长未开启本学科专项档位');
    }
    if (!allowed.includes(String(count))) {
      throw new BadRequestException(`题量仅允许 ${allowed.join(' | ')}`);
    }
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      throw new BadRequestException('count 仅允许 1-20 的整数');
    }

    const type = dto.type ?? null;
    if (type !== null && !isQuestionType(type)) {
      throw new BadRequestException(
        `type 仅允许 ${QUESTION_TYPES.join(' | ')} 或 null`,
      );
    }

    return this.trainingService.startTargetedPractice({
      studentId: user.sub,
      subjectId: dto.subjectId,
      kpId: hasKp ? dto.kpId! : null,
      modelSpecial: special,
      // 只在试卷题号模式带该字段：kpId / 模型模式的既有 service 入参形状保持不变。
      ...(hasPaperPosition
        ? {
            paperPosition: {
              grade: dto.grade as string,
              semester: dto.semester as 'first' | 'second',
              examType: (dto.examType ?? '全部') as PaperExamType,
              questionNo: dto.paperQuestionNo as number,
            },
          }
        : {}),
      type: special ? null : type,
      count,
    });
  }

  /**
   * 打印带答案：按题号批量取「答案 + 思路 + 解析」（前端打印预览勾选「带答案」时才调用）。
   *
   * 与开练题单刻意分离：作答过程中题目不含答案/解析，避免从网络请求里直接拿到答案。
   * 每题恒回一条、答案恒为字符串（空题回空串）；思路/解析库里没有时回 null。
   * 批量上限 50，防被当成全库导出接口。显式 200（Nest 的 POST 默认 201）。
   */
  @Post('targeted/answers')
  @HttpCode(200)
  async getTargetedAnswers(@Body() dto: { questionIds?: unknown }) {
    const raw = dto?.questionIds;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new BadRequestException('questionIds 不能为空');
    }
    if (raw.length > 50) {
      throw new BadRequestException('questionIds 最多 50 个');
    }
    if (!raw.every((id) => Number.isInteger(id) && (id as number) > 0)) {
      throw new BadRequestException('questionIds 须为正整数');
    }
    const questionIds = Array.from(new Set(raw as number[]));
    const answers = await this.trainingService.getAnswers(questionIds);
    return { answers };
  }

  // ==================== 训练会话完成发分（乙类整批发分，2026-09-17） ====================

  /**
   * 训练会话完成发分（`math_targeted` / `en_vocabulary` 专用，spec §7.2）。
   *
   * **整批发分**：分值是学生开练时选的档位的**打包价**（「3 题 8 分」不是 3×2），
   * 所以只在「这一轮结束了」时发一次。**档位取自会话记录、不取前端入参**——
   * 学生改不了自己开练时后端实际发了什么档，这是乙类唯一的防伪造点（spec §6.4）。
   *
   * **幂等**：重复调用（前端重试）返回 `already_completed` + `pointsAwarded: 0`，**不报错**。
   * `pointsAwarded` 在 `award` 带回 reason 时一律归 0：`duplicate` 时 `award` 会回首次分值，
   * 那是历史账、本次未入账，报出去前端会弹假 `+N 分`（同 Task 10/11 口径）。
   *
   * **发分失败可恢复（顺序有意：先 award 再 completeOwned）**：award 抛错（DB 故障）时
   * **不把会话置 completed**，直接返回 `reason: 'award_failed'` —— 会话留在 `in_progress`，
   * 没有「completed 但无流水」的窗口，下一次 complete 走的是同一条首次路径，
   * 用固定幂等键（`tsess/vsess:<sessionId>`）**补发且只补发一次**。
   * 这比「先置 completed 再在失败时回滚状态」简单：不用给 `training_sessions` 加 revert 方法，
   * 也不怕并发请求互相把状态改回去。
   *
   * **失败不伪造成 0**：真实 `balance`/`totalEarned` 不是 0，前端的积分快照一旦被覆盖就是错的。
   * 失败路径一律回 `null`，让客户端能区分「这轮没入账」与「真的 0 分」。
   */
  @Post('sessions/:id/complete')
  async completeSession(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: JwtUser) {
    const session = await this.trainingSessionsRepo.findById(id);
    if (!session || session.student_id !== user.sub) {
      throw new NotFoundException({ code: 1002, message: '训练会话不存在' });
    }

    let points: AwardResult;
    try {
      points = await this.pointsService.award({
        studentId: user.sub,
        taskCode: session.task_code,
        tierKey: session.tier_key,
        // 幂等键前缀按任务分（spec §4.4）：背单词 vsess、其余训练会话 tsess。别写死一个。
        dedupeKey: `${session.task_code === 'en_vocabulary' ? 'vsess' : 'tsess'}:${id}`,
        refType: 'training_session',
        refId: id,
      });
    } catch (err) {
      // 积分是激励层，发分失败不能把「完成」这个动作变成 500（spec §7.2 口径：只降级、不报错）。
      // 但**必须可区分、可恢复**：会话没被置完成，下一次 complete 会重试 award 补发；
      // 余额字段回 null 而不是 0，前端不会拿假 0 覆盖本地快照。
      this.logger.warn(
        `points award failed (taskCode=${session.task_code}, sessionId=${id}, studentId=${user.sub}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        pointsAwarded: 0,
        balance: null,
        totalEarned: null,
        levelUp: null,
        reason: 'award_failed' as const,
      };
    }

    const affected = await this.trainingSessionsRepo.completeOwned(id, user.sub);

    return {
      pointsAwarded: points.reason ? 0 : points.pointsAwarded,
      balance: points.balance,
      totalEarned: points.totalEarned,
      // wire 形状：段位用 code 字符串（同 Task 9），不是 LevelInfo 对象
      levelUp: points.levelUp ? { from: points.levelUp.from.code, to: points.levelUp.to.code } : null,
      ...(affected === 0 || points.reason === 'duplicate'
        ? { reason: 'already_completed' as const }
        : points.reason
          ? { reason: points.reason }
          : {}),
    };
  }

  /** 专项会话完成端点（Task 9）：按 sessionUid + JWT 学生 id 置 completed_at。
   *  状态迁移类 POST 显式 200（CLAUDE.md 约定）；非本人 / 不存在回 404/1002。 */
  @Post('special-sessions/:sessionUid/complete')
  @HttpCode(200)
  async completeSpecialSession(@Param('sessionUid') uid: string, @CurrentUser() user: JwtUser) {
    return this.trainingService.completeSpecialSession(uid, user.sub);
  }

  // ==================== 语文古诗文专项：默写（2026-09-13） ====================

  /** 语文默写篇目清单（配置页用；只出已校验篇目，作者/朝代/正文均不下发）。 */
  @Get('dictation/passages')
  async listDictationPassages() {
    return this.trainingService.listDictationPassages();
  }

  /** 语文默写：所选篇目的原文（配置页「原文」卡片用；passageIds 逗号分隔正整数）。 */
  @Get('dictation/passages/content')
  async getDictationPassageContents(@Query('passageIds') raw?: string) {
    const parts = (raw ?? '').split(',').filter((s) => s !== '');
    if (parts.length === 0 || parts.some((s) => !/^[1-9]\d*$/.test(s))) {
      throw new BadRequestException('passageIds 须为逗号分隔的正整数');
    }
    return this.trainingService.getDictationPassageContents(parts.map(Number));
  }

  /** 语文默写开练：count 限 1-20；grade 限 七年级|八年级|九年级|null；
   *  semester 限 上册|下册|null；passageIds 非空时按指定篇目出题（忽略 grade/semester）。 */
  @Post('dictation/start')
  async startDictation(
    @Body() dto: {
      grade?: string | null;
      semester: string | null;
      passageIds: number[] | null;
      count: number;
    },
  ) {
    const { count } = dto;
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      throw new BadRequestException('count 仅允许 1-20 的整数');
    }
    const grade = dto.grade ?? null;
    if (grade !== null && !CHINESE_GRADES.has(grade)) {
      throw new BadRequestException('grade 仅允许 七年级 | 八年级 | 九年级 | null');
    }
    const semester = dto.semester ?? null;
    if (semester !== null && semester !== '上册' && semester !== '下册') {
      throw new BadRequestException('semester 仅允许 上册 | 下册 | null');
    }
    const passageIds = dto.passageIds ?? null;
    if (passageIds !== null &&
        (!Array.isArray(passageIds) || passageIds.some((id) => !Number.isInteger(id) || id < 1))) {
      throw new BadRequestException('passageIds 须为正整数数组或 null');
    }
    return this.trainingService.startDictation({ grade, semester, passageIds, count });
  }

  /** 语文默写判题：三字段作答；**纯程序判对错、不等 LLM**（~25ms），
   *  答错时返回 `feedbackPending=true`，错因另调 dictation/feedback。
   *  **不写任何学生状态**（独立化后不入错题本）。
   *  非字符串字段（如 {"author":123}）降级为空串——否则会带着 number 进
   *  normalizeChineseAnswer 触发 TypeError 变 500。 */
  @Post('dictation/judge')
  async judgeDictation(
    @Body() dto: {
      passageId: number;
      author: string;
      dynasty: string;
      body: string;
      sessionUid?: string;
      title?: string;
      questionCount?: number;
      questionOrder?: number;
    },
    @CurrentUser() user: JwtUser,
  ) {
    if (!Number.isInteger(dto.passageId) || dto.passageId < 1) {
      throw new BadRequestException('passageId 须为正整数');
    }
    return this.trainingService.judgeDictation({
      // 发分身份只认 JWT（body 无 studentId 字段；伪造值不会被读取，防替别人刷分）
      studentId: user.sub,
      passageId: dto.passageId,
      author: typeof dto.author === 'string' ? dto.author : '',
      dynasty: typeof dto.dynasty === 'string' ? dto.dynasty : '',
      body: typeof dto.body === 'string' ? dto.body : '',
      sessionUid: typeof dto.sessionUid === 'string' ? dto.sessionUid : undefined,
      title: typeof dto.title === 'string' ? dto.title : undefined,
      questionCount: typeof dto.questionCount === 'number' ? dto.questionCount : undefined,
      questionOrder: typeof dto.questionOrder === 'number' ? dto.questionOrder : undefined,
    });
  }

  /** 语文默写错因文案（LLM，可选）：判题后单独取，失败回 feedback=null 不报错。
   *  入参与 judge 相同——服务端据此重算差异喂给模型，但**不写任何学生状态**。 */
  @Post('dictation/feedback')
  async generateDictationFeedback(
    @Body() dto: { passageId: number; author: string; dynasty: string; body: string },
  ) {
    if (!Number.isInteger(dto.passageId) || dto.passageId < 1) {
      throw new BadRequestException('passageId 须为正整数');
    }
    return this.trainingService.generateDictationFeedback({
      passageId: dto.passageId,
      author: typeof dto.author === 'string' ? dto.author : '',
      dynasty: typeof dto.dynasty === 'string' ? dto.dynasty : '',
      body: typeof dto.body === 'string' ? dto.body : '',
    });
  }

  // ==================== 语文古诗文专项：解释（翻译）（2026-09-16） ====================

  /** 解释专项篇目清单（配置页「指定篇目」用；只出篇名 + 册次）。 */
  @Get('interpretation/passages')
  async listInterpretationPassages() {
    return this.trainingService.listInterpretationPassages();
  }

  /** 解释专项开练：count 限 1-3（每篇逐句判，3 篇已是长会话）；
   *  grade 限 七年级|八年级|九年级|null，semester 限 上册|下册|null；
   *  passageIds 非空时按指定篇目出题（忽略 grade/semester）。 */
  @Post('interpretation/start')
  async startInterpretation(
    @Body() dto: {
      grade?: string | null;
      semester: string | null;
      passageIds: number[] | null;
      count: number;
    },
  ) {
    const { count } = dto;
    if (!Number.isInteger(count) || count < 1 || count > 3) {
      throw new BadRequestException('count 仅允许 1-3 的整数');
    }
    const grade = dto.grade ?? null;
    if (grade !== null && !CHINESE_GRADES.has(grade)) {
      throw new BadRequestException('grade 仅允许 七年级 | 八年级 | 九年级 | null');
    }
    const semester = dto.semester ?? null;
    if (semester !== null && semester !== '上册' && semester !== '下册') {
      throw new BadRequestException('semester 仅允许 上册 | 下册 | null');
    }
    const passageIds = dto.passageIds ?? null;
    if (passageIds !== null &&
        (!Array.isArray(passageIds) || passageIds.some((id) => !Number.isInteger(id) || id < 1))) {
      throw new BadRequestException('passageIds 须为正整数数组或 null');
    }
    return this.trainingService.startInterpretation({ grade, semester, passageIds, count });
  }

  /** 解释专项判题：**逐句**判（该句的字词 + 整句翻译），**不写任何学生状态**。
   *  模型漏项/不可用时那些项回 `correct: null` + `method: 'undetermined'`（不报错）。
   *  非字符串字段静默规范化（镜像 dictation/judge）——否则 number 混进去会变 500。 */
  @Post('interpretation/judge')
  async judgeInterpretation(
    @Body() dto: {
      passageId: number;
      sentenceIndex: number;
      terms?: Array<{ term: string; answer: string }>;
      translation?: string;
      sessionUid?: string;
      title?: string;
      questionCount?: number;
      questionOrder?: number;
    },
    @CurrentUser() user: JwtUser,
  ) {
    if (!Number.isInteger(dto.passageId) || dto.passageId < 1) {
      throw new BadRequestException('passageId 须为正整数');
    }
    if (!Number.isInteger(dto.sentenceIndex) || dto.sentenceIndex < 0) {
      throw new BadRequestException('sentenceIndex 须为非负整数');
    }
    const terms: Array<{ term: string; answer: string }> = [];
    for (const raw of Array.isArray(dto.terms) ? dto.terms : []) {
      if (raw == null || typeof raw !== 'object') continue;
      const { term, answer } = raw as { term?: unknown; answer?: unknown };
      if (typeof term !== 'string') continue; // term 不是字符串 → 丢弃该条（answer 非字符串降级空串）
      terms.push({ term, answer: typeof answer === 'string' ? answer : '' });
    }
    return this.trainingService.judgeInterpretation({
      // 发分身份只认 JWT（body 无 studentId 字段）
      studentId: user.sub,
      passageId: dto.passageId,
      sentenceIndex: dto.sentenceIndex,
      terms,
      translation: typeof dto.translation === 'string' ? dto.translation : '',
      sessionUid: typeof dto.sessionUid === 'string' ? dto.sessionUid : undefined,
      title: typeof dto.title === 'string' ? dto.title : undefined,
      questionCount: typeof dto.questionCount === 'number' ? dto.questionCount : undefined,
      questionOrder: typeof dto.questionOrder === 'number' ? dto.questionOrder : undefined,
    });
  }

  // ==================== 「不再展示」清单（2026-09-04） ====================

  /** 标记某题不再展示（幂等）。questionId/subjectId 非正整数 -> 400。 */
  @Post('hidden/mark')
  async markHidden(
    @Body() dto: { questionId: number; subjectId: number },
    @CurrentUser() user: JwtUser,
  ) {
    if (!Number.isInteger(dto.questionId) || dto.questionId < 1 ||
        !Number.isInteger(dto.subjectId) || dto.subjectId < 1) {
      throw new BadRequestException('questionId 与 subjectId 须为正整数');
    }
    await this.trainingService.markHidden(user.sub, dto.subjectId, dto.questionId);
    // ResponseInterceptor 包成 { code:0, data:null }（void 返回 -> data:null）
  }

  /** 不再展示清单。 */
  @Get('hidden')
  async listHidden(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
  ) {
    return this.trainingService.listHidden(user.sub, subjectId);
  }

  /** 撤销单条标记（归属由 repo WHERE student_id 兜底防 IDOR）。 */
  @Delete('hidden/:questionId')
  async unmarkHidden(
    @Param('questionId', ParseIntPipe) questionId: number,
    @CurrentUser() user: JwtUser,
  ) {
    await this.trainingService.unmarkHidden(user.sub, questionId);
  }

  /** 全部重置：清空该生所有不再展示标记。 */
  @Delete('hidden')
  async unmarkAllHidden(@CurrentUser() user: JwtUser) {
    await this.trainingService.unmarkAllHidden(user.sub);
  }
}

const MAX_PAPER_TYPE_PAPERS = 200;

function parsePaperIdList(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('paperIds 不能为空');
  }
  const ids: number[] = [];
  for (const value of raw) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw new BadRequestException('paperIds 格式错误');
    }
    if (!ids.includes(value)) ids.push(value);
  }
  if (ids.length > MAX_PAPER_TYPE_PAPERS) {
    throw new BadRequestException(`paperIds 最多 ${MAX_PAPER_TYPE_PAPERS} 个`);
  }
  return ids;
}

function parsePaperIdsQuery(raw: string | undefined): number[] {
  if (raw == null || raw.trim() === '') {
    throw new BadRequestException('paperIds 不能为空');
  }
  const ids: number[] = [];
  for (const part of raw.split(',')) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 1) {
      throw new BadRequestException('paperIds 格式错误');
    }
    if (!ids.includes(n)) ids.push(n);
  }
  if (ids.length > MAX_PAPER_TYPE_PAPERS) {
    throw new BadRequestException(`paperIds 最多 ${MAX_PAPER_TYPE_PAPERS} 个`);
  }
  return ids;
}

function parseTypeList(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('types 不能为空');
  }
  const types: string[] = [];
  for (const value of raw) {
    if (!isQuestionType(value)) {
      throw new BadRequestException('types 含非法题型');
    }
    if (!types.includes(value)) types.push(value);
  }
  return types;
}

function parseBlockList(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('blocks 不能为空');
  }
  const blocks: string[] = [];
  for (const value of raw) {
    if (!isSectionBlock(value)) {
      throw new BadRequestException('blocks 含非法板块');
    }
    if (!blocks.includes(value)) blocks.push(value);
  }
  return blocks;
}
