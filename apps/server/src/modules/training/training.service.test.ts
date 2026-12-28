import { describe, it, expect, vi } from 'vitest';
import { TrainingService } from './training.service';
import { TrainingController } from './training.controller';
import { PointRulesService } from '../points/point-rules.service.js';
import { DEFAULT_RULES } from '../points/default-rules.js';

const defaultQuestionsRepo = {
  findById: vi.fn(),
  fillApproachIfEmpty: vi.fn().mockResolvedValue(true),
  findAnswersByIds: vi.fn().mockResolvedValue([]),
  findRandomByKpAndType: vi.fn().mockResolvedValue([]),
  findByIds: vi.fn().mockResolvedValue([]),
  findModelSpecialQuestions: vi.fn().mockResolvedValue([]),
  countModelSpecialQuestions: vi.fn().mockResolvedValue(0),
  listPaperPositionOptions: vi.fn().mockResolvedValue([]),
  countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
  findPaperPositionUntriedQuestions: vi.fn().mockResolvedValue([]),
  findPaperPositionWrongQuestions: vi.fn().mockResolvedValue([]),
  findPaperPositionAnsweredQuestions: vi.fn().mockResolvedValue([]),
  listPaperTypePapers: vi.fn().mockResolvedValue([]),
  findExistingPaperIds: vi.fn().mockResolvedValue([]),
  countPaperTypeQuestions: vi.fn().mockResolvedValue([]),
  findPaperTypeQuestions: vi.fn().mockResolvedValue([]),
  countPaperSectionQuestions: vi.fn().mockResolvedValue([]),
  findPaperSectionQuestions: vi.fn().mockResolvedValue([]),
};
const mk = (overrides: any = {}) => ({
  mainErrorRepo: {
    findErrorBookEntries: vi.fn().mockResolvedValue([]),
    bumpLevels: vi.fn().mockResolvedValue(undefined),
  },
  judgeCore: { judgeQuestion: vi.fn(), recordSelfAssessment: vi.fn() },
  questionHintsRepo: {
    findByQuestionId: vi.fn().mockResolvedValue(null),
    upsert: vi.fn().mockResolvedValue(undefined),
  },
  hint: { generate: vi.fn() },
  knowledgePointsRepo: { findBySubject: vi.fn().mockResolvedValue([]) },
  // 「不再展示」repo（2026-09-04）。
  hiddenRepo: {
    mark: vi.fn().mockResolvedValue(undefined),
    unmark: vi.fn().mockResolvedValue(1),
    unmarkAll: vi.fn().mockResolvedValue(0),
    findAllByStudent: vi.fn().mockResolvedValue([]),
  },
  // 解析拉取（Task 7）+ 自评 incorrect 触发解析缓存兜底。
  explanationCache: {
    readExplanations: vi.fn().mockResolvedValue({}),
    waitExplanation: vi.fn().mockResolvedValue(null),
    ensureExplanation: vi.fn(),
  },
  notificationsRepo: {
    hasUnreadByQuestion: vi.fn().mockResolvedValue(false),
    create: vi.fn().mockResolvedValue(1),
  },
  // 甲类发分（Task 11）：默写/解释判题会调 award()。本文件不测发分，给个不发分的桩即可。
  pointsService: { award: vi.fn(), todayKey: vi.fn(() => '2026-09-17') },
  // 乙类整批发分（Task 12）：专项开练建会话（`training_sessions`）。
  trainingSessionsRepo: { create: vi.fn().mockResolvedValue(101) },
  // 专项日志（Phase 1B）：语文三专项判题各写一行 `special_practice_logs`。
  specialLogsRepo: { insert: vi.fn().mockResolvedValue(1) },
  // 错题升级变式（2026-10-11）：bump 后 fire-and-forget 触发生成。
  variationGenerator: { generateForErrorItem: vi.fn().mockResolvedValue(undefined) },
  // 作答记录旁路写入（Task 3，2026-11-01）：judgeTraining 带 sessionUid 时调。
  // markCompletedByUid：专项会话完成端点（Task 9）用。
  specialSessionsRepo: {
    upsertSession: vi.fn().mockResolvedValue(101),
    markCompletedByUid: vi.fn().mockResolvedValue(1),
    // 精选题会话判定（Task 7）：默认非 featured，featured 用例单独 mockResolvedValue(true)。
    isFeaturedSession: vi.fn().mockResolvedValue(false),
  },
  specialAnswersRepo: {
    upsertAnswer: vi.fn().mockResolvedValue(undefined),
    upsertSpecialAnswer: vi.fn().mockResolvedValue(undefined),
    ensurePlannedQuestions: vi.fn().mockResolvedValue(undefined),
  },
  // 自评事务结算（Task 8）：带 uid 的首次提交/自评确认都走这里。
  settlement: {
    submitDefaultIncorrect: vi.fn().mockResolvedValue({ sessionId: 101, errorBookId: 202 }),
    confirmSelfAssessment: vi.fn().mockResolvedValue({}),
  },
  ...overrides,
  // 用例常只覆盖 questionsRepo 的部分方法，补齐默认桩，别让新增抽题池把老用例打崩。
  questionsRepo: { ...defaultQuestionsRepo, ...(overrides.questionsRepo ?? {}) },
});
const mkSvc = (deps: ReturnType<typeof mk>) =>
  new TrainingService(
    deps.mainErrorRepo, deps.judgeCore, deps.questionsRepo, deps.knowledgePointsRepo,
    deps.questionHintsRepo, deps.hint, deps.hiddenRepo,
    deps.explanationCache, deps.notificationsRepo,
    {} as never, {} as never, {} as never,
    deps.pointsService as never,
    deps.trainingSessionsRepo as never,
    deps.specialLogsRepo as never,
    deps.variationGenerator as never,
    undefined,  // events
    deps.specialSessionsRepo as never,
    deps.specialAnswersRepo as never,
    deps.settlement as never,
  );

/**
 * 真实的 `PointRulesService` + 内存 fake 仓储：库里一条规则都没有的**全新学生**，
 * 第一次 `listTierKeys` 会先 `ensureRules` 补默认档位再查。纯 mock 掉 `listTierKeys`
 * 只能证明「控制器信了白名单」，证不了「新学生不会被空数组 400 掉」。
 */
function freshPointRules() {
  const STAMP = new Date(2026, 8, 17);
  const rows = DEFAULT_RULES.map((d, i) => ({
    id: i + 1, student_id: 9, task_code: d.taskCode, tier_key: d.tierKey,
    tier_label: d.tierLabel, points: d.points, daily_limit: d.dailyLimit,
    sort_order: d.sortOrder, is_active: 1, created_at: STAMP, updated_at: STAMP,
  }));
  let primed = false;
  const rulesRepo = {
    findByStudent: vi.fn(async () => (primed ? rows : [])),
    insertIgnoreBatch: vi.fn(async () => { primed = true; }),
    updateOne: vi.fn(),
  };
  const points = { startOfToday: vi.fn(), startOfTomorrow: vi.fn() };
  const service = new PointRulesService({} as never, rulesRepo as never, {} as never, points as never);
  return { service, rulesRepo };
}

describe('TrainingService.getErrorBookEntries', () => {
  it('透传筛选参数给 repo', async () => {
    const deps = mk();
    const svc = mkSvc(deps);
    await svc.getErrorBookEntries(1, 1, { from: '2026-09-01', type: 'choice' });
    expect(deps.mainErrorRepo.findErrorBookEntries).toHaveBeenCalledWith(1, 1, { from: '2026-09-01', type: 'choice' });
  });
  it('映射行 -> DTO（kpIds 聚合）', async () => {
    const deps = mk({
      mainErrorRepo: {
        findErrorBookEntries: vi.fn().mockResolvedValue([
          { id: 1, question_id: 10, questionText: '题面', type: 'choice', level: 2, created_at: new Date('2026-09-01'), kp_id: 3, options: '["A. 1", "B. 2"]' },
          { id: 1, question_id: 10, questionText: '题面', type: 'choice', level: 2, created_at: new Date('2026-09-01'), kp_id: 5, options: '["A. 1", "B. 2"]' },
        ]),
        bumpLevels: vi.fn(),
      },
    });
    const svc = mkSvc(deps);
    const r = await svc.getErrorBookEntries(1, 1, {});
    expect(r).toHaveLength(1);
    expect(r[0].kpIds).toEqual([3, 5]);
  });

  it('options JSON 字符串解析进 DTO（多行聚合取首行，坏 JSON/缺省为 null）', async () => {
    const deps = mk({
      mainErrorRepo: {
        findErrorBookEntries: vi.fn().mockResolvedValue([
          { id: 1, question_id: 10, questionText: '题面', type: 'choice', level: 1, created_at: new Date('2026-09-01'), kp_id: null, options: '["A. 1", "B. 2"]' },
          { id: 2, question_id: 11, questionText: '题面2', type: 'proof', level: 1, created_at: new Date('2026-09-01'), kp_id: null, options: 'not json' },
          { id: 3, question_id: 12, questionText: '题面3', type: 'fill_blank', level: 1, created_at: new Date('2026-09-01'), kp_id: null, options: null },
        ]),
        bumpLevels: vi.fn(),
      },
    });
    const r = await mkSvc(deps).getErrorBookEntries(1, 1, {});
    expect(r[0].options).toEqual(['A. 1', 'B. 2']);
    expect(r[1].options).toBeNull();
    expect(r[2].options).toBeNull();
  });

  it('getErrorBookEntries 透传 source', async () => {
    const deps = mk({ mainErrorRepo: { findErrorBookEntries: vi.fn().mockResolvedValue([
      { id: 1, question_id: 2, questionText: '题', type: 'short_answer', level: 1, created_at: new Date(), kp_id: null, options: null, source: 'freeform' },
    ]) } });
    const r = await mkSvc(deps).getErrorBookEntries(1, 1, {});
    expect(r[0].source).toBe('freeform');
  });

  it('getErrorBookEntries 映射题目出处/题号，渠道 source 不被覆盖', async () => {
    const deps = mk({
      mainErrorRepo: {
        findErrorBookEntries: vi.fn().mockResolvedValue([
          { id: 1, question_id: 10, questionText: '题面', type: 'choice', level: 2,
            created_at: new Date('2026-09-01'), kp_id: null, options: null,
            source: 'freeform', question_source: '2025 海淀期中', question_no: 26 },
        ]),
        bumpLevels: vi.fn(),
      },
    });
    const r = await mkSvc(deps).getErrorBookEntries(1, 1, {});
    expect(r[0]).toMatchObject({
      source: 'freeform', questionSource: '2025 海淀期中', questionNo: 26,
    });
  });

  it('映射 fullScore：questions.full_score 原样返回，孤儿/缺省为 null', async () => {
    const deps = mk({ mainErrorRepo: { findErrorBookEntries: vi.fn().mockResolvedValue([
      { id: 1, question_id: 10, questionText: '题', type: 'short_answer', full_score: 10, level: 1, created_at: new Date(), kp_id: null, options: null, source: 'freeform' },
      { id: 2, question_id: null, questionText: '孤儿', type: null, full_score: null, level: 1, created_at: new Date(), kp_id: null, options: null, source: 'practice' },
      { id: 3, question_id: 11, questionText: '题2', type: 'choice', level: 1, created_at: new Date(), kp_id: null, options: null, source: 'exam' },
    ]) } });
    const r = await mkSvc(deps).getErrorBookEntries(1, 1, {});
    expect(r.map((e) => e.fullScore)).toEqual([10, null, null]);
  });

  it('映射 answerable：1/0 -> boolean', async () => {
    const deps = mk({ mainErrorRepo: { findErrorBookEntries: vi.fn().mockResolvedValue([
      { id: 1, question_id: 10, questionText: '题', type: 'short_answer', full_score: 10, level: 1, created_at: new Date(), kp_id: null, options: null, source: 'freeform', answerable: 1 },
      { id: 2, question_id: 11, questionText: '空答案', type: 'short_answer', full_score: 10, level: 1, created_at: new Date(), kp_id: null, options: null, source: 'freeform', answerable: 0 },
    ]) } });
    const r = await mkSvc(deps).getErrorBookEntries(1, 1, {});
    expect(r.map((e) => e.answerable)).toEqual([true, false]);
  });
});

