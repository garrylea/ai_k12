# 选题测试单场互斥与重开提前交卷实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 同一学生同一试卷同一时刻只保留一场进行中的选题测试；重开时先把旧场按现有交卷语义提前收卷再新建，旧场真实留档。

**Architecture:** 不引入新状态/错误码/DDL。仓储新增 `listInProgressSelected` 返回全部 `in_progress` 选题会话；`ExamsService.createSession` 增加 `finishInProgress` 分支逐条复用现有 `finalizeSession`；前端准备页增加确认弹层状态机与 4104 恢复；练习记录/家长端/错题本/埋点全部沿用 `submitted` 现有口径，零改动。

**Tech Stack:** NestJS + TypeScript + Vitest（server）；React + React Router + Zustand + Vitest/Testing Library（web）；docs/openapi.yaml 手工同步。

## Global Constraints

- 不改 `exam_sessions.status` 取值（仍为 `in_progress | submitted`），不新增 `abandoned`、不新增 4105、无 DDL/迁移。
- 不改任何跨模块读取口径；旧场是真实 `submitted` 会话。
- 学生端文案：弹层标题 `开始新的选题测试？`、主按钮 `放弃并开始新测试`、次按钮单条 `继续原测试` / 多条 `取消`、后果文案 `开始新测试后，以上测试将提前结束，当前作答按交卷处理。`；**不得**出现「不计成绩、不进练习记录」之类承诺。
- 校验必须先于任何收卷/写操作；`finishInProgress` 只接受 `undefined | boolean`，仅选题测试可用。
- 不使用 emoji；UI 只用现有 token 与 `components/base/Modal`、`Button`。
- 所有前端渲染改动必须补渲染测试；`globals: false`，测试文件已有 `afterEach(() => cleanup())` 保持。
- 交付文档必须与代码同批同步（API 文档 + openapi + constraints + 架构 + UX）；不修改历史 spec/plan、不改 `CLAUDE.md`。

---

### Task 1: 仓储新增 `listInProgressSelected`

**Files:**
- Modify: `apps/server/src/database/repositories/exam-sessions.repo.ts`（在 `findInProgressByStudentPaper` 之后、`countActiveSelectedSessions` 之前插入）
- Test: `apps/server/src/database/repositories/exam-sessions.repo.test.ts`（`ExamSessionsRepository — scope 字段` describe 内）

**Interfaces:**
- Produces: `ExamSessionsRepository.listInProgressSelected(studentId: number, paperId: number): Promise<ExamSessionRow[]>`

- [ ] **Step 1: 写失败测试**

在 `exam-sessions.repo.test.ts` 的 `describe('ExamSessionsRepository — scope 字段', ...)` 中追加：

```ts
  it('listInProgressSelected 返回该生该卷全部 in_progress 选题会话（不限 deadline）', async () => {
    const pool = mockPool([{ id: 1 }, { id: 2 }]);
    const repo = new ExamSessionsRepository(pool as any);

    const rows = await repo.listInProgressSelected(7, 5);

    expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain("status = 'in_progress'");
    expect(sql).toContain("scope_key LIKE 'selected:%'");
    expect(sql).not.toContain('deadline_at >');
    expect(sql).toContain('ORDER BY started_at DESC, id DESC');
    expect(params).toEqual([7, 5]);
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/database/repositories/exam-sessions.repo.test.ts`
Expected: FAIL，`repo.listInProgressSelected is not a function`

- [ ] **Step 3: 实现仓储方法**

在 `exam-sessions.repo.ts` 的 `findInProgressByStudentPaper` 方法之后插入：

```ts
  /** 该生该卷全部进行中选题会话（含已过期未收卷，供提前交卷/懒收卷逐条处理）。 */
  async listInProgressSelected(studentId: number, paperId: number): Promise<ExamSessionRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress'
         AND scope_key LIKE 'selected:%'
       ORDER BY started_at DESC, id DESC`,
      [studentId, paperId],
    );
    return rows as ExamSessionRow[];
  }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/database/repositories/exam-sessions.repo.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/database/repositories/exam-sessions.repo.ts apps/server/src/database/repositories/exam-sessions.repo.test.ts
git commit -m "feat(exams): 仓储新增 listInProgressSelected"
```

---

### Task 2: `createSession` 单场互斥 + `finishInProgress` 提前交卷

**Files:**
- Modify: `apps/server/src/modules/exams/dto/session-create.dto.ts`
- Modify: `apps/server/src/modules/exams/exams.service.ts`（`createSession`）
- Modify: `apps/server/src/modules/exams/exams.controller.ts`（仅注释）
- Modify: `apps/server/src/database/repositories/exam-sessions.repo.ts`（删除 `countActiveSelectedSessions`）
- Test: `apps/server/src/modules/exams/exams.service.test.ts`
- Test: `apps/server/src/database/repositories/exam-sessions.repo.test.ts`（删除 `countActiveSelectedSessions` 用例）

**Interfaces:**
- Consumes: `ExamSessionsRepository.listInProgressSelected(studentId, paperId)`（Task 1）、现有私有 `finalizeSession(session): Promise<ExamSummaryDto>`、`markSubmitted` affectedRows 门控。
- Produces: `SessionCreateDto.finishInProgress?: boolean`；`POST /api/exams/sessions` 选题分支新语义。

- [ ] **Step 1: 更新测试夹具并写失败测试**

1）在 `exams.service.test.ts` 顶部 `mk()` 的 `examSessionsRepo` mock 中，把

```ts
    countActiveSelectedSessions: vi.fn().mockResolvedValue(0),
