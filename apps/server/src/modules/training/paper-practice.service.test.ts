import { describe, expect, it, vi } from 'vitest';
import { PaperPracticeService } from './paper-practice.service.js';
import type { PaperPracticeQuestionRow } from './paper-practice.logic.js';

function question(overrides: Partial<PaperPracticeQuestionRow> = {}): PaperPracticeQuestionRow {
  return {
    questionId: 1,
    questionNo: 1,
    subNo: 0,
    text: '题干',
    type: 'choice',
    options: null,
    materialText: null,
    materialUrl: null,
    subjectId: 1,
    hasAnswer: 1,
    source: '2025 海淀一模',
    ...overrides,
  };
}

function makeService() {
  const repo = {
    findPaper: vi.fn().mockResolvedValue({ id: 12, subject_id: 1, title: '2025 海淀一模' }),
    findPaperQuestions: vi.fn().mockResolvedValue([
      question({ questionId: 1, questionNo: 1 }),
      question({ questionId: 2, questionNo: 2 }),
      question({ questionId: 3, questionNo: 3 }),
    ]),
    findLatestSession: vi.fn().mockResolvedValue(null),
    findSessionByIdOwned: vi.fn(),
    findSessionByUidOwned: vi.fn(),
    countSessions: vi.fn().mockResolvedValue(0),
    findAnswers: vi.fn().mockResolvedValue([]),
    updateBatchSize: vi.fn().mockResolvedValue(1),
    markCompleted: vi.fn().mockResolvedValue(1),
    questionBelongsToPaper: vi.fn().mockResolvedValue(true),
    listPapers: vi.fn().mockResolvedValue([]),
    listPaperPracticeSessions: vi.fn().mockResolvedValue([]),
  };
  const sessions = {
    createPaperPracticeSession: vi.fn().mockResolvedValue(88),
  };
  const points = {
    award: vi.fn().mockResolvedValue({
      pointsAwarded: 50,
      balance: 100,
      totalEarned: 200,
      levelUp: null,
    }),
  };
  const batchRecords = {
    createOrGet: vi.fn().mockResolvedValue({ id: 41, created: true }),
    listBySession: vi.fn().mockResolvedValue([]),
  };
  return {
    service: new PaperPracticeService(repo as any, sessions as any, points as any, batchRecords as any),
    repo,
    sessions,
    points,
    batchRecords,
  };
}