describe('TrainingService.judgeTraining', () => {
  it('error_practice 来源透传 JudgeCore', async () => {
    const deps = mk({ judgeCore: { judgeQuestion: vi.fn().mockResolvedValue({ questionId: 10, isCorrect: true, method: 'exact', errorType: null, errorBookId: undefined }) } });
    const svc = mkSvc(deps);
    await svc.judgeTraining({ studentId: 1, questionId: 10, subjectId: 1, studentAnswer: 'A', source: 'error_practice' });
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith({ studentId: 1, questionId: 10, subjectId: 1, studentAnswer: 'A', source: 'error_practice', sourceRefId: null, defaultIncorrect: false, judgeSessionKey: 'redo:1' });
  });

  it('featured session 即使客户端传 false，也强制 suppressErrorFixPoints=true', async () => {
    const deps = mk();
    deps.specialSessionsRepo.isFeaturedSession.mockResolvedValue(true);
    deps.judgeCore.judgeQuestion.mockResolvedValue({ questionId: 10, isCorrect: true, method: 'exact', pointsAwarded: 0 });

    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 10, subjectId: 1, studentAnswer: 'A',
      source: 'targeted', sessionUid: 'featured-uid',
      suppressErrorFixPoints: false,
    });

    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ suppressErrorFixPoints: true }),
    );
  });

  it('普通 targeted 会话（非 featured）：客户端 false 原样透传，不误压制', async () => {
    const deps = mk();
    deps.specialSessionsRepo.isFeaturedSession.mockResolvedValue(false);
    deps.judgeCore.judgeQuestion.mockImplementation(async (input: { suppressErrorFixPoints?: boolean }) => ({
      questionId: 10, isCorrect: true, method: 'exact',
      pointsAwarded: input.suppressErrorFixPoints ? 0 : 8,
    }));

    const out = await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 10, subjectId: 1, studentAnswer: 'A',
      source: 'targeted', sessionUid: 'ordinary-uid', suppressErrorFixPoints: false,
    });

    expect(deps.specialSessionsRepo.isFeaturedSession).toHaveBeenCalledWith('ordinary-uid', 7);
    expect(out.pointsAwarded).toBe(8);
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ suppressErrorFixPoints: false }),
    );
  });

  it('featured objective correct：不写 point_ledger，仍清零错题', async () => {
    const deps = mk();
    deps.specialSessionsRepo.isFeaturedSession.mockResolvedValue(true);
    deps.judgeCore.judgeQuestion.mockImplementation(async (input: { suppressErrorFixPoints?: boolean }) => ({
      questionId: 10,
      isCorrect: true,
      method: 'exact',
      pointsAwarded: input.suppressErrorFixPoints ? 0 : 8,
    }));

    const out = await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 10, subjectId: 1, studentAnswer: 'A',
      source: 'targeted', sessionUid: 'featured-uid',
    });

    expect(out.pointsAwarded).toBe(0);
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ suppressErrorFixPoints: true }),
    );
  });

  it('featured answer：创建 special_practice_sessions/records，不创建 training_sessions', async () => {
    const deps = mk();
    deps.specialSessionsRepo.isFeaturedSession.mockResolvedValue(true);
    deps.judgeCore.judgeQuestion.mockResolvedValue({
      questionId: 10, isCorrect: true, method: 'exact', pointsAwarded: 0,
    });
    deps.specialSessionsRepo.upsertSession.mockResolvedValue(101);
    deps.specialAnswersRepo.upsertAnswer.mockResolvedValue(undefined);

    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 10, subjectId: 1, studentAnswer: 'A',
      source: 'targeted', sessionUid: 'featured-uid', questionOrder: 1,
    });

    expect(deps.specialSessionsRepo.upsertSession).toHaveBeenCalled();
    expect(deps.specialAnswersRepo.upsertAnswer).toHaveBeenCalled();
    expect(deps.trainingSessionsRepo.create).not.toHaveBeenCalled();
  });
});

describe('TrainingService.selfAssess', () => {
  const userQ = { id: 10, content: '题面', type: 'short_answer' };

  it('题目不存在 -> 404，不调 JudgeCore', async () => {
    const deps = mk({ questionsRepo: { findById: vi.fn().mockResolvedValue(null) } });
    await expect(
      mkSvc(deps).selfAssess({ studentId: 1, questionId: 999, subjectId: 1, assessment: 'incorrect', source: 'targeted' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(deps.judgeCore.recordSelfAssessment).not.toHaveBeenCalled();
  });

  it('incorrect -> 调 recordSelfAssessment 但不触发 ensureExplanation', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue(userQ) },
      judgeCore: { recordSelfAssessment: vi.fn().mockResolvedValue({ errorBookId: 42 }) },
    });
    const r = await mkSvc(deps).selfAssess({ studentId: 1, questionId: 10, subjectId: 1, assessment: 'incorrect', source: 'targeted' });
    expect(deps.judgeCore.recordSelfAssessment).toHaveBeenCalledWith({ studentId: 1, questionId: 10, subjectId: 1, assessment: 'incorrect', source: 'targeted', sourceRefId: null });
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
    expect(r.errorBookId).toBe(42);
  });

  it('correct -> 调 recordSelfAssessment 但不触发 ensureExplanation', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue(userQ) },
      judgeCore: { recordSelfAssessment: vi.fn().mockResolvedValue({ errorBookId: undefined }) },
    });
    await mkSvc(deps).selfAssess({ studentId: 1, questionId: 10, subjectId: 1, assessment: 'correct', source: 'exam', sourceRefId: 5 });
    expect(deps.judgeCore.recordSelfAssessment).toHaveBeenCalledWith({ studentId: 1, questionId: 10, subjectId: 1, assessment: 'correct', source: 'exam', sourceRefId: 5 });
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('带 sessionUid 且非 exam -> 改调 settlement.confirmSelfAssessment，不再调 recordSelfAssessment', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue(userQ) },
      judgeCore: { recordSelfAssessment: vi.fn() },
    });
    await mkSvc(deps).selfAssess({
      studentId: 1, questionId: 10, subjectId: 1,
      assessment: 'correct', source: 'targeted', sessionUid: 'uid-1',
    });
    expect(deps.settlement.confirmSelfAssessment).toHaveBeenCalledWith({
      studentId: 1, subjectId: 1, questionId: 10,
      assessment: 'correct', source: 'targeted', sessionUid: 'uid-1',
    });
    expect(deps.judgeCore.recordSelfAssessment).not.toHaveBeenCalled();
  });

  it('featured self-assess correct：不进入 recordSelfAssessment 发奖励分支', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue(userQ) },
    });
    deps.specialSessionsRepo.isFeaturedSession.mockResolvedValue(true);
    deps.settlement.confirmSelfAssessment.mockResolvedValue({ errorBookId: undefined });

    await mkSvc(deps).selfAssess({
      studentId: 7, questionId: 10, subjectId: 1,
      assessment: 'correct', source: 'targeted', sessionUid: 'featured-uid',
    });

    expect(deps.settlement.confirmSelfAssessment).toHaveBeenCalledWith(
      expect.objectContaining({ sessionUid: 'featured-uid', source: 'targeted' }),
    );
    expect(deps.judgeCore.recordSelfAssessment).not.toHaveBeenCalled();
  });

  it('带 sessionUid 但 source=exam -> 保持 recordSelfAssessment 旧语义', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue(userQ) },
      judgeCore: { recordSelfAssessment: vi.fn().mockResolvedValue({ errorBookId: undefined }) },
    });
    await mkSvc(deps).selfAssess({
      studentId: 1, questionId: 10, subjectId: 1,
      assessment: 'correct', source: 'exam', sourceRefId: 5, sessionUid: 'uid-exam',
    });
    expect(deps.judgeCore.recordSelfAssessment).toHaveBeenCalledWith({
      studentId: 1, questionId: 10, subjectId: 1, assessment: 'correct',
      source: 'exam', sourceRefId: 5, sessionUid: 'uid-exam',
    });
    expect(deps.settlement.confirmSelfAssessment).not.toHaveBeenCalled();
  });

});

describe('TrainingController.selfAssess 校验', () => {
  const mkController = (service: any) =>
    new TrainingController(service, {} as never, {} as never, {} as never);
  const user = { sub: 7, role: 'student' } as any;

  it('source 越界 -> 400', async () => {
    const svc: any = { selfAssess: vi.fn() };
    const c = mkController(svc);
    await expect(
      c.selfAssess({ questionId: 10, subjectId: 1, assessment: 'correct', source: 'practice' } as any, user),
    ).rejects.toMatchObject({ status: 400 });
    expect(svc.selfAssess).not.toHaveBeenCalled();
  });

  it('assessment 越界 -> 400', async () => {
    const svc: any = { selfAssess: vi.fn() };
    const c = mkController(svc);
    await expect(
      c.selfAssess({ questionId: 10, subjectId: 1, assessment: 'maybe' as any, source: 'targeted' }, user),
    ).rejects.toMatchObject({ status: 400 });
    expect(svc.selfAssess).not.toHaveBeenCalled();
  });

  it('questionId/subjectId 非正整数 -> 400', async () => {
    const svc: any = { selfAssess: vi.fn() };
    const c = mkController(svc);
    for (const payload of [
      { questionId: 0, subjectId: 1, assessment: 'correct', source: 'targeted' },
      { questionId: 10, subjectId: -1, assessment: 'correct', source: 'targeted' },
      { questionId: 1.5, subjectId: 1, assessment: 'correct', source: 'targeted' },
    ] as any[]) {
      await expect(c.selfAssess(payload, user)).rejects.toMatchObject({ status: 400 });
    }
    expect(svc.selfAssess).not.toHaveBeenCalled();
  });

  it('合法请求透传 service（sourceRefId 缺省转 null）', async () => {
    const svc: any = { selfAssess: vi.fn().mockResolvedValue({ errorBookId: 42 }) };
    const c = mkController(svc);
    await c.selfAssess({ questionId: 10, subjectId: 1, assessment: 'incorrect', source: 'exam', sourceRefId: 5 }, user);
    expect(svc.selfAssess).toHaveBeenCalledWith({ studentId: 7, questionId: 10, subjectId: 1, assessment: 'incorrect', source: 'exam', sourceRefId: 5, sessionUid: undefined, suppressErrorFixPoints: false });
  });

  it('sessionUid 透传 service（非字符串按 undefined）', async () => {
    const svc: any = { selfAssess: vi.fn().mockResolvedValue({ errorBookId: undefined }) };
    const c = mkController(svc);
    await c.selfAssess({ questionId: 10, subjectId: 1, assessment: 'correct', source: 'targeted', sessionUid: 'uid-abc' } as any, user);
    await c.selfAssess({ questionId: 10, subjectId: 1, assessment: 'correct', source: 'targeted', sessionUid: 123 } as any, user);
    expect(svc.selfAssess.mock.calls.map((call: any[]) => call[0].sessionUid)).toEqual(['uid-abc', undefined]);
  });

  it('suppressErrorFixPoints 只认 true，非布尔值按 false 透传', async () => {
    const svc: any = { selfAssess: vi.fn().mockResolvedValue({ errorBookId: undefined }) };
    const c = mkController(svc);
    const base = { questionId: 10, subjectId: 1, assessment: 'correct', source: 'targeted' } as const;
    await c.selfAssess({ ...base, suppressErrorFixPoints: true } as any, user);
    await c.selfAssess({ ...base, suppressErrorFixPoints: 'true' } as any, user);
    expect(svc.selfAssess.mock.calls.map((call: any[]) => call[0].suppressErrorFixPoints)).toEqual([true, false]);
  });
});