```

替换为

```ts
    listInProgressSelected: vi.fn().mockResolvedValue([]),
```

2）在 `describe('ExamsService.createSession — 选题测试', ...)` 中，把「并行上限：无既有同范围会话且已有 3 场 → 409 code 4104」用例整段删除，把「同范围续考不占名额、不重置 deadline」用例改为：

```ts
  it('同范围续考直接返回既有会话、不重置 deadline', async () => {
    const deadlineAt = new Date(Date.now() + 300000);
    const existing = sessionRow({ scope_key: 'selected:1', question_ids: '[10]', deadline_at: deadlineAt });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findInProgressByStudentPaper: vi.fn().mockResolvedValue(existing),
      },
    });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] });
    expect(r.sessionId).toBe(77);
    expect(r.deadlineAt).toBe(deadlineAt);
    expect(r.scope).toBe('selected');
    expect(deps.examSessionsRepo.listInProgressSelected).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });
```

3）追加以下新用例：

```ts
  it('存在其他未过期进行中选题且无 finishInProgress → 409 code 4104，不收卷不新建', async () => {
    const active = sessionRow({
      id: 70, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() + 300000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([active]),
      },
    });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] }))
      .rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 4104,
          message: '本卷存在进行中的选题测试，请确认放弃后再开始新测试',
        }),
      });
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('同时存在未过期与过期行且无 finishInProgress → 409，且不收卷任何一场', async () => {
    const expired = sessionRow({
      id: 70, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() - 1000),
    });
    const active = sessionRow({
      id: 71, scope_key: 'selected:3', question_ids: '[12]',
      deadline_at: new Date(Date.now() + 300000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([expired, active]),
      },
    });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] }))
      .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 4104 }) });
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });

  it('只有已过期进行中选题且无 finishInProgress → 逐条懒收卷后新建，不报 4104', async () => {
    const expired = sessionRow({
      id: 70, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() - 1000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([expired]),
      },
    });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] });
    expect(deps.examSessionsRepo.markSubmitted).toHaveBeenCalledWith(70);
    expect(deps.examSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      scopeKey: 'selected:1', questionIds: [10], durationMinutes: 15,
    }));
    expect(r.scope).toBe('selected');
    expect(r.status).toBeUndefined();
  });

  it('finishInProgress=true：同范围/不同范围/历史多场都先逐条提前交卷，再以本次时长新建', async () => {
    const old1 = sessionRow({
      id: 71, scope_key: 'selected:1', question_ids: '[10]',
      deadline_at: new Date(Date.now() + 300000),
    });
    const old2 = sessionRow({
      id: 72, scope_key: 'selected:2', question_ids: '[11,13]',
      deadline_at: new Date(Date.now() - 1000),
    });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressSelected: vi.fn().mockResolvedValue([old1, old2]),
      },
    });
    const r = await mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 45, questionNos: [1], finishInProgress: true,
    });
    expect(deps.examSessionsRepo.markSubmitted.mock.calls.map(([id]) => id)).toEqual([71, 72]);
    expect(deps.examSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      scopeKey: 'selected:1', questionIds: [10], durationMinutes: 45,
    }));
    expect(r.scope).toBe('selected');
    expect(r.status).toBeUndefined();
    expect(r.remainingSeconds).toBeGreaterThanOrEqual(2690);
  });

  it('finishInProgress=true 无进行中选题时等同直接新建，不报错', async () => {
    const deps = mkSelected();
    const r = await mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 20, questionNos: [1], finishInProgress: true,
    });
    expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).toHaveBeenCalledTimes(1);
    expect(r.scope).toBe('selected');
  });

  it('finishInProgress=true 参数校验失败 → 400 且不收卷旧会话', async () => {
    for (const dto of [
      { durationMinutes: 4, questionNos: [1] },
      { durationMinutes: 15, questionNos: [99] },
    ]) {
      const deps = mkSelected();
      await expect(mkSvc(deps).createSession(1, {
        paperId: 5, ...dto, finishInProgress: true,
      })).rejects.toMatchObject({ status: 400 });
      expect(deps.examSessionsRepo.listInProgressSelected).not.toHaveBeenCalled();
      expect(deps.examSessionsRepo.markSubmitted).not.toHaveBeenCalled();
      expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
    }
  });

  it('finishInProgress 非布尔 → 400；整卷携带 finishInProgress=true → 400', async () => {
    await expect(mkSvc(mkSelected()).createSession(1, {
      paperId: 5, durationMinutes: 15, questionNos: [1], finishInProgress: 'yes' as any,
    })).rejects.toMatchObject({ status: 400, message: 'finishInProgress 须为布尔值' });

    const deps = mkSelected();
    await expect(mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 30, finishInProgress: true,
    })).rejects.toMatchObject({ status: 400, message: 'finishInProgress 仅适用于选题测试' });
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/exams/exams.service.test.ts -t "finishInProgress|4104|懒收卷"`
Expected: FAIL（新用例找不到字段/行为不符）。

- [ ] **Step 3: 更新 DTO 与 controller 注释**

`apps/server/src/modules/exams/dto/session-create.dto.ts` 的 `SessionCreateDto` 增加：

```ts
  /** 选题测试：true=先把该生该卷全部进行中选题会话按现有交卷语义提前收卷，再新建。 */
  finishInProgress?: boolean;
