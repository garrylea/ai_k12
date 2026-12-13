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
  private readonly registry: ModelConfigRegistry;
  private readonly degraded = new Map<string, { mode: 'cloud' | 'self_assess'; expiresAt: number }>();

  constructor(
    private readonly settingsRepo: StudentSettingsRepository,
    @Optional() probeIn?: LocalModelProbe,
    @Optional() registryIn?: ModelConfigRegistry,
  ) {
    this.probe = probeIn ?? new LocalModelProbe();
    this.registry = registryIn ?? getModelConfigRegistry() ?? new ModelConfigRegistry();
  }

  async status(studentId: number, subjectId: number): Promise<JudgeModeStatus> {
    const route = this.routeModels(subjectId);
    const localAvailable = route.localBaseUrl
      ? await this.probe.isAvailable(route.localBaseUrl)
      : false;
    // 同意读取失败：按 unasked 处理但**不弹窗**、本题按自评（spec §11 失败安全）。
    // 注意不能简单 catch 成 unasked 就完事——那样 needsConsent 会变 true 反而弹窗。
    let consent: CloudJudgeConsent = 'unasked';
    let readFailed = false;
    try {
      consent = await this.settingsRepo.getCloudJudgeConsent(studentId);
    } catch (err) {
      readFailed = true;
      this.logger.warn(`read cloud_judge_consent failed (student=${studentId}): ${err}`);
    }
    const needsConsent = !localAvailable && route.cloudConfigured && consent === 'unasked' && !readFailed;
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
      return { ...status, mode: status.cloudConfigured ? 'cloud' : 'self_assess' };
    }
    return status;
  }

  /** 本地失败后是否允许改用云端：必须已同意且该学科配置了云端模型。读取失败按不允许。 */
  async cloudAllowed(studentId: number, subjectId: number): Promise<boolean> {
    const route = this.routeModels(subjectId);
    if (!route.cloudConfigured) return false;
    try {
      return (await this.settingsRepo.getCloudJudgeConsent(studentId)) === 'allowed';
    } catch (err) {
      this.logger.warn(`read cloud_judge_consent failed (student=${studentId}): ${err}`);
      return false;
    }
  }

  async setConsent(studentId: number, consent: 'allowed' | 'denied'): Promise<void> {
    await this.settingsRepo.setCloudJudgeConsent(studentId, consent);
  }

  markDegraded(sessionKey: string | null | undefined, mode: 'cloud' | 'self_assess'): void {
    if (!sessionKey) return;
    this.degraded.set(sessionKey, { mode, expiresAt: Date.now() + DEGRADE_TTL_MS });
  }

  invalidateLocal(): void {
    this.probe.invalidate();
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
    const snap = this.registry.getSnapshot();
    const subject = subjectCodeOf(subjectId);
    const rules = snap.routes['judgment'] ?? [];
    const rule = rules.find((r) => r.subject === subject) ?? rules.find((r) => r.subject === '*');

    const pick = (key: string | null | undefined) =>
      key ? (snap.models[key] as { provider?: string; baseUrl?: string; apiKey?: string } | undefined) : undefined;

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