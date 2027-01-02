import { describe, expect, it, vi } from 'vitest';
import { ResearchPapersRepository } from './research-papers.repo.js';

const ACTOR = { sub: 7, role: 'researcher', name: '教研员' };

/** 审计仓储替身：可设为插入失败，用来验证删卷事务回滚。 */
function mockAudit(over: { fail?: boolean } = {}) {
  return {
    appendOnConnection: vi.fn().mockImplementation((_conn: unknown, _entry: unknown) => {
      if (over.fail) return Promise.reject(new Error('audit insert failed'));
      return Promise.resolve();
    }),
  };
}

function mkRepo(pool: unknown, audit = mockAudit()) {
  return new ResearchPapersRepository(pool as any, audit as any);
}

/** mysql2 双返回形状：[rows, fields]；SELECT 可能走 execute 或 query。 */
function mockPool(rows: any[] = [], total = 0) {
  return {
    execute: vi.fn().mockImplementation((sql: string) => {
      if (/COUNT\(\*\) AS total/i.test(sql)) return Promise.resolve([[{ total }], []]);
      return Promise.resolve([rows, []]);
    }),
    query: vi.fn().mockResolvedValue([rows, []]),
  };
}

describe('ResearchPapersRepository.findPapers', () => {
  it('分页查询走 pool.query（LIMIT ? 不能走 execute），总数走 execute', async () => {
    const pool = mockPool([{ id: 1 }], 3);
    const repo = mkRepo(pool);

    const out = await repo.findPapers({ page: 2, pageSize: 20 });

    expect(out.total).toBe(3);
    expect(pool.query).toHaveBeenCalledTimes(1);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('LIMIT ? OFFSET ?');
    expect(sql).toContain('linked_question_count');
    expect(params).toEqual([20, 20]);
    expect(pool.execute.mock.calls[0][0]).toContain('COUNT(*) AS total');
  });

  it('subjectId / year / gradeBand / keyword 全部落到 WHERE 且参数顺序一致', async () => {
    const pool = mockPool([], 0);
    const repo = mkRepo(pool);

    await repo.findPapers({ subjectId: 9, year: 2026, gradeBand: 'junior', keyword: '汇文', page: 1, pageSize: 10 });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('p.subject_id = ?');
    expect(sql).toContain('p.year = ?');
    expect(sql).toContain('p.grade_band = ?');
    expect(sql).toContain('p.title LIKE ?');
    expect(sql).toContain('p.source_key LIKE ?');
    // 4 个筛选（keyword 命中标题/来源两列）+ LIMIT/OFFSET
    expect(params).toEqual([9, 2026, 'junior', '%汇文%', '%汇文%', 10, 0]);
  });

  it('keyword 里的 % _ \\ 被转义，防通配符注入', async () => {
    const pool = mockPool([], 0);
    const repo = mkRepo(pool);

    await repo.findPapers({ keyword: '50%_x\\y', page: 1, pageSize: 20 });

    expect(pool.query.mock.calls[0][1][0]).toBe('%50\\%\\_x\\\\y%');
  });
});

