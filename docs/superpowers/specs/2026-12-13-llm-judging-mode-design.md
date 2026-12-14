# 判题模型路由与结果页统一自评 - 设计文档

- 日期：2026-12-13
- 状态：已实施（2026-12-13；2026-12-14 云端同意改为会话级）
- 关联：PRD §7.5 / §7.6；`docs/constraints/ai-core.md`；`docs/constraints/专项子系统.md`；`docs/API接口与数据流设计文档.md`；`docs/api/openapi.yaml`；`docs/superpowers/specs/2026-09-09-judging-rework-design.md`；`docs/superpowers/specs/2026-11-26-self-assess-default-incorrect-design.md`

## 1. 背景与目标

当前判题路由（`apps/server/src/modules/practice/judge-core.service.ts`）：

- `choice` / `multi_choice` / `true_false`：程序精确比对；
- `fill_blank` / `calculation`：先归一化比对，不等再调模型（数学/英语）或直接自评（语文/物化道）；
- `short_answer` / `proof`：默认 `self_assess`，学生对照参考答案自评；
- 模型判题 `judgment` 场景：本地模型为主、云端模型自动兜底，**云端兜底无条件发生**；
- 语文/英语没有 `judgment` 本地主路由，回落默认千问；
- 前端训练页存在「内联自评」分支：主观题提交后停在当前题，对照参考答案自评后才放行。

本设计的目标：

1. **所有非客观题**（`fill_blank` / `calculation` / `short_answer` / `proof`）优先由本地模型判对错；本地模型不可用时，经学生**本次会话**同意后使用**按学科配置**的云端判题模型；云端不可用或学生不同意时，自动降级为结果页自评。
2. 覆盖所有学科，覆盖题库类训练全部入口（专项 / 错题 / 按题型 / 按板块 / 精选题单 / 变式 / 补偿）与考试。
3. **作答过程不阻塞**：所有非客观题提交后立即进入下一题；对错与自评统一在结果页完成。删除训练轨的「一题一判」内联自评。
4. 考试计分口径保持不变：主观题即使被模型判出对错，也不计入客观题正确率/分数。

## 2. 已确认决策（用户裁决）

| 决策点 | 结论 |
|---|---|
| 题型范围 | 所有非客观题；选择题 / 多选 / 对错题仍走程序比对 |
| 云端同意粒度 | **会话级**（2026-12-14 修订）：每次开始提醒，选择随本次会话携带，不落学生设置 |
| 入口范围 | 题库类训练全部 + 考试；主线课堂练习、自由做题、语文默写/解释/含义、英语背单词不变 |
| 考试计分 | 保持现有口径：主观题不计入客观题正确率/分数 |
| 弹窗时机 | 专项 / 考试开始前 |
| 模型结论 | 最终结论，不允许学生覆盖；只有模型不可用时才落到自评 |
| 作答等待 | 不阻塞；全部在结果页看结果、做自评 |
| 云端模型 | **按学科配置**：数学可用 qwen 系、语文可用 gemini 系，不同学科可不同 |

## 3. 现状盘点（改动前必读）

