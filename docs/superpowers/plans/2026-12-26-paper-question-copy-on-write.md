# 教研试卷引入题写时复制编辑 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本卷编辑从其它试卷引用的共享题时，保存自动在本卷生成独立副本并应用修改，原题与其它试卷完全不变；共享资料保存前先把本卷共用该文章的**跨卷共享题**全部克隆再改文档；在途考试/分段练习存在时禁止写时复制。

**Scope（硬约束）:** 只改 `apps/server` + `apps/web`。**不改 `tools/data-refinery` 任何文件（含 `tests/`）**，不跑管线 pytest。用户澄清：一套试卷经 data-refinery 基本只导入一次，故「管线重导」只在 spec 里作假设记录，不为它写保护代码或回归测试。需要管线算法时只**只读调用** Python 生成测试夹具。

**Architecture:** 后端给试卷详情题的 DTO 加 `shared` 标志；新增 `PUT /api/research/papers/:paperId/questions/:questionId`（写时复制编辑）与 `POST .../fork`（纯克隆，供共享资料保存前使用）。单事务里判定共享 → **在途会话门禁（409/4202）** → 克隆 `questions` 行（`answer_verified=1`、`source/source_year/grade_band` 取本卷、`content_hash` 按 `db_loader` 同算法重算/冲突退 NULL）→ 复制标签（含 `weight`）/override/`student_hidden_questions` → 本卷 `paper_questions` 关联切到副本 → 写入变更 + 审计；独占题仍原地更新。「在途会话」= 本卷 `exam_sessions.status='in_progress'` 或 `special_practice_sessions.paper_id=本卷 AND completed_at IS NULL`。`cleanupUnreferenced` 的 questions 引用检查补上 `material_text`。前端抽屉对共享题显示提示，保存切新端点；共享资料保存前先把「本卷共用同一 `material_url` 且 `shared=true` 的题（含当前题）」逐个 fork（任一失败即中止、不调材料接口），再调材料接口；404 走 `onStale` 关抽屉重拉；409 保留抽屉可重试。无表结构变更，无新审计 action，无 data-refinery 改动。

**Tech Stack:** NestJS + mysql2 + zod（后端），React + Vitest + Testing Library（前端）。跨语言 hash 夹具由只读调用 `tools/data-refinery/src/db_loader.py::content_hash` 生成常量，不新增/修改管线文件、不跑 pytest。

**Spec:** `docs/superpowers/specs/2026-12-26-paper-question-copy-on-write-design.md`

## Global Constraints

- 统一权限：`@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles('researcher')`。
- 客户端入参错误必须 400/1001（zod safeParse + `parseBody`）。
- 审计与业务写操作必须同一事务连接，失败整笔回滚；rollback 失败不得覆盖原始错误；连接必释放。
- 克隆 `questions` 行：`source`/`source_year`/`grade_band` 取本卷试卷值（`exam_papers.title/year/grade_band`，事务内 `FOR UPDATE` 锁定时读出）；`answer_verified` 固定写 `1`（SQL 字面量，不取原行、不占位符）；`content_hash` 用 `computeQuestionContentHash` 以最终值重算；唯一索引冲突（预查已有同 hash 或 `ER_DUP_ENTRY`）退 NULL 并 warn、`ER_DUP_ENTRY` 以 NULL 重试一次。**禁止把克隆 `answer_verified` 置 0**。
- **在途会话门禁**：共享克隆分支（PUT 共享分支 / fork 共享分支）事务内检查 `exam_sessions`（`paper_id=? AND status='in_progress'`）与 `special_practice_sessions`（`paper_id=? AND completed_at IS NULL AND module IN (...paper_practice)`），命中回滚 → service 抛 409 `{ code: 4202, message: '本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试' }`；独占原地分支不检查。
- 共享判定与关联/题目锁定都用锁定读（`... FOR UPDATE`）；克隆 `INSERT ... SELECT` 后必须断言 `insertId > 0`，否则 `question_not_found` → 404。
- 克隆同时复制 `student_hidden_questions`（`INSERT IGNORE ... SELECT`）、`question_section_override`、知识点（含 `weight`）、模型标签。
- 切换 `paper_questions` 只改 `question_id`，题号/分组/`in_exam` 不动；`question_count` 不重算（关联数未变）。
- 审计复用 `question.update`，共享时 `target_id=副本id`、`after_json.clonedFromQuestionId=旧id`；fork 审计 `before_json={}`、`note=null`；不新增 action 枚举。
- 图片清理只在 commit 后、失败只记日志；`cleanupUnreferenced` 的 questions 引用检查必须含 `material_text`。
- 共享资料保存前必须先 fork **本卷共用同一 `material_url` 且 `shared=true` 的全部题（含当前题）**，逐个调用单题 fork 端点、任一失败即中止且不调材料接口；本卷独占的兄弟题不 fork（照现有「将一并更新」语义跟着改）。仅前端抽屉路径；`PUT /api/research/materials` 接口语义不变，后端不做批量 fork。
- 不改 `tools/db/schema.sql`，不新增表/列/迁移。
- **不改 `tools/data-refinery` 任何文件（含 `tests/`）**；不跑管线 pytest。收尾 `git status` 必须确认 `tools/` 无改动。
- 前端不用 emoji；测试 `globals: false` 手动 `cleanup()`。
- `docs/API接口与数据流设计文档.md` 与 `docs/api/openapi.yaml` 必须同步更新。

