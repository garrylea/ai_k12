import { Injectable, Logger, Optional } from '@nestjs/common';
import { LocalModelProbe } from '../../ai-core/infra/local-model-probe.js';
import { getModelConfigRegistry, ModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';
import { subjectCodeOf } from '../../common/subject-config.js';
import type { JudgeConsent } from '../../common/utils/judge-consent.util.js';

export type JudgeMode = 'local' | 'cloud' | 'self_assess';

export interface JudgeModeStatus {
  mode: JudgeMode;
  localAvailable: boolean;
  cloudConfigured: boolean;
  /** 模型条目不存在时为 null；是否可用以 `cloudConfigured` 为准。 */
  cloudModelKey: string | null;
  /** 准备阶段只关心「本地是否离线 + 云端是否已配置」，同意随每次请求携带。 */
  needsConsent: boolean;
}

interface RouteModels {
  localBaseUrl: string | null;
  cloudModelKey: string | null;
  cloudConfigured: boolean;
}

/** 会话级降级 TTL：覆盖考试最长 300 分钟。 */
const DEGRADE_TTL_MS = 6 * 60 * 60 * 1000;

@Injectable()
export class JudgeModeService {
  private readonly logger = new Logger(JudgeModeService.name);
  private readonly probe: LocalModelProbe;
  private readonly registryIn?: ModelConfigRegistry;
  private yamlFallback?: ModelConfigRegistry;
  private readonly warnedMissingRoute = new Set<string>();
  private readonly degraded = new Map<string, { mode: 'cloud' | 'self_assess'; expiresAt: number }>();

  constructor(
    @Optional() probeIn?: LocalModelProbe,
    @Optional() registryIn?: ModelConfigRegistry,
  ) {
    this.probe = probeIn ?? new LocalModelProbe();
    this.registryIn = registryIn;
  }

  /**
   * 运行时注册表必须在**调用时**取：ConfigModule.onModuleInit 才 setModelConfigRegistry，
   * 而 Nest 先构造全部 provider 再跑 onModuleInit。构造时取会永远拿到 undefined 并回落
   * YAML，导致 DB/后台配置的 judgment 路由被忽略。
   */
  private getRegistry(): ModelConfigRegistry {
    return this.registryIn
      ?? getModelConfigRegistry()
      ?? (this.yamlFallback ??= new ModelConfigRegistry());
  }

  /**
   * 准备阶段状态：只探测本地、说明云端是否可用，不读取/决定同意。
   * `needsConsent` 每次本地离线 + 云端已配置都为 true（提醒用户去开本地）。
   */
  async status(subjectId: number, opts?: { forceProbe?: boolean }): Promise<JudgeModeStatus> {
    const route = this.routeModels(subjectId);
    // 用户可能在弹窗出现后才启动本地模型：前端选择后带 refresh=1 调用本方法，
    // 清掉探测缓存重新探测，确保下一次判题立刻走本地（而不是继续吃离线缓存）。
    if (opts?.forceProbe) this.probe.invalidate();
    const localAvailable = await this.probeLocal(route.localBaseUrl);
    return {
      mode: localAvailable ? 'local' : 'self_assess',
      localAvailable,
      cloudConfigured: route.cloudConfigured,
      cloudModelKey: route.cloudModelKey,
      needsConsent: !localAvailable && route.cloudConfigured,
    };
  }

  /** 判题前解析：会话降级优先于实时探测；是否走云端由本次请求携带的 consent 决定。 */
  async resolve(
    subjectId: number,
    sessionKey?: string | null,
    consent?: JudgeConsent,
  ): Promise<JudgeModeStatus> {
    const status = await this.status(subjectId);
    const degraded = sessionKey ? this.getDegraded(sessionKey) : null;
    if (degraded === 'self_assess') return { ...status, mode: 'self_assess' };
    if (degraded === 'cloud') {
      // 降级到云端仍必须满足本次请求的同意；未同意一律自评。
      return { ...status, mode: status.cloudConfigured && consent === 'allowed' ? 'cloud' : 'self_assess' };
    }
    // 本地优先；本地离线时只有云端已配置且本次同意才走云端。
    if (status.mode === 'local') return status;
    return { ...status, mode: status.cloudConfigured && consent === 'allowed' ? 'cloud' : 'self_assess' };
  }

  /** 本地失败后是否允许改用云端：必须本次已同意且该学科配置了云端模型。 */
  async cloudAllowed(subjectId: number, consent?: JudgeConsent): Promise<boolean> {
    return this.routeModels(subjectId).cloudConfigured && consent === 'allowed';
  }

  /** 探测失败一律按离线，不让注入 probe 的意外异常打断 status。 */
  private async probeLocal(baseUrl: string | null): Promise<boolean> {
    if (!baseUrl) return false;
    try {
      return await this.probe.isAvailable(baseUrl);
    } catch (err) {
      this.logger.warn(`local probe failed (baseUrl=${baseUrl}): ${err}`);
      return false;
    }
  }

  markDegraded(sessionKey: string | null | undefined, mode: 'cloud' | 'self_assess'): void {
    if (!sessionKey) return;
    this.degraded.set(sessionKey, { mode, expiresAt: Date.now() + DEGRADE_TTL_MS });
  }

  invalidateLocal(subjectId?: number): void {
    const baseUrl = subjectId != null ? this.routeModels(subjectId).localBaseUrl : null;
    if (baseUrl) this.probe.markOffline(baseUrl);
    else this.probe.invalidate();
  }

  private getDegraded(sessionKey: string): 'cloud' | 'self_assess' | null {
    const hit = this.degraded.get(sessionKey);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      this.degraded.delete(sessionKey);
      return null;
    }
    return hit.mode;
  }

  /**
   * 判定该学科的本地/云端模型：
   * - 路由存在：primary/fallback 中第一个 local 为本地；第一个非 local 为云端；
   *   两者都是 local（或 fallback 为空）= 显式本地 only，云端未配置。
   * - 路由缺失：默认路由 primary 作云端；全局 models.local 作本地。
   */
  private routeModels(subjectId: number): RouteModels {
    const snap = this.getRegistry().getSnapshot();
    const subject = subjectCodeOf(subjectId);
    const rules = snap.routes['judgment'] ?? [];
    const rule = rules.find((r) => r.subject === subject) ?? rules.find((r) => r.subject === '*');

    const pick = (key: string | null | undefined) => (key ? snap.models[key] : undefined);

    let localKey: string | null = null;
    let cloudKey: string | null = null;

    if (rule) {
      const keys = [rule.primary, rule.fallback ?? null].filter((k): k is string => !!k);
      for (const key of keys) {
        const model = pick(key);
        if (!model) continue;
        if (model.provider === 'local') localKey ??= key;
        else cloudKey ??= key;
      }
    } else {
      if (!this.warnedMissingRoute.has(subject)) {
        this.warnedMissingRoute.add(subject);
        this.logger.warn(`judgment route missing for subject=${subject}; falling back to default cloud model`);
      }
      const defaultModel = pick(snap.default.primary);
      if (defaultModel && defaultModel.provider !== 'local') cloudKey = snap.default.primary;
      if (snap.models['local']) localKey = 'local';
    }
    if (!localKey && snap.models['local']) localKey = 'local';

    const localModel = pick(localKey);
    const cloudModel = pick(cloudKey);
    return {
      localBaseUrl: localModel?.baseUrl ?? null,
      cloudModelKey: cloudModel ? cloudKey : null,
      cloudConfigured: !!cloudModel && !!cloudModel.baseUrl && !!cloudModel.apiKey,
    };
  }
}