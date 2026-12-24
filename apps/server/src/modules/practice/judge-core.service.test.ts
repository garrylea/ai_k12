import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JudgeCoreService, compareAnswer, multiChoiceScore, subjectiveJudgeMode, judgmentQuestionTypeFor } from './judge-core.service';
import type { QuestionsRepository } from '../../database/repositories/questions.repo.js';
import type { MainErrorBooksRepository } from '../../database/repositories/main-error-books.repo.js';
import type { QuestionSelfAssessmentsRepository } from '../../database/repositories/question-self-assessments.repo.js';

const mk = (overrides: any = {}) => ({
  questionsRepo: {
    findById: vi.fn().mockResolvedValue(null),
    findByContentHash: vi.fn().mockResolvedValue(null),
    findOrCreate: vi.fn(),
    deleteById: vi.fn(),
  },
  mainErrorRepo: {
    create: vi.fn().mockResolvedValue(42),
    findUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(null),
    findUnclearedByStudentQuestion: vi.fn().mockResolvedValue(null),
    clearUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(0),
    clearUnclearedByStudentQuestion: vi.fn().mockResolvedValue(0),
  },
  structuring: { structure: vi.fn() },
  judgment: { judge: vi.fn() },
  explanationCache: { ensureExplanation: vi.fn() },
  // 判题体系重构（2026-09-09）新增第 6 参（recordSelfAssessment 用）
  selfAssessRepo: { create: vi.fn().mockResolvedValue(1) },
  // Task 10 新增第 7 参：错题订正发分（error_fix）
  pointsService: { award: vi.fn().mockResolvedValue({ pointsAwarded: 3 }), todayKey: vi.fn(() => '2026-09-17') },
  // 埋点 Phase 1B 新增第 8 参：掌握度回写（fire-and-forget）
  masteryService: {
    recordFromJudge: vi.fn().mockResolvedValue(undefined),
    recordFromSelfAssessment: vi.fn().mockResolvedValue(undefined),
  },
  // Task 9 新增第 10 参：整篇素材读取（默认读不到，只保留题内 material_text）
  materialDoc: { getText: vi.fn().mockResolvedValue(null) },
  // Task 5 新增第 11 参：判题模式分流（默认未接线 = 自评）
  judgeMode: undefined as any,
  // 第 12 参：作答图片归属查询（默认不传）
  filesRepo: undefined as any,
  ...overrides,
});

/** 判题模式 mock：默认本地可用。 */
const mkJudgeMode = (overrides: any = {}) => ({
  resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: true }),
  cloudAllowed: vi.fn().mockResolvedValue(false),
  markDegraded: vi.fn(),
  invalidateLocal: vi.fn(),
  ...overrides,
});

/** 显式自评模式 mock（不再依赖「省略 judgeMode」的默认值）。 */
const mkSelfAssessMode = () => mkJudgeMode({
  resolve: vi.fn().mockResolvedValue({ mode: 'self_assess', cloudConfigured: false }),
});

const mkSvc = (deps: ReturnType<typeof mk>) =>
  new JudgeCoreService(deps.questionsRepo, deps.mainErrorRepo, deps.structuring, deps.judgment as any, deps.explanationCache as any, deps.selfAssessRepo as any, deps.pointsService as any, deps.masteryService as any, undefined, deps.materialDoc as any, (deps as any).judgeMode, (deps as any).filesRepo);

describe('JudgeCoreService.judgeQuestion', () => {
  it('choice 命中 -> exact 比对，答错入错题本（source 透传）', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 10, type: 'choice', answer: 'A', options: '[{"label":"A","isCorrect":true}]' }),
        findByContentHash: vi.fn(),
        findOrCreate: vi.fn(),
        deleteById: vi.fn(),
      },
    });
    const svc = mkSvc(deps);
    const r = await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'B', source: 'targeted' });
    expect(r.isCorrect).toBe(false);
    expect(r.method).toBe('exact');
    // 客观题也要带标准答案：结果页给错题直接显示「正确答案：A」（2026-12-01）
    expect(r.referenceAnswer).toBe('A');
    // 答错不发分：pointsAwarded=0，无 awardReason，award 根本不被调用（Task 10 契约）
    expect(r.pointsAwarded).toBe(0);
    expect(r.awardReason).toBeUndefined();
    expect(deps.pointsService.award).not.toHaveBeenCalled();
    expect(deps.mainErrorRepo.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'targeted', question_id: 10, source_ref_id: null }));
    expect(deps.judgment.judge).not.toHaveBeenCalled();
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('答对 -> clearUnclearedByStudentQuestionId（不限 source 清零）', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 10, type: 'choice', answer: 'A', options: '[{"label":"A","isCorrect":true}]' }),
        findByContentHash: vi.fn(),
        findOrCreate: vi.fn(),
        deleteById: vi.fn(),
      },
    });
    const svc = mkSvc(deps);
    const r = await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'error_practice' });
    expect(r.isCorrect).toBe(true);
    expect(deps.mainErrorRepo.clearUnclearedByStudentQuestionId).toHaveBeenCalledWith(1, 10);
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('题目不存在 -> 400（训练题必来自题库）', async () => {
    const deps = mk();
    const svc = mkSvc(deps);
    await expect(svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 999, studentAnswer: 'x', source: 'targeted' }))
      .rejects.toMatchObject({ status: 400 });
  });

  it('freeform 题照常判题（2026-11-14 隔离解除）', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 30, source: 'freeform', type: 'choice', answer: 'A', options: null }),
        findByContentHash: vi.fn(),
        findOrCreate: vi.fn(),
        deleteById: vi.fn(),
      },
    });
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 1, questionId: 30, studentAnswer: 'A', source: 'error_practice',
    });
    expect(r.isCorrect).toBe(true);
  });

  it('freeform 空答案题仍走 unanswered 守卫（不判错、不发分）', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 32, source: 'freeform', type: 'short_answer', answer: '', options: null }),
        findByContentHash: vi.fn(),
        findOrCreate: vi.fn(),
        deleteById: vi.fn(),
      },
    });
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 1, questionId: 32, studentAnswer: 'x', source: 'error_practice',
    });
    expect(r.isCorrect).toBeNull();
    expect(r.method).toBe('unanswered');
    expect(r.pointsAwarded).toBe(0);
  });

  it('非 freeform 题照常判题（守卫只拦 freeform）', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 31, source: 'practice', type: 'choice', answer: 'A', options: null }),
        findByContentHash: vi.fn(),
        findOrCreate: vi.fn(),
        deleteById: vi.fn(),
      },
    });
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 1, questionId: 31, studentAnswer: 'A', source: 'targeted',
    });
    expect(r.isCorrect).toBe(true);
  });

  const subjectQuestion = (subjectId: number, type: string, answer: string) => ({
    questionsRepo: {
      findById: vi.fn().mockResolvedValue({ id: 30, subject_id: subjectId, type, answer, options: null }),
      findByContentHash: vi.fn(),
      findOrCreate: vi.fn(),
      deleteById: vi.fn(),
    },
  });

  it('化学填空：归一化相等 -> exact 判对，不进自评', async () => {
    const deps = mk(subjectQuestion(5, 'fill_blank', 'CO2'));
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 5, questionId: 30, studentAnswer: ' co2 ', source: 'targeted',
    });
    expect(r.isCorrect).toBe(true);
    expect(r.method).toBe('exact');
    expect(r.needsSelfAssessment).toBeUndefined();
  });

  it('化学填空：不等 -> self_assess（不调 AI）', async () => {
    const deps = mk(subjectQuestion(5, 'fill_blank', 'CO2'));
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 5, questionId: 30, studentAnswer: 'O2', source: 'targeted',
    });
    expect(r.isCorrect).toBeNull();
    expect(r.method).toBe('self_assess');
    expect(r.needsSelfAssessment).toBe(true);
    expect(r.referenceAnswer).toBe('CO2');
    expect(deps.judgment.judge).not.toHaveBeenCalled();
  });

  it('物理计算题：不等 -> self_assess（不调 AI）', async () => {
    const deps = mk(subjectQuestion(4, 'calculation', '0.5A'));
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 4, questionId: 30, studentAnswer: '1A', source: 'exam',
    });
    expect(r.method).toBe('self_assess');
    expect(deps.judgment.judge).not.toHaveBeenCalled();
  });

  it('语文填空：归一化相等 -> exact 短路（2026-12-13 起不抢在自评前）', async () => {
    const deps = mk(subjectQuestion(2, 'fill_blank', '春风又绿江南岸'));
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 2, questionId: 30, studentAnswer: '春风又绿江南岸', source: 'targeted',
    });
    expect(r.method).toBe('exact');
    expect(r.isCorrect).toBe(true);
    expect(deps.judgment.judge).not.toHaveBeenCalled();
  });

  it('数学填空不等 -> 按模式调本地判题（judgeMode=local）', async () => {
    const deps = mk({ ...subjectQuestion(1, 'fill_blank', '2/3'), judgeMode: mkJudgeMode() });
    deps.judgment.judge.mockResolvedValue({ isCorrect: true, errorType: null });
    const r = await mkSvc(deps).judgeQuestion({
      studentId: 1, subjectId: 1, questionId: 30, studentAnswer: '0.66', source: 'targeted',
    });
    expect(deps.judgment.judge).toHaveBeenCalledWith(expect.anything(), { prefer: 'local', allowFallback: false });
    expect(r.method).toBe('ai');
  });
});