describe('ResearchPapersRepository.findPaperDetail', () => {
  it('题目查询下发 material_url / material_text（共享材料编辑样例的数据前提）', async () => {
    const pool = {
      execute: vi.fn()
        .mockResolvedValueOnce([[{ id: 1, title: '卷A' }], []])
        .mockResolvedValueOnce([[], []]),
    };
    const repo = mkRepo(pool);
    await repo.findPaperDetail(1);
    const questionSql = pool.execute.mock.calls[1][0] as string;
    expect(questionSql).toContain('q.material_url');
    expect(questionSql).toContain('q.material_text');
    // sub_no 保持列名给 toQuestionDetail 读 row.sub_no，别 AS 成 subNo（否则小问号恒为 0）
    expect(questionSql).toMatch(/q\.sub_no(?:\s*,|\s+FROM)/);
  });

  it('题目查询下发 shared（被其它试卷关联的标记，供写时复制编辑判定）', async () => {
    const pool = {
      execute: vi.fn()
        .mockResolvedValueOnce([[{ id: 1, title: '卷A' }], []])
        .mockResolvedValueOnce([[{ id: 9, question_no: 1, shared: 1 }], []])
        .mockResolvedValueOnce([[], []])
        .mockResolvedValueOnce([[], []]),
    };
    const repo = mkRepo(pool);
    const out = await repo.findPaperDetail(1);
    const questionSql = pool.execute.mock.calls[1][0] as string;
    expect(questionSql).toMatch(/EXISTS\s*\(\s*SELECT 1 FROM paper_questions pq2/);
    expect(questionSql).toContain('pq2.question_id = q.id');
    expect(questionSql).toContain('pq2.paper_id <> pq.paper_id');
    expect(questionSql).toContain('AS shared');
    expect(out?.questions[0].shared).toBe(1);
  });

  it('按题批量附带知识点与模型标签（避免 N+1）', async () => {
    const pool = {
      execute: vi.fn()
        .mockResolvedValueOnce([[{ id: 1, title: '卷A' }], []])
        .mockResolvedValueOnce([[{ id: 9, question_no: 1 }], []])
        .mockResolvedValueOnce([[
          { question_id: 9, id: 3, name: '一次函数' },
        ], []])
        .mockResolvedValueOnce([[
          {
            question_id: 9, category: 'geometry_synthesis', category_name: '几何综合',
            model: 'median_doubling', model_name: '倍长中线', source: 'manual', confidence: '1.00',
          },
        ], []]),
    };
    const repo = mkRepo(pool);
    const out = await repo.findPaperDetail(1);
    expect(out?.questions[0].knowledge_points).toEqual([{ id: 3, name: '一次函数' }]);
    expect((out?.questions[0].model_tags as any[])[0].model).toBe('median_doubling');
    expect(String(pool.execute.mock.calls[2][0])).toContain('question_knowledge_points');
    expect(String(pool.execute.mock.calls[3][0])).toContain('question_model_tags');
  });
});

describe('ResearchPapersRepository.countImpact', () => {
  it('独占 = 卷内题 - 共享；被引用题从可删里扣除', async () => {
    const pool = {
      execute: vi.fn().mockImplementation((sql: string, params: any[]) => {
        // 四个计数查询都以 COUNT(*) AS cnt 开头，用前缀区分，避免匹配到 UNION 里的子查询
        if (/SELECT COUNT\(\*\) AS cnt FROM paper_questions WHERE paper_id = \?$/i.test(sql)) return Promise.resolve([[{ cnt: 14 }], []]);
        // 共享题计数；带上 COUNT/别名前缀，避免与 findExclusiveIds 的 EXISTS 撞车
        if (/SELECT COUNT\(\*\) AS cnt FROM paper_questions pq[\s\S]*EXISTS\s*\(\s*SELECT 1 FROM paper_questions x/.test(sql)) {
          return Promise.resolve([[{ cnt: 2 }], []]);
        }
        if (/SELECT COUNT\(\*\) AS cnt FROM exam_sessions WHERE paper_id = \?/i.test(sql)) return Promise.resolve([[{ cnt: 1 }], []]);
        if (/SELECT COUNT\(\*\) AS cnt FROM exam_answers ea[\s\S]*JOIN exam_sessions es/.test(sql)) return Promise.resolve([[{ cnt: 5 }], []]);
        if (/SELECT pq.question_id AS qid/.test(sql)) {
          return Promise.resolve([params.length ? Array.from({ length: 12 }, (_, i) => ({ qid: 100 + i })) : [], []]);
        }
        if (/SELECT DISTINCT qid FROM/.test(sql)) {
          // 12 道独占题里 3 道被错题本引用
          return Promise.resolve([[{ qid: 100 }, { qid: 101 }, { qid: 102 }], []]);
        }
        return Promise.resolve([[], []]);
      }),
    };
    const repo = mkRepo(pool);

    const out = await repo.countImpact(446);

    expect(out.questionCount).toBe(14);
    expect(out.sharedCount).toBe(2);
    expect(out.exclusiveCount).toBe(12);
    expect(out.retainedCount).toBe(3);
    expect(out.deletableCount).toBe(9);
    expect(out.sessionCount).toBe(1);
    expect(out.answerCount).toBe(5);
  });

  it('被引用检测的 UNION 覆盖 8 张 RESTRICT 表', async () => {
    const pool = {
      execute: vi.fn().mockImplementation((sql: string) => {
        if (/SELECT pq.question_id AS qid/.test(sql)) {
          return Promise.resolve([[{ qid: 1 }, { qid: 2 }], []]);
        }
        if (/SELECT DISTINCT qid FROM/.test(sql)) return Promise.resolve([[], []]);
        return Promise.resolve([[{ cnt: 0 }], []]);
      }),
    };
    const repo = mkRepo(pool);
    await repo.countImpact(1);

    const unionSql = pool.execute.mock.calls
      .map((c) => String(c[0]))
      .find((sql) => sql.includes('SELECT DISTINCT qid FROM'))!;
    for (const table of [
      'main_error_books', 'aux_error_books', 'answers', 'exam_answers',
      'variation_questions', 'special_answer_records', 'remediation_set_items',
      'featured_question_set_items',
    ]) {
      expect(unionSql).toContain(table);
    }
    // 本卷会话的作答不能算阻断（预览必须与执行一致）
    expect(unionSql).toContain('session_id NOT IN (SELECT id FROM exam_sessions WHERE paper_id = ?)');
  });

  it('被引用检测覆盖 8 张 RESTRICT 表，包含 featured_question_set_items', async () => {
    const pool = {
      execute: vi.fn().mockImplementation((sql: string) => {
        if (/SELECT pq.question_id AS qid/.test(sql)) {
          return Promise.resolve([[{ qid: 1 }, { qid: 2 }], []]);
        }
        if (/SELECT DISTINCT qid FROM/.test(sql)) return Promise.resolve([[], []]);
        return Promise.resolve([[{ cnt: 0 }], []]);
      }),
    };
    const repo = mkRepo(pool);

    await repo.countImpact(1);
    const unionSql = pool.execute.mock.calls
      .map((c) => String(c[0]))
      .find((sql) => sql.includes('SELECT DISTINCT qid FROM'))!;
    expect(unionSql).toContain('featured_question_set_items');
  });

  it('exam_answers 分支排除本卷会话，且各分支参数与占位符按序对齐', async () => {
    const pool = {
      execute: vi.fn().mockImplementation((sql: string) => {
        if (/SELECT pq.question_id AS qid/.test(sql)) {
          return Promise.resolve([[{ qid: 1 }, { qid: 2 }], []]);
        }
        if (/SELECT DISTINCT qid FROM/.test(sql)) return Promise.resolve([[], []]);
        return Promise.resolve([[{ cnt: 0 }], []]);
      }),
    };
    const repo = mkRepo(pool);
    await repo.countImpact(77);

    const call = pool.execute.mock.calls.find((c) => String(c[0]).includes('SELECT DISTINCT qid FROM'))!;
    const [sql, params] = call as [string, unknown[]];

    // 只有 exam_answers 分支带会话排除，且只出现一次
    expect(sql.match(/session_id NOT IN/g)).toHaveLength(1);
    expect(sql).toContain('session_id NOT IN (SELECT id FROM exam_sessions WHERE paper_id = ?)');
    // 8 分支 × 2 个 id 占位 + exam_answers 分支额外的 paper_id 占位
    expect(sql.split('?').length - 1).toBe(8 * 2 + 1);
    expect(params).toHaveLength(8 * 2 + 1);
    // 前 7 个分支各是 [1, 2]；最后是 exam_answers 分支的 [1, 2, paperId]
    expect(params.slice(0, 12)).toEqual([1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2]);
    expect(params.slice(-3)).toEqual([1, 2, 77]);
    expect(params.filter((p) => p === 77)).toHaveLength(1);
  });
});

function mockConn(overrides: { failOn?: string } = {}) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const conn = {
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
    execute: vi.fn().mockImplementation((sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (overrides.failOn && sql.includes(overrides.failOn)) {
        return Promise.reject(Object.assign(new Error('fk'), { code: 'ER_ROW_IS_REFERENCED_2' }));
      }
      if (/SELECT id, title FROM exam_papers/.test(sql)) return Promise.resolve([[{ id: 446, title: '汇文卷' }], []]);
      if (/COUNT\(\*\) AS cnt FROM exam_sessions/.test(sql)) return Promise.resolve([[{ cnt: 1 }], []]);
      if (/FROM exam_answers ea JOIN/.test(sql)) return Promise.resolve([[{ cnt: 5 }], []]);
      if (/SELECT pq.question_id AS qid/.test(sql)) return Promise.resolve([[{ qid: 11 }, { qid: 12 }, { qid: 13 }], []]);
      if (/SELECT DISTINCT qid FROM/.test(sql)) return Promise.resolve([[{ qid: 13 }], []]);
      return Promise.resolve([{ affectedRows: 1 }, []]);
    }),
  };
  const pool = { getConnection: vi.fn().mockResolvedValue(conn) };
  return { pool, conn, calls };
}

describe('ResearchPapersRepository.deletePaperCascade', () => {
  it('按「会话 → 题 → 卷」顺序删除，只删未被引用的独占题，返回真实计数', async () => {
    const { pool, conn, calls } = mockConn();
    const repo = mkRepo(pool);

    const out = await repo.deletePaperCascade(446, ACTOR);

    expect(out).toEqual({
      paperTitle: '汇文卷',
      deletedQuestions: 2,
      retainedQuestions: 1,
      deletedSessions: 1,
      deletedAnswers: 5,
    });
    const sqls = calls.map((c) => c.sql);
    const sessionIdx = sqls.findIndex((s) => s.startsWith('DELETE FROM exam_sessions'));
    const questionIdx = sqls.findIndex((s) => s.startsWith('DELETE FROM questions'));
    const paperIdx = sqls.findIndex((s) => s.startsWith('DELETE FROM exam_papers'));
    expect(sessionIdx).toBeGreaterThan(-1);
    expect(questionIdx).toBeGreaterThan(sessionIdx);
    expect(paperIdx).toBeGreaterThan(questionIdx);
    // 只删 11 / 12（13 被引用保留）
    expect(calls[questionIdx].params).toEqual([11, 12]);
    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(conn.rollback).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('卷不存在 → 返回 null 并回滚，不提交，不写审计', async () => {
    const conn = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
      execute: vi.fn().mockResolvedValue([[], []]),
    };
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    expect(await repo.deletePaperCascade(999, ACTOR)).toBeNull();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(audit.appendOnConnection).not.toHaveBeenCalled();
  });

  it('外键冲突 → 回滚并原样抛出（由 service 转 409），不写审计', async () => {
    const { pool, conn } = mockConn({ failOn: 'DELETE FROM exam_papers' });
    const audit = mockAudit();
    const repo = mkRepo(pool, audit);

    await expect(repo.deletePaperCascade(446, ACTOR)).rejects.toMatchObject({ code: 'ER_ROW_IS_REFERENCED_2' });
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(audit.appendOnConnection).not.toHaveBeenCalled();
  });

  it('全部题都被引用 → 跳过 DELETE questions，deletedQuestions=0', async () => {
    const conn = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
      execute: vi.fn().mockImplementation((sql: string) => {
        if (/SELECT id, title FROM exam_papers/.test(sql)) return Promise.resolve([[{ id: 1, title: 'x' }], []]);
        if (/COUNT\(\*\) AS cnt/.test(sql)) return Promise.resolve([[{ cnt: 0 }], []]);
        if (/SELECT pq.question_id AS qid/.test(sql)) return Promise.resolve([[{ qid: 11 }], []]);
        if (/SELECT DISTINCT qid FROM/.test(sql)) return Promise.resolve([[{ qid: 11 }], []]);
        return Promise.resolve([{ affectedRows: 0 }, []]);
      }),
    };
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });

    const out = await repo.deletePaperCascade(1, ACTOR);

    expect(out?.deletedQuestions).toBe(0);
    expect(out?.retainedQuestions).toBe(1);
    expect(conn.execute.mock.calls.some((c) => String(c[0]).includes('DELETE FROM questions WHERE id IN'))).toBe(false);
  });

  it('paper.delete 审计写在事务内的同一连接上，且先于 commit', async () => {
    const { pool, conn } = mockConn();
    const audit = mockAudit();
    const repo = mkRepo(pool, audit);

    await repo.deletePaperCascade(446, ACTOR);

    expect(audit.appendOnConnection).toHaveBeenCalledTimes(1);
    const [sameConn, entry] = audit.appendOnConnection.mock.calls[0] as [unknown, any];
    // 关键：必须是 beginTransaction 拿到的 conn，不是 pool 上的新连接。
    expect(sameConn).toBe(conn);
    expect(entry).toMatchObject({
      actorId: 7, actorRole: 'researcher', actorName: '教研员',
      action: 'paper.delete', targetType: 'paper', targetId: 446, paperId: 446,
    });
    expect(audit.appendOnConnection.mock.invocationCallOrder[0])
      .toBeLessThan((conn.commit as any).mock.invocationCallOrder[0]);
  });

  it('审计插入失败 → 整笔回滚，不提交（卷不会被删）', async () => {
    const { pool, conn } = mockConn();
    const audit = mockAudit({ fail: true });
    const repo = mkRepo(pool, audit);

    await expect(repo.deletePaperCascade(446, ACTOR)).rejects.toThrow('audit insert failed');

    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({ action: 'paper.delete' }));
    // 删除语句已下发，但事务回滚且从未 commit —— 删卷未生效。
    expect(conn.execute.mock.calls.some((c) => String(c[0]).startsWith('DELETE FROM exam_papers'))).toBe(true);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});