---

### Task 1: 详情 `shared` 标志 + 图片清理补 `material_text` + content_hash TS 对齐

**Files:**
- Modify: `apps/server/src/database/repositories/research-papers.repo.ts`
- Modify: `apps/server/src/modules/research/research-papers.service.ts`
- Modify: `apps/server/src/modules/research/research-images.service.ts`
- Modify: `apps/server/src/common/utils/content-hash.util.ts`
- Test: `apps/server/src/database/repositories/research-papers.repo.test.ts`
- Test: `apps/server/src/modules/research/research-papers.service.test.ts`
- Test: `apps/server/src/modules/research/research-images.service.test.ts`
- Test: `apps/server/src/common/utils/content-hash.util.spec.ts`

**Interfaces:**
- `findPaperDetail` 题目查询新增列：`EXISTS(SELECT 1 FROM paper_questions pq2 WHERE pq2.question_id = q.id AND pq2.paper_id <> pq.paper_id) AS shared`；`ResearchQuestionDetail` 新增 `shared: boolean`；`toQuestionDetail` 输出 `shared: Number(row.shared) === 1`。
- `ResearchImagesService.cleanupUnreferenced` 的 questions 引用检查 SQL 改为 `WHERE content LIKE ? OR options LIKE ? OR answer LIKE ? OR explanation LIKE ? OR approach LIKE ? OR material_text LIKE ?`，参数 6 个 `like`。
- `content-hash.util.ts` 新增导出：
  ```ts
  export function computeQuestionContentHash(
    content: string | null | undefined,
    options: unknown,                       // DB JSON 字符串或数组；null/空 → 无选项
    materialText: string | null | undefined,
    materialUrl: string | null | undefined,
  ): string;
  ```
  对齐 `tools/data-refinery/src/db_loader.py::content_hash`：`normalizeForHash(content)` + 可选 `\x1f` + `options_signature`（数组项 `{label,text}` → `[String(label ?? '').trim(), normalizeForHash(String(text ?? ''))]`，按字典序排序，按 Python `json.dumps(ensure_ascii=False)` 格式 `[["A", "x"], ["B", "y"]]` 序列化；字符串 options 先 JSON.parse，失败退 `normalizeForHash(String(options))`）+ 可选 `\x1fmat:` + `material_fingerprint(`${materialUrl ?? ''}\n${materialText ?? ''}`)`（`normalizeForHash` 后按 `Array.from` 码点：≤50 全取，否则头 20 + 中点前后 5 + 尾 20）→ `sha256` hex。保留现有 `computeContentHash` 不动。

