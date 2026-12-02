# 数学 / 物理试卷分段练习 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为数学、物理真题卷增加不限时、按原卷题号分组、可跨次恢复的 1/2/3 题分段练习。

**Architecture:** 一次分段练习复用 `special_practice_sessions` 与 `special_answer_records`；按 `paper_questions.question_no` 分组推导进度和下一批。新增独立的 paper-practice service/controller 负责会话、进度与完成，判题仍走 `TrainingService` + `JudgeCoreService`。前端在现有试卷列表增加模式入口，并新增基于 `QuestionRunner` 的分段练习页。

**Tech Stack:** NestJS、TypeScript、Vitest、MySQL、React 18、React Router、Testing Library、Zod/OpenAPI YAML。

## Global Constraints

- 仅开放数学 `subjectId=1`、物理 `subjectId=4`。
- 同一原卷题号下的全部小问算一道题，不得拆到不同批次。
- 不限时，不使用 `exam_sessions`；现有整卷模拟完全不动。
- 每题提交后立即判题，沿用现有客观题、自评、无参考答案、错题本与解析规则。
- 小组不发分；同一学生同一张卷首次整卷完成发一次 paper 积分，重练不重复发。
- 新错题来源为 `paper_practice`，归训练轨。
- API 文档与 `openapi.yaml` 必须同批同步。
- 数据库迁移必须幂等；新增列和索引同步进 `schema.sql`。
- UI 不用 emoji，图标只用线性 SVG，遵守项目主题与无装饰信息规则。

---

### Task 1: 数据库字段与仓储类型

**Files:**
- Create: `tools/db/migrations/2026-12-02_paper_segmented_practice.sql`
- Modify: `tools/db/schema.sql:1705-1725`
- Modify: `apps/server/src/database/repositories/special-practice-sessions.repo.ts:1-80`
- Test: `apps/server/src/database/repositories/special-practice-sessions.repo.test.ts`

**Interfaces:**
- Produces: `SpecialSessionModule` includes `'math_paper_practice' | 'physics_paper_practice'`.
- Produces: session rows expose `paper_id: number | null`, `paper_batch_size: number | null`.
- Produces: `CreatePaperPracticeSessionInput` and `PaperPracticeSessionRow`.

- [ ] **Step 1: Write the failing repository/type test**

```ts
it('creates a paper-practice session with paper id and batch size', async () => {
  const repo = new SpecialPracticeSessionsRepository(pool);
  await repo.createPaperPracticeSession({
    sessionUid: 'paper-practice:7:12:1',
    studentId: 7,
    subjectId: 1,
    module: 'math_paper_practice',
    title: '分段练习：2025 海淀一模',
    questionCount: 43,
    paperId: 12,
    batchSize: 2,
  });
  const [sql, params] = pool.execute.mock.calls.at(-1)!;
  expect(String(sql)).toContain('paper_id');
  expect(String(sql)).toContain('paper_batch_size');
  expect(params).toEqual([
    'paper-practice:7:12:1', 7, 1, 'math_paper_practice',
    '分段练习：2025 海淀一模', 43, 12, 2,
  ]);
});
```

- [ ] **Step 2: Run it and verify RED**

Run: `cd apps/server && npm test -- src/database/repositories/special-practice-sessions.repo.test.ts`
Expected: FAIL because `createPaperPracticeSession` does not exist.

- [ ] **Step 3: Add the idempotent migration**

```sql
SET @has_paper_id := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'paper_id'
);
SET @sql := IF(@has_paper_id = 0,
  'ALTER TABLE special_practice_sessions ADD COLUMN paper_id BIGINT DEFAULT NULL AFTER question_count',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_batch_size := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'paper_batch_size'
);
SET @sql := IF(@has_batch_size = 0,
  'ALTER TABLE special_practice_sessions ADD COLUMN paper_batch_size TINYINT DEFAULT NULL AFTER paper_id',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'special_practice_sessions'
    AND INDEX_NAME = 'idx_sps_student_paper'
);
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE special_practice_sessions ADD KEY idx_sps_student_paper (student_id, paper_id, started_at)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
```

- [ ] **Step 4: Add repository method and types**

