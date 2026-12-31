import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { routes } from './routeTable';
import { useThemeStore } from '@/store/themeStore';
import {
  getAdminOverview,
  getExpiredAlertStats,
  fetchSubjects,
  getKnowledgeGraphMastery,
  getResearchFeaturedPendingCount,
  getMyLedger,
  getMyPointRules,
  getMyPoints,
  probeStudentSession,
  getMyRewards,
  getPracticeHistory,
  getPracticeHistoryDetail,
  getSubscriptionStatus,
  listUnreadBillingNotices,
  getParentAccount,
  getParentAlerts,
  getParentControls,
  getParentGoalAttainment,
  getParentPointRules,
  getParentPoints,
  getParentPointsSettings,
  getRemediationQuestions,
  getTrainingVariations,
  getUnreadMessageCount,
  getWeakPoints,
  getFeaturedUnreadSummary,
  listFeaturedSets,
  listMyStudents,
  listResearchFeaturedSets,
  putParentControls,
  type AdminAlertRetentionPreview,
  type MyPoints,
  type MyRewards,
  type MyStudentItem,
  type ParentAccount,
  type ParentControls,
  type PointLedgerPage,
  type PointsSettings,
} from '@/services/api';
import { useParentStudentStore } from '@/store/parentStudentStore';

/**
 * 路由级回归（计划 §3 Task 8）。
 *
 * 目的：钉住「路径 → 真页面」这层映射，而不是只测页面组件本身。
 * Task 5 把 `/student/profile`、`/student/rewards` 的 `Placeholder` 换成了真页面；
 * 这两个页面各自有组件测试，但**没有任何测试证明路由表指向它们**——一个手误改回
 * `Placeholder` 或改错路径，组件测试全绿也发现不了，所以这里挂载**真实路由表**跑一遍。
 *
 * 挂载方式：`createMemoryRouter(routes)`——用的是 `routeTable.tsx` 导出的同一份
 * 真实路由表（不是另抄一棵等价子树），否则测的还是影子配置。
 * `index.tsx` 只是浏览器 router 引导层，唯一真源在 `routeTable.tsx`。
 *
 * 鉴权：`/student/*` 在 `RequireRole role="student"` 之下，测试**按真实口径 stub 登录态**
 * （localStorage 的 `token`/`userRole` + 未过期的 exp），并额外验证无 token / 角色不符
 * 会被挡回登录页——不为了好测而放宽守卫。
 */

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getMyPoints: vi.fn(),
    fetchSubjects: vi.fn().mockResolvedValue([]),
    probeStudentSession: vi.fn(),
    getMyLedger: vi.fn(),
    getMyRewards: vi.fn(),
    // 练习记录（2026-11-01）：列表 + 详情页挂载即拉
    getPracticeHistory: vi.fn(),
    getPracticeHistoryDetail: vi.fn(),
    // 家长端：`ParentLayout` 的顶栏（学生切换器 + 未读数）与 `/parent/rewards` 概览
    getParentPoints: vi.fn(),
    getParentPointRules: vi.fn(),
    listMyStudents: vi.fn(),
    getUnreadMessageCount: vi.fn(),
    // `/parent/goals`（埋点 Phase 1B 从 Placeholder 换成真页）：页面自己拉四项目标
    getParentGoalAttainment: vi.fn(),
    // `/parent/alerts`（P6.9 从 Placeholder 换成真页）：列表页 + 顶栏 Banner 都会拉它
    getParentAlerts: vi.fn(),
    // `/parent/controls` 与 `/parent/account`（P6.6/P6.10 从 Placeholder 换成真页）
    getParentControls: vi.fn(),
    putParentControls: vi.fn(),
    getParentPointsSettings: vi.fn(),
    getParentAccount: vi.fn(),
    // `/admin/alerts`（管理员端「预警数据」新页）：挂载即拉过期预警统计
    getExpiredAlertStats: vi.fn(),
    // `/admin/analytics`（埋点 Phase 2 分析页）：挂载即拉总览指标
    getAdminOverview: vi.fn(),
    // `/student/training/remediation/run`（补偿套题作答页新页）：挂载即拉套题题单
    getRemediationQuestions: vi.fn(),
    // `/student/training/variations/run`（错题升级变式作答页，2026-10-11）：挂载即拉 pending 变式
    getTrainingVariations: vi.fn(),
    // `/student/training/weak-points`（薄弱点图谱页新页）：挂载即拉掌握度 + 推荐，并拉档位
    getKnowledgeGraphMastery: vi.fn(),
    getWeakPoints: vi.fn(),
    getMyPointRules: vi.fn(),
    listFeaturedSets: vi.fn(),
    getFeaturedUnreadSummary: vi.fn(),
    // `/student/locked`（订阅锁定页新页）：挂载即拉订阅状态
    getSubscriptionStatus: vi.fn(),
    // 家长端顶栏裁决结果条（BillingNoticeBar）挂载即拉：默认无未读 → 不渲染
    listUnreadBillingNotices: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    // `/research/featured-sets` 页面与 ResearchNav 角标挂载即拉
    listResearchFeaturedSets: vi.fn(),
    getResearchFeaturedPendingCount: vi.fn(),
    // 训练入口 mount 时会查询云端判题同意：默认无需同意，别在 jsdom 里真发 fetch
    getJudgeMode: vi.fn().mockResolvedValue({
      localAvailable: true,
      cloudConfigured: false,
      cloudModelKey: null,
      needsConsent: false,
      mode: 'local',
    }),
  };
});

