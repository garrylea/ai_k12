import { Inject, Injectable } from '@nestjs/common';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

export interface CreatePaperPracticeBatchRecordInput {
  sessionId: number;
  studentId: number;
  subjectId: number;
  paperId: number;
  batchKey: string;
  title: string;
  questionIds: number[];
  totalCount: number;
  correctCount: number;
  unscoredCount: number;
}

export interface PaperPracticeBatchRecordRow {
  id: number;
  session_id: number;
  student_id: number;
  subject_id: number;
  paper_id: number;
  batch_key: string;
  title: string;
  question_ids: number[] | string;
  total_count: number;
  correct_count: number;
  unscored_count: number;
  completed_at: Date;
  created_at: Date;
  updated_at: Date;
}

@Injectable()
export class PaperPracticeBatchRecordsRepository {
  constructor(@Inject('DATABASE_POOL') private readonly pool: Pool) {}

  async createOrGet(
    input: CreatePaperPracticeBatchRecordInput,
  ): Promise<{ id: number; created: boolean }> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `INSERT IGNORE INTO paper_practice_batch_records
       (session_id, student_id, subject_id, paper_id, batch_key, title,
        question_ids, total_count, correct_count, unscored_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.sessionId,
        input.studentId,
        input.subjectId,
        input.paperId,
        input.batchKey,
        input.title,
        JSON.stringify(input.questionIds),
        input.totalCount,
        input.correctCount,
        input.unscoredCount,
      ],
    );
    if (result.insertId > 0) return { id: result.insertId, created: true };

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id FROM paper_practice_batch_records
        WHERE session_id = ? AND batch_key = ?`,
      [input.sessionId, input.batchKey],
    );
    return {
      id: Number((rows[0] as { id: number }).id),
      created: false,
    };
  }

  async listByStudent(
    studentId: number,
    opts: { subjectId?: number; limit?: number; offset?: number },
  ): Promise<PaperPracticeBatchRecordRow[]> {
    const limit = opts.limit ?? 20;
    const offset = opts.offset ?? 0;
    const where = opts.subjectId
      ? 'WHERE student_id = ? AND subject_id = ?'
      : 'WHERE student_id = ?';
    const params = opts.subjectId
      ? [studentId, opts.subjectId, limit, offset]
      : [studentId, limit, offset];
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT *
         FROM paper_practice_batch_records
        ${where}
        ORDER BY completed_at DESC, id DESC
        LIMIT ? OFFSET ?`,
      params,
    );
    return rows as unknown as PaperPracticeBatchRecordRow[];
  }

  async countByStudent(studentId: number, subjectId?: number): Promise<number> {
    const where = subjectId
      ? 'WHERE student_id = ? AND subject_id = ?'
      : 'WHERE student_id = ?';
    const params = subjectId ? [studentId, subjectId] : [studentId];
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM paper_practice_batch_records ${where}`,
      params,
    );
    return Number((rows[0] as { cnt: number | string }).cnt ?? 0);
  }

  async listBySession(sessionId: number): Promise<PaperPracticeBatchRecordRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT *
         FROM paper_practice_batch_records
        WHERE session_id = ?
        ORDER BY id ASC`,
      [sessionId],
    );
    return rows as unknown as PaperPracticeBatchRecordRow[];
  }

  async findByIdOwned(
    recordId: number,
    studentId: number,
  ): Promise<PaperPracticeBatchRecordRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM paper_practice_batch_records
        WHERE id = ? AND student_id = ?`,
      [recordId, studentId],
    );
    return (rows[0] as PaperPracticeBatchRecordRow | undefined) ?? null;
  }
}
