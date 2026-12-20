# 真题考试三模式与试卷准备页设计

日期：2026-12-20
状态：待用户复核
范围：数学（`subjectId=1`）、物理（`subjectId=4`）真题卷；其他学科保持现状

## 1. 背景与目标

数学、物理真题卷目前点击试卷卡片后只弹出一个简单的模式选择弹层：标题 + 两个上下堆叠的长按钮（「分段练习」「整卷模拟」），没有配置区、进度提示或模式说明，信息层级弱。

本次同时解决两件事：

1. 真题考试增加第三种模式「选题测试」：学生从整卷中勾选一道或多道具体题目，组成一份限时小卷作答，流程与整卷模拟一致（倒计时、刷新续考、超时自动收卷、交卷出成绩、错题入错题本、主观题自评）。
2. 把模式选择与配置从弹层升级为独立的「试卷准备页」，用模式卡 + 动态配置区的结构承载三种模式，并给选题测试提供「题号 + 题干预览 + 悬停完整题干」的选题体验。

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
| 选题列表呈现 | 每项显示「第 N 题」+ 题干纯文本预览，不显示题型；悬停/聚焦题干弹出浮层显示完整题干（含题干图片、公式、材料、选项与全部小问） |
| 默认模式 | 分段练习 |

## 3. 非目标

- 不改变整卷模拟的时长档、倒计时、交卷、超时与积分语义。
- 不改变分段练习的 1/2/3 题档、会话、批次记录、进度与积分语义。
- 不放宽分段练习/选题测试到数学、物理以外学科。
- 不新增题库推荐、知识点选题或按错题筛选选题。
- 不新增独立的小卷积分任务。
- 不改结果页、整卷运行页、分段练习页的主体逻辑（仅接口参数与标题展示按需适配，见 §7）。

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

### 4.2 页面状态机

```text
loading ──成功──> ready
   │                │
   └──失败──> error  ├── 切换模式（full / segment / selected）
                    ├── 修改配置（时长 / 题量 / 选题）
                    ├── 开始中（starting=true，禁用全部操作）
                    └── 开始失败（回 ready，在操作区显示错误）
```

- `loading`：并行拉取 `GET /api/exams/papers/:paperId` 与该学科的 `GET /api/training/paper-practice/status?subjectId=...`；准备好后进入 `ready`。
- 详情加载失败：显示错误文案 + 「重试」「返回」；试卷不存在时同理。
- 分段练习状态拉取失败：静默降级为「无进度」，不阻断页面。
- 准备页只允许数学/物理进入；如果 `subjectId` 非数学/物理或 `supportsPaperPractice` 为 false，展示「该学科暂不支持此页面」并提供返回列表按钮。

### 4.3 页面布局

从上到下：

1. **顶栏**
   - 返回真题列表。
   - 试卷标题 + 元信息：年份、地区、考试类型、共 N 题、推荐时长。
2. **模式卡区**（三列，窄屏单列）
   - 每张卡是一个 `button`，含：线性 SVG 图标、模式名、一句简短说明、右侧状态/勾选标记。
   - 选中态：品牌描边 + 品牌浅底 + 勾选图标；`aria-pressed`（或 `role=radio` 语义）可访问。
   - 三张卡：
     - **全卷模拟**：说明「整卷限时，交卷出分」。
     - **分段练习**：说明「每次 1–3 题，随做随判」；有分段练习进度时显示「已完成 X/Y」或「进行中」状态。
     - **选题测试**：说明「自选题目，限时小卷」。
   - 默认选中「分段练习」。
3. **配置区**（选中模式对应的面板，带淡入过渡，尊重 `prefers-reduced-motion`）
4. **操作区/摘要区**
   - 桌面/平板（≥1024px）：配置区左右两栏，右侧为摘要卡；操作按钮在主区或摘要卡底部。
   - 窄屏：上下堆叠，操作按钮在内容流末尾（不遮挡内容）。

