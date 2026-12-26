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
  started_at: Date;
  completed_at: Date | null;
}

export interface PaperPracticeAnswerRow {
  question_id: number;
  is_correct: number | null;
  judged_at: Date | null;
  method: string | null;
  self_assess_state: string | null;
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
      `SELECT question_id, is_correct, judged_at, method, self_assess_state
         FROM special_answer_records
        WHERE session_id = ? AND question_id IS NOT NULL`,
      [sessionId],
    );
    return rows as unknown as PaperPracticeAnswerRow[];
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
