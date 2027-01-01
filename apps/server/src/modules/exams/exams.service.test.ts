import { describe, it, expect, vi } from 'vitest';
import { ExamsService, computeRecommendedDuration, selfAssessByMode } from './exams.service';

const mk = (overrides: any = {}) => ({
  examPapersRepo: {
    findPapers: vi.fn().mockResolvedValue([]),
    findById: vi.fn().mockResolvedValue(null),
    findQuestionsByPaperId: vi.fn().mockResolvedValue([]),
  },
  // Task 2（会话生命周期）依赖。
  examSessionsRepo: {
    create: vi.fn().mockResolvedValue(1),
    updateJudgeConsent: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn().mockResolvedValue(null),
    findInProgressByStudentPaper: vi.fn().mockResolvedValue(null),
    listInProgressSelected: vi.fn().mockResolvedValue([]),
    findExpiredInProgress: vi.fn().mockResolvedValue([]),
    markSubmitted: vi.fn().mockResolvedValue(1),
    upsertAnswer: vi.fn().mockResolvedValue(undefined),
    findAnswersBySession: vi.fn().mockResolvedValue([]),
    findAnswersWithQuestions: vi.fn().mockResolvedValue([]),
  },
  judgeCore: { judgeQuestion: vi.fn() },
  mainErrorRepo: {
    create: vi.fn().mockResolvedValue(1),
    // I-2 find-or-create：缺省「无既有未清错题」走 create 分支
    findUnclearedByStudentQuestionId: vi.fn().mockResolvedValue(null),
  },
  // 判题体系重构：主观题 self_assess 结果页恢复最近一次自评
  selfAssessRepo: {
    findLatestByStudentAndQuestionIds: vi.fn().mockResolvedValue(new Map()),
  },
  // Task 9 发分埋点（math_paper）。缺省返回 null（未发分）——老用例响应形状保持不变
  pointsService: {
    award: vi.fn().mockResolvedValue(null),
  },
  // 埋点 Phase 2：exam_submitted。老用例对它无断言，被调用不影响既有断言
  events: {
    track: vi.fn(),
  },
  // 判题模式：缺省按自评（无本地模型、无云端同意时的生产行为）
  judgeMode: {
    resolve: vi.fn().mockResolvedValue({ mode: 'self_assess', cloudConfigured: false }),
    cloudAllowed: vi.fn(),
    markDegraded: vi.fn(),
    invalidateLocal: vi.fn(),
  },
  ...overrides,
});
const mkSvc = (deps: ReturnType<typeof mk>) =>
  new ExamsService(deps.examPapersRepo, deps.examSessionsRepo, deps.judgeCore, deps.mainErrorRepo, deps.selfAssessRepo, deps.pointsService, deps.events, deps.judgeMode);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 会话测试公共 fixtures。 */
const paperRow = { id: 5, subject_id: 1, title: '2025 年期末卷', year: 2025, district: '海淀', exam_type: '期末', grade_band: 'junior', question_count: 3 };
const paperQuestions = [
  { questionId: 10, questionNo: 1, text: '选择题 1', type: 'choice', options: '["A. 1", "B. 2"]', hasAnswer: 1 },
  { questionId: 11, questionNo: 2, text: '填空题', type: 'fill_blank', options: null, hasAnswer: 1 },
  { questionId: 12, questionNo: 3, text: '证明题', type: 'proof', options: null, hasAnswer: 1 },
];
const sessionRow = (o: any = {}) => ({
  id: 77,
  student_id: 1,
  paper_id: 5,
  subject_id: 1,
  judge_consent: null,
  status: 'in_progress',
  duration_minutes: 30,
  started_at: new Date(Date.now() - 60000),
  deadline_at: new Date(Date.now() + 600000),
  submitted_at: null,
  created_at: new Date(Date.now() - 60000),
  updated_at: new Date(Date.now() - 60000),
  scope_key: 'full',
  question_ids: null,
  ...o,
});
/** papersRepo mock：试卷存在 + 题单 3 题。 */
const papersRepoWithPaper = () => ({
  findPapers: vi.fn().mockResolvedValue([]),
  findById: vi.fn().mockResolvedValue(paperRow),
  findQuestionsByPaperId: vi.fn().mockResolvedValue(paperQuestions),
});
/** papersRepo mock：试卷存在 + 指定题单。 */
const papersRepoWith = (questions: any[]) => ({
  findPapers: vi.fn().mockResolvedValue([]),
  findById: vi.fn().mockResolvedValue(paperRow),
  findQuestionsByPaperId: vi.fn().mockResolvedValue(questions),
});
/** q11 换成客观题型，用于「客观题未答按错计」用例（fill_blank 在自评模式会走自评）。 */
const objectiveSecondQuestion = { ...paperQuestions[1], type: 'choice', text: '选择题 2' };
const questionsWithObjectiveSecond = () => [paperQuestions[0], objectiveSecondQuestion, paperQuestions[2]];

describe('ExamsService.listPapers', () => {
  it('透传筛选参数给 repo', async () => {
    const deps = mk();
    await mkSvc(deps).listPapers({ subjectId: 1, year: 2025, district: '海淀', examType: '期末', gradeBand: 'junior' });
    expect(deps.examPapersRepo.findPapers).toHaveBeenCalledWith({
      subjectId: 1, year: 2025, district: '海淀', examType: '期末', gradeBand: 'junior',
    });
  });

  it('映射行 -> ExamPaperDto（questionCount 取 repo 计数）', async () => {
    const deps = mk({
      examPapersRepo: {
        findPapers: vi.fn().mockResolvedValue([
          { id: 1, title: '2025 年期末卷', year: 2025, district: '海淀', exam_type: '期末', grade_band: 'junior', question_count: 25 },
          { id: 2, title: '2024 年中考卷', year: 2024, district: null, exam_type: null, grade_band: null, question_count: 0 },
        ]),
      },
    });
    const r = await mkSvc(deps).listPapers({ subjectId: 1 });
    expect(r).toEqual([
      { id: 1, title: '2025 年期末卷', year: 2025, district: '海淀', examType: '期末', gradeBand: 'junior', questionCount: 25 },
      { id: 2, title: '2024 年中考卷', year: 2024, district: null, examType: null, gradeBand: null, questionCount: 0 },
    ]);
  });
});

describe('computeRecommendedDuration（纯函数）', () => {
  it('choice/true_false ×1min + 其余 ×3min', () => {
    // 2 choice + 1 proof = 2*1 + 1*3 = 5 -> ceil(5/15)*15 = 15 -> clamp 到 30
    expect(computeRecommendedDuration([
      { type: 'choice' }, { type: 'choice' }, { type: 'proof' },
    ])).toBe(30);
  });

  it('40 道客观题 -> ceil(40/15)*15 = 45', () => {
    const qs = Array.from({ length: 40 }, () => ({ type: 'choice' }));
    expect(computeRecommendedDuration(qs)).toBe(45);
  });

  it('上界 clamp 180：60 道 proof = 180min 原值；80 道 proof = 240 -> 180', () => {
    expect(computeRecommendedDuration(Array.from({ length: 60 }, () => ({ type: 'proof' })))).toBe(180);
    expect(computeRecommendedDuration(Array.from({ length: 80 }, () => ({ type: 'proof' })))).toBe(180);
  });

  it('空题单 -> clamp 下界 30', () => {
    expect(computeRecommendedDuration([])).toBe(30);
  });

  it('true_false 计 1min，short_answer 计 3min', () => {
    // 10 true_false + 10 short_answer = 10 + 30 = 40 -> ceil(40/15)*15 = 45
    const qs = [
      ...Array.from({ length: 10 }, () => ({ type: 'true_false' })),
      ...Array.from({ length: 10 }, () => ({ type: 'short_answer' })),
    ];
    expect(computeRecommendedDuration(qs)).toBe(45);
  });
});

describe('ExamsService.getPaperDetail', () => {
  const paperRow = { id: 1, title: '2025 年期末卷', year: 2025, district: '海淀', exam_type: '期末', grade_band: 'junior', question_count: 3 };

  it('组装详情：推荐时长 clamp 到 30；题目按 question_no 排序透传', async () => {
    const deps = mk({
      examPapersRepo: {
        findById: vi.fn().mockResolvedValue(paperRow),
        findQuestionsByPaperId: vi.fn().mockResolvedValue([
          { questionId: 10, questionNo: 1, text: '选择题 1', type: 'choice', options: '["A. 1", "B. 2"]' },
          { questionId: 11, questionNo: 2, text: '选择题 2', type: 'choice', options: null },
          { questionId: 12, questionNo: 3, text: '证明题', type: 'proof', options: null },
        ]),
      },
    });
    const r = await mkSvc(deps).getPaperDetail(1);
    // 2 choice ×1 + 1 proof ×3 = 5 -> ceil(5/15)*15 = 15 -> clamp 30
    expect(r.durationMinutes).toBe(30);
    expect(r.id).toBe(1);
    expect(r.title).toBe('2025 年期末卷');
    expect(r.questions).toHaveLength(3);
    expect(r.questions[0]).toEqual({ questionId: 10, questionNo: 1, subNo: 0, text: '选择题 1', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null, materialPosition: null, source: null, hasAnswer: true });
    expect(r.questions[2].options).toBeNull();
  });

  it('道法小问：subNo/materialPosition 透传', async () => {
    const deps = mk({
      examPapersRepo: {
        findById: vi.fn().mockResolvedValue(paperRow),
        findQuestionsByPaperId: vi.fn().mockResolvedValue([
          { questionId: 30, questionNo: 26, subNo: 1, text: '(1) 甲', type: 'short_answer',
            options: null, materialText: '材料一', materialUrl: null, subjectId: 9 },
        ]),
      },
    });
    const r = await mkSvc(deps).getPaperDetail(1);
    expect(r.questions[0]).toMatchObject({
      questionNo: 26, subNo: 1, materialText: '材料一', materialPosition: 'before',
    });
  });

  it('40 道客观题 -> 45 分钟', async () => {
    const deps = mk({
      examPapersRepo: {
        findById: vi.fn().mockResolvedValue({ ...paperRow, question_count: 40 }),
        findQuestionsByPaperId: vi.fn().mockResolvedValue(
          Array.from({ length: 40 }, (_, i) => ({ questionId: 100 + i, questionNo: i + 1, text: `题 ${i + 1}`, type: 'choice', options: null })),
        ),
      },
    });
    const r = await mkSvc(deps).getPaperDetail(1);
    expect(r.durationMinutes).toBe(45);
    expect(r.questions).toHaveLength(40);
  });

  it('白名单序列化：questions 只含 questionId/questionNo/text/type/options，不含 answer/explanation', async () => {
    const deps = mk({
      examPapersRepo: {
        findById: vi.fn().mockResolvedValue(paperRow),
        findQuestionsByPaperId: vi.fn().mockResolvedValue([
          { questionId: 10, questionNo: 1, text: '选择题', type: 'choice', options: '["A. 1"]', source: '2025 海淀期末' },
        ]),
      },
    });
    const r = await mkSvc(deps).getPaperDetail(1);
    const q = r.questions[0];
    expect(Object.keys(q).sort()).toEqual(['hasAnswer', 'materialPosition', 'materialText', 'materialUrl', 'options', 'questionId', 'questionNo', 'source', 'subNo', 'text', 'type']);
    // 题源透传：混编试卷打印每题来源用
    expect(q.source).toBe('2025 海淀期末');
    expect(JSON.stringify(r)).not.toContain('answer');
    expect(JSON.stringify(r)).not.toContain('explanation');
  });

  it('坏 JSON options 解析为 null，不抛错', async () => {
    const deps = mk({
      examPapersRepo: {
        findById: vi.fn().mockResolvedValue(paperRow),
        findQuestionsByPaperId: vi.fn().mockResolvedValue([
          { questionId: 10, questionNo: 1, text: '选择题', type: 'choice', options: 'not json' },
        ]),
      },
    });
    const r = await mkSvc(deps).getPaperDetail(1);
    expect(r.questions[0].options).toBeNull();
  });

  it('paper 不存在 -> 404', async () => {
    const deps = mk({
      examPapersRepo: {
        findPapers: vi.fn().mockResolvedValue([]),
        findById: vi.fn().mockResolvedValue(null),
        findQuestionsByPaperId: vi.fn().mockResolvedValue([]),
      },
    });
    await expect(mkSvc(deps).getPaperDetail(999)).rejects.toMatchObject({ status: 404 });
    expect(deps.examPapersRepo.findQuestionsByPaperId).not.toHaveBeenCalled();
  });
});