| 位置 | 现状 | 本次处理 |
|---|---|---|
| `judge-core.service.ts` `judgeQuestion` | 训练/变式/补偿/考试的题中心判题；路由 1c 返回 `needsSelfAssessment`；路由 2 模型失败抛 503 | 改为按「会话判题模式」分流；模型失败降级自评，不再 503 |
| `judge-core.service.ts` `judgeForPractice` | 主线课堂练习（卡中心），数学专用 | **不动**（用户裁决主线不在范围） |
| `ai-core/capabilities/judgment.capability.ts` | `judgment` 场景主模型失败自动走 fallback；无「不用云端」选项 | 增加 `prefer=local/cloud` 与 `allowCloudFallback` 选项；训练/考试链路由 judge-core 关闭内部 fallback、自己编排 |
| `ai-core/infra/prompt-builder.ts` | `judgment` 只解析数学提示词（`math-calculation` / `math-proof`） | 增加语文 / 英语 / 通用学科模板 |
| `ai-core/model-routes.yaml` | `judgment` 只有 math/physics/chemistry/politics；语文/英语回默认千问 | 补齐所有学科路由；云端模型按学科配置 |
| `exams.service.ts` `shouldSelfAssess` | 按学科/题型静态决定是否自评 | 改为按会话判题模式决定 |
| `exams.service.ts` `summarize` | 主观题靠 `is_correct IS NULL` 识别 | 增加 `objectiveCount`，按题型排除主观题 |
| `QuestionRunner.tsx` | 训练轨内联自评：提交后停在当前题自评 | 训练页改为 `deferSelfAssess`：提交即下一题，结果页自评 |
| `AnswerResultList.tsx` | 已支持 `needsSelfAssess` + `onSelfAssess` + `referenceAnswers`（考试结果页在用） | 训练结果页接入同一套 |
| `exam_sessions` | 考试会话表 | 新增 `judge_consent`（`allowed\|denied\|NULL`，本次考试的选择；2026-12-14） |
| 后台模型路由 | `llm_routes(scene, subject, primary_model_key, fallback_model_key)`，UI 已支持 judgment + 全部学科 | 作为云端判题模型的唯一配置入口 |

## 4. 目标行为

### 4.1 模式决策表

本地模型可用性**全局检测**（不按学科）；云端判题模型**按学科配置**。**同意是会话级的**，不持久化、不跨会话复用。

| 本地模型 | 该学科云端判题模型 | 本次会话选择 `judgeConsent` | 判题模式 |
|---|---|---|---|
| 在线 | 任意 | 任意 | `local`（本地优先，免费，不弹窗） |
| 离线 | 已配置 | `allowed` | `cloud`（用该学科配置的云端模型）；**仍弹提醒** |
| 离线 | 已配置 | 未选择 | 弹提醒；允许 → `cloud`，拒绝 → `self_assess` |
| 离线 | 已配置 | `denied` | `self_assess`；**仍弹提醒** |
| 离线 | 未配置 | 任意 | `self_assess`，不弹 |

- 弹窗目的是**提醒用户本地模型没开**、及时开启并避免误用云端产生费用，因此「本地离线 + 云端已配置」时**每次专项/考试都提醒**，与上次会话的选择无关；选择只决定本次会话走云端还是自评。
- **无持久化**：`GET judge-mode` 准备阶段只探测本地、给出 `mode = localAvailable ? 'local' : 'self_assess'` 与 `needsConsent`；`cloud` 在真正判题时由请求携带的 `judgeConsent` 决定。`resolve(subjectId, sessionKey?, consent?)`：本地可用 → `local`；否则仅当 `cloudConfigured && consent==='allowed'` → `cloud`；否则 `self_assess`（会话降级仍优先）。
- 用户可能在弹窗出现后才启动本地模型：本地探测按 30s（在线）/60s（离线）缓存；**弹窗选择后前端会带 `refresh=1` 调一次 `GET judge-mode`，清缓存重新探测**，下一次判题立即按新结果走。本地一旦可用即走本地（即使 `judgeConsent=allowed`）。
- 弹窗出现在专项 / 考试**开始前**；未作出选择前不开始作答。作答页刷新后内存选择丢失、会重新询问。
- 如果本次题单已知不包含任何非客观题，可以不弹窗（可选优化）；未知时按需要弹。

### 4.2 本地模型检测

- 检测对象：`judgment` 路由中的本地模型（`provider === 'local'`），找不到时用注册表里的 `models.local`。
- 探测方式：`GET {baseUrl}/v1/models`，`1.5s` 超时；任何 2xx 视为在线。
  - `baseUrl` 末尾已带 `/v1` 时用 `{baseUrl}/models`。
- 结果缓存 30s；本地判题调用失败后强制标记离线 60s，避免连续吃超时。
- 探测在服务端执行，不依赖浏览器能否访问 `192.168.1.8`。
- **前提：`models.local` 必须存在于 `llm_models`**。`seed-llm-config.ts` / `set-judging-local.ts` 正常会 seed；setup 脚本必须确保 upsert `models.local`，否则 DB 有其它模型但缺 `local` 时（registry reload 只在 DB 全空时回落 YAML）本地探测会永远判离线。