describe('TrainingService.bumpErrorLevels', () => {
  it('透传 errorBookIds + studentId（归属校验）给 repo.bumpLevels', async () => {
    const deps = mk();
    const svc = mkSvc(deps);
    await svc.bumpErrorLevels([1, 2, 3], 7);
    expect(deps.mainErrorRepo.bumpLevels).toHaveBeenCalledWith([1, 2, 3], 7);
  });

  it('升级后逐 id fire-and-forget 触发变式生成（PRD §7.10）', async () => {
    const deps = mk();
    const svc = mkSvc(deps);
    await svc.bumpErrorLevels([1, 2, 3], 7);
    expect(deps.variationGenerator.generateForErrorItem).toHaveBeenCalledTimes(3);
    expect(deps.variationGenerator.generateForErrorItem).toHaveBeenNthCalledWith(1, 1, 7);
    expect(deps.variationGenerator.generateForErrorItem).toHaveBeenNthCalledWith(2, 2, 7);
    expect(deps.variationGenerator.generateForErrorItem).toHaveBeenNthCalledWith(3, 3, 7);
  });

  it('钉子：绝不 await 生成（LLM 永不 resolve 时 bump 仍立即返回）', async () => {
    const deps = mk({
      variationGenerator: { generateForErrorItem: vi.fn().mockReturnValue(new Promise(() => undefined)) },
    });
    const svc = mkSvc(deps);
    await expect(svc.bumpErrorLevels([1], 7)).resolves.toBeUndefined();
    expect(deps.variationGenerator.generateForErrorItem).toHaveBeenCalledTimes(1);
  });

  it('studentId 缺省（旧调用形状）不触发生成', async () => {
    const deps = mk();
    const svc = mkSvc(deps);
    await svc.bumpErrorLevels([1, 2]);
    expect(deps.variationGenerator.generateForErrorItem).not.toHaveBeenCalled();
  });
});

describe('TrainingService.getHint', () => {
  it('缓存命中直返，不调 AI', async () => {
    const deps = mk({
      questionHintsRepo: { findByQuestionId: vi.fn().mockResolvedValue({ hint: '旧提示' }), upsert: vi.fn() },
      hint: { generate: vi.fn() },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice' }) },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({ hint: '旧提示', cached: true });
    expect(deps.hint.generate).not.toHaveBeenCalled();
  });

  it('缓存与题目思路都有 → 两者合并展示，不调 AI、不写回', async () => {
    const deps = mk({
      questionHintsRepo: { findByQuestionId: vi.fn().mockResolvedValue({ hint: '旧提示' }), upsert: vi.fn() },
      hint: { generate: vi.fn() },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice', approach: '第一步：移项；第二步：合并同类项' }) },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({
      hint: '**提示**\n\n旧提示\n\n**解题思路**\n\n第一步：移项；第二步：合并同类项',
      cached: true,
    });
    expect(deps.hint.generate).not.toHaveBeenCalled();
    expect(deps.questionHintsRepo.upsert).not.toHaveBeenCalled();
  });

  it('缓存与题目思路内容相同 → 去重只显示一份', async () => {
    const deps = mk({
      questionHintsRepo: { findByQuestionId: vi.fn().mockResolvedValue({ hint: '同一份提示' }), upsert: vi.fn() },
      hint: { generate: vi.fn() },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice', approach: '同一份提示' }) },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({ hint: '同一份提示', cached: true });
    expect(deps.hint.generate).not.toHaveBeenCalled();
  });

  it('缓存为空 → 用题目思路 approach 直返，不调 AI、不写回', async () => {
    const deps = mk({
      questionHintsRepo: { findByQuestionId: vi.fn().mockResolvedValue(null), upsert: vi.fn() },
      hint: { generate: vi.fn() },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice', approach: '第一步：移项；第二步：合并同类项' }) },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({ hint: '第一步：移项；第二步：合并同类项', cached: true });
    expect(deps.hint.generate).not.toHaveBeenCalled();
    expect(deps.questionHintsRepo.upsert).not.toHaveBeenCalled();
  });

  it('缓存是空白且 approach 是空白 → 视为两者都没有，走 AI', async () => {
    const deps = mk({
      questionHintsRepo: { findByQuestionId: vi.fn().mockResolvedValue({ hint: '   ' }), upsert: vi.fn().mockResolvedValue(undefined) },
      hint: { generate: vi.fn().mockResolvedValue({ content: 'AI 新提示', reasoning: null }) },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice', approach: '  ' }) },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({ hint: 'AI 新提示', cached: false });
    expect(deps.hint.generate).toHaveBeenCalledWith({ questionContent: '题面', subject: 'math' });
    expect(deps.questionHintsRepo.upsert).toHaveBeenCalledWith(10, 'AI 新提示');
    expect(deps.questionsRepo.fillApproachIfEmpty).toHaveBeenCalledWith(10, 'AI 新提示');
  });

  it('未命中且无 approach -> generate + upsert + cached:false', async () => {
    const deps = mk({
      questionHintsRepo: { findByQuestionId: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue(undefined) },
      hint: { generate: vi.fn().mockResolvedValue({ content: '新提示', reasoning: null }) },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice' }) },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({ hint: '新提示', cached: false });
    expect(deps.hint.generate).toHaveBeenCalledWith({ questionContent: '题面', subject: 'math' });
    expect(deps.questionHintsRepo.upsert).toHaveBeenCalledWith(10, '新提示');
    expect(deps.questionsRepo.fillApproachIfEmpty).toHaveBeenCalledWith(10, '新提示');
  });

  it('fillApproachIfEmpty 失败不阻断返回（best-effort 回填思路）', async () => {
    const deps = mk({
      questionHintsRepo: { findByQuestionId: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue(undefined) },
      hint: { generate: vi.fn().mockResolvedValue({ content: '新提示', reasoning: null }) },
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice' }),
        fillApproachIfEmpty: vi.fn().mockRejectedValue(new Error('db down')),
      },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({ hint: '新提示', cached: false });
  });

  it('upsert 失败不阻断返回（best-effort 写回）', async () => {
    const deps = mk({
      questionHintsRepo: {
        findByQuestionId: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockRejectedValue(new Error('db down')),
      },
      hint: { generate: vi.fn().mockResolvedValue({ content: '新提示', reasoning: null }) },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice' }) },
    });
    const r = await mkSvc(deps).getHint({ questionId: 10 });
    expect(r).toEqual({ hint: '新提示', cached: false });
  });

  it('generate 抛错 -> HttpException 503 code 5001', async () => {
    const deps = mk({
      hint: { generate: vi.fn().mockRejectedValue(new Error('llm down')) },
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice' }) },
    });
    await expect(mkSvc(deps).getHint({ questionId: 10 })).rejects.toMatchObject({
      status: 503,
      response: { code: 5001 },
    });
    expect(deps.questionHintsRepo.upsert).not.toHaveBeenCalled();
  });

  it('题目不存在 -> 404', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue(null) },
    });
    await expect(mkSvc(deps).getHint({ questionId: 999 })).rejects.toMatchObject({ status: 404 });
    expect(deps.hint.generate).not.toHaveBeenCalled();
  });
});

describe('TrainingService.getKnowledgePoints', () => {
  it('透传 subjectId 给 repo，平铺列表原样返回（树形组装放前端）', async () => {
    const flat = [
      { id: 1, name: '数与式', parentKpId: null, gradeBand: 'junior' },
      { id: 2, name: '有理数', parentKpId: 1, gradeBand: 'junior' },
    ];
    const deps = mk({ knowledgePointsRepo: { findBySubject: vi.fn().mockResolvedValue(flat) } });
    const r = await mkSvc(deps).getKnowledgePoints(1);
    expect(deps.knowledgePointsRepo.findBySubject).toHaveBeenCalledWith(1);
    expect(r).toEqual(flat);
  });
});

describe('TrainingService.listModelSpecials', () => {
  it('数学：返回白名单 30 个模型 + 各自可练题数', async () => {
    const deps = mk({
      questionsRepo: {
        countModelSpecialQuestions: vi.fn().mockImplementation(
          (_studentId: number, _subjectId: number, _category: string, model: string) =>
            Promise.resolve(model === 'median_doubling' ? 2 : model === 'hand_in_hand' ? 5 : 11),
        ),
      } as never,
    });
    const r = await mkSvc(deps).listModelSpecials(7, 1);
    expect(r.specials).toHaveLength(30);
    expect(r.specials[0]).toMatchObject({
      category: 'geometry_synthesis',
      categoryName: '几何综合',
      model: 'median_doubling',
      modelName: '倍长中线',
      questionCount: 2,
    });
    expect(r.specials.find((s) => s.model === 'hand_in_hand')).toMatchObject({
      modelName: '手拉手',
      questionCount: 5,
    });
    expect(r.specials.find((s) => s.model === 'coordinate_new_definition')).toMatchObject({
      modelName: '坐标新定义',
      questionCount: 11,
    });
    expect(deps.questionsRepo.countModelSpecialQuestions).toHaveBeenCalledTimes(30);
  });

  it('非数学：返回空数组，不查库', async () => {
    const deps = mk();
    const r = await mkSvc(deps).listModelSpecials(7, 4);
    expect(r).toEqual({ specials: [] });
    expect(deps.questionsRepo.countModelSpecialQuestions).not.toHaveBeenCalled();
  });

  it.each([1, 0])('count 原样透传（%i 题），不夹取不改写', async (count) => {
    const deps = mk({
      questionsRepo: {
        countModelSpecialQuestions: vi.fn().mockResolvedValue(count),
      } as never,
    });
    const r = await mkSvc(deps).listModelSpecials(7, 1);
    expect(r.specials[0].questionCount).toBe(count);
  });
});

describe('TrainingService.listPaperPositions', () => {
  const optionsRows = [
    { grade: '初三', semester: 'first', exam_type: '期末', question_count: 28, papers: 5 },
    { grade: '初三', semester: 'first', exam_type: '期中', question_count: 28, papers: 2 },
    { grade: '初三', semester: 'first', exam_type: '期末', question_count: 21, papers: 1 },
    { grade: '初三', semester: 'second', exam_type: '模拟二', question_count: 28, papers: 10 },
  ];

  it('按年级/学期/考试阶段展开选项，全部计入所有阶段', async () => {
    const deps = mk({ questionsRepo: { listPaperPositionOptions: vi.fn().mockResolvedValue(optionsRows) } as never });
    const r = await mkSvc(deps).listPaperPositions(7, 1);
    expect(r.options).toEqual([
      { grade: '初三', semester: 'first', examType: '全部', paperCount: 8, typicalQuestionCount: 28 },
      { grade: '初三', semester: 'first', examType: '期中', paperCount: 2, typicalQuestionCount: 28 },
      { grade: '初三', semester: 'first', examType: '期末', paperCount: 6, typicalQuestionCount: 28 },
      { grade: '初三', semester: 'second', examType: '全部', paperCount: 10, typicalQuestionCount: 28 },
      { grade: '初三', semester: 'second', examType: '模拟二', paperCount: 10, typicalQuestionCount: 28 },
    ]);
    expect(r.positions).toEqual([]);
    expect(r.typicalQuestionCount).toBeNull();
    expect(r.examType).toBeNull();
  });

  it('题号清单按 1..28 补零并映射三个数', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue(optionsRows),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([
          { question_no: 1, total: 5, wrong_count: 2, untried_count: 3 },
          { question_no: 24, total: 6, wrong_count: 1, untried_count: 4 },
        ]),
      } as never,
    });
    const r = await mkSvc(deps).listPaperPositions(7, 1, '初三', 'first', '期末');
    expect(r.positions).toHaveLength(28);
    expect(r.positions[0]).toEqual({ questionNo: 1, total: 5, wrongCount: 2, untriedCount: 3 });
    expect(r.positions[23]).toEqual({ questionNo: 24, total: 6, wrongCount: 1, untriedCount: 4 });
    expect(r.positions[2]).toEqual({ questionNo: 3, total: 0, wrongCount: 0, untriedCount: 0 });
    expect(deps.questionsRepo.countPaperPositionQuestions)
      .toHaveBeenCalledWith(7, 1, '初三', 'first', '期末');
  });

  it('非数学不再 400：无卷时返回空选项', async () => {
    const deps = mk({ questionsRepo: { listPaperPositionOptions: vi.fn().mockResolvedValue([]) } as never });
    const r = await mkSvc(deps).listPaperPositions(7, 2);
    expect(r).toEqual({
      options: [], grade: null, semester: null, examType: null, typicalQuestionCount: null, positions: [],
    });
  });

  it('语文有卷时正常返回选项与题号清单', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', exam_type: '期中', question_count: 28, papers: 33 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([
          { question_no: 12, total: 18, wrong_count: 2, untried_count: 16 },
        ]),
      } as never,
    });
    const r = await mkSvc(deps).listPaperPositions(7, 2, '初三', 'first');
    expect(r.options).toEqual([
      { grade: '初三', semester: 'first', examType: '全部', paperCount: 33, typicalQuestionCount: 28 },
      { grade: '初三', semester: 'first', examType: '期中', paperCount: 33, typicalQuestionCount: 28 },
    ]);
    expect(r.positions[11]).toEqual({ questionNo: 12, total: 18, wrongCount: 2, untriedCount: 16 });
  });

  it('grade/semester 只给一个 400；组合不存在 400', async () => {
    const deps = mk({ questionsRepo: { listPaperPositionOptions: vi.fn().mockResolvedValue(optionsRows) } as never });
    const svc = mkSvc(deps);
    await expect(svc.listPaperPositions(7, 1, '初三', null)).rejects.toThrow('grade 与 semester 必须同时出现');
    await expect(svc.listPaperPositions(7, 1, '初二', 'first')).rejects.toThrow('该年级学期暂无试卷');
    await expect(svc.listPaperPositions(7, 1, '初三', 'first', '月考')).rejects.toThrow(
      'examType 仅允许 全部 | 期中 | 期末 | 模拟一 | 模拟二 | 零模',
    );
  });
});