```ts
export interface CreatePaperPracticeSessionInput {
  sessionUid: string;
  studentId: number;
  subjectId: number;
  module: 'math_paper_practice' | 'physics_paper_practice';
  title: string;
  questionCount: number;
  paperId: number;
  batchSize: 1 | 2 | 3;
}
```

Implement `createPaperPracticeSession` with `INSERT IGNORE`; when the UID already
exists, load and validate the owned row exactly like `upsertSession`.

- [ ] **Step 5: Run test and build**

Run: `cd apps/server && npm test -- src/database/repositories/special-practice-sessions.repo.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add tools/db/migrations/2026-12-02_paper_segmented_practice.sql \
  tools/db/schema.sql \
  apps/server/src/database/repositories/special-practice-sessions.repo.ts \
  apps/server/src/database/repositories/special-practice-sessions.repo.test.ts
git commit -m "feat(db): 增加试卷分段练习会话字段"
```

### Task 2: 题组切分与进度纯函数

**Files:**
- Create: `apps/server/src/modules/training/paper-practice.logic.ts`
- Test: `apps/server/src/modules/training/paper-practice.logic.test.ts`

**Interfaces:**
- Produces: `groupPaperQuestions(rows: PaperPracticeQuestionRow[]): PaperQuestionGroup[]`.
- Produces: `selectNextPaperPracticeGroup(groups, answered, batchSize): PaperQuestionGroup[]`.
- Produces: `calculatePaperPracticeProgress(groups, answered): { completedQuestionCount; totalQuestionCount }`.
- `PaperPracticeQuestionRow` includes `questionId`, `questionNo`, `subNo`, `text`, `type`, `options`, `materialText`, `materialUrl`, `materialPosition`, `subjectId`, `hasAnswer`.
- `answered` is `Map<number, { judgedAt: Date | null; method: string | null; selfAssessState: string | null }>` keyed by `questionId`.

- [ ] **Step 1: Write failing grouping tests**

```ts
it('groups sub-questions under one original question number', () => {
  const groups = groupPaperQuestions([
    row({ questionId: 1, questionNo: 26, subNo: 1 }),
    row({ questionId: 2, questionNo: 26, subNo: 2 }),
    row({ questionId: 3, questionNo: 27, subNo: 0 }),
  ]);
  expect(groups.map((g) => g.questionNo)).toEqual([26, 27]);
  expect(groups[0].questions.map((q) => q.questionId)).toEqual([1, 2]);
});

it('does not count a pending self-assessment as complete', () => {
  const groups = groupPaperQuestions([row({ questionId: 1, questionNo: 1, subNo: 0 })]);
  const progress = calculatePaperPracticeProgress(groups, new Map([
    [1, { judgedAt: new Date(), method: 'self_assess', selfAssessState: 'default_incorrect' }],
  ]));
  expect(progress.completedQuestionCount).toBe(0);
});

it('selects the first N incomplete original-question groups', () => {
  const groups = groupPaperQuestions([
    row({ questionId: 1, questionNo: 1, subNo: 0 }),
    row({ questionId: 2, questionNo: 2, subNo: 0 }),
    row({ questionId: 3, questionNo: 3, subNo: 0 }),
  ]);
  const answered = new Map([
    [1, { judgedAt: new Date(), method: 'exact', selfAssessState: null }],
  ]);
  expect(selectNextPaperPracticeGroup(groups, answered, 2).map((g) => g.questionNo))
    .toEqual([2, 3]);
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.logic.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the pure functions**

Completion rule:

```ts
function isRowComplete(a) {
  if (!a?.judgedAt) return false;
  if (a.method === 'self_assess') {
    return a.selfAssessState === 'confirmed_correct'
      || a.selfAssessState === 'confirmed_incorrect';
  }
  return true;
}
```

A group is complete only when every question row is complete.
`selectNextPaperPracticeGroup` filters incomplete groups, preserves order, and takes
at most `batchSize` groups.

- [ ] **Step 4: Run test and verify GREEN**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.logic.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/modules/training/paper-practice.logic.ts \
  apps/server/src/modules/training/paper-practice.logic.test.ts
git commit -m "feat(training): 增加试卷题组切分逻辑"
```

### Task 3: 分段练习仓储查询

