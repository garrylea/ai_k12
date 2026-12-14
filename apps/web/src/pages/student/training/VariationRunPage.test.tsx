import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import VariationRunPage from './VariationRunPage';
import { ApiError } from '@/services/api';

/**
 * 错题升级变式练习作答页（PRD §7.10，2026-10-11）。
 *
 * vitest globals:false —— 必须显式 import + 自己写 afterEach(cleanup)。
 * 用 fill_blank（textbox + 「提交」按钮）驱动，不用 choice（选项按钮的可访问名依赖选项文本，脆弱）。
 *
 * 与 RemediationRunPage 的关键差异被钉住：
 * - 空 pending 静默回错题本（不弹「完成」toast——没生成过就没有）；
 * - q.n 是 variationId、提交接口用 questionId（两者经 data 反查映射）；
 * - 无积分反馈（本页不发分，纯加练）。
 */

const getTrainingVariations = vi.hoisted(() => vi.fn());
const submitVariationAnswer = vi.hoisted(() => vi.fn());
const selfAssessVariation = vi.hoisted(() => vi.fn());
const getTrainingHint = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => vi.fn());
const getJudgeMode = vi.hoisted(() => vi.fn());

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getTrainingVariations,
    submitVariationAnswer,
    selfAssessVariation,
    getTrainingHint,
    getJudgeMode,
  };
});
// toast 是模块级函数（Toast.tsx）：桩掉它才能断言「只弹一次」
vi.mock('@/components/base/Toast', () => ({ toast: toastMock }));
// jsdom 无 ResizeObserver / canvas 2d：本文件打开草稿只验证面板显隐，白板本身另有专测
vi.mock('@/components/business/DraftWhiteboard', () => ({
  DraftWhiteboard: () => <div data-testid="whiteboard" />,
}));

const PATH = '/student/training/variations/run';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  getTrainingVariations.mockReset();
  submitVariationAnswer.mockReset();
  selfAssessVariation.mockReset();
  getTrainingHint.mockReset();
  toastMock.mockReset();
  getJudgeMode.mockReset();
  // 作答页 mount 即查询判题模式：默认无需同意，不改变既有加载/作答节奏
  getJudgeMode.mockResolvedValue({
    localAvailable: true,
    cloudConfigured: false,
    cloudModelKey: null,
    needsConsent: false,
    mode: 'local',
  });
});

