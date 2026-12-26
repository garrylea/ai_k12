# 教研试卷引入题写时复制编辑 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本卷编辑从其它试卷引用的共享题时，保存自动在本卷生成独立副本并应用修改，原题与其它试卷完全不变；共享资料保存也先克隆再改文档，且副本在管线重导后不会被摘掉。

**Architecture:** 后端给试卷详情题的 DTO 加 `shared` 标志；新增 `PUT /api/research/papers/:paperId/questions/:questionId`（写时复制编辑）与 `POST .../fork`（纯克隆，供共享资料保存前使用）。单事务里判定共享后「克隆 `questions` 行（`content_hash=NULL`、`answer_verified=1`、`source/source_year/grade_band` 取本卷）+ 复制标签（含 `weight`）/override + 本卷 `paper_questions` 关联切到副本 + 写入变更 + 审计」；独占题仍原地更新。`cleanupUnreferenced` 的 questions 引用检查补上 `material_text`。前端抽屉对共享题显示提示，保存切新端点；共享资料保存先 fork 再调材料接口；404 走 `onStale` 关抽屉重拉。无表结构变更，无新审计 action。

**Tech Stack:** NestJS + mysql2 + zod（后端），React + Vitest + Testing Library（前端），Python pytest（data-refinery 回归钉子）。

**Spec:** `docs/superpowers/specs/2026-12-26-paper-question-copy-on-write-design.md`

## Global Constraints

- 统一权限：`@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles('researcher')`。
- 客户端入参错误必须 400/1001（zod safeParse + `parseBody`）。
- 审计与业务写操作必须同一事务连接，失败整笔回滚；rollback 失败不得覆盖原始错误；连接必释放。
- 克隆 `questions` 行：`content_hash=NULL`；`source`/`source_year`/`grade_band` 取本卷试卷值（`exam_papers.title/year/grade_band`，事务内 `FOR UPDATE` 锁定时读出）；`answer_verified` 固定写 `1`（SQL 字面量，不取原行、不占位符）。**禁止把克隆 `answer_verified` 置 0**（否则重导会把副本摘掉、把原题挂回本卷）。
- 共享判定与关联/题目锁定都用锁定读（`... FOR UPDATE`）；克隆 `INSERT ... SELECT` 后必须断言 `insertId > 0`，否则 `question_not_found` → 404。
- 切换 `paper_questions` 只改 `question_id`，题号/分组/`in_exam` 不动；`question_count` 不重算（关联数未变）。
- 审计复用 `question.update`，共享时 `target_id=副本id`、`after_json.clonedFromQuestionId=旧id`；fork 审计 `before_json={}`、`note=null`；不新增 action 枚举。
- 图片清理只在 commit 后、失败只记日志；`cleanupUnreferenced` 的 questions 引用检查必须含 `material_text`。
- 共享资料保存前必须先 fork（仅前端抽屉路径；`PUT /api/research/materials` 接口语义不变）。
- 不改 `tools/db/schema.sql`，不新增表/列/迁移。
- 前端不用 emoji；测试 `globals: false` 手动 `cleanup()`。
- `docs/API接口与数据流设计文档.md` 与 `docs/api/openapi.yaml` 必须同步更新。

---

### Task 1: 详情 `shared` 标志 + 图片清理补 `material_text` + 管线重导回归钉子

**Files:**
- Modify: `apps/server/src/database/repositories/research-papers.repo.ts`
- Modify: `apps/server/src/modules/research/research-papers.service.ts`
- Modify: `apps/server/src/modules/research/research-images.service.ts`
- Test: `apps/server/src/database/repositories/research-papers.repo.test.ts`
- Test: `apps/server/src/modules/research/research-papers.service.test.ts`
- Test: `apps/server/src/modules/research/research-images.service.test.ts`
- Test: `tools/data-refinery/tests/test_db_loader.py`

