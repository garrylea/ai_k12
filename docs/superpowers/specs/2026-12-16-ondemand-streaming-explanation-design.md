# 结果页解析按需流式生成（本地/云端可选）设计

## 背景

当前结果页（专项 / 错题 / 考试 / 分段共用的 `AnswerResultList`）的解析链路是：

1. 判题答错时后端 `ExplanationCacheService.ensureExplanation` fire-and-forget 触发后台生成解析，写入 `questions.explanation`。
2. 结果页打开时调一次 `GET /api/training/questions/explanations` 纯读库；有就显示「查看解析」，没有就不显示（2026-12-16 已移除「解析生成中…」占位）。
3. 学生看不到生成过程，不能控制生成模型，也无法停止；后台生成失败时静默无提示。

2026-12-16 用户确定新交互：判题仍按「本地 → 询问云端 → 自评」分流；解析改为学生点击时按需生成，可选择本地/云端模型，流式展示思考过程与最终解析，可停止，完成后只把最终解析写库（思考链不写库）。

## 目标

- 结果页所有有参考答案的题都显示「查看解析」（含答对、答错、主观题、自判题、判题请求失败的题）；仅确认无参考答案的题不显示。
- 点击「查看解析」：题库已有思路或解析 → 直接展开；只有思路 → 可展开并额外提供「生成详解」；两者皆无 → 让学生选择「本地模型 / 云端模型」→ 流式展示思考过程与最终解析 → 完成后写库存最终解析。
- 支持随时停止生成；停止或失败不写库。
- 模型按学科区分：本地选项用本地模型；云端选项用该学科云端模型及其云端备选。
- 取消训练轨判错/自评错误时的后台自动解析生成；`GET /api/training/questions/explanations` 初始只读预取保留。

## 非目标与范围边界

- 不改判题逻辑与判题模式分流（`JudgeModeService`、`judgeConsent`、自评结算）。
- 不改练习记录详情页（只读回放，已有内容就展示，没有不显示）。
- **不改主线课堂练习（card 中心）的解析缓存行为**：`PracticeService.judge/selfAssess`、`JudgeCoreService.judgeForPractice`、`CleanupPhase` 继续走原有后台自动生成 + 只读展示；`AnswerResultList` 的按需生成能力由显式 prop（`explanationQuestionIdByN`）开启，只有训练/考试结果页传入，`CleanupPhase` 不传、保持原样。`ExplanationCacheService` 的主线后台生成路径**永远显式走本地模型**（见「模型配置隔离」），不受本次 `explanation` 路由调整影响。
- 不引入 WebSocket；流式统一走 SSE。
- 不做结果页轮询，不恢复「解析生成中…」占位。

## 模型配置隔离（缓存路径 vs 按需路径）

两条链路共用 `ExplanationCapability`，但模型来源必须显式隔离，禁止共用路由产生隐式切换：

1. **`explanation` 路由只描述云端模型链**（供新流式端点的 `mode='cloud'` 使用）：`primary_model_key` = 该学科云端主模型，`fallback_model_key` = 该学科云端备选（主模型本身就是 `deepseek-flash` 时备选为 NULL）。
2. **缓存后台路径显式钉死本地模型**：`ExplanationCapability.explain(request, opts?)` 增加可选模型覆盖（如 `opts.modelKey`）；`ExplanationCacheService.generate` 调用时显式传 `modelKey: 'local'`，不经过 `ModelRouter`，不使用云端路由。本地模型缺失/停用/失败时按原缓存语义返回 null（只记日志，下次重试），**绝不静默切云端**。补守卫测试：主线缓存生成始终调用本地模型，即使 `explanation` 路由主模型是云端。
3. 新流式端点：`mode=local` 直接取模型表 `local`；`mode=cloud` 才走 `explanation` 路由（主/备见下表）。

各学科云端配置：

