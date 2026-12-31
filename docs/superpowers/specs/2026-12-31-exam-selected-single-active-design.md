# 选题测试单场互斥与放弃重开设计（2026-12-31）

## 1. 背景

现状（2026-12-20 选题测试）：

- 选题会话按 `scope_key='selected:<升序题号>'` 隔离续考：同题号组合再次开考会**直接续考旧会话**（不重置 deadline），请求里改大的时长不生效。
- 不同题号组合会新建会话，旧会话继续计时到点自动交卷、进入练习记录；同一学生同一试卷最多允许 3 场进行中选题会话（超出 409 `code=4104`）。
- 用户场景：学生开始选题测试 → 觉得时长太短 → 退出 → 点「开始选题测试」想重开一场。现状会让旧场继续跑到点自动交卷，产生一份用户并不想要的残缺成绩与练习记录，且「同题号改时长重开」被静默当成续考。

## 2. 目标与非目标

**目标**

1. 同一学生同一试卷同一时刻**最多只有一场进行中的选题测试**（整卷模拟不受影响、与选题互不干扰）。
2. 「开始选题测试」永远表达「开新场」：若该卷有进行中的选题测试，必须先弹确认，明确告知旧场将作废；确认后旧场置为作废并新建会话（时长、题号均采用本次选择）。
3. 作废是留档记录：`exam_sessions.status='abandoned'`，不判分、不发分、不发 `exam_submitted` 埋点、不进错题本、不进练习记录、不进家长端统计、不计入「做过该题」。
4. 退出不停表保持现状（限时考试语义）；旧场作废后，另一个标签页里正在答题的旧页面被安全踢回准备页。
5. 删除「最多 3 场并行」上限与 `code=4104` 的旧语义。

**非目标**

- 不提供暂停/延长已有会话时长的能力；重开就是放弃旧场重新计时。
- 不删除或级联清理旧场的 `exam_answers` 行（保留作废记录供追溯，所有读取口径排除）。
- 不改整卷模拟与分段练习的计时/续考语义。
- 不改管理端/研究用试卷统计里对 `exam_sessions` 的全量计数。

## 3. 数据模型与仓储

### 3.1 `exam_sessions.status`

- 取值扩展为 `'in_progress' | 'submitted' | 'abandoned'`。
- 现有列 `status VARCHAR(20) NOT NULL DEFAULT 'in_progress'` 容量足够，**不需要迁移，不需要改 `tools/db/schema.sql` 的 DDL**；只更新 `apps/server/src/database/repositories/exam-sessions.repo.ts` 中 `ExamSessionRow.status` 注释。
- 作废行：`status='abandoned'`、`submitted_at` 保持 `NULL`、`updated_at` 由列级 `ON UPDATE CURRENT_TIMESTAMP(3)` 自动更新；`exam_answers` 行保留。

### 3.2 仓储方法（`exam-sessions.repo.ts`）

- 新增 `findAnyInProgressSelected(studentId, paperId): Promise<ExamSessionRow | null>`
  - SQL：`SELECT * FROM exam_sessions WHERE student_id = ? AND paper_id = ? AND status = 'in_progress' AND scope_key LIKE 'selected:%' ORDER BY started_at DESC, id DESC LIMIT 1`
  - 不限制 `deadline_at`（含已过期但尚未收卷的 `in_progress` 行）。
- 新增 `abandonInProgressSelected(studentId, paperId): Promise<number>`
  - SQL：`UPDATE exam_sessions SET status = 'abandoned' WHERE student_id = ? AND paper_id = ? AND status = 'in_progress' AND scope_key LIKE 'selected:%'`
  - 返回 `affectedRows`；一条语句把该生该卷所有 `in_progress` 选题会话（含历史遗留的多场并行、含已过期未收卷的）全部作废；整卷会话（`scope_key='full'`）不受影响。
  - 条件里的 `status = 'in_progress'` 保证与收卷路径互斥：若某行已被 `markSubmitted` 抢先迁移为 `submitted`，本次不会覆盖。