describe('judgeQuestion 按会话模式分流与降级（Task 5）', () => {
  it('模型模式：fill_blank 归一化不等 -> 调本地判题', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'fill_blank', answer: '2/3', options: null, subject_id: 1, content: 'q', explanation: '' }) },
      judgeMode: mkJudgeMode({ resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: true }) }),
      judgment: { judge: vi.fn().mockResolvedValue({ isCorrect: true, errorType: null }) },
    });
    const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '0.666', source: 'targeted' });
    expect(r.isCorrect).toBe(true);
    expect(r.method).toBe('ai');
    expect(deps.judgment.judge).toHaveBeenCalledWith(expect.anything(), { prefer: 'local', allowFallback: false });
  });

  it('模型失败且云端不可用 -> 降级自评，不抛 503', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: '参考答案', options: null, subject_id: 2, content: 'q', explanation: '解析' }) },
      judgeMode: mkJudgeMode({
        resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: false }),
        cloudAllowed: vi.fn().mockResolvedValue(false),
      }),
      judgment: { judge: vi.fn().mockRejectedValue(new Error('local down')) },
    });
    const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 2, questionId: 10, studentAnswer: '我的答案', source: 'targeted', judgeSessionKey: 'sp:1:u' });
    expect(r.isCorrect).toBeNull();
    expect(r.method).toBe('self_assess');
    expect(r.needsSelfAssessment).toBe(true);
    expect(r.referenceAnswer).toBe('参考答案');
    expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'self_assess');
  });

  it('本地失败但云端已同意 -> 切云端成功，会话标记 cloud', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'fill_blank', answer: '答案', options: null, subject_id: 1, content: 'q', explanation: '' }) },
      judgeMode: mkJudgeMode({
        resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: true }),
        cloudAllowed: vi.fn().mockResolvedValue(true),
      }),
      judgment: { judge: vi.fn()
        .mockRejectedValueOnce(new Error('local down'))
        .mockResolvedValueOnce({ isCorrect: false, errorType: 'missing' }) },
    });
    const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '错', source: 'targeted', judgeSessionKey: 'sp:1:u' });
    expect(r.isCorrect).toBe(false);
    expect(deps.judgeMode.invalidateLocal).toHaveBeenCalledWith(1);
    expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'cloud');
  });

  it('mode=cloud 成功 -> 调云端判题并返回 ai', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: '答案', options: null, subject_id: 1, content: 'q', explanation: '' }) },
      judgeMode: mkJudgeMode({ resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }) }),
      judgment: { judge: vi.fn().mockResolvedValue({ isCorrect: true, errorType: null }) },
    });
    const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '我的答案', source: 'targeted', judgeSessionKey: 'sp:1:u' });
    expect(r.isCorrect).toBe(true);
    expect(r.method).toBe('ai');
    expect(deps.judgment.judge).toHaveBeenCalledWith(expect.anything(), { prefer: 'cloud', allowFallback: false });
  });

  it('mode=cloud 失败 -> 降级自评，会话标记 self_assess', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: '答案', options: null, subject_id: 1, content: 'q', explanation: '' }) },
      judgeMode: mkJudgeMode({ resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }) }),
      judgment: { judge: vi.fn().mockRejectedValue(new Error('cloud down')) },
    });
    const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '我的答案', source: 'targeted', judgeSessionKey: 'sp:1:u' });
    expect(r.method).toBe('self_assess');
    expect(r.needsSelfAssessment).toBe(true);
    expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'self_assess');
  });

  it('本地失败且云端已同意但云端也失败 -> 降级自评并标记 self_assess', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'fill_blank', answer: '答案', options: null, subject_id: 1, content: 'q', explanation: '' }) },
      judgeMode: mkJudgeMode({
        resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: true }),
        cloudAllowed: vi.fn().mockResolvedValue(true),
      }),
      judgment: { judge: vi.fn().mockRejectedValue(new Error('both down')) },
    });
    const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '错', source: 'targeted', judgeSessionKey: 'sp:1:u' });
    expect(r.method).toBe('self_assess');
    expect(deps.judgeMode.invalidateLocal).toHaveBeenCalledWith(1);
    expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'self_assess');
    expect(deps.judgment.judge).toHaveBeenCalledTimes(2);
  });

  it('降级自评 + defaultIncorrect=true：回 isCorrect=false，不走 finishJudge（掌握度交结算）', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: '参考答案', options: null, subject_id: 1, content: 'q', explanation: '' }) },
      judgeMode: mkJudgeMode({
        resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: false }),
        cloudAllowed: vi.fn().mockResolvedValue(false),
      }),
      judgment: { judge: vi.fn().mockRejectedValue(new Error('local down')) },
    });
    const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '我的答案', source: 'targeted', defaultIncorrect: true });
    expect(r.isCorrect).toBe(false);
    expect(r.needsSelfAssessment).toBe(true);
    expect(deps.masteryService.recordFromJudge).not.toHaveBeenCalled();
  });

  it('精确题（choice）不触发模式解析', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'choice', answer: 'A', options: null, subject_id: 1, content: 'q', explanation: '' }) },
      judgeMode: mkJudgeMode(),
    });
    await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'targeted' });
    expect(deps.judgeMode.resolve).not.toHaveBeenCalled();
  });
});

describe('judgeQuestion 材料注入（material_url 指向素材文件，Task 9）', () => {
  // 语文/物化道的非客观题一律早退自评（不调 judgment），拿不到 judgment.judge 的入参，
  // 故用数学填空「归一化不等」落到路由 2 AI 判定来断言 material 的拼装。
  const materialQ = {
    id: 1, subject_id: 1, type: 'fill_blank', content: '题', answer: '2/3',
    material_text: '题中素材', material_url: 'materials/chinese/a/content.md',
  };
  const mkDeps = (getText: any) => mk({
    materialDoc: { getText },
    judgeMode: mkJudgeMode(),
    questionsRepo: {
      findById: vi.fn().mockResolvedValue(materialQ),
      findByContentHash: vi.fn(), findOrCreate: vi.fn(), deleteById: vi.fn(),
    },
    judgment: { judge: vi.fn().mockResolvedValue({ isCorrect: true, errorType: null }) },
  });
  const judge = (svc: JudgeCoreService) =>
    svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 1, studentAnswer: '0.66', source: 'targeted' });

  it('material_url 存在时把文章拼进 judgment.material', async () => {
    const deps = mkDeps(vi.fn().mockResolvedValue('## 醉翁亭记'));
    await judge(mkSvc(deps));
    expect(deps.materialDoc.getText).toHaveBeenCalledWith('materials/chinese/a/content.md');
    expect(deps.judgment.judge.mock.calls[0][0].material).toContain('## 醉翁亭记');
    expect(deps.judgment.judge.mock.calls[0][0].material).toContain('题中素材');
  });

  it('素材读不到（null）时只保留题内 material_text，判题照常', async () => {
    const deps = mkDeps(vi.fn().mockResolvedValue(null));
    await judge(mkSvc(deps));
    expect(deps.judgment.judge.mock.calls[0][0].material).toBe('题中素材');
  });

  it('material_url 为空时不去读文件，material 只剩题内材料', async () => {
    const deps = mkDeps(vi.fn().mockResolvedValue(null));
    deps.questionsRepo.findById = vi.fn().mockResolvedValue({ ...materialQ, material_url: null });
    await judge(mkSvc(deps));
    expect(deps.materialDoc.getText).toHaveBeenCalledWith(null);
    expect(deps.judgment.judge.mock.calls[0][0].material).toBe('题中素材');
  });
});

/** 构造带 mock 依赖的 JudgeCoreService（capabilities 不会被 self_assess 路径触达，占位即可）。 */
function makeService(overrides: Partial<Record<'questions' | 'mainError' | 'selfAssess' | 'points' | 'mastery' | 'events' | 'explanationCache' | 'judgeMode', any>> = {}) {
  const questions = overrides.questions ?? {
    findById: vi.fn(async () => null),
  };
  const mainError = overrides.mainError ?? {
    findUnclearedByStudentQuestionId: vi.fn(async () => null),
    create: vi.fn(async () => 101),
    clearUnclearedByStudentQuestionId: vi.fn(async () => 0),
  };
  const selfAssess = overrides.selfAssess ?? { create: vi.fn(async () => 1) };
  const pointsService = overrides.points ?? { award: vi.fn(async () => ({ pointsAwarded: 3 })), todayKey: vi.fn(() => '2026-09-17') };
  const masteryService = overrides.mastery ?? {
    recordFromJudge: vi.fn(async () => undefined),
    recordFromSelfAssessment: vi.fn(async () => undefined),
  };
  // 埋点 Phase 2 新增第 9 参：行为事件流（fire-and-forget）
  const events = overrides.events ?? { track: vi.fn() };
  const explanationCache = overrides.explanationCache ?? { ensureExplanation: vi.fn() };
  const svc = new JudgeCoreService(
    questions as unknown as QuestionsRepository,
    mainError as unknown as MainErrorBooksRepository,
    {} as any, // QuestionStructuringCapability（self_assess 路径不触达）
    {} as any, // JudgmentCapability（self_assess 路径不触达）
    explanationCache as any, // ExplanationCacheService（判错触发解析缓存）
    selfAssess as unknown as QuestionSelfAssessmentsRepository,
    pointsService as any, // PointsService（Task 10 错题订正发分）
    masteryService as any, // MasteryService（埋点 Phase 1B 掌握度回写）
    events as any, // EventsService（埋点 Phase 2 行为事件流）
    undefined, // MaterialDocService（Task 9 第 10 参）
    overrides.judgeMode, // JudgeModeService（Task 5 第 11 参）
    (overrides as any).filesRepo, // UploadedFilesRepository（第 12 参）
  );
  return { svc, questions, mainError, selfAssess, pointsService, masteryService, events, explanationCache };
}

