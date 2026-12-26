# 教研试卷引入题写时复制编辑 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本卷编辑从其它试卷引用的共享题时，保存自动在本卷生成独立副本并应用修改，原题与其它试卷完全不变。

**Architecture:** 后端给试卷详情题的 DTO 加 `shared` 标志；新增 `PUT /api/research/papers/:paperId/questions/:questionId`，在单事务里判定共享后走「克隆 `questions` 行（含标签/override 复制）+ 本卷 `paper_questions` 关联切到副本 + 写入变更 + 审计」；独占题仍原地更新。前端编辑抽屉对共享题显示提示，保存改调新端点。无表结构变更，无新审计 action。

**Tech Stack:** NestJS + mysql2 + zod（后端），React + Vitest + Testing Library（前端）。

**Spec:** `docs/superpowers/specs/2026-12-26-paper-question-copy-on-write-design.md`

## Global Constraints

- 统一权限：`@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles('researcher')`。
- 客户端入参错误必须 400/1001（zod safeParse + `parseBody`）。
- 审计与业务写操作必须同一事务连接，失败整笔回滚；rollback 失败不得覆盖原始错误；连接必释放。
- 克隆 `questions` 行 `content_hash` 必须为 NULL（唯一索引）；克隆后 `answer_verified` 仅在本次改了 `answer` 时置 1。
- `answer_verified = 1` 写在 SQL 字面量里，不占位符（现有 `updateWithAudit` 注释的坑）。
- 切换 `paper_questions` 只改 `question_id`，题号/分组/`in_exam` 不动；`question_count` 不重算（关联数未变）。
- 审计复用 `question.update`，共享时 `target_id=副本id`、`after_json.clonedFromQuestionId=旧id`；不新增 action 枚举。
- 图片清理只在 commit 后、失败只记日志；不改 `tools/db/schema.sql`，不新增表/列/迁移。
- 前端不用 emoji；测试 `globals: false` 手动 `cleanup()`。
- `docs/API接口与数据流设计文档.md` 与 `docs/api/openapi.yaml` 必须同步更新。

---

### Task 1: 后端详情接口新增 `shared` 标志

**Files:**
- Modify: `apps/server/src/database/repositories/research-papers.repo.ts`
- Modify: `apps/server/src/modules/research/research-papers.service.ts`
- Test: `apps/server/src/database/repositories/research-papers.repo.test.ts`、`apps/server/src/modules/research/research-papers.service.test.ts`

**Interfaces:**
- `findPaperDetail` 题目查询新增列：`EXISTS(SELECT 1 FROM paper_questions pq2 WHERE pq2.question_id = q.id AND pq2.paper_id <> pq.paper_id) AS shared`。
- `ResearchQuestionDetail` 接口新增 `shared: boolean`；`toQuestionDetail` 输出 `shared: Number(row.shared) === 1`。

**Steps:**
- [ ] 在 `research-papers.repo.test.ts` 写 SQL 断言：详情查询含 `shared` 的 `EXISTS ... paper_id <> pq.paper_id` 子查询；在 `research-papers.service.test.ts` 写 DTO 断言：`shared: 1/true` → `true`、`0/false` → `false`。
- [ ] 运行 `cd apps/server && npx vitest run src/database/repositories/research-papers.repo.test.ts src/modules/research/research-papers.service.test.ts` 确认新用例失败。
- [ ] 修改 repo 查询与 service DTO/接口；跑上述测试通过。
- [ ] 全量已有调用该 DTO 的前端 mock 若因 `shared` 必填报类型错，先把前端类型标为可选（`shared?: boolean`，Task 3 再最终收口）。

### Task 2: 后端写时复制端点 `PUT /api/research/papers/:paperId/questions/:questionId`

**Files:**
- Modify: `apps/server/src/modules/research/research-questions.service.ts`
- Modify: `apps/server/src/database/repositories/research-questions.repo.ts`
- Modify: `apps/server/src/modules/research/research-paper-questions.service.ts`
- Modify: `apps/server/src/modules/research/research-paper-questions.controller.ts`
- Test: `apps/server/src/modules/research/research-questions.service.test.ts`
- Test: `apps/server/src/modules/research/research-paper-questions.service.test.ts`
- Test: `apps/server/src/database/repositories/research-questions.repo.test.ts`
- Test: `apps/server/src/modules/research/research-paper-questions.controller.test.ts`