所有配色、圆角、阴影、字号严格使用 `style.md` 的现有 CSS 变量；图标一律线性 SVG，无 emoji、无装饰元素。

### 4.4 三种模式的配置区

#### 全卷模拟

- 显示总题数与推荐时长。
- 时长档：60 / 75 / 90 / 120 分钟，默认取最接近推荐时长的档位，推荐档带「推荐」徽标（逻辑沿用 `nearestDuration`）。
- 主按钮：「开始全卷模拟」，点击后走现有流程：
  1. `resetJudgeConsent()`
  2. `await ensureJudgeConsent(subjectId)`
  3. `createExamSession(paperId, duration, consent)`（不带 `questionNos`）
  4. `sessionStorage.setItem('exam:session', JSON.stringify(session))`
  5. 跳 `/student/training/exam/run/:sessionId?subjectId=...`

#### 分段练习

- 每次题量分段选择器：1 题 / 2 题 / 3 题，默认 2 题（沿用现有默认）。
- 若 `practiceStatusByPaper.get(paperId)` 为 `in_progress`：显示「已完成 X/Y · 下次从第 N 题继续」；按钮文案「继续分段练习」。
- 若为 `completed`：显示「已完成」；仍允许再次练习，按钮文案「重新分段练习」。
- 未开始：按钮「开始分段练习」。
- 点击后：
  1. 同意流程同上；
  2. `startPaperPractice(paperId, batchSize)`；
  3. 跳 `/student/training/paper-practice/run/:sessionId?subjectId=...`。

#### 选题测试

采用左右双栏（桌面/平板）：

**左侧：选题列表**

- 由 `GET /api/exams/papers/:paperId` 返回的 `questions` 按 `questionNo` 分组得到；组内按 `subNo` 升序（服务端已排序）。每个 `questionNo` 组只渲染一项。
- 列表顶部工具条：「已选 N 题」「全选」「清空」。
- 每项：
  - 左侧勾选态（`aria-pressed` / checkbox 语义）。
  - 「第 N 题」。
  - 题干纯文本预览：把组内各题 `text` 去掉 Markdown 图片/标记后合并、压缩空白、截断约 80 字；**不显示题型**。
  - 整行可点击切换选中；已选项有品牌描边/浅底 + 勾选标记。
- 悬停/键盘聚焦在题干预览区域（不要求悬停整行）时：
  - 弹出固定定位浮层，展示该题号组的完整内容：
    - 去重后的材料（`materialText` / `materialUrl`，按 `materialPosition` 放在题干前或后）；
    - 组内每道题（含小问）的完整题干，使用现有 Markdown 渲染管线（含图片 `resolveAsset`、LaTeX、HTML、表格、SVG）；
    - 有选项时展示选项列表。
  - 浮层可滚动（长材料/长题），鼠标可移入浮层继续阅读；移出触发延迟关闭。支持 `Escape` 关闭、键盘聚焦打开。
  - 浮层不显示题型、答案、解析、知识点。
  - 位置根据触发元素与视口自动上下翻转，避免超出视口；渲染到 `document.body` portal，避免被列表容器裁剪。
- 空列表（试卷无可考题）：显示空态并禁用开始。

**右侧：本次测试摘要卡（桌面吸顶）**

- 「已选 N 题」与已选题号标签（`第 12 题` ×），点击标签可移除。
- 时长设置：
  - 预设 15 / 20 / 30 分钟（单选 chip）。
  - 自定义分钟输入框（数字，5–180 整数），默认空；填写后覆盖预设选中态。
  - 默认时长 15 分钟；自定义为空且未点预设时默认 15。
  - 自定义输入非整数、<5 或 >180 时显示行内错误并禁用主按钮。