**Steps:**
- [ ] `research-papers.repo.test.ts` 写 SQL 断言：详情查询含 `shared` 的 `EXISTS ... paper_id <> pq.paper_id` 子查询；`research-papers.service.test.ts` 写 DTO 断言：`shared: 1/true` → `true`、`0/false` → `false`。
- [ ] `research-images.service.test.ts` 写失败用例：引用检查 SQL 含 `material_text LIKE ?` 且参数为 6 个 `%url%`；模拟 `questions` 查询只命中 `material_text`（cnt=1）时跳过不删。
- [ ] `content-hash.util.spec.ts` 写夹具测试：用 `cd tools/data-refinery && python3 -c "from db_loader import content_hash; ..."` 生成 3–4 组常量（无选项无材料 / 带 options / 带 material_text+material_url / 长材料中点切片）写死期望 hex；断言 TS 与 Python 一致、不同 options/材料哈希不同。
- [ ] 运行上述测试确认新用例失败（`cd apps/server && npx vitest run src/common/utils/content-hash.util.spec.ts src/modules/research/research-images.service.test.ts src/database/repositories/research-papers.repo.test.ts src/modules/research/research-papers.service.test.ts`）。**不跑管线 pytest、不改 `tools/data-refinery`**（v3 那条「重导不摘副本」回归钉子已按范围删除）。
- [ ] 实现 repo 查询、service DTO/接口、images SQL、`computeQuestionContentHash`；跑相关测试通过。

