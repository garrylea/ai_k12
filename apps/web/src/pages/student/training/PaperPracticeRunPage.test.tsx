import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ToastContainer } from '@/components/base';
import PaperPracticeRunPage from './PaperPracticeRunPage';
import {
  completePaperPractice,
  getMyPoints,
  getPaperPracticeSession,
  getTrainingExplanations,
  judgeTraining,
  recordPaperPracticeGroup,
  selfAssessTraining,
  updatePaperPracticeBatchSize,
  type JudgeResult,
  type PaperPracticeQuestion,
  type PaperPracticeSession,
} from '@/services/api';
import { usePointsStore } from '@/store/pointsStore';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getPaperPracticeSession: vi.fn(),
    judgeTraining: vi.fn(),
    selfAssessTraining: vi.fn(),
    completePaperPractice: vi.fn(),
    updatePaperPracticeBatchSize: vi.fn(),
    getMyPoints: vi.fn(),
    getTrainingExplanations: vi.fn(),
    recordPaperPracticeGroup: vi.fn(),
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

const getSessionMock = vi.mocked(getPaperPracticeSession);
const judgeMock = vi.mocked(judgeTraining);
const selfAssessMock = vi.mocked(selfAssessTraining);
const completeMock = vi.mocked(completePaperPractice);
const updateBatchMock = vi.mocked(updatePaperPracticeBatchSize);
const getMyPointsMock = vi.mocked(getMyPoints);
const explanationsMock = vi.mocked(getTrainingExplanations);
const recordGroupMock = vi.mocked(recordPaperPracticeGroup);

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
// jsdom 无 ResizeObserver / canvas 2d：本文件打开草稿只验证面板显隐，白板本身另有专测
vi.mock('@/components/business/DraftWhiteboard', () => ({
  DraftWhiteboard: () => <div data-testid="whiteboard" />,
}));

function question(overrides: Partial<PaperPracticeQuestion> = {}): PaperPracticeQuestion {
  return {
    questionId: 101,
    questionNo: 1,
    subNo: 0,
    text: '1 + 1 = ?',
    type: 'choice',
    options: [{ label: 'A', text: '1' }, { label: 'B', text: '2' }],
    materialText: null,
    materialUrl: null,
    materialPosition: null,
    ...overrides,
  };
}

function session(overrides: Partial<PaperPracticeSession> = {}): PaperPracticeSession {
  const qs = overrides.questions ?? [question()];
  const activeGroup = 'activeGroup' in overrides
    ? overrides.activeGroup
    : qs.length > 0
      ? {
          questionIds: qs.map((q) => q.questionId),
          deadlineAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          remainingSeconds: 15 * 60,
        }
      : undefined;
  return {
    sessionId: 88,
    sessionUid: 'paper-practice:7:12:1',
    paperId: 12,
    paperTitle: '2025 海淀一模',
    subjectId: 1,
    status: 'in_progress',
    batchSize: 2,
    completedQuestionCount: 0,
    totalQuestionCount: 3,
    defaultDurationMinutes: 10,
    activeRecords: [],
    ...overrides,
    questions: qs,
    activeGroup,
    needsCompletion: overrides.needsCompletion ?? false,
  };
}

function judged(overrides: Partial<JudgeResult> = {}): JudgeResult {
  return {
    questionId: 101,
    isCorrect: true,
    method: 'exact',
    referenceAnswer: 'B',
    pointsAwarded: 0,
    ...overrides,
  } as JudgeResult;
}

function renderPage() {
  const router = createMemoryRouter(
    [
      {
        path: '/student/training/paper-practice/run/:sessionId',
        element: (
          <>
            <PaperPracticeRunPage />
            <ToastContainer />
          </>
        ),
      },
      { path: '/student/training/exam', element: <div>考试列表</div> },
      { path: '/student/training/exam/setup/:paperId', element: <div>试卷准备页</div> },
    ],
    { initialEntries: ['/student/training/paper-practice/run/88?subjectId=1'] },
  );
  return render(<RouterProvider router={router} />);
}