- 删除 `countActiveSelectedSessions`（3 场上限移除后无调用方）。
- `markSubmitted`、`findInProgressByStudentPaper`、`listInProgressByStudentPaper`、定时收卷扫描 `findExpiredInProgressSessions` 均保持只筛 `status='in_progress'`，天然忽略 `abandoned`。

## 4. API 变更

错误码补充：

| code | HTTP | 含义 | message |
|---|---|---|---|
| 4104 | 409 | 本卷已有进行中的选题测试，需确认放弃后才能开新场（旧「3 场上限」语义废止） | `本卷存在进行中的选题测试，请确认放弃后再开始新测试` |
| 4105 | 409 | 会话已被放弃 | 见各端点 |

### 4.1 `POST /api/exams/sessions`

请求体新增字段：

```ts
{
  paperId: number;
  durationMinutes: number;
  judgeConsent?: 'allowed' | 'denied';
  questionNos?: number[];
  abandonInProgress?: boolean; // 新增，缺省/false
}
```

校验（在**任何写操作之前**完成）：

- `abandonInProgress` 只接受 `undefined | boolean`，其他类型（如字符串、数字）→ 400 `abandonInProgress 须为布尔值`。
- `abandonInProgress === true` 且 `questionNos === undefined | null`（整卷请求）→ 400 `abandonInProgress 仅适用于选题测试`。
- 其余校验顺序与错误文案保持现状：试卷不存在 404；选题仅数学/物理 400；`questionNos` 非空正整数数组 400；时长 5–180 整数 400；`scope_key` 长度 > 512 400；题号不在可考题单/展开为空 400。**校验失败绝不放弃旧会话**。

整卷分支（`questionNos == null`）：逻辑完全不变（同 `scope_key='full'` 命中 `in_progress` 则续考/超时收卷，否则新建）。

选题分支（`questionNos` 非空）按以下顺序执行：

1. 完成上述全部校验，得到 `questionNos`（去重升序）、`scopeKey`、`selectedQuestions`、`questionIds`、`duration`。
2. 若 `abandonInProgress === true`：
   - 调用 `examSessionsRepo.abandonInProgressSelected(studentId, dto.paperId)`（作废旧场，不调用 `finalizeSession`、不判未作答、不发分、不写埋点）。
   - 无视同范围旧会话，直接以本次 `duration`/`scopeKey`/`questionIds`/`judgeConsent` 新建会话（deadline = now + duration）。
   - 返回新建会话响应（与现状新建响应完全同构，无 `status` 字段）。
   - 无进行中选题会话时同样正常新建（幂等，不报错）。
3. 否则（`abandonInProgress` 缺省/false）：
   - 调 `findInProgressByStudentPaper(studentId, paperId, scopeKey)`（同范围续考，**「继续」按钮与历史客户端依赖此语义**）：
     - 命中且未过期：更新 `judgeConsent`（若本次传入）并返回续考响应（deadline 不变）。
     - 命中且已过期：走现有逻辑 `finalizeSession` 后返回 `status='submitted'`（不新建），与现状一致。
   - 未命中同范围会话时，调 `examSessionsRepo.findAnyInProgressSelected(studentId, paperId)`：
     - 存在 → 409 `{ code: 4104, message: '本卷存在进行中的选题测试，请确认放弃后再开始新测试' }`，不新建、不放弃。
     - 不存在 → 新建会话并返回。
4. 删除原「`countActiveSelectedSessions >= 3` → 409 4104 上限」分支。

控制器注释同步更新：`POST sessions` 不再描述「3 场上限」。

### 4.2 `GET /api/exams/sessions/:id`

- `status='abandoned'` 时**返回 200 状态对象**（不抛错、不触发 `finalizeSession`、不读 `exam_answers`）：