**Interfaces:**
- `research-questions.service.ts` 抽出导出函数（由 `ResearchQuestionsService.update` 与新 service 共用，行为不变）：
  ```ts
  export interface PreparedQuestionUpdate {
    changed: Record<string, string | null>;   // 仅变更字段（options 已序列化/可 null）
    changedFields: string[];
    markVerified: boolean;                    // changed 含 answer
    kpChanged: boolean; nextKpIds?: number[]; kpBefore?: number[];
    modelChanged: boolean; nextModelTags?: NormalizedModelTag[];
    modelBefore?: Array<{ category: string; model: string }>;
    beforeJson: Record<string, unknown>;
    afterJson: Record<string, unknown>;
    changedAll: string[];
    removedUrls: string[];
    old: QuestionRow;
  }
  export async function prepareQuestionUpdate(
    repo: ResearchQuestionsRepository, id: number, raw: unknown,
  ): Promise<PreparedQuestionUpdate>;
  ```
- `research-questions.repo.ts` 新增：
  ```ts
  export interface UpdatePaperQuestionTxInput {
    paperId: number;
    questionId: number;
    fields: Record<string, string | null>;   // 变更字段
    markVerified: boolean;
    tagChanges?: QuestionTagChanges;         // 仅改了的标签；未传=不改
    audit: {
      actor: AuditActor;
      note: string | null;
      beforeJson: Record<string, unknown>;
      afterJson: Record<string, unknown>;
    };
  }
  export type UpdatePaperQuestionTxOutcome =
    | { ok: false; reason: 'paper_not_found' | 'link_not_found' }
    | { ok: true; questionId: number; cloned: boolean };
  // ResearchQuestionsRepository.updateQuestionInPaperWithAudit(input): Promise<UpdatePaperQuestionTxOutcome>
  ```
  事务内按 spec §3.2 步骤 3 执行：锁试卷行 → 锁本卷关联行 → 判定共享
  - 共享：`INSERT INTO questions (... content_hash, ...) SELECT ..., NULL, ... FROM questions WHERE id=旧id` → `UPDATE questions SET <changed>[, answer_verified = 1] WHERE id=newId` → 知识点/模型标签/`question_section_override` 按「改了写新值、没改 INSERT SELECT 复制」→ `UPDATE paper_questions SET question_id=newId WHERE paper_id=? AND question_id=旧id` → 审计 `target_id=newId`、`afterJson={...afterJson, clonedFromQuestionId: 旧id}` → commit；返回 `{ok:true, questionId:newId, cloned:true}`。
  - 独占：原地 UPDATE + 标签整体替换（如有）+ 审计 `target_id=旧id`、`paper_id=paperId`（无 `clonedFromQuestionId`）→ commit；返回 `{ok:true, questionId:旧id, cloned:false}`。
  - 不更新 `exam_papers.question_count`；克隆列清单必须覆盖 `subject_id, group_id, group_order, sub_no, type, difficulty, full_score, content, options, answer, explanation, approach, material_text, material_url, grade_band, source, source_year, answer_verified, is_active, model_tagged_at, model_tag_source`，`content_hash` 固定 NULL。
- `ResearchPaperQuestionsService.update(paperId, questionId, raw, actor): Promise<{ questionId: number; cloned: boolean; question: { id: number; answerVerified: boolean } & Record<string, unknown>; changedFields: string[]; deletedImages: number }>`
  - 校验两个 id 正整数 → 1001；`prepareQuestionUpdate` → 调 `updateQuestionInPaperWithAudit` → 映射 404（`paper_not_found` → 「试卷不存在：{paperId}」，`link_not_found` → 「题目不在本卷」）→ commit 后清理 `removedUrls`（失败只 warn）→ 组装返回（`question` 形状与现有 `PATCH` 返回一致，`id=outcome.questionId`）。
- `ResearchPaperQuestionsController` 新增 `@Put(':questionId') update(...)`，返回 200。

**Steps:**
- [ ] 在 `research-paper-questions.service.test.ts` 写失败用例：共享保存透传 `fields/tagChanges/audit` 并返回 `{questionId: 副本id, cloned: true, question:{id:副本id, ...}, changedFields, deletedImages}`；独占返回 `cloned:false`、id 不变；无变更 → 400；知识点重复/跨学科、非数学传 modelTags、`confirmedSource` 非 true → 400；`paper_not_found`/`link_not_found` → 404；`removedUrls` commit 后调 `cleanupUnreferenced`、异常吞掉且 `deletedImages=0`；非法 id → 400。
- [ ] 在 `research-questions.repo.test.ts` 写事务用例（mock pool/conn）：共享分支的 INSERT SELECT 含 `NULL` 占位 content_hash、字段顺序与列数一致；`UPDATE paper_questions SET question_id` 不带其它列；标签「未改复制/改了写 manual」两分支；override 复制；审计 `target_id=newId` + `afterJson.clonedFromQuestionId`；独占分支不插副本且审计无 `clonedFromQuestionId`；异常 rollback 且原错误抛出；`question_count` 不被更新。断言 `answer_verified = 1` 不在参数数组里。
- [ ] 在 `research-paper-questions.controller.test.ts` 补 `PUT /papers/:paperId/questions/:questionId` 路由、ParseIntPipe、researcher 守卫、zod 错误 400/1001。
- [ ] 运行对应测试确认失败；实现 `prepareQuestionUpdate` 抽取（保持现有 `PATCH` 行为不变，跑 `research-questions.service.test.ts` 回归）、repo 事务方法、service、controller；全部相关测试通过。
- [ ] 跑 `cd apps/server && npx vitest run src/modules/research src/database/repositories/research-questions.repo.test.ts src/database/repositories/research-papers.repo.test.ts` 确认绿。

