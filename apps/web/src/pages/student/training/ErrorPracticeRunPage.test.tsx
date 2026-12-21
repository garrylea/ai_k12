import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import ErrorPracticeRunPage from './ErrorPracticeRunPage';
import {
  bumpTrainingErrorLevels,
  completeSpecialSession,
  getTrainingExplanations,
  getTrainingVariations,
  judgeTraining,
  selfAssessTraining,
  type JudgeResult,
  type TrainingErrorBookEntry,
} from '@/services/api';
import { usePointsStore } from '@/store/pointsStore';
import { PointsToast } from '@/components/business/PointsToast';

/**
 * 错题重练答题页接发分反馈（计划 §3 Task 7c）。
 *
 * 本页是**甲类**：分数就在判题响应里（`pointsAwarded` / `awardReason`），
 * 它**不调** `completeTrainingSession`（没有会话），也不自己判断「什么时候弹什么」——
 * 一律交给共享决策模块 `usePointsFeedback`。这里钉住三件事：
 * 判题发分时 push 的参数正确、幂等命中（0 分无 reason）静默、
 * 已达上限（0 分 + `daily_limit`）弹中性文案而不是当错误。
 *
 * 轻反馈组件 `PointsToast` 一并挂上：它是全站唯一渲染队列的地方，
 * 只断言 store 会漏掉「文案其实没渲染出来」这类问题。
 *
 * 2026-10-11 增补：结果页变式提示卡——进 result 立即查 pending，仍错>0 且首次为空
 * 则 8s 补查一次（D7）；查到即渲染 VariationOfferCard。
 *
 * vitest globals:false —— 必须显式 import + 自己写 afterEach(cleanup)。
 */
afterEach(() => {
  cleanup();
  // store 是模块级单例，用例之间要清空队列，否则上一条的 toast 串到下一条
  usePointsStore.setState({ queue: [], revision: 0 });
  sessionStorage.clear();
});

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    judgeTraining: vi.fn(),
    bumpTrainingErrorLevels: vi.fn(),
    getTrainingExplanations: vi.fn(),
    getTrainingVariations: vi.fn(),
    selfAssessTraining: vi.fn(),
    completeSpecialSession: vi.fn(),
    // 作答页挂载即查询判题模式：默认无需同意，别在 jsdom 里真发 fetch
    getJudgeMode: vi.fn().mockResolvedValue({
      localAvailable: true,
      cloudConfigured: false,
      cloudModelKey: null,
      needsConsent: false,
      mode: 'local',
    }),
  };
});

const judgeMock = vi.mocked(judgeTraining);

// 捕获 AnswerResultList 收到的 props（仍渲染真实组件，不影响既有用例）
const resultListProps = vi.hoisted(() => ({
  latest: null as { explanationQuestionIdByN?: Record<string, number> } | null,
}));
vi.mock('@/components/business/AnswerResultList', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/business/AnswerResultList')>();
  return {
    ...actual,
    AnswerResultList: (props: Parameters<typeof actual.AnswerResultList>[0]) => {
      resultListProps.latest = props;
      return actual.AnswerResultList(props);
    },
  };
});
const bumpMock = vi.mocked(bumpTrainingErrorLevels);
const explanationsMock = vi.mocked(getTrainingExplanations);
const variationsMock = vi.mocked(getTrainingVariations);
const selfAssessMock = vi.mocked(selfAssessTraining);
const completeSpecialMock = vi.mocked(completeSpecialSession);

// jsdom 无 ResizeObserver / canvas 2d：本文件打开草稿只验证面板显隐，白板本身另有专测
vi.mock('@/components/business/DraftWhiteboard', () => ({
  DraftWhiteboard: () => <div data-testid="whiteboard" />,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const ENTRY: TrainingErrorBookEntry = {
  errorBookId: 9001,
  questionId: 101,
  questionText: '1 + 1 = ?',
  type: 'choice',
  fullScore: 10,
  level: 1,
  createdAt: '2026-09-01',
  kpIds: [],
  options: ['A. 1', 'B. 2'],
  source: null,
  answerable: true,
};

/** 判题结果：本页只关心发分字段，其余给最小可用值。 */
function judged(overrides: Partial<JudgeResult> = {}): JudgeResult {
  return { questionId: 101, isCorrect: true, method: 'exact', pointsAwarded: 0, ...overrides };
}

/** RunExitGuard 用 useBlocker —— 必须是 data router（createMemoryRouter）。
 *  第二条路由是结果页「确认」离开后的落点，用来断言导航真的发生了。 */
function renderPage() {
  const router = createMemoryRouter(
    [
      { path: '/', element: (
        <>
          <ErrorPracticeRunPage />
          <PointsToast />
        </>
      ) },
      { path: '/student/training/errors', element: <div>已回到错题列表</div> },
    ],
    { initialEntries: ['/'] },
  );
  return render(<RouterProvider router={router} />);
}

/** 答完唯一一题（点选 B）并提交。 */
async function answerOnlyQuestion() {
  renderPage();
  fireEvent.click(screen.getAllByRole('radio')[1]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '提交' }));
  });
}

