import { describe, expect, it, vi } from 'vitest';
import { JudgeModeService } from './judge-mode.service.js';
import { getModelConfigRegistry, setModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';

const local = { provider: 'local', modelId: 'Qwen3.8-27B', baseUrl: 'http://local:12345', apiKey: 'x' };
const qwen = { provider: 'qwen', modelId: 'qwen3.8-max', baseUrl: 'https://qwen', apiKey: 'sk-q' };

function registryWith(routes: any[], models: Record<string, any>, defaultKey = 'qwen3.8-max') {
  return { getSnapshot: () => ({ models, routes: { judgment: routes }, default: { primary: defaultKey, fallback: null } }) } as any;
}

function make(opts: {
  localOk?: boolean;
  consent?: 'unasked' | 'allowed' | 'denied';
  consentReadFails?: boolean;
  routes?: any[];
  models?: Record<string, any>;
}) {
  const probe = {
    isAvailable: vi.fn().mockResolvedValue(opts.localOk ?? false),
    invalidate: vi.fn(),
    markOffline: vi.fn(),
  };
  const settingsRepo = {
    getCloudJudgeConsent: vi.fn().mockImplementation(() =>
      opts.consentReadFails
        ? Promise.reject(new Error('db down'))
        : Promise.resolve(opts.consent ?? 'unasked')),
    setCloudJudgeConsent: vi.fn().mockResolvedValue(undefined),
  };
  const registry = registryWith(
    opts.routes ?? [{ subject: 'math', primary: 'local', fallback: 'qwen3.8-max' }],
    opts.models ?? { local, 'qwen3.8-max': qwen },
  );
  const svc = new JudgeModeService(settingsRepo as any, probe as any, registry as any);
  return { svc, probe, settingsRepo };
}

describe('JudgeModeService', () => {
  it('本地在线 -> local，不问云端', async () => {
    const { svc } = make({ localOk: true, consent: 'unasked' });
    const r = await svc.status(1, 1);
    expect(r.mode).toBe('local');
    expect(r.needsConsent).toBe(false);
  });

  it('本地离线 + 云端已配置 + 未表态 -> 弹窗 + self_assess', async () => {
    const { svc } = make({ localOk: false, consent: 'unasked' });
    const r = await svc.status(1, 1);
    expect(r.cloudConfigured).toBe(true);
    expect(r.cloudModelKey).toBe('qwen3.8-max');
    expect(r.needsConsent).toBe(true);
    expect(r.mode).toBe('self_assess');
  });

  it('本地离线 + 同意 -> cloud，但每次仍提醒（提醒与 consent 无关）', async () => {
    const { svc } = make({ localOk: false, consent: 'allowed' });
    const r = await svc.status(1, 1);
    expect(r.mode).toBe('cloud');
    expect(r.needsConsent).toBe(true);
  });

  it('本地离线 + 拒绝 -> self_assess，但每次仍提醒', async () => {
    const { svc } = make({ localOk: false, consent: 'denied' });
    const r = await svc.status(1, 1);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(true);
  });

  it('显式 local-only 路由 -> 云端未配置，不回落默认', async () => {
    const { svc } = make({
      localOk: false,
      routes: [{ subject: 'math', primary: 'local', fallback: null }],
    });
    const r = await svc.status(1, 1);
    expect(r.cloudConfigured).toBe(false);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(false);
  });

  it('路由缺失 -> 默认路由兜底云端，本地离线仍提醒', async () => {
    const { svc } = make({ localOk: false, consent: 'denied', routes: [] });
    const r = await svc.status(1, 2);
    expect(r.cloudConfigured).toBe(true);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(true);
  });

  it('会话降级 self_assess 优先于本地在线', async () => {
    const { svc } = make({ localOk: true });
    svc.markDegraded('sp:1:u', 'self_assess');
    expect((await svc.resolve(1, 1, 'sp:1:u')).mode).toBe('self_assess');
  });

  it('invalidateLocal(subjectId) 把该学科的本地地址强制离线 60s，不清缓存', () => {
    const { svc, probe } = make({ localOk: true });
    svc.invalidateLocal(1);
    expect(probe.markOffline).toHaveBeenCalledWith('http://local:12345');
    expect(probe.invalidate).not.toHaveBeenCalled();
  });

  it('invalidateLocal() 无 subject 时退回清缓存（其它调用方行为不变）', () => {
    const { svc, probe } = make({ localOk: true });
    svc.invalidateLocal();
    expect(probe.invalidate).toHaveBeenCalled();
    expect(probe.markOffline).not.toHaveBeenCalled();
  });

  it('cloudAllowed 只看同意+配置', async () => {
    const allowed = make({ localOk: false, consent: 'allowed' }).svc;
    expect(await allowed.cloudAllowed(1, 1)).toBe(true);
    const denied = make({ localOk: false, consent: 'denied' }).svc;
    expect(await denied.cloudAllowed(1, 1)).toBe(false);
  });

  it('同意读取失败 -> 仍提醒（本地离线），模式按自评', async () => {
    const { svc } = make({ localOk: false, consentReadFails: true });
    const r = await svc.status(1, 1);
    expect(r.needsConsent).toBe(true);
    expect(r.mode).toBe('self_assess');
  });

  it('setConsent 后清本地探测缓存（用户可能在弹窗后启动本地模型）', async () => {
    const { svc, probe } = make({ localOk: false });
    await svc.setConsent(1, 'allowed');
    expect(probe.invalidate).toHaveBeenCalled();
  });

  it('运行时注册表在构造后才设置也生效', async () => {
    const original = getModelConfigRegistry();
    setModelConfigRegistry(undefined as any);
    try {
      const probe = { isAvailable: vi.fn().mockResolvedValue(false), invalidate: vi.fn() };
      const settingsRepo = { getCloudJudgeConsent: vi.fn().mockResolvedValue('unasked') };
      const svc = new JudgeModeService(settingsRepo as any, probe as any); // 构造时全局不存在
      const fakeCloud = { provider: 'qwen', modelId: 'fake-cloud', baseUrl: 'https://x', apiKey: 'k' };
      setModelConfigRegistry(registryWith(
        [{ subject: 'chinese', primary: 'local', fallback: 'fake-cloud' }],
        { local, 'fake-cloud': fakeCloud },
      ));
      const r = await svc.status(1, 2); // chinese 不在 YAML judgment 里
      expect(r.cloudModelKey).toBe('fake-cloud'); // 旧实现会回落 YAML → qwen3.8-max
      expect(r.cloudConfigured).toBe(true);
    } finally {
      setModelConfigRegistry(original as any);
    }
  });

  it('会话降级 cloud 仍需要当前同意', async () => {
    const denied = make({ localOk: false, consent: 'denied' }).svc;
    denied.markDegraded('sp:1:u', 'cloud');
    expect((await denied.resolve(1, 1, 'sp:1:u')).mode).toBe('self_assess');

    const allowed = make({ localOk: false, consent: 'allowed' }).svc;
    allowed.markDegraded('sp:1:u', 'cloud');
    expect((await allowed.resolve(1, 1, 'sp:1:u')).mode).toBe('cloud');
  });

  it('降级 TTL 6h 后失效', async () => {
    vi.useFakeTimers();
    try {
      const { svc } = make({ localOk: true });
      svc.markDegraded('sp:1:u', 'self_assess');
      vi.setSystemTime(Date.now() + 6 * 60 * 60 * 1000 + 1);
      expect((await svc.resolve(1, 1, 'sp:1:u')).mode).toBe('local');
    } finally {
      vi.useRealTimers();
    }
  });
});
