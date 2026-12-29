import { Inject, Injectable } from '@nestjs/common';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { PaperPracticeModule } from '../../common/subject-config.js';
import type { PaperPracticeQuestionRow } from '../../modules/training/paper-practice.logic.js';

export interface PaperPracticePaperRow {
  id: number;
  subject_id: number;
  title: string;
}

export interface PaperPracticeSessionRow {
  id: number;
  session_uid: string;
  student_id: number;
  subject_id: number;
  module: PaperPracticeModule;
  title: string | null;
  question_count: number;
  paper_id: number;
  paper_batch_size: number | null;
  paper_group_question_ids?: string | null;
  paper_group_deadline_at?: Date | null;
  paper_group_timed_out_at?: Date | null;
  started_at: Date;
  completed_at: Date | null;
}

export interface PaperPracticeAnswerRow {
  question_id: number;
  is_correct: number | null;
  judged_at: Date | null;
  method: string | null;
  self_assess_state: string | null;
  answer_text?: string | null;
  analysis?: string | null;
}

@Injectable()
export class PaperPracticeRepository {
  constructor(@Inject('DATABASE_POOL') private readonly pool: Pool) {}

  async findPaper(paperId: number): Promise<PaperPracticePaperRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, subject_id, title FROM exam_papers WHERE id = ?`,
      [paperId],
    );
    return (rows[0] as PaperPracticePaperRow | undefined) ?? null;
  }

  async listPapers(subjectId: number): Promise<PaperPracticePaperRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, subject_id, title
         FROM exam_papers
        WHERE subject_id = ?
        ORDER BY year DESC, id DESC`,
      [subjectId],
    );
    return rows as unknown as PaperPracticePaperRow[];
  }

  async findPaperQuestions(paperId: number): Promise<PaperPracticeQuestionRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT q.id AS questionId, pq.question_no AS questionNo, q.content AS text, q.type,
              q.options, q.material_text AS materialText, q.material_url AS materialUrl,
              q.sub_no AS subNo, q.subject_id AS subjectId, q.source AS source,
              (q.answer IS NOT NULL AND TRIM(q.answer) <> '') AS hasAnswer
         FROM paper_questions pq
         JOIN questions q ON q.id = pq.question_id
        WHERE pq.paper_id = ? AND q.is_active = 1 AND pq.in_exam = 1
        ORDER BY pq.question_no, q.sub_no`,
      [paperId],
    );
    return rows as unknown as PaperPracticeQuestionRow[];
  }

  async findLatestSession(studentId: number, paperId: number): Promise<PaperPracticeSessionRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT *
         FROM special_practice_sessions
        WHERE student_id = ?
          AND paper_id = ?
          AND module IN ('math_paper_practice', 'chinese_paper_practice', 'physics_paper_practice', 'politics_paper_practice')
        ORDER BY (completed_at IS NULL) DESC, started_at DESC, id DESC
        LIMIT 1`,
      [studentId, paperId],
    );
    return (rows[0] as PaperPracticeSessionRow | undefined) ?? null;
  }

  async listPaperPracticeSessions(studentId: number, subjectId: number): Promise<PaperPracticeSessionRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT *
         FROM special_practice_sessions
        WHERE student_id = ?
          AND subject_id = ?
          AND paper_id IS NOT NULL
          AND module IN ('math_paper_practice', 'chinese_paper_practice', 'physics_paper_practice', 'politics_paper_practice')
        ORDER BY started_at DESC, id DESC`,
      [studentId, subjectId],
    );
    return rows as unknown as PaperPracticeSessionRow[];
  }

  async findSessionByIdOwned(sessionId: number, studentId: number): Promise<PaperPracticeSessionRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT *
         FROM special_practice_sessions
        WHERE id = ?
          AND student_id = ?
          AND paper_id IS NOT NULL
          AND module IN ('math_paper_practice', 'chinese_paper_practice', 'physics_paper_practice', 'politics_paper_practice')`,
      [sessionId, studentId],
    );
    return (rows[0] as PaperPracticeSessionRow | undefined) ?? null;
  }

  async findSessionByUidOwned(sessionUid: string, studentId: number): Promise<PaperPracticeSessionRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT *
         FROM special_practice_sessions
        WHERE session_uid = ?
          AND student_id = ?
          AND paper_id IS NOT NULL
          AND module IN ('math_paper_practice', 'chinese_paper_practice', 'physics_paper_practice', 'politics_paper_practice')`,
      [sessionUid, studentId],
    );
    return (rows[0] as PaperPracticeSessionRow | undefined) ?? null;
  }

  async countSessions(studentId: number, paperId: number): Promise<number> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS count
         FROM special_practice_sessions
        WHERE student_id = ?
          AND paper_id = ?
          AND module IN ('math_paper_practice', 'chinese_paper_practice', 'physics_paper_practice', 'politics_paper_practice')`,
      [studentId, paperId],
    );
    return Number((rows[0] as { count?: number | string } | undefined)?.count ?? 0);
  }

  async findAnswers(sessionId: number): Promise<PaperPracticeAnswerRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT question_id, is_correct, judged_at, method, self_assess_state, answer_text, analysis
         FROM special_answer_records
        WHERE session_id = ? AND question_id IS NOT NULL`,
      [sessionId],
    );
    return rows as unknown as PaperPracticeAnswerRow[];
  }

  /** 题目参考答案（仅用于已作答/组结果页展示；会话下发题面时仍不下发）。 */
  async findQuestionAnswersByIds(questionIds: number[]): Promise<Map<number, string | null>> {
    const result = new Map<number, string | null>();
    if (questionIds.length === 0) return result;
    const placeholders = questionIds.map(() => '?').join(',');
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, answer FROM questions WHERE id IN (${placeholders})`,
      questionIds,
    );
    for (const row of rows as Array<{ id: number | string; answer: string | null }>) {
      result.set(Number(row.id), row.answer ?? null);
    }
    return result;
  }

  /** 开始当前组：写入组题目 ID 与截止时间，清空超时标记。 */
  async startGroup(
    sessionId: number,
    studentId: number,
    questionIds: number[],
    deadlineAt: Date,
  ): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE special_practice_sessions
          SET paper_group_question_ids = ?,
              paper_group_deadline_at = ?,
              paper_group_timed_out_at = NULL
        WHERE id = ? AND student_id = ? AND completed_at IS NULL`,
      [questionIds.join(','), deadlineAt, sessionId, studentId],
    );
    return result.affectedRows;
  }

  /** 标记当前组超时自动交组。 */
  async markGroupTimedOut(sessionId: number, studentId: number): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE special_practice_sessions
          SET paper_group_timed_out_at = NOW(3)
        WHERE id = ? AND student_id = ? AND paper_group_question_ids IS NOT NULL`,
      [sessionId, studentId],
    );
    return result.affectedRows;
  }

  /** 清空当前组状态（结果页确认后进入下一组 / 前端上报本组记录时）。 */
  async clearGroup(sessionId: number, studentId: number): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE special_practice_sessions
          SET paper_group_question_ids = NULL,
              paper_group_deadline_at = NULL,
              paper_group_timed_out_at = NULL
        WHERE id = ? AND student_id = ?`,
      [sessionId, studentId],
    );
    return result.affectedRows;
  }

  /**
   * 超时自动交组时给未作答题落终态行；已有已判定行不动（method 非 NULL 时保留原值）。
   * 只更新仍是空行/未写的行，避免覆盖已答结果。
   */
  async upsertTimeoutUnanswered(
    input: {
      sessionId: number;
      questionId: number;
      questionOrder: number;
      method: 'not_answered' | 'unanswered';
      isCorrect: 0 | null;
    },
  ): Promise<void> {
    await this.pool.execute(
      `INSERT INTO special_answer_records
       (session_id, question_id, question_order, answer_text, is_correct, score, method, judged_at)
       VALUES (?, ?, ?, NULL, ?, NULL, ?, NOW(3))
       ON DUPLICATE KEY UPDATE
         is_correct = IF(method IS NULL, VALUES(is_correct), is_correct),
         judged_at = IF(method IS NULL, VALUES(judged_at), judged_at),
         method = IF(method IS NULL, VALUES(method), method)`,
      [
        input.sessionId, input.questionId, input.questionOrder,
        input.isCorrect, input.method,
      ],
    );
  }

  /** 超时自动交组时，把仍在待确认的 self_assess 行按「不表态默认错」收口为 confirmed_incorrect。 */
  async confirmPendingSelfAssessOnTimeout(sessionId: number, questionId: number): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE special_answer_records
          SET self_assess_state = 'confirmed_incorrect',
              is_correct = 0,
              judged_at = COALESCE(judged_at, NOW(3))
        WHERE session_id = ? AND question_id = ?
          AND method = 'self_assess'
          AND (self_assess_state IS NULL OR self_assess_state = 'default_incorrect')`,
      [sessionId, questionId],
    );
    return result.affectedRows;
  }

  /**
   * 关闭分组结果页保存本组记录时，把组内仍未确认的 self_assess 行按「不表态默认错」收口：
   * 未自评按错题处理，不强制学生自评。
   */
  async confirmPendingSelfAssessForQuestions(sessionId: number, questionIds: number[]): Promise<number> {
    if (questionIds.length === 0) return 0;
    const placeholders = questionIds.map(() => '?').join(',');
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE special_answer_records
          SET self_assess_state = 'confirmed_incorrect',
              is_correct = 0,
              judged_at = COALESCE(judged_at, NOW(3))
        WHERE session_id = ? AND question_id IN (${placeholders})
          AND method = 'self_assess'
          AND (self_assess_state IS NULL OR self_assess_state = 'default_incorrect')`,
      [sessionId, ...questionIds],
    );
    return result.affectedRows;
  }

  async updateBatchSize(sessionId: number, studentId: number, batchSize: 1 | 2 | 3): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE special_practice_sessions
          SET paper_batch_size = ?
        WHERE id = ? AND student_id = ?`,
      [batchSize, sessionId, studentId],
    );
    return result.affectedRows;
  }

  async markCompleted(sessionId: number, studentId: number): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE special_practice_sessions
          SET completed_at = NOW(3)
        WHERE id = ? AND student_id = ? AND completed_at IS NULL`,
      [sessionId, studentId],
    );
    return result.affectedRows;
  }

  async questionBelongsToPaper(paperId: number, questionId: number): Promise<boolean> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 AS ok
         FROM paper_questions
        WHERE paper_id = ? AND question_id = ? AND in_exam = 1
        LIMIT 1`,
      [paperId, questionId],
    );
    return rows.length > 0;
  }
}