// ============================================================
// Task 2：考试会话生命周期
// ============================================================

describe('ExamsService.createSession', () => {
  it('无 in_progress 会话 -> 新建：deadline = now + duration，返回题单 + remainingSeconds', async () => {
    const deps = mk({ examPapersRepo: papersRepoWithPaper() });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30 });
    expect(deps.examSessionsRepo.findInProgressByStudentPaper).toHaveBeenCalledWith(1, 5, 'full');
    expect(deps.examSessionsRepo.create).toHaveBeenCalledTimes(1);
    const arg = deps.examSessionsRepo.create.mock.calls[0][0];
    expect(arg).toMatchObject({ studentId: 1, paperId: 5, subjectId: 1, durationMinutes: 30, judgeConsent: null });
    expect(arg.deadlineAt.getTime()).toBeGreaterThan(Date.now() + 29 * 60000);
    expect(r.sessionId).toBe(1);
    expect(r.paperTitle).toBe('2025 年期末卷');
    expect(r.questions).toHaveLength(3);
    expect(r.questions[0]).toEqual({ questionId: 10, questionNo: 1, subNo: 0, text: '选择题 1', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null, materialPosition: null, source: null });
    expect(r.remainingSeconds).toBeGreaterThanOrEqual(1790);
    expect(r.remainingSeconds).toBeLessThanOrEqual(1800);
  });

  it('已有 in_progress 会话 -> 续考：不新建、不重置时长', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findInProgressByStudentPaper: vi.fn().mockResolvedValue(sessionRow({ id: 77, deadline_at: new Date(Date.now() + 300000) })),
      },
    });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30 });
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
    expect(r.sessionId).toBe(77);
    expect(r.remainingSeconds).toBeGreaterThanOrEqual(290);
    expect(r.remainingSeconds).toBeLessThanOrEqual(300);
    expect(r.questions).toHaveLength(3);
  });

  it('命中的 in_progress 会话已超时 -> 自动收卷 + status=submitted（前端踢结果页），不新建', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findInProgressByStudentPaper: vi.fn().mockResolvedValue(sessionRow({ id: 77, deadline_at: new Date(Date.now() - 1000) })),
      },
    });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30 });
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
    expect(r.sessionId).toBe(77);
    expect(r.status).toBe('submitted');
    expect(r.remainingSeconds).toBe(0);
  });

  it('durationMinutes 越界/非整数 -> 400（合法区间 10-300 整数）', async () => {
    const deps = mk({ examPapersRepo: papersRepoWithPaper() });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 9 })).rejects.toMatchObject({ status: 400 });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 301 })).rejects.toMatchObject({ status: 400 });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 10.5 })).rejects.toMatchObject({ status: 400 });
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('试卷不存在 -> 404', async () => {
    const deps = mk();
    await expect(mkSvc(deps).createSession(1, { paperId: 999, durationMinutes: 30 })).rejects.toMatchObject({ status: 404 });
  });

  it('judgeConsent 存到会话：allowed 原样落库，非法值 400', async () => {
    const deps = mk({ examPapersRepo: papersRepoWithPaper() });
    await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30, judgeConsent: 'allowed' });
    expect(deps.examSessionsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ judgeConsent: 'allowed' }),
    );

    const bad = mk({ examPapersRepo: papersRepoWithPaper() });
    await expect(
      mkSvc(bad).createSession(1, { paperId: 5, durationMinutes: 30, judgeConsent: 'maybe' as any }),
    ).rejects.toMatchObject({ status: 400 });
    expect(bad.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  describe('续考写入本次 judgeConsent', () => {
    const existingWith = (judgeConsent: string | null) => mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findInProgressByStudentPaper: vi.fn().mockResolvedValue(
          sessionRow({ id: 77, deadline_at: new Date(Date.now() + 300000), judge_consent: judgeConsent }),
        ),
      },
    });

    it('existing allowed + 本次 denied -> 更新为 denied', async () => {
      const deps = existingWith('allowed');
      await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30, judgeConsent: 'denied' });
      expect(deps.examSessionsRepo.updateJudgeConsent).toHaveBeenCalledWith(77, 'denied');
      expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
    });

    it('existing NULL + 本次 allowed -> 更新为 allowed', async () => {
      const deps = existingWith(null);
      await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30, judgeConsent: 'allowed' });
      expect(deps.examSessionsRepo.updateJudgeConsent).toHaveBeenCalledWith(77, 'allowed');
    });

    it('existing denied + 本次 allowed -> 更新为 allowed', async () => {
      const deps = existingWith('denied');
      await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30, judgeConsent: 'allowed' });
      expect(deps.examSessionsRepo.updateJudgeConsent).toHaveBeenCalledWith(77, 'allowed');
    });

    it('旧客户端不带 judgeConsent -> 不更新既有选择', async () => {
      const deps = existingWith('allowed');
      await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 30 });
      expect(deps.examSessionsRepo.updateJudgeConsent).not.toHaveBeenCalled();
    });
  });
});

describe('ExamsService.createSession — 选题测试', () => {
  const twoGroupQuestions = [
    ...paperQuestions,
    { questionId: 13, questionNo: 2, subNo: 1, text: '第 2 题第(1)问', type: 'choice', options: null, hasAnswer: 1 },
  ];
  const mkSelected = (overrides: any = {}) => mk({
    examPapersRepo: papersRepoWith(twoGroupQuestions),
    ...overrides,
  });

  it('传 questionNos：展开同题号全部小问、返回 scope/questionNos/paperId、落 scope_key 与 question_ids', async () => {
    const deps = mkSelected();
    const r = await mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 15, questionNos: [2],
    });
    expect(r).toMatchObject({ scope: 'selected', questionNos: [2], paperId: 5 });
    expect(r.questions.map((q) => q.questionId)).toEqual([11, 13]);
    expect(deps.examSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      scopeKey: 'selected:2', questionIds: [11, 13], durationMinutes: 15,
    }));
    expect(deps.examSessionsRepo.findInProgressByStudentPaper).toHaveBeenCalledWith(1, 5, 'selected:2');
  });

  it('选题时长边界：5/180 通过，4/181/小数 400', async () => {
    for (const durationMinutes of [5, 180]) {
      await expect(mkSvc(mkSelected()).createSession(1, { paperId: 5, durationMinutes, questionNos: [1] }))
        .resolves.toMatchObject({ scope: 'selected' });
    }
    for (const durationMinutes of [4, 181, 15.5]) {
      await expect(mkSvc(mkSelected()).createSession(1, { paperId: 5, durationMinutes, questionNos: [1] }))
        .rejects.toMatchObject({ status: 400 });
    }
  });

  it('questionNos 空数组/含其他卷题号 → 400 且不建会话', async () => {
    for (const questionNos of [[], [99], [0]]) {
      const deps = mkSelected();
      await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos }))
        .rejects.toMatchObject({ status: 400 });
      expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
    }
  });

  it('questionNos 过多致 scope_key 超 512 → 400 选题数量过多且不建会话', async () => {
    const deps = mkSelected();
    const questionNos = Array.from({ length: 150 }, (_, i) => 100 + i);
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos }))
      .rejects.toMatchObject({ status: 400, message: '选题数量过多' });
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('非数学/物理试卷传 questionNos → 400 且不建会话；整卷仍可用', async () => {
    const cnDeps = mkSelected({
      examPapersRepo: {
        ...papersRepoWith(twoGroupQuestions),
        findById: vi.fn().mockResolvedValue({ ...paperRow, subject_id: 2 }),
      },
    });
    await expect(mkSvc(cnDeps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] }))
      .rejects.toMatchObject({ status: 400, message: '选题测试仅支持数学和物理' });
    expect(cnDeps.examSessionsRepo.create).not.toHaveBeenCalled();

    const fullDeps = mkSelected({
      examPapersRepo: {
        ...papersRepoWith(twoGroupQuestions),
        findById: vi.fn().mockResolvedValue({ ...paperRow, subject_id: 2 }),
      },
    });
    await expect(mkSvc(fullDeps).createSession(1, { paperId: 5, durationMinutes: 30 }))
      .resolves.toMatchObject({ scope: 'full' });
    expect(fullDeps.examSessionsRepo.create).toHaveBeenCalledTimes(1);
  });

  it('同范围续考直接返回既有会话、不重置 deadline', async () => {
    const deadlineAt = new Date(Date.now() + 300000);
    const existing = sessionRow({ scope_key: 'selected:1', question_ids: '[10]', deadline_at: deadlineAt });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findInProgressByStudentPaper: vi.fn().mockResolvedValue(existing),
      },
    });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] });
    expect(r.sessionId).toBe(77);
    expect(r.deadlineAt).toBe(deadlineAt);
    expect(r.scope).toBe('selected');
    expect(deps.examSessionsRepo.listInProgressSelected).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('存在其他未过期进行中选题且无 finishInProgress → 409 code 4104，不收卷不新建', async () => {
    const active = sessionRow({
      id: 70, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() + 300000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([active]),
      },
    });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] }))
      .rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 4104,
          message: '本卷存在进行中的选题测试，请确认放弃后再开始新测试',
        }),
      });
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('同时存在未过期与过期行且无 finishInProgress → 409，且不收卷任何一场', async () => {
    const expired = sessionRow({
      id: 70, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() - 1000),
    });
    const active = sessionRow({
      id: 71, scope_key: 'selected:3', question_ids: '[12]',
      deadline_at: new Date(Date.now() + 300000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([expired, active]),
      },
    });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] }))
      .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 4104 }) });
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('只有已过期进行中选题且无 finishInProgress → 逐条懒收卷后新建，不报 4104', async () => {
    const expired = sessionRow({
      id: 70, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() - 1000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([expired]),
      },
    });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] });
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(70);
    expect(deps.examSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      scopeKey: 'selected:1', questionIds: [10], durationMinutes: 15,
    }));
    expect(r.scope).toBe('selected');
    expect(r.status).toBeUndefined();
  });

  it('finishInProgress=true：同范围/不同范围/历史多场都先逐条提前交卷，再以本次时长新建', async () => {
    const old1 = sessionRow({
      id: 71, scope_key: 'selected:1', question_ids: '[10]',
      deadline_at: new Date(Date.now() + 300000),
    });
    const old2 = sessionRow({
      id: 72, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() - 1000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([old1, old2]),
      },
    });
    const r = await mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 45, questionNos: [1], finishInProgress: true,
    });
    // 新场立即创建返回；旧场收卷在后台进行
    expect(deps.examSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      scopeKey: 'selected:1', questionIds: [10], durationMinutes: 45,
    }));
    expect(r.scope).toBe('selected');
    expect(r.status).toBeUndefined();
    expect(r.remainingSeconds).toBeGreaterThanOrEqual(2690);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.examSessionsRepo.markSubmitted.mock.calls.map(([id]: [number]) => id).sort()).toEqual([71, 72]);
  });

  it('finishInProgress=true：旧场收卷在后台进行，不阻塞新场创建返回；旧场隐藏且旧标签页提交按 4101 拒绝', async () => {
    const old = sessionRow({
      id: 71, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() + 300000),
    });
    const answersGate = deferred<any[]>();
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([old]),
        findById: vi.fn().mockResolvedValue(old),
        listInProgressByStudentPaper: vi.fn().mockResolvedValue([old]),
        findAnswersBySession: vi.fn().mockImplementation((sessionId: number) => (
          sessionId === 71 ? answersGate.promise : Promise.resolve([])
        )),
      },
    });
    const svc = mkSvc(deps);
    const r = await svc.createSession(1, {
      paperId: 5, durationMinutes: 45, questionNos: [1], finishInProgress: true,
    });
    expect(r.scope).toBe('selected');
    expect(deps.examSessionsRepo.create).toHaveBeenCalledTimes(1);
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();

    // 旧场后台收卷期间：进行中列表隐藏旧场；旧标签页提交作答按已交卷拒绝
    await expect(svc.listInProgress(1, 5)).resolves.toEqual({ items: [] });
    await expect(svc.submitAnswer(1, 71, { questionId: 11, answerText: 'x' })).rejects.toMatchObject({
      status: 409, response: expect.objectContaining({ code: 4101 }),
    });
    expect(deps.examSessionsRepo.upsertAnswer).not.toHaveBeenCalled();

    answersGate.resolve([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(71);
  });

  it('finishInProgress=true 无进行中选题时等同直接新建，不报错', async () => {
    const deps = mkSelected();
    const r = await mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 20, questionNos: [1], finishInProgress: true,
    });
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).toHaveBeenCalledTimes(1);
    expect(r.scope).toBe('selected');
  });

  it('finishInProgress=true 参数校验失败 → 400 且不收卷旧会话', async () => {
    for (const dto of [
      { durationMinutes: 4, questionNos: [1] },
      { durationMinutes: 15, questionNos: [99] },
    ]) {
      const deps = mkSelected();
      await expect(mkSvc(deps).createSession(1, {
        paperId: 5, ...dto, finishInProgress: true,
      })).rejects.toMatchObject({ status: 400 });
      expect(deps.examSessionsRepo.listInProgressSelected).not.toHaveBeenCalled();
      expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
      expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
    }
  });

  it('finishInProgress 非布尔 → 400；整卷携带 finishInProgress=true → 400', async () => {
    await expect(mkSvc(mkSelected()).createSession(1, {
      paperId: 5, durationMinutes: 15, questionNos: [1], finishInProgress: 'yes' as any,
    })).rejects.toMatchObject({ status: 400, message: 'finishInProgress 须为布尔值' });

    const deps = mkSelected();
    await expect(mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 30, finishInProgress: true,
    })).rejects.toMatchObject({ status: 400, message: 'finishInProgress 仅适用于选题测试' });
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });
});

