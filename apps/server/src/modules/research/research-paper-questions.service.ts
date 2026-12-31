import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  ResearchQuestionsRepository,
  type CreateQuestionTxInput,
  type PaperQuestionTxOutcome,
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
  prepareQuestionUpdate,
} from './research-questions.service.js';

const OptionsSchema = z.array(
  z.object({ label: z.string(), text: z.string() }),
).min(1).max(10);

/** 新建题目：字段与编辑一致，题号必填；选项可空；知识点 1–3 个可选。 */
export const CreateQuestionSchema = z.object({
  questionNo: z.number().int().min(1).max(9999),
  type: z.enum(QUESTION_TYPES),
  content: z.string().min(1).max(50000),
  options: z.union([OptionsSchema, z.null()]).optional()
    .transform((arr) => arr === null ? null : arr?.map(({ label, text }) => ({ label, text }))),
  answer: z.string().min(1).max(50000),
  explanation: z.string().max(50000).optional(),
  approach: z.string().max(50000).optional()
    .refine((s) => !/!\[[^\]]*\]\((?!\/uploads\/|https?:\/\/|data:)[^)]+\)/i.test(s ?? ''),
      { message: 'approach 不允许相对路径图片' }),
  materialText: z.union([z.string().max(50000), z.null()]).optional(),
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

  /**
   * 写时复制编辑：共享题保存自动克隆为本卷副本并应用变更（原题不变），独占题原地更新；
   * 共享分支受在途会话门禁（409/4202）约束；commit 后清理被移除的 research 图。
   */
  async update(
    paperId: number,
    questionId: number,
    raw: unknown,
    actor: AuditActor,
  ): Promise<{
    questionId: number;
    cloned: boolean;
    question: { id: number; answerVerified: boolean } & Record<string, unknown>;
    changedFields: string[];
    deletedImages: number;
  }> {
    this.assertPaperId(paperId);
    this.assertQuestionId(questionId);
    const { sharedEditMode } = parseBody(
      z.object({
        sharedEditMode: z.enum(['clone', 'update_original']).optional(),
      }),
      raw,
    );
    const prepared = await prepareQuestionUpdate(this.repo, questionId, raw);
    const outcome = await this.repo.updateQuestionInPaperWithAudit({
      paperId,
      questionId,
      fields: prepared.changed,
      markVerified: prepared.markVerified,
      tagChanges: prepared.tagChanges,
      sharedEditMode: sharedEditMode ?? 'clone',
      audit: {
        actor,
        note: prepared.note,
        beforeJson: prepared.beforeJson,
        afterJson: prepared.afterJson,
      },
    });
    if (!outcome.ok) {
      throw this.outcomeError(outcome.reason, paperId);
    }

    let deletedImages = 0;
    if (prepared.removedUrls.length > 0) {
      try {
        const cleanup = await this.images.cleanupUnreferenced(prepared.removedUrls, actor);
        deletedImages = cleanup.deleted;
      } catch (err) {
        this.logger.warn(`写时复制编辑后图片清理失败：${String(err)}`);
      }
    }

    const answerVerified = outcome.cloned
      ? true
      : (prepared.markVerified ? true : Number(prepared.old.answer_verified) === 1);
    const question = { id: outcome.questionId, answerVerified } as {
      id: number; answerVerified: boolean;
    } & Record<string, unknown>;
    for (const k of prepared.changedFields) {
      question[k] = prepared.afterJson[k];
    }
    if (prepared.kpChanged) question.knowledgePointIds = prepared.nextKpIds;
    if (prepared.modelChanged) question.modelTags = prepared.afterJson.modelTags;

    return {
      questionId: outcome.questionId,
      cloned: outcome.cloned,
      question,
      changedFields: prepared.changedAll,
      deletedImages,
    };
  }

  /** 单题、幂等的纯克隆（共享资料保存前置）：非共享返回 cloned=false。 */
  async fork(
    paperId: number,
    questionId: number,
    actor: AuditActor,
  ): Promise<{ questionId: number; cloned: boolean }> {
    this.assertPaperId(paperId);
    this.assertQuestionId(questionId);
    const outcome: PaperQuestionTxOutcome = await this.repo.forkQuestionInPaper(
      paperId, questionId, actor,
    );
    if (!outcome.ok) {
      throw this.outcomeError(outcome.reason, paperId);
    }
    return { questionId: outcome.questionId, cloned: outcome.cloned };
  }

  private outcomeError(
    reason: 'paper_not_found' | 'link_not_found' | 'question_not_found' | 'in_flight_sessions',
    paperId: number,
  ): Error {
    if (reason === 'paper_not_found') return new NotFoundException(`试卷不存在：${paperId}`);
    if (reason === 'link_not_found') return new NotFoundException('题目不在本卷');
    if (reason === 'question_not_found') return new NotFoundException('题目不存在');
    return new ConflictException({
      code: 4202,
      message: '本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试',
    });
  }

  private assertQuestionId(questionId: number): void {
    if (!Number.isInteger(questionId) || questionId <= 0) {
      throw new BadRequestException({ code: 1001, message: '题目 id 必须是正整数' });
    }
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
  }> {    this.assertPaperId(paperId);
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