describe('ErrorPracticeRunPage 发分反馈', () => {
  beforeEach(() => {
    judgeMock.mockReset();
    bumpMock.mockReset();
    explanationsMock.mockReset();
    variationsMock.mockReset();
    completeSpecialMock.mockReset();
    bumpMock.mockResolvedValue(undefined);
    explanationsMock.mockResolvedValue({ explanations: {}, approaches: {} });
    variationsMock.mockResolvedValue({ variations: [] });
    completeSpecialMock.mockResolvedValue({ completed: true });
    sessionStorage.setItem('training:errors', JSON.stringify([ENTRY]));
  });

  it('答对题题库已有解析：预取包含全部题，点击查看解析直接展开不出现模型选择', async () => {
    judgeMock.mockResolvedValue(judged({ isCorrect: true }));
    explanationsMock.mockResolvedValue({ explanations: { 101: '错题页已有解析' }, approaches: {} });

    await answerOnlyQuestion();
    await screen.findByText('答题结果');
    await waitFor(() => expect(explanationsMock).toHaveBeenCalledWith([101]));
    await userEvent.click(await screen.findByRole('button', { name: '查看解析' }));
    expect(screen.getByText('错题页已有解析')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '本地模型' })).toBeNull();
  });

  it('结果页按需解析映射：key 为 String(errorBookId)、值为 questionId', async () => {
    judgeMock.mockResolvedValue(judged({ pointsAwarded: 0 }));

    await answerOnlyQuestion();
    await screen.findByText('答题结果');

    expect(resultListProps.latest?.explanationQuestionIdByN).toEqual({ '9001': 101 });
  });

  it('判题发分（pointsAwarded > 0）→ push 轻反馈，标题是「错题订正」', async () => {
    judgeMock.mockResolvedValue(judged({ pointsAwarded: 8 }));

    await answerOnlyQuestion();

    expect(judgeMock).toHaveBeenCalledWith(
      expect.objectContaining({ questionId: 101, subjectId: 1, source: 'error_practice' }),
    );
    expect(usePointsStore.getState().queue).toHaveLength(1);
    expect(usePointsStore.getState().queue[0]).toMatchObject({ points: 8, title: '错题订正' });
    expect(screen.getByText('+8 分')).toBeTruthy();
  });

  it('0 分且无 reason（幂等命中 / 没清掉错题）→ 静默，不 push 也不报错', async () => {
    judgeMock.mockResolvedValue(judged({ pointsAwarded: 0 }));

    await answerOnlyQuestion();

    expect(usePointsStore.getState().queue).toHaveLength(0);
    // 学习流程照走：结果页正常渲染
    expect(screen.getByText('答题结果')).toBeTruthy();
  });

  it('0 分 + daily_limit → 弹中性文案「今日该任务积分已达上限」，不是错误', async () => {
    judgeMock.mockResolvedValue(judged({ pointsAwarded: 0, awardReason: 'daily_limit' }));

    await answerOnlyQuestion();

    expect(usePointsStore.getState().queue).toHaveLength(1);
    expect(usePointsStore.getState().queue[0]).toMatchObject({ points: 0, title: '错题订正' });
    expect(screen.getByText('今日该任务积分已达上限')).toBeTruthy();
  });

  /**
   * 会话结束后的守卫回归钉子（2026-09-22，与专项练习同批报障）：
   * 答完最后一题后点结果页「确认」= 正常结束、回错题列表，不得再弹
   * 「确认离开 / 继续答题」—— 守卫只保护「没答完就想走」。
   */
  it('答完最后一题后点结果页「确认」：直接离开，不弹退出守卫', async () => {
    judgeMock.mockResolvedValue(judged({ pointsAwarded: 8 }));

    await answerOnlyQuestion();
    await screen.findByText('答题结果');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认' }));
    });

    expect(screen.queryByRole('button', { name: '确认离开' })).toBeNull();
    expect(screen.queryByRole('button', { name: '继续答题' })).toBeNull();
    expect(await screen.findByText('已回到错题列表')).toBeTruthy();
  });
});

