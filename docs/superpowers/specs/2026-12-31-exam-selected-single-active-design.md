# 选题测试单场互斥与重开设计（2026-12-31，提前交卷方案）

## 1. 背景

现状（2026-12-20 选题测试）：

- 选题会话按 `scope_key='selected:<升序题号>'` 隔离续考：同题号组合再次开考会**直接续考旧会话**（不重置 deadline），请求里改大的时长不生效。
- 不同题号组合会新建会话，旧会话继续计时到点自动交卷、进入练习记录；同一学生同一试卷最多允许 3 场进行中选题会话（超出 409 `code=4104`）。
- 用户场景：学生开始选题测试 → 觉得时长太短 → 退出 → 点「开始选题测试」想重开一场。现状会让旧场继续跑到点自动交卷，且「同题号改时长重开」被静默当成续考。

### 1.1 方案裁决（2026-12-31 用户决定）

初稿曾设计 `status='abandoned'` 作废态（不判分、不进错题本、不进练习记录）。评审发现该承诺与代码事实不符：

- 错题本/掌握度副作用发生在**逐题作答的后台判题时**（`judge-core.service.ts`：答错即入本、答对即清零该题未清错题、`finishJudge` 回写掌握度），不等交卷；作废无法回滚这些已落地的副作用，且「答对清零」触碰主线清零门禁。
- `finalizeSession` 的 `markSubmitted` 门控只挡积分与 `exam_submitted` 埋点，**之前**的未作答入本/答案回写不受门控，作废与定时收卷竞争时仍会留痕。
- 作废态需要给错题/练习记录/家长端/「做过」等所有读取口径加排除过滤，改动面大。

**裁决：学生端话术保持「放弃并开始新测试」，内部走「提前交卷」——重开时把旧场按现有 `finalizeSession` 正常收卷（判分、错题本、练习记录、埋点全部沿用已交卷语义），再新建会话。不引入 abandoned 状态、不新增 4105、不改任何读取口径。** 学生知情同意旧场「提前结束」；旧场作为一次真实交卷留档。

## 2. 目标与非目标

**目标**

1. 同一学生同一试卷同一时刻**最多只有一场进行中的选题测试**（整卷模拟不受影响、与选题互不干扰）。
2. 「开始选题测试」表达「开新场」：若该卷有**未过期**的进行中选题测试，必须先弹确认；确认后旧场**提前交卷**并新建会话（时长、题号均采用本次选择）。同题号改时长重开同样走确认，不再静默续考。
3. 删除「最多 3 场并行」上限与 `code=4104` 的旧语义；4104 改为「存在进行中选题测试，需确认」。
4. 退出不停表保持现状（限时考试语义）；旧标签页按**现有**已交卷逻辑（启动 `status='submitted'` / 作答 4101 / 交卷幂等）跳旧场结果页，零新增代码。

**非目标**

- 不提供暂停/延长已有会话时长的能力；重开就是旧场提前交卷、重新计时。
- **不引入 `abandoned` 状态、不新增 4105 错误码**；`exam_sessions.status` 仍为 `in_progress | submitted`。
- 不改任何跨模块读取口径：旧场是真实 submitted 会话，错题本、掌握度、练习记录、家长端、「做过」判定全部沿用现有语义，**不加排除过滤**。
- 不回滚作答期间已产生的判题副作用（它们属于一次合法交卷）。
- 不改整卷模拟与分段练习的计时/续考语义。

## 3. 数据模型与仓储

### 3.1 数据模型

- **无 DDL 变更**：`exam_sessions.status` 取值不变，`tools/db/schema.sql` 不动。
- 提前交卷的行：`status='submitted'`、`submitted_at=NOW(3)`（由 `markSubmitted` 写入），与手动交卷/超时收卷完全同构。

### 3.2 仓储方法（`exam-sessions.repo.ts`）

- 新增 `listInProgressSelected(studentId, paperId): Promise<ExamSessionRow[]>`
  - SQL：`SELECT * FROM exam_sessions WHERE student_id = ? AND paper_id = ? AND status = 'in_progress' AND scope_key LIKE 'selected:%' ORDER BY started_at DESC, id DESC`
  - **不限制 `deadline_at`**（含已过期但尚未收卷的行）；返回全部行供逐条收卷，不做 LIMIT。