const getMyPointsMock = vi.mocked(getMyPoints);
const probeStudentSessionMock = vi.mocked(probeStudentSession);
const getMyLedgerMock = vi.mocked(getMyLedger);
const getMyRewardsMock = vi.mocked(getMyRewards);
const getPracticeHistoryMock = vi.mocked(getPracticeHistory);
const getPracticeHistoryDetailMock = vi.mocked(getPracticeHistoryDetail);
const getParentPointsMock = vi.mocked(getParentPoints);
const getParentPointRulesMock = vi.mocked(getParentPointRules);
const listMyStudentsMock = vi.mocked(listMyStudents);
const getUnreadMessageCountMock = vi.mocked(getUnreadMessageCount);
const getParentGoalAttainmentMock = vi.mocked(getParentGoalAttainment);
const getParentAlertsMock = vi.mocked(getParentAlerts);
const getExpiredAlertStatsMock = vi.mocked(getExpiredAlertStats);
const fetchSubjectsMock = vi.mocked(fetchSubjects);
const getAdminOverviewMock = vi.mocked(getAdminOverview);
const getParentControlsMock = vi.mocked(getParentControls);
const putParentControlsMock = vi.mocked(putParentControls);
const getParentPointsSettingsMock = vi.mocked(getParentPointsSettings);
const getParentAccountMock = vi.mocked(getParentAccount);
const getRemediationQuestionsMock = vi.mocked(getRemediationQuestions);
const getTrainingVariationsMock = vi.mocked(getTrainingVariations);
const getKnowledgeGraphMasteryMock = vi.mocked(getKnowledgeGraphMastery);
const getWeakPointsMock = vi.mocked(getWeakPoints);
const getMyPointRulesMock = vi.mocked(getMyPointRules);
const listFeaturedSetsMock = vi.mocked(listFeaturedSets);
const getFeaturedUnreadSummaryMock = vi.mocked(getFeaturedUnreadSummary);
const getSubscriptionStatusMock = vi.mocked(getSubscriptionStatus);
const listUnreadBillingNoticesMock = vi.mocked(listUnreadBillingNotices);
const listResearchFeaturedSetsMock = vi.mocked(listResearchFeaturedSets);
const getResearchFeaturedPendingCountMock = vi.mocked(getResearchFeaturedPendingCount);

/** P6.6：与后端默认档一致（切走 5 / 无操作 15），恰好等于「标准」预设。 */
const CONTROLS: ParentControls = {
  alertAwayMinutes: 5,
  alertIdleMinutes: 15,
  sessionLockMinutes: null,
};
/** P6.6 兑换卡片的只读数据源（另一条端点，故意不与 controls 同源）。 */
const POINTS_SETTINGS: PointsSettings = { pointsPerYuan: 20, rewardRedemptionEnabled: true };
/** P6.10：账号信息（只读）。 */
const ACCOUNT: ParentAccount = { id: 1, name: '张三', phone: '13800000000' };

const PLACEHOLDER_TEXT = '原型占位：此页面正在设计中...';

const POINTS: MyPoints = {
  balance: 120,
  totalEarned: 520,
  todayEarned: 10,
  level: { code: 'zhutie', name: '铸铁', index: 1, threshold: 500 },
  nextLevel: { code: 'qingtong', name: '青铜', index: 2, threshold: 1200 },
  pointsToNextLevel: 680,
  progressPercent: 2,
};

const LEDGER: PointLedgerPage = {
  items: [
    {
      id: 1,
      kind: 'earn',
      title: '数学专项 · 3 题',
      points: 8,
      createdAt: '2026-09-17T10:30:00.000Z',
      refType: 'training_session',
    },
  ],
  total: 1,
  page: 1,
  pageSize: 20,
};

const REWARDS: MyRewards = {
  balance: 120,
  level: { code: 'zhutie', name: '铸铁', index: 1, threshold: 500 },
  items: [
    {
      id: 1,
      name: '看一集动画',
      description: null,
      pointsCost: 100,
      minLevelCode: null,
      minLevelName: null,
      affordable: true,
      levelOk: true,
      gap: 0,
    },
  ],
};

/** 家长端的顶栏孩子列表：至少一个孩子，页面的概览/面板才有 `studentId` 可取。 */
const PARENT_STUDENT: MyStudentItem = {
  id: 7,
  parentId: 1,
  username: 'xiaoming',
  name: '小明',
  age: 9,
  grade: '三年级',
  schoolLevel: 'primary',
  isActive: true,
};

/** 造一个 exp 在未来的假 JWT：`isSessionValid()` 解 payload 校 exp，不是只看字符串存在。 */
function validToken(): string {
  const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `header.${payload}.signature`;
}

function setStudentSession() {
  localStorage.setItem('token', validToken());
  localStorage.setItem('userRole', 'student');
}

function setParentSession() {
  localStorage.setItem('token', validToken());
  localStorage.setItem('userRole', 'parent');
}

function setAdminSession() {
  localStorage.setItem('token', validToken());
  localStorage.setItem('userRole', 'admin');
}

function setResearcherSession() {
  localStorage.setItem('token', validToken());
  localStorage.setItem('userRole', 'researcher');
}

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // 「记住我」用例会把登录态写进 sessionStorage：不清会泄漏到后面的「无 token」用例
  localStorage.clear();
  sessionStorage.clear();
  // 主题是模块级单例：挂载的学习沉浸页（如 CourseDetailPage）会按挂钟把它切成 day/night，
  // 不复位会串到下一个用例
  useThemeStore.setState({ mode: 'student-day' });
  // 家长锚点是模块级单例，用例之间会串（下一个用例可能读到上个用例的孩子 id）
  useParentStudentStore.setState({ studentId: null });
});