```json
{
  "sessionId": 123,
  "paperId": 12,
  "scope": "selected",
  "questionNos": [1, 2],
  "paperTitle": "...",
  "status": "abandoned",
  "deadlineAt": "...",
  "remainingSeconds": 0,
  "questions": [],
  "answered": {}
}
```

- `SessionStateDto.status` 联合类型扩展为 `'in_progress' | 'submitted' | 'abandoned'`（`in_progress`/`submitted` 分支不变）。
- 归属校验（`loadOwnedSession`）先于状态判断，查他人会话仍按现状拒绝。

### 4.3 `POST /api/exams/sessions/:id/answers`

- 在 `status === 'submitted'` 检查同级增加：`status === 'abandoned'` → 409 `{ code: 4105, message: '该测试已放弃，请重新开始' }`，不保存答案、不触发后台判题。

### 4.4 `POST /api/exams/sessions/:id/submit`

- `status === 'abandoned'` → 409 `{ code: 4105, message: '该测试已放弃，请重新开始' }`；不得调用 `finalizeSession`，不得发分、写 `exam_submitted` 事件或错题本。
- 已 `submitted` 幂等返回与现有逻辑不变。

### 4.5 `GET /api/exams/sessions/:id/results`

- `status === 'abandoned'` → 409 `{ code: 4105, message: '该测试已放弃，无成绩' }`（在统一的 `status !== 'submitted'` 4103 判断之前单独拦截）。

### 4.6 `GET /api/exams/sessions/in-progress?paperId=`

- 查询与响应结构不变（只返回 `status='in_progress' AND deadline_at > NOW(3)`），作废会话不出现。
- 正常新规则下 `scope='selected'` 最多 1 条；历史遗留多场并行的未过期旧会话仍会全部列出，学生可点「继续」逐场续考或到期自动收卷。

### 4.7 定时收卷扫描

- 不变：只扫 `status='in_progress'`，`abandoned` 行不会被扫到；`markSubmitted` 仍只从 `in_progress` 迁移并返回 `affectedRows`。

## 5. 跨模块读取口径

作废会话的行保留，但除看护/研究用全量计数外，所有学生/家长侧读取必须排除：

- `apps/server/src/modules/practice-history/practice-history.service.ts`：考试详情（`getDetail` 的 `source==='exam'` 分支）与单题解析（私有方法 `loadSessionQuestion` 的 `source==='exam'` 分支）增加 `session.status !== 'submitted'` 守卫 → 返回 `null`（与不存在同口径）；列表与总数已走 `status='submitted'` 查询，无需改。
- `apps/server/src/database/repositories/questions.repo.ts`：三处 `exam_answers JOIN exam_sessions` 的「做过/未做过」子查询（`ANSWERED_TIMES_SQL` 的考试分支、板块 `untried_count` 的 NOT EXISTS、未做题判定 NOT EXISTS）统一补 `AND es.status = 'submitted'`，作废会话里残留的作答不算「做过」。
- `apps/server/src/database/repositories/parent-insights.repo.ts`：考试相关查询已限定 `status='submitted'`（活跃天数用 `submitted_at IS NOT NULL`，作废行 `submitted_at` 为 NULL），无需改代码；补回归断言。
- 积分、错题本、`exam_submitted` 埋点：`finalizeSession` 是唯一收口，放弃路径不调用它，因此都不会发生。选题测试本身不发积分。
- 放弃前已在途的后台判题可能仍把答案写回已作废会话的 `exam_answers` 行（仅留档），不会被任何结果/统计/「做过」口径读到。

## 6. 前端变更

### 6.1 `apps/web/src/services/api.ts`

- `ExamSessionInfo.status` 增加 `'abandoned'`。
- `createExamSession(paperId, durationMinutes, judgeConsent?, questionNos?, abandonInProgress?: boolean)`：仅在 `abandonInProgress === true` 时请求体带 `abandonInProgress: true`，其他情况不带该键（保持既有请求形状与测试断言）。

