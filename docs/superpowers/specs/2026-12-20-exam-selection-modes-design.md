# 真题考试三模式与试卷准备页设计

日期：2026-12-20
状态：已按复核意见修订，待用户复核
范围：数学（`subjectId=1`）、物理（`subjectId=4`）真题卷；其他学科保持现状

## 1. 背景与目标

数学、物理真题卷目前点击试卷卡片后只弹出一个简单的模式选择弹层：标题 + 两个上下堆叠的长按钮（「分段练习」「整卷模拟」），没有配置区、进度提示或模式说明，信息层级弱。

本次同时解决两件事：

1. 真题考试增加第三种模式「选题测试」：学生从整卷中勾选一道或多道具体题目，组成一份限时小卷作答，流程与整卷模拟一致（倒计时、刷新续考、超时自动收卷、交卷出成绩、错题入错题本、主观题自评）。
2. 把模式选择与配置从弹层升级为独立的「试卷准备页」，用模式卡 + 动态配置区的结构承载三种模式，并给选题测试提供「题号 + 题干预览 + 悬停/点按完整题干」的选题体验。

## 2. 用户确认的产品口径

| 决策点 | 结论 |
|---|---|
| 适用学科 | 仅数学、物理开放三模式；语文、英语、化学、道法保持现有整卷弹窗流程 |
| 模式一 | 全卷模拟：沿用现有整卷限时考试，时长档 60/75/90/120 分钟，推荐档徽标不变 |
| 模式二 | 分段练习：沿用现有规则，每次 1/2/3 题，随做随判，仅数学/物理 |
| 模式三 | 选题测试：从整卷中勾选一道或多道题，时长 5–180 分钟，预设 15/20/30 分钟，默认 15 分钟 |
| 模式三做题规则 | 与整卷模拟一致（限时、续考、超时收卷、交卷出成绩、主观题自评、错题入错题本） |
| 模式三积分 | 不发「完成一套卷」积分；整卷模拟与分段练习的积分规则不变 |
| 界面形态 | 独立试卷准备页 `/student/training/exam/setup/:paperId`，模式卡横向排列 + 下方动态配置区 |
| 题目定义 | 同一原卷 `question_no` 下的全部小问是一个整体，选题列表只出现一项，不拆成多个小问 |
| 选题列表呈现 | 每项显示「第 N 题」+ 题干 Markdown/LaTeX/HTML/SVG/图片渲染预览（限制预览高度，不显示题型）；悬停/键盘/触摸预览区弹出浮层显示完整题干（含题干图片、公式、材料、选项与全部小问）；鼠标点击整题任意位置（含预览区）切换选中 |
| 默认模式 | 分段练习 |

### 2.1 复核补充口径（2026-12-20）

| 议题 | 结论 |
|---|---|
| 家长端考试聚合 | 选题测试不是整卷考试：家长端考试场次、考试史、学科考试正确率/趋势全部只统计 `scope_key='full'`；选题测试的错题仍进错题本，交卷行为仍计入活跃天数 |
| 练习记录 | 选题测试仍进学生练习记录，标题为 `选题测试：<卷名> · <题号摘要>`，来源标识显示「选题测试」 |
| `exam_submitted` 埋点 | props 增加 `scope: 'full' | 'selected'` 与 `selectedQuestionCount`（仅选题），现有运营考试漏斗口径不变（仍按 module='exam' 统计，可在事件流按 scope 区分） |
| 会话响应 | 所有会话/交卷/结果响应带 `scope` 与 `questionNos`（仅选题），运行页、退出提示、结果页按 scope 展示 |
| 进行中会话 | 新增进行中会话查询接口；准备页模式卡与配置区显示整卷/选题的进行中摘要与「继续」入口 |
| 并行选题会话 | 同一学生同一试卷同时最多 3 场未过期进行中选题会话；超过时 409，先完成或等待其中一场 |
| 过期会话 | 访问路径懒收卷（同范围再次开始或进入会话时自动收卷）+ 服务端每 60s 兜底定时扫描 `deadline_at + 5 分钟` 之后仍 in_progress 的会话（2026-12-29 修订）；进行中列表不返回已过期会话 |
| `question_ids` 解析异常/与可考题交集为空 | 硬失败 500 + error 日志，不得降级为空集或全卷 |
| `scope_key` 长度 | 列宽 `VARCHAR(512)`；拼出的 key 超过 512 时 400 |
| 无参考答案题 | 试卷详情下发 `hasAnswer`；题号组内所有题均无参考答案时，选题列表显示「不计分」 |
| 学科来源 | 试卷详情返回 `subjectId`；准备页后续所有请求以该字段为准，不信任 query 中的 `subjectId` |
| 触摸主断点 | 鼠标点击整题（含预览区）切换选中；预览区悬停/键盘聚焦/触摸点按打开完整题干浮层（触摸点按预览区不切换选中，点其他区域选中）；浮层带显式关闭按钮 |

## 3. 非目标