beforeEach(() => {
  getMyPointsMock.mockReset();
  // 旧地址落点会先探一次服务端会话：默认通过；需要模拟失效的用例自行覆盖。
  probeStudentSessionMock.mockReset();
  probeStudentSessionMock.mockResolvedValue(true);
  // 学生页顶栏统一挂了 `UserBadge`（账号药丸）→ 每个学生会话用例都会拉一次积分。
  // 给个默认值，避免 `undefined.then` 把页面炸掉；需要特定余额的用例再自行覆盖。
  getMyPointsMock.mockResolvedValue(POINTS);
  getMyLedgerMock.mockReset();
  getMyRewardsMock.mockReset();
  getParentPointsMock.mockReset();
  getParentPointsMock.mockResolvedValue(POINTS);
  getParentPointRulesMock.mockReset();
  getParentPointRulesMock.mockResolvedValue({ tasks: [] });
  listMyStudentsMock.mockReset();
  listMyStudentsMock.mockResolvedValue([PARENT_STUDENT]);
  getUnreadMessageCountMock.mockReset();
  getUnreadMessageCountMock.mockResolvedValue(0);
  getParentGoalAttainmentMock.mockReset();
  // P6.5：目标按学科（(学科, 指标) 二元组），响应必须带 subjectId/subjectName
  getParentGoalAttainmentMock.mockResolvedValue({
    items: [
      { metric: 'daily_study_minutes', subjectId: 1, subjectName: '数学', period: 'daily', title: '每日学习时长', target: 30, achieved: 15, rate: 50 },
      { metric: 'weekly_lessons', subjectId: 1, subjectName: '数学', period: 'weekly', title: '每周完课', target: 2, achieved: 1, rate: 50 },
      { metric: 'weekly_passages', subjectId: 2, subjectName: '语文', period: 'weekly', title: '每周古诗文篇目', target: 8, achieved: 2, rate: 25 },
      { metric: 'daily_words', subjectId: 3, subjectName: '英语', period: 'daily', title: '每日背单词', target: 20, achieved: 10, rate: 50 },
    ],
  });
  getParentAlertsMock.mockReset();
  // 顶栏 Banner 与列表页共用此端点：默认「无预警」→ Banner 不渲染
  getParentAlertsMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 });
  getExpiredAlertStatsMock.mockReset();
  fetchSubjectsMock.mockReset();
  fetchSubjectsMock.mockResolvedValue([]);
  getExpiredAlertStatsMock.mockResolvedValue({
    retentionDays: 30,
    cutoff: '2026-08-21T02:00:00.000Z',
    total: 12,
    unread: 3,
  } satisfies AdminAlertRetentionPreview);
  getAdminOverviewMock.mockReset();
  getAdminOverviewMock.mockResolvedValue({
    dau: 3,
    wau: 9,
    totalSeconds: 7200,
    totalAnswers: 40,
    accuracy: 0.75,
    moduleTop: [],
  });
  getParentControlsMock.mockReset();
  getParentControlsMock.mockResolvedValue(CONTROLS);
  putParentControlsMock.mockReset();
  putParentControlsMock.mockImplementation((_studentId, patch) =>
    Promise.resolve({ ...CONTROLS, ...patch }),
  );
  getParentPointsSettingsMock.mockReset();
  getParentPointsSettingsMock.mockResolvedValue(POINTS_SETTINGS);
  getParentAccountMock.mockReset();
  getParentAccountMock.mockResolvedValue(ACCOUNT);
  getRemediationQuestionsMock.mockReset();
  getTrainingVariationsMock.mockReset();
  getKnowledgeGraphMasteryMock.mockReset();
  getWeakPointsMock.mockReset();
  getMyPointRulesMock.mockReset();
  listFeaturedSetsMock.mockReset();
  listFeaturedSetsMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
  getFeaturedUnreadSummaryMock.mockReset();
  getFeaturedUnreadSummaryMock.mockResolvedValue({ count: 0, latest: null });
  getSubscriptionStatusMock.mockReset();
  // 顶栏订阅提示条（SubscriptionNoticeBar）挂载即拉：默认「订阅正常」→ 不渲染，不干扰既有用例
  getSubscriptionStatusMock.mockResolvedValue({
    status: 'active',
    planCode: 'monthly',
    trialEndsAt: null,
    currentPeriodEnd: '2026-10-15T00:00:00.000Z',
    daysRemaining: 12,
    source: 'order',
  });
  // 顶栏裁决结果条（BillingNoticeBar）挂载即拉：默认无未读 → 不渲染
  listUnreadBillingNoticesMock.mockReset();
  listUnreadBillingNoticesMock.mockResolvedValue({ items: [], total: 0 });
  // 教研精选题单：页面默认空列表，侧栏角标默认 3 条待审核
  listResearchFeaturedSetsMock.mockReset();
  listResearchFeaturedSetsMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  getResearchFeaturedPendingCountMock.mockReset();
  getResearchFeaturedPendingCountMock.mockResolvedValue({ count: 3 });
  getMyPointRulesMock.mockResolvedValue({
    tasks: [
      {
        taskCode: 'math_targeted',
        taskName: '数学专项',
        // 档位给一个可用档，避免页面停在「重试」态。字段必须给全：这里是
        // `vi.mocked(getMyPointRules)`（有真实类型），少字段 `tsc -b` 会红。
        tiers: [
          {
            tierKey: '3',
            tierLabel: '3 题',
            points: 8,
            dailyLimit: null,
            completedToday: null,
            remainingToday: null,
            isActive: true,
          },
        ],
      },
    ],
  });
  useParentStudentStore.setState({ studentId: null });
});

/**
 * 浅停留页外壳（UX §1.5 第 59 行）的承重断言。
 *
 * 个人中心 / 奖励册属「禁用夜间切换」一类：直接写死 `data-theme="student-day"`、
 * **不使用** `.student-theme-container`（第 58 行那一类才用）。它们此前挂在主轨侧栏外壳
 * `StudentLayout` 下（该外壳与 `StudentNav` 已于 2026-09-20 删除），因而曾跟随
 * `themeStore.mode` 自动切夜、顶栏还挂了「日间/夜间」胶囊 —— 与第 59 行冲突。
 * 这里把口径钉死：写死日间、无侧栏、无日夜切换控件。
 */
function expectStayPageShell() {
  // 写死日间：容器上必须有 data-theme="student-day"
  expect(document.querySelector('[data-theme="student-day"]')).not.toBeNull();
  // 且**不是**学习沉浸页：不得出现 .student-theme-container
  expect(document.querySelector('.student-theme-container')).toBeNull();
  // 无主轨侧栏（aside），因此侧栏的「星图导航/错题本」链接也不该在
  expect(document.querySelector('aside')).toBeNull();
  expect(screen.queryByRole('link', { name: '星图导航' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '错题本' })).not.toBeInTheDocument();
  // 核心钉子：页面上不存在日/夜切换控件
  expect(screen.queryByRole('button', { name: '日间' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '夜间' })).not.toBeInTheDocument();
  // 顶栏左侧「返回」已于 2026-11-06 去掉（与右上角「退出本页」同落点、重复），
  // 离开这两页只留「退出本页」一个入口；真实落点由 StudentStayLayout.test.tsx 钉住。
  expect(screen.queryByRole('button', { name: '返回' })).not.toBeInTheDocument();
  // 两页互跳入口
  expect(screen.getByRole('link', { name: '奖励册' })).toHaveAttribute('href', '/student/rewards');
  expect(screen.getByRole('link', { name: '个人中心' })).toHaveAttribute(
    'href',
    '/student/profile',
  );
  // 练习记录（2026-11-01）：第三枚胶囊，同属浅停留页
  expect(screen.getByRole('link', { name: '练习记录' })).toHaveAttribute(
    'href',
    '/student/practice-history',
  );
  expect(screen.getByRole('link', { name: '精选题单' })).toHaveAttribute(
    'href',
    '/student/featured-sets',
  );
  // 退出本页（2026-11-06 用户要求：回进入本页之前的那一页，不是固定回入口选择页、也不是登出）
  expect(screen.getByRole('button', { name: '退出本页' })).toBeInTheDocument();
}