- 主按钮：「开始选题测试」，禁用条件：`selectedNos.size === 0`、时长非法、`starting`。
- 主按钮上方显示开始失败错误。
- 点击后：
  1. 同意流程同上；
  2. `createExamSession(paperId, duration, consent, selectedNos)`（题号升序数组）；
  3. `sessionStorage.setItem('exam:session', JSON.stringify(session))`；
  4. 跳 `/student/training/exam/run/:sessionId?subjectId=...`。

### 4.5 模式切换与状态保持

- 勾选的题号、自定义时长在本次准备页内切换模式再切回时保留；刷新页面后重置为默认配置。
- 切换模式不清空已选题，不重新请求接口。
- 开始请求进行中禁止切换模式、关闭或重复提交。

## 5. 后端：选题测试会话

### 5.1 数据模型

`exam_sessions` 新增两列：

```sql
scope_key VARCHAR(255) NOT NULL DEFAULT 'full'
  COMMENT '考试范围键：full=整卷模拟；selected:<排序后题号逗号拼接>=选题测试',
question_ids JSON DEFAULT NULL
  COMMENT '选题测试展开后的题目ID数组（排序去重）；NULL=整卷'
```

- 现有历史行自动为 `scope_key='full'`、`question_ids=NULL`。
- 新增索引：`KEY idx_es_student_paper_scope (student_id, paper_id, status, scope_key)`。
- 迁移文件 `tools/db/migrations/2026-12-20_exam_selection_scope.sql`，必须幂等（`information_schema` 判列/索引是否存在）；同步写入 `tools/db/schema.sql`。
- 不改 `exam_answers`、`exam_papers`、`paper_questions`。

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

- 不传 `questionNos`（或为 `undefined`）：整卷模拟，行为与现状完全一致（`durationMinutes` 10–300 整数；`scope_key='full'`；`question_ids=NULL`；续考按 `student_id + paper_id + status='in_progress' + scope_key='full'` 查找；交卷发整卷积分）。
- 传 `questionNos`：选题测试：
  - 必须是非空数组；每项是正整数；重复项去重；非数组/空数组/非正整数 → 400。
  - 每个题号必须在该试卷当前可考题（`in_exam=1 AND is_active=1`）中存在；任一不存在 → 400「题目不在该试卷题单中」。
  - 服务端按题号展开该题号下全部小问的 `question_id`，排序去重，形成 `question_ids`；`scope_key='selected:' + 排序后的题号逗号拼接`。
  - `durationMinutes` 必须是 5–180 的整数（含两端）；否则 400「选题测试时长仅允许 5–180 分钟」。
  - 返回的 `questions` 只包含选中的题号组对应的小问（按原卷顺序）。
  - 续考查找：同一学生 + 同一试卷 + `in_progress` + 相同 `scope_key`，返回既有会话（不重置 deadline）；已超时则按现有逻辑自动收卷并返回 `status='submitted'`。
  - 整卷模拟与选题测试的 `scope_key` 不同，互不续用；不同选题组合互不续用。

### 5.3 服务层统一按会话范围取题

新增会话级取题辅助方法：

```ts
loadSessionQuestions(session): Promise<PaperQuestionRow[]>
```

- `session.question_ids == null` → 返回 `findQuestionsByPaperId(session.paper_id)` 全量（整卷，兼容旧数据）。
- 否则解析 JSON 数组为 `Set<number>`，从整卷题中只保留选中的 `questionId`。
- `question_ids` 解析容错：mysql2 可能返回字符串或已解析数组，两种都要兼容；异常按空集合处理并记录 warn，不放大成全卷。

以下路径必须改用该方法，禁止再直接对会话调用 `findQuestionsByPaperId`：

| 路径 | 行为 |
|---|---|
| `createSession` 续考/新建返回 `questions` | 只返回选中题 |
| `getSession` | 题单与已答 map 只涉及选中题；超时收卷只处理选中题 |
| `submitAnswer` | 校验 `questionId` 属于本会话范围，否则 400「题目不在本次考试题单中」 |
| `submit`（含已交卷重算分支） | 汇总只按选中题计算 |
| `finalizeSession` | 只对选中题落无答案/自评/未作答/补判，只把选中题写入错题本 |
| `getResults` | 从 `exam_answers` 读结果天然只有选中题；自评恢复与汇总口径不变 |

