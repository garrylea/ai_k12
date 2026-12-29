import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { PracticeHistoryService } from './practice-history.service.js';

const mkExamSession = (over: any = {}) => ({
  id: 1, student_id: 7, paper_id: 10, subject_id: 4, status: 'submitted',
  duration_minutes: 60, started_at: new Date('2026-11-01T06:00:00Z'),
  deadline_at: new Date('2026-11-01T07:00:00Z'), submitted_at: new Date('2026-11-01T06:40:00Z'),
  created_at: new Date(), updated_at: new Date(), title: '北师大物理实验卷',
  ...over,
});

const mkSpecialSession = (over: any = {}) => ({
  id: 5, session_uid: 'uid-5', student_id: 7, subject_id: 2, module: 'chinese_dictation',
  title: '默写专项·静夜思', question_count: 1, started_at: new Date('2026-10-31T11:30:00Z'),
  completed_at: new Date('2026-10-31T11:35:00Z'),
  ...over,
});

const mkPaperBatchRecord = (over: any = {}) => ({
  id: 41,
  session_id: 88,
  student_id: 7,
  subject_id: 1,
  paper_id: 12,
  batch_key: '100,101',
  title: '分段练习：2025 海淀一模 · 第 1–2 题',
  question_ids: JSON.stringify([100, 101]),
  total_count: 2,
  correct_count: 1,
  unscored_count: 0,
  completed_at: new Date('2026-11-03T08:00:00Z'),
  created_at: new Date('2026-11-03T08:00:00Z'),
  updated_at: new Date('2026-11-03T08:00:00Z'),
  ...over,
});

function make() {
  const examSessionsRepo = {
    listSubmittedByStudent: vi.fn().mockResolvedValue([]),
    countSubmittedByStudent: vi.fn().mockResolvedValue(0),
    countAnswersBySession: vi.fn().mockResolvedValue({ total: 0, correct: 0, unscored: 0 }),
    countAnswerBreakdownBySession: vi.fn().mockResolvedValue({
      total: 0, correct: 0, unscored: 0,
      objectiveCount: 0, objectiveCorrectCount: 0,
      selfAssessCount: 0, selfAssessedCount: 0, selfAssessCorrectCount: 0,
    }),
    findAnswersWithQuestions: vi.fn().mockResolvedValue([]),
    findAnswersBySession: vi.fn().mockResolvedValue([]),
    findQuestionIdsBySession: vi.fn().mockResolvedValue([]),
    findByIdOwned: vi.fn().mockResolvedValue(null),
  };
  const specialSessionsRepo = {
    listByStudent: vi.fn().mockResolvedValue([]),
    countByStudent: vi.fn().mockResolvedValue(0),
    findByIdOwned: vi.fn().mockResolvedValue(null),
  };
  const specialAnswersRepo = {
    listBySession: vi.fn().mockResolvedValue([]),
    countBySession: vi.fn().mockResolvedValue({ total: 0, correct: 0 }),
    findQuestionIdsBySession: vi.fn().mockResolvedValue([]),
  };
  const selfAssessRepo = {
    findLatestByStudentAndQuestionIds: vi.fn().mockResolvedValue(new Map()),
  };
  const paperBatchRecordsRepo = {
    listByStudent: vi.fn().mockResolvedValue([]),
    countByStudent: vi.fn().mockResolvedValue(0),
    findByIdOwned: vi.fn().mockResolvedValue(null),
  };
  const passagesRepo = { findById: vi.fn().mockResolvedValue(null) };
  const questionsRepo = {
    findKpIdsByQuestionIds: vi.fn().mockResolvedValue(new Map<number, number>()),
    findKpRefsByQuestionIds: vi.fn().mockResolvedValue(new Map()),
  };
  const historyPractice = {
    loadRedoQuestion: vi.fn().mockResolvedValue(null),
    startSimilar: vi.fn(),
  };
  const service = new PracticeHistoryService(
    examSessionsRepo as never, specialSessionsRepo as never,
    specialAnswersRepo as never, selfAssessRepo as never, passagesRepo as never,
    questionsRepo as never, historyPractice as never,
    paperBatchRecordsRepo as never,
  );
  return {
    service,
    examSessionsRepo,
    specialSessionsRepo,
    specialAnswersRepo,
    selfAssessRepo,
    paperBatchRecordsRepo,
    passagesRepo,
    questionsRepo,
    historyPractice,
  };
}