### 6.2 `ExamSetupPage.tsx`（试卷准备页·选题测试）

状态：

- `activeSelected` 继续来自 `GET /exams/sessions/in-progress` 的 `scope==='selected'`（旧场/新场展示逻辑不变：题号范围 · 剩余 N 分钟 +「继续」）。
- 新增弹层状态 `abandonConfirm: { pendingNos: number[]; pendingDuration: number; active: InProgressExamSession[] } | null`。

「继续」按钮（`resumeSelected`）：不变，不传 `abandonInProgress`，按原题号与原时长续考；服务端同范围续考语义返回原会话。

「开始选题测试」（`startSelected`）状态机：

1. 点击时先做本地校验（已选≥1题、时长合法）。
2. 若 `activeSelected.length > 0`：不发请求，直接打开确认弹层（`active` 为当前列表、`pendingNos`/`pendingDuration` 为本次选择）。**无论旧场题号是否与本次相同都先确认**（同题号改时长重开也走确认，不再静默续考）。
3. 若 `activeSelected.length === 0`：调 `createExamSession(paperId, selectedDuration, consent, nos)`（不带 `abandonInProgress`）。
4. 若该请求返回 `ApiError.code === 4104`（页面列表过期/另一标签页刚开了旧场）：重新拉取 `getInProgressExamSessions(paperId)` 更新 `inProgress`；若拉到进行中选题会话则用同一份 `pendingNos`/`pendingDuration` 打开确认弹层；否则把服务端 message 写入 `startError`。
5. 确认弹层：
   - 复用 `components/base/Modal`（与 `RunExitGuard`/考试退出确认同风格），标题 `开始新的选题测试？`。
   - 正文逐条列出将被作废的旧场：`{questionRangeLabel(item.questionNos)} · 剩余 {remainingMinutes(item)} 分钟`，并说明后果：`开始新测试后，以上测试将作废：不计成绩、不进入练习记录。`（标题/文案不用 emoji）。
   - 主按钮 `放弃并开始新测试`：调用 `createExamSession(paperId, pendingDuration, consent, pendingNos, true)`；成功走 `handOffExam`；失败关闭弹层并把错误写入 `startError`。
   - 次按钮：`active.length === 1` 时文案 `继续原测试`，点击直接调用 `resumeSelected(active[0])`；`active.length > 1`（历史遗留）时文案 `取消`，只关闭弹层。
   - 遮罩/关闭等同取消，不产生写操作。
6. `starting` 期间禁用所有开始/继续/确认按钮，防重复提交。

作废后的回跳提示：

- 准备页读取 `useLocation().state?.notice`（类型 `{ notice?: string }`），非空时在页面顶部以一行普通提示文字展示（如 `该测试已放弃，请重新开始`），样式沿用 `text-[var(--learn-text-secondary)]`，不做常驻存储、不新增路由 query。
- 可忽略/被下一次导航 state 覆盖，不需要关闭按钮。

### 6.3 `ExamRunPage.tsx`（答题页）

- 启动加载 `getExamSession` 返回 `status === 'abandoned'`：清理 `currentQuestionKey(sid)`，`navigate('/student/training/exam/setup/${info.paperId}?subjectId=${subjectId}', { replace: true, state: { notice: '该测试已放弃，请重新开始' } })`；不进入答题 UI。
- 单题提交捕获 `ApiError.code === 4105`：清理当前题位、`guardRef.current = false`，跳回上述准备页（与 `4101/4102` 跳结果页并列分支）；`4101/4102` 行为不变。
- 自动/手动交卷（`handleSubmitExam`）捕获 `ApiError.code === 4105`：同样清理并跳回准备页，不展示交卷重试死循环；其他错误维持现有提示与重试。
- 退出确认文案改为 `离开后计时不会暂停，可回到准备页继续本次测试。确认离开吗？`（旧文案「重选相同题号继续」已不准确）。
- 作答页需要 `paperId` 时优先取已加载会话的 `session.paperId`，交卷失败时若会话已存在也可取到。

