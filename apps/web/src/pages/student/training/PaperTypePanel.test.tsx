import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PaperTypePanel, type PaperTypePanelProps } from './PaperTypePanel';

afterEach(cleanup);

const typeOptions = [
  { value: 'choice', label: '选择' },
  { value: 'true_false', label: '判断' },
  { value: 'short_answer', label: '简答' },
];

function props(over: Partial<PaperTypePanelProps> = {}): PaperTypePanelProps {
  return {
    typeOptions,
    papers: [
      { id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '海淀', availableCount: 30 },
      { id: 862, title: '2026 三十一中 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '', availableCount: 33 },
    ],
    papersStatus: 'ok',
    papersError: null,
    reloadPapers: vi.fn(),
    filters: { grade: '全部', semester: '全部', year: '全部', examType: '全部' },
    setFilter: vi.fn(),
    filteredPapers: [
      { id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '海淀', availableCount: 30 },
      { id: 862, title: '2026 三十一中 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '', availableCount: 33 },
    ],
    allFilteredSelected: false,
    selectAllFiltered: vi.fn(),
    selectedPaperIds: new Set(),
    togglePaper: vi.fn(),
    counts: { choice: 10, true_false: 21 },
    countsStatus: 'ok',
    countsError: null,
    reloadCounts: vi.fn(),
    selectedTypes: new Set(),
    toggleType: vi.fn(),
    groupSize: 3,
    setGroupSize: vi.fn(),
    total: 0,
    points: null,
    tiers: [
      { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
      { tierKey: '5', tierLabel: '5 题', points: 15, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
    ],
    tiersError: null,
    reloadTiers: vi.fn(),
    awardTier: null,
    capError: false,
    tooManyPapers: false,
    canStart: false,
    starting: false,
    startError: null,
    emptyHint: false,
    onStart: vi.fn(),
    ...over,
  };
}

describe('PaperTypePanel', () => {
  it('渲染试卷/题型计数/分组，操作回调正确', () => {
    const p = props({ selectedPaperIds: new Set([433]) });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText('2026 海淀 初三 期中')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /2026 海淀 初三 期中/ }));
    expect(p.togglePaper).toHaveBeenCalledWith(433);

    fireEvent.click(screen.getByRole('button', { name: /判断/ }));
    expect(p.toggleType).toHaveBeenCalledWith('true_false');

    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    expect(p.setGroupSize).toHaveBeenCalledWith('all');
  });

  it('试卷表头是「全选」勾选组件，半选显示 indeterminate', () => {
    const p = props({ selectedPaperIds: new Set([433]) });
    const { rerender } = render(<PaperTypePanel {...p} />);

    const selectAll = screen.getByRole('checkbox', { name: '全选当前筛选的试卷' });
    expect(selectAll).toHaveAttribute('aria-checked', 'mixed');
    fireEvent.click(selectAll);
    expect(p.selectAllFiltered).toHaveBeenCalledTimes(1);

    rerender(<PaperTypePanel {...p} allFilteredSelected selectedPaperIds={new Set([433, 862])} />);
    expect(screen.getByRole('checkbox', { name: '全选当前筛选的试卷' }))
      .toHaveAttribute('aria-checked', 'true');
  });

  it('总数/积分/开始按钮联动', () => {
    const p = props({
      selectedPaperIds: new Set([433]),
      selectedTypes: new Set(['true_false']),
      total: 21,
      awardTier: { tierKey: '10', tierLabel: '10 题', points: 35,
        dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
      points: 35,
      canStart: true,
    });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText(/判断 21 题/)).toBeTruthy();
    expect(screen.getByText(/完成得 35 分/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    expect(p.onStart).toHaveBeenCalled();
  });

  it('未勾选试卷时提示先勾选', () => {
    const p = props({ selectedPaperIds: new Set() });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText('先勾选试卷')).toBeTruthy();
  });

  it('计数为 0 的题型置灰禁用', () => {
    const p = props({
      selectedPaperIds: new Set([433]),
      counts: { choice: 10 },
      countsStatus: 'ok',
      total: 0,
    });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByRole('button', { name: /简答/ })).toBeDisabled();
  });

  it('超 200 张卷时无题型选择也提示缩减试卷', () => {
    const p = props({
      selectedPaperIds: new Set(Array.from({ length: 201 }, (_, i) => i + 1)),
      tooManyPapers: true,
      total: 0,
      canStart: false,
    });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText('一次最多勾选 200 张卷，请减少试卷')).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始练习' })).toBeDisabled();
  });

  it('noun="板块" 时标题与文案用板块', () => {
    render(<PaperTypePanel {...props()} noun="板块" />);
    expect(screen.getByRole('heading', { name: '板块' })).toBeTruthy();
    expect(screen.getByText(/未选板块/)).toBeTruthy();
  });

  it('默认 noun 仍为题型（按题型零变化）', () => {
    render(<PaperTypePanel {...props()} />);
    expect(screen.getByRole('heading', { name: '题型' })).toBeTruthy();
  });

  it('超 300 题显示上限文案且按钮禁用', () => {
    const p = props({
      selectedPaperIds: new Set([433]),
      selectedTypes: new Set(['true_false']),
      total: 301,
      capError: true,
      canStart: false,
      awardTier: { tierKey: '10', tierLabel: '10 题', points: 35,
        dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
      points: 35,
    });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText('本次最多 300 题，请缩小题型或试卷范围')).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始练习' })).toBeDisabled();
  });
});