describe('ExamsService.submitAnswer', () => {
  it('先保存在途行并立即返回，模型完成后后台回填同一条作答', async () => {
    const judged = deferred<any>();
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      judgeCore: {
        judgeQuestion: vi.fn().mockReturnValue(judged.promise),
      },
    });
    const request = mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' });
    const outcome = await Promise.race([
      request.then((value) => ({ kind: 'returned' as const, value })),
      new Promise<{ kind: 'waiting' }>((resolve) => setTimeout(() => resolve({ kind: 'waiting' }), 50)),
    ]);
    expect(outcome.kind).toBe('returned');
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith({
      studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'A', source: 'exam', sourceRefId: 77,
      judgeSessionKey: 'exam:77',
    });
    // 在返回时只落「在途行」，模型结果尚未回填。
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledTimes(1);
    const inflight = deps.examSessionsRepo.upsertAnswer.mock.calls[0][0];
    expect(inflight).toMatchObject({ sessionId: 77, questionId: 10, questionOrder: 1, answerText: 'A' });
    expect(inflight.isCorrect).toBeUndefined();
    expect(outcome).toEqual({ kind: 'returned', value: { saved: true } });

    judged.resolve({ questionId: 10, isCorrect: false, method: 'ai', errorType: 'logic', analysis: '第(2)问漏了全等条件', errorBookId: 9 });
    await vi.waitFor(() => {
      expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith({
        sessionId: 77, questionId: 10, questionOrder: 1, answerText: 'A',
        isCorrect: 0, score: null, method: 'ai', analysis: '第(2)问漏了全等条件', errorType: 'logic', judgedAt: expect.any(Date),
      });
    });
  });

  it('客观题不解析判题模式（exact 路径不需要），仍走后台判题', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 10, isCorrect: true, method: 'exact', errorType: null }),
      },
    });
    await mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' });
    expect(deps.judgeMode.resolve).not.toHaveBeenCalled();
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalled();
  });

  it('主观题 self_assess 模式（缺省）：不调 judgeCore，落 is_correct=NULL + method=self_assess 即返', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
    });
    const r = await mkSvc(deps).submitAnswer(1, 77, { questionId: 12, answerText: '因为 AB 平行...' });
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    // 在途行 -> self_assess 行共 2 次 upsert，最终一次带 method/isCorrect
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledTimes(2);
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith({
      sessionId: 77, questionId: 12, questionOrder: 3, answerText: '因为 AB 平行...',
      isCorrect: null, method: 'self_assess', judgedAt: expect.any(Date),
    });
    expect(r).toEqual({ saved: true });
  });

  it('主观题 local/cloud 模式：judgeQuestion 正常判题并落完整结果', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 12, isCorrect: true, method: 'ai', errorType: null, errorBookId: undefined }),
      },
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }),
      },
    });
    const r = await mkSvc(deps).submitAnswer(1, 77, { questionId: 12, answerText: '因为 AB 平行...' });
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith({
      studentId: 1, subjectId: 1, questionId: 12, studentAnswer: '因为 AB 平行...', source: 'exam', sourceRefId: 77,
      judgeSessionKey: 'exam:77',
    });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 12, isCorrect: 1, method: 'ai',
    }));
    expect(r).toEqual({ saved: true });
  });

  it('会话级 judgeConsent：resolve 与后台 judgeQuestion 都使用 session.judge_consent', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ judge_consent: 'allowed' })),
      },
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 12, isCorrect: true, method: 'ai', errorType: null }),
      },
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }),
      },
    });
    await mkSvc(deps).submitAnswer(1, 77, { questionId: 12, answerText: '因为 AB 平行...' });

    expect(deps.judgeMode.resolve).toHaveBeenCalledWith(1, 'exam:77', 'allowed');
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ judgeConsent: 'allowed' }),
    );
  });

  it('超 deadline 且超过补交宽限期 -> 409 + 自动收卷（未答题入 exam_answers + 错题本）', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ deadline_at: new Date(Date.now() - 60 * 1000) })),
      },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' })).rejects.toMatchObject({ status: 409 });
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 10, isCorrect: 0, method: 'unanswered',
    }));
    expect(deps.mainErrorRepo.create).toHaveBeenCalledWith({
      student_id: 1, subject_id: 1, question_id: 10, source: 'exam', source_ref_id: 77,
      question_n: null, lesson_id: null, wrong_answer_text: null,
    });
  });

  it('超 deadline 但在补交宽限期（30s）内 -> 答案照常保存不立即收卷，供紧随的交卷补判', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ deadline_at: new Date(Date.now() - 1000) })),
      },
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 10, isCorrect: true, method: 'exact', errorType: null }),
      },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' })).resolves.toEqual({ saved: true });
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 10, questionOrder: 1, answerText: 'A',
    }));
    await vi.waitFor(() => {
      expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: 77, questionId: 10, answerText: 'A', isCorrect: 1 }),
      );
    });
  });

  it('后台判题抛错 -> 请求仍成功返回，保留 answerText 在途行供交卷补判', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      judgeCore: { judgeQuestion: vi.fn().mockRejectedValue({ status: 503 }) },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' }))
      .resolves.toEqual({ saved: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledTimes(1);
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 10, questionOrder: 1, answerText: 'A',
    }));
    const call = deps.examSessionsRepo.upsertAnswer.mock.calls[0][0];
    expect(call.isCorrect).toBeUndefined();
    expect(call.method).toBeUndefined();
  });

  it('同题重交：旧后台判题迟到时不得覆盖新作答', async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      judgeCore: {
        judgeQuestion: vi.fn()
          .mockReturnValueOnce(first.promise)
          .mockReturnValueOnce(second.promise),
      },
    });
    const svc = mkSvc(deps);
    await svc.submitAnswer(1, 77, { questionId: 10, answerText: 'A' });
    await svc.submitAnswer(1, 77, { questionId: 10, answerText: 'B' });

    second.resolve({ questionId: 10, isCorrect: true, method: 'exact', errorType: null });
    await vi.waitFor(() => {
      expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(
        expect.objectContaining({ questionId: 10, answerText: 'B', isCorrect: 1 }),
      );
    });

    first.resolve({ questionId: 10, isCorrect: false, method: 'exact', errorType: null });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(
      expect.objectContaining({ questionId: 10, answerText: 'B', isCorrect: 1 }),
    );
  });

  it('同题重交：第二次走自评早退时，旧后台判题不得覆盖新作答', async () => {
    const first = deferred<any>();
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      judgeCore: { judgeQuestion: vi.fn().mockReturnValueOnce(first.promise) },
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn()
          .mockResolvedValueOnce({ mode: 'cloud', cloudConfigured: true })
          .mockResolvedValue({ mode: 'self_assess', cloudConfigured: false }),
      },
    });
    const svc = mkSvc(deps);
    // 第一次：cloud 模式 -> 后台判题在途（q12 proof）
    await svc.submitAnswer(1, 77, { questionId: 12, answerText: 'A' });
    // 第二次：模式降级 self_assess -> 自评早退（必须先 bump judge version）
    await svc.submitAnswer(1, 77, { questionId: 12, answerText: 'B' });

    first.resolve({ questionId: 12, isCorrect: true, method: 'exact', errorType: null });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 最后一次 q12 落库是新作答的自评行，旧判题结果被版本检查丢弃
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith({
      sessionId: 77, questionId: 12, questionOrder: 3, answerText: 'B',
      isCorrect: null, method: 'self_assess', judgedAt: expect.any(Date),
    });
    expect(deps.examSessionsRepo.upsertAnswer).not.toHaveBeenCalledWith(
      expect.objectContaining({ questionId: 12, answerText: 'A', isCorrect: 1 }),
    );
  });

  it('judgeMode.resolve 异常 -> 按自评兜底，保存不失败', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockRejectedValue(new Error('probe down')),
      },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 12, answerText: '因为...' }))
      .resolves.toEqual({ saved: true });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 12, isCorrect: null, method: 'self_assess',
    }));
  });

  it('会话已 submitted -> 409，不再判题', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
      },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' })).rejects.toMatchObject({ status: 409 });
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
  });

  it('题目不在该试卷题单 -> 400', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 999, answerText: 'A' })).rejects.toMatchObject({ status: 400 });
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
  });

  it('非本人会话 -> 403', async () => {
    const deps = mk({
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow({ student_id: 42 })) },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' })).rejects.toMatchObject({ status: 403 });
  });
});

