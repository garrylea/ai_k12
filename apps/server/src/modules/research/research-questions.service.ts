import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import {
  ResearchQuestionsRepository,
  type QuestionRow,
  type QuestionTagChanges,
} from '../../database/repositories/research-questions.repo.js';
import type { AuditActor, AuditEntry } from '../../database/repositories/content-audit.repo.js';
import { QUESTION_TYPES } from '../../common/question-types.js';
import {
  MAX_MODEL_TAG_CATEGORIES, MAX_MODEL_TAGS, MODEL_TAG_CATEGORIES,
  MODEL_TAG_SUBJECT_ID_MATH,
} from '../../common/model-tags.js';
import { ResearchImagesService } from './research-images.service.js';

/** 可更正字段：题型 + 五字段 + 私有资料 + 知识点/中考模型（spec §7.5 / brief Step 4）。confirmedSource 必须勾 true。 */
export const UpdateQuestionSchema = z.object({
  // 补正管线误判的题型（如 short_answer 被识别成 true_false），只认题库白名单。
  type: z.enum(QUESTION_TYPES).optional(),
  answer: z.string().min(1).max(20000).optional(),
  content: z.string().min(1).max(20000).optional(),
  // 未传 = 保持原值；显式 null = 清空选项（无选项题）。两端都收，避免把 null 选项重写成假数组。
  options: z.union([
    z.array(z.object({ label: z.string(), text: z.string() })).max(10),
    z.null(),
  ]).optional().transform((arr) => arr === null ? null : arr?.map(({ label, text }) => ({ label, text }))),
  explanation: z.string().max(20000).optional(),
  approach: z.string().max(20000).optional()
    .refine((s) => !/!\[[^\]]*\]\((?!\/uploads\/|https?:\/\/|data:)[^)]+\)/i.test(s ?? ''),
      { message: 'approach 不允许相对路径图片' }),
  // 私有资料（material_text）：只属本题，不做同卷同步；null / 空白 = 清空。
  // 上限 20000 对齐其它正文字段，避免超出 questions.material_text TEXT 列容量。
  materialText: z.union([z.string().max(20000), z.null()]).optional(),
  // 知识点：1–3 个本学科知识点 id（整体替换 primary 关联）。
  knowledgePointIds: z.array(z.number().int().positive()).min(1).max(3).optional(),
  // 中考模型（仅数学）：大类 + 模型（非模型驱动类 model 可为 ''）；[] = 清空全部并锁定人工决定。
  modelTags: z.array(z.object({
    category: z.string().min(1).max(32),
    model: z.string().max(64).default(''),
  })).max(MAX_MODEL_TAGS).optional(),
  confirmedSource: z.literal(true),
  note: z.string().max(255).optional(),
});

const CATEGORY_BY_CODE = new Map(MODEL_TAG_CATEGORIES.map((c) => [c.category, c]));

export interface NormalizedModelTag {
  category: string;
  categoryName: string;
  model: string;
  modelName: string;
}

/**
 * 校验并归一化人工提交的模型标签：枚举合法、模型驱动类必须有具体模型、
 * 最多 2 个大类 / 3 个标签；同一大类同时给「仅大类」和具体模型时丢掉仅大类那一行。
 * 非法输入抛 400/1001（不静默丢弃）。
 */