**Files:**
- Create: `apps/server/src/database/repositories/paper-practice.repo.ts`
- Modify: `apps/server/src/database/repositories/index.ts`
- Test: `apps/server/src/database/repositories/paper-practice.repo.test.ts`

**Interfaces:**
- Consumes: `PaperPracticeQuestionRow` shape from `paper-practice.logic.ts`.
- Produces: `PaperPracticeRepository.findPaperPaperQuestions(paperId)`, `findLatestSession(studentId, paperId)`, `findSessionOwned(sessionId, studentId)`, `findAnswers(sessionId)`, `listStatusRows(studentId, subjectIds)`, `markCompleted(sessionId, studentId)`.
- Produces: `updateBatchSize(sessionId, studentId, batchSize)`, `countSessions(studentId, paperId)`, `findQuestionBelongsToPaper(paperId, questionId)`.

- [ ] **Step 1: Write failing SQL-shape tests**

```ts
it('loads active in-exam questions using original paper numbers', async () => {
  pool.execute.mockResolvedValueOnce([[]]);
  await repo.findPaperQuestions(12);
  const sql = String(pool.execute.mock.calls[0][0]);
  expect(sql).toContain('pq.in_exam = 1');
  expect(sql).toContain('q.is_active = 1');
  expect(sql).toContain('ORDER BY pq.question_no, q.sub_no');
});

it('validates that a question belongs to a paper', async () => {
  pool.execute.mockResolvedValueOnce([[{ ok: 1 }]]);
  await expect(repo.questionBelongsToPaper(12, 99)).resolves.toBe(true);
  expect(String(pool.execute.mock.calls[0][0])).toContain('paper_id = ?');
  expect(String(pool.execute.mock.calls[0][0])).toContain('question_id = ?');
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/server && npm test -- src/database/repositories/paper-practice.repo.test.ts`
Expected: FAIL because the repo does not exist.

- [ ] **Step 3: Implement repository methods**

Use `INJECT DATABASE_POOL`, parameterized SQL, and the same question serialization
columns as `ExamPapersRepository.findQuestionsByPaperId`.

`listStatusRows` may return joined session/paper rows; service computes per-paper status.

- [ ] **Step 4: Export repo and types**

Add `PaperPracticeRepository` and its row types to `repositories/index.ts`.

- [ ] **Step 5: Run tests**

Run: `cd apps/server && npm test -- src/database/repositories/paper-practice.repo.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/database/repositories/paper-practice.repo.ts \
  apps/server/src/database/repositories/paper-practice.repo.test.ts \
  apps/server/src/database/repositories/index.ts
git commit -m "feat(training): 增加分段练习仓储"
```

### Task 4: PaperPracticeService 与会话 DTO

**Files:**
- Create: `apps/server/src/modules/training/dto/paper-practice.dto.ts`
- Create: `apps/server/src/modules/training/paper-practice.service.ts`
- Test: `apps/server/src/modules/training/paper-practice.service.test.ts`
- Modify: `apps/server/src/modules/training/training.module.ts`

**Interfaces:**
- Consumes: Task 1-3 repos and pure functions.
- Produces: `start(studentId, { paperId, batchSize })`, `getSession(studentId, sessionId)`, `updateBatchSize(studentId, sessionId, batchSize)`, `statuses(studentId, subjectId)`, `complete(studentId, sessionId)`.

- [ ] **Step 1: Write failing service tests**

```ts
it('creates a new session and returns the first batch', async () => {
  const service = makeService();
  const started = await service.start(7, { paperId: 12, batchSize: 2 });
  const state = await service.getSession(7, started.sessionId);
  expect(state.questions.map((q) => q.questionNo)).toEqual([1, 2]);
  expect(state.completedQuestionCount).toBe(0);
});

it('resumes the newest unfinished session instead of creating another', async () => {
  const service = makeService();
  await service.start(7, { paperId: 12, batchSize: 1 });
  await service.start(7, { paperId: 12, batchSize: 1 });
  expect(service.deps.sessions.createPaperPracticeSession).toHaveBeenCalledTimes(1);
});

it('rejects a paper from another subject', async () => {
  await expect(makeService().start(7, { paperId: 55, batchSize: 2 }))
    .rejects.toMatchObject({ status: 400 });
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.service.test.ts`
Expected: FAIL because the service does not exist.

- [ ] **Step 3: Implement DTO and service**