**Interfaces:**
- `findPaperDetail` 题目查询新增列：`EXISTS(SELECT 1 FROM paper_questions pq2 WHERE pq2.question_id = q.id AND pq2.paper_id <> pq.paper_id) AS shared`。
- `ResearchQuestionDetail` 接口新增 `shared: boolean`；`toQuestionDetail` 输出 `shared: Number(row.shared) === 1`。
- `ResearchImagesService.cleanupUnreferenced` 的 questions 引用检查 SQL 改为：
  `WHERE content LIKE ? OR options LIKE ? OR answer LIKE ? OR explanation LIKE ? OR approach LIKE ? OR material_text LIKE ?`，参数 6 个 `like`。

**Steps:**
- [ ] `research-papers.repo.test.ts` 写 SQL 断言：详情查询含 `shared` 的 `EXISTS ... paper_id <> pq.paper_id` 子查询；`research-papers.service.test.ts` 写 DTO 断言：`shared: 1/true` → `true`、`0/false` → `false`。
- [ ] `research-images.service.test.ts` 写失败用例：引用检查 SQL 含 `material_text LIKE ?` 且参数为 6 个 `%url%`；模拟 `questions` 查询只命中 `material_text`（cnt=1）时跳过不删（`deleted=0, skipped=1`、不删文件）。
- [ ] `tools/data-refinery/tests/test_db_loader.py` 写回归钉子：构造本卷槽位已有副本行（列序：id=501、content_hash=None、answer_verified=1、type/difficulty/is_active、material_text、answer='旧答案'、source=本卷标题、approach/explanation），`q.source` 与 `q.answer` 取自本卷 published（答案不同、`content_hash` 由原题干算出 != None）→ `load_questions` 后断言：无 `INSERT INTO questions`、无 `DELETE FROM paper_questions`、无改副本 content/answer 的 `UPDATE questions`、输出含「保留人工核验内容不覆盖」且副本 id 仍在 `linked_ids`（即 `INSERT IGNORE INTO paper_questions` 参数用 501）。
- [ ] 运行上述测试确认新用例失败（python：`cd tools/data-refinery && pytest tests/test_db_loader.py -q`）。
- [ ] 实现 repo 查询、service DTO/接口、images SQL；跑全部相关测试通过（含 `research-questions.service.test.ts` 之后的 Task 2 回归）。

### Task 2: 后端克隆事务 + `PUT` 写时复制端点 + `POST .../fork` 端点

**Files:**
- Modify: `apps/server/src/modules/research/research-questions.service.ts`
- Modify: `apps/server/src/database/repositories/research-questions.repo.ts`
- Modify: `apps/server/src/modules/research/research-paper-questions.service.ts`
- Modify: `apps/server/src/modules/research/research-paper-questions.controller.ts`
- Test: `apps/server/src/modules/research/research-questions.service.test.ts`
- Test: `apps/server/src/database/repositories/research-questions.repo.test.ts`
- Test: `apps/server/src/modules/research/research-paper-questions.service.test.ts`
- Test: `apps/server/src/modules/research/research-paper-questions.controller.test.ts`