### 4.3 云端判题模型按学科配置（唯一真源）

**云端判题模型 = `llm_routes` 中 `scene='judgment' AND subject=<学科>` 的非本地模型。**

- 推荐配置形态：`primary_model_key = 'local'`，`fallback_model_key = <该学科云端模型>`。
- 解析规则：
  - 该学科路由存在，primary 非 local → 云端模型 = primary；
  - 该学科路由存在，primary 是 local、fallback 非 local → 云端模型 = fallback；
  - 该学科路由存在，primary/fallback 都是 local（或 fallback 为空）→ **云端未配置**（管理员显式选择本地 only，不回落到默认路由）；
  - 该学科路由缺失 → 用默认路由（`default.primary`）兜底并记 warn。
- 默认 seed（后台可随时改，改的是同一张 `llm_routes` 表）：

| 学科 | 本地主模型 | 云端判题模型（默认） |
|---|---|---|
| 数学 | `local` | `qwen3.8-max` |
| 语文 | `local` | `gemini-3.1-pro` |
| 英语 | `local` | `kimi` |
| 物理 | `local` | `qwen3.8-max` |
| 化学 | `local` | `qwen3.8-max` |
| 道法 | `local` | `qwen3.8-max` |

- 后台「模型配置 → 路由」已支持 scene/subject 下拉，本设计**不新增配置表、不新增后台页面**；只在路由列表加一行提示：`judgment` 的 fallback 即该学科云端判题模型。
- 要关闭某学科的云端判题：建一条 `judgment` 路由，primary=`local`、fallback 留空即可（该学科离线时直接自评，不回落默认路由）。
- seed 脚本只**插入缺失**的 `judgment` 路由，不覆盖管理员已改过的云端模型。
- 模型是否真的可用（余额/网络）不做预检：首次调用失败即按 §4.5 降级。

### 4.4 云端同意（会话级，2026-12-14 修订）

- **不存储、不设端点**：不写 `student_settings`，也没有 `POST /api/training/judge-consent`；前端 `judgeConsentStore` 只在内存保存本次会话的选择（`allowed | denied | null`）。
- 弹窗文案（无 emoji、无装饰）：

  > **是否允许使用云端大模型？**
  > 开启云端大模型会产生费用
  > [不允许] [允许]

- 弹窗不可通过点遮罩 / Esc 关闭；必须二选一才能开始。没有写入失败逃生口（选择不落库，无需重试）。
- 选择的作用域：
  - **训练 / 变式 / 补偿**：随每次判题请求携带 `judgeConsent`（`POST /training/judge`、`POST /training/variations/answers`、`POST /training/remediation/answers`），服务端只读请求值、不读库。
  - **考试**：`POST /api/exams/sessions` 接受 `judgeConsent` 并存入 `exam_sessions.judge_consent`；本次考试的提交、后台判题、交卷补判都读取该会话值。
- 前端接线：**开始入口**（专项配置、错题、薄弱点图、考试列表、精选题单、练习记录详情的「重做/同类型」，以及没有独立起始页的变式/补偿）先 `reset()` 再 `ensure(subjectId)`；**作答页**（专项/错题/分段的 run 页面）挂载时 `ensure(subjectId)` 但**不 reset**——起始页刚做出的选择沿用，刷新后 store 为空会重新询问（这是预期）。
- 同意只覆盖「判题」，不改变错题解析生成等其它云端调用。

### 4.5 会话级降级

- 降级状态存进程内存：`Map<sessionKey, { mode: 'cloud' | 'self_assess'; expiresAt: number }>`，TTL 6 小时；访问时惰性清理。
- 进程重启后降级状态清零 —— 下一次判题会重试一次模型；可接受，不落库。
- `sessionKey`：