describe('路由表：积分相关页面', () => {
  it('/student/profile 渲染 ProfilePage，而非 Placeholder', async () => {
    setStudentSession();
    getMyPointsMock.mockResolvedValue(POINTS);
    getMyLedgerMock.mockResolvedValue(LEDGER);

    renderAt('/student/profile');

    // 真页面内容：段位大卡（标题与图标都来自 ProfilePage 自身，占位页不可能有）
    expect(await screen.findByRole('heading', { name: '个人中心' })).toBeInTheDocument();
    expect(await screen.findByTestId('profile-level-icon')).toBeInTheDocument();
    expect(screen.getByText('还差 680 分')).toBeInTheDocument();

    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 换用浅停留页外壳：写死日间、无侧栏、无日夜切换（第 59 行）
    expectStayPageShell();
  });

  it('/student/rewards 渲染 RewardsPage（含「找家长兑换」），而非 Placeholder', async () => {
    setStudentSession();
    getMyRewardsMock.mockResolvedValue(REWARDS);

    renderAt('/student/rewards');

    expect(await screen.findByRole('heading', { name: '奖励册' })).toBeInTheDocument();
    expect(await screen.findByText('找家长兑换')).toBeInTheDocument();
    expect(screen.getByTestId('reward-card-1')).toBeInTheDocument();

    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expectStayPageShell();
  });

  it('/student/practice-history 渲染 PracticeHistoryPage 列表（浅停留页外壳）', async () => {
    setStudentSession();
    getPracticeHistoryMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });

    renderAt('/student/practice-history');

    expect(await screen.findByRole('heading', { name: '练习记录' })).toBeInTheDocument();
    expect(await screen.findByTestId('history-empty')).toBeInTheDocument();
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expectStayPageShell();
  });

  it('/student/featured-sets 渲染精选题单完整列表（浅停留页外壳）', async () => {
    setStudentSession();

    renderAt('/student/featured-sets');

    expect(await screen.findByRole('heading', { name: '精选题单' })).toBeInTheDocument();
    expect(await screen.findByText('暂无精选题单')).toBeInTheDocument();
    expect(listFeaturedSetsMock).toHaveBeenCalledWith(1);
    expect(getFeaturedUnreadSummaryMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expectStayPageShell();
  });

  it('/student/practice-history/:source/:sessionId 渲染 PracticeHistoryDetailPage', async () => {
    setStudentSession();
    getPracticeHistoryDetailMock.mockResolvedValue({
      session: {
        source: 'exam', sessionId: 1, subjectId: 4, title: '物理卷', module: null,
        startedAt: '2026-11-01T06:00:00.000Z', completedAt: '2026-11-01T06:40:00.000Z',
        totalCount: 1, correctCount: 1, unscoredCount: 0, questionIds: [100],
      },
      questions: [{
        questionId: 100, questionOrder: 1, answerText: 'A', isCorrect: true, score: 1,
        method: 'exact', analysis: null, judgedAt: null,
        materialText: null,
        materialUrl: null,
        questionContent: '第1题题面', questionAnswer: 'A', questionAnalysis: '解析',
        refType: 'question', refId: null, sentenceIndex: null,
        passageTitle: null, passageSentence: null,
        canRedo: false, canSimilar: false,
      }],
    });

    renderAt('/student/practice-history/exam/1');

    expect(await screen.findByRole('heading', { name: '物理卷' })).toBeInTheDocument();
    expect(await screen.findByText('第1题题面')).toBeInTheDocument();
    expectStayPageShell();
  });

  /**
   * 辅线最后两条占位路由（知识点选择器 P3.2 / 拍照答疑 P3.3）已删除（2026-09-23）：
   * 两者的功能都实现在辅轨答疑应用 P3.1 内部（UX §370 已标 P3.1–P3.4 完成），
   * 全仓无任何链接指向这两条路径，属遗留死路由。随路由一并删掉了 `Placeholder`
   * 组件——本仓已无占位页。与 `/student/settings` 同口径：路由表没有 404 兜底，
   * 未匹配路径由 React Router 默认错误分支接管，这里只断言不渲染占位内容。
   */
  it('辅线占位路由（P3.2/P3.3）已不存在，不渲染占位内容', () => {
    renderAt('/student/auxiliary/selector');
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '知识点选择器 P3.2' })).not.toBeInTheDocument();
  });

  it('辅线拍照答疑占位路由（P3.3）已不存在，不渲染占位内容', () => {
    renderAt('/student/auxiliary/ask');
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '拍照/输入答疑 P3.3' })).not.toBeInTheDocument();
  });

  /**
   * 学习设置（P5.3）已按用户裁决从学生端移除：路由与页面都不该存在。
   * 本仓路由表没有 404 兜底路由，未匹配路径由 React Router 默认错误分支接管；
   * 这里**只断言不渲染学习设置页**，不为好测而新增兜底路由。
   */
  it('/student/settings 已不存在，不再渲染学习设置页', () => {
    setStudentSession();

    renderAt('/student/settings');

    expect(screen.queryByRole('heading', { name: '学习设置 P5.3' })).not.toBeInTheDocument();
    expect(screen.queryByText('学习设置 P5.3')).not.toBeInTheDocument();
    expect(screen.queryByText('学习设置')).not.toBeInTheDocument();
  });

  /**
   * 硬规则钉子（UX §3.3 + CLAUDE.md）：双轨物理隔离靠路由、**无跨轨链接**。
   * 曾经有两个违规项会被加回来：
   * - 辅线 `/student/auxiliary`（跨轨链接，只能从入口选择页进）
   * - 主线 `/student/mainline`（只是重定向到星图，与「星图导航」重复）
   *
   * **2026-09-20 迁移**：原宿主 `/student/homework` 与主轨侧栏（`StudentLayout`/`StudentNav`）
   * 已一并删除，原用例的挂载点不复存在。钉子改挂在真页面 `/student/profile` 上 ——
   * 该页有真链接（奖励册/个人中心互跳），「不存在跨轨链接」的断言才有区分力。
   */
  it('主轨学生页不含跨轨链接（双轨物理隔离硬规则）', async () => {
    setStudentSession();
    getMyPointsMock.mockResolvedValue(POINTS);
    getMyLedgerMock.mockResolvedValue(LEDGER);

    renderAt('/student/profile');
    await screen.findByRole('heading', { name: '个人中心' });

    expect(screen.queryByRole('link', { name: '辅线' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/student/auxiliary"]')).toBeNull();
    expect(screen.queryByRole('link', { name: '主线' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/student/mainline"]')).toBeNull();
  });

  /**
   * `StudentLayout` 删除后 `/student` 与 `/student/mainline` 不再有子路由，
   * 改由两条顶层 `StudentIndexRedirect` 承接。本仓无 404 兜底路由，若这两条被顺手删掉，
   * 老地址会落到 React Router 默认错误页 —— 这里钉住它们。
   *
   * 2026-11-28：落点不再是无条件 `Navigate`，也不再是星图。
   * - `RequireRole` 只看本地 JWT 的 exp，服务端会话已失效时照样放行 → 必须先探测一次会话；
   * - 星图的数据按学科取，旧地址没有 `subjectId`，落星图只会显示「缺少学生或学科信息」
   *   → 落点是学科选择页。
   * 两条旧地址的行为都要钉住。
   */
  it.each([['/student'], ['/student/mainline']])(
    '%s 会话有效 → 探测通过后落 /student/subjects（不是没学科的星图）',
    async (entry) => {
      setStudentSession();

      const router = createMemoryRouter(routes, { initialEntries: [entry] });
      render(<RouterProvider router={router} />);

      await waitFor(() => expect(router.state.location.pathname).toBe('/student/subjects'));
      expect(probeStudentSessionMock).toHaveBeenCalled();
    },
  );

  it.each([['/student'], ['/student/mainline']])(
    '%s 无会话 → 登录页（带 reason=expired），且不发探测请求',
    async (entry) => {
      localStorage.clear();

      const router = createMemoryRouter(routes, { initialEntries: [entry] });
      render(<RouterProvider router={router} />);

      expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/login');
      expect(router.state.location.search).toBe('?reason=expired');
      expect(probeStudentSessionMock).not.toHaveBeenCalled();
    },
  );

  /**
   * 服务端会话失效（后端重启后注册表重建失败 / 被踢 / token 吊销）时，本地 token 仍未过期。
   * api 层收到 1003/1013 会清登录态并整页跳登录页，返回**永不 resolve** 的 Promise ——
   * 这里用同形状的挂起 Promise 模拟：只要探测没成功，就绝不能提前放行到星图。
   */
  it.each([['/student'], ['/student/mainline']])(
    '%s 本地 token 未过期但服务端会话失效 → 停在原地址等跳登录，不落星图',
    async (entry) => {
      setStudentSession();
      probeStudentSessionMock.mockReturnValue(new Promise(() => {}));

      const router = createMemoryRouter(routes, { initialEntries: [entry] });
      render(<RouterProvider router={router} />);

      await waitFor(() => expect(probeStudentSessionMock).toHaveBeenCalled());
      expect(router.state.location.pathname).toBe(entry);
    },
  );
});

/**
 * 计划三 Task 9：`/parent/rewards` 必须挂真页面。
 *
 * Task 4 已把 `routeTable.tsx` 里 `rewards` 那一行的 `Placeholder` 换成 `ParentPointsPage`。
 * 页面自己有组件测试，但那个测试挂的是**页面本身**、绕过了路由表——「路由确实指到这个
 * 页面」只有这里能证明（一个手误改回 `Placeholder` 或改错 path，组件测试全绿也发现不了）。
 */
describe('路由表：家长端「积分与奖励」', () => {
  it('/parent/rewards 渲染 ParentPointsPage（概览 + 四个 Tab），而非 Placeholder', async () => {
    setParentSession();

    renderAt('/parent/rewards');

    expect(await screen.findByRole('heading', { name: '积分与奖励' })).toBeInTheDocument();
    // 概览卡的数据来自 ParentPointsPage 自己的 getParentPoints；占位页不可能有
    expect(await screen.findByTestId('points-overview')).toBeInTheDocument();
    for (const label of ['积分规则', '奖励清单', '兑换', '兑换记录']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('tab', { name: '积分规则' })).toHaveAttribute('aria-selected', 'true');
    // 顶栏孩子切换器把 store 锚点落到唯一那个孩子上，页面按这个 id 取数
    expect(getParentPointsMock).toHaveBeenCalledWith(PARENT_STUDENT.id);

    // 占位页文案不许出现——这是「没被改回 Placeholder」的钉子
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 家长端仍是家长主题（商务白蓝，无日夜切换）
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });

  it('侧边导航「奖励管理」仍指向 /parent/rewards（路径不许改）', async () => {
    setParentSession();

    renderAt('/parent/rewards');

    // 只认 UX §家长端侧边清单里的「奖励管理」；路径是深链/书签的对外契约
    expect(await screen.findByRole('link', { name: '奖励管理' })).toHaveAttribute(
      'href',
      '/parent/rewards',
    );
  });

  it('无 token 访问 /parent/rewards → 回登录页，不发积分请求', async () => {
    localStorage.clear();

    renderAt('/parent/rewards');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '积分与奖励' })).not.toBeInTheDocument();
    expect(getParentPointsMock).not.toHaveBeenCalled();
  });
});

/**
 * 埋点 Phase 1B：`/parent/goals` 从 `Placeholder` 换成 `ParentGoalsPage`。
 *
 * 与 `/parent/rewards` 同一条理由：页面自己有组件测试，但那个测试挂的是**页面本身**、
 * 绕过了路由表——「路由确实指到这个页面」只有这里能证明。
 */
describe('路由表：家长端「目标设定」', () => {
  it('/parent/goals 渲染 ParentGoalsPage（按学科分组的可改目标），而非 Placeholder', async () => {
    setParentSession();

    renderAt('/parent/goals');

    expect(await screen.findByRole('heading', { name: '目标设定' })).toBeInTheDocument();
    // P6.5：目标按学科分组（每个学科一张卡），行 key 是 学科:指标
    for (const subjectId of [1, 2, 3]) {
      expect(await screen.findByTestId(`goals-subject-${subjectId}`)).toBeInTheDocument();
    }
    for (const key of ['1:daily_study_minutes', '1:weekly_lessons', '2:weekly_passages', '3:daily_words']) {
      expect(screen.getByTestId(`goal-row-${key}`)).toBeInTheDocument();
    }
    // 顶栏孩子切换器把锚点落到唯一那个孩子上，页面按这个 id 取数
    expect(getParentGoalAttainmentMock).toHaveBeenCalledWith(PARENT_STUDENT.id);

    // 占位页文案不许出现——这是「没被改回 Placeholder」的钉子
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 家长端仍是家长主题（商务白蓝，无日夜切换）
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });

  it('侧边导航「目标设定」仍指向 /parent/goals（路径不许改）', async () => {
    setParentSession();

    renderAt('/parent/goals');

    expect(await screen.findByRole('link', { name: '目标设定' })).toHaveAttribute(
      'href',
      '/parent/goals',
    );
  });
});

/**
 * P6.9：`/parent/alerts` 从 `Placeholder` 换成 `ParentAlertsPage`。
 *
 * 与 `/parent/rewards`、`/parent/goals` 同一条理由：页面组件测试挂的是页面本身、
 * 绕过路由表——「路由确实指到这个页面」只有这里能证明。
 */
describe('路由表：家长端「异常预警中心」', () => {
  it('/parent/alerts 渲染 ParentAlertsPage，而非 Placeholder', async () => {
    setParentSession();

    renderAt('/parent/alerts');

    expect(await screen.findByRole('heading', { name: '异常预警中心' })).toBeInTheDocument();
    // 列表页默认「全部孩子」口径
    expect(await screen.findByLabelText('孩子')).toBeInTheDocument();
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 家长端仍是家长主题（商务白蓝，无日夜切换）
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });

  it('侧边导航「异常预警」指向 /parent/alerts（Banner 点掉后仍可达）', async () => {
    setParentSession();

    renderAt('/parent/alerts');

    expect(await screen.findByRole('link', { name: '异常预警' })).toHaveAttribute(
      'href',
      '/parent/alerts',
    );
  });
});

/**
 * P6.6 / P6.10：`/parent/controls` 与 `/parent/account` 从 `Placeholder` 换成真页。
 *
 * 与 `/parent/rewards`、`/parent/goals`、`/parent/alerts` 同一条理由：页面组件测试挂的是
 * 页面本身、绕过路由表——「路由确实指到这个页面」只有这里能证明。
 */
describe('路由表：家长端「行为管控」与「账号设置」', () => {
  it('/parent/controls 渲染 ParentControlsPage（灵敏度表单 + 兑换只读），而非 Placeholder', async () => {
    setParentSession();
    // 本页依赖顶栏选中的孩子（null 时是空态），给一个孩子才验得到真内容
    useParentStudentStore.setState({ studentId: PARENT_STUDENT.id });

    renderAt('/parent/controls');

    expect(await screen.findByRole('heading', { name: '行为管控' })).toBeInTheDocument();
    // 真页的钉子：接口被调用 + 输入框渲染出服务端值（占位页不可能有）
    expect(getParentControlsMock).toHaveBeenCalledWith(PARENT_STUDENT.id);
    expect(await screen.findByTestId('controls-away-input')).toHaveValue(5);
    expect(screen.getByTestId('controls-rewards-status')).toBeInTheDocument();

    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 家长端仍是家长主题（商务白蓝，无日夜切换）
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });

  it('侧边导航「行为管控」指向 /parent/controls', async () => {
    setParentSession();

    renderAt('/parent/controls');

    expect(await screen.findByRole('link', { name: '行为管控' })).toHaveAttribute(
      'href',
      '/parent/controls',
    );
  });

  it('/parent/account 渲染 ParentAccountPage（账号信息 + 改密码），而非 Placeholder', async () => {
    setParentSession();

    renderAt('/parent/account');

    expect(await screen.findByRole('heading', { name: '账号设置' })).toBeInTheDocument();
    // 真页的钉子：账号信息来自接口
    expect(getParentAccountMock).toHaveBeenCalled();
    expect(await screen.findByTestId('account-name')).toHaveTextContent('张三');
    expect(screen.getByTestId('old-password-input')).toBeInTheDocument();

    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });

  it('侧边导航「账号设置」指向 /parent/account', async () => {
    setParentSession();

    renderAt('/parent/account');

    expect(await screen.findByRole('link', { name: '账号设置' })).toHaveAttribute(
      'href',
      '/parent/account',
    );
  });
});

/**
 * 管理员端「预警数据」（2026-09-20 批）：`/admin/alerts` 是新页，从零加进路由表。
 *
 * 页面自己有组件测试，但那个测试挂的是**页面本身**、绕过了路由表——
 * 「路由确实指到这个页面」只有这里能证明（同 `/parent/rewards`、`/parent/goals`、`/parent/alerts`）。
 */
describe('路由表：管理员端「预警数据」', () => {
  it('/admin/alerts 渲染 AdminAlertsPage（统计卡 + 清理按钮），而非 Placeholder', async () => {
    setAdminSession();

    renderAt('/admin/alerts');

    expect(await screen.findByRole('heading', { name: '预警数据' })).toBeInTheDocument();
    // 统计卡的数据来自页面自己的 getExpiredAlertStats；占位页不可能有
    expect(await screen.findByTestId('alerts-stats')).toBeInTheDocument();
    expect(screen.getByTestId('alerts-purge-btn')).toBeInTheDocument();
    expect(getExpiredAlertStatsMock).toHaveBeenCalled();

    // 占位页文案不许出现——这是「没被改回 Placeholder」的钉子
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 管理台仍是家长主题（商务白蓝，无日夜切换）
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });

  it('侧边导航「预警数据」指向 /admin/alerts（路径是深链/书签的对外契约）', async () => {
    setAdminSession();

    renderAt('/admin/alerts');

    expect(await screen.findByRole('link', { name: '预警数据' })).toHaveAttribute(
      'href',
      '/admin/alerts',
    );
  });

  it('无 token 访问 /admin/alerts → 回登录页，不发统计请求', async () => {
    localStorage.clear();

    renderAt('/admin/alerts');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '预警数据' })).not.toBeInTheDocument();
    expect(getExpiredAlertStatsMock).not.toHaveBeenCalled();
  });
});