describe('ExamsService 语文考试（subject_id=2，2026-10-28）', () => {
  /** 语文卷 fixture：卷/会话 subject=2，题单沿用公共 3 题（choice/fill_blank/proof）。 */
  const cnPaper = { ...paperRow, subject_id: 2 };
  const cnDeps = (over: any = {}) =>
    mk({
      examPapersRepo: {
        findPapers: vi.fn().mockResolvedValue([]),
        findById: vi.fn().mockResolvedValue(cnPaper),
        findQuestionsByPaperId: vi.fn().mockResolvedValue(paperQuestions),
      },
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow({ subject_id: 2 })) },
      ...over,
    });

  it('单题提交：语文填空题交给 judgeQuestion 归一化判等（相等走 exact）', async () => {
    const deps = cnDeps({
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 11, isCorrect: true, method: 'exact' }),
      },
    });
    const r = await mkSvc(deps).submitAnswer(1, 77, { questionId: 11, answerText: '会当凌绝顶' });

    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith({
      studentId: 1, subjectId: 2, questionId: 11, studentAnswer: '会当凌绝顶', source: 'exam', sourceRefId: 77,
      judgeSessionKey: 'exam:77',
    });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 11, isCorrect: 1, method: 'exact',
    }));
    expect(r).toEqual({ saved: true });
  });

  it('单题提交：语文填空题归一化不等 -> judgeQuestion 返回 self_assess，按自评落库', async () => {
    const deps = cnDeps({
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 11, isCorrect: null, method: 'self_assess' }),
      },
    });
    await mkSvc(deps).submitAnswer(1, 77, { questionId: 11, answerText: '会当凌绝顶（写错）' });

    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 11, isCorrect: null, method: 'self_assess',
    }));
  });

  it('单题提交：语文选择题仍走 exact 判题（judgeQuestion 收到真实 subjectId=2）', async () => {
    const deps = cnDeps({
      judgeCore: { judgeQuestion: vi.fn().mockResolvedValue({ questionId: 10, isCorrect: true, method: 'exact' }) },
    });
    await mkSvc(deps).submitAnswer(1, 77, { questionId: 10, answerText: 'A' });

    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith({
      studentId: 1, subjectId: 2, questionId: 10, studentAnswer: 'A', source: 'exam', sourceRefId: 77,
      judgeSessionKey: 'exam:77',
    });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 10, isCorrect: 1, method: 'exact',
    }));
  });

  it('交卷：语文未作答的填空/简答按自评落库，不判错、不进错题本；只有客观未答入本', async () => {
    const deps = cnDeps();
    await mkSvc(deps).submit(1, 77);

    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 11, isCorrect: null, method: 'self_assess',
    }));
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 12, isCorrect: null, method: 'self_assess',
    }));
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 10, isCorrect: 0, method: 'unanswered',
    }));
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(1);
    expect(deps.mainErrorRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      question_id: 10, subject_id: 2,
    }));
  });

  it('交卷发分：语文用 cn_paper（家长端显示「语文卷子一套」）', async () => {
    const pointsService = { award: vi.fn().mockResolvedValue(awardResult()) };
    const deps = cnDeps({ pointsService });
    await mkSvc(deps).submit(1, 77);

    expect(pointsService.award).toHaveBeenCalledWith(expect.objectContaining({
      studentId: 1, taskCode: 'cn_paper', dedupeKey: 'paper:77',
    }));
  });

  it('结果页：materialText / materialUrl 透传（语文阅读材料随题返回）', async () => {
    const deps = mk({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ subject_id: 2, status: 'submitted' })),
        findAnswersWithQuestions: vi.fn().mockResolvedValue([{
          question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null,
          text: '题面', type: 'choice', options: null, explanation: null, answer: 'A',
          material_text: '材料原文',
          material_url: 'materials/chinese/abc/content.md',
        }]),
      },
    });
    const r = await mkSvc(deps).getResults(1, 77);
    expect(r.items[0].materialText).toBe('材料原文');
    expect(r.items[0].materialUrl).toBe('materials/chinese/abc/content.md');
  });
});

describe('ExamsService.submit', () => {
  it('交卷先等待该场考试的在途后台判题，完成后再按已回填结果收卷', async () => {
    const judged = deferred<any>();
    let answers: any[] = [];
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        upsertAnswer: vi.fn().mockImplementation(async (row) => {
          const idx = answers.findIndex((a) => a.question_id === row.questionId);
          const next = {
            id: row.questionId,
            session_id: row.sessionId,
            question_id: row.questionId,
            question_order: row.questionOrder,
            answer_text: row.answerText,
            is_correct: row.isCorrect ?? null,
            score: row.score ?? null,
            method: row.method ?? null,
            analysis: null,
            error_type: row.errorType ?? null,
            judged_at: row.judgedAt ?? null,
          };
          if (idx >= 0) answers[idx] = next;
          else answers.push(next);
        }),
        findAnswersBySession: vi.fn().mockImplementation(async () => answers.map((a) => ({ ...a }))),
      },
      judgeCore: {
        judgeQuestion: vi.fn()
          .mockReturnValueOnce(judged.promise)
          .mockResolvedValueOnce({ questionId: 10, isCorrect: true, method: 'exact', errorType: null }),
      },
    });
    const svc = mkSvc(deps);
    await svc.submitAnswer(1, 77, { questionId: 10, answerText: 'A' });

    const submitting = svc.submit(1, 77);
    const early = await Promise.race([
      submitting.then(() => 'returned' as const),
      new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 50)),
    ]);
    expect(early).toBe('waiting');
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledTimes(1);
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();

    judged.resolve({ questionId: 10, isCorrect: true, method: 'exact', errorType: null });
    await submitting;
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledTimes(1);
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
  });

  it('1 题未答（客观）+ 1 题主观未答 + 1 题已答对：客观未答按错计 + 入错题本；主观统一 self_assess 行', async () => {
    // 收卷前只查到 q10 已答；markSubmitted 后复查返回三题终态（q11 unanswered / q12 self_assess）
    const answeredRow = (qid: number, order: number, answer: string | null, isCorrect: number | null, method: string | null) => ({
      id: qid, session_id: 77, question_id: qid, question_order: order, answer_text: answer,
      is_correct: isCorrect, method, analysis: null, error_type: null, judged_at: isCorrect == null && method == null ? null : new Date(),
    });
    const deps = mk({
      examPapersRepo: papersRepoWith(questionsWithObjectiveSecond()),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn()
          .mockResolvedValueOnce([answeredRow(10, 1, 'A', 1, 'exact')])
          .mockResolvedValue([
            answeredRow(10, 1, 'A', 1, 'exact'),
            answeredRow(11, 2, null, 0, 'unanswered'),
            answeredRow(12, 3, null, null, 'self_assess'),
          ]),
      },
    });
    const r = await mkSvc(deps).submit(1, 77);
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    // q11 客观未答 -> upsertAnswer(unanswered) + mainErrorRepo.create
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 77, questionId: 11, questionOrder: 2, isCorrect: 0, method: 'unanswered' }));
    // q12 主观（proof）未答 -> self_assess 行（is_correct NULL，不按错计）
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 77, questionId: 12, questionOrder: 3, answerText: null, isCorrect: null, method: 'self_assess' }));
    // 错题本只入 q11（主观题不写错题本）
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(1);
    expect(deps.mainErrorRepo.create).toHaveBeenCalledWith({
      student_id: 1, subject_id: 1, question_id: 11, source: 'exam', source_ref_id: 77,
      question_n: null, lesson_id: null, wrong_answer_text: null,
    });
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
    // 汇总只算客观题：1/2 = 50，主观 1 题单列
    expect(r).toEqual({
      paperId: 5, scope: 'full',
      correctCount: 1, totalCount: 3, accuracy: 50, objectiveCount: 2,
      subjectiveCount: 1, partialCount: 0, unscoredCount: 0,
    });
  });

  it('I-2 find-or-create：已有未清错题（error_practice/前次考试）-> 复用既有行，不重复 create', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWith(questionsWithObjectiveSecond()),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
      mainErrorRepo: {
        ...mk().mainErrorRepo,
        findUnclearedByStudentQuestionId: vi.fn().mockResolvedValue({ id: 55 }),
      },
    });
    await mkSvc(deps).submit(1, 77);
    // 客观未答 q11 查一次既有行（q12 主观走 self_assess 不查错题本），命中 -> 不 create
    expect(deps.mainErrorRepo.findUnclearedByStudentQuestionId).toHaveBeenCalledTimes(1);
    expect(deps.mainErrorRepo.findUnclearedByStudentQuestionId).toHaveBeenCalledWith(1, 11);
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
  });

  it('在途题（answer_text 非空、is_correct NULL）-> judgeCore 补判并落完整结果', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
          { id: 2, session_id: 77, question_id: 11, question_order: 2, answer_text: '2/3', is_correct: null, method: null, analysis: null, error_type: null, judged_at: null },
        ]),
      },
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 11, isCorrect: true, method: 'exact', errorType: null, errorBookId: undefined }),
      },
      // 在途题补判只在模型模式（local/cloud）发生；self_assess 模式会直接落自评
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }),
      },
    });
    const r = await mkSvc(deps).submit(1, 77);
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith({
      studentId: 1, subjectId: 1, questionId: 11, studentAnswer: '2/3', source: 'exam', sourceRefId: 77,
      judgeSessionKey: 'exam:77',
    });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 11, answerText: '2/3', isCorrect: 1, method: 'exact',
    }));
    // q11 补判答对不入错题本；q12 主观（proof）未答走 self_assess 不入错题本（0 次）
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
    expect(r.totalCount).toBe(3);
    expect(r.subjectiveCount).toBe(1);
    expect(r.objectiveCount).toBe(1);
  });

  it('非客观题在途补判失败 -> 降级自评（不按错计、不入错题本）', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 2, session_id: 77, question_id: 11, question_order: 2, answer_text: 'x', is_correct: null, method: null, analysis: null, error_type: null, judged_at: null },
        ]),
      },
      judgeCore: { judgeQuestion: vi.fn().mockRejectedValue(new Error('LLM down')) },
      // 在途补判只在模型模式发生
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }),
      },
    });
    const r = await mkSvc(deps).submit(1, 77);
    // q11（fill_blank，非客观）补判异常 -> self_assess，不按错计
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 11, answerText: 'x', isCorrect: null, score: null, method: 'self_assess',
    }));
    expect(deps.examSessionsRepo.upsertAnswer).not.toHaveBeenCalledWith(
      expect.objectContaining({ questionId: 11, method: 'failed' }),
    );
    // q10（choice）客观未答 -> 入错题本；q11 降级自评、q12 proof 自评 -> 不入（共 1 次）
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(1);
    expect(deps.mainErrorRepo.create).toHaveBeenCalledWith(expect.objectContaining({ question_id: 10 }));
    // q12 落 self_assess 行（is_correct NULL 不按错计）
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 12, isCorrect: null, method: 'self_assess',
    }));
    expect(r).toEqual({
      paperId: 5, scope: 'full',
      correctCount: 0, totalCount: 3, accuracy: 0, objectiveCount: 0,
      subjectiveCount: 1, partialCount: 0, unscoredCount: 0,
    });
  });

  it('客观题在途补判失败 -> method=failed 按错计 + 入错题本', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWith(questionsWithObjectiveSecond()),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 2, session_id: 77, question_id: 11, question_order: 2, answer_text: 'x', is_correct: null, method: null, analysis: null, error_type: null, judged_at: null },
        ]),
      },
      judgeCore: { judgeQuestion: vi.fn().mockRejectedValue(new Error('LLM down')) },
    });
    const r = await mkSvc(deps).submit(1, 77);
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 11, answerText: 'x', isCorrect: 0, method: 'failed',
    }));
    // q10 客观未答 + q11 failed -> 各入一次错题本；q12 主观走 self_assess 不入（共 2 次）
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(2);
    expect(r).toEqual({
      paperId: 5, scope: 'full',
      correctCount: 0, totalCount: 3, accuracy: 0, objectiveCount: 0,
      subjectiveCount: 1, partialCount: 0, unscoredCount: 0,
    });
  });

  it('幂等：已 submitted -> 直接重算汇总返回，不重复判题/落库', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
          { id: 2, session_id: 77, question_id: 11, question_order: 2, answer_text: 'x', is_correct: 0, method: 'ai', analysis: '错因', error_type: 'logic', judged_at: new Date() },
          { id: 3, session_id: 77, question_id: 12, question_order: 3, answer_text: null, is_correct: 0, method: 'unanswered', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
    });
    const r = await mkSvc(deps).submit(1, 77);
    // q12（proof）属主观题型，模型/历史判过的对错不计入客观题统计：
    // 客观题只剩 q10 对 + q11 错 -> 1/2 = 50
    expect(r).toEqual({
      paperId: 5, scope: 'full',
      correctCount: 1, totalCount: 3, accuracy: 50, objectiveCount: 2,
      subjectiveCount: 0, partialCount: 0, unscoredCount: 0,
    });
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.upsertAnswer).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
  });

  it('模型模式：在途主观题走 judgeCore 补判，非客观题未答保持自评', async () => {
    // 收卷前 q12 在途；markSubmitted 后复查返回 q12 补判后的终态（is_correct 0）
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn()
          .mockResolvedValueOnce([
            { id: 1, session_id: 77, question_id: 12, question_order: 3, answer_text: '因为...', is_correct: null, method: null, analysis: null, error_type: null, judged_at: null },
          ])
          .mockResolvedValue([
            { id: 1, session_id: 77, question_id: 12, question_order: 3, answer_text: '因为...', is_correct: 0, method: 'ai', analysis: null, error_type: 'logic', judged_at: new Date() },
          ]),
      },
      judgeCore: {
        judgeQuestion: vi.fn().mockResolvedValue({ questionId: 12, isCorrect: false, method: 'ai', errorType: 'logic', errorBookId: 9 }),
      },
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }),
      },
    });
    const r = await mkSvc(deps).submit(1, 77);
    // q12 在途主观题 -> 补判；q10 客观未答 -> unanswered 入错题本；
    // q11 非客观未答 -> 保持 self_assess（不按错计、不入错题本）
    expect(deps.judgeCore.judgeQuestion).toHaveBeenCalledWith({
      studentId: 1, subjectId: 1, questionId: 12, studentAnswer: '因为...', source: 'exam', sourceRefId: 77,
      judgeSessionKey: 'exam:77',
    });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 77, questionId: 12, isCorrect: 0, method: 'ai',
    }));
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(1);
    expect(deps.mainErrorRepo.create).toHaveBeenCalledWith(expect.objectContaining({ question_id: 10 }));
    // 模型判过的主观题（q12）不计入客观题统计
    expect(r).toEqual({
      paperId: 5, scope: 'full',
      correctCount: 0, totalCount: 3, accuracy: 0, objectiveCount: 0,
      subjectiveCount: 0, partialCount: 0, unscoredCount: 0,
    });
  });

  it('会话不存在 -> 404；非本人 -> 403', async () => {
    const deps = mk();
    await expect(mkSvc(deps).submit(1, 99)).rejects.toMatchObject({ status: 404 });
    const deps2 = mk({
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow({ student_id: 42 })) },
    });
    await expect(mkSvc(deps2).submit(1, 77)).rejects.toMatchObject({ status: 403 });
  });
});

