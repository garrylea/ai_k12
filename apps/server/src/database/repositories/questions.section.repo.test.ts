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
    // 占位符按 SQL 文本顺序：CTE(subjectId, ...paperIds, studentId, subjectId)
    // → 作答时间子查询 4×studentId → WHERE blocks → ORDER BY 错题判定 studentId+subjectId
    // → ORDER BY blocks
    expect(params).toEqual([
      2, 1722, 7, 2,
      7, 7, 7, 7,
      'basic', 'classical',
      7, 2,
      'basic', 'classical',
    ]);
  });

  it('ORDER BY 按「未做 → 未清错题 → 已做」分层，再走原板块/年份排序', async () => {
    const { repo, query } = makeRepo([]);
    await repo.findPaperSectionQuestions(7, 2, [1722], ['basic']);
    const [sql] = query.mock.calls[0];
    // 未做（无作答记录）= 0；未清错题 = 1；其余（做过的）= 2
    expect(sql).toMatch(/CASE\s+WHEN ans\.question_id IS NULL THEN 0/);
    expect(sql).toContain('main_error_books');
    expect(sql).toContain('is_cleared = 0');
    // 分层必须排在原板块/年份排序之前，否则做过的题仍会插到前面
    expect(sql.indexOf('CASE WHEN ans.question_id IS NULL THEN 0'))
      .toBeLessThan(sql.indexOf('FIELD(block'));
    // 占位符数量必须与参数个数一致（防止文本顺序调整后参数错位）
    expect((sql.match(/\?/g) ?? []).length).toBe(query.mock.calls[0][1].length);
  });
});