describe('TrainingService.startTargetedPractice', () => {
  const questionRow = {
    id: 10,
    subject_id: 1,
    type: 'choice',
    difficulty: 2,
    content: '题面文本',
    options: '["A. 1", "B. 2"]',
    answer: 'A',
    explanation: '解析内容',
    source: 'paper',
    question_no: 12,
    content_hash: 'hash',
    is_active: 1,
    created_at: new Date('2026-09-01'),
  };

  it('道法小问：subNo 透传，materialPosition 按学科推导（subject_id=9 → before）', async () => {
    const deps = mk({
      questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue([
        { ...questionRow, sub_no: 1, subject_id: 9 },
      ]) },
    });
    const r = await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: 'choice', count: 5 });
    expect(r.questions[0]).toMatchObject({ subNo: 1, materialPosition: 'before' });
  });

  it('透传抽题参数给 repo（studentId 首参 + type=null 不过滤题型）', async () => {
    const deps = mk();
    await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: null, count: 5 });
    expect(deps.questionsRepo.findRandomByKpAndType).toHaveBeenCalledWith(7, 1, 3, null, 5);
  });

  it('透传非空 type', async () => {
    const deps = mk();
    await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: 'proof', count: 10 });
    expect(deps.questionsRepo.findRandomByKpAndType).toHaveBeenCalledWith(7, 1, 3, 'proof', 10);
  });

  it('白名单序列化：出 questionId/text/type/options/materialText/source/questionNo，剥离 answer/explanation', async () => {
    const deps = mk({
      questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue([questionRow]) },
    });
    const r = await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: 'choice', count: 5 });
    expect(r.questions).toHaveLength(1);
    const q = r.questions[0];
    expect(q).toEqual({
      questionId: 10, text: '题面文本', type: 'choice',
      options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null,
      subNo: 0, materialPosition: null,
      source: 'paper', questionNo: 12,
    });
    expect(Object.keys(q).sort()).toEqual(
      ['materialPosition', 'materialText', 'materialUrl', 'options', 'questionId',
       'questionNo', 'source', 'subNo', 'text', 'type'],
    );
    expect(JSON.stringify(r)).not.toContain('answer');
    expect(JSON.stringify(r)).not.toContain('explanation');
  });

  it('语文专项：材料随题返回，会话 task_code=cn_targeted（家长端分组/发分口径）', async () => {
    const deps = mk({
      questionsRepo: {
        findRandomByKpAndType: vi.fn().mockResolvedValue([{
          ...questionRow, subject_id: 2, material_text: '阅读材料原文',
        }]),
      },
    });
    const r = await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 2, kpId: 112, type: null, count: 5 });

    expect(r.questions[0].materialText).toBe('阅读材料原文');
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      student_id: 7, task_code: 'cn_targeted', subject_id: 2, tier_key: '5',
    }));
  });

  it('数学专项会话仍用 math_targeted（语文分支不污染数学）', async () => {
    const deps = mk({
      questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue([questionRow]) },
    });
    await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: null, count: 5 });
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      task_code: 'math_targeted',
    }));
  });

  it('物理专项会话 task_code=physics_targeted（学科不串到数学）', async () => {
    const deps = mk({
      questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue([{ ...questionRow, subject_id: 4 }]) },
    });
    await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 4, kpId: 900, type: null, count: 5 });
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      task_code: 'physics_targeted', subject_id: 4, tier_key: '5',
    }));
  });

  it('options 为 null 时原样返回 null，不抛错', async () => {
    const deps = mk({
      questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue([{ ...questionRow, options: null }]) },
    });
    const r = await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: null, count: 5 });
    expect(r.questions[0].options).toBeNull();
  });

  it('抽不到题返回空数组（空集合非错误）且不建会话（0 题会话能 complete 拿走整档分）', async () => {
    const deps = mk({ questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue([]) } });
    const r = await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 999, type: null, count: 5 });
    expect(r).toEqual({ questions: [], sessionId: null });
    expect(deps.trainingSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('模型模式：按标签抽题、2 题按 id 顺序、会话 ref_type=model', async () => {
    const deps = mk({
      questionsRepo: {
        findModelSpecialQuestions: vi.fn().mockResolvedValue([
          { ...questionRow, id: 7093 },
          { ...questionRow, id: 7094, type: 'short_answer', content: '第二问' },
        ]),
      } as never,
    });
    const r = await mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 1, kpId: null,
      modelSpecial: {
        category: 'geometry_synthesis', categoryName: '几何综合',
        model: 'median_doubling', modelName: '倍长中线',
      },
      type: null, count: 2,
    });
    expect(deps.questionsRepo.findModelSpecialQuestions)
      .toHaveBeenCalledWith(7, 1, 'geometry_synthesis', 'median_doubling', 2);
    expect(r.questions.map((q) => q.questionId)).toEqual([7093, 7094]);
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      task_code: 'math_targeted', tier_key: '2', expected_count: 2,
      ref_type: 'model', ref_id: null,
    }));
  });

  it('模型模式：可练题数不足 count -> 400，不建会话', async () => {
    const deps = mk({
      questionsRepo: {
        findModelSpecialQuestions: vi.fn().mockResolvedValue([{ ...questionRow, id: 7093 }]),
      } as never,
    });
    await expect(mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 1, kpId: null,
      modelSpecial: {
        category: 'geometry_synthesis', categoryName: '几何综合',
        model: 'median_doubling', modelName: '倍长中线',
      },
      type: null, count: 2,
    })).rejects.toThrow('题量超过可练题数（当前 1 题）');
    expect(deps.trainingSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('paper 模式：先未做、再未清错题、最后做过最久的，各池只补足剩余题数', async () => {
    const untried1 = { ...questionRow, id: 31, question_no: 24 };
    const untried2 = { ...questionRow, id: 32, question_no: 24 };
    const wrong = { ...questionRow, id: 21, question_no: 24 };
    const answered = { ...questionRow, id: 11, question_no: 24 };
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', exam_type: '期末', question_count: 28, papers: 6 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionUntriedQuestions: vi.fn().mockResolvedValue([untried1, untried2]),
        findPaperPositionWrongQuestions: vi.fn().mockResolvedValue([wrong]),
        findPaperPositionAnsweredQuestions: vi.fn().mockResolvedValue([answered]),
      } as never,
    });
    const r = await mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 1,
      paperPosition: { grade: '初三', semester: 'first', examType: '期末', questionNo: 24 },
      type: null, count: 4,
    });

    expect(deps.questionsRepo.findPaperPositionUntriedQuestions)
      .toHaveBeenCalledWith(7, 1, '初三', 'first', 24, 4, '期末');
    expect(deps.questionsRepo.findPaperPositionWrongQuestions)
      .toHaveBeenCalledWith(7, 1, '初三', 'first', 24, 2, '期末');
    expect(deps.questionsRepo.findPaperPositionAnsweredQuestions)
      .toHaveBeenCalledWith(7, 1, '初三', 'first', 24, 1, '期末');
    expect(r.questions.map((q) => q.questionId)).toEqual([31, 32, 21, 11]);
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      task_code: 'math_targeted', tier_key: '4', expected_count: 4,
      ref_type: 'paper_position', ref_id: 24,
    }));
  });

  it('paper 模式：全部做过的题也能抽（按最久作答优先），不再 400', async () => {
    const answered1 = { ...questionRow, id: 12, question_no: 24 };
    const answered2 = { ...questionRow, id: 11, question_no: 24 };
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', question_count: 28, papers: 6 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionUntriedQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionWrongQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionAnsweredQuestions: vi.fn().mockResolvedValue([answered1, answered2]),
      } as never,
    });
    const r = await mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 1, paperPosition: { grade: '初三', semester: 'first', questionNo: 24 },
      type: null, count: 2,
    });
    expect(r.questions.map((q) => q.questionId)).toEqual([12, 11]);
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalled();
  });

  it('paper 模式：可练数不足 400，不建会话', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', question_count: 28, papers: 6 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionWrongQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionUntriedQuestions: vi.fn().mockResolvedValue([{ ...questionRow, id: 21 }]),
      } as never,
    });
    await expect(mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 1, paperPosition: { grade: '初三', semester: 'first', questionNo: 24 },
      type: null, count: 3,
    })).rejects.toThrow('该题号可练题数不足（当前 1 题）');
    expect(deps.trainingSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('paper 模式：题号超出常见卷长 400', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', question_count: 28, papers: 6 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
      } as never,
    });
    await expect(mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 1, paperPosition: { grade: '初三', semester: 'first', questionNo: 29 },
      type: null, count: 1,
    })).rejects.toThrow('题号超出卷面范围（1-28）');
    // 范围校验只需要卷长众数，不需要跑题号清单的全量聚合
    expect(deps.questionsRepo.countPaperPositionQuestions).not.toHaveBeenCalled();
  });

  it('paper 模式：开练只解析选项取卷长，不调用 countPaperPositionQuestions', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', question_count: 28, papers: 6 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionWrongQuestions: vi.fn().mockResolvedValue([{ ...questionRow, id: 21, question_no: 24 }]),
      } as never,
    });
    const r = await mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 1, paperPosition: { grade: '初三', semester: 'first', questionNo: 24 },
      type: null, count: 1,
    });
    expect(r.questions.map((q) => q.questionId)).toEqual([21]);
    expect(deps.questionsRepo.countPaperPositionQuestions).not.toHaveBeenCalled();
  });

  it('语文 paper 模式：会话 task_code=cn_targeted、ref_type=paper_position', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', question_count: 28, papers: 33 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionUntriedQuestions: vi.fn().mockResolvedValue([
          { ...questionRow, id: 501, subject_id: 2, question_no: 12 },
        ]),
        findPaperPositionWrongQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionAnsweredQuestions: vi.fn().mockResolvedValue([]),
      } as never,
    });
    const r = await mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 2,
      paperPosition: { grade: '初三', semester: 'first', questionNo: 12 },
      type: null, count: 1,
    });
    expect(r.questions.map((q) => q.questionId)).toEqual([501]);
    expect(deps.questionsRepo.findPaperPositionUntriedQuestions)
      .toHaveBeenCalledWith(7, 2, '初三', 'first', 12, 1, null);
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      student_id: 7, subject_id: 2, task_code: 'cn_targeted',
      tier_key: '1', ref_type: 'paper_position', ref_id: 12,
    }));
  });
});

