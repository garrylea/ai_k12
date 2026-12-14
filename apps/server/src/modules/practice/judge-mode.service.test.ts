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
  routes?: any[];
  models?: Record<string, any>;
}) {
  const probe = {
    isAvailable: vi.fn().mockResolvedValue(opts.localOk ?? false),
    invalidate: vi.fn(),
    markOffline: vi.fn(),
  };
  const registry = registryWith(
    opts.routes ?? [{ subject: 'math', primary: 'local', fallback: 'qwen3.8-max' }],
    opts.models ?? { local, 'qwen3.8-max': qwen },
  );
  const svc = new JudgeModeService(probe as any, registry as any);
  return { svc, probe };
}

describe('JudgeModeService.status', () => {
  it('本地在线 -> local，不问云端', async () => {
    const { svc } = make({ localOk: true });
    const r = await svc.status(1);
    expect(r.mode).toBe('local');
    expect(r.needsConsent).toBe(false);
    expect('consent' in r).toBe(false);
  });

  it('forceProbe 先清本地探测缓存再探测（弹窗选择后刷新本地）', async () => {
    const { svc, probe } = make({ localOk: true });
    const r = await svc.status(1, { forceProbe: true });
    expect(probe.invalidate).toHaveBeenCalled();
    expect(r.localAvailable).toBe(true);
  });

  it('本地离线 + 云端已配置 -> self_assess 且每次都需要征求同意', async () => {
    const { svc } = make({ localOk: false });
    const r = await svc.status(1);
    expect(r.cloudConfigured).toBe(true);
    expect(r.cloudModelKey).toBe('qwen3.8-max');
    expect(r.needsConsent).toBe(true);
    expect(r.mode).toBe('self_assess');
    expect('consent' in r).toBe(false);
  });

  it('显式 local-only 路由 -> 云端未配置，不需要同意', async () => {
    const { svc } = make({
      localOk: false,
      routes: [{ subject: 'math', primary: 'local', fallback: null }],
    });
    const r = await svc.status(1);
    expect(r.cloudConfigured).toBe(false);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(false);
  });

  it('路由缺失 -> 默认路由兜底云端，本地离线仍需要同意', async () => {
    const { svc } = make({ localOk: false, routes: [] });
    const r = await svc.status(2);
    expect(r.cloudConfigured).toBe(true);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(true);
  });
});

describe('JudgeModeService.resolve', () => {
  it('本地在线 -> local（即使本次同意 allowed）', async () => {
    const { svc } = make({ localOk: true });
    expect((await svc.resolve(1, null, 'allowed')).mode).toBe('local');
  });

  it('本地离线 + 云端已配置：allowed -> cloud，缺省/denied -> self_assess', async () => {
    const { svc } = make({ localOk: false });
    expect((await svc.resolve(1, null, 'allowed')).mode).toBe('cloud');
    expect((await svc.resolve(1, null, 'denied')).mode).toBe('self_assess');
    expect((await svc.resolve(1)).mode).toBe('self_assess');
  });

  it('本地离线 + 云端未配置：即使 allowed 也自评', async () => {
    const { svc } = make({
      localOk: false,
      routes: [{ subject: 'math', primary: 'local', fallback: null }],
    });
    expect((await svc.resolve(1, null, 'allowed')).mode).toBe('self_assess');
  });

  it('会话降级 self_assess 优先于本地在线', async () => {
    const { svc } = make({ localOk: true });
    svc.markDegraded('sp:1:u', 'self_assess');
    expect((await svc.resolve(1, 'sp:1:u', 'allowed')).mode).toBe('self_assess');
  });

  it('会话降级 cloud 仍需要本次同意', async () => {
    const denied = make({ localOk: false }).svc;
    denied.markDegraded('sp:1:u', 'cloud');
    expect((await denied.resolve(1, 'sp:1:u', 'denied')).mode).toBe('self_assess');
    expect((await denied.resolve(1, 'sp:1:u')).mode).toBe('self_assess');

    const allowed = make({ localOk: false }).svc;
    allowed.markDegraded('sp:1:u', 'cloud');
    expect((await allowed.resolve(1, 'sp:1:u', 'allowed')).mode).toBe('cloud');
  });

  it('降级 TTL 6h 后失效', async () => {
    vi.useFakeTimers();
    try {
      const { svc } = make({ localOk: true });
      svc.markDegraded('sp:1:u', 'self_assess');
      vi.setSystemTime(Date.now() + 6 * 60 * 60 * 1000 + 1);
      expect((await svc.resolve(1, 'sp:1:u')).mode).toBe('local');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('JudgeModeService.cloudAllowed', () => {
  it('云端已配置且本次 allowed 才允许', async () => {
    const { svc } = make({ localOk: false });
    expect(await svc.cloudAllowed(1, 'allowed')).toBe(true);
    expect(await svc.cloudAllowed(1, 'denied')).toBe(false);
    expect(await svc.cloudAllowed(1)).toBe(false);
  });

  it('云端未配置时一律不允许', async () => {
    const { svc } = make({
      localOk: false,
      routes: [{ subject: 'math', primary: 'local', fallback: null }],
    });
    expect(await svc.cloudAllowed(1, 'allowed')).toBe(false);
  });
});

describe('JudgeModeService.invalidateLocal', () => {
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
});

describe('JudgeModeService 注册表', () => {
  it('运行时注册表在构造后才设置也生效', async () => {
    const original = getModelConfigRegistry();
    setModelConfigRegistry(undefined as any);
    try {
      const probe = { isAvailable: vi.fn().mockResolvedValue(false), invalidate: vi.fn() };
      const svc = new JudgeModeService(probe as any); // 构造时全局不存在
      const fakeCloud = { provider: 'qwen', modelId: 'fake-cloud', baseUrl: 'https://x', apiKey: 'k' };
      setModelConfigRegistry(registryWith(
        [{ subject: 'chinese', primary: 'local', fallback: 'fake-cloud' }],
        { local, 'fake-cloud': fakeCloud },
      ));
      const r = await svc.status(2); // chinese 不在 YAML judgment 里
      expect(r.cloudModelKey).toBe('fake-cloud'); // 旧实现会回落 YAML → qwen3.8-max
      expect(r.cloudConfigured).toBe(true);
    } finally {
      setModelConfigRegistry(original as any);
    }
  });
});