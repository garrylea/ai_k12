import { Injectable, Inject } from '@nestjs/common';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

/** exam_sessions 行（会话全字段）。 */
export interface ExamSessionRow {
  id: number;
  student_id: number;
  paper_id: number;
  subject_id: number;
  /** 本次考试云端判题同意：'allowed' | 'denied' | null（未选择）。 */
  judge_consent: string | null;
  status: string; // 'in_progress' | 'submitted'
  duration_minutes: number;
  started_at: Date;
  deadline_at: Date;
  submitted_at: Date | null;
  created_at: Date;
  updated_at: Date;
  /** full=整卷；selected:<题号> = 选题测试。 */
  scope_key: string;
  /** 选题测试展开后的题目 id 数组（JSON）；NULL=整卷。 */
  question_ids: unknown;
}

/** exam_answers 行（逐题作答；is_correct NULL = 在途/未判）。 */
export interface ExamAnswerRow {
  id: number;
  session_id: number;
  question_id: number;
  question_order: number;
  answer_text: string | null;
  is_correct: number | null;
  score: string | number | null;   // DECIMAL 由 mysql2 返回字符串
  method: string | null; // 'exact' | 'ai' | 'self_assess' | 'unanswered' | 'failed'
  analysis: string | null;
  error_type: string | null;
  judged_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ExamAnswerBreakdown {
  total: number;
  correct: number;
  unscored: number;
  objectiveCount: number;
  objectiveCorrectCount: number;
  selfAssessCount: number;
  selfAssessedCount: number;
  selfAssessCorrectCount: number;
}

/** upsertAnswer 入参（isCorrect/method 等判题字段可缺省——在途作答只落 answerText；
 *  isCorrect 传 null = 主观题 self_assess 模式落「不判对错」终态行）。 */
export interface UpsertAnswerRow {
  sessionId: number;
  questionId: number;
  questionOrder: number;
  answerText: string | null;
  isCorrect?: number | null;
  /** 客观题得分比例 0/0.5/1；主观题/在途不传（NULL）。 */
  score?: number | null;
  method?: string;
  analysis?: string | null;
  errorType?: string | null;
  judgedAt?: Date;
}

/** 结果页行：exam_answers JOIN questions（带 explanation + answer 参考答案）。 */
export interface ExamResultRow {
  question_id: number;
  question_order: number;
  answer_text: string | null;
  is_correct: number | null;
  score: string | number | null;   // DECIMAL 由 mysql2 返回字符串
  analysis: string | null;
  method: string | null;
  judged_at: Date | null;
  text: string;
  type: string;
  options: string | null;
  explanation: string | null;
  question_approach: string | null;
  answer: string | null; // 参考答案（主观题 self_assess 模式结果页自评展示）
  material_text: string | null; // 同节共享材料（语文阅读/文段题）
  material_url: string | null; // 整段材料在素材库中的路径
  sub_no: number;              // 小问序号（0=非小问）
  subject_id: number;          // 学科 id：materialPosition 由它推导（见 common/subject-config.ts）
  is_active: number; // 题目在架标记（详情判断 canRedo / canSimilar）
  question_source: string | null; // 题目来源（questions.source），详情页溯源用
}

/**
 * 考试会话 repo（exams 模块 Task 2）。
 *
 * 会话生命周期：create（in_progress）-> upsertAnswer 逐题落答 ->
 * markSubmitted（手动交卷 / 超时自动收卷）。answer 落库走
 * uniq_ea_session_q 上的 ON DUPLICATE KEY UPDATE 幂等 upsert。
 */
@Injectable()
export class ExamSessionsRepository {
  constructor(@Inject('DATABASE_POOL') private readonly pool: Pool) {}