describe('TrainingService.startTargetedPractice — 建会话（乙类整批发分）', () => {
  const questionRow = { id: 10, type: 'choice', content: '题面文本', options: null, is_active: 1 } as never;

  it('tier_key = 学生选的档位；expected_count = 后端实际抽到的题数（题池不够时两者不等）', async () => {
    // 选 10 题档，题池只有 7 题 —— 发分按档位（10）走规则，实际抽到 7 只作审计留痕。
    const rows = Array.from({ length: 7 }, (_, i) => ({ ...(questionRow as object), id: 100 + i }));
    const deps = mk({ questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue(rows) } });
    const r = await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: null, count: 10 });
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith({
      student_id: 7,
      task_code: 'math_targeted',
      subject_id: 1,
      tier_key: '10',
      expected_count: 7,
      ref_type: 'question',
      ref_id: null,
    });
    expect(r.sessionId).toBe(101);
  });

  it('抽满时 expected_count == 抽到的题数 == 档位', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ ...(questionRow as object), id: 200 + i }));
    const deps = mk({ questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue(rows) } });
    await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: null, count: 3 });
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ tier_key: '3', expected_count: 3 }),
    );
  });

  it('建会话抛错（DB 故障）→ 不 500、题照常出、sessionId=null（积分不能挡学习路径）', async () => {
    const rows = [questionRow];
    const deps = mk({
      questionsRepo: { findRandomByKpAndType: vi.fn().mockResolvedValue(rows) },
      trainingSessionsRepo: { create: vi.fn().mockRejectedValue(new Error('db down')) },
    });
    const r = await mkSvc(deps).startTargetedPractice({ studentId: 7, subjectId: 1, kpId: 3, type: null, count: 5 });
    expect(r.sessionId).toBeNull();
    expect(r.questions).toHaveLength(1); // 学习路径照常
  });
});

describe('TrainingController.startTargetedPractice — 档位白名单（定案 7）', () => {
  const user = { sub: 7, role: 'student' } as any;
  /** 家长已配的档位（夹具为 1/3/5/10，不含 2 题档）。 */
  const TIERS = ['1', '3', '5', '10'];
  const mkController = (service: any, tiers: string[] = TIERS) =>
    new TrainingController(
      service,
      { create: vi.fn() } as never,
      {} as never,
      { listTierKeys: vi.fn().mockResolvedValue(tiers) } as never,
    );

  it('count 不在已配档位（13）→ 400，且 service / 会话创建都没被碰', async () => {
    const svc: any = { startTargetedPractice: vi.fn() };
    const c = mkController(svc);
    await expect(
      c.startTargetedPractice({ subjectId: 1, kpId: 3, type: null, count: 13 }, user),
    ).rejects.toMatchObject({ status: 400 });
    expect(svc.startTargetedPractice).not.toHaveBeenCalled();
  });

  it('白名单查询用的是 JWT 学生 id + math_targeted 任务码', async () => {
    const svc: any = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: 1 }) };
    const rules: any = { listTierKeys: vi.fn().mockResolvedValue(TIERS) };
    const c = new TrainingController(svc, { create: vi.fn() } as never, {} as never, rules);
    await c.startTargetedPractice({ subjectId: 1, kpId: 3, type: null, count: 3 }, user);
    expect(rules.listTierKeys).toHaveBeenCalledWith(7, 'math_targeted');
  });

  it('count 越界（0 / 21 / 非整数）-> 400', async () => {
    const svc: any = { startTargetedPractice: vi.fn() };
    const c = mkController(svc);
    for (const count of [0, 21, 1.5, NaN]) {
      await expect(
        c.startTargetedPractice({ subjectId: 1, kpId: 3, type: null, count }, user),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(svc.startTargetedPractice).not.toHaveBeenCalled();
  });

  it('type 非白名单值 -> 400', async () => {
    const svc: any = { startTargetedPractice: vi.fn() };
    const c = mkController(svc);
    await expect(
      c.startTargetedPractice({ subjectId: 1, kpId: 3, type: 'essay', count: 5 }, user),
    ).rejects.toMatchObject({ status: 400 });
    expect(svc.startTargetedPractice).not.toHaveBeenCalled();
  });

  it('合法 type（含 null）与已配档位透传 service（含 studentId），返回体带回 sessionId', async () => {
    const svc: any = {
      startTargetedPractice: vi.fn()
        .mockResolvedValueOnce({ questions: [], sessionId: 11 })
        .mockResolvedValueOnce({ questions: [], sessionId: 12 }),
    };
    const c = mkController(svc);
    const r1 = await c.startTargetedPractice({ subjectId: 1, kpId: 3, type: null, count: 1 }, user);
    const r2 = await c.startTargetedPractice({ subjectId: 1, kpId: 3, type: 'proof', count: 10 }, user);
    expect(r1).toEqual({ questions: [], sessionId: 11 });
    expect(r2).toEqual({ questions: [], sessionId: 12 });
    expect(svc.startTargetedPractice).toHaveBeenNthCalledWith(1, { studentId: 7, subjectId: 1, kpId: 3, modelSpecial: null, type: null, count: 1 });
    expect(svc.startTargetedPractice).toHaveBeenNthCalledWith(2, { studentId: 7, subjectId: 1, kpId: 3, modelSpecial: null, type: 'proof', count: 10 });
  });

  it('从未发过分的全新学生：先 ensureRules 补默认档位再查，count=3 放行（返回空数组会 400 掉所有请求）', async () => {
    const rules = freshPointRules();
    const svc: any = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: 42 }) };
    const c = new TrainingController(svc, { create: vi.fn() } as never, {} as never, rules.service as never);

    const r = await c.startTargetedPractice({ subjectId: 1, kpId: 3, type: null, count: 3 }, { sub: 9, role: 'student' } as any);

    expect(rules.rulesRepo.insertIgnoreBatch).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ questions: [], sessionId: 42 });
  });

  it('家长停用了某档（is_active=0，listTierKeys 不再返回它）→ 该 count 400', async () => {
    const svc: any = { startTargetedPractice: vi.fn() };
    const c = mkController(svc, ['1', '3', '10']); // '5' 被停用
    await expect(
      c.startTargetedPractice({ subjectId: 1, kpId: 3, type: null, count: 5 }, user),
    ).rejects.toMatchObject({ status: 400 });
    expect(svc.startTargetedPractice).not.toHaveBeenCalled();
  });

  it('模型模式：kpId=null + category/model + type=null + count=2 透传', async () => {
    const svc: any = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }) };
    const rules: any = { listTierKeys: vi.fn().mockResolvedValue(['1', '2']) };
    const c = new TrainingController(svc, {} as never, {} as never, rules);
    await c.startTargetedPractice({
      subjectId: 1, category: 'geometry_synthesis', model: 'median_doubling',
      type: null, count: 2,
    }, { sub: 7 } as never);
    expect(svc.startTargetedPractice).toHaveBeenCalledWith({
      studentId: 7, subjectId: 1, kpId: null,
      modelSpecial: {
        category: 'geometry_synthesis', categoryName: '几何综合',
        model: 'median_doubling', modelName: '倍长中线',
      },
      type: null, count: 2,
    });
  });

  it.each([
    [{ subjectId: 1, kpId: 3, category: 'geometry_synthesis', model: 'median_doubling', type: null, count: 2 }, '三选一'],
    [{ subjectId: 1, category: 'geometry_synthesis', type: null, count: 2 }, '同时出现'],
    [{ subjectId: 4, category: 'geometry_synthesis', model: 'median_doubling', type: null, count: 2 }, '仅支持数学'],
    [{ subjectId: 1, category: 'x', model: 'y', type: null, count: 2 }, '不支持的模型专项'],
    [{ subjectId: 1, category: 'geometry_synthesis', model: 'median_doubling', type: 'proof', count: 2 }, '不支持题型筛选'],
    [{ subjectId: 1, category: 'geometry_synthesis', model: 'median_doubling', type: null, count: 4 }, '题量仅允许'],
  ])('模型模式非法入参 -> 400（%#）', async (dto, msg) => {
    const svc: any = { startTargetedPractice: vi.fn() };
    const rules: any = { listTierKeys: vi.fn().mockResolvedValue(['1', '2', '3']) };
    const c = new TrainingController(svc, {} as never, {} as never, rules);
    await expect(c.startTargetedPractice(dto as never, { sub: 7 } as never))
      .rejects.toThrow(msg);
    expect(svc.startTargetedPractice).not.toHaveBeenCalled();
  });
});