| 入口 | key |
|---|---|
| 专项 / 错题 / 分段 / 精选题单 | `sp:<studentId>:<sessionUid>` |
| 考试 | `exam:<sessionId>` |
| 单题重做（无 sessionUid） | `redo:<studentId>` |
| 变式 | `variation:<studentId>` |
| 补偿套题 | `remediation:<studentId>:<setId>` |

- **同意与降级的交互**：降级只决定「本会话允许用哪个模型」，不绕过同意——`local` 失败后只有在**本次请求 `judgeConsent==='allowed'` 且该学科配置了云端模型**时才允许切 `cloud`；未同意一律 `self_assess`。`resolve(subjectId, sessionKey, consent)` 中会话降级优先于实时探测：降级为 `self_assess` 直接自评，降级为 `cloud` 仍需 `cloudConfigured && consent==='allowed'`。
- 失败处理（**由 judge-core 编排，capability 内部 fallback 在这条链路关闭**；调用 `judgment.judge(..., { allowCloudFallback: false })`）：
  - `local` 失败 → 标记探测缓存离线 60s；若**本次已同意**且配置了云端模型，本会话切 `cloud` 重试一次；成功则标记本会话 `cloud`、后续都用云端，失败则切 `self_assess`。
  - `cloud` 失败 → 本会话切 `self_assess`。
  - 任何 `self_assess` 降级 → 当前题与后续题都返回 `needsSelfAssessment: true`（结果页自评），**不再抛 503**。
  - 如果保留 capability 的内部 fallback，本地失败会被它吞掉、judge-core 看到的仍是成功，导致「会话不切 cloud / 探测缓存不失效」——这正是必须关闭内部 fallback 的原因。
- 降级只影响判题，不影响作答保存、错题本、积分、掌握度等既有链路。

## 5. 判题路由改造

### 5.1 训练轨 `judgeQuestion`

新增内部入参 `judgeSessionKey?: string`（由调用方从 sessionUid/sessionId/来源派生，**不接受客户端任意值直接作为权限边界**）。

每题判题前解析模式（`JudgeModeService.resolve(subjectId, judgeSessionKey, judgeConsent)`，`judgeConsent` 来自本次请求体，缺省视为未选择、只在本地可用时判题）。路由顺序：

1. 空答案守卫：不变（`unanswered`，不计对错）。
2. `choice` / `multi_choice` / `true_false`：不变（`exact`）。
3. `fill_blank` / `calculation`：**先归一化比对**；相等 → `exact` 判对（所有学科，含语文）。
   - 不等时：
     - 模式 `local` / `cloud` → 模型判题；
     - 模式 `self_assess` → 自评。
4. `short_answer` / `proof`：
   - 模式 `local` / `cloud` → 模型判题；
   - 模式 `self_assess` → 自评。
5. 模型判题失败（超时/4xx/5xx/JSON 解析失败）→ 按 §4.5 降级，当前题返回自评结果（含 `referenceAnswer` / `explanation`），**不返回 503**。

说明：

- 2026-10-28 的「语文非客观题必须在 fill_blank 归一化比对之前直接自评」规则**在本路径废止**：语文填空先做免费的全等短路，不等再按模式判题/自评。`docs/constraints/ai-core.md` 需同步更新。
- 数学/英语 `fill_blank` / `calculation` 归一化不等的题：`self_assess` 模式下由现状的「AI 判」改为「自评」——这是「不同意 = 自判」的必然结果，不是回归。
- `judgeForPractice`（主线课堂练习）保持原路由与内联自评，不受本设计影响。
- `defaultIncorrect` / `SelfAssessmentSettlementService` 的默认错事务结算不变；降级自评仍走既有结算链路。

### 5.2 考试

- 同意在 `POST /api/exams/sessions` 时随请求提交，存入 `exam_sessions.judge_consent`（`allowed | denied | NULL`）；单题提交、后台判题、交卷补判都从该会话行读取（`asJudgeConsent` 宽松归一，脏值按未选择），不再读取任何学生设置。
- 会话判题模式：
  - 模式 `self_assess` → `short_answer` / `proof` 直接自评；`fill_blank` / `calculation` **仍进 `judgeQuestion` 先归一化判等**，相等判 `exact`、不等才自评（保留程序判等，避免「化学填空逐字相同也不判」）；
  - 模式 `local` / `cloud` → 全部非客观题进判题。