| 学科 | 云端主模型 | 云端备选 | 说明 |
|---|---|---|---|
| math | qwen4-max（2026-12-21 起；原 qwen3.8-max） | deepseek-flash | 主失败回退 deepseek-flash |
| physics | qwen3.8-max | deepseek-flash | 同上 |
| chemistry | qwen3.8-max | deepseek-flash | 同上 |
| chinese | deepseek-flash | NULL | 无后续 fallback |
| english | deepseek-flash | NULL | 无后续 fallback |
| politics | deepseek-flash | NULL | 无后续 fallback |

**配置更新机制**：

- 同步更新 `apps/server/src/ai-core/model-routes.yaml`（新装/空库 seed 用）。
- 已 seed 的库通过新增幂等脚本 `apps/server/src/scripts/set-explanation-route.ts`（沿用 `set-*-route.ts` 命名惯例与 `llm-route-seed.util` 风格，仅 upsert `explanation` 6 行；可重复执行）更新运行时真源 `llm_routes`；管理端路由表也可手动改。
- 文档同步时修正 `docs/constraints/ai-core.md` 中陈旧的「`llm_routes` 只有 math/chinese/english 三行，别把物理/化学写进去」描述（2026-11-01 起六学科各自成档）。

## 结果页展示与交互

### 「查看解析」可见范围

适用页面：传入 `explanationQuestionIdByN` 的结果页（`TargetedRunPage` 整单与分组结果、`ErrorPracticeRunPage`、`PaperPracticeRunPage`、`ExamResultPage`）。

- 显示：所有**有参考答案**的题——答对、答错、主观题待自评、自评完成、`method='self_assess'`（本地/云端失败降级自评）、前端 `failed: true`（判题 HTTP 请求失败）。
- 不显示：已确认无参考答案的题（`unscored` / `method='no_standard_answer'`，或空答案守卫 `noAnswer` / `method='unanswered'`）。
- 判题 HTTP 请求失败时前端不知道题目有没有答案，仍显示「查看解析」；点击后若服务端查到题目无参考答案再返回错误提示。
- **prop 缺省时保持旧可见性**：`explanationQuestionIdByN` 未传时（如 `CleanupPhase`）不启用新规则也不渲染按需生成入口，只在题库已有内容时显示「查看解析」；新可见性规则仅适用于传了该 prop 的页面。
- 只有思路（`approach` 非空、`explanation` 为空）：展开思路面板，并在其中显示「生成详解」入口，复用同一套选模型/流式/停止流程；生成完成把详解写入 `explanation`，思路保留。

### 每道题的解析状态机

- `idle`（题库无思路/解析）：显示「查看解析」按钮。
- `ready`（题库有 `approach` 或 `explanation`，含预取到达）：点击「查看解析」展开已有内容（思路在前、解析在后）；再点「收起解析」。只有思路时额外显示「生成详解」按钮（点它进入 `choose`）。
- `choose`（无内容时点击「查看解析」或「生成详解」）：在该题下方展示两个选项按钮「本地模型」「云端模型」。
- `streaming`：选中模型后展开生成区：
  - 思考过程（实时、可折叠，自动滚动；样式复用【做题】页思考过程）；
  - 最终解析（Markdown 流式渲染）；
  - 「停止」按钮。
- `stopped`：点「停止」后中断请求，保留本次已显示的部分，标记「已停止，未保存」，提供「重新生成」（回到 `choose`）。离开页面/刷新后部分内容丢弃（不落库）。
- `confirmCloud`（本地模型不可用/启动即失败且尚未输出任何内容）：提示「本地模型不可用，是否使用云端模型？」；确认 → 以 `cloud` 重新发起；取消 → 回到 `choose`/`idle`。
- `error`：
  - `cloud_unavailable`：黑灰色文字 **「目前云端模型不可用，请联系运营人员！」**；
  - `local_unavailable`：进入 `confirmCloud`（尚未输出）；若已输出后失败则走中断分支；
  - `generation_interrupted`（已输出部分内容后中断）：显示生成中断提示，保留已显示内容标记未保存，可重新生成；
  - `in_progress` / `busy` / `rate_limited`：显示对应提示（如「该题解析正在生成中，请稍后再试」「生成过于频繁，请稍后再试」），可重新点击；
  - 其他网络错误：显示失败提示，可重试。