- 不改变整卷模拟的时长档、倒计时、交卷、超时与积分语义。
- 不改变分段练习的 1/2/3 题档、会话、批次记录、进度与积分语义。
- 不放宽分段练习/选题测试到数学、物理以外学科。
- 不新增题库推荐、知识点选题或按错题筛选选题。
- 不新增独立的小卷积分任务。
- ​2026-12-29 修订：新增 `ExamsService` 定时 sweep（每 60s + 启动立即扫一轮）处理 `status='in_progress' AND deadline_at <= DATE_SUB(NOW(3), INTERVAL 5 MINUTE)` 的会话，调用同一 `finalizeSession`；访问路径懒收卷保留。
- 不改变运营端现有考试漏斗统计口径（仅补 props 供区分与后续分析）。

## 4. 前端：试卷准备页

### 4.1 路由与入口

新增学生端路由：

```text
/student/training/exam/setup/:paperId?subjectId=1|4
```

- `RequireRole student`，沿用训练轨沉浸页主题容器（与 `ExamListPage` 一致：`.student-theme-container`、`data-theme="student-day"`、`data-school="junior"`）。
- `ExamListPage`：
  - `supportsPaperPractice === true`（数学、物理）时，点击试卷卡片直接 `navigate('/student/training/exam/setup/:paperId?subjectId=...')`，不再拉详情弹窗。
  - 其他学科保持现有行为：拉详情 → 弹层选时长 → 开始考试。
  - 列表卡片的分段练习进度展示保持现状。

### 4.2 页面状态机与数据加载

```text
loading ──成功──> ready
   │                │
   └──失败──> error  ├── 切换模式（full / segment / selected）
                    ├── 修改配置（时长 / 题量 / 选题）
                    ├── 开始中（starting=true，禁用全部操作）
                    └── 开始失败（回 ready，在操作区显示错误）
```

- `loading`：并行拉取：
  - `GET /api/exams/papers/:paperId`（详情 + 题目 + `subjectId` + 每道题 `hasAnswer`）
  - `GET /api/training/paper-practice/status?subjectId=<详情返回的 subjectId>`：但详情未返回前不知道 subjectId，因此先拉详情，再并行拉分段状态与进行中会话（或先用 query 值预取、拿到详情后以详情 subjectId 为准校验/重取；实现采用「先详情，后并行两请求」更简单）。
  - `GET /api/exams/sessions/in-progress?paperId=:paperId`
- `ready` 后所有学科相关调用（同意、分段状态、创建会话、返回路径）一律使用 `detail.subjectId`；query 的 `subjectId` 只用于首屏提示，与详情不一致时忽略并以详情为准（不因 query 错误而拒绝）。
- 详情加载失败：显示错误文案 + 「重试」「返回」；试卷不存在时同理。
- 分段状态/进行中会话拉取失败：各自静默降级为空（不阻断页面），开始操作仍由服务端兜底校验。
- 准备页只允许数学/物理进入；如果详情返回的 `subjectId` 非数学/物理或 `supportsPaperPractice` 为 false，展示「该学科暂不支持此页面」并提供返回列表按钮。

### 4.3 页面布局

从上到下：

1. **顶栏**
   - 返回真题列表。
   - 试卷标题 + 元信息：年份、地区、考试类型、共 N 题、推荐时长。
2. **模式卡区**（三列，窄屏单列）
   - 每张卡是一个 `button`，含：线性 SVG 图标、模式名、一句简短说明、右侧状态/勾选标记。
   - 选中态：品牌描边 + 品牌浅底 + 勾选图标；`aria-pressed`（或 `role=radio` 语义）可访问。
   - 三张卡：
     - **全卷模拟**：说明「整卷限时，交卷出分」；存在进行中整卷会话时显示「进行中 · 剩余 N 分钟」。
     - **分段练习**：说明「每次 1–3 题，随做随判」；有分段练习进度时显示「已完成 X/Y」或「进行中」状态。
     - **选题测试**：说明「自选题目，限时小卷」；存在进行中选题会话时显示「进行中 N 场」或单场时显示「进行中 · 剩余 N 分钟」。
   - 默认选中「分段练习」。
3. **配置区**（选中模式对应的面板，带淡入过渡，尊重 `prefers-reduced-motion`）
4. **操作区/摘要区**
   - 桌面/平板（≥1024px）：配置区左右两栏，右侧为摘要卡；操作按钮在主区或摘要卡底部。
   - 窄屏：上下堆叠，操作按钮在内容流末尾（不遮挡内容）。

所有配色、圆角、阴影、字号严格使用 `style.md` 的现有 CSS 变量；图标一律线性 SVG，无 emoji、无装饰元素。

### 4.4 三种模式的配置区

#### 全卷模拟

- 显示总题数与推荐时长。
- 存在进行中整卷会话时，配置区显示「有一场整卷模拟正在进行 · 剩余 N 分钟」，主按钮文案「继续全卷模拟」；否则「开始全卷模拟」。
- 时长档：60 / 75 / 90 / 120 分钟，默认取最接近推荐时长的档位，推荐档带「推荐」徽标（逻辑沿用 `nearestDuration`）。进行中续考时不重置时长（服务端保证）。
- 主按钮点击流程：
  1. `resetJudgeConsent()`
  2. `await ensureJudgeConsent(detail.subjectId)`
  3. `createExamSession(paperId, duration, consent)`（不带 `questionNos`）
  4. `sessionStorage.setItem('exam:session', JSON.stringify(session))`
  5. 跳 `/student/training/exam/run/:sessionId?subjectId=<detail.subjectId>`

#### 分段练习