/** RunExitGuard 用 useBlocker —— 必须是 data router（createMemoryRouter），且要传 initialEntries。 */
function renderPage(initialEntries: string[] = [PATH]) {
  const router = createMemoryRouter(
    [
      { path: PATH, element: <VariationRunPage /> },
      { path: '/student/training/errors', element: <div>错题本</div> },
    ],
    { initialEntries },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

const VAR_A = { variationId: 501, questionId: 88, errorBookId: 33, text: '变式一', type: 'fill_blank', options: null, difficulty: 1 };
const VAR_B = { variationId: 502, questionId: 89, errorBookId: 33, text: '变式二', type: 'fill_blank', options: null, difficulty: 1 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('VariationRunPage', () => {
  it('加载并渲染 pending 变式（标题计数）', async () => {
    getTrainingVariations.mockResolvedValue({ variations: [VAR_A, VAR_B] });

    renderPage();

    expect(await screen.findByText('变式一')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /待练 2 题/ })).toBeInTheDocument();
  });

  it('空 pending 静默跳回错题本（不弹完成 toast）', async () => {
    getTrainingVariations.mockResolvedValue({ variations: [] });

    const { router } = renderPage();

    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/errors'));
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('加载失败：toast + 回错题本', async () => {
    getTrainingVariations.mockRejectedValue(new Error('boom'));

    const { router } = renderPage();

    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/errors'));
    expect(toastMock).toHaveBeenCalledWith('error', 'boom');
  });

  it('?errorBookId= 透传给接口（错题本条目入口）', async () => {
    getTrainingVariations.mockResolvedValue({ variations: [] });

    const { router } = renderPage([`${PATH}?errorBookId=33`]);

    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/errors'));
    expect(getTrainingVariations).toHaveBeenCalledWith({ errorBookId: 33 });
  });

  it('query errorBookId 非法（abc / 0）按缺省处理：不带过滤拉全部', async () => {
    getTrainingVariations.mockResolvedValue({ variations: [] });

    renderPage([`${PATH}?errorBookId=abc`]);

    await waitFor(() => expect(getTrainingVariations).toHaveBeenCalledWith({ errorBookId: undefined }));
  });

  it('提交用 questionId（不是 variationId），答完末题先出结果页，「完成」后重拉为空 → 弹完成并回错题本', async () => {
    const user = userEvent.setup();
    getTrainingVariations
      .mockResolvedValueOnce({ variations: [VAR_A] })
      // 结果页「完成」后的重拉：已全部落定
      .mockResolvedValueOnce({ variations: [] });
    submitVariationAnswer.mockResolvedValue({
      isCorrect: true,
      method: 'exact',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      remainingCount: 0,
    });

    const { router } = renderPage();
    await screen.findByText('变式一');
    await user.type(screen.getByRole('textbox'), '4');
    await user.click(screen.getByRole('button', { name: '提交' }));

    // 提交载荷是 questionId=88（variationId=501 只作 runner key）
    await waitFor(() =>
      expect(submitVariationAnswer).toHaveBeenCalledWith({
        questionId: 88,
        studentAnswer: '4',
        judgeConsent: undefined,
      }),
    );
    // 先出结果页：不立即离开、也不重拉
    await screen.findByText('答题结果');
    expect(router.state.location.pathname).toBe(PATH);
    expect(getTrainingVariations).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/errors'));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('success', '变式练习完成'));
    expect(toastMock.mock.calls.filter(([t]) => t === 'success')).toHaveLength(1);
    expect(getTrainingVariations).toHaveBeenCalledTimes(2);
  });

  it('结果页「完成」重拉仍有 pending → 换轮次重挂（并发生成的新变式）', async () => {
    const user = userEvent.setup();
    getTrainingVariations
      .mockResolvedValueOnce({ variations: [VAR_A] })
      .mockResolvedValueOnce({ variations: [{ ...VAR_B, text: '新变式' }] });
    submitVariationAnswer.mockResolvedValue({
      isCorrect: false,
      method: 'exact',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      remainingCount: 1,
    });

    renderPage();
    await screen.findByText('变式一');
    await user.type(screen.getByRole('textbox'), 'x');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await screen.findByText('答题结果');
    await user.click(screen.getByRole('button', { name: '完成' }));

    expect(await screen.findByText('新变式')).toBeInTheDocument();
    expect(getTrainingVariations).toHaveBeenCalledTimes(2);
  });

  /**
   * 重拉在途时结果页不能消失：否则 React 会立刻换回旧一轮作答页，学生看到陈旧题、
   * 甚至能重交。双击「完成」也只允许发一次重拉（finishingRef）。
   */
  it('「完成」后重拉未返回前结果页保持展示，重复点击只发一次重拉', async () => {
    const user = userEvent.setup();
    const reload = deferred<{ variations: Array<typeof VAR_B> }>();
    getTrainingVariations
      .mockResolvedValueOnce({ variations: [VAR_A] })
      .mockReturnValueOnce(reload.promise);
    submitVariationAnswer.mockResolvedValue({
      isCorrect: true,
      method: 'exact',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      remainingCount: 0,
    });

    renderPage();
    await screen.findByText('变式一');
    await user.type(screen.getByRole('textbox'), '4');
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('答题结果');

    await user.click(screen.getByRole('button', { name: '完成' }));

    // 重拉在途：结果页仍在，旧一轮作答页（输入框/提交按钮）不出现
    expect(screen.getByText('答题结果')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: '提交' })).toBeNull();

    // 再点一次「完成」不会重复重拉
    await user.click(screen.getByRole('button', { name: '完成' }));
    expect(getTrainingVariations).toHaveBeenCalledTimes(2);

    await act(async () => {
      reload.resolve({ variations: [{ ...VAR_B, text: '新变式' }] });
    });

    // 重拉返回后才切到新一轮
    expect(await screen.findByText('新变式')).toBeInTheDocument();
    expect(screen.queryByText('答题结果')).toBeNull();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('主观题：needsSelfAssessment → 结果页自评「我做对了」，落库用 questionId', async () => {
    const user = userEvent.setup();
    submitVariationAnswer.mockResolvedValue({
      isCorrect: null,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: true,
      referenceAnswer: '参考答案',
      explanation: null,
      remainingCount: 1,
    });
    selfAssessVariation.mockResolvedValue({
      isCorrect: true,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      remainingCount: 0,
    });
    getTrainingVariations
      .mockResolvedValueOnce({ variations: [{ ...VAR_A, type: 'short_answer', text: '说说你的理解' }] })
      // 结果页「完成」后的重拉：自评落定，无 pending
      .mockResolvedValue({ variations: [] });

    const { router } = renderPage();
    await screen.findByText('说说你的理解');
    await user.type(screen.getByRole('textbox'), '我的答案');
    await user.click(screen.getByRole('button', { name: '提交' }));

    // 结果页出现，主观题在结果页统一自评（不在答题区内联自评）
    await screen.findByText('答题结果');
    await user.click(screen.getByRole('button', { name: '我做对了' }));

    await waitFor(() =>
      expect(selfAssessVariation).toHaveBeenCalledWith({ questionId: 88, assessment: 'correct' }),
    );
    // 自评结论写回结果快照：待自评按钮消失、显示已自评
    await waitFor(() => expect(screen.queryByRole('button', { name: '我做对了' })).toBeNull());
    expect(screen.getByText('已自评：做对了')).toBeInTheDocument();

    // 「完成」才走离开逻辑
    expect(router.state.location.pathname).toBe(PATH);
    await user.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/errors'));
  });

  it('主观题结果页自评「我做错了」：assessment 原样传给 self-assess 端点', async () => {
    const user = userEvent.setup();
    submitVariationAnswer.mockResolvedValue({
      isCorrect: null,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: true,
      referenceAnswer: '参考答案',
      explanation: null,
      remainingCount: 1,
    });
    selfAssessVariation.mockResolvedValue({
      isCorrect: false,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      remainingCount: 0,
    });
    getTrainingVariations
      .mockResolvedValueOnce({ variations: [{ ...VAR_A, type: 'short_answer', text: '说说你的理解' }] })
      .mockResolvedValue({ variations: [] });

    renderPage();
    await screen.findByText('说说你的理解');
    await user.type(screen.getByRole('textbox'), '我的答案');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await screen.findByText('答题结果');
    await user.click(screen.getByRole('button', { name: '我做错了' }));

    await waitFor(() =>
      expect(selfAssessVariation).toHaveBeenCalledWith({ questionId: 88, assessment: 'incorrect' }),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: '我做错了' })).toBeNull());
    expect(screen.getByText('已自评：做错了')).toBeInTheDocument();
  });

  it('提交被 4xx 拒绝：弹服务端原话，不说「检查网络」', async () => {
    const user = userEvent.setup();
    getTrainingVariations.mockResolvedValue({ variations: [VAR_A] });
    submitVariationAnswer.mockRejectedValue(new ApiError(1001, '该变式题不在待练清单或已作答', false, 400));

    renderPage();
    await screen.findByText('变式一');
    await user.type(screen.getByRole('textbox'), '4');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith('error', '该变式题不在待练清单或已作答'),
    );
    expect(toastMock).not.toHaveBeenCalledWith('error', '答案提交失败，请检查网络后重试');
  });

  it('提交网络失败（无 status）：提示「检查网络后重试」', async () => {
    const user = userEvent.setup();
    getTrainingVariations.mockResolvedValue({ variations: [VAR_A] });
    submitVariationAnswer.mockRejectedValue(new Error('network down'));

    renderPage();
    await screen.findByText('变式一');
    await user.type(screen.getByRole('textbox'), '4');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith('error', '答案提交失败，请检查网络后重试'),
    );
  });

  it('变式题显示来源标签与试卷题号', async () => {
    getTrainingVariations.mockResolvedValue({ variations: [
      { ...VAR_A, source: 'variation', questionNo: 12 },
    ] });
    renderPage();
    const line = await screen.findByTestId('question-source');
    expect(line).toHaveTextContent('来源：变式练习');
    expect(line).toHaveTextContent('试卷第 12 题');
  });

  it('等待 AI 判题时不显示草稿面板与入口', async () => {
    const pending = deferred<Record<string, unknown>>();
    getTrainingVariations.mockResolvedValue({ variations: [VAR_A] });
    submitVariationAnswer.mockReturnValue(pending.promise);

    renderPage();
    await screen.findByText('变式一');
    fireEvent.click(screen.getByRole('button', { name: '草稿' }));
    expect(await screen.findByRole('dialog', { name: '草稿' })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '4' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });

    expect(screen.getByText('判题中，请稍候…')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '草稿' })).toBeNull();
    expect(screen.queryByRole('button', { name: '草稿' })).toBeNull();

    await act(async () => {
      pending.resolve({
        isCorrect: true, method: 'exact', errorType: null, needsSelfAssessment: false,
        referenceAnswer: null, explanation: null, remainingCount: 0,
      });
    });
    expect(await screen.findByText('答题结果')).toBeInTheDocument();
  });
});
