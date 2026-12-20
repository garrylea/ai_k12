# 教研试卷题目增删与跨卷引用 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 教研试卷详情页支持新建题目、从其它试卷关键词搜索并勾选引用题目、删除本卷题目。

**Architecture:** 后端新增 `ResearchPaperQuestionsController`（3 个端点）与 `ResearchPaperQuestionsService`，事务内扩展 `ResearchQuestionCreateRepository` 逻辑（不新增表）；前端复用 `ResearchQuestionEditDrawer` 新增模式与既有试卷列表/详情接口构建引用弹窗。审计枚举、API 文档、openapi.yaml 同步更新。

**Tech Stack:** NestJS + mysql2 + zod（后端），React + Vitest + Testing Library（前端）。

## Global Constraints

- 统一权限：`@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles('researcher')`。
- 客户端入参错误必须 400/1001（zod safeParse + `parseBody`）。
- 审计与业务写操作必须同一事务连接，失败整笔回滚。
- 图片仅在物理删除题目后清理，失败只记日志不回滚。
- 新增 POST 默认 201；DELETE 200。
- 不改 `tools/db/schema.sql`，不新增表/列。
- 前端不用 emoji；主题保持教研页固定日间；测试 `globals: false` 手动 `cleanup()`。
- API 文档与 `docs/api/openapi.yaml` 必须同步更新。

---

### Task 1: 后端服务与仓储（新建/引用/删除）

**Files:**
- Modify: `apps/server/src/database/repositories/research-questions.repo.ts`
- Create: `apps/server/src/modules/research/research-paper-questions.service.ts`
- Create: `apps/server/src/modules/research/research-paper-questions.controller.ts`
- Modify: `apps/server/src/modules/research/research.module.ts`
- Modify: `apps/server/src/modules/research/research-audit.controller.ts`
- Modify: `apps/server/src/database/repositories/content-audit.repo.ts`
- Test: `apps/server/src/modules/research/research-paper-questions.service.test.ts`
- Test: `apps/server/src/database/repositories/research-questions.repo.test.ts`
- Test: `apps/server/src/modules/research/research-paper-questions.controller.test.ts`

**Interfaces:**
- `ResearchQuestionsRepository` 新增事务方法：
  - `createQuestionWithPaper(params: CreateQuestionTx): Promise<{ questionId: number }>`
  - `referenceQuestionsWithPaper(params: ReferenceQuestionsTx): Promise<{ added: Array<{questionId:number;questionNo:number}>; skipped: Array<{questionId:number;reason:string}> }>`
  - `removeQuestionFromPaper(params: RemoveQuestionTx): Promise<{ deletedQuestion: boolean; retainedReason: 'shared'|'referenced'|null; deletedImageUrls: string[] }>`
  - `findPaperForQuestionMutation(paperId: number): Promise<{ id:number; subjectId:number; title:string; year:number|null; gradeBand:string|null } | null>`（事务外可用，用于 service 校验 knowledge points）
- `ResearchPaperQuestionsService` 方法：
  - `create(paperId: number, raw: unknown, actor: AuditActor): Promise<{ questionId: number; questionNo: number }>`
  - `reference(paperId: number, raw: unknown, actor: AuditActor): Promise<{ added: Array<{questionId:number;questionNo:number}>; skipped: Array<{questionId:number;reason:string}> }>`
  - `remove(paperId: number, questionId: number, actor: AuditActor): Promise<{ paperId:number; questionId:number; deletedQuestion:boolean; retainedReason:'shared'|'referenced'|null; deletedImages:number }>`
- Controller 前缀 `api/research/papers/:paperId/questions`，方法 `create`（POST `/`）、`reference`（POST `'reference'`）、`remove`（DELETE `':questionId'`）。

**Steps:**
- [x] 写 service 单测：覆盖新建默认值、in_exam 语文作文规则、kp/model 校验、引用跳过已在本卷/跨学科/停用、删除 shared/referenced/deleted 三分支、图片清理仅在物理删除时调用、审计字段。
- [x] 运行 `cd apps/server && npx vitest run src/modules/research/research-paper-questions.service.test.ts` 确认失败。
- [x] 实现 repo 三个事务方法（事务内 `SELECT ... FOR UPDATE`、审计同 conn、`question_count` 同步、8 张阻塞表检查、图片 URL 收集）。
- [x] 实现 service 与 zod schema（`CreateQuestionSchema` / `ReferenceQuestionsSchema` / `RemoveQuestionParams`），复用 `parseBody`、`normalizeManualModelTags`、`QUESTION_TYPES`。
- [x] 实现 controller + module 注册 + 审计 action 枚举（`question.create` / `question.delete` / `paper.question_add`）。
- [x] 写 controller 路由/角色/参数守卫测试与 repo 事务测试，运行整个 server 测试套件通过。