- 单题提交：
  - 自评模式：`short_answer` / `proof` 落 `method='self_assess'`、`is_correct=NULL`；`fill_blank` / `calculation` 仍后台 `judgeQuestion`（先归一化判等，不等再自评）；
  - 模型模式：保存优先，后台 `judgeQuestion`；失败 → 立即落 `method='self_assess'`、`is_correct=NULL`（终态自评，**不再作为在途行交卷补判**），并降级本会话；不按错计。
- 交卷 `finalizeSession`：
  - 无参考答案题（`hasAnswer=0`）→ `no_standard_answer`，优先级最高；
  - 非客观题：
    - 未作答 → 保持今天的 `self_assess`（不按错计、不入错题本）；
    - 已作答、仍在途（`method IS NULL`）且模式为模型 → 补判；失败 → `self_assess`；
    - 已落 `method='self_assess'`（降级或自评模式）→ **不再补判**，保持自评；
    - **已判（`is_correct IS NOT NULL`）的题保留原判定**——交卷时会话降级为自评也不覆盖已有 `exact`/`ai` 结果；
    - 自评模式下 `fill_blank` / `calculation` 仍走补判（归一化判等/不等自评），不直接落自评；
  - 客观题：未作答按错计等既有逻辑不变。
- 考试结果页的自评入口/恢复逻辑不变（`needsSelfAssessment` 仍由 `method='self_assess'` 派生）。

### 5.3 主线课堂练习、自由做题（不变）

- `judgeForPractice`、`PracticeService.selfAssess`、`CleanupPhase` / `AnswerModal` 的内联自评**全部保持现状**。
- `freeform_judge` 固定千问、无 fallback，不变。
- `JUDGE_SUBJECTIVE_MODE` 环境变量今后只影响主线 `judgeForPractice`；训练/考试不再读它，改由本设计的模式解析决定。

### 5.4 专项子系统（不变）

- 语文默写（纯程序）、语文解释/含义（`interpretation_judge` / `chinese_meaning_judge`）、英语背单词（`english_word_judge`）已有各自的本地优先路由与结果流程，本设计不改。
- 它们的 `undetermined` / 不计错口径保持不变。

## 6. 前端：作答不阻塞、结果页统一自评

### 6.1 QuestionRunner 增加 `deferSelfAssess`

- 新增布尔 prop `deferSelfAssess`，默认 `false`（保持主线/清理阶段现有内联自评）。
- 训练轨页面（专项 / 错题 / 分段 / 变式 / 补偿）传 `deferSelfAssess={true}`：
  - 不再进入 `self_assess` 视图；
  - fire-and-forget 记录增加 `needsSelfAssess: res.needsSelfAssessment === true`、`referenceAnswer`；
  - 学生提交后立即下一题。
- 考试页本来就是 `showResultFeedback={false}` + 后台判题，不受影响。

### 6.2 结果页统一自评

`AnswerResultList` 已具备能力，训练结果页接入：

| 页面 | 改动 |
|---|---|
| `TargetedRunPage`（组结果 + 总结果） | 传 `onSelfAssess` + `referenceAnswers`；自评成功后更新对应 answers 状态 |
| `ErrorPracticeRunPage` | 同上 |
| `PaperPracticeRunPage`（两处结果列表） | 同上 |
| `VariationRunPage` | 增加结果阶段：一轮变化做完先展示 `AnswerResultList`，自评完再走既有「重拉 / 完成」逻辑 |
| `RemediationRunPage` | 增加结果阶段，同上 |
| `ExamResultPage` | 已支持，不改交互 |

- `referenceAnswers` 从结果记录里的 `referenceAnswer` 汇总（判题响应已带）。
- 自评成功后本地把该题改成 `selfAssessment: 'correct' | 'incorrect'`、`needsSelfAssess: false`，统计与状态图标即时更新。
- 一组只有一道题时，组结果页就在这道题之后出现，行为自然一致。
- 结果页的「待自评」使用现有钟表图标与「我做对了 / 我做错了」按钮；不新增视觉。

