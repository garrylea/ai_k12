import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import TrainingHomePage from './TrainingHomePage';
import type { RemediationOverview } from '@/services/api';

/**
 * 训练三卡页顶部「待完成相似题专项练习」提示条（Task 11）。
 *
 * 钉住四件事：有未完成套题才出现、文案按 (总题数 - 已答对) 算、点「开始练习」
 * 进作答页、点 × 关闭后不再出现；外加一条兜底守卫——套题 active 但
 * itemCount - correctCount === 0 时**不得**渲染「待完成 0 题 / N 组」的荒谬文案。
 *
 * vitest globals:false —— 必须显式 import + 自己写 afterEach(cleanup)。
 */

const getRemediationOverview = vi.hoisted(() => vi.fn());
const getTrainingErrorBook = vi.hoisted(() => vi.fn());
const getFeaturedUnreadSummary = vi.hoisted(() => vi.fn());
const openFeaturedSet = vi.hoisted(() => vi.fn());
const getJudgeMode = vi.hoisted(() => vi.fn());

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getRemediationOverview,
    getTrainingErrorBook,
    getFeaturedUnreadSummary,
    openFeaturedSet,
    getJudgeMode,
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  getRemediationOverview.mockReset();
  getTrainingErrorBook.mockReset();
  getFeaturedUnreadSummary.mockReset();
  openFeaturedSet.mockReset();
  getJudgeMode.mockReset();
  getJudgeMode.mockResolvedValue({
    localAvailable: true,
    cloudConfigured: false,
    cloudModelKey: null,
    consent: 'unasked',
    needsConsent: false,
    mode: 'local',
  });
  getTrainingErrorBook.mockResolvedValue([]);
  // mockReset 会清掉实现：给两个「默认静默」的桩，单个用例再按需覆盖
  getRemediationOverview.mockResolvedValue({
    active: false, setId: 0, groupCount: 0, itemCount: 0, correctCount: 0,
  });
  // 新 Banner 默认静默：现有用例只关心相似题/四卡，不希望被精选题单干扰
  getFeaturedUnreadSummary.mockResolvedValue({ count: 0, latest: null });
});

function overview(partial: Partial<RemediationOverview> = {}): RemediationOverview {
  return { active: true, setId: 5, groupCount: 2, itemCount: 6, correctCount: 1, ...partial };
}

/**
 * 作答页路由由后续任务注册，本页只负责跳转；测试里给目标路径挂一个桩，
 * 免得 memory router 报「No routes matched location」。
 * `initialEntries` 必需：memory router 默认落在 `/`，不指定就渲染 404 而非本页。
 */
