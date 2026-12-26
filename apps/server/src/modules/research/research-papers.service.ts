import { randomUUID } from 'node:crypto';
import { BadRequestException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import {
  ResearchPapersRepository,
  type AdminPaperListRow,
  type PaperImpact,
} from '../../database/repositories/research-papers.repo.js';
import type { AuditActor } from '../../database/repositories/content-audit.repo.js';
import { parseOptions } from '../../common/utils/parse-options.util.js';
import { ResearchImagesService } from './research-images.service.js';
import { parseBody } from './research-questions.service.js';

/** 试卷改名入参：只改 name，长度对齐 exam_papers.title VARCHAR(200)。 */
export const RenamePaperSchema = z.object({
  title: z.string().trim().min(1, '试卷名称不能为空').max(200, '试卷名称最多 200 字'),
});

/** 可选文本：空串/null 视为未填，否则去首尾空格。 */
function optionalTrimmedText(max: number) {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      if (typeof v === 'string') {
        const trimmed = v.trim();
        return trimmed === '' ? undefined : trimmed;
      }
      return v;
    },
    z.string().max(max).optional(),
  );
}

/** 创建空白试卷入参：title/subjectId/gradeBand 必填，其余元数据可选（空串视为未填）。 */
export const CreatePaperSchema = z.object({
  title: z.string().trim().min(1, '试卷名称不能为空').max(200, '试卷名称最多 200 字'),
  subjectId: z.number().int().positive(),
  gradeBand: z.enum(['primary', 'junior', 'senior']),
  grade: optionalTrimmedText(20),
  semester: z.preprocess(
    (v) => (v === '' || v === undefined || v === null ? undefined : v),
    z.enum(['first', 'second']).optional(),
  ),
  year: z.preprocess(
    (v) => (v === '' || v === undefined || v === null ? undefined : v),
    z.coerce.number().int().min(2000).max(2100).optional(),
  ),
  district: optionalTrimmedText(50),
  examType: optionalTrimmedText(30),
});

export interface AdminPaperQuery {
  subjectId?: number;
  year?: number;
  gradeBand?: 'primary' | 'junior' | 'senior';
  keyword?: string;
  page: number;
  pageSize: number;
}

export interface AdminPaperItem {
  id: number;
  subjectId: number;
  subjectName: string;
  title: string;
  grade: string | null;
  gradeBand: string | null;
  semester: string | null;
  year: number | null;
  district: string | null;
  examType: string | null;
  sourceKey: string;
  questionCount: number;
  sessionCount: number;
  createdAt: string;
}

export interface AdminPaperListResult {
  items: AdminPaperItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminPaperDeletePreview extends PaperImpact {
  paperId: number;
  title: string;
  subjectName: string;
}

export interface ResearchQuestionKnowledgePoint {
  id: number;
  name: string;
}

export interface ResearchQuestionModelTag {
  category: string;
  categoryName: string;
  model: string;
  modelName: string;
  source: string;
  confidence: number;
}

/** 教研端试卷详情：题目五字段给当前原值（与学生端相反，不剥离 answer/explanation/approach）。 */
export interface ResearchQuestionDetail {
  id: number;
  questionNo: number;
  subNo: number;
  type: string;
  content: string;
  options: unknown[] | null;
  answer: string;
  explanation: string | null;
  approach: string | null;
  source: string | null;
  sourceYear: number | null;
  /** 共享文章外置文档（materials/chinese/{doc_key}/content.md，经 /assets/* 静态服务取正文） */
  materialUrl: string | null;
  /** 题内素材原文（语文材料题自带的小段材料） */
  materialText: string | null;
  answerVerified: boolean;
  isActive: boolean;
  /** 被其它试卷关联（写时复制编辑判定用） */
  shared: boolean;
  knowledgePoints: ResearchQuestionKnowledgePoint[];
  modelTags: ResearchQuestionModelTag[];
}

export interface ResearchPaperDetailResult {
  paper: Record<string, unknown>;
  questions: ResearchQuestionDetail[];
}

export interface AdminPaperDeleteResult {
  paperId: number;
  deletedQuestions: number;
  retainedQuestions: number;
  deletedSessions: number;
  deletedAnswers: number;
  deletedImages: number;
}

/** 试卷元信息：行是 `p.*`，统一把列名转 camelCase，Date 转 ISO 字符串。 */
function toPaperDetail(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase()),
      value instanceof Date ? value.toISOString() : value,
    ]),
  );
}