describe('ExamsService.finalizeSession 模式降级保护', () => {
  it('已由模型判出定论的主观题，不因交卷时降级为 self_assess 而被覆盖', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
          { id: 3, session_id: 77, question_id: 12, question_order: 3, answer_text: '因为...', is_correct: 1, method: 'ai', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
      // 缺省 mock -> self_assess：模拟交卷时本地探测失败降级
    });
    const r = await mkSvc(deps).submit(1, 77);

    expect(deps.judgeMode.resolve).toHaveBeenCalledWith(1, 'exam:77', undefined);
    // q12 已判对，不得被降级写成 self_assess
    expect(deps.examSessionsRepo.upsertAnswer).not.toHaveBeenCalledWith(
      expect.objectContaining({ questionId: 12, method: 'self_assess' }),
    );
    // 客观题统计只含 q10（q12 是主观题型）
    expect(r.correctCount).toBe(1);
    expect(r.objectiveCount).toBe(1);
  });

  it('预存 method=self_assess 的行（模型模式）不再补判', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWith([paperQuestions[2]]), // 仅 proof
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 3, session_id: 77, question_id: 12, question_order: 3, answer_text: '因为...', is_correct: null, method: 'self_assess', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
      judgeCore: { judgeQuestion: vi.fn() },
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }),
      },
    });
    await mkSvc(deps).submit(1, 77);

    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.upsertAnswer).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
  });

  it('judgeMode.resolve 异常 -> 交卷按自评兜底，不 500', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
      },
      judgeMode: {
        ...mk().judgeMode,
        resolve: vi.fn().mockRejectedValue(new Error('probe down')),
      },
    });
    await expect(mkSvc(deps).submit(1, 77)).resolves.toMatchObject({ totalCount: 3 });
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
  });
});

// ============================================================
// Task 9：交卷发分（math_paper）
// ============================================================

/** 完整 AwardResult；levelUp 是 LevelInfo 对象，wire 形状要求压成 code 字符串。 */
const awardResult = (overrides: any = {}) => ({
  pointsAwarded: 10,
  balance: 60,
  totalEarned: 510,
  levelUp: {
    from: { code: 'pichai', name: '劈柴', index: 0, threshold: 0 },
    to: { code: 'zhutie', name: '铸铁', index: 1, threshold: 500 },
  },
  ...overrides,
});

describe('ExamsService.submit — 交卷发分（math_paper）', () => {
  it('收卷后发分一次：taskCode=math_paper、dedupeKey=paper:<sessionId>，响应 points 段位是 code 字符串', async () => {
    const pointsService = { award: vi.fn().mockResolvedValue(awardResult()) };
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      pointsService,
    });
    const r = await mkSvc(deps).submit(1, 77);

    expect(pointsService.award).toHaveBeenCalledTimes(1);
    expect(pointsService.award).toHaveBeenCalledWith({
      studentId: 1, taskCode: 'math_paper', dedupeKey: 'paper:77', refType: 'exam_session', refId: 77,
    });
    // 发分在 markSubmitted 之后（会话已终态）
    expect(deps.examSessionsRepo.markSubmitted.mock.invocationCallOrder[0])
      .toBeLessThan(pointsService.award.mock.invocationCallOrder[0]);
    expect(r.points).toEqual({ awarded: 10, balance: 60, levelUp: { from: 'pichai', to: 'zhutie' } });
  });

  it('award 抛错 -> 交卷汇总照常返回（积分故障不阻塞交卷）', async () => {
    const pointsService = { award: vi.fn().mockRejectedValue(new Error('ledger down')) };
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
      pointsService,
    });
    const r = await mkSvc(deps).submit(1, 77);

    expect(r).toMatchObject({ correctCount: 0, totalCount: 3 });
    expect(r.points).toBeUndefined();
    // 发分确实被尝试过（异常被吞掉，而不是压根没调）
    expect(pointsService.award).toHaveBeenCalledTimes(1);
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
  });

  it('超时自动收卷路径（getSession）同样发分 —— dedupeKey 是幂等第二道保险', async () => {
    const pointsService = { award: vi.fn().mockResolvedValue(awardResult()) };
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ deadline_at: new Date(Date.now() - 1000) })),
      },
      pointsService,
    });
    await mkSvc(deps).getSession(1, 77);
    expect(pointsService.award).toHaveBeenCalledWith(expect.objectContaining({
      studentId: 1, taskCode: 'math_paper', dedupeKey: 'paper:77',
    }));
  });
});

describe('ExamsService.submit — 埋点（exam_submitted）', () => {
  /** 最小可交卷桩：1 题已答对，无未答/在途分支。 */
  const submitDeps = () =>
    mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
    });

  it('交卷成功（收卷路径）→ 发 exam_submitted：module=exam、refType=exam_session、refId=sessionId', async () => {
    const deps = submitDeps();
    await mkSvc(deps).submit(1, 77);

    expect(deps.events.track).toHaveBeenCalledTimes(1);
    expect(deps.events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'exam_submitted',
      source: 'server',
      studentId: 1,
      module: 'exam',
      refType: 'exam_session',
      refId: 77,
    }));
  });

  it('幂等重交（已 submitted 直接重算返回）→ 不再发事件', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
      },
    });
    await mkSvc(deps).submit(1, 77);

    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.events.track).not.toHaveBeenCalled();
  });

  it('getSession 触发超时自动收卷 → track 收到 exam_submitted（含 props.paperId）', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ deadline_at: new Date(Date.now() - 1000) })),
      },
    });
    await mkSvc(deps).getSession(1, 77);

    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
    expect(deps.events.track).toHaveBeenCalledTimes(1);
    expect(deps.events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'exam_submitted',
      source: 'server',
      studentId: 1,
      module: 'exam',
      refType: 'exam_session',
      refId: 77,
      props: { paperId: 5, scope: 'full' },
    }));
  });
});

