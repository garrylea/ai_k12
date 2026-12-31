import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import ExamRunPage from './ExamRunPage';
import { ParentUnlockContext } from '@/kiosk/parentUnlockContext';
import {
  ApiError,
  getExamSession,
  submitExamAnswer,
  submitExamSession,
  type ExamSessionInfo,
  type ExamSummary,
} from '@/services/api';

/**
 * 考试进行页：把交卷响应里的 `points` 交棒给结果页（计划 §3 Task 7c 的授权改动）。
 *
 * 缺了这一步 7c 就没有数据来源：结果页用 `getExamResults`（GET）加载，**GET 不补发分**，
 * 所以「页面读交卷响应里的积分」必须在**交卷那一刻**接住，经 navigate state 带过去。
 * 这里钉住：
 *   - 有 points → 原样交给导航 state；
 *   - 响应没有 points（重复交卷等幂等分支）→ 整个不带导航 state（不是挂一个 `{ points: undefined }`）；
 *   - 进页时已是 submitted（刷新 / 续考）→ 那条分支不带 points。
 *
 * vitest globals:false —— 必须显式 import + 自己写 afterEach(cleanup)。
 */
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
});

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return { ...actual, getExamSession: vi.fn(), submitExamAnswer: vi.fn(), submitExamSession: vi.fn() };
});

const sessionMock = vi.mocked(getExamSession);
// jsdom 无 ResizeObserver / canvas 2d：本文件打开草稿只验证面板显隐，白板本身另有专测
vi.mock('@/components/business/DraftWhiteboard', () => ({
  DraftWhiteboard: () => <div data-testid="whiteboard" />,
}));
const answerMock = vi.mocked(submitExamAnswer);
const submitMock = vi.mocked(submitExamSession);

const SESSION: ExamSessionInfo = {
  sessionId: 77,
  paperTitle: '2025 年期末卷',
  status: 'in_progress',
  deadlineAt: new Date(Date.now() + 600000).toISOString(),
  remainingSeconds: 600,
  questions: [{ questionId: 101, questionNo: 1, text: '1 + 1 = ?', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null, source: '2025 海淀一模' }],
};

/** RunExitGuard 用 useBlocker —— 必须是 data router；结果页与列表页给占位元素。 */
function renderPage(unlockedByParent = false, search = '') {
  const router = createMemoryRouter(
    [
      {
        path: '/student/training/exam/run/:sessionId',
        element: (
          <ParentUnlockContext.Provider value={unlockedByParent}>
            <ExamRunPage />
          </ParentUnlockContext.Provider>
        ),
      },
      { path: '/student/training/exam', element: <div>考试列表占位</div> },
      { path: '/student/training/exam/result/:sessionId', element: <div>结果页占位</div> },
    ],
    { initialEntries: [`/student/training/exam/run/77${search}`] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

/** 答完唯一一题并交卷（末题答完即触发交卷）。 */
async function answerAndSubmit() {
  const router = renderPage();
  fireEvent.click(screen.getAllByRole('radio')[1]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '提交' }));
  });
  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/student/training/exam/result/77');
  });
  return router;
}

