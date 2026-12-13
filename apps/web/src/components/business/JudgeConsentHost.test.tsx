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
    useJudgeConsentStore.setState({ open: true, resolving: false, error: null, resolve: vi.fn() });
  });

  it('渲染两个不可绕过的选择，点拒绝落库并放行', async () => {
    vi.mocked(setJudgeConsent).mockResolvedValue({ consent: 'denied' });
    const resolve = useJudgeConsentStore.getState().resolve!;
    render(<JudgeConsentHost />);
    expect(screen.getByText('是否允许使用云端大模型？')).toBeTruthy();
    expect(screen.getByText('开启云端大模型会产生费用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '不允许' }));
    await waitFor(() => expect(setJudgeConsent).toHaveBeenCalledWith('denied'));
    expect(resolve).toHaveBeenCalled();
  });

  it('保存失败显示错误与逃生口，本轮先自评放行且不再落库', async () => {
    vi.mocked(setJudgeConsent).mockRejectedValue(new Error('write failed'));
    const resolve = useJudgeConsentStore.getState().resolve!;
    render(<JudgeConsentHost />);
    fireEvent.click(screen.getByRole('button', { name: '不允许' }));
    expect(await screen.findByText('保存失败，请重试')).toBeTruthy();
    expect(useJudgeConsentStore.getState().open).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '本轮先自评' }));
    expect(resolve).toHaveBeenCalled();
    expect(setJudgeConsent).toHaveBeenCalledTimes(1);
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });

  it('不可绕过：无关闭按钮，点遮罩不关闭', () => {
    const { container } = render(<JudgeConsentHost />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
    const overlay = container.querySelector('.fixed.inset-0') as HTMLElement;
    fireEvent.click(overlay);
    expect(screen.getByText('是否允许使用云端大模型？')).toBeTruthy();
  });

  it('打开时聚焦第一个按钮', () => {
    render(<JudgeConsentHost />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '不允许' }));
  });
});