describe('ExamsService.getSession', () => {
  it('进行中：返回 answered map（只有 answerText，无对错）+ deadlineAt/remainingSeconds', async () => {
    const deadlineAt = new Date(Date.now() + 600000);
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ deadline_at: deadlineAt })),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
    });
    const r = await mkSvc(deps).getSession(1, 77);
    expect(r.status).toBe('in_progress');
    expect(r.paperTitle).toBe('2025 年期末卷');
    expect(r.deadlineAt).toEqual(deadlineAt);
    expect(r.remainingSeconds).toBeGreaterThan(0);
    expect(r.questions).toHaveLength(3);
    expect(r.answered).toEqual({ 10: { answerText: 'A' } });
    // 白名单：不泄露判题结果
    expect(JSON.stringify(r)).not.toContain('isCorrect');
    expect(JSON.stringify(r)).not.toContain('is_correct');
  });

  it('deadline 已过 -> 自动收卷，status=submitted', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ deadline_at: new Date(Date.now() - 1000) })),
      },
    });
    const r = await mkSvc(deps).getSession(1, 77);
    expect(r.status).toBe('submitted');
    expect(r.remainingSeconds).toBe(0);
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(77);
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 77, method: 'unanswered' }));
  });

  it('已 submitted：直接返回状态，不再收卷/判题', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersBySession: vi.fn().mockResolvedValue([]),
      },
    });
    const r = await mkSvc(deps).getSession(1, 77);
    expect(r.status).toBe('submitted');
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
  });
});

describe('ExamsService.getResults', () => {
  it('in_progress -> 409', async () => {
    const deps = mk({
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow()) },
    });
    await expect(mkSvc(deps).getResults(1, 77)).rejects.toMatchObject({ status: 409 });
  });

  it('submitted：汇总 + items JOIN questions 带 explanation/answer，options 解析；客观题不带自评标记', async () => {
    const deps = mk({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersWithQuestions: vi.fn().mockResolvedValue([
          { question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, text: '选择题 1', type: 'choice', options: '["A. 1", "B. 2"]', explanation: '选 A 因为...', answer: 'A' },
          { question_id: 11, question_order: 2, answer_text: 'x', is_correct: 0, method: 'exact', analysis: '移项符号错误', text: '填空题', type: 'fill_blank', options: null, explanation: '解析 2', answer: '2' },
        ]),
      },
    });
    const r = await mkSvc(deps).getResults(1, 77);
    expect(r.correctCount).toBe(1);
    expect(r.totalCount).toBe(2);
    expect(r.accuracy).toBe(50);
    expect(r.subjectiveCount).toBe(0);
    expect(r.objectiveCount).toBe(2);
    expect(r.items[0]).toEqual({
      questionId: 10, questionNo: 1, subNo: 0, text: '选择题 1', type: 'choice', options: ['A. 1', 'B. 2'],
      materialText: null, materialUrl: null, materialPosition: null,
      answerText: 'A', isCorrect: 1, method: 'exact', hasStandardAnswer: true,
      analysis: null, explanation: '选 A 因为...',
      answer: 'A', needsSelfAssessment: false, selfAssessment: null,
    });
    expect(r.items[1].analysis).toBe('移项符号错误');
    expect(r.items[1].explanation).toBe('解析 2');
    // 全客观（无 NULL）-> 自评查询空列表不发 SQL
    expect(deps.selfAssessRepo.findLatestByStudentAndQuestionIds).toHaveBeenCalledWith(1, []);
  });

  it('主观题（is_correct NULL）：needsSelfAssessment=true + 参考答案 + 恢复最近一次自评；汇总只算客观题', async () => {
    const deps = mk({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersWithQuestions: vi.fn().mockResolvedValue([
          { question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, text: '选择题 1', type: 'choice', options: null, explanation: '解析 1', answer: 'A' },
          { question_id: 12, question_order: 3, answer_text: '因为...', is_correct: null, method: 'self_assess', analysis: null, text: '证明题', type: 'proof', options: null, explanation: null, answer: '参考证明' },
        ]),
      },
      selfAssessRepo: {
        findLatestByStudentAndQuestionIds: vi.fn().mockResolvedValue(new Map([[12, 'correct']])),
      },
    });
    const r = await mkSvc(deps).getResults(1, 77);
    // 自评查询只带 is_correct NULL 的题
    expect(deps.selfAssessRepo.findLatestByStudentAndQuestionIds).toHaveBeenCalledWith(1, [12]);
    const subjective = r.items.find((i) => i.questionId === 12)!;
    expect(subjective.isCorrect).toBeNull();
    expect(subjective.needsSelfAssessment).toBe(true);
    expect(subjective.answer).toBe('参考证明');
    expect(subjective.selfAssessment).toBe('correct');
    // 汇总：correctCount 只数 1，subjectiveCount 数 NULL，accuracy 分母为客观题数（1/1=100）
    expect(r.correctCount).toBe(1);
    expect(r.subjectiveCount).toBe(1);
    expect(r.objectiveCount).toBe(1);
    expect(r.accuracy).toBe(100);
  });

  it('会话不存在 -> 404；非本人 -> 403', async () => {
    const deps = mk();
    await expect(mkSvc(deps).getResults(1, 99)).rejects.toMatchObject({ status: 404 });
    const deps2 = mk({
      examSessionsRepo: { ...mk().examSessionsRepo, findById: vi.fn().mockResolvedValue(sessionRow({ student_id: 42 })) },
    });
    await expect(mkSvc(deps2).getResults(1, 77)).rejects.toMatchObject({ status: 403 });
  });
});

// ============================================================
// 判题模式闸门 + 无参考答案题不入错题本
// ============================================================

describe('ExamsService.selfAssessByMode', () => {
  it('self_assess 模式：只有 short_answer/proof 及数学综合题四类直接自评；填空/计算交由 judgeQuestion 判等', () => {
    expect(selfAssessByMode('self_assess', 'short_answer')).toBe(true);
    expect(selfAssessByMode('self_assess', 'proof')).toBe(true);
    for (const t of ['geometry_synthesis', 'algebra_synthesis', 'new_definition', 'circle_synthesis']) {
      expect(selfAssessByMode('self_assess', t)).toBe(true);
    }
    // fill_blank/calculation 必须先归一化判等（相等 exact、不等才自评）
    expect(selfAssessByMode('self_assess', 'fill_blank')).toBe(false);
    expect(selfAssessByMode('self_assess', 'calculation')).toBe(false);
    expect(selfAssessByMode('self_assess', 'choice')).toBe(false);
    expect(selfAssessByMode('self_assess', 'multi_choice')).toBe(false);
    expect(selfAssessByMode('self_assess', 'true_false')).toBe(false);
  });

  it('local/cloud 模式一律不自评（即使主观题）', () => {
    expect(selfAssessByMode('local', 'short_answer')).toBe(false);
    expect(selfAssessByMode('local', 'fill_blank')).toBe(false);
    expect(selfAssessByMode('cloud', 'proof')).toBe(false);
  });
});

describe('ExamsService.finalizeSession 无答案题（no_standard_answer）', () => {
  it('未作答且无参考答案 -> 落 no_standard_answer（is_correct/score NULL），不写错题本、不进分母', async () => {
    const deps = mk();
    deps.examPapersRepo.findById.mockResolvedValue(paperRow);
    deps.examPapersRepo.findQuestionsByPaperId.mockResolvedValue([
      { questionId: 10, questionNo: 1, text: '无答案题', type: 'choice', options: null, materialText: null, hasAnswer: 0 },
    ]);
    deps.examSessionsRepo.findById.mockResolvedValue(sessionRow());
    deps.examSessionsRepo.findAnswersBySession
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: null,
          is_correct: null, score: null, method: 'no_standard_answer', analysis: null, error_type: null, judged_at: new Date() },
      ]);

    const r = await mkSvc(deps).submit(1, 77);

    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 10, isCorrect: null, score: null, method: 'no_standard_answer',
    }));
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
    expect(r).toMatchObject({ correctCount: 0, totalCount: 0, accuracy: 0, subjectiveCount: 0, unscoredCount: 1 });
  });

  it('整卷 35 题全无参考答案（英语 974 卷）：全部 no_standard_answer、不判不计、不写错题本', async () => {
    // short_answer + 英语：自评模式本来会命中——本用例同时钉住「无答案分支优先于自评」
    const noAnswerQuestions = Array.from({ length: 35 }, (_, i) => ({
      questionId: 900 + i, questionNo: i + 1, subNo: 0, text: `英语题 ${i + 1}`, type: 'short_answer',
      options: null, materialText: null, materialUrl: null, subjectId: 3, hasAnswer: 0,
    }));
    const deps = mk({
      examPapersRepo: {
        findPapers: vi.fn().mockResolvedValue([]),
        findById: vi.fn().mockResolvedValue({ ...paperRow, subject_id: 3 }),
        findQuestionsByPaperId: vi.fn().mockResolvedValue(noAnswerQuestions),
      },
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ subject_id: 3 })),
        findAnswersBySession: vi.fn()
          .mockResolvedValueOnce([])
          .mockResolvedValue(noAnswerQuestions.map((q) => ({
            id: q.questionId, session_id: 77, question_id: q.questionId, question_order: q.questionNo,
            answer_text: null, is_correct: null, score: null, method: 'no_standard_answer',
            analysis: null, error_type: null, judged_at: new Date(),
          }))),
      },
    });

    const summary = await mkSvc(deps).submit(1, 77);

    const saved = deps.examSessionsRepo.upsertAnswer.mock.calls.map((c: any[]) => c[0]);
    expect(saved).toHaveLength(35);
    expect(saved.every((a: any) => a.method === 'no_standard_answer')).toBe(true);
    expect(saved.every((a: any) => a.isCorrect === null && a.score === null)).toBe(true);
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
    expect(summary.unscoredCount).toBe(35);
    expect(summary.totalCount).toBe(0);     // 有效题数 = 35 - 35
    expect(summary.accuracy).toBe(0);
    expect(summary.subjectiveCount).toBe(0);
  });

  it('38 题（35 有答案 + 3 道空答案 short_answer）：totalCount=35、unscoredCount=3，空答案题不进主观题', async () => {
    // 英语真实形状（1008 卷）：题单 38 题，其中 3 道 short_answer 无参考答案。
    // 其中 1 道学生写了作文（有作答文本但无答案）——同样落 no_standard_answer 且保留 answerText。
    const answeredQuestions = Array.from({ length: 35 }, (_, i) => ({
      questionId: 900 + i, questionNo: i + 1, subNo: 0, text: `选择 ${i + 1}`, type: 'choice',
      options: null, materialText: null, materialUrl: null, subjectId: 3, hasAnswer: 1,
    }));
    const noAnswerQuestions = Array.from({ length: 3 }, (_, i) => ({
      questionId: 980 + i, questionNo: 36 + i, subNo: 0, text: `作文 ${i + 1}`, type: 'short_answer',
      options: null, materialText: null, materialUrl: null, subjectId: 3, hasAnswer: 0,
    }));
    const correctRow = (q: { questionId: number; questionNo: number }) => ({
      id: q.questionId, session_id: 77, question_id: q.questionId, question_order: q.questionNo,
      answer_text: 'A', is_correct: 1, score: null, method: 'exact', analysis: null, error_type: null, judged_at: new Date(),
    });
    const deps = mk({
      examPapersRepo: {
        findPapers: vi.fn().mockResolvedValue([]),
        findById: vi.fn().mockResolvedValue({ ...paperRow, subject_id: 3 }),
        findQuestionsByPaperId: vi.fn().mockResolvedValue([...answeredQuestions, ...noAnswerQuestions]),
      },
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ subject_id: 3 })),
        findAnswersBySession: vi.fn()
          // 收卷前：35 题已判对 + 第 36 题（无答案）在途且有作答文本
          .mockResolvedValueOnce([
            ...answeredQuestions.map(correctRow),
            { id: 980, session_id: 77, question_id: 980, question_order: 36, answer_text: '我的作文',
              is_correct: null, score: null, method: null, analysis: null, error_type: null, judged_at: null },
          ])
          // 收卷后终态：35 题判对 + 3 道无答案题全部 no_standard_answer
          .mockResolvedValue([
            ...answeredQuestions.map(correctRow),
            { id: 980, session_id: 77, question_id: 980, question_order: 36, answer_text: '我的作文',
              is_correct: null, score: null, method: 'no_standard_answer', analysis: null, error_type: null, judged_at: new Date() },
            { id: 981, session_id: 77, question_id: 981, question_order: 37, answer_text: null,
              is_correct: null, score: null, method: 'no_standard_answer', analysis: null, error_type: null, judged_at: new Date() },
            { id: 982, session_id: 77, question_id: 982, question_order: 38, answer_text: null,
              is_correct: null, score: null, method: 'no_standard_answer', analysis: null, error_type: null, judged_at: new Date() },
          ]),
      },
    });

    const summary = await mkSvc(deps).submit(1, 77);

    // 3 道空答案题：即使 1 道有作答文本，也保留文本并落 no_standard_answer（不判不计）
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 980, answerText: '我的作文', isCorrect: null, score: null, method: 'no_standard_answer',
    }));
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 981, answerText: null, isCorrect: null, score: null, method: 'no_standard_answer',
    }));
    expect(deps.judgeCore.judgeQuestion).not.toHaveBeenCalled();
    expect(deps.mainErrorRepo.create).not.toHaveBeenCalled();
    // 分母 35（=38-3）；3 道空答案题 is_correct=NULL 但不得混进 subjectiveCount
    expect(summary).toEqual({
      paperId: 5, scope: 'full',
      correctCount: 35, totalCount: 35, accuracy: 100, objectiveCount: 35,
      subjectiveCount: 0, partialCount: 0, unscoredCount: 3,
    });
  });

  it('未作答但有参考答案 -> 仍按未答计错并写错题本（旧行为）', async () => {
    const deps = mk();
    deps.examPapersRepo.findById.mockResolvedValue(paperRow);
    deps.examPapersRepo.findQuestionsByPaperId.mockResolvedValue([
      { questionId: 10, questionNo: 1, text: '正常题', type: 'choice', options: null, materialText: null, hasAnswer: 1 },
    ]);
    deps.examSessionsRepo.findAnswersBySession.mockResolvedValue([]);
    deps.examSessionsRepo.findById.mockResolvedValue(sessionRow());

    await mkSvc(deps).submit(1, 77);

    expect(deps.mainErrorRepo.create).toHaveBeenCalled();
  });
});