function renderPage() {
  const router = createMemoryRouter(
    [
      { path: '/student/training/home', element: <TrainingHomePage /> },
      { path: '/student/training/remediation/run', element: <div>作答页桩</div> },
      { path: '/student/training/weak-points', element: <div>薄弱点图谱页桩</div> },
      { path: '/student/profile', element: <div>个人中心页桩</div> },
      { path: '/student/featured-sets', element: <div>精选题单页桩</div> },
      { path: '/student/training/targeted/run', element: <div>精选题作答页桩</div> },
    ],
    { initialEntries: ['/student/training/home'] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

/**
 * 学科参数化用例（Task 9）：可从任意 entry 渲染本页，并补全四卡目标路由桩，
 * 以便断言「带 ?subjectId= 跳转」时不报「No routes matched location」。
 */
function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/student/training/home', element: <TrainingHomePage /> },
      { path: '/student/training/targeted', element: <div>专项页桩</div> },
      { path: '/student/training/exam', element: <div>考试页桩</div> },
      { path: '/student/training/errors', element: <div>错题页桩</div> },
      { path: '/student/training/weak-points', element: <div>图谱页桩</div> },
      { path: '/student/training/remediation/run', element: <div>作答页桩</div> },
      { path: '/student/profile', element: <div>个人中心页桩</div> },
      { path: '/student/featured-sets', element: <div>精选题单页桩</div> },
      { path: '/student/training/targeted/run', element: <div>精选题作答页桩</div> },
    ],
    { initialEntries: [path] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

/** 等 effect 落地：三卡渲染 + overview 请求已发出。 */
async function renderSettled() {
  const utils = renderPage();
  expect(await screen.findByText('专项练习')).toBeInTheDocument();
  await waitFor(() => expect(getRemediationOverview).toHaveBeenCalled());
  await act(async () => {});
  return utils;
}

describe('TrainingHomePage 相似题专项练习提示条', () => {
  it('有未完成套题时显示提示条，题数按 itemCount - correctCount 计', async () => {
    getRemediationOverview.mockResolvedValue(overview());

    await renderSettled();

    expect(screen.getByText('相似题专项练习待完成：5 题 / 2 组')).toBeInTheDocument();
  });

  it('点击「开始练习」跳转到 /student/training/remediation/run', async () => {
    getRemediationOverview.mockResolvedValue(overview());

    const { router } = await renderSettled();

    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/student/training/remediation/run'),
    );
  });

  it('点关闭后提示条消失', async () => {
    getRemediationOverview.mockResolvedValue(overview());

    await renderSettled();
    expect(screen.getByText('相似题专项练习待完成：5 题 / 2 组')).toBeInTheDocument();

    fireEvent.click(screen.getByText('×'));

    await waitFor(() =>
      expect(screen.queryByText(/相似题专项练习待完成/)).toBeNull(),
    );
  });

  it('守卫：套题 active 但已全部答对（差值 0）时不渲染提示条', async () => {
    getRemediationOverview.mockResolvedValue(
      overview({ itemCount: 6, correctCount: 6 }),
    );

    await renderSettled();

    expect(screen.queryByText(/相似题专项练习待完成/)).toBeNull();
  });

  it('守卫：active 为 false 时不渲染提示条', async () => {
    getRemediationOverview.mockResolvedValue(overview({ active: false }));

    await renderSettled();

    expect(screen.queryByText(/相似题专项练习待完成/)).toBeNull();
  });

  it('overview 拉取失败：静默，三卡照常可点', async () => {
    getRemediationOverview.mockRejectedValue(new Error('boom'));

    await renderSettled();

    expect(screen.queryByText(/相似题专项练习待完成/)).toBeNull();
    expect(screen.getByText('专项练习')).toBeInTheDocument();
    expect(screen.getByText('真题考试')).toBeInTheDocument();
    expect(screen.getByText('错题练习')).toBeInTheDocument();
  });
});

describe('TrainingHomePage 薄弱点图谱入口（第 4 张卡）', () => {
  it('渲染第 4 张卡「薄弱点图谱」', async () => {
    getRemediationOverview.mockResolvedValue({ active: false, setId: 0, groupCount: 0, itemCount: 0, correctCount: 0 });

    await renderSettled();

    expect(screen.getByText('薄弱点图谱')).toBeInTheDocument();
  });

  it('点第 4 张卡跳 /student/training/weak-points', async () => {
    getRemediationOverview.mockResolvedValue({ active: false, setId: 0, groupCount: 0, itemCount: 0, correctCount: 0 });

    const { router } = await renderSettled();
    fireEvent.click(screen.getByRole('button', { name: '进入薄弱点图谱' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/weak-points'));
  });

  it('四卡排成 2×2（两行两列），不是一排四个', async () => {
    getRemediationOverview.mockResolvedValue({ active: false, setId: 0, groupCount: 0, itemCount: 0, correctCount: 0 });

    const { container } = await renderSettled();

    // 头脑风暴定稿的形状（entry-placement.html 的「A · 第 4 张卡」：专项/考试在上、
    // 错题/薄弱点图谱在下）。曾一度实现成 `lg:grid-cols-4` 一排四个——本用例钉住不许回退。
    const grid = container.querySelector<HTMLElement>('.grid');
    expect(grid).not.toBeNull();
    expect(grid?.className).toContain('sm:grid-cols-2');
    expect(grid?.className).not.toContain('lg:grid-cols-4');
    expect(grid?.querySelectorAll('button')).toHaveLength(4);
  });
});

describe('TrainingHomePage 学科参数化', () => {
  it('?subjectId=4：标题、错题学科、四卡链接都带物理', async () => {
    getRemediationOverview.mockResolvedValue(overview());
    const { router } = renderAt('/student/training/home?subjectId=4');

    expect(await screen.findByText('物理 · 训练')).toBeTruthy();
    await waitFor(() => expect(getTrainingErrorBook).toHaveBeenCalledWith({ subjectId: 4 }));
    // 新学科不发相似题请求、不渲染提示条
    expect(getRemediationOverview).not.toHaveBeenCalled();
    expect(screen.queryByText(/相似题专项练习待完成/)).toBeNull();

    fireEvent.click(screen.getByLabelText(/进入专项练习/));
    expect(router.state.location.pathname).toBe('/student/training/targeted');
    expect(router.state.location.search).toBe('?subjectId=4');
  });

  it('不带参：仍是数学标题且请求相似题（旧行为）', async () => {
    getRemediationOverview.mockResolvedValue(overview());
    renderAt('/student/training/home');
    expect(await screen.findByText('数学 · 训练')).toBeTruthy();
    await waitFor(() => expect(getRemediationOverview).toHaveBeenCalled());
    expect(getTrainingErrorBook).toHaveBeenCalledWith({ subjectId: 1 });
  });
});

describe('TrainingHomePage 新精选题单 Banner', () => {
  it('有未读精选题时显示 Banner，点击直接打开最新一条并进入作答页', async () => {
    getFeaturedUnreadSummary.mockResolvedValue({
      count: 2,
      latest: { publicationId: 1, title: '七年级数学精选' },
    });
    openFeaturedSet.mockResolvedValue({
      mode: 'featured',
      sessionUid: 'server-uid-banner',
      subjectId: 1,
      title: '七年级数学精选',
      questions: [{
        questionId: 101,
        text: '1 + 1 = ?',
        type: 'choice',
        options: ['A. 1', 'B. 2'],
        materialText: null,
        materialUrl: null,
      }],
    });

    const { router } = await renderSettled();

    expect(await screen.findByText('有 2 个新精选题单')).toBeInTheDocument();
    expect(screen.getByText('最新：七年级数学精选')).toBeInTheDocument();
    expect(getFeaturedUnreadSummary).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: '查看' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/student/training/targeted/run'),
    );
    expect(openFeaturedSet).toHaveBeenCalledWith(1);
    expect(JSON.parse(sessionStorage.getItem('training:targeted')!)).toMatchObject({
      mode: 'featured',
      sessionId: null,
      sessionUid: 'server-uid-banner',
    });
    expect(router.state.location.search).toContain('returnTo=%2Fstudent%2Ffeatured-sets');
  });

  it('未读数按当前学科请求：语文页传 subjectId=2，数学投递不串页', async () => {
    getFeaturedUnreadSummary.mockResolvedValue({ count: 0, latest: null });

    const { router } = renderAt('/student/training/home?subjectId=2');
    await waitFor(() => expect(getFeaturedUnreadSummary).toHaveBeenCalledWith(2));
    expect(router.state.location.pathname).toBe('/student/training/home');
    expect(screen.queryByText(/新精选题单/)).toBeNull();
  });

  it('count=0 时静默，不显示 Banner', async () => {    await renderSettled();

    expect(screen.queryByText(/新精选题单/)).toBeNull();
    expect(screen.getByRole('button', { name: '进入专项练习' })).toBeInTheDocument();
  });

  it('请求失败时静默，不阻塞四卡', async () => {
    getFeaturedUnreadSummary.mockRejectedValue(new Error('boom'));

    await renderSettled();

    expect(screen.queryByText(/新精选题单/)).toBeNull();
    expect(screen.getByRole('button', { name: '进入专项练习' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '进入真题考试' })).toBeInTheDocument();
  });

  it('Banner 排在相似题待办 Banner 之后', async () => {
    getRemediationOverview.mockResolvedValue(overview());
    getFeaturedUnreadSummary.mockResolvedValue({
      count: 1,
      latest: { publicationId: 1, title: '七年级数学精选' },
    });

    await renderSettled();
    expect(await screen.findByText('有 1 个新精选题单')).toBeInTheDocument();

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent('相似题专项练习待完成');
    expect(alerts[1]).toHaveTextContent('有 1 个新精选题单');
  });

  it('window.focus 时刷新未读数，不用定时器', async () => {
    getFeaturedUnreadSummary
      .mockResolvedValueOnce({ count: 1, latest: { publicationId: 1, title: '七年级数学精选' } })
      .mockResolvedValueOnce({ count: 3, latest: { publicationId: 2, title: '八年级数学精选' } });

    await renderSettled();
    expect(await screen.findByText('有 1 个新精选题单')).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(await screen.findByText('有 3 个新精选题单')).toBeInTheDocument();
    expect(screen.getByText('最新：八年级数学精选')).toBeInTheDocument();
    expect(getFeaturedUnreadSummary).toHaveBeenCalledTimes(2);
  });

  it('关闭只影响当前页面状态', async () => {
    getFeaturedUnreadSummary.mockResolvedValue({
      count: 1,
      latest: { publicationId: 1, title: '七年级数学精选' },
    });

    await renderSettled();
    expect(await screen.findByText('有 1 个新精选题单')).toBeInTheDocument();

    const banner = screen.getByText('有 1 个新精选题单').closest('[role="alert"]')!;
    fireEvent.click(within(banner as HTMLElement).getByText('×'));

    await waitFor(() => expect(screen.queryByText('有 1 个新精选题单')).toBeNull());
  });
});