export function normalizeManualModelTags(
  raw: Array<{ category: string; model: string }>,
): NormalizedModelTag[] {
  const merged = new Map<string, NormalizedModelTag>();
  for (const item of raw) {
    const category = CATEGORY_BY_CODE.get(item.category);
    if (!category) {
      throw new BadRequestException({ code: 1001, message: `未知模型大类：${item.category}` });
    }
    const modelCode = (item.model ?? '').trim();
    if (category.modelDriven && !modelCode) {
      throw new BadRequestException({
        code: 1001,
        message: `「${category.categoryName}」必须选择具体模型`,
      });
    }
    let modelName = '';
    if (modelCode) {
      const found = category.models.find((m) => m.model === modelCode);
      if (!found) {
        throw new BadRequestException({
          code: 1001,
          message: `「${category.categoryName}」下没有模型：${modelCode}`,
        });
      }
      modelName = found.modelName;
    }
    const key = `${category.category}|${modelCode}`;
    if (!merged.has(key)) {
      merged.set(key, {
        category: category.category,
        categoryName: category.categoryName,
        model: modelCode,
        modelName,
      });
    }
  }
  const hasConcrete = new Set(
    [...merged.values()].filter((t) => t.model).map((t) => t.category),
  );
  const tags = [...merged.values()].filter((t) => t.model || !hasConcrete.has(t.category));
  const categories = new Set(tags.map((t) => t.category));
  if (tags.length > MAX_MODEL_TAGS) {
    throw new BadRequestException({
      code: 1001, message: `模型标签最多 ${MAX_MODEL_TAGS} 个`,
    });
  }
  if (categories.size > MAX_MODEL_TAG_CATEGORIES) {
    throw new BadRequestException({
      code: 1001, message: `模型标签最多 ${MAX_MODEL_TAG_CATEGORIES} 个大类`,
    });
  }
  // 稳定顺序：大类按枚举顺序、模型按枚举顺序
  const catIndex = new Map(MODEL_TAG_CATEGORIES.map((c, i) => [c.category, i]));
  return tags.sort((a, b) => {
    const ca = catIndex.get(a.category) ?? 0;
    const cb = catIndex.get(b.category) ?? 0;
    if (ca !== cb) return ca - cb;
    return a.model.localeCompare(b.model);
  });
}

type UpdateQuestionDto = z.output<typeof UpdateQuestionSchema>;

/** 裸 ZodError 会被全局过滤器兜成 500/5000，客户端入参错误必须转 400/1001。 */
export function parseBody<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw new BadRequestException({ code: 1001, message: `入参校验失败：${detail}` });
  }
  return parsed.data;
}

const FIVE_FIELDS = ['answer', 'content', 'options', 'explanation', 'approach'] as const;
/** 只认教研上传的绝对 URL（spec §8.3/§8.5）：非 research 的 /uploads/ 图不在清理权限内。 */
const RESEARCH_URL_RE = /!\[[^\]]*\]\((\/uploads\/research\/[^)\s]+)\)/g;

function collectUrls(value: string | null | undefined): string[] {
  if (typeof value !== 'string') return [];
  return Array.from(value.matchAll(RESEARCH_URL_RE), (m) => m[1]);
}