### Task 2: 后端克隆事务（门禁 / hash / 屏蔽复制）+ `PUT` 写时复制端点 + `POST .../fork` 端点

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
    changed: Record<string, string | null>;
    changedFields: string[];
    markVerified: boolean;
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
    | { ok: false; reason: 'paper_not_found' | 'link_not_found' | 'question_not_found' | 'in_flight_sessions' }
    | { ok: true; questionId: number; cloned: boolean };
  // updateQuestionInPaperWithAudit(input): Promise<PaperQuestionTxOutcome>
  // forkQuestionInPaper(paperId, questionId, actor): Promise<PaperQuestionTxOutcome>
  ```
  - 锁旧行时一并取 `q.content, q.options, q.material_text, q.material_url`（供克隆重算 hash）。
  - 内部共用克隆 helper（同 conn）：先查在途会话 → 计算 `finalHash`（旧行字段 + `fields` 覆盖后调 `computeQuestionContentHash`；`SELECT 1 FROM questions WHERE content_hash = ? LIMIT 1` 命中则 null + `logger.warn`）→ `INSERT ... SELECT`（列清单见 spec §3.2，`source/source_year/grade_band` 参数取本卷，`content_hash` 参数，`answer_verified` 字面量 `1`）；捕获 `ER_DUP_ENTRY` → 以 `content_hash=NULL` 重试一次 + warn；`insertId <= 0` → `question_not_found` → 知识点（未改复制含 `weight`；改了写新值 `role='primary'`）→ 模型标签（未改复制全列；改了写 manual 并置 `model_tagged_at/model_tag_source`）→ `question_section_override` 复制 → `student_hidden_questions` 复制 → `UPDATE paper_questions SET question_id=新id WHERE paper_id=? AND question_id=旧id`。
  - 在途会话检查 SQL：
    `SELECT 1 FROM exam_sessions WHERE paper_id = ? AND status = 'in_progress' LIMIT 1`；
    `SELECT 1 FROM special_practice_sessions WHERE paper_id = ? AND completed_at IS NULL AND module IN ('math_paper_practice','chinese_paper_practice','physics_paper_practice','politics_paper_practice') LIMIT 1`；
    任一命中 → 回滚返回 `in_flight_sessions`。
  - `updateQuestionInPaperWithAudit`：共享分支 = 克隆 helper（含门禁/hash）+ 有 `fields` 时 `UPDATE questions SET <fields> WHERE id=newId` + 审计 `target_id=newId`、`afterJson={...afterJson, clonedFromQuestionId: 旧id}` → commit；独占分支 = 现有原地更新逻辑（不查会话表、不重算 hash）→ commit。
  - `forkQuestionInPaper`：非共享不写任何 SQL 返回 `{ok:true, questionId:旧id, cloned:false}`；共享 = 克隆 helper（门禁/hash 用旧行当前值）+ 审计 `before_json={}`, `after_json={clonedFromQuestionId:旧id}`, `note=null` → commit。
  - 两者均不更新 `exam_papers.question_count`。
- `ResearchPaperQuestionsService`：
  - `update(...)` 同前，404 映射增加 `question_not_found` →「题目不存在」；`in_flight_sessions` → `ConflictException({ code: 4202, message: '本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试' })`。
  - `fork(paperId, questionId, actor): Promise<{ questionId: number; cloned: boolean }>`：校验 id → `forkQuestionInPaper` → 同样 404/409 映射。
- `ResearchPaperQuestionsController` 新增 `@Put(':questionId') update(...)`（200）与 `@Post(':questionId/fork') fork(...)`（201，无 body）。

**Steps:**
- [ ] `research-paper-questions.service.test.ts` 写失败用例：`update` 共享/独占返回形状（共享 `answerVerified:true`）；无变更/知识点/模型/confirmedSource → 400；`paper_not_found`/`link_not_found`/`question_not_found` → 404；`in_flight_sessions` → 409 `{ code: 4202 }` 且 message 含「暂不能在本卷生成副本」；图片清理与失败吞掉；`fork` 透传、非共享 `cloned:false`、404/409 映射；非法 id → 400。
- [ ] `research-questions.repo.test.ts` 写事务用例（mock pool/conn）：
  - 门禁：共享时先查 `exam_sessions` / `special_practice_sessions`；命中 → rollback、返回 `in_flight_sessions`、不执行后续 SQL；独占不查会话表；fork 非共享不查门禁。
  - hash：重算用最终字段（`changed` 覆盖 content/options/material_text，material_url 取旧行）；预查命中 → 插 NULL + warn；INSERT `ER_DUP_ENTRY` → NULL 重试成功；`insertId=0` → `question_not_found` 且不继续。
  - INSERT SELECT 列数=值数（22 列），`content_hash` 为参数、`answer_verified` 为字面量 `1`、`source/source_year/grade_band` 参数 = 本卷值、旧 id 末参。
  - 知识点复制含 `weight`；标签复制/新写两分支；override 复制；`student_hidden_questions` 复制 `INSERT IGNORE ... SELECT`；`UPDATE paper_questions SET question_id` 只改该列；审计 `target_id=newId` + `clonedFromQuestionId`；无 `question_count` 更新。
  - 独占：原地 UPDATE（`answer_verified = 1` 仅 `markVerified` 时且为字面量）、不插副本、不重算 hash；fork：共享克隆 + 审计 `before_json={}`，非共享不写任何 SQL。
  - 异常 rollback 且原错误抛出；连接 release。
- [ ] `research-paper-questions.controller.test.ts` 补 `PUT :questionId`、`POST :questionId/fork` 路由/参数/守卫/zod 400。
- [ ] 运行相关测试确认失败；实现 `prepareQuestionUpdate` 抽取（保持现有 `PATCH` 行为，跑 `research-questions.service.test.ts` 回归）、repo helper/事务、service、controller；相关测试通过。
- [ ] 跑 `cd apps/server && npx vitest run src/modules/research src/database/repositories/research-questions.repo.test.ts src/database/repositories/research-papers.repo.test.ts src/common/utils/content-hash.util.spec.ts` 确认绿。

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

### Task 4: 前端抽屉（提示 / 切端点 / 404 恢复 / 409 可重试 / 共享资料先 fork）+ 详情页集成

**Files:**
- Modify: `apps/web/src/pages/research/ResearchQuestionEditDrawer.tsx`
- Modify: `apps/web/src/pages/research/ResearchPaperDetailPage.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx`
- Test: `apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx`

**Interfaces:**
- `ResearchQuestionEditDrawerProps` 新增 `shared?: boolean`、`onQuestionForked?: (newQuestionId: number) => void`、`onStale?: () => void`、`materialCohortSharedIds?: number[]`（默认 `[]`；本卷共用同一 `materialUrl` 且 `shared=true` 的**其它**题 id，不含当前题）。
- 内部 `activeQuestionId` state（初值 `question?.id ?? null`，fork 后更新）与 `isShared` state（初值 `shared === true`，fork 后置 false）。
- 共享编辑提示（`data-testid="paper-question-clone-notice"`）：`本题被其它试卷引用，保存后将在本卷生成副本，原题不变`。
- 编辑保存改调 `updateResearchPaperQuestion(paperId, activeQuestionId!, body)`；catch 中 `err instanceof ApiError && err.status === 404` → toast + `onStale?.()` 并 return（不设 error 态）；409/4202 走普通 catch（toast + `status='error'`，按钮可再次点击重试）。
- `saveMaterial`：先算 fork 集合 `[...(isShared && activeQuestionId != null ? [activeQuestionId] : []), ...materialCohortSharedIds]`（去重、当前题排第一；**当前题不共享但兄弟题共享时也要跑**），**顺序逐个** `await forkResearchPaperQuestion(paperId, id)`：当前题 `cloned` 时 `setActiveQuestionId(res.questionId)` + `onQuestionForked?.(res.questionId)`，无论 cloned 真假都 `setIsShared(false)`；兄弟题成功即可、不改抽屉状态。**任一抛错立即中止，不继续 fork、不调 `updateResearchMaterial`**。全部成功后才调 `updateResearchMaterial(...)`；fork 或材料保存的 404 也触发 `onStale?.()`（材料保存失败仍留在材料编辑态；409 走 toast + 留编辑态可重试）。部分 fork 成功后失败时已 fork 的副本保留，重试再 fork 返回 `cloned:false` 幂等不二次克隆。
- 详情页：编辑抽屉传 `shared={editingQuestion.shared === true}`、`onQuestionForked={(newId) => { setEditingQuestion(prev => prev ? { ...prev, id: newId, shared: false } : prev); load(); }}`、`onStale={() => { setEditingQuestion(null); load(); }}`、`materialCohortSharedIds={(data?.questions ?? []).filter(x => editingQuestion.materialUrl && x.materialUrl === editingQuestion.materialUrl && x.id !== editingQuestion.id && x.shared === true).map(x => x.id)}`（现有 `sharedWith` 题号数组保持不变）。

**Steps:**
- [ ] `ResearchQuestionEditDrawer.test.tsx` mock 增加 `updateResearchPaperQuestion` / `forkResearchPaperQuestion`；写用例：
  - `shared=true` 显示提示；未传/false/新建模式不显示；
  - 编辑保存调 `updateResearchPaperQuestion(paperId, questionId, body)`，`updateResearchQuestion` 不被调用；
  - 保存抛 `ApiError(404)` → 调 `onStale`、不出现 `data-status="error"`；
  - 保存抛 `ApiError(4202, '本卷存在未交卷的考试…', false, 409)` → toast 显示该文案、不调 `onStale`、保存按钮未禁用可重试；
  - 共享题保存共享资料 → 先 `forkResearchPaperQuestion(paperId, 旧id)` 再 `updateResearchMaterial`；fork 返回新 id 后提示消失、后续保存题目用新 id；fork 抛 404 → 调 `onStale`；
  - **cohort**：`materialCohortSharedIds=[b,c]` → 按「当前题→b→c」顺序各 fork 一次，全部成功后才调 `updateResearchMaterial`（断言调用顺序）；`shared=false` + `materialCohortSharedIds=[b]` → 仍 fork b 再调材料接口；
  - **中途失败即中止**：b 的 fork 抛错 → 不调 c 的 fork、不调 `updateResearchMaterial`、toast、留材料编辑态；404 额外调 `onStale`，409/4202 不调 `onStale`；
  - **幂等**：fork 返回 `cloned:false` 不改 `activeQuestionId`、不二次克隆；
  - 现有编辑/新建/材料用例同步 mock 并全绿。
- [ ] `ResearchPaperDetailPage.test.tsx` 写用例：编辑共享题时抽屉收到 `shared=true`；`onQuestionForked(newId)` 后编辑对象 id 更新并重拉；`onStale` 后抽屉关闭并重拉；`materialCohortSharedIds` 只含同 `materialUrl` 且 `shared=true` 的其它题（独占兄弟题与当前题自身不入列，`materialUrl` 为空时 `[]`）。
- [ ] 运行两个测试文件确认失败；实现抽屉与详情页改动；重跑通过。
- [ ] 跑 `cd apps/web && npx vitest run src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx` 通过。

### Task 5: 文档同步与全量验证

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/ai-core-changelog.md`

