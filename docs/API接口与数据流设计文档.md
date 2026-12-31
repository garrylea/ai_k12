# K12 智学系统 — API 接口与数据流设计文档

> 版本：v4.27
> 对应文档：
> - [K12智学系统-产品需求文档.md](./K12智学系统-产品需求文档.md)（PRD）
> - [K12智学系统-架构设计文档.md](./K12智学系统-架构设计文档.md)（架构）
> - [UX-UI设计文档.md](./UX-UI设计文档.md)

---

## 1. 文档说明

### 1.1 目的

本文档是面向前后端开发的 API 契约与数据流实现基准。它承接架构设计文档 §5/§7 的高层描述，细化到每个端点的 HTTP 方法、路径、请求/响应结构、数据流调用序列，使前端 `services/` 层与后端 Controller/Service 层可同步启动。

### 1.2 范围

- 所有 REST API 端点（MVP 必做 + P1/P2 标记）
- 核心业务流程的端点级时序
- 前端页面与 API 的映射关系

### 1.3 与上游文档的关系

| 本文档章节 | 引用上游文档 |
|---|---|
| §3 服务分组 | 架构 §7.1、§4.2 |
| §5 数据流 | 架构 §5、PRD §6/§7 |
| §6 前端映射 | UX 文档、PRD §6/§7、前端路由 |
| §7 MVP 范围 | PRD §13、架构 §10.1 |

### 1.4 术语表

| 术语 | 含义 |
|---|---|
| 主线 | 课程闯关路径，错题清零是解锁前置条件 |
| 辅线 | 自由探索/答疑路径，不影响主线进度 |
| 清零 | 错题做对一次后从待清零列表移除 |
| 变式 | 基于原题知识点/题型/难度动态生成的新题 |
| 兜底 | AI 连续 3 次引导失败后的完整解析输出 |
| 温和阻断 | 非学习内容不封禁，而引导回学习场景 |

---

## 2. 设计约定

### 2.1 基础 URL 与版本

- 开发环境：`http://localhost:3000/api`
- 生产环境：`https://api.example.com/api`
- **MVP 不引入 URL 版本号**（`/api/v1` 留待 P1），统一使用 `/api/*`

### 2.2 认证

- REST：请求头携带 `Authorization: Bearer <JWT>`
- JWT Payload 至少包含：`userId`、`role`（`parent` / `student`）、`familyId`
- 学生子账号 JWT 额外包含：`parentId`

### 2.3 通用响应体

```json
{
  "code": 0,
  "message": "success",
  "data": { ... }
}
```

- `code = 0` 表示成功；非 0 为业务错误码
- HTTP 状态码：200 成功，400 参数错误，401 未认证，403 无权限，404 资源不存在，429 限流，500 服务端错误

> **2026-09-16 实现注（POST 的成功码是 201，不是 200）**：NestJS 的 `@Post` 默认返回 **201**，
> 本仓没有端点用 `@HttpCode(200)` 覆盖，所以**所有 POST 成功时实际是 201**（实测
> `/api/training/vocabulary/*` 的三个 POST 均返回 201）。§4 端点清单里历史行写「200 成功」属笔误。
> `openapi.yaml` 中 2026-09-16 之后新增的 POST 端点按实际行为记 `'201'`；历史端点未逐个回改
> （改动面大、且不影响调用方——前端一律只看 `code` 字段）。以 `2xx` 判断成功即可。

### 2.4 错误码

| 错误码 | 说明 |
|---|---|
| 0 | 成功 |
| 1001 | 参数校验失败 |
| 1002 | 资源不存在 |
| 1003 | 无权访问（非本人数据）；auth 端点现行语义另见下方实现注（未登录/token 失效 401） |
| 1013 | 账号已在其他设备登录（单点登录互踢：新登录后旧 token 下次请求失效，见 §4.1 注） |
| 1004 | 操作被拒绝（如未清零强行解锁） |
| 1005 | AI 额度不足 |
| 1007 | 优惠券无效或已过期 |
| 1008 | 订单已支付或已取消；**现行实际语义：请求过于频繁**（含精选题每日新题集上限，见下方实现注） |
| 1009 | 支付失败（第三方平台返回错误） |
| 2001 | 学习无关内容（AI 阻断）；**订阅门禁复用**（2026-09-30 起，见下方实现注） |
| 2002 | 订单状态不允许该操作（已有 pending 单换套餐/渠道下单 / 取消非 pending 单 / 终态单再操作） |
| 2003 | 支付渠道异常（下单失败 / 渠道未配置，HTTP 503） |
| 2004 | 渠道尚未确认支付（含查单金额不符，拒绝入账） |
| 2005 | 套餐不存在或已下架 |
| 3001 | 积分余额不足（兑换被拒） |
| 3002 | 未达该奖励的段位门槛 |
| 3003 | 奖励已下架 |
| 3004 | 兑换已关闭（`controls.reward_redemption_enabled = 0`） |
| 3005 | 档位不存在（家长批量保存分值时某个 `(taskCode, tierKey)` 查不到） |
| 4202 | 本卷存在未交卷且未超时的考试或未完成的分段练习，暂不能在本卷生成副本（HTTP 409；教研写时复制编辑 / fork 门禁） |
| 5000 | 服务内部异常（HTTP 异常过滤器的未知错误兜底；SSE 链路以 `error` 事件下发） |
| 5501 | 图片解析失败（MinerU 失败 / 超时 / 缺页，HTTP 502；做题入口） |
| 5503 | 识图未启用 / 未配置 MinerU Token（HTTP 503；做题入口，配置态问题不算「解析失败」） |
| 5502 | AI 上游处理失败或结果解析失败（HTTP 502；SSE 链路以 `error` 事件下发，可重试） |

> **2026-09-17 实现注（积分错误码语义）**：`3001`–`3005` 由 `points` 模块抛出（§4.20 / §4.21）。凡「不满足条件」的拒绝都发生在事务之前，失败时**零写入**（不会留下半张兑换单/半批规则）；入参格式错误仍沿用 `1001`、资源不存在沿用 `1002`。

> **2026-08-14 实现注（auth/parent 端点现行语义，与上表历史规划并存）**：1003 = 未登录/token 失效/用户名或密码错误/账号已停用（auth 与角色守卫）；**1013 = 账号已在其他设备登录（单点登录互踢，2026-10-10 起，见 §4.1 注）**；1004 = 该手机号已注册/用户名已存在；1005 = 无权访问该资源（角色守卫）/无权操作该学生（归属校验）；1008 = 请求过于频繁（登录限流 10 次/分/IP；**2026-11-28 起含精选题每日新题集上限**：每生每自然日最多新建 10 个新题集，重复推荐同一题集不占额度，超限 HTTP 429/1008，见 §4.32）。

> **2026-08-18 实现注（admin 端点现行语义）**：1009 = 连通性测试失败（`POST /api/admin/routes/validate-connection` 返回，message 含 provider 原始错误，HTTP 502）；上表 1009=支付失败 为 P2 Billing 设计占位（Billing 未实现），两者不冲突。

> **2026-09-18 实现注（家长端学情端点归属校验）**：`/api/parent/students/{studentId}/*`（仪表盘除外的 reports / errors / chat-logs）第一行都过 `requireOwnedStudent`，沿用**两个不同的码**：`studentId` 不存在（或已软删）→ **404 / 1002**；`studentId` 存在但属于**别的家长** → **403 / 1005**（**不是 404**，别照抄「不泄漏存在性」）。`chat-logs/{dialogueId}` 另有二次校验：会话不属于该学生 → **404 / 1002**。非 parent 角色 → 403 / 1005（`RolesGuard`）。

> **2026-09-30 实现注（订阅收费 2xxx 语义）**：`2001`–`2005` 由 billing 模块（§4.14 / §4.15 / §4.17）抛出。`2001` = **订阅门禁**（全局 `SubscriptionGuard`：学生角色订阅过期时一切学生端点 403/`{code:2001}`「订阅已过期，请联系家长续费」，豁免清单见 §4.14 门禁注）——与上表历史规划「学习无关内容（AI 阻断）」并存；AI 内容阻断现行实际用 `1010`（ai-core `errors.ts`）。`2002` = 订单状态机拒绝；`2003` = 支付渠道异常（HTTP 503）；`2004` = 渠道未确认支付（含金额不符）；`2005` = 套餐不存在/下架。billing 内的归属/角色校验沿用 `1005`（家长订单归属校验与 RolesGuard 同码，刻意一致）。

### 2.5 文件上传约定

- 统一走 `POST /api/files/upload`，返回 `{ fileId, url }`（PDF 上传额外返回 `taskId` 供 SSE 监听提取进度）
- 其他接口通过 `fileId` 或 `url` 引用文件
- 手写/拍照答案提交时，先上传文件，再在答案接口中传入 `attachmentFileIds`

### 2.6 幂等性

- 所有涉及资金/奖励/写入的 mutation 接口支持 `Idempotency-Key` 请求头
- 服务端以 `Idempotency-Key` + `userId` 为维度做 24h 去重

---

## 3. 服务与接口分组

| 分组 | 前缀 | 主要职责 | 对应架构 §4.2 |
|---|---|---|---|
| Auth | `/api/auth` | 登录、注册、登出 | Auth Service |
| Users | `/api/users` | 家长/学生账号、子账号管理 | Auth Service |
| Progress | `/api/progress` | 按学科记录的学生学习进度与解锁状态 | Progress Service |
| Content | `/api/content` | 学科、版本、单元、课、卡片、知识点、题库 | Content Service |
| Knowledge Graph | `/api/knowledge-graph` | 知识点关系、薄弱点、学情 overlay | KnowledgeGraphService |
| Assessment | `/api/assessment` | 作业、单元测、期中期末、成绩报告 | Assessment Service |
| AI | `/api/ai` | 苏格拉底辅导、判题、组卷、解析、变式、报告 | AI-Agent 中枢 |
| Refinery | `/api/refinery` | 图片/PDF 题目识别与提取 | Data Refinery |
| Files | `/api/files` | 文件上传、签名 URL | 基础设施 |
| ~~ErrorBook~~ | ~~`/api/error-book`~~ | **已废弃（2026-09-20 用户裁决）**：后端 `error-book` 模块已于 2026-08-07 整体删除，本族 9 个端点**从未在现行代码中存在**（文档先于代码写下）。错题**机制**仍在（PRD §7.4，`main_error_books` 表 + `MainErrorBooksRepository`），写入由 practice / training / exams 三个模块承担，读侧为家长端只读聚合；学生端错题练习走 Training `GET /api/training/error-book`。新代码勿引用 | ~~ErrorBook Service~~ |
| Conversations | `/api/conversations` | 会话创建、消息读写、上下文加载 | ConversationService |
| ~~Rewards~~ | ~~`/api/rewards`~~ | **已废弃（2026-09-29 用户裁决，详见 §4.12）**：本族 7 个端点从未实现。闯关激励由 §7.13 积分系统承担，实际端点见 §4.21 / §4.22（Points + 家长端积分/兑换） | ~~Reward Service~~ |
| Parent | `/api/parent` | 报告、对话回放、目标、管控、预警 | ParentAdmin Service |
| Quota | `/api/quota` | 订阅状态视图（三角色）、在售套餐目录、AI 用量聚合（仅家长，rolling 30 天近似口径） | Billing Service（`modules/billing`） |
| Billing | `/api/billing` | 家长订单（下单/列表/详情/取消/「我已付款」兜底）+ 渠道异步回调（免 JWT）+ admin 人工补单（`/api/admin/billing/*`） | Billing Service（`modules/billing`） |
| Practice | `/api/practice` | 课堂练习答题判对错（practice 卡片） | Practice Service |
| Training | `/api/training` | 错题练习与专项训练（辅线学习闭环：错题筛选/重做判题/提示/专项抽题） | Training Service |
| Exams | `/api/exams` | 真题试卷考试（选卷/开考/逐题作答/交卷/结果，过期自动收卷） | Exams Service |
| Points | `/api/points` | 闯关积分：学生端查询（概览/流水/档位/奖励）+ 全量段位表，只读 | Points Service |
| ParentPoints | `/api/parent/students/{studentId}/points*` | 家长端积分：分值规则、兑换、奖励清单、汇率设置 | Points Service |
| DeviceControl | `/api/student/learning-sessions`、`/api/student/device-commands`、`/api/parent/students/{studentId}/*` | PC App 学习管控：单次学习锁定（学生端取或建 / 结束 / 轮询兼心跳）与家长解除命令 | DeviceControl Service |
| Dev | `/api/dev/handwriting` | 手写汉字识别率调研（dev-only：模型清单 + 图片转写；不落库、无埋点、限 admin） | ai-core（`modules/dev`） |
| Freeform | `/api/freeform` | 做题入口：题图/文字识别切题 + 判题 SSE（freeform 题隔离，不发分/不写练习记录/不更新掌握度） | Freeform Service |
| Research | `/api/research` | 教研（researcher）：试卷列表/明细/改名/删卷、题目五字段纠错、共享资料与私有资料修改、图片上传/清理/GC、内容审计日志；改答案不回填历史数据 | Research Service（`modules/research`） |
| StudentFeaturedSets | `/api/student/featured-sets` | 学生精选题单：推荐、完整列表、未读摘要、打开题单（内容与年级分发，不发积分） | FeaturedSets Service（`modules/featured-sets`） |
| ResearchFeaturedSets | `/api/research/featured-sets` | 教研精选题单：审核列表/详情/角标、按年级发布、拒绝、重新审核、撤回；只看推荐票聚合 | FeaturedSets Service（`modules/featured-sets`） |

---

## 4. REST 端点清单

### 4.1 Auth — `/api/auth`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| POST | `/api/auth/register` | 家长注册（手机号 + 密码 + 可选姓名；**注册即登录**，直接返回 parent token） | MVP |
| POST | `/api/auth/login` | **三角色统一登录**：按 admins(username) -> parents(手机号) -> students(username) 顺序查询命中，签发带 `role` 的 JWT；限流 10 次/分/IP（超限 1008） | MVP |
| POST | `/api/auth/logout` | 登出，使当前 Token 失效 | MVP |
| POST | `/api/auth/password/reset-request` | 请求重置密码（已实现：MVP 阶段为模拟验证码，直接在响应 `data.code` 返回并展示于页面；未注册手机号报 1002；同号 60s 重发间隔报 1008） | MVP |
| POST | `/api/auth/password/reset` | 确认重置密码（已实现：验证码 + 新密码；验证码错 5 次作废报 1003；成功不失效旧 token） | MVP |
| GET | `/api/auth/me` | 获取当前登录身份 | MVP |

> **2026-10-10 实现注（401 错误码与单点登录互踢）**：JWT 保护端点的 401 分两码——

| 错误码 | HTTP | 说明 |
|---|---|---|
| 1003 | 401 | 未登录 / token 失效 / 用户名或密码错误 / 账号已停用 |
| 1013 | 401 | 账号已在其他设备登录（单点登录互踢：新登录后旧 token 下次请求失效） |

互踢口径：**同账号同角色**互踢（学生在两台设备登录互踢；家长/admin 同理；不同账号互不影响），实现为 token 版本号 `seq`（`auth_sessions` 表 + 进程内 `SessionRegistry`，登录/注册时 bump）。**惰性失效**——被踢端在**下一次请求**时收到 401/1013（学习页心跳 30s 内感知，其他页面到下次操作）；前端 `api.ts` 全局拦截 1013 清登录态跳 `/login?kicked=1`。同浏览器多标签页共用同一登录态（同一 token）不受影响；修改/重置密码**不踢**已发 token（维持现状）。请求路径零额外 DB 往返（内存比对 O(1)）。

### 4.2 Users — `/api/users`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/users/parents/me` | 当前家长资料 | MVP |
| PATCH | `/api/users/parents/me` | 更新家长资料 | MVP |
| GET | `/api/users/students` | 当前家长下的学生子账号列表（**已实现，路径为 `/api/parent/students`，见 §4.13**） | MVP |
| POST | `/api/users/students` | 创建学生子账号（强制年龄/年级）（**已实现，路径为 `/api/parent/students`，见 §4.13**） | MVP |
| GET | `/api/users/students/{studentId}` | 学生资料 | MVP |
| PATCH | `/api/users/students/{studentId}` | 更新学生资料 | MVP |
| DELETE | `/api/users/students/{studentId}` | 删除学生子账号 | P1 |
| GET | `/api/users/students/{studentId}/settings` | 学生 UI 设置（主题、字号、动效） | MVP |
| PATCH | `/api/users/students/{studentId}/settings` | 更新学生 UI 设置 | MVP |

### 4.3 Progress — `/api/progress`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/progress/students/{studentId}/overview` | 各学科进度总览：每科的当前单元/课、下一解锁节点、清零状态 | MVP |
| GET | `/api/progress/students/{studentId}/subjects/{subjectId}` | 单学科完整进度与解锁链（家长关注具体科目时调用） | MVP |
| GET | `/api/progress/students/{studentId}/star-map?subjectId=` | 单学科知识星图：把学生进度 overlay 到教材结构，返回可直接渲染的章节/小节树（含解锁/锁定/进行中状态）。服务端从 JWT 取 studentId（URL 段仅作资源定位，须与登录身份一致，否则 403）；教材版本按学科 + 学生学段（grade_band）解析；学期按 `progress.current_semester_id` 选择，无进度记录时回退到该年级 `sort_order` 最小学期（上册）。P2.1 星图页调用。 | MVP |
| POST | `/api/progress/update` | 学生翻页时上报当前卡片位置，更新 `current_card_sort` 与 `next_unlock_type`；遇到 practice 卡片切换为练习阶段，到达最后一页自动推进到下一课或标记学科完成。复习（往前翻页）不会回退进度。当 `reason=not_current_lesson` 时返回 `currentLessonId`，供前端获取当前进度中的下一课 ID。**清零硬门禁（2026-09-29，§6.1/§7.4）**：本课之前（`lesson_id < 本课`）还有未清零的 `source='practice'` 错题时，本课任何进度更新都被拒，返回 `reason=cleanup_incomplete`（与前端「错题清零」阶段同一谓词；本课自身刚产生的错题不在判定范围，不阻塞本课完成）。响应：`{advanced, nextLessonId, completed, nextUnlockType, reason?, currentLessonId?, points?}`；`points` = `{awarded, balance, levelUp: {from, to}\|null}`（`from`/`to` 是**段位 code 字符串**，如 `pichai`/`zhutie`），为学完一课的发分结果（丙类 `mainline_lesson`，2026-09-17）。**`points` 仅在 `advanced=true`（推进到下一课 / 完成学科）时存在**——`advanced=false` 的分支（复习回翻、`practice_incomplete`、`cleanup_incomplete`、`not_current_lesson` 等）不发分，该键整体缺省（JSON 里没有，不是 0）；发分故障时同样缺省。P2.2 课程详情页调用。 | MVP |
| POST | `/api/progress/students/{studentId}/events` | 记录学习事件（由 Assessment/Reward 内部调用或开放） | P1 |

> **学生当前学期的确定规则**：`progress` 表（unique `(student_id, subject_id)`）的 `current_semester_id` 是唯一事实源，由家长端在配置/开通学生时写入（如九年级生选九上或九下）。星图与后续学习流程一律读此字段决定展示哪一册；系统不按日历自动推断学期。学生尚无 `progress` 记录时，star-map 回退到该学段教材版本中 `sort_order` 最小的学期（即上册）作为默认展示。

### 4.4 Content — `/api/content`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/content/subjects` | 学科列表 | MVP |
| GET | `/api/content/subjects/{subjectId}` | 学科详情 | MVP |
| GET | `/api/content/versions` | 教材版本列表（可按学科/学段过滤；响应含 `edition` 版次标记，空=2012 课标旧版） | MVP |
| GET | `/api/content/versions/{versionId}` | 版本详情 | MVP |
| GET | `/api/content/versions/{versionId}/units` | 单元列表 | MVP |
| GET | `/api/content/versions/{versionId}/units/{unitId}` | 单元详情 | MVP |
| GET | `/api/content/versions/{versionId}/units/{unitId}/lessons` | 课列表 | MVP |
| GET | `/api/content/versions/{versionId}/units/{unitId}/lessons/{lessonId}` | 课详情 | MVP |
| GET | `/api/content/versions/{versionId}/units/{unitId}/lessons/{lessonId}/cards` | 教材卡片列表 | MVP |
| GET | `/api/content/cards/{cardId}` | 单张卡片内容 | MVP |
| GET | `/api/content/knowledge-points` | 知识点列表/搜索 | MVP |
| GET | `/api/content/knowledge-points/{knowledgePointId}` | 知识点详情 | MVP |
| GET | `/api/content/questions` | 题库查询（按知识点/难度/来源/题型） | MVP |
| GET | `/api/content/questions/{questionId}` | 题目详情 | MVP |

### 4.5 Knowledge Graph — `/api/knowledge-graph`

**支持学科**：数学 / 英语 / 物理 / 化学 / 道法（`subjectId ∈ {1, 3, 4, 5, 9}`；语文无知识点体系，2 一律 400 / code 1001）。全部为**只读**端点，`studentId` 必须等于 JWT 的 `sub`（不符 403 / code 1005），`subjectId` 不在 `{1,3,4,5,9}` 一律 400 / code 1001（错误文案：「subjectId 仅支持 1 / 3 / 4 / 5 / 9」）。

**掌握度写入口（2026-11-07 起）**：`student_knowledge_mastery` 由**判题出口 + 自评出口**共同回写——客观题判对/判错、主观题自评「我做对了/做错了」都按同一公式累加（`mastery_score = correct / (correct + error)`，`level = FLOOR(5 * score)`）；空答案/未作答/判题失败不写。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/knowledge-graph/knowledge-points/{id}/relations` | 知识点前置/包含关系（`knowledge_relations` 表零数据，**降级 P1**） | P1 |
| GET | `/api/knowledge-graph/students/{studentId}/mastery` | 学生知识点掌握度 overlay：全树 + 掌握度，`?subjectId=1|3|4|5|9` | MVP |
| GET | `/api/knowledge-graph/students/{studentId}/weak-points` | 薄弱点候选 + 一条推荐，`?subjectId=1|3|4|5|9&limit=1`（limit 1–10） | MVP |
| GET | `/api/knowledge-graph/students/{studentId}/learning-path` | 基于薄弱点的建议复习路径 | P1 |

**`mastery` 返回**：`{ subjectId, nodes[], coverage }`。`nodes[]` 每项含 `id / name / parentId / masteryScore / level / correctCount / errorCount / lastSeenAt / sampleSize / confidence / availableQuestionCount`。

- `masteryScore` 为 **`null` 表示从未作答**（**不是 0**——0 是「很弱」，语义相反）。
- `confidence` 由后端算好下发（`none` 从未作答 / `insufficient` 样本 < 5 / `ok` 可下结论），**前端不重算阈值**（`MIN_SAMPLE_SIZE = 5` 是唯一真源）。
- `availableQuestionCount` 谓词与专项抽题同源：`is_active=1 AND answer <> '' AND` 排除该生「不再展示」。
- `coverage` = `{ coveredQuestions, totalQuestions, uncoveredUnclearedErrors }`，**为请求 `subjectId` 对应学科的口径**（数学/英语/物理/化学/道法五套，按 `subject_id` 过滤）。

**`weak-points` 返回**：`{ subjectId, candidates[], recommendation, reason }`。

- 候选资格（**四条**同时满足）：① 有该生掌握度行 ② `sampleSize >= 5` ③ `availableQuestionCount > 0` ④ **`level <= 2`（掌握度 < 60%，即尚未掌握）**。
  - ④ 是 2026-09-23 真机冒烟后补的：只有前三道时，「零星几条数据」的学生会被推「最该补：你 100% 掌握的知识点」（样本不足的行被 ② 滤掉，只剩满分那行过闸）。阈值 `WEAK_LEVEL_MAX = 2` **与图谱页一级行「N 个待补」共用**，避免「一级行说 0 个待补、推荐条却推它」。
- 排序：`mastery_score ASC, error_count DESC, knowledge_point_id ASC`。
- `recommendation = candidates[0] ?? null`；**无候选仍返回 200**（`reason='no_qualified_candidate'`），前端据此转引导态——**不是错误**。

### 4.6 Assessment — `/api/assessment`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/assessment/students/{studentId}/homework` | 当前待做作业列表（默认当前学科，可传 `?subject=` 筛选） | MVP |
| GET | `/api/assessment/homework/{homeworkId}` | 作业详情（题目列表） | MVP |
| POST | `/api/assessment/homework/{homeworkId}/submissions` | 开始一次作业作答 | MVP |
| POST | `/api/assessment/homework/{homeworkId}/submissions/{submissionId}/submit` | 提交作业 | MVP |
| GET | `/api/assessment/exams` | 考试列表（单元测/期中/期末；默认当前学科，可传 `?subject=` 筛选） | MVP |
| POST | `/api/assessment/exams` | 创建考试（系统触发，如学完单元最后一课） | MVP |
| GET | `/api/assessment/exams/{examId}` | 考试详情 | MVP |
| POST | `/api/assessment/exams/{examId}/submissions` | 开始考试 | MVP |
| POST | `/api/assessment/exams/{examId}/submissions/{submissionId}/save` | 自动保存当前作答 | MVP |
| POST | `/api/assessment/exams/{examId}/submissions/{submissionId}/submit` | 提交考试 | MVP |
| GET | `/api/assessment/submissions/{submissionId}` | 提交记录与状态 | MVP |
| GET | `/api/assessment/submissions/{submissionId}/results` | 批改结果与解析 | MVP |
| POST | `/api/assessment/submissions/{submissionId}/answers/{answerId}/hint` | 请求“下一步提示” | MVP |
| POST | `/api/assessment/submissions/{submissionId}/answers/{answerId}/explain` | 请求 AI 讲解 | MVP |
| POST | `/api/assessment/submissions/{submissionId}/answers` | 提交/更新单题答案（支持附件） | MVP |

### 4.7 AI — `/api/ai`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| POST | `/api/ai/tutor` | 苏格拉底辅导（主线/辅线）；支持可选 `modelMode: 'local'\|'cloud'`（见下方「AI 讲一讲模型选择」注） | MVP |
| GET | `/api/ai/tutor/model-options` | AI 讲一讲打开时探测本地模型可用性（复用 `LocalModelProbe`：GET 本地模型 `/v1/models`，1.5s 超时，在线 30s/离线 60s 缓存，不调模型推理；DB registry 优先/YAML 回落）。返回 `{localAvailable, localModelLabel}`；`localAvailable=false` 时 DiscussDrawer 不显示「本地模型」按钮（仅显示「云端模型」） | MVP |
| POST | `/api/ai/hint` | 生成下一步提示 | MVP |
| POST | `/api/ai/explain` | 生成讲解/重讲 | MVP |
| POST | `/api/ai/grade` | 主观题按步骤给分 | MVP |
| POST | `/api/ai/variation` | 生成变式题（**无独立 HTTP 端点、从未实现**：`VariationCapability` 仅内部使用——补偿套题 AI 补题 + 错题升级变式（§5.4，由 bump-error-levels 内 fire-and-forget 触发）。独立端点留待有直接调用需求时再评估） | MVP（本期未实现） |
| POST | `/api/ai/handwriting/transcribe` | 手写识别转写（语文专项手写输入），见 §4.27 | MVP |
| POST | `/api/ai/report` | 生成学情报告内容 | MVP（本期未实现） |
| POST | `/api/ai/anomaly/detect` | 内部：输入分类（学习/闲聊/异常） | P1 |
| GET | `/api/ai/quota` | 当前家庭账号 AI 额度 | MVP |

> **AI 对话模型选择（2026-12-17，AI 讲一讲 / 辅线答疑 / 做题答疑共用）**：三个入口（`DiscussDrawer` / `AuxiliaryHomePage` / `SolvePage` AI tab）都用共享 `TutorModelChooser` 打开先调 `GET /api/ai/tutor/model-options`，本地可用才显示「本地模型」按钮（否则只显示「云端模型」）；用户选择后每条消息在 `POST /api/ai/tutor/stream`（及 REST `/api/ai/tutor`）携带 `modelMode: 'local'|'cloud'`（与 `mode` 轨道字段不同，勿混）。
> `modelMode=local` 只调本地模型 `local`；`modelMode=cloud` 按 `tutoring` / `freeform_tutor` 路由主→备依次尝试（数学/辅线 `qwen3.8-max→deepseek-flash`，做题入口 `freeform_tutor` 2026-12-17 起也配 `qwen3.8-max→deepseek-flash`，过滤 `provider=local` 条目），仅当主模型尚未输出任何 reasoning/content 才切备选；都失败时 SSE `error.message` 带具体模型名（如「目前模型 qwen3.8-max、deepseek-flash 不可用，请联系运营人员处理（原错误文案）」）。
> 不传 `modelMode` 保持旧行为（只调路由主模型）。本地模型不可用且尚未输出时前端弹窗「本地模型不可用，是否使用云端模型？」，确认后以 `modelMode=cloud` + `retry:true` 重试同一轮（不重复写用户消息）；非法 `modelMode` 返回 400/1001。

### 4.8 Refinery — `/api/refinery`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| POST | `/api/refinery/extract` | 实时提取：图片/PDF → 结构化题目 | MVP |
| GET | `/api/refinery/tasks/{taskId}` | 查询提取任务状态与结果 | MVP |
| GET | `/api/refinery/tasks/{taskId}/stream` | SSE 提取进度推送（PDF 上传后自动连接） | MVP |
| POST | `/api/refinery/batch/jobs` | 创建批量处理任务（离线/管理后台） | P1 |
| GET | `/api/refinery/batch/jobs/{jobId}` | 批量任务状态 | P1 |

### 4.9 Files — `/api/files`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| POST | `/api/files/upload` | 通用文件上传（图片/PDF） | MVP |
| GET | `/api/files/{fileId}` | 文件元数据 | MVP |
| GET | `/api/files/{fileId}/signed-url` | 获取临时签名访问 URL | P1 |

### 4.10 ErrorBook — `/api/error-book`（**已废弃，2026-09-20 用户裁决**）

> **本族 9 个端点从未实现**：后端 `error-book` 模块已于 2026-08-07 整体删除
> （见 `plans/2026-08-07-auxiliary-multi-question-disambiguation.md:44`），全仓无
> `@Controller` 使用该前缀，前端也无任何代码调用它。**错题本机制本身仍在**（PRD §7.4：
> `main_error_books` 表 + `MainErrorBooksRepository`），只是没有独立服务与这一族端点 ——
> 写入由 practice / training / exams 承担，学生端错题练习走
> `GET /api/training/error-book`（§4.18），家长端读侧见 §4.13 的 `/errors`。
> 下表保留原文仅供溯源，`openapi.yaml` 对应路径已标 `deprecated: true`。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| ~~GET~~ | ~~`/api/error-book/students/{studentId}/main`~~ | ~~主线错题本列表（默认当前学科，可传 `?subject=` 筛选）~~ | ~~MVP~~ |
| ~~GET~~ | ~~`/api/error-book/items/{errorItemId}`~~ | ~~错题详情~~ | ~~MVP~~ |
| ~~POST~~ | ~~`/api/error-book/items/{errorItemId}/redo`~~ | ~~提交错题重做答案~~ | ~~MVP~~ |
| ~~POST~~ | ~~`/api/error-book/items/{errorItemId}/clear`~~ | ~~标记错题已清零~~ | ~~MVP~~ |
| ~~GET~~ | ~~`/api/error-book/items/{errorItemId}/explanation`~~ | ~~获取 AI 解析~~ | ~~MVP~~ |
| ~~GET~~ | ~~`/api/error-book/items/{errorItemId}/variations`~~ | ~~获取变式题列表~~（变式下发现由 §4.18 的 `GET /api/training/variations/me` 承担，2026-10-11 实现错题升级变式） | ~~MVP~~ |
| ~~POST~~ | ~~`/api/error-book/items/{errorItemId}/variations/{variationId}/submit`~~ | ~~提交变式题答案~~ | ~~MVP~~ |
| ~~GET~~ | ~~`/api/error-book/students/{studentId}/stats`~~ | ~~错题统计与薄弱点（默认当前学科，可传 `?subject=` 筛选）~~ | ~~MVP~~ |
| ~~GET~~ | ~~`/api/error-book/students/{studentId}/clear-status`~~ | ~~当前待清零状态（默认当前学科，可传 `?subject=` 筛选；用于解锁判断）~~ | ~~MVP~~ |

### 4.11 Conversations — `/api/conversations`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/conversations` | 查询会话列表（按学生/时间/类型过滤）。2026-11-14：`scene` 支持逗号分隔多值；`hasChat=1` 只返回「聊过天」的 `aux_freeform`（纯判题会话不显示），供答疑历史同时收做题答疑 | MVP |
| POST | `/api/conversations` | 创建新会话 | MVP |
| GET | `/api/conversations/{dialogueId}` | 会话元数据 | MVP |
| PATCH | `/api/conversations/{dialogueId}` | 更新会话标题 | MVP |
| DELETE | `/api/conversations/{dialogueId}` | 软删除会话（deleted_at，列表自动排除） | MVP |
| GET | `/api/conversations/{dialogueId}/messages` | 消息历史 | MVP |
| POST | `/api/conversations/{dialogueId}/messages` | 发送用户消息（非流式兜底） | MVP |
| GET | `/api/conversations/{dialogueId}/context` | 加载截断后的上下文（供 AI-Agent 内部使用） | P1 |

> **场景分型扩展（2026-11-08 / 2026-11-14）**：`scene` 枚举增加 `aux_freeform`（做题入口的判题 / 答疑会话，`track='auxiliary'`）；`POST /api/conversations` 增加可选 `title`（≤100 字，缺省按 track 兜底），两者细节见 §4.30。**答疑历史列表自 2026-11-14 起同时查 `aux_qna` 与「有聊天消息的 `aux_freeform`」**：`GET /api/conversations` 支持 `scene` 逗号分隔多值 + `hasChat=1`；只提交判题、没聊过天的做题会话仍不显示。

### 4.12 Rewards — `/api/rewards`（**已废弃，2026-09-29 用户裁决**）

> **本族 7 个端点从未实现**（文档先于代码写下，代码里从来没有 RewardsController）。闯关激励已由 **§7.13 积分系统**统一承担（完课即给分、累计升段位、家长按汇率兑换），实际端点见 §4.21（Points，学生端 `/api/points/me*`）与 §4.22（家长端 `/api/parent/students/{id}/points*`、`/reward-catalog`、`/redemptions`）。原「小学虚拟 / 中学物质家长兑现」的独立奖励机制已在 PRD §7.3 废弃（2026-09-29）。新代码勿引用本族端点。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| ~~GET~~ | ~~`/api/rewards/students/{studentId}`~~ | **已废弃**：从未实现，学生端积分流水走 `GET /api/points/me/ledger` | ~~MVP~~ |
| ~~GET~~ | ~~`/api/rewards/students/{studentId}/available`~~ | **已废弃**：从未实现；完课即发分，无「待领取」概念 | ~~MVP~~ |
| ~~POST~~ | ~~`/api/rewards/students/{studentId}/claim/{rewardId}`~~ | **已废弃**：从未实现；发分由业务动作（完课/交卷）在服务端自动完成，无领取动作 | ~~MVP~~ |
| ~~GET~~ | ~~`/api/rewards/students/{studentId}/history`~~ | **已废弃**：从未实现；历史走 `GET /api/points/me/ledger` | ~~MVP~~ |
| ~~GET~~ | ~~`/api/rewards/parents/{parentId}/pending`~~ | **已废弃**：从未实现；家长端看流水走 `GET /api/parent/students/{id}/points/ledger` | ~~MVP~~ |
| ~~POST~~ | ~~`/api/rewards/{rewardRecordId}/redeem`~~ | **已废弃**：从未实现；兑换走 `POST /api/parent/students/{id}/points/redeem` | ~~MVP~~ |
| ~~POST~~ | ~~`/api/rewards/{rewardRecordId}/fulfill`~~ | **已废弃**：从未实现；兑换单状态走 `PATCH /api/parent/redemptions/{id}` | ~~MVP~~ |

### 4.13 Parent — `/api/parent`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/parent/students` | 当前家长名下学生子账号列表（脱敏无密码哈希） | MVP |
| POST | `/api/parent/students` | 创建学生子账号（姓名/用户名/初始密码/年龄/年级；`school_level` 后端按年级推导；连带建 `student_settings`） | MVP |
| PATCH | `/api/parent/students/{studentId}/reset-password` | 重置该学生登录密码（6-32 位） | MVP |
| PATCH | `/api/parent/students/{studentId}/status` | 停用/启用该学生（`isActive`；停用后登录被拒，数据保留，不提供删除） | MVP |
| PATCH | `/api/parent/students/{studentId}` | 编辑学生档案（`{name?, age?, grade?}`，三者至少一项；`age` 3–18 整数、`grade` 取年级白名单，`school_level` 后端按年级推导；写入后刷新 `grade_updated_at` 作为自动升级基准）。**家长端是年级/年龄唯一手工入口**，学生端无入口 | MVP |
| GET | `/api/parent/students/{studentId}/subject-configs` | 按学科教材配置视图：每学科当前配置（`configured`/`started`/`gradeCode`/`term`/`textbookVersionId`/`publisher`/`edition`，未配置学科为按学生年级推导的默认值，不落库）+ 可选项（有数据的年级 → 每年级可用版本含册别，版本按默认规则排序） | MVP |
| PUT | `/api/parent/students/{studentId}/subject-configs/{subjectId}` | 写入/切换该学科教材配置：`{ gradeCode, term, textbookVersionId? }`；versionId 缺省按默认规则选（同学段 edition 非空优先、id 大者优先）；已开始学习且版本/册别变化时**重置该学科学习状态**并返回 `reset: true`（错题/作业记录保留在库，不再展示/不阻塞门禁） | MVP |
| GET | `/api/parent/dashboard` | 家长仪表盘：一次返回名下所有孩子的概览（`lastActiveAt` / `activeDays7` / `unreadAlerts`）+ 各自的按学科卡片（进度 / 正确率累计 / 自评 / 错题待清零 / 考试数）；实时聚合，不落库。考试数只统计整卷（`exam_sessions.scope_key='full'`，选题测试不计入，2026-12-20） | MVP |
| GET | `/api/parent/students/{studentId}/reports` | **实时聚合学情报告（不落库、不调 LLM）**：`?period=weekly\|monthly`（默认 `weekly`，非法值归一化为 `weekly`）。返回 `stats` / `trend` / `subjects` / `weakPoints` / `weakPointsUncoveredCount` / `exams`。考试场次、考试记录（`exams`）与学科正确率/趋势的考试部分只统计整卷 `scope_key='full'`；活跃天数仍包含选题测试交卷（2026-12-20） | MVP |
| GET | `/api/parent/students/{studentId}/errors` | 孩子错题本（只读；分页壳 `{items,page,pageSize,total}`，`pageSize` 服务端固定 20）。query：`subject` / `source`(practice\|discuss\|exam\|targeted\|error_practice\|paper_practice\|auxiliary\|freeform) / `track`(main\|training) / `cleared`(uncleared\|cleared\|all) / `from` / `to` / `page`；`page` 非法 → 400/1001。**轨道分档**（`source` → 档位，唯一真源 = `parent-insights.repo.ts` 的 `TRACK_SOURCES`）：`main` = `practice\|discuss\|exam`；`training` = `targeted\|error_practice\|paper_practice\|auxiliary\|freeform`。孩子**在辅线答疑里问过**的题（`auxiliary`）归 `training`——它进训练轨「错题练习」池、可被做对清零；做题入口的错题（`freeform`）同样归 `training`，2026-11-14 起**有标准答案的题可勾选进错题练习/专项**（`answerable=false` 的纯图片/标注失败题仍不可练），学生也可从错题本「重练」回做题页（2026-11-10） | MVP |
| GET | `/api/parent/students/{studentId}/chat-logs` | AI 对话回放列表（分页壳同 `errors`）。query：`track` / `scene` / `from` / `to` / `q`（**只搜会话标题**）/ `page`。**不提供学科筛选**（`ai_dialogues.subject_id` 约 76% 为 NULL）。**做题入口的 `aux_freeform` 会话一律排除**（SQL 无条件 `scene <> 'aux_freeform'`），`scene` 枚举也不含它 | MVP |
| GET | `/api/parent/students/{studentId}/chat-logs/{dialogueId}` | 单条对话详情：逐句回放，含 `reasoning`（AI 思考链，默认折叠）、`safetyFlag`（闲聊/偏离学习标记）与 `images[]`（孩子随消息发的图片 URL，服务端从 `attachments` 解析、只留 `type=='image'`，无附件时空数组）；不回传 `token_*` / `response_time_ms`。`aux_freeform` 会话与不存在同码（404/1002），不能靠直查 id 绕过列表 | MVP |
| GET | `/api/parent/students/{studentId}/study-time` | **学习时长（会话口径）**。query `from` / `to`（`YYYY-MM-DD`，缺省近 7 天；值非法**宽容回落**默认窗口、不 400；`from > to` 自动交换）。响应 `{totalSeconds, activeDays, byDay:[{date,seconds}], byModule:[{module,seconds}], bySubject:[{subjectId,seconds}], source:'sessions'}`。**口径标注**：这是**显式会话**口径，与 `dashboard.activeDays7` 的**四路时间戳代理并存、不替换**（spec §10，详见 §5.25）——UI 必须并列展示 + 区分文案（如「学习时长（会话）」vs「活跃天数」），**不得悄悄换掉** | MVP |
| GET | `/api/parent/students/{studentId}/today-usage` | **今日已用时长（纯统计，2026-09-23 收缩）**。响应 `{date, activeSeconds, byModule:[{module,seconds}]}` —— **不再有 `limitMinutes` / `exceeded`**：`controls.daily_time_limit_minutes` 已改名 `session_lock_minutes` 并改成「单次登录起算的禁登出窗口」（§4.25），「每日累计上限」这个概念不存在，留着那两个字段就是撒谎（家长会以为还有每日上限）。想看今天用了多久看 `activeSeconds`；想限制用「单次学习锁定」。「今日」由**应用层**算好本地日传入，不用 `CURDATE()`。读前会惰性收尾该学生的孤儿会话（失败只 warn、不 500） | MVP |
| GET | `/api/parent/students/{studentId}/specials` | **专项学情（埋点 Phase 1B）**。query `from` / `to`（`YYYY-MM-DD`，缺省近 7 天；非法**宽容回落**、不 400）。响应四模块 `{dictation,interpretation,meaning,vocabulary}`，每模块 `{units,correct,rate\|null,byDay:[{date,count}]}`，`vocabulary` 多一个 `newWords`。**四个键后端保证都在**（没数据给 `0` / `rate:null` / `byDay:[]`），前端不必判空；`rate` 沿用 `answered=0 → null`（**不许写 0**）。`units` = 作答单位数（默写=篇、解释/含义=句、背单词=题）。口径见 §5.27 | MVP |
| GET | `/api/parent/students/{studentId}/mastery` | **真掌握度（埋点 Phase 1B）**。query `limit`（缺省 10、上限 50；**越界/非法 400/1001，不静默钳制**）。按 `mastery_score ASC, error_count DESC` 取最弱 N 个知识点，响应 `{items:[{knowledgePointId,name,masteryScore(0..1),level,correctCount,errorCount,lastSeenAt\|null}],coveredQuestions,totalQuestions,uncovered}`。**覆盖率三项必须展示**——题库只覆盖**一部分**题（**本文件不写死百分比**：实测数字会随数据漂移，见 `docs/ai-core-changelog.md` 对应条目；2026-09-28 实测量级为约 45%），不展示会让家长以为「孩子的问题只有这几个」。**与 §5.8 的 `weakPoints`（错题数代理）是两套口径、并存不替换**（spec §10） | MVP |
| GET | `/api/parent/students/{studentId}/goals/attainment` | **目标达成（埋点 Phase 1B；2026-09-20 P6.5 起按学科）**。无 query。读 `goals WHERE is_active=1`；**无目标时懒初始化**（`INSERT IGNORE` 只补缺失、**不覆盖**家长已改的值）。**所有目标都是 `(学科, 指标)` 二元组**：在学学科 = `progress` 行的学科 ∪ 固定兜底 {语文,英语} ∩ MVP 白名单 {数学,语文,英语}，按 `subjects.sort_order` 排序；**没有在学学科 → `items: []`**（去配置教材），**绝不编造默认目标**。默认规模 = 数学 3 + 语文 4 + 英语 4 = 11 行；默认值 30 分钟/学科·天、2 课/周、5 道/周、8 篇/周（仅语文）、20 词/天（仅英语）。达成值按 `metric` 分派：`daily_study_minutes` ← `study_sessions` **按学科**（秒→分钟**向下取整**）；`weekly_lessons` ← `lesson_completions` **按学科**（**历史完课补不回来**，从 2026-09-20 起算）；`weekly_clear_errors` ← `main_error_books` **按学科**；`daily_words` / `weekly_passages` ← `special_practice_logs`（该表 `subject_id` 恒 NULL，按 `module` 筛；这两个指标只挂在英语/语文学科上）。响应 `{items:[{metric,subjectId,subjectName,period,title,target,achieved,rate\|null}]}`，`rate = toRate(target, achieved)`（**分母是 target**，为 0 → null；**允许 > 100 = 超额**，前端不截断）。窗口：daily = 今天、weekly = 近 7 天（含今天），由**应用层**算好传参（不用 `CURDATE()`）。返回顺序固定为「学科 sort_order → 指标模板顺序」 | MVP |
| PUT | `/api/parent/students/{studentId}/goals/{metric}` | **改目标值（本模块唯一的写端点）**。路径 `metric ∈ daily_study_minutes \| weekly_lessons \| daily_words \| weekly_passages \| weekly_clear_errors`（**白名单外 400/1001**，白名单**从后端 `GOAL_TEMPLATES` 派生**、不手抄）；body **`{ target: int, subjectId: int }`** —— `subjectId` **必填**（所有目标按学科，路径参数不够定位资源；走 body 以避免再加同深度模板路径），`period`/`title` 由服务端按 `metric` 派生，家长无从自定义。**校验链路 6 步**：归属校验 → `metric` 白名单 → body Zod（`target` 1–9999、`subjectId` 正整数）→ **指标×学科匹配**（如 `daily_words` 只适用英语）→ **该学科是该生的在学学科** → upsert。按唯一键 `(student_id, scope_subject_id, metric)` upsert 并把 `is_active` 置回 1（复活曾被停用的目标）。`reminder_enabled` 恒 0（**提醒本期不做**）。响应 = **该 `(学科, 指标)` 的最新达成情况**（形状同 attainment 的一行），调用方原地替换即可、**不必再 GET**。归属校验同其它家长端点（403/1005、404/1002） | MVP |
| ~~GET~~ | ~~`/api/parent/students/{studentId}/goals`~~ | **已废弃（2026-09-22 用户裁决，详见 §4.24）**：旧目标 CRUD **从未实现**（文档先于代码写下，代码里没有对应 handler）；且**没有 `metric` 维度**，表达不了四类目标。已被上方的 `/goals/attainment` 取代 | ~~MVP~~ |
| ~~POST~~ | ~~`/api/parent/students/{studentId}/goals`~~ | **已废弃（2026-09-22 用户裁决，详见 §4.24）**：同上，从未实现、无 `metric`；创建目标改由 `PUT /goals/{metric}`（服务端幂等 upsert，首次即创建） | ~~MVP~~ |
| ~~PATCH~~ | ~~`/api/parent/students/{studentId}/goals/{goalId}`~~ | **已废弃（2026-09-22 用户裁决，详见 §4.24）**：同上，从未实现；改目标值改由 `PUT /goals/{metric}` | ~~MVP~~ |
| ~~DELETE~~ | ~~`/api/parent/students/{studentId}/goals/{goalId}`~~ | **已废弃（2026-09-22 用户裁决，详见 §4.24）**：同上，从未实现；本期不做「删除目标」，停用走 `goals.is_active`（家长可重新启用，`PUT` 会置回 1） | ~~MVP~~ |
| GET | `/api/parent/students/{studentId}/controls` | **行为管控 —— 预警灵敏度 + 单次学习锁定**。响应 `{alertAwayMinutes, alertIdleMinutes, sessionLockMinutes}`：两个阈值默认 5 / 15（范围 1..180）；`sessionLockMinutes` 是**单次学习锁定分钟数**（1..480，**默认 30**），**`null` = 家长显式解除设置**（未设锁，学生可自由登出）—— **不是 0**，0 不是合法锁定时长（下限 1），拿 0 兜底会让「没设」与「设成 0」混淆。⚠️ **兑换汇率/开关不在本端点**（归 `GET\|PUT .../points/settings`，同一字段两个归属会打架）。读前 `ensure` 建默认行，故三个字段恒有值。归属校验：学生不存在 404/1002、不属于本家长 403/1005。⚠️ **仍不做、页面上也不出现**（用户 2026-09-20 裁决，**勿照 UX §P6.6 原文加回**）：每日最大使用时长、禁用时段、辅线访问开关、拍照解题开关 —— `controls` 的 `disabled_hours`/`alert_level`/`auxiliary_enabled`/`photo_search_enabled` **保留待用**（`daily_time_limit_minutes` 已于 2026-09-23 改名 `session_lock_minutes` 并启用，语义是「单次登录起算」）。见 §4.25、§5.28 | MVP |
| PUT | `/api/parent/students/{studentId}/controls` | **改预警灵敏度 / 单次学习锁定**。body 三个字段**均可选**：`alertAwayMinutes` / `alertIdleMinutes`（均 `1..180` 整数）、`sessionLockMinutes`（`1..480` 整数**或 `null` = 解除锁定**）。校验链：归属校验 → **至少一个字段**（全缺 → 409/1001）→ 范围越界（409/1001；`sessionLockMinutes` 为 `null` 时跳过范围校验）。**只发改动过的字段**（未提供即不动；**`null` 是「清空」不是「不动」**）；返回**回读库里的完整对象**（不是回声入参）。范围校验**两处都有**（controller 的 Zod 是第一道、service 是最后一道）。见 §4.25、§5.28 | MVP |
| POST | `/api/parent/students/{studentId}/device-commands` | **下发解除命令（PC App 学习管控，2026-09-23 实现）**。body `{command}`，`command` 本期只认 `'unlock'`（白名单外 **400/1001**）。⚠️ **没有进行中的学习会话 → 409/1001 且不写任何命令** —— 这是主防线：否则一条命令会悬在那里，解锁掉**将来某次**锁定（`pollAndConsume` 的 10 分钟惰性过期只是兜底）。响应 `{id, command, status:'pending', learningSessionId, createdAt}`（`learningSessionId` 让家长端知道「解除了哪一次」）。按 Nest 默认返回 **201**。归属校验：学生不存在 404/1002、不属于本家长 403/1005。见 §4.25 | MVP |
| GET | `/api/parent/students/{studentId}/learning-sessions` | **进出时间列表（PC App 学习管控，2026-09-23 实现）**。query `days?`（缺省 7、`1..90`）、`limit?`（缺省 50、`1..100`）—— **越界 400/1001，不静默钳制**。响应 `{items:[{id, startedAt, endedAt\|null, online, lockMinutes\|null, lockExpiresAt\|null, unlockedAt\|null}], total}`；`items` 按 `startedAt` 倒序、`total` 是**同窗口总数**（不受 `limit` 影响）。**`online` 由后端算好下发**（阈值 `LEARNING_SESSION_ONLINE_WINDOW_SECONDS = 45` 秒、与客户端 10 秒轮询成对；**已结束的会话永远 `false`**），前端不重算。空结果 `items: []` / `total: 0` 是**正常态，不 404**。见 §4.25 | MVP |
| ~~GET~~ | ~~`/api/parent/students/{studentId}/rewards`~~ | **已废弃（2026-09-29 用户裁决，详见 §4.12）**：从未实现；奖励管理视图由 §4.22 的 `/reward-catalog`（家长配奖励目录）+ `/redemptions`（兑换单历史）+ `/points/ledger`（流水）承担 | ~~MVP~~ |
| GET | `/api/parent/alerts` | **异常预警列表 P6.9（2026-09-20 实现）**。query：`studentId?`（给了就校验归属；**不传 = 全部孩子**，列表带 `studentName`）/ `unreadOnly?`（只认 `'1'`）/ `page?`（≥1，默认 1）/ `pageSize?`（1..50，默认 20）。分页壳同 `errors`。`type ∈ off_topic\|emotional\|sensitive\|abusive\|away\|idle`、`level ∈ info\|warning\|critical`；**「建议家长行动」不入库**，由前端按 `type` 静态映射（spec §3.4）。空结果 `items: []` / `total: 0`（**不是错误**）。见 §5.28 | MVP |
| PATCH | `/api/parent/alerts/{alertId}/read` | **标记预警已读**（幂等，重复标记不报错）。校验链：`alertId` 正整数（否则 409/1001）→ 预警存在（404/1002）→ 属于本家长（403/1005）。返回 `null` | MVP |
| GET | `/api/parent/alerts/unread` | **未读预警轮询（家长端 Banner，2026-09-20 实现）**。无 query：**不分页、不看单个孩子、只返回 Banner 展示字段**——这是它与 `GET /parent/alerts` 的三点区别。服务端先对名下**全部孩子**跑 `closeStale`（补判走神阈值；失败只 `warn`、**绝不把轮询打成 500**），再查未读。响应 `{items:[{id,type,level,message,studentName,createdAt}], total}`：`items` 截**最新 5 条**、`total` 是未读总数（Banner 文案用）。⚠️ 补判的写入在 `maybeRecordHiddenAlert` 内部仍是 `void`（与随后的 SELECT 存在竞态）→ 补判出的预警通常**下一次轮询**（30s 内）才出现在响应里，不是本次。见 §5.28 | MVP |
| GET | `/api/parent/account` | **家长账号信息 P6.10（2026-09-20 实现，只读）**：`{id, name\|null, phone}`。⚠️ **不返回**订阅/额度/订单（那些表不存在，见 §7）。`name` 可为 `null`（注册不强制），前端显示「未设置」 | MVP |
| PATCH | `/api/parent/password` | **家长改自己的密码 P6.10（2026-09-20 实现）**。body `{oldPassword, newPassword}`（旧 1..100、新 6..32）。校验链：Zod（越界 409/1001）→ 旧密码比对（失败 **401/1003**，与登录失败同码）→ 新旧相同（409/1001）。返回 `null`。**不失效旧 token**（改密不 bump seq、不踢已发 token，见 §4.1 注；旧 token 在 7 天有效期内仍可用，与管理员改密一致） | MVP |
| ~~PATCH~~ | ~~`/api/parent/account`~~ | **本批不做（2026-09-20 用户裁决）**：PRD 无「家长改手机号/姓名」的要求。原文阶段 P1 保留作历史，**别按它实现** | ~~P1~~ |
| GET | `/api/parent/messages` | 我的消息（定向 + 全员广播合并，倒序；广播已读回传） | MVP |
| GET | `/api/parent/messages/unread-count` | 未读消息数（顶部铃铛徽章） | MVP |
| PATCH | `/api/parent/messages/{id}/read` | 标记某条消息已读 | MVP |

### 4.14 Quota — `/api/quota`（订阅收费，2026-09-30 实现）

三端点均已实现（`apps/server/src/modules/billing/quota.controller.ts`）。类级 `JwtAuthGuard + RolesGuard`；`/subscription` 与 `/plans` 三角色可读（学生按学生反查家庭、家长/管理员按自身），`/usage` 是 handler 级 `@Roles('parent')`（不能挂类上——会连坐前两个端点）。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/quota/subscription` | 订阅状态视图（三角色统一口径）。返回 `{status: trialing\|active\|expired, planCode, trialEndsAt, currentPeriodEnd, daysRemaining, source: 'trial'\|'order'}`。**截止时刻当刻仍有效**；`source` 按口径推导：有付费期（`current_period_end` 非空）→ `order`，否则一律 `trial`（含无行 expired）。学生被订阅门禁锁定时本端点**豁免**（锁定页要靠它读状态，见下方门禁注） | MVP |
| GET | `/api/quota/plans` | 在售套餐目录（`subscription_plans.is_active=1`），返回 `[{planCode, name, priceCents, durationDays}]`（金额分单位）。DB seed 维护，本期无 admin UI（改价直接 UPDATE） | MVP |
| GET | `/api/quota/usage` | AI 用量聚合，**仅家长**（学生 token → RolesGuard **403/1005**，不是 1003）。JWT sub 即 parent_id，聚合其名下**所有学生**（repo 侧 JOIN students）。返回 `{periodStart, periodEnd, calls, inputTokens, outputTokens, tokensUnknown, byDay: [{date, calls, tokens}]}`。**口径是 rolling 30 天近似**（spec「当前订阅周期」按此落地）：`periodEnd = currentPeriodEnd ?? now`、`periodStart = periodEnd − 30 天`（orders 未存 period_start）；`calls` 是 `COUNT(*)`，**含失败/重试/fallback 行**；`tokensUnknown` = input 或 output 为 NULL 的调用计数（**NULL = 量不到，绝不按 0 混入**，仓规）；`byDay` 只回有数据日、日界随 DB 会话时区（`DATE_FORMAT(created_at)`），单日 tokens = input+output（当日 SUM 全 NULL 按 0 参与该和，不影响 tokensUnknown）。聚合走 **JOIN students 内连接**，`student_id IS NULL` 的匿名行（admin-chat、探活等无学生归属的调用）**不入聚合** | MVP |
| ~~GET~~ | ~~`/api/quota/current`~~ | **已废弃（2026-09-30）**：P2 占位端点，从未实现（订阅/额度当时连表都没有）。现行订阅状态读 `/api/quota/subscription` | ~~P2~~ |

> **订阅门禁（`SubscriptionGuard`，全局 APP_GUARD，2026-09-30）**：学生角色的请求在 `effectiveStatus = 'expired'` 时被拒，**403 / `{code:2001}`**（「订阅已过期，请联系家长续费」）。家长/管理员角色放行（家长必须能进订阅中心）；免 JWT 链路（登录、渠道回调）自然放行；guard 自身查订阅表不经过 guard（防递归）。**豁免清单**（`SUBSCRIPTION_EXEMPT`，有护栏测试钉住——**新增学生端点默认被锁**，要豁免必须显式加清单并同步护栏）：`GET /api/progress/students/{id}/star-map`（锁后学生仍可看星图与锁定态）、`GET /api/quota/subscription`（锁定页读状态）、`GET /api/student/device-commands` + `POST /api/student/learning-sessions` + `PATCH /api/student/learning-sessions/{id}/end`（PC App 壳的 kiosk 轮询/建会话/登出收尾，2026-11-02 补：这三条锁定页自己会发，缺一条就会「请求→2001→整页重载→再请求」无限刷新）。前端 `services/api.ts` 收到 `code=2001` 统一 `window.location.assign('/student/locked')`，**但已在 `/student/locked` 时不再 assign**（assign 同一 URL 仍是整页重载，是上面死循环的另一半）。

### 4.15 Billing — `/api/billing`（订阅收费，2026-09-30 实现）

家长端订单端点 5 个（`billing.controller.ts`，类级 `@Roles('parent')`，学生/管理员 token → 403/1005）+ 裁决结果通知端点 2 个（同 controller，2026-10-01 批④补丁）+ 渠道异步回调 1 个（`billing-callback.controller.ts`，**免 JWT**）。订单归属校验：不存在与不属于同一应答 **403/1005**（`requireOwnedOrder`，不泄露存在性）。所有读路径与下单入口都先 `expireStale()` 惰性翻转超时 pending 单（TTL 120 分钟，`ORDER_PENDING_TTL_MINUTES`）。

| 方法 | 路径 | 状态码 | 说明 | 阶段 |
|---|---|---|---|---|
| POST | `/api/billing/orders` | **201** | 创建订单。body `{planCode, channel}`（channel 枚举 `wechat\|alipay\|manual`；`mock` 仅 `NODE_ENV=test` 或 `BILLING_USE_MOCK=1` 放行，不支持 → 400/1001）。**`manual`（线下转账，2026-09-30 批④，当前付费主路径）**：家长选线下转账（个人微信转给管理员）——**不走适配器**：订单 pending、`channel_trade_no/qr_content` 均 NULL、无渠道调用，家长付款后走 confirm-paid（**note 必填**）转人工裁决（见 confirm-paid 行与 §4.17 claims）。返回 OrderView `{orderNo, paymentStatus, amountCents, planName, channel, createdAt, expiresAt, paidAt, claimStatus?, claimNote?}`。**防串单**：已有 pending 单时——同套餐同渠道**复用返回（不新建行、不调渠道，也是 201）**；换套餐或换渠道 → 400/2002（先取消旧单或等 2h 超时）。套餐不存在/下架 → 404/2005。渠道下单失败 → **503/2003，订单保留 pending**（可取消重下，不自动删行）。`BILLING_USE_MOCK=1` 时 wechat/alipay 也解析到 Mock 适配器（演示模式）。**下单响应不含支付凭证**——`qrContent`/`redirectUrl` 来自订单详情轮询 | MVP |
| GET | `/api/billing/orders` | 200 | 订单列表（当前家长），query `page`（缺省 1）/`pageSize`（缺省 20，1..50），非法值 400/1001 不钳制（仓规）。返回 `{items: OrderView[], total, page, pageSize}`（OrderView 含 `claimStatus/claimNote`——「人工核实中」徽标用） | MVP |
| GET | `/api/billing/orders/{orderNo}` | 200 | 订单详情：OrderView + `qrContent`（二维码内容，画码用）/`redirectUrl`（跳转支付入口，本批恒 null，适配器留接口）。家长下单后**每 3s 轮询本端点**取支付凭证与状态。**批④ 自动到账（2026-09-30）**：订单 pending 且 channel ∈ {wechat,alipay} 时，本端点**限频主动查渠道**（内存 Map 每单 10s 一次；`manual`/`mock` 渠道跳过）——查到渠道已付且金额相符 → 自动 `finalizePaidOrder` 入账（家长扫码后零点击到账，本机部署形态下的主要到账途径）；金额不符拒绝入账留痕；渠道异常**吞掉**照常返回 DB 状态（读路径不因渠道故障而 5xx）。expired 单查到真付款照常入账（2026-09-30 方案 A 裁决） | MVP |
| POST | `/api/billing/orders/{orderNo}/cancel` | **200** | 取消未支付订单（显式 `@HttpCode(200)`，状态迁移语义）。非 pending → 400/2002；并发竞态（读时 pending、写前已被回调/查单终态化）同样 2002。成功返回取消后的 OrderView（`paymentStatus:'cancelled'`） | MVP |
| POST | `/api/billing/orders/{orderNo}/confirm-paid` | **200** | 「我已付款」（显式 `@HttpCode(200)`）：家长点按钮后服务端主动向渠道查单。body 可带 `note?`（≤200 字，线下转账诉求）。已支付 → 入账（已 paid 幂等返回）；**渠道未确认 → 400/2004 且错误体带 `claimStatus:'pending_review'`**——订单打上「待人工裁决」标记（`claim_status='pending_review'`、`claimed_at` 刷新幂等、note 存 `claim_note`），转管理员裁决（§4.17 claims）。**manual 单跳过渠道查单、note 必填**（空 → 400/1001「请填写转账备注」），直接落 claim。已支付返回 `{orderNo, paymentStatus: 'paid', currentPeriodEnd, claimStatus}` | MVP |
| GET | `/api/billing/notices/unread` | 200 | 家长未读裁决通知（批④补丁，2026-10-01）：家长顶栏「裁决结果条」（`BillingNoticeBar`）数据源，顶栏挂载 + 每 30s 轮询拉取。无入参、无分页——**上限 50 条**（repo 保证），`total = items.length`。返回 `{items: [{id, type, orderNo, reason, createdAt}], total}`；`type` 枚举 `claim_approved\|claim_rejected`（approve 的 `reason` 为 NULL）；按 `id` 降序（最新在前）。ack 前**跨页可见**（修批④「驳回不可见」缺陷） | MVP |
| POST | `/api/billing/notices/{id}/ack` | **200** | 「知道了」标已读（显式 `@HttpCode(200)`，状态迁移语义；幂等——已读重复 ack 不重复 UPDATE、同样 200）。body 无。**留痕**：首次置已读时 `logger.log` 一行（noticeId+parentId）。路径 id 非正整数 → 400/1001；通知不存在 → 404/1002；他人通知 → 403/1005。返回 `{ok: true}`（is_read 持久化，刷新不再出现） | MVP |
| POST | `/api/billing/callback/{channel}` | **200** | 渠道异步通知（`channel` 枚举 `wechat\|alipay`，其余 404/1002——非真实渠道没有适配器也就没有其应答格式）。**免 JWT**：渠道服务器不带我们的 token，不挂 JwtAuthGuard/RolesGuard。**显式 `@HttpCode(200)`**；用 `@Res()` 直写响应**跳过响应包装拦截器**（应答必须是裸 JSON/文本，不能包 `{code,data}` 壳）；`main.ts` 开 `rawBody: true`，验签用原始字节不能用重序列化 body。**按渠道应答**：微信成功 `200` JSON `{"code":"SUCCESS"}`、失败 `500` JSON `{"code":"FAIL","message"}`；支付宝成功与失败都是 `200` 纯文本 `success`/`failure`（失败也 200，靠渠道侧重试机制驱动重发）。**安全四道闸**（service，`handleCallback` 永不向外抛）：① 适配器验签（微信 RSA2 四头验签 + **时间戳 ±300s** 新鲜度；支付宝 RSA2 原文验签 + **app_id 与配置比对**）；② 找单 + 渠道串单校验（订单渠道不符拒）；③ **金额比对**（渠道报的 amountCents ≠ `amount_cents` 不入账，logger.warn 留痕人工介入）；④ 状态机（非支付成功通知确认收到即可；已 paid 重复通知**幂等 success**；**expired 订单收到验签与金额校验通过的 paid 回调照常入账（订阅顺延）**；cancelled 单拒绝并 logger.error 留痕待人工）。入账走 `finalizePaidOrder` 单事务（见下方注），失败给 failure 应答促渠道重试 | MVP |

> **入账唯一路径 `finalizePaidOrder`（单事务）**：`markPaidTx` 条件更新（影响 0 行 = 并发已入账 → ROLLBACK 返回 `'duplicate'`，天然幂等）+ `renewWithinTx`（家庭订阅顺延：有效期内顺延**不吞天数**、过期从 now 起算），同生共死、任何一步失败整体回滚。**回调 / confirm-paid / admin mark-paid 三个入口都汇入 finalize，互为幂等兜底**。订单号 `ORD + yyyyMMddHHmmss + 6 位随机`（撞 `uk_orders_no` 重试一次）。数据流见 §5.6。

### 4.16 Practice - `/api/practice`

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| POST | `/api/practice/judge` | 课堂练习判对错。学生在 practice 卡片答题后调用，返回对错、判定方法与解析；答错自动入主线错题本（`main_error_books.source='practice'`）。三路由：(1) 题库命中 + 客观题（choice/multi_choice/true_false/fill_blank）-> exact 答案比对；(2) 题库命中主观题（short_answer/proof 及数学综合题 geometry_synthesis/algebra_synthesis/new_definition/circle_synthesis）或未命中 -> AI JudgmentCapability 判定；(3) 答错 -> 写入 `main_error_books`（未入库的题先经 QuestionStructuringCapability 结构化后插 `questions` 表，结构化失败则 `question_id=NULL` 仅存题面到 `wrong_answer_text`）。AI 判定失败返回 503（`code=5001`，不写错题本）。请求体：`{cardId, lessonId, subjectId, questionText, studentAnswer}`；响应：`{questionId(nullable), isCorrect, method:'exact'|'ai', errorType(nullable, enum: logic/calculation/format/missing), analysis?(string|null，2026-12-21 起：模型判错的出错原因，仅 method='ai' 判错时有值)、hitPoints?/missingPoints?/wrongPoints?(string[]|null，2026-12-24 起：道法简答题按标准答案采分点逐点核对的「答对/缺少/错误」，仅 politics + short_answer 且 method='ai' 判错时有值，其它学科/题型无这些字段), errorBookId(nullable), pointsAwarded: number, awardReason?(enum: daily_limit\|no_rule\|tier_inactive\|genre_unset\|not_cleared)}`（判题不写题解，解析仍由后台/按需生成入 `questions.explanation`）。**积分字段（2026-09-17）**：`pointsAwarded` 是本次调用**实际入账**的积分（甲类 `error_fix`），`0` = 本次未加分——答错 / 未清掉任何错题 / 幂等命中 / 发分失败 / 任何 `awardReason`；`awardReason` 是未发分原因，**幂等命中（`duplicate`）刻意静默**——回 `pointsAwarded: 0` 但不带原因（`duplicate` 会带回历史分值，报出去会让前端弹假 `+N 分`）。题面来源：`cards.content_metadata.questions[].text`（管线抽取）。 | MVP |
| POST | `/api/practice/hint` | 课堂练习提示（AI 生成 + Card 级缓存）。学生在 practice 卡片答题前点「提示」调用。先查 `cards.hints` 缓存（JSON：`{ "<题目文本>": "<提示文本>" }`，key 即「题目标题」）命中直返（不调 AI）；未命中则调 HintCapability 生成分步关键步骤提示（给出解题关键步骤，仍不直接给最终答案）并写回 `cards.hints`，供后续复用（Card 级共享，不分学生，省 AI）。AI 生成失败返回 503（`code=5001`，前端降级显示静态文案，不阻断答题）。请求体：`{cardId, lessonId, subjectId, questionText}`；响应：`{hint, cached:boolean}`。 | MVP |
| POST | `/api/practice/discuss` | 课堂练习「让 AI 讲一讲」（苏格拉底讨论）。学生在 practice 卡片答题前点「让 AI 讲一讲」调用。打开讨论即：① 记入主线错题本（find-or-create 幂等，`main_error_books.source='discuss'`，无论后续答对答错都保留）；② **对话也 find-or-create**（B方案）：错题本记录加 `dialogue_id` 字段，重开时若该对话仍可用则复用，否则新建并回写。前端据 `dialogueId` 走 `POST /api/ai/tutor/stream`（mode=mainline）做苏格拉底式多轮讨论——TutoringCapability 据 `card_id` 解析 `cardContent` 限定范围（只能讨论该卡片内容，不能聊其它），3 次失败/放弃后兜底给完整解析。`questionId` 用 `content_hash` 快查（不调 AI 结构化），未命中则 `question_id=NULL` + `wrong_answer_text` 存题面。请求体：`{cardId, lessonId, subjectId, questionText}`；响应：`{dialogueId, errorBookId, questionId(nullable)}`。 | MVP |
| POST | `/api/practice/discuss-card` | 卡片级「思辨答疑」（苏格拉底讨论）。学生在非 practice 知识卡片上点「思辨答疑」调用。与 `/practice/discuss` 区别：scope=整张卡片（非某道题），**不入错题本**（讨论知识非题目）；服务端按 `(student_id, card_id, track='mainline')` find-or-create mainline 对话，重开同一卡片自动回到同一讨论线。前端据 `dialogueId` 走 `POST /api/ai/tutor/stream`（mode=mainline）做苏格拉底讨论。请求体：`{cardId, lessonId, subjectId}`；响应：`{dialogueId}`。 | MVP |
| GET | `/api/practice/results?cardId={cardId}` | 取该练习卡持久化判题结果（对/错 + analysis 出错原因），驱动 ✓/✗ 跨设备/刷新回显。响应体：`[{questionN, questionText, studentAnswer, isCorrect, method, analysis, errorType}]`。 | MVP |
| DELETE | `/api/practice/results?cardId={cardId}` 或 `?lessonId={lessonId}` | 重置练习记录：`cardId` 清单卡、`lessonId` 清本课全部练习卡（二者互斥，同传/都缺 400）。只删 `practice_results`，不动 `main_error_books`。 | MVP |
| GET | `/api/practice/uncleared-errors?subjectId={subjectId}&lessonId={lessonId}` | 查询学生某学科未清零课堂练习错题（`main_error_books` source='practice' + is_cleared=0），用于「错题清零」门禁。以 `main_error_books` 为唯一真相源，LEFT JOIN `questions` 补全题面，**不再依赖 `practice_results`**（避免两表数据不一致漏检）。进每节课前清空错题本里的 practice 未清题（兜住历史/跳过/写入失败的错题）。同一 `(cardId, questionN)` 重复记录去重保留最早一条。**按当前教材版本过滤**（`progress.textbook_version_id`，经 cards→lessons→units→semesters 链路；家长切换教材后旧版错题不计入门禁）。**课时范围（2026-09-01）**：`lessonId` 可选——传入时只返回「当前课之前」的错题（`lesson_id < lessonId`，星图同款 id 数值序），**本课练习刚产生的错题不触发清零门禁**（刷新本课不弹出「错题清零」阶段，留待进入下一课时再清）；省略时不限课时。`lesson_id` 为 null 的孤儿历史行保守保留。响应：`{errors: [{errorBookId, cardId, questionN, questionText, questionId, lessonId}]}`，计数 = `errors.length`。 | MVP |
| POST | `/api/practice/bump-error-levels` | 错题清零后仍有错误的题，`main_error_books.level` +1 标记未掌握。请求体：`{errorBookIds: number[]}`。 | MVP |
| POST | `/api/practice/self-assess` | 课堂练习主观题自评（`JUDGE_SUBJECTIVE_MODE=self_assess` 模式，卡中心变体）。请求体：`{cardId, lessonId, subjectId, questionN, questionText, questionId?, studentAnswer?, assessment}`；`assessment` 枚举 `correct\|incorrect`（学生自评对错）。补写 `practice_results`（判题时主观题因 `is_correct NOT NULL` 推迟落行，此处 `method='self_assess'`）+ 自评留痕（`question_self_assessments`，`source='practice'`）+ 错题本写入/清零 + **掌握度回写**（2026-11-07，与判题同公式）。`questionId` 可为 null（孤儿题：题库未命中仅存题面——留痕跳过、错题本按 card+题面变体匹配）；`incorrect` 写入/复用 `main_error_books`（`source='practice'`）并触发解析缓存兜底生成，`correct` 清零该题所有未清记录。`cardId/lessonId/subjectId` 非正整数、`questionN/questionText` 缺失或 `assessment` 非法 400。响应：`{code:0, data:null}`。 | MVP |

### 4.17 Admin — `/api/admin`

管理员中枢，全部端点 `@Roles('admin')`（家长/学生/教研员 token 调用返回 403/1005）。**约定**：封家长=连带封其名下所有学生（`BanRegistry` 进程内即时生效，重启从 DB `is_active=0` 重建）；家长/学生列表 `passwordHash` 已脱敏；模型 `apiKey` AES-256-GCM 加密落库，接口只返回打码值。**教研员账号**（2026-11-19）只经 `/api/admin/staff*` 管理，列表/启停 SQL 硬过滤 `role='researcher'`，改密经服务层 role 校验（admin 行一律 404/1002），**不提供创建 admin、角色变更、删除**；admin 账号仍仅 seed 引导。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/admin/dashboard` | 总览统计：学生/家长/模型/今日对话四计数 + 最近注册家长 | MVP |
| PATCH | `/api/admin/password` | 管理员改自己密码（`{oldPassword, newPassword}`，6-32 位） | MVP |
| GET | `/api/admin/alerts/expired` | **预警数据保留期预览**：无入参，阈值固定 30 天（后端常量）。返回 `{retentionDays: 30, cutoff: "<ISO>", total, unread}`；`cutoff` = 服务器当前时间 - 30 天，`created_at < cutoff` 的行会被清理，`unread` 是其中未读条数（**未读也会被删**，让管理员心里有数）。**只读，不删任何行** | MVP |
| DELETE | `/api/admin/alerts/expired` | **清理 30 天前的预警**：无入参，物理删除 `created_at < cutoff` 的行（**含未读**，不可恢复）。返回 `{retentionDays: 30, cutoff: "<ISO>", deleted}`。无过期行时 `deleted = 0`（不是 404）。**用 `DELETE` 而非 `POST`**：`@Post` 默认 201，对「清理」语义不对。**无自动保留期、无 scheduler** —— 只有管理员手动触发（spec §9 已知限制） | MVP |
| GET | `/api/admin/models` | 模型池列表（`apiKeyMasked` 打码返回） | MVP |
| POST | `/api/admin/models` | 新增模型（`providerType` 枚举 `kimi/qwen/deepseek/gemini/openai_compatible`，`apiKey` 加密落库） | MVP |
| PATCH | `/api/admin/models/{modelKey}` | 编辑模型（`apiKey` 留空=不修改；保存即 reload `ModelConfigRegistry` 生效，无需重启） | MVP |
| PATCH | `/api/admin/models/{modelKey}/status` | 启用/停用模型（`{isEnabled}`） | MVP |
| GET | `/api/admin/routes` | 场景路由表列表（含 `scenes`/`providerTypes` 枚举） | MVP |
| PUT | `/api/admin/routes` | 全量保存路由表（事务替换，保存即生效） | MVP |
| POST | `/api/admin/routes/validate-connection` | 模型连通性测试（探活，10s 超时，不落库；失败返回 `1009` 含 provider 原始错误） | MVP |
| GET | `/api/admin/llm-plans` | **打标模型套餐列表**（2026-12-18；仅 `label_model_tags.py` 使用，不影响 `llm_models`/场景路由）。返回 `{plans:[{id,planKey,vendor,displayName,planType,protocol,providerType,baseUrl,apiKeyMasked,priority,isEnabled,source,notes,models:[{id,modelId,modelKey,isDefault,isLabelDefault,isEnabled,lastTestAt,lastTestOk,lastTestMessage}]}], protocols, providerTypes}`；明文 apiKey 不出服务端 | MVP |
| POST | `/api/admin/llm-plans` | **新增套餐**（201）。body `{planKey, vendor, displayName, planType, protocol, providerType, baseUrl, apiKey, priority?, notes?}`：`planKey` `^[a-zA-Z0-9_-]{2,64}$` 唯一（重复 409/1004）；`protocol` 枚举 `openai/anthropic/custom`、`providerType` 枚举 `openai/qwen/kimi/deepseek/local/anthropic`（非法 400/1001）；`apiKey` AES-GCM 加密落库，`source='manual'` | MVP |
| PATCH | `/api/admin/llm-plans/{planKey}` | **编辑套餐**（`planKey` 不可改）：字段同 POST（均可选），`apiKey` 省略或空串=不修改；不存在 404/1002 | MVP |
| PATCH | `/api/admin/llm-plans/{planKey}/status` | 启用/停用套餐（`{isEnabled}`）；不存在 404/1002 | MVP |
| DELETE | `/api/admin/llm-plans/{planKey}` | 删除套餐（级联删除 `llm_plan_models` 下该套餐模型）；不存在 404/1002 | MVP |
| POST | `/api/admin/llm-plans/{planKey}/models` | **给套餐添加模型**（201）。body `{modelId, modelKey?}`；同套餐同 `modelId` 重复 409/1004；套餐不存在 404/1002 | MVP |
| PATCH | `/api/admin/llm-plans/{planKey}/models/{id}` | **修改套餐模型**：body `{modelKey?: string\|null, isEnabled?: boolean}`；`id` 不属于该套餐或不存在 404/1002 | MVP |
| DELETE | `/api/admin/llm-plans/{planKey}/models/{id}` | 删除套餐模型；`id` 不属于该套餐或不存在 404/1002 | MVP |
| POST | `/api/admin/llm-plans/{planKey}/models/{id}/label-default` | **设为打标默认模型**（显式 **200**）：`label_model_tags.py` 不传 `--model` 时使用它（全局至多一行为 1，事务清其他行再置位）；未设置时脚本回退 `qwen3.8-max`；越权/不存在 404/1002 | MVP |
| POST | `/api/admin/llm-plans/{planKey}/models/{id}/default` | **设为同名模型默认渠道**（显式 **200**）：事务内先把全局同 `model_id` 的 `is_default` 清零，再置当前行为 1（同名模型全局至多一个默认）；`label_model_tags.py` 解析模型名时 `is_default` 优先于 OpenAI 协议偏好与 `priority`；越权/不存在 404/1002 | MVP |
| POST | `/api/admin/llm-plans/{planKey}/models/{id}/validate` | **单模型可用性测试**（显式 **200**，不落库；15s 超时）。按套餐 `protocol` 真发最小 chat 请求：`openai` → `{baseUrl(补 /v1)}/chat/completions`（Bearer）；`anthropic` → `{baseUrl}/v1/messages`（Bearer + anthropic-version）；成功 `{ok:true, latencyMs, sample}` 并把 `last_test_ok=1/last_test_message=sample` 落库；上游失败 502/1009（message 含上游错误）并落 `last_test_ok=0/last_test_message=错误`；`custom` 协议 400/1001，模型/套餐不存在 404/1002 | MVP |
| GET | `/api/admin/mineru` | 识图（MinerU）配置：`enabled/bin/tokenMasked/tokenSource/timeoutMs/concurrency`，明文 token 不出服务端 | MVP |
| PUT | `/api/admin/mineru` | 保存识图配置（`token` 留空=不修改；库优先、保存即生效，无需重启） | MVP |
| POST | `/api/admin/mineru/validate` | 识图探活：用内置 2.3KB 小图真跑一次 `extract`（token 错 / CLI 缺失都会暴露），不落库 | MVP |
| GET | `/api/admin/parents?search=` | 家长列表（搜索用户名/手机号，`passwordHash` 已脱敏） | MVP |
| PATCH | `/api/admin/parents/{id}/status` | 封禁/解封家长（`{isActive}`；封=连带其名下所有学生即时被拒） | MVP |
| GET | `/api/admin/students?search=` | 学生列表（搜索用户名，`passwordHash` 已脱敏） | MVP |
| PATCH | `/api/admin/students/{id}/status` | 封禁/解封单个学生（`{isActive}`） | MVP |
| GET | `/api/admin/staff?search=` | **教研员列表**（2026-11-19）。`search` ≤50 字（去空格）模糊匹配用户名/姓名；只列 `role='researcher' AND deleted_at IS NULL`，按 id DESC，列表最多 50 条；`total` 为过滤后的总数（>50 时前端提示用搜索缩小范围）。返回 `{items: [{id, username, name, isActive, createdAt}], total}` | MVP |
| POST | `/api/admin/staff` | **新建教研员**（201）。body `{username, name?, password}`：`username` `/^[a-zA-Z0-9_]{3,50}$/`、`password` 6–72 位、`name` ≤50。**角色由服务端固定 `researcher`**；body 出现 `role` 等未声明字段 → 400/1001（`.strict()`）。用户名已存在（含 admin 行）→ 409/1004。bcrypt 落库。返回 `{id, username, name, isActive}` | MVP |
| PATCH | `/api/admin/staff/{id}/status` | **启用/停用教研员**。body `{isActive}`。目标必须 `role='researcher'`（admin 行 / 不存在 → 404/1002）。停用：置 `is_active=0` 并 `bumpAndReturnSeq('researcher', id)` + `SessionRegistry.bump` —— **旧 token 立即失效（1013）**；启用：置 `is_active=1`（不 bump）。返回 `null` | MVP |
| PATCH | `/api/admin/staff/{id}/password` | **重置教研员密码**。body `{password}` 6–72 位；目标必须 researcher（否则 404/1002）；bcrypt 写 `password_hash`。返回 `null` | MVP |
| GET | `/api/admin/messages` | 已发消息列表（含触达数/已读数） | MVP |
| POST | `/api/admin/messages` | 发送消息（`{type: promo/learning/system, title, content, parentId?}`；`parentId` 缺省=全员广播） | MVP |
| DELETE | `/api/admin/messages/{id}` | 撤回消息（连同已读记录一并删除） | MVP |
| GET | `/api/admin/notifications` | 系统通知列表（判错解析缓存失败等异步告警，`admin_notifications` 表，含 `isRead`，按时间倒序最多 200 条） | MVP |
| GET | `/api/admin/notifications/unread-count` | 未读通知数（顶部铃铛徽章） | MVP |
| POST | `/api/admin/notifications/{id}/read` | 标记通知已读（不存在返回 `1002`） | MVP |
| GET | `/api/admin/chat/dialogues` | 管理员会话列表（仅自己的） | MVP |
| POST | `/api/admin/chat/dialogues` | 新建会话（指定 `{modelKey}`） | MVP |
| DELETE | `/api/admin/chat/dialogues/{id}` | 删除会话（连带其消息） | MVP |
| GET | `/api/admin/chat/messages?dialogueId=` | 会话历史消息 | MVP |
| POST | `/api/admin/chat/stream` | SSE 流式对话（`{dialogueId, message}`；独立 `admin_dialogues`/`admin_messages` 表，**无 K12 学习边界**） | MVP |
| POST | `/api/admin/billing/orders/{orderNo}/mark-paid` | **admin 人工兜底**（线下收款后补单，2026-09-30，显式 `@HttpCode(200)`）。只认状态机：pending/**expired 均放行**（2026-09-30 方案 A 裁决：管理员是裁决人，过期单收到真款应可手工入账；cancelled → 400/2002）；已 paid 幂等成功（返回同样是已入账）；订单不存在 → 404/1005。**订单归属不经家长校验**（orderNo 全局唯一，归属校验是家长端口的职责）；`trade_no` 记 `manual-{orderNo}` 标记来源。返回 `{orderNo, paymentStatus: 'paid'}`，**不含 currentPeriodEnd**（与家长 confirm-paid 不同——用户裁决维持现状，前端需要到期时间自行再查 `GET /api/quota/subscription`）。**不受订阅门禁影响**（非学生角色天然放行） | MVP |
| GET | `/api/admin/billing/orders/claims?status=&page=&pageSize=` | 待裁决列表（批④，2026-09-30）。`status` 缺省 `pending_review`，枚举 `pending_review/rejected/approved`，非法 400/1001。JOIN parents 返回 `{items: [{orderNo, parentPhone, planName, amountCents, claimStatus, claimedAt, claimNote, paymentStatus}], total, page, pageSize}`。**claim 语义**：家长 confirm-paid 未获渠道确认（或线下转账单点「我已付款」）→ 订单 `claim_status='pending_review'`；自动查单后续确认已付 → 自动 `approved` 并入账（闭环，管理员列表自动消失）；管理员通过 → 入账 + approved；驳回 → rejected（订单保持 pending，家长可修改后重申） | MVP |
| POST | `/api/admin/billing/orders/{orderNo}/claims/approve` | 裁决通过（显式 200）：claim 必须 `pending_review`（否则 400/2002）；入账复用 adminMarkPaid 语义（markPaidTx 放行 pending\|expired；cancelled → 2002）+ `claim_status='approved'` + adminId 留痕。**expired 单裁决通过照常入账** | MVP |
| POST | `/api/admin/billing/orders/{orderNo}/claims/reject` | 裁决驳回（显式 200）：claim 必须 `pending_review`（否则 2002）→ `rejected`；body 可带 `reason?` 追加至 claim_note 尾部（截断 200）。订单保持 pending，家长端弹层/历史显示「管理员未确认本次支付」 | MVP |
| GET | `/api/admin/billing/families?keyword=&page=&pageSize=` | 家庭订阅列表（批④）。keyword LIKE 家长手机号/昵称（通配符转义）；每行 `{parentId, phone, studentCount, status(实时推导), planCode, trialEndsAt, currentPeriodEnd}`；LEFT JOIN 保证无订阅家庭也在列 | MVP |
| PUT | `/api/admin/billing/families/{parentId}/trial` | 设定试用截止（body `{trialEndsAt: ISO\|null}`，null=收回试用；缺键 400/1001）。无订阅行则 upsert；落 `subscription_adjustments(type='trial_set')` 审计 + logger。返回该家庭 StatusView | MVP |
| POST | `/api/admin/billing/families/{parentId}/grant` | 赠送/扣减订阅天数（body `{days: int, reason?}`；0 → 400/1001）。事务：行锁读 → 正数期内从期末顺延/过期从 now；负数扣减，扣到 < now 置 `current_period_end=NULL`（过期态）→ `subscription_adjustments(type='grant_days')` + logger。无行家庭补偿插入（`source='admin'` 新枚举值）。返回该家庭 StatusView | MVP |
> **试卷管理已迁至教研（2026-11-19）**：原 `/api/admin/papers*` 三条端点（列表 / 删除预览 / 删除）已从 admin 移除，迁移为 `/api/research/papers*`，见 §4.31。admin 不再管理试卷；旧路径在 openapi.yaml 以 `deprecated: true` 保留原文，不补重定向。

### 4.18 Training — `/api/training`

错题练习与专项训练（辅线学习闭环）。全部端点 student JWT（`@Roles('student')`，家长/管理员 token 调用返回 403/1005）。判题复用 Practice 的 JudgeCore（题中心变体：训练题必来自题库，无「未命中 AI + 结构化入库」分支）。

> **语文古诗文专项（`/dictation/*` 四个 + `/interpretation/*` 三个 + `/meaning/*` 三个端点）独立于上述体系**：它不进错题本、不参与清零门禁、不挂 `questions`（PRD §6.3 / §7.4 例外；架构文档 §4.2.13）。**独立化改造已于 2026-09-15 实施**：篇目身份是 `chinese_passages.id`（对外 `passageId`），判题不写任何学生状态。**解释（翻译）专项于 2026-09-16 新增**：三行对译（原文 → 该句关键字词 → 整句翻译）、**逐句判题**（答完一句立即出对错），抽题池比默写多一道「内容就绪」闸门、少一道「必背」闸门（见下表）。**含义专项于 2026-09-17 新增**：答「深层含义 + 作者情感」，同样逐句判，抽题池在解释专项之上再加一道「有 `sentence_meanings`」闸门；**判题纯 LLM、无归一化短路**（`method` 只有 `ai|unanswered|undetermined`，**没有 `exact`**）。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/training/error-book?subjectId={subjectId}&from={from}&to={to}&type={type}&kpId={kpId}` | 错题练习筛选列表。`subjectId` 必填 integer；`from`/`to` 可选 string（按 `created_at` 过滤，`to` 含当天即 `< to+1day`）；`type` 可选题型（JOIN `questions.type`）；`kpId` 可选 integer（EXISTS `question_knowledge_points`，非数字 400）。只返回**未清零**（`is_cleared=0`）记录；同一错题挂多 KP 时按 `errorBookId` 聚合 `kpIds` 数组。响应：`[{errorBookId, questionId(nullable), questionText, type(nullable), fullScore(nullable), level, createdAt, kpIds: number[], options(nullable), source, questionSource, questionNo}]`。`fullScore` = `questions.full_score`（做题错题重练时作为满分；null 时前端按 10）。`options` 为 `questions.options` parse 后的数组（选择题用；无 / 坏 JSON 为 null，2026-11-08 补记，字段早已返回）；`source` 为**错题本渠道码**（`main_error_books.source`，可为 `practice\|discuss\|exam\|targeted\|error_practice\|paper_practice\|auxiliary\|freeform` 等，null = 历史行未记）；`questionSource` 为**题目出处**（`questions.source`，卷名或渠道串，可为 null，与上面的渠道码 `source` 不同，2026-12-14）；`questionNo` 为该题在原试卷中的题号（`paper_questions.question_no`，老数据退回 `questions.group_order`，可为 null，2026-12-14）；`source='freeform'` 的错题**不可勾选 + 训练判题入口拒绝（400/1001）**，不进普通练习池，但可从错题本「重练」回做题页走 AI 判题（2026-11-10）；家长端错题列表归 `training` 档（`TRACK_SOURCES.training` 含 `freeform`）。 | MVP |
| POST | `/api/training/judge` | 训练判题（题中心变体，JudgeCore 复用）。请求体：`{questionId, subjectId, studentAnswer, source, sessionId?, sessionUid?, title?, questionCount?, questionOrder?, plannedQuestionIds?, suppressErrorFixPoints?, judgeConsent?}`；`source` 枚举 `targeted\|error_practice\|paper_practice`（错题练习/专项练习来源，非法值 400，不透传客户端任意值）；可选 `sessionId`（乙类会话页专用）只用于累加 `training_sessions.judged_count` 审计留痕——不传也能判题，会话不存在/非本人/已完成都静默跳过、不报错。**作答记录旁路写入（2026-11-01）**：`sessionUid?`（string，唯一标识本轮专项练习会话，同 uid 多次判题复用同一行）/ `title?`（会话标题，缺省 null）/ `questionCount?`（本轮题数，缺省 0）/ `questionOrder?`（本题在本轮的 1-based 序号，缺省 1）；**缺 `sessionUid` 时这四个字段一律无效**——不建会话、不写作答记录、不报错（旧客户端向后兼容）。**主观题默认错（2026-11-26）**：`source` ∈ `targeted|error_practice|paper_practice` 且带 `sessionUid` 时，主观题（`self_assess` 分支，含语文非客观题）**提交即按错结算**——响应 `isCorrect=false`（不带 uid 时为 `null`）/ `method='self_assess'` / `needsSelfAssessment=true` / `referenceAnswer`，`pointsAwarded=0`；`SelfAssessmentSettlementService.submitDefaultIncorrect` 在**单连接事务**内写会话 → 作答行 `is_correct=0` 且 `self_assess_state='default_incorrect'` → 错题本 find-or-create → 逐 KP 掌握度 `error+1`，**不写 `question_self_assessments` 留痕**（旧「看答案后再自评」语义在本路径已取消）。同题同答案重复提交幂等回包（复用既有作答行与未清错题，不重复记账）；**不同答案或已确认状态一律 409（`code=1001`）**（回退改答案必须被拦截，不静默跳题）。事务内任何 SQL 异常原样冒泡由 Nest 映射 5xx，不吞异常。**不带 `sessionUid`（老客户端）行为不变**：仍回 `isCorrect=null`、不建会话、不进本状态机；考试（exam）不经本端点。判题路由（2026-12-13 起按会话模式分流）：(0) choice/multi_choice/true_false -> exact 比对；语文 fill_blank 也先做归一化比对（相等即 exact，不等再按模式处理）；(1) fill_blank/calculation 归一化相等 -> exact，其余非客观题/不等题由 `JudgeModeService` 解析 `local\|cloud\|self_assess`——`local`/`cloud` 调 JudgmentCapability 判对错，`self_assess` 直接回自评；(2) 答错 -> find-or-create 写入 `main_error_books`（`source` 落库为训练来源）；答对 -> 清零该题所有未清记录（不限 source）。题目不存在 400（`code=4004`）；**模型不可用/判定失败不再 503**：降级 `self_assess`（`isCorrect=null`（不带 uid）/ `false`（带 uid 默认错）、`method='self_assess'`、`needsSelfAssessment=true`、带参考答案，不写错题本，2026-12-13）。训练轨判错**不再自动生成解析**（2026-12-16）；结果页需要时由学生显式调 `POST /api/training/questions/{questionId}/explanation/stream` 按需流式生成并写回 `questions.explanation`。响应：`{questionId, isCorrect(boolean\|null), method:'exact'\|'ai'\|'self_assess'\|'unanswered', errorType(nullable, enum: logic/calculation/format/missing), analysis?(string|null，2026-12-21 起：模型判错的出错原因，仅 method='ai' 判错时有值；判对/客观题/自评恒 null)、hitPoints?/missingPoints?/wrongPoints?(string[]|null，2026-12-24 起：道法简答题按标准答案采分点逐点核对的「答对/缺少/错误」，仅 politics + short_answer 且 method='ai' 判错时有值，其它学科/题型无这些字段), errorBookId(nullable), pointsAwarded: number, awardReason?(enum: daily_limit\|no_rule\|tier_inactive\|genre_unset\|not_cleared), needsSelfAssessment?(boolean), referenceAnswer?(string\|null)}`（判题不写题解；`self_assess` 分支多带 `needsSelfAssessment=true` 与参考答案供学生结果页自评（训练轨 2026-12-13 起 `deferSelfAssess`，不再内联），2026-11-26 补记。**`referenceAnswer` 对所有题型下发（2026-12-01）**：客观题也带标准答案，结果页据此给答错的客观题直接显示「正确答案：C」——作答时是 fire-and-forget 直接切下一题，结果页是唯一反馈点，且多数客观题没有解析可展开）。**积分字段（2026-09-17）**：`pointsAwarded` 是本次调用**实际入账**的积分（甲类 `error_fix`），`0` = 本次未加分——答对但未清掉任何错题 / 答错 / 幂等命中 / 发分失败 / 任何 `awardReason`；`awardReason` 是未发分原因，**幂等命中（`duplicate`）刻意静默**——回 `pointsAwarded: 0` 但不带原因（`duplicate` 会带回历史分值，报出去会让前端弹假 `+N 分`）。**两个可选字段（2026-11-06）**：① `plannedQuestionIds?: number[]` = 本轮整轮题单（有序、含已答与未答；分组推进的专项在每组首次判题只发「截至当前组末尾」的前缀，避免把后续组写成未作答占位，2026-12-15），服务端只保留存在/在架/与 `subjectId` 同学的 id，按数组顺序给 `special_answer_records` 写未作答占位行（`question_order` 取原数组下标 +1，跳过失效题时**不压缩**，故可能不连续）；**仅在同时传 `sessionUid` 时生效**——只传 `plannedQuestionIds` 不传 `sessionUid` 会被**静默忽略**（没有会话就没有可写的记录行），不报错；不传 = 旧客户端，不写占位行。② `suppressErrorFixPoints?: boolean` = **仅当 `true` 生效**（其余值一律按 false），单题重做/快速练习专用：答对**仍清零错题本、仍记清零事件**，只是**不发错题订正分**；由**客户端发送、不是安全边界**（只压制调用者自己的分数，错题本写入/清零逻辑不变）。**`judgeConsent?`（2026-12-14 会话级）**：`'allowed'\|'denied'`，非法值 400；本地离线时只有 `allowed` 才走云端，缺省/`denied` 一律结果页自评。选择**随本次判题请求携带、不落库**，每次会话由前端同意弹窗重新决定。 | MVP |
| GET | `/api/training/judge-mode?subjectId={subjectId}` | **判题模式查询（2026-12-13，2026-12-14 改为会话级）**。student JWT。`subjectId` 必填 integer，非专项学科（`isTargetedSubject` 白名单外）400。可选 `refresh=1`：清本地探测缓存并重新探测（弹窗选择后调用，确保刚启动的本地模型立即生效）。响应 `{mode, localAvailable, cloudConfigured, cloudModelKey, needsConsent}`（**不再返回 `consent`**）：`mode` ∈ `local\|cloud\|self_assess`（本地模型可用 = `local`；本地不可用 = `self_assess`——准备阶段不读取同意，`cloud` 由判题请求的 `judgeConsent` 决定）；`needsConsent=true` 表示**本地离线且该学科已配置云端模型**，前端在每次专项/考试开始时弹提醒（每次都提醒，目的是提醒开启本地、避免误用云端产生费用）；`cloudModelKey` 仅调试/后台核对，前端不展示。 | MVP |
| POST | `/api/training/self-assess` | 主观题学生自评（训练/考试会话判题模式为 `self_assess` 时的结果页自评；2026-12-13 起不再由 `JUDGE_SUBJECTIVE_MODE` 决定）。请求体：`{questionId, subjectId, assessment, source, sourceRefId?, sessionUid?, suppressErrorFixPoints?}`；`assessment` 枚举 `correct\|incorrect`（学生自评对错）；`source` 枚举 `targeted\|error_practice\|paper_practice\|exam`（专项练习/错题练习/考试结果页自评）；`sourceRefId` 仅 `source='exam'` 时传 `sessionId`，其余来源不传；`sessionUid?` 为带 uid 训练轨路径的会话 uid（非字符串按不传处理）。校验题目存在后分两路：**① 带 `sessionUid` 且 `source≠'exam'`（2026-11-26 默认错结算）**——交 `SelfAssessmentSettlementService.confirmSelfAssessment` 在事务内按作答行 `self_assess_state` 状态机结算：`default_incorrect` + `correct` → 写 `question_self_assessments` 留痕 correct、清本、逐 KP 掌握度 `error-1/correct+1`、状态迁 `confirmed_correct`、作答行 `is_correct=1`，**不发 `error_fix` 订正分**；`default_incorrect` + `incorrect` → 只追加留痕 incorrect、状态迁 `confirmed_incorrect`、作答行 `is_correct=0`（不再入本/不再 error+1，首次提交已结算）；同结论重复确认幂等成功；相反结论已确认 → 409 `code=1001`；作答行不存在/状态异常（含会话 uid 非本人）→ 409 `code=1002`。掌握度回退在**同一连接事务**内直接调仓储 `revertOneError`（异常冒泡回滚，0 行只 warn，不调吞异常的 MasteryService）。**② 无 uid（老客户端）或 `source='exam'`——旧语义不变**：委托 `JudgeCore.recordSelfAssessment`，每次写留痕 + 按同公式回写掌握度，`incorrect` 写/复用 `main_error_books`（训练/考试自评 2026-12-16 起不再自动生成解析），`correct` 清零未清记录。**迁移前 `self_assess_state=NULL` 的旧作答行**：首次收到带 uid 自评时按旧语义补做副作用（留痕 + 错题本写入/清零 + 掌握度各记一次）并补写 `confirmed_*` 终态，不做批量历史回填。题目不存在 404；参数非法 400。响应：路径② `incorrect` 返回 `errorBookId`（写入/复用的错题本 id）、`correct` 省略该键（缺键按 null 理解）；路径① 错题本在判题时已建，`correct`/`incorrect` 均省略 `errorBookId`（幂等重入额外带 `idempotent: true`）。**`suppressErrorFixPoints?`（2026-11-06）**：仅当 `true` 生效，语义同 judge —— 自评对**仍清零错题本**，只是**不发错题订正分**；客户端发送、不是安全边界（路径① 本就不发订正分）。**`studentAnswer?`/`questionOrder?`（2026-12-29）**：仅 `source='paper_practice'` 且判题失败题从未落库时由前端补带；`confirmSelfAssessment` 发现作答行不存在时先按默认错补行（错题本 + 掌握度 error+1），再走正常自评结算（正确则清本回退并迁 `confirmed_correct`，错误则迁 `confirmed_incorrect`）。 | MVP |
| POST | `/api/training/bump-error-levels` | 错题重做仍答错时递增严重程度（镜像 practice 的 bump-error-levels）。请求体：`{errorBookIds: number[]}`。 | MVP |
| POST | `/api/training/hint` | 训练「提示」（AI 生成 + **题级** `question_hints` 缓存，区别于 practice 的 Card 级 `cards.hints` 缓存）。请求体：`{questionId}`；题目不存在 404。取 `question_hints` 缓存与题目思路 `questions.approach`（空白视为无）：两者都有时合并展示（带「提示」「解题思路」小标题，不调 AI）；只有其一时直接返回（不调 AI）；两者都没有才调 HintCapability 生成分步关键步骤提示（仍不直接给最终答案），并同时写回 `question_hints` 缓存与 `questions.approach`（题级共享，不分学生；写回失败不阻断返回）。AI 生成失败 503（`code=5001`）。响应：`{hint, cached:boolean}`，`cached=true` 表示未调 AI（命中缓存和/或题目思路）。 | MVP |
| GET | `/api/training/questions/explanations?ids={ids}` | 批量拉取题目思路与解析（结果页只读预取；2026-12-16 起为按需流式生成的只读预取）。`ids` 为逗号分隔 questionId 列表；**只读库**——DB 有 `questions.approach/explanation` 就返回，没有返回 null；**不等待在途生成、不触发新生成**；训练轨判错/自评不再自动生成解析，需要时由结果页显式调用 `POST /api/training/questions/{questionId}/explanation/stream`（2026-12-16）。思路/解析为题级公开数据（不分学生）。响应：`{explanations: {[questionId]: string\|null}, approaches: {[questionId]: string\|null}}`；任一存在即可展开，只渲染已有段并按“思路 → 解析”排序；两者都缺时未接入按需入口的页面不显示解析入口，已接入页面显示按需生成入口；**任何页面都不显示“解析生成中…”或其他占位**（2026-12-16）。 | MVP |
| GET | `/api/training/questions/{questionId}/explanation-wait` | **已废弃（仅保留，纯只读，2026-12-16）**：不等待在途、不触发新生成、不写管理员通知；DB 有 `questions.explanation`（trim 非空）就返回，没有或题目不存在/停用返回 null。响应：`{explanation: string\|null}`。前端已删除调用封装，结果页改用 `POST /api/training/questions/{questionId}/explanation/stream`。 | MVP |
| POST | `/api/training/questions/{questionId}/explanation/stream` | **按需解析流式生成（SSE，2026-12-16 新增）**（student JWT，显式 **200**）。请求体 `{mode:'local'\|'cloud'}`。**语文专属解析（2026-12-16 补记）**：题目学科为语文且 `passage_genre.genre` 为 `narrative`（记叙文）、`non_continuous`（非连续性文本）或 `argumentative`（议论文）时，不适用长答案短路（仍保留「已有解析直接 done」），必须调用大模型并分别走 `explanation/chinese-narrative.md` / `explanation/chinese-non-continuous.md` / `explanation/chinese-argumentative.md` 专属提示词（输入题目、分值 `questions.full_score`、阅读材料、参考答案；分值仅用于确定解析要点数量/详略；按题型公式输出通用解析 Markdown，不含评分/学生作答等任何用户相关信息）；解析为通用题级内容，**照常写回 `questions.explanation` 共享缓存**。其余题目口径不变。**校验顺序（均在写 SSE 响应头之前完成）**：`mode` 非法 400/1001（最先，先于题目查询与免费路径）→ 题目不存在/停用 404/4004 → 无参考答案 400/1001（优先于免费路径）→ 免费路径：仅已有解析直接回一条 `data: {"type":"done","questionId","explanation","approach"}` 结束（不调模型、不占在途、不计频控；2026-12-21 起**移除 `answer>=100` 长答案直写参考答案短路**，无论答案长短都调用模型生成）→ 才进入并发/频控检查：同题在途 → 409/1001「该题解析正在生成中，请稍后再试」；每学生同时在途 ≥1 → 409/1001「请先停止当前解析生成」；每学生 10 分钟滑动窗口已发起 ≥10 次（local/cloud 都计，停止/重新生成也算）→ 429/1001「生成过于频繁，请稍后再试」。通过后响应头 `text/event-stream` / `Cache-Control: no-cache, no-transform` / `X-Accel-Buffering: no`，事件序列：`meta`（`{type:'meta',mode,modelKey}`）→ `reasoning`（`{type:'reasoning',delta}`）/`content`（`{type:'content',delta}`）→ `done`（`{type:'done',questionId,explanation,approach}`，先写库；期间已有解析则返回库里最新值不覆盖；`approach` 可 null）或 `error`（`{type:'error',code,message}`：`local_unavailable`「本地模型不可用」/ `cloud_unavailable`「目前云端模型不可用，请联系运营人员！」/ `generation_interrupted`：已输出内容后上游失败/异常「生成中断，请重试」、最终内容为空「生成结果为空，请重试」、控制器兜底捕获的非流式异常「解析生成失败，请重试」）。`mode=local` 固定走 `modelKey=local` 单模型；`mode=cloud` 按学科路由 `llm_routes.explanation`（数学 `qwen4-max→deepseek-flash`（2026-12-21 起）；物/化 `qwen3.8-max→deepseek-flash`；语/英/道 `deepseek-flash` 无 fallback）——主模型失败且未输出任何内容时可切 fallback（重发 meta），已输出 reasoning/content 后失败直接 `generation_interrupted` 不切模型。**图片随题进解析（2026-12-21）**：生成前把题干/答案里的本地图读成 data URL，按 `题图N`/`答案图N` 以 `image_url` 部件附在最后一条 user 消息后（最多 12 张，坏图/越界跳过，不阻断）；`explanation/solution.md` v2.0 要求结合题图、输出完整标准题解、选最优常规解法、独立验证不盲从参考答案，几何题必须内嵌 `<svg>` 示意图。客户端停止/断开（`res close`）中止上游且**不写库**，`finally` 释放并发名额；思考过程不落库。 | MVP |
| GET | `/api/training/knowledge-points?subjectId={subjectId}` | 专项练习知识点平铺列表（`subjectId` 必填 integer；树形组装放前端，按 `parentKpId` 自行组树）。响应：`[{id, name, parentKpId(nullable), gradeBand, questionCount}]`——`questionCount` 是该考点**全局可抽题数**（`is_active=1` 且有答案，与抽题谓词同源；不含该生「不再展示」这层个人维度），0 = 前端置灰不可选。 | MVP |
| GET | `/api/training/model-specials?subjectId={subjectId}` | 模型专项清单（student JWT）。`subjectId` 必填 integer；非数学返回 `{specials: []}`。响应 `{specials: [{category, categoryName, model, modelName, questionCount}]}`——`questionCount` 是**该生**可练数（`question_model_tags.confidence>=0.70` + `is_active=1` + `answer<>''` + 排除该生「不再展示」）。当前白名单为 **30 个有题模型**，按大类分组（几何综合/圆综/最值/代数综合/函数与图象/统计与概率/实际应用/新定义）；新定义已拆为 `coordinate_new_definition`（坐标新定义）与 `algebra_new_definition`（代数新定义）。名单与显示名以 `apps/server/src/modules/training/model-specials.ts` 为准。 | MVP |
| GET | `/api/training/paper-positions?subjectId={subjectId}&grade={grade}&semester={semester}&examType={examType}` | 试卷题号选项与题号清单（student JWT）。`subjectId` 必填，支持 1/2/3/4/5/9；某学科无卷时返回空选项；`grade`/`semester` 必须同时给或同时不给，`semester` 仅 `first`/`second`。`examType` 可选，值 `全部/期中/期末/模拟一/模拟二/零模`，缺省按 `全部`；给了 `examType` 必须同时给 `grade+semester`。响应 `{options: [{grade, semester, examType, paperCount, typicalQuestionCount}], grade, semester, examType, typicalQuestionCount, positions: [{questionNo, total, wrongCount, untriedCount}]}`。选项按年级/学期/考试阶段平铺，每个组合都包含「全部」，其余阶段按实际有可判题的试卷动态生成；`typicalQuestionCount` 是该组合卷面题数的众数（并列取较大），`positions` 固定为 1..该值，无题题号补 0；`total` 已排除该生「不再展示」；`wrongCount` 是未清错题本中的题数；`untriedCount` 是错题本无未清行且专项/考试/主线三处均无已判记录的题数（主线跳过未答 `practice_results.method='unanswered'` 的占位行不算做过）。 | MVP |
| GET | `/api/training/paper-types/options?subjectId={1\|2\|3\|4\|5\|9}` | 按题型专项可勾选试卷：`{papers:[{id,title,grade,semester,year,examType,district,availableCount}]}`。只返回可练题 >0 的卷；排序年份从新到旧、阶段 `模拟二/模拟一/零模/期末/期中`；排除该生「不再展示」与无答案题。 | MVP |
| GET | `/api/training/paper-types/counts?subjectId={...}&paperIds=1,2,3` | 指定试卷集合下各题型可练数：`{counts:{[type]:number},total}`。`paperIds` 去重后 1-200；含跨学科/不存在卷 400。 | MVP |
| POST | `/api/training/paper-types/start` | 请求 `{subjectId,paperIds,types}`；题池=勾选卷的选中题型全部题（做过的题不剔除，跨卷去重），排序先按作答状态分层（没做过 → 未清错题 → 做过的，做过的题只降到队尾），层内再按题型 → 年份从新到旧 → 考试阶段 → 原卷题号；0 题 / >300 题 / 无可用档位 400。创建 `training_sessions`（`ref_type='paper_type'`，`tier_key` 为不超过题数的最大启用档，`expected_count=总题数`）；返回 `{questions,sessionId(nullable)}`，题单白名单剥离答案/解析。 | MVP |
| GET | `/api/training/paper-sections/options?subjectId=2` | 语文按板块专项可勾选试卷（复用按题型试卷清单口径）。`subjectId` 必须为 2，非语文 400 `按板块仅支持语文 subjectId=2`。**200**。响应同 `paper-types/options`：`{papers:[{id,title,grade,semester,year,examType,district,availableCount}]}`；只返回可练题 >0 的卷，排除该生「不再展示」与无答案题。 | MVP |
| GET | `/api/training/paper-sections/counts?subjectId=2&paperIds=1,2` | 指定卷集合下各板块可练数。`subjectId` 必须为 2（非语文 400 `按板块仅支持语文 subjectId=2`）；`paperIds` 去重后 1-200，含跨学科/不存在卷 400 `paperIds 含无效试卷`。与 `paper-sections/start` 共用同一「按题取规范板块」CTE（跨卷冲突题不重复计数），保证 `sum(counts)==start 题数`。**200**。响应 `{counts:Record<block,number>, total}`。 | MVP |
| POST | `/api/training/paper-sections/start` | 语文按板块开练。请求 `{subjectId:2, paperIds:[...], blocks:[...]}`；`blocks` 枚举 `basic/classical/famous_works/non_continuous/narrative/argumentative`，空/非法 400 `blocks 不能为空` / `blocks 含非法板块`；家长未开档位 400 `家长未开启本学科专项档位`；`paperIds` 非法 400 `paperIds 含无效试卷`；0 题 400 `所选试卷与板块暂无可用题目`；>300 题 400 `本次题单超过 300 题，请缩小板块或试卷范围`。题池谓词/去重/上限同按题型；排序先按试卷分卷（年份从新到旧 → 考试阶段 → paper_id），一套卷做完再下一套，同一张卷内再按作答状态分层（没做过 → 未清错题 → 做过的，做过的题不剔除只降到该卷队尾）→ 原卷题号 → 小问 → 题目 id；创建 `training_sessions`（`ref_type='paper_section'`、`task_code='cn_targeted'`、`tier_key` 为不超过题数的最大启用档、`expected_count=总题数`）。**201**（Nest `@Post` 默认）。响应 `{questions:[...], sessionId(nullable)}`（与 `paper-types/start` 同结构），题单白名单剥离答案/解析。 | MVP |
| POST | `/api/training/targeted/start` | 专项练习开练。请求体：`{subjectId, kpId?, category?, model?, paperQuestionNo?, grade?, semester?, examType?, type, count}`；`kpId`、`category+model` 与 `paperQuestionNo+grade+semester(+examType)` **三选一**（都给/都不给 400，只给一个 400）。模型模式：`subjectId` 必须 1、白名单精确匹配、`type` 必须 null、`count` 必须是该生 `math_targeted` 已开启档位且不超过可练题数；倍长中线题单按 `q.id ASC`，其他模型按 `RAND()`，会话 `ref_type='model'`。试卷题号模式：`subjectId` 支持 1/2/3/4/5/9、`paperQuestionNo`+`grade`+`semester` 三者必须同时出现、`semester` 仅 `first\|second`、`examType` 仅 `全部\|期中\|期末\|模拟一\|模拟二\|零模`（缺省全部）、`type` 必须 null、`count` 必须是该生对应学科 `*_targeted` 已开启档位且不超过该题号可练数；题号范围 1..该考试阶段的 `typicalQuestionCount`；三个抽题池全部按同一 `exam_papers.exam_type` 过滤；先取从未做过的同题号题，不足再取未清错题本中的同题号题，仍不足取做过里最久没碰的，仍不足 400 `该题号可练题数不足（当前 N 题）`；会话 `ref_type='paper_position'`、`ref_id=题号`。KP 模式：`count` 1-20，`type` 白名单 `choice\|multi_choice\|fill_blank\|true_false\|short_answer\|proof\|calculation\|geometry_synthesis\|algebra_synthesis\|new_definition\|circle_synthesis` 或 `null`（非法 400）。响应：`{questions: [{questionId, text, type, options, materialText, materialUrl, subNo, materialPosition, source, questionNo}], sessionId(nullable)}`——`sessionId` 为 integer 或 null，**null = 本轮没建会话（含建会话失败），不发分**；题单**白名单序列化**，`answer`/`explanation` 等字段一律剥离；`materialText` 只放题中素材，`materialUrl` 是文章 Markdown 相对地址；`materialPosition` 由服务端按学科推导；`source` 是题目来源，`questionNo` 是该题在原试卷中的题号；`options` 为 JSON 字符串 parse 后的数组；抽不到题返回空数组。**学科任务码**：`subjectId=1`→`math_targeted` / `2`→`cn_targeted` / `3`→`en_targeted` / `4`→`physics_targeted` / `5`→`chemistry_targeted` / `9`→`politics_targeted`。**选题基于 JWT user.sub 排除该生已标记的「不再展示」题**。 | MVP |
| POST | `/api/training/targeted/answers` | **打印带答案（答案 + 思路 + 解析）**（2026-12-07 新增，student JWT）。请求体：`{questionIds: number[]}`——正整数、去重后最多 50 个（空数组/非整数/超限 400）。**与开练题单刻意分离**：作答过程中 `targeted/start` 仍不下发答案/解析，只有当打印预览勾选「带答案」时才请求本端点。**200**（非状态迁移，显式 `@HttpCode(200)`）。响应：`{answers: [{questionId, answer, approach, explanation}]}`——按入参顺序每题恒回一条；`answer` 恒为字符串（库里为空/NULL、题不存在或已停用均为 `''`）；`approach`（思路）与 `explanation`（解析）库里没有时为 `null`（只读库，不触发生成）。 | MVP |
| POST | `/api/training/sessions/{id}/complete` | 训练会话完成发分（乙类整批发分，覆盖 `math_targeted` / `cn_targeted` / `physics_targeted` / `chemistry_targeted` / `politics_targeted` / `en_targeted` / `en_vocabulary`，2026-09-17 新增；`cn_targeted` 2026-10-28；物/化/道法 2026-10-31；英语专项 `en_targeted` 2026-11-24）。**201**。分值取**会话里记录的档位**（不取前端入参——这是乙类唯一的防伪造点），所以整轮结束才发一次。**幂等**：重复调用（前端重试）回 `reason='already_completed'` + `pointsAwarded: 0`，不报错。**发分失败可恢复**：award 抛错（DB 故障）时**不把会话置 completed**，回 `balance: null` / `totalEarned: null` + `reason='award_failed'`（真实余额不是 0，回 0 会污染前端快照），会话留在 `in_progress`，下次 `complete` 用同一幂等键 `tsess/vsess:<sessionId>` 补发且只补发一次。会话不存在/非本人 404（`code=1002`）。响应：`{pointsAwarded, balance, totalEarned, levelUp: {from, to}\|null, reason?}`；`reason` ∈ `daily_limit \| already_completed \| no_rule \| tier_inactive \| award_failed`。 | MVP |
| POST | `/api/training/special-sessions/{sessionUid}/complete` | **专项作答会话完成标记（2026-11-26）**：按 `sessionUid` + JWT 学生 id 把 `special_practice_sessions.completed_at` 置为 `NOW(3)`（仅 `completed_at IS NULL` 的行更新）。**状态迁移类 POST 显式 200**。路径参数 `sessionUid` 是判题/自评时透传的同一会话 uid；会话不存在 / 非本人 / **已标记完成**都回 404（`code=1002`）——重复完成**不幂等**（brief 既定；前端只在整轮结束调一次）。响应：`{completed: true}`。仅标记会话完成，**不参与发分**（乙类整批发分仍走上面的 `/sessions/{id}/complete`）。 | MVP |
| GET | `/api/training/dictation/passages` | 语文默写篇目清单（配置页用）。仅返回 `chinese_passages` 中 `verified=1` **且 `memorize_required=1`** 且 `is_active=1` 的篇目（三道闸门：`verified` 是内容已校验、`memorize_required` 是教学上要求背诵、`is_active` 是停用开关），按 `sort_order, id` 排序。**只出篇名 + 年级 + 册次**——作者/朝代/正文是学生要作答的三个判题字段，一律不下发（防答案泄露）。响应：`{passages: [{passageId, workTitle, grade, semester}]}`（`grade` 为 `七年级`/`八年级`/`九年级`/`null`，`null`=内容缺年级只显示册次）。 | MVP |
| GET | `/api/training/dictation/passages/content?passageIds=1,2` | 语文默写所选篇目原文（配置页「原文」卡片用，2026-12-26 新增，student JWT）。`passageIds` 为逗号分隔的正整数（缺参/空/非正整数 400）；只从默写抽题池取（`verified=1` 且 `memorize_required=1` 且 `is_active=1`，与 `dictation/start` 指定篇目同一闸门），只读、不下发答案以外的字段。响应：`{passages: [{passageId, workTitle, author, dynasty, body}]}`。与 `dictation/passages` 分开：清单仍只出篇名+年级+册次，只有学生主动勾选查看原文时才按 id 下发作者/朝代/正文。 | MVP |
| POST | `/api/training/dictation/start` | 语文默写开练。请求体：`{grade, semester, passageIds, count}`；`count` 限 1-20 整数（越界/非整数 400）；`grade` 限 `七年级\|八年级\|九年级\|null`（`null`=全部年级，非法 400，省略按 `null`）；`semester` 限 `上册\|下册\|null`（`null`=全部册次，非法 400）；`passageIds` 为正整数数组或 `null`——非空时按指定篇目出题（**忽略 `grade`/`semester`**，仅保留抽题池内篇目），否则按年级+册次随机抽题。**两条路径都只从抽题池取题**（`verified=1` 且 `memorize_required=1` 且 `is_active=1`，三道闸门）；「全部册次」随机抽时按篇名去重（九上/九下有 9 篇重复收录，跨册取 `MIN(id)`），**只给年级时去重子查询同步限该年级**（防跨年级同名行误取）。**题面由篇名服务端生成**（`请默写《X》`，不落库）。响应：`{questions: [{passageId, prompt, workTitle, semester}]}`——**白名单序列化**，`author`/`dynasty`/正文一律剥离（防答案泄露，与 `targeted/start` 同规矩）。题池为空返回 `{questions: []}`。 | MVP |
| POST | `/api/training/dictation/judge` | 语文默写判题（**纯程序化判对错，不调用 LLM，不写任何学生状态**）。请求体：`{passageId, author, dynasty, body}`；`passageId` 须正整数（非法 400），篇目不存在 404。判对错口径：三字段各自 `normalizeChineseAnswer`（NFKC 全半角归一 → 去空白 → 去中英文标点 → 小写）后全等，**三项全对才 `isCorrect=true`**（故学生正文带不带标点、全半角、空格不影响判定）；正文不等时由 `diffChineseInOriginalText`（LCS 逐字差异 + 原文标点回投）定位错处，相邻「漏写+多写」合并为一个 `wrong`（写错字）、连续同类项合并成段——**判对错仍忽略标点，但 `bodyDiff` 各段文本回投原文标点**（学生要能读成整句，见 §5.20）。**不入错题本、不清零**（古诗文专项是独立子系统，PRD §6.3 / §7.4 例外；`reference` 判题响应即下发）。**错因与判题解耦**：本端点不等 LLM（实测 ~25ms），答错时回 `feedbackPending=true`，错因由 `POST /training/dictation/feedback` 另取。响应：`{passageId, isCorrect, fields: {author: {match}, dynasty: {match}, body: {match}}, bodyDiff: [{type:'equal'\|'wrong'\|'missing'\|'extra', ...}], reference: {author, dynasty, body}, feedback(恒 null), feedbackPending(bool), pointsAwarded: number, awardReason?(enum: daily_limit\|no_rule\|tier_inactive\|genre_unset\|not_cleared)}`。**积分字段（2026-09-17）**：`pointsAwarded` 是本次调用**实际入账**的积分（甲类 `cn_dictation`，完成即给、不看对错），`0` = 本次未加分——篇目未标定体裁（`genre_unset`）/ 档位未启用 / 已达每日上限 / 无规则 / 幂等命中 / 发分失败；`awardReason` 是未发分原因，**幂等命中（`duplicate`）刻意静默**——回 `pointsAwarded: 0` 但不带原因（`duplicate` 会带回历史分值，报出去会让前端弹假 `+N 分`）。 | MVP |
| POST | `/api/training/dictation/feedback` | 语文默写错因文案（LLM 可选，**与判题解耦**，2026-09-14 新增）。请求体同 `judge`：`{passageId, author, dynasty, body}`；`passageId` 须正整数（非法 400），篇目不存在 404。服务端按入参用纯函数 `evaluateDictation` 重算三字段匹配与差异（**只读篇目、只算差异，不写任何学生状态**），再喂 `dictation_feedback` 场景（primary=`local` 本地 llama.cpp，fallback=`deepseek-flash`）。本地端点靠 `chat_template_kwargs:{enable_thinking:false}` 关 thinking（**`thinking:false` 对 llama.cpp 无效**，它不认 DashScope 的 `enable_thinking`），实测错因耗时 13–16s → 2s 量级。模型不可达/超时/两个模型都失败一律 **HTTP 200 + `feedback=null`**（不报错），前端显示兜底文案。响应：`{feedback: string\|null}`。 | MVP |
| GET | `/api/training/interpretation/passages` | 语文古诗文**解释（翻译）**专项篇目清单（配置页「指定篇目」用，2026-09-16 新增）。抽题池 = `chinese_passages` 中 `verified=1 AND is_active=1 AND JSON_LENGTH(sentences) > 0`——**不设 `memorize_required`**（「要背诵」不是「要理解翻译」的必要条件），但多一道**「内容就绪」**闸门（没切过句的篇目点进去没题目）。按 `sort_order, id` 排序。**只出篇名 + 年级 + 册次**——标准释义/标准译文是判题答案，一律不下发。响应：`{passages: [{passageId, workTitle, grade, semester}]}`（`grade` 为 `七年级`/`八年级`/`九年级`/`null`）。 | MVP |
| POST | `/api/training/interpretation/start` | 语文解释开练（2026-09-16 新增）。请求体：`{grade, semester, passageIds, count}`；`count` 限 **1-3** 整数（每篇逐句判，3 篇已是长会话；越界/非整数 400）；`grade` 限 `七年级\|八年级\|九年级\|null`（`null`=全部年级，非法 400，省略按 `null`）；`semester` 限 `上册\|下册\|null`（非法 400）；`passageIds` 为正整数数组或 `null`——非空时按指定篇目出题（**忽略 `grade`/`semester`**，仅保留抽题池内篇目），否则按年级+册次随机抽题。**「全部册次」随机抽时按篇名去重**（九上/九下有 9 篇重复收录，跨册取 `MIN(id)`），**只给年级时去重子查询同步限该年级**。**一次下发整篇所有句子**——前端才能把整篇铺出来、让学生看见上下文（三行对译不换页）。响应：`{passages: [{passageId, workTitle, semester, sentences: [{index, text, terms: [词名]}]}]}`——**白名单序列化**，`gloss`（释义）/`translation`（译文）/`full_translation` 与 `author`/`dynasty`/`body` 一律剥离（防答案泄露）；`terms` 只出**词名**，是该句需要学生作答的关键字词。题池为空返回 `{passages: []}`。 | MVP |
| POST | `/api/training/interpretation/judge` | 语文解释判题——**逐句**判（2026-09-16 新增；设计原为「整篇一次批量」，经用户 2026-09-16 裁决改为逐句：学生答完一句立即知道对错，好及时纠正）。请求体：`{passageId, sentenceIndex, terms: [{term, answer}], translation}`；`passageId` 须正整数（非法 400）、篇目不存在 404，`sentenceIndex` 须非负整数（非法 400）、越界 400；`translation` 非字符串降级 `''`；`terms` 非数组视作 `[]`，元素 `term` 非字符串丢弃该条、`answer` 非字符串降级 `''`（防 number 混进去触发 TypeError 变 500）。**流程**：① **程序短路**（不进 LLM）——学生答案空白 → `correct:false, method:'unanswered'`；`normalizeChineseAnswer` 后与标准答案全等 → `correct:true, method:'exact'`；② 剩余待判项**打包一次**喂 `interpretation_judge` 场景（primary=`local`，fallback=`deepseek-flash`，本地端点下发 `chat_template_kwargs:{enable_thinking:false}` 关 thinking，实测整个判题 ~1.3s）；③ 模型漏项 / 整次调用失败 → 那些项 `correct:null, method:'undetermined'`（**不抛错、已判项不清空**）。**不写任何学生状态**（不入错题本、不清零、无隐藏题/提示缓存/自评——独立子系统，PRD §6.3 / §7.4 例外）。响应：`{passageId, sentenceIndex, allCorrect, terms: [{term, correct(bool\|null), method, standard, comment}], sentence: {correct, method, standard, comment}, fullTranslation, pointsAwarded: number, awardReason?(enum: daily_limit\|no_rule\|tier_inactive\|genre_unset\|not_cleared)}`；`method` 四值 `exact\|ai\|unanswered\|undetermined`；`standard`（标准释义/译文）**只在判题响应里下发**（`start` 不出——那是答案）；`fullTranslation` **仅当被判的是最后一句时非 null**（提前下发整篇译文等于泄题）。**积分字段（2026-09-17）**：`pointsAwarded` 是本次调用**实际入账**的积分（甲类 `cn_interpretation`，整篇最后一句判完发一次），`0` = 本次未加分——篇目未标定体裁（`genre_unset`）/ 档位未启用 / 已达每日上限 / 无规则 / 幂等命中 / 发分失败；`awardReason` 是未发分原因，**幂等命中（`duplicate`）刻意静默**——回 `pointsAwarded: 0` 但不带原因（`duplicate` 会带回历史分值，报出去会让前端弹假 `+N 分`）。 | MVP |
| GET | `/api/training/meaning/passages` | 语文古诗文**含义**专项篇目清单（配置页「指定篇目」用，2026-09-17 新增）。抽题池 = `chinese_passages` 中 `verified=1 AND is_active=1 AND JSON_LENGTH(sentences) > 0 AND sentence_meanings IS NOT NULL`——在解释专项那三道闸门之上多一道**「有含义数据」**（只给诗词篇目灌 `sentence_meanings`，「只做诗词」由数据有无天然实现，**不设体裁标记列**）。按 `sort_order, id` 排序。**只出篇名 + 年级 + 册次**——深层含义与作者情感是判题答案，一律不下发。响应：`{passages: [{passageId, workTitle, grade, semester}]}`（`grade` 为 `七年级\|八年级\|九年级\|null`，空值表示内容管线没给年级）。 | MVP |
| POST | `/api/training/meaning/start` | 语文含义开练（2026-09-17 新增）。**返回 201**（Nest `@Post` 默认）。请求体 `{grade, semester, passageIds, count}`，形状与解释专项 `start` 一致并多一个年级维度：`count` 限 **1-3** 整数（越界/非整数 400）；`grade` 限 `七年级\|八年级\|九年级\|null`；`semester` 限 `上册\|下册\|null`；`passageIds` 为正整数数组或 `null`——非空时按指定篇目出题（**忽略 `grade` 与 `semester`**，仅保留抽题池内篇目），否则按年级 + 册次随机抽题；「全部册次」随机抽时**按篇名去重**（跨册取 `MIN(id)`，只限年级时同样去重且子查询同步限该年级），指定篇目多于 `count` 时截断。**整篇句子的 `text` 一次给全**（顶部原文条要渲染完整一首诗），**`answerable` 区分「显示」与「出题」**：该句没有标准含义时 `answerable:false`，前端仍显示在顶部原文条里、但**永不进作答队列**（`judge` 该句会 400）。响应：`{passages: [{passageId, workTitle, grade, semester, sentences: [{index, text, terms: [{term, plain}], answerable}]}]}`——**白名单序列化**，`meaning`（深层含义）/`emotion`（作者情感）/`translation`/`full_translation` 与 `author`/`dynasty`/`body` 一律剥离；`terms` 每项两式：`term` 原样**带注音**（`谪（zhé）守`，展示用）、`plain` 去注音（`谪守`，前端在原文里高亮用）。整篇一个 `answerable` 句子都没有的篇目**不下发**（避免空白卡）；题池为空返回 `{passages: []}`。 | MVP |
| POST | `/api/training/meaning/judge` | 语文含义判题——**逐句**判（2026-09-17 新增）。**返回 201**。请求体：`{passageId, sentenceIndex, terms: [{term, answer}], meaning, emotion}`；`passageId` 须正整数（非法 400）、篇目不存在 404；`sentenceIndex` 须非负整数（非法 400）、越界 400、**该句无标准含义 400**（`answerable:false` 的句子本就不该被提交）；`meaning`/`emotion` 非字符串降级 `''`；`terms` 非数组视作 `[]`，元素 `term` 非字符串丢弃该条、`answer` 非字符串降级 `''`。**流程是两段 + 失败兜底**（照解释专项的三段式但**去掉归一化短路**）：① **空答案短路**（本专项唯一的程序判断）→ `correct:false, method:'unanswered'`；② 剩余待判项**打包一次**喂 `chinese_meaning_judge` 场景（primary=`local`，fallback=`deepseek-flash`，本地端点下发 `chat_template_kwargs:{enable_thinking:false}` 关 thinking）。模型漏项 / 整次调用失败 → 那些项 `correct:null, method:'undetermined'`（**不抛错、已判项不清空**）。**`method` 只有 `ai\|unanswered\|undetermined` 三值，刻意没有 `exact`**——含义与情感是理解性作答，学生答得跟标准答案逐字相同也不能靠字符串相等判「对」，一律过 LLM（有用例钉着，勿「顺手补上」）。**不写任何学生状态**（不入错题本、不清零、无隐藏题/提示缓存/自评）。响应：`{passageId, sentenceIndex, allCorrect, terms: [{term, correct(bool\|null), method, standard, comment}], meaning: {correct, method, standard, comment}, emotion: {correct, method, standard, comment}, pointsAwarded: number, awardReason?(enum: daily_limit\|no_rule\|tier_inactive\|genre_unset\|not_cleared)}`；`standard`（标准含义/标准情感）**只在判题响应里下发**；`terms` 顺序与「该句应有的字词」一致，学生多传的 `term` 忽略、同名取最后一条。**积分字段（2026-09-17）**：`pointsAwarded` 是本次调用**实际入账**的积分（甲类 `cn_meaning`，整篇最后一句判完发一次），`0` = 本次未加分——篇目未标定体裁（`genre_unset`）/ 档位未启用 / 已达每日上限 / 无规则 / 幂等命中 / 发分失败；`awardReason` 是未发分原因，**幂等命中（`duplicate`）刻意静默**——回 `pointsAwarded: 0` 但不带原因（`duplicate` 会带回历史分值，报出去会让前端弹假 `+N 分`）。 | MVP |
| POST | `/api/training/hidden/mark` | 标记某题不再展示（幂等：重复标记不报错）。请求体：`{questionId, subjectId}`（均 integer≥1）。**全局排除**——`student_id + question_id` 维度，不分知识点；标记后该题在 `targeted/start` 选题时被 LEFT JOIN ... IS NULL 排除。响应：`{code:0,message:'ok',data:null}`（void op 包装）。 | MVP |
| GET | `/api/training/hidden?subjectId={subjectId}` | 不再展示清单（按标记时间倒序）。`subjectId` 必填 integer≥1。响应：`[{questionId, questionText(80字截断), type, kpName(nullable,首个 primary kp 名), markedAt}]`。 | MVP |
| DELETE | `/api/training/hidden/{questionId}` | 撤销单条标记（幂等：不存在/未标记不报错）。路径参数 `questionId` integer≥1。响应：`{code:0,message:'ok',data:null}`。 | MVP |
| DELETE | `/api/training/hidden` | 全部重置（清空该生所有不再展示标记）。无请求体/参数（studentId 取自 JWT）。响应：`{code:0,message:'ok',data:null}`。 | MVP |
| GET | `/api/training/vocabulary/options` | 英语**背单词**配置页数据（2026-09-16 新增）。`pools` 是三档词库范围及词数：`junior`=「仅初中」（含小学二级词，即义务教育课标 2022 版 1600 词口径）、`senior`=「仅高中」（= 高中课标 3000 词表中不在 1600 词表里的部分）、`all`=两者之和；存储层其实是四层 `primary`/`junior`/`senior_required`/`senior_elective`，页面只暴露这三档。`counts` 是四个筛选项各自可用的词数（`notLearned`=总数-已背过、含从无进度行的词；`myWrong`=该学生错过的词；`commonWrong`=全平台答错过即 `error_count>0` 的词；`extended`=有熟词僻义的词）。`todayAnswered` 按**服务器本地时区**当日 00:00 起算，「见过就算」（答对/答错/不认识/判题失败都计入）。响应：`{pools: [{key, label, count}], todayAnswered, counts: {notLearned, myWrong, commonWrong, extended}}`。 | MVP |
| POST | `/api/training/vocabulary/start` | 背单词开练（2026-09-16 新增）。请求体：`{levelPool, count, order, letter, direction, onlyNotLearned, onlyMyWrong, onlyCommonWrong, onlyExtendedSense}`；`count` 限 **10-20** 整数（非法 400）；`levelPool` ∈ `junior\|senior\|all`；`order` ∈ `random\|alpha\|alpha_desc\|letter`；`direction` ∈ `en2cn\|cn2en\|ph2en\|random`；**`order=letter` 时必须给单个 a-z 字母的 `letter`，非 letter 模式给了 `letter` 则 400**（静默忽略会让学生以为筛选生效了）。`ph2en` = **看音标写单词**（题面是音标、答案是英文单词）；词没有可用音标时**退化成英→中而不是把这个词丢掉**（静默丢词会让学生以为筛选坏了），`/`、`//` 这类空音标算作没有。服务端把 `direction` 落定成实际方向（`random` 逐题在**本词出得了的方向**里等概率掷，否则会出现「选了随机却总出英→中」）；**勾 `onlyExtendedSense` 时方向强制 `en2cn`**——三档判题口径（含「答成常见义」那一档）建立在「题面给单词 + 语境、学生答中文」之上，中→英下这一档失去意义；**熟词僻义题恒为 `en2cn`**（`ph2en` 只有音标，学生既看不到单词也看不到搭配，而「在搭配里认出那个不常见的意思」正是考点）。**普通模式下也会抽到熟词僻义题**（在该词候选里等概率抽），勾选的作用是「只留」僻义；一个词只出一道题，会话长度 == `count`。**防泄漏**：凡是**答案等于英文单词**的题（`cn2en` 与 `ph2en`）响应里**不含** `word`/`phonetic`/`context`/`hasFamily`——词根族树里必然含单词本身；`ph2en` 的音标只出现在 `prompt` 一处（`phonetic` 为 null）。响应：`{questions: [{wordId, senseIndex, promptKind, prompt, phonetic, context, isExtendedSense, hasFamily}], poolSize}`；题池为空返回 `{questions: [], poolSize: 0}`。**勾 `onlyMyWrong` 时出词顺序固定按学生自己的 `wrong_count` 降序**（同错次按 `sort_order`、`id`），压过 `order`；该模式下 `letter` 不生效（前端把顺序选项替换为不可点的「错次从多到少」）。 | MVP |
| POST | `/api/training/vocabulary/judge` | 背单词判题（2026-09-16 新增）。请求体：`{wordId, senseIndex, promptKind, answer}`；`wordId` 须正整数（非法 400）、不存在 404；`senseIndex` 须非负整数（非法 400）；`promptKind` ∈ `en2cn\|cn2en\|ph2en`；`answer` 非字符串降级空串（防 number 混进去变 500）。**三条路由**：① **答案是英文单词的两条**（中→英 `cn2en`、看音标写单词 `ph2en`）——纯程序比对（归一化后相等，或命中人工整理的拼写变体组，或正确答案含连字符/空格时忽略其差异），**不调 LLM**，答错时给 `spellingDiff` 逐字符差异；② **英→中·常见义**——先把该词全部常见义的 gloss 按 `；,、/` 拆成原子做归一化比对（命中即 `exact`、不调模型），未命中才调 `english_word_judge` 场景（primary=`local`、fallback=`deepseek-flash`，本地端点下发 `chat_template_kwargs:{enable_thinking:false}` 关 thinking），二档 `correct\|wrong`；③ **英→中·熟词僻义**——同上但只认目标僻义义项，且调模型时**必须带上锁定僻义的语境搭配**（「在搭配里认那个僻义」正是考点），模型判**三档** `correct\|off_target\|wrong`；`common` 模式下模型若输出 `off_target` 会收敛成 `wrong`。`senseIndex` 越界（内容重灌后下标漂移）时按「全义项都接受」判——宁放过不错杀。判题失败 → `verdict='undetermined'`，**不抛错**。**记账**：`correct` 置 `learned`、`wrong` 同时给学生 `wrong_count` 与全局 `error_count` 各加一；**`off_target` / `unanswered`（空作答）/ `undetermined` 三者都不计错**（「不会」不等于「易错」，判题失败更不该让学生背锅）。响应：`{wordId, senseIndex, verdict, method, standard: {word, phonetic, meanings, target}, spellingDiff, comment, familyAvailable, progress: {learned, wrongCount}}`；`verdict` 五值 `correct\|off_target\|wrong\|unanswered\|undetermined`，`method` 二值 `exact\|ai`。**`fromWrongPool`（可选，缺省 false）**：本题来自错词池；判 `correct` 时服务端把该学生该词的 `wrong_count` 清零（移出错次池，保留 `learned` / `last_seen_at`），其它结论不动。两个错次计数器（`english_words.error_count`、`student_word_progress.wrong_count`）自增都用 `LEAST(..., 2147483647)` 封顶——列是有符号 INT，严格模式越界会让 UPDATE 报 1264 并把判题打成 500。 | MVP |
| POST | `/api/training/vocabulary/progress/clear` | 「移除易错标记」（2026-09-16 新增）。请求体：`{wordId}`（整数 ≥1，非法 400）。只把 `student_word_progress.wrong_count` 清零——**不动 `learned`**（背过就是背过），也**不动 `english_words.error_count`**（那是全平台的统计，不该被单个学生抹掉）。该学生没有这条进度行时是正常的空操作。响应：`{ok: true}`。 | MVP |
| GET | `/api/training/vocabulary/words/{wordId}/family` | 词根族（2026-09-16 新增，点「+」号懒加载）。族的定义是「`root_key` 指向同一个中心词」，**不建新表**——`WHERE root_key = ?` 一句取全族，中心词自己也带 `root_key`=自己的 `word`（该不变式由内容管线的 check 保证）。返回 `root`（中心词）+ `members`（中心词排最前，其余按课标原序），每个成员带相对中心词的**词缀注记**（如 `-less 无…的 → 形容词`）与第一顺位中文释义，供前端渲染缩进树。**本端点不按题面类型设限**（成绩单复盘时也要能看），但**前端必须只在英→中题上渲染「+」号入口**——族树里必然包含单词本身，中→英题点开等于直接看答案。路径参数 `wordId`（ParseIntPipe）；单词不存在 404，该词没有族（族内不足 2 行）亦 404。响应：`{root: {word, phonetic, gloss}, members: [{word, phonetic, gloss, pos, affixes: [{type, code, gloss, posHint}], isHead, level}]}`。 | MVP |
| POST | `/api/training/remediation/generate` | **错题补偿套题（相似题专项练习，2026-09-21）**：学生同意后生成套题。请求体：`{source, sessionId, wrongQuestionIds?}`；`source` 枚举 `exam\|targeted`（非法 400）；`sessionId` 须正整数（非法 400）；`source='targeted'` 时 `wrongQuestionIds` 必带、最多 50 个、元素须为正整数（否则 400）。`exam` 来源由后端从考试会话推导错题（会话不存在/非本人 404，尚未交卷 400）；`targeted` 来源前端提交题号**不可信**——逐个回查错题本，只认 `source='targeted'` 的未清错题。**同步建组 + 题库抽题，AI 补题 fire-and-forget（不 await）**。**本次新建**的套题在「无错题 / 错题全下线 / 全无 primary 考点」时不保留、全 0 返回（`setId: 0`）；若调用时已有 active 套题则**追加合并**（返回既有 `setId`，此时 `groupsCreated: 0` 只表示三元组都已存在）。并发安全：`remediation_sets` 有唯一键 `uniq_rsets_active`，两处同时生成时后到者复用赢家的套题（不重复建套、不重复发分）。**201**。响应：`{setId, groupsCreated, itemsCreated, skippedNoKp, aiPendingCount}`。 | MVP |
| GET | `/api/training/remediation/me` | 当前 active 套题概要（三卡页提示条用）。无套题时返回 `{active:false, setId:null, groupCount:0, itemCount:0, correctCount:0}`。顺带对 `ai_pending_count > 0` 的组做**惰性重试**（覆盖进程重启悬挂的 AI 补题；fire-and-forget、不 await）。**200**。响应：`{active, setId(nullable), groupCount, itemCount, correctCount}`。 | MVP |
| GET | `/api/training/remediation/questions` | 作答页拉取未答对题目（含渲染数据，白名单序列化）：`{questionId, text, type, options, source, questionNo}`，`options` 为 JSON 字符串 parse 后的数组，**可为 `null`**（题无选项/坏 JSON）；`source` 为题目出处（`questions.source`，可为 null）、`questionNo` 为该题在原试卷中的题号（可为 null）（2026-12-14）。题目被下线（`is_active=0`）时直接标对（防套题死锁）；**全对时后端 `deleteSet`** 并返回 `{questions: [], itemCount: N, correctCount: N}`。**200**。响应：`{questions: [...], itemCount, correctCount}`。 | MVP |
| POST | `/api/training/remediation/answers` | 逐题提交作答。请求体：`{questionId, studentAnswer, judgeConsent?}`；`questionId` 须正整数、`studentAnswer` 须 string（否则 400）。`judgeConsent?`（2026-12-14 会话级）：`'allowed'\|'denied'`，非法值 400；本地离线时只有 `allowed` 才走云端，缺省/`denied` 一律自评；随请求携带、不落库。判题复用 `JudgeCoreService`（`source='remediation'`，**不入错题本、不清零原错题、不参与主线清零门禁**）；**首次作答即发分**（`task_code='remediation_question'`、幂等键 `dedupe_key='rem:<item.id>'`、`ref_type='question'`、`ref_id=questions.id`），答对置 `is_correct=1`，**全部答对时清套题**（物理删除）。400：无进行中套题 / 该题不在当前套题中 / 该题已答对无需重复作答 / 参数非法。**201**。响应：`{isCorrect(nullable), method, errorType(nullable), needsSelfAssessment, referenceAnswer(nullable), explanation(nullable), points(nullable 对象), setCompleted, remainingCount}`。 | MVP |
| POST | `/api/training/remediation/self-assess` | 套题内主观题自评。请求体：`{questionId, assessment}`；`assessment` 枚举 `correct\|incorrect`（非法 400）。**刻意不经 `judgeCore.recordSelfAssessment`**：直接 `requireItem` + `applyOutcome`，故套题内自评同样不入错题本 / 不清零 / 不发 `error_fix`（`method='self_assess'`，`errorType`/`referenceAnswer`/`explanation` 为 null）；但**回写掌握度**（2026-11-07，走 `MasteryService.recordFromSelfAssessment`，只碰 `student_knowledge_mastery`）。400：同 `/answers` 三条 + `questionId`/`assessment` 非法。**201**。响应结构与 `/answers` 完全一致（含 `points`/`setCompleted`/`remainingCount`）。 | MVP |
| GET | `/api/training/variations/me` | **错题升级变式（2026-10-11，PRD §7.10）**：学生 pending（未作答）变式列表。生成由 `POST /api/training/bump-error-levels`（§4.18）内 fire-and-forget 触发，本端点只读。可选 query `errorBookId`（正整数，非法 400）只取某条错题条目的变式（错题本条目入口）；缺省取全部（错题本页与重做结果页提示卡共用本端点，前端按 `errorBookId` 分组计数）。变式题被下线（`is_active=0`）时直接落定为答错（`is_correct=0`，防「N 道待练」死计数）并从结果剔除。**200**。响应：`{variations: [{variationId, questionId, errorBookId, text, type, options(nullable，parse 后数组), difficulty, source, questionNo}]}`，`source` 为题目出处（`questions.source`，可为 null）、`questionNo` 为原试卷题号（可为 null）（2026-12-14），**绝不下发 `answer`/`explanation`**。 | MVP |
| POST | `/api/training/variations/answers` | 变式逐题提交。请求体：`{questionId, studentAnswer, judgeConsent?}`；`questionId` 须正整数、`studentAnswer` 须 string（否则 400）。`judgeConsent?`（2026-12-14 会话级）：`'allowed'\|'denied'`，非法值 400；本地离线时只有 `allowed` 才走云端，缺省/`denied` 一律自评；随请求携带、不落库。判题复用 `JudgeCoreService`（`source='variation'`，**纯加练完全隔离：不入错题本、不清零原错题、不发 error_fix**）。**一次作答即落定**（2026-10-11 用户裁决）：判对判错都写 `variation_questions.is_correct` + `answered_at`（CAS，affectedRows=0 = 并发已答 → 400），**答错不重出**；主观题（`isCorrect=null`）不落定、原样带回等自评。400：不在待练清单/已作答/参数非法。**201**。响应：`{isCorrect(nullable), method, errorType(nullable), needsSelfAssessment, referenceAnswer(nullable), explanation(nullable), remainingCount}` —— **无 `points`/`setCompleted` 字段**（不发分，与补偿套题返回形状的差异点）。 | MVP |
| POST | `/api/training/variations/self-assess` | 变式内主观题自评。请求体：`{questionId, assessment}`；`assessment` 枚举 `correct\|incorrect`（非法 400）。**刻意不经 `judgeCore`**（镜像补偿套题裁决：`recordSelfAssessment` 无 variation 分支且会碰错题本），只做变式行落定；不写 `question_self_assessments` 留痕、不校验题型；但**回写掌握度**（2026-11-07，走 `MasteryService.recordFromSelfAssessment`）。400：不在待练清单/已作答/CAS 竞态/参数非法。**201**。响应：`{isCorrect, method:'self_assess', errorType:null, needsSelfAssessment:false, referenceAnswer:null, explanation:null, remainingCount}`。 | MVP |

#### 4.18.1 数学 / 语文 / 物理 / 道法真题卷分段练习（2026-12-02；2026-12-24 起开放道法；2026-12-26 起开放语文；2026-12-29 起按组限时）

仅 `subjectId=1|2|4|9`。一次分段练习对应 `special_practice_sessions` 一行，module 为
`math_paper_practice|chinese_paper_practice|physics_paper_practice|politics_paper_practice`；题目按原卷 `question_no` 分组，同题小问不拆批。
**按组限时（2026-12-29）**：每组（1–3 个原卷题号组）独立计时，默认时长 = 组内各原卷题号组按题型累计（choice/multi_choice/true_false 5 分钟、fill_blank/calculation/short_answer 10 分钟、proof/circle_synthesis 15 分钟、algebra_synthesis/geometry_synthesis 20 分钟、new_definition 25 分钟；未知题型按 10 分钟）；开始前可改本组时长（1–300 整数分钟）；截止时间存 `special_practice_sessions.paper_group_deadline_at`，离开/刷新/关闭页面计时不暂停，刷新回到当前组剩余时间；超时由服务端自动交组（未作答题有答案记 `method='not_answered'`、无答案记 `method='unanswered'`，待确认自评按默认错收口），返回本组结果（含未作答题，可看参考答案/解析），本组算完成可继续下一组。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/training/paper-practice/status?subjectId={1\|2\|4\|9}` | 批量返回该生各卷最近一次分段练习状态：`{items:[{paperId,status:'not_started'\|'in_progress'\|'completed',sessionId?,completedQuestionCount,totalQuestionCount}]}`。存在未完成会话时优先返回未完成会话。非法学科 400。 | MVP |
| POST | `/api/training/paper-practice/start` | 请求 `{paperId,batchSize}`；`batchSize` 仅 1/2/3。有未完成会话则复用并更新题量，否则创建新尝试。返回 `{sessionId}`。试卷不存在 404，学科不支持 400。 | MVP |
| GET | `/api/training/paper-practice/sessions/{id}` | 读取本人会话与当前状态：`{sessionId,sessionUid,paperId,paperTitle,subjectId,status,batchSize,completedQuestionCount,totalQuestionCount,questions,defaultDurationMinutes?,activeGroup?,activeRecords?,groupResult?,needsCompletion,summary?}`。无进行中组时 `questions` 为下一组未完成原卷题号组的小问行，并带 `defaultDurationMinutes`（按题型累计默认时长）；当前组计时中返回 `activeGroup:{questionIds,deadlineAt,remainingSeconds}`、当前组全部 `questions` 与已作答 `activeRecords`（刷新恢复用）；当前组已答完或已超时自动交组时返回 `groupResult:{timedOut,questions,records}`（`questions` 为空）。`questions` 不含答案/解析，每行带 `source`（题目出处 `questions.source`，可为 null，2026-12-14）；全部答完但未结算时 `needsCompletion=true`；已完成时返回 `summary`。发现当前组超过 `paper_group_deadline_at` 且尚未答完时服务端自动交组后返回 `groupResult.timedOut=true`。非本人/不存在 404。 | MVP |
| POST | `/api/training/paper-practice/sessions/{id}/groups/start` | 显式 200。请求 `{durationMinutes?: number}`（可选，1–300 整数；不传用题型默认时长）。开始当前组计时并返回最新会话（含 `activeGroup`/`questions`）；已有未过期的当前组时幂等返回当前状态；当前组已超时则自动交组返回结果。未开始当前组或已超时时判题/自评拒绝。 | MVP |
| PATCH | `/api/training/paper-practice/sessions/{id}` | 请求 `{batchSize:1\|2\|3}`，只影响后续未下发题组；返回更新后的会话。状态迁移类请求显式 200。 | MVP |
| POST | `/api/training/paper-practice/sessions/{id}/complete` | 显式 200。校验全部题组完成（含主观题已确认自评；超时自动交组记为完成）；未完成 409/1001。所有题组完成后置 `completed_at`，按学科 `math_paper/cn_paper/physics_paper/politics_paper` 发一次分，幂等键 `paper-practice:<studentId>:<paperId>`。返回 `{completed:true,summary,points?,pointsAwardFailed?}`；重复调用本次 `pointsAwarded=0`；发分故障时完成状态保留并带 `pointsAwardFailed:true`，再次调用可补发。 | MVP |
| POST | `/api/training/paper-practice/sessions/{id}/groups/complete` | 显式 200。请求 `{questionIds:number[]}`；自动补齐同原卷题号下的全部小问，校验本批题组均已完成，再写一条 `paper_practice_batch_records`；若该批覆盖当前组则清空当前组状态（进入下一组）。返回 `{recordId,created}`；同会话同批重复上报幂等。该调用失败不阻断答题，结果页可重试。 | MVP |

`paper_practice` 是新增错题来源，归家长端训练轨；判题与自评的 source 扩展同样见 §4.18。

### 4.19 Exams — `/api/exams`

真题试卷考试（试卷库来自 data-refinery 抽取的真题卷，`exam_papers`/`paper_questions`）。全部端点 student JWT（`@Roles('student')`，家长/管理员 token 调用返回 403/1005）。判题复用 Practice 的 JudgeCore（`source='exam'`，`sourceRefId=sessionId`，答错入错题本与练习同语义）。**英语真题复用同一组端点（`subjectId=3`，2026-11-24）**：无英语专用分叉，八端点与参数形状完全一致。**选题测试（2026-12-20）**：仅数学（`subjectId=1`）与物理（`subjectId=4`）支持，复用 `exam_sessions` 的 `scope_key`/`question_ids` 承载「从整卷勾选若干原卷题号的限时小卷」；整卷模拟/续考/积分口径不变。**判题口径（2026-12-13 模式化）**：交卷/单题提交均按 `JudgeModeService` 解析的会话模式分流（本地 → 已同意云端 → 结果页自评）。`mode==='local'|'cloud'` 时，任意学科的非客观题都可调用 `JudgmentCapability`（按 `subjectCodeOf` 选学科 Prompt）；`mode==='self_assess'` 时仅 `short_answer`/`proof` 及数学综合题四类（`geometry_synthesis`/`algebra_synthesis`/`new_definition`/`circle_synthesis`）直接落 `is_correct=NULL` + `method='self_assess'`（结果页对照参考答案自评），`fill_blank`/`calculation` 仍先进 JudgeCore 归一化判等（相等 `exact`、不等才 `self_assess`）。`choice`/`multi_choice`/`true_false` 一律走 exact；模型不可用/判定失败降级 `self_assess`（不 503）。主线 `judgeForPractice` 不受影响：仍只跑数学、按 `JUDGE_SUBJECTIVE_MODE` 分流。**无参考答案的题（`questions.answer` 空）统一落 `method='no_standard_answer'`**：不判、不计分、不入错题本、不要求自评（见 §5.17）。**考试防作弊设计**：考试结束前的一切响应（试卷详情/会话状态/单题提交）均为白名单序列化——`answer`/`explanation` 与对错信息一律剥离，对错只在交卷后的 results 出现。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/exams/papers?subjectId={subjectId}&year={year}&district={district}&examType={examType}&gradeBand={gradeBand}` | 试卷列表。`subjectId` 必填 integer；`year`（integer）/`district`/`examType`/`gradeBand`（string）可选叠加筛选；按 `year DESC, id DESC` 排序。响应：`[{id, title, year(nullable), district(nullable), examType(nullable), gradeBand(nullable), questionCount}]`；`questionCount` = **可考题目数**（`paper_questions.in_exam=1` 且 `questions.is_active=1`），语文卷仅剔除作文，展示的是实际进卷题数（不是 `paper_questions` 总行数）。 | MVP |
| GET | `/api/exams/papers/{id}` | 试卷详情：题目元数据 + 推荐时长 + 学科。`durationMinutes` 按题型估算（choice/multi_choice/true_false 每题 1 分钟、其余每题 3 分钟），总和向上取整到 15 的倍数，clamp 到 [30, 180]。**白名单**：questions 只含 `questionId/questionNo/subNo/text/type/options/materialText/materialUrl/materialPosition/hasAnswer/source`（`options` 为 JSON 字符串 parse 后的数组，无/坏 JSON 为 null；`materialText` 只放题中素材、文章题为 null；`materialUrl` 为文章 Markdown 相对地址 `materials/chinese/{doc_key}/content.md`，无文章为 null；**`materialPosition` 由服务端按学科推导、不入库（2026-11-24）**：物理/化学/道法=`before`（题干上方），语文/英语=`null`（题干下方），数学无材料；规则在 `apps/server/src/common/subject-config.ts` 的 `materialPositionFor()`；**`hasAnswer: boolean`（2026-12-20）**：是否有标准答案（`questions.answer` 非空；只下发布尔标记、不泄露答案正文；仅试卷详情下发，会话题单不返回）），无 `answer`/`explanation`。**只下发 `paper_questions.in_exam=1` 的题**（2026-11-21 起语文仅剔除作文，现代文阅读正常下发；`in_exam=0` 仅试卷入口可见、不组卷）。试卷不存在 404。响应：`{id, title, subjectId, durationMinutes, questions}`（`subjectId` 为试卷真实学科，2026-12-20）。 | MVP |
| POST | `/api/exams/sessions` | 开考/续考。请求体：`{paperId, durationMinutes, judgeConsent?, questionNos?, finishInProgress?}`；`durationMinutes`：不传 `questionNos` 或为 `null`（整卷模拟）限 10-300 整数，传 `questionNos`（选题测试）限 5-180 整数（越界/非整数 400「选题测试时长仅允许 5–180 分钟」）；试卷不存在 404。`judgeConsent?`（2026-12-14 会话级）：`'allowed'\|'denied'`，非法值 400，存入 `exam_sessions.judge_consent`（NULL = 未选择）；本次考试的提交/后台判题/交卷补判都读取该会话值，本地离线时只有 `allowed` 才走云端，否则自评。**开考与续考都会写入/更新 `judge_consent`**：命中已有 `in_progress` 会话时，请求携带 `judgeConsent` 会同步更新该会话（缺省则保留既有值），避免沿用上一次的选择。`finishInProgress?`（2026-12-31 仅选题测试）：只接受 `undefined\|boolean`，非布尔 400「finishInProgress 须为布尔值」；整卷请求携带 `true` → 400「finishInProgress 仅适用于选题测试」；`true` = 先把该生该卷全部 `in_progress` 选题会话（含历史遗留多场、含已过期未收卷行）逐条调用 `finalizeSession` 正常收卷（判分、未作答入错题本、`exam_submitted` 埋点；选题不发积分），再以本次时长/题号新建会话（无进行中会话时等同直接新建）。**选题测试（2026-12-20，仅数学/物理，其他学科 400「选题测试仅支持数学和物理」）**：`questionNos` 须为非空正整数数组（重复去重升序；空数组/非数组/非正整数 400「questionNos 须为非空正整数数组」）；每项须存在于该卷可考题（`in_exam=1 AND is_active=1`）否则 400「题目不在该试卷题单中」；服务端按题号展开该题号下全部小问的 `question_id`（排序去重）写入 `question_ids`，`scope_key='selected:<升序题号逗号拼接>'`（长度 >512 → 400「选题数量过多」），响应 `questions` 只含选中题号组（原卷顺序）。**续考语义**：同学生同卷同 `scope_key` 已有 `in_progress` 会话直接返回既有会话（`deadlineAt` 不变、**不重置时长**），否则新建（deadline = now + duration）；整卷（`scope_key='full'`、`question_ids=NULL`）与选题、不同选题组合之间互不续用。**单场互斥（2026-12-31）**：整卷与选题的 `scope_key` 不同；未命中同范围续考时，查该生该卷全部 `in_progress` 选题会话：存在**未过期**行 → 409 `{code:4104, message:'本卷存在进行中的选题测试，请确认放弃后再开始新测试'}`（不收卷、不新建）；只有已过期未收卷行 → 逐条 `finalizeSession` 懒收卷后新建（不报 4104）；不存在 → 新建。过期兜底定时扫描沿用：服务端每 60s 扫 `deadline_at <= DATE_SUB(NOW(3), INTERVAL 5 MINUTE)` 的 in_progress 会话（5 分钟宽限）。命中的续考会话**已超时**则先自动收卷（与 GET 会话同语义）再返回 `status='submitted'`（不新建，前端据此直接踢结果页）。响应（新建/续考同构）：`{sessionId, paperId, scope: 'full'\|'selected', questionNos?(仅选题), paperTitle, status?('submitted' 仅命中超时会话时返回，缺省视为 in_progress), deadlineAt, remainingSeconds, questions}`；`paperTitle` 取 `exam_papers.title`，供打印页眉展示试卷来源；`questions` 元素带 `source`（题目出处 `questions.source`，2026-12-27，混编试卷打印每题题源用，不含答案/解析）。 | MVP |
| GET | `/api/exams/sessions/in-progress?paperId={paperId}` | 进行中会话列表（student JWT，2026-12-20）。**路由声明顺序：必须声明在 `/api/exams/sessions/{id}` 之前**，否则 `in-progress` 会被 `:id` 的 `ParseIntPipe` 捕获而 400。`paperId` 必填正整数（非法 400）。返回该生该卷 `status='in_progress' AND deadline_at > NOW(3)` 的全部会话（整卷 + 选题），按 `scope_key='full'` 在前、其余 `started_at DESC` 排序；**不触发收卷**、已过期会话不返回（同范围再次开考或 `GET /api/exams/sessions/{id}` 时懒收卷；另有服务端每 60s 定时扫描 `deadline_at <= DATE_SUB(NOW(3), INTERVAL 5 MINUTE)` 的 in_progress 会话兜底收卷）。响应：`{items:[{sessionId, paperId, scope: 'full'\|'selected', questionNos?(仅选题，升序原卷题号), durationMinutes, deadlineAt, remainingSeconds, questionCount}]}`；`questionCount` 为本次会话范围的可考题目行数（含同题号小问；整卷为全卷可考题数）。 | MVP |
| GET | `/api/exams/sessions/{id}` | 会话状态（断线恢复）。会话不存在 404；非本人 403。响应：`{sessionId, paperId, scope: 'full'\|'selected', questionNos?(仅选题), paperTitle, status: 'in_progress'\|'submitted', deadlineAt, remainingSeconds, questions, answered}`（`paperTitle` 取 `exam_papers.title`，供打印页眉展示试卷来源；`questions` 元素带 `source`（题目出处 `questions.source`，2026-12-27）；选题会话的题单与已答 map 只涉及选中题）；`deadlineAt` 为服务端权威绝对截止时间，前端每次计时都必须由它反推，不能只拿 `remainingSeconds` 后本地递减（页面隐藏/挂起会让 interval 节流失真）。`answered` 为 `questionId -> {answerText}` map（**只含作答文本，判题字段一律剥离**）。发现已超 deadline 的 `in_progress` 会话时服务端**自动收卷**（与手动交卷同一 finalize 逻辑）后返回 `status='submitted'`、`remainingSeconds=0`。 | MVP |
| POST | `/api/exams/sessions/{id}/answers` | 单题提交（**保存后立即返回，服务端后台判题**）。请求体：`{questionId, answerText}`；题目不在该卷题单 400（选题会话为「题目不在本次考试题单中」）；已交卷再提交 409（`code=4101`）；超 deadline **先自动收卷再 409**（`code=4102`，未作答按错计一并落库）。请求先写「在途行」（`answerText` + `is_correct=NULL`）并立即响应，不等待模型；后台判题走 JudgeCore（客观题 exact 即返，AI 判定最长 90s per-scene timeout），完成后回填同一条作答。服务端按会话跟踪在途任务，交卷/超时自动收卷前先等待其完成；进程中断遗留的 NULL 行仍走既有交卷补判。**自评按会话模式（`JudgeModeService`）而非静态学科规则（2026-12-13）**：模式解析为 `self_assess` 时，`short_answer`/`proof`（真正主观题型）及数学综合题四类（`geometry_synthesis`/`algebra_synthesis`/`new_definition`/`circle_synthesis`）直接落 `is_correct=NULL + method='self_assess'` 供结果页自评；`fill_blank`/`calculation` 仍先进 JudgeCore 归一化判等，相等 `exact` 判对、不等才落 `self_assess`；`local`/`cloud` 模式则调模型判题（语文 `fill_blank` 同样先归一化短路）。后台判题失败只记服务端告警并保留在途行供交卷补判，不影响本题保存响应；同题重交时只允许最新提交的后台结果回填，旧请求迟到不会覆盖新答案。**模型不可用/判定失败不返回 503**（2026-12-13）：后台判题降级，客观题交卷补判仍按错计，非客观题落 `self_assess` 供结果页自评。响应（**白名单，不回传对错——考试防作弊设计**）：`{saved: true}`。 | MVP |
| POST | `/api/exams/sessions/{id}/submit` | 交卷（**幂等**：已 submitted 直接重算汇总返回）。进入 finalize 时**先等待本场考试在途后台判题全部结束**，再按下述优先级收卷：① **无参考答案优先**——`questions.answer` 为空（`hasAnswer=0`）时**任何科目**都落 `is_correct=NULL + score=NULL + method='no_standard_answer'`，**不判、不计分、不入错题本、不要求自评**（英语 974 卷 35 题全无答案，2026-11-24 用户裁决；有作答文本的也保留 `answerText` 但同样不计分）；② `mode==='self_assess'` 时 `short_answer`/`proof` 及数学综合题四类：无论是否作答统一落 `self_assess`（不判错、不入本）；`fill_blank`/`calculation` 仍补判归一化判等（相等 `exact`、不等才 `self_assess`）；③ 未作答 -> 客观题直接判错入错题本（`method='unanswered'`，无答案可判不走判题）；④ 仍在途（后台任务异常或进程中断遗留）-> JudgeCore 补判，客观题失败按错计（`method='failed'`）仍入错题本，非客观题失败降级 `self_assess`（`is_correct=NULL`、`needsSelfAssessment`，不按错计，2026-12-13）；⑤ 已判题 -> 跳过。响应：`{paperId, scope: 'full'\|'selected', questionNos?(仅选题), correctCount, totalCount, accuracy, objectiveCount, subjectiveCount, partialCount, unscoredCount, points?}`（`accuracy` 为百分比一位小数，如 33.3；`totalCount` 为**有效题数** = 题单长度 − `unscoredCount`；`objectiveCount` 为**有定论且非主观题型**的题数——按题型排除 `short_answer`/`proof` 及数学综合题四类，即使模型判过也不计入，客观正确率 `accuracy` 只以它为分母；`subjectiveCount` 为待自评题数（`self_assess` 模式下不计对错）；`unscoredCount` 为无参考答案题数，**已从 `totalCount` 与 accuracy 分母剔除**；`partialCount` 为多选部分得分题数）。`points` = `{awarded, balance, levelUp: {from, to}\|null}`（`from`/`to` 是**段位 code 字符串**），为交卷发分结果（丙类：按学科 `math_paper` / `cn_paper` / `physics_paper` / `chemistry_paper` / `politics_paper` / `en_paper`；数学/语文 2026-09-17 首发，物理/化学/道法 2026-10-31，英语 2026-11-24，英语 50 分/套、不限次）。**仅 submit 响应带 `points`**——结果页 `GET /api/exams/sessions/{id}/results` 只读已交卷汇总、不补发分，其内嵌汇总里该键缺省；交卷未发分（如超时自动收卷的补判路径）或发分故障时同样缺省（JSON 里没有，不是 0）。**选题测试（`scope='selected'`）不发任何积分**，`points` 键恒缺省（不是 `awarded: 0`），整卷积分不变。 | MVP |
| GET | `/api/exams/sessions/{id}/results` | 结果页：仅 `submitted` 会话可查（`in_progress` 409，`code=4103`）。响应：`{paperId, scope: 'full'\|'selected', questionNos?(仅选题), correctCount, totalCount, accuracy, objectiveCount, subjectiveCount, partialCount, unscoredCount, items: [{questionId, questionNo, text, type, options, materialText(nullable, 题中素材；文章题为 null), materialUrl(nullable, 文章 Markdown 相对地址 materials/chinese/{doc_key}/content.md；无文章为 null), subNo(number, 小问序号；0=非小问), materialPosition(nullable, 'before'=题干上方；null=题干下方；由学科推导、不存库), answerText(nullable), isCorrect(0\|1\|null), method(string\|null, 落库判题方式；`no_standard_answer` 即无参考答案), hasStandardAnswer(boolean, 该题是否有参考答案；实现口径 = 答案列当前非空 && `method!=='no_standard_answer'`——答案列后来被清空也会 false), answer(nullable, 参考答案——自评对照展示), needsSelfAssessment(boolean, 待自评 = `hasStandardAnswer && method==='self_assess'`), selfAssessment(correct\|incorrect\|null, 该生最近一次自评留痕), analysis(nullable, 模型判错的出错原因；客观题/判对/自评 null), explanation(nullable)}]}`（items JOIN questions 带解析；`objectiveCount` 口径同交卷汇总——按题型排除 `short_answer`/`proof` 及数学综合题四类，模型判过的主观题**不**计入客观正确率）。**主观题口径（self_assess 模式）**：主观题 `is_correct=NULL` 不计对错——`correctCount`/`accuracy` 只算客观题（accuracy 分母为客观题数），`subjectiveCount` 单列（结果页展示「客观题 X/Y · 主观题 N 题」）；`selfAssessment` 从 `question_self_assessments` 恢复该生最近一次自评（刷新/重进不丢自评态）。**无参考答案口径**：`method='no_standard_answer'` 的题 `isCorrect=null`、`hasStandardAnswer=false`、`needsSelfAssessment=false`，既不进对错也不进 `subjectiveCount`，单列 `unscoredCount` 并从 `totalCount`/accuracy 分母剔除（前端显示「无参考答案 · 不计分」，不渲染自评按钮、不进「未自评」横幅）。跨模式口径：`subjectiveCount` 按 `is_correct NULL` 且 `method!=='no_standard_answer'` 推断，遗留 `ai` 模式已判主观行（`is_correct` 非 NULL）计为客观错题。**选题会话口径（2026-12-20）**：先按会话范围过滤答案行，只返回选中题；`question_ids` 非法/解析失败或与当前可考题交集为空 → **500 + `logger.error`**（禁止降级为全卷或空题单）。 | MVP |

**选题测试错误码与校验汇总（2026-12-20）**：

- `questionNos` 非数组/空数组/含非正整数 → 400「questionNos 须为非空正整数数组」；非数学/物理学科 → 400「选题测试仅支持数学和物理」。
- `questionNos` 含不属于该卷可考题的题号 → 400「题目不在该试卷题单中」；`scope_key` 超过 512 字符 → 400「选题数量过多」。
- 选题测试时长非整数/越界（5–180 不含）→ 400「选题测试时长仅允许 5–180 分钟」；整卷时长 10–300 校验不变。
- 同一学生同一试卷存在未过期的进行中选题会话、且未传 `finishInProgress: true`、也不同范围续考 → 409 `{code:4104, message:'本卷存在进行中的选题测试，请确认放弃后再开始新测试'}`（不收卷、不新建）；只有已过期会话时自动收卷后新建。
- `question_ids` 解析/校验失败，或与当前可考题交集为空 → 500「考试会话题目范围数据异常」+ `logger.error`。
- 所有会话路径（创建/状态/单题提交/交卷/结果/进行中）必须经 `loadSessionQuestions` 取题，单题提交题目不在会话范围 → 400「题目不在本次考试题单中」。

### 4.20 Points — `/api/points`（学生端积分，只读）

闯关积分的**学生端查询**（2026-09-17 新增）。全部端点 student JWT（`@Roles('student')`，家长/管理员 token 调用返回 403/1005）。四个端点**全部只读**：学生不能给自己发分、也不能兑换（兑换是家长端操作，§4.21）。`studentId` 一律取自 JWT，端点**不接受任何「查哪个学生」的入参**（防 IDOR）。分页 `page` 默认 1、`pageSize` 默认 20 且上限 100，越界/非正整数 **400**（不静默钳制）。

> **段位的单一真源**：段位阈值常量在 `modules/points/levels.ts`，**不落库、前端不重复定义**——学生端与家长端都从这些接口拿。详见 PRD §7.13。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/points/me` | 积分概览。新学生**没有 `student_points` 行也返回全 0 + 劈柴，不 404**。响应：`{balance, totalEarned, todayEarned, level: {code, name, index, threshold}, nextLevel: {…}\|null, pointsToNextLevel: number\|null, progressPercent}`。`totalEarned` 是累计**获得**（段位依据，兑换只扣 `balance`、不影响它）；`todayEarned` 是今日 `kind='earn'` 的 SUM（不含兑换负流水）。已满级（王者）时 `nextLevel` / `pointsToNextLevel` 为 `null`，`progressPercent` 为 100。 | MVP |
| GET | `/api/points/me/ledger?page&pageSize` | 流水分页，按 id 倒序（最新在前）。响应：`{items: [{id, kind, title, points, createdAt, refType}], total, page, pageSize}`。`kind` ∈ `earn\|redeem`；`points` earn 正 / redeem 负；`title` 是**展示文案快照**（家长之后改分值/档位名，历史流水不变）；`refType` 是来源类型（`lesson` / `exam_session` / `training_session` / `passage` / `question`）。 | MVP |
| GET | `/api/points/me/rules` | 各任务的档位与分值——**「档位即可选项」的数据源**（前端因此不再硬编码题量常量，PRD §7.13）。**只回已启用档位**（下架档恰好也是开练端点不认的值，选了会被 400；家长端才看得到全部档）。响应：`{tasks: [{taskCode, taskName, tiers: [{tierKey, tierLabel, points, dailyLimit, completedToday, remainingToday, isActive}]}]}`；`dailyLimit == null` 表示不限，此时 `remainingToday` 也为 `null`；`isActive` 恒为 `true`（便于与家长端响应对照调试）。 | MVP |
| GET | `/api/points/me/rewards` | 奖励清单（**只含已上架**），逐项标注 `affordable`（余额够不够）/ `levelOk`（段位够不够）/ `gap`（还差多少分）。学生**只能看**，兑换在家长端。响应：`{balance, level, items: [{id, name, description, pointsCost, minLevelCode, minLevelName, affordable, levelOk, gap}]}`；`minLevelName` 是 `minLevelCode` 对应的段位名（无门槛或脏 code 时为 `null`）——段位表单一真源在服务端，学生端文案「段位不够（需达到 XX）」直接用这个名字，不在前端维护段位表。 | MVP |

> **`dedupe_key` 不下发**：`dedupe_key` / `task_code` / `student_id` 等内部字段一律不出现在流水响应里（`PointLedgerEntry` 是显式挑字段的视图，不是仓储行透传）。

### 4.21 ParentPoints — `/api/parent/students/{studentId}/points*`（家长端积分，11 个端点）

家长端分值配置与兑换（2026-09-17 新增）。全部端点 parent JWT（`@Roles('parent')`；与 `ParentController` **同前缀** `api/parent`，Nest 允许同前缀多 controller）。**每个 handler 第一件事**是归属校验 `requireOwnedStudent(parentId, studentId)`——这是唯一防线，不做「先查数据再判归属」（那样会泄漏「这个 id 存在」）。controller 只做「校验 + 转发」：段位、余额、汇率、档位合法性全在学生端同款的三个 service 里，**不在这里重算**。

> ⚠️ 路径里的 `{studentId}` 是**学生 id**（`/api/parent/redemptions/{id}` 那条没有学生 id，见下）。`points/settings` 与 `points/rules` **刻意分开**：汇率和分值是两个关注点（spec §7.3）。`POST` 按 Nest 默认返回 **201**。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/parent/students/{studentId}/points` | 概览，复用学生端同款 `getOverview`（段位/进度单一真源），响应同 §4.20 第一行。 | MVP |
| GET | `/api/parent/students/{studentId}/points/rules` | 按任务分组的**全部**规则（含下架档位——家长要能看到并重新启用）。响应同 §4.20 的 `me/rules`，但**不滤掉 `isActive=false` 的档**。 | MVP |
| PUT | `/api/parent/students/{studentId}/points/rules` | 批量保存分值与上限：`{rules: [{taskCode, tierKey, points, dailyLimit, isActive}]}`，**一个事务**要么全成要么全不成。三个可改字段**全必填**；`points` 须 `0-9999` 整数、`dailyLimit` 须 `null` 或 `1-99`（`0` 会让该档位永久不发分，拒绝；「不限」只能用 `null` 表达）。某条 `(taskCode, tierKey)` 查不到 → `3005` **并回滚整批**。响应 `null`。 | MVP |
| GET | `/api/parent/students/{studentId}/points/ledger?page&pageSize` | 流水分页，与学生端同口径（默认/上限/越界 400 共用一份 `pagination.util.ts`）。 | MVP |
| GET | `/api/parent/students/{studentId}/reward-catalog` | 奖励清单，**含已下架行**（返回软删行是为了让前端整表 PUT 时原样带回 `isActive`——否则「没带这个字段」会把已下架奖励静默重新上架）。响应：`[{id, name, description, pointsCost, minLevelCode, isActive, sortOrder}]`。 | MVP |
| PUT | `/api/parent/students/{studentId}/reward-catalog` | 整表批量保存：无 `id` 新增、有 `id` 整行覆盖、payload 里消失的 id **软删**（`is_active=0`），一个事务；空数组是合法语义（整表清空）。响应：保存后的完整清单 `[{id, name, description, pointsCost, minLevelCode, isActive, sortOrder}]`。 | MVP |
| POST | `/api/parent/students/{studentId}/points/redeem` | **201**。兑换（换钱 / 换指定奖励）：body `{type:'cash', points}` 或 `{type:'reward', catalogId}`。**方向是「积分 → 钱」**：家长输入要花掉的积分数，金额由服务端按 `cashAmount = round(points / pointsPerYuan, 2)` 推导（`pointsPerYuan` 默认 20，即 20 积分 = 1 元、家长可配）。同事务写兑换单 + 负流水 + 条件扣余额。响应：`{redemption, balance, totalEarned, level}`（`totalEarned` 必须与兑换前一致——段位不降）。拒绝码：`3001` 余额不足（含事务内条件扣减的权威判定）/ `3002` 未达段位门槛 / `3003` 奖励已下架 / `3004` 兑换已关闭；奖励不存在 `1002`。 | MVP |
| GET | `/api/parent/students/{studentId}/redemptions?page` | 兑换记录分页（`page` 从 1 起，越界/非正整数 **400**（`code=1001`，不静默钳制）；该端点**不接收** `pageSize`，响应里的 `pageSize` 恒为服务端默认 20）。响应：`{items: [{id, type, pointsSpent, cashAmount, rewardCatalogId, rewardName, status, note, ledgerId, createdAt, fulfilledAt}], total, page, pageSize}`。 | MVP |
| PATCH | `/api/parent/redemptions/{id}` | 只改兑换单状态（`pending` ⇄ `fulfilled`），**不动积分**——本期兑换**不可撤销**。**路径里没有 `studentId`**：先按 `id` 反查出该单的 `student_id` 再做归属校验；不存在 → 404 `1002`。响应 `null`。 | MVP |
| GET | `/api/parent/students/{studentId}/points/settings` | 兑换设置（读 `controls`，缺行先懒初始化补默认行）。响应：`{pointsPerYuan, rewardRedemptionEnabled}`。 | MVP |
| PUT | `/api/parent/students/{studentId}/points/settings` | 部分更新兑换设置，**至少给一个字段**（空 patch 是「什么都没改」的假成功，400）。`pointsPerYuan` 须 `1-9999` 整数。返回更新后的全量。 | MVP |

> **错误码**：`3001` 余额不足 / `3002` 未达段位门槛 / `3003` 奖励已下架 / `3004` 兑换已关闭 / `3005` 档位不存在。§2.4 已收录。
>
> **已知限制（本期不做）**：兑换**不可撤销**。家长点错只能再兑一次或线下补偿；`point_redemptions.status` 已为将来「撤销」预留状态位，但当前没有任何回补流水的路径。

### 4.22 PointsLevels — `/api/points/levels`（全量段位表，学生 + 家长）

段位表查询（2026-09-18 新增）。家长端配奖励门槛（`minLevelCode` 九选一）需要完整 9 档清单，而 §4.20 的概览只回 `level` + `nextLevel`、`me/rewards` 的 `minLevelName` 只是**逐项的名字**——都给不出「白银及以上」这种可选项。段位是 `modules/points/levels.ts` 的静态常量（单一真源），本端点**不查库、不做归属校验、无入参**，因此没有业务错误码。

> ⚠️ 路径与 §4.20 **同前缀** `api/points`，但角色是 `@Roles('student','parent')`（学生端将来也可能用），所以**不是** `PointsController`（那个类标了 `@Roles('student')`，家长 token 会被 403/1005），而是独立的 `LevelsController`——与 `ParentPointsController` 同前缀多 controller 是同一既有做法。`GET` → **200**（非 `@Post`）。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/points/levels` | **200**。全量 9 档，按 `threshold` 升序。响应：`{levels: [{code, name, index, threshold}]}`；`index` 从 0 起、与数组下标一致。前端**不得**自行维护段位表。 | MVP |

### 4.23 StudySessions — `/api/study-sessions`（学习会话采集，student）

学习时长的**采集端**（2026-09-21 埋点 Phase 1A）。全部端点 student JWT（`@Roles('student')`）；`studentId` 一律取自 JWT，端点**不接受任何「查哪个学生」的入参**。`session_uid` 由前端生成、是**幂等键**。`POST` 按 Nest 默认返回 **201**（本仓无 `@HttpCode` 覆盖，见 CLAUDE.md 同步规则 §5）。

| 方法 | 路径 | 入参 | 校验与逻辑 | 返回 |
|---|---|---|---|---|
| POST | `/api/study-sessions` | `{sessionUid, module, scene, subjectId?, refType?, refId?, screenClass?, inputType?, appShell?}` | `sessionUid` 必填且必须是 **UUID 形状**（`8-4-4-4-12` 十六进制）→ 否则 1001。`module` / `scene` 必须在**封闭字典**内（后端 `STUDY_MODULES` / `STUDY_SCENES` 是唯一真源，前端 `sceneMap.ts` 只能取这里的值）→ 否则 1001。`subjectId` 若给，需是**在售学科**（本期**有意不校验**「学生是否有权学该学科」）→ 否则 1001。设备三项 `screenClass` / `inputType` / `appShell` **不做枚举校验**：命中白名单取原值，否则**落 NULL 且不报错**（设备信息是尽力而为）。`platformClass` / `browser` 由服务端从请求头 `User-Agent` 解析后落库，**不接受客户端上报**（伪造 UA 是弱信号，但至少比自报强）。**幂等**：同 `sessionUid` 重复 POST **返回既有会话**（不新建、不报错）；但该 uid 已被**别的学生**占用 → 1001「会话标识冲突」（静默返回别人的 `startedAt` 会让前端以为自己的会话在跑，后续心跳全会落空） | `{sessionUid, startedAt}` **201** |
| PATCH | `/api/study-sessions/{uid}/heartbeat` | `{state:'visible'\|'hidden'}` | `state` 必填枚举 → 否则 1001。会话不存在 / 非本人 / 非 `active` → **静默 200 返回 `{activeSeconds: null}`**（不报错：心跳是尽力而为，报错只会污染前端日志）。服务端按 `last_heartbeat_at → NOW(3)` 差值累加 `active_seconds`，**只在上一状态为 visible 时计**（hidden 暂停计时），**单次封顶 45s**（理由见 §5.25） | `{activeSeconds: number\|null}` |
| PATCH | `/api/study-sessions/{uid}/end` | `{reason}` | `reason` 必填枚举：`route_change` / `pagehide` / `idle_timeout` / `closed` / `hidden_timeout` → 否则 1001。先补计最后一段（**同心跳的封顶规则**，但不改 `client_state`），再落 `status='ended'` / `end_reason` / `ended_at=NOW(3)`。会话不存在 / 已结束 → **幂等返回现有值**（不报错、不重复计） | `{activeSeconds, endedAt}` |
| POST | `/api/track/events`（**2026-10-09 埋点 Phase 2**） | `{events:[{event, module?, scene?, subjectId?, refType?, refId?, sessionUid?, props?, clientTsMs?}]}`，**批量 1-50**（`events` 缺失/空数组/>50 → 1001） | 显式行为事件采集（`behavior_events`，student JWT）。整体形状走 `parseInput`（Zod）→ 非法 **400/1001**；**逐条**校验在 `EventsService.recordMany`：① `event` 未登记进 `EVENT_TIER` 字典 → 该条计入 `rejected`；② **client 白名单拒伪**（只认 `study_session_started/ended`、`page_view`、`card_flipped`、`answer_revealed`、`ai_message_sent`、`study_session_idle` 7 项；服务端权威事件如 `answer_submitted` 伪造**不整体 400**，计入 `rejected`）；③ `module`/`scene` 不在白名单 → 落 NULL **不报错**；④ `props` 序列化 >2KB → 拒该条；⑤ `subjectId` 若给，需是**在售学科**（与 start 同口径，**有意不校验**「学生是否有权学该学科」）→ 否则 **400/1001**（这是唯一整体失败的逐条校验）。`actorRole`/`studentId`/`source` 服务端定（student/JWT/client），不接受上报。`tier` 由服务端字典写时决定，**调用方不可覆盖** | `{accepted, rejected}` **201**（`rejected` 只计数、不整体失败） |

> **乐观锁**：心跳 / 结束两条 UPDATE 都带 `status = 'active'` 条件——会话一旦 `ended`，迟到的请求只影响 0 行，不会把已结算的秒数再动一遍。
>
> **埋点写入的例外**：这三个采集端点与 `POST /api/track/events`（§5.31）是**唯一**允许 DB 失败直接 500 的埋点路径（前端传输层会吞掉，见 §5.25 / §5.31）；而**嵌在别的业务流里**的埋点写入（如家长端 GET 里的 `closeStale`）必须 catch、失败只 warn、绝不 500。静默隐藏故障会让生产问题只能从日志排障。

---

### 4.24 ParentInsights — 专项学情 / 真掌握度 / 目标达成（埋点 Phase 1B）

家长端「看见孩子的专项练习与真实掌握程度」这一批的 4 个端点（都挂在 `/api/parent`，parent 角色，`JwtAuthGuard + RolesGuard`）。端点定义见 §4.13 的 4 行，本节写**跨端点的口径与边界**。

| 方法 | 路径 | 入参 | 校验与逻辑 | 返回 |
|---|---|---|---|---|
| GET | `/api/parent/students/{studentId}/specials` | `from?` `to?` | `from`/`to` 交给 `resolveRange` **宽容回落**（形状非法 / `2026-02-30` 这类不存在的日期 → 近 7 天；`from > to` 自动交换）；**绝不 400**。「窗口」由应用层算好传参，**不用 `CURDATE()`**（DB 会话时区与 Node 可能不一致，会算错一天）。四个模块**后端保证都在**，不因缺数据而少键 | `{dictation, interpretation, meaning, vocabulary}` |
| GET | `/api/parent/students/{studentId}/mastery` | `limit?` | `parsePositiveInt(limit, 'limit', 10, 50)`：非法 / 越界 **400/1001**，**不静默钳制**（本仓全局纪律：静默改档会让家长以为「就这些」）。`limit` 由 controller 校验，service/repo 不再夹 | `{items, coveredQuestions, totalQuestions, uncovered}` |
| GET | `/api/parent/students/{studentId}/goals/attainment` | — | 先 `ensureDefaults`（`INSERT IGNORE`，**只补缺失**，绝不覆盖家长已改的值），再读 `is_active=1` 的行；`metric` 或 `subject_id` 为 NULL 的历史停用行、以及不在「在学学科」里的行**都不入响应**。五个达成值并行实时算（不缓存——低频只读页不值得引入失效问题） | `{items:[{metric,subjectId,subjectName,period,title,target,achieved,rate}]}` |
| PUT | `/api/parent/students/{studentId}/goals/{metric}` | `{target, subjectId}` | 顺序：归属校验 → `metric` 白名单 → body 校验 → **指标×学科匹配** → **在学学科** → upsert。`subjectId` 必填；`period`/`title` 服务端按 `metric` 派生 | 该 `(学科, 指标)` 的最新达成情况 |

**四条口径（勿「统一」掉）**

1. **`units` = 一个作答单位，不是一道题**：默写一篇一行、解释/含义**一句一行**、背单词一题一行。所以四个模块的 `units` 相加**没有业务含义**，单位词也各不相同（篇/句/句/题），UI 必须分行显示各自的单位。
2. **`rate` 分母为 0 时恒为 `null`，不是 0**：三处都用 `rate.util.ts` 的 `toRate`（唯一实现）。`specials` 的分母是「本期有明确对错的作答数」，`goals` 的分母是 `target`。**`goals.rate` 允许 > 100**（超额完成），前端不截断。
3. **掌握度与「薄弱知识点」是两套口径，并存不替换**（spec §10 硬约束）：`/mastery` 读 `student_knowledge_mastery`（**真掌握度**）；§5.8 的 `weakPoints` 是**错题数代理**（未清零错题按知识点聚合）。报告页**两张卡并存、标题不同、不得合并**。`/mastery` **必须**同时回 `coveredQuestions`/`totalQuestions`/`uncovered` —— 题库只覆盖**一部分**题（**别在此写死百分比**，会随数据漂移；最新实测见 `docs/ai-core-changelog.md`）。
4. **`weekly_passages` 是「去重篇目数」**：`COUNT(DISTINCT ref_id)` 跨三个语文专项（`chinese_dictation`/`chinese_interpretation`/`chinese_meaning`）。**不能用行数**——解释/含义是一句一行，数行数会把「8 句」当成「8 篇」汇报给家长（2026-09-22 用户裁决）。

**隐私分层（三道锁之一）**

本批 3 个读端点**不含任何 `tier='ops'` 派生字段**：看答案/提示依赖、连续失败、放弃点、「我不会」自评这类行为信号只进运营端，**永不进家长端**。「建议」类文案若要有，必须由后端生成**中性结论**、**不暴露任何次数**。

**归属校验**：四个 handler 的**第一条语句**都是 `await this.parentService.requireOwnedStudent(user.sub, studentId)`——不是自己孩子 → 403/1005，孩子不存在 → 404/1002。校验失败时**不取数、不写库**（403 不泄漏子账号是否存在）。

**旧 `goals` CRUD（§4.13 的四条删除线行）**：`GET/POST /goals`、`PATCH/DELETE /goals/{goalId}` **从未实现**（文档先于代码），且无 `metric` 维度，2026-09-22 起标废弃。本节的 `PUT /goals/{metric}` 与它们**没有路径冲突**（那边没有路由）；即便将来补实现，两边的 HTTP 方法也不同（PUT vs PATCH/DELETE）。

**数据流**见 §5.27；设计见 `docs/superpowers/specs/2026-09-19-analytics-instrumentation-design.md` §4.4/§4.7/§4.8/§8.2/§10。

---

### 4.25 StudyLockdown — PC App 学习管控（2026-09-23）

PC App（Electron 壳）的「单次学习锁定」：**一次学生登录 → 退出**记一条 `learning_sessions`，家长可设「上课时长」（如 60 分钟），该窗口内学生**不能登出**，只有家长能提前解除，**到期自动解除**。设计见 `docs/superpowers/specs/2026-09-23-pc-app-study-lockdown-design.md`。5 个端点：学生端 3（`apps/server/src/modules/device-control/` 的 `DeviceControlController` + `DeviceCommandsController`）、家长端 2（`DeviceControlParentController`，与 §4.13 共用 `api/parent` 前缀、路径不撞车）。

> **为什么不复用埋点表**：`study_sessions`（§4.23）是**学习页粒度**（进一个场景一行），而锁定是**登录粒度**；且埋点采集的失败必须被吞掉（§5.25），而管控状态丢了会让门禁失灵。故另起 `learning_sessions`，**不参与**学习时长口径。

| 方法 | 路径 | 入参 | 校验与逻辑 | 返回 |
|---|---|---|---|---|
| POST | `/api/student/learning-sessions` | —（`studentId` 取自 JWT） | **取或建**本次学习会话，幂等。**先查进行中会话**：命中就刷新 `last_seen_at` 并**原样返回**——绝不在客户端重启时重算到期时间（那等于「重启即重置时钟」，学生重启即可无限续时）。未命中才读 `controls.session_lock_minutes` 快照进 `lock_minutes` / `lock_expires_at`。「一个学生同时只有一个进行中会话」由 **DB 层**唯一键 `uniq_lsessions_active`（条件式 VIRTUAL 生成列 `active_student_id`）保证，不靠 check-then-insert；撞键时回读既有行返回。⚠️ **Nest 默认 201 会误导「每次都在创建」，故本端点显式覆盖为 `200`（全仓唯一一处 `@HttpCode`）** | `{id, startedAt, lockMinutes\|null, lockExpiresAt\|null, unlockedAt\|null}` **200** |
| PATCH | `/api/student/learning-sessions/{id}/end` | — | **正常登出**。`:id` 不属于自己 → **404/1002**（刻意不用 403：403 等于告诉调用方「该 id 存在、只是不是你的」= 存在性泄露）。已结束的会话再调 → **幂等**，回原 `endedAt`、**不重写**（`ended_at` 是家长端「退出时间」的数据源）。进行中 → 落 `ended_at=NOW(3)` 后**回读**取真值（不用 `NOW()` 猜） | `{id, endedAt}` |
| GET | `/api/student/device-commands` | — | **轮询兼心跳**（客户端每 10 秒一次）。**同一个事务**做 5 件事：① 超 `COMMAND_TTL_MINUTES = 10` 分钟的 `pending` 命令置 `expired`；② 刷新进行中会话的 `last_seen_at`（**判「在线」的唯一依据**）；③ 取 `pending` 命令；④ 认领为 `consumed`（`WHERE status='pending'` 保证幂等）；⑤ 遇 `unlock` 落 `unlocked_at` / `unlocked_by_parent_id`。**④⑤ 必须同生共死**，否则家长端会显示「已下发但没生效」而学生端已解锁。**空结果是正常态，绝不 404** | `{commands:[{id, command}], lock:{sessionId, lockExpiresAt\|null, unlockedAt\|null}\|null}` |
| POST | `/api/parent/students/{studentId}/device-commands` | `{command:'unlock'}` | 见 §4.13 该行（**无进行中会话 409/1001** 是主防线） | 见 §4.13 |
| GET | `/api/parent/students/{studentId}/learning-sessions` | `days?` `limit?` | 见 §4.13 该行（`online` 由后端算好下发） | 见 §4.13 |

**三条口径（勿「统一」掉）**

1. **锁定时长是「单次登录起算的墙钟窗口」，不是每日累计**：范围 `1..480` 分钟（上限 8 小时，**默认 30**）；`NULL` = 家长显式解除设置（未设锁）。**到点自动解除**；家长也可随时用 `unlock` 提前解除。旧列名 `daily_time_limit_minutes` 与「每日上限」语义已于同批改动废除（§4.13 的 `today-usage` 同步收缩）。
2. **`online` 的 45 秒阈值只在这一处**（`learning-session-log.service.ts` 的 `LEARNING_SESSION_ONLINE_WINDOW_SECONDS`，与计划 2 的客户端 `LEARNING_SESSION_POLL_MS = 10_000` **成对、改一处必须同步另一处**，沿用 `CLIENT_IDLE_DETECTION_SECONDS` ↔ `IDLE_TIMEOUT_MS` 的镜像纪律）。后端算好下发，**前端不重算**。
3. **两条「做不到」是有意的非目标，别当缺陷修**：客户端逃逸只能尽力拦 —— macOS 由 kiosk 真禁 `Cmd+Tab`（打断后 1–2 秒恢复），Windows 由应用内全局键盘钩子吞 `Alt+Tab` / `Win` / `Alt+F4` / `Ctrl+Shift+Esc`；`Ctrl+Alt+Del`、强杀进程仍拦不住（全屏 ≠ 不能切走）；**拔网线不解锁**（否则等于白送逃逸通道）。

**迁移与数据面**：迁移 `tools/db/migrations/2026-09-23_learning_sessions_and_session_lock.sql`（改名列 + 两张新表，幂等）。`learning_sessions.active_student_id` 是**条件式 VIRTUAL 生成列** —— **必须 VIRTUAL 不能 STORED**（STORED 要重建整表，会被外键以 ERROR 1215 挡住）；同理 **`listByStudent` 的 `LIMIT ?` 必须走 `pool.query`**（MySQL 拒绝预处理语句的 `LIMIT ?`，见 `limit-placeholder.guard.test.ts`）。

### 4.26 Dev — `/api/dev/handwriting`（手写汉字识别率调研，dev-only，2026-10-08）

手写识别率调研 demo 的后端（spec `docs/superpowers/specs/2026-10-08-handwriting-recognition-demo-design.md`；页面 `/dev/handwriting-demo`，不进导航）。**dev-only 调研工具：不落库（不写 request-log，llm 账本 meta 显式 `studentId:null` 不归属学生）、无埋点、限 admin 角色**（类级 `@Roles('admin')`，家长/学生 token 403/1005——2026-10-08 用户裁决收窄）。**订阅豁免不适用**：admin 天然越过 SubscriptionGuard（非学生角色放行），豁免清单无需条目。**openapi.yaml 不收录**（按「openapi 只收 MVP 端点」的仓规，此为 dev-only 调研端点）。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/dev/handwriting/models` | 可用模型清单：`ModelConfigRegistry` 快照映射，只出 `{models:[{key, provider, modelId}]}`（**不带 apiKey**）。registry 未初始化 503/5300 | dev-only |
| POST | `/api/dev/handwriting/recognize` | 手写图片纯转写（非流式）。请求体 `{image, modelKey}`，键缺失/请求体缺失 400/4003；校验顺序：`image` 须 `data:image/png\|jpeg;base64,` 前缀（400/4001）→ 解码后 ≤4MB（400/4002）→ `modelKey` 在 registry（不在 404/4404）；上游模型失败 502/5502。**成功返回 201**（`@Post` 默认，未显式 `@HttpCode`，如实记录）。响应 `{text, modelKey, elapsedMs}` | dev-only |

### 4.27 AI — `/api/ai/handwriting/transcribe`（手写识别转写，2026-10-08）

语文专项手写输入的后端（spec `docs/superpowers/specs/2026-10-08-chinese-special-handwriting-input-design.md`）：学生端手写板图片 → 简体中文纯文本，前端把文本塞回作答框走既有专项判题。**学生角色**（AIController 类级 `@Roles('student')` 继承）。非流式、不留档（不写 request-log / 对话；只有 LLM 账本，meta 走 HTTP 路径 AsyncLocalStorage 自动归属学生——与 dev 调研端点 `studentId:null` 相反）。模型由 scene `handwriting` + subject `chinese` 路由：本地 llama.cpp（mtmd 多模态）优先、qwen3.8-max 兜底（`model-routes.yaml` + `llm_routes` 表，切云端只改表/admin 端，零发版）；调用带 `thinking:false`。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| POST | `/api/ai/handwriting/transcribe` | 请求体 `{image: dataURL}`（`data:image/png\|jpeg;base64,` 前缀，解码后 ≤4MB；缺失/前缀不符 400/4001、超限 400/4002）；body 超 8MB（框架层 body-parser 上限）→ 413，正常不会触达（解码 4MB 上限对应 base64 ~5.5MB）；上游模型失败 502/5502。**成功返回 201**（`@Post` 默认）。响应 `{text, modelKey, elapsedMs}`（text 已 trim） | MVP |

---

### 4.28 AdminAnalytics — `/api/admin/analytics`（运营分析聚合，admin，2026-10-09 埋点 Phase 2）

运营面只读聚合 12 端点（`admin-analytics.controller.ts` + `ops-analytics.service.ts` + `ops-analytics.repo.ts`），全部 GET、全部 `@Roles('admin')`（家长/学生 token 403/1005）。实现即契约，本节从 service/repo 组装代码逐字段抄。数据流见 §5.32；设计见 delta spec `2026-10-09-analytics-phase2-ops-design.md` §7 与 `2026-10-10-llm-module-attribution-design.md`。

**通用纪律（12 端点共享）**：

- 时间窗 `from,to`（YYYY-MM-DD），缺省**近 7 天**（`from` = 今天-6）。窗口边界全部由**应用层** `parseWindow` 算好传参，SQL 内**禁 `CURDATE()`/`NOW()`**（DB 时区差一天会算错窗口）。非法 → **400/1001**；`2026-02-30` 这类**格式合法但日期无效**的输入会被 Node 滚动到下月，`parseWindow` 做**往返校验**（解析结果格式化回去与输入全等才放行）→ 1001；`from > to` → 1001。
- 「正确率 / 比率」类指标**分母为 0 → `null`，不许写 0**（「缺口」与「真实读数 0」必须可区分）。
- 分页端点（events / llm-calls / requests）**20 条/页**，`page` 从 1 起、缺省 1，非正整数 → 1001。
- 白名单参数（funnel.module / cohort-compare.metric,outcome / llm-tokens.groupBy / llm-calls.success）越界 → **400/1001**。
- 响应由全局 `ResponseInterceptor` 统一包 `{code, message, data}`，下文「返回」只写 `data` 形状。

| # | 端点（query 参数见下） | 返回（data） |
|---|---|---|
| 1 | `GET /overview` | `{dau, wau, totalSeconds, totalAnswers, accuracy, moduleTop:[{module, students, seconds}]}` |
| 2 | `GET /modules` | `{items:[{module, students, seconds, sessions, answered, correct, accuracy, llmCalls, llmInputTokens, llmOutputTokens}]}` |
| 3 | `GET /funnel` | `{module, steps:[{event, students}], conversions:[number\|null]}` |
| 4 | `GET /events` | `{items:[behavior_events 全列], page, pageSize:20, total}` |
| 5 | `GET /retention` | `{cohortStart, cohortSize, days:[{offset, retained, rate}]}` |
| 6 | `GET /devices` | `{distributions:{platformClass, screenClass, inputType, appShell, browser}, multiDevice:[{count, students}], switches:{count, students}}` |
| 7 | `GET /cohort-compare` | `{metric, outcome, groups:[{key, students, value}], disclaimer:'correlation-not-causation'}` |
| 8 | `GET /quality` | `{apiFailureRate, errorCodeDistribution:[{code, count}], llmTimeoutRate, llmFallbackRate, llmAttributionCoverage, questionsWithoutStandardAnswer, kpCoverage:{covered, total, rate}, globalWordErrorRate:{wrong, total, rate}, passageSkipRate}` |
| 9 | `GET /llm-tokens` | `{groupBy, items:[{key, calls, inputTokens, outputTokens, unavailableCalls}], attributed, unattributed, unavailableCalls}` |
| 10 | `GET /llm-calls` | `{items:[llm_call_logs 全列（SELECT * 蛇形原列，含 module）], page, pageSize:20, total}` |
| 11 | `GET /requests` | `{items:[api_request_logs 全列（SELECT * 蛇形原列）], page, pageSize:20, total}` |
| 12 | `GET /api-usage` | `{items:[{module:string\|null, calls, failedCalls, failureRate:number\|null, avgLatencyMs:number\|null}]}`，按 `calls` DESC |

**逐端点 query 参数表**（「校验与错误码」列的 1001 均指 `code=1001` 的 400）：

| # | 参数 | 类型 | 必填 | 缺省 | 校验与错误码 |
|---|---|---|---|---|---|
| 1-2 | `from` `to` | string | 否 | 近 7 天 | 通用窗口纪律（见上），非法 1001 |
| 3 | `module` | string | **是** | — | 必须在漏斗白名单 8 项内：`mainline` / `exam` / `training_targeted` / `training_error_practice` / `chinese_dictation` / `chinese_interpretation` / `chinese_meaning` / `en_vocabulary`（**不含** `aux_qna`/`admin`/`parent`——无漏斗语义）→ 越界 1001；`from` `to` 同上 |
| 4 | `event` `module` | string | 否 | 不过滤 | trim 后空串视为不过滤；不做字典校验（运营排查要看原始值）；`from` `to` `page` 同上，`page` 非正整数 1001 |
| 5 | `cohortStart` | string | **是** | — | YYYY-MM-DD，走往返校验，缺失/非法 1001；cohort = 首活跃日（`MIN(DATE(started_at))`）落在当天的学生 |
| 5 | `days` | string | 否 | `1,7,30` | 逗号分隔正整数、各 1-365，去重升序 → 越界 1001 |
| 6 | `from` `to` | string | 否 | 近 7 天 | 通用窗口纪律 |
| 7 | `metric` | string | **是** | — | 白名单 `totalSeconds` / `answerCount` / `accuracy` / `daysActive` → 越界 1001 |
| 7 | `outcome` | string | **是** | — | 白名单 `platform_class` / `screen_class` / `app_shell` / `module`（**browser / input_type 不在列**）→ 越界 1001 |
| 7 | `from` `to` | string | 否 | 近 7 天 | 通用窗口纪律 |
| 8 | `from` `to` | string | 否 | 近 7 天 | 通用窗口纪律；内容三指标**不随窗口变化**（存量库口径） |
| 9 | `groupBy` | string | **是** | — | 白名单 `scene` / `model` / `day` / `student` / `module`（2026-10-10 加）→ 越界 1001；`from` `to` 同上 |
| 10 | `scene` `model` | string | 否 | 不过滤 | trim 后空串视为不过滤；`model` 匹配 `model_key`（路由条目 key，**不是 model_id**） |
| 10 | `success` | string | 否 | 不过滤 | **只认 `true` / `false`**，其余 1001 |
| 10 | `page` | string | 否 | 1 | 非正整数 1001 |
| 11 | `path` | string | 否 | 不过滤 | `route LIKE '%path%'`（归一化模板检索；`raw_path` 才带真实 id） |
| 11 | `status` `minLatency` | string | 否 | 不过滤 | 非负整数，否则 1001 |
| 11 | `page` | string | 否 | 1 | 非正整数 1001 |
| 12 | `from` `to` | string | 否 | 近 7 天 | 通用窗口纪律；无白名单/分页参数（本端点无此概念） |

**逐端点口径（评审裁定必须写明的部分）**：

1. **overview**：`dau` = **今日**（与查询窗口无关）有会话的学生数，**不限 status**；`wau` = **窗口内去重人数**（`COUNT(DISTINCT student_id)`，status IN ended/abandoned）——**勿写死「周活」**，窗口随查询可调，UI 文案用「窗口活跃」；`accuracy` = 窗口内 `answer_submitted` 的 correct/answered（answered=0 → null），correct 取 `props->>'$.verdict'='correct'`；答题**只取 behavior_events**（Phase 2 上线后才有数），`special_practice_logs` **不并入**；`moduleTop` 按时长倒序前 5。
2. **modules**：会话侧（study_sessions，status IN ended/abandoned）与答题侧（behavior_events）按 module **并集合并**、按时长倒序；behavior_events 里 `module IS NULL` 的行无法归入任何模块，**不进本列表**（总量口径在 overview 不受影响）。**LLM 三列（2026-10-10 加）**：`llmCalls` / `llmInputTokens` / `llmOutputTokens` = 该学习模块行并进的 LLM 调用统计，来源是窗口内 `llm_call_logs` 按 `module`（**API 第一段**值域，见口径 9/12）GROUP BY 后在 service 层按映射表**累加**——映射仅报表层、**不落数据**：`practice→mainline`（主线课堂）、`ai→aux_qna`（辅线答疑）、`training→training_targeted`（专项训练）、`exams→exam`（考试）；**其余段（parent/admin/chinese-passages/points/…）与 NULL 不并入任何行**（列表基线仍是会话/答题侧模块行，不因映射新增行）。三列无调用 = **0（真实 0）**；token 求和口径与 llm-tokens 同款（`usage_source <> 'unavailable'` 才计入，量不到不影响 calls 计数）。
3. **funnel**：每步 `COUNT(DISTINCT student_id)`（窗口内去重到人）；`conversions[0]` 恒 null，上一步人数 0 → null；**mainline 漏斗第三步 = `points_awarded` 且 `module IS NULL` 且 `props->>'$.taskCode'='mainline_lesson'`**（★裁决：points 打点不带 module，靠完课 taskCode 圈定，其余步骤一律 `module = ?`）。第一步 `study_session_started` 由 client 上报，不过滤 source。
4. **events**：**返回全部 tier（裁决 3）**——母 spec §8.3「仅 ops tier」的字面被修订，隐私三道锁锁在**家长端查询**（§4.24），admin 排查要看全量。`items` 为 `behavior_events` 全列（`id, actor_role, student_id, event, tier, module, scene, subject_id, ref_type, ref_id, session_uid, request_id, source, props, client_ts_ms, created_at`；`props` 是 JSON 对象、无则 null）。
5. **retention**：`D{n}` = cohort 学生在 cohortStart+n 当日有会话的人头占比；`cohortSize=0` → 各 `rate` null（retained 为 0）。
6. **devices**：五维分布 `key` 的**真实取值**由 `user-agent.util.ts` 等决定——`platformClass`: `ipad` / `iphone` / `android_tablet` / `android_phone` / `mac` / `windows` / `linux` / `other`（iPadOS 13+ Safari UA 写 Macintosh，服务端按 `input_type=touch` 校正为 ipad）；`screenClass` / `inputType` / `appShell` / `browser` 为前端上报白名单值或 NULL。**不过滤 status**（含进行中会话已累计的 active_seconds）——与 overview/modules 的 `status IN ('ended','abandoned')` **口径并存**，两者并列展示时需重新裁决（T10 遗留）。全部 `COUNT(DISTINCT student_id)` 按人头不按会话；`accuracy` **只 platformClass 有值**（口径 = 窗口内用过该平台类的学生的窗口内全部 answer_submitted，重叠分组非互斥），其余四维恒 null（页面隐藏该列）；`multiDevice` 只统计 DISTINCT platform_class > 1 的学生按档位计人头；`switches` = 相邻两次会话 platform_class 不同（秒级同刻并发不计）。
7. **cohort-compare**：每 metric 的 `value` 口径——`totalSeconds` = 组内 SUM(active_seconds) ÷ 组内学生数；`daysActive` = 组内「学生×日期」去重天数 ÷ 组内学生数；`answerCount` = 组内 answer_submitted 计数 ÷ 组内（有答题的）学生数；`accuracy` = correct/answered（answered=0 → null）。时长侧走 study_sessions（module 取 study_sessions.module）、答题侧走 behavior_events（module 取 behavior_events.module），设备列按学生近似关联；**不过滤 status**（同 devices 口径差异）。`groups[].students` = 该 metric 自身侧的去重学生数；排序 students 倒序、key 升序；响应**必带** `disclaimer:'correlation-not-causation'`。
8. **quality**：`apiFailureRate` 谓词 = **`status_code >= 500 OR biz_code IS NOT NULL`**——写入方语义是「拦截器成功路径不写 biz_code（恒 NULL）」，只有异常路径才写数值 biz_code，全表没有 biz_code=0 的行；所以 **4xx 且 biz_code NULL 计成功**，也不能用 `COALESCE(biz_code,5000)<>0`（会把成功行全判失败，T11 修复的回归钉子盯着）。错误码分布只统计失败行，纯 5xx（biz_code NULL）按 **5000** 归组（http-exception.filter 未知错误默认码）。`llmTimeoutRate` 口径 = `error_type='TimeoutError'`（**网络错误被 client 归一进它**，非纯超时）；`llmFallbackRate` = is_fallback 占比；`llmAttributionCoverage` = `student_id` 非空占比。内容三指标无窗口：`questionsWithoutStandardAnswer` = `TRIM(answer)=''` 计数；`kpCoverage` = 有 question_knowledge_points 关联的题 / 总题；**`globalWordErrorRate` = english_words 累计错次 SUM(error_count) ÷ 词数**（**可 > 1**，分母是词数不是作答次数）；**`passageSkipRate` 恒 null**（实现期确认无可靠数据源，不计为 0）。全部比率分母 0 → null。
9. **llm-tokens**：按 `model_key` 聚合（不按 model_id，母 spec 陷阱 #5）；`inputTokens`/`outputTokens` 只对 `usage_source <> 'unavailable'` 的行求和，量不到的**单列 `unavailableCalls`、绝不混进 0 求和**（顶层 `unavailableCalls` 与 `items[].unavailableCalls` 并存）；`day` 分组用 `DATE_FORMAT` 直接回字符串（按 DB 墙上时钟，同机部署成立）；`key` 为 NULL 的组映射 `unknown`（scene）/`unattributed`（student）；**`module` 例外（2026-10-10 加分组维度）**：NULL module = **无 HTTP 触发链的调用**（如启动期任务；HTTP 触发的 fire-and-forget——解释缓存/标题生成——ALS 随 Promise 链延续、带触发请求的 module，**不是** NULL），key **原样输出 null 不转字符串**（避免 `"(background)"` magic value 污染数据，前端负责显示「后台任务」）；**历史行不回填**（列自上线起才有值，之前的行恒 NULL，报表单列不当 0）；token 列 NULL = 量不到（仓规）。
10. **llm-calls**：`items` 为 `llm_call_logs` 全列（`id, requestId, studentId, dialogueId, scene, subject, capability, modelKey, modelId, provider, attempt, requestKind, isFallback, success, errorType, httpStatus, inputTokens, outputTokens, usageSource, latencyMs, createdAt`）；`success` 过滤值 1/0 对应 true/false。
11. **requests**：`items` 为 `api_request_logs` 全列（`id, requestId, actorRole, studentId, method, route, rawPath, module, statusCode, bizCode, errorCode, latencyMs, isSse, createdAt`）。
12. **api-usage（2026-10-10 新增）**：窗口内 `api_request_logs` 按 `module`（API 第一段，与 llm_call_logs.module 同源同值域）GROUP BY，NULL module 自成一组原样返回（前端显示「后台任务」）。**失败谓词与 quality 完全同款**：`status_code >= 500 OR biz_code IS NOT NULL`（写入方语义：成功路径 biz_code 恒 NULL，全表没有 biz_code=0 的行——4xx 且 biz_code NULL 计成功，repo 测试从 quality 的 SUM(...) 抽谓词做逐字符同款断言防漂移）。`failureRate` = failedCalls/calls，**分母 0 → null**（口径纪律）；failed=0 → 0 是真实 0。`avgLatencyMs` = AVG(latency_ms) 取整，组内 latency 全缺失 → null；**不含** minLatency/status 过滤（那是 /requests 的排查职责）。排序 calls DESC（repo 已序、service 兜底稳定排序一次）。无分页。

**页面挂载**：admin 8 页（`/admin/analytics` + funnel/retention/modules/quality/llm-tokens/devices/events 七个子页，`AdminNav` 加项）。

---

### 4.29 PracticeHistory — `/api/student/practice-history`（学生端练习记录，2026-11-01，一期；2026-11-06 加单题重做/同类型练习；2026-12-14 重做落单题记录）

学生端回放「我做过的卷子」（一期只读；2026-11-06 起每题可「重做」「同类型练习」；2026-12-16 起做题判题也写入专项会话，`module='freeform'`）。把**考试**（`exam_sessions` + `exam_answers`）、**普通专项**（`special_practice_sessions` + `special_answer_records`，含做题 `module='freeform'`：判题时惰性建会话，`session_uid='freeform:{dialogueId}:{questionId}'`、一题一条、同会话再答 upsert 覆盖、标题 `做题 · 题干前20字`）与**分段练习批次**（`paper_practice_batch_records`，详情按父会话 + 批次 questionIds 回查作答）合成一个视角返回；**不改动 `exam_answers` 与考试模块**。spec：`docs/superpowers/specs/2026-11-01-special-practice-answer-history-design.md`（一期）、`docs/superpowers/specs/2026-11-06-practice-history-quick-practice-design.md`（重做/同类型）、`docs/superpowers/specs/2026-12-02-paper-segmented-practice-design.md`（分段批次记录）。

**四条端点（均 `@Roles('student')`，归属一律取 JWT 的 `studentId`，不接受 body 里的 studentId）**：

| # | 端点 | 返回（data） |
|---|---|---|
| 1 | `GET /api/student/practice-history?page=&pageSize=&subjectId=` | `{items:[{source, sessionId, subjectId, title, examScope?(仅 source='exam'：'full'\|'selected'), module, startedAt, completedAt, totalCount, correctCount, objectiveCount?, objectiveCorrectCount?, selfAssessCount?, selfAssessedCount?, selfAssessCorrectCount?, unscoredCount, questionIds}], total, page, pageSize}`；`questionIds` 是该记录包含的题目 id（列表行直接点分享图标「推荐这套题」用；无题目 id 的语文专项为空数组）；考试项从最近一次自评拆分客观题得分与主观自评计数，列表不得用笼统的“对 X/Y”把二者混为一谈；**选题测试（2026-12-20）**：`source='exam'` 且 `examScope='selected'` 时标题为 `选题测试：<卷名> · <题号摘要>`（见口径 1），前端来源标签显示「选题测试」而非「考试」 |
| 2 | `GET /api/student/practice-history/:source/:sessionId` | `{session:{同列表项}, questions:[{questionId, questionOrder, answerText, isCorrect, score, method, selfAssessment, analysis, judgedAt, questionContent, materialText, materialUrl, materialPosition, questionAnswer, questionAnalysis, questionApproach, questionSource, questionNo, refType, refId, sentenceIndex, passageTitle, passageSentence, canRedo, canSimilar}]}`；考试主观题按设计保留 `isCorrect=null`，`selfAssessment` 从 `question_self_assessments` 恢复该生最近一次 `correct\|incorrect`，前端据此显示“自评做对了/自评做错了”，未完成自评统一显示“未判定”；`questionApproach` 取 `questions.approach`，练习记录把思路与解析任一存在的内容按“思路 → 解析”展示；**未作答占位行（`answerText=null` 且 `method=null`）不返回 `questionAnswer`/`questionAnalysis`/`questionApproach`（恒 null）**，避免整条题单未做题提前泄题（2026-12-15）；**已结束的未作答（`method='unanswered'`/`'not_answered'`，如超时自动交组/跳题）与已作答一样返回答案/思路/解析（2026-12-29）**；两者都为空时不渲染解析区域，也不显示“解析生成中…”或其他占位（2026-12-13）；`questionNo` 是专项题在原试卷中的题号（`paper_questions.question_no`；无卷关联时退回 `questions.group_order`；考试恒 null，`questionOrder` 已是卷内题号）；`materialText` 只放题中素材（文章题为 null）、`materialUrl` 为文章 Markdown 相对地址（无文章为 null） |
| 3 | `POST /api/student/practice-history/:source/:sessionId/questions/:questionId/redo`（**201**） | `{questions:[{questionId,text,type,options,materialText,materialUrl,source,questionNo}], title}`；答题时建单题专项会话并写记录、不发分 |
| 4 | `POST /api/student/practice-history/:source/:sessionId/questions/:questionId/similar`（**201**） | body `{count:1\|2\|3\|5}`；返回 `{questions:[...], sessionId, title}`（题元素形状同 3，含 `source`/`questionNo`）；0 题时 `questions:[]`、`sessionId:null` |

> 3/4 的返回题都是 `HistoryRunQuestion` 白名单（`questionId, text, type, options, materialText, materialUrl, source, questionNo`），**绝不含 answer / explanation**；`source` 为题目出处（`questions.source`，可为 null）、`questionNo` 为原试卷题号（可为 null）（2026-12-14）；`materialText` 只放题中素材、`materialUrl` 为文章 Markdown 相对地址（无文章为 null）；端点无 `@HttpCode`，故 POST 默认 **201**。

**口径**：

1. **列表**：考试侧只取 `status='submitted'`；普通专项侧包含进行中，但**排除分段练习父会话**；分段侧读取 `paper_practice_batch_records`。三侧各取 `offset+pageSize` 条 -> 合并按 `startedAt` 倒序 -> 再 `slice(offset, offset+pageSize)`。`source` = `exam` | `special` | `paper_practice`；分段记录的 `sessionId` 是批次记录 id，详情只回放该批 `questionIds`。**选题测试标题（2026-12-20）**：`source='exam'` 时 `examScope` 由 `scope_key` 推导（整卷 `'full'`、选题 `'selected'`）；整卷标题保持卷名原样，选题标题由统一 helper `examPracticeTitle` 生成 `选题测试：<卷名> · <题号摘要>`（题号 ≤6 个全部列出，如 `第 12、26 题`；>6 个列前 3 个并注明总数，如 `第 12、26、30 等 10 题`；整体截断 120 字），列表与详情同一 helper，`countSubmittedByStudent` 不排除选题测试（分页总数包含选题）。
2. **同一套卷子做多次 = 多个 session = 多条记录**（session 粒度，不做「同卷合并」）。
3. **详情**：`source` 只允许 `exam`/`special`/`paper_practice`（否则 404/1002，不泄露端点存在性）；记录不存在或非本人 **一律 404/1002**。分段批次先校验批次归属，再按父会话 `session_id + question_ids` 过滤作答，绝不混入同卷其它批次。考试题面取 `questions.content`；语文三专项 `question_id` 为 NULL，题面改为 `passageTitle`（`chinese_passages.work_title`）+ `passageSentence`（`sentences[sentence_index].text`）。
4. **`answerText` 结构**：数学/物理/化学/英语为原文；语文默写为 `{author,dynasty,body}` JSON；语文解释/含义为 `{terms,translation}` / `{terms,meaning,emotion}` JSON。
5. **`isCorrect` 三态**：`true`/`false`/`null`（null = 在途/未判定；undetermined 落 null，不当 false）。
6. **详情两个动作开关（2026-11-06；2026-11-08 扩语文）**：`canRedo` = 有 `questionId` 且该题在架（语文专项的篇目/句子、英语背单词的词语无题 id → false；英语专项练习走题库，有题 id）；`canSimilar` = `canRedo` 且（学科是数学/物理且该题有知识点，**或**学科是语文且该题**全部**知识点都属于「积累与运用(C01)/古诗文(C02)」——混入现代文阅读(C03)/写作(C04) 或无法归类一律 false）。**不要求原题有标准答案**。前端只按这两个布尔显示按钮，**不自行推断**；「同类型练习」还要求 `[1,2,3,5] ∩ 家长可用档位` 非空。
7. **单题重做（#3）**：只回放原题给同一学生再练一遍，**不发分**；**2026-12-14 起建一条单题专项会话并写作答记录**（`title` 用响应标题、`questionCount=1`，可在练习记录回放并继续自评），但交接体 `sessionId` 仍为 `null`、不调积分完成、不发档位分。判题走 `POST /api/training/judge`（`source='targeted'`）并带 `suppressErrorFixPoints:true`：答对**照常清零错题本**并记清零事件，只是**不发错题订正分**（见 §4.18）。归属不通过 404/1002；题已下架 400。
8. **同类型练习（#4）**：先按「同学科 + 同知识点 + 同题型 + 同难度」抽题，不足再用难度阶梯 ±1 补齐；数学/物理仍不足由 AI 补（20s 硬上限、失败即降级只留题库题），**语文不 AI 补、题库有多少出多少**，且候选题必须同样满足「全部知识点在 C01/C02」。`count` 必须同时满足 `∈{1,2,3,5}` **且**在家长给该学生开的档位内（否则 400）；学科开放数学(1)/物理(4)/语文(2)，语文种子题不在 C01/C02 → 400。实际抽到题数 `actual > 0` **且**存在可用档位（`{1,2,3,5} ∩ 家长档位` 中有 ≤ `actual` 的）时建一条 `training_sessions`（`task_code` = `math_targeted`/`physics_targeted`/`cn_targeted`；`tier_key` 取最大可用档、`expected_count=actual`），答题页收尾 `complete` 按**实际题数**发档位分；建会话失败或不存在可用档位时 `sessionId:null`（照常出题）。0 题时 `questions:[]`、同样不建会话。
9. **`plannedQuestionIds` 与未作答占位**：数理化专项答题页每次判题带本轮整轮题单（有序 id，含已答与未答）；**分组推进（按题型/按板块）时只在每组首次判题发送截至当前组末尾的前缀**，后续组的题不再提前写成占位（2026-12-15）。后端在惰性建会话后按数组下标 +1 写 `special_answer_records` 占位行（`answer_text/method/score` 均 NULL）；历史详情据此显示「未作答」的题，且未作答占位行（`answer_text/method` 均 NULL）不回填标准答案/思路/解析（2026-12-15）；已结束的未作答（`method='unanswered'`/`'not_answered'`）照常回填答案/思路/解析（2026-12-29）。**前提是同一次请求还带 `sessionUid`**（会话由它定位/惰性创建）——只传 `plannedQuestionIds` 不传 `sessionUid` 时整段逻辑不执行、静默无写入。键为**原始位次**，中间有题失效被跳过时后一题不压缩，故 `questionOrder` **可能不连续**。
10. **待办（二期）**：家长端逐卷查看 + 薄弱点汇总（数学/语文/物理 KP 维度升级为作答正确率，化学/道法卷子维度，英语除外），**本期不实现**。

---

### 4.30 Freeform — 做题入口（自由做题，2026-11-08）

`/student/solve` 的后端：题图 / 文字 → 候选题 → 作答 → 判题 SSE；答疑 / 追问复用现有会话与 `POST /api/ai/tutor/stream`。`/api/freeform/*` 与 `POST /api/conversations` 为 student JWT（`@Roles('student')`，家长 / 管理员 token 返回 403/1005），归属一律取 JWT 的 `studentId`；`POST /api/files/upload` 只要求登录（`JwtAuthGuard`，任何已认证角色可用），不限定 student。spec：`docs/superpowers/specs/2026-11-08-freeform-question-solve-design.md`。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| POST | `/api/freeform/recognize` | 题图 / 文字 → 候选题。**201**（Nest `@Post` 默认，未显式 `@HttpCode`） | MVP |
| POST | `/api/freeform/judge/stream` | 判题（SSE）。**200**，`Content-Type: text/event-stream`；错误以 `error` 事件下发 | MVP |
| POST | `/api/files/upload?source=freeform` | 扩展现有上传端点：`source` query 白名单 `auxiliary\|freeform`，缺省 `auxiliary`（原题图 / 作答图 / 草稿合成图走 `freeform`）。**201**（Nest 默认） | MVP |
| POST | `/api/conversations` | 扩展：`scene` 增加 `aux_freeform`，新增可选 `title`（≤100 字）。**201**（Nest 默认） | MVP |

**识图配置真源（2026-11-11）**：MinerU 的 `bin` / `token` / 超时 / 并发存在 `mineru_config`（单行表，后台「模型配置 → 识图（MinerU）」维护），**数据库优先、空值回落 `.env` 的 `MINERU_*`**；保存即生效（30s 缓存 + 保存失效），不再依赖进程启动环境。配置态问题（停用 / 无 token）返回 **503 / 5503**，与「解析失败」5501 区分。

**答疑端点扩展（2026-11-09 修订）**：`POST /api/ai/tutor/stream` 新增一个**仅做题页生效**的可选字段 ——
`subjectId`（`1|4|5`，决定学科模块模板；缺省取会话 `subject_id`，再缺省按数学）。
年级 / 教材版本 / 已学内容**不再由前端上报**（原 `learningProfile` 入参已删除）：服务端在 `scene='aux_freeform'` 时
用 `StudentScopeService.resolve(studentId, subjectId)` 从 `students.grade` + `progress`/`textbook_versions`/`units` 现取，
只进 system prompt，**不拼进 user message**。前端私自带同名键会被丢弃。

**1. `POST /api/freeform/recognize`**

请求体：`{text?: string, fileIds?: string[]}`——`text` ≤20000 字；`fileIds` 为正整数字符串数组（按顺序即页序），最多 6 张；二者至少给一个。

校验链（全部 400 / `code=1001`）：

1. `text` 非字符串或超过 20000 字；
2. `fileIds` 非数组、超过 6 项（「最多 6 张题图」）或元素非正整数；
3. 逐个 `findByIdAndOwner`：不存在 / 非本人 → 「文件不存在或无权访问」；
4. MIME 必须 `image/jpeg` / `image/png` / `image/webp`（HEIC 已由前端转 JPEG）→ 「图片格式不支持」；
5. 单张 >5MB → 「图片过大（最大 5MB）」；
6. 无图且 `text` 为空 → 「请上传题目图片或输入题目文字」。

处理：**纯文字**跳过 MinerU 与切题，直接返回 1 个候选（`no:'1'`、`confidence:1`）。**有图**按 `fileIds` 顺序复制为 `page_01`、`page_02`…… → MinerU `extract` → 按页读 Markdown（缺页即 5501）→ 配图落 `UPLOAD_DIR/freeform/<jobId>/` 并把引用改写为 `/uploads/freeform/<jobId>/...` → 拼接 Markdown（页间插 `<!-- page N -->`）→ 本地 LLM 切题，失败 / 超时 / JSON 非法或 Markdown >24000 字符时回退千问 3.8-max。候选最多 20 道；`figureUrls` 只保留本次真实落盘的子集。临时目录在 `finally` 删除，落盘配图保留。

响应（201）：

```json
{
  "candidates": [
    {
      "id": "c1",
      "no": "5",
      "content": "![图1](/uploads/freeform/xxx/fig-1.jpg)\n\n已知……求……",
      "figureUrls": ["/uploads/freeform/xxx/fig-1.jpg"],
      "suggestedSubject": "math",
      "confidence": 0.92
    }
  ],
  "figures": [{ "url": "/uploads/freeform/xxx/fig-1.jpg", "name": "fig-1.jpg", "page": 1 }]
}
```

`figures` 是本次提取的全部配图（供学生多选）；`candidates[].figureUrls` 是 AI 建议关联的子集；`suggestedSubject` 为 `math|physics|chemistry|null`；`confidence` 0–1，前端可展示但不做硬门禁。识别出 0 道题不是错误：201 + `candidates: []`，前端提示换图 / 手动输入。

| 场景 | HTTP / code | 说明 |
|---|---|---|
| 入参 / 张数 / 格式 / 大小 / 归属 | 400 / 1001 | 参数校验失败 |
| MinerU 失败 / 超时 / 缺页 | 502 / 5501 | 「图片解析失败，请重试或手动输入题目」 |
| 识图已停用 / 未配置 Token | 503 / 5503 | 「识图功能未启用，请手动输入题目」/「识图功能未配置，请联系管理员或手动输入题目」 |
| 切题模型失败（本地 + 千问都失败） | 502 / 5502 | 「题目切分失败，请重试或手动输入题目」 |
| 服务内部异常 | 500 / 5000 | 「AI 服务异常」 |

**2. `POST /api/freeform/judge/stream`**

请求体：

```json
{
  "dialogueId": "123",
  "subjectId": 1,
  "maxScore": 10,
  "questionId": 456,
  "questionContent": "Markdown...",
  "questionImages": [{ "type": "image", "fileId": "123" }],
  "figureUrls": ["/uploads/freeform/..."],
  "answer": "Markdown...",
  "draftFileId": "130"
}
```

- `subjectId` 必填，仅 `1`（数学）/ `4`（物理）/ `5`（化学）；`maxScore` 必填，1–100 整数；`questionContent` 必填、≤30000 字；`answer` ≤30000 字，`trim()` 为空且无 `draftFileId` → 400/1001「请先写答案或在草稿上作答」。
- `questionId` 可选：再次提交时带上次 `result` 返回值。`source='freeform'` → 更新同一条；未带 `questionId` 但按 hash / 前 20 字命中**已有 freeform 题** → 也用判题结果覆盖（先答疑后提交时，标注模型的答案要让位），题库真题（source 非 freeform）只复用、不改题；不存在 → 新建。`questionId` 指向的题不存在 → 400/1001。
- `dialogueId` 可选：必须是正整数（非数字 → 400/1001）；不存在 / 非本人 → 业务码 1002（HTTP 200；内部 404 在流内转成 `error` 事件）；`scene` 不是 `aux_freeform` → 400/1001。以上均在 SSE `error` 事件里下发（HTTP 仍 200）。
- `questionImages` / `figureUrls` 各最多 6 张；`figureUrls` 必须以 `/uploads/freeform/` 开头、文件存在；`answer` 内嵌的 `/uploads/` 图片同样校验归属（最多 6 张）。无 `dialogueId` 时服务端创建 `aux_freeform` 会话（`track='auxiliary'`、`title='做题 · <题干前 20 字>'`、题干作 assistant 锚消息）。

SSE 事件（HTTP 恒为 **200**；`data: {json}\n\n`）：

| type | 字段 | 说明 |
|---|---|---|
| `start` | `dialogueId`, `questionId`(nullable) | 流开始；前端记住对话 id |
| `reasoning` | `delta` | 思考增量 |
| `content` | `delta`, `replace?` | 正文增量；`replace:true` 表示用整段替换 |
| `result` | `questionId`, `totalScore`, `maxScore`, `verdict`(`correct\|partial\|incorrect`), `correctAnswer`, `errorBookId?` | 结构化结果；`correctAnswer` = 模型 JSON 的 `question.answer`，供结果卡直接展示「正确答案」 |
| `error` | `code`, `message`, `retryable` | 判题 / 解析 / 入库失败 |
| `done` | — | 结束 |

错误一律以 `error` 事件下发（HTTP 仍 200，前端只在流内区分成功失败）：入参 / 学科 / 满分 / 图片 → `code=1001`；`dialogueId` 不存在或非本人 → `code=1002`（`dialogueId` 非数字、场景不符仍为 `1001`）；模型失败或尾部 JSON 解析失败（含二次结构化提取）→ `code=5502`；题库 / 错题本写失败 → `code=5000`（报告已流出、保留在页面）。客户端断开（`res.close`）中止上游模型，**部分报告不写库**。

流结束后：取累计正文中**最后一个** ```json 块 → zod 校验 → 清洗正文并 `content(replace)` → 落库 → `result` → `done`。落库顺序：① questions（插入 / 更新，`source='freeform'`、`answer_verified=0`、`grade_band=NULL`、`full_score=maxScore`、`content_hash` 为去图片后题干哈希；**options 只存 label/text，剥掉 isCorrect**）；② `main_error_books`（`totalScore < maxScore` 时 find-or-create，`source='freeform'`；满分 `clearUnclearedByStudentQuestionId`）；③ `ai_dialogues.question_id`（仅 NULL 时）；④ `ai_messages` 两条（user `freeform_submit` / assistant `freeform_judge`）；⑤ 新建错题行的 `main_error_books.dialogue_id`（best-effort）；⑥ **异步补知识点**（判题结果落库后 fire-and-forget，已有 KP 跳过；失败只 warn）。①② 是关键写（失败发 5000、不发 result），③④⑤⑥ 失败只 warn。**判题本身不发积分、不写 `practice_results`、不更新掌握度**（这些题后续在错题练习/专项里作答时才发分、更新掌握度）。`totalScore` clamp 到 `[0, maxScore]`；`verdict` 按分数重算，不采信模型；`question.type` / `difficulty` 非法分别回落 `short_answer` / `2`。

**3. `POST /api/files/upload?source=freeform`**

现有端点扩展：`source` 从 body 移到 **query**，白名单 `auxiliary|freeform`，缺省 `auxiliary`；非白名单 400/1001；缺文件 400/1001；>20MB 由 multer 限制返回 413。返回形状不变 `{fileId, url, taskId?}`。用途：原题图、作答区粘贴图、草稿合成图、配图归属（MinerU 配图由服务端登记 `source='freeform_figure'`）。

**4. `POST /api/conversations`（扩展）**

`scene` 增加 `aux_freeform`（仅 `track='auxiliary'` 合法，与 track 不匹配 400/1001）；新增可选 `title`（字符串，trim 后 ≤100 字，超长 400/1001；`scene='aux_freeform'` 且未传时按题干前 20 字生成 `做题 · …`、无题干为 `做题`，其余缺省 `辅线答疑`）。做题入口首次提交或首次【答疑】时创建（带 `subjectId`、`questionText` 题干锚、自定义标题）。**2026-11-14 起**：`GET /api/conversations?track=auxiliary&scene=aux_qna,aux_freeform&hasChat=1` 会返回「聊过天」的做题会话（见 §4.30 / §5.33）；家长端对话回放仍无条件排除 `aux_freeform`。

**答疑即入库（2026-11-14）**：做题会话首次产生「真实回复」（assistant 消息不是题干锚 `transcription`、不是安全阻断 `block`）后，`FreeformChatIngestService.maybeIngest` 异步（fire-and-forget、永不 reject、失败只 warn）：
- 已有 `question_id` 或已有 `freeform_judge` 消息 → 跳过（判题已建题 / 满分后答疑不重建）；
- 取题干锚 + 会话 `subject_id`（为空则跳过，不猜数学）；
- 按 hash → **带学科限定的**前 20 字去重；未命中则用 `FreeformTagCapability`（`prompts/freeform/tag.md`，模型只能从该学科知识点清单选 id）生成答案/解析/题型/难度/知识点，落 `questions(source='freeform')` 并绑 `question_knowledge_points`；
- 该生已有该题错题行（含已清零）→ 不重复建；否则建 `main_error_books(source='freeform')` 并回填 `dialogue.question_id`。
纯图片题（无可标注文本）建空答案题 + 错题本，`answerable=false`，不进练习池。

**练习池（2026-11-14 解禁）**：`source='freeform'` 不再特殊隔离。错题列表返回 `answerable`（`q.answer <> ''`），前端据此决定是否可勾选；`POST /api/training/judge` 不再拒绝 freeform 题，空答案仍走 `unanswered` 守卫。挂上知识点后，按现有谓词进知识点专项；专项答错产生的 `targeted` 错题可进同类型；错题练习再次答错可触发变式（变式生成**仅数学**，非数学题直接跳过）。练习时按现有规则发分、更新知识点掌握度。家长端错题列表仍按 `TRACK_SOURCES` 归 `training` 档。

---

### 4.31 Research — `/api/research`（教研角色与内容纠错，2026-11-19）

教研（researcher）内容纠错空间，由 admin 原「试卷管理」迁移并扩展而来。全部端点 `@Roles('researcher')` + `JwtAuthGuard, RolesGuard`：未登录 401/1003、越权 403/1005（admin / student / parent token 一律 403/1005）。**改答案不回填历史数据**：PATCH 只更新题库内容与 `answer_verified`，绝不触碰 `exam_answers / answers / special_answer_records` 的 `is_correct/score`、`main_error_books`、`points` 流水、知识点掌握度与旧解析缓存（用户裁决）。spec：`docs/superpowers/specs/2026-11-19-教研角色与内容纠错-design.md`。

| 方法 | 路径 | 说明 | 阶段 |
|---|---|---|---|
| GET | `/api/research/papers` | 试卷列表（迁移） | MVP |
| POST | `/api/research/papers` | 手动创建空白试卷（新增，201） | MVP |
| GET | `/api/research/papers/{id}` | 试卷详情 + 题目五字段当前值 + 材料字段 + 知识点/模型标签（新增） | MVP |
| PATCH | `/api/research/papers/{id}` | 修改试卷名称（新增） | MVP |
| POST | `/api/research/papers/{id}/questions` | 在试卷中新建题目并挂入本卷（新增，201） | MVP |
| POST | `/api/research/papers/{id}/questions/reference` | 引用其它试卷题目加入本卷（新增，201） | MVP |
| PUT | `/api/research/papers/{id}/questions/{questionId}` | 编辑本卷题目（共享题按 `sharedEditMode` 生成新题或更新原题、独占题原地更新，新增，200） | MVP |
| POST | `/api/research/papers/{id}/questions/{questionId}/fork` | 单题幂等纯克隆（共享资料保存前置，新增，201） | MVP |
| DELETE | `/api/research/papers/{id}/questions/{questionId}` | 从本卷删除题目（独占且无引用时物理删除，新增） | MVP |
| GET | `/api/research/papers/{id}/delete-preview` | 删除影响面预览（迁移，只读） | MVP |
| DELETE | `/api/research/papers/{id}` | 删除套卷 + 图片清理（迁移） | MVP |
| GET | `/api/research/questions/tag-options` | 教研编辑抽屉可选项：本学科知识点 + 数学模型大类/模型（新增） | MVP |
| PATCH | `/api/research/questions/{id}` | 题目可编辑字段纠错（题型 + 五字段 + 私有资料 + 知识点/中考模型，新增，核心） | MVP |
| PUT | `/api/research/materials` | 修改共享资料（外置文章文档，new doc_key + 同卷共享题同步，新增） | MVP |
| GET | `/api/research/audit` | 内容审计日志（新增） | MVP |
| POST | `/api/research/images` | 上传教研图片（新增，multipart） | MVP |
| DELETE | `/api/research/images` | 取消编辑时清理未引用图片（新增） | MVP |
| POST | `/api/research/images/gc` | 孤儿图片 GC 兜底（新增） | MVP |

题目可编辑字段 = `type`（题型）/ `answer`（答案）/ `content`（题干）/ `options`（选项）/ `explanation`（解析）/ `approach`（思路）/ `materialText`（私有资料）/ `knowledgePointIds`（知识点）/ `modelTags`（中考模型，仅数学）。`type` 用于补正数据管线误判的题型（如 `short_answer` 被识别成 `true_false`），只收 `choice|multi_choice|fill_blank|true_false|short_answer|proof|calculation|geometry_synthesis|algebra_synthesis|new_definition|circle_synthesis`（后四类为数学几综/代综/新定义/圆综）。**材料分两类，语义不可混**：共享资料 = 多题共用的文章（`material_url` 外置文档，只有 `PUT /api/research/materials` 能改）；私有资料 = 只属本题的补充语段（`material_text`，只由本题 `PATCH` 改）。两者可同时存在。详情/纠错接口只涉及这些可编辑字段与材料字段，不查、不返回任何其它历史或页面位置字段。**标签口径（2026-12-17）**：人工改 `knowledgePointIds` 整体替换 `question_knowledge_points`（`role='primary'`），只影响之后判题写掌握度与专项选题，不回改已有 `student_knowledge_mastery`/错题/历史作答；人工改 `modelTags` 整体替换 `question_model_tags`（`source='manual'`、`confidence=1.00`、`reason='人工标注'`；`[]` = 人工清空全部并锁定），并置 `questions.model_tagged_at` + `model_tag_source='manual'`，自动打标脚本（增量与 `--all`）均跳过人工改过的题。

**1. `GET /api/research/papers`（迁移）**

Query（zod 校验，空串视为未填）：`subjectId?`（正整数）/ `year?` / `gradeBand?`（`primary|junior|senior`）/ `keyword?`（≤50，按标题或来源 `p.source_key` LIKE，`%`/`_`/`\` 已转义）/ `page=1` / `pageSize=20`（1–100）。`subjectId` 传了才加 `WHERE p.subject_id = ?`；计数用 `pool.execute`、分页用 `pool.query`（`LIMIT ?` 预编译坑）；按 `p.id DESC` 排序。返回 `{items: [{id,subjectId,subjectName,title,grade,gradeBand,semester,year,district,examType,sourceKey,questionCount,sessionCount,createdAt}], total, page, pageSize}`；`questionCount` 为 `paper_questions` 真实关联数。错误：1001（入参）、1003、1005。

**1.1 `POST /api/research/papers`（新增，创建空白试卷，201）**

Body（zod）：`title`（去首尾空格后 1–200 字）/ `subjectId`（正整数，须存在于 subjects）/ `gradeBand`（必填，`primary|junior|senior`）/ `grade?`（≤20）/ `semester?`（`first|second`）/ `year?`（2000–2100 整数）/ `district?`（≤50）/ `examType?`（≤30）；可选文本空串/null 视为未填。逐步逻辑：① 校验 body（失败 400/1001）；② 事务内 `SELECT id FROM subjects WHERE id=?`，不存在 → 回滚并 400/1001「学科不存在」；③ `INSERT INTO exam_papers (subject_id, title, grade, grade_band, semester, year, district, exam_type, source_key, question_count)`，`question_count=0`，`source_key='manual/<uuid>'`（唯一，不覆盖管线来源）；④ 同连接写 `content_audit_logs`（`action='paper.create'`, `target_type='paper'`, `target_id=新 id`, `paper_id=新 id`, `after_json={title,subjectId,grade,gradeBand,semester,year,district,examType}`）→ commit，任一步失败整笔回滚。返回 `{id, title}`。错误：1001、1003、1005。创建后教研可直接在详情页引用其它试卷题目或新增题目。

**2. `GET /api/research/papers/{id}`（新增）**

路径参数 `id` 必须正整数 → 1001；卷不存在 → 404。查 `exam_papers JOIN subjects` 取试卷元信息；查 `paper_questions JOIN questions ORDER BY question_no`，取五字段原值 + `type/difficulty/full_score/source/source_year/answer_verified/is_active`；再按题 id 批量查 `question_knowledge_points JOIN knowledge_points`（`knowledgePoints:[{id,name}]`）与 `question_model_tags`（`modelTags:[{category,categoryName,model,modelName,source,confidence}]`）。**与学生端相反，`answer/explanation/approach` 不剥离**——教研必须看到当前值。选项经 `parse-options.util.ts` 解析但保留可编辑结构（剥离 `isCorrect`）。返回 `{paper: {...}, questions: [{id, questionNo, type, content, options, answer, explanation, approach, source, sourceYear, materialUrl, materialText, answerVerified, isActive, shared, knowledgePoints, modelTags}]}`（题目单元只含以上字段；`materialUrl/materialText` 为 2026-12-10 新增——教研共享材料编辑的数据前提；`knowledgePoints/modelTags` 为 2026-12-17 新增；`shared` 为 2026-12-26 新增——`EXISTS(SELECT 1 FROM paper_questions pq2 WHERE pq2.question_id = q.id AND pq2.paper_id <> pq.paper_id)`，被其它试卷关联时 true，供写时复制编辑判定）。错误：1001、1003、1005、404。

**2.1 `PATCH /api/research/papers/{id}`（新增，改名）**

Body（zod）：`title`（去首尾空格后 1–200 字，对齐 `exam_papers.title VARCHAR(200)`）。路径参数 `id` 正整数 → 1001；卷不存在 → 404；名称与库内相同（去空格后）→ 400/1001「无变更字段」。单事务 `UPDATE exam_papers SET title=?` + `content_audit_logs`（`action='paper.update'`, `target_type='paper'`, `target_id=id`, `paper_id=id`, `before_json/after_json = {title}`），审计失败整笔回滚；`source_key` 不动。返回 `{id, title}`。错误：1001、1003、1005、404。

**2.2 `POST /api/research/papers/{id}/questions`（新增，新建题目，201）**

Body（zod）：`questionNo`（必填，整数 1–9999）/ `type`（题库 `QUESTION_TYPES` 白名单）/ `content`（非空，≤50000）/ `options?`（`[{label,text}]`，1–10 条或 null，剥 `isCorrect`）/ `answer`（非空，≤50000）/ `explanation?`（≤50000，空串落 NULL）/ `approach?`（≤50000，空串落 NULL，禁止相对路径图）/ `materialText?`（≤50000，null 或空白落 NULL）/ `knowledgePointIds?`（1–3 个不重复正整数，须属本卷学科）/ `modelTags?`（仅数学，校验/归一化同 `PATCH /api/research/questions/{id}`，传 `[]` 也置人工锁）/ `confirmedSource`（必须 true）/ `note?`（≤255）。逐步逻辑：① 校验 `paperId` 与 body；② 查试卷不存在 → 404；③ 校验知识点与模型标签；④ 单事务锁 `exam_papers` 行 → `INSERT questions`（`sub_no=0`、`difficulty=2`、`content_hash=NULL`、`material_url=NULL`、`answer_verified=1`、`is_active=1`、`grade_band/source/source_year` 取试卷值，`source=试卷标题`）→ `INSERT paper_questions`（`question_no=questionNo`、`in_exam` 按语文作文规则）→ 知识点 `role='primary'` → `modelTags` 写 `source='manual'`/`confidence=1.00` 并置 `model_tagged_at` + `model_tag_source='manual'` → `UPDATE exam_papers.question_count=(SELECT COUNT(*) FROM paper_questions WHERE paper_id=?)` → 同连接写 `content_audit_logs`（`action='question.create'`, `target_type='question'`, `target_id=新 id`, `paper_id`, `after_json={questionNo,type,content,options,answer,explanation,approach,materialText,knowledgePointIds,modelTags}`, `note`）→ commit；任一步失败整笔回滚。返回 `{questionId, questionNo}`。错误：1001、1003、1005、404。

**2.3 `POST /api/research/papers/{id}/questions/reference`（新增，引用其它试卷题目，201）**

Body（zod）：`questionIds`（1–100 个不重复正整数）。逐步逻辑：① 校验 `paperId` 与 body；② 事务锁 `exam_papers` 行（不存在 → 404）；③ 批量查 `questions`，任一不存在 / 非本卷同学科 / `is_active=0` → 400/1001（整单不写）；④ 已在 `paper_questions` 的 id 记 `skipped:[{questionId, reason:'already_linked'}]`；⑤ 以 `COALESCE(MAX(question_no),0)` 为基准，按请求数组顺序对未跳过题分配最大题号 + N（>9999 → 1001），写 `paper_questions`（`in_exam` 同语文作文规则），逐条同连接写 `content_audit_logs`（`action='paper.question_add'`, `target_type='paper'`, `target_id=paperId`, `paper_id=paperId`, `after_json={questionId, questionNo}`）；⑥ 同步 `exam_papers.question_count` → commit。返回 `{added:[{questionId, questionNo}], skipped:[{questionId, reason}]}`。错误：1001、1003、1005、404。

**2.4 `DELETE /api/research/papers/{id}/questions/{questionId}`（新增，删除本卷题目）**

逐步逻辑：① 校验两个 id 为正整数；② 事务锁 `exam_papers` 行（不存在 → 404）与 `paper_questions` 关联行（题目不在本卷 → 404），读题目快照后 `DELETE FROM paper_questions WHERE paper_id=? AND question_id=?`；③ 若该 `question_id` 仍被其它 `paper_questions` 引用 → 保留题目，`deletedQuestion=false, retainedReason='shared'`；否则检查 8 张 RESTRICT 表（`main_error_books/aux_error_books/answers/exam_answers/variation_questions/special_answer_records/remediation_set_items/featured_question_set_items`，**不排除本卷会话**）→ 被引用则保留，`retainedReason='referenced'`；否则 `DELETE FROM questions WHERE id=?`，`deletedQuestion=true, retainedReason=null`；④ 同步 `exam_papers.question_count`；⑤ 同连接写 `content_audit_logs`（`action='question.delete'`, `target_type='question'`, `target_id=questionId`, `paper_id`, `before_json` 题目快照关键字段, `after_json={questionDeleted, retainedReason}`）→ commit；⑥ 若物理删题，commit 后按图片清理铁律清理该题五字段 + 私有资料的 `/uploads/research/` 图，`deletedImages` 计数（失败只记日志）。返回 `{paperId, questionId, deletedQuestion, retainedReason, deletedImages}`；其余题号不重排。错误：1001、1003、1005、404。

**2.5 `PUT /api/research/papers/{id}/questions/{questionId}`（新增，2026-12-26，写时复制编辑）— 200**

Body 复用 `UpdateQuestionSchema`（与 `PATCH /api/research/questions/{id}` 完全一致：`type?/answer?/content?/options?/explanation?/approach?/materialText?/knowledgePointIds?/modelTags?/confirmedSource=true/note?`），另可带本端点专用字段 `sharedEditMode`：

- `sharedEditMode?: 'clone' | 'update_original'`（可选，默认 `clone`；未传等价 `clone`；其它取值 400/1001）。仅控制**共享题**（除本卷外仍被其它试卷关联）的保存方式；独占题无论传何值都按原地更新处理。
  - `'clone'`：在本卷生成副本并把本卷关联切到副本，原题及其它引用卷不变；受在途会话门禁约束（命中返回 409/4202）；返回 `questionId=副本id`、`cloned=true`，审计 `target_id=副本id`、`after_json.clonedFromQuestionId=原题id`。
  - `'update_original'`：直接原地更新原题，所有引用该题的试卷同步看到新内容；不换 `question_id`、不克隆、不查在途会话门禁；返回 `questionId=原题id`、`cloned=false`，审计 `target_id=原题id`、无 `clonedFromQuestionId`。
- 前端编辑抽屉保存共享题时弹窗「是更新原题还是生成新题？」，按钮「取消 / 生成（`clone`）/ 更新（`update_original`，默认主操作）」；独占题不弹窗、不传该字段。

逐步逻辑：① 校验 `paperId`/`questionId` 正整数（否则 400/1001）；② 复用 `PATCH` 的解析/校验/diff 口径（无变更字段 → 400/1001；知识点/模型标签校验同 PATCH；图片差集 = 旧五字段+私有资料 research URL − 新 URL）；③ 单事务：锁 `exam_papers` 行并取 `title/year/grade_band`（不存在 → 404「试卷不存在」）→ 锁本卷关联行 `paper_questions JOIN questions ... FOR UPDATE` 并取旧行 `content/options/material_text/material_url`（不存在 → 404「题目不在本卷」；InnoDB 同时锁住 `questions` 行，跨卷编辑同一共享题串行）→ 共享判定锁定读 `SELECT 1 FROM paper_questions WHERE question_id=? AND paper_id<>? LIMIT 1 FOR UPDATE`；④ **独占题，或共享题选 `update_original`**：原地 `UPDATE questions`（`answer_verified=1` 仅本次改 `answer` 时以 SQL 字面量拼入）+ 按需标签整体替换 + 同连接写 `question.update` 审计（`target_id=原id`, `paper_id`）→ commit，返回 `{questionId:原id, cloned:false, ...}`；共享题选 `update_original` 时原题行被直接修改、所有引用卷同步看到新内容，不换 `question_id`，因此不查在途会话门禁；⑤ **共享题（`sharedEditMode=clone` 或未传，写时复制）**：a) 在途会话门禁——`exam_sessions WHERE paper_id=? AND status='in_progress' AND deadline_at > NOW(3)`（已超时、尚未被访问路径或定时扫描收卷的不算在途）或 `special_practice_sessions WHERE paper_id=? AND completed_at IS NULL AND module IN ('math_paper_practice','chinese_paper_practice','physics_paper_practice','politics_paper_practice')` 命中 → 回滚返回 409 `{code:4202, message:'本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试'}`；b) 用最终值（旧行 + 本次变更）以 `computeQuestionContentHash`（对齐 `db_loader.py::content_hash`：题干 + 选项签名 + 材料指纹）重算 `content_hash`，事务内预查已有同 hash → 置 NULL 并 warn；c) `INSERT INTO questions (...) SELECT ... FROM questions WHERE id=旧id` 克隆：`content_hash=重算值或 NULL`、`answer_verified=1` 字面量、`source/source_year/grade_band` 取本卷试卷值、其余列复制；断言 `insertId>0`（否则回滚返回 404「题目不存在」）；INSERT 抛 `ER_DUP_ENTRY` → 以 `content_hash=NULL` 重试一次并 warn；d) 有正文字段变更时 `UPDATE questions SET <changed> WHERE id=副本id`；e) 知识点/模型标签：本次改了写新值，否则 `INSERT ... SELECT` 复制原关联（知识点含 `weight`；模型标签未改时保留原 `source/confidence/reason`，改了写 `source='manual'`、`confidence=1.00`、`reason='人工标注'` 并置 `model_tagged_at`+`model_tag_source='manual'`）；f) 复制 `question_section_override` 与 `student_hidden_questions`（`INSERT IGNORE ... SELECT student_id, subject_id, 副本id ... WHERE question_id=旧id`）；g) `UPDATE paper_questions SET question_id=副本id WHERE paper_id=? AND question_id=旧id`（题号/分组/`in_exam` 不动；`question_count` 不重算）；h) 同连接写 `content_audit_logs`（`action='question.update'`, `target_type='question'`, `target_id=副本id`, `paper_id`, `before_json` 原题旧值, `after_json` 新值 + `clonedFromQuestionId=旧id`, `note`）→ commit；任一环节失败整笔回滚；⑥ commit 后清理图片差集（失败只记日志，不回滚）。返回 `{questionId, cloned, question:{id, answerVerified, ...变更字段新值, knowledgePointIds?, modelTags?}, changedFields, deletedImages}`（`questionId` 共享 clone=副本 id、独占或 update_original=原题 id；共享 clone `answerVerified` 恒 true）。**边界**：clone 模式原题一行不改；副本是新 `questions` 行，按 `question_id` 派生的学生状态（作答历史/错题/已做判定/精选题单门槛）不继承，仅学生屏蔽记录与知识点关联随副本复制（掌握度按知识点连续）；`question_hints` 不复制；`question_count` 不变。**不新增审计 action**。前端编辑抽屉保存共享题时弹窗选择「生成」（`clone`）或「更新」（`update_original`，默认主操作）。错误：1001、1003、1005、404、409/4202（409 仅 clone 模式）。

**2.6 `POST /api/research/papers/{id}/questions/{questionId}/fork`（新增，2026-12-26，单题幂等纯克隆）— 201**

无请求体。用途：编辑抽屉保存共享资料前，对本卷共用同一 `material_url` 且 `shared=true` 的题逐个调用（前端循环，后端不提供批量 fork），全部成功后再调 `PUT /api/research/materials`（此时 cohort 只含本卷行，`doc_key` 带本卷 scope 生成新文档、原卷与原文档不动）。逐步逻辑：① 校验两个 id 正整数 → 1001；② 单事务：锁 `exam_papers` 行（取 `title/year/grade_band`，不存在 → 404「试卷不存在」）→ 锁本卷关联行（不存在 → 404「题目不在本卷」）→ 共享判定锁定读；③ 非共享：不写任何数据，commit 返回 `{questionId:原id, cloned:false}`（幂等）；④ 共享：走 §2.5 的「在途会话门禁（409/4202）→ 用旧行当前值重算 `content_hash`（冲突退 NULL + warn / `ER_DUP_ENTRY` 重试一次）→ 克隆（`answer_verified=1`、`source/source_year/grade_band` 取本卷）→ 复制知识点/模型标签/override/`student_hidden_questions` → 切本卷关联」，不执行变更字段 UPDATE；同连接写 `content_audit_logs`（`action='question.update'`, `target_type='question'`, `target_id=副本id`, `paper_id`, `before_json={}`, `after_json={clonedFromQuestionId:旧id}`, `note=null`）→ commit。返回 `{questionId, cloned}`。错误：1001、1003、1005、404、409/4202。

**3. `GET /api/research/papers/{id}/delete-preview`（迁移）**

逻辑/返回同原 admin 版（只读、不加锁）：卷不存在 404。返回 `{paperId, title, subjectName, questionCount, sharedCount, exclusiveCount, deletableCount, retainedCount, sessionCount, answerCount}`。`deletableCount` = 独占且未被 **8 张** RESTRICT 表（main_error_books / aux_error_books / answers / exam_answers / variation_questions / special_answer_records / remediation_set_items / **featured_question_set_items**，2026-11-28 精选题单加入）引用；`retainedCount` = 独占但被引用（删除时保留）。错误：1001、1003、1005、404。

**4. `DELETE /api/research/papers/{id}`（迁移 + 图片清理）**

删除事务沿用原 admin 版全部规则：只删独占题；被学生数据引用的题保留只解绑；该卷会话连同作答一并删。卷不存在 404；FK 冲突按现有逻辑转 409。**新增**：事务内收集「真正被物理删除的题目」五字段里的 `/uploads/research/` URL，commit 后按下方「图片清理铁律」做引用检查再清理（共享题保留，不动其图），每次清理写 `image.delete` 审计。返回 `{paperId, deletedQuestions, retainedQuestions, deletedSessions, deletedAnswers, deletedImages}`。错误：1001、1003、1005、404、409。**不可恢复**。

**5. `PATCH /api/research/questions/{id}`（新增，核心）**

Body（zod）：`type?`（`choice|multi_choice|fill_blank|true_false|short_answer|proof|calculation|geometry_synthesis|algebra_synthesis|new_definition|circle_synthesis`，用于补正管线误判的题型）/ `answer?`（非空字符串，≤50000）/ `content?`（非空，≤50000）/ `options?`（`[{label:string,text:string}]`，长度 ≤10，透传前剥 `isCorrect`；**可为 null = 显式清空选项**，填空/简答/证明等无选项题保持 null 不被重写；未传 = 保持原值）/ `explanation?`（允许空串=清空，≤50000）/ `approach?`（允许空串，≤50000；出现 `![...](...)` 必须以 `/uploads/`、`http(s)://`、`data:` 开头，禁止相对路径图）/ `materialText?`（私有资料，≤50000；**null 或全空白 = 清空地**，未传 = 保持原值）/ `knowledgePointIds?`（1–3 个不重复正整数，必须属于本题学科；传了即整体替换 primary 关联；未传 = 保持原值）/ `modelTags?`（`[{category,model}]`，最多 3 条；仅数学题可传；枚举白名单校验、模型驱动类（几何综合/圆综/最值问题）必须给具体模型、最多 2 大类；同一大类同时给仅大类与具体模型时丢仅大类行；`[]` = 清空全部并锁定人工决定）/ `confirmedSource`（**必须为 true**，否则 1001）/ `note?`（≤255，写审计）。

逐步逻辑：① 校验 body；字段全缺省或无实际变更 → 400/1001。② 事务内按 id 查 `questions`（不存在 → 404）。③ 记录 `before`（仅本次涉及的字段旧值；`options` 快照记 parse 后的数组/null，与 after 同形状；`knowledgePointIds` 记旧 id 列表；`modelTags` 记旧 `[{category,model}]`）。④ 单事务写库：有正文字段变更时 `UPDATE questions SET <changed fields>, answer_verified=1 WHERE id=?`——`options` 显式传 null 时写 SQL NULL（不是字符串 `"null"`）；`materialText` 同理写 `material_text = NULL`；**不更新 `content_hash`**，`updated_at` 由列级 `ON UPDATE` 自动维护；`answer_verified=1` **只在本次改了 `answer` 时置位**，只改题型/解析/思路/题干/选项/私有资料/标签则保持原值。`knowledgePointIds` 变更：`DELETE FROM question_knowledge_points WHERE question_id=?` 后逐条 `INSERT ... role='primary'`。`modelTags` 变更：`DELETE FROM question_model_tags WHERE question_id=?` 后逐条插入 `source='manual'`、`confidence=1.00`、`reason='人工标注'`，并 `UPDATE questions SET model_tagged_at=CURRENT_TIMESTAMP(3), model_tag_source='manual', updated_at=updated_at`（即使清空为 `[]` 也置标记，锁住人工决定）。⑤ 计算图片差集：旧（五字段 + 私有资料）URL − 新（五字段 + 私有资料）URL = 待清理 research 图列表。⑥ 写 `content_audit_logs`：`action='question.update'`, `target_type='question'`, `target_id=id`, `paper_id`（由 `:id` 反查任一 `paper_questions`，无则 null）, `before_json/after_json`（只含变更字段，`materialText` 键名落 `material_text`，标签键名 `knowledgePointIds` / `modelTags`）, `note`；审计失败 → 整个操作回滚。⑦ 提交事务，commit 后删磁盘文件。返回 `{question: {id, <changed fields 新值>, knowledgePointIds?, modelTags?, answerVerified: <本次改了 answer 则为 true，否则保持原值>}, changedFields: string[], deletedImages: number}`。**私有资料只属本题**：不同步同卷其它题，也不触碰 `material_url` / `content_hash`。**人工模型标签保护**：`question_model_tags` 人工行 `confidence=1.00`（满足模型专项 `>=0.70` 查询门槛）；自动打标 `label_model_tags.py` 对 `model_tag_source='manual'` 或已有 `source='manual'` 行的题在默认增量与 `--all` 下都跳过。

**5.0.1 `GET /api/research/questions/tag-options`（新增，2026-12-17）**

Query：`subjectId`（正整数，必填；非法 → 400/1001）。返回 `{knowledgePoints: [{id, name, parentKpId}], modelTagCategories: [{category, categoryName, modelDriven, models: [{model, modelName}]}]}`；`modelTagCategories` 仅 `subjectId=1`（数学）返回 8 大类 / 38 模型枚举，其它学科返回 `[]`。枚举与 `common/model-tags.ts` 一致（Python `model_tags.py` 同步）。错误：1001、1003、1005。

**5.1 `PUT /api/research/materials`（新增，共享资料）**

Body（zod）：`url`（必须匹配 `^materials/{subject}/{12位hex}/content\.md$`，挡路径穿越）/ `content`（trim 后非空，≤200000；清空材料不走这里）/ `paperId`（正整数）/ `confirmedSource`（**必须 true**，否则 1001）/ `note?`（≤255，写审计）。服务端把正文写临时文件后 spawn `tools/data-refinery/src/edit_material_cli.py --url <旧URL> --body-file <临时文件> --paper-id <id>`，复用管线 `apply_fixes._correct_article_doc`：按「卷 + 正文」重算 doc_key（变了就写新 `content.md`）、**同卷共享旧 URL 的题一并改挂新 URL 并重算 `content_hash`**（两阶段更新避开 UNIQUE 中间态）、写 `material_doc_overrides.jsonl` 防下次 publish 冲掉。CLI 退出非 0 / 无 `__RESULT__` 行 → 500/5000（消息带 stderr 摘要），此时不写审计。成功写 `content_audit_logs`（`action='material.update'`, `target_type='material'`, `target_id=paperId`, `paper_id=paperId`, `before_json={url}`, `after_json={url: 新URL}`）。返回 `{oldUrl, newUrl, note}`。学生端经 `/assets/*` 静态服务**立即**读到新正文，无需重跑管线。错误：1001、1003、1005、5000（CLI 失败）。

**6. `GET /api/research/audit`（新增）**

Query：`actorId? / action? / targetType? / targetId? / from?(ISO) / to?(ISO) / page=1 / pageSize=20(1-100)`。按 `created_at DESC` 分页；时间区间用 `BETWEEN`，非法时间 → 1001。返回 `{items: [{id, actorId, actorRole, actorName, action, targetType, targetId, paperId, beforeJson, afterJson, note, createdAt}], total, page, pageSize}`。`action` 枚举 `paper.create / paper.delete / paper.update / paper.question_add / question.create / question.delete / question.update / image.delete / material.update`（`targetType` 相应含 `material`）。错误：1001、1003、1005。

**7. `POST /api/research/images`（新增，上传）**

`multipart/form-data`，字段名 `file`；`FileInterceptor`：`fileSize ≤ 20MB`，MIME 白名单 `image/*`（非图 → 400/1001），缺文件 400/1001。落盘 `UPLOAD_DIR/research/<uuid><ext>`，URL `/uploads/research/<uuid><ext>`。DB 复用 `uploaded_files` 新增一行：`uploader_type='researcher'`、`uploader_id`=当前教研 id、`source='research'`；**不触发 PDF 提取任务**（`source='research'` 不在自动建任务条件里）。返回 `{fileId, url}`（**201**，Nest `@Post` 默认）。错误：1001、1003、1005。

**8. `DELETE /api/research/images`（新增，取消编辑时清理）**

Body：`{urls: string[]}`，每条须以 `/uploads/research/` 开头（否则 1001）。逐条做下方「图片清理铁律」引用检查；只清 `source='research'` 且无其它引用的图。返回 `{deleted: number, skipped: number, reasons?: Record<url,string>}`。错误：1001、1003、1005。

**9. `POST /api/research/images/gc`（新增，兜底）**

Body（可选）：`{olderThanHours?: number}`，缺省 24，范围 1–720，非法 → 1001。扫 `uploaded_files WHERE source='research' AND created_at < NOW() - INTERVAL ? HOUR`，逐条做引用检查；无引用则删 DB 行 + 磁盘文件；有 `extract_tasks` 关联的跳过。返回 `{scanned, deleted, skipped, failed}`（**201**，Nest 默认）。调用方式：运维手动触发或纳入现有定时维护，本期不做后台常驻进程。错误：1001、1003、1005。

**图片清理铁律（端点 4/5/8/9 共用）**：① 只清 `source='research'` 且 URL 以 `/uploads/research/` 开头的图，**绝不动** auxiliary/freeform/题库静态图；② 删前全局扫描 `questions` 五列（`content/options/answer/explanation/approach`）确认无其它引用，并扫描 `exam_answers.answer_text` / `answers.answer_text` / `special_answer_records.answer_text`（学生作答可能引用教研图，保守跳过）；③ 被 `extract_tasks` 引用的 `uploaded_files` 行跳过（FK RESTRICT，硬删报错）；④ 磁盘文件删除在 DB commit **之后**，`fs.unlink` 失败只记日志不回滚（文件残留可接受，DB 一致性优先）；⑤ `DELETE FROM uploaded_files` 与 `content_audit_logs` 的 `image.delete` 审计必须在**同一连接同一事务**写（spec §9.2）：审计插入失败整条回滚——DB 行不删、磁盘不碰；审计字段 `action='image.delete'`, `target_type='image'`, `target_id=fileId`。三层清理：保存差集（PATCH）/ 取消清理（DELETE images）/ GC 兜底（POST gc）。

---

### 4.32 StudentFeaturedSets — `/api/student/featured-sets`（学生精选题单，2026-11-28）

全部端点 `@Roles('student')` + `JwtAuthGuard, RolesGuard`；`studentId` **只取 JWT `sub`**，不接收 body 传入的身份字段。未登录 401/1003、越权 403/1005、订阅过期 403/2001（`SubscriptionGuard` 无新增豁免）。设计：`docs/superpowers/specs/2026-11-28-curated-question-set-design.md`。

| 方法 | 路径 | HTTP | 说明 |
|---|---|---|---|
| GET | `/api/student/featured-sets?page=1` | 200 | 完整列表（当前年级 / published / 至少一题在架 / 非本人推荐） |
| GET | `/api/student/featured-sets/unread-count?subjectId=` | 200 | 未读摘要（角标与 Banner）；`subjectId` 可选，指定时只统计该学科 |
| POST | `/api/student/featured-sets/recommend` | **201** | 推荐题集（Nest `@Post` 默认） |
| POST | `/api/student/featured-sets/publications/{id}/open` | **200** | 打开题单（显式 `@HttpCode(200)`） |

**1. `GET /api/student/featured-sets`（200）**

Query：`page`（正整数，缺省 1，非法 1001）；`pageSize` 固定 20。年级取 `resolveGradeInfo(student.grade)?.code`（`grade_N`），解析失败 1001。只返回 `withdrawn_at IS NULL` 且 `grade_code` 匹配且当前至少 1 道在架题、且该生未推荐过该题集（`featured_question_set_recommendations` 无票）的 publication，按 `published_at DESC` 分页。返回（`StudentFeaturedSetListResponse`）：

```json
{"items":[{"publicationId":12,"setId":7,"title":"七年级数学期末高频错题","subjectId":1,"subjectName":"数学","questionCount":8,"publishedAt":"2026-11-28T10:00:00.000Z","isRead":false}],"page":1,"pageSize":20,"total":3}
```

`questionCount` = 当前在架且可展示题数（不是发布时快照）；全部下架的 publication 不出现在列表、不计入未读。

**2. `GET /api/student/featured-sets/unread-count`（200）**

Query：`subjectId`（可选；正整数，非法 1001）。传值时只统计该学科的在架未读 publication —— 训练首页是分学科落地页，Banner 不得把数学投递显示到语文/英语页；不传保持全学科口径（供全局角标）。

口径与列表一致，返回（`StudentFeaturedSetUnreadSummary`）：

```json
{"count":2,"latest":{"publicationId":12,"title":"七年级数学期末高频错题"}}
```

无未读时 `latest: null`、`count: 0`。

**3. `POST /api/student/featured-sets/recommend`（201）**

Body：`{questionIds: number[]}`。校验顺序固定：① 去重后 1～20 且均为正整数 → 否则 1001；② 学生存在且年级可解析 → 1001；③ 题目不存在/已下架 → 404/1002；④ 任一 `source='freeform'` 或无标准答案 → 1004；⑤ 跨学科 → 1001；⑥ 任一题不在该生既有作答事实中 → 1004；⑦ 当日新建题集数 ≥10 → **429/1008**（含精选题每日新题集上限，重复推荐同一题集不占额度）。`contentKey = sha256(subjectId + ':' + 排序去重 questionIds)`，同 key 幂等建集 + 同生同集唯一推荐票。返回（`CreateRecommendationResult`）：

```json
{"setId":7,"alreadyRecommended":false}
```

重复点击返回 201 + `alreadyRecommended: true`，不新增推荐行。

**4. `POST /api/student/featured-sets/publications/{id}/open`（200）**

单连接事务内：① `SELECT ... FOR UPDATE` 锁 publication；② 校验 `withdrawn_at IS NULL`、学生当前 `grade_N = grade_code`、至少 1 道在架题、该生未推荐过该题集，任一不满足 → 404/1002（**不泄露 publication 是否存在、不写已读**）；③ 服务端生成 `sessionUid` 并建 `special_practice_sessions`（写 `featured_publication_id`）；④ 幂等写 `featured_question_set_reads`；⑤ 提交后返回（`StudentFeaturedSetOpenResponse`）：

```json
{"mode":"featured","sessionUid":"9b92...","subjectId":1,"title":"七年级数学期末高频错题","questions":[{"questionId":101,"text":"...","type":"choice","options":[{"label":"A","text":"..."}],"materialText":null,"materialUrl":null,"subNo":1,"materialPosition":null,"source":"bank","questionNo":3}]}
```

`sessionUid` 必须由服务端生成，运行器不得自行生成（判题按它识别 featured 会话）。每次 open 都生成新的专项 session；已读记录保持幂等。部分题下架时标题仍用 publication 手填标题、只返回在架题；全部下架 → 1002。任何一步失败整事务回滚，绝不返回无服务端凭据的题单。

---

### 4.33 ResearchFeaturedSets — `/api/research/featured-sets`（教研审核与发布，2026-11-28）

全部端点 `@Roles('researcher')` + `JwtAuthGuard, RolesGuard`（未登录 401/1003、越权 403/1005），`reviewerId` 只取 JWT `sub`。**隐私口径（PRD §11 裁决 C1）**：只读推荐人数与推荐时年级的**聚合分布**，不返回学生姓名/用户名/任何学习明细，不可反查到个人；学生也看不到推荐者身份。

| 方法 | 路径 | HTTP | 说明 |
|---|---|---|---|
| GET | `/api/research/featured-sets?status=pending&page=1` | 200 | 审核列表，缺省 `pending` |
| GET | `/api/research/featured-sets/pending-count` | 200 | 侧栏待审核角标 |
| GET | `/api/research/featured-sets/{id}` | 200 | 题单详情 |
| POST | `/api/research/featured-sets/{id}/publish` | **200** | 按单一年级发布（显式 `@HttpCode(200)`） |
| POST | `/api/research/featured-sets/{id}/reject` | **200** | 拒绝 pending（显式 `@HttpCode(200)`） |
| POST | `/api/research/featured-sets/{id}/reopen` | **200** | rejected 重回 pending（显式 `@HttpCode(200)`） |
| POST | `/api/research/featured-sets/publications/{id}/withdraw` | **200** | 撤回一次发布（显式 `@HttpCode(200)`） |

> **路由顺序**：`pending-count` 必须先于 `@Get(':id')` 声明，否则会被当成 `:id`。

**1. `GET /api/research/featured-sets`（200）**

Query：`status`（`pending|approved|rejected`，缺省 `pending`，非法 1001）、`page`（正整数，缺省 1，非法 1001）；`pageSize` 固定 20。返回（`ResearchFeaturedSetListResponse`）：

```json
{"items":[{"setId":7,"subjectId":1,"subjectName":"数学","questionCount":8,"recommendationCount":3,"gradeDistribution":[{"gradeCode":"grade_7","count":3}],"reviewStatus":"pending","createdAt":"2026-11-28T09:00:00.000Z"}],"page":1,"pageSize":20,"total":5}
```

按 `created_at ASC`（最早推荐在前）；`gradeDistribution` 来自 `GROUP BY student_grade_code`，只含聚合。

**2. `GET /api/research/featured-sets/pending-count`（200）**

返回 `{ "count": 4 }`（`ResearchFeaturedSetPendingCount`），仅供侧栏角标。

**3. `GET /api/research/featured-sets/{id}`（200）**

题集不存在 → 404/1002。返回详情（`ResearchFeaturedSetDetail`，= 列表项 + 题目 + publications）：

```json
{"setId":7,"subjectId":1,"subjectName":"数学","questionCount":8,"recommendationCount":3,"gradeDistribution":[{"gradeCode":"grade_7","count":3}],"reviewStatus":"pending","createdAt":"2026-11-28T09:00:00.000Z","questions":[{"questionId":101,"text":"...","type":"choice","answer":"A","approach":"先找等量关系","explanation":"完整过程（Markdown）"}],"publications":[{"publicationId":12,"gradeCode":"grade_7","title":"七年级数学期末高频错题","reachCount":120,"status":"published","publishedAt":"2026-11-28T10:00:00.000Z"}]}
```

只返回仍 `is_active` 的题目；`approach/explanation` 均为题库原值，前端按共享 Markdown/LaTeX 管线渲染，并按“思路 → 详解”顺序展示；`publications` 按 `published_at DESC`。

**4. `POST /api/research/featured-sets/{id}/publish`（200）**

Body（`PublishFeaturedSetRequest`）：`{ "title": "七年级数学期末高频错题", "gradeCode": "grade_7" }`。`title` 为 1～60 字（trim 后），`gradeCode` 必须是标准 `grade_N`（`gradeInfoByCode` 校验），否则 1001；题集不存在 404/1002、已 `rejected` 不能发布 1004。事务内锁题集：

- 同 set/grade 已有有效 publication：只更新标题，返回原 `publicationId`；发布快照不变；
- 无有效 publication：插入新行，`active_publication_key = set_id:grade_code`，`reach_count` 取发布时该年级有效学生数快照，返回新 ID。

置题集 `approved` 并写审核人/时间；已 approved 追加其它年级不重复改审核字段。撤回只置 `active_publication_key = NULL` 和撤回审计字段；撤回后重发新增 publication，不删除旧 read。返回 `{ "publicationId": 12 }`。

**5. `POST /api/research/featured-sets/{id}/reject`（200）**

仅 `pending` 可拒绝，否则 1004；题集不存在 404/1002。写 `review_status='rejected'` + `reviewed_by/reviewed_at`。已拒绝题集新增推荐只增加推荐信号，**不自动回到 pending**；教研员需手动 `reopen`。无响应体。

**6. `POST /api/research/featured-sets/{id}/reopen`（200）**

仅 `rejected` 可重开，否则 1004；题集不存在 404/1002。置回 `pending` 并清空审核字段。无响应体。

**7. `POST /api/research/featured-sets/publications/{id}/withdraw`（200）**

仓储 SQL 守卫 `WHERE id = ? AND withdrawn_at IS NULL` 保证只撤当前有效投递；原子写 `active_publication_key=NULL` + `withdrawn_by/withdrawn_at`。**阅读与作答历史一律保留**；撤回后学生列表/未读数不再可见（1002）。无响应体。

---

## 5. 核心数据流详细设计

以下时序描述将架构 §5 的高层流程细化到端点级别。

### 5.1 主线一课学习完整闭环

```text
学生登录
  │
  ▼
GET /api/progress/students/{id}/overview
  │  ├─ 若上一课/单元有未清零错题
  │  ▼
  │  跳转训练轨错题练习 /student/training/errors
  │  GET /api/training/error-book?subjectId=&from=&to=&type=&kpId=（未清零错题）
  │  POST /api/training/judge（逐题重做；答对即清零 is_cleared=1）
  │  GET /api/practice/uncleared-errors（门禁查询：确认本课之前的错题是否已清）
  │  ▼
  │  错题清零完成（下一课开始时的门禁，不影响上一课已发积分）
  │  （本课积分已在完课瞬间由服务端自动发放：POST /api/progress/update 返回体携带 points，
  │    记账走 Points Service 内部流水；无独立「领取奖励」端点，原 /api/rewards/* 已废弃，见 §4.12）
  │  ▼
  │  解锁下一节点，返回星图
  │
  ▼
GET /api/content/versions/{v}/units/{u}/lessons/{l}/cards
  │  获取本课所有卡片列表
  │  响应含 breadcrumb 字段（如"第2单元 › 第3课"），由服务端 JOIN lessons+units 一次算出，同课所有卡片共享
  ▼
学生浏览卡片（页码 X/N）
  │
  ├─ 点击「上一页」→ 回到上一张卡片（复习，不上报进度）
  ├─ 点击「下一页」→ 进入下一张卡片
  │      │
  │      ▼
  │   POST /api/progress/update（上报当前卡片位置）
  │      │  ├─ 遇到 practice 卡片 → next_unlock_type = 'practice'
  │      │  └─ 到达最后一页 → 自动推进到下一课或标记完成
  │      ▼
  │   最后一张卡片看完
  │      │
  │      ▼
  │   学生点击「开始作业」
  │
  ├─ [可选] 点击「讨论」
  │   ▼
  │   POST /api/conversations（创建主线会话，范围限定 cardId）
  │   POST /api/ai/tutor/stream（流式）
  │   POST /api/conversations/{id}/messages（用户消息写入）
  │   AI 流式响应 → 前端展示
  │   ▼
  │   关闭讨论 → 回到当前卡片继续浏览
  │
  ▼
进入课后作业 → GET /api/assessment/students/{id}/homework
  │
  ▼
GET /api/assessment/homework/{homeworkId}
  │
  ▼
POST /api/assessment/homework/{homeworkId}/submissions（开始作答）
  │
  ▼
逐题作答 → POST /api/assessment/submissions/{sid}/answers
  │  ├─ 不会时：POST .../hint（下一步提示）
  │  └─ 需要讲解：POST .../explain（AI 讲解）
  │
  ▼
POST /api/assessment/homework/{homeworkId}/submissions/{sid}/submit
  │
  ▼
GET /api/assessment/submissions/{sid}/results
  │  ├─ 客观题：本服务按标准答案判分
  │  └─ 主观题：内部调用 AI-Agent GradingCapability，结果一并返回
  │
  ▼
错题写入主线错题本（practice 模块经 `MainErrorBooksRepository` 内部写入；无独立 ErrorBook 服务）
  │
  ▼
本课学习完成 → 立即发放本课积分（§7.13 `mainline_lesson`，完成即给分）；下次进入新课时触发错题清零检查（见流程开头）
```

### 5.2 辅线自由探索与拍照录入

```text
学生进入 P3.1 辅线首页
  │
  ├─ 直接问 AI
  │  ▼
  │  POST /api/conversations（track=auxiliary）
  │  POST /api/ai/tutor/stream（开放范围，不限卡片；mode=auxiliary）
  │
  ├─ 拍照解题 / 输入答疑
  │  ▼
  │  POST /api/files/upload（上传图片/PDF）
  │  ▼
  │  POST /api/refinery/extract（实时提取题目）
  │  GET /api/refinery/tasks/{taskId}（轮询结果）
  │  ▼
  │  第三方 OCR/文档解析 → 结构化题目
  │  ▼
  │  AI-Agent 中枢拆解知识点 + 讲解
  │  ▼
  │  学生确认/编辑后 → 写入主线错题本（source=auxiliary，不参与清零门禁，PRD §7.4）
  │  ▼
  │  可继续进入 P3.4 辅线对话或 P4.2 错题重做
  │
  └─ 浏览知识点
      ▼
      GET /api/content/knowledge-points
      ▼
      选择知识点 → P3.4 辅线对话

若辅线做题做错 → 写入主线错题本（source 不参与门禁计数，不影响主线）
```

### 5.2.1 PDF 上传→提取→SSE 通知时序

```text
前端 POST /api/files/upload (PDF)
  │  返回 { fileId, url, taskId }
  ▼
后端自动启动 MinerU 提取（异步）
  │
  ▼
前端连接 GET /api/refinery/tasks/{taskId}/stream (SSE)
  │  事件: data: {"type":"done"} | data: {"type":"error","message":"..."} | data: [DONE]
  │  超时: 120s
  ▼
提取完成 → 前端 POST /api/ai/tutor/stream
  │  attachments: [{ type: "file", fileId, taskId }]
  ▼
后端 AIService.resolveAttachments:
  │  TXT/MD → readFile UTF-8 string
  │  PDF → extract_tasks.result.markdown + 图片资源
  ▼
文件内容拼入 LLM user message，PDF 图片路由到多模态模型
```

### 5.3 AI 辅导请求处理流

```text
前端 POST /api/ai/tutor/stream（或 POST /api/ai/tutor）
  │
  ▼
API Gateway 鉴权（JWT 校验）
  │
  ▼
AI-Agent 中枢接收请求
  │
  ▼
SafetyGuard 判断：
  │  ├─ 非学习 / 异常输入
  │  │  ▼
  │  │  温和阻断话术返回前端
  │  │  SafetyGuard 写入 safety_alerts（家长端 30s 轮询可见，见 §5.28）
  │  │
  │  └─ 学习相关内容
  │      ▼
  │      ModelRouter 选择模型
  │      ▼
  │      PromptBuilder 组装提示词（主线限定 cardId，辅线开放）
  │      ▼
  │      ContextManager 注入历史上下文（从 ConversationService 加载）
  │      ▼
  │      调用对应大模型 API
  │      ▼
  │      ResponseParser 解析（LaTeX/JSON 结构化）
  │      ▼
  │      流式输出至前端（token 级推送）
  │      ▼
  │      ConversationService 持久化 {用户消息 + AI 回复}
  │      ▼
  │      连续失败 3 次 → FallbackHandler 输出完整解析 + 知识点总结
```

### 5.4 错题升级与变式生成（2026-10-11 实现）

```text
学生在训练轨错题练习重做 → POST /api/training/judge
  │
  ▼
再次做错
  │
  ▼
重做轮收尾 → POST /api/training/bump-error-levels（提升错题级别 L1→L2→…→L5）
  │
  ▼
bump 端点内逐条 fire-and-forget 触发 VariationGeneratorService.generateForErrorItem
（不 await；生成器内部校验：非本人/已清零/孤儿条目/原题下线/空答案/true_false/无 primary
 考点 → 跳过；已有 pending 变式 → 去重跳过）
  │
  ▼
VariationCapability.generate（原题题面+答案+难度、primary 考点、count=2、targetDifficulty=原题难度）
  │
  ▼
AI 生成 1-2 道变式题（换数/换场景/调整条件）
  │
  ▼
轻校验（与补偿套题同口径：题干/答案非空、choice 恰 1 个 isCorrect、answer 与正确项一致）
  │  ├─ 拒绝 / 与原题同文（同 content_hash）→ 丢弃不入库（0 道通过不补偿）
  │  └─ 通过
  │      ▼
  │      questions 表 findOrCreate（source='variation'，options 剥 isCorrect、choice answer
  │      归一为正确项 label）→ variation_questions 落行（validator_passed=1）
  │      ▼
  │      下发：GET /api/training/variations/me（pending 列表）
  │      ▼
  │      作答：POST /api/training/variations/answers（客观题，source='variation' 判题）
  │             POST /api/training/variations/self-assess（主观题自评）
  │      ▼
  │      一次作答即落定（判对判错都写 is_correct+answered_at，答错不重出）
  │
  └─ 口径：纯加练完全隔离——不入错题本、不清零原错题、不发分；
     原错题清零门禁仍只看原题重做做对（§7.4）。
     旧下发端点原 §4.10 `/api/error-book/.../variations` 保持废弃
    （2026-09-20 标废弃，见 §9 v4.6），现由 `/api/training/variations/me` 承担。
```

### 5.5 积分获得与兑换（§7.13，原「奖励领取与兑现」已废弃重写）

```text
学生端：业务动作触发发分（无独立领取端点）
  │
  ▼
完课 / 交卷 / 专项作答等业务动作在服务端自动记积分流水
（每日上限不发分但任务照常完成，轻反馈「今日该任务积分已达上限」）
  │
  ▼
学生端只读：
GET /api/points/me（余额 + 段位）
GET /api/points/me/ledger（流水，分页）
GET /api/points/me/rules（家长配置的档位，学生开练只能从中选）
GET /api/points/me/rewards（奖励册：家长配的奖励目录 + affordable/levelOk）
GET /api/points/levels（静态 9 档段位表）
  │
  ▼
家长端（P6.7 积分与奖励）：
GET  /api/parent/students/{id}/points（余额 + 段位概览）
GET/PUT /api/parent/students/{id}/points/rules（分值/每日上限/启用档位，改完即时生效）
GET  /api/parent/students/{id}/points/ledger（家长视角流水）
GET/PUT /api/parent/students/{id}/reward-catalog（自配奖励：积分价 + 段位门槛 + 上/下架）
  │
  ▼
兑换（家长端操作，学生端只读）：
POST /api/parent/students/{id}/points/redeem
  │   输入积分数，金额按汇率推导（默认 20 分 = 1 元，汇率家长可配）
  │   单事务：写兑换单 + 记负流水 + 扣可用余额
  │   余额不足 / 未达段位门槛 / 奖励下架 / 兑换关闭 → 分别拒绝（3001-3004）
  ▼
GET   /api/parent/students/{id}/redemptions（兑换单历史，分页）
PATCH /api/parent/redemptions/{id}（更新兑换单状态；本期兑换不可撤销，状态位为将来预留）
```

> 原 §5.5 描述的 `/api/rewards/*` 领取/兑现流程已随 §4.12 一并废弃（2026-09-29，从未实现）。

### 5.6 订阅购买与续费（实现态，2026-09-30）

> 本节为**实现态**重写（订阅收费已实现，`modules/billing`）。原稿里的优惠码（`coupons/apply`）、`orders/{orderId}/pay`、「订阅到期站内信提醒」均未实现——支付凭证（二维码）由**下单后的订单详情轮询**取得，「续费」与购买是**同一条链路**（再下一单），无独立 renew 端点。

**购买 / 续费主链路**：

```text
家长端订阅中心 /parent/subscription（UX P7.1）
  │
  ├─ 首屏：GET /api/quota/subscription + GET /api/quota/plans + GET /api/quota/usage
  │  （状态卡三态：生效中（绿）/ 即将到期 ≤7 天（黄）/ 已过期（红）+ 倒计时）
  ▼
POST /api/billing/orders  {planCode, channel: wechat|alipay}   → 201 OrderView
  │  ├─ 已有 pending 单：同套餐同渠道 → 复用返回；不同 → 400/2002（前端展开订单历史引导取消）
  │  ├─ 渠道下单失败 → 503/2003（订单留 pending，可取消重下）
  │  └─ 事务内 expireStale() 惰性翻转超时 pending 单（TTL 2h）
  ▼
支付弹层（paying）：每 3s 轮询 GET /api/billing/orders/{orderNo} 取 qrContent 画二维码
  │  （redirectUrl 非空时改「跳转支付宝支付」按钮，本批恒 null）
  │
  ▼
家长扫码支付 → 渠道服务器异步回调
POST /api/billing/callback/{channel}（免 JWT，@HttpCode(200)，@Res 裸应答）
  │  ├─ 四道闸：验签（微信时间戳 ±300s / 支付宝 app_id 比对）→ 找单+串单校验 → 金额比对 → 状态机
  │  ├─ 入账 finalizePaidOrder 单事务：markPaidTx 条件更新（0 行=并发已入账→ROLLBACK 'duplicate'）
  │  │   + renewWithinTx 家庭订阅顺延（有效期内顺延不吞天数、过期从 now 起算），同生共死
  │  ├─ 应答：微信 200 {"code":"SUCCESS"} / 500 {"code":"FAIL"}；支付宝 200 纯文本 success/failure
  │  └─ 幂等：trade_no UNIQUE + 已 paid 直接 success；金额不符不入账（logger.warn 留痕人工介入）
  │
  ▼
弹层轮询查到 paymentStatus=paid → 重拉 GET /api/quota/subscription → success 视图（展示新到期时间，3s 自动回 ready）
```

**confirm-paid 兜底分支**（支付已完成但回调未到/家长等不及）：

```text
弹层 [我已付款] → POST /api/billing/orders/{orderNo}/confirm-paid
  ├─ 服务端主动向渠道查单：已支付 → 汇入同一 finalizePaidOrder 事务入账
  │    → 200 {orderNo, paymentStatus:'paid', currentPeriodEnd}（从订阅状态视图补齐）
  ├─ 渠道未确认（或查单金额不符）→ 400/2004，弹层留在原地可再试
  └─ 与回调并发：谁先到谁入账，后到的走 'duplicate' 幂等，订阅只续一次
```

**admin 人工兜底**：线下收款后 `POST /api/admin/billing/orders/{orderNo}/mark-paid`（幂等；`trade_no='manual-{orderNo}'`；返回不含 currentPeriodEnd，见 §4.17）。三个入账入口（回调 / confirm-paid / mark-paid）互为幂等兜底。

**门禁联动**：学生端 `SubscriptionGuard`（全局）在订阅过期时拒绝一切学生端点（403/2001，豁免清单见 §4.14 门禁注）；前端 `api.ts` 收 2001 统一跳 `/student/locked` 锁定页（读豁免端点 `GET /api/quota/subscription` 展示状态），家长端侧栏/顶栏提示条惰性展示「即将到期/已过期」。续期入账成功后学生下一次请求自然放行，无需任何「解锁」操作。

### 5.7 手写/主观题提交与 AI 按步骤给分流

```text
学生在作业/考试中遇到主观题/手写题
  │
  ▼
先上传手写图片 → POST /api/files/upload → 返回 fileId
  │
  ▼
POST /api/assessment/submissions/{sid}/answers
  │  请求体包含：answerText、attachmentFileIds
  │
  ▼
Assessment Service 接收答案
  │  ├─ 客观题（有标准答案）：直接判分，不走 AI
  │  │
  │  └─ 主观题 / 无标准答案客观题
  │      ▼
  │      内部调用 AI-Agent GradingCapability
  │      POST /api/ai/grade（内部调用，不对前端暴露独立端点）
  │      ▼
  │      按步骤给分 + 总评反馈
  │      ▼
  │      结果写入 answers 表
  │      ▼
  │      前端 GET /api/assessment/submissions/{sid}/results 获取批改结果
```

### 5.8 学情报告生成与展示（实时聚合，不落库）

```text
触发时机：家长打开学情报告页，或切换周报/月报
  │
  ▼
GET /api/parent/students/{studentId}/reports?period=weekly|monthly
  │
  ▼
ReportService 实时聚合（不落库、不调 LLM）：
  │  - ParentInsightsRepository：活跃度 / 正确率 / 自评 / 错题统计 / 趋势 / 考试
  │  - ProgressService.getStarMap（仅仪表盘用）
  │  - 窗口口径 = 近 7 天（weekly）/ 近 30 天（monthly）
  │
  ▼
直接返回结构化报告，家长端渲染图表
```

> **口径注**：正确率合并 `practice_results`（`method IN ('exact','ai')`，排除 `unanswered` / `self_assess`）与 `exam_answers`（`is_correct IS NOT NULL`）两源；`weakPoints` 是**错题数代理**（按未清零错题数排序，`student_knowledge_mastery` 全仓零写入），映射不到知识点的错题由 `weakPointsUncoveredCount` 兜住。无数据返回 200 + 空数组 / `rate: null`，不是 404。
>
> **整卷/选题口径（2026-12-20）**：家长端考试场次（dashboard `subjects[].examCount`、reports `stats.examCount`）、考试史（`exams`）、学科考试正确率与趋势中的考试部分**只统计 `exam_sessions.scope_key='full'`**（旧行默认 full）；选题测试不计入考试场次/正确率/趋势，但错题仍进错题本、交卷仍计入活跃度（`exam_sessions.submitted_at` 的时间戳并集不加 scope 过滤）。
>
> **后续迭代**：`learning_reports` 表本期**未使用**；AI 生成报告文本（`POST /api/ai/report` + `AnalyticsCapability` 的 `analysis` 场景，形状见 `ReportContent`）留作后续迭代，届时可复用本批的聚合 service。该端点的阶段标记（§4.14 仍记 MVP）将另行调整。

### 5.9 课堂练习判对错

```text
学生在主线课程浏览到 practice 卡片（card_type='practice'）
  │
  ▼
前端读取 cards.content_metadata.questions[].text 渲染题面
  │  ├─ content_metadata.needs_fallback=true -> 前端正则兜底切题（LLM 抽题校验失败）
  │  └─ content_metadata.intro -> 题前说明（可选）
  │
  ▼
学生提交答案 -> POST /api/practice/judge
  │  请求体：{cardId, lessonId, subjectId, questionText, studentAnswer}
  │
  ▼
Practice Service 计算 contentHash -> questionsRepo.findByContentHash
  │
  ├─ 路由 1：题库命中 + 客观题（choice/multi_choice/true_false/fill_blank）
  │  ▼
  │  exact 答案比对（options.isCorrect 优先，退化为归一化字符串相等）
  │  method='exact'，答错 analysis 返回标准答案
  │
  └─ 路由 2：题库命中主观题（short_answer/proof 及数学综合题四类）或未命中
     ▼
     AI JudgmentCapability.judge（questionType: proof/calculation）
     ▼
     ├─ 成功：method='ai'，返回 {isCorrect, analysis, errorType}
     └─ 失败：HTTP 503 code=5001（不写错题本，前端可重试）
  │
  ▼
判题结果分支（isCorrect）
  │
  ├─ 答错（!isCorrect）-> 写入主线错题本（find-or-create，避免重复答错堆积）
  │  │  ├─ 题库未命中 -> QuestionStructuringCapability.structure
  │  │  │  ├─ quality != poor && content 非空 -> questionsRepo.findOrCreate（含 content_hash 去重）
  │  │  │  │  └─ question_id = 新建/已有 question.id
  │  │  │  └─ quality == poor || structure 失败 -> question_id = NULL
  │  │  ▼
  │  │  mainErrorRepo.findUnclearedByStudentQuestion(student_id, question_id, cardId, questionText)
  │  │  ├─ 命中既有未清错题 -> 复用 errorBookId（不重复 create）
  │  │  └─ 未命中 -> mainErrorRepo.create({student_id, subject_id, question_id, source:'practice',
  │  │       source_ref_id:cardId, lesson_id, wrong_answer_text: question_id===NULL ? questionText : NULL})
  │  │       （孤儿题补偿：若刚创建了 question 但 create 失败，回滚删除 question）
  │  │
  └─ 答对（isCorrect）-> mainErrorRepo.clearUnclearedByStudentQuestion(student_id, question_id, cardId, questionText)
     │  把该题所有未清错题记录 is_cleared=1（不限 source，影响跨课门禁计数；best-effort，失败不阻断）
     │
     ▼
对/错都 upsert practice_results（best-effort；UNIQUE student_id+card_id+question_n，单题重做覆盖该行）
  │  字段：student_id, subject_id, card_id, lesson_id, question_id, question_n, question_text,
  │        student_answer, is_correct, method, analysis（仅错题）, error_type
  │
  ▼
响应返回前端：{questionId, isCorrect, method, analysis, errorType, errorBookId}
  │  ├─ isCorrect=true -> 前端展示正确反馈；该题未清错题记录已清零
  │  └─ isCorrect=false -> 前端展示解析，错题进入主线错题本（下次进入新课触发清零检查）
```

### 5.10 课堂练习提示（AI 生成 + Card 级缓存）

```text
学生在 practice 卡片答题前点「提示」
  │
  ▼
前端先查 session 缓存（practiceStore.hints[q.n]）命中 -> 直接展示，不请求后端
  │  └─ 未命中 -> POST /api/practice/hint
  │     请求体：{cardId, lessonId, subjectId, questionText}
  │
  ▼
Practice Service.getHint -> cardsRepo.findHintsById(cardId)
  │  读取 cards.hints（JSON：{ "<题目文本>": "<提示文本>" }）
  │
  ├─ 命中（hints[questionText] 存在）
  │  ▼
  │  直接返回 { hint, cached: true }（不调 AI）
  │
  └─ 未命中
     ▼
     AI HintCapability.generate（scene='hint'，分步关键步骤提示，仍不直接给最终答案）
     ▼
     ├─ 成功：cardsRepo.upsertHint(cardId, questionText, hint) 写回 cards.hints
     │        返回 { hint, cached: false }
     └─ 失败：HTTP 503 code=5001（不写缓存，前端降级显示静态文案，不阻断答题）
  │
  ▼
前端 setHint(n, hint) 写入 session 缓存，用 ReactMarkdown+KaTeX 渲染提示（含 $...$ 公式）
  │  └─ 同题再次点提示 -> 命中 session 缓存，免请求
```

> 缓存是 Card 级共享（不分学生）：同一题对所有人都用同一提示，最大化省 AI。
> key = 题目文本（即「题目标题」），与 judge 流程传的 questionText 一致，自洽。

---

### 5.11 课堂练习「让 AI 讲一讲」（苏格拉底讨论）

```text
学生在 practice 卡片答题前点「让 AI 讲一讲」
  │
  ▼
前端检查 session 缓存（practiceStore.discussDialogues[questionText]）
  │
  ├─ 命中（已缓存 dialogueId）-> 续接：GET /api/conversations/{dialogueId}/messages 拉历史
  │
  └─ 未命中 -> POST /api/practice/discuss
     请求体：{cardId, lessonId, subjectId, questionText}
     │
     ▼
     Practice Service.startDiscuss
     ├─ ① questionsRepo.findByContentHash(questionText) -> questionId（未命中 null，不调 AI）
     ├─ ② mainErrorRepo.findUnclearedByStudentQuestion(...) 幂等查
     │     ├─ 已有未清除记录 -> 复用 errorBookId，不重复插入
     │     └─ 无 -> mainErrorRepo.create(source='discuss', source_ref_id=cardId, ...)
     └─ ③ **B方案：对话也 find-or-create**
           main_error_books.dialogue_id 为空/失效 -> conversationsService.create(track='mainline', cardId) 新建并回写 dialogue_id
           main_error_books.dialogue_id 仍可用 -> 复用同一对话（跨刷新/跨设备续接）
     ▼
     返回 { dialogueId, errorBookId, questionId }
  │
  ▼
前端缓存 dialogueId（practiceStore.discussDialogues[questionText]），自动发种子消息
  │  种子：「我想请你带我思考这道题：…请用提问的方式一步步启发我找到思路。」
  │  ⚠️ 避开 giveUpKeywords（不会/不懂/不知道…），否则首轮触发兜底直接给答案
  │
  ▼
POST /api/ai/tutor/stream（mode=mainline, dialogueId, message）-> SSE 流式
  │  TutoringCapability 据 card_id 解析 cardContent 限定范围（mainline.md 苏格拉底式）
  │  3 次失败/放弃 -> 兜底给完整解析
  ▼
前端 ReactMarkdown+KaTeX 渲染（含 $...$ 公式），支持多轮追问、停止、放大/缩小抽屉
```

> 讨论范围 = 该卡片 content（card_id 解析）；种子消息携带当前题面让 AI 聚焦。
> 错题本记录无论后续答对答错都保留（清除门禁尚未实现，`markCleared` 暂无调用方）。
> 抽屉仅手动关闭（开/关/放大），不自动收起--多轮对话需稳定展示。

### 5.12 卡片级「思辨答疑」（苏格拉底讨论）

```text
学生在非 practice 知识卡片上点「思辨答疑」
  │
  ▼
前端检查 session 缓存（practiceStore.discussDialogues[`card:${cardId}`]）
  │
  ├─ 命中（已缓存 dialogueId）-> 续接：GET /api/conversations/{dialogueId}/messages 拉历史
  │
  └─ 未命中 -> POST /api/practice/discuss-card
     请求体：{cardId, lessonId, subjectId}
     │
     ▼
     Practice Service.startCardDiscuss
     └─ conversationsService.findOrCreateMainlineByCard(studentId, cardId)
        按 (student_id, card_id, track='mainline') 查最近可用对话：
        ├─ 命中 -> 复用 dialogueId（跨刷新/跨设备续接同一讨论线）
        └─ 未命中 -> conversationsService.create(track='mainline', cardId) 新建
     ▼
     返回 { dialogueId }
  │
  ▼
前端缓存 dialogueId（practiceStore.setDiscussDialogue），自动发种子消息
  │  种子：「我想和你一起讨论这张卡片里的知识。请用提问的方式带我梳理其中的关键内容。」
  │  同样避开 giveUpKeywords
  │
  ▼
POST /api/ai/tutor/stream（mode=mainline, dialogueId, message）-> SSE 流式
  │  TutoringCapability 据 card_id 解析 cardContent 限定范围（整张卡片）
  │  3 次失败/放弃 -> 兜底给完整解析
  ▼
前端 ReactMarkdown+KaTeX 渲染（含 $...$ 公式），支持多轮追问、停止、放大/缩小抽屉
  │  抽屉宽度限定在右侧主内容区：缩小约 45%，放大封顶约 70%，不覆盖左侧阶段栏
```

> 与题目级区别：scope=整张卡片（非某题）；**不入错题本**（讨论知识非题目）；
> 续接锚 = `(student_id, card_id, track='mainline')` 而非 `error_book.dialogue_id`。

---

### 5.13 错题清零门禁（进每节课前清空错题本所有未清题）

```text
CourseDetailPage 加载（fetchData，带 subjectId）
  │
  ▼
GET /api/practice/uncleared-errors?subjectId={subjectId}&lessonId={lessonId}
  │  JWT -> 取 studentId；lessonId 可选（课程详情页传入当前课 id）
  ▼
PracticeService.getUnclearedErrorDetails(studentId, subjectId, currentLessonId?)
  └─ MainErrorBooksRepository.findUnclearedPracticeByStudentSubject(studentId, subjectId)
       查 main_error_books：student_id + subject_id + source='practice' + is_cleared=0
       LEFT JOIN questions 补全题面（COALESCE(q.content, wrong_answer_text)）
       按 (cardId, questionN) 去重保留最早一条（并发判题/题面变体产生的重复行）
       service 层课时过滤：currentLessonId 非空时只保留 lesson_id < currentLessonId
       （星图同款 id 数值序）——本课练习刚产生的错题不触发清零门禁，
       留待进入下一课时再清；lesson_id null 的孤儿历史行保守保留
  ▼
返回 { errors: [...] }（计数 = errors.length）
  │
  ▼
前端阶段栏 + 主内容区：
  errors.length > 0 -> 阶段栏显示「错题清零 / 有 N 道错题未清」；主内容区渲染 CleanupPhase
  errors.length = 0 -> 走正常卡片学习
  │
  ▼
CleanupPhase 逐题作答 -> 复用 POST /api/practice/judge 判题
  ├─ 答对 -> judge 内 clearUnclearedByStudentQuestion 清掉该题未清记录
  └─ 答错 -> find-or-create 保留错题本记录
  全部判完 -> 仍错的调 POST /api/practice/bump-error-levels 递增 level -> 庆祝/对错表 -> 开始学习
```

### 5.14 课堂练习结果持久化与 reset

```text
进 practice 卡 / 刷新 / 跨设备登录
  │
  ▼
前端 GET /api/practice/results?cardId=
  │  JWT -> 取 studentId
  │  响应：[{questionN, questionText, studentAnswer, isCorrect, method, analysis, errorType}]
  ▼
PracticeService.getResults -> PracticeResultsRepository.findByStudentCard
  └─ practiceStore.loadResults 填充 answers -> 题块显示 ✓/✗（analysis 供题解展示）
  │
  ▼
单题重做 -> POST /api/practice/judge（带 questionN）
  └─ ON DUPLICATE KEY UPDATE 覆盖该题行（UNIQUE student_id+card_id+question_n）
  │
  ▼
重置本卡：DELETE /api/practice/results?cardId= -> deleteByStudentCard + 前端 reset()
清空本课：DELETE /api/practice/results?lessonId= -> deleteByStudentLesson + 前端 reset()
  └─ reset 只删 practice_results，不碰 main_error_books（与错题本解耦）
```

### 5.15 错题练习（训练模块）

```text
训练入口（TrainingSubjectPage）-> 错题练习
  │
  ▼
ErrorPracticePage 加载 -> GET /api/training/error-book?subjectId={subjectId}
  │  JWT -> 取 studentId；可选筛选 from/to（时间范围）/ type（题型）/ kpId（知识点）
  ▼
TrainingService.getErrorBookEntries
  └─ MainErrorBooksRepository.findErrorBookEntries(studentId, subjectId, filters)
       查 main_error_books：student_id + subject_id + is_cleared=0
       LEFT JOIN questions 补题面（COALESCE(q.content, wrong_answer_text)）+ 题型过滤
       kpId 过滤走 EXISTS question_knowledge_points
       同一错题挂多 KP 出多行 -> service 层按 errorBookId 聚合 kpIds
  ▼
返回 [{errorBookId, questionId, questionText, type, level, createdAt, kpIds}]
  │
  ▼
ErrorPracticeRunPage 逐题作答 -> POST /api/training/judge（source='error_practice'）
  ├─ 客观题 -> exact 比对；主观题（fill_blank 不等/short_answer/proof/数学综合题四类）-> AI 判定
  ├─ 答错 -> find-or-create 写 main_error_books（source='error_practice'）
  └─ 答对 -> clearUnclearedByStudentQuestionId 清该题所有未清记录（不限 source）
  答题前点「提示」-> POST /api/training/hint {questionId}
  └─ question_hints 缓存 + questions.approach（都有则合并展示，只有其一直接返回）；两者都空才 AI 生成分步提示 + 同时写回两处
  全部判完 -> 仍错的调 POST /api/training/bump-error-levels 递增 level
```

### 5.16 专项练习（训练模块）

```text
训练入口（TrainingSubjectPage）-> 专项练习
  │
  ▼
TargetedConfigPage 加载 -> GET /api/training/knowledge-points?subjectId={subjectId}
  └─ KnowledgePointsRepository.findBySubject 平铺列表，前端按 parentKpId 组树
  ▼
选知识点 + 题型（可选）+ 题数 -> POST /api/training/targeted/start
  │  请求体 {subjectId, kpId|category+model, type, count}；count 1-20（KP 模式）/ 家长已开档位且 ≤ 题池（模型模式），type 白名单或 null
  ▼
TrainingService.startTargetedPractice
  └─ QuestionsRepository.findRandomByKpAndType(subjectId, kpId, type?, count)
       按 question_knowledge_points 关联 + 可选题型抽题（is_active=1；
       choice/true_false 且 answer 为空的坏数据不进题单）
       2026-11-25：未做过的优先（池内 RAND()），全做过后按最后作答时间从久到新补；
       做过判定 = 专项/考试已判 + 主线非 method='unanswered'，三处合并取 MAX(judged_at/created_at)
  ▼
返回 {questions: [{questionId, text, type, options, materialText, materialUrl}]}（白名单序列化，answer/explanation 剥离；materialText 只放题中素材、materialUrl 为文章 Markdown 相对地址，无文章为 null）
  └─ 抽不到题返回空数组（前端判空显示提示）
  │
  ▼
TargetedRunPage 逐题作答 -> POST /api/training/judge（source='targeted'）
  ├─ 答错 -> find-or-create 写 main_error_books（source='targeted'）
  └─ 答对 -> 清该题所有未清记录（与错题本清零语义一致）
  答题前点「提示」-> POST /api/training/hint（题级缓存同 6.15）
  （专项练习无 bump-error-levels：新错题首轮作答，无「重做仍错」语义）
```

**模型专项（30 个有题模型，2026-11-15）**：专项页切到「中考模型」→ `GET /api/training/model-specials?subjectId=1` 取白名单与各模型可练数（按大类分组）→ 下拉选模型 → 选家长已开档位（≤ 题池；默认 3）→ `POST /api/training/targeted/start` 传 `{category, model, type:null, count}` → 服务端 JOIN `question_model_tags`（confidence>=0.70）+ 排除隐藏/空答案 + 倍长中线 `q.id ASC` / 其他 `RAND()` → 建 `training_sessions`（`task_code='math_targeted'`, `ref_type='model'`）→ 复用 `TargetedRunPage` 判题/发分。练习记录标题由 handoff `title` 落为模型名（如「倍长中线」）。

**试卷题号（2026-11-18，2026-12-06 增加考试阶段）**：专项页切到「试卷题号」→ `GET /api/training/paper-positions?subjectId={1|2|3|4|5|9}` 取年级/学期/考试阶段选项。每个年级学期包含「全部」及实际有题的具体阶段（期中/期末/模拟一/模拟二/零模）；选年级+学期+考试阶段后再取 1..N 题号清单（每题带 `total`=可练数 / 错题数 / 未做数）→ 选题号与家长已开档位（≤可练数）→ `POST /api/training/targeted/start` 传 `{grade, semester, examType, paperQuestionNo, type:null, count}` → 三个抽题池均按 `exam_papers.exam_type` 过滤，依次取从未做过的、未清错题（level 降序、同级别最近入本在前）、做过里最久没碰的，每池只补足剩余题数；仍不足 400 → 建 `training_sessions`（对应学科 *_targeted，`ref_type='paper_position'`, `ref_id=题号`）→ 复用 `TargetedRunPage`。练习标题在具体阶段下显示「初三上学期 · 期末 · 第24题」；选择「全部」时不显示阶段。

#### 5.16.1 专项训练选题排除已标记题

```text
学生开专项练习 -> POST /api/training/targeted/start（JWT studentId 透传）
  -> QuestionsRepository.findRandomByKpAndType(studentId, ...)
  -> LEFT JOIN student_hidden_questions shq ON shq.student_id=? WHERE shq.id IS NULL
  -> 排除该生已标记不再展示的题，未做优先（池内 RAND()）/ 做过按最后作答时间升序 LIMIT count
题池排除后为空 -> 返回 { questions: [] }，前端 emptyHint 提示「可在清单页重置」
```

**约束**：仅 `targeted/start` 选题路径受影响；**主线练习/错题重做/考试不动**（不复用此排除逻辑）。标记维度是 `student_id + question_id` 全局排除，不分知识点——同题挂多 KP 时，标记一次即对所有 KP 的专项抽题都排除。

### 5.16.2 数学 / 语文 / 物理 / 道法真题卷分段练习（2026-12-02；2026-12-24 起开放道法；2026-12-26 起开放语文）

```text
数学/语文/物理/道法试卷列表 -> GET /api/training/paper-practice/status?subjectId={1|2|4|9}
  └─ 返回各卷最近一次分段练习状态，列表显示「已完成 12/43」或「已完成」
  ▼
试卷准备页/弹层选「分段练习」+ 每次 1/2/3 题
  -> POST /api/training/paper-practice/start {paperId,batchSize}
  ├─ 有未完成会话：复用并更新 paper_batch_size
  └─ 无未完成会话：创建 math_paper_practice / chinese_paper_practice / physics_paper_practice / politics_paper_practice 会话
  ▼
PaperPracticeRunPage -> GET /api/training/paper-practice/sessions/{id}
  ├─ 加载当前可考题（paper_questions.in_exam=1 + questions.is_active=1）
  ├─ 按 question_no 分组；同题全部 sub_no 整组进入同一批
  ├─ 从第一组未完成题开始，取 batchSize 个题号组；返回 defaultDurationMinutes（题型默认累加）
  ├─ 开始前学生可改本组分钟数 -> POST /groups/start {durationMinutes?}
  ├─ 计时中：activeGroup(deadlineAt/remainingSeconds) + 当前组题 + activeRecords（刷新恢复）
  ├─ 到点自动交组：未作答记 not_answered/unanswered，返回 groupResult(timedOut=true)
  └─ 进度只按题号组计；自评 default_incorrect 不算完成
  ▼
逐题提交 -> POST /api/training/judge
  ├─ source='paper_practice' + sessionUid
  ├─ 服务端校验会话归属 / module / paper_id / subjectId / questionId 属于该卷且在当前组
  ├─ 未开始本组或本组已超时拒绝作答（超时 409/4102 并自动交组）
  ├─ 客观题 exact；物理/道法/语文主观题沿用 self_assess 默认错 + 确认状态机
  ├─ 答错写 main_error_books(source='paper_practice', source_ref_id=会话 id)
  └─ 无参考答案题提交后 method='unanswered'，不计对错、不入错题本，但算已提交
  ▼
本组完成或超时 -> 前端显示本组结果（超时未作答题标「未作答」，可看参考答案/解析）
  ├─ POST /groups/complete {questionIds} -> 写一条 paper_practice_batch_records（幂等）并清空当前组
  ├─ 「继续下一组」-> GET session，取下一条未完成题号组（再次展示开始前时长确认）
  └─ 「今天到这里」-> 返回试卷列表；下次仍从第一道未完成题继续
  ▼
所有题号组完成 -> POST /api/training/paper-practice/sessions/{id}/complete
  ├─ 未全部完成 409/1001
  ├─ 置 completed_at，按 subject 发 math_paper / cn_paper / physics_paper / politics_paper
  └─ dedupeKey=paper-practice:<studentId>:<paperId>，同一学生同一张卷只发一次
```

**与限时考试隔离**：本流程不创建 `exam_sessions`；按组计时状态写
`special_practice_sessions.paper_group_question_ids/paper_group_deadline_at/paper_group_timed_out_at`，
原 `/student/training/exam/run/:sessionId` 的整卷模拟行为完全不变。

### 5.16.3 按题型专项（2026-12-08）

选题方式：勾选多张试卷 + 多个题型 → 服务端把同类题合并成一条题单 → 前端按 1/3/5/全部 分组推进 → 整单完成发一次分。
题池谓词、排序、去重、300 上限、积分档位映射见 spec `docs/superpowers/specs/2026-12-08-paper-type-targeted-practice-design.md` §4。
分组只是前端展示切分；服务端题单、判题、`special_practice_sessions.question_count`、练习记录都是整单口径，不按组写入。

### 5.17 真题考试（考试模块）

```text
考试入口（试卷列表页）-> GET /api/exams/papers?subjectId={subjectId}
  └─ 可选筛选 year/district/examType/gradeBand；列表仅试卷元数据（不含题目）
  ▼
选卷 -> GET /api/exams/papers/{id}
  └─ 题目元数据 + 推荐时长 durationMinutes + subjectId（白名单：无 answer/explanation）
     只含 paper_questions.in_exam=1 的题；每题带 materialText（题中素材）与 materialUrl（语文文章 Markdown 相对地址，无文章为 null）
     2026-12-20 起题项带 hasAnswer（仅详情下发，供选题列表标「不计分」）
     数学/物理进入试卷准备页（全卷模拟 / 分段练习 / 选题测试）；语文/道法进入准备页（全卷模拟 / 分段练习，无选题测试）；其他学科保持时长弹层
  ▼
准备页并行/续做发现 -> GET /api/exams/sessions/in-progress?paperId={id}
  └─ 返回未过期进行中会话（整卷在前、选题按 started_at DESC）；已过期不返回、不触发收卷
  ▼
开考/续考 -> POST /api/exams/sessions {paperId, durationMinutes, judgeConsent?, questionNos?, finishInProgress?}
  ├─ 整卷（questionNos 缺省或 null）：durationMinutes 10-300 整数（非法 400）；试卷不存在 404
  ├─ 选题（questionNos 非空正整数数组，仅数学/物理）：
  │    durationMinutes 5-180 整数（非法 400）；题号须全部存在于该卷可考题（否则 400）
  │    按题号展开同题号全部小问为 question_ids，scope_key='selected:<升序题号逗号拼接>'（>512 字符 400）
  │    存在其他未过期进行中选题且未传 finishInProgress → 409 code=4104（需确认）；finishInProgress=true 先把进行中选题逐条 finalizeSession 提前交卷再新建；只有已过期行则懒收卷后新建
  ├─ 按 student_id + paper_id + in_progress + scope_key 续考（deadline 不变，不重置时长）
  │    整卷/选题、不同选题组合互不续用；命中的续考会话已超时则先自动收卷并返回 status='submitted'
  └─ 否则新建（deadline = now + duration）
  返回 {sessionId, paperId, scope, questionNos?, paperTitle, deadlineAt, remainingSeconds, questions}
  │
  ▼
准备页续考（选题）：按 in-progress 条目的 durationMinutes/questionNos 重新 POST /sessions
  └─ 同 scope_key 续用既有会话（deadline 不变）；若返回 status='submitted' 直接转结果页
准备页重开选题：有进行中选题时先弹确认（放弃并开始新测试 → POST /sessions 带 finishInProgress=true；继续原测试 → 不带 flag 续考）；服务端 4104 时重拉 in-progress 或有则弹确认、为空则不带 flag 重试一次
  │
  ▼
考试进行页逐题作答 -> POST /api/exams/sessions/{id}/answers {questionId, answerText}
  ├─ 按 JudgeModeService 会话模式分流（2026-12-13；本地 → 已同意云端 → 结果页自评）
  │    mode='self_assess'：仅 short_answer/proof（及数学综合题四类）不判题，落 is_correct=NULL + method='self_assess'
  │      （结果页对照参考答案自评）；fill_blank/calculation 仍进 JudgeCore：相等 exact、不等 self_assess
  │    mode='local'|'cloud'：任意学科非客观题都可调用 JudgmentCapability（按学科 Prompt，judgment per-scene 90s）
  │    主线 judgeForPractice 不受影响：仍只跑数学、按 JUDGE_SUBJECTIVE_MODE 分流
  ├─ 先保存在途行并立即响应，服务端后台走 JudgeCore（source='exam', sourceRefId=sessionId）
  │    客观题/多选 exact 即返
  ├─ 后台判题结果回填同一 exam_answers 行（is_correct 0|1 / method / analysis / errorType）
  ├─ 答错 -> JudgeCore 写 main_error_books（source='exam'，与练习同语义）
  ├─ 模型不可用/判题失败 -> 降级 self_assess（非客观题不再作为在途行补判）；
  │    exact 类型交卷补判仍落 method='failed' 并按错入错题本
  ├─ 同题重交 -> 只有最新提交的后台结果允许回填，旧请求迟到丢弃
  └─ 响应 {saved:true}——白名单不回传对错（考试防作弊：对错只在 results 出现）
     超时点提交 -> deadline 后 30s 宽限期内仍按正常保存（供到点自动交卷的补交请求使用）；
     超过宽限期 -> 服务端先自动收卷再 409（code=4102）
     已交卷再提交 -> 409（code=4101）
  │
  ▼
断线刷新 -> GET /api/exams/sessions/{id} 恢复
  └─ 返回 paperTitle + deadlineAt（服务端权威截止时间）+ answered（只含 answerText，判题字段剥离）
     前端每次按 deadlineAt 反推剩余时间，并在 visibilitychange/focus/pageshow 重算
     超时的 in_progress 会话
     被自动收卷后返回 status='submitted'、remainingSeconds=0
  │
  ▼
交卷 -> POST /api/exams/sessions/{id}/submit（幂等：已交卷直接重算汇总返回）
  ├─ 前端到点自动交卷：倒计时归零先把回答区当前尚未提交的答案按「提交」同路径补交（空答案/图片上传中跳过），
  │   保存完成后再调本接口收卷（补交失败不阻断收卷；重试交卷同入口再补交一次）
  └─ 先等待本场考试在途后台判题完成
     finalize 分支（手动交卷与超时自动收卷共用，按优先级）：
       ① 无参考答案（questions.answer 为空，任何科目）-> is_correct=NULL + score=NULL
          + method='no_standard_answer'：不判、不计、不写 main_error_books、不要求自评
          （英语 974 卷 35 题全无答案，2026-11-24 用户裁决；有作答文本也保留 answerText）；
          统计时从 totalCount / accuracy 分母剔除，单列 unscoredCount
       ② mode='self_assess' 时 short_answer/proof（及数学综合题四类）：无论是否作答落 self_assess
          （不判错、不入本）；fill_blank/calculation 仍补判归一化判等（相等 exact、不等才 self_assess）
       ③ 未作答 -> 客观题直接判错（method='unanswered'）+ 写 main_error_books
       ④ 在途（有作答、is_correct NULL）-> JudgeCore 补判；客观题失败按错计
          （method='failed'）仍入题本，非客观题失败降级 self_assess（不按错计，2026-12-13）
       ⑤ 已判题 -> 跳过
       发分：按学科取 taskCode —— 数学 math_paper / 语文 cn_paper / 物理 physics_paper
                 / 化学 chemistry_paper / 道法 politics_paper / 英语 en_paper（dedupeKey=paper:<sessionId>）
                **选题测试（scope='selected'）不发任何积分**（points 键缺省，不调 awardPaperPoints）
     markSubmitted + 汇总 {paperId, scope, questionNos?, correctCount, totalCount(有效题数), accuracy,
                           objectiveCount, subjectiveCount, partialCount, unscoredCount}
     所有取题路径统一走 loadSessionQuestions；question_ids 解析失败/空交集 → 500 + logger.error
     exam_submitted 埋点 props：{paperId, scope}；选题另带 selectedQuestionCount（原卷题号组数）
  │
  ▼
结果页 -> GET /api/exams/sessions/{id}/results（in_progress 409/code=4103）
  └─ 逐题对错（isCorrect 0|1）+ method + hasStandardAnswer + answerText/analysis/explanation
     + materialText（题中素材）/materialUrl（文章 Markdown 相对地址，无文章为 null）
     选题会话先按当前范围过滤答案行（只返回选中题）；范围异常同样 500
     无参考答案题：isCorrect=null、hasStandardAnswer=false、needsSelfAssessment=false，
     前端显示「无参考答案 · 不计分」，不渲染自评按钮、不进「未自评」横幅
  │
  ▼
下游口径：
  ├─ 家长端考试场次/考试史/学科正确率与趋势只统计 scope_key='full'；活跃时间仍含选题交卷
  ├─ 学生练习记录保留选题测试：标题「选题测试：<卷名> · <题号摘要>」，examScope='selected'
  └─ 运营 exam_submitted 漏斗仍按 module='exam' 统计，事件流可按 props.scope 区分
```

---

### 5.18 会话场景分型（scene）与训练「讲一讲」按题续接（2026-09-07）

> 各系统（辅线答疑 / 课堂练习讲一讲 / 卡片思辨答疑 / 训练讲一讲）共用 `ai_dialogues` + `ai_messages`
> 同一套后端链路，但**按 `scene` 分型隔离历史列表**；对话不再混在辅线答疑列表里。

`ai_dialogues.scene` 取值：

| scene | track | 入口 | 建会话方式 |
|---|---|---|---|
| `aux_qna` | auxiliary | /student/auxiliary 自由问答（默认） | `POST /api/conversations`（每次新建） |
| `aux_training` | auxiliary | 专项/错题 run 的「讲一讲」 | `POST /api/conversations` scene=aux_training（带 questionId 按题 find-or-create，不带则每次新建） |
| `aux_freeform` | auxiliary | 做题入口 `/student/solve` 的判题 / 答疑（**不出现在答疑 `aux_qna` 历史列表**） | `POST /api/conversations` scene=aux_freeform（首次提交或首次答疑时创建，之后同一会话复用；也由 `POST /api/freeform/judge/stream` 无 `dialogueId` 时服务端创建） |
| `mainline_question` | mainline | 课堂练习 AnswerModal 题目级讲一讲 | `POST /api/practice/discuss`（error_book 锚定，默认值见旧库回填） |
| `mainline_card` | mainline | CourseDetailPage 卡片思辨答疑 | `POST /api/practice/discuss-card`（student+card 锚定） |

辅线答疑历史列表（`GET /api/conversations?track=auxiliary&scene=aux_qna`）只返回辅线自由问答；
`GET /api/conversations` 可选 `scene` 过滤，缺省返回该 track 全部。

**训练「讲一讲」数据流（复用辅线链路 + 题目锚，气泡不再前缀题面；2026-12-19 起传完整题目与多图）**：

```text
专项/错题 run 点「让 AI 讲一讲」（DiscussDrawer mode=training）
  ▼
前端（useDiscussChat）首次打开或刷新后重开：
  POST /api/conversations
  { track:'auxiliary', scene:'aux_training', questionId,
    questionText: 完整题面（材料 + 题干 + 选项，选项保留图片 Markdown 引用） }
  ▼
ConversationsService.create（scene=aux_training + questionId）
  ├─ 命中该生该题既有 aux_training 会话（(student, track, scene, question_id) 索引）
  │    ├─ 直接返回（跨刷新/跨设备续接同一讨论线），不新增题面锚
  │    └─ 若传入的完整题面与既有题面锚不同，同步更新该锚（旧会话补上选项/材料）
  └─ 未命中 -> 新建会话 scene=aux_training + question_id
      并写一条 assistant 题面锚消息（type='transcription'，content=完整题面）进历史
  ▼
学生逐条追问 -> POST /api/ai/tutor/stream（mode=auxiliary, dialogueId, message=学生原话）
  │  AIService 按会话题面锚构建 questionContext：
  │    题干/选项/材料里的所有 Markdown/HTML 图片按出现顺序读成 data URL
  │    （/uploads 走 UPLOAD_DIR，其余走 ASSETS_DIR；外链/越界/缺失跳过），
  │    引用替换为【图1】…【图N】，最多 12 张
  │  TutoringCapability 把完整题面注入本轮 user 文本，并把【图N】标签 + image_url
  │    部件（可同时含题干图 + 4 个选项图等多张图）追加到本轮消息送多模态辅导模型
  └─ 学生消息/气泡/持久化都只存原话，不再前缀「这道题目是：…」；图片上下文只进模型输入
```

- **模型选择（2026-12-17）**：抽屉打开先探测本地模型（`GET /api/ai/tutor/model-options`，复用 `LocalModelProbe` 的 `/v1/models`）；本地可用展示「本地模型」「云端模型」两个按钮，不可用只展示「云端模型」。选定后消息请求带 `modelMode` 到 `POST /api/ai/tutor/stream`；本地模型中途失败且尚未输出时，聊天区展示具体模型不可用文案并弹窗确认「本地模型不可用，是否使用云端模型？」，确认后带 `retry:true`、`modelMode:'cloud'` 重试同一轮；`cloud` 模式主模型失败且无输出时自动切 `tutoring` 路由备选，主备都失败时错误文案列出具体模型名。
- 展示归一：抽屉顶部「当前题目」栏展示题面；历史加载时隐藏题面锚 assistant 消息，并对修复前旧会话
  里 `role=user` 带「`这道题目是：…我的问题：`」前缀的消息做剥离显示。
- 存量迁移：旧 auxiliary 会话中带该前缀的归 `aux_training`；mainline 中能被 `main_error_books.dialogue_id`
  锚定的归 `mainline_question`，其余归 `mainline_card`。详见
  `tools/db/migrations/2026-09-07_add_ai_dialogues_scene.sql`。

### 5.19 主观题自评（self_assess 模式，2026-09-09；训练轨默认错 2026-11-26；模式化 2026-12-13）

**2026-12-13 起，训练轨（专项/错题/分段）与考试的非客观题先由 `JudgeModeService` 按会话模式分流**：`local`/`cloud` 由模型判对错（模型结论即最终结论，不进入自评）；只有 `self_assess` 模式（本地不可用、云端未配置或未同意、模型调用失败降级）才进入本节自评时序。`fill_blank`/`calculation` 在自评模式下仍先由 JudgeCore 归一化判等（相等 `exact` 判对，不等才自评）；语文不再按学科静态「一律自评」。`JUDGE_SUBJECTIVE_MODE` 只影响主线 `judgeForPractice`（课堂练习）。**2026-11-26 起训练轨带会话 uid 的主观题在自评模式下改为「提交即默认错」**；考试（exam，自评模式）与不带 uid 的老客户端仍走下方原时序；单题重做自 2026-12-14 起也带会话 uid 写单题记录（仍不发分），因此同样走默认错。两套时序并存：

**A. 训练轨默认错（`source` ∈ `targeted|error_practice|paper_practice` 且带 `sessionUid`）**

1. **提交即错**：`POST /api/training/judge` 的 `self_assess` 分支回 `isCorrect=false` + `needsSelfAssessment=true` + 参考答案；`SelfAssessmentSettlementService.submitDefaultIncorrect` 在一个连接事务内写会话 → `special_answer_records` 作答行 `is_correct=0` / `self_assess_state='default_incorrect'` → 错题本 find-or-create → 逐 KP 掌握度 `error+1`。**不写 `question_self_assessments` 留痕**，不发订正分；事务内异常原样冒泡回滚。同题同答案重复提交幂等；不同答案 / 已确认状态 409/1001。
2. **对照答案表态**：`POST /api/training/self-assess` 带同一 `sessionUid` 交 `confirmSelfAssessment` 事务结算——点「我做对了」写留痕 correct + 清本 + 逐 KP 掌握度 `error-1/correct+1` + 状态迁 `confirmed_correct`（作答行 `is_correct=1`），**不发 `error_fix` 分**；点「我做错了」只追加留痕 incorrect + 状态迁 `confirmed_incorrect`（作答行 `is_correct=0`），不再写错题本 / 不再改掌握度。同结论重复点幂等；相反结论 409/1001；作答行缺失 / 状态异常 409/1002。
3. **状态机**：`self_assess_state` ∈ `default_incorrect` | `confirmed_correct` | `confirmed_incorrect` | `NULL`。`NULL` 是迁移前旧行或考试 / 其它来源，首次收到带 uid 自评时按旧语义 B 补做副作用并补写 `confirmed_*` 终态（**不做批量历史回填**）。已确认的对 / 错**不再允许翻转**，需重做时创建新会话。
4. **会话收尾**：整轮结束 `POST /api/training/special-sessions/{sessionUid}/complete` 置 `completed_at`（显式 200，重复完成 404/1002，不幂等）。
5. **回退拦截**：已作答的自评题点「上一题」再回该题，提交被前端拦截提示「本题已作答…」，服务端 409 兜底；客观题回退改答案重提交不受影响。

**B. 考试 / 老客户端 / 课堂练习（原时序，不变）**

1. **提交**：学生提交主观题答案——考试单题（`POST /api/exams/sessions/{id}/answers`）、课堂练习（`POST /api/practice/judge`），或训练轨不带 `sessionUid` 的老客户端（`POST /api/training/judge`，回 `isCorrect=null`）。
2. **judge 返回 needsSelfAssessment + 参考答案**：JudgeCore 对主观题不调用 AI 判定——训练 / 考试响应带 `needsSelfAssessment=true` 与参考答案 `referenceAnswer`（考试仅在交卷后 results 透出，字段名 `answer`，防作弊）；课堂练习不落 `practice_results` 行（`is_correct NOT NULL`，推迟到自评端点补写）。
3. **前端展开自评**：课堂练习 / 老客户端在答题位展开「我做对了 / 做错了」自评（对照参考答案）；训练轨（2026-12-13 起 `deferSelfAssess`，不再内联）与考试统一在结果页对 `needsSelfAssessment` 的题展示参考答案与自评入口。
4. **self-assess 端点落库**：考试走 `POST /api/training/self-assess`（`source='exam'` + `sourceRefId=sessionId`，**不回写作答历史、不改 `self_assess_state`**）；课堂练习走 `POST /api/practice/self-assess`（卡中心变体，补写 `practice_results` method='self_assess'）。两路共同动作：`question_self_assessments` 留痕；**掌握度回写**（2026-11-07：`correct/incorrect` 与客观判题同公式累加，fire-and-forget、失败只 warn）；`incorrect` 写入 / 复用 `main_error_books`（课堂练习仍触发解析缓存兜底生成；训练 / 考试自评 2026-12-16 起不再自动生成），`correct` 清零该题所有未清记录（错题本写入 / 清零参与主线清零门禁）。
5. **考试成绩只算客观题**：主观题 `exam_answers.is_correct=NULL`、`method='self_assess'`，交卷 / 结果汇总 `correctCount`/`accuracy` 只算客观题，`subjectiveCount` 单列；结果页 `selfAssessment` 从留痕表恢复最近一次自评（刷新不丢）。

`JUDGE_SUBJECTIVE_MODE=ai` 仅对主线 `judgeForPractice` 生效（保留原 JudgmentCapability AI 判定路径可切回），训练/考试不再读取；遗留 `ai` 模式已判的主观行（`is_correct` 非 NULL）在结果页计为客观错题。

### 5.20 语文古诗文默写（训练模块，2026-09-13）

```text
训练入口（TrainingSubjectPage）-> 语文 -> 语文专项页（ChineseSpecialPage，两卡：古诗文默写可点 / 古诗文解释灰化）
  │
  ▼
DictationConfigPage 加载 -> GET /api/training/dictation/passages
  └─ DictationPassagesRepository.findVerifiedBySubject(2=语文)
       JOIN questions q ON q.id = dp.question_id
       WHERE q.subject_id=2 AND q.is_active=1 AND dp.verified=1 AND dp.memorize_required=1
       ORDER BY dp.sort_order, dp.id
     只返回篇名元数据（passageId/workTitle/grade/semester），不含作者/朝代/正文
  ├─ 勾选指定篇目 -> GET /api/training/dictation/passages/content?passageIds=...
  └─ 仅按所选篇目 id 下发原文（workTitle/author/dynasty/body），配置页「原文」卡片展示
  ▼
选范围（全部/各年级各册次）+ 题量（1-20）-> POST /api/training/dictation/start
  │  请求体 {grade: '七年级'|'八年级'|'九年级'|null, semester: '上册'|'下册'|null, passageIds: number[]|null, count}
  ▼
TrainingService.startDictation
  ├─ passageIds 非空 -> findVerifiedByIds（按指定篇目，忽略 grade/semester）
  └─ 否则 -> findRandomVerified(semester, grade, count)
       ORDER BY RAND() LIMIT count（「全部册次」时按篇名去重，跨册取 MIN(id)；只给年级时去重子查询同步限该年级）
  ▼
返回 {questions: [{passageId, prompt, workTitle, semester}]}
  └─ 白名单序列化：author/dynasty/正文 剥离（防答案泄露）；prompt 由篇名服务端生成
  │
  ▼
DictationRunPage 逐篇三字段作答（作者/朝代/正文）-> POST /api/training/dictation/judge
  ├─ JudgeCoreService.judgeDictation（**纯程序化，不调用任何 LLM**）
  │    ├─ evaluateDictation(expected, student)：三字段各自 normalizeChineseAnswer 后全等
  │    │     （NFKC 全半角归一 -> 去空白 -> 去中英文标点 -> 小写）
  │    │     —— 学生正文带不带标点/空格/全半角均不影响判对错
  │    ├─ 正文不等 -> diffChineseInOriginalText(expected, student) LCS 逐字差异
  │    │     相邻「漏写+多写」合并为 wrong（写错字）；连续同类项合并成段
  │    │     差异在归一文上算，再**把标点回投到原文**（标点归其后那个字，串尾标点归末字）：
  │    │     equal 段带前后标点、wrong 段保持单字、整段漏写保留段内段尾标点
  │    │     —— 判对错口径不变，学生看到的对比是带标点的整句
  │    └─ isCorrect = author.match && dynasty.match && body.match（三项全对才算对）
  ├─ **不写任何学生状态**（独立子系统：不入错题本、不清零，2026-09-15 起；
  │     也不触发 ExplanationCacheService——避免长文言文 answer>=100 字被直写成「解析=正文」）
  └─ 立即返回（实测 ~25ms，**不等错因**）
  ▼
返回 {passageId, isCorrect, fields, bodyDiff, reference, feedback(恒 null), feedbackPending}
  ├─ 前端立刻渲染对错 + 正文对比（带标点）
  └─ feedbackPending=true（答错）-> 前端另调 POST /api/training/dictation/feedback
       ├─ 服务端纯函数重算差异（**只读篇目、只算差异，不写任何学生状态**）
       ├─ DictationFeedbackCapability.generate（scene=dictation_feedback）
       │    primary=local（本地 llama.cpp Qwen3.8-27B，靠 chat_template_kwargs 关 thinking）
       │    -> fallback=deepseek-flash
       └─ 成功 -> feedback=错因 prose（实测 ~2s）；失败/不可达 -> feedback=null（不报错）
  └─ 错因区在等待期间显示转圈 +「AI 正在生成错因提醒…」，到位后替换为文案
     （为 null 时显示兜底文案）；全部答完点「完成」回语文专项页
```

**跨学科隔离**：古诗文专项是**独立子系统**——默写不写错题本、解释也不写（2026-09-15 独立化后判题完全不碰学生状态），篇目不挂知识点、不在 `targeted/start` 的 `TARGETED_TYPES` 白名单内，故数学/语文专项练习与错题练习都抽不到它们。抽题只按 `chinese_passages` 自己的闸门（默写 `verified + memorize_required + is_active`；解释 `verified + is_active + 内容就绪`）。

**判题与错因解耦**：对错完全由程序决定，`dictation_feedback` 场景只负责生成可选的错因话术——LLM 超时、无 key、本地模型不可达都只让 `feedback=null`，不影响判题响应。

**2026-09-14 解耦动因**：解耦前错因 LLM 调用挂在 `judge` 的关键路径上，而本地 `Qwen3.8-27B` 是**思考模型**（先出 `reasoning_content` 再出正文），一次错答要等 13–16 秒才看到对错，且前端全程只有一个变灰的「正在判题…」按钮——学生以为卡死。现在判题 25ms 出结果、错因异步补取、等待期间有转圈动画；同时错因调用关掉 thinking（2s 量级）。

### 5.21 语文古诗文解释（翻译）：三行对译 + 逐句判题（2026-09-16）

```
InterpretationConfigPage 加载 -> GET /api/training/interpretation/passages
  └─ 抽题池：verified=1 AND is_active=1 AND JSON_LENGTH(sentences) > 0
     （比默写多「内容就绪」、少「必背」；只出篇名 + 年级 + 册次）

选范围（全部/各年级各册次）+ 篇数（1/2/3）+ 可选指定篇目 -> POST /api/training/interpretation/start
  └─ 请求体 {grade, semester, passageIds, count}；grade 七年级|八年级|九年级|null，semester 上册|下册|null
  └─ 服务端查 chinese_passages，**一次返回整篇所有句子**
       {passages: [{passageId, workTitle, semester,
                    sentences: [{index, text, terms: ["依","尽"]}]}]}
       ↑ terms 只有词名；gloss（释义）/ translation（译文）/ full_translation 一律剥离
  └─ 存 sessionStorage('training:interpretation') -> InterpretationRunPage 一次性读入
  └─ 前端把整篇句子渲染成「逐句卡片」列表（所有句子从第一秒起就在 DOM 里）

InterpretationRunPage 逐句作答（三行对译）：
  行1 原文（句中关键字词下划线高亮）
  行2 该句的关键字词 → 每词一个释义输入框（该句无字词则整行不渲染）
  行3 整句翻译 textarea
  └─ 点「下一句」-> POST /api/training/interpretation/judge（**异步，不等它回来**就展开下一句）
       ├─ ① 程序短路（不进 LLM）：空白 -> unanswered；normalizeChineseAnswer 全等 -> exact
       ├─ ② 剩余待判项打包**一次**调用
       │     scene=interpretation_judge
       │     primary=local（Qwen3.8-27B，靠 chat_template_kwargs 关 thinking）-> fallback=deepseek-flash
       │     实测整个判题 ~1.3s
       └─ ③ 模型漏项 / 整次失败 -> 那些项 correct=null, method='undetermined'
             （不抛错；**已判项不清空**——重判时前端保留旧值）
  └─ 结果**就地回填到该卡片**：字词结果贴在该字词输入框下、整句结果贴在 textarea 下
       正确 / 错误（附标准答案 + 点评）/ 未判定
  └─ 学生答案留在 disabled 的输入框里，与标准答案上下并排（不换页的主要收益）
  └─ 有 undetermined 项时给「重新判题」（重发同一 payload；前端合并保留已判项）
  └─ 最后一句判完 -> 本篇完成区：全文对照（学生逐句译文拼接 vs fullTranslation）+ 统计
       ↑ fullTranslation 只在最后一句的响应里下发（提前给等于泄题）
  └─ 「下一篇」（还有篇目时）/「完成」（清 sessionStorage 回语文专项页）
     一篇判完才能进下一篇（用户 2026-09-16 要求）

判题**不写任何学生状态**（无错题本 / 隐藏题 / 提示缓存 / 自评）——独立子系统，PRD §6.3 / §7.4 例外。
```

**内容从哪来**：`start` 一次给全「原文 + 该句有哪些关键字词」；**标准释义与标准译文只在该句判题返回时逐句下发**——这是本设计与默写最大的口径差别，防的是「还没答就看见答案」。字词由用户整理后交 `tools/data-refinery/src/interpretation_cli.py` 入库（`key_terms` 每项带 `sentenceIndex` 指出该词属于哪一句）；译文为**混合模式**——输入给了就用输入的，没给由管线调本地 LLM 生成。

### 5.22 英语背单词（训练模块，2026-09-16）

```text
VocabularyConfigPage 加载 -> GET /api/training/vocabulary/options
     └─ 三档词库范围（仅初中 / 仅高中 / 全部，各带词数）+ 今日已背 + 四个筛选的池子大小
选范围 + 背几个（10/15/20）+ 顺序（随机/字母序/倒序/指定字母开头）+ 方向 + 四个筛选
     · 勾「我错过的词」时顺序固定为**错次从多到少**，四个顺序选项不显示、letter 也不生效
     -> POST /api/training/vocabulary/start
        ├─ 服务端把 direction 落定（random 在本词出得了的方向里等概率掷）；勾 onlyExtendedSense 时强制 en2cn
        ├─ 四个方向：en2cn 给单词 / cn2en 给中文 / ph2en 给音标（看音标写单词）/ random 逐题掷
        │     · ph2en 要求词有可用音标（`/`、`//` 算没有）→ 没有就退化成 en2cn，不丢词
        │     · 熟词僻义题恒为 en2cn（ph2en 只有音标，说不出搭配，而搭配正是考点）
        ├─ 仓储先取候选池（只取 id 等索引列，**不取 meanings**），服务层洗牌/排序切 N
        │     —— 绕开 ORDER BY RAND() + LIMIT ? 的坑，四种顺序模式共用一条 SQL
        ├─ 再按 id 取完整词条，逐词造一道题（会话长度 == count）
        └─ **防泄漏**：promptKind=cn2en 的题不下发 word/phonetic/context/hasFamily
              （题面是中文释义、答案是英文单词；且词根族树里必然含单词本身）
  └─ 题单写 sessionStorage('training:vocabulary') -> 跳答题页
  └─ 题池为空 -> 就地提示「换个范围或取消几个筛选」，不跳转

VocabularyRunPage：题面 -> 作答 -> **提交即翻下一个词，不等判定回来**
     -> POST /api/training/vocabulary/judge（fire-and-forget）
        ├─ 路由① 中→英：纯程序比对（拼写变体表），答错给 spellingDiff  ——**不调 LLM**
        ├─ 路由② 英→中·常见义：gloss 拆原子归一化比对命中即 exact
        │     未命中 -> scene=english_word_judge（primary=local，靠 chat_template_kwargs 关 thinking）
        │                  -> fallback=deepseek-flash，二档 correct|wrong
        ├─ 路由③ 英→中·熟词僻义：只认目标僻义义项（**带锁定僻义的语境搭配**喂模型）
        │     未命中 -> 同一场景，三档 correct|off_target|wrong
        │                 （common 模式下模型若输出 off_target 会收敛成 wrong）
        ├─ senseIndex 越界（内容重灌后下标漂移）-> 按「全义项都接受」判，宁放过不错杀
        ├─ 判题失败 -> verdict='undetermined'（不抛错）
        └─ 记账：correct 置 learned；wrong 给学生 wrong_count 与全局 error_count 各 +1
              **off_target / unanswered / failed 三者都不计错**
              请求带 fromWrongPool 且判 correct -> 只把该学生该词的 wrong_count 清零（移出错词池）
  └─ 判定回来 -> 回填底部累积清单（✓ 答对了 / △ 未答到考点 / ✗ 答错了 + 标准释义）
  └─ 点「+」号 -> GET /api/training/vocabulary/words/{wordId}/family
       ↑ **只在英→中题上渲染入口**——族树里必然包含单词本身，中→英题点开等于看答案
  └─ 答错的词可点「移除易错标记」-> POST /api/training/vocabulary/progress/clear
       （只清该学生自己的 wrong_count，不动 learned、不动全局 error_count）
  └─ 错词模式（fromWrongPool）答对 -> 服务端自动清该词错次，清单行标「已移出错词」
  └─ 答完最后一个词 -> 本轮成绩（对 / 未答到考点 / 错）+ 完整清单，清 sessionStorage 回配置页

判题**不写错题本、不清零、不写隐藏题/提示缓存/自评**——独立子系统，PRD §6.3 / §7.4 例外。
只写两张自己的表：`english_words.error_count`（全平台累计错次，只增）与
`student_word_progress`（学生自己的 learned / wrong_count / last_seen_at）。
```

**异步判定落在前端，不在后端**：后端 `judge` 是单题同步（服务端照常等 LLM），前端提交后立刻翻词、结果回来再回填。这样不需要 job 队列或任务表，刷新即丢也可接受——进度已落库，「今日已背」不会丢。

**词根族的数据形态**：`english_words.root_key` 指向族中心词（中心词自己也填自己的 `word`，该不变式由内容管线 check 保证），`root_affixes` JSON 存成员相对中心词的词缀注记。**不建新表**——`WHERE root_key = ?` 一句取全族。不规则派生（`decide → decision`）以「成员 + 词缀注记」表达，族中心必须是词表内已核对的词，这样不会出现 LLM 编造的词根。

**内容从哪来**：词库为课标官方 PDF 附录词汇表（义务教育 2022 版 1600 词 + 高中 2017 版 2020 修订 3000 词），熟词僻义与词根族由「我出草稿 + 程序硬校验 + 人工审」产出，走 data-refinery 旁路管线（见 `docs/data-refinery-使用手册.md`）；**本期以 DEV-FIXTURE 假数据打通链路，真实词库待内容管线导入**（`npx tsx src/scripts/seed-vocabulary-fixture.ts`）。

### 5.23 语文古诗含义（深层含义 + 作者情感，2026-09-17）

```text
MeaningConfigPage 加载 -> GET /api/training/meaning/passages
     └─ 抽题池：verified=1 AND is_active=1 AND JSON_LENGTH(sentences) > 0
                AND sentence_meanings IS NOT NULL
        （比解释专项多「有含义数据」；只出篇名 + 册次）
选范围（全部/年级+册次）+ 篇数（1/2/3）+ 可选指定篇目 -> POST /api/training/meaning/start
     └─ 服务端查 chinese_passages，**一次返回整篇所有句子**
          {passages: [{passageId, workTitle, semester,
                       sentences: [{index, text,
                                    terms: [{term:"谪（zhé）守", plain:"谪守"}],
                                    answerable: true}]}]}
          ↑ meaning（深层含义）/ emotion（作者情感）/ translation /
            full_translation / author / dynasty / body 一律剥离
     └─ 存 sessionStorage('training:meaning') -> MeaningRunPage 一次性读入
     └─ 顶部原文条渲染**整首诗**（含 answerable:false 的句子），当前句高亮、已答置灰
        ↑ answerable:false = 该句没填标准含义：**只显示、不进作答队列**

MeaningRunPage 逐句作答（一字词 / 二含义 / 三情感）：
  行1 该句关键字词 → 每词一个释义输入框（该句无字词则整行不渲染）
  行2 本句深层含义 textarea
  行3 作者情感 textarea
  └─ 点「提交」-> 立即在结果栈顶插「判定中…」占位 -> 作答区推进下一句（**异步，不等回来**）
       POST /api/training/meaning/judge
        ├─ ① 空答案短路（唯一的程序判断）-> correct=false, method='unanswered'
        ├─ ② 剩余待判项（该句字词 + 含义 + 情感）打包**一次**调用
        │     scene=chinese_meaning_judge
        │     primary=local（Qwen3.8-27B，靠 chat_template_kwargs 关 thinking）-> fallback=deepseek-flash
        └─ ③ 模型漏项 / 整次失败 -> 那些项 correct=null, method='undetermined'
              （不抛错；**已判项不清空**）
  └─ LLM 回来 -> 原地替换占位：字词 / 含义 / 情感 各自 ✓✗，判错的并列「你的」与「标准」+ comment
        `undetermined` 显示「未判定」+ 「重新判题」
  └─ 一首答完 -> 该首小结卡（字词 x/y · 含义 x/y · 情感 x/y）->「下一首」（结果栈每首清空）
     全部答完 -> 总结，清 sessionStorage 回语文专项页

判题**不写任何学生状态**（无错题本 / 隐藏题 / 提示缓存 / 自评）——独立子系统，PRD §6.3 / §7.4 例外。
```

**与解释专项最关键的差别：判题没有程序短路**。`method` 只有 `ai|unanswered|undetermined`，**刻意没有 `exact`**——含义与情感是理解性作答，拿 `normalizeChineseAnswer` 全等去判「对」不成立（学生逐字抄对也不代表理解了），一律过 LLM；唯一的程序判断是「空答案 → `unanswered`」。有用例钉住 `method` 不会出现 `exact`，勿「顺手补上」。

**`answerable` 是「显示」与「出题」的分界**：`start` 把整篇句子的 `text` 全给（诗要完整显示），但 `sentence_meanings` 对应下标为空的句子标 `answerable:false`——前端只把它显示在顶部原文条里、不进作答队列，`judge` 提交这样的句子返回 400。此外 `sentence_meanings` 与 `sentences` **长度不一致时整个按无含义数据处理**（`toSentences` 丢项、`toSentenceMeanings` 保位置，两者不等时 `meanings[i]` 描述的是另一句，静默串句比少判一句糟）。

**内容从哪来**：`sentence_meanings`（每句的含义 + 情感）由**人工填写**——`tools/data-refinery` 的 `meaning_cli.py`（**已实现**，含 15 用例）复用 `answer_importer` 的 `--export` / `--apply` 两步：导出带原文的模板（人工只填「含义」「情感」两个空；**库里已填过的句子连同含义/情感一起回填**，故「导出 → 改一句 → 回写」这条修订路径不会把该篇其余句子抹成 `null`），再**按原文在 `sentences` 里定位下标**幂等写回（不按行号、不做整体长度断言；定位不到的句子写进 `-review.md` 并跳过；只 `UPDATE` `sentence_meanings` 一列，绝不刷掉 `verified`/`is_active`/`memorize_required` 的人工标定）。**整篇一句都没填的篇目拒绝写库**——既避免只剩原文的模板把库里已填含义整列抹掉，也避免 all-`null` 数组混进抽题池（抽题池只查 `sentence_meanings IS NOT NULL`，挡不住全 `null`）。本管线**不调 LLM**。

### 5.24 闯关积分：发分 → 流水 → 快照 → 段位，与积分兑换（2026-09-17）

积分是**平台级**的激励层（不分学科、不分轨道，段位全局唯一），加在既有流程**旁边**而不是里面：**不影响任何门禁**（不清零错题、不替代错题本、不参与主线解锁判定）。只有「完成任务」产生积分，辅线答疑不产生。

```text
9 类任务的完成事件（粒度分三类，spec §6.1；2026-10-31 起新增物/化/道法 6 个任务码沿用甲/乙/丙三类，**不再「其余学科沿用数学码」**——见 §5.20–§5.23 修订与 PRD §7.13）
  ├─ 甲类 · 逐目标发分（每完成一个「目标物」发一次，不新增端点）
  │    cn_dictation / cn_interpretation → 篇目判题端点里发（按该篇 genre 取档：诗 2 / 文言文 5）
  │    cn_meaning → 该篇**最后一个可作答句**判完时发（整篇答完一次，见下）
  │    error_fix  → 错题被清零（clearUnclearedByStudentQuestionId 的 affectedRows > 0）时发
  │    remediation_question（2026-09-21）→ POST /api/training/remediation/answers 与 /self-assess 内联发，
  │      **首答即发、不看对错**（每 item 一次；dedupe_key='rem:<item.id>' 不带日期，故每题全程只发一次）
  │    判题响应内联 pointsAwarded / awardReason（§4.18 语文三专项 + practice/training judge）；
  │    相似题专项内联的是 points 对象（§4.18 remediation/answers）
  ├─ 乙类 · 整批发分（分值由学生开练时选的**档位**决定，必须整轮发）
  │    math_targeted / cn_targeted / physics_targeted / chemistry_targeted / politics_targeted
  │      / en_targeted / en_vocabulary → POST /api/training/sessions/:id/complete
  │    分值取**会话记录里的档位**、不取前端入参；start 时把题单规模写进 expected_count
  │    （物/化/道法 2026-10-31 新增，四档与数学同价 1→2 / 3→8 / 5→15 / 10→35，每日上限 5 次）
  │    （英语专项 en_targeted 2026-11-24 新增，四档 1/3/5/10 → 2/8/15/35，每日上限 5 次）
  └─ 丙类 · 既有完整事件点直接埋
       mainline_lesson → POST /api/progress/update 推进到下一课/完成时（响应带 points）
       *_paper → POST /api/exams/sessions/:id/submit 交卷后（响应带 points）
         （数学 math_paper / 语文 cn_paper / 物理 physics_paper / 化学 chemistry_paper / 道法 politics_paper
          / 英语 en_paper；
          物/化/道法 2026-10-31 新增，均为 50 分 / 不限次；英语 2026-11-24 新增，50 分/套、不限次）
  ▼
PointsService.award —— 9 条路径的**唯一**发分入口，顺序固定（每步都有理由）
  0 确保规则存在（INSERT IGNORE 补默认档位：INSERT 撞键即跳过，家长改过的值永不回溯）
  1 查规则 → 2 档位 → 3 停用 → 4 每日上限 → 5 发分前累计 → 6 事务[写流水 + 快照增量] → 7 跨档
  · 每日上限必须早于 INSERT：先写再判会让「到上限的那一条」已经落库
  · 发分前累计必须早于事务：detectLevelUp(old, new) 要的是事务前的旧值
  · 停用早于上限：停用档位连计数都不该查
  ▼
point_ledger（**唯一真源**）—— 一条 earn 正流水
  · 幂等靠 uniq_point_ledger_dedupe：INSERT IGNORE 撞键 = 「已发过」，不报错、不重复加分
  · 幂等键由**服务端从已知 id 拼**（如 paper:<sessionId> / tsess:<sessionId> / err:<sid>:<qid>:<日期>），
    绝不接受请求体里的字符串——key 嵌了自增 id，可被枚举/构造
  · title 存**快照**：家长之后改分值/档位名，历史流水不变
  │  同事务
  ▼
student_points（**读优化快照，可重建**）
  · total_earned = SUM(points) WHERE kind='earn'（单调递增）
  · balance      = SUM(points) 全部 kind
  │  **段位不落库**：由 total_earned 对照 levels.ts 常量实时算（9 档，见 PRD §7.13）
  │  total_earned 单调递增 → 段位只升不降，没有也不该有降级逻辑
  ▼
GET /api/points/me（学生，§4.20） / GET /api/parent/students/:id/points（家长，§4.21）
GET /api/points/levels（学生+家长，§4.22）—— 段位表静态常量，家长端配奖励门槛（9 选 1）的唯一数据源
```

**每类埋点都 try/catch 吞异常**：积分是激励层，发分失败绝不能阻塞主线推进 / 判题 / 交卷。发分失败时「本次加了 0 分」与「真的 0 分」必须可区分——所以失败路径的 `balance` / `totalEarned` 回 `null`（`award_failed`），**绝不伪造 0**（那会污染前端本地快照）。

**兑换：积分 → 钱 / 奖励（家长端操作，本期不可撤销）**

```text
POST /api/parent/students/:id/points/redeem
  0 type 白名单（非法立刻 1001，不碰任何 DB）
  1 兑换总开关（关了立刻 3004，连快照都不读）
  2 解析兑换内容：现金验 points（1-999999）；奖励验存在（1002）/ 已上架（3003）
  3 读快照：段位门槛与余额**共用这一次读**（奖励的 min_level_code 非空时校验段位，未达 3002）
  4 余额**预检**（3001，advisory 快失败，非权威）
  5 事务：兑换单（pending）→ 负流水 → **条件扣余额** → 回写 ledger_id
       · 顺序不能变：先插兑换单拿自增 id，才能拼 dedupe_key='redeem:<id>'
       · 权威余额闸门是条件 UPDATE（WHERE balance >= ?）：并发两次兑换由 InnoDB 行锁串行化，
         只有一方 affectedRows=1；为 0 → 3001 回滚。先读后写会把 balance 扣成负数
  6 事务后重读快照返回
  ▼
point_ledger 多一条**负数** kind='redeem' 行（task_code 固定 'redeem'）
student_points **只减 balance**（earnedDelta 恒为 0）——SQL 里根本不出现 total_earned
  ⇨ 这就是「段位只升不降」的实现点：任何改动若让它写 total_earned，段位就会被扣低
```

**快照漂移的修复**：`student_points` 只是快照，与流水不一致时**从流水重算**，不手改行——
`cd apps/server && npx tsx src/scripts/rebuild-student-points.ts`。它**只读流水、绝不写流水**，
对每个 `point_ledger` 里出现过的学生算 `SUM(kind='earn')` 与 `SUM(所有)` 后整行覆盖快照。

**为什么每日上限不用 SQL 的 `CURDATE()`**：DB 会话时区与 Node 应用时区可能不一致，`CURDATE()` 会算错一天。两个日界（当日 00:00 / 次日 00:00）由**应用层**按服务器本地时区算好、作为绑定参数传进 SQL（半开区间 `>= start && < end`，跨月跨年无需拼接）。同一口径在 `student-word-progress.repo.ts` / `vocabulary.service.ts` 已有先例。**也不去改 `connection.ts` 的会话时区**——那会改变全应用 `NOW(3)` 的取值。一次调用里 `now()` 只取一次、两个边界由同一个 `now` 派生：各自取钟若跨过午夜会撑出 48 小时窗口，把两天的发分都算进今天。

**`error_fix` 为什么排除考试来源**：`error_fix` 的发放条件是「`clearUnclearedByStudentQuestionId` 的 `affectedRows > 0`」，它只覆盖**做题时清零**的路径。考试交卷的补判路径（`finalizeSession` 补判在途/未作答题目）**不参与发分**——否则「交卷」会顺带冒出大量错题订正分，与 `math_paper` 的交卷分重复，学生什么额外的事都没做。所以补判路径不调 award。

**`cn_meaning` 为什么用「最后一个可作答句」而不是 `sentences.length - 1`**：末句可能没有标准含义（`sentence_meanings[i] == null`、`answerable:false`、根本不出题），按下标 `length - 1` 判定会让这类篇目**永远拿不到分**。正确口径是「最大的 `i` 使 `meanings[i] != null`」，实现在 `meaning.service.ts`。**解释专项**同理：它没有「整篇答完」的概念，但 `fullTranslation` 只在被判的是**最后一句**时下发（提前下发整篇译文等于泄题）。

**`math_targeted` 为什么也要每日上限（默认 5 次）**：四档是**打包价**（「3 题 8 分」不是 3×2），档位由**学生自选**、幂等键按 `sessionId`（每次开练都是新 key）。若不限次，把题池缩到 1 题就能用 `10` 档（35 分）反复 complete 无限刷。每日上限按 `task_code` 计数、四档**共用 5 次**（与 `en_vocabulary` 三档共用 2 次同口径）。每日上限是主要（也是唯一）防刷手段。**`physics_targeted` / `chemistry_targeted` / `politics_targeted` 同口径（2026-10-31 新增，四档共用 5 次/日）**；`*_paper` 50 分固定、不限次，与 `math_paper` / `cn_paper` 一致。

**兑换为什么写 `earnedDelta: 0`**：`student_points.total_earned` 是段位唯一依据，语义上不可回退。兑换扣的是「可用余额」`balance`，若同事务里把 `total_earned` 也减掉，段位立刻会降，破坏 spec §3 定案 #2。所以兑换的扣减 SQL **只 `SET balance`**、结构性保证不触碰 `total_earned`（见 `student-points.repo.ts` 的 `deductBalanceIfEnough`）。

### 5.25 会话心跳 → 学习时长聚合（埋点 Phase 1A，2026-09-21）

学习时长的端到端链路（采集在 §4.23、读侧在 §4.13）。**设计见 `docs/superpowers/specs/2026-09-19-analytics-instrumentation-design.md` §4.2 / §7.4 / §8 / §10。**

```text
前端 AnalyticsShell（useLocation 副作用驱动，唯一开会话入口）
  · tracker.onRouteChange(sceneInfo) 经状态机 runTransition('ROUTE_ENTER') → beginSession()
  · 只在「学习页」开会话（sceneKey !== null）；配置页 / 入口页只管看、不算时长
  · subjectId 从 useLearnContextStore 取（不是路由 state——深链 / 直接刷新走不到那次写入）
  · 设备三项（screen_class / input_type / app_shell）只在 start 时采一次，中途转屏不改
  ▼
POST /api/study-sessions（@Post 默认 201；幂等键 = 前端生成的 UUID）
  · 服务端解析 UA → platform_class / browser；非法设备值落 NULL、不报错
  · iPad 校正：platform_class=='mac' 且 input_type=='touch' → 'ipad'
    （iPadOS 13+ 的 Safari UA 写 Macintosh，只看 UA 必然把 iPad 判成 Mac，而 iPad 横屏是主断点）
  ▼
PATCH /api/study-sessions/:uid/heartbeat  {state:'visible'|'hidden'}    每 30s
  · 服务端按 last_heartbeat_at → NOW(3) 差值累加 active_seconds
  · 只在「上一状态为 visible」时计（hidden 暂停计时）
  · 单次增量 LEAST(..., 45)；GREATEST(0, ...) 兜住客户端 / DB 时钟回拨
  · ⚠️ UPDATE 的 SET 列表列顺序是 load-bearing 的：IF(client_state='visible', ...) 必须排在
    client_state=? 之前——MySQL 单表 SET 从左到右求值，后出现的表达式引用前面已赋值的列时读到的是
    **新值**；顺序反了语句照样编译运行，但会静默算错时长（有顺序钉子用例守着，别调换）
  · 未命中（不存在 / 非本人 / 非 active）→ 静默 200 {activeSeconds: null}
  ▼
PATCH /api/study-sessions/:uid/end  {reason}    路由离开 / pagehide / 挂机
  · 先补计最后一段（同心跳的封顶规则，但不改 client_state），再落 status='ended'
  · ended_at = NOW(3)（**不是** last_heartbeat_at）：用户按「离开」时已过一段时间，秒数已按差值补进来
  · 幂等：已 ended 时 UPDATE 影响 0 行 → 回读现有值返回，不重复计
  ▼
study_sessions（学习时长唯一真源，迁移 2026-09-21_study_sessions.sql）
  │  孤儿会话：用户直接关标签 / 断网 → 没有 end 请求，会话会永远停在 active
  ▼
closeStale（惰性收尾；家长端读前传 studentId = 顺带修正那个人。**预留**全库收尾入口
  ——不传 studentId 的调用形态当前**无调用方**、夜间定时任务**未实现**，参数留着给后续阶段用）
  · status='active' 且 last_heartbeat_at < NOW(3) - INTERVAL 5 MINUTE
    → status='ended', end_reason='closed'
  · ended_at = last_heartbeat_at（**不是 NOW**）：最后 5 分钟的实际状态未知，不能白送时长
  · 家长端调用处**吞异常**（closeStaleQuietly 失败只 warn）——收尾失败绝不该把家长页打成 500
  ▼
家长端读侧 parent-analytics.repo.ts（只读、唯一入口）
  · 有效会话谓词 EFFECTIVE_SESSION（五处聚合共用：total / byDay / byModule / bySubject / activeDays，唯一口径）：
      status IN ('ended','abandoned')
        OR (status = 'active' AND last_heartbeat_at < NOW(3) - INTERVAL 5 MINUTE)
    ——已变成孤儿但还没被 closeStale 收尾的 active 会话也要算进来，
      否则「今日已用」会永远不更新（散点 SQL 漏掉这个分支会让各卡片互相打架）
  · 窗口由**应用层**算好传参（from 含 / toExclusive 不含），**不用 CURDATE()**
    （DB 会话时区与 Node 可能不一致，会算错一天——沿用 point_ledger 的既有约定）
  ▼
GET /api/parent/students/:id/study-time（§4.13）/ today-usage（§4.13）
```

**为什么单次封顶 45s**：心跳间隔 30s，45s 给一次网络抖动留余量。**不封顶**时，用户关掉标签页 2 小时后若再有一次迟到心跳（或紧接着的惰性收尾 / end），差值会把整段 2 小时算成学习时长；封顶后最坏只多算 45s。客户端上报的秒数**一律不采信**——`active_seconds` 只由服务端按 `last_heartbeat_at` 差值累加。

**与前端口径的关系（spec §10 硬约束，一行都不能改）**：家长端的「学习时长（会话）」是**新增口径**，不是对既有「近 7 天活跃天数」的修正——两者**并存、不替换**。旧「活跃」是 `practice_results ∪ point_ledger ∪ exam_sessions ∪ ai_messages` 的**四路时间戳代理**，新「时长」只来自**显式会话**，两者数字会明显不同（孩子挂机不答题：旧口径不活跃、但页面开着则新口径有；反之只看一页不操作可能两边都不算）。UI 必须**并列展示 + 区分文案**（如「学习时长（会话）」vs「活跃天数」），**不得合并、不得相互替换**——否则家长会看到数字莫名下降。响应里的 `source: 'sessions'` 就是口径标记。

**前端传输层刻意吞错**：`apps/web/src/analytics/tracker.ts` 的 `start` / `heartbeat` / `end` 全部 `.catch(() => {})`——埋点失败**绝不打断学习**。所以服务端的三个采集端点允许 DB 失败直接 500（前端无感，且静默隐藏故障会让生产问题只能从日志排障）；而嵌在别的业务流里的埋点写入必须 catch（失败只 warn，见 §4.23 注）。

**本批范围**：前端 `analytics/` 只做**会话生命周期**（start / heartbeat / end + 设备分档 + 状态机）。`behavior_events` 与 `POST /api/track/events` **有意留到 Phase 2**（表尚不存在，提前开端点只会得到 500）；家长端 / 管理端**不启动会话追踪**（`tracker.setEnabled` 按角色关闭）。

### 5.26 LLM 调用 → 账本 → token 计量（2026-09-20）

任何 capability 最终都经 `ModelClient.chat()`（`ai-core/infra/model-client/index.ts`）。在那里：

1. **归因**：`ModelRouter.route()` 给 primary/fallback 条目打 `scene`/`subject`/`modelKey`/`isFallbackEntry`；
   HTTP 路径的 `student_id`/`request_id` 由 `AsyncLocalStorage`（`ai-core/infra/request-context.ts`）带出，
   后台路径（判错解析、会话标题）由调用方显式传 `ChatRequest.meta`。
2. **usage**：流式默认拿不到，故请求体下发 `stream_options.include_usage`（本地 llama.cpp 例外，它不认）；
   仍拿不到则**输入/输出分别估算**（输入估自 `request.messages`、输出估自响应正文）并把 `usage_source`
   标为 `estimated`；两者都无则 `unavailable` 且两个 token 列写 **NULL**（**绝不写 0** —— 0 会让
   「用量缺失」在报表上隐身）。
3. **落库**：每次逻辑调用 + 每次重试尝试各一行，`attempt` 递增；失败/超时也记（`success=0`、`error_type`）。
   写入走 `TelemetryBuffer`（2s 或 200 条 flush，满 5000 丢最旧，失败整批丢弃不重试）。
4. **本期只记 token，不记价格与成本**（用户 2026-09-19 裁决）：账本只有 `input_tokens` / `output_tokens` /
   `usage_source`，**没有** `cost` 与价格快照列；`llm_models` 也不加价格列。以后按 token 计价，
   钱由 token 换算，平台不必自己算。

---

### 5.27 判题/自评出口 → 专项流水 / 掌握度 / 完课 → 家长端聚合（埋点 Phase 1B + P6.5，2026-09-22）

专项学情、真掌握度、**按学科目标**的端到端链路（读侧在 §4.13 / §4.24，写入嵌在既有判题/自评出口与学习进度推进）。**设计见 `docs/superpowers/specs/2026-09-19-analytics-instrumentation-design.md` §4.4 / §4.7 / §4.8 / §8.2 / §10。**

```text
判题出口（四个专项写入点 + 一个掌握度回写）
  · training.service.judgeDictation      ┐
  · training.service.judgeInterpretation ├─► special_practice_logs（一行 = 一个作答单位）
  · meaning.service.judgeMeaning         │     · 语文：句级 verdict 由 collapseUnitVerdict 塌缩
  · vocabulary.service.judge             ┘     · 英语：wrong→incorrect，error_counted 取 progressDelta
  · JudgeCoreService.finishJudge（判题出口收尾）─► student_knowledge_mastery
                                                （UPSERT 累加计数 + 用累计值现算 score/level）
  · 自评出口（2026-11-07）：JudgeCoreService.recordSelfAssessment /
    PracticeService.selfAssess / VariationService.selfAssess /
    RemediationService.selfAssess ─► student_knowledge_mastery（correct→true / incorrect→false）
  · ProgressService.updateProgress（学完一课）─► lesson_completions（INSERT IGNORE，一课一次）
  · PATCH /api/study-sessions/:uid/heartbeat  ─► study_sessions.subject_id
                                                （COALESCE 只补不覆盖：会话开头没带学科时补上）

读侧（家长端，全部只读实时聚合）
  GET /api/parent/students/:id/specials        ─► aggregateByModule / countByDayByModule / countDistinctCorrectWords
  GET /api/parent/students/:id/mastery         ─► listWeakest + countQuestionCoverage
  GET /api/parent/students/:id/goals/attainment─► goals（无则懒初始化）→ 按学科分派的五路达成值
  PUT /api/parent/students/:id/goals/:metric   ─► upsertTarget(学科, 指标) → 回该行最新达成
```

**四条口径（会被反复问，记死）**

1. **一行 = 一个作答单位**：默写一篇、解释/含义一句、背单词一题。故 `units = COUNT(*)`，四个模块的 `units` 相加没有业务含义。
2. **`answered = SUM(is_correct IS NOT NULL)`**：排除 `unanswered` / `undetermined`（「没有明确对错」）的行；`rate` 一律用 `rate.util.ts` 的 `toRate(answered, correct)`（**唯一实现**），分母为 0 → `null` 而不是 0。
3. **掌握度与 `weakPoints` 并存不替换**：前者读 `student_knowledge_mastery`（真掌握度，判题时回写），后者是错题数代理（§5.8）。报告页两张卡、两个标题，不得合并；`/mastery` 必须回覆盖率三项（题库只覆盖**一部分**题；**别写死百分比**，实测见 changelog）。
4. **埋点写入永不阻断主链路**：四个专项写入点、掌握度回写、**完课事件**都在 `try/catch` 里，**失败只 warn**；掌握度回写走 `void`（不 `await`）——判题/推进是主链路，派生数据不该拖长学生等待。
5. **目标 = `(学科, 指标)`二元组（P6.5，2026-09-20）**：不存在全局目标。同一個 metric 会在多个学科各有一行，所以「metric」不再是唯一键、前端渲染 key 必须用 `subjectId:metric`。在学学科 = `progress` 行的学科 ∪ 兜底 {语文,英语} ∩ MVP 白名单；没有在学学科就**不建默认目标**。
6. **`weekly_lessons` 的数据源是 `lesson_completions`，且历史补不回来**：`progress` 表只有游标（覆盖式更新、无历史），回答不了「本周完成了几课」；本表从 2026-09-20 起记。同理 `study_sessions.subject_id` **心跳补写**只对之后的会话生效，旧会话（NULL）不追溯。

**两条容易踩的实现坑（2026-09-22 实测）**

- **`ON DUPLICATE KEY UPDATE` 的 SET 从左到右求值，后面的表达式读到的是前面刚写入的值**（不是本行旧值）。`student_knowledge_mastery` 的 `mastery_score` 因此必须写成「计数列先更新、score/level 只引用更新后的列」；若在 score 里再写一次 `+ new.correct_count`，本次增量会被算两遍（1 对 1 错实测 `0.333`，应为 `0.500`），而掌握度是长期累计列，**错了不会自愈**。
- **仓储的占位符顺序必须与列清单逐位对应**：`goals` 的列是 `(student_id, subject_id, metric, title, period, target_value, …)`，参数按语义直觉排成 `[studentId, metric, period, title, target]` 会让 `title` 与 `period` 对调落库。**只断言「自己传了什么 payload」的单测拦不住这类错**——要么按列名配对断言，要么用真库（事务 + ROLLBACK）跑一次。
- **`goals` 的唯一键靠 VIRTUAL 生成列，不能改 STORED（2026-09-20 实测）**：MySQL 的唯一索引把 NULL 视为互不相等，所以 `(student_id, subject_id, metric)` 在 `subject_id IS NULL` 时**允许重复行**、`ON DUPLICATE KEY` 静默失效。修法是生成列 `scope_subject_id = IF(metric IS NULL, NULL, COALESCE(subject_id, 0))`（VIRTUAL）＋唯一键 `(student_id, scope_subject_id, metric)`。**必须是 VIRTUAL**：STORED 要重建整表，而 `goals` 上有两个外键 → `ERROR 1215 Cannot add foreign key constraint`。⚠️ **别用临时表验证这类事**——临时表没有外键，STORED 在临时表上能建成功（本项目真踩过）。

### 5.28 学习信号 → `safety_alerts` → 家长端预警中心（P6.6 / P6.9 / P6.10，2026-09-20）

```
① 闲聊（off_topic）      辅导回复末行自报 `<!--topic:off-->`  ─┐
② 情绪/敏感（emotional/sensitive）  既有 8 条正则（零改动）    ├─→ safety_alerts
③ 走神（away / idle）    心跳/结束/closeStale 收尾时按家长设的阈值判定 ─┘
家长设阈值：GET/PUT .../controls（alert_away_minutes / alert_idle_minutes）

消费面（两个，读同一张表）：
  · GET /parent/alerts         预警中心（分页 / 筛选 / 标记已读）
  · ParentLayout `AlertBanner`  30s 轮询 GET /parent/alerts/unread（全部孩子、含 info）
```

1. **闲聊判定改成「模型自报标记」**：提示词要求模型在**判定与 K12 学习无关**时，于回复**最后一个非空行**输出 `<!--topic:off-->`（HTML 注释，学生端 markdown 管道含 `rehype-raw` → **对学生不可见**，不像结构化 JSON 块那样会在流式过程中闪现）。服务端在 `parseContent` 检测并**全局剥离**该标记（独占一行的都删，容忍 LF/CRLF），标记**永不进学生可见内容与持久化历史**。**兜底原则：没有标记 = 不报警** → 模型的失败模式是**漏报而非误报**（家长收到假警报比漏报更伤信任）。
2. **`off_topic` 的硬阻断被删除**：原关键词分类器是**纯正则**（约 40 个以数学为中心的词），实测 12 句里 **6 条正常语文/英语学习问题被判「闲聊」**（「这首诗表达了什么情感」「翻译一下这句文言文」…）→ 主线真被拒答（辅线此前靠「全放行」豁免绕开）。本批改为**模型温和引导、服务端只记录 + 报警**，顺带修掉该既有 bug。**情绪/敏感的阻断行为保持不变**。
3. **⚠️ `ai_messages.safety_flag` 语义有变（双来源）**：改动前唯一来源是「助手回复 `type='block'`」（即被硬阻断的轮次）；删掉 off_topic 阻断后若不同步回写，该列会**永远是 0**、家长端「对话回放」的标签与计数全部归零。现取值 = **被判闲聊 ∪ 被阻断（现在只剩情绪/敏感）**，两类都算「偏离学习」→ 家长端文案同步从「闲聊 N」改成「**偏离学习 N**」（口径更准，但语义有变，历史数据口径不一致）。取值必须 `Number(msg.safetyFlag ?? (msg.type === 'block' ? 1 : 0))` —— **外层 `Number(...)` 必需**（`??` 会把 `boolean` 原样返回，而列是 INT；`tsc` 因 `RowDataPacket` 索引签名 + `Omit` 抹平**不报错**）。
4. **走神信号两类分记**：客户端状态机把 `IDLE_TIMEOUT` 产出 `reason='idle'`、`HIDDEN` 产出 `reason='away'`，心跳带上该 `reason`；服务端按 `hidden_reason` 分别累加到 `hidden_away_seconds` / `hidden_idle_seconds`，并维护 `hidden_since`（当前连续挂机段起点，回 visible 清空）。**⚠️ idle 阈值已是字面语义（2026-09-20「及时可见」批改）**：`alert_idle_minutes` 从**最后一次操作**起算 —— 服务端把前端写死的检测窗口补回去（`CLIENT_IDLE_DETECTION_SECONDS = 120`，与 `tracker.ts` 的 `IDLE_TIMEOUT_MS = 120_000` **同源镜像、改一处必须同步另一处**），于是家长设 5 分钟就**第 5 分钟报**、文案也写 5 分钟（改前是「两者相加」、设 5 实际约 7 分钟）。**已知边界**：阈值 ≤ 2 分钟时 idle 实际生效值约为 2 分钟（检测窗口即下限，页面允许最小 1 分钟，**不加 UI 限制**）。`away` 分支不变（`hidden_since` 即离开时刻，本来就是字面语义）。**判定时机三处缺一不可**：心跳时（学生切走后不回来，正是家长最需要知道的场景）+ `end` 时（覆盖「最小化后直接关页面」）+ **`closeStale` 惰性收尾时**（补判「后台 tab 被浏览器冻结 / 关闭时 `end` fetch 丢失 → 心跳全断」的漏报盲区）。
5. **防轰炸与分级**：同一 `student_id` + 同一 `type` **30 分钟内只写一条**（心跳每 30s 一次，不去重会刷屏）；**级别**：走神恒 `info`（走神 ≠ 问题）、闲聊 `warning`、情绪/敏感沿用既有规则（`warning`/`critical`）。**⚠️ Banner 的可见性口径已被 2026-09-20「及时可见」批推翻**：`ParentLayout` 顶部改挂 `AlertBanner`，覆盖家长名下**全部孩子、全部级别（含 info 级走神）**，配色按**最新一条**的 `level` 映射（`warning`/`critical` → 红，其余 → 橙）；**不再按「当前选中孩子」过滤**（走神预警不应取决于家长当时选中了谁）。预警**列表页**行为不变。
6. **写入永不阻断主链路**：辅导链路与心跳链路的判定 + 写入**整段 try/catch、失败只 `logger.warn`**，且一律 **`void` 调用、不 `await`**（心跳路径尤其重要：判定含一次 DB 往返，`await` 会把它静默叠加到心跳响应上）。
7. **保留期**：`safety_alerts` **不自动清理**（全仓无 scheduler），由管理员**手动**清理 30 天前的行（`GET/DELETE /api/admin/alerts/expired`，含未读、不可恢复，阈值固定 30 天常量）。
8. **已知天花板**（设计取舍，不是缺陷）：① 「家长来了迅速切回来」「小窗口摆在旁边」技术上测不到；② 「前台发呆」与「认真阅读/思考」无法区分（120 秒无输入即判 idle，靠默认保守阈值 15 分钟 + 家长可调 + 只记 `info` 缓解）；③ 只移动鼠标、窗口失焦/聚焦、缩放窗口**不算**「有操作」；④ **浏览器崩溃/被强杀/断电**的会话（无 `pagehide`）不做阈值判定 → 走神预警永不产生；⑤ 预警**不是实时推送**（无 WebSocket/短信）：家长端靠 `AlertBanner` **每 30s 轮询** `GET /parent/alerts/unread`，端到端最坏 ~60s（学生心跳 0–30s + 轮询 0–30s）；家长不在线时下次打开后 ~30s 内弹。

### 走神预警「及时可见」批变更（2026-09-20）

**起因（实测复盘）**：用户实测「学生进语文专项训练 → 同浏览器开新 tab → 另一浏览器登家长号等 1 小时」，家长侧毫无感知。查库还原（`student_id=7`，阈值 2/5 分钟）：18:03:19 会话 13 变 `away` 后**再无任何心跳、无 `end`**；18:15:28 与 19:26:27 两条 idle 预警其实**已落库**（`safety_alerts` id 25/26）—— 但既没有推送面，`away` 那条又因心跳全断而**永不判定**。

1. **idle 口径改字面语义**：`alert_idle_minutes` 现在从**最后一次操作**起算（服务端对 `hidden_since` 补回 120s 前端检测窗口，`CLIENT_IDLE_DETECTION_SECONDS`）。**已知边界**：阈值 ≤ 2 分钟时 idle 实际生效值约为 2 分钟（检测窗口即下限）。`away` 不变（离开时刻起算）。
2. **`closeStale` 补判**：惰性收尾时对被关会话里 `client_state='hidden'` 的段补判阈值 —— 覆盖「学生端后台 tab 被浏览器冻结 / 关闭时 `end` fetch 丢失 → 心跳全断」的漏报盲区。**判定时机因此从两处变三处**（心跳 / `end` / `closeStale`）。
3. **新端点 `GET /parent/alerts/unread`**：家长端 Banner 每 30s 轮询；服务端先对名下**全部孩子**跑 `closeStale`（补判，失败只 `warn`）再返回未读（`unreadOnly`，最新 5 条 + 总数）。⚠️ 补判的写入在 `maybeRecordHiddenAlert` 内部仍是 `void`（不破坏该方法的调用纪律），与随后的 SELECT 存在竞态 → 补判出的预警**通常下一次轮询才可见**。
4. **Banner 替换**：`ParentLayout` 顶部由旧 banner（仅路由切换刷新、只看当前选中孩子、排除 info）换成 `AlertBanner`（30s 轮询 + 路由切换即刷、**全部孩子、含 info**；**点击即已读** → 并发 `PATCH /parent/alerts/{alertId}/read` + 跳 `/parent/alerts`）。**上一批「info 只进列表页」的裁决被本批显式推翻**；预警**列表页**行为不变。
5. **明确不做**（spec §2）：WebSocket/SSE 推送基础设施、系统级推送（APNs/FCM）、Banner 的「不看不消失」关闭钮、多孩分孩子 banner（聚合展示即可，详情在预警页看）。

### 5.29 错题补偿套题（相似题专项练习，2026-09-21）

数学考试 / 数学专项判错后，**征得学生同意**再生成「相似题套题」（5 个端点见 §4.18 的 Training 分组，均 student JWT，三个 POST 按 Nest 默认返回 **201**）。作答单位仍是「题」，但**不入错题本、不参与主线清零门禁**（PRD §6.3 / §7.10）。设计见 `docs/superpowers/specs/2026-09-21-remediation-set-design.md`。

```text
考试交卷结果页 / 数学专项完成页
  · RemediationOfferCard（Banner warning 橘底 +「跳过」/「生成练习」）
  · POST /generate {source, sessionId, wrongQuestionIds?}
       │  同步：按 (kp_id, type, difficulty) 建组 + 题库抽题（±1 难度档，每组 3 题）
       │  AI 补题 fire-and-forget（ai_pending_count 记缺口，不 await）
       ▼
三卡页 /student/training/home 提示条（GET /me：active && 未关闭 && 未答对 > 0）
  · GET /questions 取未答对项
  · POST /answers 逐题提交（主观题 POST /self-assess）
       · 判题 JudgeCore（source='remediation'）→ 答对置 is_correct=1 + 首答发分
       · 全部答对 → 后端 deleteSet（整行删除）→ 前端回训练首页
       · 本轮答错的题留在套题里，重拉后再战一轮
```

1. **触发**：考试交卷结果页与数学专项完成页内嵌同一张询问卡 `RemediationOfferCard`（`Banner type="warning"` 橘底 + 「跳过」/「生成练习」两个按钮）。学生点「生成练习」→ `POST /generate`。考试来源由后端从会话推导错题（会话必须属于本人且**已交卷**，否则 404 / 400）；专项来源前端传 `wrongQuestionIds`，**后端不信任**——逐个回查错题本，只认 `source='targeted'` 的未清错题（防伪造题号刷分）。**生成不挂在交卷响应路径上**：同意生成的这次请求只同步做「建组 + 题库抽题」即返回。
2. **生成**：按 `(kp_id, type, difficulty)` 三元组建组（`remediation_groups` 唯一键 `uniq_rgroups_triple` 兜底并发去重，INSERT 撞键即跳过）；每组从题库抽题（同 kp / type、**±1 难度档**放宽），不足 3 题的部分交 AI 异步补题（`ai_pending_count` 记缺口，fire-and-forget、**不 await**）；错题**全无 primary 考点**时整组跳过（计入 `skippedNoKp`）。无错题 / 错题全下线 / 本次新建却一组未建 → **不建套题、全 0 返回**（`setId: 0`，避免留下 0 题的 active 空套题）；已有 active 套题则**追加合并**（不是新建）。
3. **提示**：训练三卡页 `GET /me` 返回 active 套题概要，顶部显示「相似题专项练习待完成：N 题 / M 组」提示条（条件 `active && 未关闭 && (itemCount - correctCount) > 0`），可关闭、点 CTA 进作答页。`GET /me` 顺带对 `ai_pending_count > 0` 的组做**惰性重试**（覆盖进程重启悬挂的 AI 补题）。
4. **作答与清零**：作答页 `GET /questions` 取未答对项（含渲染数据，`options` 可为 null；题被下线则直接标对防套题死锁）→ 逐题 `POST /answers`（主观题走 `/self-assess`）→ 答对置 `is_correct=1`、**首次作答即发分**（幂等键 `rem:<item.id>`）→ **全部答对时后端 `deleteSet` 整行删除**（不是置状态），前端回训练首页；本轮答错的题留在套题里，重拉后再战一轮。判题 `source='remediation'`，**不入错题本、不清零原错题、不发 `error_fix`**。

---

### 5.30 PC App 单次学习锁定：登录取或建 → 轮询兼心跳 → 家长解除（2026-09-23）

学生**登录**（Electron 壳、真全屏 kiosk）→ **锁定窗口内不能登出** → 家长可提前解除 / 到点自动解除。端点见 §4.25，设计见 `docs/superpowers/specs/2026-09-23-pc-app-study-lockdown-design.md`。

```text
学生登录（Electron 壳；家长/管理员才是普通窗口）
  │
  ▼
POST /api/student/learning-sessions          ← 取或建（幂等，显式 200）
  │  先 findOpen：命中 → touch(last_seen_at) 后原样返回既有行
  │       └─ 关键：绝不重算 lock_expires_at（否则重启即重置时钟）
  │  未命中 → 读 controls.session_lock_minutes 快照 → insertOpen
  │       └─ lock_expires_at = DATE_ADD(NOW(3), INTERVAL ? MINUTE)（DB 侧时钟）
  │       └─ 撞 uniq_lsessions_active(1062) → 回读既有行返回（DB 级保证单会话）
  ▼
客户端每 10 秒 GET /api/student/device-commands        ← 轮询兼心跳
  │  ┌── 单事务 ────────────────────────────────────────────┐
  │  │ ① pending 超 10 分钟 → expired（惰性兜底）            │
  │  │ ② 刷新 last_seen_at（判「在线」的唯一依据）           │
  │  │ ③ 取 pending 命令 ④ 认领为 consumed                   │
  │  │ ⑤ 遇 unlock → 落 unlocked_at / unlocked_by_parent_id  │
  │  └──────────────────────────────────────────────────────┘
  │  返回 {commands, lock}；lock 供客户端**对账**（服务端是唯一真源）
  ▼
家长端（Web，30s 轮询预警之外另走这两个端点）
  · GET  /api/parent/students/{id}/learning-sessions  进出时间（online 由后端算好）
  · POST /api/parent/students/{id}/device-commands    {command:'unlock'}
        └─ ⚠️ 没有进行中会话 → 409/1001，不写任何命令（主防线）
  ▼
学生端下一次轮询拿到 unlock → 本地解锁（并落库 unlocked_at）

登出：PATCH /api/student/learning-sessions/{id}/end（幂等；非本人 → 404/1002）
到点：lock_expires_at 过期即自动解除（客户端本地判定 + 服务端 lock 对账）
```

1. **「一个学生同时只有一个进行中会话」由 DB 强制**，不靠 check-then-insert：`learning_sessions.active_student_id` 是**条件式 VIRTUAL 生成列**（`IF(ended_at IS NULL, student_id, NULL)`）+ 唯一键 `uniq_lsessions_active`。客户端重启后再调取或建会撞唯一键 → 仓储回读既有行返回**同一个** `lock_expires_at`（`insertOpen` 捕获 1062）。**必须 VIRTUAL 不能 STORED**（STORED 要重建整表、被外键以 ERROR 1215 挡住）；**验证生成列必须用真表**（临时表没外键，会得假阳性）。
2. **锁定时长是快照**：`lock_minutes` 在会话开始时写入，家长事后改设置**不影响本次**（避免「家长改一下就把孩子当前锁延长/缩短」这类不可预期行为）。
3. **家长命令的时效性靠两道**：主防线是下发时「没有进行中会话就 409」；`pollAndConsume` 里超 10 分钟的 `pending` 置 `expired` 只是兜底（防止极端时序下一条陈旧 `unlock` 去解锁**将来某次**锁定）。
4. **轮询兼心跳，且只有它写 `last_seen_at`**：家长端「进出时间」的 `online` 完全由它推导（45 秒窗口 = 容忍 4 次丢包）。**不新增独立心跳端点**——多一条路径就多一处能写出不一致的 `last_seen_at`。
5. **埋点写入永不阻断主链路不适用于本模块**：这是**管控状态**而非埋点统计 —— 事务里 ④⑤ 同生共死，失败即回滚并向上抛（不做 catch-and-warn）。

---

### 5.31 显式事件采集链：tracker 队列 → `/api/track/events` → `behavior_events`（埋点 Phase 2，2026-10-09）

显式行为事件的端到端链路（端点在 §4.23，服务端权威打点在 §4.28 / delta spec §4）。**会话生命周期**（start/heartbeat/end → study_sessions）见 §5.25，本条是它旁边**并行**的行为事件流。

```text
前端 tracker.trackEvent(event, {module?, scene?, props?, ...})
  · 只入内存队列，不直接发请求；入队即检查批量阈值
  · 节流：page_view 同一路由 30s 内去重；card_flipped 每卡每次进页只记首翻
  ▼
flush 触发（四条，先到先冲）
  · 队列满 20 条（服务端单批上限 50，前端 20 一批）
  · 10s 定时 flush（仅会话运行时 armed；纯浏览攒下的事件由路由离开 / pagehide 兜底）
  · 路由离开（onRouteChange）
  · window.pagehide
  ▼
POST /api/track/events  {events: [...]}（student JWT，@Post 默认 201）
  · Zod parseInput：整体形状 / 批量 1-50 → 非法 400/1001
  · subjectId 只查「在售学科」（与 study-sessions start 同口径，不校验学生归属）→ 未知 1001
  ▼
EventsService.recordMany（逐条 sanitize，bad 条目计 rejected、不整体失败）
  · event 未登记 EVENT_TIER 字典 → 拒写
  · client 白名单（7 项）拒伪：answer_submitted 等服务端权威事件伪造 → 计 rejected
  · module/scene 不在白名单 → 落 NULL 不报错；props 序列化 >2KB → 拒该条
  · tier 由字典写时决定，调用方不可覆盖
  ▼
behavior_events（迁移 2026-10-09_behavior_events.sql；180 天清理归 Phase 3）
  · DB 失败 → 500（本端点属允许直接 500 的采集路径，§4.23 注）
  ▼
前端传输层 .catch(() => {}) 全吞（失败丢弃不重试）
```

**pagehide 丢弃口径（裁决 4）**：`pagehide` 时刻先 flush 一次，但 flush 是异步 fetch——**未及发出的尾部事件直接丢弃**，`sendBeacon` 兜底端点**有意不做**（与 tracker「失败丢弃不重试」口径一致）。

**服务端权威事件不走本端点**：`answer_submitted` / `points_awarded` / `exam_submitted` / `special_unit_judged` 等 11 项 server 来源事件由各业务收口点直调 `EventsService.track()`（fire-and-forget，一切异常只 warn，绝不影响主链路）；**全链路只认 EventsService 一个写入口**（字典定 tier / 未登记拒写 / track 吞异常），任何绕过它直插 `behavior_events` 表的写法都算破坏隐私三道锁第一道。**`exam_submitted` props（2026-12-20）**：`{paperId, scope: 'full'|'selected'}`，选题会话另带 `selectedQuestionCount`（选中的原卷题号组数，不是题目行数）；仍由 `finalizeSession` 唯一收口（四条收卷路径全覆盖），运营考试漏斗仍按 `event='exam_submitted' AND module='exam'` 统计、口径不变，事件流可按 `props->>'$.scope'` 区分整卷与选题。

**字典占位（本期无发射点，勿当缺陷修）**：`card_flipped`（全仓无翻卡 UI）、`study_session_idle`（空闲信号由心跳 `state:'hidden'` 承载，不单独发事件）——两者保留字典位防未来拼写漂移。

---

### 5.32 运营聚合查询链：AdminNav → `/api/admin/analytics/*` → 只读 SQL（埋点 Phase 2，2026-10-09）

```text
admin 分析 8 页（AdminLayout + AdminNav，/admin/analytics 及 7 个子页）
  · 时间窗选择器：默认近 7 天；窗口变化只改 query，不换页
  ▼
GET /api/admin/analytics/{overview,modules,funnel,retention,devices,quality,llm-tokens,llm-calls,requests,events,cohort-compare,api-usage}
  · 全部 @Roles('admin')，只读 GET，无写路径
  ▼
OpsAnalyticsService
  · parseWindow：from/to 往返校验（2026-02-30 类输入拒绝）、from>to 拒绝、缺省近 7 天
    ——窗口边界全部在应用层算好再传参，SQL 内禁 CURDATE()/NOW()（DB 时区差一天会算错）
  · 白名单校验：funnel.module / cohort-compare.metric,outcome / llm-tokens.groupBy / llm-calls.success
    （越界 400/1001，绝不把用户输入拼进 SQL）
  · 组装：分母 0 → null（缺口不写 0）；分页 page 解析
  ▼
OpsAnalyticsRepository（只读 SQL，一律 pool.query 不用 execute——LIMIT ? 占位在 execute 下被 MySQL 拒）
  · 动态条件只拼占位符数组；设备列名只从 DEVICE_COLS 常量取
  ▼
全局 ResponseInterceptor 统一包 {code, message, data} → 页面渲染
```

**查询面注意**：① devices / cohort-compare **不过滤 status**（与 overview/modules 的 `status IN ('ended','abandoned')` 口径**并存**，并列展示需重新裁决，见 §4.28 口径 6/7）；② `/events` 返回全部 tier（裁决 3），隐私三道锁只锁家长端查询；③ 聚合 SQL 不在本链路上写任何表（只读），埋点写入另走 §5.31 采集链与 `EventsService.track()`；④ `/api/track` 路径被 AnalyticsInterceptor skip（自指噪音：采集请求不再记一条 api_request_logs）。

---

### 5.33 做题入口：上传 → MinerU → 本地切题 → 选题 → 作答 → 判题 SSE（2026-11-08）

```text
/student/solve 录入（文字 + 最多 6 张图）
  · 前端 ensureJpeg（HEIC → JPEG）→ POST /api/files/upload?source=freeform → fileId
  ▼
POST /api/freeform/recognize {text?, fileIds[]}
  · 参数 / 归属 / MIME / 大小 / 张数校验（400/1001）
  · 无图：纯文字短路，直接 1 个候选
  · 有图：
      临时目录 os.tmpdir()/freeform-recognize-<uuid>/
      fileIds 顺序 → page_01.jpg / page_02.jpg …
      MinerU extract（模块级信号量 MINERU_CONCURRENCY，超时 SIGKILL；失败 502/5501）
      读 page_*.md（缺页 5501）→ 配图复制到 UPLOAD_DIR/freeform/<uuid>/ + 引用改写
      Markdown 拼接（<!-- page N -->）→ >24000 字符直接千问
      本地 LLM 切题（freeform_split：primary=local / fallback=qwen3.8-max）
      候选校验（≥1、≤20、figureUrls 为本批子集）→ 失败 502/5502
      临时目录 finally 删除；落盘配图保留
  ▼
选题页（前端）：候选单选 → 配图多选（AI 预选，学生可改）→ 题干可编辑 → 学科（1/4/5）+ 满分（1–100）
  ▼
作答页：题干 Markdown + 左编辑右预览 + 草稿白板（题干配图可拖入）
  ├─【答疑】→ 无会话先 POST /api/conversations（track=auxiliary, scene=aux_freeform, questionText 锚, title）
  │           → POST /api/ai/tutor/stream（mode=auxiliary，message + subjectId + modelMode）
  │             · 打开先 GET /api/ai/tutor/model-options 选本地/云端（本地不可用不显示本地按钮）；确认后带 modelMode
  │             · 服务端按 scene=aux_freeform → routeScene=freeform_tutor
  │             · 云端主备 qwen3.8-max→deepseek-flash（仅无输出时切备选）；都失败提示具体模型名
  │             · 学科：dto.subjectId → 会话 subject_id → math；模板 freeform/tutor/<科>.md
  │             · 学习信息由服务端从 DB 取（students.grade / progress → 教材 / units → 已学内容），只进 system prompt
  │             · user message 仍只有学生原话
  │             · 不走「详细解析」快路径（不查题库、不直出库解析）
  │           → 追问同端点；只答疑，不改分 / 不入库
  └─【提交】→ 勾选「附上草稿」时先草稿快照 → upload(source=freeform) → draftFileId
              → 无会话先建 aux_freeform 会话
              → POST /api/freeform/judge/stream（SSE）
  ▼
judge/stream（HTTP 200，text/event-stream）
  · 图片全部转 data URL 并按「原题图 / 配图 / 草稿 / 作答图」编号
  · FreeformJudgeCapability.stream（scene=freeform_judge，qwen3.8-max→deepseek-flash，thinking=true；
      仅主模型尚未输出任何 reasoning/content 时切备选；都失败 error 5502 文案带具体模型名）
      → reasoning / content 增量原样转发
  · 结束后取最后一个 ```json 块 → zod 校验；失败再走一次非流式结构化提取（仍失败 error 5502）
      → 清洗正文 content(replace:true)
  · 落库（关键写 ①questions ②main_error_books；尽力写 ③dialogue.question_id ④ai_messages
          ⑤新建错题行的 main_error_books.dialogue_id）
      → result → done；写失败 error 5000（报告保留）
  ▼
前端：判题结果卡直接落在「作答」tab（结论/得分/我的答案/正确答案/完整报告），**不激活 AI 答疑 tab**；
      result 存 questionId，「再答一次」回编辑器后重提（重判同一条）；点【答疑】才进聊天
```

**做题错题重练（2026-11-10，无新端点）**：

```
错题本（GET /api/training/error-book?subjectId=）筛出 source='freeform' 的未清条目
  ├─ 单题「重练」/「重练做题错题（N）」→ 前端写 sessionStorage 队列 → /student/solve?redo=1
  ├─ 做题页直接进作答（题干只读、学科/满分锁定 = fullScore，缺省 10）
  ├─ 提交 POST /api/freeform/judge/stream（带 questionId，重判同一条；figureUrls 来自题干）
  │    · 满分 → clearUnclearedByStudentQuestionId；不满分 → 保留
  │    · 不发积分 / 不写 practice_results / 不更新掌握度 / 不 bump level
  └─ 结果卡「下一题」继续 / 「返回错题本」清队列回列表
```

- 重练请求的 `figureUrls` 只对 `questionId + source=freeform` 宽松：无权图跳过、不报错；首次提交仍严格 `1001`。
- 普通错题练习（`POST /api/training/judge`）对 freeform 仍 `400/1001`，题池不变。

**错误码**：

| 阶段 | HTTP / code | 触发 |
|---|---|---|
| 上传 / 识别入参（文字、fileIds、归属、格式、大小、张数） | 400 / 1001 | 参数校验失败 |
| MinerU 失败 / 超时 / 缺页 | 502 / 5501 | 「图片解析失败，请重试或手动输入题目」 |
| 识图已停用 / 未配置 Token | 503 / 5503 | 「识图功能未启用，请手动输入题目」/「识图功能未配置，请联系管理员或手动输入题目」 |
| 切题模型失败（本地 + 千问都失败） | 502 / 5502 | 「题目切分失败，请重试或手动输入题目」 |
| 识别服务内部异常 | 500 / 5000 | 「AI 服务异常」 |
| 判题 `dialogueId` 不存在 / 非本人 | SSE `error` / 1002 | 对话不存在（HTTP 仍 200） |
| 判题入参 / 学科 / 满分 / 图片 / `dialogueId` 非数字 / 场景不符 | SSE `error` / 1001 | 参数校验失败 |
| 判题模型失败 / 尾部 JSON 解析失败 | SSE `error` / 5502 | 判题失败，可重试 |
| 判题落库失败 | SSE `error` / 5000 | 判题完成但入库失败 |

**口径钉子**：

1. **原题照片不入题库**：`questions.content` 只含题干 Markdown 与 MinerU 提取、学生勾选的配图（`/uploads/freeform/...`），原图只在 `uploaded_files` / 磁盘。
2. **freeform 题**：`source='freeform'`、`answer_verified=0`、`grade_band=NULL`、`full_score=maxScore`；判题成功且 `answer` 非空才入库；去重先 `content_hash`（去图片后题干）再**带学科限定的**前 20 字前缀，命中已有 freeform 题时用判题结果覆盖；判题后**异步补 `question_knowledge_points`**（`FreeformTagCapability`，失败只 warn）。**options 只存 label/text**，写库与读取（`parseOptions`）都剥 `isCorrect`。
3. **错题本**：判题仅 `totalScore < maxScore` 写 / 复用未清行（`source='freeform'`）；满分清零；判题本身**不发积分、不写 `practice_results`、不调 MasteryService**。**2026-11-14 起只答疑、没提交的题**：首次真实答疑后异步结构化建题 + 进错题本；已有判题报告 / 已有错题行（含已清零）不重建。
4. **练习池（2026-11-14 解禁）**：`source='freeform'` 不再特殊隔离；错题列表按 `answerable`（`answer <> ''`）决定是否可勾选，`POST /api/training/judge` 不再拒绝 freeform。挂 KP 后可进知识点专项；专项答错产生的 `targeted` 错题可进同类型；错题练习再次答错可触发变式（仅数学）。练习时按现有规则发分、更新掌握度。家长端 `TRACK_SOURCES.training` 含 `freeform`（与 `auxiliary` 同档）。
5. **会话隔离**：`ai_dialogues.scene='aux_freeform'`；**2026-11-14 起**「有聊天消息」的做题会话出现在【辅助答疑】历史（`scene=aux_qna,aux_freeform&hasChat=1`），可回放、可续聊；纯判题会话不显示。做题页本身仍不提供历史页，刷新回录入。
6. **交付**：环境检查 + 路由迁移 + schema 对账收敛为一条命令 `bash tools/freeform/setup.sh`；重启后端用 `node dist/main.js`。

---

### 5.34 学生精选题单：推荐 → 聚合 → 年级发布 → 打开作答 → 度量（2026-11-28）

```text
学生完成专项/错题作答（已有作答事实）
  → POST /api/student/featured-sets/recommend {questionIds}
      → 校验：在架 + 有标准答案 + 非 freeform + 同学科 + 本生做过 + 当日新题集 <10
      → contentKey = sha256(subjectId + ':' + 排序去重 questionIds)
      → 同连接事务：幂等 upsert 题集 →（仅新建）写 items → INSERT IGNORE 推荐票
      → 201 {setId, alreadyRecommended}
  → GET /api/research/featured-sets：按 review_status 分页，推荐人数/年级分布只来自 GROUP BY 聚合
  → GET /api/research/featured-sets/{id}：只读题目 + 聚合 + 各年级 publication（无学生身份）
  → POST /api/research/featured-sets/{id}/publish {title, gradeCode}
      → 锁题集、禁用 rejected；有效同年级只改标题，否则新增 publication（独立标题 + reach_count 快照）、置 approved
      → 200 {publicationId}
  → 学生 GET /api/student/featured-sets → 当前 grade_N / published / 至少一题在架 / 非本人推荐的完整列表
    学生 GET /api/student/featured-sets/unread-count?subjectId= → {count, latest}（训练首页 Banner，按当前学科）
  → POST /api/student/featured-sets/publications/{id}/open
      → 事务：FOR UPDATE 锁 publication → 校验年级/状态/在架 → 建服务端 session
        （写 special_practice_sessions.featured_publication_id）→ 幂等标已读 → 返回 {mode:'featured', sessionUid, ...}
  → 运行器复用 TargetedRunPage（sessionId=null、用服务端 sessionUid）
      → 判题/自评：服务端按 sessionUid 查到 featured session 后强制 suppressErrorFixPoints=true
      → 照常写 special_answer_records / 错题本（不发 training_sessions / point_ledger / error_fix）
      → 结果页无积分元素，完成写专项 session 完成时间，返回 /student/profile
```

**关键口径**：

1. **隐私**：教研只读推荐人数 + 推荐时年级聚合，不可反查个人（PRD §11 裁决 C1，§4.33 注）；学生看不到推荐者身份；不新增 `behavior_events` 与 `SubscriptionGuard` 豁免。
2. **一次性投递**：按发布时目标年级匹配，学生升年级后不再投递；撤回/全部下架后打开报 1002、不写已读；撤回后重发清空旧 read 行形成新未读。
3. **积分隔离**：featured 会话不发积分、不写 `training_sessions` / `point_ledger`，但照常写练习历史与错题本；`error_fix` 由服务端依据 `featured_publication_id` 强制压制，不信任客户端布尔值。
4. **度量**（首发后 14 天，`tools/db/featured_question_set_metrics.sql`）：推荐学生数 = 去重 `student_id`；触达数 = `SUM(reach_count)`；打开数 = 去重 `(publication_id, student_id)` 已读；完成数 = 至少一条 session 完成，按 `(featured_publication_id, student_id)` 去重。重复打开同一 publication 不重复计完成。不达标判据见设计 spec §12。

---

### 5.35 训练结果页按需流式解析（2026-12-16）

```text
结果页打开（专项/错题/考试/分段练习）
  → GET /api/training/questions/explanations?ids= 只读预取已有思路/解析（不等待、不触发）
  → 学生点「查看解析」：
      ├─ 已有内容 → 展开已有段（思路 → 解析）
      └─ 无内容且有参考答案 → 选「本地模型 / 云端模型」→ POST .../explanation/stream {mode}（语文记叙文走 chinese_narrative 专属解析提示词，输出通用解析并写回缓存）
           → 服务端校验（题目/参考答案）→ 免费路径（仅已有解析直接 done 不占配额；长答案仍走模型）
           → 检查同题在途(409) → 每学生在途 1(409) → 10 分钟 10 次(429)
           → SSE：meta → reasoning/content → done（写 questions.explanation）
                  或 error（local_unavailable / cloud_unavailable / generation_interrupted）
           → 前端停止/卸载 abort → 服务端中止上游、部分内容不写库、finally 释放名额
```

**关键口径**：

1. **训练轨不自动生成**：`POST /api/training/judge` 与 `POST /api/training/self-assess` 不再调 `ExplanationCacheService.ensureExplanation`（主线练习判错/自评仍保留，且缓存服务钉死 `modelKey:'local'`，不受云端 `explanation` 路由影响）。
2. **模型选择**：`mode=local` 固定 `modelKey=local`；`mode=cloud` 走 `llm_routes.explanation` 按学科路由——`math`：`qwen4-max` 主、`deepseek-flash` 兜底（2026-12-21 起，此前为 qwen3.8-max）；`physics` / `chemistry`：`qwen3.8-max` 主、`deepseek-flash` 兜底；`chinese` / `english` / `politics`：`deepseek-flash` 单模型无 fallback。已有库用 `npx tsx src/scripts/set-explanation-route.ts` 幂等更新，重启后端或后台保存路由后生效。
3. **频控与并发**：单实例内存限流（同 `ExplanationCacheService` 口径）；仅统计真正进入模型调用的请求；停止/重试仍计入已发起次数。
4. **失败文案**：云端模型不可用 `cloud_unavailable` 固定「目前云端模型不可用，请联系运营人员！」；本地不可用且无输出时前端先确认是否切云端；生成中断 `generation_interrupted` 按情形显示——已输出内容后上游失败/异常「生成中断，请重试」、最终内容为空「生成结果为空，请重试」、控制器兜底捕获的非流式异常「解析生成失败，请重试」。停止/断开/思考过程均不落库。

---

## 6. API 与前端页面对照表

| 前端页面 | 路由 | 主要调用 API |
|---|---|---|
| P1.1 统一登录 | `/login` | `POST /api/auth/login`, `GET /api/auth/me` |
| 家长注册 | `/register` | `POST /api/auth/register` |
| P1.5 学科选择 | `/student/subjects` | `GET /api/content/subjects` |
| P2.1 星图导航 | `/student/star-map` | `GET /api/progress/students/{id}/star-map?subjectId=`（星图主数据）；`GET /api/progress/.../overview`（跨学科总览，可选） |
| P2.2 课程详情 | `/student/course-detail` | `GET /api/content/lessons/{lessonId}/cards`（卡片列表）；`GET /api/practice/uncleared-errors?subjectId=&lessonId=`（错题清零门禁，只看当前课之前的未清题；本课刚产生的错题不触发）；`POST /api/practice/bump-error-levels`（清零后仍错递增 level）；`POST /api/progress/update`（翻页上报进度）；卡片级讨论抽屉调 `POST /api/practice/discuss-card`；practice 卡「让 AI 讲一讲」抽屉调 `POST /api/practice/discuss` |
| P2.3 AI 讨论 | 已合并为抽屉 | 题目级讨论在 AnswerModal 内（`POST /api/practice/discuss`）；卡片级讨论在 CourseDetailPage 内（`POST /api/practice/discuss-card`）。均走 `POST /api/ai/tutor/stream` 流式。 |
| P2.4 课后作业 | ~~`/student/homework`~~ | **页面未实现**（占位路由已于 2026-09-20 删除）。规划端点：`GET /api/assessment/homework/{id}`, `POST .../answers`, `POST .../hint` |
| P2.5 作业解析 | ~~`/student/homework-result`~~ | **页面未实现**（同上）。规划端点：`GET /api/assessment/submissions/{id}/results` |
| P2.6 单元检测 | ~~`/student/unit-test`~~ | **页面未实现**（同上）。规划端点：`GET /api/assessment/exams/{id}`, `POST .../submissions`, `POST .../save/submit` |
| P2.7 期中期末 | ~~`/student/exam`~~ | **页面未实现**（同上）。规划端点：同单元检测，scope 不同 |
| P2.8 成绩报告 | ~~`/student/scores`~~ | **页面未实现**（同上）。规划端点：`GET /api/assessment/submissions/{id}/results`, `GET /api/knowledge-graph/.../weak-points` |
| P2.9 闯关奖励 | ~~`/student/reward-unlock`~~ | **页面未实现**（同上）。原规划端点 `/api/rewards/*` 已随 §4.12 废弃（2026-09-29，从未实现）；积分发放已在完课/交卷链路内自动完成，学生端只读走 `/api/points/me*` |
| P3.1 辅线首页 | `/student/auxiliary` | `GET /api/conversations?track=aux` |
| P3.2 知识点选择 | `/student/auxiliary/selector` | `GET /api/content/knowledge-points` |
| P3.3 拍照/输入答疑 | `/student/auxiliary/ask` | `POST /api/files/upload`, `POST /api/refinery/extract` |
| P3.4 辅线对话 | `/student/auxiliary/chat` | `POST /api/ai/tutor/stream` (mode=auxiliary) |
| P3.5 做题入口（自由做题，2026-11-08） | `/student/solve` | `POST /api/files/upload?source=freeform`, `POST /api/freeform/recognize`, `POST /api/conversations`（scene=aux_freeform）, `POST /api/freeform/judge/stream`, `POST /api/ai/tutor/stream`（答疑 / 追问） |
| ~~P4.1 错题本~~ | ~~`/student/error-book`~~ | **已废弃（2026-09-20 用户裁决）**：独立错题本页面从未实现，占位路由与主轨侧栏入口已删除；错题能力由训练轨错题练习 `/student/training/errors` 承担（`GET /api/training/error-book`） |
| ~~P4.2 错题重做~~ | ~~`/student/error-book/redo`~~ | **已废弃（同上）**：重做在训练轨错题练习页内完成（`POST /api/training/judge`，答对即清零） |
| ~~P4.3 解析与变式~~ | ~~`/student/error-book/variant`~~ | **已废弃（同上）**：变式生成本期未实现（`variation_questions` 表 0 引用）；解析已有内容走 `GET /api/training/questions/explanations`（只读预取），按需生成走 `POST /api/training/questions/{questionId}/explanation/stream` |
| P5.1 个人中心 | `/student/profile` | `GET /api/points/me`、`GET /api/points/me/ledger`；**精选题单卡片**：`GET /api/student/featured-sets`、`POST /api/student/featured-sets/publications/{id}/open`（§4.32） |
| P5.2 奖励册 | `/student/rewards` | `GET /api/points/me/rewards` |
| ~~P5.3 设置~~ | ~~`/student/settings`~~ | **已废止（2026-09-18 用户裁决）**：学生端不设独立设置页；手动护眼切换在学习沉浸页内，字号由学段（家长配的年级）决定 |
| P6.1 家长仪表盘 | `/parent/dashboard` | `GET /api/parent/dashboard`, `GET /api/parent/alerts` |
| P6.2 学情报告 | `/parent/report` | `GET /api/parent/students/{studentId}/reports` |
| P6.3 错题查看 | `/parent/errors` | `GET /api/parent/students/{studentId}/errors` |
| P6.4 AI 对话回放 | `/parent/chat-logs` | `GET /api/parent/students/{studentId}/chat-logs` |
| P6.5 目标设定 | `/parent/goals` | `GET /api/parent/students/{studentId}/goals/attainment` + `PUT .../goals/{metric}`（§4.24）。~~旧 `GET/POST/PATCH/DELETE .../goals`~~ **已废弃（2026-09-22 用户裁决）**：那四条**从未实现**且无 `metric` 维度 |
| P6.6 行为管控 | `/parent/controls` | `GET/PUT /api/parent/students/{studentId}/controls`（预警灵敏度）+ `GET /api/parent/students/{studentId}/points/settings`（**只读**展示兑换状态，开关本身在奖励管理页改）。见 §5.28 |
| P6.7 奖励管理 | `/parent/rewards` | `GET /api/parent/students/{studentId}/points`, `GET/PUT .../points/rules`, `GET .../points/ledger`, `GET/PUT .../reward-catalog`, `POST .../points/redeem`, `GET .../redemptions`, `PATCH /api/parent/redemptions/{id}`, `GET/PUT .../points/settings`, `GET /api/points/levels`（`...` = `/api/parent/students/{studentId}`；见 §4.21 / §4.22） |
| P6.9 异常预警 | `/parent/alerts` | `GET /api/parent/alerts`, `PATCH /api/parent/alerts/{alertId}/read`；**顶栏 Banner（所有家长页）走 `GET /api/parent/alerts/unread`**（30s 轮询、全部孩子、含 info 级；点击即已读并跳本页 —— 2026-09-20「及时可见」批替换了旧的 `GET /api/parent/alerts?studentId=&unreadOnly=1&pageSize=1`）。**侧栏「异常预警」入口为 UX 清单外的偏差**（不加则 Banner 点掉后页面不可达，已回写 UX 文档）。见 §5.28 |
| P6.10 账号设置 | `/parent/account` | `GET /api/parent/account`, `PATCH /api/parent/password`。⚠️ 原文写的 `GET /api/quota/current`、`GET /api/quota/subscription` 当时不存在（2026-09-20 注）——`/api/quota/subscription` 已于 2026-09-30 实现（§4.14）但**仍不在本页**：订阅状态卡在 P7.1 订阅中心，本批不放占位卡 |
| **P7.1 订阅中心** | `/parent/subscription` | **已实现（2026-09-30）**：`GET /api/quota/subscription`, `GET /api/quota/plans`, `GET /api/quota/usage`, `POST /api/billing/orders`(201), `GET /api/billing/orders/{orderNo}`（支付弹层 3s 轮询）, `POST .../cancel`(200), `POST .../confirm-paid`(200)。订单历史内嵌本页折叠列表（无独立 P7.2 页）；无优惠码（本期不做） |
| ~~P7.2 订单管理~~ | ~~`/parent/orders`~~ | **页面未实现**：订单历史并入 P7.1 订阅中心折叠列表（`GET /api/billing/orders`, 就地取消 pending 单），无独立路由 |
| ~~P7.3 优惠券~~ | ~~`/parent/coupons`~~ | **页面未实现**：优惠券/优惠码本期不做（用户裁决，spec §9；表已预留，下期立项） |
| 训练首页未读 Banner（2026-11-28） | `/student/training/home?subjectId=` | `GET /api/student/featured-sets/unread-count?subjectId=`（只提示当前学科）；「查看」直接打开最新未读题单 `/student/training/targeted/run`（§4.32） |
| 教研精选题单审核页（2026-11-28） | `/research/featured-sets` | `GET /api/research/featured-sets/pending-count`、`GET /api/research/featured-sets`、`GET /api/research/featured-sets/{id}`、`POST .../{id}/publish`、`POST .../{id}/reject`、`POST .../{id}/reopen`、`POST .../publications/{id}/withdraw`（§4.33） |

---

## 7. MVP 范围与延期项

### 7.1 MVP 必做（首发数学学科）

- 账号体系：注册、登录、家长/学生身份、子账号创建（强制年龄/年级）
- 内容查询：学科、版本、单元、课、卡片、知识点
- 主线学习：星图导航、卡片浏览、AI 讨论（限定范围）、课后作业、单元检测
- AI 辅导：苏格拉底式辅导、提示、讲解、主观题按步骤给分、兜底机制、温和阻断
- 错题本（主线错题本，全系统唯一）：自动录入、重做、清零、级别提升
- 家长端：仪表盘、报告、错题查看、对话回放、目标、管控、预警、奖励管理
- 文件上传与实时识别（拍照解题）
- AI 额度查询与预警

### 7.2 P1 阶段

- 期中/期末考试完整闭环
- 错题变式 AI 生成 + 逻辑校验
- 批量 Refinery 任务管理
- 删除子账号
- 签名 URL 访问控制
- 学习路径推荐

### 7.3 P2 阶段

- **订阅购买与支付集成**：
  - 套餐列表展示（月卡/年卡、价格、折扣）
  - 优惠券/优惠码（支持百分比折扣和固定金额减免）
  - 订单创建与支付（微信支付、支付宝）
  - 支付回调与状态同步
  - 续费提醒与一键续费
  - 订单管理（查看历史、取消未支付）
- 手写识别专用 API
- 刷新令牌与多端设备指纹
- 语音交互
- 语文/英语学科扩展
- 爬虫系统管理接口
- 学情社群/教师答疑

---

## 8. 关键 DTO 示例

本节提供少量核心接口的请求/响应结构示例，供前后端开发参考。完整 Schema 参见 `openapi.yaml`。

### 8.1 登录

**请求**：
```json
POST /api/auth/login
{
  "username": "13800138000",
  "password": "string"
}
```

**响应**：
```json
{
  "code": 0,
  "message": "success",
  "data": {
    "token": "jwt_string",
    "user": {
      "id": "usr_xxx",
      "role": "parent",
      "name": "张三"
    }
  }
}
```

### 8.2 AI 辅导

**请求**：
```json
POST /api/ai/tutor
{
  "studentId": "stu_xxx",
  "mode": "mainline",
  "cardId": "card_xxx",
  "message": "这句话我没看懂",
  "attachments": [
    { "type": "image", "fileId": "file_xxx" },
    { "type": "file", "fileId": "file_yyy", "taskId": 42 }
  ],
  "dialogueId": "dlg_xxx"
}
```

**响应**：
```json
{
  "code": 0,
  "data": {
    "dialogueId": "dlg_xxx",
    "message": {
      "role": "assistant",
      "content": "好，我们先不急着记公式。你平时走路去学校……",
      "type": "socratic"
    },
    "safety": {
      "isLearningRelated": true,
      "alertLevel": "none"
    },
    "fallback": false
  }
}
```

### 8.3 提交作业答案

**请求**：
```json
POST /api/assessment/submissions/{submissionId}/answers
{
  "questionId": "q_xxx",
  "answerText": "x = 3",
  "attachmentFileIds": ["file_xxx"],
  "requestHint": false
}
```

### 8.4 错题重做（**已废弃，2026-09-20 用户裁决**）

> 本节示例的端点为已废弃的 `/api/error-book/*` 族（从未实现，见 §4.10）。**现行重做路径**
> 是训练轨错题练习：`GET /api/training/error-book` 取未清零错题 → `POST /api/training/judge`
> 逐题重做（答对即清零）。示例原文保留仅供溯源。

**请求**：
```json
POST /api/error-book/items/{errorItemId}/redo
{
  "answerText": "x = 5",
  "attachmentFileIds": []
}
```

**响应**：
```json
{
  "code": 0,
  "data": {
    "isCorrect": false,
    "levelUp": true,
    "newLevel": 2,
    "explanationId": "exp_xxx",
    "variationIds": ["var_xxx"]
  }
}
```

---

## 9. 变更日志

| 版本 | 日期 | 说明 |
|---|---|---|
| v4.77 | 2026-12-31 | **选题测试单场互斥 + 重开提前交卷**：`POST /api/exams/sessions` 请求体新增 `finishInProgress?: boolean`（仅选题测试，非布尔 400、整卷 true 400；true=先把该生该卷全部 in_progress 选题会话逐条按现有 `finalizeSession` 提前收卷（正常判分/错题本/`exam_submitted` 埋点，选题不发积分）再以本次时长/题号新建，校验失败不收卷）；取消「同卷未过期选题会话最多 3 场」并复用 `code=4104` 表示「存在未过期进行中选题会话需确认放弃」（message `本卷存在进行中的选题测试，请确认放弃后再开始新测试`）；未命中同范围续考且只有已过期未收卷行时逐条懒收卷后新建，不报 4104；不新增状态/错误码/DDL，其余端点与跨模块口径不变；web 准备页新增确认弹层（放弃并开始新测试 / 继续原测试或取消）与 4104 恢复，运行页仅更新选题离开文案。openapi.yaml 同步。 |
| v4.76 | 2026-12-31 | **教研题目五字段上限 20000 → 50000**：`PATCH /api/research/questions/{id}`、`PUT /api/research/papers/{id}/questions/{questionId}`、`POST /api/research/papers/{id}/questions` 的 `content`/`answer`/`explanation`/`approach`/`materialText` 校验上限统一放宽到 50000 字符；`questions` 对应五列由 `TEXT` 扩为 `MEDIUMTEXT`（迁移 `2026-12-31_questions_text_mediumtext.sql`）。openapi.yaml 同步。 |
| v4.75 | 2026-12-29 | **分段练习未自评按错收口 + 判题失败题可自评**：① `POST /api/training/paper-practice/sessions/{id}/groups/complete` 在保存本组记录前自动把组内待确认自评（`method='self_assess'` 且 `self_assess_state` 为 `NULL`/`default_incorrect`）收口为 `confirmed_incorrect`（`is_correct=0`），未自评不再阻塞关闭/保存；② `POST /api/training/self-assess` 请求体新增可选 `studentAnswer?`/`questionOrder?`：`source='paper_practice'` 且作答行不存在（判题失败从未落库）时，服务端先补一条默认错行（错题本 + 掌握度 error+1）再按自评结论结算（正确则清本回退，错误则保留错题）。端点路径不变，openapi.yaml 同步字段与描述。 |
| v4.74 | 2026-12-29 | **练习记录详情未作答不再隐藏答案/思路/解析**：`GET /api/student/practice-history/:source/:sessionId` 只对未作答占位行（`answer_text` 与 `method` 均 NULL）隐藏 `questionAnswer`/`questionAnalysis`/`questionApproach`；已结束的未作答（`method='unanswered'`/`'not_answered'`，如超时自动交组/跳题）与已作答一样返回。前端结果组件 `AnswerResultList` 统一放行未作答题的「查看解析」（思路/详解）与正确答案展示。端点路径与响应字段形状不变，openapi.yaml 同步描述。 |
| v4.73 | 2026-12-29 | **分段练习按组限时**：① 新增 `POST /api/training/paper-practice/sessions/{id}/groups/start`（200，Body `{durationMinutes?}` 1–300 整数，不传按题型默认：选择 5 / 填空·计算·简答 10 / 证明·圆综 15 / 代综·几综 20 / 新定义 25 分钟，组内各原卷题号组累加）；② `GET /api/training/paper-practice/sessions/{id}` 响应新增 `defaultDurationMinutes`、`activeGroup{questionIds,deadlineAt,remainingSeconds}`、`activeRecords`、`groupResult{timedOut,questions,records}`；超时自动交组，未作答有答案记 `method='not_answered'`、无答案记 `method='unanswered'`，待确认自评按默认错收口，结果页展示全组并允许查看参考答案/解析；③ `groups/complete` 确认本组记录后清空当前组状态；④ 判题/自评 `paper_practice` 归属校验要求题目在当前组，未开始本组拒绝、超时先自动交组再 409/4102。数据面：`special_practice_sessions` 加 `paper_group_question_ids`/`paper_group_deadline_at`/`paper_group_timed_out_at`（迁移 `2026-12-29_paper_practice_group_timer.sql`）。openapi.yaml 同步 1 个 path 与 4 个 schema/字段。 |
| v4.73 | 2026-12-29 | **教研共享题保存改为二选一**：`PUT /api/research/papers/{id}/questions/{questionId}` Body 新增 `sharedEditMode?: 'clone' \| 'update_original'`（默认 `clone`）；共享题选 `update_original` 时原地更新原题（所有引用卷同步，不查在途会话门禁、不克隆、`cloned=false`），前端编辑抽屉保存共享题时弹窗选择「生成新题 / 更新原题」。 | MVP |
| v4.72 | 2026-12-26 | **教研引入题写时复制编辑**：① 试卷详情 `questions[]` 新增 `shared`（`EXISTS(... pq2.paper_id <> pq.paper_id)`）；② 新增 `PUT /api/research/papers/{id}/questions/{questionId}`（200）：共享题保存自动克隆为本卷副本（`content_hash` 按 `db_loader` 同算法重算、冲突退 NULL；`source/source_year/grade_band` 取本卷；`answer_verified=1`；复制知识点含 weight/模型标签/override/学生屏蔽；本卷关联切到副本）再应用变更，独占题原地更新；共享分支受在途会话门禁约束——本卷有 `exam_sessions.status='in_progress'` 或未完成分段练习时返回 409/`4202`；③ 新增 `POST /api/research/papers/{id}/questions/{questionId}/fork`（201，单题幂等纯克隆，共享资料保存前由前端对本卷共享 cohort 逐个调用）；④ 审计复用 `question.update`（`target_id=副本id`、`after_json.clonedFromQuestionId`）；⑤ `cleanupUnreferenced` 的 questions 引用检查补 `material_text`；⑥ 教研抽屉共享题显示副本提示、保存切新端点、404 触发 `onStale` 关抽屉重拉、409 留抽屉可重试；共享资料保存前逐个 fork 本卷共用该文档且 `shared=true` 的题（任一失败中止不调材料接口）。无表结构变更、不改 data-refinery；openapi.yaml 同步 2 个 operation、2 个 schema 与 `shared` 字段。 |
| v4.71 | 2026-12-26 | **语文默写配置页新增「原文」卡片**：新增 `GET /api/training/dictation/passages/content?passageIds=1,2`（student JWT；`passageIds` 逗号分隔正整数，缺参/非法 400；复用默写抽题池闸门 `verified=1 AND memorize_required=1 AND is_active=1`），响应 `{passages: [{passageId, workTitle, author, dynasty, body}]}`。`GET /api/training/dictation/passages` 仍只出篇名+年级+册次、不下发答案字段；配置页顶部为「默写 / 原文」两张模式卡（默认默写），原文卡按当前所选篇目拉原文展示（未选则当前范围全部），与默写共用同一份选诗状态。openapi.yaml 同步。 |
| v4.70 | 2026-12-26 | **语文真题开放分段练习**：`GET /api/training/paper-practice/status`、`POST /api/training/paper-practice/start` 与判题/自评的 `paper_practice` 上下文放开 `subjectId=2`（module 新增 `chinese_paper_practice`）；试卷准备页语文仅展示全卷模拟 + 分段练习（`supportsSelectedExam` 仍仅数学/物理）；成绩发放走 `cn_paper`（幂等键不变）；练习记录/家长端/错题来源沿用既有 `paper_practice` 口径。openapi.yaml 同步 subjectId 枚举与说明。 |
| v4.69 | 2026-12-26 | **教研手动创建空白试卷**：新增 `POST /api/research/papers`（201；`title`/`subjectId`/`gradeBand` 必填，`grade`/`semester`/`year`/`district`/`examType` 可选；事务内校验学科存在 → INSERT `exam_papers`（`question_count=0`、`source_key='manual/<uuid>'`）→ 写 `paper.create` 审计；返回 `{id, title}`）。审计查询 `action` 枚举同步加 `paper.create`；教研试卷管理页新增「创建试卷」弹窗，创建后跳转详情页引用其它试卷题目；openapi.yaml 同步 POST /research/papers 与 `CreatePaperBody`/`CreatePaperResult`。无表结构变更。 |
| v4.68 | 2026-12-24 | **道法真题开放分段练习**：`GET /api/training/paper-practice/status`、`POST /api/training/paper-practice/start` 与判题/自评的 `paper_practice` 上下文放开 `subjectId=9`（与 1/2 同口径，module 新增 `politics_paper_practice`）；试卷准备页道法仅展示全卷模拟 + 分段练习（`supportsSelectedExam` 仍仅数学/物理）；成绩发放走 `politics_paper`（幂等键不变）；练习记录/家长端/错题来源沿用既有 `paper_practice` 口径。openapi.yaml 同步 subjectId 枚举与说明。 |
| v4.67 | 2026-12-24 | **道法简答题按采分点逐点核对（仅 politics + short_answer）**：新增道法专用 judgment 提示词 `judgment/politics.md`（按标准答案采分点判定答对/缺少/错误）；`JudgmentResult`/`JudgmentResultSchema`/`JudgeOutput` 新增可选 `hitPoints`/`missingPoints`/`wrongPoints`（仅道法简答题且 method='ai' 判错时有值，其它学科/题型/判对无这些字段）；结果页优先按「答对/缺少/错误」三组展示采分点核对。新提示词仍由 `judgment/politics` 现有模型路由（local→qwen3.8-max）判定，模型未切换；端点路径不变，响应新增可选字段（openapi 同步）。 |
| v4.66 | 2026-12-21 | **判题 analysis 接通（简答/证明出错原因）**：模型判定的非客观题答错时 `JudgmentCapability` 解析 `analysis`（errorType 之外），`JudgeOutput.analysis` 经 `/api/training/judge` 等响应下发并落 `special_answer_records.analysis`/`exam_answers.analysis`/`practice_results.analysis`，学生结果页与练习记录详情直接显示「出错原因」；客观题 exact 不产出 analysis，判对时 analysis=null；`ExamResultPage` 不再把 analysis 当解析兜底，历史详情解析只取 `questionAnalysis`。五个 judgment 提示词同步（判错必须写具体出错位置/要点，判对 analysis=null）。端点路径不变，响应新增可选 `analysis` 字段（openapi 同步）。 |
| v4.65 | 2026-12-21 | **数学解析云端主模型改为 qwen4-max**：`llm_routes.explanation/math` 由 `qwen3.8-max→deepseek-flash` 改为 `qwen4-max→deepseek-flash`（`model-routes.yaml` 新增 qwen4-max 模型并同步 seed/路由脚本与测试；已 seed 库新增 qwen4-max 模型行并更新 explanation 路由）；物理/化学仍 qwen3.8-max，语文/英语/道法不变。端点与响应字段无变更；openapi.yaml 同步。 |
| v4.64 | 2026-12-21 | **结果页去重与解析生成修订**：(1) 共享结果页移除单独的「查看参考答案」按钮，主观题无思路/解析时直接展示参考答案（自评对照），只保留「查看解析」入口；(2) `POST /api/training/questions/{questionId}/explanation/stream` 与 `ExplanationCacheService` 移除 `answer>=100` 长答案直写参考答案的短路，题库无解析时一律走模型生成标准题解；(3) 解析生成把题干/答案本地图作为 `题图N`/`答案图N` 的 `image_url` 送模型（最多 12 张），`explanation/solution.md` v2.0 强化完整题解、最优常规解法、独立验证与几何题必须内嵌 SVG 的要求。端点与响应字段均无变更。openapi.yaml 同步。 |
| v4.63 | 2026-12-20 | **真题考试三模式（全卷模拟 / 分段练习 / 选题测试）+ 试卷准备页**：`POST /api/exams/sessions` 请求体加可选 `questionNos`（非 null = 选题测试，仅数学/物理，时长 5-180 整数；按题号展开同题号小问写 `question_ids`、`scope_key='selected:<升序题号>'`，同范围续考、不同组合隔离；同学生同卷未过期进行中选题会话上限 3 场，超出 409 `code=4104`；选题测试不发积分）；新增 `GET /api/exams/sessions/in-progress?paperId=`（须声明在 `sessions/:id` 之前）；会话创建/状态/交卷/结果响应增加 `paperId`/`scope`/`questionNos?`；试卷详情响应增加 `subjectId` 与 `questions[].hasAnswer`；练习记录 `PracticeHistoryItem` 增加 `examScope`，选题标题 `选题测试：<卷名> · 题号摘要`；家长端考试场次/考试史/学科正确率与趋势只统计 `scope_key='full'`（活跃度仍含选题交卷）；`exam_submitted` props 增加 `scope`/`selectedQuestionCount`；`question_ids` 解析异常/空交集 → 500。数据面：`exam_sessions` 加 `scope_key`/`question_ids` 与索引（迁移 `2026-12-20_exam_selection_scope.sql`）。openapi.yaml 同步（1 新 path + 会话/详情/练习记录 schema 字段）。 |
| v4.62 | 2026-12-20 | **教研试卷题目增删与跨卷引用**：新增 `POST /api/research/papers/{id}/questions`（新建题目并挂入本卷，201）、`POST /api/research/papers/{id}/questions/reference`（引用同学科其它试卷题目加入本卷，201）、`DELETE /api/research/papers/{id}/questions/{questionId}`（从本卷移除；独占且无学生数据引用时物理删除并清理 research 图片，否则只解绑）。同事务同步 `exam_papers.question_count` 并写审计（`question.create` / `paper.question_add` / `question.delete`）；审计查询 `action` 枚举同步扩充；无表结构变更。教研详情页新增「新增题目」「引用其它试卷题目」入口与行内「删除」，抽屉新增模式复用编辑字段；openapi.yaml 同步三个 path 及 schema。 |
| v4.61 | 2026-12-20 | **数学新增题型「几综 / 代综 / 新定义 / 圆综」**：`questions.type` 白名单扩为 11 种（`geometry_synthesis`/`algebra_synthesis`/`new_definition`/`circle_synthesis`，code 与中考模型大类一致）；数据管线 `question_labeler` 数学提示词与 `ExamQuestion`/题型校验枚举同步，LLM 按新定义 > 圆综 > 几综 > 代综优先级判定多步综合解答题；教研 `PATCH /api/research/questions/{id}` 与训练 `targeted/start`/按题型专项接受新类型；四类均按主观题处理（自评模式直接 `self_assess`、不计入客观正确率、不进 `objectiveCount`），学生端题型标签/专项筛选/错题与不再展示筛选/打印留白同步。`questions.type` 为 VARCHAR(20)，四类 code 最长 18 字符，无需 DDL。openapi.yaml 同步枚举与说明。 |
| v4.60 | 2026-12-19 | **训练「讲一讲」传完整题目与多图**（端点与响应字段无变更）：训练轨训练页（专项/错题/相似题/变式）的 `questionText` 改为完整题面（材料 + 题干 + 选项，保留图片 Markdown 引用），复用 `aux_training` 会话时同步更新旧题面锚；`POST /api/ai/tutor/stream` 对 `aux_training` 自动解析题面锚里的题干/选项/材料图片（`/uploads` 走上传目录、其余走资产目录，跳过外链/越界/缺失；最多 12 张），替换为【图1】…【图N】并以带标签 `image_url` 部件随本轮消息送多模态模型；存量仅题干锚且与题库原文一致时用题库 options/material 补齐。仅注入模型输入，学生消息与持久化保持原话。openapi.yaml 同步描述。 |
| v4.59 | 2026-12-18 | **打标模型套餐补充默认模型与可用性持久化**：新增 `POST /api/admin/llm-plans/{planKey}/models/{id}/label-default`（显式 200，设 `is_label_default` 全局唯一 = `label_model_tags.py` 不传 `--model` 的默认模型）；`POST .../models/{id}/validate` 结果落库 `last_test_at/last_test_ok/last_test_message`，GET 列表返回 `isLabelDefault/lastTestAt/lastTestOk/lastTestMessage`（后台套餐列表直接显示模型名/状态/默认标记）。迁移 `2026-12-18_llm_plan_model_health.sql`；openapi 同步（1 新 path + 1 新 operation + schema 字段）。 |
| v4.58 | 2026-12-18 | **管理端打标模型套餐维护（llm_plans）**：§4.17 新增 10 端点——`GET/POST /api/admin/llm-plans`、`PATCH/DELETE /api/admin/llm-plans/{planKey}`、`PATCH .../status`、`POST/PATCH/DELETE .../models`、`PATCH/DELETE .../models/{id}`、`POST .../models/{id}/default`（200）、`POST .../models/{id}/validate`（200）。仅维护 `llm_plans`/`llm_plan_models`（**只服务 label_model_tags.py**；旧 `llm_models`/场景路由不动）；apiKey 加密落库/只回打码；`llm_plan_models` 新增 `is_default`（迁移 `2026-12-18_llm_plan_defaults.sql`），同名模型全局至多一个默认渠道，解析优先级 `is_default > OpenAI 协议 > priority DESC`。openapi.yaml 同步（7 path key / 10 operation 与 schema）。 |
| v4.57 | 2026-12-17 | **教研手动修正题目标签（知识点 + 中考模型）**：新增 `GET /api/research/questions/tag-options?subjectId=`（本学科知识点 + 数学模型大类/模型）；`GET /api/research/papers/{id}` 题目下发 `knowledgePoints` / `modelTags`；`PATCH /api/research/questions/{id}` body 新增可选 `knowledgePointIds`（1–3 个本学科知识点，整体替换 primary 关联）与 `modelTags`（仅数学，枚举/模型驱动类校验、最多 2 大类 3 标签，整体写入 `source='manual'`、`confidence=1.00` 并置 `model_tagged_at` + `model_tag_source='manual'`，`[]` = 人工清空并锁定；自动打标增量与 `--all` 均跳过人工改过的题）。两者的 before/after 写入 `question.update` 审计；不回改历史掌握度/作答。openapi.yaml 同步。 |
| v4.56 | 2026-12-16 | **做题判题写入练习记录**（端点与响应字段均无变更）。`POST /api/freeform/judge/stream` 判题落库后写入 `special_practice_sessions`（`module='freeform'`，`session_uid='freeform:{dialogueId}:{questionId}'`，标题 `做题 · 题干前20字`，`question_count=1`，立即 completed）+ `special_answer_records`（`method='ai'`，`isCorrect=verdict==='correct'`，`answer_text=学生作答`）；同会话「再答一次」按 `uniq_sar_session_q` upsert 覆盖，不新增记录；写入失败只 warn、不阻断判题。练习记录列表/详情沿用 `source=special`，列表标签按 `module='freeform'` 显示「做题」，详情不显示「来源」行且禁用推荐精选题单。openapi.yaml 同步描述。 |
| v4.55 | 2026-12-16 | **训练结果页按需流式解析**：新增 `POST /api/training/questions/{questionId}/explanation/stream`（student JWT，显式 200，SSE；`mode=local\|cloud`；事件 meta/reasoning/content/done/error；免费路径——已有解析/长答案 `answer>=100` 短路——优先于 409/429 频控；同题在途 1、每学生在途 1、每学生 10 分钟 10 次；断开/停止不写库）。`GET /api/training/questions/explanations` 保留为只读预取；`GET .../explanation-wait` 改为纯只读废弃（不等待/不触发生成/不写通知）；训练轨判错与自评不再自动生成解析。`ExplanationCacheService` 显式 `modelKey:'local'`，`llm_routes.explanation` 云端按学科配置（数/物/化 `qwen3.8-max→deepseek-flash`，语/英/道 `deepseek-flash` 无 fallback）。结果页四入口（专项/错题/考试/分段）接入按需生成，共享结果组件在无内容时可流式展示思考+解析、支持停止/重试与本地不可用切云端确认；任何页面不显示“解析生成中…”。openapi.yaml 同步。 |
| v4.54 | 2026-12-16 | **结果页移除“解析生成中…”占位**：共享结果列表（专项/错题/考试/分段练习）在题库既无思路也无解析时不再渲染解析区域或“解析生成中…”提示；有思路/解析任一才显示“查看解析”。结果页只读库、不轮询，异步解析生成可达数分钟，占位会长期停留。端点与响应字段均无变更，openapi.yaml 同步描述。 |
| v4.53 | 2026-12-14 | **练习记录「重做」落单题记录**（端点与响应字段均无变更）。`POST /api/student/practice-history/{source}/{sessionId}/questions/{questionId}/redo` 仍只回放原题、不发分，但答题页判题改为带 `sessionUid`/`title`/`questionCount=1`，由 `POST /api/training/judge` 惰性建单题 `special_practice_sessions` + `special_answer_records`，收尾调 `special-sessions/{sessionUid}/complete`；结果页自评同带 uid。重做记录可在练习记录列表回放并继续自评，交接体 `sessionId` 仍恒 `null`。`suppressErrorFixPoints:true` 保留，仍不发错题订正分。 |
| v4.52 | 2026-12-13 | **练习记录详情解析展示收敛**：思路/解析任一存在时按“思路 → 解析”展示已有内容；两者都不存在时不渲染解析区域，也不再显示“解析生成中…”或其他占位。历史回放不表达生成状态、不触发生成；考试结果页口径不变。端点与响应字段均无变更，openapi.yaml 同步描述。 |
| v4.51 | 2026-12-12 | **按题型 / 按板块题单按作答状态分层**：`POST /api/training/paper-types/start` 与 `POST /api/training/paper-sections/start` 的排序最前面加「没做过 → 未清错题 → 做过的」，层内保持原题型/板块与年份排序；做过的题不剔除、只降到队尾，counts 仍为完整池，端点契约不变。openapi.yaml 同步。 |
| v4.50 | 2026-12-12 | **专项结果页展示口径修订**：① 结果列表恢复题号，编号由各入口按自身口径传入（专项/错题 = 题单位次，考试/分段练习 = 卷内题号），不再把 `questionId` 当题号；② 主观题待自评显示待定图标、自评后按对/错展示，不再统一显示感叹号；③ “解析生成中…”只给客观错题，主观题（手判）一律不显示；④ 组结果页「今天到这里 / 继续下一组」改为 X / 箭头线性图标，主操作改为中性描边圆（去橘红实心）。端点无变更，仅共享结果组件与描述同步。 |
| v4.49 | 2026-12-10 | **教研可改私有资料（materialText）**：`PATCH /api/research/questions/{id}` 的 body 新增可选 `materialText`（≤20000；null/全空白 = 清空 `material_text`，未传 = 保持原值），与共享资料（`PUT /api/research/materials`）互不影响、可同时存在；图片差集扩到私有资料，审计记 `material_text` 前后值。明确材料语义：共享资料 = 多题共用文章（`material_url` 外置文档），私有资料 = 只属本题的补充语段（`material_text`）。openapi.yaml 同步。 |
| v4.48 | 2026-12-10 | **教研题目纠错补题型 + 试卷改名**：① `PATCH /api/research/questions/{id}` 的 body 新增可选 `type`（7 种题库白名单），用于补正数据管线误判的题型；`answer_verified` 仍只在改 `answer` 时置位。② 新增 `PATCH /api/research/papers/{id}`（`{title}`，去空格 1–200 字；无实际变更 400/1001），单事务写 `paper.update` 审计；审计查询 `action` 枚举同步加 `paper.update`。openapi.yaml 同步（2 path operation + `RenamePaperBody`/`RenamePaperResult`）。 |
| v4.47 | 2026-12-07 | **专项练习打印带答案（答案 + 思路 + 解析）**：新增 `POST /api/training/targeted/answers`（请求 `{questionIds}`，去重后最多 50 个；响应 `{answers:[{questionId, answer, approach, explanation}]}`，`answer` 恒为字符串、缺失为空串，思路/解析缺失为 `null`）。与开练题单分离——`targeted/start` 仍不下发答案/解析，仅在打印预览勾选「带答案」时按题号拉取。前端打印预览新增勾选，答案/思路/解析另起一页，每题标「第N题（来源：卷子名 第X题）」。openapi.yaml 同步。 |
| v4.46 | 2026-12-06 | **试卷题号增加考试阶段**：`GET /api/training/paper-positions` 新增可选 `examType`（`全部/期中/期末/模拟一/模拟二/零模`），响应选项平铺为年级+学期+考试阶段并返回阶段化卷长与题号统计；`POST /api/training/targeted/start` 的试卷题号模式新增 `examType`，统计和「未做→错题→做过最久」三个抽题池统一按考试阶段过滤。前端配置页新增考试阶段选择，切换后清空旧题号/档位并重拉；开练标题带阶段。旧数据中的「自建专题」已归入期末，「月考」导入时要求选择期中或期末。openapi.yaml 同步。 |
| v4.45 | 2026-12-06 | **考试逐题提交改为保存优先、后台判题**：`POST /api/exams/sessions/{id}/answers` 先写在途作答并立即返回 `{saved:true}`，JudgeCore 在服务端后台回填；交卷/超时自动收卷先等待该会话在途任务，异常或进程中断遗留的 NULL 行继续走补判。同题重交使用提交版本防止旧后台结果覆盖新答案。前端考试页只短暂等待保存确认，不再把模型判题显示成全屏“正在提交”。openapi.yaml 同步。 |
| v4.44 | 2026-12-03 | **分段练习逐组记录**：新增 `POST /api/training/paper-practice/sessions/{id}/groups/complete`，请求 `{questionIds}`，按原卷题号补齐小问并幂等写 `paper_practice_batch_records`；练习记录列表新增 `source='paper_practice'`，分段父会话从普通专项列表排除，批次详情只回放本批 `questionIds`。结果列表同步增加本组记录失败重试。openapi.yaml 同步。 |
| v4.43 | 2026-12-02 | **练习记录回放思路/解析合并**：`PracticeHistoryQuestion` 新增 `questionApproach`（`questions.approach`）；考试与专项详情查询都带出思路。练习记录与共享结果页在思路或解析任一存在时展示已有内容（思路在前、解析在后），仅两者都为空时显示“解析生成中…”。openapi.yaml 同步。 |
| v4.42 | 2026-11-28 | **试卷题号开放到其它学科**：`GET /api/training/paper-positions` 与 `POST /api/training/targeted/start` 的 `subjectId` 由仅 1 扩到 1/2/3/4/5/9；非数学按对应 `*_targeted` 档位校验、会话落对应 `task_code`；不传 grade/semester 时无卷选项返回空。抽题顺序同步为「未做 → 未清错题 → 做过最久」。openapi.yaml 同步。 |
| v4.41 | 2026-11-28 | **思路/解析展示补全**：批量拉取端点新增 `questions.approach` 映射，结果页展开解析时按“思路 → 详解”展示；教研精选题单详情带出 `approach`，解析与思路统一走共享 Markdown/LaTeX 管线。仅复用既有题目字段，无 schema 变更。openapi.yaml 同步。 |
| v4.40 | 2026-11-28 | **判题稳定性 + 精选题 publication 投递收敛**：① `isFeaturedSession` 只对 `ER_BAD_FIELD_ERROR` 且消息含 `featured_publication_id` 做窄降级，普通判题不再因精选 schema 未迁移而 500；核心表缺失仍抛错。② 结果页只展示题库已有解析，不显示生成中/刷新；移除结果题号，推荐按钮移至底部操作栏。③ publication 取消 `status` 与 `(set_id, grade_code)` 唯一键，改用 `withdrawn_at IS NULL` + 普通可空 `active_publication_key` 唯一键；有效同年级重发只改标题，撤回后重发新增 ID，不删除 reads。④ `featured_publication_id` FK 改 RESTRICT；重复 open 生成新 session，完成数按 `(publication_id, student_id)` 去重。openapi.yaml 同步描述。 |
| v4.39 | 2026-11-28 | **学生精选题单**（11 个端点，§4.32 学生 4 / §4.33 教研 7，数据流 §5.34）。学生列表 `{items,page,pageSize:20,total}`、未读摘要 `{count,latest}`、推荐 201 `{setId,alreadyRecommended}`、`open` 显式 200；教研列表同分页格式、pending-count `{count}`、详情含聚合与 publications；`publish/reject/reopen/withdraw` 均为状态迁移 POST 显式 200。错误码 1008 补「精选题每日新题集上限」（429）。删卷 RESTRICT 表由 7 张增至 **8 张**（加 `featured_question_set_items`）。`openapi.yaml` 同步 11 个 operation 与 7 个响应 schema。PRD §11 隐私裁决 C1：学习明细仅家长可见，教研只能看推荐票年级聚合。 |
| v4.38 | 2026-11-28 | **结果页批量拉解析改为纯读库**。`GET /api/training/questions/explanations` 不再等待在途生成（原「等 in-flight，60s 兜底」）、也不触发新生成：DB 有就给、没有给 null。根因：解析由强模型生成（实测单题 38s–8min），旧语义让每次答错后末题在「判题中」卡满 60 秒（`api_request_logs` 实测 latency 60004ms，而三次判题均 <50ms）。前端专项/错题练习/错题巩固也改为先渲染结果页、解析到达后合并。单题刷新 `explanation-wait`（120s，触发补生成）语义不变。openapi.yaml 同步。 |
| v4.37 | 2026-11-24 | **英语训练轨四模块（真题考试 / 专项练习 / 错题练习 / 薄弱点图谱）**。① 考试复用 §4.19 七端点、`subjectId=3`，无新端点；英语 `short_answer`/`proof` 走**显式自评**（闸门①，不依赖 `JUDGE_SUBJECTIVE_MODE`）。② 收卷新增**最高优先级分支**：无参考答案（`questions.answer` 空）**任何科目**统一落 `is_correct=NULL + score=NULL + method='no_standard_answer'`——不判、不计分、不入错题本、不要求自评（英语 974 卷 35 题全无答案；取代原「记错但不入本」口径）。③ 汇总新增 `unscoredCount`（无答案题数，已从 `totalCount` 与 accuracy 分母剔除）；`ExamResultItem` 新增 `method`、`hasStandardAnswer`，`needsSelfAssessment = hasStandardAnswer && method='self_assess'`。④ 任务码新增 `en_paper`（50 分/套、不限次）与 `en_targeted`（1/3/5/10 → 2/8/15/35，日限 5）；§4.18 `targeted/start` 学科表补 `3→en_targeted`。⑤ §4.5 `coverage` 口径改五学科。openapi.yaml 的 `ExamSummary`/`ExamResultItem` 同步。 |
| v4.36 | 2026-11-24 | **知识图谱开放英语**。§4.5 `weak-points` / `mastery` 的 `subjectId` 允许值由 `{1,4,5,9}` 扩到 `{1,3,4,5,9}`，错误文案改「subjectId 仅支持 1 / 3 / 4 / 5 / 9」（**删除「语文/英语…2/3 一律 400」中的 3**）；前端图谱页四个跳转动作（开始补这个 / 看错题 / 去专项练习 / 去考试）非数学一律带 `subjectId`，看错题同时保留 `kpId`。openapi.yaml 两个端点同步 enum 与 description。 |
| v4.35 | 2026-11-24 | **删除 `questions.material_method` / `questions.material_position` 两列**（迁移 `2026-11-24_drop_material_columns.sql`）。`materialPosition` 改为服务端按学科推导后下发：物理/化学/道法=`before`、语文/英语=`null`；API 形状不变，前端无需改。`material_method` 无读取方，一并删除；数据管线与三个存量回填脚本同步去掉该列。 |
| v4.34 | 2026-11-23 | **道法大题按小问拆题：题目载荷新增 `subNo` / `materialPosition`**。§4.18 `targeted/start`、§4.19 试卷详情/结果页、§4.29 练习记录详情的题目对象新增 **`subNo`**（小问序号；0=非小问，道法 26 题的 26(1)/26(2)）与 **`materialPosition`**（`'before'`=材料在题干上方；null=题干下方；练习记录详情只有该字段）。前端题目标识键改为 `26(1)`/`26(2)`，避免同题号小问作答串题；`subNo` 为 0/缺省时行为与旧版一致。openapi.yaml 的 `TargetedPracticeQuestion`/`ExamQuestionMeta`/`ExamResultItem`/`PracticeHistoryQuestion` 四个 schema 同步。 |
| v4.33 | 2026-11-20 | **语文文章文档化：题目载荷新增 `materialUrl`（与 `materialText` 职责分离）**。§4.18 `targeted/start`、§4.19 试卷详情/结果页、§4.29 练习记录详情/重做/同类型练习四处题目载荷在 `materialText` 旁新增 **`materialUrl`**（文章 Markdown 相对地址 `materials/chinese/{doc_key}/content.md`，无文章为 null）；`materialText` 自此只放题中素材，文章不再复制到每题 `materialText`。§5.16/§5.17 数据流 prose 同步。openapi.yaml 的 `TargetedPracticeQuestion`/`ExamQuestionMeta`/`ExamResultItem`/`PracticeHistoryQuestion`/`HistoryRunQuestion` 五个 schema 同步新增 `materialUrl`。 |
| v4.32 | 2026-11-20 | **教研员账号管理（admin 端）**。§4.17 新增 4 端点：`GET/POST /api/admin/staff`、`PATCH /api/admin/staff/{id}/status`、`PATCH /api/admin/staff/{id}/password`。**只管理 `admins.role='researcher'` 的行**（admin 行一律 404/1002），不提供创建 admin、角色变更、删除；创建角色由服务端固定 researcher，body 带 `role` → 400/1001（`.strict()`）。停用除 `is_active=0` 外还 `bumpAndReturnSeq('researcher', id)` + `SessionRegistry.bump`，**旧 token 立即 1013**。openapi 同步 3 个 path key / 4 个 operation + 3 个 schema。PRD §7.14「创建与变更路径」「管理职责·账号管理」同步。 |
| v4.31 | 2026-11-19 | **教研角色与内容纠错**。新增 §4.31 Research 分组 9 端点（`/api/research/papers*` 列表/详情/删除预览/删卷、`PATCH questions`、`GET audit`、images 上传/DELETE/GC），全部 `@Roles('researcher')`；试卷管理从 §4.17 admin 迁出（旧 `/api/admin/papers*` 三行删除、注记迁移，openapi 旧路径保留 `deprecated: true`）。题目可改五字段（answer/content/options/explanation/approach），须勾 `confirmedSource`；`answer_verified` 仅改答案时置位、`content_hash` 不重算；**改答案不回填历史判题/错题/积分/掌握度**。图片复用 `uploaded_files`（`source='research'`），落 `UPLOAD_DIR/research/`，三层清理 + 全局引用检查 + `content_audit_logs` 审计。§2 分组总表加 Research 行。详见 spec `2026-11-19-教研角色与内容纠错-design.md`。 |
| v4.30 | 2026-11-18 | **英语背单词错词池口径（用户裁决）**。① `POST /training/vocabulary/start` 勾 `onlyMyWrong` 时出词固定按 `student_word_progress.wrong_count` 降序（同错次按 `sort_order`、`id`），压过 `order`，`letter` 不生效（前端顺序区换成不可点的「错次从多到少」）。② `POST /training/vocabulary/judge` 新增可选 `fromWrongPool`：判 `correct` 时只清该学生该词 `wrong_count`（保留 `learned`/`last_seen_at`，不删行），普通背词（不带该标记）答对不清错次。③ 两个错次计数器自增 `LEAST(..., 2147483647)` 封顶，防有符号 INT 越界把判题打成 500。openapi.yaml 同步 `VocabularyJudgeRequest.fromWrongPool`。 |
| v4.29 | 2026-11-10 | **做题错题重练（无新端点）**。① `GET /api/training/error-book` 条目新增 `fullScore`（`questions.full_score`，重练满分，null 前端按 10）；② 做题错题从错题本「重练」回 `/student/solve?redo=1`，提交复用 `POST /api/freeform/judge/stream` 带 `questionId` 重判同一条，满分清零、不满分保留；③ 重练请求的 `figureUrls` 只对 `questionId + source=freeform` 宽松（无权图跳过），首次提交仍严格 1001；④ 不发积分/不写 `practice_results`/不更新掌握度/不 bump level，普通错题练习池不变。openapi.yaml 同步 `TrainingErrorBookEntry.fullScore`。 |
| v4.28 | 2026-11-09 | **做题入口三处修订**。① 录入分流：文字非空（含文字+配图）不走识题，直接进作答；`POST /api/freeform/recognize` 只在纯图片时调用。② 判题 `result` 事件新增 `correctAnswer`（模型 JSON 的 `question.answer`），前端在「作答」tab 的结果卡直接展示结论/我的答案/正确答案/完整报告，**不再自动切 AI tab**；只有【答疑】才进聊天。③ 答疑输出契约：Markdown + `$...$` + 内联 SVG + HTML，前端统一 `preprocessMarkdown` + rehype-raw + KaTeX。openapi.yaml 同步（judge result 示例）。 |
| v4.27 | 2026-11-08 | **做题入口文档收尾（Task 23 复评修复）**。① §4.30 落库顺序补 ⑤ `main_error_books.dialogue_id`（best-effort），与 §5.33 一致；② §4.30 `dialogueId` 的「404/1002」改述为「业务码 1002（HTTP 200；内部 404 在流内转成 `error` 事件）」；③ §4.30 / §5.33 的「与 auxiliary 同档…不进练习池」主语澄清为 freeform（`auxiliary` 仍可进训练错题练习池）。 |
| v4.27 | 2026-11-08 | **做题入口终审修复**。① 家长端对话回放**排除做题会话**：`GET .../chat-logs` 的 SQL 无条件排除 `ai_dialogues.scene='aux_freeform'`，`scene` 查询枚举与 `ChatLogItem` 同步移除 `aux_freeform`；详情 `chat-logs/{dialogueId}` 对 `aux_freeform` 与不存在同码（404/1002），不能靠直查 id 绕过列表。② `POST /api/conversations`：`scene=aux_freeform` 且未传 `title` 时，服务端按题干前 20 字生成「做题 · …」（无题干为「做题」），不再停在「辅线答疑」；显式 `title` 仍优先。③ 判题重判归属：带 `questionId` 且该题 `source='freeform'` 时，只允许「会话已锚定该题」或「该生错题本里有该题」，否则 400/1001（SSE `error` 事件），不再允许覆写他人题。④ 答疑（`scene='aux_freeform'`）的结构化题块**不入题库、不写错题本**。openapi.yaml 同步（chat-log enums、create title 缺省规则）。 |
| v4.26 | 2026-11-08 | **做题入口文档对齐实现（Task 23 评审修复）**。① §4.30 鉴权口径纠正：`POST /api/files/upload` 只要求登录（`JwtAuthGuard`，任何已认证角色），student JWT 只限定 `/api/freeform/*` 与 `POST /api/conversations`。② 判题 `dialogueId` 细分：非数字 → 400/1001、不存在 / 非本人 → 404/1002、场景不符 → 400/1001（均以 SSE `error` 事件下发）；错误码清单补 1002。③ 池隔离改为「**页面不可勾选 + 训练判题入口拒绝**（`judgeQuestion` 对 `source='freeform'` 返回 400/1001）」，删除「抽题 SQL 排除 `source='freeform'`」旧表述；家长端 `TRACK_SOURCES.training` 含 `freeform`（归 training 档）。④ §5.18 场景表补 `aux_freeform` 行；§5.33 补紧凑错误码表与落库步骤 ⑤（新建错题行 `main_error_books.dialogue_id` 尽力写）。⑤ `POST /api/files/upload`、`POST /api/conversations` 状态码按 Nest 默认记 **201**。openapi.yaml 同步（recognize `anyOf` 至少一项、fileIds `^[1-9]\\d*$`、chat-log scene enum 含 `aux_freeform`、judge dialogueId 1002、upload/conversations 201、error-book freeform 措辞）。 |
| v4.25 | 2026-11-08 | **做题入口（自由做题）**。新增 Freeform 分组与 §4.30 / §5.33：`POST /api/freeform/recognize`（题图/文字 → 候选题，**201**；`fileIds` ≤6；MinerU 失败 502/5501、切题失败 502/5502）、`POST /api/freeform/judge/stream`（SSE 200，事件 `start/reasoning/content/result/error/done`；错误以事件下发 1001/1002/5502/5000；落库 questions + main_error_books，不发分/不写 practice_results/不更新掌握度）；`POST /api/files/upload` 的 `source` 改为 query 白名单 `auxiliary\|freeform`（缺省 `auxiliary`，openapi 由 body 移到 query）；`POST /api/conversations` 的 `scene` 增加 `aux_freeform`、新增可选 `title`（≤100）；`GET /api/training/error-book` 响应补记早已返回的 `options` 与 `source`（`source='freeform'` 只回看、不进错题练习池）；`tools/db/schema.sql` 的 `ai_dialogues.scene` 注释补 `aux_freeform`。openapi.yaml 同步（2 path + schema、files source query、conversation scene/title、error-book entry 字段）。 |
| v4.24 | 2026-11-07 | **自评题计入掌握度**。`POST /api/training/self-assess`、`POST /api/practice/self-assess`、`POST /api/training/variations/self-assess`、`POST /api/training/remediation/self-assess` 在自评落定后**回写 `student_knowledge_mastery`**（`correct` → correct_count+1，`incorrect` → error_count+1，公式与判题出口完全相同；fire-and-forget、失败只 warn）。空白/未作答不写；无 KP 关联的题仍不写。知识图谱「掌握度」与家长端「真掌握度」因此都包含自评数据。历史自评由一次性脚本 `tools/db/backfill_self_assess_mastery.py` 回填（49 条 / 学生 2+7）。 |
| v4.23 | 2026-10-31 | **训练轨新增物理（subjectId=4）/化学（5）/道法（9）三学科**。① 选科页：六卡遍历配置表渲染，道法 `enabled=false` 灰卡「内容准备中」。② 知识图谱：`weak-points` / `mastery` 的 `subjectId` 允许值由 `{1}` 扩到 `{1,4,5,9}`，错误文案改「subjectId 仅支持 1 / 4 / 5 / 9」（**删除「仅支持 1」旧表述**）。③ 判题三道闸门（语义不同不能合并）：闸门①考试跳过判题——语文=非客观题、物/化/道=仅 `short_answer`/`proof`；闸门②JudgeCore 兜底——`subjectId∈{2,4,5,9}` 的 `fill_blank`/`calculation` 归一化相等判 `exact`、不等转 `self_assess`；闸门③前端内联自评 UI——抽成 `selfAssessEligible(subjectId, type)`，数学分支与今天一字不差，语文填空顺带修好。④ 交卷：未作答按错计但**只有 `q.answer <> ''` 才写错题本**（物理 51/52/53 号卷大量无答案题，进错题本后学生清不掉）；发分按学科取 `math_paper`/`cn_paper`/`physics_paper`/`chemistry_paper`/`politics_paper`。⑤ 积分：新增 6 个任务码 `physics_paper`/`chemistry_paper`/`politics_paper`（50 分/不限次）与 `physics_targeted`/`chemistry_targeted`/`politics_targeted`（1→2/3→8/5→15/10→35、每日上限 5），`DEFAULT_RULES` 懒初始化、零迁移；**删除「其余学科沿用 math_targeted」旧表述**。⑥ 配置：前后端各一份学科配置表（`apps/server/src/common/subject-config.ts`、`apps/web/src/subjectConfig.ts`），新增学科=加一行配置 + 一张卡，**不要在各页写 `if subject ===`**。⑦ 数据缺口：物理 132 题仅 26 题有答案、化学 75 题全无知识点、道法 0 题，本次只做代码与入口，数据排期见 spec §7。openapi.yaml 同步（`weak-points`/`mastery` 的 `subjectId` description）。 |
| v4.22 | 2026-10-28 | **语文真题考试 + 语文专项练习（首期）**。① 考试：`GET /api/exams/papers` 的 `questionCount` 改为**可考题目数**（`paper_questions.in_exam=1` 且题激活）；试卷详情/会话/结果三处题单元数据加 **`materialText`**（同节共享材料，语文阅读/文段题）；detail + 题单**只下发 `in_exam=1`**；语文非客观题（非 choice/multi_choice/true_false）不判对错、落 `is_correct=NULL + self_assess`，交卷/超时收卷同样不按错计；交卷发分新增 **`cn_paper`**（语文卷，50 分）。② 专项：`GET /api/training/knowledge-points` 响应加 **`questionCount`**（全局可抽题数，0 = 前端置灰）；`targeted/start` 响应题单加 `materialText`，语文按 **`cn_targeted`** 四档校验并把会话 `task_code` 落为 `cn_targeted`；`sessions/{id}/complete` 支持 `cn_targeted`。③ 判题：`judge-core` 语文非客观题走自评分支（数学 fill_blank 归一化判等行为不变）。④ 数据面：`paper_questions` 加 `in_exam TINYINT(1) NOT NULL DEFAULT 1`（迁移 `2026-10-28_paper_question_in_exam.sql`，schema.sql 同步）；语文卷 #17 题 17-27（现代文阅读+作文）置 0。⑤ 前端：语文训练页扩为六卡（默写/解释/含义/真题/专项/错题），考试/专项/错题页面按 `?subjectId=` 参数化并新增材料渲染（共享 markdown 配置，图片走 `resolveAsset`）。openapi.yaml 同步（`materialText`/`questionCount`/`cn_paper` 描述）。 |
| v4.21 | 2026-10-10 | **LLM 账本按模块归因 + 模块 API 调用聚合（§4.28 三处，openapi.yaml 同步）**。① `GET /modules` 响应每行加三列 `llmCalls`/`llmInputTokens`/`llmOutputTokens`：`llm_call_logs` 按 `module`（API 第一段）聚合后在 service 层按映射累加（`practice→mainline`、`ai→aux_qna`、`training→training_targeted`、`exams→exam`；**仅报表层映射不落数据**，其余段与 NULL 不并入任何行），无调用 = 真实 0；② `GET /llm-tokens` 的 `groupBy` 白名单加 `module`——NULL module = **无 HTTP 触发链的调用**（HTTP fire-and-forget 带 ALS 延续的触发请求 module，不算 NULL），该组 `key` **原样输出 null**（前端显示「后台任务」），**历史行不回填**；③ 新增 `GET /api/admin/analytics/api-usage?from,to`：`api_request_logs` 按 module GROUP BY，`{items:[{module:string\|null, calls, failedCalls, failureRate, avgLatencyMs}]}` 按 calls DESC、无分页；**失败谓词与 /quality 完全同款**（`status_code >= 500 OR biz_code IS NOT NULL`，repo 测试逐字符同款断言防漂移），failureRate 分母 0 → null、failed=0 是真实 0，avgLatencyMs 取整、组内全缺失 → null。均为 admin 角色 GET，窗口纪律与 §4.28 通用条款一致。数据面：`llm_call_logs` 加 `module` 列（迁移 `2026-10-10_llm_call_logs_module.sql`，历史行恒 NULL 不回填）。 |
| v4.20 | 2026-10-09 | 埋点 Phase 2（Ops 产品面）文档同步。§4.23 补 `POST /api/track/events`（批量 1-50、client 白名单拒伪计 rejected、subjectId 只查在售、`{accepted, rejected}` 201）；新增 §4.28 AdminAnalytics 11 端点逐字段（通用窗口纪律 + 逐端点 query 表 + 口径：mainline 漏斗第三步 taskCode、/events 全 tier、devices 真实 key 取值与 status 口径差异、apiFailureRate 谓词、passageSkipRate 恒 null、globalWordErrorRate 可 >1、llmTimeoutRate 含网络归一、unavailable 单列）；新增 §5.31 显式事件采集链（tracker 四条 flush 条件 + pagehide 丢弃口径）与 §5.32 ops 聚合查询链；openapi.yaml 同步 12 端点。 |
| v4.19 | 2026-10-08 | 新增 §4.27（语文专项手写输入）：`POST /api/ai/handwriting/transcribe`（学生角色，AIController 类级 `@Roles('student')` 继承）——手写图片 dataURL（png\|jpeg，解码 ≤4MB；缺失/前缀不符 400/4001、超限 400/4002、上游失败 502/5502）→ `{text, modelKey, elapsedMs}`，**成功 201**（`@Post` 默认）。非流式、不留档（只有 LLM 账本，meta 走 HTTP 路径 ALS 归属学生）；模型走 scene `handwriting` + subject `chinese` 路由（本地 llama.cpp 优先、qwen3.8-max 兜底，yaml + `llm_routes` 迁移 `2026-10-08_handwriting_scene.sql`，幂等），调用 `thinking:false`。§4.7 AI 表补一行；§5 无 ai 端点清单、数据流不变，无需同步。openapi.yaml 同步（1 path / 1 operation，`'201'`）。dev 调研端点（§4.26）不受影响。 |
| v4.20 | 2026-10-11 | **错题升级变式（PRD §7.10 接线，补齐 P0-3）**。契约变更：Training 分组 §4.18 新增 3 个端点（student JWT；两个 POST 按 Nest 默认返回 **201**，GET 200）——`GET /api/training/variations/me`（pending 变式列表，可选 `errorBookId` 过滤，非法 400；下线变式题直接落定为答错并剔除）、`POST /api/training/variations/answers`（判题 `source='variation'`，**纯加练完全隔离**：不入错题本/不清零原错题/不发 error_fix；**一次作答即落定**，CAS 防并发重复作答；响应**无 points 字段**）、`POST /api/training/variations/self-assess`（主观题自评，**刻意不经 `judgeCore`**，镜像补偿套题裁决）。**触发**：`POST /api/training/bump-error-levels`（仅训练轨）内逐条 fire-and-forget 触发 `VariationGeneratorService.generateForErrorItem`（主线 CleanupPhase 的 practice 版 bump 不触发）；生成器跳过条件：非本人/已清零/孤儿条目/原题下线/空答案/`true_false`/无 primary 考点/已有 pending 变式；每次升级生成 **2 道**（PRD 1-2 道取上限），轻校验拒绝或与原题同文（同 `content_hash`）不入库。§5.4 整节重写（去掉 2026-09-20「本期未实现」尾注）；§4.10 废弃的 variations 端点行补「现由 `/api/training/variations/me` 承担」。数据面：`variation_questions` 加列 `is_correct TINYINT(1) NULL`（NULL=待练，一次落定不重出）+ `answered_at DATETIME(3) NULL` + 索引 `idx_vq_student_pending`（迁移 `2026-10-11_variation_answer_columns.sql`，schema.sql 同步；原表 2026-08 就已建好、本期首次启用，零数据）。前端：作答页 `/student/training/variations/run`（支持 `?errorBookId=`）、错题本条目「N 道变式待练」入口、错题重做结果页提示卡。judge-core 埋点 `SOURCE_MODULE.variation = 'training_error_practice'`（不新增 module 枚举）。openapi.yaml 同步（3 path + schema）。 |
| v4.18 | 2026-10-08 | 新增 Dev 分组 §4.26（手写汉字识别率调研，dev-only）：`GET /api/dev/handwriting/models`（registry 快照，只出 key/provider/modelId）与 `POST /api/dev/handwriting/recognize`（纯转写，校验顺序 image 前缀 → 解码 ≤4MB → modelKey 在 registry；上游失败 502）。**限 admin 角色**（2026-10-08 用户裁决由「任一已登录角色」收窄，`SUBSCRIPTION_EXEMPT` 两条豁免随之删除——admin 天然越过 SubscriptionGuard）；**不落库、无埋点**。recognize **成功返回 201**（`@Post` 默认，未显式 `@HttpCode`）。**openapi.yaml 不收录**（openapi 只收 MVP 端点，此为 dev-only 调研端点）。前端调研页 `/dev/handwriting-demo`，累计准确率为 Σ 口径（Σ本轮命中 ÷ Σ本轮对照字数，不做拼接重算）。 |
| v4.17 | 2026-10-01 | **裁决结果通知补丁（批④验收缺陷修复）**。背景：批④验收发现两缺陷——① 管理员驳回后**家长无感知**（驳回原因只在订单历史里，家长停留在他页不可见）；② 管理端「待裁决」红点裁决后不消失。用户三裁决：**跨页提示条 + 未读持久化**（方案 A，新表 `billing_notices`）、**点「知道了」才消**（不做自动消红）、**裁决两态都发通知**（不含 adminMarkPaid 直通入账）。契约变更：§4.15 新增 2 端点——`GET /api/billing/notices/unread`（200，`{items:[{id,type,orderNo,reason,createdAt}], total}`，无分页上限 50、`total=items.length`）与 `POST /api/billing/notices/{id}/ack`（**显式 `@HttpCode(200)`**，幂等，body 无，返回 `{ok:true}`；400/1001 非法 id、404/1002 不存在、403/1005 他人通知；**首次置已读时 `logger.log` 留痕一行（noticeId+parentId）**）。新表 `billing_notices`（迁移 `2026-10-01_billing_notices.sql`，type 枚举 `claim_approved/claim_rejected`）。openapi.yaml 同步（2 operation + `BillingNoticeView`/`BillingNoticeListResult`/`BillingNoticeAckResult`，ack 记 `'200'`）。UX 文档同步家长顶栏三 Bar（`AlertBanner` 预警 → `BillingNoticeBar` 裁决结果 → `SubscriptionNoticeBar` 订阅状态）。实施与冒烟详见 `docs/ai-core-changelog.md` 2026-10-01 节 |
| v4.16 | 2026-09-30 | **订阅批④：自动到账 + 人工裁决链路 + 线下转账渠道 + 试用/订阅管理**。① `GET /api/billing/orders/{orderNo}` pending 时**限频自动查渠道**（内存 Map 每单 10s；manual/mock 跳过；金额不符拒绝；expired 照常入账）——回调不可达的部署形态下的主要到账途径。② **claim 裁决状态机**：orders 加 `claim_status/claimed_at/claim_note` 三列；confirm-paid 未获渠道确认（或线下转账单）→ `pending_review` → 管理端裁决；finalize 五条入账路径统一挂 claim→approved 自动闭环。③ **家长侧 `manual`（线下转账）渠道**：不走适配器、无二维码；confirm **note 必填**。④ admin 新增 6 端点：`GET orders/claims`、`POST .../claims/approve`、`POST .../claims/reject`、`GET families`、`PUT families/{id}/trial`、`POST families/{id}/grant`（新表 `subscription_adjustments` 审计）。⑤ `adminMarkPaid` 放行 expired（对齐方案 A 裁决与 markPaidTx 谓词）。背景：付费主路径 = 个人微信收款 + 管理员手工开通（商户号 300 元认证暂缓，真渠道接入代码已就绪） |
| v4.15 | 2026-09-30 | **订阅收费分支终审必修五条（安全/口径/防御，接口契约无增删）**。① **回调免验签入账洞（Critical）**：`BILLING_USE_MOCK=1` 时 `handleCallback` 曾把 wechat/alipay 回调也解析到 Mock 适配器（裸 JSON 零验签即可入账）——现回调专用解析器**强制 wechat/alipay 走真实渠道适配器验签**，mock 映射只保留给下单/查单（演示模式），mock 模式入账既定路径 `confirm-paid` 不变；② 支付宝查单金额口径改取 `total_amount`（原 `receipt_amount` 是商家实收，渠道优惠后偏小，与回调/微信口径不一致）；③ `TRIAL_DAYS` 防御 env 非法值（空串/负数/非数字一律回落 7，原 `Number('')===0` 会让全员注册即锁死）；④ **终态单回调用户裁决（方案 A，2026-09-30）**：expired 订单收到验签+金额全过的 paid 回调**照常入账**（订阅顺延，`markPaidTx` WHERE 放宽为 `IN ('pending','expired')`），cancelled 维持拒绝并 **logger.error 留痕**（含 orderNo/tradeNo/amount，本仓无 admin 通知表，error 即本期显式预警）；⑤ admin mark-paid 审计：操作人 JWT sub 透传 service，`logger.log` 记 adminId/单号/时间/结果（paid\|duplicate）。openapi.yaml 本批无契约变化（端点/状态码/应答均未变），故无需同步。 |
| v4.14 | 2026-09-30 | **订阅收费（Subscription & Billing）文档同步**（实现见 `modules/billing`，spec `2026-09-29-subscription-billing-design.md`）。**契约**：§4.14 Quota 整节重写为 3 个已实现端点——`GET /api/quota/subscription`（三角色状态视图 `{status, planCode, trialEndsAt, currentPeriodEnd, daysRemaining, source}`，截止时刻当刻仍有效）、`GET /api/quota/plans`（在售套餐目录）、`GET /api/quota/usage`（**仅家长**，学生 403/**1005** 非 1003；聚合家长名下所有学生；**rolling 30 天近似口径**：`periodEnd = currentPeriodEnd ?? now`、`periodStart = −30 天`；`calls` COUNT(*) **含失败/重试/fallback 行**；`tokensUnknown` = input 或 output 为 NULL 的调用计数，NULL=量到不到绝不按 0 混入；byDay 日界随 DB 会话时区）；~~`/api/quota/current`~~ P2 占位标废弃（从未实现）。§4.15 Billing 整节重写为家长 5 端点 + 回调：`POST /orders`（**201**；同套餐同渠道 pending 单复用、不同 **2002**；渠道失败 **2003** 订单留 pending；`BILLING_USE_MOCK=1` 时 wechat/alipay 也解析到 Mock）、`GET /orders`、`GET /orders/{orderNo}`（详情含 qrContent/redirectUrl，支付弹层 3s 轮询）、`POST .../cancel`（200）、`POST .../confirm-paid`（200，`{orderNo, paymentStatus:'paid', currentPeriodEnd}`；渠道未确认/金额不符 **2004**）、`POST /callback/{channel}`（**免 JWT**、`@HttpCode(200)`、@Res 裸应答跳过包装拦截器；微信 JSON `{"code":"SUCCESS"}`/失败 500 FAIL、支付宝纯文本 success/failure；验签+微信时间戳 ±300s+支付宝 app_id 比对+金额比对；幂等 trade_no UNIQUE + 已 paid 直接 success）。§4.17 Admin 补 `POST /api/admin/billing/orders/{orderNo}/mark-paid`（200 幂等，**返回不含 currentPeriodEnd**——用户裁决维持现状）。§2 分组总表 Quota/Billing 两行改实现态。§5.6 数据流重写为实现态（下单→二维码→回调→finalize 单事务：markPaidTx 条件更新 + renewWithinTx 顺延同生共死；confirm-paid 兜底分支；无优惠码/renew 端点）。**错误码**：2001 订阅门禁复用（全局 `SubscriptionGuard`：学生过期 403/`{code:2001}`，**豁免清单** = `GET /api/progress/students/{id}/star-map`、`GET /api/quota/subscription`，护栏测试钉住）+ 2002/2003/2004/2005 定义进 §2.4。§6 对照表 P7.1 更新、P7.2/P7.3 标页面未实现（订单历史并入订阅中心、优惠券本期不做）。openapi.yaml 同步：**净增 10 operation（9 path key，/billing/orders 双方法共 key）**（quota 3 + billing 5 + callback 1 + admin 1）+ 10 schema（SubscriptionStatusView/PlanView/UsageView 等），POST /orders 记 `'201'`、cancel/confirm-paid/callback/mark-paid 记 `'200'`、callback 免 JWT（`security: []`）。**本期不做**（PRD §7.7/§9 已注记）：优惠券、AI 额度拦截（usage 仅展示）、退款/发票、自动续费、续费提醒调度。 |
| v4.13 | 2026-09-29 | **错题清零升级为后端硬门禁（`reason=cleanup_incomplete`，接口行为变更）**。`POST /api/progress/update` 在当前课路径上新增一道校验：本课之前（`lesson_id < 本课`）还有未清零的 `source='practice'` 错题（`main_error_books.is_cleared=0`，按 `progress.textbook_version_id` 版本过滤，孤儿 `lesson_id=NULL` 行保守保留）时，本课**任何**进度更新（翻页上报 / 完成推进）都被拒，返回 `{advanced:false, reason:'cleanup_incomplete'}`——与前端课程详情页「错题清零」阶段**同一谓词**（`PracticeService.hasUnclearedGateErrors` 复用 `getUnclearedErrorDetails`，单一真源），把原先仅 UI 层的门禁补成后端硬门禁，堵住绕过前端直调 API 的口子。**本课自身刚产生的错题不在判定范围**（课时过滤排除 `lesson_id >= 本课`），因此不阻塞本课的完成推进——清零发生在进入下一课之后（PRD §6.1：完课即发分，清零门禁在下一课开始时）。门禁先于练习覆盖门禁（`practice_incomplete`）执行；`cleanup_incomplete` 分支同样不发分。openapi.yaml 同步（reason 枚举描述）。 |
| v4.12 | 2026-09-29 | **PRD §6.1/§7.3 闯关奖励口径修订的文档同步（`/api/rewards/*` 全族标废弃 + 数据流改指积分体系）**。背景：用户裁决把主线循环定为准——完课即发分（§7.13「完成即给分」），错题清零在下一课开始时进行、不影响已发积分；原「清零后发上一课奖励」的独立闯关奖励机制废弃。**接口契约只有废弃标注、无新增端点**：§4.12 Rewards 整节 7 个端点 + §4.13 的 `GET /api/parent/students/{id}/rewards` 标删除线 + 废弃注记（**从未实现**——全仓无 RewardsController、无任何调用方；发分由完课/交卷链路内自动记账，学生端只读走 `/api/points/me*`，兑换走 §4.22）。§2 分组总表 Rewards 行同步废弃；§5.1 主线数据流改写（清零与发分的先后对齐 PRD §6.1 新流程，去 `/api/rewards/*` 调用）；§5.5 整节重写为「积分获得与兑换」真实数据流（points / parent-points / levels 真实端点）；§7 页面↔端点表 P2.9 行订正。`openapi.yaml` 同步：8 个路径的 operation 加 `deprecated: true` + 说明（路径与 schema 保留，避免 `$ref` 悬空，与 error-book 先例一致）。关联文档：PRD §6.1/§7.3/§7.4 重写、架构文档 §4.2.9 重写、AI 辅导流程 §3.2 重排、UX 文档 P2.9 重写与 §9.3 清单更新、数据库设计文档 §3.9 `rewards` 表标遗留、`tools/db/schema.sql` 注释订正。 |
| v4.11 | 2026-09-26 | **PC App 壳生产化（②）：接口契约零变更（仅登记）**。`docs/superpowers/specs/2026-09-26-pc-app-shell-productionization-design.md` 只改 `apps/desktop`（Electron 壳）与若干文档，**未新增/修改/删除任何 HTTP 端点**，故本文件正文与 `docs/api/openapi.yaml` 本批均无需同步。此结论显式登记，避免后来者误以为漏同步（spec §7）。 |
| v4.10 | 2026-09-24 | **PC App 学习管控（单次学习锁定）**。新增 §4.25 与 §5.30，5 个端点：学生端 3 —— `POST /api/student/learning-sessions`（**取或建，显式 `@HttpCode(200)`，是全仓唯一一处覆盖**：幂等端点用默认 201 会误导「每次都在创建」）、`PATCH /api/student/learning-sessions/{id}/end`（幂等；非本人 → **404/1002 而非 403**，403 属于存在性泄露）、`GET /api/student/device-commands`（**轮询兼心跳**，客户端 10 秒一次；单事务做「惰性过期 + 刷 `last_seen_at` + 取 pending + 认领 consumed + `unlock` 落 `unlocked_at`」，后两步必须同生共死）；家长端 2 —— `POST /api/parent/students/{studentId}/device-commands`（body `{command:'unlock'}`，**没有进行中会话 → 409/1001 且不写命令**，这是防止「一条命令解锁将来某次锁定」的主防线；返回 **201**）、`GET /api/parent/students/{studentId}/learning-sessions`（进出时间，`days` 1..90 缺省 7、`limit` 1..100 缺省 50，**越界 400/1001 不钳制**；`online` **由后端算好下发**，阈值 45 秒与客户端 10 秒轮询成对）。**契约变更**：`controls` 的 GET/PUT 补 `sessionLockMinutes`（`1..480` 或 `null` = 解除；**`null` 是「清空」不是「不动」**）；`GET .../today-usage` **删 `limitMinutes` 与 `exceeded`**（「每日累计上限」概念废除，纯统计）。**列改名**：`controls.daily_time_limit_minutes` → `session_lock_minutes`，语义从「每日累计上限」改为「单次登录起算的禁登出窗口」（改名前该列实测恒为 NULL，零数据丢失）。数据面：新增 `learning_sessions`（条件式 VIRTUAL 生成列 `active_student_id` + 唯一键，**DB 级**保证「每学生至多一个进行中会话」→ 客户端重启不重置时钟）、`device_commands`；迁移 `tools/db/migrations/2026-09-23_learning_sessions_and_session_lock.sql`。`openapi.yaml` 同步收录 5 端点 + 7 个 schema + `DeviceControl` tag。 |
| v4.9 | 2026-09-22 | **错题补偿套题（相似题专项练习）**。契约变更：Training 分组 §4.18 新增 5 个补偿套题端点（student JWT；三个 POST 按 Nest 默认返回 **201**，两个 GET 200）——`generate`（学生同意后**同步**建组 + 题库抽题、AI 补题后台跑；`source` 枚举 `exam\|targeted`，`targeted` 必带 `wrongQuestionIds`（≤50）；考试未交卷 400、会话不存在/非本人 404；无错题全 0 返回 `setId:0`）、`me`（active 套题概要 + AI 补题惰性重试）、`questions`（未答对题含渲染数据，**`options` 可为 null**；全对时后端 `deleteSet`）、`answers`（逐题提交，判题 `source='remediation'` **不入错题本/不清零原错题/不参与主线门禁**，首答发分 `remediation_question`、幂等键 `rem:<item.id>`，全对清套）、`self-assess`（套题内主观题自评，**刻意不经 `judgeCore`**，不入错题本/不清零/不发 `error_fix`）。错误码口径：**「无进行中套题 / 题不在套题中 / 该题已答对」一律 400**（`BadRequestException`），**不是 404**。新增 §5.29 数据流。数据面：新增 `remediation_sets` / `remediation_groups` / `remediation_set_items` 三表（DB 设计文档 §3.19；`origin_question_id` 在 **groups** 上、`items.question_id` 是 `ON DELETE RESTRICT`）。积分：新增任务 `remediation_question`（PRD §7.13，档位=题型：选择→3 / 填空→4 / 大题→6，不限每日上限）。`openapi.yaml` 同步收录 5 端点。 |
| v4.8 | 2026-09-21 | **清除全仓 WebSocket 设计（全仓零实现，且用户裁决不需要）**。本仓流式一律走 SSE（`POST /api/ai/tutor/stream`、`GET /api/refinery/tasks/{taskId}/stream`、`POST /api/admin/chat/stream`），家长端预警靠 30s 轮询，无任何 WS 依赖。删除：**§5「WebSocket 设计」整节**（通道定义 / 连接管理 / 消息格式 / 降级策略）、§1.2 范围里的「WebSocket 通道定义」、§2.2 认证里的 WS query-param 鉴权行、§5.1/§5.2/§5.3 时序图里的 `WS /ws/ai/{id}`（改指 `POST /api/ai/tutor/stream`）、§5.3 的 `WS /ws/notifications/{id} 推送预警`（改为「写入 `safety_alerts` → 家长端 30s 轮询可见」）、§5.6 的「WebSocket / 站内信」（改「站内信」）、§6 对照表 P3.4 与 P6.1 两行。**章节自本次起重新编号**：旧 §6→§5、§7→§6、§8→§7、§9→§8、§10→§9，正文内 17 处 `§6.x` / `§8` / `§10` 引用同步改。**下表 v4.6 及更早的历史条目沿用当时的旧编号、不回改**，读旧条目时按上述映射换算。顺带说明：§1.3「与上游文档的关系」表与 `apps/web/CLAUDE.md` 的「§5 数据流时序」本就按「无 WS」的编号写，此前一直是漂移状态，本次重编号后自动对齐（未额外改动）。同步：架构文档 §7.3 整节删除 + §2.1 / §4.2.6 / §6 / §9.1 / §11 五处改指 SSE / 站内信 / 轮询；`K12智学系统-后端Web服务设计文档.md` 模块清单去掉不存在的 WebSocket 模块；`openapi.yaml` 描述去「与 WebSocket」；`docs/CLAUDE.md` 契约描述同步。**接口契约零变更**（无端点增删改）。 |
| v4.7 | 2026-09-21 | **`subject-configs` 补入 `openapi.yaml`（存量漏收，接口本身零变更）**。§4.13 的 `GET /api/parent/students/{studentId}/subject-configs` 与 `PUT .../subject-configs/{subjectId}` 自 v2.1（2026-09-01 教材配置批）起即为 MVP、已实现且前端在用（`/parent/students/:id/config` 页 + 学生卡片「学习配置」入口 + `StudentSwitcher`），却一直没收进 openapi。本次补 2 条 path + 7 个 schema（`SubjectConfigOption` / `SubjectConfigState` / `SubjectConfigsResponse` / `SubjectConfigUpdateRequest` / `SubjectConfigUpdateResult` / `SubjectConfigVersionOption` / `SubjectConfigGradeOption`），形状取自 `parent.service.ts` 实际返回：读侧 `{studentId, studentName, subjects[], options}`；写侧 body `{gradeCode, term, textbookVersionId?}`（`textbookVersionId` 缺省按「同学段 `edition` 非空优先、`id` 大者优先」选），回 `{subjectId, textbookVersionId, semesterId, reset}`（该学科已开始学习且版本/册别变化时 `reset: true`）。 |
| v4.6 | 2026-09-20 | **清理「错题本 P4.x 页面」+「已删除的 `/api/error-book` 服务」两条死线（文档与代码对齐）**。**接口契约无新增**，只有废弃标注：§4.10 ErrorBook 整节 9 个端点标 `~~删除线~~` + 废弃注记（**从未实现**——后端 `error-book` 模块已于 2026-08-07 整体删除，全仓无该前缀的 `@Controller`，前端也无任何代码调用；错题**机制**仍在 PRD §7.4，写入由 practice / training / exams 经 `MainErrorBooksRepository` 承担，学生端错题练习走 `GET /api/training/error-book`）。`openapi.yaml` 同步：9 个 `/error-book/*` 路径的 operation 各加 `deprecated: true` + 说明（**路径与 schema 全部保留**，避免 `$ref` 悬空）。同时订正：§3 分组总表 ErrorBook 行与 Progress 行的归属列（去掉不存在的 `ErrorBook Service`）、§6.1/§6.4 数据流改指真实端点（`GET /api/practice/uncleared-errors`、`POST /api/training/judge`、`POST /api/training/bump-error-levels`）、§7 页面↔端点表 P4.1–P4.3 三行标废弃 + **P2.4–P2.9 六行标「页面未实现、无此路由」**（占位路由已删）。**前端同批删除**：`StudentLayout` + `StudentNav`（主轨侧栏外壳，只承载不可达占位页）、9 条占位路由（`/student/homework`、`/homework-result`、`/unit-test`、`/exam`、`/scores`、`/reward-unlock`、`/student/error-book`×3）、死组件 `ErrorBookCard` 与死类型 `ErrorBookItem`/`TrackType`；`/student` 与 `/student/mainline` 保留为顶层 `Navigate` → `/student/star-map`（否则老地址落默认错误页，本仓无 404 兜底）。「双轨物理隔离」硬规则的测试钉子由原 `/student/homework` 宿主迁移到 `/student/profile`。**后端代码零改动**。UX §5.4 的 P4.1–P4.3 三节同批标废弃。 |
| v4.5 | 2026-09-20 | **管理员手动清理 30 天前的预警 + `safety_alerts` 补两个索引**（同属 `feat/parent-controls-and-alerts` 分支，不改判题/预警判定口径）。契约变更：§4.17 Admin 分组新增两条**同资源**端点——`GET /api/admin/alerts/expired`（预览：`{retentionDays: 30, cutoff, total, unread}`，只读不删）与 `DELETE /api/admin/alerts/expired`（清理：`{retentionDays: 30, cutoff, deleted}`，物理删除 `created_at < cutoff` 的行，**含未读**）。`openapi.yaml` 同步（1 路径 / 2 operation / 2 schema，都记 `'200'`）。**阈值固定 30 天、接口不带参数**（杜绝「填 0 就删库」）、**用 `DELETE` 而非 `POST`**（`@Post` 默认 201，对「清理」语义不对）。数据面：`safety_alerts` 补 `idx_sa_parent_created (parent_id, created_at)`（家长端**全量**列表免 filesort；⚠️ 带 `AND is_read=0` 的「只看未读」变体**实测仍 filesort**，顶栏 Banner 走的正是这条，要一并免掉需 `(parent_id, is_read, created_at)`，属另一批）与 `idx_sa_created_at (created_at)`（保留期清理由全表扫变区间扫描），迁移 `2026-09-20_safety_alerts_retention_indexes.sql`（`information_schema.STATISTICS` 幂等守卫，条件 `> 0`——多列索引在 STATISTICS 里有多行）。**明确不做**：不加自动保留期、不引 `@nestjs/schedule`、不做清理前导出/审计日志/按类型筛选/数量上限保护。spec §9 补记「预警无自动保留期」。 | 
| v4.4 | 2026-09-20 | **P6.5 目标设定补齐：按学科 + 每周完课 + 采集修正**。契约变更：`GET /goals/attainment` 的 `items[]` 新增 **`subjectId` / `subjectName`**（目标改为 `(学科, 指标)` 二元组，同 metric 不再全局唯一，排序固定为「学科 sort_order → 指标模板顺序」）；`PUT /goals/:metric` 的 body 由 `{target}` 改为 **`{target, subjectId}`**（`subjectId` 必填，校验链路 6 步，新增「指标×学科匹配」与「在学学科」两道）。`metric` 枚举新增 **`weekly_lessons`**（每周完课）。数据面：新建 `lesson_completions`（每课完成事件；**历史完课补不回来**，从 2026-09-20 起算），`goals` 唯一键改为 `(student_id, scope_subject_id, metric)`（生成列 `scope_subject_id`，**必须 VIRTUAL**——STORED 会被外键挡住）。采集修正：会话心跳可带 `subjectId` 并**只补不覆盖**地写回 `study_sessions.subject_id`（此前该列近乎全 NULL，按学科的学习时长恒为 0；旧会话不追溯）。口径裁决（2026-09-20 用户确认）：**提醒本期不做**（PRD/UX 已加批注，`reminder_enabled` 恒 0；短信单独立项）、每周完课用新建事件表而非积分账本代理、按学科学习时长靠心跳补写。默认目标：数学 3 + 语文 4 + 英语 4 = 11 行（30 分钟/学科·天、2 课/周、5 道/周、8 篇/周、20 词/天）。**没有在学学科时不建默认目标**。 |
| v4.3 | 2026-09-22 | **埋点 Phase 1B：专项学情 / 真掌握度 / 目标达成**。契约变更：新增 `GET /api/parent/students/{studentId}/specials`、`/mastery`、`/goals/attainment` 与 `PUT /api/parent/students/{studentId}/goals/{metric}`（§4.13 四行 + §4.24 总览，`openapi.yaml` 同步）；旧 `goals` CRUD 四条**从未实现**（文档先于代码写下、无 handler）且无 `metric` 维度，**标废弃**（§4.13 删除线 + §7 P6.5）。数据面：`special_practice_logs` 新表（DB 设计文档 §3.17）、`goals` 加 `metric` 列与唯一键 `(student_id, metric)`（迁移 `2026-09-22_special_practice_logs_and_goals.sql`）。两条口径裁决（2026-09-22 用户确认）：① `weekly_passages` 的达成值 = 三个语文专项**去重篇目数**（不能用行数——解释/含义一句一行，会把「8 句」当「8 篇」）；② 默认目标 60 分钟 / 20 词 / 8 篇 / 10 道。四处新增口径：`units` 一行 = 一个作答单位、`rate` 分母为 0 恒 `null`、掌握度**与 `weakPoints` 并存不替换**、埋点写入**永不阻断判题**（§6.27）。顺带修 spec §4.8 的 UPSERT 算式 bug：`ON DUPLICATE KEY UPDATE` 的 SET 从左到右读到的已是更新后的列，原式把本次增量算了两遍（1 对 1 错实测 0.333，应为 0.500） | 
| v4.2 | 2026-09-19 | **家长端 AI 对话回放补齐孩子的图片**。契约变更：`GET /api/parent/students/:id/chat-logs/{dialogueId}` 的消息对象新增 **`images: string[]`**（`openapi.yaml` 的 `ChatLogMessage` 同步）。服务端从 `ai_messages.attachments` 的 JSON 串解析、**只留 `type == 'image'`**（`file` 类型本期下发），无附件时是**空数组而非 null**；不回传原始 `attachments` 串（家长端不该自己 parse JSON）。动机：数据在库里、学生端能看（`useAuxChat` 解析 → `AuxChatPanel` 渲染 `<img>`），而家长端原先的字段白名单漏了它 → PRD §7.7「全透明回放」缺一块。顺带把学生端的图片大图预览抽成共享 `components/base/ImageLightbox`（原先私有在 `AuxChatPanel` 里），两端共用一份（避免 Esc 监听与 `body.overflow` 复位抄漏）。 | 
| v4.1 | 2026-09-19 | **家长端错题轨道改 主线/训练 + 两页富文本渲染修正**。契约变更：`GET /api/parent/students/:id/errors` 的 `track` 由 `main\|aux` 改为 `main\|training`（§4.13 与 `openapi.yaml` 的路径参数、`ParentErrorItem.track` 已同步）。分档表 = `parent-insights.repo.ts` 的 `TRACK_SOURCES`（唯一真源）：`main` = `practice\|discuss\|exam`；`training` = `targeted\|error_practice\|auxiliary`——孩子**在辅线答疑里问过**的题（`auxiliary`）进训练轨「错题练习」池、可被做对清零，故归训练、不再单列「辅线」档；筛选由反向排除改为 `source IN (...)` 白名单（未登记 source 不入任何档，由分区测试兜底：新增来源不入册即红）。`ParentErrorItem.wrongAnswerText` 补注：字段名历史误导，它装的是「题库未命中时保存的题面原文」而**非**学生作答（`questionId` 非空时恒为 null），家长端页面据此不再渲染「学生作答」行。前端两处富文本改走共享渲染配置（AI 对话回放的 AI 回复与思路、错题页题面）。**未涉及**：`/error-book/students/{studentId}/main` 的旧 `ErrorItem` schema 仍写 `track: [main, aux]`（遗留端点，属存量偏差，另行处理）。 | 
| v4.0 | 2026-09-18 | **家长端「看得见」批**（四页 + 5 个只读端点 + 新模块 `apps/server/src/modules/parent-insights/`，与既有 `ParentController` 同前缀 `api/parent`）。契约变更：① `GET /api/parent/dashboard` 返回形状重写——孩子层级 `lastActiveAt`（多表时间并集 MAX，不限窗口）/ `activeDays7`（近 7 天）/ `unreadAlerts`（本期恒 0），并扩出 `subjects[]`（进度 / 正确率累计 / 自评 / 错题待清零 / 考试数）；去掉 `todayStudyMinutes` / `pendingAlerts` 旧占位。② `GET .../reports` 语义改为**实时聚合学情报告（不落 `learning_reports`、不调 LLM）**、加 `?period=weekly\|monthly`，响应改为 `stats`/`trend`/`subjects`/`weakPoints`/`weakPointsUncoveredCount`/`exams`；**删除 `GET .../reports/{reportId}`**（不再是落库报告 ID）、连同原 AI 文本形状 `ReportContent` 不再被本组引用（`POST /ai/report` 本期未实现，留后续迭代）。③ `GET .../errors` 加 `subject`/`source`/`track`/`cleared`/`from`/`to`/`page`，响应改分页壳（`pageSize` 服务端固定 20）；`source` enum 按实际值补 `exam`/`targeted`/`error_practice`、去掉无写入点的 `homework`/`unit_test`/`midterm`/`final`。④ `GET .../chat-logs` 加 `track`/`scene`/`from`/`to`/`q`/`page` + 分页壳；`chat-logs/{dialogueId}` 改返回 `ChatLogDetail`（逐句含 `reasoning` 与 `safetyFlag`，不回传 `token_*`/`response_time_ms`）。错误码口径见 §2.4 新增实现注（1002 不存在 / 1005 别的家长的孩子）。§6.8 数据流整节重写。openapi.yaml 同步（**26 路径**中本组 5 路径重写 / 1 路径删除、新增 20 schema）。 |
| v3.9 | 2026-09-18 | 补记 §4.22 `GET /api/points/levels`（`@Roles('student','parent')`，静态 9 档、不查库不校验归属；openapi `/points/levels` 已同步）+ 家长端「积分与奖励」页（UX P6.7）接线完成：§7「页面 ↔ 端点」对照表 P6.7 行原写的 `GET .../rewards` + `POST /api/rewards/{id}/redeem` **两条都不是本体系端点**（后者在 openapi 与代码里都不存在），本次更正为 §4.21 / §4.22 的 12 个真实端点。openapi.yaml 同步（顺带补齐存量偏差：`SaveRewardCatalogItem.required` 加 `description`/`minLevelCode`/`sortOrder`，与 controller Zod 必填对齐）。 |
| v3.8 | 2026-09-18 | 文档补记（**接口无变更**）：`POST /api/training/judge` 请求体补上 `sessionId?`——计划一（v3.7）已让后端接受该可选字段（仅累加 `training_sessions.judged_count` 审计留痕，不传也能判题，会话不存在/非本人/已完成静默跳过），但两份文档一直漏记；学生端会话页（数学专项 / 背单词）本次开始实际携带它，故补齐 §4.18 与 openapi `TrainingJudgeRequest`。**背单词判题端点 `POST /api/training/vocabulary/judge` 不接受该字段**（有意不发分审计）。 | 
| v3.7 | 2026-09-17 | **闯关积分与段位体系**（平台级激励层，不影响任何门禁；PRD 新增 §7.13）。新增 Points 分组 §4.20（学生端 4 端点，只读：概览/流水/档位/奖励，`studentId` 取自 JWT 防 IDOR）+ ParentPoints 分组 §4.21（家长端 **11** 个端点：概览、`points/rules` GET+PUT、`points/ledger`、`reward-catalog` GET+PUT、`points/redeem` POST(201)、`redemptions` GET、`redemptions/{id}` PATCH、`points/settings` GET+PUT）；Training 分组 §4.18 增 `POST /api/training/sessions/:id/complete`（乙类整批发分，分值取会话档位、不取前端入参，幂等回 `already_completed`）。新增 §6.24 数据流。错误码 `3001` 余额不足 / `3002` 未达段位 / `3003` 奖励已下架 / `3004` 兑换已关闭 / **`3005` 档位不存在**。甲类埋点（语文三专项 + `error_fix`）在既有判题响应内联 `pointsAwarded` / `awardReason`（枚举 `daily_limit\|no_rule\|tier_inactive\|genre_unset\|not_cleared`，`duplicate` 刻意不在枚举内：幂等命中本次未入账，报出去会弹假 `+N 分`）；丙类（`mainline_lesson` / `math_paper`）在既有响应加 `points`。DB 迁移 `2026-09-17_gamification_points.sql`（6 张表 `point_rules`/`point_ledger`/`student_points`/`reward_catalog`/`point_redemptions`/`training_sessions` + `controls.points_per_yuan` + `chinese_passages.genre`）。快照重建脚本 `rebuild-student-points.ts`（只读流水重算，快照与流水不一致时手工修复）；体裁标定工具 `dictation_cli.py --export-genre / --set-genre`（**不用 LLM 猜体裁**，人工标定）。openapi.yaml 同步（**13 路径 + 25 schema** + 各判题响应补两字段）。 |
| v3.6 | 2026-09-17 | 语文古诗文**含义专项**（Training 分组 §4.18 增 3 端点，均为 student JWT、POST 按 Nest 默认返回 **201**）：`GET /api/training/meaning/passages`（抽题池 = `verified=1 AND is_active=1 AND JSON_LENGTH(sentences) > 0 AND sentence_meanings IS NOT NULL`——比解释专项多「有含义数据」，只出篇名 + 册次）、`POST /api/training/meaning/start`（`count` **1-3**；一次下发整篇所有句子，含 `index`/`text`/`terms[{term,plain}]`/`answerable`，剥离 `meaning`/`emotion`/`translation`/`full_translation`；**`answerable:false` = 无标准含义，只显示在顶部原文条、不出题**）、`POST /api/training/meaning/judge`（**逐句**判该句字词 + 深层含义 + 作者情感，**纯 LLM、无归一化短路**，故 `method` 只有 `ai\|unanswered\|undetermined` 三值、**刻意没有 `exact`**，有用例钉住；漏项/失败逐项 `undetermined`；该句无标准含义 400）。新增 §6.23 数据流。DB 迁移 `2026-09-17_chinese_sentence_meanings.sql`（`chinese_passages` 加 `sentence_meanings` 列）。ai-core 新增 `chinese_meaning_judge` 场景（primary=`local`、fallback=`deepseek-flash`）。内容管线 `meaning_cli.py` **已实现**（15 用例）：`--export` 出带原文的模板并**回填库中已填的含义**（修订路径不会抹掉该篇其余句子），`--apply` 按原文定位下标幂等写回、**整篇全空时拒绝写库**。openapi.yaml 同步（3 端点 + 12 schema）。 |
| v3.5 | 2026-09-16 | 英语**背单词**子系统（Training 分组 §4.18 增 5 端点，**独立子系统**：不挂 `questions`、不进错题本、不参与主线清零门禁，同语文古诗文专项的独立化论证——作答单位是「词 / 义项」、标准答案是词条自带属性、不接主线无「重做—清零」对象）。① `GET /api/training/vocabulary/options`（三档词库范围 + 今日已背 + 四个筛选的池子大小）；② `POST /api/training/vocabulary/start`（`count` 10-20；`order` 随机/字母序/倒序/指定字母开头；`direction` 英→中/中→英/随机；四个筛选；**`promptKind=cn2en` 的题不下发 `word`/`phonetic`/`context`/`hasFamily`**）；③ `POST /api/training/vocabulary/judge`（**三条路由**：中→英纯程序比对不调 LLM；英→中常见义程序短路 + LLM 二档；英→中熟词僻义程序短路 + LLM **三档**含 `off_target`；`off_target`/`unanswered`/`undetermined` **都不计错**）；④ `POST /api/training/vocabulary/progress/clear`（只清学生自己的 `wrong_count`，不动 `learned`、不动全局 `error_count`）；⑤ `GET /api/training/vocabulary/words/{wordId}/family`（词根族，`root_key` 自关联、**不建新表**）。新增 §6.22 数据流。DB 新增 `english_words`（**无外键**，表即完整边界；`meanings` JSON 承载义项与熟词僻义 `extended`+`context`；`root_key` 自关联表达词根族；`error_count` 为全平台累计错次**只增**）与 `student_word_progress`（本子系统唯一外键 `student_id→students(id)`，`word_id` 故意不设外键以免内容表重灌被入向外键卡死），迁移 `2026-09-16_english_vocabulary.sql`（纯 CREATE TABLE，重跑天然幂等；`schema.sql` 同步收录、两处 DDL 逐字节一致）。ai-core 新增 `english_word_judge` 场景（primary=`local`、fallback=`deepseek-flash`；本地端点靠 `chat_template_kwargs` 关 thinking）；顺带修正管理员 `SCENES` 白名单漂移（漏 `interpretation_judge`/`analysis`/`safety`，并加漂移守卫用例）。前端新增 `VocabularyConfigPage`/`VocabularyRunPage` 与 `WordPromptCard`/`WordFamilyTree`/`AnswerFeedList`/`SpellingDiffView` 组件，训练入口英语由「敬请期待」改为可点。**词库内容（课标官方 PDF：义务教育 2022 版 1600 词 + 高中 2017 版 2020 修订 3000 词）与熟词僻义、词根族数据由后续内容管线导入，本期以 DEV-FIXTURE 假数据打通链路**。openapi.yaml 同步（5 端点 + 12 schema）。 |
| v3.4 | 2026-09-16 | 语文古诗文**解释（翻译）专项**（Training 分组 §4.18 增 3 端点）：`GET /api/training/interpretation/passages`（抽题池 = `verified=1 AND is_active=1 AND JSON_LENGTH(sentences) > 0`，只出篇名 + 册次）、`POST /api/training/interpretation/start`（`count` **1-3**；一次下发整篇所有句子，含 `index`/`text`/`terms` 词名，剥离 `gloss`/`translation`/`full_translation`）、`POST /api/training/interpretation/judge`（**逐句**判：程序短路 → 剩余项一次 LLM 调用 → 漏项/失败逐项 `undetermined`；`method` 四值 `exact\|ai\|unanswered\|undetermined`；`fullTranslation` 仅最后一句下发）。新增 §6.21 数据流。**判题粒度经用户 2026-09-16 裁决由「整篇一次批量」改为「逐句」**（学生答完一句立即知道对错）；**答题形态定为「三行对译」**（原文 → 该句关键字词 → 整句翻译），故 `chinese_passages.key_terms` 每项新增 `sentenceIndex` 指向 `sentences` 下标。解释抽题池与默写**口径有意不同**（不设 `memorize_required`、加「内容就绪」）。DB 迁移 `2026-09-16_chinese_interpretation_columns.sql`（纯 ADD COLUMN）。ai-core 新增 `interpretation_judge` 场景（primary=local、fallback=deepseek-flash，实测整个判题 ~1.3s）。前端新增 `InterpretationConfigPage` / `InterpretationRunPage` 与 `SentenceBlock` / `ItemResultLine` 组件，语文专项页第二张卡由「敬请期待」改为可点。openapi.yaml 同步。 |
| v3.3 | 2026-09-15 | 古诗文专项**独立子系统**改造（`questions` 体系摘除）：① 四个 `/training/dictation/*` 端点字段 `questionId`→`passageId`（`questionIds`→`passageIds`）、`judge`/`start` 不再需要 JWT `studentId` 参与抽题；② **判题不写任何学生状态**——`judge` 响应删 `errorBookId`，不再 find-or-create 写 `main_error_books`（`source='dictation'`）、答对不再清零（PRD §6.3 / §7.4 例外）；③ 篇目清单/抽题改查 `chinese_passages`（三道闸门 `verified=1 AND memorize_required=1 AND is_active=1`），题面由篇名服务端生成（`请默写《X》`，不落库）；④「不再展示」排除（`LEFT JOIN student_hidden_questions`）随独立化移除，「全部册次」随机抽按篇名去重（跨册 `MIN(id)`）；⑤ DB：`dictation_passages` 改名 `chinese_passages`、摘 `question_id` 列及其 FK/唯一键、新增 `is_active`，删 `questions` 的 50 行 `poem_dictation` 与 7 行 `main_error_books(source='dictation')`（迁移 `2026-09-15_chinese_passages.sql`；**迁移首跑因 CASCADE 外键静默清空篇目、已从备份恢复**，脚本补步骤 1.5 先摘外键再删题，事故记录见计划文档 Task 9）。前端 `api.ts`/`DictationConfigPage`/`DictationRunPage` 字段同步。openapi.yaml 同步。 |
| v3.2 | 2026-09-14 | 默写判题与错因解耦 + 差异视图回投标点：① 新增 `POST /api/training/dictation/feedback`（错因文案单独取，服务端纯函数重算差异——**不写错题本、不重复判题**；模型失败 HTTP 200 + `feedback=null`）；② `POST /api/training/dictation/judge` 不再等 LLM（实测 12.6s → 25ms），响应新增 `feedbackPending`，`feedback` 恒 null；③ 正文差异由 `diffChinese` 换 `diffChineseInOriginalText`——判对错口径仍忽略标点，但 `bodyDiff` 各段文本**回投原文标点**（标点归其后那个字、串尾标点归末字；equal 段带前后标点、wrong 段保持单字、整段漏写保留段内段尾标点），学生能看到带标点的整句；④ 错因调用对本地 llama.cpp 下发 `chat_template_kwargs:{enable_thinking:false}` 关 thinking（`thinking:false` 对本地端点无效），错因耗时 13–16s → 2s 量级。前端 `DictationRunPage` 提交后立即出对错，错因区转圈 +「AI 正在生成错因提醒…」等待文案。新增 `ChatRequest.extraBody`（provider 专有参数逃生舱）。openapi.yaml 同步（新增 1 端点、DictationJudgeResult 加 `feedbackPending`、新增 DictationFeedbackResult schema）。 |
| v3.1 | 2026-09-13 | 新增语文古诗文默写专项（Training 分组 §4.18 增 3 端点）：`GET /api/training/dictation/passages`（已校验篇目清单，只出篇名 + 册次——作者/朝代/正文为判题字段不下发）、`POST /api/training/dictation/start`（`semester` 上册/下册/null + `questionIds` + `count` 1-20，题项白名单剥离作者/朝代/正文）、`POST /api/training/dictation/judge`（三字段作答，`JudgeCoreService.judgeDictation` **纯程序化**判对错 + `diffChinese` LCS 差异定位，答错写 `main_error_books.source='dictation'`、答对清零；错因文案 `dictation_feedback` 场景 local 优先/deepseek 兜底，失败降级 `feedback=null` 不阻断）。新增 §6.20 数据流。DB 新增 `poem_dictation` 题型与 `dictation_passages` 表（业务键 `uniq_dp_work (work_title, semester)`），迁移 `2026-09-13_ensure_uniq_q_content_hash.sql` 修 `questions.content_hash` 唯一索引漂移。openapi.yaml 同步收录 3 端点。 |
| v3.0 | 2026-09-10 | 判题体系重构（文档同步批）：① 新增 `POST /api/practice/self-assess` 课堂练习主观题自评端点（卡中心变体：补写 `practice_results` method='self_assess' + 留痕 + 错题本写入/清零，`questionId` 可 null 走 card+题面匹配）；② `GET /api/exams/sessions/{id}/results` 响应新字段——items 加 `answer`（参考答案）/`needsSelfAssessment`/`selfAssessment`、`isCorrect` 增 null（主观题待自评），summary 加 `subjectiveCount`（主观题不计对错，`correctCount`/`accuracy` 只算客观题；跨模式口径按 `is_correct NULL` 推断，遗留 ai 模式已判主观行计为客观错题）；③ 新增 §6.19 主观题自评数据流（judge 返回 needsSelfAssessment+参考答案 → 前端展开自评 → self-assess 端点落库 → 考试成绩只算客观题）；④ 训练 self-assess 响应契约修正——`correct` 时省略 `errorBookId` 键（缺键按 null 理解）。openapi.yaml 同步（`/practice/self-assess` 端点、ExamResultItem/ExamSummary schema、training self-assess 响应去 required）。 |
| v2.9 | 2026-09-10 | 判题体系重构（5/14）：新增 `POST /api/training/self-assess` 主观题学生自评端点（`assessment` 枚举 correct/incorrect，`source` 枚举 targeted/error_practice/exam，考试来源带 `sourceRefId=sessionId`）；自评 incorrect 入错题本/留痕并触发解析缓存兜底生成，correct 清零该题未清错题。DB `practice_results.method` 与 `exam_answers.method` 由 `VARCHAR(10)` 加宽至 `VARCHAR(20)`（容纳 `self_assess` 11 字符），迁移文件 `migrations/2026-09-09_widen_method_columns.sql`。openapi.yaml 同步（新增 `/training/self-assess` 端点与 `TrainingSelfAssessRequest` schema）。 |
| v2.8 | 2026-09-08 | 判题解析缓存化：(1) 判题响应去 `analysis`——`POST /api/practice/judge` 与 `POST /api/training/judge` 只判对错（主观题 AI 判定 prompt 简化为 isCorrect/errorType）；判错后台异步生成解析入 `questions.explanation`（`answer>=100` 字符直写，否则 explanation 场景强模型生成，一次入库复用）；(2) 新增 `GET /api/training/questions/explanations`（批量拉解析，等 in-flight 60s）与 `GET /api/training/questions/{questionId}/explanation-wait`（单题刷新等待 120s，失败写 admin_notifications）；(3) 前端结果页（专项/错题/考试/错题巩固）末题后批量拉解析，「生成中」可刷新倒计时。openapi.yaml 同步（JudgeResult schema 去 analysis、新增 2 端点）。 |
| v2.7 | 2026-09-08 | Admin 通知中心：新增 `GET /api/admin/notifications`（系统通知列表——判题解析缓存失败等异步告警，`admin_notifications` 表，含 `isRead`，按时间倒序最多 200 条）、`GET /api/admin/notifications/unread-count`（未读数）、`POST /api/admin/notifications/{id}/read`（标记已读，不存在 `1002`）。openapi.yaml 同步收录 3 端点（/admin/notifications*，admin JWT）。 |
| v2.6 | 2026-09-07 | 会话场景分型 + 训练「讲一讲」重构：`ai_dialogues` 新增 `scene`（aux_qna/aux_training/mainline_question/mainline_card）与 `question_id` 列（迁移 `2026-09-07_add_ai_dialogues_scene.sql`，含存量回填）；`POST /api/conversations` 支持 `scene/questionId/questionText`，`scene=aux_training` 时按题 find-or-create 续接、仅新建时把题面写成一条 assistant 题面锚消息；`GET /api/conversations` 支持 `scene` 过滤——辅线答疑列表只显示 `aux_qna`，训练讲一讲不再混入辅线历史；训练讲一讲学生消息不再前缀题面（气泡只显示原话）。`startDiscuss`/`startCardDiscuss` 分别标记 `mainline_question`/`mainline_card`。新增 §6.18 数据流。openapi.yaml 同步（Conversation/CreateConversationRequest/list query）。 |
| v2.5 | 2026-09-04 | 联调修正（§4.19 三处，openapi.yaml 同步）：① `POST /api/exams/sessions` 命中的续考会话已超时 -> 先自动收卷再返回 `status='submitted'`（不新建，前端直接踢结果页）；② `POST /api/exams/sessions/{id}/answers` 改为**先落在途行再判题**（判题在途窗口内倒计时归零自动收卷时走「在途补判」而非「未作答」）；③ 考试来源错题写入改 find-or-create（镜像 JudgeCore：该生该题已有未清错题时复用既有行，不重复建行）。 |
| v2.4 | 2026-09-03 | 新增 Exams 服务分组（§4.19，MVP，真题试卷考试）：`GET /api/exams/papers`（试卷列表，year/district/examType/gradeBand 可选叠加筛选）、`GET /api/exams/papers/{id}`（试卷详情 + 按题型估算推荐时长 durationMinutes，clamp [30,180]）、`POST /api/exams/sessions`（开考/续考——同卷 in_progress 会话直接复用、不重置时长）、`GET /api/exams/sessions/{id}`（断线恢复，超时会话自动收卷）、`POST /api/exams/sessions/{id}/answers`（单题同步判题，考试结束前响应白名单剥离 answer/explanation 与对错——防作弊）、`POST /api/exams/sessions/{id}/submit`（交卷幂等，finalize 三分支：未作答判错/在途补判/已判跳过）、`GET /api/exams/sessions/{id}/results`（结果页，逐题对错 + 解析）。判题复用 JudgeCore（`source='exam'`、`sourceRefId=sessionId`，答错写 main_error_books 与练习同语义）；新增 §6.17 真题考试数据流。openapi.yaml 同步收录 7 端点（/exams/*，student JWT）。 |
| v2.3 | 2026-09-03 | 新增 Training 服务分组（§4.18，MVP）：`GET /api/training/error-book`（错题练习筛选列表，未清零记录 + 多 KP 聚合）、`POST /api/training/judge`（训练判题，JudgeCore 题中心变体，source 枚举 targeted/error_practice）、`POST /api/training/bump-error-levels`（重做仍错 bump level，镜像 practice）、`POST /api/training/hint`（题级 question_hints 缓存）、`GET /api/training/knowledge-points`（专项练习 KP 平铺列表）、`POST /api/training/targeted/start`（专项随机抽题，白名单序列化防答案泄露）；`main_error_books.source` 枚举补 `targeted`/`error_practice` 训练来源；新增 §6.15 错题练习 / §6.16 专项练习数据流。openapi.yaml 同步收录 6 端点（/training/*，student JWT）。 |
| v2.2 | 2026-09-01 | 错题清零门禁加课时范围：`GET /api/practice/uncleared-errors` 新增可选 `lessonId` 参数——传入时只返回「当前课之前」的错题（`lesson_id < lessonId`，星图同款 id 数值序），修复「学生在本课练习中答错 → 刷新本课弹出错题清零阶段」的问题（本课刚产生的错题不触发清零，留待进入下一课时再清）；`lesson_id` null 的孤儿历史行保守保留；省略参数行为不变。前端 `getUnclearedErrors(subjectId, lessonId)`、CourseDetailPage 拉取时带当前 lessonId。 |
| v2.1 | 2026-09-01 | 家长端按学科教材配置：新增 `GET/PUT /api/parent/students/{studentId}/subject-configs(/{subjectId})`（每学科 年级/册别/版本 配置，`progress.textbook_version_id + current_semester_id` 为事实源；已开始学习且切换 → 重置该学科学习状态并返回 `reset: true`）；`GET /api/content/versions` 响应补 `edition` 字段；`GET /api/practice/uncleared-errors` 按当前教材版本过滤（家长切换教材后旧版错题不计入清零门禁）；星链图版本回退规则改为「同学段 edition 非空优先、id 降序」、册别回退按学生年级匹配 `semesters.grade`。前端新增 `/parent/students/:id/config` 配置页 + 学生卡片「学习配置」入口；StudentLayout 顶栏硬编码「三年级·数学 人教版」改为星图真实数据。 |
| v2.0 | 2026-08-18 | 管理员中枢：新增 Admin 分组（§4.17）——模型池 CRUD + 启停（`llm_models`/`llm_routes` 落库为运行时真源，`ModelConfigRegistry` 保存即 reload 生效，支持 `openai_compatible` 自定义 OpenAI 兼容模型，apiKey AES-256-GCM 加密落库 + 打码返回）；场景路由表 GET/PUT（事务替换）+ `validate-connection` 探活；家长/学生列表搜索 + 封禁/解封（`BanRegistry` 进程内即时生效，重启从 DB 重建，封家长连带封其名下学生）；站内消息中心（`parent_messages` 广播 + `message_reads` 已读，admin 发送/撤回 + 家长侧列表/未读/标已读）；管理员 AI 聊天（独立 `admin_dialogues`/`admin_messages` 表，无 K12 学习边界，SSE 流式 `POST /api/admin/chat/stream`）；总览 dashboard；管理员改自己密码。错误码实现注补 1009=连通性测试失败（§2.4）。 |
| v1.9 | 2026-08-14 | 三角色账号体系：`POST /api/auth/login` 改为三角色统一登录（admins->parents->students 顺序查询，JWT 加 `role: admin\|parent\|student`）；`POST /api/auth/register` 家长注册（注册即登录），学生自主注册下线；新增 `GET/POST /api/parent/students` + `PATCH .../reset-password` + `PATCH .../status`（家长管理学生子账号：建/列表/重置密码/停用启用，归属校验 1005）；practice/ai/conversations/progress 学生接口全部套 `RolesGuard('student')` 防越权；登录限流 10 次/分/IP（1008）；DB 新增 `admins` 表 + `parents`/`students` `is_active` 字段（v1.7）；seed 脚本 `seed-admin.ts`。 |
| v1.0 | 2026-06-26 | 初始版本，覆盖 MVP 核心接口与数据流 |
| v1.1 | 2026-08-01 | 新增 `POST /api/progress/update` 进度更新接口；更新 P2.2 课程详情左侧栏为数据驱动的 2~3 项结构（错题+学习内容+可选练习）；修复完成课程后进入下一课的 race condition，接口返回 `currentLessonId` 供前端定位下一课 |
| v1.2 | 2026-08-06 | 新增 `POST /api/practice/judge` 课堂练习判对错接口（MVP）；新增 Practice 服务分组；新增 §6.9 课堂练习判对错数据流；`main_error_books.source` 枚举补 `practice` 值 |
| v1.3 | 2026-08-09 | 新增 `POST /api/practice/hint` 课堂练习提示接口（MVP，AI 生成 + Card 级缓存）；`cards` 表新增 `hints` 字段（JSON 提示缓存，key=题目文本）；新增 §6.10 课堂练习提示数据流；ai-core 新增 `hint` 场景（HintCapability + prompts/hint/math.md，苏格拉底式提示不给答案） |
| v1.4 | 2026-08-09 | 新增 `POST /api/practice/discuss` 课堂练习「让 AI 讲一讲」接口（MVP，苏格拉底讨论）；打开讨论即记入主线错题本（`source='discuss'`，幂等 find-or-create）+ 创建带 `card_id` 的 mainline 对话；对话流复用 `POST /ai/tutor/stream`（mode=mainline）；接线 `card_id` 存储 + `loadContext` 解析 `cardContent`（修 mainline 范围 gap，auxiliary 不受影响）；新增 §6.11 数据流；前端 AnswerModal 内右侧抽屉（手动开关 + 放大缩小） |
| v1.5 | 2026-08-10 | B方案：题目级讨论历史续接——`main_error_books` 表新增 `dialogue_id`，`POST /api/practice/discuss` 复用已绑对话、失效则重建并回写；新增 `POST /api/practice/discuss-card` 卡片级「思辨答疑」接口（MVP），find-or-create 该学生在该卡片的 mainline 对话（不入错题本，锚=(student,card)），新增 §6.12 数据流；卡片级改为 CourseDetailPage 内右侧抽屉，放大封顶不盖左侧阶段栏；`/student/ai-discuss` 独立页取消，合并到课程详情/答题弹窗抽屉。 |
| v1.6 | 2026-08-10 | `main_error_books` 表新增 `lesson_id` 字段（冗余字段，用于按课快速定位未清零错题）；新增 `GET /api/practice/previous-errors?lessonId=` 查询当前课上一节课未清零错题数；新增 `LessonsRepository.findPreviousLessonId` + `PracticeService.countUnclearedErrorsFromPreviousLesson`；新增 §6.13 数据流；P2.2 课程详情页主要调用 API 补该端点；`main_error_books.source` 枚举补 `discuss`。
| v1.7 | 2026-08-11 | 新增 `practice_results` 表（课堂练习判题结果持久化，UNIQUE(student_id,card_id,question_n) 支撑单题重做 upsert）；新增 `GET/DELETE /api/practice/results`（取持久化结果 + 单卡/课程级 reset，与错题本解耦）；`JudgeRequest` 加 `questionN`；`judge` 答错改 find-or-create 错题本、答对 `clearUnclearedByStudentQuestion` 清该题未清错题（影响跨课门禁）、对/错都落 `practice_results`；新增 §6.14 数据流；§6.9 judge 流程更新。 |
| v1.8 | 2026-08-12 | 错题清零门禁重构为「进每节课前清空错题本所有 practice 未清题」。根因：原 `GET /api/practice/previous-errors`（计数读 `main_error_books`）与 `GET /api/practice/previous-error-details`（详情以 `practice_results` 驱动匹配 `main_error_books`）数据源不同，`practice_results` 缺失（历史数据/reset 清空/upsert 失败）时计数>0 但详情为空，清零界面不渲染。改为单一端点 `GET /api/practice/uncleared-errors?subjectId=`（计数与详情同源于 `main_error_books`，LEFT JOIN `questions` 补题面，不依赖 `practice_results`）；`main_error_books` 新增 `question_n` 列（迁移 + `backfill-error-question-n.ts` 按 card 元数据回填历史行）；新增 `POST /api/practice/bump-error-levels`；移除 `previous-errors`/`previous-error-details` 端点、`LessonsRepository.findPreviousLessonId` 依赖、`countUnclearedByLesson`/`findUnclearedByStudentLesson`/`findWrongByStudentLesson`；§6.13 重写、P2.2 调用更新。 |