- 每次题量分段选择器：1 题 / 2 题 / 3 题，默认 2 题（沿用现有默认）。
- 若 `practiceStatusByPaper.get(paperId)` 为 `in_progress`：显示「已完成 X/Y · 下次从第 N 题继续」；按钮文案「继续分段练习」。
- 若为 `completed`：显示「已完成」；仍允许再次练习，按钮文案「重新分段练习」。
- 未开始：按钮「开始分段练习」。
- 点击后：
  1. 同意流程同上（subjectId 用详情返回值）；
  2. `startPaperPractice(paperId, batchSize)`；
  3. 跳 `/student/training/paper-practice/run/:sessionId?subjectId=<detail.subjectId>`。

#### 选题测试

采用左右双栏（桌面/平板）：

**左侧：选题列表**

- 由 `GET /api/exams/papers/:paperId` 返回的 `questions` 按 `questionNo` 分组得到；组内按 `subNo` 升序（服务端已排序）。每个 `questionNo` 组只渲染一项。
- 列表顶部工具条：「已选 N 题」「全选」「清空」。
- 每项结构（整行可点选 + 预览可开合完整题干）：
  - **选中**：整行可选（鼠标点击题号、勾选控件、空白处或预览区任意位置均切换选中）；`aria-pressed` / checkbox 语义；触屏热区不小于 44×44px。左侧显示复选框式勾选控件 + 「第 N 题」+ 组级状态（全部题 `hasAnswer === false` 时显示「不计分」）。
  - **预览区**：题干使用共享 Markdown/LaTeX/HTML/SVG/图片管线渲染的预览（限制最大高度，**不显示题型**）。鼠标悬停打开完整题干浮层，鼠标点击预览区仍切换选中（不因点击开合浮层）；触摸/键盘点按预览按钮开合完整题干浮层、不切换选中；触摸点其他区域选中。
  - 已选项整行有品牌描边/浅底 + 勾选标记。
- **完整题干浮层**（状态 = 是否打开 + 当前题号；打开后可处于「悬停临时」或「pin 固定」两种来源，关闭条件统一：点击同一预览按钮（键盘/触摸）、点击浮层外、显式关闭按钮、`Escape`）：
  - 桌面鼠标：悬停预览区打开「悬停临时」浮层；鼠标从预览区移入浮层继续阅读/滚动；移出预览区+浮层后短延迟关闭；点击整题任意位置（含预览区）只切换选中。
  - 键盘：Tab 聚焦预览按钮，Enter/Space 同上（打开并 pin / 关闭），`Escape` 关闭。
  - 触屏（iPad 主断点）：
    - 无 hover；点按预览按钮 = 打开并 pin；再次点按同一预览按钮 = 关闭。
    - 点按另一题的预览按钮 = 一次点按直接切换到该题浮层（不设阻断式遮罩；浮层外关闭用 `document` 级 outside-pointerdown 检测：目标不在当前浮层与触发按钮内才关闭，由新预览按钮的点击处理切换，避免遮罩吞掉这次点按）。
    - 浮层内可用手指滚动；浮层右上角提供显式「关闭」按钮（≥44×44px 热区）；点浮层外区域关闭；不使用「移出延迟关闭」。
  - 浮层内容：去重后的材料（`materialText` / `materialUrl`，按 `materialPosition` 放在题干前或后）；组内每道题（含小问）的完整题干，使用现有 Markdown 渲染管线（含图片 `resolveAsset`、LaTeX、HTML、表格、SVG）；有选项时展示选项列表。
  - 浮层不显示题型、答案、解析、知识点。
  - 浮层渲染到 `document.body` portal，位置根据触发元素与视口自动上下翻转，避免超出视口；触屏最大高度约 `70vh` 可滚动。
- 空列表（试卷无可考题）：显示空态并禁用开始。

**右侧：本次测试摘要卡（桌面吸顶）**

- **进行中的选题测试**（来自 `GET /api/exams/sessions/in-progress` 中 `scope='selected'` 的条目）：
  - 每场显示「第 12、26 题 · 剩余 N 分钟」，右侧「继续」按钮。
  - 「继续」点击流程：同意流程 → `createExamSession(paperId, item.durationMinutes, consent, item.questionNos)` → 交会服务端按相同 `scope_key` 续用（deadline 不变）→ 若返回 `status='submitted'`（刚好过期被自动收卷）则由运行页转结果页；否则写入 `exam:session` 并跳运行页。
- 「已选 N 题」与已选题号标签（`第 12 题` ×），点击标签可移除。
- 时长设置：
  - 预设 15 / 20 / 30 分钟（单选 chip）。
  - 自定义分钟输入框（数字，5–180 整数），默认空；填写后覆盖预设选中态。
  - 默认时长 15 分钟；自定义为空且未点预设时默认 15。
  - 自定义输入非整数、<5 或 >180 时显示行内错误并禁用主按钮。
- 主按钮：「开始选题测试」，禁用条件：`selectedNos.size === 0`、时长非法、`starting`。
- 主按钮上方显示开始失败错误（包括并行上限 409 的服务端文案）。
- 点击后：
  1. 同意流程同上；
  2. `createExamSession(paperId, duration, consent, selectedNos)`（题号升序数组）；
  3. `sessionStorage.setItem('exam:session', JSON.stringify(session))`；
  4. 跳 `/student/training/exam/run/:sessionId?subjectId=<detail.subjectId>`。