DTO shapes:

```ts
export type PaperPracticeBatchSize = 1 | 2 | 3;
export interface PaperPracticeQuestionDto {
  questionId: number;
  questionNo: number;
  subNo: number;
  text: string;
  type: string;
  options: unknown[] | null;
  materialText: string | null;
  materialUrl: string | null;
  materialPosition: string | null;
}
```

Service must:

- allow only subject 1/4;
- use `batchSize` validation as integer 1/2/3;
- generate UID `paper-practice:${studentId}:${paperId}:${attemptNo}`;
- compute `attemptNo` from existing session count, with unique UID convergence;
- calculate progress with pure helpers;
- return `needsCompletion=true` when no incomplete groups remain;
- reject nonexistent/inactive papers and incompatible subject.

- [ ] **Step 4: Register dependencies**

Add `PaperPracticeRepository` and `PaperPracticeService` to `TrainingModule.providers`.

- [ ] **Step 5: Run test and server build**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.service.test.ts`
Expected: PASS.

Run: `cd apps/server && npm run build`
Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/modules/training/dto/paper-practice.dto.ts \
  apps/server/src/modules/training/paper-practice.service.ts \
  apps/server/src/modules/training/paper-practice.service.test.ts \
  apps/server/src/modules/training/training.module.ts
git commit -m "feat(training): 实现分段练习会话服务"
```

### Task 5: 分段练习 HTTP 端点

**Files:**
- Create: `apps/server/src/modules/training/paper-practice.controller.ts`
- Test: `apps/server/src/modules/training/paper-practice.controller.test.ts`
- Modify: `apps/server/src/modules/training/training.module.ts`
- Modify: `apps/server/src/modules/training/paper-practice.service.ts`

**Interfaces:**
- Consumes: `PaperPracticeService` from Task 4.
- Produces: 5 endpoints listed in spec §8.

- [ ] **Step 1: Write failing controller validation tests**

```ts
it('rejects unsupported subjects before calling the service', async () => {
  const ctl = makeController();
  await expect(ctl.statuses(2, user)).rejects.toMatchObject({ status: 400 });
  expect(service.statuses).not.toHaveBeenCalled();
});

it('rejects batch sizes outside 1, 2, 3', async () => {
  const ctl = makeController();
  await expect(ctl.start({ paperId: 12, batchSize: 4 }, user))
    .rejects.toMatchObject({ status: 400 });
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.controller.test.ts`
Expected: FAIL because controller does not exist.

- [ ] **Step 3: Implement routes**

```text
GET   /api/training/paper-practice/status
POST  /api/training/paper-practice/start
GET   /api/training/paper-practice/sessions/:id
PATCH /api/training/paper-practice/sessions/:id
POST  /api/training/paper-practice/sessions/:id/complete
```

Use `JwtAuthGuard`, `RolesGuard`, `@Roles('student')`, `@CurrentUser().sub`.
`complete` uses `@HttpCode(200)`.

- [ ] **Step 4: Register controller and run tests**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.controller.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/modules/training/paper-practice.controller.ts \
  apps/server/src/modules/training/paper-practice.controller.test.ts \
  apps/server/src/modules/training/paper-practice.service.ts \
  apps/server/src/modules/training/training.module.ts