### 6.4 `ExamResultPage.tsx`

- 直接访问作废会话结果：沿用现有加载失败态展示服务端 message（`该测试已放弃，无成绩`）与既有返回/重试按钮，不新增专门页面。

## 7. 边界与并发

- **校验先于放弃**：`abandonInProgress=true` 但参数非法（时长/题号/科目/卷不存在）→ 400/404，旧场保持原状。
- **与定时收卷竞争**：两条 `UPDATE ... WHERE status='in_progress'` 互斥；若定时器已把旧场 `markSubmitted`，作废影响 0 行，旧场作为已交卷结果保留（真正超时已交卷，属正常语义），新场照常创建。
- **已过期未收卷的旧场**：`abandonInProgress=true` 会把它直接作废而不是补交卷，符合「放弃旧场」意图；`findAnyInProgressSelected` 包含此类行以便触发确认/冲突。
- **旧标签页并发**：作废后旧标签页在启动、单题提交、交卷任一触点都会收到 `abandoned`/4105 并跳回准备页；不会写入结果页，也不会重复发分。
- **历史多场并行**：`abandonInProgress` 一次作废该生该卷全部 `in_progress` 选题会话；确认弹层列出全部条目；`继续` 仍可进入其中任一场。
- **整卷模拟**：`scope_key='full'` 不受影响，与选题测试可各有一场进行中；`abandonInProgress` 不能用于整卷请求（400）。
- **幂等**：重复确认（双击）由 `starting` 锁与「旧场已作废」后无活跃会话两种情况吸收，不会产生多名额外会话。

## 8. 文档同步（与代码同一批交付）

- `docs/API接口与数据流设计文档.md`：
  - §4 `POST /api/exams/sessions` 行：补 `abandonInProgress` 校验、双分支语义；删除「3 场并行上限 409 4104」描述，改为「存在其他范围进行中选题 → 409 4104 需确认放弃」；补 4105。
  - §4 `GET /api/exams/sessions/:id` / `POST .../answers` / `POST .../submit` / `GET .../results` 行：补 `abandoned` 状态与 4105。
  - §4 错误码表（原「3 场上限」行）改写为 4104 新语义 + 新增 4105。
  - §5 数据流（约 1918–1926 行）删除 3 场上限分支，改为单场互斥/确认放弃。
  - 文末变更记录新增 `v4.64 | 2026-12-31` 条目。
- `docs/api/openapi.yaml`：
  - `POST /exams/sessions` 请求体加 `abandonInProgress`（boolean）；409 响应中把「已达 3 场 code=4104」改为「存在进行中选题测试 code=4104」，并新增 4105 描述/示例。
  - `GET /exams/sessions/{id}` 的 `status` 枚举加 `abandoned`，说明作废响应形状（`questions=[]`、`answered={}`、`remainingSeconds=0`）。
  - answers/submit/results 的 409 响应补 code=4105；`InProgressExamSession` 描述不变。
  - 描述文字同步删除 3 场上限。
- `docs/constraints/真题考试模式.md`：更新「最多 3 场」「4104」「不同组合并行」段落为单场互斥 + 确认放弃 + `abandoned` 口径、4105 与 4104 新语义。
- `docs/K12智学系统-架构设计文档.md` 考试会话段落：改写选题测试范围描述（去掉「最多 3 场/4104」，补 `abandoned` 状态与跨模块排除口径）。
- `docs/UX-UI设计文档.md` 试卷准备页选题测试段落（约 876 行附近）：补进行中单场、开始前确认弹层、回跳提示说明。
- 不改历史 spec/plan（`2026-12-20-*`）与 `CLAUDE.md`。

## 9. 测试清单

**服务端**

