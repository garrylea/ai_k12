# 非真题训练题统一显示来源 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让错题重练、补偿练习、变式练习、练习记录「重做/同类型」、试卷分段练习的每道题都显示「来源：卷名/中文渠道标签 · 试卷第 N 题」，真题考试与已正常的专项/精选题单完全不动。

**Architecture:** 后端在五条取题链路补 `q.source`（卷名或渠道串）与题号（复用 `PAPER_QUESTION_NO_SQL`，试卷分段练习沿用权威的 `pq.question_no`）；前端把字段塞进既有 `RunnerQuestion`，由 `QuestionRunner.tsx:737-747` 的来源行统一渲染；渠道串由 `questionSource.ts` 的 `SOURCE_LABELS` 映射为中文。无新组件、新样式、新状态、新接口。

**Tech Stack:** React + Vite + TypeScript（`apps/web`）、NestJS + mysql2（`apps/server`）、Vitest + @testing-library/react。

## Global Constraints

- 真题考试模块完全不动：`ExamQuestion` 类型、`ExamRunPage.tsx` 不改；`PaperPracticeQuestion` 用交叉类型加 `source?`，不改 `ExamQuestion`。
- 已正常的知识点/中考模型/题型/试卷题号专项与精选题单不改。
- 四个作答页均传 `deferSelfAssess`；结果页 `AnswerResultList` 不改；自评内联分支（`QuestionRunner.tsx:316,557-566`）在本次范围内休眠，字段经 `selfAssess.question = q` 自动到达。
- 题号推导一律复用 `PAPER_QUESTION_NO_SQL`（`apps/server/src/database/repositories/questions.repo.ts:20-26`），不另写；试卷分段练习沿用 `pq.question_no`。
- 页面不得出现内部英文渠道串：`SOURCE_LABELS` 必须覆盖 `questions.source` 与 `main_error_books.source` 全部取值（共 12 个标签）。
- 保留错题本 `source` 字段（渠道码，驱动前端「做题」标签），新字段必须叫 `questionSource`，不得覆盖。
- 不新增接口、表、列；不改判题与发分。
- `findRandomByKpTypeDifficulty` 的 `LIMIT ?` 必须继续走 `pool.query`，不得改成 `execute`（CLAUDE.md 硬约束）。
- Vitest `globals:false`：前端测试文件必须显式 `import { afterEach } from 'vitest'` 并在文件内注册 `afterEach(() => cleanup())`；已有文件的沿用现有写法。
- 组件改动必须补渲染测试，不能只靠 `tsc`/`lint`/`build`；测试断言与 spec 冲突时改测试。
- 每步命令在对应包目录执行：`apps/server` 或 `apps/web`；全程不跑 `npm run build`（会覆盖用户 dev server 正在服务的 dist）。

---

### Task 1: 补齐来源渠道中文标签

**Files:**
- Modify: `apps/web/src/utils/questionSource.ts:1-10`
- Test: `apps/web/src/utils/questionSource.test.ts:1-9`

**Interfaces:**
- Consumes: 无（首个任务）。
- Produces: `formatQuestionSource(source)` 对 12 个渠道串返回中文标签；后续所有页面渲染与测试都依赖它。

- [ ] **Step 1: 写失败测试**

把 `apps/web/src/utils/questionSource.test.ts` 第 2 行的 import 改为：

```ts
import { formatPaperQuestionNo, formatQuestionSource } from './questionSource';
```

并在文件末尾追加：

```ts
describe('formatQuestionSource', () => {
  it('卷名原样展示', () => {
    expect(formatQuestionSource('2025 海淀初三（上）期中')).toBe('2025 海淀初三（上）期中');
  });
  it('questions.source 的机器串映射为中文', () => {
    expect(formatQuestionSource('auxiliary')).toBe('专项补充题');
    expect(formatQuestionSource('freeform')).toBe('答疑录入');
    expect(formatQuestionSource('freeform_figure')).toBe('答疑录入');
    expect(formatQuestionSource('practice')).toBe('练习录入');
    expect(formatQuestionSource('remediation')).toBe('补偿练习');
    expect(formatQuestionSource('variation')).toBe('变式练习');
    expect(formatQuestionSource('history_practice')).toBe('同类型练习生成');
  });
  it('错题本 source 的剩余渠道也不显示内部英文串', () => {
    expect(formatQuestionSource('discuss')).toBe('主线讨论');
    expect(formatQuestionSource('exam')).toBe('真题考试');
    expect(formatQuestionSource('targeted')).toBe('专项练习');
    expect(formatQuestionSource('error_practice')).toBe('错题重练');
    expect(formatQuestionSource('paper_practice')).toBe('试卷分段练习');
  });
  it('空值返回 null', () => {
    expect(formatQuestionSource(null)).toBeNull();
    expect(formatQuestionSource(undefined)).toBeNull();
    expect(formatQuestionSource('')).toBeNull();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/utils/questionSource.test.ts`
Expected: FAIL，`formatQuestionSource('variation')` 得到 `'variation'` 而非 `'变式练习'`。

- [ ] **Step 3: 实现最小修改**

把 `apps/web/src/utils/questionSource.ts:1-10` 整体替换为：

