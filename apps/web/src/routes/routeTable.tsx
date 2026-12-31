import { Navigate, type RouteObject } from 'react-router-dom';
import LoginPage from '@/pages/auth/LoginPage';
import RegisterPage from '@/pages/auth/RegisterPage';
import ForgotPasswordPage from '@/pages/auth/ForgotPasswordPage';
import SubjectSelectPage from '@/pages/auth/SubjectSelectPage';
import ChineseTextbooksPage from '@/pages/student/ChineseTextbooksPage';
import MathTextbooksPage from '@/pages/student/MathTextbooksPage';
import PhysicsTextbooksPage from '@/pages/student/PhysicsTextbooksPage';
import EntrySelectPage from '@/pages/auth/EntrySelectPage';
import StarMapPage from '@/pages/student/StarMapPage';
import CourseDetailPage from '@/pages/student/CourseDetailPage';
import AuxiliaryHomePage from '@/pages/student/AuxiliaryHomePage';
import SolvePage from '@/pages/student/SolvePage';
import ConversationManagePage from '@/pages/student/ConversationManagePage';
import TrainingSubjectPage from '@/pages/student/TrainingSubjectPage';
import ProfilePage from '@/pages/student/ProfilePage';
import RewardsPage from '@/pages/student/RewardsPage';
import PracticeHistoryPage from '@/pages/student/PracticeHistoryPage';
import PracticeHistoryDetailPage from '@/pages/student/PracticeHistoryDetailPage';
import FeaturedSetsPage from '@/pages/student/FeaturedSetsPage';
import TrainingHomePage from '@/pages/student/training/TrainingHomePage';
import ErrorPracticePage from '@/pages/student/training/ErrorPracticePage';
import ErrorPracticeRunPage from '@/pages/student/training/ErrorPracticeRunPage';
import TargetedConfigPage from '@/pages/student/training/TargetedConfigPage';
import TargetedRunPage from '@/pages/student/training/TargetedRunPage';
import WeakPointGraphPage from '@/pages/student/training/WeakPointGraphPage';
import StudentLockedPage from '@/pages/student/StudentLockedPage';
import HandwritingDemoPage from '@/pages/dev/HandwritingDemoPage';
import AnswerLayoutPreviewPage from '@/pages/dev/AnswerLayoutPreviewPage';
import HiddenQuestionsPage from '@/pages/student/training/HiddenQuestionsPage';
import RemediationRunPage from '@/pages/student/training/RemediationRunPage';
import VariationRunPage from '@/pages/student/training/VariationRunPage';
import ChineseSpecialPage from '@/pages/student/training/chinese/ChineseSpecialPage';
import DictationConfigPage from '@/pages/student/training/chinese/DictationConfigPage';
import DictationRunPage from '@/pages/student/training/chinese/DictationRunPage';
import InterpretationConfigPage from '@/pages/student/training/chinese/InterpretationConfigPage';
import InterpretationRunPage from '@/pages/student/training/chinese/InterpretationRunPage';
import MeaningConfigPage from '@/pages/student/training/chinese/MeaningConfigPage';
import MeaningRunPage from '@/pages/student/training/chinese/MeaningRunPage';
import VocabularyConfigPage from '@/pages/student/training/english/VocabularyConfigPage';
import VocabularyRunPage from '@/pages/student/training/english/VocabularyRunPage';
import ExamListPage from '@/pages/student/training/ExamListPage';
import ExamSetupPage from '@/pages/student/training/ExamSetupPage';
import ExamRunPage from '@/pages/student/training/ExamRunPage';
import ExamResultPage from '@/pages/student/training/ExamResultPage';
import PaperPracticeRunPage from '@/pages/student/training/PaperPracticeRunPage';
import StudentStayLayout from '@/components/layout/StudentStayLayout';
import ParentLayout from '@/components/layout/ParentLayout';
import AdminLayout from '@/components/layout/AdminLayout';
import ResearchLayout from '@/components/layout/ResearchLayout';
import MobileParentLayout from '@/components/layout/MobileParentLayout';
import ParentViewportGate from './ParentViewportGate';
import ParentStudentsPage from '@/pages/parent/ParentStudentsPage';
import ParentMessagesPage from '@/pages/parent/ParentMessagesPage';
import StudentSubjectConfigPage from '@/pages/parent/StudentSubjectConfigPage';
import ParentPointsPage from '@/pages/parent/ParentPointsPage';
import ParentDashboardPage from '@/pages/parent/ParentDashboardPage';
import ParentReportPage from '@/pages/parent/ParentReportPage';
import ParentErrorsPage from '@/pages/parent/ParentErrorsPage';
import ParentChatLogsPage from '@/pages/parent/ParentChatLogsPage';
import ParentGoalsPage from '@/pages/parent/ParentGoalsPage';
import ParentAlertsPage from '@/pages/parent/ParentAlertsPage';
import ParentControlsPage from '@/pages/parent/ParentControlsPage';
import ParentAccountPage from '@/pages/parent/ParentAccountPage';
import ParentSubscriptionPage from '@/pages/parent/ParentSubscriptionPage';
import MobileDashboardPage from '@/pages/parent-mobile/MobileDashboardPage';
import MobileAlertsPage from '@/pages/parent-mobile/MobileAlertsPage';
import MobileErrorsPage from '@/pages/parent-mobile/MobileErrorsPage';
import MobileControlsPage from '@/pages/parent-mobile/MobileControlsPage';
import MobileMorePage from '@/pages/parent-mobile/MobileMorePage';
import MobileMessagesPage from '@/pages/parent-mobile/MobileMessagesPage';
import MobileStudentsPage from '@/pages/parent-mobile/MobileStudentsPage';
import MobileSubjectConfigPage from '@/pages/parent-mobile/MobileSubjectConfigPage';
import MobileGoalsPage from '@/pages/parent-mobile/MobileGoalsPage';
import MobileAccountPage from '@/pages/parent-mobile/MobileAccountPage';
import MobilePointsPage from '@/pages/parent-mobile/MobilePointsPage';
import MobileReportPage from '@/pages/parent-mobile/MobileReportPage';
import MobileChatLogsPage from '@/pages/parent-mobile/MobileChatLogsPage';
import AdminDashboardPage from '@/pages/admin/AdminDashboardPage';
import AdminModelsPage from '@/pages/admin/AdminModelsPage';
import AdminAccountsPage from '@/pages/admin/AdminAccountsPage';
import AdminMessagesPage from '@/pages/admin/AdminMessagesPage';
import AdminChatPage from '@/pages/admin/AdminChatPage';
import AdminAlertsPage from '@/pages/admin/AdminAlertsPage';
import AdminBillingPage from '@/pages/admin/AdminBillingPage';
import AdminSecurityPage from '@/pages/admin/AdminSecurityPage';
import ResearchPapersPage from '@/pages/research/ResearchPapersPage';
import ResearchPaperDetailPage from '@/pages/research/ResearchPaperDetailPage';
import ResearchFeaturedSetsPage from '@/pages/research/ResearchFeaturedSetsPage';
import ResearchAuditPage from '@/pages/research/ResearchAuditPage';
import AnalyticsOverviewPage from '@/pages/admin/analytics/AnalyticsOverviewPage';
import AnalyticsFunnelPage from '@/pages/admin/analytics/AnalyticsFunnelPage';
import AnalyticsRetentionPage from '@/pages/admin/analytics/AnalyticsRetentionPage';
import AnalyticsModulesPage from '@/pages/admin/analytics/AnalyticsModulesPage';
import AnalyticsDevicesPage from '@/pages/admin/analytics/AnalyticsDevicesPage';
import AnalyticsQualityPage from '@/pages/admin/analytics/AnalyticsQualityPage';
import AnalyticsLlmTokensPage from '@/pages/admin/analytics/AnalyticsLlmTokensPage';
import AnalyticsEventsPage from '@/pages/admin/analytics/AnalyticsEventsPage';
import RequireRole from './RequireRole';
import RoleRedirect from './RoleRedirect';
import StudentIndexRedirect from './StudentIndexRedirect';