/**
 * 埋点 Phase 2（T14 评审裁定③）：`/admin/analytics` 八个分析子页已挂进路由表。
 * 页面自身有渲染测试，但「路由确实指到这个页面 + AdminNav 有入口」只有这里能证明。
 */
describe('路由表：管理员端「数据分析」', () => {
  it('/admin/analytics 渲染 AnalyticsOverviewPage（非占位），AdminNav「数据分析」入口存在', async () => {
    setAdminSession();

    renderAt('/admin/analytics');

    // 真页面内容：标题 + 指标卡来自页面自己的 getAdminOverview（占位页渲染不出）
    expect(await screen.findByRole('heading', { name: '数据总览' })).toBeInTheDocument();
    expect(await screen.findByTestId('card-今日活跃')).toBeInTheDocument();
    // 侧边导航入口（对外契约）
    expect(screen.getByRole('link', { name: '数据分析' })).toHaveAttribute('href', '/admin/analytics');
    // 分析子页 Tab（AnalyticsPageShell）
    expect(screen.getByRole('link', { name: '漏斗' })).toBeInTheDocument();
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 管理台仍是家长主题（商务白蓝，无日夜切换）
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });
});

/**
 * 补偿套题作答页（2026-09-21 批）：`/student/training/remediation/run` 是新页，从零加进路由表。
 *
 * 页面自己有组件测试，但那个测试挂的是**页面本身**、绕过了路由表——
 * 「路由确实指到这个页面」只有这里能证明（同 /parent/rewards、/parent/alerts）。
 * 同时这是 Task 11 提示条 CTA 的落点：路由缺失时点「开始练习」会落到无匹配路由。
 */