- `done`：最终解析已写库（或题库已有）；按 `ready` 展示最终解析并展开；本轮思考链保留在解析上方（标题「思考过程」，默认折叠、点标题可展开回看），思考链不写库。

### 点击与展开规则

1. `hasSolutionContent`（`approach` 或 `explanation` 任一非空）：点击直接展开/收起已有内容，不调用生成；仅思路时另有「生成详解」入口。
2. 两者皆无：点击进入 `choose`；不自动调用模型。
3. 选择「本地模型」：启动 `mode=local` 流。
   - 若服务端返回 `local_unavailable`（尚未输出任何内容）→ `confirmCloud`；
   - 若已输出内容后失败 → `generation_interrupted`，不静默切换。
4. 选择「云端模型」：启动 `mode=cloud` 流，走该学科云端模型链；云端失败按 `error` 展示上述文案，不再调用其他模型。
5. 完成后该题展示最终解析，并保留本轮思考过程（默认折叠可展开）；仅最终解析入库，思考过程不入库；同题再次打开直接读库展示。

### 前端接入点

共享 `AnswerResultList` 统一实现上述状态机与流式渲染；各训练/考试结果页传入 `explanationQuestionIdByN`（`q.n → questionId` 映射，其中 `TargetedRunPage`/`ErrorPracticeRunPage` 等已有映射顺带传）：

- `TargetedRunPage`（整单结果 + 分组结果）
- `ErrorPracticeRunPage`
- `PaperPracticeRunPage`
- `ExamResultPage`

`CleanupPhase` **不传该 prop**，维持原只读预览 + 主线后台自动生成行为（明确不在本次范围）。其余结果展示字段（正确答案、自评按钮、参考答案、题号、状态图标）不变。

## 后端接口与数据流

### 新增端点：`POST /api/training/questions/{questionId}/explanation/stream`

- 权限：student JWT（与 `GET /api/training/questions/explanations` 同口径，解析为题级公开数据）。
- 控制器显式 `@HttpCode(200)`（Nest `@Post` 默认 201；SSE 响应按 `'200'` 记入 openapi）。
- 请求体 JSON：`{ "mode": "local" | "cloud" }`（非法值 400）。
- 响应：`Content-Type: text/event-stream`，`X-Accel-Buffering: no`，SSE 事件：

| 事件 | data | 说明 |
|---|---|---|
| `meta` | `{ mode, modelKey }` | 本次/当前尝试的模型；云端主失败切备选时再发一次 |
| `reasoning` | `{ delta }` | 模型 `reasoning_content` 增量 |
| `content` | `{ delta }` | 模型最终解析正文增量 |
| `done` | `{ questionId, explanation, approach }` | 完成并已入库/已有内容 |
| `error` | `{ code, message }` | `local_unavailable` / `cloud_unavailable` / `generation_interrupted` |

- **处理顺序（免费路径优先）**：
  1. 存在性/参数/参考答案校验（返回普通 JSON 错误）：题目不存在或停用 → 404（`code=4004`）；`mode` 非法 → 400；题目无参考答案（`answer` 为空）→ 400，message「该题暂无参考答案」；
  2. 已有解析 → 直接建立 SSE 发 `done` 返回已有内容（含 `approach`），不调模型、**不占 in-flight、不计频控**；
  3. ~~长答案短路~~（**2026-12-21 已移除**）：原先 `answer` 长度 ≥ 100 字符且 `explanation` 为空时直接 `updateExplanation(answer)` 返回 `done`；现改为仍调模型生成标准题解（避免把过程性参考答案原样当解析，未见题图/未生成 SVG）。
  4. 同题/每学生并发检查（409）；
  5. 频控检查（429）；
  6. 进入模型调用并登记 in-flight + 频控计数。
