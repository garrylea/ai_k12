import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useJudgeConsentStore } from './judgeConsentStore';
import { getJudgeMode, setJudgeConsent } from '@/services/api';
import type { JudgeModeStatus } from '@/services/api';

vi.mock('@/services/api', () => ({
  getJudgeMode: vi.fn(),
  setJudgeConsent: vi.fn(),
}));

const needsConsentStatus = { needsConsent: true } as unknown as JudgeModeStatus;
const noConsentStatus = { needsConsent: false } as unknown as JudgeModeStatus;

describe('judgeConsentStore', () => {
  beforeEach(() => {
    vi.mocked(getJudgeMode).mockReset();
    vi.mocked(setJudgeConsent).mockReset();
    useJudgeConsentStore.setState({ open: false, resolve: null, error: null, resolving: false });
  });

  it('needsConsent=false 直接放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(noConsentStatus);
    await useJudgeConsentStore.getState().ensure(1);
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });

  it('needsConsent=true 打开弹窗，选择后落库并放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    vi.mocked(setJudgeConsent).mockResolvedValue({ consent: 'allowed' });
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    await useJudgeConsentStore.getState().choose('allowed');
    await wait;
    expect(setJudgeConsent).toHaveBeenCalledWith('allowed');
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });

  it('并发 ensure 共享同一 in-flight promise：只查询一次，两个 promise 都 settle', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    vi.mocked(setJudgeConsent).mockResolvedValue({ consent: 'allowed' });
    const first = useJudgeConsentStore.getState().ensure(1);
    const second = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    expect(getJudgeMode).toHaveBeenCalledTimes(1);
    await useJudgeConsentStore.getState().choose('allowed');
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  });

  it('查询失败按自评放行，不弹窗', async () => {
    vi.mocked(getJudgeMode).mockRejectedValue(new Error('network'));
    await expect(useJudgeConsentStore.getState().ensure(1)).resolves.toBeUndefined();
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });

  it('保存失败保持弹窗并提示，skip 放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue(needsConsentStatus);
    vi.mocked(setJudgeConsent).mockRejectedValue(new Error('write failed'));
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    await useJudgeConsentStore.getState().choose('allowed');
    expect(useJudgeConsentStore.getState()).toMatchObject({
      open: true,
      resolving: false,
      error: '保存失败，请重试',
    });
    useJudgeConsentStore.getState().skip();
    await wait;
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });
});