### 5.4 积分

- `finalizeSession` 仅当 `session.question_ids == null` 时调用现有 `awardPaperPoints`。
- 选题测试会话不发任何积分，交卷响应中 `points` 缺省（不是 `pointsAwarded: 0`）；结果页不触发积分庆祝。
- 整卷模拟仍使用 `paper:<sessionId>` 幂等键发一次该学科「一套卷」积分，规则不变。
- 分段练习仍使用 `paper-practice:<studentId>:<paperId>`，规则不变。

### 5.5 判题、错题、自评与统计

- 判题仍走 `JudgeCoreService`，`source='exam'`、`sourceRefId=session.id`，不新增判题来源。
- 错题本沿用考试来源口径：选中的客观题未作答按错入错题本；无参考答案题不判不计、不入错题本。
- 主观题自评、`no_standard_answer`、`self_assess`、`unanswered` 等 `method` 口径与整卷模拟完全一致。
- 结果统计的分母只含选中题；`totalCount`、`objectiveCount`、`subjectiveCount`、`unscoredCount`、`accuracy` 全部基于选中题。
- 离开后返回准备页，选择相同题号组合并开始会续用未完成会话；选择不同组合会新建会话。会话的计时、超时自动收卷与整卷完全一致。

### 5.6 错误码与校验汇总

| 场景 | HTTP | 文案/行为 |
|---|---|---|
| `questionNos` 非数组/空数组/含非正整数 | 400 | `questionNos 须为非空正整数数组` |
| `questionNos` 含不属于该卷可考题的题号 | 400 | `题目不在该试卷题单中` |
| 选题测试时长非整数/越界 | 400 | `选题测试时长仅允许 5–180 分钟` |
| 整卷时长非整数/越界 | 400 | 维持现有文案 |
| 单题提交题目不在会话范围 | 400 | `题目不在本次考试题单中` |
| 会话不属于当前学生 | 404/403 | 维持现有行为 |
| 试卷不存在 | 404 | 维持现有行为 |

## 6. API 契约与文档同步

实现时同步更新：

- `docs/API接口与数据流设计文档.md`：`POST /api/exams/sessions` 请求参数、时长校验条件、`questionNos` 语义、选题会话不发积分；数据流补「选题测试」分支。
- `docs/api/openapi.yaml`：`POST /api/exams/sessions` 请求体增加 `questionNos`（整数数组），描述整卷/选题两种时长范围与返回题单范围；不新增端点。
- `docs/K12智学系统-产品需求文档.md` §6.3：数学/物理真题三模式及口径。
- 新增 `docs/constraints/真题考试模式.md`，并在 `CLAUDE.md` 约束索引登记：选题测试复用 `exam_sessions` 范围字段、与整卷会话隔离、不发积分、所有会话路径必须走 `loadSessionQuestions`。
- `tools/db/schema.sql` 与幂等迁移；跑 `python3 tools/db/schema_reconcile.py` 对账。

## 7. 前端实现边界与组件划分

新增：

- `apps/web/src/pages/student/training/ExamSetupPage.tsx`：准备页主体（加载/模式/配置/开始）。
- `apps/web/src/pages/student/training/ExamQuestionPicker.tsx`：选题列表、全选/清空、题干预览与悬停完整题干浮层（可按需拆出 `QuestionPreviewPopover`）。
- 路由表新增准备页路由（student guard）。

修改：

- `ExamListPage.tsx`：数学/物理点击卡片跳准备页；其他学科弹窗逻辑保持。
- `services/api.ts`：`createExamSession` 增加可选第 4 参数 `questionNos?: number[]`，仅在有值时写入请求体；`ExamPaperDetail` 已包含题目元数据，不需要新接口。
- `ExamRunPage.tsx` / `ExamResultPage.tsx`：不改主体逻辑；如标题/离开提示需要按选中会话适配，只做最小展示调整，不改变倒计时、交卷、结果语义。

