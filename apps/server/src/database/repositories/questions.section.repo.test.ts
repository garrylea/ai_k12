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
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY q.id');
    expect(sql).toContain("block <> 'writing'");
    expect(sql).toContain('rn = 1');
    expect(sql).toContain('block IS NOT NULL');
    // override 复核哨兵视为 NULL（禁止进池），不得回落到 map
    expect(sql).toContain("o.category = '__review__'");
    expect(sql).toContain('THEN NULL');
    // 规范板块判定不含 block FIELD：与用户勾选无关，counts 与 start 同口径
    expect(sql).not.toContain('FIELD(block');
    // 占位符顺序：subjectId, ...paperIds, studentId, subjectId
    expect(params).toEqual([2, 1722, 669, 7, 2]);
    expect(res).toEqual([{ block: 'basic', count: 3 }]);
  });
});

describe('findPaperSectionQuestions', () => {
  it('SQL 用同一规范 CTE 且按 block IN 过滤', async () => {
    const { repo, query } = makeRepo([]);
    await repo.findPaperSectionQuestions(7, 2, [1722], ['basic', 'classical']);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY q.id');
    expect(sql).toContain('block IN');
    // override 复核哨兵视为 NULL（禁止进池），不得回落到 map
    expect(sql).toContain("o.category = '__review__'");
    expect(sql).toContain('THEN NULL');
    // 占位符顺序：subjectId, ...paperIds, studentId, subjectId, ...blocks, ...blocks
    expect(params).toEqual([2, 1722, 7, 2, 'basic', 'classical', 'basic', 'classical']);
  });
});