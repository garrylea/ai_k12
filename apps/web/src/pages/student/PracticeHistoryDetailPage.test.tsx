import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import PracticeHistoryDetailPage from './PracticeHistoryDetailPage';
import {
  getJudgeMode,
  getMyPointRules,
  getPracticeHistoryDetail,
  redoPractice,
  startSimilarPractice,
} from '@/services/api';
import { toast } from '@/components/base/Toast';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/**
 * 练习记录详情（2026-11-01）。
 * 契约：逐题回放（题面 + 我的答案 + 正确答案 + 解析 + 对错）；
 * 语文专项 questionId=null 时按 JSON 结构渲染；404 有回列表入口。
 *
 * 2026-11-06 追加：单题「重做」/「同类型练习」入口与「未作答」徽章。
 */

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getPracticeHistoryDetail: vi.fn(),
    getMyPointRules: vi.fn(),
    redoPractice: vi.fn(),
    startSimilarPractice: vi.fn(),
    getJudgeMode: vi.fn(),
  };
});

// 只替换 toast 导出（本文件不渲染 ToastContainer）；其余导出保持真实模块，
// 否则 base/index 的 `export { ToastContainer } from './Toast'` 会缺导出而整体报错。
vi.mock('@/components/base/Toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/base/Toast')>();
  return { ...actual, toast: vi.fn() };
});

const getDetailMock = vi.mocked(getPracticeHistoryDetail);
const getPointRulesMock = vi.mocked(getMyPointRules);
const redoMock = vi.mocked(redoPractice);
const startSimilarMock = vi.mocked(startSimilarPractice);
const getJudgeModeMock = vi.mocked(getJudgeMode);
const toastMock = vi.mocked(toast);

const EXAM_SESSION = {
  source: 'exam' as const,
  sessionId: 1,
  subjectId: 4,
  title: '北师大物理实验卷',
  module: null,
  startedAt: '2026-11-01T06:00:00.000Z',
  completedAt: '2026-11-01T06:40:00.000Z',
  totalCount: 2,
  correctCount: 1,
  unscoredCount: 0,
  questionIds: [100, 101],
};

const SPECIAL_SESSION = {
  source: 'special' as const,
  sessionId: 5,
  subjectId: 2,
  title: '默写专项·静夜思',
  module: 'chinese_dictation',
  startedAt: '2026-10-31T11:30:00.000Z',
  completedAt: '2026-10-31T11:35:00.000Z',
  totalCount: 1,
  correctCount: 0,
  unscoredCount: 0,
  questionIds: [],
};

/** 未作答 + 可重做/可同类型（数学卷）。 */
const UNANSWERED_QUESTION = {
  questionId: 100, questionOrder: 1, answerText: null, isCorrect: null, score: null,
  method: 'unanswered', analysis: null, judgedAt: null, materialText: null, materialUrl: null,
  questionContent: '题干', questionAnswer: 'A', questionAnalysis: null,
  refType: 'question', refId: null, sentenceIndex: null,
  passageTitle: null, passageSentence: null,
  canRedo: true, canSimilar: true,
};

/** 数学专项 1/2/3/5 档（与 getMyPointRules 返回形状一致）。 */
const MATH_RULES = {
  tasks: [{
    taskCode: 'math_targeted',
    taskName: '数学专项',
    tiers: [
      { tierKey: '1', tierLabel: '1 题', points: 2, dailyLimit: 5, isActive: true, completedToday: 0, remainingToday: 5 },
      { tierKey: '2', tierLabel: '2 题', points: 5, dailyLimit: 5, isActive: true, completedToday: 0, remainingToday: 5 },
      { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: 5, isActive: true, completedToday: 0, remainingToday: 5 },
      { tierKey: '5', tierLabel: '5 题', points: 15, dailyLimit: 5, isActive: true, completedToday: 0, remainingToday: 5 },
    ],
  }],
};

/** 语文专项只有 1/3/5 档（无 2 题档）。 */
const CN_RULES = {
  tasks: [{
    taskCode: 'cn_targeted',
    taskName: '语文专项',
    tiers: [
      { tierKey: '1', tierLabel: '1 题', points: 2, dailyLimit: 5, isActive: true, completedToday: 0, remainingToday: 5 },
      { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: 5, isActive: true, completedToday: 0, remainingToday: 5 },
      { tierKey: '5', tierLabel: '5 题', points: 15, dailyLimit: 5, isActive: true, completedToday: 0, remainingToday: 5 },
    ],
  }],
};