const q = (type: string, answer = 'B', explanation: string | null = '解析文本') => ({
  id: 10, type, answer, explanation, options: null, content: '题面', subject_id: 1,
});

afterEach(() => { delete process.env.JUDGE_SUBJECTIVE_MODE; });

describe('subjectiveJudgeMode', () => {
  it('默认 self_assess；JUDGE_SUBJECTIVE_MODE=ai 切回', () => {
    delete process.env.JUDGE_SUBJECTIVE_MODE;
    expect(subjectiveJudgeMode()).toBe('self_assess');
    process.env.JUDGE_SUBJECTIVE_MODE = 'ai';
    expect(subjectiveJudgeMode()).toBe('ai');
  });
});

describe('judgeQuestion 四路由（self_assess 模式）', () => {
  it('short_answer：不判对错，返回 needsSelfAssessment + 参考答案/解析，不写错题本', async () => {
    const { svc, mainError } = makeService({
      questions: { findById: vi.fn(async () => q('short_answer', '过程…结果 x=3')) },
      judgeMode: mkSelfAssessMode(),
    });
    const out = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: 'x=3', source: 'targeted' });
    expect(out).toMatchObject({ questionId: 10, isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '过程…结果 x=3', explanation: '解析文本' });
    expect(mainError.create).not.toHaveBeenCalled();
    expect(mainError.clearUnclearedByStudentQuestionId).not.toHaveBeenCalled();
  });

  it('proof 同样早退；calculation 走 fill_blank 同款归一化比对', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => q('calculation', '3')) },
    });
    const out = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: '3', source: 'targeted' });
    expect(out).toMatchObject({ isCorrect: true, method: 'exact' });
  });

  it('short_answer + judgeMode=local：走模型判定（mock judgment）', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => q('short_answer')) },
      judgeMode: mkJudgeMode(),
    });
    // 动态替换 judgment capability（构造时传了 {}，运行时挂上）
    (svc as any).judgment = { judge: vi.fn(async () => ({ isCorrect: true, errorType: null })) };
    const out = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: 'ans', source: 'targeted' });
    expect(out).toMatchObject({ isCorrect: true, method: 'ai' });
    expect((svc as any).judgment.judge).toHaveBeenCalledWith(
      expect.objectContaining({ questionType: 'short_answer' }),
      { prefer: 'local', allowFallback: false },
    );
  });

  it('short_answer 判错：模型 analysis 透传到 JudgeOutput；判对时忽略 analysis', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => q('short_answer')) },
      judgeMode: mkJudgeMode(),
    });
    (svc as any).judgment = {
      judge: vi.fn(async () => ({ isCorrect: false, errorType: 'missing', analysis: '第(2)问只写结论未说明理由' })),
    };
    const wrong = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: '45°', source: 'targeted' });
    expect(wrong).toMatchObject({ isCorrect: false, method: 'ai', errorType: 'missing', analysis: '第(2)问只写结论未说明理由' });

    // 判对：即使模型顺手回了 analysis，也不下发给学生
    (svc as any).judgment = {
      judge: vi.fn(async () => ({ isCorrect: true, errorType: null, analysis: '依据正确' })),
    };
    const right = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: 'ans', source: 'targeted' });
    expect(right.isCorrect).toBe(true);
    expect(right.analysis ?? null).toBeNull();
  });

  it('calculation 归一化不等（0.5 vs 1/2）-> 交模型复核，questionType=calculation', async () => {
    // 归一后 '0.5' vs '1/2' 不等（路由 1b 不命中），交模型复核等价性
    //（0.5 与 1/2 数值相等，AI 判对是合理转换，非 exact 误判错）。
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => q('calculation', '1/2')) },
      judgeMode: mkJudgeMode(),
    });
    (svc as any).judgment = { judge: vi.fn(async () => ({ isCorrect: true, errorType: null })) };
    const out = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: '0.5', source: 'targeted' });
    expect(out).toMatchObject({ isCorrect: true, method: 'ai' });
    expect((svc as any).judgment.judge).toHaveBeenCalledWith(
      expect.objectContaining({ questionType: 'calculation', standardAnswer: '1/2', studentAnswer: '0.5' }),
      { prefer: 'local', allowFallback: false },
    );
  });
});

describe('judgeQuestion 路由 1c defaultIncorrect（默认错交事务结算）', () => {
  const subjQ = { id: 5034, subject_id: 1, type: 'short_answer', answer: '参考答案', explanation: '解析文本', options: null, content: '题面' };
  const input = (defaultIncorrect?: boolean) => ({
    studentId: 2, subjectId: 1, questionId: 5034, studentAnswer: 'x',
    source: 'targeted', defaultIncorrect,
  });

  it('defaultIncorrect=true：isCorrect=false / needsSelfAssessment=true，不调 finishJudge（不写掌握度）、不 trackAnswer（不计连错）', async () => {
    const { svc, masteryService, events } = makeService({
      questions: { findById: vi.fn(async () => subjQ) },
    });
    const out = await svc.judgeQuestion(input(true));
    expect(out).toMatchObject({
      questionId: 5034, isCorrect: false, method: 'self_assess', needsSelfAssessment: true,
      referenceAnswer: '参考答案', explanation: '解析文本', pointsAwarded: 0,
    });
    expect(masteryService.recordFromJudge).not.toHaveBeenCalled();
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({ event: 'self_assess_answered' }));
    expect(events.track).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'answer_submitted' }));
  });

  it('defaultIncorrect 缺省：保持 isCorrect=null，仍走 finishJudge 原语义', async () => {
    const { svc, masteryService } = makeService({
      questions: { findById: vi.fn(async () => subjQ) },
    });
    const out = await svc.judgeQuestion(input(undefined));
    expect(out.isCorrect).toBeNull();
    expect(out.needsSelfAssessment).toBe(true);
    expect(masteryService.recordFromJudge).toHaveBeenCalledWith({ studentId: 2, questionId: 5034, isCorrect: null });
  });
});

describe('道法简答题逐点核对（politics + short_answer，仅该学科该题型）', () => {
  const politicsQ = () => ({
    id: 10, type: 'short_answer', answer: '①坚持党的领导；②创新驱动发展；③绿色发展',
    explanation: null, options: null, content: '结合材料谈做法', subject_id: 9,
  });
  const judged = () => ({
    isCorrect: false, errorType: 'missing',
    analysis: '答对：①坚持党的领导。缺少：②创新驱动发展。错误：无。',
    hitPoints: ['坚持党的领导'], missingPoints: ['创新驱动发展'], wrongPoints: [],
  });
  const input = (subjectId: number) => ({
    studentId: 7, subjectId, questionId: 10, studentAnswer: '只写了党的领导', source: 'targeted' as const,
  });

  it('道法简答题判错：hitPoints/missingPoints/wrongPoints 透传到 JudgeOutput', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => politicsQ()) },
      judgeMode: mkJudgeMode(),
    });
    (svc as any).judgment = { judge: vi.fn(async () => judged()) };
    const out = await svc.judgeQuestion(input(9));
    expect(out).toMatchObject({
      isCorrect: false, method: 'ai', errorType: 'missing',
      hitPoints: ['坚持党的领导'], missingPoints: ['创新驱动发展'], wrongPoints: [],
    });
  });

  it('道法简答题判对：不带逐点字段（判对不展示分析）', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => politicsQ()) },
      judgeMode: mkJudgeMode(),
    });
    (svc as any).judgment = {
      judge: vi.fn(async () => ({
        isCorrect: true, errorType: null, analysis: null,
        hitPoints: ['坚持党的领导', '创新驱动发展', '绿色发展'], missingPoints: [], wrongPoints: [],
      })),
    };
    const out = await svc.judgeQuestion(input(9));
    expect(out.isCorrect).toBe(true);
    expect(out.hitPoints).toBeUndefined();
    expect(out.missingPoints).toBeUndefined();
    expect(out.wrongPoints).toBeUndefined();
    expect(out.analysis ?? null).toBeNull();
  });

  it('其它学科即使模型返回逐点字段也不透传（行为零变化）', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => ({ ...politicsQ(), subject_id: 1 })) },
      judgeMode: mkJudgeMode(),
    });
    (svc as any).judgment = { judge: vi.fn(async () => judged()) };
    const out = await svc.judgeQuestion(input(1));
    expect(out.isCorrect).toBe(false);
    expect(out.hitPoints).toBeUndefined();
    expect(out.missingPoints).toBeUndefined();
    expect(out.wrongPoints).toBeUndefined();
  });

  it('judgeForPractice 同样仅道法简答题判错透传', async () => {
    process.env.JUDGE_SUBJECTIVE_MODE = 'ai';
    const { svc } = makeService({
      mainError: {
        findUnclearedByStudentQuestion: vi.fn(async () => null),
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestion: vi.fn(async () => 0),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 0),
      },
    });
    (svc as any).judgment = { judge: vi.fn(async () => judged()) };
    const inp = {
      studentId: 7, subjectId: 9, cardId: 1, lessonId: 1, questionN: '0-1',
      questionText: '结合材料谈做法', studentAnswer: '只写了党的领导',
    };
    const out = await svc.judgeForPractice(inp, politicsQ() as any);
    expect(out).toMatchObject({
      isCorrect: false, method: 'ai',
      hitPoints: ['坚持党的领导'], missingPoints: ['创新驱动发展'], wrongPoints: [],
    });
  });
});