```ts
// 题目来源的展示口径：questions.source（卷名或入库渠道串）与错题本 source 都可能到这里，
// 渠道串直接给学生看没有意义，统一换成能读懂的中文标签（2026-12-14）。
const SOURCE_LABELS: Record<string, string> = {
  auxiliary: '专项补充题',
  freeform: '答疑录入',
  freeform_figure: '答疑录入',
  practice: '练习录入',
  remediation: '补偿练习',
  variation: '变式练习',
  history_practice: '同类型练习生成',
  discuss: '主线讨论',
  exam: '真题考试',
  targeted: '专项练习',
  error_practice: '错题重练',
  paper_practice: '试卷分段练习',
};

export function formatQuestionSource(source: string | null | undefined): string | null {
  if (!source) return null;
  return SOURCE_LABELS[source] ?? source;
}
```

（`formatPaperQuestionNo` 与 `paperQuestionKey` 保持原样，不要把第 17 行之后删掉。）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/utils/questionSource.test.ts`
Expected: PASS（原有 4 条 `formatPaperQuestionNo` 断言 + 新增 4 条）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/utils/questionSource.ts apps/web/src/utils/questionSource.test.ts
git commit -m "feat: 来源渠道串统一映射为中文标签"
```

---

### Task 2: 错题列表接口带出题目出处与试卷题号

**Files:**
- Modify: `apps/server/src/database/repositories/main-error-books.repo.ts:1-4,315-337`
- Modify: `apps/server/src/modules/training/dto/error-book-query.dto.ts:16-32`
- Modify: `apps/server/src/modules/training/training.service.ts:200-212`
- Test: `apps/server/src/database/repositories/main-error-books.repo.test.ts:302-311`
- Test: `apps/server/src/modules/training/training.service.test.ts:131-145`

**Interfaces:**
- Consumes: `PAPER_QUESTION_NO_SQL`（`questions.repo.ts:20-26`）。
- Produces: `GET /api/training/error-book` 每条记录新增 `questionSource: string | null`、`questionNo: number | null`；原 `source` 保持渠道码不变。Task 3 消费这两个新字段。

- [ ] **Step 1: 写失败测试**

在 `apps/server/src/database/repositories/main-error-books.repo.test.ts` 的 describe 内追加（文件已有 `mockPool` helper）：

```ts
it('findErrorBookEntries 带出题目出处与试卷题号，且不覆盖渠道 source', async () => {
  const pool = mockPool([
    { id: 1, question_id: 10, questionText: '题', type: 'choice', full_score: 10, level: 1,
      created_at: new Date(), kp_id: null, options: null, source: 'freeform',
      question_source: '2025 海淀期中', question_no: 26, answerable: 1 },
  ]);
  const repo = new MainErrorBooksRepository(pool as any);
  const rows = await repo.findErrorBookEntries(1, 1, {});
  expect(rows[0]).toMatchObject({
    source: 'freeform', question_source: '2025 海淀期中', question_no: 26,
  });
  const [sql] = pool.execute.mock.calls[0];
  expect(sql).toContain('q.source AS question_source');
  expect(sql).toContain('AS question_no');
});
```

在 `apps/server/src/modules/training/training.service.test.ts` 追加：

```ts
it('getErrorBookEntries 映射题目出处/题号，渠道 source 不被覆盖', async () => {
  const deps = mk({
    mainErrorRepo: {
      findErrorBookEntries: vi.fn().mockResolvedValue([
        { id: 1, question_id: 10, questionText: '题面', type: 'choice', level: 2,
          created_at: new Date('2026-09-01'), kp_id: null, options: null,
          source: 'freeform', question_source: '2025 海淀期中', question_no: 26 },
      ]),
      bumpLevels: vi.fn(),
    },
  });
  const r = await mkSvc(deps).getErrorBookEntries(1, 1, {});
  expect(r[0]).toMatchObject({
    source: 'freeform', questionSource: '2025 海淀期中', questionNo: 26,
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/database/repositories/main-error-books.repo.test.ts src/modules/training/training.service.test.ts`
Expected: FAIL（新断言 `question_source` / `questionSource` 为 undefined）。

- [ ] **Step 3: 实现最小修改**

`main-error-books.repo.ts` 第 4 行后加 import：

```ts
import { PAPER_QUESTION_NO_SQL } from './questions.repo.js';
```

`findErrorBookEntries` 返回类型（第 317 行）末尾补两个字段：

```ts
  }): Promise<Array<{ id: number; question_id: number | null; questionText: string | null; type: string | null; full_score: number | null; level: number; created_at: Date; kp_id: number | null; options: string | null; source: string | null; question_source: string | null; question_no: number | null; answerable: number }>> {
```

SELECT（第 325-328 行）替换为：

```ts
      `SELECT meb.id, meb.question_id, COALESCE(q.content, meb.wrong_answer_text) AS questionText,
              q.type, q.full_score AS full_score, meb.level, meb.created_at,
              q.options AS options, qkp.knowledge_point_id AS kp_id, meb.source,
              q.source AS question_source, ${PAPER_QUESTION_NO_SQL} AS question_no,
              (q.id IS NOT NULL AND q.answer IS NOT NULL AND q.answer <> '') AS answerable
       FROM main_error_books meb
       LEFT JOIN questions q ON meb.question_id = q.id
       LEFT JOIN question_knowledge_points qkp ON qkp.question_id = meb.question_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY meb.created_at DESC`,
```

