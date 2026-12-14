import { describe, it, expect, vi } from 'vitest';
import { MainErrorBooksRepository } from './main-error-books.repo';
import { UNCOVERED_ERROR_PREDICATE } from '../sql-fragments';

/**
 * mockPool 模拟 mysql2 的 pool.execute 双返回形状：
 * - INSERT -> [ResultSetHeader, fields]
 * - UPDATE -> [ResultSetHeader, fields]
 * - SELECT -> [rows[], fields]
 */
const mockPool = (rows: any[] = [], insertId = 7) => ({
  execute: vi.fn().mockImplementation((sql: string) => {
    const trimmed = sql.trim();
    if (/^INSERT/i.test(trimmed)) {
      return Promise.resolve([{ insertId, affectedRows: 1 }, []]);
    }
    if (/^UPDATE/i.test(trimmed)) {
      return Promise.resolve([{ affectedRows: 1, changedRows: 1 }, []]);
    }
    return Promise.resolve([rows, []]);
  }),
  query: vi.fn().mockResolvedValue([rows, []]),
});

describe('MainErrorBooksRepository', () => {
  it('create 插入并返回 id', async () => {
    const pool = mockPool();
    const repo = new MainErrorBooksRepository(pool as any);
    const id = await repo.create({
      student_id: 1,
      subject_id: 1,
      question_id: 2,
      source: 'practice',
      source_ref_id: 3,
      question_n: '0-1',
      lesson_id: 4,
      wrong_answer_text: null,
    });
    expect(id).toBe(7);
    // 校验 SQL 含 source_ref_id、question_n、lesson_id 列
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('source_ref_id');
    expect(sql).toContain('question_n');
    expect(sql).toContain('lesson_id');
    expect(params).toEqual([1, 1, 2, 'practice', 3, '0-1', 4, null]);
  });

  it('create 接受 question_id=null（质量差仅存题面）', async () => {
    const repo = new MainErrorBooksRepository(mockPool() as any);
    const id = await repo.create({
      student_id: 1,
      subject_id: 1,
      question_id: null,
      source: 'practice',
      source_ref_id: 3,
      question_n: '0-2',
      lesson_id: 4,
      wrong_answer_text: '原始题面',
    });
    expect(id).toBe(7);
  });

  it('findById 返回首行，无则 null', async () => {
    const row = { id: 5, student_id: 1, subject_id: 1, question_id: 2 };
    const repo = new MainErrorBooksRepository(mockPool([row]) as any);
    const found = await repo.findById(5);
    expect(found).toEqual(row);

    const repoEmpty = new MainErrorBooksRepository(mockPool([]) as any);
    const notFound = await repoEmpty.findById(999);
    expect(notFound).toBeNull();
  });

  it('findByStudent 默认排除已清除且按 id DESC', async () => {
    const pool = mockPool([{ id: 1 }]);
    const repo = new MainErrorBooksRepository(pool as any);
    await repo.findByStudent(10);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('student_id = ?');
    expect(sql).toContain('is_cleared = 0');
    expect(sql).not.toContain('subject_id = ?');
    expect(sql).toContain('ORDER BY id DESC');
    expect(params).toEqual([10]);
  });

  it('findByStudent 带 subjectId 且 includeCleared=true', async () => {
    const pool = mockPool([]);
    const repo = new MainErrorBooksRepository(pool as any);
    await repo.findByStudent(10, 2, true);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).not.toContain('is_cleared = 0'); // includeCleared 跳过
    expect(params).toEqual([10, 2]);
  });

  it('markCleared 更新 is_cleared=1 并设 cleared_at', async () => {
    const pool = mockPool();
    const repo = new MainErrorBooksRepository(pool as any);
    await repo.markCleared(42);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('is_cleared = 1');
    expect(sql).toContain('cleared_at = NOW(3)');
    expect(params).toEqual([42]);
  });

  it('findUnclearedByStudentQuestion 命中返回行，否则 null', async () => {
    const row = { id: 9, student_id: 1, question_id: 2, is_cleared: 0 };
    const pool = mockPool([row]);
    const repo = new MainErrorBooksRepository(pool as any);
    const found = await repo.findUnclearedByStudentQuestion(1, 2, 5, '题面');
    expect(found).toEqual(row);

    const repoEmpty = new MainErrorBooksRepository(mockPool([]) as any);
    const notFound = await repoEmpty.findUnclearedByStudentQuestion(1, 2, 5, '题面');
    expect(notFound).toBeNull();
  });

  it('findUnclearedByStudentQuestion 传 questionId 与 null 两种参数形态', async () => {
    const pool = mockPool([]);
    const repo = new MainErrorBooksRepository(pool as any);
    // questionId 非空
    await repo.findUnclearedByStudentQuestion(1, 2, 5, '题面');
    let [, params] = pool.execute.mock.calls[0];
    expect(params).toEqual([1, 2, 2, 5, '题面']);

    // questionId 为 null（题库未入库，按 source_ref_id + wrong_answer_text 匹配）
    await repo.findUnclearedByStudentQuestion(1, null, 5, '未入库题面');
    [, params] = pool.execute.mock.calls[1];
    expect(params).toEqual([1, null, null, 5, '未入库题面']);
  });

  it('findUnclearedByStudentQuestionId 传 executor 时走同一连接（不回退 pool）', async () => {
    const row = { id: 12, student_id: 1, question_id: 2, is_cleared: 0 };
    const pool = mockPool();
    const executor = mockPool([row]);
    const repo = new MainErrorBooksRepository(pool as any);
    const found = await repo.findUnclearedByStudentQuestionId(1, 2, executor as any);
    expect(found).toEqual(row);
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(pool.execute).not.toHaveBeenCalled();
    const [sql, params] = executor.execute.mock.calls[0];
    expect(sql).toContain('is_cleared = 0');
    expect(params).toEqual([1, 2]);
  });

  it('findUnclearedPracticeByStudentSubject 返回未清 practice 错题并 JOIN questions 题面 + cards 卡片所属课', async () => {
    const rows = [{ id: 9, source_ref_id: 441, question_id: null, question_n: '0-1', questionText: '题A', lesson_id: 181 }];
    const pool = mockPool(rows);
    const repo = new MainErrorBooksRepository(pool as any);
    const out = await repo.findUnclearedPracticeByStudentSubject(2, 1);
    expect(out).toEqual(rows);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('source = \'practice\'');
    expect(sql).toContain('is_cleared = 0');
    expect(sql).toContain('LEFT JOIN questions q');
    expect(sql).toContain('COALESCE(q.content, meb.wrong_answer_text)');
    expect(sql).toContain('LEFT JOIN cards c ON c.id = meb.source_ref_id');
    expect(sql).toContain('c.lesson_id AS lesson_id');
    expect(sql).not.toContain('textbook_version_id');
    expect(params).toEqual([2, 1]);
  });

  it('findUnclearedPracticeByStudentSubject 带版本过滤：JOIN lessons/units/semesters 并按 textbook_version_id 过滤', async () => {
    const pool = mockPool([]);
    const repo = new MainErrorBooksRepository(pool as any);
    await repo.findUnclearedPracticeByStudentSubject(2, 1, 10);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('LEFT JOIN lessons l ON l.id = c.lesson_id');
    expect(sql).toContain('LEFT JOIN units u ON u.id = l.unit_id');
    expect(sql).toContain('LEFT JOIN semesters s ON s.id = u.semester_id');
    expect(sql).toContain('AND s.textbook_version_id = ?');
    expect(params).toEqual([2, 1, 10]);
  });

  it('updateDialogueId 把对话 id 回写到错题本记录', async () => {
    const pool = mockPool();
    const repo = new MainErrorBooksRepository(pool as any);
    await repo.updateDialogueId(77, 300);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('dialogue_id = ?');
    expect(params).toEqual([300, 77]);
  });

  it('clearUnclearedByStudentQuestion 批量清零该题未清记录（questionId 非空）并返回 affectedRows', async () => {
    const pool = mockPool();
    const repo = new MainErrorBooksRepository(pool as any);
    const affected = await repo.clearUnclearedByStudentQuestion(1, 2, 5, '题面');
    // 返回 affectedRows 供 error_fix 发分判定（与题中心变体同义，spec §6.5）
    expect(affected).toBe(1);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('UPDATE main_error_books');
    expect(sql).toContain('is_cleared = 1');
    expect(sql).toContain('cleared_at = NOW(3)');
    expect(sql).toContain('is_cleared = 0');
    expect(sql).toContain('question_id = ?');
    expect(sql).toContain('source_ref_id = ?');
    expect(sql).toContain('wrong_answer_text = ?');
    expect(params).toEqual([1, 2, 2, 5, '题面']);
  });

  it('clearUnclearedByStudentQuestionId 返回 affectedRows（error_fix 发分判定依据）', async () => {
    // 发分规则：affectedRows > 0 = 确实清掉了一条未清零的错题（spec §6.5）。
    const pool = { execute: vi.fn().mockResolvedValue([{ affectedRows: 2 }, []]) };
    const repo = new MainErrorBooksRepository(pool as any);
    const affected = await repo.clearUnclearedByStudentQuestionId(1, 2);
    expect(affected).toBe(2);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('UPDATE main_error_books');
    expect(sql).toContain('is_cleared = 1');
    expect(sql).toContain('is_cleared = 0');
    expect(sql).toContain('question_id = ?');
    expect(params).toEqual([1, 2]);
  });

  it('clearUnclearedByStudentQuestionId 无未清行时返回 0（首次就答对）', async () => {
    const pool = { execute: vi.fn().mockResolvedValue([{ affectedRows: 0 }, []]) };
    const repo = new MainErrorBooksRepository(pool as any);
    expect(await repo.clearUnclearedByStudentQuestionId(1, 2)).toBe(0);
  });

  it('clearUnclearedByStudentQuestionId 传 executor 时用该连接而非 pool', async () => {
    const pool = { execute: vi.fn(), query: vi.fn() };
    const exec = { execute: vi.fn().mockResolvedValue([{ affectedRows: 1 }, []]), query: vi.fn() };
    const repo = new MainErrorBooksRepository(pool as any);
    expect(await repo.clearUnclearedByStudentQuestionId(1, 2, exec as any)).toBe(1);
    expect(pool.execute).not.toHaveBeenCalled();
    expect(exec.execute).toHaveBeenCalled();
  });

  it('clearUnclearedByStudentQuestion questionId=null 走题面匹配分支，同样返回 affectedRows', async () => {
    const pool = mockPool();
    const repo = new MainErrorBooksRepository(pool as any);
    const affected = await repo.clearUnclearedByStudentQuestion(1, null, 5, '未入库题面');
    expect(affected).toBe(1);
    const [, params] = pool.execute.mock.calls[0];
    expect(params).toEqual([1, null, null, 5, '未入库题面']);
  });

  it('clearUnclearedByStudentQuestion 无未清行时返回 0（首次就答对）', async () => {
    const pool = { execute: vi.fn().mockResolvedValue([{ affectedRows: 0 }, []]) };
    const repo = new MainErrorBooksRepository(pool as any);
    expect(await repo.clearUnclearedByStudentQuestion(1, 2, 5, '题面')).toBe(0);
  });
});