describe('judgeQuestion 语文（subject_id=2）模式为 self_assess', () => {
  const cn = (type: string, answer = '示例：写出一个即可') => ({ ...q(type, answer), subject_id: 2 });

  it('语文 fill_blank -> 模式 self_assess，不调模型、不写错题本，带回参考答案', async () => {
    const { svc, mainError } = makeService({
      questions: { findById: vi.fn(async () => cn('fill_blank', '示例：长风破浪会有时')) },
      judgeMode: mkSelfAssessMode(),
    });
    (svc as any).judgment = { judge: vi.fn() };

    const out = await svc.judgeQuestion({
      studentId: 7, subjectId: 2, questionId: 10, studentAnswer: '长风破浪会有时', source: 'exam',
    });

    expect(out).toMatchObject({
      questionId: 10,
      isCorrect: null,
      method: 'self_assess',
      needsSelfAssessment: true,
      referenceAnswer: '示例：长风破浪会有时',
    });
    expect((svc as any).judgment.judge).not.toHaveBeenCalled();
    expect(mainError.create).not.toHaveBeenCalled();
  });

  it('语文 fill_blank 归一化相等 -> exact 短路（2026-12-13 起先判等）', async () => {
    const { svc, mainError } = makeService({
      questions: { findById: vi.fn(async () => cn('fill_blank', '会当凌绝顶')) },
    });

    const out = await svc.judgeQuestion({
      studentId: 7, subjectId: 2, questionId: 10, studentAnswer: '会当凌绝顶', source: 'targeted',
    });

    expect(out).toMatchObject({ isCorrect: true, method: 'exact' });
    expect(mainError.clearUnclearedByStudentQuestionId).toHaveBeenCalledWith(7, 10);
  });

  it('语文 choice / true_false 仍走 exact 比对（客观题不甩给自评）', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => ({ ...cn('choice', 'A'), options: null })) },
    });

    const out = await svc.judgeQuestion({
      studentId: 7, subjectId: 2, questionId: 10, studentAnswer: 'A', source: 'exam',
    });

    expect(out).toMatchObject({ isCorrect: true, method: 'exact' });
  });
});

describe('judgeQuestion 英语（subject_id=3）模式为 self_assess', () => {
  const en = (type: string, answer = '示例答案') => ({ ...q(type, answer), subject_id: 3 });

  it('模式 self_assess 时 short_answer 自评（不再看 JUDGE_SUBJECTIVE_MODE）', async () => {
    const { svc, mainError } = makeService({
      questions: { findById: vi.fn(async () => en('short_answer', 'He goes to school.')) },
      judgeMode: mkSelfAssessMode(),
    });
    (svc as any).judgment = { judge: vi.fn() };

    const out = await svc.judgeQuestion({
      studentId: 7, subjectId: 3, questionId: 10, studentAnswer: 'He go to school.', source: 'targeted',
    });

    expect(out).toMatchObject({
      questionId: 10,
      isCorrect: null,
      method: 'self_assess',
      needsSelfAssessment: true,
      referenceAnswer: 'He goes to school.',
      explanation: '解析文本',
    });
    expect((svc as any).judgment.judge).not.toHaveBeenCalled();
    expect(mainError.create).not.toHaveBeenCalled();
  });

  it('模式 self_assess 时 proof 同样自评', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => en('proof', 'Because it is raining.')) },
      judgeMode: mkSelfAssessMode(),
    });
    (svc as any).judgment = { judge: vi.fn() };

    const out = await svc.judgeQuestion({
      studentId: 7, subjectId: 3, questionId: 10, studentAnswer: 'It rains.', source: 'exam',
    });

    expect(out).toMatchObject({ isCorrect: null, method: 'self_assess', needsSelfAssessment: true });
    expect((svc as any).judgment.judge).not.toHaveBeenCalled();
  });

  it('fill_blank 不落自评：归一化相等 -> exact 判对', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => en('fill_blank', 'important')) },
    });
    (svc as any).judgment = { judge: vi.fn() };

    const out = await svc.judgeQuestion({
      studentId: 7, subjectId: 3, questionId: 10, studentAnswer: ' Important ', source: 'targeted',
    });

    expect(out).toMatchObject({ isCorrect: true, method: 'exact' });
    expect(out.needsSelfAssessment).toBeUndefined();
    expect((svc as any).judgment.judge).not.toHaveBeenCalled();
  });

  it('fill_blank 不落自评：归一化不等 -> 按模式交模型复核', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => en('fill_blank', 'important')) },
      judgeMode: mkJudgeMode(),
    });
    (svc as any).judgment = { judge: vi.fn(async () => ({ isCorrect: false, errorType: 'missing' })) };

    const out = await svc.judgeQuestion({
      studentId: 7, subjectId: 3, questionId: 10, studentAnswer: 'importantly', source: 'targeted',
    });

    expect(out.method).toBe('ai');
    expect(out.method).not.toBe('self_assess');
    expect((svc as any).judgment.judge).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'english', studentAnswer: 'importantly' }),
      { prefer: 'local', allowFallback: false },
    );
  });
});

describe('judgeQuestion 空答案守卫（路由 0）', () => {
  it('空答案题（error_practice 重抽不过滤）-> 不计对错早退，不入错题本不触发解析', async () => {
    const { svc, mainError } = makeService({
      questions: { findById: vi.fn(async () => q('choice', '')) },
    });
    (svc as any).explanationCache = { ensureExplanation: vi.fn() };
    const out = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'error_practice' });
    expect(out).toMatchObject({ questionId: 10, isCorrect: null, method: 'unanswered', noStandardAnswer: true });
    expect(mainError.create).not.toHaveBeenCalled();
    expect((svc as any).explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('纯空白答案（trim 后空）同样早退——守卫条件与 judgeForPractice 一字不差', async () => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => q('calculation', '  ')) },
    });
    (svc as any).judgment = { judge: vi.fn() };
    const out = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: '1', source: 'targeted' });
    expect(out).toMatchObject({ isCorrect: null, method: 'unanswered', noStandardAnswer: true });
    expect((svc as any).judgment.judge).not.toHaveBeenCalled();
  });
});