describe('TrainingController.completeSession — 完成会话整批发分', () => {
  const user = { sub: 7, role: 'student' } as any;
  const SESSION = {
    id: 55, student_id: 7, task_code: 'math_targeted', tier_key: '10',
    expected_count: 7, status: 'in_progress',
  } as never;

  const mkC = (over: { session?: any; affected?: number; award?: any; awardThrows?: Error } = {}) => {
    const sessionsRepo = {
      // `session: null` 是「查不到」用例，不能用 ?? 兜回默认会话
      findById: vi.fn().mockResolvedValue('session' in over ? over.session : SESSION),
      completeOwned: vi.fn().mockResolvedValue(over.affected ?? 1),
      incrementJudged: vi.fn().mockResolvedValue(undefined),
    };
    const points = {
      award: over.awardThrows
        ? vi.fn().mockRejectedValue(over.awardThrows)
        : vi.fn().mockResolvedValue(over.award ?? {
            pointsAwarded: 35, balance: 35, totalEarned: 35, levelUp: null,
          }),
    };
    const c = new TrainingController({} as never, sessionsRepo as never, points as never, {} as never);
    return { c, sessionsRepo, points };
  };

  it('首次完成：award 调一次、档位取自会话记录、dedupe=tsess:<id>、无 reason', async () => {
    const { c, sessionsRepo, points } = mkC();
    const res = await c.completeSession(55, user);
    expect(sessionsRepo.completeOwned).toHaveBeenCalledWith(55, 7);
    expect(points.award).toHaveBeenCalledTimes(1);
    expect(points.award).toHaveBeenCalledWith({
      studentId: 7,
      taskCode: 'math_targeted',
      tierKey: '10',
      dedupeKey: 'tsess:55',
      refType: 'training_session',
      refId: 55,
    });
    expect(res).toEqual({ pointsAwarded: 35, balance: 35, totalEarned: 35, levelUp: null });
    expect('reason' in res).toBe(false);
  });

  it('背单词会话的 dedupe 前缀是 vsess（按任务分，不能写死一个）', async () => {
    const { c, points } = mkC({
      session: { ...(SESSION as object), task_code: 'en_vocabulary', tier_key: '15' },
    });
    await c.completeSession(55, user);
    expect(points.award).toHaveBeenCalledWith(expect.objectContaining({
      taskCode: 'en_vocabulary', tierKey: '15', dedupeKey: 'vsess:55',
    }));
  });

  it('重复完成（affected=0、award 回 duplicate）→ 不报错、reason=already_completed、pointsAwarded 归 0（不是首次值）', async () => {
    const { c } = mkC({
      affected: 0,
      award: { pointsAwarded: 35, balance: 35, totalEarned: 35, levelUp: null, reason: 'duplicate' },
    });
    const res = await c.completeSession(55, user);
    expect((res as { reason?: string }).reason).toBe('already_completed');
    expect(res.pointsAwarded).toBe(0);
  });

  it('别人家学生的会话 → 404（1002），不置完成、不发分', async () => {
    const { c, sessionsRepo, points } = mkC({ session: { ...(SESSION as object), student_id: 8 } });
    await expect(c.completeSession(55, user)).rejects.toMatchObject({
      status: 404,
      response: { code: 1002 },
    });
    expect(sessionsRepo.completeOwned).not.toHaveBeenCalled();
    expect(points.award).not.toHaveBeenCalled();
  });

  it('会话不存在 → 404（1002）', async () => {
    const { c } = mkC({ session: null });
    await expect(c.completeSession(55, user)).rejects.toMatchObject({ status: 404 });
  });

  it('award 回 daily_limit（每日上限用完）→ 不报错、pointsAwarded=0、reason 透传', async () => {
    const { c } = mkC({
      award: { pointsAwarded: 0, balance: 35, totalEarned: 35, levelUp: null, reason: 'daily_limit' },
    });
    const res = await c.completeSession(55, user);
    expect(res).toEqual({
      pointsAwarded: 0, balance: 35, totalEarned: 35, levelUp: null, reason: 'daily_limit',
    });
  });

  it('levelUp 用段位 code 字符串（wire 形状，不是 LevelInfo 对象）', async () => {
    const { c } = mkC({
      award: {
        pointsAwarded: 35, balance: 535, totalEarned: 535, levelUp: null,
      },
    });
    const res = await c.completeSession(55, user);
    expect(res.levelUp).toBeNull();

    const { c: c2 } = mkC({
      award: {
        pointsAwarded: 35, balance: 535, totalEarned: 535,
        levelUp: { from: { code: 'pichai' }, to: { code: 'zhutie' } },
      },
    });
    expect((await c2.completeSession(55, user)).levelUp).toEqual({ from: 'pichai', to: 'zhutie' });
  });

  it('award 抛错（DB 故障）→ 请求不 500，余额回 null + reason=award_failed（不能伪造成 0）', async () => {
    const { c, sessionsRepo } = mkC({ awardThrows: new Error('db down') });
    const res = await c.completeSession(55, user);
    // 0 会被前端当成合法余额覆盖本地快照，必须用 null 表达「这轮没入账」
    expect(res).toEqual({
      pointsAwarded: 0, balance: null, totalEarned: null, levelUp: null, reason: 'award_failed',
    });
    // 会话**没被置 completed**：否则「completed + 无流水」= 这轮积分永久丢失
    expect(sessionsRepo.completeOwned).not.toHaveBeenCalled();
  });

  it('award 失败后下一次 complete 能补发（会话留在 in_progress，不报 already_completed）', async () => {
    // 用可变状态模拟 training_sessions：completeOwned 只在首次真正生效。
    // 若实现把 completeOwned 放到了 award 之前，失败那次就会先置 completed → 第二次拿到 0
    // → 报 already_completed → 本用例失败（这正是要钉住的回归）。
    let completed = false;
    const sessionsRepo = {
      findById: vi.fn().mockResolvedValue(SESSION),
      completeOwned: vi.fn(async () => {
        if (completed) return 0;
        completed = true;
        return 1;
      }),
      incrementJudged: vi.fn().mockResolvedValue(undefined),
    };
    const award = vi.fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ pointsAwarded: 35, balance: 35, totalEarned: 35, levelUp: null });
    const c = new TrainingController({} as never, sessionsRepo as never, { award } as never, {} as never);

    const first = await c.completeSession(55, user);
    expect(first).toMatchObject({ reason: 'award_failed', balance: null, totalEarned: null });

    const second = await c.completeSession(55, user);
    expect(award).toHaveBeenCalledTimes(2);
    // 同一个幂等键重试 → 补发一次，且**不能**把这次真实入账报成 already_completed
    expect(award.mock.calls[1][0].dedupeKey).toBe('tsess:55');
    expect(second).toEqual({ pointsAwarded: 35, balance: 35, totalEarned: 35, levelUp: null });
    expect('reason' in second).toBe(false);
  });
});

describe('TrainingController.judge — 可选 sessionId 只做审计留痕', () => {
  const user = { sub: 7, role: 'student' } as any;
  const DTO = { questionId: 10, subjectId: 1, studentAnswer: 'A', source: 'targeted' } as const;

  const mkC = (over: { incrementJudged?: any; result?: any } = {}) => {
    const sessionsRepo = {
      incrementJudged: over.incrementJudged ?? vi.fn().mockResolvedValue(undefined),
    };
    const svc = { judgeTraining: vi.fn().mockResolvedValue(over.result ?? { isCorrect: true }) };
    const c = new TrainingController(svc as never, sessionsRepo as never, {} as never, {} as never);
    return { c, sessionsRepo, svc };
  };

  it('带 sessionId → incrementJudged(sessionId, 学生 id)，判题结果照常返回', async () => {
    const { c, sessionsRepo } = mkC();
    const res = await c.judge({ ...DTO, sessionId: 55 }, user);
    expect(sessionsRepo.incrementJudged).toHaveBeenCalledWith(55, 7);
    expect(res).toEqual({ isCorrect: true });
  });

  it('不传 sessionId → 不碰会话表', async () => {
    const { c, sessionsRepo } = mkC();
    await c.judge({ ...DTO }, user);
    expect(sessionsRepo.incrementJudged).not.toHaveBeenCalled();
  });

  it('sessionId 非法（0 / 负数 / 字符串 / 小数）→ 跳过审计，判题照常', async () => {
    const { c, sessionsRepo } = mkC();
    for (const sessionId of [0, -1, '55', 1.5, NaN]) {
      await expect(c.judge({ ...DTO, sessionId } as never, user)).resolves.toEqual({ isCorrect: true });
    }
    expect(sessionsRepo.incrementJudged).not.toHaveBeenCalled();
  });

  it('会话不存在 / 别人的 / 已完成（repo 不抛、0 行受影响）→ 判题照常', async () => {
    const { c } = mkC();
    await expect(c.judge({ ...DTO, sessionId: 999999 }, user)).resolves.toEqual({ isCorrect: true });
  });

  it('审计写库抛错 → 静默，判题照常返回（审计绝不能挡住判题）', async () => {
    const { c } = mkC({ incrementJudged: vi.fn().mockRejectedValue(new Error('db down')) });
    await expect(c.judge({ ...DTO, sessionId: 55 }, user)).resolves.toEqual({ isCorrect: true });
  });
});


// 未作答占位行（2026-11-06）：题单只透传正整数，垃圾值一律挡在控制器。
describe('TrainingController.judge — plannedQuestionIds 白名单化', () => {
  const user = { sub: 7, role: 'student' } as any;
  const DTO = { questionId: 10, subjectId: 1, studentAnswer: 'A', source: 'targeted' } as const;

  const mkC = () => {
    const sessionsRepo = { incrementJudged: vi.fn().mockResolvedValue(undefined) };
    const svc = { judgeTraining: vi.fn().mockResolvedValue({ isCorrect: true }) };
    const c = new TrainingController(svc as never, sessionsRepo as never, {} as never, {} as never);
    return { c, svc };
  };

  it('只保留正整数、按原顺序透传 service', async () => {
    const { c, svc } = mkC();
    await c.judge({ ...DTO, plannedQuestionIds: [11, 0, -2, 1.5, 12, NaN] } as never, user);
    expect(svc.judgeTraining).toHaveBeenCalledWith(expect.objectContaining({
      plannedQuestionIds: [11, 12],
    }));
  });

  it('非数组（缺省 / 字符串 / 对象）-> undefined，不把垃圾传进 service', async () => {
    const { c, svc } = mkC();
    await c.judge({ ...DTO } as never, user);
    await c.judge({ ...DTO, plannedQuestionIds: '11,12' } as never, user);
    await c.judge({ ...DTO, plannedQuestionIds: { 0: 11 } } as never, user);
    for (const call of svc.judgeTraining.mock.calls) {
      expect(call[0].plannedQuestionIds).toBeUndefined();
    }
  });

  // 单题重做（2026-11-06）：@Post 默认透传的是原始 JSON，只认真正的 true。
  it('suppressErrorFixPoints 只认 true 透传 service（非 true 一律 false）', async () => {
    const { c, svc } = mkC();
    await c.judge({ ...DTO, suppressErrorFixPoints: true } as never, user);
    await c.judge({ ...DTO, suppressErrorFixPoints: 1 } as never, user);
    await c.judge({ ...DTO } as never, user);
    expect(svc.judgeTraining.mock.calls.map((call: any[]) => call[0].suppressErrorFixPoints)).toEqual([true, false, false]);
  });
});

describe('TrainingController 解析拉取端点', () => {  const mkController = (service: any) =>
    new TrainingController(service, {} as never, {} as never, {} as never);

  it('getExplanations：ids 逗号分隔字符串 -> 数字数组（空/坏值过滤后由 service 再兜底）', async () => {
    const svc: any = { getExplanations: vi.fn().mockResolvedValue({ explanations: {} }) };
    const c = mkController(svc);
    await c.getExplanations('10,11,abc,');
    expect(svc.getExplanations).toHaveBeenCalledWith([10, 11]);
  });

  it('getExplanations：ids 缺省/空字符串 -> 空数组透传', async () => {
    const svc: any = { getExplanations: vi.fn().mockResolvedValue({ explanations: {} }) };
    const c = mkController(svc);
    await c.getExplanations('');
    expect(svc.getExplanations).toHaveBeenCalledWith([]);
  });

  it('waitForExplanation：透传 questionId 给 service', async () => {
    const svc: any = { waitForExplanation: vi.fn().mockResolvedValue({ explanation: null }) };
    const c = mkController(svc);
    await c.waitForExplanation(10);
    expect(svc.waitForExplanation).toHaveBeenCalledWith(10);
  });
});

describe('TrainingService.markHidden', () => {
  it('题目存在 -> repo.mark(studentId, subjectId, questionId)', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, content: '题面', type: 'choice' }) },
    });
    await mkSvc(deps).markHidden(7, 1, 10);
    expect(deps.hiddenRepo.mark).toHaveBeenCalledWith(7, 1, 10);
  });
  it('题目不存在 -> 404，不调 repo.mark', async () => {
    const deps = mk({ questionsRepo: { findById: vi.fn().mockResolvedValue(null) } });
    await expect(mkSvc(deps).markHidden(7, 1, 999)).rejects.toMatchObject({ status: 404 });
    expect(deps.hiddenRepo.mark).not.toHaveBeenCalled();
  });
});

describe('TrainingService.unmarkHidden', () => {
  it('透传 (studentId, questionId) 给 repo.unmark', async () => {
    const deps = mk();
    await mkSvc(deps).unmarkHidden(7, 10);
    expect(deps.hiddenRepo.unmark).toHaveBeenCalledWith(7, 10);
  });
});

describe('TrainingService.unmarkAllHidden', () => {
  it('透传 studentId 给 repo.unmarkAll', async () => {
    const deps = mk();
    await mkSvc(deps).unmarkAllHidden(7);
    expect(deps.hiddenRepo.unmarkAll).toHaveBeenCalledWith(7);
  });
});

describe('TrainingService.listHidden', () => {
  it('透传 (studentId, subjectId) 给 repo.findAllByStudent', async () => {
    const rows = [{ questionId: 10, questionText: '题面', type: 'choice', kpName: '有理数', markedAt: new Date('2026-09-04') }];
    const deps = mk({ hiddenRepo: { findAllByStudent: vi.fn().mockResolvedValue(rows) } });
    const r = await mkSvc(deps).listHidden(7, 1);
    expect(deps.hiddenRepo.findAllByStudent).toHaveBeenCalledWith(7, 1);
    expect(r).toEqual(rows);
  });
});