### Task 2: 前端 API 客户端

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Test: `apps/web/src/services/api.test.ts`

**Interfaces:**
- `createResearchQuestion(paperId, body)` → `{questionId,questionNo}`
- `referenceResearchQuestions(paperId, {questionIds})` → `{added, skipped}`
- `deleteResearchPaperQuestion(paperId, questionId)` → `{paperId,questionId,deletedQuestion,retainedReason,deletedImages}`

**Steps:**
- [x] 在 `api.test.ts` 补三条 URL/method/body 断言，确认失败。
- [x] 实现三个函数并导出类型；运行 `cd apps/web && npx vitest run src/services/api.test.ts` 通过。

### Task 3: 编辑抽屉新增模式 `ResearchQuestionEditDrawer`

**Files:**
- Modify: `apps/web/src/pages/research/ResearchQuestionEditDrawer.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx`

**Interfaces:**
- Props 增加 `question: ResearchQuestionDetail | null`、`createQuestionNo?: number`。
- 新增模式：空初值、默认题型 `choice`、题号输入（aria-label="题号"）、标题「新增题目 #N」、按钮「创建」、隐藏 NOTICE/共享材料/已对照原卷；保存调 `createResearchQuestion`。

**Steps:**
- [x] 写测试：新增模式渲染题号输入与「创建」；填题号/题干/答案后提交参数正确；题号非法或空内容禁用。
- [x] 重构组件 initial drafts/type/kp/model/questionKey 支持 `question===null`；条件渲染新增字段与隐藏区块；`handleSave` 分支调创建接口。
- [x] 运行 `npx vitest run src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx`。

### Task 4: 引用题目弹窗组件

**Files:**
- Create: `apps/web/src/pages/research/ResearchQuestionReferenceDialog.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchQuestionReferenceDialog.test.tsx`

**Interfaces:**
- Props: `{ paperId:number; subjectId:number; existingQuestionIds:number[]; onClose:()=>void; onAdded:()=>void }`
- 复用 `listResearchPapers` 与 `getResearchPaper`；提交 `referenceResearchQuestions`。

**Steps:**
- [x] 写测试：搜索调用带 subjectId/keyword、选卷加载题目、已在本卷禁用、多选按勾选顺序提交、成功 toast 并 onAdded。
- [x] 实现弹窗（固定定位遮罩 + 右侧/居中面板），状态含试卷列表分页、选中试卷题目、selectedIds 数组、loading/error/empty。
- [x] 运行测试通过。

### Task 5: 详情页集成 + 审计页选项

**Files:**
- Modify: `apps/web/src/pages/research/ResearchPaperDetailPage.tsx`
- Modify: `apps/web/src/pages/research/ResearchAuditPage.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchAuditPage.test.tsx`

**Interfaces:**
- 详情页顶部按钮 testid `paper-add-question` / `paper-reference-questions`；行内删除按钮 testid `question-delete-${id}`；抽屉传 `question={null}` 时进入新增模式；引用弹窗组件挂载并重拉详情。

**Steps:**
- [x] 写详情页测试：按钮存在；删除确认→调 API→toast→刷新；新增打开抽屉 stub（需更新抽屉 mock 支持 null）；引用打开弹窗。
- [x] 更新抽屉 mock 支持 `question: ResearchQuestionDetail | null`、`createQuestionNo`。
- [x] 实现顶部按钮、删除 ConfirmDialog 与处理函数、新增抽屉状态、引用弹窗状态。
- [x] 审计页补 3 个 action 选项与类型，补测试。
- [x] 运行两个测试文件通过。

### Task 6: 文档同步与全量验证

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/ai-core-changelog.md`

**Steps:**
- [x] API 文档 §4.31 加 3 个端点端点级说明、审计枚举与版本行。
- [x] openapi.yaml 同步 3 个 path + schemas + audit action enum。
- [x] changelog 记录。
- [x] 运行 `cd apps/server && npm test && npm run build`；`cd apps/web && npm test && npm run build && npm run lint`，全部通过。
- [x] `git status` 确认无未预期改动，提交实现。