### 6.3 开始前的云端同意（会话级）

- 前端 `judgeConsentStore` 内存保存 `consent: 'allowed' | 'denied' | null`，配合全局 `JudgeConsentHost` 弹窗；**无网络写入、无持久化**。
- 统一封装 `ensure(subjectId)` / `reset()`：
  - **开始入口**先 `reset()` 再 `ensure(subjectId)`：`TargetedConfigPage` 的各 start 分支、`ErrorPracticePage` / `WeakPointGraphPage`、`ExamListPage` 的开始考试 / 分段练习、`TrainingHomePage` 的精选题单 open、`PracticeHistoryDetailPage` 的「重做 / 同类型练习」。`VariationRunPage` / `RemediationRunPage` 没有独立起始页，挂载即开始动作，同样 `reset()` 再 `ensure(subjectId)`。
  - **作答页**（`TargetedRunPage` / `ErrorPracticeRunPage` / `PaperPracticeRunPage`）挂载时 `ensure(subjectId)`，**不 reset**：起始页刚做出的选择沿用；刷新后 store 为空会重新询问（这是预期）。
- `GET judge-mode` 返回 `needsConsent=false` 时直接放行；`true` 时弹窗，选择写入内存 store 后继续，并把 `consent` 作为 `judgeConsent` 随后续判题 / 开考请求携带。
- 弹窗不可关闭，必须二选一；无「本轮先自评」等写入失败逃生口。
- 不增加常驻状态条或模式标识（页面只显示对用户有实际作用的内容）。

## 7. 提示词

- 数学：沿用 `judgment/math-calculation.md` / `judgment/math-proof.md`。
- 新增：
  - `prompts/judgment/chinese.md`：语义等价 + 要点命中；参考答案是「示例：…」时按示例处理，不要求逐字一致；允许合理表述差异。
  - `prompts/judgment/english.md`：语义/语法等价；容忍同义词、词序差异、大小写与标点差异。
  - `prompts/judgment/general.md`：物理/化学/道法通用；按学科角色名（`{{subjectLabel}}`）判定结果与关键推理，公式用 LaTeX。
- 三个模板输出同一 JSON：`{ "isCorrect": boolean, "errorType": "logic|calculation|format|missing|null" }`。
- `PromptBuilder.resolveTemplatePath` 的 `judgment` 分支按 subject 选择模板；`JudgmentCapability` 通过 `customVariables.subjectLabel` 注入学科中文名（复用 `SUBJECT_LABELS`）。
- 不改动判题/解析分离原则：判题只判对错，不生成解析。

## 8. API 变更

### 8.1 新增

`GET /api/training/judge-mode?subjectId=<id>`（学生 JWT）

```json
{
  "localAvailable": false,
  "cloudConfigured": true,
  "cloudModelKey": "gemini-3.1-pro",
  "needsConsent": true,
  "mode": "self_assess"
}
```

- `mode`：`local` | `cloud` | `self_assess`；准备阶段只返回 `local`（本地可用）或 `self_assess`（本地不可用），`cloud` 在真正判题时由请求携带的 `judgeConsent` 决定。
- **响应不含 `consent`**（2026-12-14）；`needsConsent=true` 表示本地离线 + 云端已配置，每次会话都提醒。
- `cloudModelKey` 仅用于调试/后台核对，前端不展示。

**已删除**：`POST /api/training/judge-consent`、`student_settings.cloud_judge_consent` 与 `StudentSettingsRepository`（同意改为会话级，不再有服务端写入端点）。

### 8.2 行为变更（路径不变）

- 请求体新增会话级 `judgeConsent?: 'allowed' | 'denied'`（非法值 400，缺省/`null` = 未选择）：
  - `POST /api/training/judge`（训练判题）
  - `POST /api/training/variations/answers`（变式逐题提交）
  - `POST /api/training/remediation/answers`（补偿逐题提交）
  - `POST /api/exams/sessions`（开考/续考；存入 `exam_sessions.judge_consent`，本次考试后续提交/判题/交卷都用它）