- 删除 `countActiveSelectedSessions`（3 场上限移除后无调用方）。
- `findInProgressByStudentPaper`、`markSubmitted`、`listInProgressByStudentPaper`、定时收卷扫描 `findExpiredInProgress` 均不变。
- 收卷复用 service 层现有 `finalizeSession`（内部 `markSubmitted` 只从 `in_progress` 迁移并返回 affectedRows，天然防并发重复发分/发埋点），**不新增作废 UPDATE**。

## 4. API 变更

错误码：

| code | HTTP | 含义 | message |
|---|---|---|---|
| 4104 | 409 | 本卷已有进行中的选题测试，需确认后才能开新场（旧「3 场上限」语义废止） | `本卷存在进行中的选题测试，请确认放弃后再开始新测试` |

不新增 4105。4101/4102/4103 语义不变。

### 4.1 `POST /api/exams/sessions`

请求体新增字段（内部命名反映真实语义「提前交卷」；学生端按钮文案仍为「放弃并开始新测试」）：

```ts
{
  paperId: number;
  durationMinutes: number;
  judgeConsent?: 'allowed' | 'denied';
  questionNos?: number[];
  finishInProgress?: boolean; // 新增，缺省/false；true=先把旧场提前交卷再开新场
}
```

校验（在**任何收卷/写操作之前**完成）：

- `finishInProgress` 只接受 `undefined | boolean`，其他类型（字符串、数字、null）→ 400 `finishInProgress 须为布尔值`。
- `finishInProgress === true` 且 `questionNos === undefined | null`（整卷请求）→ 400 `finishInProgress 仅适用于选题测试`。
- 其余校验顺序与错误文案保持现状：试卷不存在 404；选题仅数学/物理 400；`questionNos` 非空正整数数组 400；时长 5–180 整数 400；`scope_key` 长度 > 512 400；题号不在可考题单/展开为空 400。**校验失败绝不收卷旧会话**。

整卷分支（`questionNos == null`）：逻辑完全不变。

选题分支（`questionNos` 非空）按以下顺序执行：

1. 完成上述全部校验，得到 `questionNos`（去重升序）、`scopeKey`、`selectedQuestions`、`questionIds`、`duration`。
2. 若 `finishInProgress === true`：
   - `listInProgressSelected(studentId, paperId)` 取该生该卷全部进行中选题会话（含历史遗留多场、含已过期未收卷的），**逐条调用现有 `finalizeSession`**（正常收卷：判分、未作答客观题按错入错题本、`exam_submitted` 埋点；选题不发积分）。整卷会话（`scope_key='full'`）不受影响。
   - 以本次 `duration`/`scopeKey`/`questionIds`/`judgeConsent` 新建会话（deadline = now + duration），返回新建响应（与现状新建响应同构，无 `status` 字段）。
   - 无进行中选题会话时同样正常新建（幂等，不报错）。
3. 否则（`finishInProgress` 缺省/false）：
   - 调 `findInProgressByStudentPaper(studentId, paperId, scopeKey)`（同范围续考，「继续」按钮与历史客户端依赖此语义）：
     - 命中且未过期：更新 `judgeConsent`（若本次传入）并返回续考响应（deadline 不变）。
     - 命中且已过期：走现有逻辑 `finalizeSession` 后返回 `status='submitted'`（不新建），与现状一致。
   - 未命中同范围会话时，调 `listInProgressSelected(studentId, paperId)`：
     - 存在**未过期**行 → 409 `{ code: 4104, message: '本卷存在进行中的选题测试，请确认放弃后再开始新测试' }`，不收卷、不新建。
     - **只有已过期行** → 逐条 `finalizeSession`（与现有「过期会话访问即懒收卷」语义一致）后新建会话返回。不需要确认——时间本来就到了。
     - 不存在 → 新建会话并返回。
4. 删除原「`countActiveSelectedSessions >= 3` → 409 4104 上限」分支。

控制器注释同步更新：`POST sessions` 不再描述「3 场上限」。

### 4.2 其余端点：全部不变

- `GET /api/exams/sessions/:id`：submitted 分支现状即覆盖提前交卷的旧场（返回 `status='submitted'` + 题单 + 已答 map）。
- `POST .../answers`：旧场已 submitted → 现有 4101。
- `POST .../submit`：旧场已 submitted → 现有幂等汇总。
- `GET .../results`：旧场已 submitted → 正常出成绩。
- `GET /api/exams/sessions/in-progress?paperId=`：查询与响应不变（只返回未过期 in_progress）；新规则下 `scope='selected'` 最多 1 条，历史遗留多场仍全部列出。
- 定时收卷扫描：不变；提前交卷的行已是 submitted，不会被扫到。