**Interfaces:**
- `research-questions.service.ts` 抽出导出函数（由现有 `ResearchQuestionsService.update` 与新 service 共用，行为不变）：
  ```ts
  export interface PreparedQuestionUpdate {
    changed: Record<string, string | null>;   // 仅变更字段（options 已序列化/可 null）
    changedFields: string[];
    markVerified: boolean;                    // changed 含 answer（仅独占原地分支用）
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
    fields: Record<string, string | null>;
    markVerified: boolean;
    tagChanges?: QuestionTagChanges;
    audit: { actor: AuditActor; note: string | null; beforeJson: Record<string, unknown>; afterJson: Record<string, unknown> };
  }
  export type PaperQuestionTxOutcome =
    | { ok: false; reason: 'paper_not_found' | 'link_not_found' | 'question_not_found' }
    | { ok: true; questionId: number; cloned: boolean };
  // updateQuestionInPaperWithAudit(input): Promise<PaperQuestionTxOutcome>
  // forkQuestionInPaper(paperId, questionId, actor): Promise<PaperQuestionTxOutcome>
  ```
  内部共用一个克隆 helper（同 conn）：`INSERT INTO questions (...) SELECT ..., 本卷grade_band, 本卷title, 本卷year, NULL, 1, is_active, model_tagged_at, model_tag_source FROM questions WHERE id=旧id`（列清单见 spec §3.2，`answer_verified` 用字面量 `1`、`content_hash` NULL、`source/source_year/grade_band` 取本卷）→ `insertId <= 0` 时返回/回滚 `question_not_found` → 知识点 `INSERT ... (question_id, knowledge_point_id, role, weight) SELECT ?, knowledge_point_id, role, weight ...`（kpChanged 时写新值 `role='primary'`）→ 模型标签（未改复制全列含 `confidence/reason/source`；改了写 manual 并置 `model_tagged_at/model_tag_source`）→ `question_section_override` 复制 → `UPDATE paper_questions SET question_id=新id WHERE paper_id=? AND question_id=旧id`。
  - `updateQuestionInPaperWithAudit`：锁 `exam_papers FOR UPDATE` 读 `title/year/grade_band` → 锁本卷关联行 `JOIN questions ... FOR UPDATE` → 共享判定 `SELECT 1 FROM paper_questions WHERE question_id=? AND paper_id<>? LIMIT 1 FOR UPDATE` → 共享：克隆 helper + 有 `fields` 时 `UPDATE questions SET <fields> WHERE id=newId` + 审计 `target_id=newId`、`afterJson={...afterJson, clonedFromQuestionId: 旧id}` → commit；独占：现有原地 UPDATE（`markVerified` 时 `, answer_verified = 1` 字面量）+ 标签替换（如有）+ 审计 `target_id=旧id`、`paper_id=paperId` → commit。
  - `forkQuestionInPaper`：同锁/判定；非共享不写任何 SQL 返回 `{ok:true, questionId:旧id, cloned:false}`；共享只跑克隆 helper + 审计 `action='question.update', target_type='question', target_id=新id, paper_id=paperId, before_json={}, after_json={clonedFromQuestionId:旧id}, note=null` → commit。
  - 两者均不更新 `exam_papers.question_count`。
- `ResearchPaperQuestionsService`：
  - `update(paperId, questionId, raw, actor): Promise<{ questionId: number; cloned: boolean; question: { id: number; answerVerified: boolean } & Record<string, unknown>; changedFields: string[]; deletedImages: number }>`：校验 id → `prepareQuestionUpdate` → 调仓储 → 映射 404（`paper_not_found`→「试卷不存在：{paperId}」；`link_not_found`→「题目不在本卷」；`question_not_found`→「题目不存在」）→ commit 后清 `removedUrls`（失败只 warn）→ 组装 `question`（共享 `answerVerified: true`，独占按 `markVerified ? true : Number(old.answer_verified) === 1`）。
  - `fork(paperId, questionId, actor): Promise<{ questionId: number; cloned: boolean }>`：校验 id → 调 `forkQuestionInPaper` → 同样映射 404。
- `ResearchPaperQuestionsController` 新增：
  - `@Put(':questionId') update(paperId, questionId, @Body() body, user)` → 200
  - `@Post(':questionId/fork') fork(paperId, questionId, user)` → 201（无 body）

**Steps:**
- [ ] `research-paper-questions.service.test.ts` 写失败用例：`update` 共享返回 `{questionId:副本id,cloned:true,question:{id:副本id,answerVerified:true,...}}`；独占 `cloned:false`、`answerVerified` 按旧值/改 answer；无变更/知识点/模型/confirmedSource → 400；`paper_not_found`/`link_not_found`/`question_not_found` → 404 对应文案；`removedUrls` 清理与失败吞掉；`fork` 透传、非共享 `cloned:false`、404 映射；非法 id → 400。
- [ ] `research-questions.repo.test.ts` 写事务用例（mock pool/conn）：
  - 共享：锁试卷 SQL 取 `title/year/grade_band`；共享判定 SQL 带 `FOR UPDATE`；INSERT SELECT 列数=值数（22 列），`content_hash` 位置为 `NULL`、`answer_verified` 位置为字面量 `1`（不取原列且不在参数数组），`source/source_year/grade_band` 参数 = 本卷 `title/year/grade_band`、旧 id 为末参；`insertId=0` → 回滚且返回 `question_not_found`、不执行切关联；`UPDATE questions SET <fields>` 不含 `answer_verified`；知识点复制 SQL 含 `weight`；标签复制/新写两分支；override 复制；`UPDATE paper_questions SET question_id` 不带其它列；审计 `target_id=newId` + `afterJson.clonedFromQuestionId`；无 `question_count` 更新。
  - 独占：不插副本、`answer_verified = 1` 仅 `markVerified` 时出现且为字面量、审计 `target_id=旧id` 无 `clonedFromQuestionId`。
  - fork：非共享不执行任何 INSERT/UPDATE/DELETE；共享只克隆 + 审计 `before_json={}`。
  - 异常 rollback 且原错误抛出；连接 release。