const U1 = '/uploads/research/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png';
const U2 = '/uploads/research/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.jpg';
const U3 = '/uploads/research/cccccccc-dddd-eeee-ffff-000000000000'; // extension-less

describe('ResearchPapersRepository.findResearchImageUrlsByPaper', () => {
  it('只取「真正被物理删的独占题」五字段里的 research 图 URL，并去重', async () => {
    const pool = { execute: vi.fn().mockResolvedValue([[], []]) };
    pool.execute
      .mockResolvedValueOnce([[{ qid: 1 }, { qid: 2 }, { qid: 3 }], []]) // exclusiveIds
      .mockResolvedValueOnce([[{ qid: 2 }], []])                        // blocked（学生数据引用）
      .mockResolvedValueOnce([[{                                        // 仅可删题 1、3 的五字段
        content: `看这里 ${U1} 还有 ${U1}`,
        options: JSON.stringify([{ label: 'A', text: U2 }]),
        answer: null,
        explanation: `题库静态图 questions/x.png 不算，extension-less ${U3} 算`,
        approach: `https://example.com/x.png ${U1}`,
      }], []]);
    const repo = mkRepo(pool);

    const urls = await repo.findResearchImageUrlsByPaper(42);

    expect(urls).toEqual([U1, U2, U3]);
    // 第三跳只查可删题（1、3），blocked 的题 2 不进来。
    const [sql, params] = pool.execute.mock.calls[2] as [string, unknown[]];
    expect(sql).toContain('FROM questions WHERE id IN');
    expect(params).toEqual([1, 3]);
  });

  it('可删独占题为空 → 返回 []，不再查题目五字段', async () => {
    const pool = { execute: vi.fn().mockResolvedValue([[], []]) };
    pool.execute
      .mockResolvedValueOnce([[{ qid: 1 }], []])
      .mockResolvedValueOnce([[{ qid: 1 }], []]); // 全被引用 → deletable 为空
    const repo = mkRepo(pool);

    expect(await repo.findResearchImageUrlsByPaper(42)).toEqual([]);
    expect(pool.execute).toHaveBeenCalledTimes(2);
  });

  it('整卷无独占题 → 一次查询后即返回 []', async () => {
    const pool = { execute: vi.fn().mockResolvedValue([[], []]) };
    pool.execute.mockResolvedValueOnce([[], []]);
    const repo = mkRepo(pool);

    expect(await repo.findResearchImageUrlsByPaper(42)).toEqual([]);
    expect(pool.execute).toHaveBeenCalledTimes(1);
  });
});

