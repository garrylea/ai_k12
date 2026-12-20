import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import {
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
  useLocation,
} from 'react-router-dom';
import PracticeHistoryPage from './PracticeHistoryPage';
import { getPracticeHistory, recommendFeaturedSet } from '@/services/api';
import type { StayReturnState } from '@/utils/stayReturn';

/**
 * 练习记录列表（2026-11-01）。
 * 契约：加载骨架 / 列表项（学科+卷名+日期+对错比+来源）/ 空态 / 进行中灰显 + 「进行中」。
 */

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return { ...actual, getPracticeHistory: vi.fn(), recommendFeaturedSet: vi.fn() };
});

const getPracticeHistoryMock = vi.mocked(getPracticeHistory);
const recommendFeaturedSetMock = vi.mocked(recommendFeaturedSet);

const EXAM_ITEM = {
  source: 'exam' as const,
  sessionId: 1,
  subjectId: 4,
  title: '北师大物理实验卷',
  module: null,
  startedAt: '2026-11-01T06:00:00.000Z',
  completedAt: '2026-11-01T06:40:00.000Z',
  totalCount: 10,
  correctCount: 7,
  unscoredCount: 0,
  questionIds: [10, 11],
};

afterEach(() => cleanup());

describe('PracticeHistoryPage', () => {
  it('加载中显示骨架', () => {
    getPracticeHistoryMock.mockReturnValue(new Promise(() => {}));
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    expect(screen.getByTestId('history-skeleton')).toBeInTheDocument();
  });

  it('有数据时渲染列表项（学科 + 卷名 + 对错比 + 来源）', async () => {
    getPracticeHistoryMock.mockResolvedValue({ items: [EXAM_ITEM], total: 1, page: 1, pageSize: 20 });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('北师大物理实验卷')).toBeInTheDocument());
    // 「物理」同时出现在学科筛选按钮与列表项标签上
    expect(screen.getAllByText('物理').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('共 10 题 · 对 7/10')).toBeInTheDocument();
    expect(screen.getByText('考试')).toBeInTheDocument();
  });

  it('含主观自评的记录拆分客观题与主观自评汇总，不混成笼统的「对」', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [{
        ...EXAM_ITEM,
        totalCount: 4,
        correctCount: 0,
        objectiveCount: 1,
        objectiveCorrectCount: 0,
        selfAssessCount: 3,
        selfAssessedCount: 2,
        selfAssessCorrectCount: 2,
      }],
      total: 1, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);

    await waitFor(() => expect(screen.getByText('北师大物理实验卷')).toBeInTheDocument());
    expect(screen.getByText(
      '共 4 题 · 客观题答对 0/1 · 主观题自评 2/3 · 做对 2 道',
    )).toBeInTheDocument();
  });

  it('同一套卷子做两次显示两条（session 粒度）', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [EXAM_ITEM, { ...EXAM_ITEM, sessionId: 2, startedAt: '2026-10-31T06:00:00.000Z' }],
      total: 2, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByText('北师大物理实验卷')).toHaveLength(2));
  });

  it('分段练习批次显示为独立记录并标注「分段」', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [{
        ...EXAM_ITEM,
        source: 'paper_practice',
        sessionId: 41,
        title: '分段练习：2025 海淀一模 · 第 1–2 题',
        module: 'math_paper_practice',
        totalCount: 2,
        correctCount: 1,
      }],
      total: 1, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);

    await waitFor(() => expect(
      screen.getByText('分段练习：2025 海淀一模 · 第 1–2 题'),
    ).toBeInTheDocument());
    expect(screen.getByText('分段')).toBeInTheDocument();
    expect(screen.getByText('共 2 题 · 对 1/2')).toBeInTheDocument();
  });

  it('做题记录（module=freeform）标注「做题」且分享禁用', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [{
        ...EXAM_ITEM,
        source: 'special',
        sessionId: 9,
        subjectId: 1,
        title: '做题 · 已知 x+1=2',
        module: 'freeform',
        totalCount: 1,
        correctCount: 0,
        questionIds: [11],
      }],
      total: 1, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);

    await waitFor(() => expect(screen.getByText('做题 · 已知 x+1=2')).toBeInTheDocument());
    expect(screen.getByText('做题')).toBeInTheDocument();
    expect(screen.getByText('共 1 题 · 对 0/1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '暂无可推荐的题' })).toBeDisabled();
  });

  it('整卷无参考答案（974 形状）：显示「对 0/0」+「无参考答案 32 题」，不把无答案题算进分母', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [{
        ...EXAM_ITEM,
        title: '2026 西城初三期末英语',
        totalCount: 0,
        correctCount: 0,
        unscoredCount: 32,
      }],
      total: 1, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('2026 西城初三期末英语')).toBeInTheDocument());
    expect(screen.getByText('共 0 题 · 对 0/0')).toBeInTheDocument();
    expect(screen.getByText('无参考答案 32 题 · 不计分')).toBeInTheDocument();
    expect(screen.queryByText(/对 0\/32/)).toBeNull();
  });

  it('空态引导去训练轨', async () => {
    getPracticeHistoryMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('history-empty')).toBeInTheDocument());
    expect(screen.getByText(/还没有练习记录/)).toBeInTheDocument();
  });

  it('进行中（completedAt=null）显示「进行中」', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [{ ...EXAM_ITEM, completedAt: null }], total: 1, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('进行中')).toBeInTheDocument());
  });

  it('切学科回第 1 页并带 subjectId 重取', async () => {
    getPracticeHistoryMock.mockResolvedValue({ items: [EXAM_ITEM], total: 40, page: 2, pageSize: 20 });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('北师大物理实验卷')).toBeInTheDocument());

    getPracticeHistoryMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '数学' }));
    await waitFor(() =>
      expect(getPracticeHistoryMock).toHaveBeenCalledWith({ page: 1, pageSize: 20, subjectId: 1 }),
    );
  });

  it('每行都有分享（推荐这套题）图标，点击直接推荐且不离开列表', async () => {
    recommendFeaturedSetMock.mockResolvedValue({ setId: 3, alreadyRecommended: false });
    getPracticeHistoryMock.mockResolvedValue({ items: [EXAM_ITEM], total: 1, page: 1, pageSize: 20 });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);

    const btn = await screen.findByRole('button', { name: '推荐这套题' });
    expect(btn.closest('[data-testid="history-recommend-exam-1"]')).not.toBeNull();
    // 按钮是 Link 的兄弟节点，不是嵌套在链接内部（交互元素不能嵌套）
    expect(btn.closest('a')).toBeNull();
    expect(screen.getByTestId('history-row-exam-1').tagName).toBe('A');

    fireEvent.click(btn);
    await waitFor(() => expect(recommendFeaturedSetMock).toHaveBeenCalledWith([10, 11]));
    expect(screen.getByRole('button', { name: '已推荐' })).toBeDisabled();
  });

  it('无题目 id 的记录（如语文专项）分享按钮禁用并提示暂无可推荐的题', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [{ ...EXAM_ITEM, source: 'special', questionIds: [] }],
      total: 1, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);

    const btn = await screen.findByRole('button', { name: '暂无可推荐的题' });
    expect(btn).toBeDisabled();
  });

  it('加载失败显示错误卡片', async () => {
    getPracticeHistoryMock.mockRejectedValue(new Error('network'));
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/暂时加载失败/)).toBeInTheDocument());
  });

  it('选题测试记录显示「选题测试」来源标签', async () => {
    getPracticeHistoryMock.mockResolvedValue({
      items: [{
        ...EXAM_ITEM,
        examScope: 'selected',
        title: '选题测试：北师大物理实验卷 · 第 12、26 题',
      }],
      total: 1, page: 1, pageSize: 20,
    });
    render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
    expect(await screen.findByText('选题测试')).toBeInTheDocument();
    expect(screen.getByText('选题测试：北师大物理实验卷 · 第 12、26 题')).toBeInTheDocument();
  });

  it('进入详情时把来源 state 透传（详情页「退出本页」才能回最初来源）', async () => {
    getPracticeHistoryMock.mockResolvedValue({ items: [EXAM_ITEM], total: 1, page: 1, pageSize: 20 });

    function DetailProbe() {
      const location = useLocation();
      const state = location.state as StayReturnState | null;
      return <span data-testid="detail-from">{state?.from ?? ''}</span>;
    }

    const router = createMemoryRouter(
      [
        { path: '/student/practice-history', element: <PracticeHistoryPage /> },
        { path: '/student/practice-history/:source/:sessionId', element: <DetailProbe /> },
      ],
      {
        initialEntries: [
          { pathname: '/student/practice-history', state: { from: '/student/star-map' } },
        ],
      },
    );
    render(<RouterProvider router={router} />);

    fireEvent.click(await screen.findByTestId('history-row-exam-1'));

    expect(await screen.findByTestId('detail-from')).toHaveTextContent('/student/star-map');
  });
});