`error-book-query.dto.ts` 的 `ErrorBookEntryDto` 在 `source` 字段后追加：

```ts
  /** 题目出处（questions.source：卷名或渠道串）；与上面的渠道码 source 不同，2026-12-14 */
  questionSource: string | null;
  /** 该题在原试卷中的题号（paper_questions.question_no / 老数据 group_order） */
  questionNo: number | null;
```

`training.service.ts` 的 `byId.set(...)`（第 210 行 `source:` 之后）追加：

```ts
        questionSource: row.question_source ?? null,
        questionNo: row.question_no ?? null,
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/database/repositories/main-error-books.repo.test.ts src/modules/training/training.service.test.ts`
Expected: PASS（原有断言仍绿，含 `sql` 含 `q.answer <> ''` 的那条）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/database/repositories/main-error-books.repo.ts apps/server/src/database/repositories/main-error-books.repo.test.ts apps/server/src/modules/training/dto/error-book-query.dto.ts apps/server/src/modules/training/training.service.ts apps/server/src/modules/training/training.service.test.ts
git commit -m "feat: 错题列表返回题目出处与试卷题号"
```

---

### Task 3: 错题重练作答页与打印显示来源

**Files:**
- Modify: `apps/web/src/services/api.ts:1374-1393`
- Modify: `apps/web/src/pages/student/training/ErrorPracticeRunPage.tsx:125-134`
- Test: `apps/web/src/pages/student/training/ErrorPracticeRunPage.test.tsx`（追加到末尾 describe 之前或之后均可）

**Interfaces:**
- Consumes: Task 2 的 `questionSource` / `questionNo`，Task 1 的 `formatQuestionSource`。
- Produces: 作答页与打印都出现 `data-testid="question-source"`；打印复用同一 `questions` 数组，无需单独改。

- [ ] **Step 1: 写失败测试**

在 `ErrorPracticeRunPage.test.tsx` 末尾追加：

```ts
describe('错题重练来源行', () => {
  it('卷名优先，并与试卷题号同行', async () => {
    sessionStorage.setItem('training:errors', JSON.stringify([
      { ...ENTRY, questionSource: '2025 海淀期中', questionNo: 26, source: 'freeform' },
    ]));
    renderPage();
    const line = await screen.findByTestId('question-source');
    expect(line).toHaveTextContent('来源：2025 海淀期中');
    expect(line).toHaveTextContent('试卷第 26 题');
  });

  it('q.source 为空时退回错题本渠道标签', async () => {
    sessionStorage.setItem('training:errors', JSON.stringify([
      { ...ENTRY, questionSource: null, questionNo: null, source: 'freeform' },
    ]));
    renderPage();
    expect(await screen.findByTestId('question-source')).toHaveTextContent('来源：答疑录入');
  });
});
```

（`ENTRY` 是文件第 71-83 行已有夹具；测试文件的 `beforeEach` 已写入 `training:errors` 并 mock 了判题模式，这里覆盖即可。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/ErrorPracticeRunPage.test.tsx`
Expected: FAIL，`findByTestId('question-source')` 超时（字段没传到 RunnerQuestion）。

- [ ] **Step 3: 实现最小修改**

`api.ts` 的 `TrainingErrorBookEntry` 在 `source` 字段后追加：

```ts
  /** 题目出处（questions.source：卷名或渠道串）；与上面的错题本渠道码 source 不同，2026-12-14 */
  questionSource?: string | null;
  /** 试卷题号；旧响应可能没有 → 可选 */
  questionNo?: number | null;
```

`ErrorPracticeRunPage.tsx` 第 127-132 行的 map 改为：

```ts
      (entries ?? []).map((e) => ({
        n: String(e.errorBookId),
        text: e.questionText,
        type: e.type ?? undefined,
        options: normalizeOptions(e.options),
        source: e.questionSource || e.source,
        questionNo: e.questionNo ?? undefined,
      })),
```

（`PrintPreview` 在 `:426-431` 传的就是这个 `questions`，自动跟随，不要新增第二套数组。）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/ErrorPracticeRunPage.test.tsx`
Expected: PASS（新增 2 条 + 原有全套）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/services/api.ts apps/web/src/pages/student/training/ErrorPracticeRunPage.tsx apps/web/src/pages/student/training/ErrorPracticeRunPage.test.tsx
git commit -m "feat: 错题重练作答页与打印显示题目来源"
```

---

### Task 4: 补偿练习接口带出出处与题号

**Files:**
- Modify: `apps/server/src/database/repositories/questions.repo.ts:891-900`
- Modify: `apps/server/src/modules/training/remediation.service.ts:43-48,224-233`
- Test: `apps/server/src/database/repositories/questions.repo.test.ts`（追加）
- Test: `apps/server/src/modules/training/remediation.service.test.ts:409-426`

**Interfaces:**
- Consumes: `PAPER_QUESTION_NO_SQL`（同文件 `:20-26`）。
- Produces: `GET /api/training/remediation/questions` 每题新增 `source`、`questionNo`；Task 5 消费。注意 `findByIds` 也被变式练习与精选题单调用，只新增列、不改谓词。

