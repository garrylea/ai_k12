import { describe, it, expect, vi } from 'vitest';
import { ExamSessionsRepository } from './exam-sessions.repo';

/**
 * countAnswersBySession：练习记录「对 x/y」的口径。
 *
 * `total` 必须排除 method='no_standard_answer'（无参考答案不判不计），`unscored` 单列；
 * 974 卷 32 道在架无答案题不能显示成「对 0/32」。
 */
const mockPool = (rows: any[] = []) => ({
  execute: vi.fn().mockResolvedValue([rows, []]),
  query: vi.fn().mockResolvedValue([rows, []]),
});

describe('ExamSessionsRepository.countAnswersBySession', () => {
  it('SQL 用 COALESCE 兜历史 NULL，并分别统计计分题 / 正确 / 无参考答案', async () => {
    const pool = mockPool([{ total: 0, correct: 0, unscored: 32 }]);
    const repo = new ExamSessionsRepository(pool as any);

    const r = await repo.countAnswersBySession(9);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain("COALESCE(method,'') <> 'no_standard_answer'");
    expect(sql).toContain("SUM(method = 'no_standard_answer')");
    expect(sql).toContain('FROM exam_answers WHERE session_id = ?');
    expect(params).toEqual([9]);
    expect(r).toEqual({ total: 0, correct: 0, unscored: 32 });
  });

  it('SUM 返回字符串（DECIMAL）也归一化为 number', async () => {
    const pool = mockPool([{ total: '10', correct: '7', unscored: '2' }]);
    const repo = new ExamSessionsRepository(pool as any);

    await expect(repo.countAnswersBySession(1)).resolves.toEqual({
      total: 10, correct: 7, unscored: 2,
    });
  });

  it('考试主观题计数合并最近一次自评：客观题与主观自评分开统计', async () => {
    const pool = mockPool([{
      total: 4,
      correct: 0,
      unscored: 0,
      objectiveCount: 1,
      objectiveCorrectCount: 0,
      selfAssessCount: 3,
      selfAssessedCount: 2,
      selfAssessCorrectCount: 2,
    }]);
    const repo = new ExamSessionsRepository(pool as any);

    const r = await repo.countAnswerBreakdownBySession(9, 7);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('question_self_assessments');
    expect(params).toEqual([7, 9]);
    expect(r).toEqual({
      total: 4,
      correct: 0,
      unscored: 0,
      objectiveCount: 1,
      objectiveCorrectCount: 0,
      selfAssessCount: 3,
      selfAssessedCount: 2,
      selfAssessCorrectCount: 2,
    });
  });
});

describe('ExamSessionsRepository.create', () => {
  it('judge_consent 随会话落库；缺省写 NULL', async () => {
    const pool = mockPool([{ affectedRows: 1, insertId: 9 }]);
    const repo = new ExamSessionsRepository(pool as any);
    const deadlineAt = new Date('2026-12-14T10:00:00Z');

    await repo.create({
      studentId: 7, paperId: 5, subjectId: 1, durationMinutes: 30, deadlineAt, judgeConsent: 'allowed',
    });

    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('judge_consent');
    expect(params).toEqual([7, 5, 1, 'allowed', 30, deadlineAt, 'full', null]);

    await repo.create({ studentId: 7, paperId: 5, subjectId: 1, durationMinutes: 30, deadlineAt });
    expect(pool.execute.mock.calls[1][1]).toEqual([7, 5, 1, null, 30, deadlineAt, 'full', null]);
  });
});