describe('ErrorPracticeRunPage 变式提示卡（2026-10-11）', () => {
  beforeEach(() => {
    judgeMock.mockReset();
    bumpMock.mockReset();
    explanationsMock.mockReset();
    variationsMock.mockReset();
    completeSpecialMock.mockReset();
    bumpMock.mockResolvedValue(undefined);
    explanationsMock.mockResolvedValue({ explanations: {}, approaches: {} });
    variationsMock.mockResolvedValue({ variations: [] });
    completeSpecialMock.mockResolvedValue({ completed: true });
    sessionStorage.setItem('training:errors', JSON.stringify([ENTRY]));
  });

  it('有仍错题且查到 pending 变式 → 结果页渲染提示卡', async () => {
    // 答错（仍错 → bump）后服务端已生成变式
    judgeMock.mockResolvedValue(judged({ isCorrect: false, pointsAwarded: 0 }));
    variationsMock.mockResolvedValue({
      variations: [
        { variationId: 501, questionId: 88, errorBookId: 9001, text: '变式一', type: 'choice', options: null, difficulty: 1 },
      ],
    });

    await answerOnlyQuestion();
    await screen.findByText('答题结果');

    expect(await screen.findByTestId('variation-offer-slot')).toBeInTheDocument();
    expect(screen.getByText(/已为本次仍错的错题生成 1 道变式练习/)).toBeInTheDocument();
  });

  it('全答对（无仍错题）→ 不查变式、不渲染卡', async () => {
    judgeMock.mockResolvedValue(judged({ isCorrect: true, pointsAwarded: 0 }));

    await answerOnlyQuestion();
    await screen.findByText('答题结果');

    // 等一拍确认没有补查发生
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(variationsMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('variation-offer-slot')).toBeNull();
  });

  /**
   * fake timers 与 waitFor、findBy 系列不兼容（轮询靠 setTimeout 会挂死），
   * 两个 8s 补查用例全用 getBy/queryBy + advanceTimersByTimeAsync 手动驱动。
   */
  const flushFake = async () => {
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
    }
  };

  it('仍错但首次查询为空（LLM 还在生成）→ 8s 后补查一次，查到即出卡（D7）', async () => {
    vi.useFakeTimers();
    try {
      judgeMock.mockResolvedValue(judged({ isCorrect: false, pointsAwarded: 0 }));
      variationsMock
        .mockResolvedValueOnce({ variations: [] }) // 立即查：还没生成完
        .mockResolvedValueOnce({
          variations: [
            { variationId: 501, questionId: 88, errorBookId: 9001, text: '变式一', type: 'choice', options: null, difficulty: 1 },
          ],
        }); // 8s 后补查：已落库

      renderPage();
      fireEvent.click(screen.getAllByRole('radio')[1]);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '提交' }));
      });
      await flushFake();

      expect(screen.getByText('答题结果')).toBeTruthy();
      expect(screen.queryByTestId('variation-offer-slot')).toBeNull();
      expect(variationsMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8000);
      });
      await flushFake();

      expect(screen.getByTestId('variation-offer-slot')).toBeTruthy();
      expect(screen.getByText(/已为本次仍错的错题生成 1 道变式练习/)).toBeTruthy();
      // 只补查一次（非轮询）
      expect(variationsMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('8s 补查仍为空 → 静默不渲染（错题本入口是兜底）', async () => {
    vi.useFakeTimers();
    try {
      judgeMock.mockResolvedValue(judged({ isCorrect: false, pointsAwarded: 0 }));
      variationsMock.mockResolvedValue({ variations: [] });

      renderPage();
      fireEvent.click(screen.getAllByRole('radio')[1]);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '提交' }));
      });
      await flushFake();

      expect(screen.getByText('答题结果')).toBeTruthy();
      expect(screen.queryByTestId('variation-offer-slot')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8000);
      });
      await flushFake();

      expect(screen.queryByTestId('variation-offer-slot')).toBeNull();
      expect(variationsMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Task 10（2026-11-26）：错题练习补会话 uid，让判题/自评进事务结算；
 * 完成后 best-effort 调专项会话完成端点。uid 由页面生成，三处必须同一个。
 */
describe('ErrorPracticeRunPage 会话 uid 与完成端点（Task 10）', () => {
  beforeEach(() => {
    judgeMock.mockReset();
    bumpMock.mockReset();
    explanationsMock.mockReset();
    variationsMock.mockReset();
    selfAssessMock.mockReset();
    completeSpecialMock.mockReset();
    bumpMock.mockResolvedValue(undefined);
    explanationsMock.mockResolvedValue({ explanations: {}, approaches: {} });
    variationsMock.mockResolvedValue({ variations: [] });
    selfAssessMock.mockResolvedValue({});
    completeSpecialMock.mockResolvedValue({ completed: true });
    sessionStorage.setItem('training:errors', JSON.stringify([ENTRY]));
  });

  it('judge 带 sessionUid/title/题数/题号，完成时调 completeSpecialSession(同一 uid)', async () => {
    judgeMock.mockResolvedValue(judged({ pointsAwarded: 0 }));

    await answerOnlyQuestion();
    await screen.findByText('答题结果');

    const arg = judgeMock.mock.calls[0][0] as Record<string, unknown>;
    expect(typeof arg.sessionUid).toBe('string');
    expect((arg.sessionUid as string).length).toBeGreaterThan(0);
    expect(arg).toMatchObject({
      title: '错题练习', questionCount: 1, questionOrder: 1, source: 'error_practice',
    });
    expect(completeSpecialMock).toHaveBeenCalledWith(arg.sessionUid);
  });

  it('主观题在结果页自评，带与判题相同的 sessionUid', async () => {
    const proof: TrainingErrorBookEntry = {
      ...ENTRY, errorBookId: 9002, questionId: 102, questionText: '证明题', type: 'proof',
    };
    sessionStorage.setItem('training:errors', JSON.stringify([proof]));
    judgeMock.mockResolvedValue(judged({
      questionId: 102, isCorrect: null, method: 'self_assess', needsSelfAssessment: true,
    }));

    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByRole('button', { name: '提交' }));
    // 延迟自评：提交后直接进结果页，自评按钮在结果页上
    await screen.findByText('答题结果');
    expect(screen.getByTestId('result-status-9002')).toHaveAttribute('data-status', 'pending');
    await user.click(screen.getByRole('button', { name: '我做对了' }));
    expect(await screen.findByText('已自评：做对了')).toBeInTheDocument();

    const uid = (judgeMock.mock.calls[0][0] as Record<string, unknown>).sessionUid;
    expect(selfAssessMock).toHaveBeenCalledWith(expect.objectContaining({
      sessionUid: uid, source: 'error_practice', questionId: 102,
    }));
  });

  /**
   * 2026-11-28：与专项页同款——解析请求不得挡住结果页（当时后端还会等 in-flight 生成，60s 兜底）。
   */
  it('解析请求未返回 → 结果页立即出现，不卡在「判题中」', async () => {
    judgeMock.mockResolvedValue(judged({ isCorrect: false }));
    explanationsMock.mockReturnValue(new Promise(() => {}));

    await answerOnlyQuestion();

    expect(await screen.findByText('答题结果')).toBeTruthy();
    expect(screen.queryByText('判题中，请稍候…')).toBeNull();
  });
});

