import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import RemediationRunPage from './RemediationRunPage';
import { ApiError } from '@/services/api';

/**
 * 相似题专项（错题补偿套题）作答页。
 *
 * vitest globals:false —— 必须显式 import + 自己写 afterEach(cleanup)。
 * 用 fill_blank（textbox + 「提交」按钮）驱动，不用 choice（选项按钮的可访问名依赖选项文本，脆弱）。
 */

const getRemediationQuestions = vi.hoisted(() => vi.fn());
const submitRemediationAnswer = vi.hoisted(() => vi.fn());
const selfAssessRemediation = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return { ...actual, getRemediationQuestions, submitRemediationAnswer, selfAssessRemediation };
});
// toast 是模块级函数（Toast.tsx）：桩掉它才能断言「只弹一次」
vi.mock('@/components/base/Toast', () => ({ toast: toastMock }));

const PATH = '/student/training/remediation/run';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  getRemediationQuestions.mockReset();
  submitRemediationAnswer.mockReset();
  selfAssessRemediation.mockReset();
  toastMock.mockReset();
});

/** RunExitGuard 用 useBlocker —— 必须是 data router（createMemoryRouter），且要传 initialEntries。 */
function renderPage() {
  const router = createMemoryRouter(
    [
      { path: PATH, element: <RemediationRunPage /> },
      { path: '/student/training/home', element: <div>训练首页</div> },
    ],
    // 缺 initialEntries 时默认入口是 '/'，路由表里没有 '/' → 什么都不渲染、findByText 必然超时
    { initialEntries: [PATH] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

describe('RemediationRunPage', () => {
  it('加载并渲染套题题目', async () => {
    getRemediationQuestions.mockResolvedValue({
      questions: [{ questionId: 11, text: '1+1=?', type: 'fill_blank', options: null }],
      itemCount: 1,
      correctCount: 0,
    });

    renderPage();

    expect(await screen.findByText('1+1=?')).toBeInTheDocument();
  });

  it('空套题跳回训练首页', async () => {
    getRemediationQuestions.mockResolvedValue({ questions: [], itemCount: 0, correctCount: 0 });

    const { router } = renderPage();

    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/home'));
  });

  /**
   * 末题答对（submit 返回 setCompleted）：先出结果页，不立即导航。
   *
   * 完成标记只置 `pendingCompletedRef`，等结果页「完成」再走 `handleCompleted`：
   *  - 结果页出现前不得导航 / 弹「已清零」toast；
   *  - 「完成」触发清零收尾（导航 + toast），且**不再重拉**（getRemediationQuestions 只调 1 次）；
   *  - completedRef 幂等守卫保证 success 只有一条。
   */
  it('末题答对：结果页先展示，「完成」才清零导航且不重拉，只弹一次「已清零」', async () => {
    const user = userEvent.setup();
    getRemediationQuestions
      .mockResolvedValueOnce({
        questions: [{ questionId: 11, text: '唯一一题', type: 'fill_blank', options: null }],
        itemCount: 1,
        correctCount: 0,
      })
      // 兜底（完成后不应再重拉）：万一漏了 pending 标记，第二条断言能干净地变红
      .mockResolvedValue({ questions: [], itemCount: 1, correctCount: 1 });
    submitRemediationAnswer.mockResolvedValue({
      isCorrect: true,
      method: 'exact',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      points: { pointsAwarded: 4, balance: 104, totalEarned: 504, levelUp: null },
      setCompleted: true,
      remainingCount: 0,
    });

    const { router } = renderPage();
    await screen.findByText('唯一一题');
    await user.type(screen.getByRole('textbox'), '2');
    await user.click(screen.getByRole('button', { name: '提交' }));

    // 先把结果页交给学生：不立即离开、不弹完成 toast、不重拉
    await screen.findByText('答题结果');
    expect(router.state.location.pathname).toBe(PATH);
    expect(toastMock).not.toHaveBeenCalledWith('success', '套题全部答对，已清零');
    expect(getRemediationQuestions).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/home'));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith('success', '套题全部答对，已清零'),
    );
    // 幂等不变量：两处 completedRef 守卫都在时只会有这一条 success
    expect(toastMock.mock.calls.filter(([t]) => t === 'success')).toHaveLength(1);
    // pendingCompleted 分支直接 handleCompleted，不再走 reloadOrLeave
    expect(getRemediationQuestions).toHaveBeenCalledTimes(1);
  });

  /**
   * 结果页「完成」重拉失败：不能卡死在「判题中，请稍候…」。
   *
   * 末题答完但没全对（setCompleted=false）→ runner 触发 onFinish → 先出结果页；
   * 点「完成」后重拉待答项失败。reloadOrLeave 必须 catch：否则请求 reject 后排一个
   * unhandled rejection，学生也没有可见反馈。现在应弹一条 error 提示并回训练首页
   * （题目与进度都在服务端，重进即续做）。
   */
  it('结果页「完成」重拉失败：弹 error 并回训练首页，不卡在判题中', async () => {
    const user = userEvent.setup();
    getRemediationQuestions
      .mockResolvedValueOnce({
        questions: [{ questionId: 11, text: '唯一一题', type: 'fill_blank', options: null }],
        itemCount: 2,
        correctCount: 0,
      })
      // 「完成」后的重拉：网络失败
      .mockRejectedValueOnce(new Error('network down'));
    submitRemediationAnswer.mockResolvedValue({
      isCorrect: false,
      method: 'exact',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      points: null,
      setCompleted: false,
      remainingCount: 1,
    });

    const { router } = renderPage();
    await screen.findByText('唯一一题');
    await user.type(screen.getByRole('textbox'), '9');
    await user.click(screen.getByRole('button', { name: '提交' }));

    // 结果页先出现，不卡在判题态
    await screen.findByText('答题结果');
    expect(screen.queryByText('判题中，请稍候…')).toBeNull();

    await user.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/home'));
    expect(toastMock).toHaveBeenCalledWith(
      'error',
      '网络不太稳定，请回训练首页重新进入相似题专项',
    );
  });

  /**
   * 本轮没全对：结果页「完成」重拉 → 换轮次重挂 runner，只渲染仍未答对的题。
   *
   * 这是除「全对离场」外**最主要的正常路径**（答错一题就要再战一轮），此前没有用例覆盖。
   * 它钉三件事：① `reloadOrLeave` 的 else 分支确实执行 setData + round+1；
   * ② 换轮次真的重挂并渲染新题单（`key={round}` 生效）；③ 头部计数在轮次边界刷新
   * （同轮内不刷新是已知的 F2 小问题，此处顺带把「边界会刷新」钉住）。
   */
  it('本轮答错 → 结果页「完成」重拉后换轮次重挂，只渲染仍未答对的题', async () => {
    const user = userEvent.setup();
    getRemediationQuestions
      .mockResolvedValueOnce({
        questions: [
          { questionId: 11, text: '第一题', type: 'fill_blank', options: null },
          { questionId: 12, text: '第二题', type: 'fill_blank', options: null },
        ],
        itemCount: 2,
        correctCount: 0,
      })
      // 「完成」后的重拉：第 1 题答错留在套题里，第 2 题已答对
      .mockResolvedValueOnce({
        questions: [{ questionId: 11, text: '第一题（重出）', type: 'fill_blank', options: null }],
        itemCount: 2,
        correctCount: 1,
      });
    submitRemediationAnswer.mockResolvedValue({
      isCorrect: false,
      method: 'exact',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      points: null,
      setCompleted: false,
      remainingCount: 1,
    });

    renderPage();
    await screen.findByText('第一题');
    expect(screen.getByRole('heading', { name: /已答对 0\/2/ })).toBeInTheDocument();

    // 第 1 题 → 自动进第 2 题；第 2 题提交后触发 onFinish，先出结果页
    await user.type(screen.getByRole('textbox'), 'x');
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('第二题');
    await user.type(screen.getByRole('textbox'), 'y');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await screen.findByText('答题结果');
    await user.click(screen.getByRole('button', { name: '完成' }));

    // 换轮次后只剩未答对的第 1 题；头部计数取到重拉后的 1/2
    expect(await screen.findByText('第一题（重出）')).toBeInTheDocument();
    expect(screen.queryByText('第二题')).toBeNull();
    expect(screen.getByRole('heading', { name: /已答对 1\/2/ })).toBeInTheDocument();
    expect(getRemediationQuestions).toHaveBeenCalledTimes(2);
  });

  /**
   * 主观题在结果页统一自评（deferSelfAssess）：答题区不再内联自评。
   * 自评落库后结论写回结果快照；「完成」再走重拉。
   */
  it('主观题：结果页自评「我做错了」，落库用 questionId，完成后重拉', async () => {
    const user = userEvent.setup();
    getRemediationQuestions
      .mockResolvedValueOnce({
        questions: [{ questionId: 11, text: '说说你的理解', type: 'short_answer', options: null }],
        itemCount: 1,
        correctCount: 0,
      })
      // 「完成」后的重拉：该题仍未答对，重出
      .mockResolvedValueOnce({
        questions: [{ questionId: 11, text: '说说你的理解（重出）', type: 'short_answer', options: null }],
        itemCount: 1,
        correctCount: 0,
      });
    submitRemediationAnswer.mockResolvedValue({
      isCorrect: null,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: true,
      referenceAnswer: '参考答案',
      explanation: null,
      points: null,
      setCompleted: false,
      remainingCount: 1,
    });
    selfAssessRemediation.mockResolvedValue({
      isCorrect: false,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      points: null,
      setCompleted: false,
      remainingCount: 1,
    });

    renderPage();
    await screen.findByText('说说你的理解');
    await user.type(screen.getByRole('textbox'), '我的答案');
    await user.click(screen.getByRole('button', { name: '提交' }));

    // 结果页出现（不在答题区内联自评）
    await screen.findByText('答题结果');
    await user.click(screen.getByRole('button', { name: '我做错了' }));

    await waitFor(() =>
      expect(selfAssessRemediation).toHaveBeenCalledWith({ questionId: 11, assessment: 'incorrect' }),
    );
    // 自评结论写回结果快照：待自评按钮消失、显示已自评
    await waitFor(() => expect(screen.queryByRole('button', { name: '我做错了' })).toBeNull());
    expect(screen.getByText('已自评：做错了')).toBeInTheDocument();

    // 「完成」才走重拉/换轮次
    await user.click(screen.getByRole('button', { name: '完成' }));
    expect(await screen.findByText('说说你的理解（重出）')).toBeInTheDocument();
    expect(getRemediationQuestions).toHaveBeenCalledTimes(2);
  });

  /**
   * 结果页自评即清零套题（selfAssessRemediation 返回 setCompleted）：
   * 完成标记只置 pendingCompletedRef，结果页仍展示；点「完成」走 handleCompleted
   * 导航回首页，且**不再重拉**。
   */
  it('结果页自评触发 setCompleted：结果页仍展示，「完成」清零导航且不重拉', async () => {
    const user = userEvent.setup();
    getRemediationQuestions.mockResolvedValueOnce({
      questions: [{ questionId: 11, text: '说说你的理解', type: 'short_answer', options: null }],
      itemCount: 1,
      correctCount: 0,
    });
    submitRemediationAnswer.mockResolvedValue({
      isCorrect: null,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: true,
      referenceAnswer: '参考答案',
      explanation: null,
      points: null,
      setCompleted: false,
      remainingCount: 1,
    });
    selfAssessRemediation.mockResolvedValue({
      isCorrect: true,
      method: 'self_assess',
      errorType: null,
      needsSelfAssessment: false,
      referenceAnswer: null,
      explanation: null,
      points: { pointsAwarded: 4, balance: 104, totalEarned: 504, levelUp: null },
      setCompleted: true,
      remainingCount: 0,
    });

    const { router } = renderPage();
    await screen.findByText('说说你的理解');
    await user.type(screen.getByRole('textbox'), '我的答案');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await screen.findByText('答题结果');
    await user.click(screen.getByRole('button', { name: '我做对了' }));

    await waitFor(() =>
      expect(selfAssessRemediation).toHaveBeenCalledWith({ questionId: 11, assessment: 'correct' }),
    );
    // 已置完成标记，但结果页仍展示（不立即导航）
    expect(router.state.location.pathname).toBe(PATH);
    expect(screen.getByText('答题结果')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/home'));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith('success', '套题全部答对，已清零'),
    );
    // pendingCompleted 分支直接 handleCompleted，不再重拉
    expect(getRemediationQuestions).toHaveBeenCalledTimes(1);
  });

  /**
   * 提交失败的两条文案分支（此前 catch 无覆盖 —— T12-M2）。
   *
   * 4xx 是业务性拒绝（该题已答对 / 不在套题 / 已无进行中套题，如另一标签页刚清套），
   * 服务端 message 本身就是可照做的指引；网络失败没有 status，才该说「检查网络」。
   * 引错方向比不说更糟，故两条都要钉住。
   */
  it('提交被 4xx 拒绝：弹服务端原话，不说「检查网络」', async () => {
    const user = userEvent.setup();
    getRemediationQuestions.mockResolvedValue({
      questions: [{ questionId: 11, text: '唯一一题', type: 'fill_blank', options: null }],
      itemCount: 1,
      correctCount: 0,
    });
    submitRemediationAnswer.mockRejectedValue(
      new ApiError(1001, '该题已答对，无需重复作答', false, 400),
    );

    renderPage();
    await screen.findByText('唯一一题');
    await user.type(screen.getByRole('textbox'), '2');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith('error', '该题已答对，无需重复作答'),
    );
    expect(toastMock).not.toHaveBeenCalledWith('error', '答案提交失败，请检查网络后重试');
  });

  it('提交网络失败（无 status）：仍提示「检查网络后重试」', async () => {
    const user = userEvent.setup();
    getRemediationQuestions.mockResolvedValue({
      questions: [{ questionId: 11, text: '唯一一题', type: 'fill_blank', options: null }],
      itemCount: 1,
      correctCount: 0,
    });
    submitRemediationAnswer.mockRejectedValue(new Error('network down'));

    renderPage();
    await screen.findByText('唯一一题');
    await user.type(screen.getByRole('textbox'), '2');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith('error', '答案提交失败，请检查网络后重试'),
    );
  });
});