- [ ] `research-paper-questions.controller.test.ts` 补 `PUT :questionId`、`POST :questionId/fork` 路由/参数/守卫/zod 400。
- [ ] 运行相关测试确认失败；实现 `prepareQuestionUpdate` 抽取（保持现有 `PATCH` 行为，跑 `research-questions.service.test.ts` 回归）、repo 事务/克隆 helper、service、controller；相关测试通过。
- [ ] 跑 `cd apps/server && npx vitest run src/modules/research src/database/repositories/research-questions.repo.test.ts src/database/repositories/research-papers.repo.test.ts` 确认绿。

### Task 3: 前端 API 客户端

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Test: `apps/web/src/services/api.test.ts`

**Interfaces:**
- `ResearchQuestionDetail` 新增 `shared?: boolean`。
- `export interface ResearchPaperQuestionUpdateResult extends ResearchQuestionUpdateResult { questionId: number; cloned: boolean; }`
- `updateResearchPaperQuestion(paperId, questionId, body)` → `PUT /research/papers/${paperId}/questions/${questionId}`。
- `export interface ForkResearchPaperQuestionResult { questionId: number; cloned: boolean; }`
- `forkResearchPaperQuestion(paperId, questionId)` → `POST /research/papers/${paperId}/questions/${questionId}/fork`（无 body）。

**Steps:**
- [ ] `api.test.ts` 写断言：两个新函数的 URL / method / body（PUT 透传 body，POST 无 body）；确认失败。
- [ ] 实现类型与函数；运行 `cd apps/web && npx vitest run src/services/api.test.ts` 通过。

### Task 4: 前端抽屉（提示 / 切端点 / 404 恢复 / 共享资料先 fork）+ 详情页集成

**Files:**
- Modify: `apps/web/src/pages/research/ResearchQuestionEditDrawer.tsx`
- Modify: `apps/web/src/pages/research/ResearchPaperDetailPage.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx`

**Interfaces:**
- `ResearchQuestionEditDrawerProps` 新增 `shared?: boolean`、`onQuestionForked?: (newQuestionId: number) => void`、`onStale?: () => void`。
- 内部 `activeQuestionId` state（初值 `question?.id ?? null`，fork 后更新）与 `isShared` state（初值 `shared === true`，fork 后置 false）。
- 共享编辑提示（`data-testid="paper-question-clone-notice"`）：`本题被其它试卷引用，保存后将在本卷生成副本，原题不变`。
- 编辑保存改调 `updateResearchPaperQuestion(paperId, activeQuestionId!, body)`；catch 中 `err instanceof ApiError && err.status === 404` → toast + `onStale?.()` 并 return（不设 error 态）。
- `saveMaterial`：若 `isShared && activeQuestionId != null` 先调 `forkResearchPaperQuestion(paperId, activeQuestionId)`；`cloned` 时 `setActiveQuestionId(res.questionId)` + `onQuestionForked?.(res.questionId)`，无论 cloned 真假都 `setIsShared(false)`；再调 `updateResearchMaterial(...)`；fork 或材料保存的 404 也触发 `onStale?.()`（材料保存失败仍留在材料编辑态）。
- 详情页：编辑抽屉传 `shared={editingQuestion.shared === true}`、`onQuestionForked={(newId) => { setEditingQuestion(prev => prev ? { ...prev, id: newId, shared: false } : prev); load(); }}`、`onStale={() => { setEditingQuestion(null); load(); }}`。