describe('PracticeHistoryService.list', () => {
  let h: ReturnType<typeof make>;
  beforeEach(() => { h = make(); });

  it('考试 + 专项合并按开始时间倒序', async () => {
    h.examSessionsRepo.listSubmittedByStudent.mockResolvedValue([mkExamSession()]);
    h.specialSessionsRepo.listByStudent.mockResolvedValue([mkSpecialSession()]);
    h.examSessionsRepo.countAnswerBreakdownBySession.mockResolvedValue({
      total: 10, correct: 7, unscored: 0,
      objectiveCount: 10, objectiveCorrectCount: 7,
      selfAssessCount: 0, selfAssessedCount: 0, selfAssessCorrectCount: 0,
    });
    h.specialAnswersRepo.countBySession.mockResolvedValue({ total: 1, correct: 0 });
    h.examSessionsRepo.countSubmittedByStudent.mockResolvedValue(1);
    h.specialSessionsRepo.countByStudent.mockResolvedValue(1);

    const r = await h.service.list({ studentId: 7 });

    expect(r.items).toHaveLength(2);
    expect(r.items[0].title).toBe('北师大物理实验卷'); // 11-01 在前
    expect(r.items[0].source).toBe('exam');
    expect(r.items[0].correctCount).toBe(7);
    expect(r.items[0].unscoredCount).toBe(0);
    expect(r.items[1].title).toBe('默写专项·静夜思'); // 10-31 在后
    expect(r.items[1].source).toBe('special');
    expect(r.items[1].unscoredCount).toBe(0);
    expect(r.total).toBe(2);
    expect(r.page).toBe(1);
    expect(r.pageSize).toBe(20);
  });

  it('考试列表项透传客观题/主观自评拆分计数', async () => {
    h.examSessionsRepo.listSubmittedByStudent.mockResolvedValue([mkExamSession()]);
    h.examSessionsRepo.countAnswerBreakdownBySession.mockResolvedValue({
      total: 4, correct: 0, unscored: 0,
      objectiveCount: 1, objectiveCorrectCount: 0,
      selfAssessCount: 3, selfAssessedCount: 2, selfAssessCorrectCount: 2,
    });
    h.examSessionsRepo.countSubmittedByStudent.mockResolvedValue(1);

    const r = await h.service.list({ studentId: 7 });

    expect(h.examSessionsRepo.countAnswerBreakdownBySession).toHaveBeenCalledWith(1, 7);
    expect(r.items[0]).toMatchObject({
      totalCount: 4,
      objectiveCount: 1,
      objectiveCorrectCount: 0,
      selfAssessCount: 3,
      selfAssessedCount: 2,
      selfAssessCorrectCount: 2,
    });
  });

  it('整卷无参考答案：计数块透传 total/correct/unscored（total 已排除无答案题）', async () => {
    h.examSessionsRepo.listSubmittedByStudent.mockResolvedValue([mkExamSession()]);
    h.examSessionsRepo.countAnswerBreakdownBySession.mockResolvedValue({
      total: 0, correct: 0, unscored: 32,
      objectiveCount: 0, objectiveCorrectCount: 0,
      selfAssessCount: 0, selfAssessedCount: 0, selfAssessCorrectCount: 0,
    });
    h.examSessionsRepo.countSubmittedByStudent.mockResolvedValue(1);

    const r = await h.service.list({ studentId: 7 });

    expect(r.items[0]).toMatchObject({ totalCount: 0, correctCount: 0, unscoredCount: 32 });
  });

  it('带 subjectId 时两端都筛选', async () => {
    await h.service.list({ studentId: 7, subjectId: 4 });
    expect(h.examSessionsRepo.listSubmittedByStudent).toHaveBeenCalledWith(
      expect.objectContaining({ subjectId: 4 }),
    );
    expect(h.specialSessionsRepo.listByStudent).toHaveBeenCalledWith(
      7, expect.objectContaining({ subjectId: 4, excludePaperPractice: true }),
    );
    expect(h.examSessionsRepo.countSubmittedByStudent).toHaveBeenCalledWith(7, 4);
    expect(h.specialSessionsRepo.countByStudent).toHaveBeenCalledWith(
      7, { subjectId: 4, excludePaperPractice: true },
    );
  });

  it('merges paper-practice batch records and excludes the parent session from regular specials', async () => {
    h.paperBatchRecordsRepo.listByStudent.mockResolvedValue([mkPaperBatchRecord()]);
    h.paperBatchRecordsRepo.countByStudent.mockResolvedValue(1);

    const r = await h.service.list({ studentId: 7 });

    expect(h.specialSessionsRepo.listByStudent).toHaveBeenCalledWith(
      7, expect.objectContaining({ excludePaperPractice: true }),
    );
    expect(h.specialSessionsRepo.countByStudent).toHaveBeenCalledWith(
      7, { subjectId: undefined, excludePaperPractice: true },
    );
    expect(r.items[0]).toMatchObject({
      source: 'paper_practice',
      sessionId: 41,
      subjectId: 1,
      title: '分段练习：2025 海淀一模 · 第 1–2 题',
      totalCount: 2,
      correctCount: 1,
      unscoredCount: 0,
    });
    expect(r.total).toBe(1);
  });

  it('列表项携带 questionIds（考试/专项/分段），列表行可直接推荐精选题单', async () => {
    h.examSessionsRepo.listSubmittedByStudent.mockResolvedValue([mkExamSession()]);
    h.examSessionsRepo.findQuestionIdsBySession.mockResolvedValue([100, 101]);
    h.specialSessionsRepo.listByStudent.mockResolvedValue([mkSpecialSession()]);
    h.specialAnswersRepo.findQuestionIdsBySession.mockResolvedValue([200]);
    h.paperBatchRecordsRepo.listByStudent.mockResolvedValue([mkPaperBatchRecord()]);
    h.examSessionsRepo.countSubmittedByStudent.mockResolvedValue(1);
    h.specialSessionsRepo.countByStudent.mockResolvedValue(1);
    h.paperBatchRecordsRepo.countByStudent.mockResolvedValue(1);

    const r = await h.service.list({ studentId: 7 });

    const bySource = new Map(r.items.map((item) => [item.source, item.questionIds]));
    expect(bySource.get('exam')).toEqual([100, 101]);
    expect(bySource.get('special')).toEqual([200]);
    expect(bySource.get('paper_practice')).toEqual([100, 101]);
    expect(h.examSessionsRepo.findQuestionIdsBySession).toHaveBeenCalledWith(1);
    expect(h.specialAnswersRepo.findQuestionIdsBySession).toHaveBeenCalledWith(5);
  });

  it('pageSize 上限 50、下限 1；page 最小 1', async () => {
    const r1 = await h.service.list({ studentId: 7, page: 0, pageSize: 999 });
    expect(r1.page).toBe(1);
    expect(r1.pageSize).toBe(50);
    const r2 = await h.service.list({ studentId: 7, page: 2, pageSize: 0 });
    expect(r2.pageSize).toBe(20); // 0 被 `|| 20` 兜底
  });

  it('第 2 页跨表切片正确（两端各取 offset+pageSize 再 slice）', async () => {
    // 构造 3 条考试（11-03, 11-01, 10-30）+ 3 条专项（11-02, 10-31, 10-29）
    h.examSessionsRepo.listSubmittedByStudent.mockResolvedValue([
      mkExamSession({ id: 1, started_at: new Date('2026-11-03T00:00:00Z') }),
      mkExamSession({ id: 2, started_at: new Date('2026-11-01T00:00:00Z') }),
      mkExamSession({ id: 3, started_at: new Date('2026-10-30T00:00:00Z') }),
    ]);
    h.specialSessionsRepo.listByStudent.mockResolvedValue([
      mkSpecialSession({ id: 5, started_at: new Date('2026-11-02T00:00:00Z') }),
      mkSpecialSession({ id: 6, started_at: new Date('2026-10-31T00:00:00Z') }),
      mkSpecialSession({ id: 7, started_at: new Date('2026-10-29T00:00:00Z') }),
    ]);
    h.examSessionsRepo.countSubmittedByStudent.mockResolvedValue(3);
    h.specialSessionsRepo.countByStudent.mockResolvedValue(3);

    const page2 = await h.service.list({ studentId: 7, page: 2, pageSize: 2 });
    // 全序：11-03(1), 11-02(5), 11-01(2), 10-31(6), 10-30(3), 10-29(7)
    // 第 2 页(pageSize=2) = 第 3-4 条 = 11-01(2), 10-31(6)
    expect(page2.items.map((i) => i.sessionId)).toEqual([2, 6]);
    // fetchLimit = offset+pageSize = 2+2 = 4
    expect(h.examSessionsRepo.listSubmittedByStudent).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 4, offset: 0 }),
    );
  });
});