async function submitCurrentChoice() {
  fireEvent.click(screen.getAllByRole('radio')[1]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '提交' }));
  });
}

beforeEach(() => {
  getSessionMock.mockReset();
  judgeMock.mockReset();
  selfAssessMock.mockReset();
  completeMock.mockReset();
  updateBatchMock.mockReset();
  getMyPointsMock.mockReset();
  explanationsMock.mockReset();
  explanationsMock.mockResolvedValue({ explanations: {}, approaches: {} });
  recordGroupMock.mockReset();
  recordGroupMock.mockResolvedValue({ recordId: 41, created: true });
  getSessionMock.mockResolvedValue(session());
  judgeMock.mockResolvedValue(judged());
  selfAssessMock.mockResolvedValue({});
  updateBatchMock.mockResolvedValue(session({ batchSize: 3 }));
  getMyPointsMock.mockResolvedValue({
    balance: 100,
    totalEarned: 100,
    todayEarned: 50,
    level: { code: 'zhutie', name: '铸铁', index: 1, threshold: 0 },
    nextLevel: null,
    pointsToNextLevel: null,
    progressPercent: 100,
  });
});

afterEach(() => {
  cleanup();
  usePointsStore.setState({ queue: [], revision: 0 });
});

describe('PaperPracticeRunPage', () => {
  it('逐题显示来源与卷内题号', async () => {
    getSessionMock.mockResolvedValue(session({
      questions: [question({ source: '2025 海淀一模', questionNo: 26, subNo: 1 })],
    }));
    renderPage();
    const line = await screen.findByTestId('question-source');
    expect(line).toHaveTextContent('来源：2025 海淀一模');
    expect(line).toHaveTextContent('试卷第 26 题(1)');
  });

  it('uses original paper question numbers and submits with paper_practice context', async () => {
    getSessionMock
      .mockResolvedValueOnce(session({
        questions: [
          question({ questionNo: 26, subNo: 1 }),
        ],
      }))
      .mockResolvedValueOnce(session({
        completedQuestionCount: 1,
        questions: [question({ questionId: 102, questionNo: 2 })],
        activeGroup: undefined,
      }));
    renderPage();

    expect(await screen.findByText('第 26 题(1)')).toBeInTheDocument();
    await submitCurrentChoice();

    expect(judgeMock).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 101,
      subjectId: 1,
      source: 'paper_practice',
      sessionUid: 'paper-practice:7:12:1',
      questionOrder: 26,
    }));
    // 本组记录在结果页点 X 关闭时才保存（自评后再上报）。
    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    expect(screen.getByText(/对\s*1/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledWith(88, [101]));
    expect(await screen.findByText('试卷准备页')).toBeInTheDocument();
  });

  it('结果页只展示结果，底部仅一个 X 关闭按钮；关闭后保存记录并回试卷准备页', async () => {
    getSessionMock
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(session({
        completedQuestionCount: 1,
        questions: [question({ questionId: 102, questionNo: 2 })],
        activeGroup: undefined,
      }));
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    // 非最后一组：结果页渲染时不保存，避免自评模式下的重复同组。
    expect(recordGroupMock).not.toHaveBeenCalled();
    const close = screen.getByRole('button', { name: '关闭' });
    expect(close.textContent).toBe('');
    expect(close).toHaveAttribute('title', '关闭');
    expect(close.querySelector('svg[data-icon="close"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '继续下一组' })).toBeNull();
    expect(screen.queryByRole('button', { name: '今天到这里' })).toBeNull();
    expect(screen.queryByRole('button', { name: '推荐这套题' })).toBeNull();
    fireEvent.click(close);
    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('试卷准备页')).toBeInTheDocument();
  });

  it('records all questions from a two-question batch in one record request', async () => {
    getSessionMock
      .mockResolvedValueOnce(session({
        batchSize: 2,
        questions: [
          question({ questionId: 101, questionNo: 1 }),
          question({ questionId: 102, questionNo: 2, text: '2 + 2 = ?' }),
        ],
      }))
      .mockResolvedValueOnce(session({
        completedQuestionCount: 2,
        questions: [],
        activeGroup: undefined,
      }));
    renderPage();

    expect(await screen.findByText('第 1 题')).toBeInTheDocument();
    await submitCurrentChoice();
    expect(await screen.findByText('2 + 2 = ?')).toBeInTheDocument();
    await submitCurrentChoice();

    fireEvent.click(await screen.findByRole('button', { name: '关闭' }));
    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledWith(88, [101, 102]));
  });

  it('作答期间不弹即时对错浮层，结果统一在本组完成后展示', async () => {
    getSessionMock.mockResolvedValue(session({
      batchSize: 2,
      questions: [
        question({ questionId: 101, questionNo: 1 }),
        question({ questionId: 102, questionNo: 2, text: '2 + 2 = ?' }),
      ],
    }));
    renderPage();

    expect(await screen.findByText('第 1 题')).toBeInTheDocument();
    await submitCurrentChoice();
    expect(await screen.findByText('2 + 2 = ?')).toBeInTheDocument();
    expect(judgeMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/回答正确|回答错误/)).not.toBeInTheDocument();
    expect(screen.queryByText(/正确答案：/)).not.toBeInTheDocument();

    await submitCurrentChoice();
    expect(await screen.findByText('答题结果')).toBeInTheDocument();
  });

  it('答对题题库已有解析：预取包含全部题，点击查看解析直接展开不出现模型选择', async () => {
    explanationsMock.mockResolvedValue({
      explanations: { 101: '分段页已有解析' },
      approaches: {},
    });
    renderPage();
    await screen.findByText('第 1 题');
    await submitCurrentChoice();
    await screen.findByText('答题结果');
    await waitFor(() => expect(explanationsMock).toHaveBeenCalledWith([101]));
    await userEvent.click(await screen.findByRole('button', { name: '查看解析' }));
    expect(screen.getByText('分段页已有解析')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '本地模型' })).toBeNull();
  });

  it('shows a batch result list with wrong-answer explanations', async () => {
    getSessionMock.mockResolvedValue(session());
    judgeMock.mockResolvedValue(judged({ isCorrect: false }));
    explanationsMock.mockResolvedValue({
      explanations: { 101: '先把等量关系写出来。' },
      approaches: { 101: '设未知数为 x。' },
    });
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    expect(screen.queryByText('本组完成')).toBeNull();
    expect(resultListProps.latest?.explanationQuestionIdByN).toEqual({ '101': 101 });
    await waitFor(() => expect(explanationsMock).toHaveBeenCalledWith([101]));
    fireEvent.click(await screen.findByRole('button', { name: '查看解析' }));
    expect(screen.getByText('设未知数为 x。')).toBeInTheDocument();
    expect(screen.getByText('先把等量关系写出来。')).toBeInTheDocument();
  });

  it('关闭结果页时保存本组记录并回试卷准备页', async () => {
    getSessionMock
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(session({
        completedQuestionCount: 1,
        questions: [question({ questionId: 102, questionNo: 2 })],
        activeGroup: undefined,
      }));
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();
    expect(await screen.findByText('答题结果')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: '关闭' }));

    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledWith(88, [101]));
    expect(await screen.findByText('试卷准备页')).toBeInTheDocument();
  });

  it('keeps the result usable when the group record save fails and can retry', async () => {
    getSessionMock.mockResolvedValue(session());
    recordGroupMock
      .mockRejectedValueOnce(new Error('record unavailable'))
      .mockResolvedValueOnce({ recordId: 41, created: true });
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    // 首次保存发生在点 X 关闭；失败后留在结果页显示重试入口。
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(await screen.findByText('本组记录暂未保存')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存本组记录' }));
    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('本组记录暂未保存')).toBeNull());
    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument();
  });

  it('updates the batch size for subsequent groups without replacing current questions', async () => {
    renderPage();
    await screen.findByText('第 1 题');

    fireEvent.change(screen.getByLabelText('后续题量'), { target: { value: '3' } });

    expect(updateBatchMock).toHaveBeenCalledWith(88, 3);
    expect(screen.getByText('第 1 题')).toBeInTheDocument();
  });

  it('completes the whole paper when no question groups remain', async () => {
    getSessionMock
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(session({ needsCompletion: true, questions: [] }));
    completeMock.mockResolvedValue({
      completed: true,
      summary: {
        completedQuestionCount: 3,
        totalQuestionCount: 3,
        objectiveCorrectCount: 3,
        objectiveTotalCount: 3,
        selfAssessmentCount: 0,
        unscoredCount: 0,
      },
      points: { pointsAwarded: 50, balance: 150, totalEarned: 150, levelUp: null },
    });
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    // 结果页不提前取下一组；点 X 关闭后才保存并结算。
    expect(getSessionMock).toHaveBeenCalledTimes(1);
    expect(completeMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledWith(88, [101]));
    await waitFor(() => expect(completeMock).toHaveBeenCalledWith(88));
    expect(recordGroupMock).toHaveBeenCalledTimes(1);
    expect((await screen.findAllByText('整卷完成')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('3/3').length).toBeGreaterThan(0);
    // 整单结果页同样收到按需解析映射（整卷完成后会话 questions 已清空，仍由本组题单兜底）
    expect(resultListProps.latest?.explanationQuestionIdByN).toEqual({ '101': 101 });
    const back = screen.getByRole('button', { name: '关闭' });
    expect(back.textContent).toBe('');
    expect(back.querySelector('[data-icon="close"]')).toBeTruthy();
  });

  /**
   * 2026-12-13 Task 13：分段练习延后到结果页自评（不在答题区内联自评），
   * 自评走 paper_practice + 会话 uid，结论即时写回 resultAnswers 派生的快照。
   */
  it('主观题在结果页自评（source=paper_practice，带 sessionUid）', async () => {
    getSessionMock.mockResolvedValue(session({
      questions: [question({ type: 'proof', options: [] })],
    }));
    judgeMock.mockResolvedValue(judged({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '证明过程',
    }));

    const user = userEvent.setup();
    renderPage();

    await screen.findByText('第 1 题');
    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByRole('button', { name: '提交' }));

    // 提交后直接进结果页，自评按钮由结果页承接
    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    expect(screen.getByTestId('result-status-101')).toHaveAttribute('data-status', 'pending');

    await user.click(screen.getByRole('button', { name: '我做对了' }));

    await waitFor(() => expect(selfAssessMock).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 101,
      subjectId: 1,
      assessment: 'correct',
      source: 'paper_practice',
      sessionUid: 'paper-practice:7:12:1',
    })));
    expect(await screen.findByText('已自评：做对了')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '我做对了' })).toBeNull();
  });

  /**
   * 2026-12-13 回归：自评模式下本组记录必须在结果页自评之后再保存，
   * 否则服务端把 default_incorrect 当作未完成，getSession 会重新抽回同一组。
   * 2026-12-29：未自评不再强制，直接关闭时服务端自动按错题收口。
   */
  it('自评后再保存本组记录并回准备页，不重复提交同一题', async () => {
    getSessionMock
      .mockResolvedValueOnce(session({
        questions: [question({ type: 'proof', options: [] })],
      }))
      .mockResolvedValueOnce(session({
        completedQuestionCount: 1,
        questions: [question({ questionId: 102, questionNo: 2, text: '2 + 2 = ?' })],
        activeGroup: undefined,
      }));
    judgeMock.mockResolvedValue(judged({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '证明过程',
    }));

    const user = userEvent.setup();
    renderPage();

    await screen.findByText('第 1 题');
    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    expect(await screen.findByText('还有 1 题未自评，不选将按错题处理')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '我做对了' }));
    await waitFor(() => expect(selfAssessMock).toHaveBeenCalled());

    await user.click(await screen.findByRole('button', { name: '关闭' }));

    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledWith(88, [101]));
    expect(recordGroupMock.mock.invocationCallOrder[0])
      .toBeGreaterThan(selfAssessMock.mock.invocationCallOrder[0]);
    // 自评确认后才保存记录并回准备页，同一题不会被再次提交。
    expect(await screen.findByText('试卷准备页')).toBeInTheDocument();
    expect(judgeMock).toHaveBeenCalledTimes(1);
  });

  it('未自评直接关闭结果页按错题处理：不强制自评，保存本组记录并回准备页', async () => {
    getSessionMock
      .mockResolvedValueOnce(session({
        questions: [question({ type: 'proof', options: [] })],
      }))
      .mockResolvedValueOnce(session({
        completedQuestionCount: 1,
        questions: [question({ questionId: 102, questionNo: 2, text: '2 + 2 = ?' })],
        activeGroup: undefined,
      }));
    judgeMock.mockResolvedValue(judged({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '证明过程',
    }));

    const user = userEvent.setup();
    renderPage();

    await screen.findByText('第 1 题');
    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('答题结果')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: '关闭' }));

    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledWith(88, [101]));
    expect(selfAssessMock).not.toHaveBeenCalled();
    expect(await screen.findByText('试卷准备页')).toBeInTheDocument();
  });

  it('最后一组也是自评完成后再保存并结算', async () => {
    getSessionMock
      .mockResolvedValueOnce(session({
        questions: [question({ type: 'proof', options: [] })],
      }))
      .mockResolvedValueOnce(session({ needsCompletion: true, questions: [] }));
    judgeMock.mockResolvedValue(judged({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '证明过程',
    }));
    completeMock.mockResolvedValue({
      completed: true,
      summary: {
        completedQuestionCount: 3,
        totalQuestionCount: 3,
        objectiveCorrectCount: 2,
        objectiveTotalCount: 2,
        selfAssessmentCount: 1,
        unscoredCount: 0,
      },
      points: { pointsAwarded: 50, balance: 150, totalEarned: 150, levelUp: null },
    });

    const user = userEvent.setup();
    renderPage();

    await screen.findByText('第 1 题');
    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '我做对了' }));
    await waitFor(() => expect(selfAssessMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: '关闭' }));

    // 顺序：自评落库 → 保存本组 → getSession → 整卷结算，不会在完成页撞 409。
    await waitFor(() => expect(completeMock).toHaveBeenCalledWith(88));
    expect(recordGroupMock).toHaveBeenCalledWith(88, [101]);
    expect(selfAssessMock.mock.invocationCallOrder[0])
      .toBeLessThan(recordGroupMock.mock.invocationCallOrder[0]);
    expect(recordGroupMock.mock.invocationCallOrder[0])
      .toBeLessThan(completeMock.mock.invocationCallOrder[0]);
    expect((await screen.findAllByText('整卷完成')).length).toBeGreaterThan(0);
  });

  it('判题失败题可自评；不选自评直接关闭按错题处理并保存记录', async () => {
    getSessionMock
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(session({
        completedQuestionCount: 1,
        questions: [question({ questionId: 102, questionNo: 2 })],
        activeGroup: undefined,
      }));
    judgeMock.mockRejectedValue(new Error('judge unavailable'));
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    expect(await screen.findByText('有题目判定失败，请自评；不选将按错题处理。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我做对了' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我做错了' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    await waitFor(() => expect(selfAssessMock).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 101,
      assessment: 'incorrect',
      source: 'paper_practice',
      studentAnswer: expect.any(String),
    })));
    await waitFor(() => expect(recordGroupMock).toHaveBeenCalledWith(88, [101]));
    expect(await screen.findByText('试卷准备页')).toBeInTheDocument();
  });

  it('等待 AI 判题时不显示草稿面板与入口', async () => {
    let resolveJudge!: (value: JudgeResult) => void;
    judgeMock.mockReturnValue(new Promise<JudgeResult>((resolve) => { resolveJudge = resolve; }));
    renderPage();

    await screen.findByText('第 1 题');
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
      resolveJudge(judged());
    });
    expect(await screen.findByText('答题结果')).toBeInTheDocument();
  });

  it('无进行中组时不自动开组计时，回到试卷准备页由学生点开始', async () => {
    getSessionMock.mockResolvedValue(session({
      activeGroup: undefined,
      defaultDurationMinutes: 15,
    }));
    renderPage();

    expect(await screen.findByText('试卷准备页')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '开始答题' })).toBeNull();
  });

  it('结果页停留不关闭时不会自动开新组或开始计时', async () => {
    getSessionMock.mockResolvedValue(session());
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();
    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getSessionMock).toHaveBeenCalledTimes(1);
    expect(recordGroupMock).not.toHaveBeenCalled();
  });

  it('刷新恢复当前组：已答题回填、从第一道未答题继续', async () => {
    getSessionMock.mockResolvedValue(session({
      questions: [
        question({ questionId: 101, questionNo: 1 }),
        question({ questionId: 102, questionNo: 2, text: '2 + 2 = ?' }),
      ],
      activeRecords: [{
        questionId: 101,
        isCorrect: true,
        method: 'exact',
        studentAnswer: 'B',
        referenceAnswer: 'B',
        analysis: null,
        needsSelfAssess: false,
        selfAssessment: null,
      }],
    }));
    renderPage();

    expect(await screen.findByText('2 + 2 = ?')).toBeInTheDocument();
    expect(screen.getByLabelText('本组剩余时间').textContent).toMatch(/14:\d\d|15:00/);
  });

  it('本组超时自动交组并展示结果页，未作答题可看正确答案且可查看解析', async () => {
    const past = new Date(Date.now() - 1000).toISOString();
    getSessionMock
      .mockResolvedValueOnce(session({
        activeGroup: { questionIds: [101, 102], deadlineAt: past, remainingSeconds: 0 },
        questions: [
          question({ questionId: 101, questionNo: 1 }),
          question({ questionId: 102, questionNo: 2, text: '2 + 2 = ?' }),
        ],
      }))
      .mockResolvedValueOnce(session({
        activeGroup: undefined,
        questions: [],
        groupResult: {
          timedOut: true,
          questions: [
            question({ questionId: 101, questionNo: 1 }),
            question({ questionId: 102, questionNo: 2, text: '2 + 2 = ?' }),
          ],
          records: [
            {
              questionId: 101, isCorrect: true, method: 'exact', studentAnswer: 'B',
              referenceAnswer: 'B', analysis: null, needsSelfAssess: false, selfAssessment: null,
            },
            {
              questionId: 102, isCorrect: false, method: 'not_answered', studentAnswer: '',
              referenceAnswer: 'C', analysis: null, needsSelfAssess: false, selfAssessment: null,
            },
          ],
        },
      }));
    explanationsMock.mockResolvedValue({
      explanations: { 102: '未作答也能看解析' },
      approaches: {},
    });
    renderPage();

    expect(await screen.findByText('本组时间到，已自动交卷')).toBeInTheDocument();
    expect(screen.getByText('答题结果')).toBeInTheDocument();
    expect(await screen.findByTestId('result-status-102')).toHaveAttribute('data-status', 'no_answer');
    expect(screen.getByTestId('result-correct-answer-102')).toHaveTextContent('C');
    await waitFor(() => expect(explanationsMock).toHaveBeenCalledWith([101, 102]));
    expect(screen.getAllByRole('button', { name: '查看解析' }).length).toBeGreaterThan(0);
  });
});