不修改：`PaperPracticeRunPage.tsx`、分段练习服务与接口、整卷模拟积分规则。

## 8. 测试与验收

### 8.1 后端自动化

- 新建选题会话：按题号展开同题号全部小问、按原卷顺序返回、`question_ids` 与 `scope_key` 正确。
- `questionNos` 为空/非法/含其他卷题号 → 400，且不创建会话。
- 选题时长 5、180 通过；4、181、非整数 → 400；整卷 10–300 校验不回归。
- 整卷在考时创建选题会话不续用整卷；同选题续用；不同选题新建；选题会话不影响整卷续考。
- 选题会话单题提交不属于选中的题号 → 400。
- 超时自动收卷只处理选中题：只生成选中题的作答行；未答客观题只把选中题写入错题本。
- 选题交卷响应 `points` 缺省且 `pointsService.award` 未被调用；整卷交卷仍发分。
- 结果接口只返回选中题，汇总分母为选中题；已交卷重算路径同样按选中题过滤。
- 迁移幂等；`schema.sql` 与线上库对账通过。

### 8.2 前端自动化

- `ExamListPage`：数学/物理点击卡片跳转准备页且不再弹窗；语文/英语仍走原弹窗；分段进度展示不回归。
- `ExamSetupPage`：
  - 三种模式卡渲染，默认分段练习；切换模式显示对应配置，状态保持。
  - 全卷模拟开始：调用 `createExamSession(paperId, duration, consent)` 并跳运行页。
  - 分段练习开始：调用 `startPaperPractice(paperId, batchSize)` 并跳分段页；进行中显示续做文案。
  - 选题测试：同题号多小问只渲染一项；不显示题型；多选/取消/全选/清空；已选标签移除。
  - 悬停/聚焦显示完整题干浮层，包含图片（断言 Markdown 渲染后的 `img`）与全部小问；移出/Escape 关闭。
  - 时长预设与自定义：默认 15；5/180 合法；小数/越界报错且禁用开始。
  - 未选题时开始按钮禁用；开始时调用 `createExamSession` 并传入升序 `questionNos` 与时长。
  - 加载失败/开始失败/同意弹窗流程；`afterEach(cleanup)`。
- 运行 `apps/server`、`apps/web` 的测试与构建。

### 8.3 手工验收

1. 数学真题：点试卷进入准备页，三张模式卡清晰；默认分段练习可开始并跳分段页。
2. 全卷模拟仍可选择时长并进入整卷考试，倒计时/交卷/积分不回归。
3. 物理含同题号多小问的卷：选题列表该题号只出现一项；悬停显示完整题干、图片与全部小问。
4. 勾选 2 道题、选 20 分钟开始：倒计时 20 分钟；只出现所选题目；交卷结果只含这 2 题；不发积分。
5. 刷新/离开后以相同选题再次开始：续用原会话、剩余时间不重置；改选其他题：新建会话。
6. 整卷模拟进行中返回准备页开选题测试：两者互不影响。
7. 5 分钟与 180 分钟可开始；4/181/小数被拦截。

## 9. 实施顺序

1. DB 幂等迁移 + `schema.sql`。
2. 后端 `createSession` 选题参数校验/展开/续考键、`loadSessionQuestions` 全路径替换、积分跳过。
3. 后端单测与迁移对账。
4. 前端 API 参数 + 路由 + `ExamListPage` 跳转。
5. `ExamSetupPage` 三种模式与配置区。
6. `ExamQuestionPicker` 分组、多选、预览与悬停浮层。
7. 前端测试与文档同步（PRD/API/OpenAPI/约束）。
8. 构建、全量测试与手工验收。