## 5. 跨模块口径

**零改动。** 旧场是真实 submitted 会话：

- 错题本、掌握度：作答期间与收卷时产生的记录均合法保留（与任何一次交卷相同）。
- 练习记录：旧场以现有选题测试口径进入列表（标题 `选题测试：<卷名> · 题号摘要`），详情/单题解析正常可查。
- 家长端：考试统计只统计 `scope_key='full'`（现状），活跃度含选题交卷（现状）——提前交卷的选题场按现有口径计入。
- `exam_submitted` 埋点：旧场收卷时**正常发出**（它确实交卷了），props 带 `scope='selected'`。
- 积分：选题测试不发积分（现状不变）。
- 「做过该题」判定：旧场作答计入（它是一次真实交卷，与超时自动交卷同口径）。

## 6. 前端变更

### 6.1 `apps/web/src/services/api.ts`

- `createExamSession(paperId, durationMinutes, judgeConsent?, questionNos?, finishInProgress?: boolean)`：仅在 `finishInProgress === true` 时请求体带 `finishInProgress: true`，其他情况不带该键（保持既有请求形状与测试断言）。
- `ExamSessionInfo` 类型不变（无 abandoned）。

### 6.2 `apps/web/src/pages/student/training/ExamSetupPage.tsx`

状态：

- `activeSelected` 继续来自 `GET /exams/sessions/in-progress` 的 `scope==='selected'`（展示逻辑不变：题号范围 · 剩余 N 分钟 +「继续」）。
- 新增弹层状态 `finishConfirm: { pendingNos: number[]; pendingDuration: number; active: InProgressExamSession[] } | null`。

「继续」按钮（`resumeSelected`）：不变，不传 `finishInProgress`，按原题号与原时长续考。

「开始选题测试」（`startSelected`）状态机：

1. 点击时先做本地校验（已选≥1题、时长合法）。
2. 若 `activeSelected.length > 0`：**不发请求、不进 `runStart`、不上 starting 锁**，直接打开确认弹层（`active` 为当前列表、`pendingNos`/`pendingDuration` 为本次选择）。无论旧场题号是否与本次相同都先确认。
3. 若 `activeSelected.length === 0`：走现有 `runStart`（同意流程 → `createExamSession(paperId, selectedDuration, consent, nos)`，不带 flag）。
4. 若该请求返回 `ApiError.code === 4104`（页面列表过期/另一标签页刚开了旧场）：重新拉取 `getInProgressExamSessions(paperId)` 更新 `inProgress`；拉到未过期选题会话 → 用同一份 `pendingNos`/`pendingDuration` 打开确认弹层；拉不到（旧场恰已过期，服务端会懒收卷）→ 不带 flag 重试一次 `createExamSession`；仍失败 → 服务端 message 写入 `startError`。
5. 确认弹层：
   - 复用 `components/base/Modal`（与考试退出确认同风格），标题 `开始新的选题测试？`。
   - 正文逐条列出将被提前结束的旧场：`{questionRangeLabel(item.questionNos)} · 剩余 {remainingMinutes(item)} 分钟`，后果文案：`开始新测试后，以上测试将提前结束，当前作答按交卷处理。`（**不得承诺「不计成绩、不进练习记录」**——旧场会真实留档；标题/文案不用 emoji）。
   - 主按钮 `放弃并开始新测试`：走 `runStart`（同意流程 → `createExamSession(paperId, pendingDuration, consent, pendingNos, true)`）；成功走 `handOffExam`；失败关闭弹层并把错误写入 `startError`。
   - 次按钮：`active.length === 1` 时文案 `继续原测试`，点击调用 `resumeSelected(active[0])`（其自身的 `runStart`）；`active.length > 1`（历史遗留）时文案 `取消`，只关闭弹层。
   - 遮罩/关闭等同取消，不产生写操作。