describe('路由表：补偿套题作答页', () => {
  it('/student/training/remediation/run 渲染 RemediationRunPage（题目来自接口），而非无匹配路由', async () => {
    setStudentSession();
    getRemediationQuestionsMock.mockResolvedValue({
      questions: [{ questionId: 11, text: '补偿套题题干钉子', type: 'fill_blank', options: null }],
      itemCount: 1,
      correctCount: 0,
    });

    renderAt('/student/training/remediation/run');

    // 真页面内容：题面来自 getRemediationQuestions（无匹配路由 / 占位页都不可能渲染出它）
    expect(await screen.findByText('补偿套题题干钉子')).toBeInTheDocument();
    expect(getRemediationQuestionsMock).toHaveBeenCalled();
    // 学习沉浸层（UX §1.5 第 58 行那一类）
    expect(document.querySelector('.student-theme-container')).not.toBeNull();
  });

  it('无 token 访问 /student/training/remediation/run → 回登录页，不拉题', async () => {
    localStorage.clear();

    renderAt('/student/training/remediation/run');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(getRemediationQuestionsMock).not.toHaveBeenCalled();
  });
});

/**
 * 错题升级变式作答页（2026-10-11 批）：`/student/training/variations/run` 新页进路由表。
 * 同补偿套题的钉法：页面组件测试绕过路由表，「路由确实指到这个页」只有这里能证明。
 */
