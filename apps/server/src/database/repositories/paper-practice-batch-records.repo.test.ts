import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaperPracticeBatchRecordsRepository } from './paper-practice-batch-records.repo.js';

function mockPool() {
  const execute = vi.fn();
  return { execute, query: execute } as any;
}

describe('PaperPracticeBatchRecordsRepository', () => {
  afterEach(() => vi.clearAllMocks());

  it('creates a batch record and returns its id', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([{ insertId: 41, affectedRows: 1 }]);
    const repo = new PaperPracticeBatchRecordsRepository(pool);

    await expect(repo.createOrGet({
      sessionId: 88,
      studentId: 7,
      subjectId: 1,
      paperId: 12,
      batchKey: '101,102',
      title: '分段练习：2025 海淀一模 · 第 1–2 题',
      questionIds: [101, 102],
      totalCount: 2,
      correctCount: 1,
      unscoredCount: 0,
    })).resolves.toEqual({ id: 41, created: true });

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('INSERT IGNORE INTO paper_practice_batch_records');
    expect(params).toEqual([
      88, 7, 1, 12, '101,102', '分段练习：2025 海淀一模 · 第 1–2 题',
      JSON.stringify([101, 102]), 2, 1, 0,
    ]);
  });

  it('returns the existing id when the same session + batch is re-reported', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([{ insertId: 0, affectedRows: 0 }]);
    pool.execute.mockResolvedValueOnce([[{ id: 41 }]]);
    const repo = new PaperPracticeBatchRecordsRepository(pool);

    await expect(repo.createOrGet({
      sessionId: 88,
      studentId: 7,
      subjectId: 1,
      paperId: 12,
      batchKey: '101,102',
      title: 't',
      questionIds: [101, 102],
      totalCount: 2,
      correctCount: 1,
      unscoredCount: 0,
    })).resolves.toEqual({ id: 41, created: false });

    const [sql, params] = pool.execute.mock.calls[1];
    expect(String(sql)).toContain('WHERE session_id = ? AND batch_key = ?');
    expect(params).toEqual([88, '101,102']);
  });

  it('lists records newest-first for one student', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[]]);
    const repo = new PaperPracticeBatchRecordsRepository(pool);

    await repo.listByStudent(7, { subjectId: 1, limit: 20, offset: 0 });

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('FROM paper_practice_batch_records');
    expect(String(sql)).toContain('WHERE student_id = ? AND subject_id = ?');
    expect(String(sql)).toContain('ORDER BY completed_at DESC, id DESC');
    expect(params).toEqual([7, 1, 20, 0]);
  });

  it('finds a record only when it belongs to the student', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[{ id: 41, student_id: 7 }]]);
    const repo = new PaperPracticeBatchRecordsRepository(pool);

    await repo.findByIdOwned(41, 7);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(String(sql)).toContain('WHERE id = ? AND student_id = ?');
    expect(params).toEqual([41, 7]);
  });
});
