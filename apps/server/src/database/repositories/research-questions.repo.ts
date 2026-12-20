import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { ContentAuditRepository, type AuditActor, type AuditEntry } from './content-audit.repo.js';
import { BLOCKING_TABLES } from './research-papers.repo.js';

/** 题目更正所需的最小行：题型 + 五字段 + 私有资料 + 核验标记 + 去重哈希（只比对，不更新）。 */
export interface QuestionRow extends RowDataPacket {
  id: number;
  subject_id: number;
  type: string;
  answer: string;
  answer_verified: number;
  content_hash: string | null;
  content: string;
  options: string | null;
  explanation: string | null;
  approach: string | null;
  /** 私有资料（只属本题的补充语段）；共享资料在 material_url 指向的外置文档里 */
  material_text: string | null;
}

export interface QuestionTagChanges {
  /** 传了就整体替换该题全部知识点关联（role='primary'）。 */
  knowledgePointIds?: number[];
  /** 传了就整体替换该题全部模型标签（写 source='manual'、confidence=1.00）。 */
  modelTags?: Array<{
    category: string;
    categoryName: string;
    model: string;
    modelName: string;
  }>;
}

/** 只用到 execute 的最小执行器接口（Pool 与 PoolConnection 都满足）。 */
type Queryable = { execute(sql: string, values?: unknown): Promise<unknown> };

export interface PaperQuestionContext {
  id: number;
  subjectId: number;
  title: string;
  year: number | null;
  gradeBand: string | null;
}

export interface CreateQuestionTxInput {
  paperId: number;
  questionNo: number;
  type: string;
  content: string;
  options: string | null;
  answer: string;
  explanation: string | null;
  approach: string | null;
  materialText: string | null;
  knowledgePointIds: number[];
  modelTags?: Array<{
    category: string;
    categoryName: string;
    model: string;
    modelName: string;
  }>;
  note: string | null;
  actor: AuditActor;
}

export interface ReferenceQuestionsTxResult {
  added: Array<{ questionId: number; questionNo: number }>;
  skipped: Array<{ questionId: number; reason: string }>;
}

export type RemoveQuestionTxOutcome =
  | { ok: false; reason: 'paper_not_found' | 'link_not_found' }
  | {
    ok: true;
    deletedQuestion: boolean;
    retainedReason: 'shared' | 'referenced' | null;
    deletedImageUrls: string[];
  };

/** 与管线 `_in_exam_for` 同口径：语文作文不进考试，其余进考试。 */
function inExamFor(subjectId: number, content: string): number {
  return subjectId === 2 && content.includes('写一篇文章') ? 0 : 1;
}

const RESEARCH_IMAGE_URL_RE = /\/uploads\/research\/[0-9a-f-]+(?:\.[a-zA-Z0-9]+)?/g;

function collectResearchImageUrls(fields: Array<unknown>): string[] {
  return [...new Set(fields.flatMap((v) =>
    typeof v === 'string' ? (v.match(RESEARCH_IMAGE_URL_RE) ?? []) : []))];
}