describe('ResearchPapersRepository.createPaperWithAudit', () => {
  const INPUT = {
    subjectId: 1,
    title: '孩子专项卷',
    grade: '初三',
    gradeBand: 'junior',
    semester: 'first',
    year: 2026,
    district: null,
    examType: '期末',
    sourceKey: 'manual/abc',
  };

  function mockCreateConn(over: { subjectExists?: boolean } = {}) {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const conn = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
      execute: vi.fn().mockImplementation((sql: string, params: any[] = []) => {
        calls.push({ sql, params });
        if (/SELECT id FROM subjects/.test(sql)) {
          return Promise.resolve([over.subjectExists === false ? [] : [{ id: 1 }], []]);
        }
        if (/INSERT INTO exam_papers/.test(sql)) {
          return Promise.resolve([{ insertId: 88, affectedRows: 1 }, []]);
        }
        return Promise.resolve([{ affectedRows: 0 }, []]);
      }),
    };
    const pool = { getConnection: vi.fn().mockResolvedValue(conn) };
    return { pool, conn, calls };
  }

  it('校验学科后 INSERT（question_count=0），同 conn 写 paper.create 审计且先于 commit', async () => {
    const { pool, conn, calls } = mockCreateConn();
    const audit = mockAudit();
    const repo = mkRepo(pool, audit);

    const out = await repo.createPaperWithAudit(INPUT, ACTOR);

    expect(out).toEqual({ id: 88 });
    const insert = calls.find((c) => c.sql.includes('INSERT INTO exam_papers'));
    expect(insert?.params).toEqual([
      1, '孩子专项卷', '初三', 'junior', 'first', 2026, null, '期末', 'manual/abc',
    ]);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      actorId: 7, actorRole: 'researcher', actorName: '教研员',
      action: 'paper.create', targetType: 'paper', targetId: 88, paperId: 88,
      afterJson: {
        title: '孩子专项卷', subjectId: 1, grade: '初三', gradeBand: 'junior',
        semester: 'first', year: 2026, district: null, examType: '期末',
      },
    }));
    expect(audit.appendOnConnection.mock.invocationCallOrder[0])
      .toBeLessThan(conn.commit.mock.invocationCallOrder[0]);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('学科不存在 → 返回 null 并回滚，不 INSERT、不写审计', async () => {
    const { pool, conn, calls } = mockCreateConn({ subjectExists: false });
    const audit = mockAudit();
    const repo = mkRepo(pool, audit);

    expect(await repo.createPaperWithAudit(INPUT, ACTOR)).toBeNull();
    expect(calls.some((c) => c.sql.includes('INSERT INTO exam_papers'))).toBe(false);
    expect(audit.appendOnConnection).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
  });

  it('审计失败 → 整笔回滚、不 commit', async () => {
    const { pool, conn } = mockCreateConn();
    const repo = mkRepo(pool, mockAudit({ fail: true }));

    await expect(repo.createPaperWithAudit(INPUT, ACTOR)).rejects.toThrow('audit insert failed');
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});

