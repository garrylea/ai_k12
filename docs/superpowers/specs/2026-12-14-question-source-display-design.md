# 非真题训练题统一显示来源

## 背景

用户反馈：做数学错题时每道题都不显示来源，要求除「真题考试」外所有专项训练用的题（含错题）都显示来源。

排查结论：不是渲染能力缺失，而是**数据链路断点**。

1. 所有训练作答页共用 `QuestionRunner`，它本来就会在题干下方渲染来源行（`apps/web/src/components/business/answer/QuestionRunner.tsx:737-747`）：`来源：{formatQuestionSource(q.source)} · {formatPaperQuestionNo(q.questionNo, q.subNo)}`，`data-testid="question-source"`。自评视图另有一处同款渲染（`:557-566`），但该分支在本次四页均传 `deferSelfAssess` 而休眠（见「边界」）。
2. 但以下四条路径在把题交给 `QuestionRunner` 时没传来源字段：
   - 错题重练 `ErrorPracticeRunPage.tsx:125-134`（只传 `n/text/type/options`）；打印复用同一数组（`:344`、`:428`），所以打印也没有。
   - 补偿练习 `RemediationRunPage.tsx:112-123`、变式练习 `VariationRunPage.tsx:111-124`（同样只传四个字段）。
   - 练习记录「重做/同类型」：后端白名单 `HistoryRunQuestion`（`history-practice.service.ts:18-25`）不含来源字段，前端虽经 `TargetedRunPage.tsx:170-185` 可渲染，但拿不到数据。
   - 试卷分段练习 `PaperPracticeRunPage.tsx:192-205` 已有 `questionNo/subNo`，但缺 `source`。
3. 更根本的是错题接口返回错字段：`GET /api/training/error-book` 的 `source` 是 `main_error_books.source`（20 字符渠道码 `practice`/`freeform`，`main-error-books.repo.ts:327`），**不是** `questions.source`（卷名），也没有试卷题号。即使前端直接填 `e.source`，也只能显示「练习录入/答疑录入」，不是卷子出处。
4. 正常路径：知识点/中考模型/题型/试卷题号专项（`TargetedRunPage.tsx:170-185`）、精选题单（`featured-question-run.mapper.ts:31-32`）已正确传 `source/questionNo/subNo`，不改。真题考试刻意只显示整卷标题（`ExamRunPage.tsx:300-304`），按要求不改。

## 目标与口径

四条路径的所有题目都显示来源行，格式与专项练习完全一致：

```
来源：2025 海淀初三（上）期中 · 试卷第 3 题
来源：答疑录入
```

| 数据情况 | 来源行 |
|---|---|
| `q.source` 是卷名（绝大多数） | `来源：<卷名>`；有题号时追加 ` · 试卷第 N 题`（小问为 `试卷第 N 题(k)`） |
| `q.source` 是渠道串（`auxiliary`/`freeform`/`practice`/`remediation`/`variation`） | 映射为中文标签，见下表；有题号同样追加 |
| `q.source` 为空但错题本 `source` 有值 | 退回错题本渠道标签（必须走映射表，见下） |
| 两者都为空 | 不渲染来源行；此为数据缺口，按「测试」第 6 条验收 |

渠道标签沿用 `apps/web/src/utils/questionSource.ts:5-15`，需补齐两套 vocabulary（共 12 个标签）：

- `questions.source` 渠道 7 种：`auxiliary→专项补充题`、`freeform→答疑录入`、`freeform_figure→答疑录入`、`practice→练习录入`、`remediation→补偿练习`、`variation→变式练习`（`variation-generator.service.ts:134`）、`history_practice→同类型练习生成`（`history-practice.service.ts:197`）。后两种当前未登记会原样显示英文。
- 错题本 `source` 8 种（`parent-insights.repo.ts:104-113`）：`practice`、`auxiliary`、`freeform` 与上面重名，另加 `discuss→主线讨论`、`exam→真题考试`、`targeted→专项练习`、`error_practice→错题重练`、`paper_practice→试卷分段练习`。这些是 `q.source` 为空时兜底会用到的，不补就会显示「来源：discuss」这类内部术语（违反 CLAUDE.md UI 规则 9）。

范围：错题重练、补偿练习、变式练习、练习记录「重做/同类型」、试卷分段练习。真题考试、已正常的专项/精选题单均不动。

## 数据契约