### 4.5 模式切换与状态保持

- 勾选的题号、自定义时长在本次准备页内切换模式再切回时保留；刷新页面后重置为默认配置（进行中会话摘要由接口恢复）。
- 切换模式不清空已选题，不重新请求接口。
- 开始请求进行中禁止切换模式、关闭或重复提交。

## 5. 后端：选题测试会话与下游口径

### 5.1 数据模型

`exam_sessions` 新增两列：

```sql
scope_key VARCHAR(512) NOT NULL DEFAULT 'full'
  COMMENT '考试范围键：full=整卷模拟；selected:<排序后题号逗号拼接>=选题测试',
question_ids JSON DEFAULT NULL
  COMMENT '选题测试展开后的题目ID数组（排序去重）；NULL=整卷'
```

- 现有历史行自动为 `scope_key='full'`、`question_ids=NULL`。
- 新增索引：`KEY idx_es_student_paper_scope (student_id, paper_id, status, scope_key)`。
- 迁移文件 `tools/db/migrations/2026-12-20_exam_selection_scope.sql`，必须幂等（`information_schema` 判列/索引是否存在）；同步写入 `tools/db/schema.sql`。
- 不改 `exam_answers`、`exam_papers`、`paper_questions`。
- `scope_key` 由服务端从题号生成，最大 512 字符；生成后长度 >512 → 400「选题数量过多」。索引长度估算 512×4 + 其他列 < 3072 字节上限。

### 5.2 `POST /api/exams/sessions` 请求扩展

请求体增加可选字段：

```json
{
  "paperId": 12,
  "durationMinutes": 15,
  "judgeConsent": "allowed",
  "questionNos": [12, 26]
}
```

- 不传 `questionNos`（或为 `null`）：整卷模拟，行为与现状完全一致（`durationMinutes` 10–300 整数；`scope_key='full'`；`question_ids=NULL`；续考按 `student_id + paper_id + status='in_progress' + scope_key='full'` 查找；交卷发整卷积分）。
- 传 `questionNos`（非 null）：选题测试：
  - 必须是数组且非空；每项是正整数；重复项去重；空数组、非数组（`null` 已在上一分支处理）或含非正整数 → 400。
  - 每个题号必须在该试卷当前可考题（`in_exam=1 AND is_active=1`）中存在；任一不存在 → 400「题目不在该试卷题单中」。
  - 服务端按题号展开该题号下全部小问的 `question_id`，排序去重，形成 `question_ids`；`scope_key='selected:' + 排序后的题号逗号拼接`（超过 512 字符 → 400）。
  - `durationMinutes` 必须是 5–180 的整数（含两端）；否则 400「选题测试时长仅允许 5–180 分钟」。
  - 返回的 `questions` 只包含选中的题号组对应的小问（按原卷顺序）。
  - 续考查找：同一学生 + 同一试卷 + `in_progress` + 相同 `scope_key`，返回既有会话（不重置 deadline）；已超时则按现有逻辑自动收卷并返回 `status='submitted'`。
  - 整卷模拟与选题测试的 `scope_key` 不同，互不续用；不同选题组合互不续用。
  - **并行上限**：无同 `scope_key` 既有会话、需新建选题会话时，统计该学生该试卷 `status='in_progress' AND scope_key LIKE 'selected:%' AND deadline_at > NOW(3)` 的会话数；`>= 3` → 409 `{ code: 4104, message: '本卷进行中的选题测试已达上限，请先完成其中一场' }`。相同 `scope_key` 的续考不占新增名额、不受上限拦截；已过期会话不计入上限。

### 5.3 服务层统一按会话范围取题

新增会话级取题辅助方法：

```ts
parseSessionQuestionIds(session): Set<number> | null
loadSessionQuestions(session): Promise<PaperQuestionRow[]>
```

- `parseSessionQuestionIds`：
  - `session.question_ids == null` → 返回 `null`（整卷，兼容旧数据）。
  - 否则解析 JSON（mysql2 可能返回字符串或已解析数组，两种都兼容）；结果必须是**非空**正整数数组，否则视为数据异常：`logger.error` 记录会话 id 与原始值，并抛 500（`InternalServerErrorException`），**禁止**降级为空集或全卷。
- `loadSessionQuestions`：
  - `parseSessionQuestionIds(session) === null` → 返回 `findQuestionsByPaperId(session.paper_id)` 全量。
  - 否则从整卷题中只保留 `questionId` 在集合内的题；**若解析正常但过滤后为空**（所选题全部被停用/移出考试范围），同样视为数据异常：`logger.error` 记录会话 id 与原始值并抛 500（`InternalServerErrorException`），不得静默返回 0 题会话。

以下路径必须改用该方法，禁止再直接对会话调用 `findQuestionsByPaperId`：

| 路径 | 行为 |
|---|---|
| `createSession` 续考/新建返回 `questions` | 只返回选中题 |
| `getSession` | 题单与已答 map 只涉及选中题；超时收卷只处理选中题 |
| `submitAnswer` | 校验 `questionId` 属于本会话范围，否则 400「题目不在本次考试题单中」 |
| `submit`（含已交卷重算分支） | 汇总只按选中题计算 |
| `finalizeSession` | 只对选中题落无答案/自评/未作答/补判，只把选中题写入错题本 |
| `getResults` | 从 `exam_answers` 读结果天然只有选中题；自评恢复与汇总口径不变 |
| 进行中会话查询/结果映射 | 使用 `scope_key` 解析题号摘要与 scope |