6. **starting 锁纪律（防死锁）**：弹层打开时 `starting` 必须为 false（步骤 2 不经 `runStart`；步骤 4 的恢复在 `runStart` catch 复位后执行）；弹层按钮各自发起 `runStart`，请求期间 `starting=true` 禁用页面与弹层按钮；弹层存在时页面「开始/继续」按钮禁用。`runStart` 现有「`if (starting) return`」语义不改。

无回跳 notice 机制（旧标签页按现有逻辑跳结果页，见 §6.3）。

### 6.3 `apps/web/src/pages/student/training/ExamRunPage.tsx`

- **逻辑零改动**：旧场被提前交卷后，启动加载 `status='submitted'` → 现有分支跳结果页；单题提交 4101 / 到点 4102 → 现有分支跳结果页；倒计时归零自动交卷 → 现有幂等汇总 → 结果页。旧标签页学生会看到旧场那份提前交卷的成绩（真实呈现，不隐瞒）。
- 仅退出确认文案修正（选题分支，现文案「重选相同题号继续」已不准确）：`离开后计时不会暂停，可回到准备页继续本次测试。确认离开吗？`

### 6.4 `ExamResultPage.tsx`

不变。提前交卷的旧场结果页与任何已交卷会话同构。

## 7. 边界与并发

- **校验先于收卷**：`finishInProgress=true` 但参数非法（时长/题号/科目/卷不存在）→ 400/404，旧场保持原状。
- **收卷撞车**：重开收卷与定时收卷/另一标签页交卷撞同一会话时，现有 `markSubmitted` affectedRows 门控保证只有一笔发埋点（选题本就不发分）；`finalizeSession` 的 `waitForPendingJudges` 会等在途判题完成，确认按钮的 `starting` 锁覆盖这段等待（AI 补判最长 90s/题，前端保持禁用与加载态）。
- **重开非原子**：逐条收卷 → 新建之间无事务/锁；两个并发重开请求理论上可各建一场，退化为「历史遗留多场」状态——下次重开会把它们全部提前交卷，自愈。接受该窗口（与现有 create 并发语义一致），文档不承诺服务端强不变量。
- **收卷成功但新建失败**（DB 异常）：旧场已 submitted 不可逆，学生再点一次开始即无进行中会话、直接新建。可接受。
- **已过期未收卷的旧场**：带 flag → 正常收卷；不带 flag 且不同范围 → 自动收卷后新建（§4.1 步骤 3），**消除「页面看不到会话却报 4104」的死胡同**（4104 只对未过期行发出，确认弹层列表与 4104 触发条件口径一致）。
- **旧标签页并发**：旧场 submitted 后，旧标签页在启动、单题提交、交卷任一触点走现有 submitted/4101/4102 分支跳结果页；不会重复发分/发埋点。
- **历史多场并行**：`finishInProgress=true` 一次收卷该生该卷全部进行中选题会话；确认弹层列出全部未过期条目（已过期行不列出、服务端直接收卷）；「继续」仍可进入其中任一场。
- **整卷模拟**：`scope_key='full'` 不受影响，与选题测试可各有一场进行中；`finishInProgress` 不能用于整卷请求（400）。
- **幂等**：重复确认（双击）由 `starting` 锁吸收；第一次成功后旧场已 submitted、新场已建，第二次同 scope 请求走续考返回同一新场。

## 8. 文档同步（与代码同一批交付）

- `docs/API接口与数据流设计文档.md`：
  - §4 `POST /api/exams/sessions` 行：补 `finishInProgress` 校验、双分支语义（确认提前交卷 / 过期懒收卷）；删除「3 场并行上限 409 4104」描述，改为「存在未过期进行中选题 → 409 4104 需确认」。
  - §4 错误码表（原「3 场上限」行）改写为 4104 新语义。**不新增 4105、不新增 abandoned 状态**。
  - §5 数据流（约 1918–1926 行）删除 3 场上限分支，改为单场互斥/确认提前交卷。
  - 文末变更记录新增 **v4.77 | 2026-12-31** 条目（当前最新为 v4.76）。
- `docs/api/openapi.yaml`：
  - `POST /exams/sessions` 请求体加 `finishInProgress`（boolean）；409 响应中把「已达 3 场 code=4104」改为「存在进行中选题测试 code=4104」。
  - 描述文字同步删除 3 场上限；`GET /exams/sessions/{id}` 的 status 枚举**不变**。
