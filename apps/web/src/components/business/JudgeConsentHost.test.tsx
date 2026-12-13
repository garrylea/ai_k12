import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { JudgeConsentHost } from './JudgeConsentHost';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
import { setJudgeConsent } from '@/services/api';

vi.mock('@/services/api', () => ({ getJudgeMode: vi.fn(), setJudgeConsent: vi.fn() }));

afterEach(() => cleanup());

describe('JudgeConsentHost', () => {
  beforeEach(() => {
    vi.mocked(setJudgeConsent).mockReset();
    useJudgeConsentStore.setState({ open: true, subjectId: 1, resolving: false, error: null, resolve: vi.fn() });
  });

  it('渲染两个不可绕过的选择，点拒绝落库并放行', async () => {
    vi.mocked(setJudgeConsent).mockResolvedValue({ consent: 'denied' });
    const resolve = useJudgeConsentStore.getState().resolve!;
    render(<JudgeConsentHost />);
    expect(screen.getByText('使用云端大模型判题？')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '自己判断' }));
    await waitFor(() => expect(setJudgeConsent).toHaveBeenCalledWith('denied'));
    expect(resolve).toHaveBeenCalled();
  });
});