- `POST /api/training/judge`、`POST /api/exams/sessions/:id/answers` 等判题端点：模型不可用时不再 503，改为该题 `needsSelfAssessment` / 结果页自评。
- 考试汇总新增 `objectiveCount` 字段。
- `docs/API接口与数据流设计文档.md` 与 `docs/api/openapi.yaml` 必须同步（端点、字段、错误语义）。
- 同步更新 `docs/constraints/ai-core.md`（判题分层）与 `docs/constraints/专项子系统.md`（闸门①/②/③语义：①考试 `shouldSelfAssess` 模式化、② `isSelfAssessNonObjective` 训练路径废止、③前端 `selfAssessEligible` 被 `deferSelfAssess` 绕过）。

## 9. 数据与迁移

```sql
-- tools/db/migrations/2026-12-14_session_judge_consent.sql（幂等）
ALTER TABLE exam_sessions
  ADD COLUMN judge_consent VARCHAR(10) DEFAULT NULL
  COMMENT 'allowed|denied；本次考试云端判题选择；NULL=未选择' AFTER subject_id;

ALTER TABLE student_settings
  DROP COLUMN cloud_judge_consent;  -- 旧的一次性按学生同意，已废弃
```

- 两段 DDL 都以 `information_schema.COLUMNS` + `PREPARE` 守卫幂等（列已存在/已不存在时跳过）。
- 同步更新 `tools/db/schema.sql`：`exam_sessions` 增列、`student_settings` 删列。
- 不新增表；训练/变式/补偿的同意随请求携带，不落库；会话降级也不落库。
- `llm_routes` 的 judgment 路由补齐用 seed 脚本（只插入缺失行）。

## 10. 考试计分口径（保持现状）

`ExamsService.summarize` 增加 `objectiveCount`，并按题目类型排除主观题：

- 本场考试的判题模式由 `exam_sessions.judge_consent`（开考时写入的会话级选择）解析，交卷补判与结果页自评沿用同一会话值；
- `subjectiveTypes = short_answer | proof`；
- `subjectiveCount`（现有语义）= `is_correct IS NULL` 且非 `no_standard_answer` 的题数（待自评）；
- `objectiveCount` = 有定论（`is_correct IS NOT NULL`）且非主观题型的题数；
- `correctCount` / `earned` / `accuracy` 只统计非主观题型；
- 模型判过的主观题：结果列表显示对错/正确答案，但**不计入** `objectiveCount` / `correctCount` / `accuracy`；
- `totalCount` / `unscoredCount` 语义不变；
- 前端 `ExamResultPage` 的「客观题总数」改用 `summary.objectiveCount`，不再用 `totalCount - subjectiveCount`；
- 「主观题（自评）」卡片文案改「待自评」——`self_assess` 模式下 `fill_blank` / `calculation` 也会落在这里，继续叫「主观题」不准确。

## 11. 错误处理与可观测性

- 本地探测失败：静默（debug 日志），按离线处理。
- 模型判题失败：`warn` 日志（学科、题号、模式、错误摘要），降级自评；不返回 503。
- 云端未配置：`debug` 日志；按自评处理。
- 同意缺失/脏值：请求缺省或非 `allowed|denied` 的 `judgeConsent` 视为未选择（请求体非法值 400；读库脏值由 `asJudgeConsent` 宽松归一为 `undefined`），本题按自评（失败安全）。
- 降级状态仅在内存；进程重启后重试模型一次，可接受。
- 不新增埋点事件；自评仍发既有 `self_assess_answered`。降级只记服务端日志。

## 12. 测试计划

### 后端