/** 题目行 → DTO：字段名 camelCase，options 走 parseOptions 剥 isCorrect，五字段原样下发。 */
function toQuestionDetail(row: Record<string, unknown>): ResearchQuestionDetail {
  const str = (v: unknown) => (v == null ? '' : String(v));
  const nullableStr = (v: unknown) => (v == null ? null : String(v));
  const nullableNum = (v: unknown) => (v == null ? null : Number(v));
  return {
    id: Number(row.id),
    questionNo: Number(row.question_no),
    subNo: Number(row.sub_no ?? 0),
    type: str(row.type),
    content: str(row.content),
    options: parseOptions(row.options == null ? null : String(row.options)),
    answer: str(row.answer),
    explanation: nullableStr(row.explanation),
    approach: nullableStr(row.approach),
    source: nullableStr(row.source),
    sourceYear: nullableNum(row.source_year),
    materialUrl: nullableStr(row.material_url),
    materialText: nullableStr(row.material_text),
    answerVerified: Number(row.answer_verified) === 1,
    isActive: Number(row.is_active) === 1,
    shared: Number(row.shared) === 1,
    knowledgePoints: Array.isArray(row.knowledge_points)
      ? (row.knowledge_points as Array<Record<string, unknown>>).map((p) => ({
        id: Number(p.id),
        name: String(p.name ?? ''),
      }))
      : [],
    modelTags: Array.isArray(row.model_tags)
      ? (row.model_tags as Array<Record<string, unknown>>).map((t) => ({
        category: String(t.category ?? ''),
        categoryName: String(t.category_name ?? ''),
        model: String(t.model ?? ''),
        modelName: String(t.model_name ?? ''),
        source: String(t.source ?? 'llm'),
        confidence: Number(t.confidence ?? 0),
      }))
      : [],
  };
}