describe('PaperPracticeService', () => {
  it('creates a new session and returns the first original-question batch', async () => {
    const { service, repo, sessions } = makeService();

    const started = await service.start(7, { paperId: 12, batchSize: 2 });
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 88,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    const state = await service.getSession(7, started.sessionId);

    expect(sessions.createPaperPracticeSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionUid: 'paper-practice:7:12:1',
      paperId: 12,
      batchSize: 2,
      questionCount: 3,
    }));
    expect(state.questions.map((q) => q.questionNo)).toEqual([1, 2]);
    expect(state.completedQuestionCount).toBe(0);
    expect(state.totalQuestionCount).toBe(3);
  });

  it('session DTO 带出题目出处', async () => {
    const { service, repo } = makeService();
    const started = await service.start(7, { paperId: 12, batchSize: 2 });
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 88,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    const state = await service.getSession(7, started.sessionId);
    expect(state.questions[0]).toMatchObject({ source: '2025 海淀一模' });
  });

  it('resumes an unfinished session instead of creating another', async () => {
    const { service, repo, sessions } = makeService();
    repo.findLatestSession.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 1,
      started_at: new Date(),
      completed_at: null,
    });

    await expect(service.start(7, { paperId: 12, batchSize: 2 })).resolves.toEqual({ sessionId: 77 });
    expect(repo.updateBatchSize).toHaveBeenCalledWith(77, 7, 2);
    expect(sessions.createPaperPracticeSession).not.toHaveBeenCalled();
  });

  it('rejects a paper whose subject is outside math, chinese, physics and politics', async () => {
    const { service, repo } = makeService();
    repo.findPaper.mockResolvedValue({ id: 55, subject_id: 3, title: '英语卷' });

    await expect(service.start(7, { paperId: 55, batchSize: 2 }))
      .rejects.toMatchObject({ status: 400 });
  });

  it('creates a chinese paper-practice session with module chinese_paper_practice', async () => {
    const { service, repo, sessions } = makeService();
    repo.findPaper.mockResolvedValue({ id: 55, subject_id: 2, title: '语文卷' });
    repo.findPaperQuestions.mockResolvedValue([
      question({ questionId: 1, questionNo: 1, subjectId: 2, type: 'short_answer' }),
    ]);

    await expect(service.start(7, { paperId: 55, batchSize: 2 })).resolves.toEqual({ sessionId: 88 });
    expect(sessions.createPaperPracticeSession).toHaveBeenCalledWith(expect.objectContaining({
      subjectId: 2,
      module: 'chinese_paper_practice',
      title: '分段练习：语文卷',
    }));
  });

  it('creates a politics paper-practice session with module politics_paper_practice', async () => {
    const { service, repo, sessions } = makeService();
    repo.findPaper.mockResolvedValue({ id: 55, subject_id: 9, title: '道法卷' });
    repo.findPaperQuestions.mockResolvedValue([
      question({ questionId: 1, questionNo: 1, subjectId: 9, type: 'short_answer' }),
    ]);

    await expect(service.start(7, { paperId: 55, batchSize: 2 })).resolves.toEqual({ sessionId: 88 });
    expect(sessions.createPaperPracticeSession).toHaveBeenCalledWith(expect.objectContaining({
      subjectId: 9,
      module: 'politics_paper_practice',
      title: '分段练习：道法卷',
    }));
  });

  it('returns the first incomplete group after completed questions', async () => {
    const { service, repo } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), method: 'exact', self_assess_state: null },
    ]);

    const state = await service.getSession(7, 77);

    expect(state.completedQuestionCount).toBe(1);
    expect(state.questions.map((q) => q.questionNo)).toEqual([2, 3]);
    expect(state.needsCompletion).toBe(false);
  });

  it('builds list statuses from the latest attempt and marks untouched papers not started', async () => {
    const { service, repo } = makeService();
    repo.listPapers.mockResolvedValue([
      { id: 12, subject_id: 1, title: 'A 卷' },
      { id: 13, subject_id: 1, title: 'B 卷' },
    ]);
    repo.listPaperPracticeSessions.mockResolvedValue([
      {
        id: 77,
        session_uid: 'paper-practice:7:12:1',
        student_id: 7,
        subject_id: 1,
        module: 'math_paper_practice',
        title: '分段练习：A 卷',
        question_count: 3,
        paper_id: 12,
        paper_batch_size: 2,
        started_at: new Date(),
        completed_at: null,
      },
    ]);
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：A 卷',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), method: 'exact', self_assess_state: null },
    ]);

    await expect(service.statuses(7, 1)).resolves.toEqual({
      items: [
        {
          paperId: 12,
          status: 'in_progress',
          sessionId: 77,
          completedQuestionCount: 1,
          totalQuestionCount: 3,
        },
        {
          paperId: 13,
          status: 'not_started',
          completedQuestionCount: 0,
          totalQuestionCount: 0,
        },
      ],
    });
  });

  it('resolves a paper-practice judge context only for a question in that paper', async () => {
    const { service, repo } = makeService();
    repo.findSessionByUidOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });

    await expect(service.resolveJudgeContext(7, {
      sessionUid: 'paper-practice:7:12:1',
      subjectId: 1,
      questionId: 1,
    })).resolves.toEqual({
      sessionId: 77,
      subjectId: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      questionCount: 3,
    });
  });

  it('records one completed batch with original-question counts', async () => {
    const { service, repo, batchRecords } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), method: 'exact', self_assess_state: null, is_correct: 1 },
      { question_id: 2, judged_at: new Date(), method: 'exact', self_assess_state: null, is_correct: 0 },
    ]);

    await expect(service.recordCompletedBatch(7, 77, [1, 2])).resolves.toEqual({
      recordId: 41,
      created: true,
    });
    expect(batchRecords.createOrGet).toHaveBeenCalledWith({
      sessionId: 77,
      studentId: 7,
      subjectId: 1,
      paperId: 12,
      batchKey: '1,2',
      title: '分段练习：2025 海淀一模 · 第 1–2 题',
      questionIds: [1, 2],
      totalCount: 2,
      correctCount: 1,
      unscoredCount: 0,
    });
  });

  it('expands an original question number to all of its sub-questions', async () => {
    const { service, repo, batchRecords } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 1,
      paper_id: 12,
      paper_batch_size: 1,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findPaperQuestions.mockResolvedValue([
      question({ questionId: 4, questionNo: 26, subNo: 1 }),
      question({ questionId: 5, questionNo: 26, subNo: 2 }),
    ]);
    repo.findAnswers.mockResolvedValue([
      { question_id: 4, judged_at: new Date(), method: 'exact', self_assess_state: null, is_correct: 1 },
      { question_id: 5, judged_at: new Date(), method: 'exact', self_assess_state: null, is_correct: 1 },
    ]);

    await service.recordCompletedBatch(7, 77, [4]);

    expect(batchRecords.createOrGet).toHaveBeenCalledWith(expect.objectContaining({
      batchKey: '4,5',
      questionIds: [4, 5],
      totalCount: 1,
      correctCount: 1,
    }));
  });

  it('backfills missing batch records for completed groups when loading the session', async () => {
    const { service, repo, batchRecords } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 2, judged_at: new Date(), is_correct: 0, method: 'exact', self_assess_state: null },
      { question_id: 3, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
    ]);

    const state = await service.getSession(7, 77);

    expect(state.completedQuestionCount).toBe(3);
    expect(batchRecords.createOrGet).toHaveBeenCalledTimes(2);
    expect(batchRecords.createOrGet.mock.calls[0]![0]).toMatchObject({
      sessionId: 77,
      batchKey: '1,2',
      questionIds: [1, 2],
      totalCount: 2,
      correctCount: 1,
    });
    expect(batchRecords.createOrGet.mock.calls[1]![0]).toMatchObject({
      batchKey: '3',
      questionIds: [3],
      totalCount: 1,
      correctCount: 1,
      title: '分段练习：2025 海淀一模 · 第 3 题',
    });
  });

  it('does not duplicate batch records already saved for the session', async () => {
    const { service, repo, batchRecords } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 2, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 3, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
    ]);
    batchRecords.listBySession.mockResolvedValue([
      { id: 41, question_ids: '[1,2]' },
    ]);

    await service.getSession(7, 77);

    expect(batchRecords.createOrGet).toHaveBeenCalledTimes(1);
    expect(batchRecords.createOrGet).toHaveBeenCalledWith(expect.objectContaining({
      batchKey: '3',
      questionIds: [3],
    }));
  });

  it('backfills missing batch records when completing the paper', async () => {
    const { service, repo, batchRecords } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 1,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 2, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 3, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
    ]);

    await service.complete(7, 77);

    expect(batchRecords.createOrGet.mock.calls.map((call) => call[0].batchKey))
      .toEqual(['1', '2', '3']);
  });

  it('rejects a batch while an original-question group is unfinished', async () => {
    const { service, repo, batchRecords } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 1,
      paper_id: 12,
      paper_batch_size: 1,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: null, method: null, self_assess_state: null, is_correct: null },
    ]);

    await expect(service.recordCompletedBatch(7, 77, [1]))
      .rejects.toMatchObject({ status: 409 });
    expect(batchRecords.createOrGet).not.toHaveBeenCalled();
  });

  it('rejects a question outside the paper-practice paper', async () => {
    const { service, repo } = makeService();
    repo.findSessionByUidOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.questionBelongsToPaper.mockResolvedValue(false);

    await expect(service.resolveJudgeContext(7, {
      sessionUid: 'paper-practice:7:12:1',
      subjectId: 1,
      questionId: 999,
    })).rejects.toMatchObject({ status: 400 });
  });

  it('refuses completion while an original-question group is unfinished', async () => {
    const { service, repo, points } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
    ]);

    await expect(service.complete(7, 77)).rejects.toMatchObject({ status: 409 });
    expect(points.award).not.toHaveBeenCalled();
  });

  it('awards the paper task once when all original-question groups are complete', async () => {
    const { service, repo, points } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 2, judged_at: new Date(), is_correct: 0, method: 'exact', self_assess_state: null },
      { question_id: 3, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
    ]);

    const res = await service.complete(7, 77);

    expect(points.award).toHaveBeenCalledWith({
      studentId: 7,
      taskCode: 'math_paper',
      dedupeKey: 'paper-practice:7:12',
      refType: 'paper_practice',
      refId: 77,
    });
    expect(repo.markCompleted).toHaveBeenCalledWith(77, 7);
    expect(res).toMatchObject({
      completed: true,
      summary: {
        completedQuestionCount: 3,
        totalQuestionCount: 3,
        objectiveCorrectCount: 2,
        objectiveTotalCount: 3,
        selfAssessmentCount: 0,
        unscoredCount: 0,
      },
    });
  });

  it('returns the completion summary when reopening a completed session', async () => {
    const { service, repo } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: new Date(),
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 2, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 3, judged_at: new Date(), is_correct: 0, method: 'exact', self_assess_state: null },
    ]);

    const state = await service.getSession(7, 77);

    expect(state.status).toBe('completed');
    expect(state.questions).toEqual([]);
    expect(state.summary).toMatchObject({
      completedQuestionCount: 3,
      objectiveCorrectCount: 2,
      objectiveTotalCount: 3,
    });
  });

  it('keeps the paper completed and marks points retry when awarding fails', async () => {
    const { service, repo, points } = makeService();
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 77,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    repo.findAnswers.mockResolvedValue([
      { question_id: 1, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 2, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
      { question_id: 3, judged_at: new Date(), is_correct: 1, method: 'exact', self_assess_state: null },
    ]);
    points.award.mockRejectedValueOnce(new Error('ledger down'));

    await expect(service.complete(7, 77)).resolves.toMatchObject({
      completed: true,
      pointsAwardFailed: true,
    });
    expect(repo.markCompleted).toHaveBeenCalledWith(77, 7);
  });
});
