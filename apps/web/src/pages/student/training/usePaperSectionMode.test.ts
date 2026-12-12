import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePaperSectionMode } from './usePaperSectionMode';
import type { TargetedRunHandoff } from './run-handoff';
import {
  getPaperTypePapers,
  getPaperSectionCounts,
  startPaperSectionPractice,
  type PointRuleTier,
  type TrainingPaperTypePaper,
} from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getPaperTypePapers: vi.fn(),
    getPaperSectionCounts: vi.fn(),
    startPaperSectionPractice: vi.fn(),
  };
});

afterEach(() => { cleanup(); vi.useRealTimers(); });

const papers: TrainingPaperTypePaper[] = [
  {
    id: 1722, title: '2026 海淀 初三 模拟二', grade: '初三', semester: 'second',
    year: 2026, examType: '模拟二', district: '海淀', availableCount: 25,
  },
];

const tiers: PointRuleTier[] = [
  { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
];

describe('usePaperSectionMode', () => {
  it('active=true 拉试卷；选卷触发板块计数', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperSectionCounts).mockResolvedValue({
      counts: { basic: 7, classical: 8 },
      total: 15,
    });
    const { result } = renderHook(() => usePaperSectionMode(2, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));

    act(() => result.current.togglePaper(1722));
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));
    expect(result.current.counts.basic).toBe(7);
    expect(result.current.typeOptions.map((o) => o.value)).toContain('non_continuous');
  });

  it('start 产出按板块标题', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperSectionCounts).mockResolvedValue({
      counts: { classical: 8 },
      total: 8,
    });
    vi.mocked(startPaperSectionPractice).mockResolvedValue({
      questions: [{
        questionId: 1, text: 't', type: 'choice',
        options: null, materialText: null, materialUrl: null,
      }],
      sessionId: 1,
    });
    const { result } = renderHook(() => usePaperSectionMode(2, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));

    act(() => result.current.togglePaper(1722));
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));
    act(() => result.current.toggleType('classical'));

    const captured: { handoff: TargetedRunHandoff | null } = { handoff: null };
    await act(async () => { captured.handoff = await result.current.start(); });
    expect(startPaperSectionPractice).toHaveBeenCalledWith({
      subjectId: 2, paperIds: [1722], blocks: ['classical'],
    });
    expect(captured.handoff?.title).toBe('按板块：古诗文 · 1 张卷 · 1 题');
    expect(captured.handoff?.groupSize).toBe(3);
  });
});