- `JudgeModeService`：本地在线/离线 × 云端配置/未配置 × 本次请求 `judgeConsent` 三态（`allowed`/`denied`/缺省）；`status` 不返回 `consent`；probe 缓存与失败失效；降级状态读写与 TTL，降级 `cloud` 仍需本次同意。
- `JudgmentCapability`：`prefer=local/cloud/auto`；`allowCloudFallback=false` 时不调云端；主/备模型选择按学科；语文/英语/物化道模板解析。
- `JudgeCoreService.judgeQuestion`：四种题型 × 三种模式；fill_blank 全等短路；模型失败降级返回 `needsSelfAssessment`（不再 503）；`judgeForPractice` 回归不变。
- `ExamsService`：`shouldSelfAssess` 模式化；后台判题失败落自评；交卷未作答主观题自评；`summarize` 的 `objectiveCount` 与主观题排除；模型判过的主观题不影响客观正确率。
- 请求体 `judgeConsent` 校验：合法值透传、非法值 400、缺省不带；考试开考写入 `exam_sessions.judge_consent`，提交/交卷读取会话值。
- 迁移幂等：`2026-12-14_session_judge_consent.sql` 加列/删列可重复执行。
- 模型路由 seed：只插入缺失 judgment 行，不覆盖已有云端模型。

### 前端

- `QuestionRunner`：`deferSelfAssess` 下非客观题不弹内联自评、立即下一题，记录 `needsSelfAssess`。
- 训练各结果页：待自评项展示参考答案与「我做对了/我做错了」，自评后状态/统计更新。
- 变式/补偿新增结果阶段的完成与自评。
- 同意弹窗：`needsConsent=false` 不弹；`true` 时不可关闭、二选一后继续；选择只存内存、开始入口 `reset` 后重新询问、作答页刷新会重新询问；拒绝后走自评。
- 回归：主线课堂练习内联自评、考试结果页自评、语文专项、英语背单词不变。

### 手工联调

- 本地模型在线：所有学科非客观题本地判，无弹窗。
- 本地离线 + 同意云端：按学科模型判（数学 qwen、语文 gemini 等）。
- 本地离线 + 拒绝：结果页自评。
- 云端调用失败：本会话后续题自评，不再弹 503。
- 同一会话内组结果、总结果、考试结果页都能完成自评。

## 13. 发布与回滚

- 交付一条命令：`bash tools/judge-mode/setup.sh`
  - 应用 `2026-12-14_session_judge_consent.sql`（幂等：`exam_sessions` 加 `judge_consent`、`student_settings` 删 `cloud_judge_consent`）；
  - 运行 `npx tsx src/scripts/seed-judgment-routes.ts`（upsert `models.local` + 只插入缺失 judgment 路由，幂等，不覆盖管理员已改的云端模型）；
  - 调用 `bash tools/services.sh restart`（构建 + 重启，改完即生效）。
- 回滚：
  - 代码回滚到上一版本；
  - 新增列 `exam_sessions.judge_consent` 可保留（默认 NULL，旧代码不读）；被删的 `student_settings.cloud_judge_consent` 不回填（旧代码缺列会报错，回滚代码需同时保留/补回该列，或在回滚前手工加回默认值 `'unasked'`）；
  - judgment 路由不删除（旧代码只用 math 路由，不受多余行影响）。

## 14. 风险与限制

- 本地 27B 模型对语文主观题判定质量可能不如云端；模型可用时学生无法覆盖结论。这是用户明确选择的取舍。
- 云端模型不可知性：配置存在不等于可调用；首次失败才降级。
- 本地模型上下文 32k，长语文材料可能超限 → 调用失败 → 降级云端/自评。
- 降级状态不持久化；进程重启会重试一次模型。
- 训练结果页新增自评入口会改变现有交互（去掉内联自评），属于本次用户明确裁决。
- `JUDGE_SUBJECTIVE_MODE` 对训练/考试失效，仅保留主线语义；文档与回归需同步。

## 15. 非目标

- 不改主线课堂练习、自由做题入口的判题与内联自评。
- 不改语文默写/解释/含义、英语背单词专项的判题链路。
- 不改考试发分、错题本、掌握度的既有规则。
- 不做学生端「改判/申诉」按钮。
- 不做云端模型可用性预检或自动切换多个云端模型（按学科配置一个，失败即降级）。
- 不新增后台配置页面；复用现有「模型配置 → 路由」。