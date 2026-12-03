# 数学 / 物理真题卷分段练习设计

日期：2026-12-02
状态：已与用户逐节确认
范围：数学（`subjectId=1`）、物理（`subjectId=4`）真题卷

## 1. 背景与目标

真题卷题量较大、单题难度较高，学生无法在一次学习时间内完成整卷。现有“
真题考试”是一个整卷限时会话：离开后倒计时继续，到 `deadline_at` 自动收卷，
不能作为跨天分段完成的载体。

本设计新增独立于限时考试的“整卷分段练习”：

- 同一张卷按原卷顺序，每次下发 1 / 2 / 3 道题；
- 不限时，可随时退出，下次从第一道未完成题继续；
- 每题提交后立即判题，沿用各自学科的判题、自评与错题本规则；
- 整卷首次完成时发放一次“完成一套卷”积分；
- 原“整卷模拟”考试行为完全不变。

## 2. 用户确认的产品口径

| 决策点 | 结论 |
|---|---|
| 模式 | 新增“分段练习”，不改现有“整卷模拟” |
| 适用学科 | 仅数学、物理 |
| 做题顺序 | 按原卷 `question_no, sub_no` 顺序，不随机、不重排 |
| 题量档 | 每次 1 / 2 / 3 题，可中途调整 |
| “一道题”的定义 | 同一原卷题号的全部小问算一道题，例如 26(1)(2)(3) 算 1 题 |
| 判题反馈 | 每题提交后立即显示对错、参考答案与解析入口 |
| 退出与恢复 | 从第一道未完成题继续，不重新开始、不跳题 |
| 错题 | 正常进入主线错题本，来源 `paper_practice` |
| 积分 | 不按小组发分；整卷首次完成发一次该学科“一套卷”积分 |
| 重练 | 同一学生同一张卷可再次分段练习，但不重复发分段练习积分 |

## 3. 非目标

- 不把限时考试改成可暂停考试。
- 不开放语文、英语、化学、道法等其他学科的分段练习。
- 不新增每日计划、提醒或按日期自动排题。
- 不为分段练习新建第二套判题、自评、错题本或解析缓存实现。
- 不改变整卷考试的 `exam_sessions`、`exam_answers`、超时与交卷语义。

## 4. 用户流程

### 4.1 试卷列表

数学、物理的试卷卡片点击后，弹层先要求选择模式：

- **分段练习**
- **整卷模拟**

选择整卷模拟后进入现有考试时长选择流程。选择分段练习后显示题量档
`1 题 / 2 题 / 3 题`，再进入分段练习页。

列表卡显示最近一次分段练习状态：

- 未开始：不显示额外交付信息；
- 进行中：`分段练习 · 已完成 12/43`；
- 已完成：`分段练习 · 已完成`。

其他学科不显示分段练习入口，试卷点击行为保持现状。

### 4.2 答题页

新页面 `/student/training/paper-practice/run/:sessionId?subjectId=1|4`：

- 复用 `QuestionRunner` 的题面、选项、填空、主观题自评、草稿、提示与判题交互；
- 顶部显示本次小组题号范围与整卷进度；
- 每题提交后立即在页面显示本题结果；
- 当前小组全部完成后显示本组完成状态和两个出口：
  - 「继续下一组」
  - 「今天到这里」
- 「今天到这里」返回试卷列表；下次进入从第一道未完成题继续；
- 允许在答题页调整后续小组题量；
- 响应式、主题、字号规则沿用训练轨沉浸页。

原卷题号必须用于标题，例如“第 12 题”；不得用过滤后的顺序位冒充原卷题号。

### 4.3 整卷完成

所有原卷题号组均完成后：

- 页面显示整卷完成汇总；
- 显示本次分段练习的题组完成数、客观题正确数 / 可计分题数、自评题数、无参考答案题数；
- 首次完成同一学生同一张卷时显示积分反馈；
- 再次完成只显示“本次不重复发分”，不报错。

## 5. 切题与完成规则

### 5.1 原卷题号组

试卷题目先按现有的可考谓词加载：

