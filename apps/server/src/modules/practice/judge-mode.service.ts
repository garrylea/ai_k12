import { Injectable, Logger, Optional } from '@nestjs/common';
import { LocalModelProbe } from '../../ai-core/infra/local-model-probe.js';
import { getModelConfigRegistry, ModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';
import { subjectCodeOf } from '../../common/subject-config.js';
import {
  StudentSettingsRepository,
  type CloudJudgeConsent,
} from '../../database/repositories/student-settings.repo.js';

export type JudgeMode = 'local' | 'cloud' | 'self_assess';

export interface JudgeModeStatus {
  mode: JudgeMode;
  localAvailable: boolean;
  cloudConfigured: boolean;
  /** 模型条目不存在时为 null；是否可用以 `cloudConfigured` 为准。 */
  cloudModelKey: string | null;
  consent: CloudJudgeConsent;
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
    private readonly settingsRepo: StudentSettingsRepository,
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

  async status(studentId: number, subjectId: number): Promise<JudgeModeStatus> {
    const route = this.routeModels(subjectId);
    const [localAvailable, consentResult] = await Promise.all([
      this.probeLocal(route.localBaseUrl),
      this.readConsentSafe(studentId),
    ]);
    const { consent, readFailed } = consentResult;
    // 提醒弹窗的目的：本地模型没开时提醒用户去开、避免误用云端产生费用。
    // 因此**每次本地离线 + 云端已配置都会提醒**，与上次同意状态无关；
    // consent 只决定用户在弹窗里选择后走云端还是自评。
    const needsConsent = !localAvailable && route.cloudConfigured;
    const mode: JudgeMode = localAvailable
      ? 'local'
      : !readFailed && route.cloudConfigured && consent === 'allowed'
        ? 'cloud'
        : 'self_assess';
    return {
      mode,
      localAvailable,
      cloudConfigured: route.cloudConfigured,
      cloudModelKey: route.cloudModelKey,
      consent,
      needsConsent,
    };
  }

  /** 判题前解析：会话降级优先于实时探测。 */
  async resolve(studentId: number, subjectId: number, sessionKey?: string | null): Promise<JudgeModeStatus> {
    const status = await this.status(studentId, subjectId);
    const degraded = sessionKey ? this.getDegraded(sessionKey) : null;
    if (degraded === 'self_assess') return { ...status, mode: 'self_assess' };
    if (degraded === 'cloud') {
      // 降级到云端仍必须满足当前同意；管理员重置为 denied/unasked 后不得继续用云端。
      return { ...status, mode: status.cloudConfigured && status.consent === 'allowed' ? 'cloud' : 'self_assess' };
    }
    return status;
  }

  /** 本地失败后是否允许改用云端：必须已同意且该学科配置了云端模型。读取失败按不允许。 */
  async cloudAllowed(studentId: number, subjectId: number): Promise<boolean> {
    const route = this.routeModels(subjectId);
    if (!route.cloudConfigured) return false;
    const { consent, readFailed } = await this.readConsentSafe(studentId);
    return !readFailed && consent === 'allowed';
  }

  /**
 * 同意读取失败：按 unasked 处理、模式按自评；
 * 但提醒弹窗只看「本地离线 + 云端已配置」，与 consent 读取是否成功无关（用户仍需要被提醒去开本地）。
 */
  private async readConsentSafe(
    studentId: number,
  ): Promise<{ consent: CloudJudgeConsent; readFailed: boolean }> {
    try {
      return { consent: await this.settingsRepo.getCloudJudgeConsent(studentId), readFailed: false };
    } catch (err) {
      this.logger.warn(`read cloud_judge_consent failed (student=${studentId}): ${err}`);
      return { consent: 'unasked', readFailed: true };
    }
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

  async setConsent(studentId: number, consent: 'allowed' | 'denied'): Promise<void> {
    await this.settingsRepo.setCloudJudgeConsent(studentId, consent);
    // 用户可能在弹窗出现后才启动本地模型：清掉探测缓存，让下一次判题重新探测本地。
    // 本地优先的逻辑不变——本地一旦可用，即使 consent=allowed 也走本地。
    this.probe.invalidate();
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