### 5.4 进行中会话发现与生命周期

新增会话查询端点：

```text
GET /api/exams/sessions/in-progress?paperId=12
```

- **路由声明顺序（必守）**：`exams.controller.ts` 中 `@Get('sessions/:id')` 带 `ParseIntPipe`，新增的 `@Get('sessions/in-progress')` **必须声明在 `@Get('sessions/:id')` 之前**，否则 `in-progress` 会被 `:id` 捕获并直接 400；实现时加注释说明该顺序约束。
- 仅 student JWT，校验 `paperId` 为正整数。
- 查询该学生该试卷 `status='in_progress' AND deadline_at > NOW(3)` 的会话，按 `scope_key='full'` 在前、其余按 `started_at DESC` 排序。
- 响应：

```json
{
  "items": [
    {
      "sessionId": 99,
      "paperId": 12,
      "scope": "full",
      "durationMinutes": 90,
      "deadlineAt": "2026-12-20T10:30:00.000Z",
      "remainingSeconds": 3210,
      "questionCount": 28
    },
    {
      "sessionId": 101,
      "paperId": 12,
      "scope": "selected",
      "questionNos": [12, 26],
      "durationMinutes": 15,
      "deadlineAt": "2026-12-20T09:45:00.000Z",
      "remainingSeconds": 540,
      "questionCount": 3
    }
  ]
}
```

- `scope` 由 `scope_key` 解析；`questionNos` 仅选题会话返回（排序后的原卷题号）；`questionCount` 是本次会话范围的题目行数（含同题号小问；整卷为全卷可考题数，选题为展开后的题数）。
- 已过期会话不返回、不在此接口触发收卷；收卷仍走访问路径懒收卷或服务端定时 sweep：
  - 同一 `scope_key` 再次开始（`createSession`）或调用 `getSession` 时，命中过期 `in_progress` 会话 → 按现有逻辑自动收卷并返回 `status='submitted'`。
  - 不同范围不会触发旧范围收卷；未过期的旧会话仍可通过本接口发现并继续，过期后自动从列表消失。
- 并行上限按 §5.2 执行。

### 5.5 下游聚合口径

#### 5.5.1 家长端学情聚合（`parent-insights.repo.ts`）

以下查询全部限定 `scope_key='full'`（旧行默认即 `full`），使「考试」口径保持为整卷考试：

- `getExamCounts`：只统计整卷已交卷场次。
- `listSubmittedExams`：家长报告「考试记录」只列整卷考试。
- `getAccuracyBySubject`、`getAccuracyTrend`：学科正确率/趋势中的考试部分只统计整卷；题目练习部分（`practice_results`）不变。选题测试正确率不计入家长学科正确率。
- `buildActivitySources` 中 `exam_sessions.submitted_at` **不加 scope 过滤**：选题测试交卷仍算学习活跃。

结果：家长端不会看到「2 题小卷计为一场考试」或「学科正确率混入选题答案」。选题测试的错题仍进错题本，因此仍会体现在家长端错题/薄弱点中。

#### 5.5.2 学生练习记录（`practice-history.service.ts`）

选题测试已交卷会话仍进学生练习记录（`source='exam'`），但必须与整卷区分：

- `PracticeHistoryItem` 新增可选字段 `examScope?: 'full' | 'selected'`（仅 `source='exam'` 返回）。
- 标题生成服务端统一 helper `examPracticeTitle(paperTitle, scopeKey)`：
  - 整卷：保持 `paperTitle` 原样。
  - 选题：`选题测试：<paperTitle> · <题号摘要>`，整体截断到 120 字。
  - 题号摘要：题号 ≤6 个时全部列出，如 `第 12、26 题`；>6 个时列前 3 个并注明总数，如 `第 12、26、30 等 10 题`。题号从 `scope_key` 的 `selected:` 后缀解析（升序）。
- 列表（`listSubmittedByStudent`）与详情（`findByIdOwned`）同一 helper 生成标题；`examScope` 由 `scope_key` 推导。
- 前端练习记录列表：`source='exam'` 且 `examScope='selected'` 的来源标签显示「选题测试」，否则沿用「考试」；详情头直接显示服务端标题。
- `countSubmittedByStudent` 不排除选题会话（分页总数包含选题测试）。

#### 5.5.3 运营埋点

- `finalizeSession` 的 `exam_submitted` 事件 props 改为：

```json
{ "paperId": 12, "scope": "full" }
{ "paperId": 12, "scope": "selected", "selectedQuestionCount": 2 }
```

- `selectedQuestionCount` 为本次选中的原卷题号组数（不是题目行数）。
- 现有运营考试漏斗/事件流查询口径不变（仍按 `event='exam_submitted' AND module='exam'` 统计），本期不修改漏斗 SQL；事件流可按 `props->>'$.scope'` 区分整卷与选题。

### 5.6 积分

- `finalizeSession` 仅当 `session.question_ids == null`（整卷）时调用现有 `awardPaperPoints`。
- 选题测试会话不发任何积分，交卷响应中 `points` 缺省（不是 `pointsAwarded: 0`）；结果页不触发积分庆祝。
- 整卷模拟仍使用 `paper:<sessionId>` 幂等键发一次该学科「一套卷」积分，规则不变。
- 分段练习仍使用 `paper-practice:<studentId>:<paperId>`，规则不变。
- PRD §7.13 注明：选题测试不发「一套卷」积分。

