import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { QuestionsRepository } from '../../database/repositories/questions.repo.js';
import type { QuestionRow } from '../../database/repositories/types.js';
import {
  ExplanationCapability,
  ExplanationStreamError,
  SUBJECT_LABELS,
} from '../../ai-core/capabilities/explanation.capability.js';
import type { Subject } from '../../ai-core/types.js';
import { subjectCodeOf } from '../../common/subject-config.js';
import { MaterialDocService } from '../practice/material-doc.service.js';
import { parseQuestionOptions } from '../practice/explanation-cache.service.js';

export { ExplanationStreamError };

export type ExplanationModelMode = 'local' | 'cloud';
export type ExplanationStreamSseEvent =
  | { type: 'meta'; mode: ExplanationModelMode; modelKey: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'content'; delta: string }
  | { type: 'done'; questionId: number; explanation: string; approach: string | null }
  | { type: 'error'; code: 'local_unavailable' | 'cloud_unavailable' | 'generation_interrupted'; message: string };

export type PreparedExplanationStream =
  | { kind: 'done'; payload: { questionId: number; explanation: string; approach: string | null } }
  | {
      kind: 'stream';
      questionId: number;
      studentId: number;
      mode: ExplanationModelMode;
      question: QuestionRow;
      derivedSubject: string;
      /** 语文专属解析模板（记叙文 / 非连续性文本）；通用题级解析，可写回共享缓存。 */
      explanationTemplate?: 'chinese_narrative' | 'chinese_non_continuous' | 'chinese_argumentative';
      release: () => void;
    };

type StreamPrepared = Extract<PreparedExplanationStream, { kind: 'stream' }>;

/** 每学生同时最多 1 条在途解析生成（仅统计进入模型调用的请求）。 */
export const MAX_ACTIVE_PER_STUDENT = 1;
/** 频控滑动窗口长度。 */
export const RATE_WINDOW_MS = 10 * 60_000;
/** 每学生窗口内最多发起次数（local/cloud 都计）。 */
export const MAX_STARTS_PER_WINDOW = 10;
/** answer 达到该长度直接当解析直写，不调模型（与缓存路径口径一致）。 */
export const LONG_ANSWER_MIN_LEN = 100;

const ROUTE_SUBJECTS: Record<string, Subject> = {
  math: 'math',
  chinese: 'chinese',
  english: 'english',
  physics: 'physics',
  chemistry: 'chemistry',
  politics: 'politics',
};

/** 判断异常是否为 abort（fetch/undici 原生 AbortError 或 code=ABORT_ERR）。 */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string };
  return e.name === 'AbortError' || e.code === 'ABORT_ERR';
}