describe('路由表：错题升级变式作答页', () => {
  it('/student/training/variations/run 渲染 VariationRunPage（题面来自接口），而非无匹配路由', async () => {
    setStudentSession();
    getTrainingVariationsMock.mockResolvedValue({
      variations: [
        { variationId: 501, questionId: 88, errorBookId: 33, text: '变式题干钉子', type: 'fill_blank', options: null, difficulty: 1 },
      ],
    });

    renderAt('/student/training/variations/run');

    // 真页面内容：题面来自 getTrainingVariations（无匹配路由 / 占位页都不可能渲染出它）
    expect(await screen.findByText('变式题干钉子')).toBeInTheDocument();
    expect(getTrainingVariationsMock).toHaveBeenCalled();
    // 学习沉浸层（UX §1.5 第 58 行那一类）
    expect(document.querySelector('.student-theme-container')).not.toBeNull();
  });

  it('无 token 访问 /student/training/variations/run → 回登录页，不拉题', async () => {
    localStorage.clear();

    renderAt('/student/training/variations/run');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(getTrainingVariationsMock).not.toHaveBeenCalled();
  });
});

describe('路由表：RequireRole 守卫未被放宽', () => {
  it('无 token 访问 /student/profile → 回登录页，不发积分请求', async () => {
    localStorage.clear();

    renderAt('/student/profile');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '个人中心' })).not.toBeInTheDocument();
    expect(getMyPointsMock).not.toHaveBeenCalled();
  });

  it('角色不符（parent 拿学生路径）→ 回登录页', async () => {
    localStorage.setItem('token', validToken());
    localStorage.setItem('userRole', 'parent');

    renderAt('/student/profile');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '个人中心' })).not.toBeInTheDocument();
    expect(getMyPointsMock).not.toHaveBeenCalled();
  });

  /**
   * 终审 Finding 2 回归钉子：「记住我」默认不勾时，登录态四键只写 sessionStorage。
   * 若闸门仍直连 localStorage 读 token（终审 Finding 1 的事故形态），这里的合法登录态
   * 会被误判为无效、踢回登录页。sessionStorage 四键必须能过 RequireRole。
   */
  it('仅 sessionStorage 登录态可通过路由闸门（默认不勾「记住我」的登录态）', async () => {
    localStorage.clear();
    sessionStorage.setItem('token', validToken());
    sessionStorage.setItem('userId', '9');
    sessionStorage.setItem('username', 'xiaoming');
    sessionStorage.setItem('userRole', 'student');
    getMyPointsMock.mockResolvedValue(POINTS);
    getMyLedgerMock.mockResolvedValue(LEDGER);

    renderAt('/student/profile');

    // 子页渲染而非跳回登录页
    expect(await screen.findByRole('heading', { name: '个人中心' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '智学系统' })).not.toBeInTheDocument();
    expect(getMyPointsMock).toHaveBeenCalled();
  });
});

/**
 * 薄弱点图谱页（2026-09-23 批）：`/student/training/weak-points` 是新页，从零加进路由表。
 *
 * 页面自己有组件测试，但那个测试挂的是**页面本身**、绕过了路由表；
 * TrainingHomePage 的卡片测试又给这条路径挂了**桩** —— 两处都证明不了「路由确实指到这个页面」。
 * 路径写错一个字符，卡片仍会 navigate、落到无匹配路由，而所有测试依旧全绿。只有这里能证明。
 */
describe('路由表：薄弱点图谱页', () => {
  it('/student/training/weak-points 渲染 WeakPointGraphPage（数据来自接口），而非无匹配路由', async () => {
    setStudentSession();
    getKnowledgeGraphMasteryMock.mockResolvedValue({
      subjectId: 1,
      nodes: [
        { id: 1, name: '数与式', parentId: null, masteryScore: null, level: null, correctCount: null, errorCount: null, lastSeenAt: null, sampleSize: 0, confidence: 'none', availableQuestionCount: 0 },
      ],
      coverage: { coveredQuestions: 0, totalQuestions: 0, uncoveredUnclearedErrors: 0 },
    });
    getWeakPointsMock.mockResolvedValue({
      subjectId: 1,
      candidates: [],
      recommendation: null,
      reason: 'no_qualified_candidate',
    });

    renderAt('/student/training/weak-points');

    // 真页面内容：一级知识点来自 getKnowledgeGraphMastery（无匹配路由 / 占位页都渲染不出它）
    expect(await screen.findByText('数与式')).toBeInTheDocument();
    expect(getKnowledgeGraphMasteryMock).toHaveBeenCalled();
  });

  it('无 token 访问 /student/training/weak-points → 回登录页，不拉数据', async () => {
    localStorage.clear();

    renderAt('/student/training/weak-points');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(getKnowledgeGraphMasteryMock).not.toHaveBeenCalled();
  });
});