```

`apps/server/src/modules/exams/exams.controller.ts` 的 `POST('sessions')` 注释改为：

```ts
  /** 开考/续考：同卷 in_progress 会话直接续（不重置时长）；选题可传 finishInProgress 先提前交卷旧场再新建。 */
```

- [ ] **Step 4: 实现 `createSession` 新语义**

在 `apps/server/src/modules/exams/exams.service.ts` 的 `createSession` 中：

1）`const hasSelected = ...` 之后插入：

```ts
    if (dto.finishInProgress !== undefined && typeof dto.finishInProgress !== 'boolean') {
      throw new BadRequestException('finishInProgress 须为布尔值');
    }
    if (dto.finishInProgress === true && !hasSelected) {
      throw new BadRequestException('finishInProgress 仅适用于选题测试');
    }
```

2）在选题分支 `if (questionIds.length === 0) throw new BadRequestException('题目不在该试卷题单中');` 之后插入本地新建 helper 与提前交卷分支：

```ts
    const createSelected = async (): Promise<SessionCreatedDto> => {
      const deadlineAt = new Date(Date.now() + duration * 60000);
      const sessionId = await this.examSessionsRepo.create({
        studentId, paperId: dto.paperId, subjectId: paper.subject_id!,
        durationMinutes: duration, deadlineAt, judgeConsent: judgeConsent ?? null,
        scopeKey, questionIds,
      });
      return {
        sessionId, paperId: dto.paperId, scope: 'selected', questionNos, paperTitle: paper.title,
        deadlineAt, remainingSeconds: this.remainingSeconds({ deadline_at: deadlineAt }),
        questions: selectedQuestions.map((q) => this.toSessionQuestion(q)),
      };
    };

    if (dto.finishInProgress === true) {
      const activeSelected = await this.examSessionsRepo.listInProgressSelected(studentId, dto.paperId);
      for (const active of activeSelected) {
        await this.finalizeSession(active);
      }
      return createSelected();
    }
```

3）保留现有 `findInProgressByStudentPaper(studentId, dto.paperId, scopeKey)` 续考分支原样不动。

4）把原 `const activeSelected = await countActiveSelectedSessions...` 到该 if 块结束（`}`）整段替换为：

```ts
    const otherActiveSelected = await this.examSessionsRepo.listInProgressSelected(studentId, dto.paperId);
    const unexpired = otherActiveSelected.filter((s) => s.deadline_at.getTime() > Date.now());
    if (unexpired.length > 0) {
      throw new ConflictException({
        code: 4104,
        message: '本卷存在进行中的选题测试，请确认放弃后再开始新测试',
      });
    }
    for (const expired of otherActiveSelected) {
      await this.finalizeSession(expired);
    }
```

5）把选题分支末尾原有 `const deadlineAt = ... / const sessionId = ... / return {...}` 新建块替换为：

```ts
    return createSelected();