- 被 409/429 拒绝的请求**不计入**滑动窗口频控次数。
- 模型选择：
  - `local`：取模型表 `local`（`Qwen3.8-27B`）；不可用/启动即失败（尚未输出任何内容）→ `error.local_unavailable`，不自动切云端。
  - `cloud`：按题目 `subject_id → subjects.code` 取 `explanation` 路由 `primary/fallback`；主失败且尚未输出任何内容且配了 fallback（且 fallback ≠ primary）时自动切 fallback（发新 `meta`）；都失败或无 fallback → `error.cloud_unavailable`。
- **「尚未输出任何内容」定义**：任何 `reasoning` 或 `content` 增量已发出都算已输出；已输出后失败一律 `error.generation_interrupted`，不切模型、不写库。
- 流式调用：新增 `ExplanationCapability` 流式方法，走 `ModelClient.streamChat`（`scene=explanation`，`meta.studentId=null` 题目级资源归属；HTTP 请求日志仍按学生 JWT 记录触发学生，用于审计云端花费）。超时按流式空闲超时（`retry.yaml` 的 `streaming.firstTokenTimeoutMs` / `interTokenTimeoutMs`，逐字节重置）；`timeout.explanation` 仅在缺流式配置时兜底；**无墙钟上限**，靠停止按钮与并发/频控约束。
- 客户端断开/停止：通过 `AbortSignal` 取消上游请求；不写库；清理同题 in-flight 标记；不保留悬挂任务。
- 完成写库：仅当收集到非空最终正文且请求未取消时写 `questions.explanation = 最终正文`；思考链（`reasoningContent`）只用于 SSE 推送，不落库；写前重读若已有解析则不覆盖，直接把已有内容 `done` 返回。
- ~~`answer` 长度 ≥ 100 的旧规则在未被按需端点覆盖前仍保留于 `ExplanationCacheService`（仅主线 card 路径）~~（**2026-12-21 两处均已移除**：结果页与主线缓存都调模型生成标准题解）。

### 并发与成本守卫（进程内单实例，同现有缓存服务）

- 同题 in-flight 去重：`Map<questionId, { mode, startedAt }>`；仅统计**进入模型调用**的请求，已有在途时新请求返回 409（`in_progress`）。流结束/中断/失败清理。
- 每学生并发上限 1 条在途解析流（本地/云端均计，仅统计进入模型调用的请求）；超出返回 409（`busy`）。
- 频率限制：每学生在滑动 10 分钟窗口内最多发起 10 次解析生成（`local`/`cloud` 都计，停止后重新生成也算一次；只统计进入模型调用的请求，读库命中/被 409·429 拒绝的不计；2026-12-21 起长答案也计入）；超出返回 429（`rate_limited`）。常量集中定义、可调。
- 单实例内存限制与 `ExplanationCacheService` 相同（多实例部署时会退化为各实例独立计数，当前单实例可接受）。

### `explanation-wait` 旧端点处置

`GET /api/training/questions/{questionId}/explanation-wait` **降级为纯只读**：只查 `questions.explanation` 返回 `{ explanation }`（没有返回 null），不等待 in-flight、不 enqueue/不触发新生成、不写 `admin_notifications`。`ExplanationCacheService.waitExplanation` 不再被该端点调用（保留给内部测试/旧行为则不带 HTTP 入口，或一并收敛）。同步删除前端已无调用方的死代码封装 `waitTrainingExplanation`（`api.ts:1502`）。补回归测试：调用端点不会触发 `ExplanationCapability`/`enqueue`。

### 训练轨取消自动生成

- `JudgeCoreService.judgeQuestion` 中答错分支（remediation / variation / 普通判错）的 `explanationCache.ensureExplanation(q)` 调用移除（共三处：`:456`、`:468`、`:477`）。
- `TrainingService.selfAssess` 中 `assessment === 'incorrect'` 的 `explanationCache.ensureExplanation(q)` 调用移除（`:816`）。
- `ExplanationCacheService` 保留（主线 card 路径仍使用，命中模型本地钉死见上一节）；`JudgeCoreService.judgeForPractice` 与 `PracticeService.selfAssess` 的自动生成不动。

### 初始预取

结果页末题后仍调用一次 `GET /api/training/questions/explanations`（只读库、不等待、不触发生成）填充已有内容；随后学生点击无内容题目时才发起流式生成。解析不再显示任何占位文案。

