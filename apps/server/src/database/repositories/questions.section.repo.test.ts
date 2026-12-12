import { describe, expect, it, vi } from 'vitest';
import { QuestionsRepository } from './questions.repo.js';

function makeRepo(rows: any[]) {
  const query = vi.fn().mockResolvedValue([rows, []]);
  const pool = { query } as any;
  return { repo: new QuestionsRepository(pool), query };
}

describe('countPaperSectionQuestions', () => {
  it('SQL 用 ROW_NUMBER 规范去重且排除 writing/NULL', async () => {
    const { repo, query } = makeRepo([{ block: 'basic', count: 3 }]);
    const res = await repo.countPaperSectionQuestions(7, 2, [1722, 669]);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY q.id');
    expect(sql).toContain("block <> 'writing'");
    expect(sql).toContain('rn = 1');
    expect(res).toEqual([{ block: 'basic', count: 3 }]);
  });
});

describe('findPaperSectionQuestions', () => {
  it('SQL 用同一规范 CTE 且按 block IN 过滤', async () => {
    const { repo, query } = makeRepo([]);
    await repo.findPaperSectionQuestions(7, 2, [1722], ['basic', 'classical']);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY q.id');
    expect(sql).toContain('block IN');
  });
});