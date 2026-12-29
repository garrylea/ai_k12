import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ContentAuditRepository, type AuditActor, type AuditEntry } from './content-audit.repo.js';
import { BLOCKING_TABLES } from './research-papers.repo.js';
import { computeQuestionContentHash } from '../../common/utils/content-hash.util.js';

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

export interface UpdatePaperQuestionTxInput {
  paperId: number;
  questionId: number;
  fields: Record<string, string | null>;
  markVerified: boolean;
  tagChanges?: QuestionTagChanges;
  /** 共享题保存方式：clone=本卷生成副本（默认）；update_original=原地更新原题（所有引用卷同步）。 */
  sharedEditMode?: 'clone' | 'update_original';
  audit: {
    actor: AuditActor;
    note: string | null;
    beforeJson: Record<string, unknown>;
    afterJson: Record<string, unknown>;
  };
}

export type PaperQuestionTxOutcome =
  | { ok: false; reason: 'paper_not_found' | 'link_not_found' | 'question_not_found' | 'in_flight_sessions' }
  | { ok: true; questionId: number; cloned: boolean };

interface LockedPaperContext {
  title: string;
  year: number | null;
  gradeBand: string | null;
}

interface LockedLinkRow extends RowDataPacket {
  question_no: number;
  content: string;
  options: string | null;
  material_text: string | null;
  material_url: string | null;
}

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

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      await this.applyFieldsOnConn(conn, id, fields as Record<string, string | null>, markVerified);
      await this.replaceTagsOnConn(conn, id, tagChanges);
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

  /**
   * 写时复制编辑：共享题（除本卷外还被其它卷关联）→ 在途门禁 → 克隆新题（content_hash 重算、
   * source/source_year/grade_band 取本卷、answer_verified=1）→ 变更写副本 → 复制关联 → 本卷关联切到副本 → 审计；
   * 独占题 → 原地更新。单事务，失败整笔回滚。
   */
  async updateQuestionInPaperWithAudit(input: UpdatePaperQuestionTxInput): Promise<PaperQuestionTxOutcome> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const locked = await this.lockPaperAndLink(conn, input.paperId, input.questionId);
      if (!locked.ok) {
        await conn.rollback();
        return locked;
      }
      const shared = await this.isSharedForUpdate(conn, input.paperId, input.questionId);
      // 共享题选「更新原题」时与独占题走同一原地更新分支：不换 question_id，
      // 因此不受在途会话门禁约束，所有引用卷同步看到新内容。
      if (!shared || input.sharedEditMode === 'update_original') {
        const hasFieldKeys = Object.keys(input.fields).length > 0;
        const hasTags = input.tagChanges?.knowledgePointIds !== undefined
          || input.tagChanges?.modelTags !== undefined;
        if (!hasFieldKeys && !hasTags) {
          throw new BadRequestException({ code: 1001, message: '无变更字段' });
        }
        await this.applyFieldsOnConn(conn, input.questionId, input.fields, input.markVerified);
        await this.replaceTagsOnConn(conn, input.questionId, input.tagChanges);
        await this.audit.appendOnConnection(conn as Queryable, {
          actorId: input.audit.actor.sub,
          actorRole: input.audit.actor.role,
          actorName: input.audit.actor.name ?? null,
          action: 'question.update',
          targetType: 'question',
          targetId: input.questionId,
          paperId: input.paperId,
          beforeJson: input.audit.beforeJson,
          afterJson: input.audit.afterJson,
          note: input.audit.note,
        });
        await conn.commit();
        return { ok: true, questionId: input.questionId, cloned: false };
      }

      const cloned = await this.cloneQuestionInTx(
        conn, locked.paper, input.paperId, input.questionId, locked.link,
        input.fields, input.tagChanges,
      );
      if (!cloned.ok) {
        await conn.rollback();
        return cloned;
      }
      await this.audit.appendOnConnection(conn as Queryable, {
        actorId: input.audit.actor.sub,
        actorRole: input.audit.actor.role,
        actorName: input.audit.actor.name ?? null,
        action: 'question.update',
        targetType: 'question',
        targetId: cloned.questionId,
        paperId: input.paperId,
        beforeJson: input.audit.beforeJson,
        afterJson: { ...input.audit.afterJson, clonedFromQuestionId: input.questionId },
        note: input.audit.note,
      });
      await conn.commit();
      return { ok: true, questionId: cloned.questionId, cloned: true };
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
   * 单题、幂等的纯克隆（共享资料保存前置）：非共享题不写任何数据返回 cloned=false；
   * 共享题走与写时复制编辑相同的门禁/重算 hash/克隆/复制关联/切关联，写审计 before={}。
   */
  async forkQuestionInPaper(
    paperId: number,
    questionId: number,
    actor: AuditActor,
  ): Promise<PaperQuestionTxOutcome> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const locked = await this.lockPaperAndLink(conn, paperId, questionId);
      if (!locked.ok) {
        await conn.rollback();
        return locked;
      }
      const shared = await this.isSharedForUpdate(conn, paperId, questionId);
      if (!shared) {
        await conn.commit();
        return { ok: true, questionId, cloned: false };
      }
      const cloned = await this.cloneQuestionInTx(
        conn, locked.paper, paperId, questionId, locked.link, {}, undefined,
      );
      if (!cloned.ok) {
        await conn.rollback();
        return cloned;
      }
      await this.audit.appendOnConnection(conn as Queryable, {
        actorId: actor.sub,
        actorRole: actor.role,
        actorName: actor.name ?? null,
        action: 'question.update',
        targetType: 'question',
        targetId: cloned.questionId,
        paperId,
        beforeJson: {},
        afterJson: { clonedFromQuestionId: questionId },
        note: null,
      });
      await conn.commit();
      return { ok: true, questionId: cloned.questionId, cloned: true };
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

  /** 锁试卷行（取本卷来源字段）+ 锁本卷关联行（取旧题重算 hash 字段）。 */
  private async lockPaperAndLink(
    conn: PoolConnection,
    paperId: number,
    questionId: number,
  ): Promise<
    | { ok: false; reason: 'paper_not_found' | 'link_not_found' }
    | { ok: true; paper: LockedPaperContext; link: LockedLinkRow }
  > {
    const [paperRows] = await conn.execute<RowDataPacket[]>(
      'SELECT id, title, year, grade_band FROM exam_papers WHERE id = ? FOR UPDATE',
      [paperId],
    );
    if (paperRows.length === 0) return { ok: false, reason: 'paper_not_found' };
    const p = paperRows[0];
    const [linkRows] = await conn.execute<LockedLinkRow[]>(
      `SELECT pq.question_no, q.content, q.options, q.material_text, q.material_url
         FROM paper_questions pq JOIN questions q ON q.id = pq.question_id
        WHERE pq.paper_id = ? AND pq.question_id = ?
        FOR UPDATE`,
      [paperId, questionId],
    );
    if (linkRows.length === 0) return { ok: false, reason: 'link_not_found' };
    return {
      ok: true,
      paper: {
        title: String(p.title ?? ''),
        year: p.year == null ? null : Number(p.year),
        gradeBand: p.grade_band == null ? null : String(p.grade_band),
      },
      link: linkRows[0],
    };
  }

  private async isSharedForUpdate(
    conn: PoolConnection,
    paperId: number,
    questionId: number,
  ): Promise<boolean> {
    const [rows] = await conn.execute<RowDataPacket[]>(
      'SELECT 1 FROM paper_questions WHERE question_id = ? AND paper_id <> ? LIMIT 1 FOR UPDATE',
      [questionId, paperId],
    );
    return rows.length > 0;
  }

  private async hasInFlightSessions(conn: PoolConnection, paperId: number): Promise<boolean> {
    const [examRows] = await conn.execute<RowDataPacket[]>(
      "SELECT 1 FROM exam_sessions WHERE paper_id = ? AND status = 'in_progress' AND deadline_at > NOW(3) LIMIT 1",
      [paperId],
    );
    if (examRows.length > 0) return true;
    const [practiceRows] = await conn.execute<RowDataPacket[]>(
      `SELECT 1 FROM special_practice_sessions
        WHERE paper_id = ?
          AND completed_at IS NULL
          AND module IN ('math_paper_practice', 'chinese_paper_practice',
                         'physics_paper_practice', 'politics_paper_practice')
        LIMIT 1`,
      [paperId],
    );
    return practiceRows.length > 0;
  }

  private async applyFieldsOnConn(
    conn: PoolConnection,
    id: number,
    fields: Record<string, string | null>,
    markVerified: boolean,
  ): Promise<void> {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    const params: Array<string | number | null> = keys.map((k) => fields[k]);
    // answer_verified 在 SQL 里是字面量 `= 1`，不是占位符——绝不能往 params 里多塞一个 1，
    // 否则参数整体前移，WHERE id = ? 会绑到错误的 id（曾导致「审计写了、题目没改」的静默丢更新）。
    await conn.execute(
      `UPDATE questions SET ${sets}${markVerified ? ', answer_verified = 1' : ''} WHERE id = ?`,
      [...params, id],
    );
  }

  private async replaceTagsOnConn(
    conn: PoolConnection,
    id: number,
    tagChanges?: QuestionTagChanges,
  ): Promise<void> {
    if (!tagChanges) return;
    if (tagChanges.knowledgePointIds !== undefined) {
      const ids = [...new Set(tagChanges.knowledgePointIds)];
      await conn.execute('DELETE FROM question_knowledge_points WHERE question_id = ?', [id]);
      for (const kpId of ids) {
        await conn.execute(
          "INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role) VALUES (?, ?, 'primary')",
          [id, kpId],
        );
      }
    }
    if (tagChanges.modelTags !== undefined) {
      const tags = tagChanges.modelTags;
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
  }

  /** 用最终值重算副本 content_hash：预查已有同 hash → 返回 null（调用方置 NULL 并 warn）。 */
  private async resolveCloneContentHash(
    conn: PoolConnection,
    oldId: number,
    oldLink: LockedLinkRow,
    fields: Record<string, string | null>,
  ): Promise<string | null> {
    const content = fields.content !== undefined ? fields.content : oldLink.content;
    const options = fields.options !== undefined ? fields.options : oldLink.options;
    const materialText = fields.material_text !== undefined ? fields.material_text : oldLink.material_text;
    const hash = computeQuestionContentHash(content, options, materialText, oldLink.material_url);
    const [rows] = await conn.execute<RowDataPacket[]>(
      'SELECT 1 FROM questions WHERE content_hash = ? LIMIT 1',
      [hash],
    );
    if (rows.length > 0) {
      this.logger.warn(`克隆题内容哈希与已有题冲突，content_hash 置 NULL（原题 id=${oldId}）`);
      return null;
    }
    return hash;
  }

  private async insertClonedQuestion(
    conn: PoolConnection,
    oldId: number,
    paper: LockedPaperContext,
    contentHash: string | null,
  ): Promise<number | null> {
    const sql = `INSERT INTO questions
       (subject_id, group_id, group_order, sub_no, type, difficulty, full_score,
        content, options, answer, explanation, approach, material_text, material_url,
        grade_band, source, source_year, content_hash, answer_verified, is_active,
        model_tagged_at, model_tag_source)
     SELECT subject_id, group_id, group_order, sub_no, type, difficulty, full_score,
            content, options, answer, explanation, approach, material_text, material_url,
            ?, ?, ?, ?, 1, is_active, model_tagged_at, model_tag_source
       FROM questions WHERE id = ?`;
    const run = async (hash: string | null): Promise<number> => {
      const [res] = await conn.execute(
        sql,
        [paper.gradeBand, paper.title, paper.year, hash, oldId],
      );
      return Number((res as { insertId?: number }).insertId ?? 0);
    };
    let insertId: number;
    try {
      insertId = await run(contentHash);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code !== 'ER_DUP_ENTRY' || contentHash === null) throw err;
      this.logger.warn(`克隆题内容哈希撞唯一索引，改以 content_hash=NULL 重试（原题 id=${oldId}）`);
      insertId = await run(null);
    }
    return insertId > 0 ? insertId : null;
  }

  /** 复制或按本次提交写入知识点/模型标签，并复制 override 与「学生屏蔽」记录。 */
  private async copyCloneRelations(
    conn: PoolConnection,
    oldId: number,
    newId: number,
    tagChanges?: QuestionTagChanges,
  ): Promise<void> {
    if (tagChanges?.knowledgePointIds !== undefined) {
      for (const kpId of [...new Set(tagChanges.knowledgePointIds)]) {
        await conn.execute(
          "INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role) VALUES (?, ?, 'primary')",
          [newId, kpId],
        );
      }
    } else {
      await conn.execute(
        `INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role, weight)
         SELECT ?, knowledge_point_id, role, weight
           FROM question_knowledge_points WHERE question_id = ?`,
        [newId, oldId],
      );
    }

    if (tagChanges?.modelTags !== undefined) {
      for (const t of tagChanges.modelTags) {
        await conn.execute(
          `INSERT INTO question_model_tags
             (question_id, category, category_name, model, model_name, confidence, reason, source)
           VALUES (?, ?, ?, ?, ?, 1.00, '人工标注', 'manual')`,
          [newId, t.category, t.categoryName, t.model, t.modelName],
        );
      }
      await conn.execute(
        `UPDATE questions SET model_tagged_at = CURRENT_TIMESTAMP(3),
                model_tag_source = 'manual', updated_at = updated_at
          WHERE id = ?`,
        [newId],
      );
    } else {
      await conn.execute(
        `INSERT INTO question_model_tags
           (question_id, category, category_name, model, model_name, confidence, reason, source)
         SELECT ?, category, category_name, model, model_name, confidence, reason, source
           FROM question_model_tags WHERE question_id = ?`,
        [newId, oldId],
      );
    }

    await conn.execute(
      `INSERT INTO question_section_override (question_id, category)
       SELECT ?, category FROM question_section_override WHERE question_id = ?`,
      [newId, oldId],
    );

    await conn.execute(
      `INSERT IGNORE INTO student_hidden_questions (student_id, subject_id, question_id)
       SELECT student_id, subject_id, ? FROM student_hidden_questions WHERE question_id = ?`,
      [newId, oldId],
    );
  }

  /** 共享题克隆全流程（调用方保证已判定共享）：门禁 → hash → 克隆 → 变更 → 关联复制 → 切关联。 */
  private async cloneQuestionInTx(
    conn: PoolConnection,
    paper: LockedPaperContext,
    paperId: number,
    oldId: number,
    oldLink: LockedLinkRow,
    fields: Record<string, string | null>,
    tagChanges?: QuestionTagChanges,
  ): Promise<{ ok: true; questionId: number } | { ok: false; reason: 'in_flight_sessions' | 'question_not_found' }> {
    if (await this.hasInFlightSessions(conn, paperId)) {
      return { ok: false, reason: 'in_flight_sessions' };
    }
    const contentHash = await this.resolveCloneContentHash(conn, oldId, oldLink, fields);
    const newId = await this.insertClonedQuestion(conn, oldId, paper, contentHash);
    if (newId === null) return { ok: false, reason: 'question_not_found' };
    await this.applyFieldsOnConn(conn, newId, fields, false);
    await this.copyCloneRelations(conn, oldId, newId, tagChanges);
    await conn.execute(
      'UPDATE paper_questions SET question_id = ? WHERE paper_id = ? AND question_id = ?',
      [newId, paperId, oldId],
    );
    return { ok: true, questionId: newId };
  }
}