describe('judgeQuestion error_fix 发分（错题订正）', () => {
  const correctQ = { id: 10, type: 'choice', answer: 'A', options: '[{"label":"A","isCorrect":true}]' };
  const input = (source: string) => ({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A', source });
  const mkPoints = () => ({
    award: vi.fn(async () => ({ pointsAwarded: 3 })),
    todayKey: vi.fn(() => '2026-09-17'),
  });

  /** clearedNb = clearUnclearedByStudentQuestionId 的 affectedRows。 */
  const svcWith = (clearedNb: number, points = mkPoints()) => {
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => correctQ) },
      mainError: {
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestionId: vi.fn(async () => clearedNb),
      },
      points,
    });
    return { svc, points };
  };

  it('cleared = 0（首次就答对）-> 不发分，awardReason=not_cleared', async () => {
    const { svc, points } = svcWith(0);
    const out = await svc.judgeQuestion(input('error_practice'));
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(0);
    expect(out.awardReason).toBe('not_cleared');
    expect(points.award).not.toHaveBeenCalled();
  });

  it('cleared > 0 + error_practice -> 发一次，响应带 pointsAwarded 且无 awardReason', async () => {
    const { svc, points } = svcWith(1);
    const out = await svc.judgeQuestion(input('error_practice'));
    expect(out.pointsAwarded).toBe(3);
    expect(out.awardReason).toBeUndefined();
    expect(points.award).toHaveBeenCalledTimes(1);
    expect(points.award).toHaveBeenCalledWith({
      studentId: 1,
      taskCode: 'error_fix',
      dedupeKey: 'err:1:10:2026-09-17',
      refType: 'question',
      refId: 10,
    });
    // 日期后缀只来自 PointsService.todayKey()（单一真源，不在 judge-core 重写格式化）
    expect(points.todayKey).toHaveBeenCalled();
  });

  it('award 返回 reason=daily_limit -> 响应透传 awardReason=daily_limit，pointsAwarded=0', async () => {
    const points = {
      award: vi.fn(async () => ({ pointsAwarded: 0, reason: 'daily_limit' })),
      todayKey: vi.fn(() => '2026-09-17'),
    };
    const { svc } = svcWith(1, points);
    const out = await svc.judgeQuestion(input('error_practice'));
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(0);
    expect(out.awardReason).toBe('daily_limit');
  });

  it('award 返回 reason=duplicate（同日重判的幂等命中）-> pointsAwarded 归 0，不报假分', async () => {
    // Finding C1：PointsService.award 幂等命中时回的是**首次**分值（3）而不是 0，
    // 直接透传会让前端弹一个账本/余额都没动过的「+3 分」。只有干净成功才认这个值。
    const points = {
      award: vi.fn(async () => ({ pointsAwarded: 3, reason: 'duplicate' })),
      todayKey: vi.fn(() => '2026-09-17'),
    };
    const { svc } = svcWith(1, points);
    const out = await svc.judgeQuestion(input('error_practice'));
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(0);
    expect(out.awardReason).toBeUndefined();
    expect(points.award).toHaveBeenCalledTimes(1);
  });

  it('cleared > 0 + source = exam（交卷补判）-> 不发分（考试分只由 math_paper 给）', async () => {
    const { svc, points } = svcWith(1);
    const out = await svc.judgeQuestion(input('exam'));
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(0);
    expect(points.award).not.toHaveBeenCalled();
  });

  it('award 抛错 -> 判题结果照常返回（不冒泡，不阻断），pointsAwarded=0', async () => {
    const points = {
      award: vi.fn(async () => { throw new Error('points down'); }),
      todayKey: vi.fn(() => '2026-09-17'),
    };
    const { svc } = svcWith(1, points);
    const out = await svc.judgeQuestion(input('error_practice'));
    expect(out).toMatchObject({ questionId: 10, isCorrect: true, method: 'exact' });
    expect(out.pointsAwarded).toBe(0);
    expect(out.awardReason).toBeUndefined();
    expect(points.award).toHaveBeenCalledTimes(1);
  });

  it('同日两次订正同题 -> dedupeKey 相同（重复调用不会二次计分）', async () => {
    const { svc, points } = svcWith(1);
    await svc.judgeQuestion(input('error_practice'));
    await svc.judgeQuestion(input('error_practice'));
    expect(points.award).toHaveBeenCalledTimes(2);
    const keys = points.award.mock.calls.map((c: any[]) => c[0].dedupeKey);
    expect(keys[0]).toBe('err:1:10:2026-09-17');
    expect(keys[1]).toBe(keys[0]);
  });
});

describe('suppressErrorFixPoints（单题重做关闭错题订正分，2026-11-06）', () => {
  it('suppressErrorFixPoints=true：答对清零但不发订正分', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({
          id: 10, type: 'choice', answer: 'A',
          options: '[{"label":"A","text":"1","isCorrect":true}]',
        }),
      },
      mainErrorRepo: {
        ...mk().mainErrorRepo,
        clearUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(1),
      },
    });
    const svc = mkSvc(deps);
    const r = await svc.judgeQuestion({
      studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A',
      source: 'targeted', suppressErrorFixPoints: true,
    });
    expect(r.isCorrect).toBe(true);
    expect(r.pointsAwarded).toBe(0);
    expect(deps.pointsService.award).not.toHaveBeenCalled();
    expect(deps.mainErrorRepo.clearUnclearedByStudentQuestionId).toHaveBeenCalledWith(1, 10);
  });
});

describe('judgeForPractice error_fix 发分（card 中心 / 主线清零入口）', () => {
  const input = { studentId: 7, subjectId: 1, cardId: 3, lessonId: 5, questionN: '0-1', questionText: '题面', studentAnswer: 'A' };
  const correctQ = { id: 10, type: 'choice', answer: 'A', options: '[{"label":"A","isCorrect":true}]' };
  const mkPoints = () => ({
    award: vi.fn(async () => ({ pointsAwarded: 3 })),
    todayKey: vi.fn(() => '2026-09-17'),
  });
  /** clearedNb = clearUnclearedByStudentQuestion 的 affectedRows。 */
  const svcWith = (clearedNb: number, points = mkPoints(), q: any = correctQ) => {
    const { svc } = makeService({
      mainError: {
        findUnclearedByStudentQuestion: vi.fn(async () => null),
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestion: vi.fn(async () => clearedNb),
        clearUnclearedByStudentQuestionId: vi.fn(async () => clearedNb),
      },
      points,
    });
    // q=null 时走路由 2 AI；测试里固定判对以便到达发分分支
    (svc as any).judgment = { judge: vi.fn(async () => ({ isCorrect: true, errorType: null })) };
    return { svc, points, q };
  };

  it('affectedRows > 0 + questionId 非空 -> 发一次，幂等键 err:<sid>:<qid>:<date>，响应带 pointsAwarded', async () => {
    const { svc, points } = svcWith(1);
    const out = await svc.judgeForPractice(input, correctQ as any);
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(3);
    expect(out.awardReason).toBeUndefined();
    expect(points.award).toHaveBeenCalledTimes(1);
    expect(points.award).toHaveBeenCalledWith({
      studentId: 7,
      taskCode: 'error_fix',
      dedupeKey: 'err:7:10:2026-09-17',
      refType: 'question',
      refId: 10,
    });
    expect(points.todayKey).toHaveBeenCalled();
  });

  it('affectedRows === 0（本无未清错题）-> 不发分，awardReason=not_cleared', async () => {
    const { svc, points } = svcWith(0);
    const out = await svc.judgeForPractice(input, correctQ as any);
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(0);
    expect(out.awardReason).toBe('not_cleared');
    expect(points.award).not.toHaveBeenCalled();
  });

  it('questionId === null（仅存题面的孤儿题）-> 即使 affectedRows > 0 也不发分', async () => {
    // 仅存题面的错题没有稳定幂等身份：题面可被无关编辑改掉，题面派生 key 会发第二次分。
    const { svc, points } = svcWith(1);
    const out = await svc.judgeForPractice(input, null);
    expect(out.questionId).toBeNull();
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(0);
    expect(out.awardReason).toBeUndefined();
    expect(points.award).not.toHaveBeenCalled();
  });

  it('award 抛错 -> 判题结果照常返回（points 失败绝不阻断判题），pointsAwarded=0', async () => {
    const points = {
      award: vi.fn(async () => { throw new Error('points down'); }),
      todayKey: vi.fn(() => '2026-09-17'),
    };
    const { svc } = svcWith(1, points);
    const out = await svc.judgeForPractice(input, correctQ as any);
    expect(out).toMatchObject({ questionId: 10, isCorrect: true, method: 'exact' });
    expect(out.pointsAwarded).toBe(0);
    expect(out.awardReason).toBeUndefined();
    expect(points.award).toHaveBeenCalledTimes(1);
  });
});

describe('judgeForPractice 模型判错 analysis 透传', () => {
  it('calculation 不等交模型判错：analysis 写入 JudgeOutput（客观 exact 恒无 analysis）', async () => {
    const input = { studentId: 7, subjectId: 1, cardId: 3, lessonId: 5, questionN: '0-1', questionText: '题面', studentAnswer: '3' };
    const { svc } = makeService({
      questions: { findById: vi.fn(async () => q('calculation', '2')) },
      mainError: {
        findUnclearedByStudentQuestion: vi.fn(async () => null),
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestion: vi.fn(async () => 0),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 0),
      },
    });
    (svc as any).judgment = {
      judge: vi.fn(async () => ({ isCorrect: false, errorType: 'calculation', analysis: '结果应为 2，你算成了 3' })),
    };
    const out = await svc.judgeForPractice(input, q('calculation', '2') as any);
    expect(out).toMatchObject({ isCorrect: false, method: 'ai', errorType: 'calculation', analysis: '结果应为 2，你算成了 3' });
  });
});

describe('judgeForPractice 空答案守卫', () => {
  const input = { studentId: 7, subjectId: 1, cardId: 3, lessonId: 5, questionN: '0-1', questionText: '题面', studentAnswer: 'A' };

  it('choice 空答案：返回 noStandardAnswer，不入错题本不触发解析', async () => {
    const { svc, mainError } = makeService({
      questions: {}, // judgeForPractice 的 q 由 PracticeService 传入，不走 findById
    });
    (svc as any).explanationCache = { ensureExplanation: vi.fn() };
    const out = await svc.judgeForPractice(input, q('choice', '') as any);
    expect(out).toMatchObject({ isCorrect: null, method: 'unanswered', noStandardAnswer: true });
    expect(mainError.create).not.toHaveBeenCalled();
  });
});

