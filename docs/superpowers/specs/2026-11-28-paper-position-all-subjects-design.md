# 试卷题号专项练习开放到其它学科 — 设计

> **日期**：2026-11-28
> **状态**：与用户确认了范围与入口策略（§3），本文待用户审阅后转 writing-plans。
> **范围锚点**：训练轨专项练习的第三种选题方式「试卷题号」从数学扩展到语文 / 英语 / 物理 / 化学 / 道德与法治。
> **上游**：`2026-11-18-paper-position-targeted-practice-design.md`（数学首版）；本文只描述跨学科开放，不推翻首版的抽题口径。

---

## 1. 背景

数学已在 2026-11-18 上线「试卷题号」：按 年级 + 学期 + 题号 从同范围全部试卷抽同类题。学生用它练中考卷的固定题位（24 题圆综、26 题代几、28 题新定义）。

其它学科的专项练习目前只有「知识点」一种方式，无法表达「我要练语文卷第 12 题这种题 / 物理卷第 25 题这种题」。

用户要求：**把按题号练习开放到除数学外的其它学科，并尽量复用同一个组件**。

## 2. 现状核查（2026-11-28 实测，勿凭记忆）

### 2.1 代码层

| 事实 | 位置 |
|---|---|
| 抽题三池、会话、判题、积分、错题本、练习记录**全部按 `subjectId` 参数化**，没有数学分支 | `training.service.ts:1029-1150`、`questions.repo.ts:337-542` |
| `PaperPositionPanel` 全文**没有 subjectId / 数学判断**，已是纯展示组件 | `apps/web/src/pages/student/training/PaperPositionPanel.tsx` |
| 数学专属只剩 3 处：前端入口判断、后端控制器校验、服务层校验 | 见 §5 |
| 各科专项任务码 / 会话 module 已有映射 | `apps/server/src/common/subject-config.ts:15-62` |
| 各科已有 `*_targeted` 积分档位（1/2/3/5/10，非数学无 2 题档） | `point_rules` 实测 |

**结论**：不需要新组件、新表、新端点。真正要改的是「入口只对数学开」这道门。

### 2.2 数据层

| 学科 | 卷数 | 在架有答案题 | 每个题号可练 | 年级 / 学期 |
|---|---|---|---|---|
| 数学 | 100 | 1392 | 41–55 | 初二上 / 初三上下 |
| 语文 | 41 | 381 | 9–20 | 仅初三上下 |
| 物理 | 16 | 160 | 1–6 | 仅初三上下 |
| 化学 | 2 | 75 | 2（第 38 题 1 道） | 仅初三下 |
| 英语 | 3 | 70 | 2 | 仅初三上下 |
| 道德与法治 | 3 | 30 | 1 | 仅初三上 |
| 生物 / 历史 / 地理 | 0 | — | — | 训练轨未开放 |

- 所有学科的 `exam_papers.semester` 都已是 `first` / `second`，不需要学期归一。
- 语文 / 英语的题中材料在题干下方，物理 / 化学 / 道法的题前材料在题干上方——现有 `materialPositionFor` 已按学科处理，作答页无需改动。
- 语文非客观题走自评、英语只 `short_answer/proof` 自评、物理 / 化学 / 道法先精确比对再自评——都是既有专项链路，按题号开练直接复用。

## 3. 用户裁决记录（实现时勿推翻）

| # | 议题 | 裁决 |
|---|---|---|
| 1 | 开放范围 | **语文 / 英语 / 物理 / 化学 / 道法 5 科一起开**，生物 / 历史 / 地理 不开（训练轨未开放、无试卷） |
| 2 | 入口策略 | **总是显示「试卷题号」入口**；所在年级无试卷、可练题不足时用现有空态说明，不额外查一次接口隐藏入口 |
| 3 | 复用方式 | **复用现有 `PaperPositionPanel` 与 paper 状态机**，不抽新的页面级组件（状态机与知识点模式共用 tier/mode/并发守卫，拆开只会复制） |
| 4 | 中考模型 | 仍是数学专属，其它科只显示「知识点 / 试卷题号」两个 Chip |