- `paper_questions.in_exam = 1`
- `questions.is_active = 1`
- 顺序按 `paper_questions.question_no, questions.sub_no`

然后按 `question_no` 分组：

- 使用 `questionCount` 表示“原卷题号组数”，不是 `paper_questions` 行数；
- `batchSize=1|2|3` 表示下发的原卷题号组数；
- 同组内的小问必须同批出现，不能拆到两个批次；
- 材料、选项、题面与答案白名单继续使用考试/训练已有的序列化规则，绝不提前下发答案。

### 5.2 完成判定

一个原卷题号组同时满足以下条件才算完成：

- 组内每个小问在 `special_answer_records` 都有一行；
- 每行 `judged_at IS NOT NULL`；
- 主观题若走自评，`self_assess_state` 必须是
  `confirmed_correct` 或 `confirmed_incorrect`；
- 无参考答案题提交后产生的 `method='unanswered'` 且 `judged_at` 非空行，
  算“已提交、不可判”，不能永远阻塞整卷完成。

未完成组按原卷顺序取前 `batchSize` 个。因此刷新、网络失败或中途退出后，
下一次加载会自然回到第一道未完成题，不依赖前端保存题单。

### 5.3 判定失败

- 判题请求网络失败或服务端 5xx：不写有效作答行，该题保持未完成；
- 自评已提交但未确认：保持未完成，刷新后继续同一题的自评；
- 完成整卷后重复请求：幂等，不重复标记、不重复发分。

### 5.4 结果列表（2026-12-03 修订）

每完成一个 1 / 2 / 3 题小组，不再显示单独的对错统计卡片，而是复用
`AnswerResultList` 展示本组逐题结果：

- 每题显示对错、学生答案、客观题正确答案与主观题自评结果；
- 错题和自评题在后台批量拉取既有思路/解析，结果列表先渲染、解析到达后合并，
  不等待生成、不阻断翻页；
- 结果列表底部保留专项页同款「推荐这套题」入口，使用纯图标模式，推荐范围为本组
  `questionId`；
- 「今天到这里」放在操作栏最左侧，使用向左退出线性图标；「继续下一组」放在操作栏
  最右侧，使用与数学提交/下一页一致的圆形向右箭头。三个动作均保留 `aria-label`、
  `title`；
- 最后一组也显示同一结果列表，并在列表顶部附加整卷完成汇总、积分反馈与返回试卷列表
  入口，避免最后一组退回简单统计页。

本修订不改变判题、自评、错题本、发分与分段会话规则。

### 5.5 每组练习记录（2026-12-03 修订）

分段练习的整卷会话仍是续做、进度和整卷积分的唯一父会话；练习记录则按“完成一次
下发的题组”另存为不可变批次记录：

- 每完成当前页面上的 1 / 2 / 3 道原卷题（同一题号的小问仍算一道），新增一条
  「分段练习：卷名 · 第 X–Y 题」记录；
- 记录保存该批全部 `questionId`、完成时间，以及按原卷题号组统计的题数/正确数/
  无参考答案数；
- 点进记录只回放该批题目，不混入同卷其它批次；
- 同一父会话 + 同一批 `questionId` 只允许一条记录，重复上报幂等；
- 练习记录列表不再把分段练习父会话当成独立记录；父会话只负责整卷状态与积分；
- 批次记录写入失败不得阻断答题，结果页提供“保存本组记录”重试入口。

记录表不复制答案正文，详情仍按 `session_id + question_ids` 回查
`special_answer_records`，避免答案双写漂移。

## 6. 数据模型

### 6.1 复用作答历史

分段练习的一次完整尝试 = `special_practice_sessions` 的一行。

该行仍是父会话；每个已下发题组另写一行 `paper_practice_batch_records`，
只保存批次身份与稳定统计，不复制逐题答案。

不按“每个 1/2/3 题小组”建会话；整张卷的一次分段尝试始终复用同一会话，
所有题目写入现有 `special_answer_records`。这样：

- 进度可由作答行推导；
- 练习记录沿用现有专项历史；
- 判题、自评、错题本和解析继续走单一路径；
- 整卷完成发分只需要一个稳定会话。

