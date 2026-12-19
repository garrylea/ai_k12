import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ModelSpecialPanel, type ModelSpecialPanelProps } from './ModelSpecialPanel';
import type { PointRuleTier, TrainingModelSpecial } from '@/services/api';

afterEach(cleanup);

const SPECIAL: TrainingModelSpecial = {
  category: 'geometry_synthesis',
  categoryName: '几何综合',
  model: 'median_doubling',
  modelName: '倍长中线',
  questionCount: 2,
};

const HAND: TrainingModelSpecial = {
  category: 'geometry_synthesis',
  categoryName: '几何综合',
  model: 'hand_in_hand',
  modelName: '手拉手',
  questionCount: 5,
};

function tier(key: string, label: string, points: number): PointRuleTier {
  return {
    tierKey: key, tierLabel: label, points,
    dailyLimit: null, completedToday: null, remainingToday: null, isActive: true,
  };
}

function props(over: Partial<ModelSpecialPanelProps> = {}): ModelSpecialPanelProps {
  return {
    specials: [SPECIAL],
    selectedModel: SPECIAL,
    onSelectModel: vi.fn(),
    status: 'ok',
    error: null,
    tiers: [tier('1', '1 题', 2), tier('2', '2 题', 5)],
    eligibleTiers: [tier('1', '1 题', 2), tier('2', '2 题', 5)],
    tierKey: '2',
    starting: false,
    startError: null,
    emptyHint: false,
    tiersError: null,
    onRetry: vi.fn(),
    onRetryTiers: vi.fn(),
    onSelectTier: vi.fn(),
    onStart: vi.fn(),
    ...over,
  };
}

describe('ModelSpecialPanel', () => {
  it('渲染倍长中线、题量与 1/2 档，点击开练', () => {
    const p = props();
    render(<ModelSpecialPanel {...p} />);
    expect(screen.getByLabelText('模型')).toHaveValue('geometry_synthesis::median_doubling');
    expect(screen.getByText('（总数：2）')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^2 题/ }));
    expect(p.onSelectTier).toHaveBeenCalledWith('2');
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    expect(p.onStart).toHaveBeenCalled();
  });

  it('没有 1/2 档：显示家长提示并禁用', () => {
    const p = props({ eligibleTiers: [], tierKey: null });
    render(<ModelSpecialPanel {...p} />);
    expect(screen.getByText('家长未开启 1 或 2 题档位，暂不能开练。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始练习' })).toBeDisabled();
  });

  it('可练 0 题：显示暂无可练题目', () => {
    const zero = { ...SPECIAL, questionCount: 0 };
    render(<ModelSpecialPanel {...props({ specials: [zero], selectedModel: zero, eligibleTiers: [], tierKey: null })} />);
    expect(screen.getByText('暂无可练题目。')).toBeTruthy();
  });

  it('多模型：切换下拉到手拉手', () => {
    const p = props({ specials: [SPECIAL, HAND], selectedModel: SPECIAL });
    render(<ModelSpecialPanel {...p} />);
    const select = screen.getByLabelText('模型');
    expect(select).toHaveValue('geometry_synthesis::median_doubling');
    fireEvent.change(select, { target: { value: 'geometry_synthesis::hand_in_hand' } });
    expect(p.onSelectModel).toHaveBeenCalledWith(HAND);
  });

  it('白名单为空（specials=[]）：显示暂无可用模型 + 禁用的开始按钮，不与 0 题混淆', () => {
    render(<ModelSpecialPanel {...props({ specials: [], selectedModel: null, eligibleTiers: [], tierKey: null })} />);
    expect(screen.getByText('暂无可用模型。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始练习' })).toBeDisabled();
    expect(screen.queryByText('暂无可练题目。')).toBeNull();
  });

  it('starting：按钮文案为开练中…并禁用', () => {
    const p = props({ starting: true });
    render(<ModelSpecialPanel {...p} />);
    const btn = screen.getByRole('button', { name: '开练中…' });
    expect(btn).toBeDisabled();
    expect(screen.queryByRole('button', { name: '开始练习' })).toBeNull();
    fireEvent.click(btn);
    expect(p.onStart).not.toHaveBeenCalled();
  });
});
