# Exam Authoritative Deadline and Safe Submit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Prevent timed exams from accepting work after the server deadline, make the countdown recover after browser suspension, and never silently discard a failed answer save.

**Architecture:** The server remains authoritative and returns its absolute `deadlineAt` on every session read. The exam page derives remaining time from that deadline on every tick and on visibility/focus/pageshow events. Exam answer submission becomes blocking for `QuestionRunner`: a failed save stays on the current question with the input and draft intact; error codes `4101`/`4102` navigate directly to the result page because the server has already ended the session.

**Tech Stack:** React 18, React Router 6, Zustand, Vitest, Testing Library, NestJS, MySQL.

## Global Constraints

- Do not change database tables or migrations.
- Do not change segmented-practice sessions or `special_practice_sessions`.
- Keep non-exam `QuestionRunner` callers fire-and-forget unless they explicitly opt into blocking submission.
- Keep the server as the source of truth for the deadline.
- Synchronize `docs/API接口与数据流设计文档.md` and `docs/api/openapi.yaml`.
- Use `rg`, `apply_patch`, and the existing repository test commands.

---

### Task 1: Return `deadlineAt` from every exam session read

**Files:**
- Modify: `apps/server/src/modules/exams/dto/session-create.dto.ts`
- Modify: `apps/server/src/modules/exams/exams.service.ts`
- Test: `apps/server/src/modules/exams/exams.service.test.ts`

**Interfaces:**
- Produces: `SessionStateDto.deadlineAt: Date`
- Consumes: `ExamSessionRow.deadline_at`

- [x] **Step 1: Write the failing server contract test**

Add to `ExamsService.getSession`:

```ts
expect(r.deadlineAt).toEqual(new Date('2026-12-05T10:00:00.000Z'));
```

Fixture the session row with that same `deadline_at` and a future `remainingSeconds`.

- [x] **Step 2: Run the focused test and verify RED**

Run:

```bash
npm test -- --run src/modules/exams/exams.service.test.ts -t "进行中：返回 answered map"
```

Expected: FAIL because `deadlineAt` is `undefined`.

- [x] **Step 3: Implement the field**

Add `deadlineAt: Date` to `SessionStateDto` and return `deadlineAt: session.deadline_at` from every `getSession` branch.

- [x] **Step 4: Run the focused test and verify GREEN**

Run the command from Step 2. Expected: PASS.

### Task 2: Add fail-closed exam submission to `QuestionRunner`

**Files:**
- Modify: `apps/web/src/components/business/answer/QuestionRunner.tsx`
- Test: `apps/web/src/components/business/answer/QuestionRunner.test.tsx`

**Interfaces:**
- Produces: optional `blockingSubmit?: boolean`
- Default remains `false`, preserving all existing non-exam behavior.

- [x] **Step 1: Write the failing behavior test**

Render two questions with `blockingSubmit`, reject the first `onSubmit`, and assert:

```ts
expect(await screen.findByRole('alert')).toHaveTextContent('答案保存失败');
expect(screen.getByText('第一题题干')).toBeInTheDocument();
expect(screen.queryByText('第二题题干')).toBeNull();
```

Then resolve a retry and assert the second question appears.

- [x] **Step 2: Run the focused test and verify RED**

Run:

```bash
npm test -- --run src/components/business/answer/QuestionRunner.test.tsx -t "考试提交失败"
```

Expected: FAIL because the current fire-and-forget branch advances immediately.

- [x] **Step 3: Implement minimal blocking branch**

When `blockingSubmit` is true and the question does not use inline self-assessment:

- enter `judging`
- await `onSubmit`
- on success clear draft/input, record the result, and advance
- on failure return to `answering`, preserve input/draft, and show `submitError`
- clear `submitError` when changing question or retrying

Add `role="alert"` inline UI for the error.

- [x] **Step 4: Run the focused test and verify GREEN**

Run the command from Step 2. Expected: PASS.

### Task 3: Make `ExamRunPage` use the absolute deadline and fail closed

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Modify: `apps/web/src/pages/student/training/ExamRunPage.tsx`
- Test: `apps/web/src/pages/student/training/ExamRunPage.test.tsx`

**Interfaces:**
- `ExamSessionInfo.deadlineAt` is present on create and resume responses.
- `QuestionRunner` gets `blockingSubmit`.
- `ApiError.code` `4101`/`4102` navigates to the result route.

- [x] **Step 1: Write the failing timer recovery test**

Use fake system time with a ten-minute deadline. Render the page, advance wall time by nine minutes without advancing the interval, dispatch `visibilitychange`, and assert the visible countdown changed from `10:00` to `01:00`. Under the old decrement-only implementation it remains `10:00`.

- [x] **Step 2: Run the focused test and verify RED**

Run:

```bash
npm test -- --run src/pages/student/training/ExamRunPage.test.tsx -t "回到前台"
```

Expected: FAIL with the countdown still showing `10:00`.

- [x] **Step 3: Implement authoritative timer calculation**

On boot, derive:

```ts
const deadlineMs = Date.parse(info.deadlineAt);
const serverNowEstimateMs = deadlineMs - info.remainingSeconds * 1000;
const clockOffsetMs = serverNowEstimateMs - Date.now();
```

Every interval tick, visibility change, focus, and pageshow computes:

```ts
Math.max(0, Math.ceil((deadlineMs - (Date.now() + clockOffsetMs)) / 1000))
```

Do not decrement the prior state.

- [x] **Step 4: Write failing save/finish tests**

Add two integration cases:

- A two-question exam with rejected answer save; assert the page remains on question 1, shows an error, and still says `已答 0/2`.
- A `4102` answer error; assert navigation to `/student/training/exam/result/77`.

- [x] **Step 5: Run the new tests and verify RED**

Run:

```bash
npm test -- --run src/pages/student/training/ExamRunPage.test.tsx -t "保存失败|自动收卷"
```

Expected: FAIL because the page advances or stays on the exam route.

- [x] **Step 6: Implement blocking exam wiring**

Pass `blockingSubmit` to `QuestionRunner`. In `handleSubmit`, navigate to the result page on `ApiError` code `4101` or `4102` after disabling `RunExitGuard`. Keep other failures on the current question for retry.

While remaining time is zero, render a fixed-status envelope (`考试时间已到，正在交卷`) instead of the editable question UI; the existing submit-error retry layer remains available.

- [x] **Step 7: Run the focused tests and verify GREEN**

Run the command from Step 5. Expected: PASS.

### Task 4: Synchronize API documentation and verify the full change

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`

- [x] **Step 1: Update both API contracts**

Document that `GET /api/exams/sessions/{id}` also returns `deadlineAt`, and that clients use it as the authoritative absolute deadline. Keep the existing create/resume contract synchronized.

- [x] **Step 2: Run focused server tests**

```bash
cd apps/server && npm test -- --run src/modules/exams/exams.service.test.ts
```

- [x] **Step 3: Run focused web tests**

```bash
cd apps/web && npm test -- --run src/components/business/answer/QuestionRunner.test.tsx src/pages/student/training/ExamRunPage.test.tsx
```

- [x] **Step 4: Run type checks/builds**

```bash
cd apps/server && npm run build
cd apps/web && npm run build
```

- [x] **Step 5: Inspect the final diff**

```bash
git diff --stat
git diff --check
```