git commit -m "feat(training): 增加分段练习接口"
```

### Task 6: 判题与自评接入 `paper_practice`

**Files:**
- Modify: `apps/server/src/modules/training/dto/judge-training.dto.ts`
- Modify: `apps/server/src/modules/training/dto/self-assess.dto.ts`
- Modify: `apps/server/src/modules/training/training.controller.ts`
- Modify: `apps/server/src/modules/training/training.service.ts`
- Modify: `apps/server/src/modules/training/self-assessment-settlement.service.ts`
- Modify: `apps/server/src/modules/practice/judge-core.service.ts`
- Modify: `apps/server/src/database/repositories/special-practice-sessions.repo.ts`
- Test: `apps/server/src/modules/training/paper-practice.judge.test.ts`

**Interfaces:**
- Consumes: `PaperPracticeRepository.questionBelongsToPaper`.
- Produces: source union includes `paper_practice`.
- Produces: server-derived `sessionModule`, `title`, `questionCount`, and `sourceRefId`.

- [ ] **Step 1: Write failing security test**

```ts
it('rejects a question outside the paper-practice session paper', async () => {
  const ctl = makeJudgeController();
  await expect(ctl.judge({
    questionId: 999,
    subjectId: 1,
    studentAnswer: 'A',
    source: 'paper_practice',
    sessionUid: 'paper-practice:7:12:1',
  }, user)).rejects.toMatchObject({ status: 400 });
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.judge.test.ts`
Expected: FAIL because `paper_practice` is rejected by the current whitelist.

- [ ] **Step 3: Extend source types and whitelist**

Update all source unions and controller checks to:

```ts
'targeted' | 'error_practice' | 'paper_practice'
```

In `JudgeCoreService.SOURCE_MODULE`, map `paper_practice` to `training_targeted`.

- [ ] **Step 4: Validate ownership and paper membership**

Before judging `paper_practice`, load the session by UID and verify:

- owned by current student;
- module is a paper-practice module;
- subject IDs match;
- paper exists;
- question belongs to paper.

Use the session's `paper_id`, title, and question count rather than client values.

- [ ] **Step 5: Preserve paper-practice module in answer history**

Add an optional `sessionModule` input to `TrainingService.judgeTraining` and
`SelfAssessmentSettlementService.submitDefaultIncorrect`; use
`math_paper_practice` / `physics_paper_practice` for this source.
Set `sourceRefId=sessionId` on the error-book write.

- [ ] **Step 6: Run focused tests**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.judge.test.ts src/modules/training/training.service.test.ts src/modules/practice/judge-core.service.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/server/src/modules/training/dto/judge-training.dto.ts \
  apps/server/src/modules/training/dto/self-assess.dto.ts \
  apps/server/src/modules/training/training.controller.ts \
  apps/server/src/modules/training/training.service.ts \
  apps/server/src/modules/training/self-assessment-settlement.service.ts \
  apps/server/src/modules/practice/judge-core.service.ts \
  apps/server/src/database/repositories/special-practice-sessions.repo.ts \
  apps/server/src/modules/training/paper-practice.judge.test.ts
git commit -m "feat(training): 接入分段练习判题与自评"
```

### Task 7: 完成结算、积分与错题来源

**Files:**
- Modify: `apps/server/src/modules/training/paper-practice.service.ts`
- Modify: `apps/server/src/database/repositories/parent-insights.repo.ts`
- Test: `apps/server/src/modules/training/paper-practice.completion.test.ts`
- Test: `apps/server/src/database/repositories/parent-insights.repo.test.ts`

**Interfaces:**
- Consumes: `PointsService.award`, existing `paperTaskCode(subjectId)`.
- Produces: idempotent completion response with summary and optional points.

- [ ] **Step 1: Write failing completion tests**

```ts
it('refuses completion while a self-assessment is unconfirmed', async () => {
  await expect(service.complete(7, 88)).rejects.toMatchObject({ status: 409 });
  expect(points.award).not.toHaveBeenCalled();
});

it('awards the paper task once when all groups are complete', async () => {
  const res = await allAnsweredService().complete(7, 88);
  expect(res.completed).toBe(true);
  expect(points.award).toHaveBeenCalledWith(expect.objectContaining({
    taskCode: 'math_paper',
    dedupeKey: 'paper-practice:7:12',
  }));
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.completion.test.ts`
Expected: FAIL because completion is not implemented.

- [ ] **Step 3: Implement completion**

Completion must:

- require every current paper group to be complete;
- return 409 when incomplete;
- call `pointsService.award` with `paper-practice:${studentId}:${paperId}`;
- convert duplicate award to `pointsAwarded: 0`;
- mark `completed_at`;
- allow a later complete call to retry a previously failed award;
- return summary counts from `special_answer_records`.

- [ ] **Step 4: Add parent track mapping**

Add `paper_practice` to `TRACK_SOURCES.training` and update its partition test.

- [ ] **Step 5: Run focused tests**

Run: `cd apps/server && npm test -- src/modules/training/paper-practice.completion.test.ts src/database/repositories/parent-insights.repo.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/modules/training/paper-practice.service.ts \
  apps/server/src/modules/training/paper-practice.completion.test.ts \
  apps/server/src/database/repositories/parent-insights.repo.ts \
  apps/server/src/database/repositories/parent-insights.repo.test.ts
git commit -m "feat(training): 完成分段练习结算"
```

### Task 8: 前端 API 与试卷入口

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Modify: `apps/web/src/subjectConfig.ts`
- Modify: `apps/web/src/pages/student/training/ExamListPage.tsx`
- Test: `apps/web/src/pages/student/training/ExamListPage.test.tsx`

**Interfaces:**
- Produces: `getPaperPracticeStatuses(subjectId)`.
- Produces: `startPaperPractice(paperId, batchSize)`.
- Produces: `getPaperPracticeSession(sessionId)`.
- Produces: `updatePaperPracticeBatchSize(sessionId, batchSize)`.
- Produces: `completePaperPractice(sessionId)`.
- Produces: config flag `supportsPaperPractice`.

- [ ] **Step 1: Write failing list tests**

```tsx
it('shows segmented-practice mode for math and opens batch selection', async () => {
  renderExamList(1);
  await user.click(await screen.findByText('2025 海淀一模'));
  expect(screen.getByRole('button', { name: '分段练习' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: '分段练习' }));
  expect(screen.getByRole('button', { name: '2 题' })).toBeVisible();
});

it('does not show segmented-practice mode for Chinese', async () => {
  renderExamList(2);
  await user.click(await screen.findByText('2025 海淀一模'));
  expect(screen.queryByRole('button', { name: '分段练习' })).toBeNull();
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/web && npm test -- src/pages/student/training/ExamListPage.test.tsx`
Expected: FAIL because segmented-practice UI does not exist.

- [ ] **Step 3: Add frontend API types and functions**

Use the exact response shapes from spec §8. Use `fetchApi`.

- [ ] **Step 4: Add subject config flag**

Add `supportsPaperPractice?: boolean` to `TrainingSubjectConfig`; set it only for
math and physics.

- [ ] **Step 5: Implement list modal**

Flow:

```text
paper card click
  -> mode choice
  -> segmented: batch size 1/2/3 -> start -> navigate run page
  -> full exam: existing duration modal
```

Fetch bulk statuses alongside papers and render only user-relevant progress text.

- [ ] **Step 6: Run tests and lint**

Run: `cd apps/web && npm test -- src/pages/student/training/ExamListPage.test.tsx`
Expected: PASS.

Run: `cd apps/web && npm run lint`
Expected: exit 0.

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/services/api.ts \
  apps/web/src/subjectConfig.ts \
  apps/web/src/pages/student/training/ExamListPage.tsx \
  apps/web/src/pages/student/training/ExamListPage.test.tsx
git commit -m "feat(web): 增加分段练习入口"
```

### Task 9: 分段练习答题页

**Files:**
- Create: `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx`
- Create: `apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx`
- Modify: `apps/web/src/routes/routeTable.tsx`

**Interfaces:**
- Consumes: Task 8 API functions and `PaperPracticeSession`.
- Produces: route `/student/training/paper-practice/run/:sessionId`.

- [ ] **Step 1: Write failing page tests**

```tsx
it('renders original question numbers and advances to the next batch', async () => {
  renderRunPage();
  expect(await screen.findByText('第 26 题')).toBeVisible();
  await answerAllQuestions();
  expect(screen.getByRole('button', { name: '继续下一组' })).toBeVisible();
});

it('restores from the returned next unanswered questions after refresh', async () => {
  getPaperPracticeSession.mockResolvedValueOnce(sessionWith({
    completedQuestionCount: 2,
    questions: [question({ questionNo: 3 })],
  }));
  renderRunPage();
  expect(await screen.findByText('第 3 题')).toBeVisible();
});
```

- [ ] **Step 2: Run and verify RED**

Run: `cd apps/web && npm test -- src/pages/student/training/PaperPracticeRunPage.test.tsx`
Expected: FAIL because the page does not exist.

- [ ] **Step 3: Implement page**

Use `QuestionRunner` with:

```ts
title={(idx) => `第 ${questions[idx]?.questionNo ?? questions[idx]?.n} 题`}
```

Immediate per-question results use existing judge/self-assess behavior. After the
batch's questions are answered, show batch summary with:

- `继续下一组`: refetch session and replace question list;
- `今天到这里`: navigate back to exam list.

When `needsCompletion=true`, call `completePaperPractice`, show completion summary
and points feedback without duplicate celebration.

Allow batch-size adjustment through the PATCH API and then refetch the next batch.

- [ ] **Step 4: Add route**

Wrap with `RequireRole role="student"`.

- [ ] **Step 5: Run tests**

Run: `cd apps/web && npm test -- src/pages/student/training/PaperPracticeRunPage.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/pages/student/training/PaperPracticeRunPage.tsx \
  apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx \
  apps/web/src/routes/routeTable.tsx
git commit -m "feat(web): 实现分段练习答题页"
```

### Task 10: 文档同步与约束登记

**Files:**
- Modify: `docs/K12智学系统-产品需求文档.md`
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Create: `docs/constraints/试卷分段练习.md`
- Modify: `AGENTS.md`

**Interfaces:**
- No runtime interfaces; docs must match Task 1-9 exactly.

- [ ] **Step 1: Update PRD**

Add segmented practice under §6.3 with:

- math/physics only;
- 1/2/3 original-question groups;
- unlimited and resumable;
- immediate feedback;
- wrong source `paper_practice`;
- one paper award per student/paper;
- exam remains unchanged.

- [ ] **Step 2: Update API docs and OpenAPI**

Record the 5 endpoints, DTOs, `source` extension, idempotency and errors in both files.

- [ ] **Step 3: Add constraint file**

Create `docs/constraints/试卷分段练习.md` with:

```md
- 分段练习不复用限时考试；
- 同原卷题号的全部小问不得拆批；
- 小组不发分，同一学生同一张卷只发一次 paper 分；
- 只开放数学 subjectId=1 和物理 subjectId=4。
```

Add it to root `AGENTS.md` authoritative-doc index.

- [ ] **Step 4: Verify endpoint lists match**

Run:

```bash
rg -n "paper-practice" docs/API接口与数据流设计文档.md docs/api/openapi.yaml
```

Expected: the same 5 paths appear in both.

- [ ] **Step 5: Commit**

```bash
git add docs/K12智学系统-产品需求文档.md \
  docs/API接口与数据流设计文档.md \
  docs/api/openapi.yaml \
  docs/constraints/试卷分段练习.md \
  AGENTS.md
git commit -m "docs: 同步试卷分段练习设计"
```

### Task 11: 全量验证与人工验收清单

**Files:**
- No new files.

- [ ] **Step 1: Run server tests**

Run: `cd apps/server && npm test`
Expected: 0 failures.

- [ ] **Step 2: Run server build**

Run: `cd apps/server && npm run build`
Expected: exit 0.

- [ ] **Step 3: Run frontend tests**

Run: `cd apps/web && npm test`
Expected: 0 failures.

- [ ] **Step 4: Run frontend lint and build**

Run: `cd apps/web && npm run lint`
Expected: exit 0.

Run: `cd apps/web && npm run build`
Expected: exit 0.

- [ ] **Step 5: Verify DB DDL**

Run:

```bash
rg -n "paper_id|paper_batch_size|idx_sps_student_paper" \
  tools/db/schema.sql tools/db/migrations/2026-12-02_paper_segmented_practice.sql
```

Expected: every new schema element appears in both files.

- [ ] **Step 6: Manual acceptance**

1. 数学 40+ 题卷每次 1 题，退出后从下一题恢复。
2. 切到每次 3 题，下一组按原卷顺序。
3. 物理同题号多小问整组出现，只增加 1 题进度。
4. 物理自评未确认时不算完成。
5. 无参考答案题可提交且不阻塞整卷。
6. 整卷完成只发一次积分，重练不重复发。
7. 原整卷模拟倒计时、交卷、结果页无回归。

- [ ] **Step 7: Final commit if verification produced fixes**

```bash
git add \
  apps/server/src \
  apps/web/src \
  tools/db/schema.sql \
  tools/db/migrations/2026-12-02_paper_segmented_practice.sql \
  docs/K12智学系统-产品需求文档.md \
  docs/API接口与数据流设计文档.md \
  docs/api/openapi.yaml \
  docs/constraints/试卷分段练习.md \
  AGENTS.md
git commit -m "fix: 完成试卷分段练习验收修正"
```