describe('MainErrorBooksRepository.countClearedBetween（埋点 Phase 1B）', () => {
  it('只数窗口内 cleared_at 非空的已清零行（半开区间、应用层传窗口）', async () => {
    const pool = mockPool([{ n: '4' }]);
    const repo = new MainErrorBooksRepository(pool as any);

    expect(await repo.countClearedBetween(11, 1, new Date('2026-09-13'), new Date('2026-09-20'))).toBe(4);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('subject_id = ?');
    expect(sql).toContain('is_cleared = 1');
    expect(sql).toContain('cleared_at IS NOT NULL');
    expect(sql).toContain('cleared_at >= ? AND cleared_at < ?');
    expect(sql).not.toContain('CURDATE()');
    expect(params).toEqual([11, 1, new Date('2026-09-13'), new Date('2026-09-20')]);
  });

  it('无数据 → 0（不是 null）', async () => {
    const pool = mockPool([{ n: null }]);
    const repo = new MainErrorBooksRepository(pool as any);

    expect(await repo.countClearedBetween(11, 1, new Date(), new Date())).toBe(0);
  });
});

describe('MainErrorBooksRepository.countUncoveredUncleared', () => {
  it('返回未清零且映射不到任何知识点的错题数（数学口径）', async () => {
    const pool = mockPool([{ uncovered: '8' }]);
    const repo = new MainErrorBooksRepository(pool as any);

    expect(await repo.countUncoveredUncleared(9, 1)).toBe(8);
  });

  it('SQL 谓词：subject_id + is_cleared = 0 + NOT EXISTS(qkp)', async () => {
    const pool = mockPool([{ uncovered: 0 }]);
    const repo = new MainErrorBooksRepository(pool as any);

    await repo.countUncoveredUncleared(9, 1);

    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('FROM main_error_books meb');
    expect(sql).toContain('meb.student_id = ?');
    expect(sql).toContain('meb.subject_id = ?');
    expect(sql).toContain('meb.is_cleared = 0');
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('qkp.question_id = meb.question_id');
    // 共享片段必须**真的被插值进来**：只钉子串的话，将来有人把 `NOT EXISTS` 重新内联回
    // 查询里，两边测试仍全绿、共享就白抽了（漂移静默复活）。这一行把「共用同一常量」钉死。
    expect(sql).toContain(UNCOVERED_ERROR_PREDICATE);
    expect(params).toEqual([9, 1]);
  });

  it('无数据 → 0（不是 null）', async () => {
    const pool = mockPool([{ uncovered: null }]);
    const repo = new MainErrorBooksRepository(pool as any);

    expect(await repo.countUncoveredUncleared(9, 1)).toBe(0);
  });

  it('findErrorBookEntries 返回 answerable（空答案/孤儿题 false）', async () => {
    const pool = mockPool([
      { id: 1, question_id: 10, questionText: '题', type: 'choice', full_score: 10, level: 1, created_at: new Date(), kp_id: null, options: null, source: 'freeform', answerable: 1 },
    ]);
    const repo = new MainErrorBooksRepository(pool as any);
    const rows = await repo.findErrorBookEntries(1, 1, {});
    expect(rows[0].answerable).toBe(1);
    const [sql] = pool.execute.mock.calls[0];
    expect(sql).toContain("q.answer <> ''");
  });

  it('findErrorBookEntries 带出题目出处与试卷题号，且不覆盖渠道 source', async () => {
    const pool = mockPool([
      { id: 1, question_id: 10, questionText: '题', type: 'choice', full_score: 10, level: 1,
        created_at: new Date(), kp_id: null, options: null, source: 'freeform',
        question_source: '2025 海淀期中', question_no: 26, answerable: 1 },
    ]);
    const repo = new MainErrorBooksRepository(pool as any);
    const rows = await repo.findErrorBookEntries(1, 1, {});
    expect(rows[0]).toMatchObject({
      source: 'freeform', question_source: '2025 海淀期中', question_no: 26,
    });
    const [sql] = pool.execute.mock.calls[0];
    expect(sql).toContain('q.source AS question_source');
    expect(sql).toContain('AS question_no');
  });
});