describe('ExamsService.summarize 统计范围（题单变更边界）', () => {
  it('已交卷重提：answers 残留题单外（停用题）的 no_standard_answer 行不计 unscored，totalCount 不为负', async () => {
    const staleRow = (questionId: number) => ({
      id: questionId, session_id: 77, question_id: questionId, question_order: 1,
      answer_text: null, is_correct: null, score: null, method: 'no_standard_answer',
      analysis: null, error_type: null, judged_at: new Date(),
    });
    const deps = mk({
      examPapersRepo: {
        findPapers: vi.fn().mockResolvedValue([]),
        findById: vi.fn().mockResolvedValue(paperRow),
        // 交卷后 q99 被停用（is_active=0 / in_exam=0）：题单只剩 q10
        findQuestionsByPaperId: vi.fn().mockResolvedValue([
          { questionId: 10, questionNo: 1, text: '无答案题', type: 'choice', options: null, hasAnswer: 0 },
        ]),
      },
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersBySession: vi.fn().mockResolvedValue([staleRow(10), staleRow(99)]),
      },
    });

    const r = await mkSvc(deps).submit(1, 77);

    // 只统计题单内的 q10：unscored=1、有效题数=0（不限定范围会得到 unscored=2 / total=-1）
    expect(r).toMatchObject({ totalCount: 0, unscoredCount: 1, correctCount: 0, accuracy: 0 });
    expect(r.totalCount).toBeGreaterThanOrEqual(0);
  });

  it('hasAnswer 缺字段（undefined）不按「无答案」处理：宁可入错题本，也不静默抹题', async () => {
    const deps = mk();
    deps.examPapersRepo.findById.mockResolvedValue(paperRow);
    deps.examPapersRepo.findQuestionsByPaperId.mockResolvedValue([
      // 数据不完整：hasAnswer 缺失
      { questionId: 10, questionNo: 1, text: '正常题', type: 'choice', options: null, materialText: null },
    ]);
    deps.examSessionsRepo.findById.mockResolvedValue(sessionRow());
    deps.examSessionsRepo.findAnswersBySession.mockResolvedValue([]);

    const r = await mkSvc(deps).submit(1, 77);

    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 10, isCorrect: 0, method: 'unanswered',
    }));
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ totalCount: 1, unscoredCount: 0 });
  });
});

describe('ExamsService.getResults 无参考答案题', () => {
  it('no_standard_answer 行：hasStandardAnswer=false、needsSelfAssessment=false、不进自评恢复查询/分母', async () => {
    const deps = mk({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersWithQuestions: vi.fn().mockResolvedValue([
          { question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null,
            text: '选择题', type: 'choice', options: null, explanation: null, answer: 'A' },
          { question_id: 11, question_order: 2, answer_text: '写了点东西', is_correct: null, method: 'no_standard_answer', analysis: null,
            text: '无参考答案题', type: 'short_answer', options: null, explanation: null, answer: '' },
        ]),
      },
    });

    const res = await mkSvc(deps).getResults(1, 77);

    // 无答案题不能自评 -> 自评恢复查询只带真正待自评的题（这里没有）
    expect(deps.selfAssessRepo.findLatestByStudentAndQuestionIds).toHaveBeenCalledWith(1, []);
    const unscored = res.items.find((i) => i.method === 'no_standard_answer')!;
    expect(unscored.isCorrect).toBeNull();
    expect(unscored.hasStandardAnswer).toBe(false);
    expect(unscored.needsSelfAssessment).toBe(false);
    expect(res.items.find((i) => i.questionId === 10)!.hasStandardAnswer).toBe(true);
    // 汇总从分母剔除无答案题：有效 1 题、答对 1 题 -> 100%
    expect(res).toMatchObject({ totalCount: 1, unscoredCount: 1, correctCount: 1, accuracy: 100 });
  });

  it('hasStandardAnswer 以落库 method 为准：答案列后来补了内容，method=no_standard_answer 仍为 false', async () => {
    const deps = mk({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersWithQuestions: vi.fn().mockResolvedValue([
          { question_id: 11, question_order: 2, answer_text: '写了点东西', is_correct: null, method: 'no_standard_answer', analysis: null,
            text: '无参考答案题', type: 'short_answer', options: null, explanation: null, answer: '后来补录的参考答案' },
        ]),
      },
    });

    const res = await mkSvc(deps).getResults(1, 77);

    const item = res.items[0];
    expect(item.hasStandardAnswer).toBe(false);
    expect(item.needsSelfAssessment).toBe(false);
    // 参考答案本身仍透出（结果页展示），只是不当作可自评的标准答案
    expect(item.answer).toBe('后来补录的参考答案');
    expect(res).toMatchObject({ totalCount: 0, unscoredCount: 1 });
  });
});

describe('ExamsService 交卷发分任务码', () => {
  it.each([
    [4, 'physics_paper'],
    [5, 'chemistry_paper'],
    [9, 'politics_paper'],
    [1, 'math_paper'],
    [2, 'cn_paper'],
  ])('subjectId=%i -> %s', async (subjectId, taskCode) => {
    const deps = mk();
    deps.examPapersRepo.findById.mockResolvedValue({ ...paperRow, subject_id: subjectId });
    deps.examPapersRepo.findQuestionsByPaperId.mockResolvedValue([]);
    deps.examSessionsRepo.findAnswersBySession.mockResolvedValue([]);
    deps.examSessionsRepo.findById.mockResolvedValue(sessionRow({ subject_id: subjectId }));

    await mkSvc(deps).submit(1, 77);

    expect(deps.pointsService.award).toHaveBeenCalledWith(expect.objectContaining({ taskCode }));
  });
});


describe('ExamsService.summarize 客观题统计', () => {
  it('模型判过的主观题不计入客观题正确率', () => {
    const svc = mkSvc(mk());
    const summary = (svc as any).summarize(
      4,
      [
        { question_id: 1, is_correct: 1, score: 1, method: 'exact' },   // 客观对
        { question_id: 2, is_correct: 0, score: 0, method: 'exact' },   // 客观错
        { question_id: 3, is_correct: 1, score: null, method: 'ai' },   // 主观简答，模型判对
        { question_id: 4, is_correct: null, score: null, method: 'self_assess' }, // 待自评
      ],
      new Set([1, 2, 3, 4]),
      new Set([3]),
    );
    expect(summary.objectiveCount).toBe(2);
    expect(summary.correctCount).toBe(1);
    expect(summary.accuracy).toBe(50);
    expect(summary.subjectiveCount).toBe(1); // 只算待自评
  });
});

describe('多选部分得分（score = 0.5）计入正确率', () => {
  it('全对 1 题 + 选对不全 1 题 + 错 1 题 -> accuracy 50，partialCount 1', async () => {
    const deps = mk({
      // 三题都是客观题型（proof/short_answer 不计入客观题统计）
      examPapersRepo: papersRepoWith(paperQuestions.map((q) => ({ ...q, type: 'multi_choice' }))),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'AB', is_correct: 1, score: '1.00', method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
          { id: 2, session_id: 77, question_id: 11, question_order: 2, answer_text: 'A', is_correct: 0, score: '0.50', method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
          { id: 3, session_id: 77, question_id: 12, question_order: 3, answer_text: 'D', is_correct: 0, score: '0.00', method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
    });

    const r = await mkSvc(deps).submit(1, 77);

    expect(r.accuracy).toBe(50);        // (1 + 0.5 + 0) / 3
    expect(r.correctCount).toBe(1);     // 只有全对算「答对」
    expect(r.partialCount).toBe(1);
  });

  it('旧数据没有 score 时退回 is_correct（不因为新列全空而把正确率算成 0）', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({ status: 'submitted' })),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { id: 1, session_id: 77, question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, score: null, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
          { id: 2, session_id: 77, question_id: 11, question_order: 2, answer_text: 'B', is_correct: 0, score: null, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
    });

    const r = await mkSvc(deps).submit(1, 77);

    // 只回了 2 条客观题答案（q12 proof 属主观题型、且无作答行）：分母 2，得分 1 -> 50
    expect(r.accuracy).toBe(50);
    expect(r.objectiveCount).toBe(2);
    expect(r.partialCount).toBe(0);
  });
});