```

- [ ] **Step 5: 删除 `countActiveSelectedSessions`**

- `apps/server/src/database/repositories/exam-sessions.repo.ts`：删除 `countActiveSelectedSessions` 方法。
- `apps/server/src/database/repositories/exam-sessions.repo.test.ts`：删除 `it('countActiveSelectedSessions 只数未过期选题会话', ...)` 整个用例。

- [ ] **Step 6: 跑服务端测试**

Run: `cd apps/server && npx vitest run src/modules/exams/exams.service.test.ts src/database/repositories/exam-sessions.repo.test.ts src/modules/exams/exams.controller.test.ts`
Expected: PASS（含原有同范围续考/超时收卷回归）。

- [ ] **Step 7: 提交**

```bash
git add apps/server/src/modules/exams/exams.service.ts apps/server/src/modules/exams/exams.service.test.ts apps/server/src/modules/exams/dto/session-create.dto.ts apps/server/src/modules/exams/exams.controller.ts apps/server/src/database/repositories/exam-sessions.repo.ts apps/server/src/database/repositories/exam-sessions.repo.test.ts
git commit -m "feat(exams): 选题测试单场互斥与重开提前交卷"
```

---

### Task 3: 前端 API 客户端 `finishInProgress` 参数

**Files:**
- Modify: `apps/web/src/services/api.ts`（`createExamSession`）
- Test: `apps/web/src/services/api.test.ts`

**Interfaces:**
- Produces: `createExamSession(paperId, durationMinutes, judgeConsent?, questionNos?, finishInProgress?: boolean): Promise<ExamSessionInfo>`；仅 `finishInProgress === true` 时请求体带该键。

- [ ] **Step 1: 写失败测试**

`apps/web/src/services/api.test.ts` 顶部 import 列表加入 `createExamSession`，并在文件末尾追加：

```ts
describe('createExamSession finishInProgress', () => {
  it('仅 finishInProgress=true 时请求体带 finishInProgress: true', async () => {
    const fetchMock = stubFetch(200, {
      code: 0, message: 'ok',
      data: { sessionId: 1, deadlineAt: '2026-12-31T00:00:00Z', remainingSeconds: 900, questions: [] },
    });

    await createExamSession(12, 15, undefined, [1], true);
    expect(requestBody(fetchMock, 0)).toMatchObject({ questionNos: [1], finishInProgress: true });

    await createExamSession(12, 15, undefined, [1]);
    expect(requestBody(fetchMock, 1)).not.toHaveProperty('finishInProgress');
    expect(requestBody(fetchMock, 1)).toMatchObject({ questionNos: [1] });
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/services/api.test.ts -t "finishInProgress"`
Expected: FAIL（请求体无 `finishInProgress` 或类型报错）。

- [ ] **Step 3: 实现客户端参数**

`apps/web/src/services/api.ts` 中 `createExamSession` 改为：

```ts
export function createExamSession(
  paperId: number,
  durationMinutes: number,
  judgeConsent?: JudgeConsentChoice,
  questionNos?: number[],
  finishInProgress?: boolean,
): Promise<ExamSessionInfo> {
  return fetchApi<ExamSessionInfo>('/exams/sessions', {
    method: 'POST',
    body: JSON.stringify({
      paperId,
      durationMinutes,
      judgeConsent,
      ...(questionNos ? { questionNos } : {}),
      ...(finishInProgress === true ? { finishInProgress: true } : {}),
    }),
  });
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/services/api.test.ts -t "finishInProgress"`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/services/api.ts apps/web/src/services/api.test.ts
git commit -m "feat(web): createExamSession 支持 finishInProgress"
```

---

### Task 4: 准备页确认弹层与 4104 恢复

**Files:**
- Modify: `apps/web/src/pages/student/training/ExamSetupPage.tsx`
- Test: `apps/web/src/pages/student/training/ExamSetupPage.test.tsx`

**Interfaces:**
- Consumes: `createExamSession(..., finishInProgress)`（Task 3）、`ApiError`、`getInProgressExamSessions`、`components/base/Modal`。
- Produces: 开始选题测试确认状态机；取消/继续原测试/放弃并开始新测试行为。

- [ ] **Step 1: 写失败测试**

在 `ExamSetupPage.test.tsx` 顶部从 `@/services/api` 的 import 中加入 `ApiError`，并在 `describe('ExamSetupPage', ...)` 内追加以下用例与夹具：

```tsx
  const selectedInProgress = {
    sessionId: 77, paperId: 12, scope: 'selected' as const, questionNos: [12, 26],
    durationMinutes: 20, deadlineAt: new Date(Date.now() + 600000).toISOString(),
    remainingSeconds: 600, questionCount: 3,
  };

  async function openSelectedWithActive(user: ReturnType<typeof userEvent.setup>, items = [selectedInProgress]) {
    vi.mocked(getInProgressExamSessions).mockResolvedValue({ items });
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    return items;
  }

  it('有进行中选题点开始：不请求创建，弹确认弹层且文案不承诺不计成绩', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));

    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(screen.getByText('开始新测试后，以上测试将提前结束，当前作答按交卷处理。')).toBeTruthy();
    // 同一行在右侧进行中列表与弹层各出现一次
    expect(screen.getAllByText('第 12、26 题 · 剩余 10 分钟')).toHaveLength(2);
    expect(screen.queryByText(/不计成绩/)).toBeNull();
    expect(screen.queryByText(/不进练习记录/)).toBeNull();
    expect(createExamSession).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '放弃并开始新测试' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: '继续原测试' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: '开始选题测试' })).toHaveProperty('disabled', true);
  });

  it('同题号但改时长点开始同样弹确认；确认后以新时长和 finishInProgress=true 新建', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '第26题' }));
    await user.click(screen.getByRole('button', { name: '30 分钟' }));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(createExamSession).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '放弃并开始新测试' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 30, undefined, [12, 26], true));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('弹层次按钮「继续原测试」走续考且不传 finishInProgress', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '继续原测试' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 20, undefined, [12, 26]));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('弹层关闭按钮不产生请求', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByText('开始新的选题测试？')).toBeNull());
    expect(createExamSession).not.toHaveBeenCalled();
  });

  it('确认后创建失败：关闭弹层并在页面显示错误', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    vi.mocked(createExamSession).mockRejectedValueOnce(new Error('创建失败'));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    await user.click(await screen.findByRole('button', { name: '放弃并开始新测试' }));
    await waitFor(() => expect(screen.queryByText('开始新的选题测试？')).toBeNull());
    expect(await screen.findByText('创建失败')).toBeTruthy();
  });

  it('服务端 4104：重拉列表后弹确认，确认后带 finishInProgress=true 新建', async () => {
    const user = userEvent.setup();
    vi.mocked(getInProgressExamSessions)
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({ items: [selectedInProgress] });
    vi.mocked(createExamSession)
      .mockRejectedValueOnce(new ApiError(4104, '本卷存在进行中的选题测试，请确认放弃后再开始新测试', undefined, 409));
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));

    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(getInProgressExamSessions).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: '放弃并开始新测试' }));
    await waitFor(() => expect(createExamSession).toHaveBeenLastCalledWith(12, 15, undefined, [12], true));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('服务端 4104 且重拉为空：不带 flag 重试一次成功', async () => {
    const user = userEvent.setup();
    vi.mocked(createExamSession)
      .mockRejectedValueOnce(new ApiError(4104, '本卷存在进行中的选题测试，请确认放弃后再开始新测试', undefined, 409));
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));

    await waitFor(() => expect(createExamSession).toHaveBeenCalledTimes(2));
    expect(createExamSession).toHaveBeenNthCalledWith(1, 12, 15, undefined, [12]);
    expect(createExamSession).toHaveBeenNthCalledWith(2, 12, 15, undefined, [12]);
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('多条遗留进行中选题全部列出，次按钮为「取消」且只关闭弹层', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user, [
      selectedInProgress,
      { ...selectedInProgress, sessionId: 78, questionNos: [12], remainingSeconds: 300 },
    ]);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(screen.getAllByText('第 12、26 题 · 剩余 10 分钟')).toHaveLength(2);
    expect(screen.getAllByText('第 12 题 · 剩余 5 分钟')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: '继续原测试' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByText('开始新的选题测试？')).toBeNull());
    expect(createExamSession).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamSetupPage.test.tsx`
Expected: FAIL（无确认弹层/4104 未恢复）。

- [ ] **Step 3: 实现准备页状态机与弹层**

在 `ExamSetupPage.tsx` 中：

1）import 改为：

```tsx
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, Card, Modal, PageHeader, Skeleton } from '@/components/base';
import { StudentAccountActions } from '@/components/business';
import {
  ApiError,
  createExamSession,
  getExamPaperDetail,
  getInProgressExamSessions,
  getPaperPracticeStatuses,
  startPaperPractice,
  startPaperPracticeGroup,
  type ExamPaperDetail,
  type InProgressExamSession,
  type PaperPracticeBatchSize,
  type PaperPracticeStatusItem,
} from '@/services/api';
```

2）新增类型与弹层状态（紧跟 `startError` state 之后）：

```tsx
  const [finishConfirm, setFinishConfirm] = useState<{
    pendingNos: number[];
    pendingDuration: number;
    active: InProgressExamSession[];
  } | null>(null);
```

3）`canStartSelected` 改为：

```tsx
  const canStartSelected = selectedNos.size > 0 && selectedDurationValid && !starting && finishConfirm === null;
```

4）`runStart` 改为支持错误处理回调（保持 `starting` 锁语义，弹层打开前先复位 `starting`）：

```tsx
  type StartErrorHandler = (err: unknown) => Promise<boolean> | boolean;

  const runStart = async (
    action: (consent: 'allowed' | 'denied' | undefined) => Promise<void>,
    onError?: StartErrorHandler,
  ) => {
    if (starting) return;
    setStarting(true); setStartError(null);
    try {
      resetJudgeConsent();
      await ensureJudgeConsent(subjectId);
      const consent = useJudgeConsentStore.getState().consent ?? undefined;
      await action(consent);
    } catch (err) {
      setStarting(false);
      if (onError) {
        let handled = false;
        try {
          handled = await onError(err);
        } catch {
          handled = false;
        }
        if (handled) return;
      }
      setStartError(err instanceof Error ? err.message : '开始失败，请重试');
    }
  };
```

5）`startSelected`、`resumeSelected` 及确认弹层动作替换为：

```tsx
  const startSelected = () => {
    if (selectedNos.size === 0 || !selectedDurationValid) return;
    const pendingNos = [...selectedNos].sort((a, b) => a - b);
    const pendingDuration = selectedDuration;

    if (activeSelected.length > 0) {
      setStartError(null);
      setFinishConfirm({ pendingNos, pendingDuration, active: activeSelected });
      return;
    }

    void runStart(
      async (consent) => {
        const session = await createExamSession(paperId, pendingDuration, consent, pendingNos);
        handOffExam(session);
      },
      async (err) => {
        if (!(err instanceof ApiError) || err.code !== 4104) return false;
        const res = await getInProgressExamSessions(paperId).catch(() => null);
        if (res) setInProgress(res.items);
        const refreshedSelected = (res?.items ?? []).filter((x) => x.scope === 'selected');
        if (refreshedSelected.length > 0) {
          setFinishConfirm({ pendingNos, pendingDuration, active: refreshedSelected });
          return true;
        }
        try {
          const consent = useJudgeConsentStore.getState().consent ?? undefined;
          const session = await createExamSession(paperId, pendingDuration, consent, pendingNos);
          handOffExam(session);
        } catch (retryErr) {
          setStartError(retryErr instanceof Error ? retryErr.message : '开始失败，请重试');
        }
        return true;
      },
    );
  };

  const resumeSelected = (
    item: InProgressExamSession,
    onError?: StartErrorHandler,
  ) => runStart(async (consent) => {
    const session = await createExamSession(
      paperId, item.durationMinutes, consent, item.questionNos ?? [],
    );
    handOffExam(session);
  }, onError);

  const closeFinishConfirm = () => {
    if (!starting) setFinishConfirm(null);
  };

  const confirmFinishAndStart = () => {
    if (!finishConfirm) return;
    const { pendingNos, pendingDuration } = finishConfirm;
    void runStart(
      async (consent) => {
        const session = await createExamSession(paperId, pendingDuration, consent, pendingNos, true);
        handOffExam(session);
      },
      () => {
        setFinishConfirm(null);
        return false;
      },
    );
  };

  const handleFinishSecondary = () => {
    if (!finishConfirm) return;
    if (finishConfirm.active.length !== 1) {
      setFinishConfirm(null);
      return;
    }
    const target = finishConfirm.active[0];
    resumeSelected(target, () => {
      setFinishConfirm(null);
      return false;
    });
  };
```

6）准备页「继续」按钮 disabled 改为：

```tsx
                          <Button variant="secondary" size="sm" disabled={starting || finishConfirm !== null} onClick={() => void resumeSelected(item)}>继续</Button>
```

7）在根容器末尾渲染弹层（在 `</Card>\n        </div>\n      </div>` 之后、根 `</div>` 之前插入）：

```tsx
        <Modal
          open={finishConfirm !== null}
          onClose={closeFinishConfirm}
          title="开始新的选题测试？"
        >
          {finishConfirm && (
            <div className="space-y-4 text-sm text-[var(--learn-text-primary)]">
              <div className="space-y-1.5">
                {finishConfirm.active.map((item) => (
                  <div key={item.sessionId}>
                    {questionRangeLabel(item.questionNos ?? [])} · 剩余 {remainingMinutes(item)} 分钟
                  </div>
                ))}
              </div>
              <p className="text-[var(--learn-text-secondary)]">
                开始新测试后，以上测试将提前结束，当前作答按交卷处理。
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  size="md"
                  disabled={starting}
                  onClick={handleFinishSecondary}
                >
                  {finishConfirm.active.length === 1 ? '继续原测试' : '取消'}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  loading={starting}
                  disabled={starting}
                  onClick={confirmFinishAndStart}
                >
                  放弃并开始新测试
                </Button>
              </div>
            </div>
          )}
        </Modal>
```

- [ ] **Step 4: 跑准备页测试**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamSetupPage.test.tsx`
Expected: PASS（含原有全卷/分段/选题/进行中用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/student/training/ExamSetupPage.tsx apps/web/src/pages/student/training/ExamSetupPage.test.tsx
git commit -m "feat(web): 选题测试开新场前确认并提前交卷旧场"
```

---

### Task 5: 运行页退出文案更新

**Files:**
- Modify: `apps/web/src/pages/student/training/ExamRunPage.tsx`（`RunExitGuard` 的 `isSelectedExam` 分支文案）
- Test: `apps/web/src/pages/student/training/ExamRunPage.test.tsx`（`选题测试：页眉显示数学选题测试，离开提示引导回准备页` 用例）

**Interfaces:**
- Consumes/Produces: 无接口变化；运行页逻辑保持零改动（旧场提交后现有 `status='submitted'` / 4101 / 4102 分支已覆盖）。

- [ ] **Step 1: 更新测试断言（失败）**

`ExamRunPage.test.tsx` 中把：

```ts
    expect(screen.getByText(/回到准备页重选相同题号继续/)).toBeInTheDocument();
```

改为：

```ts
    expect(screen.getByText('离开后计时不会暂停，可回到准备页继续本次测试。确认离开吗？')).toBeInTheDocument();
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamRunPage.test.tsx -t "选题测试"`
Expected: FAIL（仍是旧文案）。

- [ ] **Step 3: 修改文案**

`ExamRunPage.tsx` 中把：

```tsx
          message={isSelectedExam
            ? '离开后计时不会暂停，可回到准备页重选相同题号继续。确认离开吗？'
            : '离开后计时不会暂停，可从考试列表续考返回。确认离开吗？'}
```

改为：

```tsx
          message={isSelectedExam
            ? '离开后计时不会暂停，可回到准备页继续本次测试。确认离开吗？'
            : '离开后计时不会暂停，可从考试列表续考返回。确认离开吗？'}
```

- [ ] **Step 4: 跑运行页测试**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamRunPage.test.tsx`
Expected: PASS（含既有 submitted 启动跳结果页、4101/4102 跳结果页回归）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/student/training/ExamRunPage.tsx apps/web/src/pages/student/training/ExamRunPage.test.tsx
git commit -m "chore(web): 更新选题测试离开提示文案"
```

---

### Task 6: 文档同步（API 文档 + openapi + constraints + 架构 + UX）

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/constraints/真题考试模式.md`
- Modify: `docs/K12智学系统-架构设计文档.md`
- Modify: `docs/UX-UI设计文档.md`

**Interfaces:**
- 与 Task 2/3/4/5 最终行为逐条一致；不新增 4105 / abandoned。

- [ ] **Step 1: 更新 `docs/API接口与数据流设计文档.md`**

1）§4 `POST /api/exams/sessions` 行：
- 请求体改为 `{paperId, durationMinutes, judgeConsent?, questionNos?, finishInProgress?}`。
- 在 `judgeConsent` 段落后补：`finishInProgress?`（2026-12-31 仅选题测试）：只接受 `undefined|boolean`，非布尔 400「finishInProgress 须为布尔值」；整卷请求携带 `true` → 400「finishInProgress 仅适用于选题测试」；`true` = 先把该生该卷全部 `in_progress` 选题会话（含历史遗留多场、含已过期未收卷行）逐条调用 `finalizeSession` 正常收卷（判分、未作答入错题本、`exam_submitted` 埋点；选题不发积分），再以本次时长/题号新建会话（无进行中会话时等同直接新建）。
- 把「**并行上限**：整卷与选题的 `scope_key` 不同；该生该卷未过期的 `selected:%` 进行中会话已有 3 场时，新建新选题会话返回 409 ...」整段替换为：**单场互斥（2026-12-31）**：整卷与选题的 `scope_key` 不同；未命中同范围续考时，查该生该卷全部 `in_progress` 选题会话：存在**未过期**行 → 409 `{code:4104, message:'本卷存在进行中的选题测试，请确认放弃后再开始新测试'}`（不收卷、不新建）；只有已过期未收卷行 → 逐条 `finalizeSession` 懒收卷后新建（不报 4104）；不存在 → 新建。过期兜底定时扫描沿用：服务端每 60s 扫 `deadline_at <= DATE_SUB(NOW(3), INTERVAL 5 MINUTE)` 的 in_progress 会话（5 分钟宽限）。
- 响应与续考/超时返回保持原文不变（`GET /api/exams/sessions/{id}` 等端点口径不变）。

2）§4 错误码汇总段落中把：

```
- 同一学生同一试卷未过期进行中选题会话已达 3 场且新建新组合 → 409 `{code:4104, message:'本卷进行中的选题测试已达上限，请先完成其中一场'}`。
```

替换为：

```
- 同一学生同一试卷存在未过期的进行中选题会话、且未传 `finishInProgress: true`、也不同范围续考 → 409 `{code:4104, message:'本卷存在进行中的选题测试，请确认放弃后再开始新测试'}`（不收卷、不新建）；只有已过期会话时自动收卷后新建。
```

3）§5 考试数据流段落：
- `开考/续考 -> POST /api/exams/sessions {paperId, durationMinutes, judgeConsent?, questionNos?}` 改为包含 `finishInProgress?`。
- 把 `同学生同卷未过期进行中选题会话最多 3 场（新建第 4 场 409 code=4104）` 改为 `存在其他未过期进行中选题且未传 finishInProgress → 409 code=4104（需确认）；finishInProgress=true 先把进行中选题逐条 finalizeSession 提前交卷再新建；只有已过期行则懒收卷后新建`。
- 在「准备页续考（选题）」段后补一行：`准备页重开选题：有进行中选题时先弹确认（放弃并开始新测试 → POST /sessions 带 finishInProgress=true；继续原测试 → 不带 flag 续考）；服务端 4104 时重拉 in-progress 或有则弹确认、为空则不带 flag 重试一次`。

4）变更日志表顶部（`| v4.76 | 2026-12-31 |` 之前）新增：

```
| v4.77 | 2026-12-31 | **选题测试单场互斥 + 重开提前交卷**：`POST /api/exams/sessions` 请求体新增 `finishInProgress?: boolean`（仅选题测试，非布尔 400、整卷 true 400；true=先把该生该卷全部 in_progress 选题会话逐条按现有 `finalizeSession` 提前收卷（正常判分/错题本/`exam_submitted` 埋点，选题不发积分）再以本次时长/题号新建，校验失败不收卷）；取消「同卷未过期选题会话最多 3 场」并复用 `code=4104` 表示「存在未过期进行中选题会话需确认放弃」（message `本卷存在进行中的选题测试，请确认放弃后再开始新测试`）；未命中同范围续考且只有已过期未收卷行时逐条懒收卷后新建，不报 4104；不新增状态/错误码/DDL，其余端点与跨模块口径不变；web 准备页新增确认弹层（放弃并开始新测试 / 继续原测试或取消）与 4104 恢复，运行页仅更新选题离开文案。openapi.yaml 同步。 |
```

- [ ] **Step 2: 更新 `docs/api/openapi.yaml`**

1）`ExamSessionCreateRequest.properties` 的 `questionNos` 后追加：

```yaml
        finishInProgress:
          type: boolean
          nullable: true
          description: >-
            可选（2026-12-31 选题测试）：true = 先把该生该卷全部 in_progress 选题会话
            逐条按现有交卷语义提前收卷（finalizeSession）后再以本次参数新建会话；
            整卷请求携带 true 400「finishInProgress 仅适用于选题测试」，
            非布尔值 400「finishInProgress 须为布尔值」。缺省/false 保持续考语义；
            存在其他未过期进行中选题会话时返回 409 code=4104。
```

2）`/exams/sessions` POST `description` 中把最后两句（`并行上限：...` 两行）替换为：

```
        单场互斥（2026-12-31）：未命中同范围续考时，该生该卷存在未过期
        进行中选题会话返回 409 code=4104（message「本卷存在进行中的选题测试，
        请确认放弃后再开始新测试」）；只有已过期未收卷行时逐条自动收卷后新建。
        finishInProgress=true 先把全部进行中选题会话提前收卷再新建。选题测试不发积分。
```

3）`/exams/sessions` 的 `'400'` description 追加 `；finishInProgress 须为布尔且仅选题测试`；`'409'` 改为：

```yaml
        '409':
          description: 本卷存在进行中的选题测试，需确认放弃（code=4104）
          content:
            application/json:
              schema:
                type: object
                properties:
                  code:
                    type: integer
                    example: 4104
                  message:
                    type: string
                    example: 本卷存在进行中的选题测试，请确认放弃后再开始新测试
```

4）确认 `GET /exams/sessions/{id}` status 枚举保持 `in_progress|submitted` 不变。

- [ ] **Step 3: 更新 `docs/constraints/真题考试模式.md`**

把现有第 7 条（`整卷与选题、不同选题组合之间的续考按 scope_key 隔离；同学生同卷未过期选题会话最多 3 场；...`）改写为：

```
- 整卷与选题、不同选题组合之间的续考按 `scope_key` 隔离；同一学生同一试卷的未过期进行中选题会话按单场互斥：未命中同范围续考时，存在其他未过期选题会话且未传 `finishInProgress: true` → 409 `code=4104`（message「本卷存在进行中的选题测试，请确认放弃后再开始新测试」），不收卷不新建；`finishInProgress=true` → 先把该生该卷全部 `in_progress` 选题会话（含历史遗留多场/已过期未收卷）逐条调用现有 `finalizeSession` 提前交卷（正常判分/错题本/`exam_submitted` 埋点，选题不发积分），再以本次时长/题号新建；只有已过期未收卷行 → 懒收卷后新建，不报 4104。不引入 abandoned 状态/4105，旧场是真实 submitted 会话，跨模块口径零改动。过期会话除访问路径懒收卷外，服务端每 60s 扫 `status='in_progress' AND deadline_at <= DATE_SUB(NOW(3), INTERVAL 5 MINUTE)` 兜底收卷（2026-12-29 起，`ExamsService.onModuleInit` 启动定时器 + 启动立即扫一轮；单轮上限 100 条、上一轮未完跳过）。`markSubmitted` 仅从 `in_progress` 迁移并返回 affectedRows，并发收卷只有抢到迁移的一侧发分/发埋点。
```

- [ ] **Step 4: 更新架构文档**

`docs/K12智学系统-架构设计文档.md` 第 715 行考试会话段落中把：

```
进行中列表仍不返回过期会话；同学生同卷未过期选题会话最多 3 场（超出 409 `code=4104`）。
```

替换为：

```
进行中列表仍不返回过期会话；同一学生同一试卷选题测试单场互斥（2026-12-31）：未命中同范围续考时存在其他未过期进行中选题会话 → 409 `code=4104`（需确认），web 准备页确认「放弃并开始新测试」后重开请求带 `finishInProgress=true`，服务端先把该生该卷全部 `in_progress` 选题会话逐条按现有 `finalizeSession` 提前交卷（沿用 submitted 全部口径：判分/错题本/`exam_submitted` 埋点/练习记录/家长端，选题不发积分），再以本次时长与题号新建；只有已过期未收卷行时懒收卷后直接新建；不引入 abandoned 状态。
```

- [ ] **Step 5: 更新 UX 文档**

`docs/UX-UI设计文档.md` 第 885 行「右侧摘要卡」：
- 把 `主按钮「开始选题测试」在未选任何题、时长非法或提交中时禁用；开始失败（含 409 上限文案）显示在主按钮上方。` 改为：
  `主按钮「开始选题测试」在未选任何题、时长非法、提交中或确认弹层打开时禁用；有进行中选题会话时点击不发请求，先弹确认弹层（标题「开始新的选题测试？」，列出全部未过期旧场「{题号范围} · 剩余 N 分钟」，后果文案「开始新测试后，以上测试将提前结束，当前作答按交卷处理。」，主按钮「放弃并开始新测试」、单条次按钮「继续原测试」/多条次按钮「取消」；遮罩与关闭等同取消；弹层存在时页面开始/继续按钮禁用，请求期间弹层按钮禁用并显示加载态。确认后以本次时长与题号重新 POST /api/exams/sessions 并带 finishInProgress=true；服务端 4104 时重拉进行中列表，有未过期条目则弹确认、为空则不带 flag 重试一次。开始失败显示在主按钮上方。`
- 第 889 行运行页离开提示改为：`离开提示 RunExitGuard 选题分支为「离开后计时不会暂停，可回到准备页继续本次测试。确认离开吗？」`。

- [ ] **Step 6: 自检文档无残留旧口径**

Run: `cd /Users/lichao/Downloads/claude/imooc/ai_k12 && rg -n "最多 3 场|已达 3 场|已达上限|并行上限|请先完成其中一场" docs/API接口与数据流设计文档.md docs/api/openapi.yaml docs/constraints/真题考试模式.md docs/K12智学系统-架构设计文档.md docs/UX-UI设计文档.md`
Expected: 无输出（除 `428` 之类无关命中若出现应人工确认；本批文件应无）。

- [ ] **Step 7: 提交**

```bash
git add docs/API接口与数据流设计文档.md docs/api/openapi.yaml docs/constraints/真题考试模式.md docs/K12智学系统-架构设计文档.md docs/UX-UI设计文档.md
git commit -m "docs: 同步选题测试单场互斥与提前交卷口径"
```

---

### Task 7: 全量验证与收尾

**Files:** 无改动（验证任务）

- [ ] **Step 1: 服务端测试与构建**

Run: `cd apps/server && npm test && npm run build`
Expected: 全部测试 PASS、tsc 构建成功。若出现 `countActiveSelectedSessions` 或 `finishInProgress` 类型错误，回到对应任务修复。

- [ ] **Step 2: 前端测试与构建**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamSetupPage.test.tsx src/pages/student/training/ExamRunPage.test.tsx src/services/api.test.ts && npm run build`
Expected: PASS 且构建成功。

- [ ] **Step 3: 前端 lint（仅确认没有新增错误）**

Run: `cd apps/web && npm run lint`
Expected: 只允许仓库既有无关 lint 错误，不得有本次改动文件的新增错误。

- [ ] **Step 4: 工作区核对**

Run: `git status --short && git log --oneline -8`
Expected: 无未提交的本次改动文件（用户原有未提交改动若仍在，不属于本任务，不要回退或提交它们）。

---

## 验收对照（实施完成后人工核对）

1. 开始 15 分钟选题测试 → 答 2 题 → 退出 → 改 30 分钟同题号 → 开始出现确认 → 放弃并开始 → 新 30 分钟会话开始；旧场立即为 `status='submitted'`、`submitted_at` 非空，进入练习记录。
2. 旧标签页停留在作答页 → 另一标签页确认重开 → 旧标签页刷新/提交答案/交卷按现有 submitted/4101/4102 逻辑跳旧场结果页。
3. 换题号点开始 → 确认弹层展示旧题号与剩余时间；继续原测试回到旧场；放弃并开始新测试旧场交卷并进入新场。
4. 旧场过期后 5 分钟内（定时扫描未到）换题号点开始 → 不弹确认、不报 4104，旧场自动收卷、新场直接开始。
5. 整卷模拟与选题测试互不影响；`exam_submitted` 埋点 scope=selected、未作答客观题入错题本、家长端/练习记录按现有 submitted 口径可见旧场。