describe('TrainingService.getExplanations', () => {
  it('过滤非正整数 id 后透传 explanationCache.readExplanations（只读库，不等待生成）', async () => {
    const deps = mk({
      explanationCache: {
        readExplanations: vi.fn().mockResolvedValue({
          explanations: { 10: '题解' },
          approaches: { 10: '先分析' },
        }),
        waitExplanation: vi.fn(),
      },
    });
    const r = await mkSvc(deps).getExplanations([10, 0, -1, 11]);
    expect(deps.explanationCache.readExplanations).toHaveBeenCalledWith([10, 11]);
    expect(r).toEqual({
      explanations: { 10: '题解' },
      approaches: { 10: '先分析' },
    });
  });
});

describe('TrainingService.waitForExplanation（纯只读库）', () => {
  it('题目不存在/停用 -> 返回 null，不触发生成不写通知', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue(null), findRandomByKpAndType: vi.fn() },
      notificationsRepo: { hasUnreadByQuestion: vi.fn(), create: vi.fn() },
    });
    const r = await mkSvc(deps).waitForExplanation(999);
    expect(r).toEqual({ explanation: null });
    expect(deps.explanationCache.waitExplanation).not.toHaveBeenCalled();
    expect(deps.notificationsRepo.create).not.toHaveBeenCalled();
  });

  it('DB 有解析 -> 返回 trim 后的解析，不等待/不触发、不写通知', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 10, explanation: ' 题解 ' }),
        findRandomByKpAndType: vi.fn(),
      },
      notificationsRepo: { hasUnreadByQuestion: vi.fn(), create: vi.fn() },
    });
    const r = await mkSvc(deps).waitForExplanation(10);
    expect(r).toEqual({ explanation: '题解' });
    expect(deps.explanationCache.waitExplanation).not.toHaveBeenCalled();
    expect(deps.notificationsRepo.create).not.toHaveBeenCalled();
  });

  it('DB 无解析（空串/null）-> 返回 null，不调用 waitExplanation 不写通知', async () => {
    for (const explanation of ['', '   ', null]) {
      const deps = mk({
        questionsRepo: {
          findById: vi.fn().mockResolvedValue({ id: 10, explanation }),
          findRandomByKpAndType: vi.fn(),
        },
        notificationsRepo: { hasUnreadByQuestion: vi.fn(), create: vi.fn() },
      });
      const r = await mkSvc(deps).waitForExplanation(10);
      expect(r).toEqual({ explanation: null });
      expect(deps.explanationCache.waitExplanation).not.toHaveBeenCalled();
      expect(deps.notificationsRepo.create).not.toHaveBeenCalled();
    }
  });
});

// 默认错事务结算（Task 8）：带 uid 的主观题首次提交走 settlement，跳过旧旁路。
describe('TrainingService.judgeTraining — 默认错事务结算', () => {
  const selfAssessResult = {
    isCorrect: false, method: 'self_assess', explanation: '解析文本', needsSelfAssessment: true,
  };

  it('带 sessionUid + 自评题：defaultIncorrect=true 透传，调 submitDefaultIncorrect，跳过 upsertAnswer，响应合并 errorBookId', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(selfAssessResult) },
    });
    const result = await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'B', source: 'targeted',
      sessionUid: 'abc-123', title: '数学专项', questionCount: 3, questionOrder: 2,
    });

    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 100, source: 'targeted', sourceRefId: null, defaultIncorrect: true,
      judgeSessionKey: 'sp:7:abc-123',
    }));
    expect(deps.settlement.submitDefaultIncorrect).toHaveBeenCalledWith({
      studentId: 7, subjectId: 1, questionId: 100, answerText: 'B',
      source: 'targeted', sessionUid: 'abc-123',
      session: { module: 'math_targeted', title: '数学专项', questionCount: 3 },
      questionOrder: 2,
    });
    expect(deps.specialAnswersRepo.upsertAnswer).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ...selfAssessResult, errorBookId: 202 });
  });

  it('不带 sessionUid：defaultIncorrect=false，不调 settlement（旧语义）', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(selfAssessResult) },
    });
    const result = await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'B', source: 'error_practice',
    });
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith(expect.objectContaining({ defaultIncorrect: false }));
    expect(deps.settlement.submitDefaultIncorrect).not.toHaveBeenCalled();
    expect(result).toBe(selfAssessResult);
  });

  it('带 sessionUid 但客观题（needsSelfAssessment 缺省）：不调 settlement，维持旧旁路', async () => {
    const objective = { isCorrect: true, method: 'exact', explanation: null };
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(objective) },
    });
    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'A', source: 'targeted',
      sessionUid: 'abc-obj', questionOrder: 1,
    });
    expect(deps.settlement.submitDefaultIncorrect).not.toHaveBeenCalled();
    expect(deps.specialAnswersRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 101, questionId: 100, answerText: 'A', isCorrect: true,
    }));
  });
});

// 作答记录旁路写入（Task 3，2026-11-01）：judgeTraining 带 sessionUid 时惰性建会话 + 写作答记录。
describe('TrainingService.judgeTraining — special_answer_records 旁路写入', () => {
  const judgeResult = { isCorrect: true, method: 'exact', explanation: null };

  it('带 sessionUid 时判题后写 special_answer_records', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
    });
    const svc = mkSvc(deps);
    const result = await svc.judgeTraining({
      studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'B', source: 'targeted',
      sessionUid: 'abc-123', title: '数学薄弱点训练', questionCount: 3, questionOrder: 1,
    });
    expect(result).toBe(judgeResult);
    expect(deps.specialSessionsRepo.upsertSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionUid: 'abc-123', studentId: 7, subjectId: 1, module: 'math_targeted',
    }));
    expect(deps.specialAnswersRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 101, questionId: 100, answerText: 'B', isCorrect: true,
    }));
  });

  it('带 sessionUid 时判题后写 special_answer_records，analysis 存模型判错原因（不存 explanation）', async () => {
    const judged = { isCorrect: false, method: 'ai', errorType: 'logic', analysis: '第(2)问漏了全等条件', explanation: null };
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judged) },
    });
    const result = await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 1, studentAnswer: '我的证明', source: 'targeted',
      sessionUid: 'abc-analysis', questionOrder: 1,
    });
    expect(result).toBe(judged);
    expect(deps.specialAnswersRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      analysis: '第(2)问漏了全等条件',
    }));
  });

  it('不带 sessionUid 时不写作答记录（向后兼容）', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
    });
    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'B', source: 'targeted',
    });
    expect(deps.specialSessionsRepo.upsertSession).not.toHaveBeenCalled();
    expect(deps.specialAnswersRepo.upsertAnswer).not.toHaveBeenCalled();
  });

  it('写入失败不阻断判题', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
      specialSessionsRepo: {
        upsertSession: vi.fn().mockRejectedValue(new Error('DB down')),
        // 该用例完整替换 repo，需补齐 Task 7 新增的判定桩（默认非 featured）。
        isFeaturedSession: vi.fn().mockResolvedValue(false),
      },
    });
    const result = await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'B', source: 'targeted',
      sessionUid: 'abc-123', questionOrder: 1,
    });
    expect(result).toBe(judgeResult);  // 判题结果照常返回
  });

  it('物理 subjectId=4 映射 module=physics_targeted', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
    });
    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 4, studentAnswer: 'B', source: 'targeted',
      sessionUid: 'abc-456', questionOrder: 1,
    });
    expect(deps.specialSessionsRepo.upsertSession).toHaveBeenCalledWith(expect.objectContaining({
      module: 'physics_targeted', subjectId: 4,
    }));
  });

  it('语文 subjectId=2 映射 module=cn_targeted', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
    });
    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 2, studentAnswer: 'A', source: 'targeted',
      sessionUid: 'abc-cn', questionOrder: 1,
    });
    expect(deps.specialSessionsRepo.upsertSession).toHaveBeenCalledWith(expect.objectContaining({
      module: 'cn_targeted', subjectId: 2,
    }));
  });

  it('英语 subjectId=3 映射 module=en_targeted，不再串到 math_targeted', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
    });
    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 3, studentAnswer: 'B', source: 'targeted',
      sessionUid: 'abc-en', questionOrder: 1,
    });
    expect(deps.specialSessionsRepo.upsertSession).toHaveBeenCalledWith(expect.objectContaining({
      module: 'en_targeted', subjectId: 3,
    }));
  });

  it('道法 subjectId=9 映射 module=politics_targeted（既有缺口一并修）', async () => {
    const deps = mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
    });
    await mkSvc(deps).judgeTraining({
      studentId: 7, questionId: 100, subjectId: 9, studentAnswer: 'C', source: 'targeted',
      sessionUid: 'abc-pol', questionOrder: 1,
    });
    expect(deps.specialSessionsRepo.upsertSession).toHaveBeenCalledWith(expect.objectContaining({
      module: 'politics_targeted', subjectId: 9,
    }));
  });

  // 未作答占位行（2026-11-06）：前端 Task 9 起在首题判题时带上整轮题单。
  describe('plannedQuestionIds — 整轮题单落库', () => {
    const mkJudge = (over: any = {}) => mk({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue(judgeResult) },
      ...over,
    });

    it('按入参顺序只保留存在/在架/同学科的 id 写占位行，且保留原始题单位次（题单里的已答行由 upsertAnswer 写）', async () => {
      const deps = mkJudge({
        questionsRepo: {
          findById: vi.fn(),
          findRandomByKpAndType: vi.fn(),
          // findByIds 只回 is_active=1 的题：999 已下线/不存在 -> 不在结果里
          findByIds: vi.fn().mockResolvedValue([
            { id: 11, subject_id: 1 },
            { id: 13, subject_id: 1 },
            { id: 14, subject_id: 4 }, // 别的学科
          ]),
        },
      });
      await mkSvc(deps).judgeTraining({
        studentId: 7, questionId: 11, subjectId: 1, studentAnswer: 'B', source: 'targeted',
        sessionUid: 'uid-1', questionCount: 4, questionOrder: 1,
        plannedQuestionIds: [11, 999, 13, 14],
      });

      expect(deps.questionsRepo.findByIds).toHaveBeenCalledWith([11, 999, 13, 14]);
      // 999 占住第 2 位：13 必须是 order 3，不能被压缩成 2（upsertAnswer 的
      // ON DUPLICATE KEY UPDATE 不重写 question_order，错了就永久错）。
      expect(deps.specialAnswersRepo.ensurePlannedQuestions).toHaveBeenCalledWith(101, [
        { questionId: 11, order: 1 },
        { questionId: 13, order: 3 },
      ]);
    });

    it('不传 plannedQuestionIds（旧客户端）-> 不查题、不写占位行，判题与作答记录照旧', async () => {
      const deps = mkJudge();
      await mkSvc(deps).judgeTraining({
        studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'B', source: 'targeted',
        sessionUid: 'uid-2', questionOrder: 1,
      });
      expect(deps.questionsRepo.findByIds).not.toHaveBeenCalled();
      expect(deps.specialAnswersRepo.ensurePlannedQuestions).not.toHaveBeenCalled();
      expect(deps.specialAnswersRepo.upsertAnswer).toHaveBeenCalled();
    });

    it('题单里的 id 全部失效（都下线/别学科）-> 不写占位行（空集合非错误）', async () => {
      const deps = mkJudge({
        questionsRepo: {
          findById: vi.fn(), findRandomByKpAndType: vi.fn(),
          findByIds: vi.fn().mockResolvedValue([]),
        },
      });
      await mkSvc(deps).judgeTraining({
        studentId: 7, questionId: 100, subjectId: 1, studentAnswer: 'B', source: 'targeted',
        sessionUid: 'uid-3', questionOrder: 1, plannedQuestionIds: [999],
      });
      expect(deps.specialAnswersRepo.ensurePlannedQuestions).not.toHaveBeenCalled();
    });

    it('占位行写入抛错（尽力而为）-> 作答记录已写、判题结果照常返回', async () => {
      const deps = mkJudge({
        questionsRepo: {
          findById: vi.fn(), findRandomByKpAndType: vi.fn(),
          findByIds: vi.fn().mockResolvedValue([{ id: 11, subject_id: 1 }, { id: 12, subject_id: 1 }]),
        },
        specialAnswersRepo: {
          upsertAnswer: vi.fn().mockResolvedValue(undefined),
          upsertSpecialAnswer: vi.fn(),
          ensurePlannedQuestions: vi.fn().mockRejectedValue(new Error('db down')),
        },
      });
      const result = await mkSvc(deps).judgeTraining({
        studentId: 7, questionId: 11, subjectId: 1, studentAnswer: 'B', source: 'targeted',
        sessionUid: 'uid-4', questionCount: 2, questionOrder: 1,
        plannedQuestionIds: [11, 12],
      });
      expect(result).toBe(judgeResult);
      expect(deps.specialAnswersRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 101, questionId: 11, answerText: 'B',
      }));
    });
  });
});