**Steps:**
- [ ] `ResearchQuestionEditDrawer.test.tsx` mock 增加 `updateResearchPaperQuestion` / `forkResearchPaperQuestion`（`@/services/api` mock）；写用例：
  - `shared=true` 显示提示；未传/false 不显示；新建模式不显示；
  - 编辑保存调 `updateResearchPaperQuestion(paperId, questionId, body)`，`updateResearchQuestion` 不被调用；
  - 保存抛 `ApiError(404)` → 调 `onStale`、不出现 `data-status="error"`；
  - 共享题保存共享资料 → 先 `forkResearchPaperQuestion(paperId, 旧id)` 再 `updateResearchMaterial`；fork 返回新 id 后提示消失、后续保存题目用新 id；fork 抛 404 → 调 `onStale`；
  - 现有编辑/新建/材料用例同步 mock 并全绿。
- [ ] `ResearchPaperDetailPage.test.tsx` 写用例：编辑共享题时抽屉收到 `shared=true`；`onQuestionForked(newId)` 后编辑对象 id 更新并重拉；`onStale` 后抽屉关闭并重拉。
- [ ] 运行两个测试文件确认失败；实现抽屉与详情页改动；重跑通过。
- [ ] 跑 `cd apps/web && npx vitest run src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx` 通过。

### Task 5: 文档同步与全量验证

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/ai-core-changelog.md`

**Steps:**
- [ ] API 文档（注意 §4.31 内部块编号，别与全局 §2.5「文件上传约定」混淆）：
  - 端点清单表加 `PUT /api/research/papers/{id}/questions/{questionId}`（写时复制编辑）与 `POST /api/research/papers/{id}/questions/{questionId}/fork`（纯克隆，共享资料保存前置）；
  - §2 详情响应补 `shared` 字段说明与 `EXISTS` 口径；
  - §4.31 内部块 §2.4 后加 §2.5（PUT：Body 复用 `UpdateQuestionSchema`、锁与判定、克隆列取值 `content_hash=NULL`/`answer_verified=1`/source 取本卷、`insertId>0`、标签/override 复制、切关联、审计 `clonedFromQuestionId`、返回形状、错误码、并发与重导边界）与 §2.6（fork：无 body、非共享幂等返回、共享克隆、审计、返回形状）；
  - 版本历史顶部加 `v4.72 | 2026-12-26`。
- [ ] `docs/api/openapi.yaml`：
  - `/research/papers/{paperId}/questions/{questionId}` 下加 `put`（requestBody `$ref: UpdateQuestionBody`，200 响应新 schema `UpdatePaperQuestionResult`：`questionId/cloned/question/changedFields/deletedImages`）；
  - 新增 path `/research/papers/{paperId}/questions/{questionId}/fork` 的 `post`（operationId `forkResearchPaperQuestion`，201，响应 schema `ForkPaperQuestionResult`：`questionId/cloned`）；
  - `ResearchQuestionDetail` properties 加 `shared: { type: boolean }`。
- [ ] `docs/ai-core-changelog.md` 顶部加 2026-12-26 条目：用户要求；改动（详情 `shared`、PUT 写时复制与 fork、副本 source 取本卷 + `answer_verified=1` 防重导摘除、共享资料先 fork、`cleanupUnreferenced` 补 `material_text`、抽屉提示/404 恢复）；测试与文档同步；未做（未改 `PUT /api/research/materials` 语义、无「改原题」入口、无表变更）。
- [ ] 验证：
  - `cd apps/server && npm test && npm run build`
  - `cd apps/web && npm test && npm run build && npm run lint`
  - `cd tools/data-refinery && pytest tests/test_db_loader.py -q`（必要时跑全量 pytest）
  - 失败按报错修复后重跑，直到全部通过。
- [ ] `git status` 检查无未预期改动，提交实现。