describe('recordSelfAssessment', () => {
  it('incorrect：留痕 + find-or-create 错题本 + 掌握度记错', async () => {
    const { svc, selfAssess, mainError, masteryService } = makeService();
    const out = await svc.recordSelfAssessment({ studentId: 7, subjectId: 1, questionId: 10, assessment: 'incorrect', source: 'targeted' });
    expect(selfAssess.create).toHaveBeenCalledWith({ studentId: 7, questionId: 10, assessment: 'incorrect', source: 'targeted' });
    expect(mainError.create).toHaveBeenCalledWith(expect.objectContaining({ student_id: 7, question_id: 10, source: 'targeted' }));
    expect(masteryService.recordFromSelfAssessment).toHaveBeenCalledWith({ studentId: 7, questionId: 10, assessment: 'incorrect' });
    expect(out.errorBookId).toBe(101);
  });

  it('correct：留痕 + 清零未清错题（best-effort）+ 掌握度记对', async () => {
    const { svc, mainError, masteryService } = makeService();
    await svc.recordSelfAssessment({ studentId: 7, subjectId: 1, questionId: 10, assessment: 'correct', source: 'exam', sourceRefId: 55 });
    expect(mainError.clearUnclearedByStudentQuestionId).toHaveBeenCalledWith(7, 10);
    expect(mainError.create).not.toHaveBeenCalled();
    expect(masteryService.recordFromSelfAssessment).toHaveBeenCalledWith({ studentId: 7, questionId: 10, assessment: 'correct' });
  });

  it('correct + 真正清掉未清错题（非 exam）-> 走同一 error_fix 判决发分', async () => {
    const { svc, pointsService } = makeService({
      mainError: {
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 1),
      },
    });
    await svc.recordSelfAssessment({ studentId: 7, subjectId: 1, questionId: 10, assessment: 'correct', source: 'error_practice' });
    expect(pointsService.award).toHaveBeenCalledWith(expect.objectContaining({
      taskCode: 'error_fix',
      dedupeKey: 'err:7:10:2026-09-17',
      refType: 'question',
      refId: 10,
    }));
  });

  it('correct + source=exam -> 清零但不发分（考试分只由 math_paper 一次性给）', async () => {
    const { svc, pointsService } = makeService({
      mainError: {
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 1),
      },
    });
    await svc.recordSelfAssessment({ studentId: 7, subjectId: 1, questionId: 10, assessment: 'correct', source: 'exam', sourceRefId: 55 });
    expect(pointsService.award).not.toHaveBeenCalled();
  });

  it('自评对 + suppressErrorFixPoints=true：清零但不发分', async () => {
    const { svc, mainError, pointsService } = makeService();
    mainError.clearUnclearedByStudentQuestionId.mockResolvedValue(1);
    await svc.recordSelfAssessment({
      studentId: 1, subjectId: 1, questionId: 10,
      assessment: 'correct', source: 'targeted', suppressErrorFixPoints: true,
    });
    expect(pointsService.award).not.toHaveBeenCalled();
    expect(mainError.clearUnclearedByStudentQuestionId).toHaveBeenCalledWith(1, 10);
  });
});

describe('JudgeCoreService.judgeQuestion — remediation 来源（补偿套题自清零，spec §6/§8）', () => {
  // 题型 choice + 无 isCorrect 标记 -> 走 exact 字符串比对，不依赖 AI 判定：
  // answer='B'，答 'A' 判错、答 'B' 判对。
  const remediationQ = {
    id: 11, subject_id: 1, type: 'choice', difficulty: 1,
    content: '1+1=?', options: JSON.stringify([{ label: 'A', text: '1' }, { label: 'B', text: '2' }]),
    answer: 'B', explanation: null, source: null, content_hash: null, is_active: 1, created_at: new Date(),
  };
  /** cleared=1：若早退分支失效、误走清零路径，award 会被真的调到 —— 让「不发 error_fix」断言有区分力。 */
  const mkRemediationDeps = () => mk({
    questionsRepo: {
      findById: vi.fn().mockResolvedValue(remediationQ),
      findByContentHash: vi.fn(), findOrCreate: vi.fn(), deleteById: vi.fn(),
    },
    mainErrorRepo: {
      create: vi.fn().mockResolvedValue(42),
      findUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(null),
      clearUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(1),
    },
  });
  const judge = (svc: JudgeCoreService, studentAnswer: string) =>
    svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 11, studentAnswer, source: 'remediation' });

  it('判错：不入错题本（create/findUncleared 都不调），也不自动生成解析', async () => {
    const deps = mkRemediationDeps();
    const svc = mkSvc(deps);
    const r = await judge(svc, 'A');
    expect(r.isCorrect).toBe(false);
    expect(r.errorBookId).toBeUndefined();
    expect(r.pointsAwarded).toBe(0);
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
    expect(deps.mainErrorRepo.findUnclearedByStudentQuestionId).not.toHaveBeenCalled();
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('判对：不清零原错题、不发 error_fix 分', async () => {
    const deps = mkRemediationDeps();
    const svc = mkSvc(deps);
    const r = await judge(svc, 'B');
    expect(r.isCorrect).toBe(true);
    expect(r.errorBookId).toBeUndefined();
    expect(r.pointsAwarded).toBe(0);
    expect(r.awardReason).toBeUndefined();
    expect(deps.mainErrorRepo.clearUnclearedByStudentQuestionId).not.toHaveBeenCalled();
    expect(deps.pointsService.award).not.toHaveBeenCalled();
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('掌握度回写保留（出口收尾与判题来源无关）', async () => {
    const deps = mkRemediationDeps();
    const svc = mkSvc(deps);
    await judge(svc, 'A');
    await Promise.resolve();
    expect(deps.masteryService.recordFromJudge).toHaveBeenCalledWith({
      studentId: 1, questionId: 11, isCorrect: false,
    });
  });

  it('非 remediation 来源（targeted）行为不变：判错仍入错题本', async () => {
    // 防回归钉子：早退分支只认 'remediation'，不得波及既有来源。
    const deps = mkRemediationDeps();
    const svc = mkSvc(deps);
    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 11, studentAnswer: 'A', source: 'targeted' });
    expect(deps.mainErrorRepo.create).toHaveBeenCalledWith(expect.objectContaining({ source: 'targeted', question_id: 11 }));
  });
});

describe('JudgeCoreService.judgeQuestion — variation 来源（错题升级变式，PRD §7.10，2026-10-11）', () => {
  // 题型 choice + 无 isCorrect 标记 -> 走 exact 字符串比对，不依赖 AI 判定：
  // answer='B'，答 'A' 判错、答 'B' 判对。
  const variationQ = {
    id: 12, subject_id: 1, type: 'choice', difficulty: 1,
    content: '2+2=?', options: JSON.stringify([{ label: 'A', text: '3' }, { label: 'B', text: '4' }]),
    answer: 'B', explanation: null, source: 'variation', content_hash: null, is_active: 1, created_at: new Date(),
  };
  /** cleared=1：若隔离分支失效、误走清零路径，award 会被真的调到 —— 让「不发 error_fix」断言有区分力。 */
  const mkVariationDeps = () => mk({
    questionsRepo: {
      findById: vi.fn().mockResolvedValue(variationQ),
      findByContentHash: vi.fn(), findOrCreate: vi.fn(), deleteById: vi.fn(),
    },
    mainErrorRepo: {
      create: vi.fn().mockResolvedValue(42),
      findUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(null),
      clearUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(1),
    },
  });
  const judge = (svc: JudgeCoreService, studentAnswer: string) =>
    svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 12, studentAnswer, source: 'variation' });

  it('判错：不入错题本（create/findUncleared 都不调），也不自动生成解析', async () => {
    const deps = mkVariationDeps();
    const svc = mkSvc(deps);
    const r = await judge(svc, 'A');
    expect(r.isCorrect).toBe(false);
    expect(r.errorBookId).toBeUndefined();
    expect(r.pointsAwarded).toBe(0);
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
    expect(deps.mainErrorRepo.findUnclearedByStudentQuestionId).not.toHaveBeenCalled();
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('判对：不清零原错题、不发 error_fix 分（纯加练，清零只看原题重做）', async () => {
    const deps = mkVariationDeps();
    const svc = mkSvc(deps);
    const r = await judge(svc, 'B');
    expect(r.isCorrect).toBe(true);
    expect(r.errorBookId).toBeUndefined();
    expect(r.pointsAwarded).toBe(0);
    expect(r.awardReason).toBeUndefined();
    expect(deps.mainErrorRepo.clearUnclearedByStudentQuestionId).not.toHaveBeenCalled();
    expect(deps.pointsService.award).not.toHaveBeenCalled();
    expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled();
  });

  it('掌握度回写保留（出口收尾与判题来源无关）', async () => {
    const deps = mkVariationDeps();
    const svc = mkSvc(deps);
    await judge(svc, 'A');
    await Promise.resolve();
    expect(deps.masteryService.recordFromJudge).toHaveBeenCalledWith({
      studentId: 1, questionId: 12, isCorrect: false,
    });
  });

  it('SOURCE_MODULE 归因：variation -> training_error_practice（D5，不新增 module 枚举）', async () => {
    // mkSvc 不传第 9 参 events，归因断言用带 events 的 makeService 桩
    const { svc, events } = makeService({
      questions: { findById: vi.fn(async () => variationQ) },
      mainError: {
        create: vi.fn(async () => 42),
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 1),
      },
    });
    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 12, studentAnswer: 'A', source: 'variation' });
    await Promise.resolve();
    expect(events.track).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'answer_submitted', module: 'training_error_practice' }),
    );
  });
});