/**
 * 结果页统一自评（2026-12-13 Task 13）：错题练习不在答题区内联自评，
 * 判题返回 needsSelfAssessment 后直接进结果页；自评前不得先按错 bump。
 */
describe('ErrorPracticeRunPage 结果页统一自评', () => {
  const PROOF: TrainingErrorBookEntry = {
    ...ENTRY, errorBookId: 9002, questionId: 102, questionText: '证明题', type: 'proof',
  };

  beforeEach(() => {
    judgeMock.mockReset();
    bumpMock.mockReset();
    explanationsMock.mockReset();
    variationsMock.mockReset();
    selfAssessMock.mockReset();
    completeSpecialMock.mockReset();
    bumpMock.mockResolvedValue(undefined);
    explanationsMock.mockResolvedValue({ explanations: {}, approaches: {} });
    variationsMock.mockResolvedValue({ variations: [] });
    selfAssessMock.mockResolvedValue({});
    completeSpecialMock.mockResolvedValue({ completed: true });
    sessionStorage.setItem('training:errors', JSON.stringify([PROOF]));
    judgeMock.mockResolvedValue(judged({
      questionId: 102, isCorrect: null, method: 'self_assess', needsSelfAssessment: true,
      referenceAnswer: '证明过程',
    }));
  });

  /** 作答唯一主观题并落到结果页。 */
  async function submitProofToResult() {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('答题结果');
    return user;
  }

  it('待自评题不先按错 bump（初始收尾不调 bump、不查变式），结果页直接展示参考答案', async () => {
    await submitProofToResult();

    expect(screen.getByTestId('result-status-9002')).toHaveAttribute('data-status', 'pending');
    // 待自评 ≠ 答错：初始 handleFinish 不 bump、也不触发变式查询
    expect(bumpMock).not.toHaveBeenCalled();
    expect(variationsMock).not.toHaveBeenCalled();

    // referenceAnswers 由 finalResults 派生：主观题无解析时直接展示参考答案，不再有单独按钮
    expect(screen.queryByRole('button', { name: '查看参考答案' })).toBeNull();
    expect(screen.getByTestId('result-reference-answer-9002')).toHaveTextContent('证明过程');
  });

  it('「我做错了」→ 自评落库、递增错题级别，并补查变式提示卡', async () => {
    variationsMock.mockResolvedValue({
      variations: [
        { variationId: 501, questionId: 88, errorBookId: 9002, text: '变式一', type: 'choice', options: null, difficulty: 1 },
      ],
    });
    const user = await submitProofToResult();

    await user.click(screen.getByRole('button', { name: '我做错了' }));

    await waitFor(() => expect(selfAssessMock).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 102, subjectId: 1, assessment: 'incorrect', source: 'error_practice',
    })));
    expect(await screen.findByText('已自评：做错了')).toBeInTheDocument();
    // 自评做错保持原内联语义：递增错题级别（key 是 errorBookId，不是 questionId）
    await waitFor(() => expect(bumpMock).toHaveBeenCalledWith([9002]));
    // 首轮收尾因待自评未查变式，自评做错后必须按本题补查一次
    await waitFor(() => expect(variationsMock).toHaveBeenCalledWith({ errorBookId: 9002 }));
    expect(await screen.findByTestId('variation-offer-slot')).toBeInTheDocument();
    expect(screen.getByText(/已为本次仍错的错题生成 1 道变式练习/)).toBeInTheDocument();
  });
});