describe('ExamsService — 选题会话范围贯穿', () => {
  const selectedSession = (o: any = {}) => sessionRow({
    scope_key: 'selected:1,2', question_ids: '[10, 11]', ...o,
  });

  it('getSession 只返回选中题并带 scope/questionNos/paperId', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession()),
      },
    });
    const r = await mkSvc(deps).getSession(1, 77);
    expect(r).toMatchObject({ scope: 'selected', questionNos: [1, 2], paperId: 5 });
    expect(r.questions.map((q) => q.questionId)).toEqual([10, 11]);
  });

  it('submitAnswer 拒绝不在会话范围的题', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession()),
      },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 12, answerText: 'x' }))
      .rejects.toMatchObject({ status: 400, message: '题目不在本次考试题单中' });
  });

  it('finalize 只处理选中题，不写未选中错题；选题不发积分；props 带 scope/selectedQuestionCount', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWith([paperQuestions[0], objectiveSecondQuestion, paperQuestions[2]]),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession({ scope_key: 'selected:1', question_ids: '[10]' })),
        findAnswersBySession: vi.fn().mockResolvedValue([]),
      },
    });
    const r = await mkSvc(deps).submit(1, 77);
    expect(r).toMatchObject({ scope: 'selected', questionNos: [1], paperId: 5 });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledTimes(1);
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({ questionId: 10 }));
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(1);
    expect(deps.pointsService.award).not.toHaveBeenCalled();
    expect(r.points).toBeUndefined();
    expect(deps.events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'exam_submitted',
      props: { paperId: 5, scope: 'selected', selectedQuestionCount: 1 },
    }));
  });

  it('整卷 finalize 仍发积分且 props 为 scope=full', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
      },
    });
    await mkSvc(deps).submit(1, 77);
    expect(deps.pointsService.award).toHaveBeenCalledTimes(1);
    expect(deps.events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'exam_submitted', props: { paperId: 5, scope: 'full' },
    }));
  });

  it('getResults 选题会话只保留选中题答案行；范围非法/空交集仍 500', async () => {
    const rows = [
      { question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, text: '选择题 1', type: 'choice', options: '["A. 1", "B. 2"]', explanation: null, answer: 'A' },
      { question_id: 12, question_order: 3, answer_text: '错', is_correct: 0, method: 'exact', analysis: null, text: '未选题', type: 'choice', options: null, explanation: null, answer: 'B' },
    ];
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow({
          status: 'submitted', scope_key: 'selected:1', question_ids: '[10]',
        })),
        findAnswersWithQuestions: vi.fn().mockResolvedValue(rows),
      },
    });
    const r = await mkSvc(deps).getResults(1, 77);
    expect(r).toMatchObject({ scope: 'selected', questionNos: [1], paperId: 5 });
    expect(r.items.map((i) => i.questionId)).toEqual([10]);
    expect(r.totalCount).toBe(1);
    expect(r.correctCount).toBe(1);

    for (const question_ids of ['{bad', '[]', '[99999]']) {
      const badDeps = mk({
        examPapersRepo: papersRepoWithPaper(),
        examSessionsRepo: {
          ...mk().examSessionsRepo,
          findById: vi.fn().mockResolvedValue(sessionRow({
            status: 'submitted', scope_key: 'selected:1', question_ids,
          })),
          findAnswersWithQuestions: vi.fn().mockResolvedValue(rows),
        },
      });
      const svc = mkSvc(badDeps);
      const errorSpy = vi.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
      await expect(svc.getResults(1, 77)).rejects.toMatchObject({ status: 500 });
      expect(errorSpy).toHaveBeenCalled();
    }
  });

  it('question_ids 非法或与可考题交集为空 → 500 + logger.error', async () => {
    for (const question_ids of ['{bad', '[]', '[99999]']) {
      const deps = mk({
        examPapersRepo: papersRepoWithPaper(),
        examSessionsRepo: {
          ...mk().examSessionsRepo,
          findById: vi.fn().mockResolvedValue(selectedSession({ question_ids })),
        },
      });
      await expect(mkSvc(deps).getSession(1, 77)).rejects.toMatchObject({ status: 500 });
    }
    const badDeps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession({ question_ids: '[]' })),
      },
    });
    const svc = mkSvc(badDeps);
    const errorSpy = vi.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
    await expect(svc.getSession(1, 77)).rejects.toMatchObject({ status: 500 });
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe('ExamsService.listInProgress', () => {
  it('返回未过期整卷/选题会话并按 scope/题目范围计算题数', async () => {
    const full = sessionRow({ id: 90, scope_key: 'full', question_ids: null });
    const sel = sessionRow({
      id: 91, scope_key: 'selected:1,2', question_ids: '[10,11]', started_at: new Date(), duration_minutes: 15,
    });
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressByStudentPaper: vi.fn().mockResolvedValue([full, sel]),
      },
    });
    const r = await mkSvc(deps).listInProgress(1, 5);
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toMatchObject({ sessionId: 90, paperId: 5, scope: 'full', questionCount: 3 });
    expect(r.items[0].questionNos).toBeUndefined();
    expect(r.items[1]).toMatchObject({
      sessionId: 91, paperId: 5, scope: 'selected', questionNos: [1, 2], questionCount: 2, durationMinutes: 15,
    });
  });

  it('paperId 非正整数 → 400', async () => {
    await expect(mkSvc(mk()).listInProgress(1, 0)).rejects.toMatchObject({ status: 400 });
  });
});

describe('ExamsService.getPaperDetail — subjectId 与 hasAnswer', () => {
  it('返回 subjectId 与每题 hasAnswer 布尔，不下发答案正文', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWith([
        { ...paperQuestions[0], hasAnswer: 1 },
        { ...paperQuestions[1], hasAnswer: 0 },
      ]),
    });
    const r = await mkSvc(deps).getPaperDetail(5);
    expect(r.subjectId).toBe(1);
    expect(r.questions.map((q) => q.hasAnswer)).toEqual([true, false]);
    expect((r.questions[0] as any).answer).toBeUndefined();
  });
});

describe('ExamsService 定时收卷（deadline + 5 分钟宽限期后兜底）', () => {
  const expiredSession = (o: any = {}) => sessionRow({
    id: 88,
    status: 'in_progress',
    deadline_at: new Date(Date.now() - 6 * 60 * 1000),
    ...o,
  });

  it('扫描到过期挂起会话 → 走完整收卷：judge/unanswered 落库 + markSubmitted + 发分 + 埋点', async () => {
    const expired = expiredSession();
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findExpiredInProgress: vi.fn().mockResolvedValue([expired]),
        findAnswersBySession: vi.fn().mockResolvedValue([
          { question_id: 10, question_order: 1, answer_text: 'A', is_correct: 1, method: 'exact', analysis: null, error_type: null, judged_at: new Date() },
          { question_id: 11, question_order: 2, answer_text: null, is_correct: null, method: 'self_assess', analysis: null, error_type: null, judged_at: new Date() },
          { question_id: 12, question_order: 3, answer_text: null, is_correct: null, method: 'self_assess', analysis: null, error_type: null, judged_at: new Date() },
        ]),
      },
    });

    await expect(mkSvc(deps).sweepExpiredSessions()).resolves.toBe(1);

    expect(deps.examSessionsRepo.findExpiredInProgress).toHaveBeenCalledWith(100);
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(88);
    expect(deps.pointsService.award).toHaveBeenCalledTimes(1);
    expect(deps.events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'exam_submitted', refId: 88, props: expect.objectContaining({ paperId: 5, scope: 'full' }),
    }));
  });

  it('单条收卷抛错不中断其余会话，返回成功条数', async () => {
    const bad = expiredSession({ id: 81 });
    const ok = expiredSession({ id: 82 });
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findExpiredInProgress: vi.fn().mockResolvedValue([bad, ok]),
        markSubmitted: vi.fn()
          .mockRejectedValueOnce(new Error('db down'))
          .mockResolvedValueOnce(1),
        findAnswersBySession: vi.fn().mockResolvedValue([]),
      },
    });

    await expect(mkSvc(deps).sweepExpiredSessions()).resolves.toBe(1);
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledTimes(2);
  });

  it('扫描查询异常只记日志、不抛出；下一轮仍可执行', async () => {
    const deps = mk({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findExpiredInProgress: vi.fn()
          .mockRejectedValueOnce(new Error('db down'))
          .mockResolvedValueOnce([]),
      },
    });
    const svc = mkSvc(deps);
    await expect(svc.sweepExpiredSessions()).resolves.toBe(0);
    await expect(svc.sweepExpiredSessions()).resolves.toBe(0);
    expect(deps.examSessionsRepo.findExpiredInProgress).toHaveBeenCalledTimes(2);
  });

  it('上一轮未结束时跳过并发扫描', async () => {
    const deferredFind = deferred<any[]>();
    const deps = mk({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findExpiredInProgress: vi.fn().mockReturnValueOnce(deferredFind.promise),
      },
    });
    const svc = mkSvc(deps);
    const first = svc.sweepExpiredSessions();
    await expect(svc.sweepExpiredSessions()).resolves.toBe(0);
    expect(deps.examSessionsRepo.findExpiredInProgress).toHaveBeenCalledTimes(1);
    deferredFind.resolve([]);
    await expect(first).resolves.toBe(0);
  });

  it('并发已由其它路径收卷（markSubmitted affectedRows=0）→ 不重复发分、不重复埋点', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findExpiredInProgress: vi.fn().mockResolvedValue([expiredSession({ id: 90 })]),
        markSubmitted: vi.fn().mockResolvedValue(0),
        findAnswersBySession: vi.fn().mockResolvedValue([]),
      },
    });
    const svc = mkSvc(deps);
    await expect(svc.sweepExpiredSessions()).resolves.toBe(1);
    expect(deps.pointsService.award).not.toHaveBeenCalled();
    expect(deps.events.track).not.toHaveBeenCalled();
  });

  it('onModuleInit 启动定时器并立即扫描；onModuleDestroy 停止定时器', async () => {
    vi.useFakeTimers();
    try {
      const deps = mk({
        examSessionsRepo: {
          ...mk().examSessionsRepo,
          findExpiredInProgress: vi.fn().mockResolvedValue([]),
        },
      });
      const svc = mkSvc(deps);
      svc.onModuleInit();
      await Promise.resolve();
      expect(deps.examSessionsRepo.findExpiredInProgress).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60000);
      expect(deps.examSessionsRepo.findExpiredInProgress).toHaveBeenCalledTimes(2);
      svc.onModuleDestroy();
      await vi.advanceTimersByTimeAsync(120000);
      expect(deps.examSessionsRepo.findExpiredInProgress).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
