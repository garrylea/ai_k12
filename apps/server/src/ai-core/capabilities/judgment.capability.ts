import { z } from 'zod';
import type { ChatMessage, ContentPart, JudgmentRequest, JudgmentResult, RouteResult, RoutedModel, PromptBuildResult } from '../types.js';
import { timeoutConfig } from '../config.js';
import { ModelRouter } from '../infra/model-router.js';
import { getModelConfigRegistry } from '../infra/model-config-registry.js';
import { PromptBuilder } from '../infra/prompt-builder.js';
import { ModelClient, LLAMA_CPP_NO_THINKING_BODY } from '../infra/model-client/index.js';
import { ResponseParser } from '../infra/response-parser.js';
import { SUBJECT_LABELS } from './explanation.capability.js';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const JudgmentResultSchema = z.object({
  isCorrect: z.boolean(),
  analysis: z.string().nullable().optional(),
  errorType: z.enum(['logic', 'calculation', 'format', 'missing']).nullable().optional(),
  // 道法简答题按标准答案采分点逐点核对（仅 politics+short_answer 模板输出；其它学科/题型为 undefined）
  hitPoints: z.array(z.string()).nullable().optional(),
  missingPoints: z.array(z.string()).nullable().optional(),
  wrongPoints: z.array(z.string()).nullable().optional(),
});

export interface JudgmentCapabilityDeps {
  modelClient?: ModelClient;
  /** 可测性：测试注入 mock router，避免依赖全局 ModelConfigRegistry / YAML。 */
  modelRouter?: ModelRouter;
}

