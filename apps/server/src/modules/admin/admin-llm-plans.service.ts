import { ConflictException, Injectable, NotFoundException, HttpException } from '@nestjs/common';
import {
  LlmPlansRepository,
  type LlmPlanCreateInput,
  type LlmPlanModel,
  type LlmPlanPatch,
  type LlmPlanWithModel,
} from '../../database/repositories/llm-plans.repo.js';

export const LLM_PLAN_PROTOCOLS = ['openai', 'anthropic', 'custom'] as const;
export const LLM_PLAN_PROVIDER_TYPES = ['openai', 'qwen', 'kimi', 'deepseek', 'local', 'anthropic'] as const;

const VALIDATE_TIMEOUT_MS = 15_000;

function maskKey(key: string): string {
  return key.length > 8 ? `${key.slice(0, 3)}***${key.slice(-3)}` : '***';
}

function apiErrorMessage(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

/**
 * 打标模型套餐（llm_plans + llm_plan_models）后台维护。
 * 注意：该表**只服务** label_model_tags.py；ai-core 场景路由仍读旧 llm_models。
 */
@Injectable()
export class AdminLlmPlansService {
  constructor(private repo: LlmPlansRepository) {}

  async list() {
    const plans = await this.repo.listAll();
    return {
      plans: plans.map((p) => {
        const { apiKey, ...rest } = p;
        return { ...rest, apiKeyMasked: maskKey(apiKey) };
      }),
      protocols: [...LLM_PLAN_PROTOCOLS],
      providerTypes: [...LLM_PLAN_PROVIDER_TYPES],
    };
  }

  private assertProtocol(protocol: string): void {
    if (!(LLM_PLAN_PROTOCOLS as readonly string[]).includes(protocol)) {
      throw new ConflictException({ code: 1001, message: '协议不合法（openai/anthropic/custom）' });
    }
  }

  private assertProviderType(providerType: string): void {
    if (!(LLM_PLAN_PROVIDER_TYPES as readonly string[]).includes(providerType)) {
      throw new ConflictException({ code: 1001, message: '客户端适配器类型不合法' });
    }
  }

  async create(dto: LlmPlanCreateInput): Promise<void> {
    this.assertProtocol(dto.protocol);
    this.assertProviderType(dto.providerType);
    if (await this.repo.findByKey(dto.planKey)) {
      throw new ConflictException({ code: 1004, message: 'planKey 已存在' });
    }
    await this.repo.create(dto);
  }

  async update(planKey: string, patch: LlmPlanPatch): Promise<void> {
    if (patch.protocol !== undefined) this.assertProtocol(patch.protocol);
    if (patch.providerType !== undefined) this.assertProviderType(patch.providerType);
    if (!(await this.repo.findByKey(planKey))) {
      throw new NotFoundException({ code: 1002, message: '套餐不存在' });
    }
    const { apiKey, ...rest } = patch;
    await this.repo.update(planKey, apiKey === '' || apiKey === undefined ? rest : patch);
  }

  async setEnabled(planKey: string, enabled: boolean): Promise<void> {
    if (!(await this.repo.findByKey(planKey))) {
      throw new NotFoundException({ code: 1002, message: '套餐不存在' });
    }
    await this.repo.setEnabled(planKey, enabled);
  }

  async remove(planKey: string): Promise<void> {
    if (!(await this.repo.findByKey(planKey))) {
      throw new NotFoundException({ code: 1002, message: '套餐不存在' });
    }
    await this.repo.remove(planKey);
  }

  async addModel(planKey: string, dto: { modelId: string; modelKey?: string | null }): Promise<void> {
    const plan = await this.repo.findByKey(planKey);
    if (!plan) throw new NotFoundException({ code: 1002, message: '套餐不存在' });
    if (await this.repo.findModelByPlanAndModelId(plan.id, dto.modelId)) {
      throw new ConflictException({ code: 1004, message: '该套餐下已有同名模型' });
    }
    await this.repo.addModel(plan.id, dto.modelId, dto.modelKey ?? null);
  }

  private async findScopedModel(planKey: string, id: number): Promise<LlmPlanWithModel> {
    const found = await this.repo.findModelById(id);
    if (!found || found.planKey !== planKey) {
      throw new NotFoundException({ code: 1002, message: '模型不存在' });
    }
    return found;
  }

  async updateModel(planKey: string, id: number, patch: { modelKey?: string | null; isEnabled?: boolean }): Promise<void> {
    await this.findScopedModel(planKey, id);
    await this.repo.updateModel(id, patch);
  }

  async removeModel(planKey: string, id: number): Promise<void> {
    await this.findScopedModel(planKey, id);
    await this.repo.removeModel(id);
  }

  async setDefault(planKey: string, id: number): Promise<void> {
    await this.findScopedModel(planKey, id);
    if (!(await this.repo.setDefault(id))) {
      throw new NotFoundException({ code: 1002, message: '模型不存在' });
    }
  }

  /** 真发一次最小 chat 请求探活（不落库）；失败 502/1009，message 带上游错误。 */
  async setLabelDefault(planKey: string, id: number): Promise<void> {
    await this.findScopedModel(planKey, id);
    if (!(await this.repo.setLabelDefault(id))) {
      throw new NotFoundException({ code: 1002, message: '模型不存在' });
    }
  }

  async validateModel(planKey: string, id: number) {
    const found = await this.findScopedModel(planKey, id);
    if (found.protocol === 'custom') {
      throw new HttpException({ code: 1001, message: 'custom 协议暂不支持可用性测试' }, 400);
    }
    const t0 = Date.now();
    try {
      const sample = found.protocol === 'anthropic'
        ? await this.callAnthropic(found)
        : await this.callOpenAi(found);
      const latencyMs = Date.now() - t0;
      try { await this.repo.updateModelTest(id, true, sample); } catch { /* 健康记录失败不影响探活结果 */ }
      return { ok: true, latencyMs, sample };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const msg = err instanceof Error && err.name === 'AbortError'
        ? `探活超时（${VALIDATE_TIMEOUT_MS / 1000}s）`
        : apiErrorMessage(err);
      try { await this.repo.updateModelTest(id, false, msg); } catch { /* same */ }
      throw new HttpException({ code: 1009, message: `连通失败: ${msg}` }, 502);
    }
  }

  private async callOpenAi(found: LlmPlanWithModel): Promise<string> {
    const base = found.baseUrl.replace(/\/+$/, '');
    const root = base.endsWith('/v1') ? base : `${base}/v1`;
    const res = await this.fetchWithTimeout(`${root}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${found.apiKey}`,
      },
      body: JSON.stringify({
        model: found.model.modelId,
        messages: [{ role: 'user', content: '1+1=? 只回答数字' }],
        max_tokens: 16,
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    let data: { choices?: Array<{ message?: { content?: string | null } }> };
    try { data = JSON.parse(text); } catch { throw new Error('响应不是 JSON'); }
    const content = data.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content.slice(0, 50) : '';
  }

  private async callAnthropic(found: LlmPlanWithModel): Promise<string> {
    const base = found.baseUrl.replace(/\/+$/, '');
    const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
    const res = await this.fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${found.apiKey}`,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: found.model.modelId,
        max_tokens: 16,
        messages: [{ role: 'user', content: '1+1=? 只回答数字' }],
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    let data: { content?: Array<{ type?: string; text?: string }> };
    try { data = JSON.parse(text); } catch { throw new Error('响应不是 JSON'); }
    const content = (data.content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
    return content.slice(0, 50);
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VALIDATE_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

export type AdminLlmPlanModel = LlmPlanModel;