function toItem(row: AdminPaperListRow): AdminPaperItem {
  return {
    id: Number(row.id),
    subjectId: Number(row.subject_id),
    subjectName: row.subject_name,
    title: row.title,
    grade: row.grade,
    gradeBand: row.grade_band,
    semester: row.semester,
    year: row.year === null ? null : Number(row.year),
    district: row.district,
    examType: row.exam_type,
    sourceKey: row.source_key,
    questionCount: Number(row.linked_question_count),
    sessionCount: Number(row.session_count),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function isForeignKeyConflict(err: unknown): boolean {
  return typeof err === 'object' && err !== null
    && (err as { code?: string }).code === 'ER_ROW_IS_REFERENCED_2';
}

/**
 * 教研端试卷管理：列表 / 删除预览 / 删除（由 admin-papers.service.ts 迁移）。
 *
 * 删除规则（spec §5 / §7.4）：只删独占题；共享题只解绑；被学生数据引用的独占题保留；
 * 该卷考试会话连同作答一并删除。仓储负责事务，本层只做 id 校验与错误转换。
 * 删卷成功后由仓储在同一事务内写 `paper.delete` 审计；随后清理可删独占题里的 research 图。
 */
@Injectable()
export class ResearchPapersService {
  private readonly logger = new Logger(ResearchPapersService.name);

  constructor(
    private readonly repo: ResearchPapersRepository,
    private readonly images: ResearchImagesService,
  ) {}

  async list(query: AdminPaperQuery): Promise<AdminPaperListResult> {
    const { items, total } = await this.repo.findPapers(query);
    return { items: items.map(toItem), total, page: query.page, pageSize: query.pageSize };
  }

  /** 手动创建空白试卷：无题目，source_key 用 manual/<uuid> 保证唯一；同事务写 paper.create 审计。 */
  async create(raw: unknown, actor: AuditActor): Promise<{ id: number; title: string }> {
    const dto = parseBody(CreatePaperSchema, raw);
    const outcome = await this.repo.createPaperWithAudit({
      subjectId: dto.subjectId,
      title: dto.title,
      grade: dto.grade ?? null,
      gradeBand: dto.gradeBand,
      semester: dto.semester ?? null,
      year: dto.year ?? null,
      district: dto.district ?? null,
      examType: dto.examType ?? null,
      sourceKey: `manual/${randomUUID()}`,
    }, actor);
    if (!outcome) {
      throw new BadRequestException({ code: 1001, message: '学科不存在' });
    }
    return { id: outcome.id, title: dto.title };
  }

  /** 试卷详情：元信息 + 题目列表，题目五字段给教研可见的当前原值。 */
  async detail(id: number): Promise<ResearchPaperDetailResult> {
    this.assertId(id);
    const data = await this.repo.findPaperDetail(id);
    if (!data) {
      throw new NotFoundException(`试卷不存在：${id}`);
    }
    return {
      paper: toPaperDetail(data.paper),
      questions: data.questions.map(toQuestionDetail),
    };
  }

  async preview(id: number): Promise<AdminPaperDeletePreview> {
    this.assertId(id);
    const paper = await this.repo.findPaper(id);
    if (!paper) {
      throw new NotFoundException(`试卷不存在：${id}`);
    }
    const impact = await this.repo.countImpact(id);
    return {
      paperId: paper.id,
      title: paper.title,
      subjectName: paper.subjectName,
      ...impact,
    };
  }

  async remove(id: number, actor: AuditActor): Promise<AdminPaperDeleteResult> {
    this.assertId(id);
    // 删之前先收图：用与级联删除同一套 exclusive/blocked 口径，只取真正会被物理删的题。
    const imageUrls = await this.repo.findResearchImageUrlsByPaper(id);
    let outcome;
    try {
      outcome = await this.repo.deletePaperCascade(id, actor);
    } catch (err) {
      if (isForeignKeyConflict(err)) {
        throw new HttpException({ code: 4201, message: '该试卷正在被使用，请刷新后重试' }, 409);
      }
      throw err;
    }
    if (!outcome) {
      throw new NotFoundException(`试卷不存在：${id}`);
    }
    // 事务已 commit：图片清理的任何失败只记日志，绝不让「已删成功的卷」对客户端报错。
    let deletedImages = 0;
    try {
      const cleanup = await this.images.cleanupUnreferenced(imageUrls, actor);
      deletedImages = cleanup.deleted;
    } catch (err) {
      this.logger.warn(`删卷后图片清理失败（卷已删除）：${String(err)}`);
    }
    return {
      paperId: id,
      deletedQuestions: outcome.deletedQuestions,
      retainedQuestions: outcome.retainedQuestions,
      deletedSessions: outcome.deletedSessions,
      deletedAnswers: outcome.deletedAnswers,
      deletedImages,
    };
  }

  /** 改卷名：只更新 title，同事务写 paper.update 审计；无实际变更 → 400/1001。 */
  async rename(id: number, raw: unknown, actor: AuditActor): Promise<{ id: number; title: string }> {
    this.assertId(id);
    const { title } = parseBody(RenamePaperSchema, raw);
    const paper = await this.repo.findPaper(id);
    if (!paper) {
      throw new NotFoundException(`试卷不存在：${id}`);
    }
    if (paper.title === title) {
      throw new BadRequestException({ code: 1001, message: '无变更字段' });
    }
    await this.repo.updateTitleWithAudit(id, title, {
      actorId: actor.sub,
      actorRole: actor.role,
      actorName: actor.name ?? null,
      action: 'paper.update',
      targetType: 'paper',
      targetId: id,
      paperId: id,
      beforeJson: { title: paper.title },
      afterJson: { title },
    });
    return { id, title };
  }

  private assertId(id: number): void {
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException({ code: 1001, message: '试卷 id 必须是正整数' });
    }
  }
}