describe('ResearchPapersRepository.updateTitleWithAudit', () => {
  const AUDIT_ENTRY = {
    actorId: 7, actorRole: 'researcher', actorName: '教研员',
    action: 'paper.update' as const, targetType: 'paper' as const, targetId: 446, paperId: 446,
    beforeJson: { title: '汇文卷' }, afterJson: { title: '新卷名' },
  };

  it('UPDATE title 用 [新名, id] 参数；审计写在同 conn 且先于 commit', async () => {
    const { pool, conn, calls } = mockConn();
    const audit = mockAudit();
    const repo = mkRepo(pool, audit);

    await repo.updateTitleWithAudit(446, '新卷名', AUDIT_ENTRY);

    const update = calls.find((c) => c.sql === 'UPDATE exam_papers SET title = ? WHERE id = ?');
    expect(update?.params).toEqual(['新卷名', 446]);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, AUDIT_ENTRY);
    expect(audit.appendOnConnection.mock.invocationCallOrder[0])
      .toBeLessThan(conn.commit.mock.invocationCallOrder[0]);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('审计失败 → 整笔回滚、不 commit，标题不变', async () => {
    const { pool, conn } = mockConn();
    const audit = mockAudit({ fail: true });
    const repo = mkRepo(pool, audit);

    await expect(repo.updateTitleWithAudit(446, '新卷名', AUDIT_ENTRY))
      .rejects.toThrow('audit insert failed');
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});