/** 答题页占位：把 pathname+search 打出来，用来断言跳转参数。 */
function RunStub() {
  const location = useLocation();
  return <div data-testid="run-stub">{`${location.pathname}${location.search}`}</div>;
}

const RETURN_TO = encodeURIComponent('/student/practice-history/exam/1');

function renderAt(source: string, sessionId: string) {
  return render(
    <MemoryRouter initialEntries={[`/student/practice-history/${source}/${sessionId}`]}>
      <Routes>
        <Route path="/student/practice-history/:source/:sessionId" element={<PracticeHistoryDetailPage />} />
        <Route path="/student/training/targeted/run" element={<RunStub />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** 数学习题详情 + 规则（三个同类练习用例的公共前置）。 */
function mockMathDetailWithRules() {
  getDetailMock.mockResolvedValue({
    session: { ...EXAM_SESSION, subjectId: 1 },
    questions: [{ ...UNANSWERED_QUESTION }],
  });
  getPointRulesMock.mockResolvedValue(MATH_RULES);
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  // store 是模块级单例：每个用例从空选择开始
  useJudgeConsentStore.getState().reset();
  // 重做 / 同类型跳转前会查判题模式；默认无需同意，避免弹窗
  getJudgeModeMock.mockResolvedValue({
    localAvailable: true,
    cloudConfigured: false,
    cloudModelKey: null,
    needsConsent: false,
    mode: 'local',
  });
  // 默认不变更档位（只影响渲染了 canSimilar 的用例，逐个覆盖）
  getPointRulesMock.mockResolvedValue({ tasks: [] });
});

afterEach(() => cleanup());

describe('PracticeHistoryDetailPage', () => {
  it('加载中显示骨架', () => {
    getDetailMock.mockReturnValue(new Promise(() => {}));
    renderAt('exam', '1');
    expect(screen.getByTestId('history-detail-skeleton')).toBeInTheDocument();
  });

  it('考试详情：逐题渲染题面、我的答案、正确答案、对错', async () => {
    getDetailMock.mockResolvedValue({
      session: EXAM_SESSION,
      questions: [
        {
          questionId: 100, questionOrder: 1, answerText: 'B', isCorrect: false, score: 0,
          method: 'ai', analysis: '出错原因一：漏了关键步骤', judgedAt: null,
          materialText: '阅读下面的材料，完成第1-3题。',
          materialUrl: null,
          questionContent: '第1题题面', questionAnswer: 'C', questionAnalysis: '解析一',
          refType: 'question', refId: null, sentenceIndex: null,
          passageTitle: null, passageSentence: null,
          canRedo: false, canSimilar: false,
        },
        {
          questionId: 101, questionOrder: 2, answerText: 'A', isCorrect: true, score: 1,
          method: 'exact', analysis: null, judgedAt: null,
          materialText: null,
          materialUrl: null,
          questionContent: '第2题题面', questionAnswer: 'A', questionAnalysis: '题库解析二',
          refType: 'question', refId: null, sentenceIndex: null,
          passageTitle: null, passageSentence: null,
          canRedo: false, canSimilar: false,
        },
      ],
    });
    renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('北师大物理实验卷')).toBeInTheDocument());
    expect(screen.getByText('第1题题面')).toBeInTheDocument();
    expect(screen.getByText('第2题题面')).toBeInTheDocument();
    expect(screen.getByText('答错')).toBeInTheDocument();
    // 「答对」同时出现在状态徽章与页头统计
    expect(screen.getAllByText('答对').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('C')).toBeInTheDocument(); // 正确答案
    expect(screen.getByText('解析一')).toBeInTheDocument(); // 题库解析
    expect(screen.getByTestId('history-analysis')).toHaveTextContent('出错原因一：漏了关键步骤');
    expect(screen.getByText('题库解析二')).toBeInTheDocument();
    // 材料独立区块渲染（2026-11-02 用户要求：语文/英语阅读、物化题内材料）
    const material = screen.getByTestId('history-material-text');
    expect(material).toHaveTextContent('阅读下面的材料');
    // Markdown 正文容器：挂 md-prose 恢复标题/列表等语义排版（2026-11-07）
    expect(material.className).toContain('md-prose');
  });

  it('考试主观题恢复最近一次自评：做对/做错分别显示，未自评显示未判定', async () => {
    getDetailMock.mockResolvedValue({
      session: { ...EXAM_SESSION, totalCount: 3, correctCount: 0 },
      questions: [
        {
          questionId: 101, questionOrder: 1, answerText: '我的作答', isCorrect: null,
          score: null, method: 'self_assess', selfAssessment: 'correct', analysis: null,
          judgedAt: '2026-11-01T06:40:00.000Z', materialText: null, materialUrl: null,
          questionContent: '已自评题', questionAnswer: '参考答案', questionAnalysis: null,
          refType: 'question', refId: null, sentenceIndex: null,
          passageTitle: null, passageSentence: null,
          canRedo: false, canSimilar: false,
        },
        {
          questionId: 102, questionOrder: 2, answerText: '还没自评', isCorrect: null,
          score: null, method: 'self_assess', selfAssessment: null, analysis: null,
          judgedAt: '2026-11-01T06:40:00.000Z', materialText: null, materialUrl: null,
          questionContent: '待自评题', questionAnswer: '参考答案', questionAnalysis: null,
          refType: 'question', refId: null, sentenceIndex: null,
          passageTitle: null, passageSentence: null,
          canRedo: false, canSimilar: false,
        },
        {
          questionId: 103, questionOrder: 3, answerText: '我也做错了', isCorrect: null,
          score: null, method: 'self_assess', selfAssessment: 'incorrect', analysis: null,
          judgedAt: '2026-11-01T06:40:00.000Z', materialText: null, materialUrl: null,
          questionContent: '自评做错题', questionAnswer: '参考答案', questionAnalysis: null,
          refType: 'question', refId: null, sentenceIndex: null,
          passageTitle: null, passageSentence: null,
          canRedo: false, canSimilar: false,
        },
      ],
    });

    renderAt('exam', '1');

    await waitFor(() => expect(screen.getByText('已自评题')).toBeInTheDocument());
    expect(screen.getByText('自评做对了')).toBeInTheDocument();
    expect(screen.getByText('自评做错了')).toBeInTheDocument();
    expect(screen.getByText('未判定')).toBeInTheDocument();
    expect(screen.getByText('0/0')).toBeInTheDocument();
    expect(screen.getByText('客观题答对')).toBeInTheDocument();
    expect(screen.getByTestId('history-self-assess-summary')).toHaveTextContent(
      '主观题已自评 2/3 · 做对 1 道',
    );
  });

  it('分段练习批次详情按 paper_practice 来源加载本组题', async () => {
    getDetailMock.mockResolvedValue({
      session: {
        ...EXAM_SESSION,
        source: 'paper_practice',
        sessionId: 41,
        subjectId: 1,
        title: '分段练习：2025 海淀一模 · 第 1–2 题',
        module: 'math_paper_practice',
      },
      questions: [UNANSWERED_QUESTION],
    });

    renderAt('paper_practice', '41');

    await waitFor(() => expect(
      screen.getByText('分段练习：2025 海淀一模 · 第 1–2 题'),
    ).toBeInTheDocument());
    expect(getDetailMock).toHaveBeenCalledWith('paper_practice', 41);
    expect(screen.getByText('题干')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '推荐这套题' })).toBeInTheDocument();
  });

  it('我的答案是裸 LaTeX 时补 $ 后渲染成公式（不再显示字面 \\frac）', async () => {
    // 2026-11-06 用户报告：exam/63 第 9 题作答存的是裸 \frac{1}{5}，
    // 结果页会自动补 $ 而这里没有，公式退化成文本。
    getDetailMock.mockResolvedValue({
      session: EXAM_SESSION,
      questions: [{
        questionId: 100, questionOrder: 1, answerText: '\\frac{1}{5}', isCorrect: true, score: 1,
        method: 'exact', analysis: null, judgedAt: null, materialText: null, materialUrl: null,
        questionContent: '题面', questionAnswer: '$\\dfrac15$', questionAnalysis: null,
        refType: 'question', refId: null, sentenceIndex: null,
        passageTitle: null, passageSentence: null,
        canRedo: false, canSimilar: false,
      }],
    });
    const { container } = renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('题面')).toBeInTheDocument());
    // 我的答案 + 正确答案各一处 KaTeX
    expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toContain('\\frac{1}{5}');
  });

  it('正确答案与解析保留单换行（多步证明不挤成一段）', async () => {
    // 2026-11-15 用户反馈：答案/解析是「一行一步」的纯文本，不保留换行时挤成一整段，
    // 看起来像没渲染的原文。我的答案早已 breaks，答案/解析漏了。
    getDetailMock.mockResolvedValue({
      session: EXAM_SESSION,
      questions: [{
        questionId: 100, questionOrder: 1, answerText: 'B', isCorrect: false, score: 0,
        method: 'exact', analysis: null, judgedAt: null, materialText: null, materialUrl: null,
        questionContent: '题面', questionAnswer: '∵AB∥CD，\n∴∠1=∠2。', questionAnalysis: '第一行解析\n第二行解析',
        refType: 'question', refId: null, sentenceIndex: null,
        passageTitle: null, passageSentence: null,
        canRedo: false, canSimilar: false,
      }],
    });
    const { container } = renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('题面')).toBeInTheDocument());
    // 正确答案 1 处 + 解析 1 处
    expect(container.querySelectorAll('br').length).toBe(2);
  });

  it('专项记录逐题显示题目来源 + 卷内题号；考试记录不显示（整卷同一份，重复无意义）', async () => {
    const q = {
      ...UNANSWERED_QUESTION, questionId: 200, questionSource: '2025 海淀 初三（上）期中', questionNo: 12,
    };
    getDetailMock.mockResolvedValue({
      session: { ...EXAM_SESSION, source: 'special', sessionId: 5, subjectId: 1, module: 'math_targeted' },
      questions: [q],
    });
    renderAt('special', '5');
    await waitFor(() => expect(screen.getByText('题干')).toBeInTheDocument());
    expect(screen.getByTestId('history-question-source'))
      .toHaveTextContent('2025 海淀 初三（上）期中 · 试卷第 12 题');
    cleanup();

    getDetailMock.mockResolvedValue({ session: EXAM_SESSION, questions: [q] });
    renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('题干')).toBeInTheDocument());
    expect(screen.queryByTestId('history-question-source')).toBeNull();
  });

  it('语文专项：questionId=null 时按 JSON 渲染作者/朝代/正文', async () => {
    getDetailMock.mockResolvedValue({
      session: SPECIAL_SESSION,
      questions: [
        {
          questionId: null, questionOrder: 1,
          answerText: '{"author":"李白","dynasty":"唐","body":"床前明月光"}',
          isCorrect: false, score: 0, method: 'exact', analysis: null, judgedAt: null,
          materialText: null,
          materialUrl: null,
          questionContent: null, questionAnswer: null, questionAnalysis: null,
          refType: 'passage', refId: 42, sentenceIndex: 0,
          passageTitle: '静夜思', passageSentence: '床前明月光，疑是地上霜。',
          canRedo: false, canSimilar: false,
        },
      ],
    });
    renderAt('special', '5');
    await waitFor(() => expect(screen.getByText('默写专项·静夜思')).toBeInTheDocument());
    expect(screen.getByText('静夜思')).toBeInTheDocument(); // 篇名
    expect(screen.getByText('床前明月光，疑是地上霜。')).toBeInTheDocument(); // 句原文
    expect(screen.getByText('李白')).toBeInTheDocument(); // JSON 解析出 author
    expect(screen.getByText('唐')).toBeInTheDocument();
  });

  it('含义专项：详情回放标准答案（接口回查题库后填充 questionAnswer）', async () => {
    getDetailMock.mockResolvedValue({
      session: { ...SPECIAL_SESSION, module: 'chinese_meaning', title: '含义专项·静夜思' },
      questions: [
        {
          questionId: null, questionOrder: 1,
          answerText: '{"terms":[{"term":"疑","answer":"好像"}],"meaning":"写思乡","emotion":"思乡"}',
          isCorrect: true, score: null, method: 'ai', analysis: null, judgedAt: null,
          materialText: null,
          materialUrl: null,
          questionContent: null,
          questionAnswer: '**重点字词**\n\n- 疑：好像\n\n**深层含义**\n\n写游子思乡。\n\n**作者情感**\n\n思乡',
          questionAnalysis: null,
          refType: 'passage', refId: 42, sentenceIndex: 0,
          passageTitle: '静夜思', passageSentence: '床前明月光，疑是地上霜。',
          canRedo: false, canSimilar: false,
        },
      ],
    });
    renderAt('special', '5');
    await waitFor(() => expect(screen.getByText('标准答案：')).toBeInTheDocument());
    // 「我的答案」与「标准答案」各出现一次
    expect(screen.getAllByText('疑：好像')).toHaveLength(2);
    expect(screen.getByText('写游子思乡。')).toBeInTheDocument();
    expect(screen.getAllByText('思乡')).toHaveLength(2);
  });

  it('只有解题思路时显示思路，不显示生成状态', async () => {
    getDetailMock.mockResolvedValue({
      session: EXAM_SESSION,
      questions: [{
        questionId: 100, questionOrder: 1, answerText: 'B', isCorrect: false, score: 0,
        method: 'exact', analysis: null, judgedAt: null,
        materialText: null,
        materialUrl: null,
        questionContent: '题面', questionAnswer: 'C', questionAnalysis: null,
        questionApproach: '先找等量关系。',
        refType: 'question', refId: null, sentenceIndex: null,
        passageTitle: null, passageSentence: null,
        canRedo: false, canSimilar: false,
      }],
    });
    renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('题面')).toBeInTheDocument());
    expect(screen.getByText('思路')).toBeInTheDocument();
    expect(screen.getByText('先找等量关系。')).toBeInTheDocument();
    expect(screen.queryByText('解析生成中…')).toBeNull();
  });

  it('思路与解析都有时按「思路 → 解析」合并展示', async () => {
    getDetailMock.mockResolvedValue({
      session: EXAM_SESSION,
      questions: [{
        questionId: 100, questionOrder: 1, answerText: 'B', isCorrect: false, score: 0,
        method: 'exact', analysis: null, judgedAt: null,
        materialText: null,
        materialUrl: null,
        questionContent: '题面', questionAnswer: 'C', questionAnalysis: '## 完整解析。',
        questionApproach: '先找等量关系。',
        refType: 'question', refId: null, sentenceIndex: null,
        passageTitle: null, passageSentence: null,
        canRedo: false, canSimilar: false,
      }],
    });
    renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('题面')).toBeInTheDocument());
    expect(screen.getByText('先找等量关系。')).toBeInTheDocument();
    // 解析标题按标题渲染：MarkdownBlock 必须挂 md-prose
    const explanationHeading = screen.getByRole('heading', { name: '完整解析。' });
    expect(explanationHeading.tagName).toBe('H2');
    expect(explanationHeading.closest('.md-prose')).not.toBeNull();
    const approachLabel = screen.getByText('思路');
    const explanationLabel = screen.getByText('解析');
    expect(approachLabel.compareDocumentPosition(explanationLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('思路与解析都没有时不显示解析生成中或替代占位', async () => {
    getDetailMock.mockResolvedValue({
      session: EXAM_SESSION,
      questions: [{
        questionId: 100, questionOrder: 1, answerText: 'B', isCorrect: null, score: null,
        method: 'failed', analysis: null, judgedAt: null,
        materialText: null,
        materialUrl: null,
        questionContent: '题面', questionAnswer: 'C', questionAnalysis: null,
        questionApproach: null,
        refType: 'question', refId: null, sentenceIndex: null,
        passageTitle: null, passageSentence: null,
        canRedo: false, canSimilar: false,
      }],
    });
    renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('题面')).toBeInTheDocument());
    expect(screen.queryByText('解析生成中…')).toBeNull();
    expect(screen.queryByText('暂无解析')).toBeNull();
    expect(screen.queryByText('思路')).toBeNull();
    expect(screen.queryByText('解析')).toBeNull();
    expect(screen.getByText('未判定')).toBeInTheDocument();
  });

  it('无参考答案题：徽章显示「无参考答案」，不是「未判定/未作答」；汇总用排除后的分母', async () => {
    getDetailMock.mockResolvedValue({
      session: { ...EXAM_SESSION, totalCount: 0, correctCount: 0, unscoredCount: 1 },
      questions: [{
        ...UNANSWERED_QUESTION,
        answerText: '我的作答',
        isCorrect: null,
        method: 'no_standard_answer',
        questionAnswer: null,
        canRedo: false,
        canSimilar: false,
      }],
    });
    renderAt('exam', '1');
    await waitFor(() => expect(screen.getByText('0/0')).toBeInTheDocument());
    // 徽章文字（汇总那条是「无参考答案 1 题 · 不计分」，不含精确匹配）
    expect(screen.getByText('无参考答案')).toBeInTheDocument();
    expect(screen.getByText('无参考答案 1 题 · 不计分')).toBeInTheDocument();
    expect(screen.queryByText('未判定')).toBeNull();
    expect(screen.queryByText('未作答')).toBeNull();
    expect(screen.queryByText('0/1')).toBeNull();
  });

  it('source 非法显示不存在 + 返回入口', async () => {
    renderAt('xxx', '1');
    await waitFor(() => expect(screen.getByText(/这条练习记录不存在/)).toBeInTheDocument());
    expect(screen.getByText('返回练习记录')).toBeInTheDocument();
  });

  it('查不到（API reject）显示不存在', async () => {
    getDetailMock.mockRejectedValue(new Error('404'));
    renderAt('exam', '999');
    await waitFor(() => expect(screen.getByText(/这条练习记录不存在/)).toBeInTheDocument());
  });

  it('未作答且可重做：显示「未作答」+ 重做 / 同类型按钮', async () => {
    mockMathDetailWithRules();

    renderAt('exam', '1');
    expect(await screen.findByText('未作答')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重做' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '同类型练习' })).toBeInTheDocument();
  });

  it('canRedo/canSimilar 为 false 时不渲染按钮', async () => {
    getDetailMock.mockResolvedValue({
      session: EXAM_SESSION,
      questions: [{
        questionId: 100, questionOrder: 1, answerText: 'B', isCorrect: false, score: 0,
        method: 'exact', analysis: null, judgedAt: null, materialText: null, materialUrl: null,
        questionContent: '第1题题面', questionAnswer: 'A', questionAnalysis: null,
        refType: 'question', refId: null, sentenceIndex: null,
        passageTitle: null, passageSentence: null,
        canRedo: false, canSimilar: false,
      }],
    });
    renderAt('exam', '1');
    expect(await screen.findByText('第1题题面')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重做' })).toBeNull();
    expect(screen.queryByRole('button', { name: '同类型练习' })).toBeNull();
    // 没有可同类型的题就不该请求档位
    expect(getPointRulesMock).not.toHaveBeenCalled();
  });

  it('点「同类型练习」弹出题量面板，渲染 1/2/3/5', async () => {
    mockMathDetailWithRules();
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '同类型练习' }));
    for (const n of ['1', '2', '3', '5']) {
      expect(screen.getByRole('button', { name: n })).toBeInTheDocument();
    }
  });

  it('点题量：按该题量请求同类型练习 + 写 similar 交接体 + 带 returnTo 跳转', async () => {
    mockMathDetailWithRules();
    const questions = [{ questionId: 200, text: '同类题', type: 'choice', options: ['A', 'B'], materialText: null, materialUrl: null }];
    startSimilarMock.mockResolvedValue({ questions, sessionId: 77, title: '同类练习：一次函数 · 3 题' });
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '同类型练习' }));
    await user.click(screen.getByRole('button', { name: '3' }));

    await waitFor(() => expect(startSimilarMock).toHaveBeenCalledWith('exam', 1, 100, 3));
    expect(JSON.parse(sessionStorage.getItem('training:targeted') ?? 'null')).toEqual({
      sessionId: 77,
      questions,
      title: '同类练习：一次函数 · 3 题',
      mode: 'similar',
    });
    const stub = await screen.findByTestId('run-stub');
    expect(stub).toHaveTextContent('/student/training/targeted/run');
    expect(stub).toHaveTextContent('subjectId=1');
    expect(stub).toHaveTextContent(`returnTo=${RETURN_TO}`);
  });

  it('同类型返回 0 题：toast 提示且不跳转', async () => {
    mockMathDetailWithRules();
    startSimilarMock.mockResolvedValue({ questions: [], sessionId: null, title: '' });
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '同类型练习' }));
    await user.click(screen.getByRole('button', { name: '3' }));

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('info', '暂时没有同类题'));
    expect(sessionStorage.getItem('training:targeted')).toBeNull();
    expect(screen.queryByTestId('run-stub')).toBeNull();
  });

  it('点「重做」：请求重做 + 写 redo 交接体（sessionId=null）+ 跳转', async () => {
    mockMathDetailWithRules();
    const questions = [{ questionId: 100, text: '题干', type: 'choice', options: null, materialText: null, materialUrl: null }];
    redoMock.mockResolvedValue({ questions, title: '重做：期中卷 · 第 1 题' });
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '重做' }));

    await waitFor(() => expect(redoMock).toHaveBeenCalledWith('exam', 1, 100));
    expect(JSON.parse(sessionStorage.getItem('training:targeted') ?? 'null')).toEqual({
      sessionId: null,
      questions,
      title: '重做：期中卷 · 第 1 题',
      mode: 'redo',
    });
    const stub = await screen.findByTestId('run-stub');
    expect(stub).toHaveTextContent('subjectId=1');
    expect(stub).toHaveTextContent(`returnTo=${RETURN_TO}`);
  });

  it('重做是新会话：即使 store 里有上次选择，也要先 reset 再重新查询判题模式', async () => {
    mockMathDetailWithRules();
    redoMock.mockResolvedValue({ questions: [], title: '重做' });
    useJudgeConsentStore.setState({ consent: 'allowed', open: false, resolve: null });
    let stubVisibleAtQuery: boolean | null = null;
    getJudgeModeMock.mockImplementation(async () => {
      stubVisibleAtQuery = screen.queryByTestId('run-stub') !== null;
      return {
        localAvailable: true,
        cloudConfigured: false,
        cloudModelKey: null,
        needsConsent: false,
        mode: 'local',
      };
    });
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '重做' }));

    await screen.findByTestId('run-stub');
    expect(getJudgeModeMock).toHaveBeenCalledWith(1);
    expect(stubVisibleAtQuery).toBe(false);
    expect(useJudgeConsentStore.getState().consent).toBeNull();
  });

  it('同类型是新会话：即使 store 里有上次选择，也要先 reset 再重新查询判题模式', async () => {
    mockMathDetailWithRules();
    const questions = [{ questionId: 200, text: '同类题', type: 'choice', options: ['A', 'B'], materialText: null, materialUrl: null }];
    startSimilarMock.mockResolvedValue({ questions, sessionId: 77, title: '同类练习' });
    useJudgeConsentStore.setState({ consent: 'denied', open: false, resolve: null });
    let stubVisibleAtQuery: boolean | null = null;
    getJudgeModeMock.mockImplementation(async () => {
      stubVisibleAtQuery = screen.queryByTestId('run-stub') !== null;
      return {
        localAvailable: true,
        cloudConfigured: false,
        cloudModelKey: null,
        needsConsent: false,
        mode: 'local',
      };
    });
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '同类型练习' }));
    await user.click(screen.getByRole('button', { name: '3' }));

    await screen.findByTestId('run-stub');
    expect(getJudgeModeMock).toHaveBeenCalledWith(1);
    expect(stubVisibleAtQuery).toBe(false);
    expect(useJudgeConsentStore.getState().consent).toBeNull();
  });

  it('语文详情：显示同类型按钮，面板只有 1/3/5，按 cn_targeted 取档', async () => {
    getDetailMock.mockResolvedValue({
      session: { ...EXAM_SESSION, subjectId: 2, title: '语文期中卷' },
      questions: [{ ...UNANSWERED_QUESTION }],
    });
    getPointRulesMock.mockResolvedValue(CN_RULES);
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '同类型练习' }));
    expect(screen.getByRole('button', { name: '1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '5' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '2' })).toBeNull();
  });

  it('语文详情：点题量请求同类型 + 跳转带 subjectId=2', async () => {
    getDetailMock.mockResolvedValue({
      session: { ...EXAM_SESSION, subjectId: 2, title: '语文期中卷' },
      questions: [{ ...UNANSWERED_QUESTION }],
    });
    getPointRulesMock.mockResolvedValue(CN_RULES);
    const questions = [{ questionId: 7001, text: '文言题', type: 'choice', options: ['A', 'B'], materialText: null, materialUrl: null }];
    startSimilarMock.mockResolvedValue({ questions, sessionId: 88, title: '同类练习：文言实词与虚词 · 3 题' });
    const user = userEvent.setup();
    renderAt('exam', '1');

    await user.click(await screen.findByRole('button', { name: '同类型练习' }));
    await user.click(screen.getByRole('button', { name: '3' }));

    await waitFor(() => expect(startSimilarMock).toHaveBeenCalledWith('exam', 1, 100, 3));
    const stub = await screen.findByTestId('run-stub');
    expect(stub).toHaveTextContent('subjectId=2');
  });
});