describe('ExamRunPage 交卷发分交接', () => {
  beforeEach(() => {
    sessionMock.mockReset();
    answerMock.mockReset();
    submitMock.mockReset();
    answerMock.mockResolvedValue({ saved: true });
    sessionMock.mockResolvedValue(SESSION);
    sessionStorage.setItem('exam:session', JSON.stringify(SESSION));
  });

  it('交卷响应带 points → 经 navigate state 交给结果页（不丢发分结果）', async () => {
    const points: NonNullable<ExamSummary['points']> = { awarded: 12, balance: 612, levelUp: null };
    submitMock.mockResolvedValue({ correctCount: 18, totalCount: 20, accuracy: 90, points });

    const router = await answerAndSubmit();

    expect(submitMock).toHaveBeenCalledWith(77);
    expect(router.state.location.state).toEqual({ points });
  });

  it('交卷响应没有 points（幂等 / 重复交卷）→ 完全不带导航 state，不留 `{ points: undefined }` 空壳', async () => {
    submitMock.mockResolvedValue({ correctCount: 18, totalCount: 20, accuracy: 90 });

    const router = await answerAndSubmit();

    // 不带 state → 结果页的 `location.state == null` 哨兵为真，不会白触发一次 replace
    expect(router.state.location.state).toBeNull();
  });

  it('进页时已是 submitted（刷新 / 续考）→ 那条分支不带 points', async () => {
    sessionStorage.setItem('exam:session', JSON.stringify({ ...SESSION, status: 'submitted' }));

    const router = renderPage();

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/student/training/exam/result/77');
    });
    expect(router.state.location.state).toBeNull();
    // 这条分支根本没交卷，不该发第二个交卷请求
    expect(submitMock).not.toHaveBeenCalled();
  });

  it('同题号两条小问：作答提交到各自 questionId，不串题', async () => {
    const subSession: ExamSessionInfo = {
      ...SESSION,
      questions: [
        { questionId: 201, questionNo: 26, subNo: 1, text: '(1) 甲', type: 'choice', options: ['A. 1', 'B. 2'], materialText: '材料一', materialUrl: null, materialPosition: 'before' },
        { questionId: 202, questionNo: 26, subNo: 2, text: '(2) 乙', type: 'choice', options: ['A. 1', 'B. 2'], materialText: '材料二', materialUrl: null, materialPosition: 'before' },
      ],
    };
    sessionMock.mockResolvedValue(subSession);
    sessionStorage.setItem('exam:session', JSON.stringify(subSession));

    renderPage();
    await waitFor(() => expect(screen.getAllByRole('radio').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });

    await waitFor(() => expect(answerMock).toHaveBeenCalled());
    expect(answerMock.mock.calls[0].slice(0, 3)).toEqual([77, 201, 'B']);
  });

  it('题号用原始 questionNo：前序题被 is_active=0 隐藏时，不把题3显示成"第1题"', async () => {
    // 模拟题1/题2 被 needs_review 过滤，只剩题3（顺序第 1 位）
    const gapSession: ExamSessionInfo = {
      ...SESSION,
      questions: [{ questionId: 103, questionNo: 3, text: '题三', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null }],
    };
    sessionMock.mockResolvedValue(gapSession);
    sessionStorage.setItem('exam:session', JSON.stringify(gapSession));

    renderPage();

    // 必须显示"第 3 题"（卷内题号），而不是顺序位的"第 1/1 题"
    await waitFor(() => expect(screen.getByText('第 3 题')).toBeTruthy());
    expect(screen.queryByText('第 1/1 题')).toBeNull();
  });

  it('右上角「导出 PDF」打开打印预览：印整卷题干，且不提供「带答案」', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('第 1 题')).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('导出 PDF'));

    expect(await screen.findByRole('dialog', { name: '打印预览' })).toBeInTheDocument();
    const sheet = await screen.findByTestId('print-sheet');
    expect(sheet).toHaveTextContent('数学考试 · 2025 年期末卷（1 题）');
    expect(sheet).toHaveTextContent('1 + 1 = ?');
    // 混编试卷（从其它试卷引入题组）打印每题题源：来源卷名 + 卷内题号（2026-12-27）
    expect(screen.getByTestId('print-source')).toHaveTextContent('来源：2025 海淀一模 · 试卷第 1 题');
    // 考试中打印不泄露答案：没有「带答案」勾选
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('切后台后回到前台：倒计时按 deadlineAt 校正，不按 interval tick 数漂移', async () => {
    vi.useFakeTimers();
    const startedAt = new Date('2026-12-05T10:00:00.000Z');
    vi.setSystemTime(startedAt);
    const withDeadline: ExamSessionInfo = {
      ...SESSION,
      deadlineAt: new Date(startedAt.getTime() + 10 * 60000).toISOString(),
      remainingSeconds: 600,
    };
    sessionMock.mockResolvedValue(withDeadline);
    sessionStorage.setItem('exam:session', JSON.stringify(withDeadline));

    renderPage();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByLabelText('剩余时间')).toHaveTextContent('10:00');

    // 模拟页面隐藏 9 分钟：interval 一次都没走，但回前台必须直接按绝对时间校正。
    act(() => {
      vi.setSystemTime(startedAt.getTime() + 9 * 60000);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByLabelText('剩余时间')).toHaveTextContent('01:00');
  });

  it('单题保存失败：停留在当前题、保留作答并提示，失败不增加已答计数', async () => {
    const twoQuestionSession: ExamSessionInfo = {
      ...SESSION,
      questions: [
        { questionId: 101, questionNo: 1, text: '第一题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
        { questionId: 102, questionNo: 2, text: '第二题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
      ],
    };
    sessionMock.mockResolvedValue(twoQuestionSession);
    sessionStorage.setItem('exam:session', JSON.stringify(twoQuestionSession));
    answerMock.mockRejectedValueOnce(new Error('网络不可用'));

    const router = renderPage();
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('答案保存失败');
    expect(screen.getByText('第一题题干')).toBeInTheDocument();
    expect(screen.queryByText('第二题题干')).toBeNull();
    expect(screen.getByText('已答 0/2')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/student/training/exam/run/77');
  });

  it('服务端已自动收卷（4102）：立即去结果页，不再让页面继续作答', async () => {
    const twoQuestionSession: ExamSessionInfo = {
      ...SESSION,
      questions: [
        { questionId: 101, questionNo: 1, text: '第一题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
        { questionId: 102, questionNo: 2, text: '第二题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
      ],
    };
    sessionMock.mockResolvedValue(twoQuestionSession);
    sessionStorage.setItem('exam:session', JSON.stringify(twoQuestionSession));
    answerMock.mockRejectedValueOnce(new ApiError(4102, '考试时间已到，已自动收卷', false, 409));

    const router = renderPage();
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/student/training/exam/result/77');
    });
  });

  it('倒计时归零：立即锁定答题界面并自动交卷', async () => {
    vi.useFakeTimers();
    const startedAt = new Date('2026-12-05T10:00:00.000Z');
    vi.setSystemTime(startedAt);
    const ending: ExamSessionInfo = {
      ...SESSION,
      deadlineAt: new Date(startedAt.getTime() + 1000).toISOString(),
      remainingSeconds: 1,
    };
    sessionMock.mockResolvedValue(ending);
    sessionStorage.setItem('exam:session', JSON.stringify(ending));
    submitMock.mockImplementation(() => new Promise(() => {}));

    renderPage();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByLabelText('剩余时间')).toHaveTextContent('00:01');

    await act(async () => {
      vi.setSystemTime(startedAt.getTime() + 2000);
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    expect(submitMock).toHaveBeenCalledWith(77);
    expect(screen.getByRole('status')).toHaveTextContent('考试时间已到，正在交卷');
  });

  it('倒计时归零：先把回答区未提交的答案自动提交，保存完成后再收卷', async () => {
    vi.useFakeTimers();
    const startedAt = new Date('2026-12-05T10:00:00.000Z');
    vi.setSystemTime(startedAt);
    const ending: ExamSessionInfo = {
      ...SESSION,
      deadlineAt: new Date(startedAt.getTime() + 1000).toISOString(),
      remainingSeconds: 1,
    };
    sessionMock.mockResolvedValue(ending);
    sessionStorage.setItem('exam:session', JSON.stringify(ending));
    let resolveAnswer!: (value: { saved: true }) => void;
    answerMock.mockReturnValueOnce(new Promise((resolve) => { resolveAnswer = resolve; }));
    submitMock.mockResolvedValue({ correctCount: 1, totalCount: 1, accuracy: 100 });

    renderPage();
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getAllByRole('radio')[1]);

    await act(async () => {
      vi.setSystemTime(startedAt.getTime() + 2000);
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // 自动「点提交」：当前作答提交到对应 questionId；保存未返回前不能收卷
    expect(answerMock).toHaveBeenCalledWith(77, 101, 'B');
    expect(submitMock).not.toHaveBeenCalled();

    await act(async () => {
      resolveAnswer({ saved: true });
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(submitMock).toHaveBeenCalledWith(77);
  });

  it('倒计时归零自动补交：等待信息只有全屏层一套，不与 QuestionRunner judging 视图叠加', async () => {
    vi.useFakeTimers();
    const startedAt = new Date('2026-12-05T10:00:00.000Z');
    vi.setSystemTime(startedAt);
    const ending: ExamSessionInfo = {
      ...SESSION,
      deadlineAt: new Date(startedAt.getTime() + 1000).toISOString(),
      remainingSeconds: 1,
    };
    sessionMock.mockResolvedValue(ending);
    sessionStorage.setItem('exam:session', JSON.stringify(ending));
    answerMock.mockResolvedValue({ saved: true });
    submitMock.mockImplementation(() => new Promise(() => {}));

    renderPage();
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      vi.setSystemTime(startedAt.getTime() + 2000);
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('考试时间已到，正在交卷');
    // /95 作用在 hex 的 CSS 变量上 Tailwind 不生成任何背景声明（透明），会被下层等待页透出来
    expect(status.className).toContain('bg-[var(--bg-page)]');
    expect(status.className).not.toContain('/95');
    // 末题补交后 QuestionRunner 进入 judging 态，不能同时再出现一套「正在交卷」
    expect(screen.queryByText('正在交卷，请稍候…')).toBeNull();
  });
});

describe('ExamRunPage 家长解锁后的返回入口（spec 2026-11-12）', () => {
  beforeEach(() => {
    sessionMock.mockReset();
    answerMock.mockReset();
    submitMock.mockReset();
    answerMock.mockResolvedValue({ saved: true });
    sessionMock.mockResolvedValue(SESSION);
    sessionStorage.setItem('exam:session', JSON.stringify(SESSION));
  });

  it('家长未解锁 → 不渲染退出入口', async () => {
    renderPage(false);
    await waitFor(() => expect(screen.getByText('第 1 题')).toBeInTheDocument());

    expect(screen.queryByLabelText('退出考试')).toBeNull();
  });

  it('家长已解锁 → 左上角出现「退出」入口（图标 + 文字）；点击弹「离开考试」确认，确认后回到考试列表', async () => {
    const router = renderPage(true, '?subjectId=2');
    await waitFor(() => expect(screen.getByLabelText('退出考试')).toBeInTheDocument());

    // 位置口径（2026-11-12 用户验收）：入口在标题行**最左侧**（DOM 上先于「第 N 题」），
    // 图标右侧带可见文字「退出」。
    const exitButton = screen.getByLabelText('退出考试');
    const heading = screen.getByRole('heading', { name: /第 1 题/ });
    expect(exitButton.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(exitButton).toHaveTextContent('退出');

    fireEvent.click(exitButton);

    // 必须仍然被 RunExitGuard 拦住（不能绕过确认直接走）
    await waitFor(() => expect(screen.getByText('离开考试')).toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/student/training/exam/run/77');

    fireEvent.click(screen.getByRole('button', { name: '确认离开' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/student/training/exam'));
    // 落点是考试列表，并原样带上当前学科（钉住 subjectId 透传，不再依赖默认值）
    expect(router.state.location.search).toBe('?subjectId=2');
  });
});

describe('ExamRunPage 续考恢复的同题号小问', () => {
  beforeEach(() => {
    sessionMock.mockReset();
    answerMock.mockReset();
    submitMock.mockReset();
    answerMock.mockResolvedValue({ saved: true });
  });

  it('两小问的已答状态各自保留：显示「已答 2/2」而不是 1/2', async () => {
    const subSession: ExamSessionInfo = {
      ...SESSION,
      questions: [
        { questionId: 201, questionNo: 26, subNo: 1, text: '(1) 甲', type: 'short_answer', options: null, materialText: null, materialUrl: null, materialPosition: 'before' },
        { questionId: 202, questionNo: 26, subNo: 2, text: '(2) 乙', type: 'short_answer', options: null, materialText: null, materialUrl: null, materialPosition: 'before' },
      ],
      answered: {
        201: { answerText: '答一' },
        202: { answerText: '答二' },
      },
    };
    sessionMock.mockResolvedValue(subSession);
    sessionStorage.setItem('exam:session', JSON.stringify(subSession));

    renderPage();
    await waitFor(() => expect(screen.getByText(/已答 2\/2/)).toBeTruthy());
    expect(screen.queryByText(/已答 1\/2/)).toBeNull();
  });
});

describe('ExamRunPage 刷新恢复当前题位', () => {
  beforeEach(() => {
    sessionMock.mockReset();
    answerMock.mockReset();
    submitMock.mockReset();
    answerMock.mockResolvedValue({ saved: true });
    submitMock.mockResolvedValue({ correctCount: 1, totalCount: 2, accuracy: 50 });
  });

  const twoQuestions: ExamSessionInfo = {
    ...SESSION,
    questions: [
      { questionId: 101, questionNo: 1, text: '第一题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
      { questionId: 102, questionNo: 2, text: '第二题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
    ],
  };

  it('答完第一题到第二题后刷新：仍在考试页并回到第二题，不跳回第一题', async () => {
    sessionMock.mockResolvedValue(twoQuestions);
    sessionStorage.setItem('exam:session', JSON.stringify(twoQuestions));

    renderPage();
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });
    await waitFor(() => expect(screen.getByText('第二题题干')).toBeInTheDocument());
    expect(sessionStorage.getItem('exam:current-question:77')).toBe('2');

    cleanup();
    // 模拟刷新：exam:session 已在首次挂载消费掉，走服务端续考恢复
    sessionMock.mockResolvedValue({
      ...twoQuestions,
      answered: { 101: { answerText: 'B' } },
    });
    renderPage();

    expect(await screen.findByText('第二题题干')).toBeInTheDocument();
    expect(screen.queryByText('第一题题干')).toBeNull();
    expect(screen.getByText('已答 1/2')).toBeInTheDocument();
  });

  it('交卷成功后清空当前题位记录', async () => {
    sessionMock.mockResolvedValue(twoQuestions);
    sessionStorage.setItem('exam:session', JSON.stringify(twoQuestions));
    const router = renderPage();
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    expect(sessionStorage.getItem('exam:current-question:77')).toBe('1');

    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });
    // 第二题是末题：提交后自动交卷并跳结果页
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/student/training/exam/run/77');
    });
    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/student/training/exam/result/77');
    });
    expect(sessionStorage.getItem('exam:current-question:77')).toBeNull();
  });
});

describe('ExamRunPage 选题测试展示', () => {
  beforeEach(() => {
    sessionMock.mockReset();
    answerMock.mockReset();
    submitMock.mockReset();
    answerMock.mockResolvedValue({ saved: true });
    const selected: ExamSessionInfo = { ...SESSION, scope: 'selected', questionNos: [1] };
    sessionMock.mockResolvedValue(selected);
    sessionStorage.setItem('exam:session', JSON.stringify(selected));
  });

  it('选题测试：页眉显示数学选题测试，离开提示引导回准备页', async () => {
    renderPage(true);
    await waitFor(() => expect(screen.getByText('第 1 题')).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('导出 PDF'));
    expect(await screen.findByRole('dialog', { name: '打印预览' })).toBeInTheDocument();
    const sheet = await screen.findByTestId('print-sheet');
    expect(sheet).toHaveTextContent('数学选题测试 · 2025 年期末卷（1 题）');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    fireEvent.click(screen.getByRole('button', { name: '退出考试' }));
    expect(await screen.findByText('离开考试')).toBeInTheDocument();
    expect(screen.getByText('离开后计时不会暂停，可回到准备页继续本次测试。确认离开吗？')).toBeInTheDocument();
  });
});

describe('ExamRunPage 回看已答题再点向右箭头', () => {
  beforeEach(() => {
    sessionMock.mockReset();
    answerMock.mockReset();
    submitMock.mockReset();
    answerMock.mockResolvedValue({ saved: true });
    submitMock.mockResolvedValue({ correctCount: 1, totalCount: 3, accuracy: 80 });
  });

  const threeQuestions: ExamSessionInfo = {
    ...SESSION,
    questions: [
      { questionId: 101, questionNo: 1, text: '第一题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
      { questionId: 102, questionNo: 2, text: '第二题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
      { questionId: 103, questionNo: 3, text: '第三题题干', type: 'choice', options: ['A. 1', 'B. 2'], materialText: null, materialUrl: null },
    ],
  };

  it('改答案后点提交按钮：重新提交并判题，再进入下一题（不丢修改）', async () => {
    sessionMock.mockResolvedValue(threeQuestions);
    sessionStorage.setItem('exam:session', JSON.stringify(threeQuestions));

    renderPage();
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('radio')[1]); // Q1 选 B
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });
    await waitFor(() => expect(screen.getByText('第二题题干')).toBeInTheDocument());

    // 翻回第一题改选 A，点向右箭头（提交按钮）
    fireEvent.click(screen.getByRole('button', { name: /上一题/ }));
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('radio')[0]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });

    expect(answerMock.mock.calls.map((c) => c[2])).toEqual(['B', 'A']);
    await waitFor(() => expect(screen.getByText('第二题题干')).toBeInTheDocument());
  });

  it('未改答案点提交按钮：只翻页，不重复提交判题', async () => {
    sessionMock.mockResolvedValue(threeQuestions);
    sessionStorage.setItem('exam:session', JSON.stringify(threeQuestions));

    renderPage();
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });
    await waitFor(() => expect(screen.getByText('第二题题干')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /上一题/ }));
    await waitFor(() => expect(screen.getByText('第一题题干')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    expect(answerMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText('第二题题干')).toBeInTheDocument());
  });
});

describe('ExamRunPage 交卷等待态不显示草稿', () => {
  beforeEach(() => {
    sessionMock.mockReset();
    answerMock.mockReset();
    submitMock.mockReset();
    answerMock.mockResolvedValue({ saved: true });
    sessionMock.mockResolvedValue(SESSION);
    sessionStorage.setItem('exam:session', JSON.stringify(SESSION));
  });

  it('末题提交后等待交卷接口返回：「正在交卷」视图不保留草稿面板与入口', async () => {
    let resolveSubmit!: (value: ExamSummary) => void;
    submitMock.mockReturnValue(new Promise<ExamSummary>((resolve) => { resolveSubmit = resolve; }));

    renderPage();
    await waitFor(() => expect(screen.getByText('第 1 题')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '草稿' }));
    expect(await screen.findByRole('dialog', { name: '草稿' })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('radio')[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '提交' }));
    });

    expect(screen.getByText('正在交卷，请稍候…')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '草稿' })).toBeNull();
    expect(screen.queryByRole('button', { name: '草稿' })).toBeNull();

    await act(async () => {
      resolveSubmit({ correctCount: 1, totalCount: 1, accuracy: 100 });
    });
  });
});