所有响应 DTO 均为 plain interface、无 class-validator 管线（`error-book-query.dto.ts:4` 注释、`response.interceptor.ts:16-28`），因此只改 interface + mapper + SELECT，无需装饰器。

### 后端（逐端点）

| 端点 | 新增字段 | 来源 |
|---|---|---|
| `GET /api/training/error-book`（`training.controller.ts:56`，service `training.service.ts:186-215`） | `questionSource: string \| null`、`questionNo: number \| null` | SELECT 加 `q.source AS question_source` 与 `${PAPER_QUESTION_NO_SQL} AS question_no`（`main-error-books.repo.ts:324-335` 已有 `LEFT JOIN questions q`，别名可直接用；该 repo 惯用 snake_case 别名），service mapper 赋给 `questionSource`/`questionNo`。**保留原 `source` 字段**（`meb.source` 渠道码，驱动前端「做题」标签），不得复用其名。 |
| `GET /api/training/remediation/questions`（`remediation.controller.ts:44`，service `remediation.service.ts:198-236`） | `source: string \| null`、`questionNo: number \| null` | `questions.repo.ts:892-900` `findByIds` 改为 `SELECT q.*, ${PAPER_QUESTION_NO_SQL} AS question_no FROM questions q ...`；`RemediationQuestionDto`（`:43-48`）与 mapper（`:224-233`）补两字段。 |
| `GET /api/training/variations/me`（`variation.controller.ts:19`，service `variation.service.ts:64-95`） | `source`、`questionNo` | 同样走 `findByIds`；`VariationItemDto`（`:13-22`）与 mapper（`:81-93`）补两字段。 |
| `POST /api/student/practice-history/{source}/{sessionId}/questions/{questionId}/redo`（`practice-history.controller.ts:69`）与 `.../similar`（`:90`） | `HistoryRunQuestion` 加 `source: string \| null`、`questionNo: number \| null` | `toRunQuestion`（`history-practice.service.ts:251-263`）入参加 `source`、`question_no` 并输出。redo 的 `findById`（`questions.repo.ts:193-199`）加 `q` 别名 + `${PAPER_QUESTION_NO_SQL} AS question_no`；similar 的 `findRandomByKpTypeDifficulty`（`:835-888`，已有 `q` 别名、`pool.query`）SELECT 加同表达式。 |
| `GET /api/training/paper-practice/sessions/:id`（`paper-practice.controller.ts:64`，service `paper-practice.service.ts:129`, mapper `:65-77`） | `source: string \| null` | `paper-practice.repo.ts:56-69` 的 SELECT 加 `q.source AS source`（别名 `q` 已存在）。**题号不重算**：已有 `pq.question_no AS questionNo`，对整卷抽题它就是权威值；`PaperPracticeQuestionRow`（`paper-practice.logic.ts:1-12`）与 `PaperPracticeQuestionDto`（`dto/paper-practice.dto.ts:6-16`）补 `source`。 |

### 前端

- `apps/web/src/services/api.ts`
  - `TrainingErrorBookEntry`（`:1374-1393`）加 `questionSource: string | null`、`questionNo: number | null`；原 `source` 注释保留渠道语义。
  - `RemediationQuestion`（`:1878-1883`）、`TrainingVariationItem`（`:1936-1944`）加 `source?`、`questionNo?`。
  - `PaperPracticeQuestion`（`:2671`）由 `= ExamQuestion` 改为 `= ExamQuestion & { source?: string | null }`；**不改 `ExamQuestion`**（真题考试契约保持原样）。
  - `TargetedPracticeQuestion`（`:1697-1714`）已含 `source/questionNo/subNo`，不改。
- `RunnerQuestion`（`components/business/answer/types.ts:5-25`）已含三字段，不改。
- `apps/web/src/utils/questionSource.ts`：`SOURCE_LABELS` 补齐上面两套 vocabulary（共 12 个标签），并更新第 3 行注释里枚举的渠道串。
- 四个页面的 `RunnerQuestion[]` map 补字段：
  - `ErrorPracticeRunPage.tsx:125-134`：`source: e.questionSource || e.source`、`questionNo: e.questionNo ?? undefined`。打印自动跟随。
  - `RemediationRunPage.tsx:112-123`、`VariationRunPage.tsx:111-124`：`source: e.source ?? undefined`、`questionNo: e.questionNo ?? undefined`。
  - `PaperPracticeRunPage.tsx:192-205`：仅补 `source: e.source ?? undefined`（`questionNo/subNo` 已有；页面题目类型按上面改后的 `PaperPracticeQuestion` 取）。