/** DB 里 options 是 JSON 字符串或 NULL；审计快照记解析后的数组/null，和 afterJson 同形状。 */
function parseStoredOptions(raw: string | null | undefined): unknown {
  if (raw == null || raw === '') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface PreparedQuestionUpdate {
  changed: Record<string, string | null>;
  changedFields: string[];
  markVerified: boolean;
  kpChanged: boolean;
  nextKpIds?: number[];
  kpBefore?: number[];
  modelChanged: boolean;
  nextModelTags?: NormalizedModelTag[];
  modelBefore?: Array<{ category: string; model: string }>;
  beforeJson: Record<string, unknown>;
  afterJson: Record<string, unknown>;
  changedAll: string[];
  removedUrls: string[];
  tagChanges?: QuestionTagChanges;
  note: string | null;
  old: QuestionRow;
}

/**
 * 解析并校验题目更新入参，计算变更集/标签变更/图片差集/审计快照。
 * 供 PATCH /api/research/questions/:id 与写时复制 PUT .../questions/:questionId 共用。
 */
export async function prepareQuestionUpdate(
  repo: ResearchQuestionsRepository,
  id: number,
  raw: unknown,
): Promise<PreparedQuestionUpdate> {
  const dto: UpdateQuestionDto = parseBody(UpdateQuestionSchema, raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new BadRequestException({ code: 1001, message: '题目 id 必须是正整数' });
  }
  const old = await repo.findById(id);
  if (!old) {
    throw new NotFoundException(`题目不存在：${id}`);
  }

  // 1. 仅保留与旧值不同的字段；options 序列化后比较（DB 里是 JSON 字符串，剥 isCorrect）。
  //    null 落库为 SQL NULL 而不是字符串 "null"；未传时整个字段不进 changed。
  const changed: Record<string, string | null> = {};
  for (const k of ['type', 'answer', 'content', 'explanation', 'approach'] as const) {
    const next = dto[k];
    if (next !== undefined && next !== (old[k] ?? undefined)) {
      changed[k] = next;
    }
  }
  if (dto.options !== undefined) {
    const serialized = dto.options === null ? null : JSON.stringify(dto.options);
    if (serialized !== old.options) {
      changed.options = serialized;
    }
  }
  if (dto.materialText !== undefined) {
    // null / 全空白都落 SQL NULL：清空私有资料不应该留下只有空格的行。
    const next = dto.materialText?.trim() ? dto.materialText : null;
    if (next !== (old.material_text ?? null)) {
      changed.material_text = next;
    }
  }

  // 知识点：1–3 个、必须属于本题学科；整体替换 primary 关联。
  let kpChanged = false;
  let nextKpIds: number[] | undefined;
  let kpBefore: number[] | undefined;
  if (dto.knowledgePointIds !== undefined) {
    const ids = [...new Set(dto.knowledgePointIds)].sort((a, b) => a - b);
    if (ids.length !== dto.knowledgePointIds.length) {
      throw new BadRequestException({ code: 1001, message: '知识点不能重复' });
    }
    const valid = await repo.findValidKnowledgePointIds(Number(old.subject_id), ids);
    if (valid.length !== ids.length) {
      throw new BadRequestException({
        code: 1001, message: '知识点不存在或不属于本学科',
      });
    }
    const before = (await repo.findKnowledgePointIds(id))
      .slice().sort((a, b) => a - b);
    if (before.length !== ids.length || before.some((v, i) => v !== ids[i])) {
      kpChanged = true;
      nextKpIds = ids;
      kpBefore = before;
    }
  }

  // 中考模型：仅数学；人工修改后整体写入 source='manual'、confidence=1.00。
  let modelChanged = false;
  let nextModelTags: NormalizedModelTag[] | undefined;
  let modelBefore: Array<{ category: string; model: string }> | undefined;
  if (dto.modelTags !== undefined) {
    if (Number(old.subject_id) !== MODEL_TAG_SUBJECT_ID_MATH) {
      throw new BadRequestException({ code: 1001, message: '中考模型仅数学题可编辑' });
    }
    const next = normalizeManualModelTags(dto.modelTags);
    const before = await repo.findModelTags(id);
    const key = (t: { category: string; model: string }) => `${t.category}|${t.model}`;
    const beforeKeys = before.map(key).sort();
    const nextKeys = next.map(key).sort();
    if (beforeKeys.length !== nextKeys.length || beforeKeys.some((v, i) => v !== nextKeys[i])) {
      modelChanged = true;
      nextModelTags = next;
      modelBefore = before;
    }
  }

  const changedFields = Object.keys(changed);
  if (changedFields.length === 0 && !kpChanged && !modelChanged) {
    throw new BadRequestException({ code: 1001, message: '无变更字段' });
  }

  // 2. 图片差集：旧五字段 + 私有资料 URL − 新五字段 + 私有资料 URL
  //    （私有资料里也可能有教研上传的图，删字时必须能触发清理）。
  const oldUrls = new Set([
    ...FIVE_FIELDS.flatMap((k) => collectUrls(old[k])),
    ...collectUrls(old.material_text),
  ]);
  const nextMaterialText = changed.material_text !== undefined ? changed.material_text : old.material_text;
  const newUrls = new Set([
    ...FIVE_FIELDS.flatMap((k) => collectUrls(changed[k] ?? old[k])),
    ...collectUrls(nextMaterialText),
  ]);
  const removedUrls = [...oldUrls].filter((url) => !newUrls.has(url));

  // 3. 审计快照（只含变更字段；options 记解析后的数组/null）。
  const beforeJson: Record<string, unknown> = {};
  const afterJson: Record<string, unknown> = {};
  for (const k of changedFields) {
    beforeJson[k] = k === 'options'
      ? parseStoredOptions(old.options)
      : ((old as unknown as Record<string, unknown>)[k] ?? null);
    afterJson[k] = k === 'options' ? dto.options : changed[k];
  }
  if (kpChanged) {
    beforeJson.knowledgePointIds = kpBefore;
    afterJson.knowledgePointIds = nextKpIds;
  }
  if (modelChanged) {
    beforeJson.modelTags = modelBefore?.map((t) => ({ category: t.category, model: t.model }));
    afterJson.modelTags = nextModelTags?.map((t) => ({ category: t.category, model: t.model }));
  }
  const changedAll = [
    ...changedFields,
    ...(kpChanged ? ['knowledgePointIds'] : []),
    ...(modelChanged ? ['modelTags'] : []),
  ];
  const markVerified = Object.prototype.hasOwnProperty.call(changed, 'answer');
  const tagChanges: QuestionTagChanges | undefined = (kpChanged || modelChanged)
    ? {
      ...(kpChanged ? { knowledgePointIds: nextKpIds } : {}),
      ...(modelChanged ? { modelTags: nextModelTags } : {}),
    }
    : undefined;

  return {
    changed, changedFields, markVerified,
    kpChanged, nextKpIds, kpBefore,
    modelChanged, nextModelTags, modelBefore,
    beforeJson, afterJson, changedAll, removedUrls,
    tagChanges, note: dto.note ?? null, old,
  };
}

export interface UpdateQuestionResult {
  question: { id: number; answerVerified: boolean } & Record<string, unknown>;
  changedFields: string[];
  deletedImages: number;
}

/**
 * 教研题目更正：只改题型 + 五字段 + 按需置 answer_verified=1，审计同事务，绝不回填历史数据。
 * 图片文件删除在 DB commit 之后，失败只记日志（spec §8.5 第 4 步）。
 */
@Injectable()
export class ResearchQuestionsService {
  private readonly logger = new Logger(ResearchQuestionsService.name);

  constructor(
    private readonly repo: ResearchQuestionsRepository,
    private readonly images: ResearchImagesService,
  ) {}

  /** 教研编辑抽屉的可选项：本学科知识点 + 数学模型大类/模型（非数学返回空模型数组）。 */
  async tagOptions(subjectId: number): Promise<{
    knowledgePoints: Array<{ id: number; name: string; parentKpId: number | null }>;
    modelTagCategories: Array<{
      category: string;
      categoryName: string;
      modelDriven: boolean;
      models: Array<{ model: string; modelName: string }>;
    }>;
  }> {
    if (!Number.isInteger(subjectId) || subjectId <= 0) {
      throw new BadRequestException({ code: 1001, message: 'subjectId 必须是正整数' });
    }
    const knowledgePoints = await this.repo.findKnowledgePointOptions(subjectId);
    return {
      knowledgePoints,
      modelTagCategories: subjectId === MODEL_TAG_SUBJECT_ID_MATH
        ? MODEL_TAG_CATEGORIES.map((c) => ({
          category: c.category,
          categoryName: c.categoryName,
          modelDriven: c.modelDriven,
          models: c.models.map((m) => ({ model: m.model, modelName: m.modelName })),
        }))
        : [],
    };
  }

  async update(id: number, raw: unknown, user: AuditActor): Promise<UpdateQuestionResult> {
    const prepared = await prepareQuestionUpdate(this.repo, id, raw);
    const audit: AuditEntry = {
      actorId: user.sub,
      actorRole: user.role,
      actorName: user.name ?? null,
      action: 'question.update',
      targetType: 'question',
      targetId: id,
      paperId: await this.repo.findPaperIdByQuestion(id),
      beforeJson: prepared.beforeJson,
      afterJson: prepared.afterJson,
      note: prepared.note,
    };

    // 同一事务写题目 + 标签 + 审计；审计失败整单回滚，题目不变。
    if (prepared.tagChanges) {
      await this.repo.updateWithAudit(
        id, prepared.changed, prepared.markVerified, audit, prepared.tagChanges,
      );
    } else {
      await this.repo.updateWithAudit(id, prepared.changed, prepared.markVerified, audit);
    }

    // commit 后清理磁盘图片（失败只记日志，不回滚 DB）。
    let deleted = 0;
    try {
      const cleanup = await this.images.cleanupUnreferenced(prepared.removedUrls, user);
      deleted = cleanup.deleted;
    } catch (err) {
      this.logger.warn(`research 图片清理失败：${String(err)}`);
    }

    // answerVerified 取实际值：本次改 answer→true；否则沿用旧题标记（不写死 true）。
    const answerVerified = prepared.markVerified ? true : Number(prepared.old.answer_verified) === 1;
    const question = { id, answerVerified } as UpdateQuestionResult['question'];
    for (const k of prepared.changedFields) {
      question[k] = prepared.afterJson[k];
    }
    if (prepared.kpChanged) question.knowledgePointIds = prepared.nextKpIds;
    if (prepared.modelChanged) {
      question.modelTags = prepared.afterJson.modelTags;
    }
    return { question, changedFields: prepared.changedAll, deletedImages: deleted };
  }
}
