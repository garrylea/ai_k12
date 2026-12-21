import type { ContentPart, ExplanationRequest, RoutedModel } from '../types.js';
import { timeoutConfig } from '../config.js';
import { ModelRouter } from '../infra/model-router.js';
import { getModelConfigRegistry } from '../infra/model-config-registry.js';
import { PromptBuilder } from '../infra/prompt-builder.js';
import { ModelClient, LLAMA_CPP_NO_THINKING_BODY } from '../infra/model-client/index.js';
import { ResponseParser } from '../infra/response-parser.js';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface ExplanationResponse {
  content: string;
  mode: 'error_analysis' | 'knowledge_retry' | 'solution';
  reasoning?: string;                // thinking(reasoning_content) for frontend display
}

export interface ExplanationCapabilityDeps {
  modelClient?: ModelClient;
}

export type ExplanationStreamDelta =
  | { type: 'meta'; mode: 'local' | 'cloud'; modelKey: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'content'; delta: string }
  | { type: 'finish'; content: string; finishReason?: string };

export class ExplanationStreamError extends Error {
  constructor(
    public readonly code: 'local_unavailable' | 'cloud_unavailable' | 'generation_interrupted',
    message: string,
  ) {
    super(message);
    this.name = 'ExplanationStreamError';
  }
}

/** 提示词里的角色名。2026-11-01 起物化道各自成档，不再共用数学。 */
export const SUBJECT_LABELS: Record<string, string> = {
  math: '数学',
  chinese: '语文',
  english: '英语',
  physics: '物理',
  chemistry: '化学',
  politics: '道德与法治',
};

export class ExplanationCapability {
  private promptBuilder: PromptBuilder;
  private modelClient: ModelClient;
  private responseParser = new ResponseParser();

  constructor(deps?: ExplanationCapabilityDeps) {
    this.promptBuilder = new PromptBuilder(resolve(__dirname, '../prompts'));
    this.modelClient = deps?.modelClient ?? new ModelClient();
  }

  private getRouter(): ModelRouter {
    return new ModelRouter(getModelConfigRegistry());
  }

  private resolveModelByKey(modelKey: string, request: ExplanationRequest): RoutedModel {
    const cfg = getModelConfigRegistry()?.getSnapshot().models[modelKey]
      ?? this.getRouter().getModel(modelKey);
    if (!cfg) throw new Error(`model ${modelKey} not configured`);
    return { ...cfg, scene: 'explanation', subject: request.subject, modelKey };
  }

  private async buildPrompt(request: ExplanationRequest) {
    // errorHistory is passed as a real array (not JSON.stringified) so the
    // knowledge-retry template's {{#errorHistory}}...{{/errorHistory}} section
    // iterates over each entry, resolving {{question}}/{{wrongAnswer}}/{{attempts}}
    // per item. A JSON string would render the section once with garbage.
    const customVariables: Record<string, unknown> = {
      wrongAnswer: request.wrongAnswer,
      subjectLabel: request.subjectLabel ?? SUBJECT_LABELS[request.subject] ?? '',
      score: request.question.fullScore != null ? `${request.question.fullScore} 分` : '未提供',
    };
    if (request.errorHistory) {
      customVariables.errorHistory = request.errorHistory;
    }

    const promptResult = await this.promptBuilder.build({
      capability: 'explanation',
      subject: request.subject,
      mode: request.mode,
      explanationTemplate: request.explanationTemplate,
      context: {
        student: { grade: '', gradeLevel: '' },
        question: request.question,
        studentAnswer: request.wrongAnswer,
        knowledgePoint: request.knowledgePoint,
        userMessage: request.mode === 'error_analysis' ? '帮我分析错因' : request.mode === 'knowledge_retry' ? '帮我重新讲解这个知识点' : '生成标准题解',
        customVariables,
      },
    });
    const images = request.images ?? [];
    if (images.length === 0) return promptResult;
    const messages = promptResult.messages.map((m) => ({ ...m }));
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
    return { ...promptResult, messages };
  }