### 5.7 判题、错题、自评与统计

- 判题仍走 `JudgeCoreService`，`source='exam'`、`sourceRefId=session.id`，不新增判题来源。
- 错题本沿用考试来源口径：选中的客观题未作答按错入错题本；无参考答案题不判不计、不入错题本。
- 主观题自评、`no_standard_answer`、`self_assess`、`unanswered` 等 `method` 口径与整卷模拟完全一致。
- 结果统计的分母只含选中题；`totalCount`、`objectiveCount`、`subjectiveCount`、`unscoredCount`、`accuracy` 全部基于选中题。
- 离开后返回准备页：
  - 进行中整卷/选题会显示在对应模式卡与配置区，点「继续」直接恢复；
  - 选题也可手动重选相同题号组合开始，服务端按 `scope_key` 续用；
  - 选择不同组合且未超过并行上限会新建会话。

### 5.8 会话范围字段与响应

后端在 `ExamSessionRow` 增加 `scope_key`、`question_ids`；服务层派生：

```ts
scope: 'full' | 'selected'
questionNos?: number[] // 仅 selected；由 scope_key 解析并升序
```

所有会话相关响应都带范围信息（旧客户端忽略即可）：

- `POST /api/exams/sessions`（`SessionCreatedDto`）：`scope`、`questionNos?`、`paperId`
- `GET /api/exams/sessions/:id`（`SessionStateDto`）：`scope`、`questionNos?`、`paperId`
- `POST /api/exams/sessions/:id/submit`（`ExamSummaryDto`）：`scope`、`questionNos?`、`paperId`
- `GET /api/exams/sessions/:id/results`（实现返回 `ExamSummary & { items }`，字段加在 `ExamSummary` 上）：`scope`、`questionNos?`、`paperId`
- `GET /api/exams/sessions/in-progress`：每项带 `scope`、`questionNos?`、`paperId`

`ExamPaperDetail` 同步扩展：

- `subjectId: number`（试卷真实学科）。
- `questions[].hasAnswer: boolean`（是否有标准答案；不泄露答案正文）。仅详情下发，不改变会话题单白名单。

### 5.9 错误码与校验汇总

| 场景 | HTTP | 文案/行为 |
|---|---|---|
| `questionNos` 非数组/空数组/含非正整数 | 400 | `questionNos 须为非空正整数数组` |
| `questionNos` 含不属于该卷可考题的题号 | 400 | `题目不在该试卷题单中` |
| `scope_key` 超过 512 字符 | 400 | `选题数量过多` |
| 选题测试时长非整数/越界 | 400 | `选题测试时长仅允许 5–180 分钟` |
| 整卷时长非整数/越界 | 400 | 维持现有文案 |
| 进行中选题会话已达 3 场 | 409 | `{ code: 4104, message: '本卷进行中的选题测试已达上限，请先完成其中一场' }` |
| `question_ids` 解析/校验失败，或与当前可考题交集为空 | 500 | `考试会话题目范围数据异常` + `logger.error` |
| 单题提交题目不在会话范围 | 400 | `题目不在本次考试题单中` |
| 会话不属于当前学生 | 404/403 | 维持现有行为 |
| 试卷不存在 | 404 | 维持现有行为 |

## 6. API 契约与文档同步

实现时同步更新：

- `docs/API接口与数据流设计文档.md`：
  - `POST /api/exams/sessions` 请求参数、时长校验条件、`questionNos` 语义、并行上限、选题会话不发积分；
  - 新增 `GET /api/exams/sessions/in-progress`；
  - 会话提交/结果/详情响应新增 `scope`/`questionNos`；
  - 试卷详情响应新增 `subjectId`、`questions[].hasAnswer`；
  - 数据流补「选题测试」分支与进行中续考。
- `docs/api/openapi.yaml`：同步上述所有端点与 schema；不新增除 `in-progress` 外的端点。
- `docs/K12智学系统-产品需求文档.md`：
  - §6.3：数学/物理真题三模式及口径；
  - §6.4：练习记录中选题测试标题与「选题测试」标识；
  - §7.13：选题测试不发「一套卷」积分。
- `docs/UX-UI设计文档.md`：
  - 新增「试卷准备页」页面规范条目（模式卡、配置区、选题浮层交互、触屏与键盘）；
  - §1.5 主题归属登记（与真题列表一致，写死 `student-day` / 沿用训练轨主题容器，实现按现有 `ExamListPage` 约定）；
  - §打印页眉约定补选题测试标题分支；运行页离开提示补选题分支。
- `docs/K12智学系统-架构设计文档.md`：§训练轨 `exam_sessions` 描述补 `scope_key`/`question_ids` 与整卷/选题隔离、进行中查询。
- 新增 `docs/constraints/真题考试模式.md`，并在 `CLAUDE.md` 约束索引登记：选题测试复用 `exam_sessions` 范围字段、与整卷会话隔离、不发积分、所有会话路径必须走 `loadSessionQuestions`、`question_ids` 异常必须硬失败、家长端考试聚合只算 `scope_key='full'`、练习记录标题必须区分选题测试。
- 家长端/运营端文档：`parent-insights` 相关设计与 API 说明补「考试场次/考试史/正确率只算整卷」；埋点文档补 `exam_submitted` 的 `scope`/`selectedQuestionCount`。
- `tools/db/schema.sql` 与幂等迁移；跑 `python3 tools/db/schema_reconcile.py` 对账。