function makeAbortError(): Error {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * 按需解析流式生成：SSE 端点（POST /api/training/questions/:questionId/explanation/stream）。
 *
 * 免费路径优先：已有解析 / 长答案短路直接 done 返回，不调模型、不占 in-flight、不计频控；
 * 只有真正要进入模型调用的请求才登记同题 in-flight、每学生并发、10 分钟滑动窗口频控。
 * 单实例内存限流（同 ExplanationCacheService 口径）。
 */
@Injectable()
export class ExplanationStreamService {
  private readonly inFlight = new Map<number, { mode: ExplanationModelMode; startedAt: number; token: symbol }>();
  private readonly activeByStudent = new Map<number, number>();
  private readonly startsByStudent = new Map<number, number[]>();

  constructor(
    private readonly questionsRepo: QuestionsRepository,
    private readonly capability: ExplanationCapability,
    // 素材库文章读取（整篇材料题）：可选，未提供时退化为只用题内 material_text。
    @Optional() private readonly materialDoc?: MaterialDocService,
  ) {}

  async prepare(input: {
    questionId: number;
    studentId: number;
    mode: ExplanationModelMode;
  }): Promise<PreparedExplanationStream> {
    const { questionId, studentId, mode } = input;
    const q = await this.questionsRepo.findById(questionId);
    if (!q) {
      throw new NotFoundException({ code: 4004, message: '题目不存在' });
    }
    if (!q.answer?.trim()) {
      throw new BadRequestException({ code: 1001, message: '该题暂无参考答案' });
    }
    if (q.explanation?.trim()) {
      return {
        kind: 'done',
        payload: {
          questionId,
          explanation: q.explanation.trim(),
          approach: q.approach?.trim() || null,
        },
      };
    }
    // 语文阅读（记叙文 / 非连续性文本 / 议论文）：需要按题型公式生成专属解析，不能用长答案短路把参考答案直接当解析返回。
    const derivedSubject = subjectCodeOf(q.subject_id);
    let explanationTemplate: 'chinese_narrative' | 'chinese_non_continuous' | 'chinese_argumentative' | undefined;
    if (derivedSubject === 'chinese') {
      try {
        const genre = await this.questionsRepo.findPassageGenre(q.material_url);
        if (genre === 'narrative') explanationTemplate = 'chinese_narrative';
        else if (genre === 'non_continuous') explanationTemplate = 'chinese_non_continuous';
        else if (genre === 'argumentative') explanationTemplate = 'chinese_argumentative';
      } catch {
        explanationTemplate = undefined;
      }
    }
    if (!explanationTemplate && q.answer.length >= LONG_ANSWER_MIN_LEN) {
      await this.questionsRepo.updateExplanation(q.id, q.answer);
      return {
        kind: 'done',
        payload: {
          questionId,
          explanation: q.answer,
          approach: q.approach?.trim() || null,
        },
      };
    }
    if (this.inFlight.has(questionId)) {
      throw new ConflictException({ code: 1001, message: '该题解析正在生成中，请稍后再试' });
    }
    const active = this.activeByStudent.get(studentId) ?? 0;
    if (active >= MAX_ACTIVE_PER_STUDENT) {
      throw new ConflictException({ code: 1001, message: '请先停止当前解析生成' });
    }
    const now = Date.now();
    const starts = (this.startsByStudent.get(studentId) ?? [])
      .filter((t) => t > now - RATE_WINDOW_MS);
    if (starts.length === 0) this.startsByStudent.delete(studentId);
    else this.startsByStudent.set(studentId, starts);
    if (starts.length >= MAX_STARTS_PER_WINDOW) {
      throw new HttpException({ code: 1001, message: '生成过于频繁，请稍后再试' }, 429);
    }

    const inFlightToken = Symbol(`explanation-stream:${questionId}:${studentId}`);
    this.inFlight.set(questionId, { mode, startedAt: now, token: inFlightToken });
    this.activeByStudent.set(studentId, active + 1);
    starts.push(now);
    this.startsByStudent.set(studentId, starts);

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      // 只清本次登记的项（防止极端情况下误删后来者）。
      if (this.inFlight.get(questionId)?.token === inFlightToken) {
        this.inFlight.delete(questionId);
      }
      const cur = this.activeByStudent.get(studentId) ?? 0;
      if (cur <= 1) this.activeByStudent.delete(studentId);
      else this.activeByStudent.set(studentId, cur - 1);
      // starts 窗口保留：停止/重新生成仍算一次已发起的生成。
    };

    return {
      kind: 'stream',
      questionId,
      studentId,
      mode,
      question: q,
      derivedSubject,
      ...(explanationTemplate ? { explanationTemplate } : {}),
      release,
    };
  }

  async *generate(
    prepared: StreamPrepared,
    signal?: AbortSignal,
  ): AsyncGenerator<ExplanationStreamSseEvent> {
    if (signal?.aborted) throw makeAbortError();
    const q = prepared.question;
    let subjectCode: string | null = null;
    try {
      subjectCode = await this.questionsRepo.findSubjectCode(prepared.questionId);
    } catch {
      subjectCode = null;
    }
    const code = subjectCode?.trim() || prepared.derivedSubject || 'math';
    const subject = ROUTE_SUBJECTS[code] ?? 'math';

    try {
      // 材料读取失败也走统一的 generation_interrupted 包装（不裸抛）。
      const docText = await this.materialDoc?.getText(q.material_url ?? null);
      if (signal?.aborted) throw makeAbortError();
      const material = [docText, q.material_text].filter(Boolean).join('\n\n') || null;

      const request = {
        mode: 'solution' as const,
        studentId: '',
        subject,
        subjectLabel: SUBJECT_LABELS[code],
        question: {
          content: q.content,
          answer: q.answer ?? undefined,
          options: parseQuestionOptions(q.options),
          material,
          fullScore: q.full_score ?? null,
        },
        wrongAnswer: '',
        ...(prepared.explanationTemplate ? { explanationTemplate: prepared.explanationTemplate } : {}),
        knowledgePoint: { id: '', name: '' },
      };

      for await (const d of this.capability.streamByMode(request, { mode: prepared.mode, signal })) {
        if (d.type === 'meta') {
          yield { type: 'meta', mode: d.mode, modelKey: d.modelKey };
        } else if (d.type === 'reasoning') {
          yield { type: 'reasoning', delta: d.delta };
        } else if (d.type === 'content') {
          yield { type: 'content', delta: d.delta };
        } else if (d.type === 'finish') {
          const finalText = d.content.trim();
          if (!finalText) {
            throw new ExplanationStreamError('generation_interrupted', '生成结果为空，请重试');
          }
          if (signal?.aborted) throw makeAbortError();
          const fresh = await this.questionsRepo.findById(prepared.questionId);
          // 重读期间客户端可能已断开/停止：abort 必须不写库。
          if (signal?.aborted) throw makeAbortError();
          if (fresh?.explanation?.trim()) {
            yield {
              type: 'done',
              questionId: prepared.questionId,
              explanation: fresh.explanation.trim(),
              approach: fresh.approach?.trim() || null,
            };
            return;
          }
          await this.questionsRepo.updateExplanation(prepared.questionId, finalText);
          yield {
            type: 'done',
            questionId: prepared.questionId,
            explanation: finalText,
            approach: fresh?.approach?.trim() || null,
          };
          return;
        }
      }
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      if (err instanceof ExplanationStreamError) throw err;
      throw new ExplanationStreamError('generation_interrupted', '生成中断，请重试');
    }
  }
}