describe('PracticeHistoryService.getDetail', () => {
  let h: ReturnType<typeof make>;
  beforeEach(() => { h = make(); });

  it('source 非法抛 BadRequestException', async () => {
    await expect(h.service.getDetail({ studentId: 7, source: 'xxx' as never, sessionId: 1 }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('sessionId 非正整数抛 BadRequestException', async () => {
    await expect(h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 0 }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('非本人（repo 返回 null）→ null（controller 转 404）', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(null);
    expect(await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 999 })).toBeNull();
  });

  it('paper-practice detail returns only the recorded batch questions', async () => {
    h.paperBatchRecordsRepo.findByIdOwned.mockResolvedValue(mkPaperBatchRecord());
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({
      id: 88,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
    }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([
      {
        id: 1, session_id: 88, question_id: 100, ref_type: 'question', ref_id: null,
        sentence_index: null, question_order: 1, answer_text: 'A', is_correct: 1,
        score: null, method: 'exact', self_assess_state: null, analysis: null,
        judged_at: new Date('2026-11-03T07:59:00Z'), question_content: '题一',
        question_answer: 'A', question_analysis: null, question_approach: null,
        question_source: '2025 海淀一模', question_paper_no: 1, question_is_active: 1,
        question_subject_id: 1, question_material_text: null,
      },
      {
        id: 2, session_id: 88, question_id: 101, ref_type: 'question', ref_id: null,
        sentence_index: null, question_order: 2, answer_text: 'B', is_correct: 0,
        score: null, method: 'exact', self_assess_state: null, analysis: null,
        judged_at: new Date('2026-11-03T07:59:30Z'), question_content: '题二',
        question_answer: 'C', question_analysis: null, question_approach: null,
        question_source: '2025 海淀一模', question_paper_no: 2, question_is_active: 1,
        question_subject_id: 1, question_material_text: null,
      },
      {
        id: 3, session_id: 88, question_id: 102, ref_type: 'question', ref_id: null,
        sentence_index: null, question_order: 3, answer_text: 'A', is_correct: 1,
        score: null, method: 'exact', self_assess_state: null, analysis: null,
        judged_at: new Date('2026-11-03T08:01:00Z'), question_content: '题三',
        question_answer: 'A', question_analysis: null, question_approach: null,
        question_source: '2025 海淀一模', question_paper_no: 3, question_is_active: 1,
        question_subject_id: 1, question_material_text: null,
      },
    ]);

    const r = await h.service.getDetail({ studentId: 7, source: 'paper_practice', sessionId: 41 });

    expect(r!.session).toMatchObject({
      source: 'paper_practice',
      sessionId: 41,
      title: '分段练习：2025 海淀一模 · 第 1–2 题',
      totalCount: 2,
      correctCount: 1,
    });
    expect(r!.questions.map((q) => q.questionId)).toEqual([100, 101]);
  });

  it('考试详情：逐题作答映射', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession());
    h.examSessionsRepo.countAnswersBySession.mockResolvedValue({ total: 2, correct: 1, unscored: 0 });
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([
      {
        question_id: 100, question_order: 1, answer_text: 'B', is_correct: 0, score: '0.00',
        analysis: null, method: 'exact', judged_at: new Date('2026-11-01T06:05:00Z'),
        text: '第1题题面', type: 'choice', options: '[]', explanation: '解析1',
        question_approach: '先找等量关系', answer: 'C',
        material_text: '阅读下面的材料，完成第1-3题。',
        material_url: 'materials/chinese/abc/content.md',
        is_active: 1,
      },
    ]);
    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r!.session.source).toBe('exam');
    expect(r!.session).toMatchObject({ totalCount: 2, correctCount: 1, unscoredCount: 0 });
    expect(r!.questions[0]).toMatchObject({
      questionId: 100, answerText: 'B', isCorrect: false, questionContent: '第1题题面',
      questionAnswer: 'C', questionAnalysis: '解析1', questionApproach: '先找等量关系',
      method: 'exact', refType: 'question',
      // 材料随题返回（语文/英语阅读、物化题内材料）—— 2026-11-02
      materialText: '阅读下面的材料，完成第1-3题。',
      materialUrl: 'materials/chinese/abc/content.md',
    });
  });

  it('考试详情：主观题合并该生最近一次自评，不被 exam_answers.is_correct=NULL 显示成未判定', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession());
    h.examSessionsRepo.countAnswersBySession.mockResolvedValue({ total: 1, correct: 0, unscored: 0 });
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([
      {
        question_id: 101, question_order: 2, answer_text: '我的作答', is_correct: null,
        score: null, analysis: null, method: 'self_assess',
        judged_at: new Date('2026-11-01T06:40:00Z'),
        text: '第2题题面', type: 'short_answer', options: '[]', explanation: null,
        question_approach: null, answer: '参考答案',
        material_text: null, material_url: null, is_active: 1,
      },
    ]);
    h.selfAssessRepo.findLatestByStudentAndQuestionIds.mockResolvedValue(
      new Map([[101, 'correct']]),
    );

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });

    expect(h.selfAssessRepo.findLatestByStudentAndQuestionIds).toHaveBeenCalledWith(7, [101]);
    expect(r!.questions[0]).toMatchObject({
      questionId: 101,
      isCorrect: null,
      method: 'self_assess',
      selfAssessment: 'correct',
    });
  });

  it('专项详情：语文 passage 回放篇名 + 句原文', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession());
    h.specialAnswersRepo.countBySession.mockResolvedValue({ total: 1, correct: 0 });
    h.specialAnswersRepo.listBySession.mockResolvedValue([
      {
        id: 1, session_id: 5, question_id: null, ref_type: 'passage', ref_id: 42,
        sentence_index: 1, question_order: 1,
        answer_text: '{"author":"李白","dynasty":"唐","body":"床前明月光"}',
        is_correct: 0, score: '0.00', method: 'exact', analysis: null,
        judged_at: new Date('2026-10-31T11:35:00Z'),
        question_content: null, question_answer: null, question_analysis: null,
        question_is_active: null,
      },
    ]);
    h.passagesRepo.findById.mockResolvedValue({
      id: 42, work_title: '静夜思',
      sentences: [
        { text: '床前明月光，疑是地上霜。', translation: '' },
        { text: '举头望明月，低头思故乡。', translation: '' },
      ],
    });
    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });
    expect(r!.questions[0]).toMatchObject({
      refType: 'passage', refId: 42, sentenceIndex: 1,
      passageTitle: '静夜思', passageSentence: '举头望明月，低头思故乡。',
    });
    // 同篇只查一次
    expect(h.passagesRepo.findById).toHaveBeenCalledTimes(1);
  });

  it('专项详情：迁移前主观题 is_correct=NULL 时也恢复最近一次自评', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({
      id: 6, subject_id: 1, module: 'math_targeted', title: '数学专项',
    }));
    h.specialAnswersRepo.countBySession.mockResolvedValue({ total: 1, correct: 0 });
    h.specialAnswersRepo.listBySession.mockResolvedValue([
      {
        id: 1, session_id: 6, question_id: 101, ref_type: 'question', ref_id: null,
        sentence_index: null, question_order: 1, answer_text: '我的作答',
        is_correct: null, score: null, method: 'self_assess', self_assess_state: null,
        analysis: null, judged_at: new Date('2026-10-31T11:35:00Z'),
        question_content: '题面', question_answer: '参考答案', question_analysis: null,
        question_approach: null, question_source: null, question_paper_no: 1,
        question_is_active: 1, question_subject_id: 1, question_material_text: null,
      },
    ]);
    h.selfAssessRepo.findLatestByStudentAndQuestionIds.mockResolvedValue(
      new Map([[101, 'correct']]),
    );

    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 6 });

    expect(h.selfAssessRepo.findLatestByStudentAndQuestionIds).toHaveBeenCalledWith(7, [101]);
    expect(r!.questions[0]).toMatchObject({
      isCorrect: null,
      method: 'self_assess',
      selfAssessment: 'correct',
    });
  });

  it('含义专项：标准答案按句回查题库（字词 + 深层含义 + 情感），不依赖作答记录', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(
      mkSpecialSession({ subject_id: 2, module: 'chinese_meaning' }),
    );
    h.specialAnswersRepo.countBySession.mockResolvedValue({ total: 1, correct: 1 });
    h.specialAnswersRepo.listBySession.mockResolvedValue([
      {
        id: 1, session_id: 5, question_id: null, ref_type: 'passage', ref_id: 42,
        sentence_index: 1, question_order: 1,
        answer_text: '{"terms":[{"term":"疑","answer":"好像"}],"meaning":"写思乡","emotion":"思乡"}',
        is_correct: 1, score: null, method: 'ai', analysis: null, judged_at: null,
        question_content: null, question_answer: null, question_analysis: null,
        question_is_active: null,
      },
    ]);
    h.passagesRepo.findById.mockResolvedValue({
      id: 42, work_title: '静夜思',
      sentences: [
        { text: '床前明月光，疑是地上霜。', translation: '' },
        { text: '举头望明月，低头思故乡。', translation: '' },
      ],
      key_terms: [
        { term: '疑', gloss: '好像', sentenceIndex: 0 },
        { term: '举头', gloss: '抬头', sentenceIndex: 1 },
      ],
      sentence_meanings: [
        { meaning: '写月光如霜。', emotion: '孤寂' },
        { meaning: '写游子思乡。', emotion: '思乡' },
      ],
    });
    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });
    expect(r!.questions[0].questionAnswer).toBe(
      '**重点字词**\n\n- 举头：抬头\n\n'
      + '**深层含义**\n\n写游子思乡。\n\n**作者情感**\n\n思乡',
    );
  });

  it('非含义专项：不回填标准答案（解释/默写不受影响）', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession());
    h.specialAnswersRepo.listBySession.mockResolvedValue([
      {
        id: 1, session_id: 5, question_id: null, ref_type: 'passage', ref_id: 42,
        sentence_index: 0, question_order: 1, answer_text: '{"translation":"月光"}',
        is_correct: 0, score: null, method: 'ai', analysis: null, judged_at: null,
        question_content: null, question_answer: null, question_analysis: null,
        question_is_active: null,
      },
    ]);
    h.passagesRepo.findById.mockResolvedValue({
      id: 42, work_title: '静夜思',
      sentences: [{ text: '床前明月光，疑是地上霜。', translation: '月光' }],
      key_terms: [{ term: '疑', gloss: '好像', sentenceIndex: 0 }],
      sentence_meanings: [{ meaning: '写月光如霜。', emotion: '孤寂' }],
    });
    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });
    expect(r!.questions[0].questionAnswer).toBeNull();
  });

  it('考试详情：在架 + 有答案 + 有 KP → canRedo/canSimilar 为 true', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 1 }));
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([{
      question_id: 100, question_order: 1, answer_text: 'B', is_correct: 0, score: 0,
      analysis: null, method: 'exact', judged_at: null, text: '题干', type: 'choice',
      options: null, explanation: null, answer: 'A', material_text: null, is_active: 1,
    }]);
    h.examSessionsRepo.countAnswersBySession.mockResolvedValue({ total: 1, correct: 0, unscored: 0 });
    h.questionsRepo.findKpIdsByQuestionIds.mockResolvedValue(new Map([[100, 28]]));

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r?.questions[0].canRedo).toBe(true);
    expect(r?.questions[0].canSimilar).toBe(true);
  });

  it('标准答案为空但 has KP → canSimilar 仍为 true（题库优先，AI 可先解题）', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 1 }));
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([{
      question_id: 100, question_order: 1, answer_text: 'B', is_correct: 0, score: 0,
      analysis: null, method: 'exact', judged_at: null, text: '题干', type: 'choice',
      options: null, explanation: null, answer: '', material_text: null, is_active: 1,
    }]);
    h.questionsRepo.findKpIdsByQuestionIds.mockResolvedValue(new Map([[100, 28]]));

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r?.questions[0].canRedo).toBe(true);
    expect(r?.questions[0].canSimilar).toBe(true);
  });

  it('无 KP → canRedo=true / canSimilar=false', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 1 }));
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([{
      question_id: 100, question_order: 1, answer_text: 'B', is_correct: 0, score: 0,
      analysis: null, method: 'exact', judged_at: null, text: '题干', type: 'choice',
      options: null, explanation: null, answer: 'A', material_text: null, is_active: 1,
    }]);
    h.questionsRepo.findKpIdsByQuestionIds.mockResolvedValue(new Map());

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r?.questions[0].canRedo).toBe(true);
    expect(r?.questions[0].canSimilar).toBe(false);
  });

  it('非数/理/语学科（英语 3）→ canRedo=true / canSimilar=false', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 3 }));
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([{
      question_id: 100, question_order: 1, answer_text: 'B', is_correct: 0, score: 0,
      analysis: null, method: 'exact', judged_at: null, text: '题干', type: 'choice',
      options: null, explanation: null, answer: 'A', material_text: null, is_active: 1,
    }]);
    h.questionsRepo.findKpIdsByQuestionIds.mockResolvedValue(new Map([[100, 28]]));

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r?.questions[0].canRedo).toBe(true);
    expect(r?.questions[0].canSimilar).toBe(false);
  });

  it('下架题 → 两个都 false；语文专项（questionId=null）也一样', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 4 }));
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([{
      question_id: 100, question_order: 1, answer_text: null, is_correct: 0, score: 0,
      analysis: null, method: 'unanswered', judged_at: null, text: '题干', type: 'choice',
      options: null, explanation: null, answer: 'A', material_text: null, is_active: 0,
    }]);
    h.questionsRepo.findKpIdsByQuestionIds.mockResolvedValue(new Map([[100, 1]]));

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r?.questions[0].canRedo).toBe(false);
    expect(r?.questions[0].canSimilar).toBe(false);

    // 语文专项：question_id 为 null（题是 passage+sentence），两个都 false
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession());
    h.specialAnswersRepo.listBySession.mockResolvedValue([{
      id: 1, session_id: 5, question_id: null, ref_type: 'passage', ref_id: 42,
      sentence_index: 1, question_order: 1, answer_text: '{"body":"床前明月光"}',
      is_correct: 0, score: '0.00', method: 'exact', analysis: null, judged_at: null,
      question_content: null, question_answer: null, question_analysis: null,
      question_is_active: null,
    }]);

    const s = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });
    expect(s?.questions[0].canRedo).toBe(false);
    expect(s?.questions[0].canSimilar).toBe(false);
    // 无 questionId 时不必查 KP（语文走 kpRefs 通道，数学/物理走 kpMap 通道）
    expect(h.questionsRepo.findKpRefsByQuestionIds).toHaveBeenLastCalledWith([]);
  });

  it('专项：已结束的未作答（not_answered，如超时自动交组）仍回放答案/思路/解析', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ subject_id: 1 }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{
      id: 1, session_id: 5, question_id: 200, ref_type: 'question', ref_id: null,
      sentence_index: null, question_order: 1, answer_text: null,
      is_correct: 0, score: null, method: 'not_answered', analysis: null,
      judged_at: new Date('2026-11-01T06:05:00Z'),
      question_content: '超时未做题题干', question_answer: 'A', question_analysis: '未做题解析',
      question_approach: '未做题思路', question_source: null, question_paper_no: null,
      question_is_active: 1, question_subject_id: 1, question_material_text: null,
    }]);

    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });

    expect(r!.questions[0]).toMatchObject({
      answerText: null, method: 'not_answered',
      questionAnswer: 'A', questionAnalysis: '未做题解析', questionApproach: '未做题思路',
    });
  });

  it('专项：未作答占位行不回填标准答案/思路/解析（防整条题单提前泄题）', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ subject_id: 1 }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([
      {
        id: 1, session_id: 5, question_id: 200, ref_type: 'question', ref_id: null,
        sentence_index: null, question_order: 1, answer_text: null,
        is_correct: null, score: null, method: null, analysis: null, judged_at: null,
        question_content: '未做题题干', question_answer: 'A', question_analysis: '未做题解析',
        question_approach: '未做题思路', question_source: null, question_paper_no: null,
        question_is_active: 1, question_subject_id: 1, question_material_text: null,
      },
      {
        id: 2, session_id: 5, question_id: 201, ref_type: 'question', ref_id: null,
        sentence_index: null, question_order: 2, answer_text: 'B',
        is_correct: 1, score: '1.00', method: 'exact', analysis: null,
        judged_at: new Date('2026-11-01T06:05:00Z'),
        question_content: '已做题题干', question_answer: 'B', question_analysis: '已做题解析',
        question_approach: '已做题思路', question_source: null, question_paper_no: null,
        question_is_active: 1, question_subject_id: 1, question_material_text: null,
      },
    ]);

    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });

    expect(r!.questions[0]).toMatchObject({
      answerText: null, method: null,
      questionContent: '未做题题干',
      questionAnswer: null, questionAnalysis: null, questionApproach: null,
    });
    expect(r!.questions[1]).toMatchObject({
      questionAnswer: 'B', questionAnalysis: '已做题解析', questionApproach: '已做题思路',
    });
  });

  it('物理专项：question_id 在架 + 有答案 + 有 KP → canSimilar=true', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ subject_id: 4 }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{
      id: 1, session_id: 5, question_id: 200, ref_type: 'question', ref_id: null,
      sentence_index: null, question_order: 1, answer_text: 'A',
      is_correct: 0, score: '0.00', method: 'exact', analysis: null, judged_at: null,
      question_content: '题干', question_answer: 'B', question_analysis: null,
      question_approach: '先分析受力',
      question_source: '2025 海淀 初三（上）期中',
      question_paper_no: 12,
      question_is_active: 1,
    }]);
    h.questionsRepo.findKpIdsByQuestionIds.mockResolvedValue(new Map([[200, 9]]));

    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });
    expect(r?.questions[0].canRedo).toBe(true);
    expect(r?.questions[0].canSimilar).toBe(true);
    expect(r?.questions[0].questionApproach).toBe('先分析受力');
    // 来源透传：专项记录页逐题展示，便于溯源
    expect(r?.questions[0].questionSource).toBe('2025 海淀 初三（上）期中');
    // 卷内题号：与来源一起展示（「试卷第 12 题」）
    expect(r?.questions[0].questionNo).toBe(12);
  });

  it('专项：标准答案为空但 has KP → canSimilar 仍为 true', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ subject_id: 4 }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{
      id: 1, session_id: 5, question_id: 200, ref_type: 'question', ref_id: null,
      sentence_index: null, question_order: 1, answer_text: 'A',
      is_correct: 0, score: '0.00', method: 'exact', analysis: null, judged_at: null,
      question_content: '题干', question_answer: '', question_analysis: null,
      question_is_active: 1,
    }]);
    h.questionsRepo.findKpIdsByQuestionIds.mockResolvedValue(new Map([[200, 9]]));

    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });
    expect(r?.questions[0].canSimilar).toBe(true);
  });

  it('语文：所有知识点都在 C01/C02 → canSimilar=true', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 2 }));
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([{
      question_id: 6950, question_order: 1, answer_text: 'A', is_correct: 1, score: 1,
      analysis: null, method: 'exact', judged_at: null, text: '文言实词题', type: 'choice',
      options: null, explanation: null, answer: 'A', material_text: null, is_active: 1,
    }]);
    h.questionsRepo.findKpRefsByQuestionIds.mockResolvedValue(new Map([
      [6950, [{ id: 88, rootCode: 'C01' }, { id: 104, rootCode: 'C02' }]],
    ]));

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r?.questions[0].canRedo).toBe(true);
    expect(r?.questions[0].canSimilar).toBe(true);
  });

  it('语文：混入现代文阅读知识点（C03）→ canSimilar=false', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 2 }));
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([{
      question_id: 5230, question_order: 1, answer_text: 'A', is_correct: 0, score: 0,
      analysis: null, method: 'exact', judged_at: null, text: '阅读题', type: 'short_answer',
      options: null, explanation: null, answer: '参考答案', material_text: '阅读材料', is_active: 1,
    }]);
    h.questionsRepo.findKpRefsByQuestionIds.mockResolvedValue(new Map([
      [5230, [{ id: 88, rootCode: 'C01' }, { id: 109, rootCode: 'C03' }]],
    ]));

    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 1 });
    expect(r?.questions[0].canRedo).toBe(true);
    expect(r?.questions[0].canSimilar).toBe(false);
  });

  it('语文专项：题在架 + 全 C01/C02 → canSimilar=true', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ subject_id: 2 }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{
      id: 1, session_id: 5, question_id: 6942, ref_type: 'question', ref_id: null,
      sentence_index: null, question_order: 1, answer_text: 'A',
      is_correct: 1, score: '1.00', method: 'exact', analysis: null, judged_at: null,
      question_content: '古诗默写', question_answer: 'A', question_analysis: null,
      question_is_active: 1,
    }]);
    h.questionsRepo.findKpRefsByQuestionIds.mockResolvedValue(new Map([
      [6942, [{ id: 102, rootCode: 'C02' }]],
    ]));

    const r = await h.service.getDetail({ studentId: 7, source: 'special', sessionId: 5 });
    expect(r?.questions[0].canSimilar).toBe(true);
  });
});