## 错误文案与展示

- 云端失败（无 fallback 或主备均失败）：黑灰色文字「目前云端模型不可用，请联系运营人员！」。
- 本地不可用（尚未输出任何内容）：提示学生是否使用云端模型（确认后以 `cloud` 重新生成，取消则停止）。
- 已流式输出部分内容后失败：显示生成中断提示，保留已显示内容，标记未保存，可重新生成。
- 用户停止：中断请求，保留已显示部分，标记「已停止，未保存」，可重新生成；不写库；离开页面丢弃。
- 并发/频控/无答案：按服务端 JSON 错误 message 提示。

## 实现注意

- 流式超时按空闲超时（首包 15s / token 间 10s），非 `timeout.explanation` 墙钟；思考过程长输出不会被 120s 硬切，但需注意无墙钟上限（有停止+频控+并发上限）。
- 本地模型 `local` 的 `maxOutputTokens=4096`，思考 + 正文共享额度，长题解可能被截断；截断时按正常完成处理（有正文就写库，无正文则报错/重试）。`deepseek-flash` 可能不返回 `reasoning_content`，UI 必须容忍思考区为空（不显示空白面板）。
- 前端组件卸载/路由离开时 abort 在途流；`stopped` 部分内容离开页面即丢弃（不落库）。
- `POST` SSE 必须显式 `@HttpCode(200)`，openapi 按 `'200'` 记。

## 测试

- 后端单测：
  - 流式端点 `local` / `cloud` 请求校验、SSE 事件顺序（meta/reasoning/content/done）；
  - `local` 不可用（尚未输出）→ `local_unavailable`，不自动切云端；
  - `cloud` 按学科路由：math 主 qwen4-max（2026-12-21 起）失败回退 deepseek-flash；chinese 直接 deepseek-flash 无 fallback，失败 → `cloud_unavailable`；
  - 成功只写 `explanation` 不写思考链；已有解析直接 `done` 不调模型；长答案也走模型生成（2026-12-21 移除 ≥100 字直写）；
  - 已输出 reasoning/content 后失败 → `generation_interrupted` 且不切模型不写库；
  - 客户端 abort 不写库、清理 in-flight；同题并发第二个请求 409；每学生并发 1 限制；频控 429；
  - 无参考答案拒绝；思考区为空（模型无 reasoning）正常完成；
  - 训练判题/自评错误不再调用 `ensureExplanation`；`explanation-wait` 纯只读不触发 enqueue/模型调用；
  - **主线缓存守卫测试**：`ExplanationCacheService.generate` 显式调用本地模型，即使 `explanation` 路由主模型为云端；
  - 路由 seed 脚本幂等；
- 前端单测：
  - 可见性：答对/答错/主观题/自判题/`failed` 显示「查看解析」；`unscored`/`noAnswer` 不显示；
  - 点击已有内容直接展开；只有思路显示「生成详解」并进入选择；无内容显示本地/云端选择；
  - 流式渲染思考过程与正文；模型无 reasoning 时不渲染空思考区；停止触发 abort 并标记未保存；完成后展示解析；
  - 本地不可用提示是否用云端；云端失败显示指定黑灰文案；
  - 各结果页 `explanationQuestionIdByN` 映射正确传递；`CleanupPhase` 不传该 prop、不启用按需生成且保持旧可见性（仅有内容才显示按钮）；
  - 离开页面时 abort 在途流。
- 回归：web 全量测试与 `tsc -b`、server 全量测试与 `npm run build`。

## 文档同步

- `docs/UX-UI设计文档.md` §5.14 解析入口/流式交互/停止/错误文案；
- `docs/API接口与数据流设计文档.md` + `docs/api/openapi.yaml`：新增流式端点（`'200'`）、`explanations` 语义、`explanation-wait` 改为纯只读；
- `docs/constraints/ai-core.md`（含修正六学科陈旧描述、缓存路径钉本地）、`docs/constraints/专项子系统.md`；
- `docs/ai-core-changelog.md` 记录本次设计实现。