  /** 新建会话（status 走 DB 默认 'in_progress'），返回 insertId。 */
  async create(row: {
    studentId: number;
    paperId: number;
    subjectId: number;
    durationMinutes: number;
    deadlineAt: Date;
    /** 会话级云端判题同意；NULL = 未选择（本地离线时按自评）。 */
    judgeConsent?: 'allowed' | 'denied' | null;
    scopeKey?: string;
    questionIds?: number[] | null;
  }): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `INSERT INTO exam_sessions
         (student_id, paper_id, subject_id, judge_consent, duration_minutes, deadline_at, scope_key, question_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.studentId, row.paperId, row.subjectId, row.judgeConsent ?? null,
        row.durationMinutes, row.deadlineAt,
        row.scopeKey ?? 'full',
        row.questionIds == null ? null : JSON.stringify(row.questionIds),
      ],
    );
    return result.insertId;
  }

  /**
   * 续考时更新本次云端判题选择（幂等）。
   * 开考与续考都会写 judge_consent：前端每次进入考试都带当前选择，
   * 已有 in_progress 会话必须同步，否则会沿用上一次的选择。
   */
  async updateJudgeConsent(sessionId: number, consent: 'allowed' | 'denied'): Promise<void> {
    await this.pool.execute(
      `UPDATE exam_sessions SET judge_consent = ? WHERE id = ?`,
      [consent, sessionId],
    );
  }

  async findById(id: number): Promise<ExamSessionRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions WHERE id = ?`,
      [id],
    );
    return (rows[0] as ExamSessionRow) ?? null;
  }

  /** 同卷同范围续考查找：该学生该卷该 scope 最新 in_progress 会话。 */
  async findInProgressByStudentPaper(
    studentId: number,
    paperId: number,
    scopeKey = 'full',
  ): Promise<ExamSessionRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress' AND scope_key = ?
       ORDER BY id DESC LIMIT 1`,
      [studentId, paperId, scopeKey],
    );
    return (rows[0] as ExamSessionRow) ?? null;
  }

  /** 该生该卷全部进行中选题会话（含已过期未收卷，供提前交卷/懒收卷逐条处理）。 */
  async listInProgressSelected(studentId: number, paperId: number): Promise<ExamSessionRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress'
         AND scope_key LIKE 'selected:%'
       ORDER BY started_at DESC, id DESC`,
      [studentId, paperId],
    );
    return rows as ExamSessionRow[];
  }

  async countActiveSelectedSessions(studentId: number, paperId: number): Promise<number> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress'
         AND scope_key LIKE 'selected:%' AND deadline_at > NOW(3)`,
      [studentId, paperId],
    );
    return Number((rows[0] as { cnt?: number | string } | undefined)?.cnt ?? 0);
  }

  async listInProgressByStudentPaper(studentId: number, paperId: number): Promise<ExamSessionRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress' AND deadline_at > NOW(3)
       ORDER BY (scope_key = 'full') DESC, started_at DESC, id DESC`,
      [studentId, paperId],
    );
    return rows as ExamSessionRow[];
  }

  /**
   * 定时收卷扫描：已超时且超过 5 分钟宽限期的 in_progress 会话。
   * 宽限期让「学生本人在截止点仍提交/自动收卷」先走完，避免与后台扫描抢同一会话。
   */
  async findExpiredInProgress(limit = 100): Promise<ExamSessionRow[]> {
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions
        WHERE status = 'in_progress'
          AND deadline_at <= DATE_SUB(NOW(3), INTERVAL 5 MINUTE)
        ORDER BY id
        LIMIT ${safeLimit}`,
    );
    return rows as ExamSessionRow[];
  }

  /** 仅将仍处于 in_progress 的会话置为 submitted，返回 affectedRows 供并发收卷判重。 */
  async markSubmitted(id: number): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE exam_sessions SET status = 'submitted', submitted_at = NOW(3)
        WHERE id = ? AND status = 'in_progress'`,
      [id],
    );
    return result.affectedRows;
  }

  /** 逐题作答幂等 upsert（同 session 同题覆盖作答/判题字段）。 */
  async upsertAnswer(row: UpsertAnswerRow): Promise<void> {
    await this.pool.execute(
      `INSERT INTO exam_answers
         (session_id, question_id, question_order, answer_text, is_correct, score, method, analysis, error_type, judged_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         question_order = VALUES(question_order),
         answer_text = VALUES(answer_text),
         is_correct = VALUES(is_correct),
         score = VALUES(score),
         method = VALUES(method),
         analysis = VALUES(analysis),
         error_type = VALUES(error_type),
         judged_at = VALUES(judged_at)`,
      [
        row.sessionId, row.questionId, row.questionOrder, row.answerText,
        row.isCorrect ?? null, row.score ?? null, row.method ?? null, row.analysis ?? null,
        row.errorType ?? null, row.judgedAt ?? null,
      ],
    );
  }

  async findAnswersBySession(sessionId: number): Promise<ExamAnswerRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_answers WHERE session_id = ? ORDER BY question_order`,
      [sessionId],
    );
    return rows as ExamAnswerRow[];
  }

  /** 练习记录列表行推荐精选题单用：只取该会话的题目 id。 */
  async findQuestionIdsBySession(sessionId: number): Promise<number[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT question_id FROM exam_answers
        WHERE session_id = ? AND question_id IS NOT NULL
        ORDER BY question_order, question_id`,
      [sessionId],
    );
    return (rows as Array<{ question_id: number | string }>)
      .map((r) => Number(r.question_id))
      .filter((id) => Number.isInteger(id) && id > 0);
  }

  /** 结果页查询：exam_answers JOIN questions 带 explanation（交卷后每题必有 answer 行）。 */
  async findAnswersWithQuestions(sessionId: number): Promise<ExamResultRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT ea.question_id, ea.question_order, ea.answer_text, ea.is_correct, ea.analysis,
              ea.method, ea.judged_at,
              q.content AS text, q.type, q.options, q.explanation,
              q.approach AS question_approach, q.answer AS answer,
              q.material_text, q.material_url, q.sub_no, q.subject_id,
              q.is_active, q.source AS question_source
       FROM exam_answers ea JOIN questions q ON q.id = ea.question_id
       WHERE ea.session_id = ?
       ORDER BY ea.question_order, q.sub_no, ea.question_id`,
      [sessionId],
    );
    return rows as unknown as ExamResultRow[];
  }

  /**
   * 练习记录列表（Task 4，2026-11-01）：已交卷的考试会话，按开始时间倒序分页。
   * `LIMIT ?` 必须走 `pool.query`（不是 execute）——mysql2 对 prepared LIMIT 会报 ER_WRONG_ARGUMENTS，
   * 有全仓护栏测试 `limit-placeholder.guard.test.ts`。
   */
  async listSubmittedByStudent(opts: {
    studentId: number; subjectId?: number; limit: number; offset: number;
  }): Promise<Array<ExamSessionRow & { title: string }>> {
    const where = opts.subjectId
      ? `WHERE es.student_id = ? AND es.subject_id = ? AND es.status = 'submitted'`
      : `WHERE es.student_id = ? AND es.status = 'submitted'`;
    const params = opts.subjectId
      ? [opts.studentId, opts.subjectId, opts.limit, opts.offset]
      : [opts.studentId, opts.limit, opts.offset];
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT es.*, ep.title FROM exam_sessions es
       JOIN exam_papers ep ON es.paper_id = ep.id
       ${where} ORDER BY es.started_at DESC LIMIT ? OFFSET ?`,
      params,
    );
    return rows as unknown as Array<ExamSessionRow & { title: string }>;
  }

  /** 已交卷会话总数（分页用）。 */
  async countSubmittedByStudent(studentId: number, subjectId?: number): Promise<number> {
    const where = subjectId
      ? `WHERE student_id = ? AND subject_id = ? AND status = 'submitted'`
      : `WHERE student_id = ? AND status = 'submitted'`;
    const params = subjectId ? [studentId, subjectId] : [studentId];
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM exam_sessions ${where}`, params,
    );
    return Number((rows[0] as { cnt: number | string }).cnt ?? 0);
  }

  /**
   * 某会话的计分题数 / 正确数 / 无参考答案题数（列表「对 x/y」用）。
   *
   * `total` **排除** `method='no_standard_answer'`（无参考答案不判不计），单独用
   * `unscored` 返回，避免 974 卷 35 道无答案题被显示成「对 0/35」。
   * `COALESCE(method,'')` 兜住历史 NULL 行（旧行 method 可能为空）。
   */
  async countAnswersBySession(
    sessionId: number,
  ): Promise<{ total: number; correct: number; unscored: number }> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COALESCE(SUM(COALESCE(method,'') <> 'no_standard_answer'),0) AS total,
              COALESCE(SUM(is_correct = 1),0) AS correct,
              COALESCE(SUM(method = 'no_standard_answer'),0) AS unscored
       FROM exam_answers WHERE session_id = ?`, [sessionId],
    );
    const r = rows[0] as { total: number | string; correct: number | string; unscored: number | string };
    return {
      total: Number(r.total ?? 0),
      correct: Number(r.correct ?? 0),
      unscored: Number(r.unscored ?? 0),
    };
  }

  /**
   * 练习记录列表拆分口径：客观题与主观自评分开计数。
   *
   * 考试提交时主观题 `exam_answers.is_correct` 按设计保留 NULL，最近一次自评在
   * `question_self_assessments`；这里必须按学生取每题最大 id，否则仍会把已自评题
   * 当成待自评/未判定。
   */
  async countAnswerBreakdownBySession(
    sessionId: number,
    studentId: number,
  ): Promise<ExamAnswerBreakdown> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COALESCE(SUM(COALESCE(ea.method,'') <> 'no_standard_answer'),0) AS total,
              COALESCE(SUM(ea.is_correct = 1),0) AS correct,
              COALESCE(SUM(ea.method = 'no_standard_answer'),0) AS unscored,
              COALESCE(SUM(
                COALESCE(ea.method,'') <> 'no_standard_answer'
                AND COALESCE(ea.method,'') <> 'self_assess'
              ),0) AS objectiveCount,
              COALESCE(SUM(
                COALESCE(ea.method,'') <> 'no_standard_answer'
                AND COALESCE(ea.method,'') <> 'self_assess'
                AND ea.is_correct = 1
              ),0) AS objectiveCorrectCount,
              COALESCE(SUM(ea.method = 'self_assess'),0) AS selfAssessCount,
              COALESCE(SUM(
                ea.method = 'self_assess'
                AND (ea.is_correct IS NOT NULL OR sa.assessment IS NOT NULL)
              ),0) AS selfAssessedCount,
              COALESCE(SUM(
                ea.method = 'self_assess'
                AND (ea.is_correct = 1 OR sa.assessment = 'correct')
              ),0) AS selfAssessCorrectCount
       FROM exam_answers ea
       LEFT JOIN question_self_assessments sa ON sa.id = (
         SELECT MAX(sa2.id) FROM question_self_assessments sa2
         WHERE sa2.student_id = ? AND sa2.question_id = ea.question_id
       )
       WHERE ea.session_id = ?`,
      [studentId, sessionId],
    );
    const r = rows[0] as Record<string, number | string | null>;
    const n = (key: string) => Number(r[key] ?? 0);
    return {
      total: n('total'),
      correct: n('correct'),
      unscored: n('unscored'),
      objectiveCount: n('objectiveCount'),
      objectiveCorrectCount: n('objectiveCorrectCount'),
      selfAssessCount: n('selfAssessCount'),
      selfAssessedCount: n('selfAssessedCount'),
      selfAssessCorrectCount: n('selfAssessCorrectCount'),
    };
  }

  /** 单个会话归属校验 + 带卷名（防 IDOR）。 */
  async findByIdOwned(
    sessionId: number, studentId: number,
  ): Promise<(ExamSessionRow & { title: string }) | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT es.*, ep.title FROM exam_sessions es
       JOIN exam_papers ep ON es.paper_id = ep.id
       WHERE es.id = ? AND es.student_id = ?`, [sessionId, studentId],
    );
    return (rows[0] as unknown as ExamSessionRow & { title: string }) ?? null;
  }
}