**Steps:**
- [ ] API 文档（§4.31 内部块编号，别与全局 §2.5「文件上传约定」混淆）：
  - 端点清单表加 `PUT /api/research/papers/{id}/questions/{questionId}`（写时复制编辑）与 `POST /api/research/papers/{id}/questions/{questionId}/fork`（纯克隆，共享资料保存前置）；
  - §2 详情响应补 `shared` 字段说明与 `EXISTS` 口径；
  - §4.31 内部块 §2.4 后加 §2.5（PUT）与 §2.6（fork）：Body 复用 `UpdateQuestionSchema`、锁与判定、**在途会话门禁 409/4202**、克隆列取值（`source/source_year/grade_band` 取本卷、`answer_verified=1`、`content_hash` 重算与冲突退 NULL、`insertId>0`）、标签（含 `weight`）/override/`student_hidden_questions` 复制、切关联、审计 `clonedFromQuestionId`、返回形状、错误码、并发/学生状态边界（管线重导只写「一套卷基本只导入一次」的假设记录，不写成保证）；fork 无 body、非共享幂等返回、共享克隆、审计、**由前端循环调用做共享资料 cohort 隔离**；
  - 错误码表登记 `4202`（409，在途会话门禁）；版本历史顶部加 `v4.72 | 2026-12-26`。