## 4. 范围

### 4.1 本期做

- 后端去掉「试卷题号仅支持数学」的两道校验，改为按 `subjectId` 查库、数据为空则返回空选项。
- 前端专项配置页的模式 Chip 由学科能力位驱动：数学三选，其它五科二选。
- 错误文案去数学化（家长未开启档位时不再说「数学」）。
- 测试与 API 文档同步。

### 4.2 本期不做

- 不新增表 / 列 / 端点 / 迁移。
- 不新增组件；不重写 paper 状态机。
- 不改抽题三池顺序、判题口径、积分规则、错题本、练习记录结构。
- 不给其它学科加「中考模型」模式。
- 不做「按题号生成同类新题」（LLM 变式）。
- 不补非数学的初二 / 初一试卷（数据归数据管线，不在本期）。
- 不动本机既有服务与数据库数据。

## 5. 设计

### 5.1 后端

| # | 位置 | 现状 | 改为 |
|---|---|---|---|
| B1 | `apps/server/src/modules/training/training.controller.ts:241-243` | `dto.subjectId !== SUBJECT_MATH` → 400「试卷题号仅支持数学」 | 删除该判断。保留：`paperQuestionNo/grade/semester` 必须同现、`semester` 仅 `first|second`、`type` 必须为 null |
| B2 | `apps/server/src/modules/training/training.service.ts:884-886` | `resolvePaperOption` 同一道数学校验 | 删除该判断。其余参数校验与选项聚合逻辑不变 |
| B3 | `apps/server/src/modules/training/training.controller.ts:268-270` | `家长未开启数学专项档位` | `家长未开启本学科专项档位`（不新增学科名映射） |
| B4 | `apps/server/src/common/subject-config.ts` | 任务码 / module 映射已覆盖 6 科 | 不改 |

**接口行为变化（无新端点）**

`GET /api/training/paper-positions?subjectId=N[&grade=&semester=]`

- `subjectId` 不再限 1。选项查询按 `p.subject_id = ?`，某学科无卷时返回 `options: []`、`positions: []`，**不再 400**。
- 传了 `grade+semester` 但该组合无卷时，仍返回 400「该年级学期暂无试卷」（现有行为，保留）。
- 题号清单仍以该年级学期的卷面题数众数为上限，缺题补 `total=0`。

`POST /api/training/targeted/start`（`paperQuestionNo` 模式）

- `subjectId` 不再限 1；三池抽题按 `subject_id/grade/semester/question_no` 过滤，SQL 已参数化。
- 会话 `task_code=targetedTaskCode(subjectId)`、`module=targetedSessionModule(subjectId)`、`ref_type='paper_position'`、`ref_id=题号`，全部沿用。
- 题数不足仍 400「该题号可练题数不足（当前 N 题）」。

### 5.2 前端

| # | 位置 | 改为 |
|---|---|---|
| F1 | `apps/web/src/subjectConfig.ts` | `TrainingSubjectConfig` 增加 `targetedModes: readonly ('kp' \| 'model' \| 'paper')[]`：数学 `['kp','model','paper']`，其它五科 `['kp','paper']` |
| F2 | `apps/web/src/pages/student/training/TargetedConfigPage.tsx:526-532` | 渲染条件由 `subjectId === SUBJECT_MATH` 改为 `targetedModes.length > 1`，Chip 由数组遍历生成 |
| F3 | 同上 `mode` 状态 | 类型保持 `'kp' \| 'model' \| 'paper'`；学科切换时仍回 `kp`（现有 effect 不动） |
| F4 | `PaperPositionPanel.tsx` | **不改**。各科共用同一份组件与状态机 |
| F5 | 空态文案 | **不新增**。无卷显示现有「暂无可用试卷。」；全题号 0 显示「该年级学期暂无可练题目。」；无可用档位显示「家长未开启可用题量档位，暂不能开练。」 |

### 5.3 数据流（以语文为例）