describe('ExamSessionsRepository — scope 字段', () => {
  it('create 写入 scope_key 与 question_ids JSON；缺省落入 full/null', async () => {
    const pool = mockPool([{ affectedRows: 1, insertId: 9 }]);
    const repo = new ExamSessionsRepository(pool as any);
    await repo.create({
      studentId: 7, paperId: 5, subjectId: 1, durationMinutes: 15,
      deadlineAt: new Date('2026-12-20T10:00:00Z'), scopeKey: 'selected:12,26', questionIds: [10, 11],
    });
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('scope_key, question_ids');
    expect(params.slice(6)).toEqual(['selected:12,26', '[10,11]']);
  });

  it('findInProgressByStudentPaper 按 scope_key 隔离', async () => {
    const pool = mockPool([]);
    const repo = new ExamSessionsRepository(pool as any);
    await repo.findInProgressByStudentPaper(7, 5, 'selected:12');
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('scope_key = ?');
    expect(params).toEqual([7, 5, 'selected:12']);
  });

  it('countActiveSelectedSessions 只数未过期选题会话', async () => {
    const pool = mockPool([{ cnt: 2 }]);
    const repo = new ExamSessionsRepository(pool as any);
    await expect(repo.countActiveSelectedSessions(7, 5)).resolves.toBe(2);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain("scope_key LIKE 'selected:%'");
    expect(sql).toContain('deadline_at > NOW(3)');
    expect(params).toEqual([7, 5]);
  });

  it('listInProgressSelected 返回该生该卷全部 in_progress 选题会话（不限 deadline）', async () => {
    const pool = mockPool([{ id: 1 }, { id: 2 }]);
    const repo = new ExamSessionsRepository(pool as any);

    const rows = await repo.listInProgressSelected(7, 5);

    expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain("status = 'in_progress'");
    expect(sql).toContain("scope_key LIKE 'selected:%'");
    expect(sql).not.toContain('deadline_at >');
    expect(sql).toContain('ORDER BY started_at DESC, id DESC');
    expect(params).toEqual([7, 5]);
  });
});

describe('ExamSessionsRepository.findExpiredInProgress', () => {
  it('只扫 in_progress 且超过 deadline 5 分钟宽限期的会话', async () => {
    const pool = mockPool([{ id: 77 }]);
    const repo = new ExamSessionsRepository(pool as any);

    const rows = await repo.findExpiredInProgress();

    expect(rows).toEqual([{ id: 77 }]);
    const [sql] = pool.execute.mock.calls[0];
    expect(sql).toContain("status = 'in_progress'");
    expect(sql).toContain('deadline_at <= DATE_SUB(NOW(3), INTERVAL 5 MINUTE)');
    expect(sql).toContain('LIMIT 100');
  });
});

describe('ExamSessionsRepository.markSubmitted', () => {
  it('仅从 in_progress 迁移并返回 affectedRows（并发收卷第二笔为 0）', async () => {
    const pool = { execute: vi.fn().mockResolvedValue([{ affectedRows: 0 }, []]) };
    const repo = new ExamSessionsRepository(pool as any);

    await expect(repo.markSubmitted(77)).resolves.toBe(0);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain("status = 'submitted'");
    expect(sql).toContain("WHERE id = ? AND status = 'in_progress'");
    expect(params).toEqual([77]);
  });
});

describe('ExamSessionsRepository.updateJudgeConsent', () => {
  it('续考按会话 id 幂等更新 judge_consent', async () => {
    const pool = mockPool();
    const repo = new ExamSessionsRepository(pool as any);

    await repo.updateJudgeConsent(77, 'denied');

    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('UPDATE exam_sessions SET judge_consent = ?');
    expect(sql).toContain('WHERE id = ?');
    expect(params).toEqual(['denied', 77]);
  });
});

describe('ExamSessionsRepository.findAnswersWithQuestions', () => {
  it('详情查询带出题库解题思路，供练习记录合并展示', async () => {
    const pool = mockPool([]);
    const repo = new ExamSessionsRepository(pool as any);

    await repo.findAnswersWithQuestions(9);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('q.approach AS question_approach');
    expect(params).toEqual([9]);
  });
});

describe('ExamSessionsRepository.findQuestionIdsBySession', () => {
  it('只取非空 question_id 并过滤非法值', async () => {
    const pool = mockPool([{ question_id: 100 }, { question_id: '101' }, { question_id: 0 }]);
    const repo = new ExamSessionsRepository(pool as any);

    await expect(repo.findQuestionIdsBySession(9)).resolves.toEqual([100, 101]);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('SELECT question_id FROM exam_answers');
    expect(sql).toContain('question_id IS NOT NULL');
    expect(params).toEqual([9]);
  });
});