### 6.2 字段与枚举

`special_practice_sessions` 新增：

```sql
paper_id BIGINT DEFAULT NULL,
paper_batch_size TINYINT DEFAULT NULL,
```

约束与索引：

- `paper_id` 可空，普通专项历史行保持 `NULL`；
- 数学分段练习写对应 `exam_papers.id`；
- `paper_id` 有意不对 `exam_papers` 建外键：试卷内容重灌或删除时，历史练习记录
  仍须保留；练习页发现试卷已不可用时只拒绝继续，不删除历史；
- 新增 `KEY idx_sps_student_paper (student_id, paper_id, started_at)`；
- `paper_batch_size` 只允许 1 / 2 / 3，服务层校验；非分段练习行保持 `NULL`。

新增 module：

- `math_paper_practice`
- `physics_paper_practice`

新增错题来源：

- `paper_practice`

`paper_practice` 归入家长端训练轨，并纳入
`main_error_books.source` 的来源分区测试。

### 6.3 会话 UID

服务端生成稳定 UID，客户端不得自造。

同一学生同一试卷允许存在多次尝试。创建新尝试时使用服务端拼出的唯一 UID：

```text
paper-practice:<studentId>:<paperId>:<attemptNo>
```

同一时刻只续用最近一条 `completed_at IS NULL` 的会话；并发开始请求以
`special_practice_sessions.session_uid` 唯一键收敛，不能创建两条当前进行中会话。

## 7. 后端服务边界

新增 `PaperPracticeService` / 数据访问方法，职责仅包括：

1. 校验学科只允许数学、物理；
2. 加载试卷当前可考题并分组；
3. 创建、查找、恢复分段练习会话；
4. 计算整卷进度与下一组；
5. 调整后续题量；
6. 校验整卷完成并触发发分。

判题仍由 `TrainingService` + `JudgeCoreService` 完成，但新增
`source='paper_practice'`，且服务端必须按 `sessionUid` 校验：

- 会话存在且属于当前学生；
- 会话 module 为 `math_paper_practice` / `physics_paper_practice`；
- 会话有 `paper_id`；
- 请求中的 `subjectId` 与会话一致；
- `questionId` 确实属于该试卷当前可考题。

缺少任一项均拒绝，不能只凭客户端传入的 `source` 或 `sessionUid` 判任意题。

写入 `special_answer_records` 时，session module 必须使用分段练习的 module，
不能复用 `targetedSessionModule(subjectId)` 写成普通专项。

## 8. API 设计

全部端点位于 `api/training`，仅 student JWT。

### 8.1 批量状态

`GET /api/training/paper-practice/status?subjectId=1|4`

响应：

```json
{
  "items": [
    {
      "paperId": 12,
      "status": "not_started",
      "completedQuestionCount": 0,
      "totalQuestionCount": 43
    },
    {
      "paperId": 13,
      "status": "in_progress",
      "sessionId": 88,
      "completedQuestionCount": 12,
      "totalQuestionCount": 40
    },
    {
      "paperId": 14,
      "status": "completed",
      "sessionId": 91,
      "completedQuestionCount": 35,
      "totalQuestionCount": 35
    }
  ]
}
```

`status` 只允许 `not_started | in_progress | completed`。以该学生该试卷最近一次
分段练习会话为准；存在未完成会话时优先返回未完成会话。

### 8.2 开始或续做

`POST /api/training/paper-practice/start`

请求：

```json
{ "paperId": 12, "batchSize": 2 }
```

行为：

- 有未完成会话：复用并更新 `paper_batch_size`；
- 无未完成会话：创建新尝试；
- 校验试卷存在且学科为数学/物理；
- 返回会话 id，页面再通过 session 端点取下一组。

响应：

```json
{ "sessionId": 88 }
```

### 8.3 读取会话与下一组

`GET /api/training/paper-practice/sessions/:id`

响应：

```json
{
  "sessionId": 88,
  "paperId": 12,
  "paperTitle": "2025 海淀一模",
  "subjectId": 1,
  "status": "in_progress",
  "batchSize": 2,
  "completedQuestionCount": 12,
  "totalQuestionCount": 43,
  "questions": [],
  "needsCompletion": false
}
```