1. 学生进「语文 · 专项练习」→ 点「试卷题号」Chip → 前端拉 `GET /training/paper-positions?subjectId=2`。
2. 默认选中第一个年级/学期（目前只有初三上/下）→ 再拉题号清单。
3. 选第 12 题、选 3 题档 → `POST /training/targeted/start` 带 `subjectId=2, grade, semester, paperQuestionNo=12, count=3`。
4. 后端三池抽题（未做 → 未清错 → 做过最久），建 `training_sessions(task_code='cn_targeted', ref_type='paper_position', ref_id=12)`。
5. 作答页复用现有 `TargetedRunPage`：语文主观题自评、选择题自动判；完成后按 `cn_targeted` 档位发分，练习记录落 `cn_targeted`。

## 6. 边界与已知限制（对用户可见）

| 情况 | 表现 |
|---|---|
| 初二学生进语文/英语/物理/化学/道法的试卷题号 | 选项列出该科全部年级（目前只有初三上下），可直接练初三卷；只有该科完全无卷时才显示「暂无可用试卷。」 |
| 英语 / 化学 / 道法每题号只有 1–2 道 | 只显示 ≤ 可练数的档位；家长只开了 3/5 题时显示「家长未开启可用题量档位」 |
| 语文个别题号（如第 29 题）无可用题 | 该题号 `total=0`，置灰显示「暂无」 |
| 题号只近似同题型 | 与数学一致：同一题号在不同卷里题型可能不同，产品口径已接受 |
| 语文作文 / 无答案题 | 抽题池要求 `answer <> ''`，无答案题不进池 |

## 7. 测试

### 7.1 后端

- `training.service.test.ts:608`：删除「非数学 `listPaperPositions(7, 2)` 抛『试卷题号仅支持数学』」断言，改为「`subjectId=2` 不再 400，按 mock 的选项正常返回」；另加一条「选项为空时返回空 options / positions」。
- 新增：语文 `listPaperPositions(学号, 2, '初三', 'first')` 返回非空选项与题号；
- 新增：语文 `startTargetedPractice({subjectId:2, paperPosition:{...}, count:1})` 抽题成功，`training_sessions.create` 收到 `task_code='cn_targeted'`、`ref_type='paper_position'`、`ref_id=题号`；
- 保留：数学原有纸面题号测试全绿（回归）。

### 7.2 前端

- `TargetedConfigPage.test.tsx:705`：改为「非数学显示 知识点/试卷题号 两个 Chip，不显示中考模型」。
- 新增：切到试卷题号后仍按 `subjectId` 拉选项（用语文断言请求参数）。
- `PaperPositionPanel` 现有测试不改（组件未变）。

### 7.3 手工冒烟（一条命令外的人工步骤）

- 语文初三学生：专项练习 → 试卷题号 → 第 12 题 → 3 题档 → 作答 → 完成，检查练习记录落「语文专项」且发分。
- 初二学生：进入语文试卷题号，确认能看到初三上下选项并可开练（与数学同口径，不按学生年级过滤），不报错。

## 8. 文档影响

- `docs/API接口与数据流设计文档.md` §4.18 / §5.20：删「仅数学」「试卷题号仅支持数学」，补「支持学科：1/2/3/4/5/9」。
- `docs/api/openapi.yaml`：`subjectId` 描述同步；无路径 / 响应结构变化，不需要新增 schema。
- `tools/db/schema.sql` 的 `training_sessions.ref_type` 注释当前只写 `question|model`，补 `paper_position`（注释级，无 DDL 变更）。
- 新增本 spec 与对应 plan。

## 9. 关键不变量

1. 数学现有行为与测试**零变化**（除错误文案通用化）。
2. 所有学科共用 `PaperPositionPanel` + `TargetedConfigPage` 的 paper 状态机，**不复制第二份**。
3. 不新增任何表 / 列 / 端点 / 迁移。
4. 抽题三池顺序、判题分层、积分档位、错题清零、练习记录口径全部不动。