- [ ] **Step 1: 写失败测试**

在 `questions.repo.test.ts` 追加（文件已有 `mockPool` helper，`execute` 被 mock 成返回 `[[], []]`）：

```ts
describe('QuestionsRepository.findByIds 的出处字段', () => {
  it('SQL 带出 source 与试卷题号', async () => {
    const pool = mockPool([]);
    const repo = new QuestionsRepository(pool as any);
    await repo.findByIds([11, 12]);
    const [sql] = pool.execute.mock.calls[0];
    expect(sql).toContain('FROM questions q');
    expect(sql).toContain('paper_questions pq');
    expect(sql).toContain('AS question_no');
    expect(sql).toContain('COALESCE(');
  });
});
```

在 `remediation.service.test.ts` 把第 409-426 行那条测试整体替换为：

```ts
  it('只下发未答对的题，选项 JSON 解析后透传，并带出出处与题号', async () => {
    const { service, remediationRepo, questionsRepo } = harness();
    const options = [{ label: 'A', text: '1' }, { label: 'B', text: '2' }];
    remediationRepo.findItemsBySet.mockResolvedValue([
      makeItem({ id: 901, question_id: 11, is_correct: 0 }),
      makeItem({ id: 902, question_id: 12, is_correct: 1 }),
    ]);
    questionsRepo.findByIds.mockResolvedValue([
      makeQuestion({ id: 11, content: '1+1=?', type: 'choice', options: JSON.stringify(options),
        source: '2025 海淀期中', question_no: 26 }),
    ]);

    await expect(service.listQuestions(STUDENT_ID)).resolves.toEqual({
      questions: [{ questionId: 11, text: '1+1=?', type: 'choice', options,
        source: '2025 海淀期中', questionNo: 26 }],
      itemCount: 2,
      correctCount: 1,
    });
    expect(questionsRepo.findByIds).toHaveBeenCalledWith([11]);
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/database/repositories/questions.repo.test.ts src/modules/training/remediation.service.test.ts`
Expected: FAIL（SQL 不含 `FROM questions q` / `AS question_no`；DTO 不含新字段）。

- [ ] **Step 3: 实现最小修改**

`questions.repo.ts` 的 `findByIds` 改为：

```ts
  async findByIds(ids: number[]): Promise<QuestionRow[]> {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT q.*, ${PAPER_QUESTION_NO_SQL} AS question_no FROM questions q
        WHERE q.is_active = 1 AND q.id IN (${placeholders})`,
      ids,
    );
    return rows as QuestionRow[];
  }