// 专项会话完成端点（Task 9）：按 uid + student 置 completed_at，0 行一律 404/1002。
describe('TrainingService.completeSpecialSession', () => {
  it('按 uid+student 置 completed_at，成功回 {completed:true}', async () => {
    const deps = mk();
    deps.specialSessionsRepo.markCompletedByUid.mockResolvedValue(1);
    const r = await mkSvc(deps).completeSpecialSession('u-1', 2);
    expect(deps.specialSessionsRepo.markCompletedByUid).toHaveBeenCalledWith('u-1', 2);
    expect(r).toEqual({ completed: true });
  });

  it('未命中（0 行）抛 404/1002', async () => {
    const deps = mk();
    deps.specialSessionsRepo.markCompletedByUid.mockResolvedValue(0);
    await expect(mkSvc(deps).completeSpecialSession('nope', 2)).rejects.toMatchObject({
      status: 404,
      response: { code: 1002 },
    });
  });
});

describe('TrainingController.completeSpecialSession — 专项会话完成端点', () => {
  const user = { sub: 7, role: 'student' } as any;

  it('透传 sessionUid + JWT 学生 id 给 service，返回 service 结果', async () => {
    const svc: any = { completeSpecialSession: vi.fn().mockResolvedValue({ completed: true }) };
    const c = new TrainingController(svc, {} as never, {} as never, {} as never);
    const res = await c.completeSpecialSession('uid-abc', user);
    expect(svc.completeSpecialSession).toHaveBeenCalledWith('uid-abc', 7);
    expect(res).toEqual({ completed: true });
  });
});

describe('TrainingService.getAnswers — 打印带答案', () => {
  it('每题恒回一条；空答案回空串，思路/解析缺失回 null', async () => {
    const deps = mk({
      questionsRepo: {
        findAnswersByIds: vi.fn().mockResolvedValue([
          { id: 11, answer: 'C', approach: '思路A', explanation: '解析A' },
          { id: 12, answer: '', approach: null, explanation: null },
        ]),
      },
    });
    const r = await mkSvc(deps).getAnswers([11, 12, 13]);
    expect(r).toEqual([
      { questionId: 11, answer: 'C', approach: '思路A', explanation: '解析A' },
      { questionId: 12, answer: '', approach: null, explanation: null },
      { questionId: 13, answer: '', approach: null, explanation: null },
    ]);
    expect(deps.questionsRepo.findAnswersByIds).toHaveBeenCalledWith([11, 12, 13]);
  });
});

describe('TrainingController.getTargetedAnswers — 打印带答案', () => {
  const makeController = (answers: any[]) => {
    const svc: any = { getAnswers: vi.fn().mockResolvedValue(answers) };
    return {
      controller: new TrainingController(svc, {} as never, {} as never, {} as never),
      svc,
    };
  };

  it('去重后透传题号，返回 { answers }', async () => {
    const { controller, svc } = makeController([{ questionId: 11, answer: 'C' }]);
    const r = await controller.getTargetedAnswers({ questionIds: [11, 11] });
    expect(svc.getAnswers).toHaveBeenCalledWith([11]);
    expect(r).toEqual({ answers: [{ questionId: 11, answer: 'C' }] });
  });

  it('空数组 / 非整数 / 超 50 个 → 400，且不调 service', async () => {
    const { controller, svc } = makeController([]);
    await expect(controller.getTargetedAnswers({ questionIds: [] })).rejects.toThrow('不能为空');
    await expect(controller.getTargetedAnswers({ questionIds: [1, '2'] })).rejects.toThrow('正整数');
    await expect(
      controller.getTargetedAnswers({ questionIds: Array.from({ length: 51 }, (_, i) => i + 1) }),
    ).rejects.toThrow('最多 50');
    expect(svc.getAnswers).not.toHaveBeenCalled();
  });
});

describe('TrainingService 按题型清单/计数', () => {
  it('listPaperTypePapers 把仓储 snake_case 映射成前端 camelCase', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperTypePapers: vi.fn().mockResolvedValue([{
          id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
          year: 2026, exam_type: '期中', district: '海淀', available_count: 30,
        }]),
      },
    });
    const res = await mkSvc(deps).listPaperTypePapers(7, 9);
    expect(res.papers).toEqual([{
      id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
      year: 2026, examType: '期中', district: '海淀', availableCount: 30,
    }]);
  });

  it('countPaperTypeQuestions 汇总 total', async () => {
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        countPaperTypeQuestions: vi.fn().mockResolvedValue([
          { type: 'choice', count: 10 },
          { type: 'true_false', count: 21 },
        ]),
      },
    });
    const res = await mkSvc(deps).countPaperTypeQuestions(7, 9, [433]);
    expect(res).toEqual({ counts: { choice: 10, true_false: 21 }, total: 31 });
  });

  it('countPaperTypeQuestions 含无效试卷 -> 400，且不跑计数查询', async () => {
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        countPaperTypeQuestions: vi.fn().mockResolvedValue([]),
      },
    });
    await expect(mkSvc(deps).countPaperTypeQuestions(7, 9, [433, 999]))
      .rejects.toThrow('paperIds 含无效试卷');
    expect(deps.questionsRepo.countPaperTypeQuestions).not.toHaveBeenCalled();
  });
});

describe('TrainingService.startPaperTypePractice', () => {
  const q = (id: number, over: Record<string, unknown> = {}) => ({
    id, subject_id: 9, type: 'true_false', difficulty: 2, content: `题${id}`,
    options: null, answer: '对', explanation: null, approach: null,
    material_text: null, material_url: null, source: '2026 海淀 初三 期中',
    is_active: 1, created_at: new Date(), question_no: id, sub_no: 0, ...over,
  });

  it('去重、按档位建 training_session（ref_type=paper_type），题单不带答案', async () => {
    const rows = Array.from({ length: 21 }, (_, i) => q(i + 1));
    rows.push(q(1)); // 跨卷重复
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433, 862, 1096]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue(rows),
      },
    });
    const res = await mkSvc(deps).startPaperTypePractice({
      studentId: 7, subjectId: 9, paperIds: [433, 862, 1096],
      types: ['true_false'], enabledTiers: ['1', '3', '5', '10'],
    });

    expect(res.questions).toHaveLength(21);
    expect(res.sessionId).toBe(101);
    expect((res.questions[0] as any).answer).toBeUndefined();
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith({
      student_id: 7, task_code: 'politics_targeted', subject_id: 9,
      tier_key: '10', expected_count: 21, ref_type: 'paper_type', ref_id: null,
    });
  });

  it('paperIds 不属于该学科 -> 400', async () => {
    const deps = mk({
      questionsRepo: { findExistingPaperIds: vi.fn().mockResolvedValue([433]) },
    });
    await expect(mkSvc(deps).startPaperTypePractice({
      studentId: 7, subjectId: 9, paperIds: [433, 999],
      types: ['true_false'], enabledTiers: ['1'],
    })).rejects.toThrow('paperIds 含无效试卷');
  });

  it('0 题 / 超 300 题 / 无可用档位都 400', async () => {
    const base = {
      studentId: 7, subjectId: 9, paperIds: [433], types: ['true_false'],
    };
    const empty = mk({
      questionsRepo: { findExistingPaperIds: vi.fn().mockResolvedValue([433]) },
    });
    await expect(mkSvc(empty).startPaperTypePractice({ ...base, enabledTiers: ['1'] }))
      .rejects.toThrow('所选试卷与题型暂无可用题目');

    const tooMany = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue(
          Array.from({ length: 301 }, (_, i) => q(i + 1)),
        ),
      },
    });
    await expect(mkSvc(tooMany).startPaperTypePractice({ ...base, enabledTiers: ['1'] }))
      .rejects.toThrow('本次题单超过 300 题');

    const noTier = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue([q(1), q(2)]),
      },
    });
    await expect(mkSvc(noTier).startPaperTypePractice({ ...base, enabledTiers: ['3', '5'] }))
      .rejects.toThrow('可练题数不足以匹配任何已开启档位');
  });

  it('建会话失败不阻断：sessionId=null，题单照常返回', async () => {
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue([q(1)]),
      },
      trainingSessionsRepo: { create: vi.fn().mockRejectedValue(new Error('db down')) },
    });
    const res = await mkSvc(deps).startPaperTypePractice({
      studentId: 7, subjectId: 9, paperIds: [433],
      types: ['true_false'], enabledTiers: ['1'],
    });
    expect(res.sessionId).toBeNull();
    expect(res.questions).toHaveLength(1);
  });
});

describe('TrainingService.countPaperSectionQuestions', () => {
  it('聚合 counts 与 total', async () => {
    const deps = mk({ questionsRepo: {
      findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
      countPaperSectionQuestions: vi.fn().mockResolvedValue([{ block: 'basic', count: 3 }]),
    }});
    const svc = mkSvc(deps);
    const res = await svc.countPaperSectionQuestions(7, 2, [1722]);
    expect(res).toEqual({ counts: { basic: 3 }, total: 3 });
  });
  it('paperIds 含无效卷 → 400', async () => {
    const deps = mk({ questionsRepo: { findExistingPaperIds: vi.fn().mockResolvedValue([]) }});
    const svc = mkSvc(deps);
    await expect(svc.countPaperSectionQuestions(7, 2, [999])).rejects.toThrow('paperIds 含无效试卷');
  });
});

describe('TrainingService.startPaperSectionPractice', () => {
  const q = (id: number) => ({ id, content: 't', type: 'choice', options: null,
    material_text: null, material_url: null, sub_no: 0, source: null, subject_id: 2, question_no: id });
  it('空题池 → 400', async () => {
    const deps = mk({ questionsRepo: {
      findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
      findPaperSectionQuestions: vi.fn().mockResolvedValue([]),
    }});
    await expect(mkSvc(deps).startPaperSectionPractice({
      studentId: 7, subjectId: 2, paperIds: [1722], blocks: ['basic'], enabledTiers: ['3'],
    })).rejects.toThrow('所选试卷与板块暂无可用题目');
  });
  it('>300 → 400', async () => {
    const deps = mk({ questionsRepo: {
      findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
      findPaperSectionQuestions: vi.fn().mockResolvedValue(Array.from({ length: 301 }, (_, i) => q(i + 1))),
    }});
    await expect(mkSvc(deps).startPaperSectionPractice({
      studentId: 7, subjectId: 2, paperIds: [1722], blocks: ['basic'], enabledTiers: ['10'],
    })).rejects.toThrow('本次题单超过 300 题');
  });
  it('建会话失败不阻断，sessionId=null', async () => {
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
        findPaperSectionQuestions: vi.fn().mockResolvedValue([q(1), q(2), q(3)]),
      },
      trainingSessionsRepo: { create: vi.fn().mockRejectedValue(new Error('db down')) },
    });
    const res = await mkSvc(deps).startPaperSectionPractice({
      studentId: 7, subjectId: 2, paperIds: [1722], blocks: ['basic'], enabledTiers: ['3'],
    });
    expect(res.questions).toHaveLength(3);
    expect(res.sessionId).toBeNull();
  });
});
