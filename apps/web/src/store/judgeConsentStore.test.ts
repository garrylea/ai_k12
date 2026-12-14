import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useJudgeConsentStore } from './judgeConsentStore';
import { getJudgeMode } from '@/services/api';
import type { JudgeModeStatus } from '@/services/api';

vi.mock('@/services/api', () => ({
  getJudgeMode: vi.fn(),
}));

const needsConsentStatus = { needsConsent: true } as unknown as JudgeModeStatus;
const noConsentStatus = { needsConsent: false } as unknown as JudgeModeStatus;

describe('judgeConsentStore', () => {
  beforeEach(() => {
    vi.mocked(getJudgeMode).mockReset();
    useJudgeConsentStore.getState().reset();
  });

  it('needsConsent=false 直接放行，不记选择', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(noConsentStatus);
    await useJudgeConsentStore.getState().ensure(1);
    expect(useJudgeConsentStore.getState().open).toBe(false);
    expect(useJudgeConsentStore.getState().consent).toBeNull();
  });

  it('needsConsent=true 打开弹窗，选择后记下会话级同意并 resolve', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    useJudgeConsentStore.getState().choose('allowed');
    await wait;
    expect(useJudgeConsentStore.getState().consent).toBe('allowed');
    expect(useJudgeConsentStore.getState().open).toBe(false);
    expect(useJudgeConsentStore.getState().resolve).toBeNull();
  });

  it('已有选择时 ensure 直接返回，不再查询', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    useJudgeConsentStore.getState().choose('denied');
    await wait;

    vi.mocked(getJudgeMode).mockClear();
    await useJudgeConsentStore.getState().ensure(1);
    expect(getJudgeMode).not.toHaveBeenCalled();
  });

  it('并发 ensure 共享同一 in-flight promise：只查询一次，两个 promise 都 settle', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    const first = useJudgeConsentStore.getState().ensure(1);
    const second = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    expect(getJudgeMode).toHaveBeenCalledTimes(1);
    useJudgeConsentStore.getState().choose('allowed');
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  });

  it('reset 清空选择，后续 ensure 会重新查询', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    useJudgeConsentStore.getState().choose('allowed');
    await wait;

    useJudgeConsentStore.getState().reset();
    expect(useJudgeConsentStore.getState()).toMatchObject({
      open: false,
      consent: null,
      resolve: null,
    });

    vi.mocked(getJudgeMode).mockClear();
    vi.mocked(getJudgeMode).mockResolvedValue(noConsentStatus);
    await useJudgeConsentStore.getState().ensure(1);
    expect(getJudgeMode).toHaveBeenCalledTimes(1);
  });

  it('选择后带 forceProbe 强制重探本地（用户可能刚启动本地模型）', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    useJudgeConsentStore.getState().choose('allowed');
    await wait;
    expect(getJudgeMode).toHaveBeenLastCalledWith(1, { forceProbe: true });
  });

  it('skip 记下 denied 并放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    useJudgeConsentStore.getState().skip();
    await wait;
    expect(useJudgeConsentStore.getState()).toMatchObject({ open: false, consent: 'denied' });
  });

  it('查询失败按自评放行，不弹窗', async () => {
    vi.mocked(getJudgeMode).mockRejectedValue(new Error('network'));
    await expect(useJudgeConsentStore.getState().ensure(1)).resolves.toBeUndefined();
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });
});