- [ ] `docs/api/openapi.yaml`：
  - `/research/papers/{paperId}/questions/{questionId}` 下加 `put`（requestBody `$ref: UpdateQuestionBody`，200 响应 `UpdatePaperQuestionResult`：`questionId/cloned/question/changedFields/deletedImages`，响应含 409 说明）；
  - 新增 path `/research/papers/{paperId}/questions/{questionId}/fork` 的 `post`（operationId `forkResearchPaperQuestion`，201，响应 `ForkPaperQuestionResult`：`questionId/cloned`，响应含 409 说明）；
  - `ResearchQuestionDetail` properties 加 `shared: { type: boolean }`。
- [ ] `docs/ai-core-changelog.md` 顶部加 2026-12-26 条目：用户要求；改动（详情 `shared`、PUT 写时复制与 fork、在途会话门禁 409/4202、副本 source 取本卷 + `answer_verified=1`、`content_hash` 按 db_loader 算法重算/冲突退 NULL、学生屏蔽继承、**共享资料保存前把本卷共用该文章的跨卷共享题逐个 fork（任一失败即中止）**、`cleanupUnreferenced` 补 `material_text`、抽屉提示/404 恢复/409 可重试）；测试与文档同步；未做（未做在途会话迁移、未迁移学生历史/题号 SQL、未改 `PUT /api/research/materials` 语义、无「改原题」入口、无表变更、**未改 data-refinery 任何文件**、未修 server 侧 content-only hash 比较点（变式防呆/快查/findOrCreate，属既有问题）、未做抽题池内容级去重、门禁与学生开考的竞态本次接受）。
- [ ] 验证：
  - `cd apps/server && npm test && npm run build`
  - `cd apps/web && npm test && npm run build && npm run lint`
  - 失败按报错修复后重跑，直到全部通过。
- [ ] `git status` 检查无未预期改动，**特别确认 `tools/` 无任何改动**（本次不碰 data-refinery；只读调用 Python 生成夹具不算改动），提交实现。