- `questions` 只含下一组未完成原卷题号组的小问行；
- 题面字段与考试 session 白名单一致，不含答案、解析、对错；
- 全部题组已完成但会话尚未结算时，`status='in_progress'`、
  `questions=[]`、`needsCompletion=true`；前端立即调用完成端点；
- 已结算：`status='completed'`，返回完成汇总。

### 8.4 调整题量

`PATCH /api/training/paper-practice/sessions/:id`

请求：

```json
{ "batchSize": 3 }
```

仅允许正整数 1 / 2 / 3，只影响后续未下发的题组。状态迁移类 PATCH 返回 200。

### 8.5 完成整卷

`POST /api/training/paper-practice/sessions/:id/complete`

显式 `@HttpCode(200)`。

行为：

- 校验会话归属、状态和全部题组完成；
- 未全部完成：409，不完成、不发分；
- 完成：置 `completed_at`，按学科使用现有
  `paperTaskCode(subjectId)` 发一次“一套卷”积分；
- 幂等：重复调用返回已完成结果，`pointsAwarded=0`，不重复入账。

响应：

```json
{
  "completed": true,
  "summary": {
    "completedQuestionCount": 43,
    "totalQuestionCount": 43,
    "objectiveCorrectCount": 25,
    "objectiveTotalCount": 40,
    "selfAssessmentCount": 2,
    "unscoredCount": 1
  },
  "points": {
    "pointsAwarded": 50,
    "balance": 320,
    "totalEarned": 780,
    "levelUp": null
  }
}
```

完成状态与积分解耦：全部题组完成后，完成状态不回滚；积分发送失败时返回
积分失败/缺省状态。再次调用完成端点时，即使会话已 `completed`，仍须用同一
幂等键尝试补发，不得因为会话已 completed 而永久丢分；幂等命中时本次
`pointsAwarded=0`。

### 8.6 判题与自评

继续使用：

- `POST /api/training/judge`
- `POST /api/training/self-assess`

将 `source` 白名单扩展为：

```text
targeted | error_practice | paper_practice
```

前端只传 `sessionUid`、`questionId`、作答与本题在原卷组内的顺序；试卷标题、
整卷题数、题单与来源会话一律由服务端根据 `sessionUid` 加载。后端对
`paper_practice` 做第 7 节的全部归属校验，不信任客户端题单。

## 9. 发分口径

- 小组完成不发分。
- 整卷首次完成发一次该学科现有 paper 任务：
  - 数学：`math_paper`
  - 物理：`physics_paper`
- 档位：`default`
- 幂等键：`paper-practice:<studentId>:<paperId>`
- 同一学生同一张卷后续分段重练不再发分。
- 原整卷模拟仍使用 `paper:<examSessionId>`，规则不变。

## 10. 错题、记录与埋点

### 10.1 错题本

- 判错写 `main_error_books`，`source='paper_practice'`，
  `source_ref_id=special_practice_sessions.id`；
- 答对继续走既有未清错题清零；
- 无参考答案题不判错、不入错题本；
- 家长端训练轨包含 `paper_practice`；
- 错题练习可正常拉取、重做和清零。

### 10.2 练习记录

- 整张卷的一次分段尝试显示为一条专项练习记录；
- 标题为 `分段练习：<试卷标题>`；
- 详情可回放已作答小问与结果；
- 未作答行不创建占位历史，进度由会话与已答行计算。

### 10.3 埋点

- `answer_submitted` 的 module 归入现有 `training_targeted`，不新增 analytics
  module 白名单值；
- 专项判题、自评、错题清零、积分事件沿用现有服务端权威埋点；
- 埋点失败不得影响开始、判题、保存或完成。

## 11. 前端实现边界

### 11.1 路由

新增：

```text
/student/training/paper-practice/run/:sessionId?subjectId=1|4
```

`RequireRole student`，全屏沉浸层，独立于共享 Layout。

### 11.2 页面