/**
 * 订阅锁定页（批③ Task 2）：`/student/locked` 是新页，从零加进路由表。
 *
 * 页面自己有组件测试，但那个测试挂的是页面本身、绕过了路由表——
 * 「路由确实指到这个页面」只有这里能证明。该页**不进任何 Layout**（与训练轨同口径：
 * 全屏、写死 data-theme="student-day"），登录态校验沿用 RequireRole('student')。
 */
describe('路由表：订阅锁定页', () => {
  it('/student/locked 渲染 StudentLockedPage（订阅状态来自接口），而非无匹配路由', async () => {
    setStudentSession();
    getSubscriptionStatusMock.mockResolvedValue({
      status: 'expired',
      planCode: null,
      trialEndsAt: null,
      currentPeriodEnd: null,
      daysRemaining: 0,
      source: 'trial',
    });

    renderAt('/student/locked');

    // 真页面内容：文案来自 getSubscriptionStatus 的 expired 分支（无匹配路由渲染不出它）
    expect(await screen.findByText('订阅已过期')).toBeInTheDocument();
    expect(getSubscriptionStatusMock).toHaveBeenCalled();
    // 独立全屏页：写死日间主题，无侧栏
    expect(document.querySelector('[data-theme="student-day"]')).not.toBeNull();
    expect(document.querySelector('aside')).toBeNull();
  });

  it('无 token 访问 /student/locked → 回登录页，不拉订阅状态', async () => {
    localStorage.clear();

    renderAt('/student/locked');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(getSubscriptionStatusMock).not.toHaveBeenCalled();
  });
});

/**
 * 忘记密码页（2026-10-09 批）：`/forgot-password` 是新页，从零加进路由表。
 * 公开页（无 RequireRole、不进 Layout），主题写死家长蓝白（同注册页）。
 */
describe('路由表：忘记密码页', () => {
  it('/forgot-password 渲染 ForgotPasswordPage，公开可达且用家长主题', async () => {
    renderAt('/forgot-password');

    expect(await screen.findByRole('heading', { name: '忘记密码' })).toBeInTheDocument();
    // 学生口径说明（UX 文档：学生联系家长重置，不走本流程）
    expect(screen.getByText(/学生密码请联系家长在家长端重置/)).toBeInTheDocument();
    expect(document.querySelector('[data-theme="parent"]')).not.toBeNull();
  });
});

/**
 * 教研精选题单（2026-11-28）：`/research/featured-sets` 进 ResearchLayout + researcher 守卫。
 * 页面组件测试挂的是页面本身、绕过了路由表；这里钉住「路径确实指向真页面」，
 * 同时钉住侧栏「精选题单」入口和 pending 角标（>99 封顶、失败静默、focus 刷新）。
 */
describe('路由表：教研空间「精选题单」', () => {
  it('/research/featured-sets 渲染 ResearchFeaturedSetsPage，而非无匹配路由', async () => {
    setResearcherSession();

    renderAt('/research/featured-sets');

    expect(await screen.findByRole('heading', { name: '精选题单' })).toBeInTheDocument();
    for (const label of ['待审核', '已发布', '已拒绝']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
    expect(listResearchFeaturedSetsMock).toHaveBeenCalledWith('pending', 1);
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    // 侧栏入口是深链/书签的对外契约
    expect(screen.getByRole('link', { name: /精选题单/ })).toHaveAttribute(
      'href',
      '/research/featured-sets',
    );
  });

  it('侧栏 pending 角标：来自 pending-count、>99 显示 99+、0 不渲染、失败静默', async () => {
    setResearcherSession();
    getResearchFeaturedPendingCountMock.mockResolvedValue({ count: 3 });

    renderAt('/research/featured-sets');
    expect(await screen.findByTestId('featured-pending-badge')).toHaveTextContent('3');
    expect(getResearchFeaturedPendingCountMock).toHaveBeenCalledTimes(1);

    // focus 刷新；失败静默，旧值保留
    getResearchFeaturedPendingCountMock.mockRejectedValueOnce(new Error('计数接口故障'));
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(getResearchFeaturedPendingCountMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('featured-pending-badge')).toHaveTextContent('3');

    getResearchFeaturedPendingCountMock.mockResolvedValueOnce({ count: 120 });
    window.dispatchEvent(new Event('focus'));
    await waitFor(() =>
      expect(screen.getByTestId('featured-pending-badge')).toHaveTextContent('99+'),
    );

    getResearchFeaturedPendingCountMock.mockResolvedValueOnce({ count: 0 });
    window.dispatchEvent(new Event('focus'));
    await waitFor(() =>
      expect(screen.queryByTestId('featured-pending-badge')).not.toBeInTheDocument(),
    );
  });

  it('无 token 访问 /research/featured-sets → 回登录页，不拉列表', async () => {
    localStorage.clear();

    renderAt('/research/featured-sets');

    expect(await screen.findByRole('heading', { name: '智学系统' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '精选题单' })).not.toBeInTheDocument();
    expect(listResearchFeaturedSetsMock).not.toHaveBeenCalled();
  });
});

describe('路由表：数学页', () => {
  it('/student/math-textbooks 渲染 MathTextbooksPage（开始学习 + 九上/九下课本）', async () => {
    setStudentSession();

    renderAt('/student/math-textbooks');

    expect(await screen.findByRole('heading', { name: '数学' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始学习' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开九年级上册' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开九年级下册' })).toBeInTheDocument();
    // 非学习阶段学生页：写死日间主题
    expect(document.querySelector('[data-theme="student-day"]')).not.toBeNull();
  });
});

describe('路由表：物理页', () => {
  it('/student/physics-textbooks 渲染 PhysicsTextbooksPage（八上/八下/九年级课本，无开始学习）', async () => {
    setStudentSession();

    renderAt('/student/physics-textbooks');

    expect(await screen.findByRole('heading', { name: '物理' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '开始学习' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开八年级上册' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开八年级下册' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开九年级全一册' })).toBeInTheDocument();
    // 非学习阶段学生页：写死日间主题
    expect(document.querySelector('[data-theme="student-day"]')).not.toBeNull();
  });
});