describe('JudgeCoreService.judgeQuestion — 掌握度回写接线（埋点 Phase 1B）', () => {
  it('客观题判完会把对错交给 MasteryService（fire-and-forget，不拖慢判题）', async () => {
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 10, type: 'choice', answer: 'A', options: '[{"label":"A","isCorrect":true}]' }),
        findByContentHash: vi.fn(), findOrCreate: vi.fn(), deleteById: vi.fn(),
      },
    });
    const svc = mkSvc(deps);

    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'targeted' });
    // fire-and-forget：必须让出一次微任务再断言
    await Promise.resolve();

    expect(deps.masteryService.recordFromJudge).toHaveBeenCalledWith({
      studentId: 1, questionId: 10, isCorrect: true,
    });
  });

  it('没标准答案的题（isCorrect=null）也照样交给 service —— 挡在 service 里，不在调用点分叉', async () => {
    const deps = mk({
      questionsRepo: {
        // 路由 0：题目本身没有标准答案 → isCorrect=null 的**早退**路径
        findById: vi.fn().mockResolvedValue({ id: 10, type: 'choice', answer: '', options: null }),
        findByContentHash: vi.fn(), findOrCreate: vi.fn(), deleteById: vi.fn(),
      },
    });
    const svc = mkSvc(deps);

    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'targeted' });
    await Promise.resolve();

    // 调用点**不做** isCorrect === null 的判断：规则②统一在 MasteryService 里守，避免两处漂移
    expect(deps.masteryService.recordFromJudge).toHaveBeenCalledWith({
      studentId: 1, questionId: 10, isCorrect: null,
    });
  });

  it('主观题 self_assess 早退路径同样经过出口收尾（isCorrect=null）', async () => {
    delete process.env.JUDGE_SUBJECTIVE_MODE;
    const deps = mk({
      questionsRepo: {
        findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: '过程…结果 x=3', options: null, explanation: '解析' }),
        findByContentHash: vi.fn(), findOrCreate: vi.fn(), deleteById: vi.fn(),
      },
    });
    const svc = mkSvc(deps);

    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'x=3', source: 'targeted' });
    await Promise.resolve();

    expect(deps.masteryService.recordFromJudge).toHaveBeenCalledWith({
      studentId: 1, questionId: 10, isCorrect: null,
    });
  });
});

describe('judge-core 埋点挂载（埋点 Phase 2 Task 4）', () => {
  // choice + options 带 isCorrect 标记：不依赖 AI 判定，answer 决定对错
  const choiceQ = (answer = 'B') => ({ id: 10, type: 'choice', answer, options: '[{"label":"A","isCorrect":true},{"label":"B","isCorrect":true}]', explanation: '解析文本', content: '题面', subject_id: 1 });

  it('判题成功后发 answer_submitted，module 由 source 推导', async () => {
    const { svc, events } = makeService({
      questions: { findById: vi.fn(async () => choiceQ()) },
    });
    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'B', source: 'targeted' });
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'answer_submitted', source: 'server', studentId: 1, module: 'training_targeted',
      refType: 'question', refId: 10,
      props: { verdict: 'correct', isCorrect: true, method: 'exact' },
    }));
  });

  it('连错 3 次触发 consecutive_failures 并清零计数（再错 3 次可再触发）', async () => {
    const { svc, events } = makeService({
      questions: { findById: vi.fn(async () => choiceQ('A')) },
    });
    (svc as any).explanationCache = { ensureExplanation: vi.fn() }; // 判错路径触达解析缓存（makeService 默认占位 {}）
    const input = { studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'x', source: 'error_practice' } as any;
    await svc.judgeQuestion(input); await svc.judgeQuestion(input);
    expect(events.track).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'consecutive_failures' }));
    await svc.judgeQuestion(input); // 第 3 次错
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'consecutive_failures', module: 'training_error_practice', props: { count: 3 },
    }));
    events.track.mockClear();
    await svc.judgeQuestion(input); // 第 4 次错：计数已清零，不触发
    expect(events.track).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'consecutive_failures' }));
    await svc.judgeQuestion(input); await svc.judgeQuestion(input); // 第 5、6 次
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({ event: 'consecutive_failures', props: { count: 3 } }));
  });

  it('judgeForPractice 的 module 是 mainline', async () => {
    const { svc, events } = makeService({
      mainError: {
        findUnclearedByStudentQuestion: vi.fn(async () => null),
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestion: vi.fn(async () => 0),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 0),
      },
    });
    await svc.judgeForPractice({ studentId: 7, subjectId: 1, cardId: 3, lessonId: 5, questionN: '0-1', questionText: '题面', studentAnswer: 'A' } as any, choiceQ('A') as any);
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({ event: 'answer_submitted', module: 'mainline' }));
  });

  it('错题本新建分支发 error_book_added', async () => {
    const { svc, events, mainError } = makeService({
      questions: { findById: vi.fn(async () => choiceQ('A')) },
    });
    (svc as any).explanationCache = { ensureExplanation: vi.fn() }; // 判错路径触达解析缓存（makeService 默认占位 {}）
    mainError.findUnclearedByStudentQuestionId.mockResolvedValueOnce(null);
    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'x', source: 'targeted' });
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'error_book_added', refType: 'question', refId: 10, subjectId: 1,
    }));
  });

  it('self_assess 早退分支发 self_assess_answered（不重复发 answer_submitted）', async () => {
    const { svc, events } = makeService({
      questions: { findById: vi.fn(async () => q('short_answer')) },
    });
    await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '我不确定', source: 'targeted' });
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({ event: 'self_assess_answered' }));
    expect(events.track).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'answer_submitted' }));
  });

  it('awardErrorFixOnClear 发 error_book_cleared', async () => {
    const { svc, events } = makeService();
    await svc.awardErrorFixOnClear(1, 10, 2);
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'error_book_cleared', refId: 10, props: { clearedCount: 2 },
    }));
  });

  it('路由 0（空答案）：answer_submitted 的 verdict=unanswered（母 spec 枚举，不是 null）', async () => {
    const { svc, events } = makeService({
      questions: { findById: vi.fn(async () => q('choice', '')) },
    });
    const out = await svc.judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'error_practice' });
    expect(out.method).toBe('unanswered');
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'answer_submitted', module: 'training_error_practice', refType: 'question', refId: 10,
      props: { verdict: 'unanswered', isCorrect: null, method: 'unanswered' },
    }));
  });

  it('exam 答对清零（judgeQuestion）：不发分但发 error_book_cleared', async () => {
    const { svc, events, pointsService } = makeService({
      questions: { findById: vi.fn(async () => choiceQ('A')) },
      mainError: {
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 1),
      },
    });
    const out = await svc.judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'exam' });
    expect(out.isCorrect).toBe(true);
    expect(out.pointsAwarded).toBe(0);
    expect(pointsService.award).not.toHaveBeenCalled();
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'error_book_cleared', refType: 'question', refId: 10, props: { clearedCount: 1 },
    }));
  });

  it('exam 自评答对清零（recordSelfAssessment）：不发分但发 error_book_cleared', async () => {
    const { svc, events, pointsService } = makeService({
      mainError: {
        findUnclearedByStudentQuestionId: vi.fn(async () => null),
        create: vi.fn(async () => 101),
        clearUnclearedByStudentQuestionId: vi.fn(async () => 1),
      },
    });
    await svc.recordSelfAssessment({ studentId: 7, subjectId: 1, questionId: 10, assessment: 'correct', source: 'exam', sourceRefId: 55 });
    expect(pointsService.award).not.toHaveBeenCalled();
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'error_book_cleared', refType: 'question', refId: 10, props: { clearedCount: 1 },
    }));
  });

  it('cleared=0（本无未清错题）不发 error_book_cleared', async () => {
    const { svc, events } = makeService();
    await svc.awardErrorFixOnClear(1, 10, 0);
    expect(events.track).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'error_book_cleared' }));
  });
});


