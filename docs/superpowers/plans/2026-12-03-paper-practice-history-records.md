# 分段练习逐组记录 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 每完成一个分段练习批次，就生成一条可回放的练习记录，同时保持整卷父会话继续负责进度、续做和整卷积分。

**状态：** 已实现并验证。

**Architecture:** 新增 `paper_practice_batch_records` 保存批次身份与稳定统计，批次答案仍从 `special_answer_records` 回查。答题页在批次完成后调用幂等上报端点；练习记录列表合并考试、普通专项、分段批次三类来源，分段父会话从普通专项列表排除。

**Tech Stack:** NestJS、TypeScript、Vitest、MySQL、React 18、Testing Library、OpenAPI YAML。

## Global Constraints

- 同一原卷题号下的全部小问必须留在同一条批次记录中。
- 记录只保存 `question_ids` 和统计，不复制答案/解析正文。
- 同一 `session_id + batch_key` 只能有一条记录，重复上报幂等。
- 批次记录写入失败不得阻断答题；前端提供保存失败提示与重试。
- 整卷进度、续做、错题本、自评、整卷积分规则不变。
- 练习记录列表不再显示分段练习父会话。

---

### Task 1: 批次记录表与仓储

**Files:**
- Create: `tools/db/migrations/2026-12-03_paper_practice_batch_records.sql`
- Modify: `tools/db/schema.sql`
- Create: `apps/server/src/database/repositories/paper-practice-batch-records.repo.ts`
- Modify: `apps/server/src/database/repositories/index.ts`
- Test: `apps/server/src/database/repositories/paper-practice-batch-records.repo.test.ts`

**Interfaces:**
- Produces: `PaperPracticeBatchRecordRow`.
- Produces: `createOrGet(input)`, `listByStudent()`, `countByStudent()`, `findByIdOwned()`.

Key table:

```sql
CREATE TABLE IF NOT EXISTS paper_practice_batch_records (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  session_id BIGINT NOT NULL,
  student_id BIGINT NOT NULL,
  subject_id BIGINT NOT NULL,
  paper_id BIGINT NOT NULL,
  batch_key VARCHAR(255) NOT NULL,
  title VARCHAR(120) NOT NULL,
  question_ids JSON NOT NULL,
  total_count SMALLINT NOT NULL,
  correct_count SMALLINT NOT NULL,
  unscored_count SMALLINT NOT NULL,
  completed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uniq_ppbr_session_batch (session_id, batch_key),
  KEY idx_ppbr_student_time (student_id, completed_at),
  KEY idx_ppbr_student_subject_time (student_id, subject_id, completed_at)
)
```

### Task 2: 幂等批次上报端点

**Files:**
- Modify: `apps/server/src/modules/training/paper-practice.service.ts`
- Modify: `apps/server/src/modules/training/paper-practice.controller.ts`
- Modify: `apps/server/src/modules/training/dto/paper-practice.dto.ts`
- Modify: `apps/server/src/modules/training/training.module.ts`
- Test: `apps/server/src/modules/training/paper-practice.service.test.ts`

**Interfaces:**
- Produces: `POST /api/training/paper-practice/sessions/:id/groups/complete`
- Request: `{ questionIds: number[] }`
- Response: `{ recordId: number; created: boolean }`

Service logic:

1. Session must belong to student and be a paper-practice module.
2. Expand provided ids to complete original-question groups by `questionNo`.
3. Reject incomplete groups (`judged_at` / self-assessment terminal state).
4. `batch_key = sorted(questionIds).join(',')`.
5. Insert `INSERT IGNORE`; return existing row id on duplicate.

### Task 3: 练习记录列表与详情接入批次来源

**Files:**
- Modify: `apps/server/src/modules/practice-history/practice-history.dto.ts`
- Modify: `apps/server/src/modules/practice-history/practice-history.service.ts`
- Modify: `apps/server/src/modules/practice-history/practice-history.controller.ts`
- Modify: `apps/server/src/modules/practice-history/practice-history.module.ts`
- Modify: `apps/server/src/database/repositories/special-practice-sessions.repo.ts`
- Tests: practice-history service/controller tests

Changes:

- `source` union adds `paper_practice`.
- List merges batch records; excludes paper-practice modules from `special` rows/count.
- Detail for `paper_practice` loads batch record, then only its `question_ids` from the parent session.
- Redo/similar resolve the batch record first and only accept a question in that batch.

### Task 4: 答题页上报与失败重试

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Modify: `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx`
- Test: `apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx`

After `QuestionRunner.onFinish`:

```ts
recordPaperPracticeGroup(sessionId, currentBatch.map((q) => Number(q.n)))
```

Show `本组记录暂未保存` with a retry icon/button when the request fails. It must not block
“继续下一组” or result rendering.

### Task 5: 练习记录 UI 类型与标签

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Modify: `apps/web/src/pages/student/PracticeHistoryPage.tsx`
- Modify: `apps/web/src/pages/student/PracticeHistoryDetailPage.tsx`
- Tests: `PracticeHistoryPage.test.tsx`, `PracticeHistoryDetailPage.test.tsx`

Display `分段` for `paper_practice`; details accept this source and preserve redo/similar.

### Task 6: 文档与验证

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/constraints/试卷分段练习.md`
- Modify: `docs/K12智学系统-产品需求文档.md`

Run:

```bash
cd apps/server && npm test -- src/modules/training/paper-practice.service.test.ts src/modules/practice-history
cd apps/server && npm run build
cd apps/web && npm test -- src/pages/student/training/PaperPracticeRunPage.test.tsx src/pages/student/PracticeHistoryPage.test.tsx src/pages/student/PracticeHistoryDetailPage.test.tsx
cd apps/web && npm run build
```
