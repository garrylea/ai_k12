import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePaperTypeMode } from './usePaperTypeMode';
import type { TargetedRunHandoff } from './run-handoff';
import {
  getPaperTypeCounts,
  getPaperTypePapers,
  startPaperTypePractice,
  type PointRuleTier,
  type TrainingPaperTypePaper,
} from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getPaperTypePapers: vi.fn(),
    getPaperTypeCounts: vi.fn(),
    startPaperTypePractice: vi.fn(),
  };
});

afterEach(() => { cleanup(); vi.useRealTimers(); });

const papers: TrainingPaperTypePaper[] = [
  {
    id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
    year: 2026, examType: '期中', district: '海淀', availableCount: 30,
  },
  {
    id: 862, title: '2026 三十一中 初三 期中', grade: '初三', semester: 'first',
    year: 2026, examType: '期中', district: '', availableCount: 33,
  },
];

const tiers: PointRuleTier[] = [
  { tierKey: '1', tierLabel: '1 题', points: 2, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
  { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
  { tierKey: '5', tierLabel: '5 题', points: 15, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
  { tierKey: '10', tierLabel: '10 题', points: 35, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
];

describe('usePaperTypeMode', () => {
  it('active=false 不拉试卷；active=true 才拉', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    const { result, rerender } = renderHook(
      ({ active }) => usePaperTypeMode(9, active, tiers),
      { initialProps: { active: false } },
    );
    expect(getPaperTypePapers).not.toHaveBeenCalled();
    rerender({ active: true });
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));
    expect(result.current.papers).toHaveLength(2);
  });

  it('选卷触发计数；换卷后为 0 的已选题型被取消；总数/积分/开始条件正确', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperTypeCounts).mockResolvedValue({
      counts: { choice: 10, true_false: 21 },
      total: 31,
    });
    const { result } = renderHook(() => usePaperTypeMode(9, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));

    act(() => result.current.togglePaper(433));
    expect(result.current.selectedPaperIds.has(433)).toBe(true);
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));

    act(() => {
      result.current.toggleType('true_false');
      result.current.toggleType('choice');
    });
    expect(result.current.total).toBe(31);
    expect(result.current.awardTier?.tierKey).toBe('10');
    expect(result.current.points).toBe(35);
    expect(result.current.canStart).toBe(true);

    vi.mocked(getPaperTypeCounts).mockResolvedValue({
      counts: { choice: 4, true_false: 0 }, total: 4,
    });
    act(() => result.current.togglePaper(862));
    await waitFor(() => expect(result.current.total).toBe(4));
    expect(result.current.selectedTypes.has('true_false')).toBe(false);
    expect(result.current.awardTier?.tierKey).toBe('3');
  });

  it('start 返回 handoff（title / groupSize / questions）', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperTypeCounts).mockResolvedValue({ counts: { true_false: 21 }, total: 21 });
    vi.mocked(startPaperTypePractice).mockResolvedValue({
      sessionId: 88,
      questions: [{ questionId: 1, text: '题', type: 'true_false', options: null, materialText: null, materialUrl: null }],
    });
    const { result } = renderHook(() => usePaperTypeMode(9, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));
    act(() => result.current.togglePaper(433));
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));
    act(() => result.current.toggleType('true_false'));
    act(() => result.current.setGroupSize(5));

    let handoff: TargetedRunHandoff | null = null;
    await act(async () => { handoff = await result.current.start(); });
    expect(startPaperTypePractice).toHaveBeenCalledWith({
      subjectId: 9, paperIds: [433], types: ['true_false'],
    });
    expect(handoff).toMatchObject({
      sessionId: 88, groupSize: 5, title: '按题型：判断 · 1 张卷 · 1 题',
    });
  });
});
