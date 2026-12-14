import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { JudgeConsentHost } from './JudgeConsentHost';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

vi.mock('@/services/api', () => ({ getJudgeMode: vi.fn() }));

afterEach(() => cleanup());

describe('JudgeConsentHost', () => {
  beforeEach(() => {
    useJudgeConsentStore.setState({ open: true, consent: null, resolve: vi.fn() });
  });

  it('渲染文案与两个不可绕过的选择，点不允许记下 denied 并放行', () => {
    const resolve = useJudgeConsentStore.getState().resolve!;
    render(<JudgeConsentHost />);
    expect(screen.getByText('是否允许使用云端大模型？')).toBeTruthy();
    expect(screen.getByText('开启云端大模型会产生费用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '不允许' }));
    expect(resolve).toHaveBeenCalled();
    expect(useJudgeConsentStore.getState()).toMatchObject({ open: false, consent: 'denied' });
  });

  it('点允许记下 allowed 并放行', () => {
    const resolve = useJudgeConsentStore.getState().resolve!;
    render(<JudgeConsentHost />);
    fireEvent.click(screen.getByRole('button', { name: '允许' }));
    expect(resolve).toHaveBeenCalled();
    expect(useJudgeConsentStore.getState()).toMatchObject({ open: false, consent: 'allowed' });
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