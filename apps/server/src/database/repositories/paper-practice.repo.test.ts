import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaperPracticeRepository } from './paper-practice.repo.js';

function mockPool() {
  const execute = vi.fn();
  return { execute, query: execute } as any;
}

describe('PaperPracticeRepository', () => {
  afterEach(() => vi.clearAllMocks());

  it('loads active in-exam questions in original paper order', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[]]);
    const repo = new PaperPracticeRepository(pool);

    await repo.findPaperQuestions(12);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('pq.in_exam = 1');
    expect(String(sql)).toContain('q.is_active = 1');
    expect(String(sql)).toContain('ORDER BY pq.question_no, q.sub_no');
    expect(params).toEqual([12]);
  });

  it('findPaperQuestions 带出题目出处', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[]]);
    const repo = new PaperPracticeRepository(pool);
    await repo.findPaperQuestions(12);
    expect(String(pool.execute.mock.calls[0][0])).toContain('q.source AS source');
  });

  it('loads the latest paper-practice session, preferring an unfinished attempt', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[{ id: 88 }]]);
    const repo = new PaperPracticeRepository(pool);

    await repo.findLatestSession(7, 12);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain("module IN ('math_paper_practice', 'chinese_paper_practice', 'physics_paper_practice', 'politics_paper_practice')");
    expect(String(sql)).toContain('ORDER BY (completed_at IS NULL) DESC, started_at DESC, id DESC');
    expect(String(sql)).toContain('LIMIT 1');
    expect(params).toEqual([7, 12]);
  });

  it('validates that a question belongs to the requested paper', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[{ ok: 1 }]]);
    const repo = new PaperPracticeRepository(pool);

    await expect(repo.questionBelongsToPaper(12, 99)).resolves.toBe(true);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('paper_id = ?');
    expect(String(sql)).toContain('question_id = ?');
    expect(params).toEqual([12, 99]);
  });

  it('updates batch size only for the owned session', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
    const repo = new PaperPracticeRepository(pool);

    await expect(repo.updateBatchSize(88, 7, 3)).resolves.toBe(1);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('paper_batch_size = ?');
    expect(String(sql)).toContain('WHERE id = ? AND student_id = ?');
    expect(params).toEqual([3, 88, 7]);
  });

  it('marks only the owned in-progress session completed', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
    const repo = new PaperPracticeRepository(pool);

    await expect(repo.markCompleted(88, 7)).resolves.toBe(1);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('SET completed_at = NOW(3)');
    expect(String(sql)).toContain('WHERE id = ? AND student_id = ? AND completed_at IS NULL');
    expect(params).toEqual([88, 7]);
  });

  it('lists papers for one subject in stable list order', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[]]);
    const repo = new PaperPracticeRepository(pool);

    await repo.listPapers(4);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('FROM exam_papers');
    expect(String(sql)).toContain('WHERE subject_id = ?');
    expect(String(sql)).toContain('ORDER BY year DESC, id DESC');
    expect(params).toEqual([4]);
  });

  it('lists all paper-practice attempts for status reduction', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[]]);
    const repo = new PaperPracticeRepository(pool);

    await repo.listPaperPracticeSessions(7, 1);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain("module IN ('math_paper_practice', 'chinese_paper_practice', 'physics_paper_practice', 'politics_paper_practice')");
    expect(String(sql)).toContain('ORDER BY started_at DESC, id DESC');
    expect(params).toEqual([7, 1]);
  });
});
