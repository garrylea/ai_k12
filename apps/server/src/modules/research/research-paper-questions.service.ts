import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import {
  ResearchQuestionsRepository,
  type CreateQuestionTxInput,
  type ReferenceQuestionsTxResult,
  type RemoveQuestionTxOutcome,
} from '../../database/repositories/research-questions.repo.js';
import type { AuditActor } from '../../database/repositories/content-audit.repo.js';
import { QUESTION_TYPES } from '../../common/question-types.js';
import { MAX_MODEL_TAGS, MODEL_TAG_SUBJECT_ID_MATH } from '../../common/model-tags.js';
import { ResearchImagesService } from './research-images.service.js';
import {
  normalizeManualModelTags,
  parseBody,
} from './research-questions.service.js';

const OptionsSchema = z.array(
  z.object({ label: z.string(), text: z.string() }),
).min(1).max(10);

/** 新建题目：字段与编辑一致，题号必填；选项可空；知识点 1–3 个可选。 */
export const CreateQuestionSchema = z.object({
  questionNo: z.number().int().min(1).max(9999),
  type: z.enum(QUESTION_TYPES),
  content: z.string().min(1).max(20000),
  options: z.union([OptionsSchema, z.null()]).optional()
    .transform((arr) => arr === null ? null : arr?.map(({ label, text }) => ({ label, text }))),
  answer: z.string().min(1).max(20000),
  explanation: z.string().max(20000).optional(),
  approach: z.string().max(20000).optional()
    .refine((s) => !/!\[[^\]]*\]\((?!\/uploads\/|https?:\/\/|data:)[^)]+\)/i.test(s ?? ''),
      { message: 'approach 不允许相对路径图片' }),
  materialText: z.union([z.string().max(20000), z.null()]).optional(),
  knowledgePointIds: z.array(z.number().int().positive()).min(1).max(3).optional(),
  modelTags: z.array(z.object({
    category: z.string().min(1).max(32),
    model: z.string().max(64).default(''),
  })).max(MAX_MODEL_TAGS).optional(),
  confirmedSource: z.literal(true),
  note: z.string().max(255).optional(),
});

export const ReferenceQuestionsSchema = z.object({
  questionIds: z.array(z.number().int().positive()).min(1).max(100)
    .superRefine((ids, ctx) => {
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '题目 id 不能重复' });
      }
    }),
});

type CreateQuestionDto = z.output<typeof CreateQuestionSchema>;
type ReferenceQuestionsDto = z.output<typeof ReferenceQuestionsSchema>;

function nullableText(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * 教研试卷内题目增删与跨卷引用：
 * - create：新建 questions 行并挂进本卷，事务写 question.create 审计；
 * - reference：把其它试卷的题目关联到本卷，不复制题目，事务写 paper.question_add 审计；
 * - remove：解除本卷关联；独占且无引用的题物理删除，commit 后清理 research 图片，事务写 question.delete 审计。
 */
@Injectable()
export class ResearchPaperQuestionsService {
  private readonly logger = new Logger(ResearchPaperQuestionsService.name);

  constructor(
    private readonly repo: ResearchQuestionsRepository,
    private readonly images: ResearchImagesService,
  ) {}

  async create(
    paperId: number,
    raw: unknown,
    actor: AuditActor,
  ): Promise<{ questionId: number; questionNo: number }> {
    this.assertPaperId(paperId);
    const dto: CreateQuestionDto = parseBody(CreateQuestionSchema, raw);
    const paper = await this.repo.findPaperContext(paperId);
    if (!paper) {
      throw new NotFoundException(`试卷不存在：${paperId}`);
    }

    let knowledgePointIds: number[] = [];
    if (dto.knowledgePointIds !== undefined) {
      const ids = [...new Set(dto.knowledgePointIds)].sort((a, b) => a - b);
      if (ids.length !== dto.knowledgePointIds.length) {
        throw new BadRequestException({ code: 1001, message: '知识点不能重复' });
      }
      const valid = await this.repo.findValidKnowledgePointIds(paper.subjectId, ids);
      if (valid.length !== ids.length) {
        throw new BadRequestException({ code: 1001, message: '知识点不存在或不属于本学科' });
      }
      knowledgePointIds = ids;
    }

    let modelTags: CreateQuestionTxInput['modelTags'];
    if (dto.modelTags !== undefined) {
      if (paper.subjectId !== MODEL_TAG_SUBJECT_ID_MATH) {
        throw new BadRequestException({ code: 1001, message: '中考模型仅数学题可编辑' });
      }
      modelTags = normalizeManualModelTags(dto.modelTags);
    }

    const input: CreateQuestionTxInput = {
      paperId,
      questionNo: dto.questionNo,
      type: dto.type,
      content: dto.content,
      options: dto.options == null ? null : JSON.stringify(dto.options),
      answer: dto.answer,
      explanation: nullableText(dto.explanation),
      approach: nullableText(dto.approach),
      materialText: nullableText(dto.materialText),
      knowledgePointIds,
      modelTags,
      note: dto.note ?? null,
      actor,
    };
    const res = await this.repo.createQuestionWithPaper(input);
    if (!res) {
      throw new NotFoundException(`试卷不存在：${paperId}`);
    }
    return { questionId: res.questionId, questionNo: dto.questionNo };
  }

  async reference(
    paperId: number,
    raw: unknown,
    actor: AuditActor,
  ): Promise<ReferenceQuestionsTxResult> {
    this.assertPaperId(paperId);
    const dto: ReferenceQuestionsDto = parseBody(ReferenceQuestionsSchema, raw);
    const res = await this.repo.referenceQuestionsWithPaper(paperId, dto.questionIds, actor);
    if (!res) {
      throw new NotFoundException(`试卷不存在：${paperId}`);
    }
    return res;
  }

  async remove(
    paperId: number,
    questionId: number,
    actor: AuditActor,
  ): Promise<{
    paperId: number;
    questionId: number;
    deletedQuestion: boolean;
    retainedReason: 'shared' | 'referenced' | null;
    deletedImages: number;
  }> {
    this.assertPaperId(paperId);
    if (!Number.isInteger(questionId) || questionId <= 0) {
      throw new BadRequestException({ code: 1001, message: '题目 id 必须是正整数' });
    }
    const outcome: RemoveQuestionTxOutcome = await this.repo.removeQuestionFromPaper(
      paperId, questionId, actor,
    );
    if (!outcome.ok) {
      if (outcome.reason === 'paper_not_found') {
        throw new NotFoundException(`试卷不存在：${paperId}`);
      }
      throw new NotFoundException('题目不在本卷');
    }

    let deletedImages = 0;
    if (outcome.deletedQuestion && outcome.deletedImageUrls.length > 0) {
      try {
        const cleanup = await this.images.cleanupUnreferenced(outcome.deletedImageUrls, actor);
        deletedImages = cleanup.deleted;
      } catch (err) {
        this.logger.warn(`删除题目后图片清理失败：${String(err)}`);
      }
    }
    return {
      paperId,
      questionId,
      deletedQuestion: outcome.deletedQuestion,
      retainedReason: outcome.retainedReason,
      deletedImages,
    };
  }

  private assertPaperId(paperId: number): void {
    if (!Number.isInteger(paperId) || paperId <= 0) {
      throw new BadRequestException({ code: 1001, message: '试卷 id 必须是正整数' });
    }
  }
}