function parseOptionsSnapshot(raw: unknown): unknown {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 教研题目更正仓储。
 *
 * `updateWithAudit` 沿用 Task 4 删卷的同口径（spec §9.2）：题目 UPDATE 与
 * `question.update` 审计必须在同一事务的同一连接上；审计插不进去就整笔回滚，
 * 题目不改。keys 由 service 侧 zod 白名单收敛，无 SQL 注入风险。
 */
@Injectable()
export class ResearchQuestionsRepository {
  private readonly logger = new Logger(ResearchQuestionsRepository.name);

  constructor(
    @Inject('DATABASE_POOL') private readonly pool: Pool,
    private readonly audit: ContentAuditRepository,
  ) {}

  async findById(id: number): Promise<QuestionRow | null> {
    const [rows] = await this.pool.execute<QuestionRow[]>(
      `SELECT id, subject_id, type, answer, answer_verified, content_hash, content, options, explanation, approach,
              material_text
         FROM questions WHERE id = ?`,
      [id],
    );
    return rows[0] ?? null;
  }

  async findKnowledgePointIds(questionId: number): Promise<number[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT knowledge_point_id FROM question_knowledge_points
        WHERE question_id = ? ORDER BY knowledge_point_id`,
      [questionId],
    );
    return rows.map((r) => Number(r.knowledge_point_id));
  }

  async findModelTags(questionId: number): Promise<Array<{ category: string; model: string }>> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT category, model FROM question_model_tags
        WHERE question_id = ? ORDER BY category, model`,
      [questionId],
    );
    return rows.map((r) => ({ category: String(r.category), model: String(r.model ?? '') }));
  }

  /** 校验知识点 id 归属本题学科；返回其中合法命中的 id。 */
  async findValidKnowledgePointIds(subjectId: number, ids: number[]): Promise<number[]> {
    if (ids.length === 0) return [];
    const ph = ids.map(() => '?').join(',');
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id FROM knowledge_points WHERE subject_id = ? AND id IN (${ph})`,
      [subjectId, ...ids],
    );
    return rows.map((r) => Number(r.id));
  }

  /** 教研端知识点选项：该学科全部知识点（平铺返回，前端按 parentKpId 分层展示）。 */
  async findKnowledgePointOptions(subjectId: number): Promise<
    Array<{ id: number; name: string; parentKpId: number | null }>
  > {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, name, parent_kp_id FROM knowledge_points
        WHERE subject_id = ? ORDER BY id`,
      [subjectId],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      parentKpId: r.parent_kp_id == null ? null : Number(r.parent_kp_id),
    }));
  }

  /** 反查该题所属任一试卷（审计 paper_id），无关联返回 null。 */
  async findPaperIdByQuestion(id: number): Promise<number | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT paper_id FROM paper_questions WHERE question_id = ? ORDER BY paper_id LIMIT 1`,
      [id],
    );
    return rows[0] ? Number(rows[0].paper_id) : null;
  }

  /** 新建/引用前取试卷上下文（学科 / 标题 / 年份 / 学段），不存在返回 null。 */
  async findPaperContext(paperId: number): Promise<PaperQuestionContext | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, subject_id, title, year, grade_band FROM exam_papers WHERE id = ?`,
      [paperId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      subjectId: Number(row.subject_id),
      title: String(row.title),
      year: row.year == null ? null : Number(row.year),
      gradeBand: row.grade_band == null ? null : String(row.grade_band),
    };
  }

  /**
   * 单事务：锁试卷 → INSERT questions → INSERT paper_questions → 知识点/模型标签 →
   * 同步 exam_papers.question_count → 同 conn 写 question.create 审计 → commit。
   * 试卷不存在（校验后被并发删除）返回 null。
   */
  async createQuestionWithPaper(input: CreateQuestionTxInput): Promise<{ questionId: number } | null> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [paperRows] = await conn.execute<RowDataPacket[]>(
        `SELECT id, subject_id, title, year, grade_band FROM exam_papers WHERE id = ? FOR UPDATE`,
        [input.paperId],
      );
      if (paperRows.length === 0) {
        await conn.rollback();
        return null;
      }
      const paper = paperRows[0];
      const subjectId = Number(paper.subject_id);
      const [insertResult] = await conn.execute(
        `INSERT INTO questions
           (subject_id, sub_no, type, difficulty, content, options, answer, explanation, approach,
            material_text, material_url, grade_band, source, source_year, content_hash,
            answer_verified, is_active)
         VALUES (?, 0, ?, 2, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, 1, 1)`,
        [
          subjectId, input.type, input.content, input.options, input.answer,
          input.explanation, input.approach, input.materialText,
          paper.grade_band ?? null, String(paper.title), paper.year ?? null,
        ],
      );
      const questionId = Number((insertResult as { insertId: number }).insertId);

      await conn.execute(
        `INSERT INTO paper_questions (paper_id, question_id, question_no, in_exam) VALUES (?, ?, ?, ?)`,
        [input.paperId, questionId, input.questionNo, inExamFor(subjectId, input.content)],
      );

      for (const kpId of input.knowledgePointIds) {
        await conn.execute(
          `INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role) VALUES (?, ?, 'primary')`,
          [questionId, kpId],
        );
      }

      if (input.modelTags !== undefined) {
        for (const t of input.modelTags) {
          await conn.execute(
            `INSERT INTO question_model_tags
               (question_id, category, category_name, model, model_name, confidence, reason, source)
             VALUES (?, ?, ?, ?, ?, 1.00, '人工标注', 'manual')`,
            [questionId, t.category, t.categoryName, t.model, t.modelName],
          );
        }
        await conn.execute(
          `UPDATE questions SET model_tagged_at = CURRENT_TIMESTAMP(3),
                  model_tag_source = 'manual', updated_at = updated_at
            WHERE id = ?`,
          [questionId],
        );
      }

      await conn.execute(
        `UPDATE exam_papers
            SET question_count = (SELECT COUNT(*) FROM paper_questions WHERE paper_id = ?)
          WHERE id = ?`,
        [input.paperId, input.paperId],
      );

      await this.audit.appendOnConnection(conn, {
        actorId: input.actor.sub,
        actorRole: input.actor.role,
        actorName: input.actor.name ?? null,
        action: 'question.create',
        targetType: 'question',
        targetId: questionId,
        paperId: input.paperId,
        afterJson: {
          questionNo: input.questionNo,
          type: input.type,
          content: input.content,
          options: parseOptionsSnapshot(input.options),
          answer: input.answer,
          explanation: input.explanation,
          approach: input.approach,
          materialText: input.materialText,
          knowledgePointIds: input.knowledgePointIds,
          modelTags: input.modelTags?.map((t) => ({ category: t.category, model: t.model })) ?? null,
        },
        note: input.note,
      });

      await conn.commit();
      return { questionId };
    } catch (err) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        this.logger.warn(`rollback 失败（原错误仍抛出）：${String(rollbackErr)}`);
      }
      throw err;
    } finally {
      conn.release();
    }
  }

  /**
   * 单事务：锁试卷 → 校验题目存在/同学科/启用 → 跳过已在本卷 → 从当前最大题号依次追加 →
   * 写 paper.question_add 审计 → 同步 question_count → commit。试卷不存在返回 null。
   */
  async referenceQuestionsWithPaper(
    paperId: number,
    questionIds: number[],
    actor: AuditActor,
  ): Promise<ReferenceQuestionsTxResult | null> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [paperRows] = await conn.execute<RowDataPacket[]>(
        'SELECT id, subject_id FROM exam_papers WHERE id = ? FOR UPDATE',
        [paperId],
      );
      if (paperRows.length === 0) {
        await conn.rollback();
        return null;
      }
      const subjectId = Number(paperRows[0].subject_id);

      const ph = questionIds.map(() => '?').join(',');
      const [questionRows] = await conn.execute<RowDataPacket[]>(
        `SELECT id, subject_id, is_active, content FROM questions WHERE id IN (${ph})`,
        questionIds,
      );
      const byId = new Map(questionRows.map((r) => [Number(r.id), r]));
      for (const qid of questionIds) {
        const q = byId.get(qid);
        if (!q) {
          throw new BadRequestException({ code: 1001, message: `题目不存在：${qid}` });
        }
        if (Number(q.subject_id) !== subjectId) {
          throw new BadRequestException({ code: 1001, message: `只能引用同学科题目：${qid}` });
        }
        if (Number(q.is_active) !== 1) {
          throw new BadRequestException({ code: 1001, message: `题目已停用，不能引用：${qid}` });
        }
      }

      const [existingRows] = await conn.execute<RowDataPacket[]>(
        `SELECT question_id FROM paper_questions WHERE paper_id = ? AND question_id IN (${ph})`,
        [paperId, ...questionIds],
      );
      const existing = new Set(existingRows.map((r) => Number(r.question_id)));
      const [maxRows] = await conn.execute<RowDataPacket[]>(
        'SELECT COALESCE(MAX(question_no), 0) AS max_no FROM paper_questions WHERE paper_id = ?',
        [paperId],
      );
      let nextNo = Number(maxRows[0]?.max_no ?? 0);

      const added: Array<{ questionId: number; questionNo: number }> = [];
      const skipped: Array<{ questionId: number; reason: string }> = [];
      for (const qid of questionIds) {
        if (existing.has(qid)) {
          skipped.push({ questionId: qid, reason: 'already_linked' });
          continue;
        }
        nextNo += 1;
        if (nextNo > 9999) {
          throw new BadRequestException({ code: 1001, message: '题号超出上限' });
        }
        const q = byId.get(qid)!;
        await conn.execute(
          `INSERT INTO paper_questions (paper_id, question_id, question_no, in_exam) VALUES (?, ?, ?, ?)`,
          [paperId, qid, nextNo, inExamFor(subjectId, String(q.content ?? ''))],
        );
        await this.audit.appendOnConnection(conn, {
          actorId: actor.sub,
          actorRole: actor.role,
          actorName: actor.name ?? null,
          action: 'paper.question_add',
          targetType: 'paper',
          targetId: paperId,
          paperId,
          afterJson: { questionId: qid, questionNo: nextNo },
        });
        added.push({ questionId: qid, questionNo: nextNo });
      }

      await conn.execute(
        `UPDATE exam_papers
            SET question_count = (SELECT COUNT(*) FROM paper_questions WHERE paper_id = ?)
          WHERE id = ?`,
        [paperId, paperId],
      );
      await conn.commit();
      return { added, skipped };
    } catch (err) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        this.logger.warn(`rollback 失败（原错误仍抛出）：${String(rollbackErr)}`);
      }
      throw err;
    } finally {
      conn.release();
    }
  }

  /**
   * 单事务：锁试卷 → 解除本卷关联 → 判断共享/被引用/可物理删除 → 同步 question_count →
   * 写 question.delete 审计 → commit。返回的 deletedImageUrls 供 service 在 commit 后清理。
   */
  async removeQuestionFromPaper(
    paperId: number,
    questionId: number,
    actor: AuditActor,
  ): Promise<RemoveQuestionTxOutcome> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [paperRows] = await conn.execute<RowDataPacket[]>(
        'SELECT id FROM exam_papers WHERE id = ? FOR UPDATE',
        [paperId],
      );
      if (paperRows.length === 0) {
        await conn.rollback();
        return { ok: false, reason: 'paper_not_found' };
      }

      const [linkRows] = await conn.execute<RowDataPacket[]>(
        `SELECT pq.question_no AS question_no, q.type, q.content, q.options, q.answer,
                q.explanation, q.approach, q.material_text
           FROM paper_questions pq JOIN questions q ON q.id = pq.question_id
          WHERE pq.paper_id = ? AND pq.question_id = ?
          FOR UPDATE`,
        [paperId, questionId],
      );
      if (linkRows.length === 0) {
        await conn.rollback();
        return { ok: false, reason: 'link_not_found' };
      }
      const row = linkRows[0];

      await conn.execute(
        'DELETE FROM paper_questions WHERE paper_id = ? AND question_id = ?',
        [paperId, questionId],
      );

      const [sharedRows] = await conn.execute<RowDataPacket[]>(
        'SELECT 1 AS hit FROM paper_questions WHERE question_id = ? LIMIT 1',
        [questionId],
      );
      let deletedQuestion = false;
      let retainedReason: 'shared' | 'referenced' | null = null;
      if (sharedRows.length > 0) {
        retainedReason = 'shared';
      } else {
        const branches = BLOCKING_TABLES.map((t) => `SELECT 1 AS hit FROM ${t} WHERE question_id = ?`);
        const [blockRows] = await conn.execute<RowDataPacket[]>(
          `SELECT 1 FROM (${branches.join(' UNION ALL ')}) t LIMIT 1`,
          BLOCKING_TABLES.map(() => questionId),
        );
        if (blockRows.length > 0) {
          retainedReason = 'referenced';
        } else {
          await conn.execute('DELETE FROM questions WHERE id = ?', [questionId]);
          deletedQuestion = true;
        }
      }

      await conn.execute(
        `UPDATE exam_papers
            SET question_count = (SELECT COUNT(*) FROM paper_questions WHERE paper_id = ?)
          WHERE id = ?`,
        [paperId, paperId],
      );

      await this.audit.appendOnConnection(conn, {
        actorId: actor.sub,
        actorRole: actor.role,
        actorName: actor.name ?? null,
        action: 'question.delete',
        targetType: 'question',
        targetId: questionId,
        paperId,
        beforeJson: {
          questionNo: Number(row.question_no),
          type: row.type ?? null,
          content: row.content ?? null,
          options: parseOptionsSnapshot(row.options),
          answer: row.answer ?? null,
          explanation: row.explanation ?? null,
          approach: row.approach ?? null,
          materialText: row.material_text ?? null,
        },
        afterJson: { questionDeleted: deletedQuestion, retainedReason },
      });

      const deletedImageUrls = deletedQuestion
        ? collectResearchImageUrls([
          row.content, row.options, row.answer, row.explanation, row.approach, row.material_text,
        ])
        : [];

      await conn.commit();
      return { ok: true, deletedQuestion, retainedReason, deletedImageUrls };
    } catch (err) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        this.logger.warn(`rollback 失败（原错误仍抛出）：${String(rollbackErr)}`);
      }
      throw err;
    } finally {
      conn.release();
    }
  }

  /**
   * 单事务：UPDATE questions（按需置 answer_verified=1）→ 知识点/模型标签整体替换 →
   * 同 conn 写审计 → commit。任一环节失败都 rollback 并原样抛出；conn 总是 release。
   */
  async updateWithAudit(
    id: number,
    fields: Record<string, unknown>,
    markVerified: boolean,
    audit: AuditEntry,
    tagChanges?: QuestionTagChanges,
  ): Promise<void> {
    const keys = Object.keys(fields);
    const hasKp = tagChanges?.knowledgePointIds !== undefined;
    const hasTags = tagChanges?.modelTags !== undefined;
    if (keys.length === 0 && !hasKp && !hasTags) {
      throw new BadRequestException({ code: 1001, message: '无变更字段' });
    }
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    const params: Array<string | number | null> = keys.map((k) => fields[k] as string | number | null);
    // answer_verified 在 SQL 里是字面量 `= 1`，不是占位符——绝不能往 params 里多塞一个 1，
    // 否则参数整体前移，WHERE id = ? 会绑到错误的 id（曾导致「审计写了、题目没改」的静默丢更新）。

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      if (keys.length > 0) {
        await conn.execute(
          `UPDATE questions SET ${sets}${markVerified ? ', answer_verified = 1' : ''} WHERE id = ?`,
          [...params, id],
        );
      }
      if (hasKp) {
        const ids = [...new Set(tagChanges!.knowledgePointIds!)];
        await conn.execute('DELETE FROM question_knowledge_points WHERE question_id = ?', [id]);
        for (const kpId of ids) {
          await conn.execute(
            "INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role) VALUES (?, ?, 'primary')",
            [id, kpId],
          );
        }
      }
      if (hasTags) {
        const tags = tagChanges!.modelTags!;
        await conn.execute('DELETE FROM question_model_tags WHERE question_id = ?', [id]);
        for (const t of tags) {
          await conn.execute(
            `INSERT INTO question_model_tags
               (question_id, category, category_name, model, model_name, confidence, reason, source)
             VALUES (?, ?, ?, ?, ?, 1.00, '人工标注', 'manual')`,
            [id, t.category, t.categoryName, t.model, t.modelName],
          );
        }
        // 人工改过（含清空全部标签）= 人工决定，置标记并锁住来源，自动打标不得覆盖。
        await conn.execute(
          `UPDATE questions SET model_tagged_at = CURRENT_TIMESTAMP(3),
                  model_tag_source = 'manual', updated_at = updated_at
            WHERE id = ?`,
          [id],
        );
      }
      await this.audit.appendOnConnection(conn as Queryable, audit);
      await conn.commit();
    } catch (err) {
      // rollback 失败绝不能盖掉原始错误（否则调用方只看到 rollback 异常）。
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        this.logger.warn(`rollback 失败（原错误仍抛出）：${String(rollbackErr)}`);
      }
      throw err;
    } finally {
      conn.release();
    }
  }
}