- `ExamListPage`：增加模式选择、题量选择、分段进度展示；
- 新建 `PaperPracticeRunPage`：复用 `QuestionRunner`、即时结果、自评、
  草稿、提示、解析与积分反馈；
- 不修改 `ExamRunPage` 的倒计时、交卷或自动收卷；
- 不把分段状态塞进 `exam:session` 的 sessionStorage 交接，刷新统一走服务端恢复。

### 11.3 UI 约束

- 无 emoji，图标使用线性 SVG；
- 沿用训练轨现有主题、字号和响应式规则；
- 页面只显示当前进度、题量、题号、操作和必要状态；
- 不显示“微专题”等内部术语。

## 12. 文档同步

实现时必须同步：

- `docs/K12智学系统-产品需求文档.md` §6.3：
  - 训练轨新增分段练习能力；
  - 明确仅数学、物理；
  - 明确与整卷模拟、错题本、积分的关系；
- `docs/API接口与数据流设计文档.md`：
  - §4.18 Training 增加 5 个分段练习端点及 source 扩展；
  - 新增分段练习数据流；
- `docs/api/openapi.yaml`：
  - 收录同名 5 个 MVP 端点、schema 与 source 枚举；
- 新增 `docs/constraints/试卷分段练习.md`，登记“分段练习不复用限时考试”、
  “同原卷题号小问不拆”和积分一次性口径，并更新根 `AGENTS.md` 的主题约束索引；
- `tools/db/schema.sql` 与幂等迁移同步，新增列/索引进入 schema；
- 若 API 路径或响应结构有调整，API 文档与 OpenAPI 必须同批更新。

## 13. 测试与验收

### 13.1 后端

- 只允许 `subjectId=1|4`；其他学科返回 400。
- 试卷不存在、学科不匹配返回 404/400。
- 1 / 2 / 3 档均按原卷题号组切分，同题小问不拆。
- 同组全部小问完成后，进度只加 1。
- 中断后下一次返回第一组未完成题。
- 自评未确认时该题不算完成。
- 无参考答案题提交后算完成，但不入错题本。
- 判题网络失败不写完成状态。
- `paper_practice` 只能判本会话对应试卷中的题（IDOR 守卫）。
- 普通专项 / 错题练习 / 整卷考试回归不受影响。
- 错题来源分区测试覆盖 `paper_practice`。
- 完成端点校验全部题组，重复调用幂等。
- 积分按学生 + 试卷只发一次；发分失败可重试。
- 数据库迁移重复执行幂等。

### 13.2 前端渲染测试

- 数学、物理显示分段入口；其他学科不显示。
- 模式弹层与题量档切换。
- 列表进度与“继续/已完成”状态。
- 原卷题号标题在同题小问场景正确。
- 每题即时结果、自评、无参考答案提示。
- 组完成页的“继续下一组 / 今天到这里”。
- 刷新、返回、跨天恢复不丢进度。
- 整卷完成汇总与积分反馈。
- `afterEach(cleanup)` 等现有测试约定全部满足。

### 13.3 手工验收

1. 数学 40+ 题真题卷选择“每次 1 题”，做 1 题退出，重新进入仍从第 2 题开始。
2. 改为每次 3 题，确认下一组按原卷顺序出现。
3. 物理含同一题号多个小问的题目，整组同批出现且只增加 1 题进度。
4. 物理主观题提交后完成自评，退出再进入不重复要求自评。
5. 无参考答案题提交后显示不可判提示，整卷仍可继续完成。
6. 完成整卷只发一次积分；再次重练不重复发分。
7. 原有整卷模拟的倒计时、退出提示、自动交卷和结果页无回归。

## 14. 实施顺序

1. DB 幂等迁移 + `schema.sql` 同步。
2. 后端题组计算、会话与状态端点。
3. 判题/自评 source 扩展及试卷归属校验。
4. 完成校验、积分幂等与错题来源接入。
5. 前端试卷模式入口和进度展示。
6. `PaperPracticeRunPage` 与小组流程。
7. API 文档、OpenAPI、PRD、约束文档同步。
8. 后端、前端、数据库对账与手工验收。
