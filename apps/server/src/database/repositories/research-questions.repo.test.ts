import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { ResearchQuestionsRepository } from './research-questions.repo.js';
import { computeQuestionContentHash } from '../../common/utils/content-hash.util.js';

const AUDIT = {
  actorId: 7, actorRole: 'researcher', actorName: '教研员',
  action: 'question.update' as const, targetType: 'question' as const,
  targetId: 9, paperId: 42, beforeJson: { answer: 'D' }, afterJson: { answer: 'C' },
  note: '对照原卷',
};

function mockAudit(over: { fail?: boolean } = {}) {
  return {
    appendOnConnection: vi.fn().mockImplementation((_conn: unknown, _entry: unknown) => {
      if (over.fail) return Promise.reject(new Error('audit insert failed'));
      return Promise.resolve();
    }),
  };
}

function mkConn(over: Record<string, any> = {}) {
  const execute = vi.fn().mockResolvedValue([{ affectedRows: 1 }, []]);
  return {
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
    execute,
    ...over,
  };
}

function mkRepo(pool: unknown, audit = mockAudit()) {
  return new ResearchQuestionsRepository(pool as any, audit as any);
}

describe('ResearchQuestionsRepository.findById / findPaperIdByQuestion', () => {
  it('findById 取题型 + 五字段 + answer_verified/content_hash，不存在返回 null', async () => {
    const row = { id: 9, type: 'choice', answer: 'D', answer_verified: 0, content: 'x', options: null, explanation: null, approach: null, content_hash: 'abc' };
    const pool = { execute: vi.fn().mockResolvedValue([[row], []]) };
    const repo = mkRepo(pool);

    expect(await repo.findById(9)).toEqual(row);
    expect(pool.execute.mock.calls[0][0]).toContain('WHERE id = ?');
    expect(pool.execute.mock.calls[0][0]).toContain('type');
    pool.execute.mockResolvedValueOnce([[], []]);
    expect(await repo.findById(999)).toBeNull();
  });

  it('findPaperIdByQuestion 反查任一 paper_questions，无则 null', async () => {
    const pool = { execute: vi.fn().mockResolvedValue([[{ paper_id: 42 }], []]) };
    const repo = mkRepo(pool);
    expect(await repo.findPaperIdByQuestion(9)).toBe(42);

    pool.execute.mockResolvedValueOnce([[], []]);
    expect(await repo.findPaperIdByQuestion(999)).toBeNull();
  });
});