## 7. 前端实现边界与组件划分

新增：

- `apps/web/src/pages/student/training/ExamSetupPage.tsx`：准备页主体（加载/模式/配置/进行中会话/开始）。
- `apps/web/src/pages/student/training/ExamQuestionPicker.tsx`：选题列表、全选/清空、题干预览、完整题干浮层（含触屏/键盘交互）。
- 路由表新增准备页路由（student guard）。

修改：

- `ExamListPage.tsx`：数学/物理点击卡片跳准备页；其他学科弹窗逻辑保持。
- `services/api.ts`：
  - `createExamSession` 增加可选第 4 参数 `questionNos?: number[]`（仅在有值时写入请求体）；
  - 新增 `getInProgressExamSessions(paperId)`；
  - `ExamPaperDetail` 增加 `subjectId`、题目 `hasAnswer`；`ExamQuestion` 增加可选 `hasAnswer`；
  - `ExamSessionInfo` 与 `ExamSummary` 增加 `scope`、`questionNos?`、`paperId`（`getExamResults` 返回 `ExamSummary & { items }`，结果响应自动继承）。
- `ExamRunPage.tsx`：
  - 标题与打印页眉：`scope==='selected'` 时显示「<学科>选题测试 · <卷名>（N 题）」，否则保持现文案；
  - `RunExitGuard` 离开提示：选题会话提示「离开后计时不会暂停，可回到准备页重选相同题号继续」；
  - 不改变倒计时、交卷、恢复、结果跳转语义。
- `ExamResultPage.tsx`：
  - 标题/庆祝副标题与返回按钮按 `scope` 区分：整卷沿用现文案并返回真题列表；选题显示「选题测试已交卷」类文案，返回按钮回本卷准备页 `/student/training/exam/setup/:paperId?subjectId=<当前 subjectId>`（依赖结果响应新增的 `paperId`）；
  - 不改变积分、自评、逐题结果逻辑。
- `PracticeHistoryPage.tsx`：`examScope==='selected'` 的来源标签显示「选题测试」。

不修改：`PaperPracticeRunPage.tsx`、分段练习服务与接口、整卷模拟积分规则。

## 8. 测试与验收

### 8.1 后端自动化

- 新建选题会话：按题号展开同题号全部小问、按原卷顺序返回、`question_ids` 与 `scope_key` 正确；响应带 `scope='selected'` 与 `questionNos`。
- `questionNos` 为空/非法/含其他卷题号 → 400，且不创建会话；`questionNos` 超长导致 `scope_key` >512 → 400。
- 选题时长 5、180 通过；4、181、非整数 → 400；整卷 10–300 校验不回归。
- 整卷在考时创建选题会话不续用整卷；同选题续用；不同选题新建；选题会话不影响整卷续考。
- 并行上限：已有 3 场未过期选题会话时新建第 4 种选题 → 409；续用已有选题不拦截；过期会话不占名额；不同试卷互不影响。
- 进行中查询接口：返回未过期整卷/选题会话、`scope`/`questionNos`/`durationMinutes`/`remainingSeconds`/`questionCount` 正确、已过期与会话归属隔离（不能查他人）；排序正确；路由 `GET /api/exams/sessions/in-progress` 不被 `sessions/:id` + `ParseIntPipe` 捕获（真起服务或控制器路由顺序测试验证）。
- 选题会话单题提交不属于选中的题号 → 400。
- 超时自动收卷只处理选中题：只生成选中题的作答行；未答客观题只把选中题写入错题本；汇总只按选中题。
- 选题交卷响应无 `points` 且 `pointsService.award` 未被调用；整卷交卷仍发分。
- 结果接口只返回选中题、带 `scope`/`questionNos`；已交卷重算路径同样按选中题过滤。
- `question_ids` 为非法 JSON / 非数组 / 空数组 / 含非正整数 → 500 且记录 `logger.error`，不得返回全卷或空题单；`question_ids` 合法但与当前可考题交集为空 → 同样 500 + `logger.error`。
- 会话/交卷/结果响应带 `scope`、`questionNos?`、`paperId`；整卷响应 `scope='full'`、无 `questionNos`。
- 家长端聚合：选题会话不计入 `getExamCounts`、`listSubmittedExams`、`getAccuracyBySubject`、`getAccuracyTrend`；整卷仍计入；活跃天数查询仍包含选题交卷时间。
- 练习记录：选题测试出现在列表与详情，标题为 `选题测试：<卷名> · 第 12、26 题`（多题号截断规则），`examScope='selected'`；整卷标题与 `examScope='full'` 不变；分页总数包含选题。
- 埋点：选题交卷 `exam_submitted` props 含 `scope='selected'` 与 `selectedQuestionCount=题号组数`；整卷 `scope='full'`；运营漏斗现有查询不回归。
- 试卷详情：返回 `subjectId`、每题 `hasAnswer`（无参考答案题为 false），仍不返回答案正文。
- 迁移幂等；`schema.sql` 与线上库对账通过。

### 8.2 前端自动化