describe('JudgeCoreService — 学生作答图片传给判题模型', () => {
  let uploadDir: string;
  let prevUploadDir: string | undefined;
  const answerWithImage = '如图 ![图1](/uploads/auxiliary/a.png) 所示，求合力';
  const imageRow = { id: 1, url: '/uploads/auxiliary/a.png', mime_type: 'image/png', size_bytes: 1 };
  const expectDataUrl = `data:image/png;base64,${Buffer.from('x').toString('base64')}`;

  beforeEach(() => {
    prevUploadDir = process.env.UPLOAD_DIR;
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-core-img-'));
    fs.mkdirSync(path.join(uploadDir, 'auxiliary'));
    fs.writeFileSync(path.join(uploadDir, 'auxiliary', 'a.png'), Buffer.from('x'));
    process.env.UPLOAD_DIR = uploadDir;
  });

  afterEach(() => {
    if (prevUploadDir === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = prevUploadDir;
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('judgeQuestion 模型判题：作答图片按归属解析成 data URL 传给 judgment', async () => {
    const filesRepo = { findByUrlAndOwner: vi.fn(async (url: string, sid: number) => (url === imageRow.url && sid === 7 ? imageRow : null)) };
    const deps = mk({
      questionsRepo: { findById: vi.fn(async () => ({ id: 10, type: 'short_answer', answer: '3N', explanation: null, content: '题面', subject_id: 4 })) },
      judgment: { judge: vi.fn(async () => ({ isCorrect: true, errorType: null })) },
      judgeMode: mkJudgeMode(),
      filesRepo,
    });
    const out = await mkSvc(deps).judgeQuestion({ studentId: 7, subjectId: 4, questionId: 10, studentAnswer: answerWithImage, source: 'targeted' });
    expect(out.method).toBe('ai');
    expect(filesRepo.findByUrlAndOwner).toHaveBeenCalledWith('/uploads/auxiliary/a.png', 7);
    expect((deps.judgment.judge as any).mock.calls[0][0].images).toEqual([
      { label: '作答图1', dataUrl: expectDataUrl },
    ]);
    expect((deps.judgment.judge as any).mock.calls[0][0].studentAnswer).toBe('如图 【作答图1】 所示，求合力');
  });

  it('judgeForPractice 模型判题：同样传入作答图片', async () => {
    const filesRepo = { findByUrlAndOwner: vi.fn(async () => imageRow) };
    const deps = mk({
      questionsRepo: {
        findByContentHash: vi.fn(async () => ({ id: 10, type: 'calculation', answer: '2', explanation: null, options: null, content: '题面', subject_id: 1 })),
      },
      judgment: { judge: vi.fn(async () => ({ isCorrect: false, errorType: 'logic' })) },
      filesRepo,
    });
    await mkSvc(deps).judgeForPractice(
      { studentId: 7, subjectId: 1, cardId: 5, lessonId: 9, questionN: '0-1', questionText: '题', studentAnswer: answerWithImage },
      { id: 10, type: 'calculation', answer: '2', explanation: null, options: null, content: '题面', subject_id: 1 } as any,
    );
    expect((deps.judgment.judge as any).mock.calls[0][0].images).toEqual([
      { label: '作答图1', dataUrl: expectDataUrl },
    ]);
  });

  it('非本人上传的图片被跳过，不传给模型', async () => {
    const deps = mk({
      questionsRepo: { findById: vi.fn(async () => ({ id: 10, type: 'short_answer', answer: '3N', explanation: null, content: '题面', subject_id: 4 })) },
      judgment: { judge: vi.fn(async () => ({ isCorrect: true, errorType: null })) },
      judgeMode: mkJudgeMode(),
      filesRepo: { findByUrlAndOwner: vi.fn(async () => null) },
    });
    await mkSvc(deps).judgeQuestion({ studentId: 7, subjectId: 4, questionId: 10, studentAnswer: answerWithImage, source: 'targeted' });
    expect((deps.judgment.judge as any).mock.calls[0][0].images).toEqual([]);
  });
});


describe('judgmentQuestionTypeFor 数学题型归类（2026-12-21）', () => {
  it.each([
    ['proof', 'proof'],
    ['geometry_synthesis', 'proof'],
    ['circle_synthesis', 'proof'],
    ['calculation', 'calculation'],
    ['algebra_synthesis', 'calculation'],
    ['fill_blank', 'calculation'],
    ['short_answer', 'short_answer'],
    ['new_definition', 'short_answer'],
  ] as const)('%s -> %s', (input, expected) => {
    expect(judgmentQuestionTypeFor(input)).toBe(expected);
  });
});

describe('JudgeCoreService — 题干/答案/解析/思路图片与参考思路传给判题模型', () => {
  let root: string;
  let prevUpload: string | undefined;
  let prevAssets: string | undefined;
  const dataUrl = (s: string, mime = 'image/png') => `data:${mime};base64,${Buffer.from(s).toString('base64')}`;

  beforeEach(() => {
    prevUpload = process.env.UPLOAD_DIR;
    prevAssets = process.env.ASSETS_DIR;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-core-qimg-'));
    fs.mkdirSync(path.join(root, 'uploads', 'aux'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets', 'questions', 'math', 'm'), { recursive: true });
    fs.writeFileSync(path.join(root, 'uploads', 'aux', 'a.png'), 'A');
    fs.writeFileSync(path.join(root, 'assets', 'questions', 'math', 'm', 'stem.jpg'), 'S');
    fs.writeFileSync(path.join(root, 'assets', 'questions', 'math', 'm', 'exp.jpg'), 'E');
    fs.writeFileSync(path.join(root, 'assets', 'questions', 'math', 'm', 'app.jpg'), 'P');
    process.env.UPLOAD_DIR = path.join(root, 'uploads');
    process.env.ASSETS_DIR = path.join(root, 'assets');
  });
  afterEach(() => {
    if (prevUpload === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = prevUpload;
    if (prevAssets === undefined) delete process.env.ASSETS_DIR; else process.env.ASSETS_DIR = prevAssets;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('按题图/答案图/解析图/思路图/作答图顺序组装 images，并传 approach', async () => {
    const qRow = {
      id: 10, subject_id: 1, type: 'geometry_synthesis',
      content: '如图 ![图](questions/math/m/stem.jpg)',
      answer: '答案 ![图](/uploads/aux/a.png)',
      explanation: '解析 ![图](questions/math/m/exp.jpg)',
      approach: '思路 ![图](questions/math/m/app.jpg)',
      options: null,
    };
    const deps = mk({
      questionsRepo: { findById: vi.fn(async () => qRow) },
      judgment: { judge: vi.fn(async () => ({ isCorrect: true, errorType: null })) },
      judgeMode: mkJudgeMode(),
      filesRepo: { findByUrlAndOwner: vi.fn(async () => null) },
    });
    await mkSvc(deps).judgeQuestion({ studentId: 7, subjectId: 1, questionId: 10, studentAnswer: '答案 ![图](/uploads/aux/a.png)', source: 'targeted' });
    const req = (deps.judgment.judge as any).mock.calls[0][0];
    expect(req.questionType).toBe('proof');
    // 原文图片引用替换为对应标签（不再同时出现 Markdown 引用，模型只认一套指代）
    expect(req.questionContent).toBe('如图 【题图1】');
    expect(req.standardAnswer).toBe('答案 【答案图1】');
    expect(req.reference).toBe('解析 【解析图1】');
    expect(req.approach).toBe('思路 【思路图1】');
    expect(req.images).toEqual([
      { label: '题图1', dataUrl: dataUrl('S', 'image/jpeg') },
      { label: '答案图1', dataUrl: dataUrl('A') },
      { label: '解析图1', dataUrl: dataUrl('E', 'image/jpeg') },
      { label: '思路图1', dataUrl: dataUrl('P', 'image/jpeg') },
    ]);
  });
});

describe('compareAnswer 多选（multi_choice）', () => {
  it('顺序无关：BD 与 DB 判等', () => {
    expect(compareAnswer('BD', 'DB', null, 'multi_choice')).toBe(true);
  });

  it('少选判错（不实现部分得分）', () => {
    expect(compareAnswer('B', 'BD', null, 'multi_choice')).toBe(false);
    expect(compareAnswer('BD', 'B', null, 'multi_choice')).toBe(false);
  });

  it('多选了错的也判错', () => {
    expect(compareAnswer('ABC', 'BD', null, 'multi_choice')).toBe(false);
  });

  it('单选仍按严格相等，不会把 AB 当成集合', () => {
    expect(compareAnswer('AB', 'BA', null, 'choice')).toBe(false);
  });

  it('空答案判错', () => {
    expect(compareAnswer('', 'BD', null, 'multi_choice')).toBe(false);
  });
});


describe('compareAnswer 判断题（true_false）真假写法归一', () => {
  const TRUE_FORMS = ['对', '√', '正确', 't', 'T', 'true', 'True', 'TRUE'];
  const FALSE_FORMS = ['错', 'x', 'X', '错误', 'false', 'f', 'F', 'False', 'FALSE', '×'];

  it('各种「真」写法与「对」判等', () => {
    for (const form of TRUE_FORMS) {
      expect(compareAnswer(form, '对', null, 'true_false')).toBe(true);
      expect(compareAnswer('对', form, null, 'true_false')).toBe(true);
    }
  });

  it('各种「假」写法与「错」判等', () => {
    for (const form of FALSE_FORMS) {
      expect(compareAnswer(form, '错', null, 'true_false')).toBe(true);
      expect(compareAnswer('错', form, null, 'true_false')).toBe(true);
    }
  });

  it('真与假互相比对判错', () => {
    for (const t of TRUE_FORMS) {
      for (const f of FALSE_FORMS) {
        expect(compareAnswer(t, f, null, 'true_false')).toBe(false);
      }
    }
  });

  it('归一仅对 true_false 生效，不误伤其它题型', () => {
    expect(compareAnswer('T', 'true', null, 'choice')).toBe(false);
    expect(compareAnswer('x', '错', null, 'fill_blank')).toBe(false);
  });
});

describe('multiChoiceScore（多选部分得分）', () => {
  it('全对 1 分、选对不全 0.5、有错选 0、空答 0', () => {
    expect(multiChoiceScore('BD', 'BD')).toBe(1);
    expect(multiChoiceScore('DB', 'BD')).toBe(1);
    expect(multiChoiceScore('B', 'BD')).toBe(0.5);
    expect(multiChoiceScore('D', 'BD')).toBe(0.5);
    expect(multiChoiceScore('BC', 'BD')).toBe(0);
    expect(multiChoiceScore('', 'BD')).toBe(0);
  });
});