- `PracticeHistoryDetailPage.tsx`：**不改**。其 `handleRedo`/`handleSimilar`（`:518-554`）把 `res.questions` 原样写入 sessionStorage，`TargetedRunPage.tsx:125-127` 解析后按 `:170-185` 映射；后端补字段后来源行自动出现。

## 边界与错误处理

- `PAPER_QUESTION_NO_SQL`（`questions.repo.ts:20-26`）已处理：多卷题优先 `questions.source` 对应卷、老数据退回 `group_order`、无卷来源返回 NULL。所有新增题号一律复用，不另写推导逻辑。
- `q.source` 为空（题有效但未带卷名/渠道串）时前端退回 `e.source`（`meb.source`）。`question_id IS NULL` 的孤儿错题在 `ErrorPracticePage.tsx:198` 被禁选、且 `answerable` 要求 `q.id IS NOT NULL`（`main-error-books.repo.ts:328`），到不了错题重练页，无需为其设计展示。
- 本次四页均传 `deferSelfAssess`（`ErrorPracticeRunPage.tsx:349` 等），`inlineSelfAssess`（`QuestionRunner.tsx:316`）在此恒为 false；自评在结果页 `AnswerResultList`，本次不改。字段仍经 `selfAssess.question = q` 自动可达，无需额外映射。
- `findById`/`findByIds` 是共享查询（判题、补偿/变式生成、精选题单等约十处调用）：新增 `PAPER_QUESTION_NO_SQL` 子查询只加列、不改谓词/参数顺序、无新增占位符，但会给这些热路径增加一次关联子查询开销；实现时确认没有调用方或单测对返回行做严格形状比对。
- `questions.repo.ts` 三处 SELECT 改动只新增列，不改变谓词、排序、参数顺序；`findRandomByKpTypeDifficulty` 继续用 `pool.query`（`LIMIT ?` 不能用 `execute`，CLAUDE.md 硬约束）。
- 「做题」标签逻辑继续读错题本 `source`，本次新字段不得覆盖它。
- 不新增接口、不新增表/列、不改判题与发分。

## 测试

1. 后端 repo：`main-error-books.repo.test.ts` 断言返回 `questionSource`（来自 `q.source`）与 `questionNo`，且 `source` 仍是渠道码；`paper-practice.repo.test.ts` 断言 `source` 来自 `q.source`；`questions.repo.test.ts` 为 `findById/findByIds/findRandomByKpTypeDifficulty` 补 `source` 与题号断言。
2. 后端 service：`training.service.test.ts`、`remediation.service.test.ts`、`variation.service.test.ts`、`history-practice.service.test.ts`、`paper-practice.service.test.ts` 断言新字段透传，且 `HistoryRunQuestion` 仍不含 `answer/explanation`。
3. 前端：`ErrorPracticeRunPage.test.tsx`、`RemediationRunPage.test.tsx`、`VariationRunPage.test.tsx`、`PaperPracticeRunPage.test.tsx` 各补一条 `data-testid="question-source"` 渲染断言；错题页额外断言「卷名题」显示 `试卷第 N 题`、「`questionId` 有效但 `q.source` 为空」的样本显示渠道标签；打印沿用 `apps/web/src/components/business/print/PrintPaper.test.tsx:130-159`。
4. `questionSource` 单测：补全部新标签映射断言，尤其兜底会用到的 `discuss/exam/targeted/error_practice/paper_practice` 不得原样显示为内部术语。
5. 既有 `QuestionRunner.test.tsx:1134-1152` 的来源断言回归通过。
6. 全量 `npm test`（server + web）+ 起服务冒烟：数学错题重练逐题可见来源，真题考试页仍只有整卷标题；并核对四条路径中 `source` 与 `questionSource` 全空的题数为 0，若非 0 则作为数据缺口上报、不静默放过。

## 非目标

- 不改真题考试模块，不给其逐题加来源。
- 不改知识点/模型/题型/试卷题号专项与精选题单（已正常）。
- 不改做题页 `SolvePage?redo=1`（错题本「重练」送题通道）：做题属辅线自由录入，不是专项训练；该页不用 `QuestionRunner`、来源固定为「答疑录入」，用户已裁决本次不做。
- 不新增来源展示位置（错题本列表页、结果列表 `AnswerResultList` 等本次不动）。
- 不引入新组件、新样式或新状态；显示完全复用 `QuestionRunner` 现有来源行。