  async explain(request: ExplanationRequest, opts?: { modelKey?: string }): Promise<ExplanationResponse> {
    const promptResult = await this.buildPrompt(request);
    let primary: RoutedModel;
    let fallback: RoutedModel | undefined;
    if (opts?.modelKey) {
      // 显式指定模型（如缓存路径钉死 local）不经过云端路由，也不做路由 fallback。
      primary = this.resolveModelByKey(opts.modelKey, request);
      fallback = undefined;
    } else {
      const routeResult = this.getRouter().route({
        scene: 'explanation',
        subject: request.subject,
      });
      primary = routeResult.primary;
      fallback = routeResult.fallback;
    }

    const timeout = timeoutConfig.timeout.explanation ?? timeoutConfig.timeout.default;
    const callOnce = async (model: RoutedModel): Promise<ExplanationResponse> => {
      const chatResponse = await this.modelClient.chat({
        model,
        messages: promptResult.messages,
        timeout,
        // 题目级缓存：生成一次、全生命周期复用、所有学生共享，**不属任何学生**。
        // 显式传 null 压掉 ALS 兜底——该调用来自进程内队列，drain 时可能继承到
        // 别的学生的请求上下文，那样会把这次调用错记到那个学生头上。
        // （scene 由 router 打标为 'explanation'，不必在这里重复。）
        meta: { studentId: null, capability: 'explanation' },
        // 本地 llama.cpp 只认 chat_template_kwargs 关 thinking；不关时难题思考可吃满
        // maxOutputTokens（4096）导致正文为空（实测 Q2 几何题）。
        ...(model.provider === 'local' ? { extraBody: LLAMA_CPP_NO_THINKING_BODY } : {}),
      });

      const parsed = this.responseParser.parse({
        rawContent: chatResponse.content,
        mode: 'text',
      });

      return {
        content: parsed.rawText ?? chatResponse.content,
        reasoning: chatResponse.reasoningContent,
        mode: request.mode,
      };
    };

    try {
      return await callOnce(primary);
    } catch (err) {
      if (!fallback) throw err;
      return await callOnce(fallback);
    }
  }

  async *streamByMode(
    request: ExplanationRequest,
    opts: { mode: 'local' | 'cloud'; signal?: AbortSignal },
  ): AsyncGenerator<ExplanationStreamDelta> {
    const promptResult = await this.buildPrompt(request);
    const router = this.getRouter();
    // 候选模型解析延迟到每个候选的 try 内：模型缺失/停用时按模式映射为
    // local_unavailable / cloud_unavailable，而不是冒出裸 Error 被上层当成中断。
    const candidates: Array<{ mode: 'local' | 'cloud'; resolve: () => RoutedModel }> = [];
    if (opts.mode === 'local') {
      candidates.push({ mode: 'local', resolve: () => this.resolveModelByKey('local', request) });
    } else {
      let route: ReturnType<ModelRouter['route']>;
      try {
        route = router.route({ scene: 'explanation', subject: request.subject });
      } catch {
        throw new ExplanationStreamError('cloud_unavailable', '目前云端模型不可用，请联系运营人员！');
      }
      const keys: string[] = [];
      const primaryKey = route.primary?.modelKey;
      if (primaryKey) keys.push(primaryKey);
      const fallbackKey = route.fallback?.modelKey;
      if (fallbackKey && fallbackKey !== primaryKey) keys.push(fallbackKey);
      if (keys.length === 0) {
        throw new ExplanationStreamError('cloud_unavailable', '目前云端模型不可用，请联系运营人员！');
      }
      for (const key of keys) {
        candidates.push({ mode: 'cloud', resolve: () => this.resolveModelByKey(key, request) });
      }
    }
    const timeout = timeoutConfig.timeout.explanation ?? timeoutConfig.timeout.default;
    for (let i = 0; i < candidates.length; i++) {
      const { mode, resolve } = candidates[i];
      let emitted = false;
      try {
        const model = resolve();
        yield { type: 'meta', mode, modelKey: model.modelKey ?? '' };
        const chunks = this.modelClient.streamChat({
          model,
          messages: promptResult.messages,
          timeout,
          signal: opts.signal,
          meta: { studentId: null, capability: 'explanation' },
          ...(model.provider === 'local' ? { extraBody: LLAMA_CPP_NO_THINKING_BODY } : {}),
        });
        let content = '';
        let finishReason: string | undefined;
        for await (const chunk of chunks) {
          if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
          if (chunk.reasoningContent) {
            emitted = true;
            yield { type: 'reasoning', delta: chunk.reasoningContent };
          }
          if (chunk.content) {
            emitted = true;
            content += chunk.content;
            yield { type: 'content', delta: chunk.content };
          }
          if (chunk.finishReason) finishReason = chunk.finishReason;
        }
        yield { type: 'finish', content, finishReason };
        return;
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        if (emitted) throw new ExplanationStreamError('generation_interrupted', '生成中断，请重试');
        if (i === candidates.length - 1) {
          throw mode === 'local'
            ? new ExplanationStreamError('local_unavailable', '本地模型不可用')
            : new ExplanationStreamError('cloud_unavailable', '目前云端模型不可用，请联系运营人员！');
        }
      }
    }
  }
}