describe('ResearchQuestionsRepository.updateWithAudit', () => {
  it('改 answer：UPDATE 带 answer_verified=1（字面量），参数顺序 [字段..., id]', async () => {
    const conn = mkConn();
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    await repo.updateWithAudit(9, { answer: 'C' }, true, AUDIT);

    const updateCall = conn.execute.mock.calls[0] as [string, unknown[]];
    expect(updateCall[0]).toBe('UPDATE questions SET answer = ?, answer_verified = 1 WHERE id = ?');
    // answer_verified=1 是 SQL 字面量，参数里只有字段值 + id（多塞 1 会让 id 绑错，静默丢更新）
    expect(updateCall[1]).toEqual(['C', 9]);
    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(conn.rollback).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('不改 answer：SQL 不含 answer_verified，不动该列', async () => {
    const conn = mkConn();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });

    await repo.updateWithAudit(9, { explanation: '新解析' }, false, AUDIT);

    const [sql, params] = conn.execute.mock.calls[0] as [string, unknown[]];
    expect(sql).toBe('UPDATE questions SET explanation = ? WHERE id = ?');
    expect(params).toEqual(['新解析', 9]);
  });

  it('空字段 → 400/1001，且不取连接', async () => {
    const getConnection = vi.fn();
    const repo = mkRepo({ getConnection });
    await expect(repo.updateWithAudit(9, {}, false, AUDIT))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(getConnection).not.toHaveBeenCalled();
  });

  it('审计写在事务的同一 conn 上，且先于 commit', async () => {
    const conn = mkConn();
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    await repo.updateWithAudit(9, { answer: 'C' }, true, AUDIT);

    expect(audit.appendOnConnection).toHaveBeenCalledTimes(1);
    expect(audit.appendOnConnection.mock.calls[0][0]).toBe(conn);
    expect(audit.appendOnConnection.mock.invocationCallOrder[0])
      .toBeLessThan((conn.commit as any).mock.invocationCallOrder[0]);
  });

  it('审计插入失败 → 整笔回滚、不 commit，题目不改（UPDATE 已下发但被回滚）', async () => {
    const conn = mkConn();
    const audit = mockAudit({ fail: true });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    await expect(repo.updateWithAudit(9, { answer: 'C' }, true, AUDIT))
      .rejects.toThrow('audit insert failed');

    expect(conn.execute.mock.calls.some((c) => String(c[0]).startsWith('UPDATE questions'))).toBe(true);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({ action: 'question.update' }));
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('标签整体替换：删旧知识点/模型、插 manual 标签（confidence=1.00）并锁 model_tag_source=manual', async () => {
    const conn = mkConn();
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    await repo.updateWithAudit(9, {}, false, AUDIT, {
      knowledgePointIds: [3, 5],
      modelTags: [{
        category: 'geometry_synthesis', categoryName: '几何综合',
        model: 'median_doubling', modelName: '倍长中线',
      }],
    });

    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.startsWith('DELETE FROM question_knowledge_points'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('INSERT INTO question_knowledge_points'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('DELETE FROM question_model_tags'))).toBe(true);
    const insertTag = conn.execute.mock.calls.find((c) => String(c[0]).includes('INSERT INTO question_model_tags'));
    expect(insertTag?.[1]).toEqual([
      9, 'geometry_synthesis', '几何综合', 'median_doubling', '倍长中线',
    ]);
    expect(String(insertTag?.[0])).toContain("'manual'");
    const lock = conn.execute.mock.calls.find((c) => String(c[0]).includes("model_tag_source = 'manual'"));
    expect(lock).toBeTruthy();
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('只改标签时 fields 为空也允许写库（不再报无变更字段）', async () => {
    const conn = mkConn();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    await repo.updateWithAudit(9, {}, false, AUDIT, { knowledgePointIds: [3] });
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('UPDATE 本身失败 → 回滚、不写审计、不 commit', async () => {
    const conn = mkConn({
      execute: vi.fn().mockRejectedValue(new Error('db down')),
    });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    await expect(repo.updateWithAudit(9, { answer: 'C' }, true, AUDIT)).rejects.toThrow('db down');

    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(audit.appendOnConnection).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});

function routedConn(handler: (sql: string, params?: unknown[]) => unknown) {
  const conn = mkConn();
  conn.execute = vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => handler(sql, params));
  return conn;
}

const ACTOR = { sub: 7, role: 'researcher', name: '教研员' };

const CREATE_INPUT = {
  paperId: 42,
  questionNo: 5,
  type: 'choice',
  content: '新题干',
  options: null,
  answer: 'B',
  explanation: null,
  approach: null,
  materialText: null,
  knowledgePointIds: [3],
  note: '补漏题',
  actor: ACTOR,
};

describe('ResearchQuestionsRepository.createQuestionWithPaper', () => {
  it('事务写 questions/paper_questions/知识点/审计 并同步 question_count；语文作文 in_exam=0', async () => {
    const conn = routedConn((sql) => {
      if (sql.includes('FROM exam_papers') && sql.includes('FOR UPDATE')) {
        return [[{ id: 42, subject_id: 2, title: '语文卷', year: 2026, grade_band: 'junior' }], []];
      }
      if (sql.startsWith('INSERT INTO questions')) return [{ insertId: 101 }, []];
      return [[], []];
    });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    const res = await repo.createQuestionWithPaper({
      ...CREATE_INPUT,
      content: '请以“成长”为题写一篇文章',
    });
    expect(res).toEqual({ questionId: 101 });

    const questionInsert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO questions'))!;
    expect(String(questionInsert[0])).toContain('content_hash');
    expect(String(questionInsert[0])).toContain('NULL, 1, 1)');
    expect(questionInsert[1]).toEqual([
      2, 'choice', '请以“成长”为题写一篇文章', null, 'B', null, null, null, 'junior', '语文卷', 2026,
    ]);
    const linkInsert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO paper_questions'))!;
    expect(linkInsert[1]).toEqual([42, 101, 5, 0]);
    const kpInsert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO question_knowledge_points'))!;
    expect(kpInsert[1]).toEqual([101, 3]);
    expect(conn.execute.mock.calls.some((c) => String(c[0]).includes('question_count = (SELECT COUNT'))).toBe(true);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      action: 'question.create', targetType: 'question', targetId: 101, paperId: 42,
      afterJson: expect.objectContaining({ questionNo: 5, knowledgePointIds: [3] }), note: '补漏题',
    }));
    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('普通题 in_exam=1；没有 modelTags 时不写标签表', async () => {
    const conn = routedConn((sql) => {
      if (sql.includes('FROM exam_papers') && sql.includes('FOR UPDATE')) {
        return [[{ id: 42, subject_id: 1, title: '数学卷', year: 2025, grade_band: 'junior' }], []];
      }
      if (sql.startsWith('INSERT INTO questions')) return [{ insertId: 102 }, []];
      return [[], []];
    });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    await repo.createQuestionWithPaper({ ...CREATE_INPUT, knowledgePointIds: [] });
    const linkInsert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO paper_questions'))!;
    expect(linkInsert[1]).toEqual([42, 102, 5, 1]);
    expect(conn.execute.mock.calls.some((c) => String(c[0]).includes('question_model_tags'))).toBe(false);
  });

  it('审计失败 → 回滚不 commit', async () => {
    const conn = routedConn((sql) => {
      if (sql.includes('FROM exam_papers')) return [[{ id: 42, subject_id: 1, title: '卷', year: null, grade_band: null }], []];
      if (sql.startsWith('INSERT INTO questions')) return [{ insertId: 102 }, []];
      return [[], []];
    });
    const audit = mockAudit({ fail: true });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    await expect(repo.createQuestionWithPaper(CREATE_INPUT)).rejects.toThrow('audit insert failed');
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
  });
});

describe('ResearchQuestionsRepository.referenceQuestionsWithPaper', () => {
  it('跳过已在本卷的题，按顺序从最大题号后追加并写 paper.question_add 审计', async () => {
    const conn = routedConn((sql) => {
      if (sql.includes('FROM exam_papers') && sql.includes('FOR UPDATE')) {
        return [[{ id: 42, subject_id: 1 }], []];
      }
      if (sql.startsWith('SELECT id, subject_id, is_active, content FROM questions')) {
        return [[
          { id: 11, subject_id: 1, is_active: 1, content: '题A' },
          { id: 12, subject_id: 1, is_active: 1, content: '题B' },
        ], []];
      }
      if (sql.startsWith('SELECT question_id FROM paper_questions')) return [[{ question_id: 12 }], []];
      if (sql.startsWith('SELECT COALESCE(MAX(question_no)')) return [[{ max_no: 3 }], []];
      return [[], []];
    });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    const res = await repo.referenceQuestionsWithPaper(42, [11, 12], ACTOR);
    expect(res).toEqual({
      added: [{ questionId: 11, questionNo: 4 }],
      skipped: [{ questionId: 12, reason: 'already_linked' }],
    });
    const linkInsert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO paper_questions'))!;
    expect(linkInsert[1]).toEqual([42, 11, 4, 1]);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      action: 'paper.question_add', targetType: 'paper', targetId: 42, paperId: 42,
      afterJson: { questionId: 11, questionNo: 4 },
    }));
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('跨学科 / 已停用 / 不存在 → 400 且回滚', async () => {
    for (const row of [
      { id: 11, subject_id: 2, is_active: 1, content: '他科' },
      { id: 11, subject_id: 1, is_active: 0, content: '停用' },
    ]) {
      const conn = routedConn((sql) => {
        if (sql.includes('FROM exam_papers')) return [[{ id: 42, subject_id: 1 }], []];
        if (sql.startsWith('SELECT id, subject_id, is_active, content FROM questions')) return [[row], []];
        return [[], []];
      });
      const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
      await expect(repo.referenceQuestionsWithPaper(42, [11], ACTOR))
        .rejects.toBeInstanceOf(BadRequestException);
      expect(conn.rollback).toHaveBeenCalledTimes(1);
    }
    const conn = routedConn((sql) => {
      if (sql.includes('FROM exam_papers')) return [[{ id: 42, subject_id: 1 }], []];
      if (sql.startsWith('SELECT id, subject_id, is_active, content FROM questions')) return [[], []];
      return [[], []];
    });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    await expect(repo.referenceQuestionsWithPaper(42, [99], ACTOR))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe('ResearchQuestionsRepository.removeQuestionFromPaper', () => {
  const LINK_ROW = {
    question_no: 5,
    type: 'choice',
    content: '![图](/uploads/research/a1b2.png) 题干',
    options: null,
    answer: 'A',
    explanation: null,
    approach: null,
    material_text: null,
  };

  function baseHandler(overrides: {
    shared?: boolean;
    blocked?: boolean;
  } = {}) {
    return (sql: string) => {
      if (sql.includes('FROM exam_papers') && sql.includes('FOR UPDATE')) return [[{ id: 42 }], []];
      if (sql.includes('FROM paper_questions pq JOIN questions')) return [[LINK_ROW], []];
      if (sql.startsWith('SELECT 1 AS hit FROM paper_questions')) {
        return [overrides.shared ? [{ hit: 1 }] : [], []];
      }
      if (sql.includes('UNION ALL')) return [overrides.blocked ? [{ 1: 1 }] : [], []];
      return [[], []];
    };
  }

  it('共享题：只解绑不删题、不收集图片，审计 question.delete after={deletedQuestion:false}', async () => {
    const conn = routedConn(baseHandler({ shared: true }));
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    const res = await repo.removeQuestionFromPaper(42, 9, ACTOR);
    expect(res).toEqual({
      ok: true, deletedQuestion: false, retainedReason: 'shared', deletedImageUrls: [],
    });
    expect(conn.execute.mock.calls.some((c) => String(c[0]).startsWith('DELETE FROM questions'))).toBe(false);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      action: 'question.delete', targetType: 'question', targetId: 9, paperId: 42,
      beforeJson: expect.objectContaining({ questionNo: 5, type: 'choice' }),
      afterJson: { questionDeleted: false, retainedReason: 'shared' },
    }));
  });

  it('独占但被学生数据引用：保留题目，retainedReason=referenced', async () => {
    const conn = routedConn(baseHandler({ blocked: true }));
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    const res = await repo.removeQuestionFromPaper(42, 9, ACTOR);
    expect(res).toEqual({
      ok: true, deletedQuestion: false, retainedReason: 'referenced', deletedImageUrls: [],
    });
    expect(conn.execute.mock.calls.some((c) => String(c[0]).startsWith('DELETE FROM questions'))).toBe(false);
    const blockCall = conn.execute.mock.calls.find((c) => String(c[0]).includes('UNION ALL'))!;
    expect(blockCall[1]).toHaveLength(8);
  });

  it('独占且无引用：DELETE questions 并收集 research 图片 URL', async () => {
    const conn = routedConn(baseHandler());
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    const res = await repo.removeQuestionFromPaper(42, 9, ACTOR);
    expect(res).toEqual({
      ok: true, deletedQuestion: true, retainedReason: null,
      deletedImageUrls: ['/uploads/research/a1b2.png'],
    });
    expect(conn.execute.mock.calls.some((c) => String(c[0]).startsWith('DELETE FROM questions'))).toBe(true);
    expect(conn.execute.mock.calls.some((c) => String(c[0]).includes('question_count = (SELECT COUNT'))).toBe(true);
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('试卷不存在 / 题目不在本卷返回原因（不写审计）', async () => {
    const paperMissing = routedConn((sql) => {
      if (sql.includes('FROM exam_papers')) return [[], []];
      return [[], []];
    });
    const repo1 = mkRepo({ getConnection: vi.fn().mockResolvedValue(paperMissing) });
    expect(await repo1.removeQuestionFromPaper(42, 9, ACTOR))
      .toEqual({ ok: false, reason: 'paper_not_found' });

    const linkMissing = routedConn((sql) => {
      if (sql.includes('FROM exam_papers')) return [[{ id: 42 }], []];
      return [[], []];
    });
    const repo2 = mkRepo({ getConnection: vi.fn().mockResolvedValue(linkMissing) });
    expect(await repo2.removeQuestionFromPaper(42, 9, ACTOR))
      .toEqual({ ok: false, reason: 'link_not_found' });
  });
});

describe('ResearchQuestionsRepository.updateQuestionInPaperWithAudit / forkQuestionInPaper', () => {
  const PAPER = { id: 42, title: '本卷', year: 2026, grade_band: 'junior' };
  const LINK = {
    question_no: 5,
    content: '旧题干',
    options: '[{"label":"A","text":"甲"}]',
    material_text: null,
    material_url: null,
  };

  function sharedConn(over: {
    shared?: boolean;
    examInFlight?: boolean;
    practiceInFlight?: boolean;
    hashTaken?: boolean;
    insertIds?: number[];
    insertErrorOnce?: boolean;
  } = {}) {
    let insertCount = 0;
    return routedConn((sql) => {
      if (sql.includes('FROM exam_papers') && sql.includes('FOR UPDATE')) return [[PAPER], []];
      if (sql.includes('FROM paper_questions pq JOIN questions') && sql.includes('FOR UPDATE')) return [[LINK], []];
      if (sql.startsWith('SELECT 1 FROM paper_questions WHERE question_id = ? AND paper_id <> ?')) {
        return [over.shared === false ? [] : [{ 1: 1 }], []];
      }
      if (sql.startsWith('SELECT 1 FROM exam_sessions')) {
        return [over.examInFlight ? [{ 1: 1 }] : [], []];
      }
      if (sql.startsWith('SELECT 1 FROM special_practice_sessions')) {
        return [over.practiceInFlight ? [{ 1: 1 }] : [], []];
      }
      if (sql.startsWith('SELECT 1 FROM questions WHERE content_hash = ?')) {
        return [over.hashTaken ? [{ 1: 1 }] : [], []];
      }
      if (sql.startsWith('INSERT INTO questions')) {
        insertCount += 1;
        if (over.insertErrorOnce && insertCount === 1) {
          throw Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
        }
        const ids = over.insertIds ?? [901];
        return [{ insertId: ids[Math.min(insertCount - 1, ids.length - 1)] }, []];
      }
      return [[], []];
    });
  }

  const UPDATE_INPUT = {
    paperId: 42,
    questionId: 9,
    fields: { content: '新题干' } as Record<string, string | null>,
    markVerified: false,
    audit: {
      actor: ACTOR,
      note: '改编',
      beforeJson: { content: '旧题干' },
      afterJson: { content: '新题干' },
    },
  };

  it('共享分支：门禁先于克隆 → 重算 hash → 克隆（answer_verified 字面量 1、source 取本卷）→ UPDATE 副本 → 复制关联 → 切关联 → 审计 clonedFrom', async () => {
    const conn = sharedConn();
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    const res = await repo.updateQuestionInPaperWithAudit(UPDATE_INPUT);

    expect(res).toEqual({ ok: true, questionId: 901, cloned: true });
    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    const gateIdx = sqls.findIndex((s) => s.startsWith('SELECT 1 FROM exam_sessions'));
    const insertIdx = sqls.findIndex((s) => s.startsWith('INSERT INTO questions'));
    expect(gateIdx).toBeGreaterThanOrEqual(0);
    expect(gateIdx).toBeLessThan(insertIdx);
    expect(sqls.some((s) => s.startsWith('SELECT 1 FROM special_practice_sessions'))).toBe(true);

    // 已超时未懒收卷的考试会话不再算在途（学生无法再作答；只在本人再次进入时才被自动收卷）。
    const examGate = conn.execute.mock.calls.find((c) =>
      String(c[0]).startsWith('SELECT 1 FROM exam_sessions'))!;
    expect(String(examGate[0])).toContain('deadline_at > NOW(3)');

    const sharedCheck = conn.execute.mock.calls
      .find((c) => String(c[0]).startsWith('SELECT 1 FROM paper_questions WHERE question_id = ? AND paper_id <> ?'))!;
    expect(String(sharedCheck[0])).toContain('FOR UPDATE');

    const insert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO questions'))!;
    const insertSql = String(insert[0]);
    expect(insertSql).toContain('content_hash');
    expect(insertSql).toContain('answer_verified');
    expect(insertSql).toContain('?, ?, ?, ?, 1, is_active, model_tagged_at, model_tag_source');
    expect(insertSql).toContain('FROM questions WHERE id = ?');
    expect(insert[1]).toEqual([
      'junior', '本卷', 2026,
      computeQuestionContentHash('新题干', LINK.options, null, null),
      9,
    ]);
    // answer_verified 字面量 1：参数里绝不能多塞一个 1
    expect(insert[1]).toHaveLength(5);

    const upd = conn.execute.mock.calls
      .find((c) => String(c[0]) === 'UPDATE questions SET content = ? WHERE id = ?')!;
    expect(upd[1]).toEqual(['新题干', 901]);

    const kp = conn.execute.mock.calls
      .find((c) => String(c[0]).startsWith('INSERT INTO question_knowledge_points'))!;
    expect(String(kp[0])).toContain('weight');
    expect(kp[1]).toEqual([901, 9]);
    const tags = conn.execute.mock.calls
      .find((c) => String(c[0]).startsWith('INSERT INTO question_model_tags'))!;
    expect(tags[1]).toEqual([901, 9]);
    const override = conn.execute.mock.calls
      .find((c) => String(c[0]).startsWith('INSERT INTO question_section_override'))!;
    expect(override[1]).toEqual([901, 9]);
    const hidden = conn.execute.mock.calls
      .find((c) => String(c[0]).startsWith('INSERT IGNORE INTO student_hidden_questions'))!;
    expect(String(hidden[0])).toContain(
      'SELECT student_id, subject_id, ? FROM student_hidden_questions WHERE question_id = ?',
    );
    expect(hidden[1]).toEqual([901, 9]);

    const switchCall = conn.execute.mock.calls
      .find((c) => String(c[0]) === 'UPDATE paper_questions SET question_id = ? WHERE paper_id = ? AND question_id = ?')!;
    expect(switchCall[1]).toEqual([901, 42, 9]);
    expect(sqls.some((s) => s.includes('question_count'))).toBe(false);

    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      action: 'question.update', targetType: 'question', targetId: 901, paperId: 42,
      beforeJson: { content: '旧题干' },
      afterJson: { content: '新题干', clonedFromQuestionId: 9 },
      note: '改编',
    }));
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('共享分支支持全字段变更 + 标签重写：UPDATE 副本所有字段、知识点写新值、模型写 manual 并锁人工决定', async () => {
    const conn = sharedConn();
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    const fields = {
      content: '新题干',
      options: '[{"label":"A","text":"乙"}]',
      answer: 'A',
      explanation: '新解析',
      approach: '新思路',
      material_text: '新私有资料',
    };
    const res = await repo.updateQuestionInPaperWithAudit({
      paperId: 42,
      questionId: 9,
      fields,
      markVerified: true,
      tagChanges: {
        knowledgePointIds: [5, 3],
        modelTags: [{
          category: 'geometry_synthesis', categoryName: '几何综合',
          model: 'median_doubling', modelName: '倍长中线',
        }],
      },
      audit: { actor: ACTOR, note: null, beforeJson: { content: '旧题干' }, afterJson: { content: '新题干' } },
    });

    expect(res).toEqual({ ok: true, questionId: 901, cloned: true });
    const insert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO questions'))!;
    expect((insert[1] as unknown[])[3])
      .toBe(computeQuestionContentHash('新题干', fields.options, '新私有资料', null));
    const upd = conn.execute.mock.calls.find((c) =>
      String(c[0]) === 'UPDATE questions SET content = ?, options = ?, answer = ?, explanation = ?, approach = ?, material_text = ? WHERE id = ?')!;
    expect(upd[1]).toEqual([
      '新题干', fields.options, 'A', '新解析', '新思路', '新私有资料', 901,
    ]);
    const kpInserts = conn.execute.mock.calls.filter((c) =>
      String(c[0]).startsWith("INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role) VALUES (?, ?, 'primary')"));
    expect(kpInserts.map((c) => c[1])).toEqual([[901, 5], [901, 3]]);
    expect(conn.execute.mock.calls.some((c) =>
      String(c[0]).includes('INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role, weight)'))).toBe(false);
    const tagInsert = conn.execute.mock.calls.find((c) =>
      String(c[0]).includes("VALUES (?, ?, ?, ?, ?, 1.00, '人工标注', 'manual')"));
    expect(tagInsert?.[1]).toEqual([901, 'geometry_synthesis', '几何综合', 'median_doubling', '倍长中线']);
    const lock = conn.execute.mock.calls.find((c) =>
      String(c[0]).includes("model_tag_source = 'manual'") && String(c[0]).includes('CURRENT_TIMESTAMP'));
    expect(lock?.[1]).toEqual([901]);
  });

  it.each(['examInFlight', 'practiceInFlight'] as const)('在途会话门禁（%s）→ 回滚、不克隆不切关联不写审计', async (flag) => {
    const conn = sharedConn({ [flag]: true });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    const res = await repo.updateQuestionInPaperWithAudit(UPDATE_INPUT);

    expect(res).toEqual({ ok: false, reason: 'in_flight_sessions' });
    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.startsWith('INSERT INTO questions'))).toBe(false);
    expect(sqls.some((s) => s.startsWith('UPDATE paper_questions'))).toBe(false);
    expect(audit.appendOnConnection).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
  });

  it('重算 hash 预查命中已有题 → content_hash 参数置 NULL', async () => {
    const conn = sharedConn({ hashTaken: true });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    const res = await repo.updateQuestionInPaperWithAudit(UPDATE_INPUT);
    expect(res).toEqual({ ok: true, questionId: 901, cloned: true });
    const insert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO questions'))!;
    expect((insert[1] as unknown[])[3]).toBeNull();
  });

  it('INSERT 撞唯一索引 ER_DUP_ENTRY → 以 content_hash=NULL 重试一次成功', async () => {
    const conn = sharedConn({ insertErrorOnce: true });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    const res = await repo.updateQuestionInPaperWithAudit(UPDATE_INPUT);
    expect(res).toEqual({ ok: true, questionId: 901, cloned: true });
    const inserts = conn.execute.mock.calls.filter((c) => String(c[0]).startsWith('INSERT INTO questions'));
    expect(inserts).toHaveLength(2);
    expect((inserts[0][1] as unknown[])[3]).not.toBeNull();
    expect((inserts[1][1] as unknown[])[3]).toBeNull();
  });

  it('INSERT insertId=0（原题被并发删除）→ question_not_found，不继续切关联', async () => {
    const conn = sharedConn({ insertIds: [0] });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    const res = await repo.updateQuestionInPaperWithAudit(UPDATE_INPUT);
    expect(res).toEqual({ ok: false, reason: 'question_not_found' });
    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.startsWith('UPDATE paper_questions'))).toBe(false);
    expect(audit.appendOnConnection).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
  });

  it('共享题选 update_original：原地更新原题、不查门禁/不克隆/不切关联，审计无 clonedFrom', async () => {
    const conn = sharedConn();
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    const res = await repo.updateQuestionInPaperWithAudit({
      ...UPDATE_INPUT,
      sharedEditMode: 'update_original',
      fields: { answer: 'A' },
      markVerified: true,
      audit: {
        actor: ACTOR, note: null,
        beforeJson: { answer: 'D' }, afterJson: { answer: 'A' },
      },
    });

    expect(res).toEqual({ ok: true, questionId: 9, cloned: false });
    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.includes('exam_sessions'))).toBe(false);
    expect(sqls.some((s) => s.startsWith('INSERT INTO questions'))).toBe(false);
    expect(sqls.some((s) => s.startsWith('UPDATE paper_questions'))).toBe(false);
    const upd = conn.execute.mock.calls.find((c) =>
      String(c[0]) === 'UPDATE questions SET answer = ?, answer_verified = 1 WHERE id = ?')!;
    expect(upd[1]).toEqual(['A', 9]);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      action: 'question.update', targetId: 9, paperId: 42,
      afterJson: { answer: 'A' },
    }));
    const auditEntry = audit.appendOnConnection.mock.calls[0][1] as Record<string, unknown>;
    expect(auditEntry.afterJson as Record<string, unknown>).not.toHaveProperty('clonedFromQuestionId');
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('独占分支原地更新：不查门禁、不重算 hash、不插副本，审计无 clonedFrom', async () => {
    const conn = sharedConn({ shared: false });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    const res = await repo.updateQuestionInPaperWithAudit({
      ...UPDATE_INPUT,
      fields: { explanation: '新解析' },
      audit: {
        actor: ACTOR, note: null,
        beforeJson: { explanation: '旧解析' }, afterJson: { explanation: '新解析' },
      },
    });
    expect(res).toEqual({ ok: true, questionId: 9, cloned: false });
    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.includes('exam_sessions'))).toBe(false);
    expect(sqls.some((s) => s.includes('content_hash'))).toBe(false);
    expect(sqls.some((s) => s.startsWith('INSERT INTO questions'))).toBe(false);
    const upd = conn.execute.mock.calls.find((c) => String(c[0]) === 'UPDATE questions SET explanation = ? WHERE id = ?')!;
    expect(upd[1]).toEqual(['新解析', 9]);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      targetId: 9, paperId: 42,
      afterJson: { explanation: '新解析' },
    }));
    const auditEntry = audit.appendOnConnection.mock.calls[0][1] as Record<string, unknown>;
    expect((auditEntry.afterJson as Record<string, unknown>)).not.toHaveProperty('clonedFromQuestionId');
  });

  it('独占分支改 answer：UPDATE 带 answer_verified=1 字面量、参数不含多塞的 1', async () => {
    const conn = sharedConn({ shared: false });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    await repo.updateQuestionInPaperWithAudit({
      ...UPDATE_INPUT,
      fields: { answer: 'A' },
      markVerified: true,
      audit: { actor: ACTOR, note: null, beforeJson: { answer: 'D' }, afterJson: { answer: 'A' } },
    });
    const upd = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('UPDATE questions SET answer = ?'))!;
    expect(upd[0]).toBe('UPDATE questions SET answer = ?, answer_verified = 1 WHERE id = ?');
    expect(upd[1]).toEqual(['A', 9]);
  });

  it('fork 共享题：用旧行当前值重算 hash + 克隆 + 复制关联 + 切关联，审计 before={} / note=null', async () => {
    const conn = sharedConn();
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);

    const res = await repo.forkQuestionInPaper(42, 9, ACTOR);

    expect(res).toEqual({ ok: true, questionId: 901, cloned: true });
    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.includes('exam_sessions'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('UPDATE questions SET'))).toBe(false);
    const insert = conn.execute.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO questions'))!;
    expect(insert[1]).toEqual([
      'junior', '本卷', 2026,
      computeQuestionContentHash(LINK.content, LINK.options, LINK.material_text, LINK.material_url),
      9,
    ]);
    expect(sqls.some((s) => s.startsWith('INSERT INTO question_knowledge_points'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('INSERT INTO question_model_tags'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('INSERT INTO question_section_override'))).toBe(true);
    expect(sqls.some((s) => s.startsWith('INSERT IGNORE INTO student_hidden_questions'))).toBe(true);
    const switchCall = conn.execute.mock.calls
      .find((c) => String(c[0]) === 'UPDATE paper_questions SET question_id = ? WHERE paper_id = ? AND question_id = ?')!;
    expect(switchCall[1]).toEqual([901, 42, 9]);
    expect(audit.appendOnConnection).toHaveBeenCalledWith(conn, expect.objectContaining({
      action: 'question.update', targetType: 'question', targetId: 901, paperId: 42,
      beforeJson: {}, afterJson: { clonedFromQuestionId: 9 }, note: null,
    }));
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('fork 非共享题：不查门禁、不写任何数据，返回 cloned=false', async () => {
    const conn = sharedConn({ shared: false });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    const res = await repo.forkQuestionInPaper(42, 9, ACTOR);
    expect(res).toEqual({ ok: true, questionId: 9, cloned: false });
    const sqls = conn.execute.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.includes('exam_sessions'))).toBe(false);
    expect(sqls.some((s) => /^(INSERT|UPDATE|DELETE)/.test(s.trim()))).toBe(false);
    expect(audit.appendOnConnection).not.toHaveBeenCalled();
  });

  it('fork 试卷不存在 / 题目不在本卷 → 对应原因；异常回滚且原错误抛出', async () => {
    let stage = 'paper';
    const conn = routedConn((sql) => {
      if (sql.includes('FROM exam_papers') && sql.includes('FOR UPDATE')) {
        return stage === 'paper' ? [[], []] : [[PAPER], []];
      }
      if (sql.includes('FROM paper_questions pq JOIN questions')) {
        return stage === 'link' ? [[], []] : [[LINK], []];
      }
      return [[], []];
    });
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) });
    expect(await repo.forkQuestionInPaper(42, 9, ACTOR)).toEqual({ ok: false, reason: 'paper_not_found' });
    stage = 'link';
    expect(await repo.forkQuestionInPaper(42, 9, ACTOR)).toEqual({ ok: false, reason: 'link_not_found' });

    const failing = mkConn({ execute: vi.fn().mockRejectedValue(new Error('db down')) });
    const repo2 = mkRepo({ getConnection: vi.fn().mockResolvedValue(failing) });
    await expect(repo2.forkQuestionInPaper(42, 9, ACTOR)).rejects.toThrow('db down');
    expect(failing.rollback).toHaveBeenCalledTimes(1);
    expect(failing.release).toHaveBeenCalledTimes(1);
  });

  it('fork 在途会话 → in_flight_sessions；审计失败 → 整笔回滚', async () => {
    const conn = sharedConn({ examInFlight: true });
    const audit = mockAudit();
    const repo = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn) }, audit);
    expect(await repo.forkQuestionInPaper(42, 9, ACTOR)).toEqual({
      ok: false, reason: 'in_flight_sessions',
    });
    expect(conn.rollback).toHaveBeenCalledTimes(1);

    const conn2 = sharedConn();
    const audit2 = mockAudit({ fail: true });
    const repo2 = mkRepo({ getConnection: vi.fn().mockResolvedValue(conn2) }, audit2);
    await expect(repo2.forkQuestionInPaper(42, 9, ACTOR)).rejects.toThrow('audit insert failed');
    expect(conn2.rollback).toHaveBeenCalledTimes(1);
    expect(conn2.commit).not.toHaveBeenCalled();
    expect(conn2.release).toHaveBeenCalledTimes(1);
  });
});