describe('MainErrorBooksRepository.findOrCreateUncleared', () => {
  const input = {
    studentId: 2, subjectId: 1, questionId: 5034, source: 'targeted', sourceRefId: 99,
  };

  it('已有未清行：SELECT ... FOR UPDATE 命中即返回其 id，不 INSERT', async () => {
    const pool = mockPool([{ id: 55 }]);
    const repo = new MainErrorBooksRepository(pool as any);
    expect(await repo.findOrCreateUncleared(input)).toBe(55);
    expect(pool.execute).toHaveBeenCalledTimes(1);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('SELECT id FROM main_error_books');
    expect(sql).toContain('FOR UPDATE');
    expect(sql).toContain('is_cleared = 0');
    expect(params).toEqual([2, 5034]);
  });

  it('无未清行：INSERT 并返回新 id', async () => {
    const pool = mockPool([]);
    const repo = new MainErrorBooksRepository(pool as any);
    expect(await repo.findOrCreateUncleared(input)).toBe(7);
    expect(pool.execute).toHaveBeenCalledTimes(2);
    const [insertSql, insertParams] = pool.execute.mock.calls[1];
    expect(insertSql).toContain('INSERT INTO main_error_books');
    expect(insertSql).not.toContain('FOR UPDATE');
    expect(insertParams).toEqual([2, 1, 5034, 'targeted', 99]);
  });

  it('sourceRefId 缺省时写 NULL', async () => {
    const pool = mockPool([]);
    const repo = new MainErrorBooksRepository(pool as any);
    await repo.findOrCreateUncleared({ ...input, sourceRefId: undefined });
    expect(pool.execute.mock.calls[1][1]).toEqual([2, 1, 5034, 'targeted', null]);
  });

  it('传 executor 时用该连接而非 pool', async () => {
    const pool = { execute: vi.fn(), query: vi.fn() };
    const exec = {
      execute: vi.fn().mockResolvedValueOnce([[], []]).mockResolvedValueOnce([{ insertId: 9 }, []]),
      query: vi.fn(),
    };
    const repo = new MainErrorBooksRepository(pool as any);
    expect(await repo.findOrCreateUncleared(input, exec as any)).toBe(9);
    expect(pool.execute).not.toHaveBeenCalled();
    expect(exec.execute).toHaveBeenCalledTimes(2);
  });
});