describe('错题重练来源行', () => {
  it('卷名优先，并与试卷题号同行', async () => {
    sessionStorage.setItem('training:errors', JSON.stringify([
      { ...ENTRY, questionSource: '2025 海淀期中', questionNo: 26, source: 'freeform' },
    ]));
    renderPage();
    const line = await screen.findByTestId('question-source');
    expect(line).toHaveTextContent('来源：2025 海淀期中');
    expect(line).toHaveTextContent('试卷第 26 题');
  });

  it('q.source 为空时退回错题本渠道标签', async () => {
    sessionStorage.setItem('training:errors', JSON.stringify([
      { ...ENTRY, questionSource: null, questionNo: null, source: 'freeform' },
    ]));
    renderPage();
    expect(await screen.findByTestId('question-source')).toHaveTextContent('来源：答疑录入');
  });
});

describe('错题重练：等待 AI 判题时不显示草稿', () => {
  beforeEach(() => {
    judgeMock.mockReset();
    bumpMock.mockReset();
    explanationsMock.mockReset();
    variationsMock.mockReset();
    completeSpecialMock.mockReset();
    bumpMock.mockResolvedValue(undefined);
    explanationsMock.mockResolvedValue({ explanations: {}, approaches: {} });
    variationsMock.mockResolvedValue({ variations: [] });
    completeSpecialMock.mockResolvedValue({ completed: true });
    sessionStorage.setItem('training:errors', JSON.stringify([ENTRY]));
  });

  it('末题提交后停在「判题中」等待本地大模型返回：右侧草稿面板与入口都收起', async () => {
    const pending = deferred<JudgeResult>();
    judgeMock.mockReturnValue(pending.promise);

    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '草稿' }));
    expect(await screen.findByRole('dialog', { name: '草稿' })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });

    expect(screen.getByText('判题中，请稍候…')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '草稿' })).toBeNull();
    expect(screen.queryByRole('button', { name: '草稿' })).toBeNull();

    await act(async () => {
      pending.resolve(judged({ pointsAwarded: 0 }));
    });
    expect(await screen.findByText('答题结果')).toBeInTheDocument();
  });
});