### Task 3: 前端 API 客户端

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Test: `apps/web/src/services/api.test.ts`

**Interfaces:**
- `ResearchQuestionDetail` 新增 `shared?: boolean`（注释：被其它试卷引用时为 true，保存自动生成副本）。
- `export interface ResearchPaperQuestionUpdateResult extends ResearchQuestionUpdateResult { questionId: number; cloned: boolean; }`
- `export function updateResearchPaperQuestion(paperId: number, questionId: number, body: /* 与 updateResearchQuestion body 同形状 */): Promise<ResearchPaperQuestionUpdateResult>`，请求 `PUT /research/papers/${paperId}/questions/${questionId}`。

**Steps:**
- [ ] 在 `api.test.ts` 写断言：URL `/research/papers/12/questions/34`、method `PUT`、body 透传；确认失败。
- [ ] 实现类型与函数；运行 `cd apps/web && npx vitest run src/services/api.test.ts` 通过。

### Task 4: 前端抽屉提示与保存切换 + 详情页传 `shared`

**Files:**
- Modify: `apps/web/src/pages/research/ResearchQuestionEditDrawer.tsx`
- Modify: `apps/web/src/pages/research/ResearchPaperDetailPage.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx`

**Interfaces:**
- `ResearchQuestionEditDrawerProps` 新增 `shared?: boolean`。
- 共享编辑时渲染提示（`data-testid="paper-question-clone-notice"`）：`本题被其它试卷引用，保存后将在本卷生成副本，原题不变`；非共享/新建不渲染。
- 编辑保存改调 `updateResearchPaperQuestion(paperId, question!.id, body)`；新建仍调 `createResearchQuestion`；共享资料保存仍调 `updateResearchMaterial` 不变。
- 详情页编辑抽屉传 `shared={editingQuestion.shared === true}`。

**Steps:**
- [ ] 在 `ResearchQuestionEditDrawer.test.tsx` 的 `@/services/api` mock 增加 `updateResearchPaperQuestion`；写用例：`shared=true` 显示提示；`shared` 未传不显示；编辑保存调 `updateResearchPaperQuestion(paperId, questionId, body)` 且 `updateResearchQuestion` 不被调用；现有编辑/新建用例改用新 mock 断言并全绿。
- [ ] 在 `ResearchPaperDetailPage.test.tsx` 写用例：点编辑共享题（mock 数据 `shared: true`）时抽屉收到 `shared=true`；非共享为 `false`。
- [ ] 运行两个测试文件确认失败；实现 props/提示/保存切换/详情页传参；重跑通过。
- [ ] 跑 `cd apps/web && npx vitest run src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx` 通过。

### Task 5: 文档同步与全量验证

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/ai-core-changelog.md`

**Steps:**
- [ ] API 文档：§4.31 端点清单表加 `PUT /api/research/papers/{id}/questions/{questionId}`（写时复制编辑）；§2 详情响应补 `shared` 字段说明；§2.4 后加 §2.5 端点级说明（Body 复用 `UpdateQuestionSchema`、事务步骤、共享/独占分支、审计 `clonedFromQuestionId`、返回形状、错误码、边界）；版本历史顶部加 `v4.72 | 2026-12-26`。
- [ ] `docs/api/openapi.yaml`：`/research/papers/{paperId}/questions/{questionId}` 下加 `put`（requestBody `$ref: UpdateQuestionBody`，200 响应新 schema `UpdatePaperQuestionResult`，含 `questionId/cloned/question/changedFields/deletedImages`），`ResearchQuestionDetail` properties 加 `shared: { type: boolean }`；确保 path 参数 `paperId`/`questionId` 与现有一致。
- [ ] `docs/ai-core-changelog.md` 顶部加 2026-12-26 条目：用户要求、改动（详情 `shared`、新端点写时复制、抽屉提示与保存切换）、测试与文档同步、未做（不改共享资料文档、无「改原题」入口、无表变更）。
- [ ] 验证：
  - `cd apps/server && npm test && npm run build`
  - `cd apps/web && npm test && npm run build && npm run lint`
  - 失败按报错修复后重跑，直到全部通过。
- [ ] `git status` 检查无未预期改动，提交实现（spec/plan 可同一提交或分开）。