describe('PracticeHistoryService — 选题测试标识', () => {
  it('列表：选题会话标题为「选题测试：卷名 · 题号」且 examScope=selected；整卷不变', async () => {
    const h = make();
    h.examSessionsRepo.listSubmittedByStudent.mockResolvedValue([
      mkExamSession({ id: 21, scope_key: 'selected:12,26', title: '2025 海淀一模', started_at: new Date('2026-12-20T10:00:00Z') }),
      mkExamSession({ id: 20, scope_key: 'full', title: '2024 西城期末', started_at: new Date('2026-12-19T10:00:00Z') }),
    ]);
    h.examSessionsRepo.countAnswerBreakdownBySession.mockResolvedValue({
      total: 2, correct: 1, unscored: 0, objectiveCount: 2, objectiveCorrectCount: 1,
      selfAssessCount: 0, selfAssessedCount: 0, selfAssessCorrectCount: 0,
    });
    h.examSessionsRepo.countSubmittedByStudent.mockResolvedValue(2);

    const r = await h.service.list({ studentId: 7 });
    expect(r.items[0]).toMatchObject({
      title: '选题测试：2025 海淀一模 · 第 12、26 题', examScope: 'selected', source: 'exam',
    });
    expect(r.items[1]).toMatchObject({ title: '2024 西城期末', examScope: 'full' });
    expect(r.total).toBe(2);
  });

  it('详情：考试会话标题同样走选题 helper', async () => {
    const h = make();
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(
      mkExamSession({ id: 21, scope_key: 'selected:12', title: '2025 海淀一模' }),
    );
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([]);
    h.examSessionsRepo.countAnswersBySession.mockResolvedValue({ total: 0, correct: 0, unscored: 0 });
    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 21 });
    expect(r?.session).toMatchObject({ title: '选题测试：2025 海淀一模 · 第 12 题', examScope: 'selected' });
  });
});