```

`remediation.service.ts` 的 `RemediationQuestionDto` 改为：

```ts
export interface RemediationQuestionDto {
  questionId: number;
  text: string;
  type: string;
  options: Array<{ label: string; text: string }> | null;
  source: string | null;
  questionNo: number | null;
}
```

`listQuestions` 的 map（第 224-233 行）改为：

```ts
    const questions = pending.map((i) => {
      const q = byId.get(i.question_id)!;
      return {
        questionId: q.id,
        text: q.content,
        type: q.type,
        // parseOptions 而非裸 JSON.parse：坏 JSON/非数组一律 null（否则作答页整页 500）
        options: parseOptions(q.options) as Array<{ label: string; text: string }> | null,
        source: q.source ?? null,
        questionNo: q.question_no ?? null,
      };
    });
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/database/repositories/questions.repo.test.ts src/modules/training/remediation.service.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/database/repositories/questions.repo.ts apps/server/src/database/repositories/questions.repo.test.ts apps/server/src/modules/training/remediation.service.ts apps/server/src/modules/training/remediation.service.test.ts
git commit -m "feat: 补偿练习接口返回题目出处与试卷题号"
```

---

### Task 5: 补偿练习作答页显示来源

**Files:**
- Modify: `apps/web/src/services/api.ts:1878-1883`
- Modify: `apps/web/src/pages/student/training/RemediationRunPage.tsx:112-123`
- Test: `apps/web/src/pages/student/training/RemediationRunPage.test.tsx:76-87`

**Interfaces:**
- Consumes: Task 4 的 `source`/`questionNo`，Task 1 的标签映射。
- Produces: 补偿练习作答页与打印出现来源行。

- [ ] **Step 1: 写失败测试**

在 `RemediationRunPage.test.tsx` 的 describe 内追加：

```ts
  it('作答页显示来源与试卷题号', async () => {
    getRemediationQuestions.mockResolvedValue({
      questions: [{ questionId: 11, text: '1+1=?', type: 'fill_blank', options: null,
        source: '2025 海淀期中', questionNo: 26 }],
      itemCount: 1,
      correctCount: 0,
    });
    renderPage();
    const line = await screen.findByTestId('question-source');
    expect(line).toHaveTextContent('来源：2025 海淀期中');
    expect(line).toHaveTextContent('试卷第 26 题');
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/RemediationRunPage.test.tsx`
Expected: FAIL，`findByTestId('question-source')` 超时。

- [ ] **Step 3: 实现最小修改**

`api.ts` 的 `RemediationQuestion` 改为：

```ts
export interface RemediationQuestion {
  questionId: number;
  text: string;
  type: string;
  options: Array<{ label: string; text: string }> | null;
  /** 题目出处（questions.source），2026-12-14 */
  source?: string | null;
  questionNo?: number | null;
}
```

`RemediationRunPage.tsx` 第 115-120 行的 map 改为：

```ts
        ? data.questions.map((q) => ({
            n: String(q.questionId),
            text: q.text,
            type: q.type,
            options: q.options ?? undefined,
            source: q.source ?? undefined,
            questionNo: q.questionNo ?? undefined,
          }))
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/RemediationRunPage.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/services/api.ts apps/web/src/pages/student/training/RemediationRunPage.tsx apps/web/src/pages/student/training/RemediationRunPage.test.tsx
git commit -m "feat: 补偿练习作答页显示题目来源"
```

---

### Task 6: 变式练习接口带出出处与题号

**Files:**
- Modify: `apps/server/src/modules/training/variation.service.ts:13-22,81-93`
- Test: `apps/server/src/modules/training/variation.service.test.ts:103-119`

**Interfaces:**
- Consumes: Task 4 改过的 `questionsRepo.findByIds`（已返回 `source`/`question_no`）。
- Produces: `GET /api/training/variations/me` 每题新增 `source`、`questionNo`；Task 7 消费。

- [ ] **Step 1: 写失败测试**

把 `variation.service.test.ts` 第 103-119 行那条测试整体替换为：

```ts
  it('组装题面：errorBookId=original_error_item_id，options parseOptions，带出出处/题号且绝不下发 answer/explanation', async () => {
    const h = harness({ questions: [makeQuestion({ source: '2025 海淀期中', question_no: 26 })] });
    const r = await h.service.listPending(STUDENT_ID);
    expect(r.variations).toHaveLength(1);
    const v = r.variations[0];
    expect(v).toEqual({
      variationId: VARIATION_ID,
      questionId: QUESTION_ID,
      errorBookId: ERROR_ITEM_ID,
      text: '变式题面',
      type: 'choice',
      options: [{ label: 'A', text: '1' }, { label: 'B', text: '2' }],
      difficulty: 1,
      source: '2025 海淀期中',
      questionNo: 26,
    });
    expect(JSON.stringify(r)).not.toContain('"answer"');
    expect(JSON.stringify(r)).not.toContain('explanation');
  });
```

（`harness()` 接受 `over.questions`（`variation.service.test.ts:62-80`），`makeQuestion` 的第 4 参数是 `Record<string, unknown>`（`:34-50`），所以上面的覆盖写法直接可用。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/training/variation.service.test.ts`
Expected: FAIL，`v` 缺少 `source`/`questionNo`，`toEqual` 不匹配。

- [ ] **Step 3: 实现最小修改**

`variation.service.ts` 的 `VariationItemDto` 改为：

```ts
export interface VariationItemDto {
  /** variation_questions.id —— 与 questionId 分开：落定 CAS 用它。 */
  variationId: number;
  questionId: number;
  errorBookId: number;
  text: string;
  type: string;
  options: Array<{ label: string; text: string }> | null;
  difficulty: number;
  /** 题目出处（questions.source），2026-12-14 */
  source: string | null;
  questionNo: number | null;
}
```

`listPending` 的 map（第 81-93 行）改为：

```ts
    const variations = pending.map((p) => {
      const q = byId.get(p.question_id)!;
      return {
        variationId: p.id,
        questionId: q.id,
        errorBookId: p.original_error_item_id,
        text: q.content,
        type: q.type,
        // parseOptions 而非裸 JSON.parse：坏 JSON/非数组一律 null（否则作答页整页 500）
        options: parseOptions(q.options) as Array<{ label: string; text: string }> | null,
        difficulty: p.difficulty,
        source: q.source ?? null,
        questionNo: q.question_no ?? null,
      };
    });
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/modules/training/variation.service.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/modules/training/variation.service.ts apps/server/src/modules/training/variation.service.test.ts
git commit -m "feat: 变式练习接口返回题目出处与试卷题号"
```

---

### Task 7: 变式练习作答页显示来源

**Files:**
- Modify: `apps/web/src/services/api.ts:1936-1944`
- Modify: `apps/web/src/pages/student/training/VariationRunPage.tsx:111-124`
- Test: `apps/web/src/pages/student/training/VariationRunPage.test.tsx:86-94`

**Interfaces:**
- Consumes: Task 6 的 `source`/`questionNo`，Task 1 的 `variation → 变式练习` 标签。
- Produces: 变式练习作答页与打印出现来源行。

- [ ] **Step 1: 写失败测试**

在 `VariationRunPage.test.tsx` 的 describe 内追加：

```ts
  it('变式题显示来源标签与试卷题号', async () => {
    getTrainingVariations.mockResolvedValue({ variations: [
      { ...VAR_A, source: 'variation', questionNo: 12 },
    ] });
    renderPage();
    const line = await screen.findByTestId('question-source');
    expect(line).toHaveTextContent('来源：变式练习');
    expect(line).toHaveTextContent('试卷第 12 题');
  });
```

（`VAR_A` 是文件第 77 行已有夹具。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/VariationRunPage.test.tsx`
Expected: FAIL，`findByTestId('question-source')` 超时。

- [ ] **Step 3: 实现最小修改**

`api.ts` 的 `TrainingVariationItem` 改为：

```ts
export interface TrainingVariationItem {
  variationId: number;
  questionId: number;
  errorBookId: number;
  text: string;
  type: string;
  options: Array<{ label: string; text: string }> | null;
  difficulty: number;
  /** 题目出处（questions.source），2026-12-14 */
  source?: string | null;
  questionNo?: number | null;
}
```

`VariationRunPage.tsx` 第 114-121 行的 map 改为：

```ts
        ? data.map((v) => ({
            n: String(v.variationId),
            // 题面 id 对判题/提交接口是 questionId；n 只作 runner 内部 key，
            // 提交时用 data 里的映射反查（见 handleSubmit）
            text: v.text,
            type: v.type,
            options: v.options ?? undefined,
            source: v.source ?? undefined,
            questionNo: v.questionNo ?? undefined,
          }))
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/VariationRunPage.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/services/api.ts apps/web/src/pages/student/training/VariationRunPage.tsx apps/web/src/pages/student/training/VariationRunPage.test.tsx
git commit -m "feat: 变式练习作答页显示题目来源"
```

---

### Task 8: 练习记录重做/同类型接口带出出处与题号

**Files:**
- Modify: `apps/server/src/database/repositories/questions.repo.ts:192-199,873-881`
- Modify: `apps/server/src/modules/training/history-practice.service.ts:18-25,204-211,251-263`
- Test: `apps/server/src/modules/training/history-practice.service.test.ts:33-43`
- Test: `apps/server/src/database/repositories/questions.repo.test.ts`（追加）

**Interfaces:**
- Consumes: `PAPER_QUESTION_NO_SQL`（同文件）。
- Produces: `HistoryRunQuestion` 新增 `source`/`questionNo`。前端 `TargetedPracticeQuestion` 已有同名字段、`PracticeHistoryDetailPage` 原样透传 sessionStorage，故**前端无需改动**，来源行自动出现。

- [ ] **Step 1: 写失败测试**

把 `history-practice.service.test.ts` 第 33-43 行那条测试整体替换为：

```ts
describe('HistoryPracticeService.loadRedoQuestion', () => {
  it('返回白名单字段（含出处/题号），不含答案', async () => {
    const { svc } = make();
    const q = await svc.loadRedoQuestion(100);
    expect(q).toEqual({
      questionId: 100, text: '题干', type: 'choice',
      options: [{ label: 'A', text: '1' }], materialText: null, materialUrl: null,
      source: '2025 海淀期中', questionNo: 26,
    });
    expect(q).not.toHaveProperty('answer');
    expect(q).not.toHaveProperty('explanation');
  });
});
```

并让该测试的 `mkQ()` 夹具（文件第 6-10 行）带上出处：把 `mkQ` 改为：

```ts
const mkQ = (over: any = {}) => ({
  id: 100, subject_id: 1, type: 'choice', difficulty: 2, content: '题干',
  options: '[{"label":"A","text":"1"}]', answer: 'A', explanation: '解析',
  material_text: null, is_active: 1, source: '2025 海淀期中', question_no: 26, ...over,
});
```

在 `questions.repo.test.ts` 追加：

```ts
describe('QuestionsRepository 的出处字段查询', () => {
  it('findById 带别名 q 与题号', async () => {
    const pool = mockPool([]);
    const repo = new QuestionsRepository(pool as any);
    await repo.findById(100);
    const [sql] = pool.execute.mock.calls[0];
    expect(sql).toContain('FROM questions q');
    expect(sql).toContain('AS question_no');
  });

  it('findRandomByKpTypeDifficulty 增列题号且继续走 pool.query', async () => {
    const pool = mockPool([]);
    const repo = new QuestionsRepository(pool as any);
    await repo.findRandomByKpTypeDifficulty(7, 1, 3, 'choice', [2], 5, []);
    expect(pool.execute).not.toHaveBeenCalled();
    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain('AS question_no');
    expect(sql).toContain('LIMIT ?');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/training/history-practice.service.test.ts src/database/repositories/questions.repo.test.ts`
Expected: FAIL（`q` 缺 `source`/`questionNo`；SQL 不含 `AS question_no`）。

- [ ] **Step 3: 实现最小修改**

`questions.repo.ts` 的 `findById` 改为：

```ts
  async findById(id: number): Promise<QuestionRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT q.*, ${PAPER_QUESTION_NO_SQL} AS question_no FROM questions q
        WHERE q.id = ? AND q.is_active = 1`,
      [id],
    );
    return (rows[0] as QuestionRow) ?? null;
  }
```

`findRandomByKpTypeDifficulty` 第 873 行的 SELECT 改为（其余行、参数、`pool.query` 一律不动）：

```ts
    const sql = `SELECT q.*, ${PAPER_QUESTION_NO_SQL} AS question_no FROM questions q
```

`history-practice.service.ts` 的 `HistoryRunQuestion` 改为：

```ts
export interface HistoryRunQuestion {
  questionId: number;
  text: string;
  type: string;
  options: unknown[] | null;
  materialText: string | null;
  materialUrl: string | null;
  /** 题目出处（questions.source），2026-12-14 */
  source: string | null;
  questionNo: number | null;
}
```

`toRunQuestion` 改为：

```ts
  private toRunQuestion(q: {
    id: number; content: string; type: string; options: string | null;
    material_text: string | null; material_url: string | null;
    source?: string | null; question_no?: number | null;
  }): HistoryRunQuestion {
    return {
      questionId: q.id,
      text: q.content,
      type: q.type,
      options: parseOptions(q.options),
      materialText: q.material_text ?? null,
      materialUrl: q.material_url ?? null,
      source: q.source ?? null,
      questionNo: q.question_no ?? null,
    };
  }
```

第 204-211 行 AI 生成题的 literal 补两个字段：

```ts
          selected.push({
            questionId: id,
            text: v.content,
            type: seed.type,
            options,
            materialText: null,
            materialUrl: null,
            source: 'history_practice',
            questionNo: null,
          });
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/modules/training/history-practice.service.test.ts src/database/repositories/questions.repo.test.ts`
Expected: PASS；特别确认 `similar` 路径里其余构造 `HistoryRunQuestion` 的单测若用 `toEqual` 全等断言，按新字段补齐期望值（不得改白名单语义：仍不含 answer/explanation）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/database/repositories/questions.repo.ts apps/server/src/database/repositories/questions.repo.test.ts apps/server/src/modules/training/history-practice.service.ts apps/server/src/modules/training/history-practice.service.test.ts
git commit -m "feat: 练习记录重做/同类型接口返回题目出处与试卷题号"
```

---

### Task 9: 试卷分段练习接口带出题目出处

**Files:**
- Modify: `apps/server/src/database/repositories/paper-practice.repo.ts:56-69`
- Modify: `apps/server/src/modules/training/paper-practice.logic.ts:1-12`
- Modify: `apps/server/src/modules/training/dto/paper-practice.dto.ts:6-16`
- Modify: `apps/server/src/modules/training/paper-practice.service.ts:65-77`
- Test: `apps/server/src/database/repositories/paper-practice.repo.test.ts:12-24`
- Test: `apps/server/src/modules/training/paper-practice.service.test.ts:5-19,63-92`

**Interfaces:**
- Consumes: 无新增 SQL 推导；`pq.question_no` 为权威题号。
- Produces: `GET /api/training/paper-practice/sessions/:id` 每题新增 `source`；Task 10 消费。

- [ ] **Step 1: 写失败测试**

在 `paper-practice.repo.test.ts` 追加：

```ts
  it('findPaperQuestions 带出题目出处', async () => {
    const pool = mockPool();
    pool.execute.mockResolvedValueOnce([[]]);
    const repo = new PaperPracticeRepository(pool);
    await repo.findPaperQuestions(12);
    expect(String(pool.execute.mock.calls[0][0])).toContain('q.source AS source');
  });
```

在 `paper-practice.service.test.ts` 把 `question()` 夹具（第 5-19 行）改为：

```ts
function question(overrides: Partial<PaperPracticeQuestionRow> = {}): PaperPracticeQuestionRow {
  return {
    questionId: 1,
    questionNo: 1,
    subNo: 0,
    text: '题干',
    type: 'choice',
    options: null,
    materialText: null,
    materialUrl: null,
    subjectId: 1,
    hasAnswer: 1,
    source: '2025 海淀一模',
    ...overrides,
  };
}
```

并在 describe 内追加：

```ts
  it('session DTO 带出题目出处', async () => {
    const { service, repo } = makeService();
    const started = await service.start(7, { paperId: 12, batchSize: 2 });
    repo.findSessionByIdOwned.mockResolvedValue({
      id: 88,
      session_uid: 'paper-practice:7:12:1',
      student_id: 7,
      subject_id: 1,
      module: 'math_paper_practice',
      title: '分段练习：2025 海淀一模',
      question_count: 3,
      paper_id: 12,
      paper_batch_size: 2,
      started_at: new Date(),
      completed_at: null,
    });
    const state = await service.getSession(7, started.sessionId);
    expect(state.questions[0]).toMatchObject({ source: '2025 海淀一模' });
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/database/repositories/paper-practice.repo.test.ts src/modules/training/paper-practice.service.test.ts`
Expected: FAIL（SQL 不含 `q.source AS source`；TS 报 `source` 不在 `PaperPracticeQuestionRow` 上）。

- [ ] **Step 3: 实现最小修改**

`paper-practice.repo.ts` 的 SELECT 第 58-61 行改为：

```ts
      `SELECT q.id AS questionId, pq.question_no AS questionNo, q.content AS text, q.type,
              q.options, q.material_text AS materialText, q.material_url AS materialUrl,
              q.sub_no AS subNo, q.subject_id AS subjectId, q.source AS source,
              (q.answer IS NOT NULL AND TRIM(q.answer) <> '') AS hasAnswer
```

`paper-practice.logic.ts` 的 `PaperPracticeQuestionRow` 改为：

```ts
export interface PaperPracticeQuestionRow {
  questionId: number;
  questionNo: number;
  subNo: number;
  text: string;
  type: string;
  options: string | null;
  materialText: string | null;
  materialUrl: string | null;
  subjectId: number;
  hasAnswer: number;
  source: string | null;
}
```

`dto/paper-practice.dto.ts` 的 `PaperPracticeQuestionDto` 改为：

```ts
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
  source: string | null;
}
```

`paper-practice.service.ts` 的 `questionDto` 改为：

```ts
function questionDto(groupQuestions: PaperQuestionGroup['questions']): PaperPracticeQuestionDto[] {
  return groupQuestions.map((q) => ({
    questionId: Number(q.questionId),
    questionNo: Number(q.questionNo),
    subNo: Number(q.subNo),
    text: q.text,
    type: q.type,
    options: parseOptions(q.options),
    materialText: q.materialText,
    materialUrl: q.materialUrl,
    materialPosition: materialPositionFor(q.subjectId),
    source: q.source,
  }));
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/database/repositories/paper-practice.repo.test.ts src/modules/training/paper-practice.service.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/database/repositories/paper-practice.repo.ts apps/server/src/database/repositories/paper-practice.repo.test.ts apps/server/src/modules/training/paper-practice.logic.ts apps/server/src/modules/training/dto/paper-practice.dto.ts apps/server/src/modules/training/paper-practice.service.ts apps/server/src/modules/training/paper-practice.service.test.ts
git commit -m "feat: 试卷分段练习接口返回题目出处"
```

---

### Task 10: 试卷分段练习作答页显示来源

**Files:**
- Modify: `apps/web/src/services/api.ts:2671`
- Modify: `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx:192-205`
- Test: `apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx:159-183`

**Interfaces:**
- Consumes: Task 9 的 `source`，页面已有的 `questionNo`/`subNo`。
- Produces: 作答页出现来源行；该页没有 `PrintPreview`，不需要打印断言。

- [ ] **Step 1: 写失败测试**

在 `PaperPracticeRunPage.test.tsx` 的 describe 内追加：

```ts
  it('逐题显示来源与卷内题号', async () => {
    getSessionMock.mockResolvedValue(session({
      questions: [question({ source: '2025 海淀一模', questionNo: 26, subNo: 1 })],
    }));
    renderPage();
    const line = await screen.findByTestId('question-source');
    expect(line).toHaveTextContent('来源：2025 海淀一模');
    expect(line).toHaveTextContent('试卷第 26 题(1)');
  });
```

（`question()` 是文件第 57-87 行夹具，返回 `PaperPracticeQuestion`。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/PaperPracticeRunPage.test.tsx`
Expected: FAIL，`findByTestId('question-source')` 超时。

- [ ] **Step 3: 实现最小修改**

`api.ts` 第 2671 行改为（不要改 `ExamQuestion`）：

```ts
export type PaperPracticeQuestion = ExamQuestion & { source?: string | null };
```

`PaperPracticeRunPage.tsx` 第 193-203 行的 map 增加一行：

```ts
      source: q.source ?? undefined,
```

改完后的完整 map：

```ts
  const questions = useMemo<RunnerQuestion[]>(
    () => (session?.questions ?? []).map((q) => ({
      n: String(q.questionId),
      text: q.text,
      type: q.type,
      options: normalizeOptions(q.options),
      material: q.materialText,
      materialUrl: q.materialUrl,
      materialPosition: q.materialPosition ?? null,
      questionNo: q.questionNo,
      subNo: q.subNo,
      source: q.source ?? undefined,
    })),
    [session],
  );
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/PaperPracticeRunPage.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/services/api.ts apps/web/src/pages/student/training/PaperPracticeRunPage.tsx apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx
git commit -m "feat: 试卷分段练习作答页显示题目来源"
```

---

### Task 11: 全量回归与数据缺口核对

**Files:** 无新增代码；只跑验证与（如有必要）修复。

**Interfaces:**
- Consumes: 前 10 个任务的全部产出。
- Produces: 验收结论；若发现双空题则登记为数据缺口，不静默放过。

- [ ] **Step 1: 后端全量测试**

Run: `cd apps/server && npm test`
Expected: 全绿。重点看 `PAPER_QUESTION_NO_SQL` 相关、`history-practice.service.test.ts`、`paper-practice.service.test.ts` 没有因新增字段破坏全等断言。

- [ ] **Step 2: 前端全量测试**

Run: `cd apps/web && npm test`
Expected: 全绿。重点看 `QuestionRunner.test.tsx:1133-1154` 的来源行回归、四个页面新增断言。

- [ ] **Step 3: 数据缺口核对（只读）**

Run:

```bash
mysql -h127.0.0.1 -uai_k12 -pai_k12 ai_k12 -e "SELECT COUNT(*) AS missing_source FROM questions WHERE is_active = 1 AND (source IS NULL OR source = '');"
```

Expected: `missing_source = 0`。若大于 0，把这些题号登记为数据缺口并告知用户，不要改代码造占位文案；四页仍按「两者都为空 → 不渲染」执行。

- [ ] **Step 4: 人工冒烟（一条命令起服务后按页面顺序看）**

用 `node dist/main.js` 起后端、`npm run dev` 起前端（两者按项目既有方式），依次打开：数学错题重练 → 补偿/变式练习 → 练习记录「重做」→ 试卷分段练习，确认每题题干下方都有「来源：…」；再打开真题考试确认仍只有整卷标题、没有逐题来源。

- [ ] **Step 5: 收尾提交（仅当上一步修了东西）**

```bash
git status --short
```

若有修改则 `git add` 对应文件并 `git commit -m "fix: 来源显示回归修复"`；无修改则不提交。
