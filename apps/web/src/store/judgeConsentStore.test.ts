import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useJudgeConsentStore } from './judgeConsentStore';
import { getJudgeMode, setJudgeConsent } from '@/services/api';
import type { JudgeModeStatus } from '@/services/api';

vi.mock('@/services/api', () => ({
  getJudgeMode: vi.fn(),
  setJudgeConsent: vi.fn(),
}));

describe('judgeConsentStore', () => {
  beforeEach(() => {
    vi.mocked(getJudgeMode).mockReset();
    vi.mocked(setJudgeConsent).mockReset();
    useJudgeConsentStore.setState({ open: false, subjectId: null, resolve: null, error: null, resolving: false });
  });

  it('needsConsent=false 直接放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue({ needsConsent: false } as unknown as JudgeModeStatus);
    await useJudgeConsentStore.getState().ensure(1);
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });

  it('needsConsent=true 打开弹窗，选择后落库并放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue({ needsConsent: true } as unknown as JudgeModeStatus);
    vi.mocked(setJudgeConsent).mockResolvedValue({ consent: 'allowed' });
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    await useJudgeConsentStore.getState().choose('allowed');
    await wait;
    expect(setJudgeConsent).toHaveBeenCalledWith('allowed');
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });
});