describe('PracticeHistoryService.redo', () => {
  let h: ReturnType<typeof make>;
  beforeEach(() => { h = make(); });

  it('会话/题目归属通过时返回单题 + 标题', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ title: '期中卷' }));
    h.examSessionsRepo.findAnswersBySession.mockResolvedValue([{ question_id: 100, question_order: 3 }]);
    h.historyPractice.loadRedoQuestion.mockResolvedValue({
      questionId: 100, text: '题干', type: 'choice', options: null, materialText: null, materialUrl: null,
    });
    const r = await h.service.redo({ studentId: 7, source: 'exam', sessionId: 1, questionId: 100 });
    expect(r?.title).toBe('重做：期中卷 · 第 3 题');
    expect(r?.questions).toEqual([{
      questionId: 100, text: '题干', type: 'choice', options: null, materialText: null, materialUrl: null,
    }]);
    // 重做是纯读路径：不得走抽题/AI 补题（那是同类型练习的事）
    expect(h.historyPractice.startSimilar).not.toHaveBeenCalled();
  });

  it('标题无 title 时兜底「练习」', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ title: null }));
    h.examSessionsRepo.findAnswersBySession.mockResolvedValue([{ question_id: 100, question_order: 1 }]);
    h.historyPractice.loadRedoQuestion.mockResolvedValue({
      questionId: 100, text: '题干', type: 'choice', options: null, materialText: null, materialUrl: null,
    });
    const r = await h.service.redo({ studentId: 7, source: 'exam', sessionId: 1, questionId: 100 });
    expect(r?.title).toBe('重做：练习 · 第 1 题');
  });

  it('对重做记录再重做：剥掉旧「重做：」前缀与题号后缀，标题不嵌套', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ title: '重做：期中卷 · 第 3 题' }));
    h.examSessionsRepo.findAnswersBySession.mockResolvedValue([{ question_id: 100, question_order: 3 }]);
    h.historyPractice.loadRedoQuestion.mockResolvedValue({
      questionId: 100, text: '题干', type: 'choice', options: null, materialText: null, materialUrl: null,
    });
    const r = await h.service.redo({ studentId: 7, source: 'exam', sessionId: 1, questionId: 100 });
    expect(r?.title).toBe('重做：期中卷 · 第 3 题');
  });

  it('题目不在该会话 -> null（防越权）', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession());
    h.examSessionsRepo.findAnswersBySession.mockResolvedValue([{ question_id: 999, question_order: 1 }]);
    await expect(h.service.redo({ studentId: 7, source: 'exam', sessionId: 1, questionId: 100 })).resolves.toBeNull();
  });

  it('非本人会话 -> null（不查作答行）', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(null);
    await expect(h.service.redo({ studentId: 7, source: 'exam', sessionId: 1, questionId: 100 })).resolves.toBeNull();
    expect(h.examSessionsRepo.findAnswersBySession).not.toHaveBeenCalled();
  });

  it('专项：归属按 listBySession 的 question_id 判定', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ title: '默写专项' }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{ question_id: 200, question_order: 2 }]);
    h.historyPractice.loadRedoQuestion.mockResolvedValue({
      questionId: 200, text: '题干', type: 'choice', options: null, materialText: null, materialUrl: null,
    });
    const r = await h.service.redo({ studentId: 7, source: 'special', sessionId: 5, questionId: 200 });
    expect(r?.title).toBe('重做：默写专项 · 第 2 题');
    expect(r?.questions).toHaveLength(1);
  });

  it('专项：题目不在该会话 -> null', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession());
    h.specialAnswersRepo.listBySession.mockResolvedValue([{ question_id: 999, question_order: 1 }]);
    await expect(h.service.redo({ studentId: 7, source: 'special', sessionId: 5, questionId: 100 })).resolves.toBeNull();
  });

  it('分段批次：只允许重做该批次 question_ids 内的题', async () => {
    h.paperBatchRecordsRepo.findByIdOwned.mockResolvedValue(mkPaperBatchRecord());
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({
      id: 88, subject_id: 1, module: 'math_paper_practice',
    }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{
      question_id: 100, question_order: 1, answer_text: 'A', is_correct: 1,
      score: null, method: 'exact', self_assess_state: null, analysis: null,
      judged_at: null, question_content: '题一', question_answer: 'A',
      question_analysis: null, question_approach: null, question_source: null,
      question_paper_no: 1, question_is_active: 1, question_subject_id: 1,
      question_material_text: null,
    }]);
    h.historyPractice.loadRedoQuestion.mockResolvedValue({
      questionId: 100, text: '题一', type: 'choice', options: null, materialText: null, materialUrl: null,
    });

    await expect(h.service.redo({
      studentId: 7, source: 'paper_practice', sessionId: 41, questionId: 100,
    })).resolves.toMatchObject({ title: '重做：分段练习：2025 海淀一模 · 第 1–2 题 · 第 1 题' });
    await expect(h.service.redo({
      studentId: 7, source: 'paper_practice', sessionId: 41, questionId: 999,
    })).resolves.toBeNull();
  });

  it('题目已下架 -> BadRequestException', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession());
    h.examSessionsRepo.findAnswersBySession.mockResolvedValue([{ question_id: 100, question_order: 1 }]);
    h.historyPractice.loadRedoQuestion.mockResolvedValue(null);
    await expect(h.service.redo({ studentId: 7, source: 'exam', sessionId: 1, questionId: 100 }))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PracticeHistoryService.similar', () => {
  let h: ReturnType<typeof make>;
  beforeEach(() => { h = make(); });

  it('similar：归属通过后交给 HistoryPracticeService', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ subject_id: 1 }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{ question_id: 100, question_order: 1 }]);
    h.historyPractice.startSimilar.mockResolvedValue({ questions: [], sessionId: null, title: '同类练习：X · 0 题' });
    const r = await h.service.similar({ studentId: 7, source: 'special', sessionId: 5, questionId: 100, count: 3 });
    expect(r?.title).toBe('同类练习：X · 0 题');
    expect(h.historyPractice.startSimilar).toHaveBeenCalledWith({ studentId: 7, subjectId: 1, questionId: 100, count: 3 });
  });

  it('归属不通过（题目不在该会话）-> null，且不抽题', async () => {
    h.specialSessionsRepo.findByIdOwned.mockResolvedValue(mkSpecialSession({ subject_id: 1 }));
    h.specialAnswersRepo.listBySession.mockResolvedValue([{ question_id: 999, question_order: 1 }]);
    await expect(h.service.similar({
      studentId: 7, source: 'special', sessionId: 5, questionId: 100, count: 3,
    })).resolves.toBeNull();
    expect(h.historyPractice.startSimilar).not.toHaveBeenCalled();
  });

  it('考试会话：把会话学科透传给 startSimilar', async () => {
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(mkExamSession({ subject_id: 4 }));
    h.examSessionsRepo.findAnswersBySession.mockResolvedValue([{ question_id: 200, question_order: 2 }]);
    h.historyPractice.startSimilar.mockResolvedValue({ questions: [], sessionId: null, title: 't' });
    await h.service.similar({ studentId: 7, source: 'exam', sessionId: 1, questionId: 200, count: 2 });
    expect(h.historyPractice.startSimilar).toHaveBeenCalledWith({
      studentId: 7, subjectId: 4, questionId: 200, count: 2,
    });
  });
});