- `ExamListPage`：数学/物理点击卡片跳转准备页且不再弹窗；语文/英语仍走原弹窗；分段进度展示不回归。
- `ExamSetupPage`：
  - 三种模式卡渲染，默认分段练习；切换模式显示对应配置，状态保持；使用详情 `subjectId` 发起状态/同意/开始请求（query 不一致时以详情为准）。
  - 全卷模拟开始：调用 `createExamSession(paperId, duration, consent)` 并跳运行页；进行中整卷显示剩余时间与「继续」文案。
  - 分段练习开始：调用 `startPaperPractice(paperId, batchSize)` 并跳分段页；进行中显示续做文案。
  - 进行中选题会话列表渲染；点「继续」按原 `durationMinutes`、`questionNos` 调用 `createExamSession` 并跳运行页；返回 `status='submitted'` 时跳结果页路径。
  - 选题测试：同题号多小问只渲染一项；不显示题型；全部无答案的题号组显示「不计分」；多选/取消/全选/清空；已选标签移除。
  - 预览交互：
    - 鼠标悬停打开临时浮层，移入浮层保持、移出延迟关闭；悬停中点击预览按钮 pin 固定，再点关闭，移出不再关闭；
    - 键盘聚焦 Enter/Space 打开并 pin / 关闭、Escape 关闭；
    - 鼠标点击整题（含预览区）切换选中，不打开/固定浮层；触摸/键盘点按预览区打开并 pin、不改变选中；带显式关闭按钮、点浮层外区域关闭（非阻断 outside-pointerdown）；触摸点另一题预览按钮一次点按直接切换浮层内容；
    - 浮层包含图片（断言渲染后的 `img`）、公式、HTML、SVG 与全部小问；列表预览同样用 Markdown 管线渲染（断言 `.katex`、`img`、`table`、`svg`）。
  - 时长预设与自定义：默认 15；5/180 合法；小数/越界/空提交报错且禁用开始。
  - 未选题时开始按钮禁用；开始时调用 `createExamSession` 并传入升序 `questionNos` 与时长。
  - 加载失败/开始失败（含 409 上限文案）/同意弹窗流程；`afterEach(cleanup)`。
- `ExamRunPage` / `ExamResultPage`：`scope='selected'` 时标题、离开提示、结果页标题切换，结果页返回按钮回本卷准备页；整卷返回真题列表；`scope='full'` 或缺失时保持原行为；原有倒计时/交卷/自评测试不回归。
- `PracticeHistoryPage`：`examScope='selected'` 显示「选题测试」标签。
- 运行 `apps/server`、`apps/web` 的测试与构建。

### 8.3 手工验收

1. 数学真题：点试卷进入准备页，三张模式卡清晰；默认分段练习可开始并跳分段页。
2. 全卷模拟仍可选择时长并进入整卷考试，倒计时/交卷/积分不回归。
3. 物理含同题号多小问的卷：选题列表该题号只出现一项且预览已渲染 Markdown/LaTeX/HTML/SVG/图片；桌面悬停、键盘聚焦、iPad 点按预览区均能打开完整题干（含图片与全部小问）；鼠标点击整题任意位置（含预览区）切换选中，触摸点其他区域选中。
4. 勾选 2 道题、选 20 分钟开始：倒计时 20 分钟；只出现所选题目；运行页标题/离开提示为选题测试，结果页只含这 2 题且不发积分。
5. 进行中整卷/选题在准备页显示摘要；点「继续」恢复原会话且剩余时间不重置；手动重选相同题号也会续用；改选其他题在未达 3 场上限时新建，达上限时收到明确提示。
6. 整卷模拟进行中返回准备页开选题测试：两者互不影响；过期会话从进行中列表消失，再次进入同范围自动收卷出结果。
7. 5 分钟与 180 分钟可开始；4/181/小数被拦截。
8. 完成后：学生练习记录出现带「选题测试」标识的条目与题号标题；家长端考试场次/考试史/正确率不增加；家长端错题本出现选错题；`exam_submitted` 事件 props 带 `scope='selected'`。
9. 无参考答案题在选题列表中带「不计分」标记。

## 9. 实施顺序

1. DB 幂等迁移 + `schema.sql`（含 `scope_key VARCHAR(512)`、`question_ids`、索引）。
2. 后端 `createSession` 选题参数校验/展开/续考键/并行上限、`loadSessionQuestions` 全路径替换、解析异常硬失败、积分跳过、范围字段响应。
3. 后端新增进行中会话查询接口；试卷详情补 `subjectId`/`hasAnswer`。
4. 下游口径：家长端聚合 `scope_key='full'`；练习记录标题与 `examScope`；`exam_submitted` props。
5. 后端单测（含下游聚合、进行中查询、上限、解析异常）与迁移对账。
6. 前端 API 类型与参数 + 路由 + `ExamListPage` 跳转。
7. `ExamSetupPage` 三种模式、配置区、进行中会话摘要与续考。
8. `ExamQuestionPicker` 分组、多选、题干预览、悬停/键盘/触摸浮层、「不计分」标记。
9. `ExamRunPage` / `ExamResultPage` / `PracticeHistoryPage` 按 `scope` 最小适配。
10. 前端测试与文档同步（PRD/API/OpenAPI/UX/架构/约束/埋点/家长端）。
11. 构建、全量测试与手工验收。