/**
 * 真实路由表（纯配置，**不定义组件**：本文件只导出 `routes`，路由级测试用
 * `createMemoryRouter(routes)` 直接挂载它，钉住「某个路径确实指向某个页面」。
 * 浏览器 router 单例在 `index.tsx`；`RoleRedirect` 单独成文件。
 */
export const routes: RouteObject[] = [
  {
    path: '/',
    element: <RoleRedirect />,
  },
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    path: '/register',
    element: <RegisterPage />,
  },
  {
    path: '/forgot-password',
    element: <ForgotPasswordPage />,
  },
  // 管理员中枢布局路由（子页面在后续 task 逐个替换为真页面）
  {
    path: '/admin',
    element: (
      <RequireRole role="admin">
        <AdminLayout />
      </RequireRole>
    ),
    children: [
      { path: '', element: <AdminDashboardPage /> },
      { path: 'models', element: <AdminModelsPage /> },
      { path: 'accounts', element: <AdminAccountsPage /> },
      { path: 'messages', element: <AdminMessagesPage /> },
      { path: 'chat', element: <AdminChatPage /> },
      { path: 'alerts', element: <AdminAlertsPage /> },
      { path: 'billing', element: <AdminBillingPage /> },
      { path: 'security', element: <AdminSecurityPage /> },
      // 埋点 Phase 2 运营面（Task 14 先通路由，页面 Task 15/16 填实）
      { path: 'analytics', element: <AnalyticsOverviewPage /> },
      { path: 'analytics/funnel', element: <AnalyticsFunnelPage /> },
      { path: 'analytics/retention', element: <AnalyticsRetentionPage /> },
      { path: 'analytics/modules', element: <AnalyticsModulesPage /> },
      { path: 'analytics/devices', element: <AnalyticsDevicesPage /> },
      { path: 'analytics/quality', element: <AnalyticsQualityPage /> },
      { path: 'analytics/llm-tokens', element: <AnalyticsLlmTokensPage /> },
      { path: 'analytics/events', element: <AnalyticsEventsPage /> },
    ],
  },
  // 教研空间（2026-11-19）：内容纠错工作台，独立布局 + researcher 守卫。
  {
    path: '/research',
    element: (
      <RequireRole role="researcher">
        <ResearchLayout />
      </RequireRole>
    ),
    children: [
      { path: '', element: <Navigate to="papers" replace /> },
      { path: 'papers', element: <ResearchPapersPage /> },
      { path: 'papers/:id', element: <ResearchPaperDetailPage /> },
      // 精选题单审核工作台（2026-11-28）：侧栏「精选题单」入口指向本页
      { path: 'featured-sets', element: <ResearchFeaturedSetsPage /> },
      { path: 'audit', element: <ResearchAuditPage /> },
    ],
  },
  // 入口选择页（独立全屏，登录后落地，主轨/辅轨分流）
  {
    path: '/student/entry',
    element: (
      <RequireRole role="student">
        <EntrySelectPage />
      </RequireRole>
    ),
  },
  // 学科选择（独立全屏页，不在布局内）
  {
    path: '/student/subjects',
    element: (
      <RequireRole role="student">
        <SubjectSelectPage />
      </RequireRole>
    ),
  },
  // 语文课本列表：点「语文」进入，6 本统编版课本点开即读 PDF
  {
    path: '/student/chinese-textbooks',
    element: (
      <RequireRole role="student">
        <ChineseTextbooksPage />
      </RequireRole>
    ),
  },
  // 数学页：点「数学」进入，「开始学习」进星图，下方是轻量数学课本列表
  {
    path: '/student/math-textbooks',
    element: (
      <RequireRole role="student">
        <MathTextbooksPage />
      </RequireRole>
    ),
  },
  // 物理页：点「物理」进入，「开始学习」进星图，下方是轻量物理课本列表
  {
    path: '/student/physics-textbooks',
    element: (
      <RequireRole role="student">
        <PhysicsTextbooksPage />
      </RequireRole>
    ),
  },
  // 星图导航（独立全屏页，不在布局内）
  {
    path: '/student/star-map',
    element: (
      <RequireRole role="student">
        <StarMapPage />
      </RequireRole>
    ),
  },
  // 课程详情/卡片阅读 P2.2（全屏沉浸层，隐藏侧边栏）
  {
    path: '/student/course-detail',
    element: (
      <RequireRole role="student">
        <CourseDetailPage />
      </RequireRole>
    ),
  },
  // 辅线答疑轨（全屏沉浸层，独立于任何 Layout，物理隔离）
  {
    path: '/student/auxiliary',
    element: (
      <RequireRole role="student">
        <AuxiliaryHomePage />
      </RequireRole>
    ),
  },
  {
    path: '/student/auxiliary/conversations',
    element: (
      <RequireRole role="student">
        <ConversationManagePage />
      </RequireRole>
    ),
  },
  // 自由出题页（全屏沉浸层，独立于任何 Layout；一页一题、刷新即重置）
  {
    path: '/student/solve',
    element: (
      <RequireRole role="student">
        <SolvePage />
      </RequireRole>
    ),
  },
  // 训练轨（全屏沉浸层，独立于任何 Layout，物理隔离；三轨入口之一）
  {
    path: '/student/training',
    element: (
      <RequireRole role="student">
        <TrainingSubjectPage />
      </RequireRole>
    ),
  },
  // 训练三卡选择页（PRD §6.3 三类训练并列：专项/考试/错题；选完学科后的落地页）
  {
    path: '/student/training/home',
    element: (
      <RequireRole role="student">
        <TrainingHomePage />
      </RequireRole>
    ),
  },
  // 错题练习列表页（全屏沉浸层，独立于任何 Layout，与 /student/training 同层）
  {
    path: '/student/training/errors',
    element: (
      <RequireRole role="student">
        <ErrorPracticePage />
      </RequireRole>
    ),
  },
  // 错题练习答题页（全屏沉浸层；题单经 sessionStorage 交接，空题单自动踢回列表页）
  {
    path: '/student/training/errors/run',
    element: (
      <RequireRole role="student">
        <ErrorPracticeRunPage />
      </RequireRole>
    ),
  },
  // 专项练习配置页（全屏沉浸层，独立于任何 Layout，与 errors 同层）
  {
    path: '/student/training/targeted',
    element: (
      <RequireRole role="student">
        <TargetedConfigPage />
      </RequireRole>
    ),
  },
  // 专项练习答题页（全屏沉浸层；题单经 sessionStorage 交接，空题单自动踢回配置页）
  {
    path: '/student/training/targeted/run',
    element: (
      <RequireRole role="student">
        <TargetedRunPage />
      </RequireRole>
    ),
  },
  // 专项练习「不再展示」清单页（全屏沉浸层，与 targeted 同层）
  {
    path: '/student/training/targeted/hidden',
    element: (
      <RequireRole role="student">
        <HiddenQuestionsPage />
      </RequireRole>
    ),
  },
  // 错题补偿套题（相似题专项练习，2026-09-21）：全屏沉浸层，题单由服务端持有（非 sessionStorage）
  {
    path: '/student/training/remediation/run',
    element: (
      <RequireRole role="student">
        <RemediationRunPage />
      </RequireRole>
    ),
  },
  // 错题升级变式练习（PRD §7.10，2026-10-11）：全屏沉浸层，题单由服务端持有；
  // 可选 ?errorBookId= 只练某条错题的变式（错题本条目入口），缺省练全部 pending
  {
    path: '/student/training/variations/run',
    element: (
      <RequireRole role="student">
        <VariationRunPage />
      </RequireRole>
    ),
  },
  // 薄弱点图谱（2026-09-23）：全屏沉浸层，训练轨第 4 张卡；两个只读端点
  {
    path: '/student/training/weak-points',
    element: (
      <RequireRole role="student">
        <WeakPointGraphPage />
      </RequireRole>
    ),
  },
  // 订阅锁定页（批③ Task 2）：全屏独立页，不进任何 Layout（与训练轨同口径）。
  // 登录态校验沿用 RequireRole('student')（未登录/会话失效由它挡回登录页）。
  {
    path: '/student/locked',
    element: (
      <RequireRole role="student">
        <StudentLockedPage />
      </RequireRole>
    ),
  },
  // 手写识别率调研 demo（2026-10-08，dev-only：不进导航；后端 JWT 把守，页面本身不做角色闸）
  {
    path: '/dev/handwriting-demo',
    element: <HandwritingDemoPage />,
  },
  // 答题页左右布局预览（dev-only：不进导航；仅用于确认界面，不改动真实答题组件）
  {
    path: '/dev/answer-layout-preview',
    element: <AnswerLayoutPreviewPage />,
  },
  // 语文专项页（全屏沉浸层，独立于任何 Layout；仅「古诗文默写」开放）
  {
    path: '/student/training/chinese/special',
    element: (
      <RequireRole role="student">
        <ChineseSpecialPage />
      </RequireRole>
    ),
  },
  // 语文默写配置页（全屏沉浸层；题单经 sessionStorage 交接）
  {
    path: '/student/training/chinese/dictation',
    element: (
      <RequireRole role="student">
        <DictationConfigPage />
      </RequireRole>
    ),
  },
  // 语文默写答题页（全屏沉浸层；空题单自动踢回配置页）
  {
    path: '/student/training/chinese/dictation/run',
    element: (
      <RequireRole role="student">
        <DictationRunPage />
      </RequireRole>
    ),
  },
  // 语文解释配置页（全屏沉浸层；题单经 sessionStorage 交接）
  {
    path: '/student/training/chinese/interpretation',
    element: (
      <RequireRole role="student">
        <InterpretationConfigPage />
      </RequireRole>
    ),
  },
  // 语文解释答题页（全屏沉浸层；逐句判题，空题单自动踢回配置页）
  {
    path: '/student/training/chinese/interpretation/run',
    element: (
      <RequireRole role="student">
        <InterpretationRunPage />
      </RequireRole>
    ),
  },
  // 语文含义配置页（全屏沉浸层；题单经 sessionStorage 交接）
  {
    path: '/student/training/chinese/meaning',
    element: (
      <RequireRole role="student">
        <MeaningConfigPage />
      </RequireRole>
    ),
  },
  // 语文含义答题页（全屏沉浸层；一次一句，结果倒序堆叠，空题单自动踢回配置页）
  {
    path: '/student/training/chinese/meaning/run',
    element: (
      <RequireRole role="student">
        <MeaningRunPage />
      </RequireRole>
    ),
  },
  // 英语背单词配置页（全屏沉浸层；题单经 sessionStorage 交接）
  {
    path: '/student/training/english/vocabulary',
    element: (
      <RequireRole role="student">
        <VocabularyConfigPage />
      </RequireRole>
    ),
  },
  // 英语背单词答题页（全屏沉浸层；提交即翻下一个词、判定异步回填，空题单自动踢回配置页）
  {
    path: '/student/training/english/vocabulary/run',
    element: (
      <RequireRole role="student">
        <VocabularyRunPage />
      </RequireRole>
    ),
  },
  // 考试试卷列表页（全屏沉浸层，独立于任何 Layout，与 errors/targeted 同层）
  {
    path: '/student/training/exam',
    element: (      <RequireRole role="student">
        <ExamListPage />
      </RequireRole>
    ),
  },
  // 考试试卷准备页（全屏沉浸层；全卷/分段/选题三模式，选题经 sessionStorage 交接）
  {
    path: '/student/training/exam/setup/:paperId',
    element: (
      <RequireRole role="student">
        <ExamSetupPage />
      </RequireRole>
    ),
  },
  // 考试答题页（全屏沉浸层；新开卷经 sessionStorage 交接，刷新走服务端续考恢复，已交卷自动跳结果页）
  {
    path: '/student/training/exam/run/:sessionId',
    element: (
      <RequireRole role="student">
        <ExamRunPage />
      </RequireRole>
    ),
  },
  // 考试结果页（全屏沉浸层；mount 校验已交卷，未交卷踢回答题页）
  {
    path: '/student/training/exam/result/:sessionId',
    element: (
      <RequireRole role="student">
        <ExamResultPage />
      </RequireRole>
    ),
  },
  {
    path: '/student/training/paper-practice/run/:sessionId',
    element: (
      <RequireRole role="student">
        <PaperPracticeRunPage />
      </RequireRole>
    ),
  },
  { path: '/student/auxiliary/chat', element: <Navigate to="/student/auxiliary" replace /> },
  {
    path: '/parent',
    element: (
      <RequireRole role="parent">
        <ParentViewportGate>
          <ParentLayout />
        </ParentViewportGate>
      </RequireRole>
    ),
    children: [
      { path: '', element: <Navigate to="/parent/students" replace /> },
      { path: 'messages', element: <ParentMessagesPage /> },
      { path: 'students', element: <ParentStudentsPage /> },
      { path: 'students/:id/config', element: <StudentSubjectConfigPage /> },
      { path: 'dashboard', element: <ParentDashboardPage /> },
      { path: 'report', element: <ParentReportPage /> },
      { path: 'errors', element: <ParentErrorsPage /> },
      { path: 'chat-logs', element: <ParentChatLogsPage /> },
      { path: 'goals', element: <ParentGoalsPage /> },
      { path: 'controls', element: <ParentControlsPage /> },
      { path: 'rewards', element: <ParentPointsPage /> },
      { path: 'alerts', element: <ParentAlertsPage /> },
      { path: 'subscription', element: <ParentSubscriptionPage /> },
      { path: 'account', element: <ParentAccountPage /> },
    ],
  },
  // 家长移动端路由组（家长移动 PWA 计划 Task 2）：PWA manifest 的 start_url 指向这里。
  // dashboard/alerts/errors/controls 四页为临时占位，Task 5–8 逐个替换为真实现；
  // more / more/:name 由 MobileMorePage 承接（名单外功能引导回电脑端）。
  {
    path: '/m/parent',
    element: (
      <RequireRole role="parent">
        <MobileParentLayout />
      </RequireRole>
    ),
    children: [
      { path: '', element: <Navigate to="/m/parent/dashboard" replace /> },
      { path: 'dashboard', element: <MobileDashboardPage /> },
      { path: 'alerts', element: <MobileAlertsPage /> },
      { path: 'errors', element: <MobileErrorsPage /> },
      { path: 'controls', element: <MobileControlsPage /> },
      { path: 'more', element: <MobileMorePage /> },
      { path: 'more/:name', element: <MobileMorePage /> },
      { path: 'messages', element: <MobileMessagesPage /> },
      { path: 'students', element: <MobileStudentsPage /> },
      { path: 'students/:id/config', element: <MobileSubjectConfigPage /> },
      { path: 'goals', element: <MobileGoalsPage /> },
      { path: 'account', element: <MobileAccountPage /> },
      { path: 'points', element: <MobilePointsPage /> },
      { path: 'report', element: <MobileReportPage /> },
      { path: 'chat-logs', element: <MobileChatLogsPage /> },
    ],
  },
  // 学生端主轨落地：`StudentLayout` 外壳与 P2.4–P2.9 / P4.x 占位页已于 2026-09-20 删除
  // （P4.x 错题本页面已废弃，错题能力由训练轨 `/student/training/errors` 承担）。
  // 保留这两条顶层重定向，否则老地址 `/student`、`/student/mainline` 会落到路由默认错误页
  // （本仓无 404 兜底路由）。`RequireRole` 挡本地无 token / 过期，`StudentIndexRedirect` 再打一次
  // 受保护接口确认**服务端**会话仍有效，然后落到学科选择页（2026-11-28）—— 星图的数据按学科取，
  // 旧地址没有 `subjectId`，直接落星图只会得到「缺少学生或学科信息」（详见该组件注释）。
  {
    path: '/student',
    element: (
      <RequireRole role="student">
        <StudentIndexRedirect />
      </RequireRole>
    ),
  },
  {
    path: '/student/mainline',
    element: (
      <RequireRole role="student">
        <StudentIndexRedirect />
      </RequireRole>
    ),
  },
  // 浅停留页外壳（第 59 行「禁用夜间切换」）：个人中心/奖励册/精选题单写死日间、无侧栏、无日夜切换。
  // 独立成顶层路由（第 58 行「启用日夜切换」那一类学习沉浸页不再挂 `/student` 外壳）。
  {
    path: '/student/profile',
    element: (
      <RequireRole role="student">
        <StudentStayLayout />
      </RequireRole>
    ),
    children: [{ index: true, element: <ProfilePage /> }],
  },
  {
    path: '/student/rewards',
    element: (
      <RequireRole role="student">
        <StudentStayLayout />
      </RequireRole>
    ),
    children: [{ index: true, element: <RewardsPage /> }],
  },
  {
    path: '/student/featured-sets',
    element: (
      <RequireRole role="student">
        <StudentStayLayout />
      </RequireRole>
    ),
    children: [{ index: true, element: <FeaturedSetsPage /> }],
  },
  // 练习记录（2026-11-01）：同属浅停留页外壳；列表 + 详情共用布局。
  {
    path: '/student/practice-history',
    element: (
      <RequireRole role="student">
        <StudentStayLayout />
      </RequireRole>
    ),
    children: [
      { index: true, element: <PracticeHistoryPage /> },
      { path: ':source/:sessionId', element: <PracticeHistoryDetailPage /> },
    ],
  },
];