- `exams.service.test.ts`：
  - 选题无进行中 → 新建（回归）。
  - 同范围无 flag → 续考不重置时长（回归）；同范围已过期无 flag → 收卷返回 submitted（回归）。
  - 不同范围存在进行中且无 flag → 409 `code=4104`，不调用 `abandonInProgressSelected`/`create`。
  - `abandonInProgress=true`：同范围/不同范围/历史多场 → 先 `abandonInProgressSelected` 再以本次时长新建；不调用 `markSubmitted`/`finalizeSession`，不扣发分/埋点。
  - `abandonInProgress=true` 且参数校验失败（时长/题号/科目）→ 400 且未调用 `abandonInProgressSelected`。
  - `abandonInProgress` 非布尔 → 400；整卷携带 `abandonInProgress=true` → 400。
  - 删除 3 场上限相关用例；不再断言 `countActiveSelectedSessions`。
  - `getSession` abandoned → 200 `status:'abandoned'`、`questions:[]`、`remainingSeconds:0`、不调用 `finalizeSession`。
  - `submitAnswer` abandoned → 409 4105、不调用 `upsertAnswer`。
  - `submit` abandoned → 409 4105、不调用 `markSubmitted`/发分/埋点。
  - `getResults` abandoned → 409 4105。
- `exam-sessions.repo.test.ts`：`abandonInProgressSelected` SQL 条件（`status='in_progress'`、`scope_key LIKE 'selected:%'`、按 student+paper）、`findAnyInProgressSelected` 排序与 LIMIT；`markSubmitted` 只迁移 `in_progress` 保持。
- `questions.repo.test.ts`：三处「做过」查询 SQL 含 `es.status = 'submitted'`。
- `practice-history.service.test.ts`：考试详情/单题解析对 `abandoned`、`in_progress` 返回 null。
- `parent-insights.repo.test.ts`：作废行不进入考试列表/活跃/正确率（补断言）。

**前端**

- `ExamSetupPage.test.tsx`：
  - 有进行中选题时点「开始选题测试」→ 不调 `createExamSession`，弹层显示旧场题号与剩余分钟；点 `继续原测试` 走续考不传 `abandonInProgress`。
  - 同题号但改时长点开始 → 同样弹确认（不静默续考）。
  - 点 `放弃并开始新测试` → 以新时长调用 `createExamSession(..., true)` 并进入答题页。
  - 取消/遮罩关闭不产生请求。
  - 服务端 4104 → 重新拉取进行中列表并弹确认，确认后成功进入。
  - 多条遗留进行中会话全部列出，次按钮为 `取消`。
  - location state `notice` 渲染提示文案。
- `ExamRunPage.test.tsx`：启动返回 abandoned → 跳准备页并携带 notice、清理题位；提交答案 4105 → 跳准备页；交卷 4105 → 跳准备页；退出确认新文案。
- `ExamResultPage.test.tsx`：服务端 4105 显示「该测试已放弃，无成绩」类错误态（按现有错误态渲染断言）。
- `api.ts` 相关测试/类型：`abandonInProgress` 仅在 true 时进请求体。

**人工/联调验收**

1. 开始 15 分钟选题测试 → 退出 → 改选 30 分钟同题号 → 点开始出现确认 → 放弃并开始 → 进入新的 30 分钟会话；旧会话列表中消失；到原 15 分钟时间点不再生成交卷结果。
2. 旧标签页停留在作答页 → 另一标签页确认重开 → 旧标签页刷新/提交答案/交卷均被踢回准备页并提示「该测试已放弃，请重新开始」。
3. 换题号点开始 → 确认弹层展示旧题号与剩余时间；`继续原测试` 回到旧场；`放弃并开始新测试` 作废旧场并进入新场。
4. 数据库核对：旧行 `status='abandoned'`、`submitted_at IS NULL`；无新积分流水、无 `exam_submitted` 事件、错题本无新增、家长端考试史/练习记录无该场；旧场已作答题不再算「做过」。
5. 整卷模拟进行中时开选题测试互不影响；选题测试进行中时开整卷模拟互不影响。