export interface JudgmentOptions {
  /** auto=按路由 primary→fallback；local=只用本地；cloud=只用云端。 */
  prefer?: 'auto' | 'local' | 'cloud';
  /**
   * 是否允许 capability 内部自动走 fallback。默认仅 auto 为 true；
   * local/cloud 默认 false，避免未经同意的云端回退。训练/考试链路可显式传 false，
   * 由 judge-core 编排。
   */
  allowFallback?: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class JudgmentCapability {
  private readonly modelRouterOverride?: ModelRouter;
  private promptBuilder: PromptBuilder;
  private modelClient: ModelClient;
  private responseParser = new ResponseParser();

  constructor(deps?: JudgmentCapabilityDeps) {
    // Nest 先构造 provider、后跑 ConfigModule.onModuleInit；构造期取注册表会永久回落 YAML。
    // 因此 router 在调用期解析（见 judge）。
    this.modelRouterOverride = deps?.modelRouter;
    this.promptBuilder = new PromptBuilder(resolve(__dirname, '../prompts'));
    this.modelClient = deps?.modelClient ?? new ModelClient();
  }

  async judge(request: JudgmentRequest, options: JudgmentOptions = {}): Promise<JudgmentResult> {
    const router = this.modelRouterOverride ?? new ModelRouter(getModelConfigRegistry());
    const routeResult = router.route({
      scene: 'judgment',
      subject: request.subject,
    });
    const { primary, fallback } = this.pickModels(routeResult, options, request.subject);

    const promptResult = await this.promptBuilder.build({
      capability: 'judgment',
      subject: request.subject,
      questionType: request.questionType,
      context: {
        student: { grade: '', gradeLevel: '' },
        question: {
          content: request.questionContent,
          answer: request.standardAnswer,
          rubric: request.reference,
          // 数学参考思路（仅参考，不是唯一解法）；模板用 {{#question.approach}} 条件渲染
          approach: request.approach ?? null,
          // 2026-11-02：材料随题进 prompt（模板用 {{#question.material}} 条件渲染，空则不出现）
          material: request.material ?? null,
        },
        studentAnswer: request.studentAnswer,
        userMessage: '请判断对错',
        customVariables: { subjectLabel: SUBJECT_LABELS[request.subject] ?? '' },
      },
    });

    const images = request.images ?? [];
    const messages: ChatMessage[] = promptResult.messages.map((m) => ({ ...m }));
    if (images.length > 0) {
      const last = messages[messages.length - 1];
      if (last) {
        const parts: ContentPart[] = [];
        if (typeof last.content === 'string' && last.content) parts.push({ type: 'text', text: last.content });
        for (const img of images) {
          parts.push({ type: 'text', text: `【${img.label}】` });
          parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
        }
        last.content = parts;
      }
    }
    const buildResult: PromptBuildResult = { ...promptResult, messages };

    // primary 任何失败 -> 回退 fallback 一次；allowFallback=false 时不回退
    // （训练/考试链路由 judge-core 编排）。
    try {
      return await this.callModel(primary, buildResult);
    } catch (primaryErr) {
      if (!fallback) throw primaryErr;
      try {
        return await this.callModel(fallback, buildResult);
      } catch (fallbackErr) {
        throw new Error(
          `Judgment failed: primary(${primary.modelId})=${errorMessage(primaryErr)}; ` +
          `fallback(${fallback.modelId})=${errorMessage(fallbackErr)}`,
        );
      }
    }
  }

  /**
   * 路由里没有 judgment 学科的 local 条目时（语文/英语路由待 Task 9 补），
   * 回落到全局 `models.local`——与 JudgeModeService 的兜底口径一致。
   */
  private globalLocalModel(subject: JudgmentRequest['subject']): RoutedModel | null {
    const model = getModelConfigRegistry()?.getSnapshot().models['local'];
    return model ? { ...model, scene: 'judgment', subject, modelKey: 'local' } : null;
  }

  private pickModels(
    routeResult: RouteResult,
    options: JudgmentOptions,
    subject: JudgmentRequest['subject'],
  ): { primary: RoutedModel; fallback?: RoutedModel } {
    const prefer = options.prefer ?? 'auto';
    const allowFallback = options.allowFallback ?? (prefer === 'auto');
    const isLocal = (m: RoutedModel) => m.provider === 'local';
    // 模型被提升/降级换位时要归一化 fallback 标记：账本按 isFallbackEntry 记
    // llm_call_logs.is_fallback，换位后仍带旧标记会让云端判题被误记为 fallback。
    const asPrimary = (m: RoutedModel): RoutedModel => {
      const { isFallbackEntry, ...rest } = m;
      return rest;
    };
    const asFallback = (m: RoutedModel): RoutedModel => ({ ...m, isFallbackEntry: true });
    if (prefer === 'auto') {
      return {
        primary: asPrimary(routeResult.primary),
        fallback: allowFallback && routeResult.fallback ? asFallback(routeResult.fallback) : undefined,
      };
    }
    if (prefer === 'local') {
      const local = [routeResult.primary, routeResult.fallback]
        .find((m): m is RoutedModel => !!m && isLocal(m)) ?? this.globalLocalModel(subject);
      if (!local) throw new Error('judgment: no local model configured');
      const cloud = [routeResult.primary, routeResult.fallback].find((m): m is RoutedModel => !!m && !isLocal(m));
      return { primary: asPrimary(local), fallback: allowFallback && cloud ? asFallback(cloud) : undefined };
    }
    const cloud = [routeResult.primary, routeResult.fallback].find((m): m is RoutedModel => !!m && !isLocal(m));
    if (!cloud) throw new Error('judgment: no cloud model configured');
    return { primary: asPrimary(cloud), fallback: undefined };
  }

  private async callModel(model: RoutedModel, promptResult: PromptBuildResult): Promise<JudgmentResult> {
    const chatResponse = await this.modelClient.chat({
      model,
      messages: promptResult.messages,
      responseFormat: 'json_object',
      thinking: false,
      timeout: timeoutConfig.timeout.judgment ?? timeoutConfig.timeout.default,
      // 本地 llama.cpp 只认 chat_template_kwargs 关 thinking（thinking:false 对其无效）；
      // 不关思考时复杂证明题可思考数十秒才出结果。只对本地 provider 下发，云端保持原行为。
      ...(model.provider === 'local' ? { extraBody: LLAMA_CPP_NO_THINKING_BODY } : {}),
    });

    const parseResult = this.responseParser.parse<JudgmentResult>({
      rawContent: chatResponse.content,
      mode: 'json',
      schema: JudgmentResultSchema,
    });

    if (!parseResult.success || !parseResult.data) {
      throw new Error(`Judgment parse failed: ${parseResult.errors?.join(', ')}`);
    }

    return { ...parseResult.data, reasoning: chatResponse.reasoningContent };
  }
}