- `docs/constraints/真题考试模式.md`：更新「最多 3 场」「4104」「不同组合并行」段落为单场互斥 + 确认提前交卷（学生话术「放弃」）+ 4104 新语义。
- `docs/K12智学系统-架构设计文档.md` 考试会话段落（约 715 行）：改写选题测试范围描述（去掉「最多 3 场/4104」，补「重开=旧场提前交卷、沿用 submitted 全部口径」）。
- `docs/UX-UI设计文档.md` 试卷准备页选题测试段落（约 876 行附近）：补进行中单场、开始前确认弹层（标题/按钮/后果文案）、starting 锁纪律。
- 不改历史 spec/plan（`2026-12-20-*`）与 `CLAUDE.md`。

## 9. 测试清单

**服务端**

- `exams.service.test.ts`：
  - 选题无进行中 → 新建（回归）。
  - 同范围无 flag → 续考不重置时长（回归）；同范围已过期无 flag → 收卷返回 submitted（回归）。
  - 不同范围存在**未过期**进行中且无 flag → 409 `code=4104`，不调用 `finalizeSession`/`create`。
  - 不同范围**只有已过期**进行中且无 flag → 逐条收卷后新建，不抛 4104。
  - `finishInProgress=true`：同范围/不同范围/历史多场/含过期 → 先逐条 `finalizeSession` 再以本次时长新建；`markSubmitted` 门控回归（并发只一笔埋点）。
  - `finishInProgress=true` 且参数校验失败（时长/题号/科目）→ 400 且未调用 `finalizeSession`。
  - `finishInProgress` 非布尔 → 400；整卷携带 `finishInProgress=true` → 400。
  - 删除 3 场上限相关用例；不再断言 `countActiveSelectedSessions`。
  - getSession/submitAnswer/submit/getResults 对 submitted 旧场的现有用例保持（无新增分支）。
- `exam-sessions.repo.test.ts`：`listInProgressSelected` SQL 条件（`status='in_progress'`、`scope_key LIKE 'selected:%'`、按 student+paper、不限 deadline、排序）；删除 `countActiveSelectedSessions` 用例。

**前端**

- `ExamSetupPage.test.tsx`：
  - 有进行中选题时点「开始选题测试」→ 不调 `createExamSession`，弹层显示旧场题号与剩余分钟；后果文案**不含**「不计成绩/不进练习记录」字样。
  - 同题号但改时长点开始 → 同样弹确认（不静默续考）。
  - 弹层打开时 `starting=false`，主/次按钮可点击（防死锁回归）。
  - 点 `放弃并开始新测试` → 以新时长调用 `createExamSession(..., true)` 并进入答题页。
  - 点 `继续原测试` → 走续考不传 flag。
  - 取消/遮罩关闭不产生请求。
  - 服务端 4104 → 重拉列表弹确认；重拉为空 → 不带 flag 重试成功进入。
  - 多条遗留进行中会话全部列出，次按钮为 `取消`。
- `ExamRunPage.test.tsx`：退出确认新文案；旧场 submitted 后启动/作答 4101 → 跳结果页（现有回归保持）。
- `api.ts` 相关测试/类型：`finishInProgress` 仅在 true 时进请求体。

**人工/联调验收**

1. 开始 15 分钟选题测试 → 答 2 题 → 退出 → 改选 30 分钟同题号 → 点开始出现确认 → 放弃并开始 → 进入新的 30 分钟会话；旧场**立即**以 submitted 进入练习记录（按已答计分），原 15 分钟到点不再二次收卷。
2. 旧标签页停留在作答页 → 另一标签页确认重开 → 旧标签页刷新/提交答案/交卷均按现有逻辑跳旧场结果页，能看到那份提前交卷成绩。
3. 换题号点开始 → 确认弹层展示旧题号与剩余时间；`继续原测试` 回到旧场；`放弃并开始新测试` 旧场交卷并进入新场。
4. 数据库核对：旧行 `status='submitted'`、`submitted_at` 非空；`exam_submitted` 埋点存在（scope=selected）；未作答客观题按错入错题本；家长端/练习记录按现有 submitted 口径可见该场。
5. 整卷模拟进行中时开选题测试互不影响；选题测试进行中时开整卷模拟互不影响。
6. 旧场过期后 5 分钟内（定时收卷尚未扫到）换题号点开始 → 不弹确认、不报 4104，旧场自动收卷、新场直接开始。