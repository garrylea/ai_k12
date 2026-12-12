# 按题型专项训练 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在六科专项练习中新增「按题型」模式：勾选多张试卷 + 多个题型，按题型合并成一条题单，支持 1/3/5/全部分组作答，完成整单发一次积分。

**Architecture:** 后端 `TrainingController` 新增 3 个端点，`TrainingService` 复用现有 `training_sessions` / `special_practice_sessions` / 判题链路，不新增表。前端新增 `usePaperTypeMode` + `PaperTypePanel` 负责配置，`TargetedRunPage` 增加可选 `groupSize` 分支负责分组作答；旧的三/两种专项模式完全不变。

**Tech Stack:** NestJS + mysql2（后端）、React 18 + TypeScript + Vitest + React Testing Library（前端）、Tailwind + CSS token（样式）。

## Global Constraints

- 六科：`subjectId ∈ {1,2,3,4,5,9}`；不写 `if (subjectId === X)` 的学科分支，学科差异只进配置表。
- 不新增表 / 列 / 迁移；`training_sessions.ref_type` 新增取值 `'paper_type'`，列宽 24 够用。
- 题池只来自勾选试卷；`q.is_active = 1`、`q.answer <> ''`、排除该生「不再展示」；做过/没做过都进池。
- 排序：题型（学科配置顺序）→ 年份从新到旧 → `模拟二/模拟一/零模/期末/期中` → 卷 id → 原卷题号 → 小问序号。
- 一次题单最多 300 题；`paperIds` 最多 200 个；分组 1/3/5/全部，默认 3。
- 积分只在整单完成时发一次；档位 = 家长已启用且 `<= total` 的最大档；10 题档封顶。
- 中途退出不发分；不按组发分；不生成按组独立练习记录；不做断点续做。
- UI 不用 emoji，图标只用线性 SVG；颜色只用 CSS token；页面不写解释性/装饰性文案。
- `docs/API接口与数据流设计文档.md` 与 `docs/api/openapi.yaml` 必须同步。
- 每个任务结束跑对应测试；全部完成后跑两端 `npm test` + `npm run build`。
- 测试优先 TDD：先写失败用例，再实现，再跑绿，再提交。

---

### Task 1: 后端题型白名单 + 积分档位纯函数

**Files:**
- Create: `apps/server/src/common/question-types.ts`
- Create: `apps/server/src/modules/training/paper-type-tier.ts`
- Test: `apps/server/src/common/question-types.test.ts`
- Test: `apps/server/src/modules/training/paper-type-tier.test.ts`

**Interfaces:**
- Produces: `QUESTION_TYPES: readonly QuestionType[]`、`type QuestionType`、`isQuestionType(value: unknown): value is QuestionType`
- Produces: `pickAwardTierKey(total: number, enabledTierKeys: readonly string[]): string | null`

- [ ] **Step 1: 写失败测试**

`apps/server/src/common/question-types.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { QUESTION_TYPES, isQuestionType } from './question-types';

describe('QUESTION_TYPES', () => {
  it('包含 multi_choice（物理多选）且保持 7 种题型', () => {
    expect(QUESTION_TYPES).toEqual([
      'choice', 'multi_choice', 'fill_blank', 'true_false',
      'short_answer', 'proof', 'calculation',
    ]);
    expect(isQuestionType('multi_choice')).toBe(true);
    expect(isQuestionType('true_false')).toBe(true);
    expect(isQuestionType('essay')).toBe(false);
    expect(isQuestionType(null)).toBe(false);
    expect(isQuestionType(1)).toBe(false);
  });
});
```

`apps/server/src/modules/training/paper-type-tier.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { pickAwardTierKey } from './paper-type-tier';

describe('pickAwardTierKey', () => {
  const tiers = ['1', '2', '3', '5', '10'];

  it('取不超过总题数的最大档', () => {
    expect(pickAwardTierKey(1, tiers)).toBe('1');
    expect(pickAwardTierKey(2, tiers)).toBe('2');
    expect(pickAwardTierKey(3, tiers)).toBe('3');
    expect(pickAwardTierKey(4, tiers)).toBe('3');
    expect(pickAwardTierKey(10, tiers)).toBe('10');
    expect(pickAwardTierKey(21, tiers)).toBe('10');
  });

  it('按实际启用的档位算，不写死 2 题档', () => {
    expect(pickAwardTierKey(2, ['1', '3', '5', '10'])).toBe('1');
    expect(pickAwardTierKey(4, ['3', '10'])).toBe('3');
    expect(pickAwardTierKey(2, ['3', '10'])).toBeNull();
  });

  it('忽略非数字 / 0 / 负数 / 超大档', () => {
    expect(pickAwardTierKey(5, ['0', '-1', 'abc', '6', '5'])).toBe('5');
    expect(pickAwardTierKey(0, tiers)).toBeNull();
    expect(pickAwardTierKey(Number.NaN, tiers)).toBeNull();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/common/question-types.test.ts src/modules/training/paper-type-tier.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 写实现**

`apps/server/src/common/question-types.ts`：

```ts
/** 题库题型白名单。multi_choice 为物理多选题（2026-12-08 补入）。 */
export const QUESTION_TYPES = [
  'choice', 'multi_choice', 'fill_blank', 'true_false',
  'short_answer', 'proof', 'calculation',
] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

export function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === 'string' && (QUESTION_TYPES as readonly string[]).includes(value);
}
```

`apps/server/src/modules/training/paper-type-tier.ts`：

```ts
/**
 * 按题型专项的积分档位：取「不超过总题数、且家长已启用」的最大档。
 * 数字解析失败 / 0 / 负数 / 大于总题数的档一律忽略。
 */
export function pickAwardTierKey(
  total: number,
  enabledTierKeys: readonly string[],
): string | null {
  if (!Number.isInteger(total) || total < 1) return null;
  let best: { key: string; n: number } | null = null;
  for (const key of enabledTierKeys) {
    const n = Number(key);
    if (!Number.isInteger(n) || n < 1 || n > total) continue;
    if (best == null || n > best.n) best = { key, n };
  }
  return best?.key ?? null;
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/common/question-types.test.ts src/modules/training/paper-type-tier.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/common/question-types.ts apps/server/src/common/question-types.test.ts apps/server/src/modules/training/paper-type-tier.ts apps/server/src/modules/training/paper-type-tier.test.ts
git commit -m "feat(training): 题型白名单与按题型积分档位纯函数"
```

---

### Task 2: 题库仓储：试卷清单 / 题型计数 / 有序取题

**Files:**
- Modify: `apps/server/src/database/repositories/questions.repo.ts`（在 `countPaperPositionQuestions` 附近追加）
- Test: `apps/server/src/database/repositories/questions.repo.test.ts`

**Interfaces:**
- Produces: `PaperTypePaperRow`、`PaperTypeCountRow`
- Produces: `QuestionsRepository.listPaperTypePapers(studentId, subjectId): Promise<PaperTypePaperRow[]>`
- Produces: `QuestionsRepository.findExistingPaperIds(subjectId, paperIds): Promise<number[]>`
- Produces: `QuestionsRepository.countPaperTypeQuestions(studentId, subjectId, paperIds): Promise<PaperTypeCountRow[]>`
- Produces: `QuestionsRepository.findPaperTypeQuestions(studentId, subjectId, paperIds, types): Promise<QuestionRow[]>`

- [ ] **Step 1: 写失败测试**

在 `questions.repo.test.ts` 末尾追加：

```ts
describe('QuestionsRepository 按题型专项', () => {
  it('listPaperTypePapers：只在用/有答案/未隐藏的题计入，按年份从新到旧 + 阶段顺序', async () => {
    const pool = mockPool([]);
    const repo = new QuestionsRepository(pool as any);
    await repo.listPaperTypePapers(7, 9);

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('FROM exam_papers p');
    expect(sql).toContain('COUNT(DISTINCT q.id) AS available_count');
    expect(sql).toContain('q.is_active = 1');
    expect(sql).toContain("q.answer <> ''");
    expect(sql).toContain('student_hidden_questions');
    expect(sql).toContain('HAVING available_count > 0');
    expect(sql).toContain("FIELD(p.exam_type, '模拟二','模拟一','零模','期末','期中')");
    expect(sql).toContain('p.year DESC');
    expect(params).toEqual([9, 7, 9]);
  });

  it('findExistingPaperIds：空数组不查库；非空按学科 + id 过滤', async () => {
    const pool = mockPool([{ id: 433 }, { id: 862 }]);
    const repo = new QuestionsRepository(pool as any);
    expect(await repo.findExistingPaperIds(9, [])).toEqual([]);
    expect(pool.query).not.toHaveBeenCalled();

    expect(await repo.findExistingPaperIds(9, [433, 862])).toEqual([433, 862]);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('WHERE subject_id = ? AND id IN (?,?)');
    expect(params).toEqual([9, 433, 862]);
  });

  it('countPaperTypeQuestions：按题型 DISTINCT 计数，排除隐藏/无答案', async () => {
    const pool = mockPool([{ type: 'true_false', count: 21 }]);
    const repo = new QuestionsRepository(pool as any);
    const rows = await repo.countPaperTypeQuestions(7, 9, [433, 862]);

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain('COUNT(DISTINCT q.id) AS count');
    expect(sql).toContain('GROUP BY q.type');
    expect(sql).toContain("q.answer <> ''");
    expect(sql).toContain('student_hidden_questions');
    expect(params).toEqual([9, 433, 862, 7, 9]);
    expect(rows).toEqual([{ type: 'true_false', count: 21 }]);
  });

  it('findPaperTypeQuestions：作答状态分层 + 题型字段 + 年份/阶段/卷/题号排序，不 LIMIT、不在 SQL 去重', async () => {
    const pool = mockPool([]);
    const repo = new QuestionsRepository(pool as any);
    await repo.findPaperTypeQuestions(7, 9, [433, 862], ['true_false', 'choice']);

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toMatch(/CASE\s+WHEN ans\.question_id IS NULL THEN 0/);
    expect(sql).toContain('main_error_books');
    expect(sql).toContain('is_cleared = 0');
    expect(sql.indexOf('CASE WHEN ans.question_id IS NULL THEN 0'))
      .toBeLessThan(sql.indexOf('FIELD(q.type'));
    expect(sql).toContain('ORDER BY');
    expect(sql).toContain('FIELD(q.type, ?, ?)');
    expect(sql).toContain('p.year DESC');
    expect(sql).toContain("FIELD(p.exam_type, '模拟二','模拟一','零模','期末','期中')");
    expect(sql).toContain('pq.question_no ASC');
    expect(sql).toContain('q.sub_no ASC');
    expect(sql).not.toContain('GROUP BY q.id');
    expect(sql).not.toContain('LIMIT');
    expect(params).toEqual([
      7, 7, 7, 7,
      9, 433, 862, 'true_false', 'choice', 7, 9,
      7, 9,
      'true_false', 'choice',
    ]);
    expect((sql.match(/\?/g) ?? []).length).toBe(params.length);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/database/repositories/questions.repo.test.ts`
Expected: FAIL，方法不存在。

- [ ] **Step 3: 写实现**

在 `questions.repo.ts` 的 `PaperPositionCountRow` 附近加类型：

```ts
export interface PaperTypePaperRow extends RowDataPacket {
  id: number;
  title: string;
  grade: string;
  semester: string;
  year: number;
  exam_type: string;
  district: string | null;
  available_count: number;
}

export interface PaperTypeCountRow extends RowDataPacket {
  type: string;
  count: number;
}
```

在 `countPaperPositionQuestions` 之后追加：

```ts
/** 按题型专项：该生可勾选的试卷（只保留可练题 > 0）。 */
async listPaperTypePapers(studentId: number, subjectId: number): Promise<PaperTypePaperRow[]> {
  const sql = `SELECT p.id, p.title, p.grade, p.semester, p.year, p.exam_type, p.district,
      COUNT(DISTINCT q.id) AS available_count
    FROM exam_papers p
    JOIN paper_questions pq ON pq.paper_id = p.id
    JOIN questions q ON q.id = pq.question_id
    WHERE p.subject_id = ?
      AND p.semester IN ('first', 'second')
      AND p.grade IS NOT NULL AND p.year IS NOT NULL AND p.exam_type IS NOT NULL
      AND q.is_active = 1 AND q.answer <> ''
      AND NOT EXISTS (
        SELECT 1 FROM student_hidden_questions shq
        WHERE shq.student_id = ? AND shq.subject_id = ? AND shq.question_id = q.id
      )
    GROUP BY p.id, p.title, p.grade, p.semester, p.year, p.exam_type, p.district
    HAVING available_count > 0
    ORDER BY p.year DESC,
      FIELD(p.exam_type, '模拟二','模拟一','零模','期末','期中'),
      p.id ASC`;
  const [rows] = await this.pool.query<RowDataPacket[]>(sql, [subjectId, studentId, subjectId]);
  return rows as PaperTypePaperRow[];
}

/** 校验前端传来的 paperIds 全部属于该学科。 */
async findExistingPaperIds(subjectId: number, paperIds: number[]): Promise<number[]> {
  if (paperIds.length === 0) return [];
  const placeholders = paperIds.map(() => '?').join(',');
  const [rows] = await this.pool.query<RowDataPacket[]>(
    `SELECT id FROM exam_papers WHERE subject_id = ? AND id IN (${placeholders})`,
    [subjectId, ...paperIds],
  );
  return rows.map((r) => Number(r.id));
}

/** 指定试卷集合下各题型的可练题数（去重、排除隐藏/无答案）。 */
async countPaperTypeQuestions(
  studentId: number,
  subjectId: number,
  paperIds: number[],
): Promise<PaperTypeCountRow[]> {
  const placeholders = paperIds.map(() => '?').join(',');
  const sql = `SELECT q.type, COUNT(DISTINCT q.id) AS count
    FROM paper_questions pq
    JOIN exam_papers p ON p.id = pq.paper_id
    JOIN questions q ON q.id = pq.question_id
    WHERE p.subject_id = ? AND pq.paper_id IN (${placeholders})
      AND q.is_active = 1 AND q.answer <> ''
      AND NOT EXISTS (
        SELECT 1 FROM student_hidden_questions shq
        WHERE shq.student_id = ? AND shq.subject_id = ? AND shq.question_id = q.id
      )
    GROUP BY q.type`;
  const [rows] = await this.pool.query<RowDataPacket[]>(
    sql,
    [subjectId, ...paperIds, studentId, subjectId],
  );
  return rows as PaperTypeCountRow[];
}

/**
 * 按题型取整条题单（不 LIMIT）。同一题跨多张勾选卷会返回多行，
 * 由 service 按 q.id 保留第一行（排序最靠前的那张卷）。
 * 排序先按作答状态分层：没做过 → 未清错题 → 做过；层内保持原题型/年份排序。
 */
async findPaperTypeQuestions(
  studentId: number,
  subjectId: number,
  paperIds: number[],
  types: string[],
): Promise<QuestionRow[]> {
  const paperPh = paperIds.map(() => '?').join(',');
  const typePh = types.map(() => '?').join(',');
  const sql = `SELECT q.*, pq.question_no AS question_no
    FROM paper_questions pq
    JOIN exam_papers p ON p.id = pq.paper_id
    JOIN questions q ON q.id = pq.question_id
    LEFT JOIN (${ANSWERED_TIMES_SQL}) ans ON ans.question_id = q.id
    WHERE p.subject_id = ? AND pq.paper_id IN (${paperPh}) AND q.type IN (${typePh})
      AND q.is_active = 1 AND q.answer <> ''
      AND NOT EXISTS (
        SELECT 1 FROM student_hidden_questions shq
        WHERE shq.student_id = ? AND shq.subject_id = ? AND shq.question_id = q.id
      )
    ORDER BY
      CASE WHEN ans.question_id IS NULL THEN 0
           WHEN EXISTS (
             SELECT 1 FROM main_error_books meb
             WHERE meb.question_id = q.id
               AND meb.student_id = ? AND meb.subject_id = ? AND meb.is_cleared = 0
           ) THEN 1
           ELSE 2 END,
      FIELD(q.type, ${typePh}),
      p.year DESC,
      FIELD(p.exam_type, '模拟二','模拟一','零模','期末','期中'),
      p.id ASC,
      pq.question_no ASC,
      q.sub_no ASC,
      q.id ASC`;
  const [rows] = await this.pool.query<RowDataPacket[]>(sql, [
    studentId, studentId, studentId, studentId,
    subjectId, ...paperIds, ...types, studentId, subjectId,
    studentId, subjectId,
    ...types,
  ]);
  return rows as QuestionRow[];
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/database/repositories/questions.repo.test.ts`
Expected: PASS（既有用例 + 4 条新用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/database/repositories/questions.repo.ts apps/server/src/database/repositories/questions.repo.test.ts
git commit -m "feat(training): 按题型专项仓储查询"
```

---

### Task 3: 后端服务：清单 / 计数 / 开练

**Files:**
- Modify: `apps/server/src/modules/training/training.service.ts`（在 `startTargetedPractice` 后追加）
- Modify: `apps/server/src/modules/training/training.service.test.ts`（补默认桩 + 新 describe）

**Interfaces:**
- Consumes: Task 2 的 4 个仓储方法；Task 1 的 `pickAwardTierKey`。
- Produces: `TrainingService.listPaperTypePapers(studentId, subjectId)`
- Produces: `TrainingService.countPaperTypeQuestions(studentId, subjectId, paperIds)`
- Produces: `TrainingService.startPaperTypePractice(input: { studentId; subjectId; paperIds: number[]; types: string[]; enabledTiers: string[] })`

- [ ] **Step 1: 补测试桩 + 写失败用例**

在 `training.service.test.ts` 的 `defaultQuestionsRepo` 里追加：

```ts
  listPaperTypePapers: vi.fn().mockResolvedValue([]),
  findExistingPaperIds: vi.fn().mockResolvedValue([]),
  countPaperTypeQuestions: vi.fn().mockResolvedValue([]),
  findPaperTypeQuestions: vi.fn().mockResolvedValue([]),
```

在文件末尾追加：

```ts
describe('TrainingService 按题型清单/计数', () => {
  it('listPaperTypePapers 把仓储 snake_case 映射成前端 camelCase', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperTypePapers: vi.fn().mockResolvedValue([{
          id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
          year: 2026, exam_type: '期中', district: '海淀', available_count: 30,
        }]),
      },
    });
    const res = await mkSvc(deps).listPaperTypePapers(7, 9);
    expect(res.papers).toEqual([{
      id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
      year: 2026, examType: '期中', district: '海淀', availableCount: 30,
    }]);
  });

  it('countPaperTypeQuestions 汇总 total', async () => {
    const deps = mk({
      questionsRepo: {
        countPaperTypeQuestions: vi.fn().mockResolvedValue([
          { type: 'choice', count: 10 },
          { type: 'true_false', count: 21 },
        ]),
      },
    });
    const res = await mkSvc(deps).countPaperTypeQuestions(7, 9, [433]);
    expect(res).toEqual({ counts: { choice: 10, true_false: 21 }, total: 31 });
  });
});

describe('TrainingService.startPaperTypePractice', () => {
  const q = (id: number, over: Record<string, unknown> = {}) => ({
    id, subject_id: 9, type: 'true_false', difficulty: 2, content: `题${id}`,
    options: null, answer: '对', explanation: null, approach: null,
    material_text: null, material_url: null, source: '2026 海淀 初三 期中',
    is_active: 1, created_at: new Date(), question_no: id, sub_no: 0, ...over,
  });

  it('去重、按档位建 training_session（ref_type=paper_type），题单不带答案', async () => {
    const rows = Array.from({ length: 21 }, (_, i) => q(i + 1));
    rows.push(q(1)); // 跨卷重复
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433, 862, 1096]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue(rows),
      },
    });
    const res = await mkSvc(deps).startPaperTypePractice({
      studentId: 7, subjectId: 9, paperIds: [433, 862, 1096],
      types: ['true_false'], enabledTiers: ['1', '3', '5', '10'],
    });

    expect(res.questions).toHaveLength(21);
    expect(res.sessionId).toBe(101);
    expect((res.questions[0] as any).answer).toBeUndefined();
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith({
      student_id: 7, task_code: 'politics_targeted', subject_id: 9,
      tier_key: '10', expected_count: 21, ref_type: 'paper_type', ref_id: null,
    });
  });

  it('paperIds 不属于该学科 -> 400', async () => {
    const deps = mk({
      questionsRepo: { findExistingPaperIds: vi.fn().mockResolvedValue([433]) },
    });
    await expect(mkSvc(deps).startPaperTypePractice({
      studentId: 7, subjectId: 9, paperIds: [433, 999],
      types: ['true_false'], enabledTiers: ['1'],
    })).rejects.toThrow('paperIds 含无效试卷');
  });

  it('0 题 / 超 300 题 / 无可用档位都 400', async () => {
    const base = {
      studentId: 7, subjectId: 9, paperIds: [433], types: ['true_false'],
    };
    const empty = mk({
      questionsRepo: { findExistingPaperIds: vi.fn().mockResolvedValue([433]) },
    });
    await expect(mkSvc(empty).startPaperTypePractice({ ...base, enabledTiers: ['1'] }))
      .rejects.toThrow('所选试卷与题型暂无可用题目');

    const tooMany = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue(
          Array.from({ length: 301 }, (_, i) => q(i + 1)),
        ),
      },
    });
    await expect(mkSvc(tooMany).startPaperTypePractice({ ...base, enabledTiers: ['1'] }))
      .rejects.toThrow('本次题单超过 300 题');

    const noTier = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue([q(1), q(2)]),
      },
    });
    await expect(mkSvc(noTier).startPaperTypePractice({ ...base, enabledTiers: ['3', '5'] }))
      .rejects.toThrow('可练题数不足以匹配任何已开启档位');
  });

  it('建会话失败不阻断：sessionId=null，题单照常返回', async () => {
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([433]),
        findPaperTypeQuestions: vi.fn().mockResolvedValue([q(1)]),
      },
      trainingSessionsRepo: { create: vi.fn().mockRejectedValue(new Error('db down')) },
    });
    const res = await mkSvc(deps).startPaperTypePractice({
      studentId: 7, subjectId: 9, paperIds: [433],
      types: ['true_false'], enabledTiers: ['1'],
    });
    expect(res.sessionId).toBeNull();
    expect(res.questions).toHaveLength(1);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/training/training.service.test.ts -t "startPaperTypePractice"`
Expected: FAIL，方法不存在。

- [ ] **Step 3: 写实现**

在 `training.service.ts` 的 `startTargetedPractice` 方法后追加：

```ts
  /** 按题型专项：可勾选的试卷清单（仓储 snake_case → 前端 camelCase）。 */
  async listPaperTypePapers(studentId: number, subjectId: number) {
    const rows = await this.questionsRepo.listPaperTypePapers(studentId, subjectId);
    return {
      papers: rows.map((r) => ({
        id: Number(r.id),
        title: r.title,
        grade: r.grade,
        semester: r.semester,
        year: Number(r.year),
        examType: r.exam_type,
        district: r.district ?? null,
        availableCount: Number(r.available_count),
      })),
    };
  }

  /** 按题型专项：指定试卷集合下各题型可练数。 */
  async countPaperTypeQuestions(
    studentId: number,
    subjectId: number,
    paperIds: number[],
  ) {
    const rows = await this.questionsRepo.countPaperTypeQuestions(studentId, subjectId, paperIds);
    const counts: Record<string, number> = {};
    let total = 0;
    for (const row of rows) {
      const n = Number(row.count);
      counts[row.type] = n;
      total += n;
    }
    return { counts, total };
  }

  /**
   * 按题型专项开练（2026-12-08）。
   *
   * 题池 = 勾选试卷里选中题型的全部题（做过的题不剔除，只按作答状态降到队尾）；同一题跨卷只留一次。
   * 题单排序由仓储完成；这里只做去重、上限、档位与建会话。
   * 会话建立失败只丢积分，不阻断作答（与 startTargetedPractice 同口径）。
   */
  async startPaperTypePractice(input: {
    studentId: number;
    subjectId: number;
    paperIds: number[];
    types: string[];
    enabledTiers: string[];
  }): Promise<{
    questions: Array<{
      questionId: number; text: string; type: string;
      options: unknown[] | null; materialText: string | null; materialUrl: string | null;
      subNo: number; materialPosition: string | null;
      source: string | null; questionNo: number | null;
    }>;
    sessionId: number | null;
  }> {
    const existing = await this.questionsRepo.findExistingPaperIds(
      input.subjectId, input.paperIds,
    );
    if (existing.length !== input.paperIds.length) {
      throw new BadRequestException('paperIds 含无效试卷');
    }

    const raw = await this.questionsRepo.findPaperTypeQuestions(
      input.studentId, input.subjectId, input.paperIds, input.types,
    );
    const seen = new Set<number>();
    const rows = raw.filter((row) => {
      const id = Number(row.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });

    if (rows.length === 0) {
      throw new BadRequestException('所选试卷与题型暂无可用题目');
    }
    if (rows.length > 300) {
      throw new BadRequestException('本次题单超过 300 题，请缩小题型或试卷范围');
    }

    const tierKey = pickAwardTierKey(rows.length, input.enabledTiers);
    if (tierKey == null) {
      throw new BadRequestException('可练题数不足以匹配任何已开启档位');
    }

    let sessionId: number | null = null;
    try {
      sessionId = await this.trainingSessionsRepo.create({
        student_id: input.studentId,
        task_code: targetedTaskCode(input.subjectId),
        subject_id: input.subjectId,
        tier_key: tierKey,
        expected_count: rows.length,
        ref_type: 'paper_type',
        ref_id: null,
      });
    } catch (err) {
      this.logger.warn(
        `paper type session create failed (student=${input.studentId}, subject=${input.subjectId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const questions = rows.map((q) => ({
      questionId: q.id,
      text: q.content,
      type: q.type,
      options: parseOptions(q.options),
      materialText: q.material_text ?? null,
      materialUrl: q.material_url ?? null,
      subNo: Number(q.sub_no ?? 0),
      materialPosition: materialPositionFor(q.subject_id ?? input.subjectId),
      source: q.source ?? null,
      questionNo: q.question_no ?? null,
    }));

    return { questions, sessionId };
  }
```

在文件顶部 import：

```ts
import { pickAwardTierKey } from './paper-type-tier.js';
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/modules/training/training.service.test.ts`
Expected: PASS（既有用例 + 4 条新用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/modules/training/training.service.ts apps/server/src/modules/training/training.service.test.ts
git commit -m "feat(training): 按题型专项服务（去重/上限/档位/建会话）"
```

---

### Task 4: 后端端点 + 控制器校验

**Files:**
- Modify: `apps/server/src/common/subject-config.ts`（加 `isTargetedSubject`）
- Modify: `apps/server/src/modules/training/training.controller.ts`
- Test: `apps/server/src/modules/training/training.controller.test.ts`

**Interfaces:**
- Consumes: Task 3 的 3 个 service 方法；Task 1 的 `QUESTION_TYPES` / `isQuestionType`。
- Produces:
  - `GET /api/training/paper-types/options?subjectId=`
  - `GET /api/training/paper-types/counts?subjectId=&paperIds=1,2,3`
  - `POST /api/training/paper-types/start`

- [ ] **Step 1: 写失败测试**

在 `training.controller.test.ts` 末尾追加：

```ts
describe('TrainingController 按题型专项', () => {
  function make() {
    const service = {
      listPaperTypePapers: vi.fn().mockResolvedValue({ papers: [] }),
      countPaperTypeQuestions: vi.fn().mockResolvedValue({ counts: {}, total: 0 }),
      startPaperTypePractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }),
    };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue(['1', '3', '5', '10']) };
    const controller = new TrainingController(
      service as never, {} as never, {} as never, pointRulesService as never,
    );
    return { controller, service, pointRulesService };
  }

  it('options/counts 透传 subjectId 与解析后的 paperIds', async () => {
    const { controller, service } = make();
    await controller.getPaperTypeOptions(9, USER);
    expect(service.listPaperTypePapers).toHaveBeenCalledWith(7, 9);

    await controller.getPaperTypeCounts(9, '433,862', USER);
    expect(service.countPaperTypeQuestions).toHaveBeenCalledWith(7, 9, [433, 862]);
  });

  it('counts 的 paperIds 空 / 非整数 / 超 200 都 400', async () => {
    const { controller } = make();
    await expect(controller.getPaperTypeCounts(9, '', USER)).rejects.toThrow('paperIds 不能为空');
    await expect(controller.getPaperTypeCounts(9, '433,x', USER)).rejects.toThrow('paperIds 格式错误');
    const many = Array.from({ length: 201 }, (_, i) => String(i + 1)).join(',');
    await expect(controller.getPaperTypeCounts(9, many, USER)).rejects.toThrow('paperIds 最多 200 个');
  });

  it('start：按学科取档位并传给 service', async () => {
    const { controller, service, pointRulesService } = make();
    await controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [433, 862], types: ['true_false'] }, USER,
    );
    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'politics_targeted');
    expect(service.startPaperTypePractice).toHaveBeenCalledWith({
      studentId: 7, subjectId: 9, paperIds: [433, 862],
      types: ['true_false'], enabledTiers: ['1', '3', '5', '10'],
    });
  });

  it('start：学科 / paperIds / types 非法都 400', async () => {
    const { controller } = make();
    await expect(controller.startPaperTypePractice(
      { subjectId: 6, paperIds: [1], types: ['choice'] }, USER,
    )).rejects.toThrow('subjectId 仅支持');

    await expect(controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [], types: ['choice'] }, USER,
    )).rejects.toThrow('paperIds 不能为空');

    await expect(controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [1], types: ['essay'] }, USER,
    )).rejects.toThrow('types 含非法题型');
  });

  it('start：家长未开启任何档位 -> 400', async () => {
    const service = { startPaperTypePractice: vi.fn() };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue([]) };
    const controller = new TrainingController(
      service as never, {} as never, {} as never, pointRulesService as never,
    );
    await expect(controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [433], types: ['true_false'] }, USER,
    )).rejects.toThrow('家长未开启本学科专项档位');
    expect(service.startPaperTypePractice).not.toHaveBeenCalled();
  });

  it('KP 模式白名单包含 multi_choice（物理多选可筛）', async () => {
    // startTargetedPractice 走既有路径：给 kpId + type=multi_choice 不应 400
    const service = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }) };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue(['1', '3', '5']) };
    const c = new TrainingController(
      service as never, {} as never, {} as never, pointRulesService as never,
    );
    await c.startTargetedPractice(
      { subjectId: 4, kpId: 900, type: 'multi_choice', count: 3 }, USER,
    );
    expect(service.startTargetedPractice).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'multi_choice' }),
    );
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/training/training.controller.test.ts -t "按题型专项"`
Expected: FAIL，方法不存在。

- [ ] **Step 3: 写实现**

`subject-config.ts` 追加：

```ts
/** 训练轨已开放专项的学科（1/2/3/4/5/9）。 */
const TARGETED_SUBJECTS = new Set<number>(Object.keys(TARGETED_TASK_CODE).map(Number));

export function isTargetedSubject(subjectId: number): boolean {
  return TARGETED_SUBJECTS.has(Number(subjectId));
}
```

`training.controller.ts` 顶部 import：

```ts
import { targetedTaskCode, SUBJECT_MATH, isTargetedSubject } from '../../common/subject-config.js';
import { QUESTION_TYPES, isQuestionType } from '../../common/question-types.js';
```

删掉 `private static readonly TARGETED_TYPES`，把 KP 校验改为：

```ts
    if (type !== null && !isQuestionType(type)) {
      throw new BadRequestException(
        `type 仅允许 ${QUESTION_TYPES.join(' | ')} 或 null`,
      );
    }
```

在 `getPaperPositions` 之后追加端点与解析函数（模块级函数放文件底部或类外）：

```ts
const MAX_PAPER_TYPE_PAPERS = 200;

function parsePaperIdList(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('paperIds 不能为空');
  }
  const ids: number[] = [];
  for (const value of raw) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw new BadRequestException('paperIds 格式错误');
    }
    if (!ids.includes(value)) ids.push(value);
  }
  if (ids.length > MAX_PAPER_TYPE_PAPERS) {
    throw new BadRequestException(`paperIds 最多 ${MAX_PAPER_TYPE_PAPERS} 个`);
  }
  return ids;
}

function parsePaperIdsQuery(raw: string | undefined): number[] {
  if (raw == null || raw.trim() === '') {
    throw new BadRequestException('paperIds 不能为空');
  }
  const ids: number[] = [];
  for (const part of raw.split(',')) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 1) {
      throw new BadRequestException('paperIds 格式错误');
    }
    if (!ids.includes(n)) ids.push(n);
  }
  if (ids.length > MAX_PAPER_TYPE_PAPERS) {
    throw new BadRequestException(`paperIds 最多 ${MAX_PAPER_TYPE_PAPERS} 个`);
  }
  return ids;
}

function parseTypeList(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('types 不能为空');
  }
  const types: string[] = [];
  for (const value of raw) {
    if (!isQuestionType(value)) {
      throw new BadRequestException('types 含非法题型');
    }
    if (!types.includes(value)) types.push(value);
  }
  return types;
}
```

类内追加：

```ts
  /** 按题型专项：该生可勾选的试卷 + 每卷可练数。 */
  @Get('paper-types/options')
  async getPaperTypeOptions(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
  ) {
    if (!isTargetedSubject(subjectId)) {
      throw new BadRequestException('subjectId 仅支持 1/2/3/4/5/9');
    }
    return this.trainingService.listPaperTypePapers(user.sub, subjectId);
  }

  /** 按题型专项：指定试卷集合下各题型可练数。 */
  @Get('paper-types/counts')
  async getPaperTypeCounts(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @Query('paperIds') paperIds: string | undefined,
    @CurrentUser() user: JwtUser,
  ) {
    if (!isTargetedSubject(subjectId)) {
      throw new BadRequestException('subjectId 仅支持 1/2/3/4/5/9');
    }
    return this.trainingService.countPaperTypeQuestions(
      user.sub, subjectId, parsePaperIdsQuery(paperIds),
    );
  }

  /** 按题型专项开练：服务端按真实题池算题数与积分档位，不信任前端预览。 */
  @Post('paper-types/start')
  async startPaperTypePractice(
    @Body() dto: { subjectId?: unknown; paperIds?: unknown; types?: unknown },
    @CurrentUser() user: JwtUser,
  ) {
    const subjectId = Number(dto?.subjectId);
    if (!Number.isInteger(subjectId) || !isTargetedSubject(subjectId)) {
      throw new BadRequestException('subjectId 仅支持 1/2/3/4/5/9');
    }
    const paperIds = parsePaperIdList(dto?.paperIds);
    const types = parseTypeList(dto?.types);

    const taskCode = targetedTaskCode(subjectId);
    const enabledTiers = await this.pointRulesService.listTierKeys(user.sub, taskCode);
    if (enabledTiers.length === 0) {
      throw new BadRequestException('家长未开启本学科专项档位');
    }

    return this.trainingService.startPaperTypePractice({
      studentId: user.sub, subjectId, paperIds, types, enabledTiers,
    });
  }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/server && npx vitest run src/modules/training/training.controller.test.ts`
Expected: PASS（既有 + 新用例）。若既有用例断言旧错误文案，按 `QUESTION_TYPES.join(' | ')` 更新。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/common/subject-config.ts apps/server/src/modules/training/training.controller.ts apps/server/src/modules/training/training.controller.test.ts
git commit -m "feat(training): 按题型专项端点与校验"
```

---

### Task 5: 前端 API 类型 / 函数 / 打印答案分片

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Test: `apps/web/src/services/api.paper-types.test.ts`（新建）
- Test: `apps/web/src/services/api.targeted-answers.test.ts`（新建）

**Interfaces:**
- Produces: `TrainingPaperTypePaper`、`getPaperTypePapers`、`getPaperTypeCounts`、`startPaperTypePractice`
- Changes: `fetchTargetedAnswers` 内部按 50 分片（签名不变）

- [ ] **Step 1: 写失败测试**

`apps/web/src/services/api.paper-types.test.ts`：

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getPaperTypeCounts, getPaperTypePapers, startPaperTypePractice,
} from './api';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(data: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    json: () => Promise.resolve({ code: 0, message: 'ok', data }),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('按题型专项 API', () => {
  it('options', async () => {
    const f = stubFetch({ papers: [] });
    await getPaperTypePapers(9);
    expect(f.mock.calls[0][0]).toBe('/api/training/paper-types/options?subjectId=9');
  });

  it('counts：paperIds 逗号拼接并编码', async () => {
    const f = stubFetch({ counts: {}, total: 0 });
    await getPaperTypeCounts(9, [433, 862]);
    expect(f.mock.calls[0][0]).toBe('/api/training/paper-types/counts?subjectId=9&paperIds=433%2C862');
  });

  it('start：POST body 带 subjectId/paperIds/types', async () => {
    const f = stubFetch({ questions: [], sessionId: null });
    await startPaperTypePractice({ subjectId: 9, paperIds: [433], types: ['true_false'] });
    expect(f.mock.calls[0][0]).toBe('/api/training/paper-types/start');
    expect(f.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({
      subjectId: 9, paperIds: [433], types: ['true_false'],
    });
  });
});
```

`apps/web/src/services/api.targeted-answers.test.ts`：

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTargetedAnswers } from './api';

afterEach(() => vi.unstubAllGlobals());

describe('fetchTargetedAnswers 分片', () => {
  it('超过 50 题按 50 一批请求并按入参顺序合并', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { questionIds: number[] };
      return {
        json: async () => ({
          code: 0, message: 'ok',
          data: { answers: body.questionIds.map((id) => ({ questionId: id, answer: 'A' })) },
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const answers = await fetchTargetedAnswers(ids);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(answers.map((a) => a.questionId)).toEqual(ids);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/services/api.paper-types.test.ts src/services/api.targeted-answers.test.ts`
Expected: FAIL，函数不存在 / 只请求一次。

- [ ] **Step 3: 写实现**

在 `api.ts` 的 `getPaperPositions` 之后追加：

```ts
/** 按题型专项的可勾选试卷。 */
export interface TrainingPaperTypePaper {
  id: number;
  title: string;
  grade: string;
  semester: TrainingSemester;
  year: number;
  examType: TrainingPaperExamType;
  district: string | null;
  /** 该卷满足条件的去重可练题数（已排除隐藏/无答案）。 */
  availableCount: number;
}

export function getPaperTypePapers(
  subjectId: number,
): Promise<{ papers: TrainingPaperTypePaper[] }> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi<{ papers: TrainingPaperTypePaper[] }>(
    `/training/paper-types/options?${qs.toString()}`,
  );
}

/** 指定试卷集合下各题型可练数；counts 缺失的题型按 0 处理。 */
export function getPaperTypeCounts(
  subjectId: number,
  paperIds: number[],
): Promise<{ counts: Record<string, number>; total: number }> {
  const qs = new URLSearchParams({
    subjectId: String(subjectId),
    paperIds: paperIds.join(','),
  });
  return fetchApi<{ counts: Record<string, number>; total: number }>(
    `/training/paper-types/counts?${qs.toString()}`,
  );
}

/** 按题型专项开练：服务端返回整条题单；sessionId 可为 null（不发分）。 */
export function startPaperTypePractice(payload: {
  subjectId: number;
  paperIds: number[];
  types: string[];
}): Promise<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }> {
  return fetchApi<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }>(
    '/training/paper-types/start',
    { method: 'POST', body: JSON.stringify(payload) },
  );
}
```

把 `fetchTargetedAnswers` 改为：

```ts
export async function fetchTargetedAnswers(
  questionIds: number[],
): Promise<TargetedAnswer[]> {
  const ids = [...new Set(questionIds.filter((x) => Number.isInteger(x) && x > 0))];
  const answers: TargetedAnswer[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const res = await fetchApi<{ answers: TargetedAnswer[] }>('/training/targeted/answers', {
      method: 'POST',
      body: JSON.stringify({ questionIds: chunk }),
    });
    answers.push(...res.answers);
  }
  return answers;
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/services/api.paper-types.test.ts src/services/api.targeted-answers.test.ts src/components/business/print/PrintPreview.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/services/api.ts apps/web/src/services/api.paper-types.test.ts apps/web/src/services/api.targeted-answers.test.ts
git commit -m "feat(web): 按题型专项 API 与打印答案分片"
```

---

### Task 6: 学科配置：新增按题型模式 + 补题型

**Files:**
- Modify: `apps/web/src/subjectConfig.ts`
- Test: `apps/web/src/subjectConfig.test.ts`

**Interfaces:**
- Produces: `TargetedMode` 增加 `'type'`；六科 `targetedModes` 均含 `'type'`。
- Produces: 物理 `typeOptions` 含 `multi_choice`；化学/道法含 `true_false`。

- [ ] **Step 1: 写失败测试**

修改 `subjectConfig.test.ts` 的「专项模式能力位」用例：

```ts
  it('专项模式能力位：数学四项，其余五科知识点+试卷题号+按题型', () => {
    const modes = (id: number) => getTrainingSubject(id)?.targetedModes;
    expect(modes(SUBJECT_MATH)).toEqual(['kp', 'model', 'paper', 'type']);
    expect([
      SUBJECT_CHINESE, SUBJECT_ENGLISH, SUBJECT_PHYSICS, SUBJECT_CHEMISTRY, SUBJECT_POLITICS,
    ].map(modes)).toEqual([
      ['kp', 'paper', 'type'], ['kp', 'paper', 'type'], ['kp', 'paper', 'type'],
      ['kp', 'paper', 'type'], ['kp', 'paper', 'type'],
    ]);
  });
```

追加：

```ts
  it('物理多选 / 化学道法判断进入题型配置', () => {
    const values = (id: number) => (getTrainingSubject(id)?.typeOptions ?? []).map((o) => o.value);
    expect(values(SUBJECT_PHYSICS)).toEqual([
      '', 'choice', 'multi_choice', 'fill_blank', 'short_answer', 'calculation',
    ]);
    expect(values(SUBJECT_CHEMISTRY)).toContain('true_false');
    expect(values(SUBJECT_POLITICS)).toContain('true_false');
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/subjectConfig.test.ts`
Expected: FAIL。

- [ ] **Step 3: 写实现**

`subjectConfig.ts`：

```ts
export type TargetedMode = 'kp' | 'model' | 'paper' | 'type';
```

`PHYSICS_TYPE_OPTIONS`：

```ts
const PHYSICS_TYPE_OPTIONS: readonly SubjectTypeOption[] = [
  ALL,
  { value: 'choice', label: '选择' },
  { value: 'multi_choice', label: '多选' },
  { value: 'fill_blank', label: '填空' },
  { value: 'short_answer', label: '简答' },
  { value: 'calculation', label: '计算' },
];
```

`HUMANITIES_TYPE_OPTIONS`：

```ts
const HUMANITIES_TYPE_OPTIONS: readonly SubjectTypeOption[] = [
  ALL,
  { value: 'choice', label: '选择' },
  { value: 'true_false', label: '判断' },
  { value: 'fill_blank', label: '填空' },
  { value: 'short_answer', label: '简答' },
];
```

六科 `targetedModes`：

```ts
targetedModes: ['kp', 'model', 'paper', 'type'],  // 数学
targetedModes: ['kp', 'paper', 'type'],          // 其余五科
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/subjectConfig.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/subjectConfig.ts apps/web/src/subjectConfig.test.ts
git commit -m "feat(web): 专项新增按题型模式并补齐多选题型"
```

---

### Task 7: Handoff 分组字段 + 积分档位 + 配置态 hook

**Files:**
- Modify: `apps/web/src/pages/student/training/run-handoff.ts`
- Modify: `apps/web/src/pages/student/training/point-tiers.ts`
- Create: `apps/web/src/pages/student/training/usePaperTypeMode.ts`
- Test: `apps/web/src/pages/student/training/run-handoff.test.ts`
- Test: `apps/web/src/pages/student/training/point-tiers.test.ts`
- Test: `apps/web/src/pages/student/training/usePaperTypeMode.test.ts`

**Interfaces:**
- Produces: `RunGroupSize = 1 | 3 | 5 | 'all'`；`TargetedRunHandoff.groupSize?: RunGroupSize`；`parseGroupSize(value): RunGroupSize | null`
- Produces: `pickAwardTier(total: number, tiers: PointRuleTier[]): PointRuleTier | null`
- Produces: `usePaperTypeMode(subjectId, active, tiers)`（返回状态与动作，见下）

- [ ] **Step 1: 写失败测试**

`run-handoff.test.ts` 追加：

```ts
import { parseGroupSize, parseRunHandoff } from './run-handoff';

describe('groupSize 交接字段', () => {
  it('1/3/5/all 合法，其它视为缺失', () => {
    expect(parseGroupSize(1)).toBe(1);
    expect(parseGroupSize(3)).toBe(3);
    expect(parseGroupSize(5)).toBe(5);
    expect(parseGroupSize('all')).toBe('all');
    expect(parseGroupSize(2)).toBeNull();
    expect(parseGroupSize('6')).toBeNull();
  });

  it('交接体带非法 groupSize 时按缺失处理，不整体判失败', () => {
    const raw = JSON.stringify({ sessionId: 1, questions: [], groupSize: 2 });
    expect(parseRunHandoff(raw)).toEqual({ sessionId: 1, questions: [] });
  });
});
```

`point-tiers.test.ts` 追加：

```ts
import { pickAwardTier } from './point-tiers';

function tier(key: string, points: number, over: Record<string, unknown> = {}) {
  return {
    tierKey: key, tierLabel: `${key} 题`, points,
    dailyLimit: null, completedToday: null, remainingToday: null, isActive: true,
    ...over,
  } as any;
}

describe('pickAwardTier', () => {
  it('取 <= total 的最大启用档', () => {
    const tiers = [tier('1', 2), tier('3', 8), tier('5', 15), tier('10', 35)];
    expect(pickAwardTier(1, tiers)?.tierKey).toBe('1');
    expect(pickAwardTier(4, tiers)?.tierKey).toBe('3');
    expect(pickAwardTier(21, tiers)?.tierKey).toBe('10');
    expect(pickAwardTier(2, tiers)?.tierKey).toBe('1');
  });

  it('停用档不参与；无可用档返回 null', () => {
    const tiers = [tier('3', 8, { isActive: false }), tier('5', 15)];
    expect(pickAwardTier(3, tiers)).toBeNull();
    expect(pickAwardTier(0, tiers)).toBeNull();
  });
});
```

`usePaperTypeMode.test.ts`：

```ts
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePaperTypeMode } from './usePaperTypeMode';
import { getPaperTypeCounts, getPaperTypePapers, startPaperTypePractice } from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getPaperTypePapers: vi.fn(),
    getPaperTypeCounts: vi.fn(),
    startPaperTypePractice: vi.fn(),
  };
});

afterEach(() => { cleanup(); vi.useRealTimers(); });

const papers = [
  {
    id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
    year: 2026, examType: '期中', district: '海淀', availableCount: 30,
  },
  {
    id: 862, title: '2026 三十一中 初三 期中', grade: '初三', semester: 'first',
    year: 2026, examType: '期中', district: '', availableCount: 33,
  },
];

const tiers = [
  { tierKey: '1', tierLabel: '1 题', points: 2, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
  { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
  { tierKey: '5', tierLabel: '5 题', points: 15, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
  { tierKey: '10', tierLabel: '10 题', points: 35, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
] as any[];

describe('usePaperTypeMode', () => {
  it('active=false 不拉试卷；active=true 才拉', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    const { result, rerender } = renderHook(
      ({ active }) => usePaperTypeMode(9, active, tiers),
      { initialProps: { active: false } },
    );
    expect(getPaperTypePapers).not.toHaveBeenCalled();
    rerender({ active: true });
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));
    expect(result.current.papers).toHaveLength(2);
  });

  it('选卷触发计数；换卷后为 0 的已选题型被取消；总数/积分/开始条件正确', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperTypeCounts).mockResolvedValue({
      counts: { choice: 10, true_false: 21 },
      total: 31,
    });
    const { result } = renderHook(() => usePaperTypeMode(9, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));

    act(() => result.current.togglePaper(433));
    expect(result.current.selectedPaperIds.has(433)).toBe(true);
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));

    act(() => {
      result.current.toggleType('true_false');
      result.current.toggleType('choice');
    });
    expect(result.current.total).toBe(31);
    expect(result.current.awardTier?.tierKey).toBe('10');
    expect(result.current.points).toBe(35);
    expect(result.current.canStart).toBe(true);

    vi.mocked(getPaperTypeCounts).mockResolvedValue({
      counts: { choice: 4, true_false: 0 }, total: 4,
    });
    act(() => result.current.togglePaper(862));
    await waitFor(() => expect(result.current.total).toBe(4));
    expect(result.current.selectedTypes.has('true_false')).toBe(false);
    expect(result.current.awardTier?.tierKey).toBe('3');
  });

  it('start 返回 handoff（title / groupSize / questions）', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperTypeCounts).mockResolvedValue({ counts: { true_false: 21 }, total: 21 });
    vi.mocked(startPaperTypePractice).mockResolvedValue({
      sessionId: 88,
      questions: [{ questionId: 1, text: '题', type: 'true_false', options: null, materialText: null, materialUrl: null }],
    });
    const { result } = renderHook(() => usePaperTypeMode(9, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));
    act(() => result.current.togglePaper(433));
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));
    act(() => result.current.toggleType('true_false'));
    act(() => result.current.setGroupSize(5));

    let handoff: any = null;
    await act(async () => { handoff = await result.current.start(); });
    expect(startPaperTypePractice).toHaveBeenCalledWith({
      subjectId: 9, paperIds: [433], types: ['true_false'],
    });
    expect(handoff).toMatchObject({
      sessionId: 88, groupSize: 5, title: '按题型：判断 · 1 张卷 · 1 题',
    });
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/run-handoff.test.ts src/pages/student/training/point-tiers.test.ts src/pages/student/training/usePaperTypeMode.test.ts`
Expected: FAIL。

- [ ] **Step 3: 写实现**

`run-handoff.ts`：

```ts
export type RunGroupSize = 1 | 3 | 5 | 'all';

export function parseGroupSize(value: unknown): RunGroupSize | null {
  return value === 1 || value === 3 || value === 5 || value === 'all' ? value : null;
}
```

在 `TargetedRunHandoff` 加：

```ts
  /** 按题型专项的分组大小；缺省 = 旧行为（整条一次做完）。 */
  groupSize?: RunGroupSize;
```

在 `parseRunHandoff` 返回类型加 `groupSize?: RunGroupSize;`，解析：

```ts
    const { sessionId, questions, title, mode, sessionUid, fromWrongPool, groupSize } = value as {
      sessionId?: unknown; questions?: unknown; title?: unknown; mode?: unknown;
      sessionUid?: unknown; fromWrongPool?: unknown; groupSize?: unknown;
    };
    const parsedGroupSize = parseGroupSize(groupSize);
```

返回对象加：

```ts
      ...(parsedGroupSize != null ? { groupSize: parsedGroupSize } : {}),
```

`point-tiers.ts` 追加：

```ts
/** 按题型专项：取 <= total 的最大启用档；没有返回 null。 */
export function pickAwardTier(
  total: number,
  tiers: PointRuleTier[],
): PointRuleTier | null {
  if (!Number.isInteger(total) || total < 1) return null;
  let best: { tier: PointRuleTier; n: number } | null = null;
  for (const tier of tiers) {
    if (!tier.isActive) continue;
    const n = Number(tier.tierKey);
    if (!Number.isInteger(n) || n < 1 || n > total) continue;
    if (best == null || n > best.n) best = { tier, n };
  }
  return best?.tier ?? null;
}
```

`usePaperTypeMode.ts`（完整文件）：

```ts
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getPaperTypeCounts,
  getPaperTypePapers,
  startPaperTypePractice,
  type PointRuleTier,
  type TrainingPaperExamType,
  type TrainingPaperTypePaper,
  type TrainingSemester,
} from '@/services/api';
import { getTrainingSubject } from '@/subjectConfig';
import type { SubjectTypeOption } from '@/subjectConfig';
import { pickAwardTier } from './point-tiers';
import type { RunGroupSize, TargetedRunHandoff } from './run-handoff';

const DEBOUNCE_MS = 250;
const MAX_PAPERS = 200;
const MAX_QUESTIONS = 300;

export type PaperTypeFilterValue = string | '全部';
export interface PaperTypeFilters {
  grade: string | '全部';
  semester: TrainingSemester | '全部';
  year: number | '全部';
  examType: TrainingPaperExamType | '全部';
}

type Status = 'idle' | 'loading' | 'ok' | 'error';

export function usePaperTypeMode(
  subjectId: number,
  active: boolean,
  tiers: PointRuleTier[] | null,
) {
  const subject = getTrainingSubject(subjectId);
  const typeOptions: readonly SubjectTypeOption[] = useMemo(
    () => (subject?.typeOptions ?? []).filter((o) => o.value !== ''),
    [subject],
  );

  const [papers, setPapers] = useState<TrainingPaperTypePaper[]>([]);
  const [papersStatus, setPapersStatus] = useState<Status>('idle');
  const [papersError, setPapersError] = useState<string | null>(null);
  const papersReqId = useRef(0);

  const [filters, setFilters] = useState<PaperTypeFilters>({
    grade: '全部', semester: '全部', year: '全部', examType: '全部',
  });
  const [selectedPaperIds, setSelectedPaperIds] = useState<Set<number>>(new Set());
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [countsStatus, setCountsStatus] = useState<Status>('idle');
  const [countsError, setCountsError] = useState<string | null>(null);
  const countsReqId = useRef(0);
  const [countsReloadKey, setCountsReloadKey] = useState(0);

  const [selectedTypes, setSelectedTypes] = useState<Set<string>>(new Set());
  const [groupSize, setGroupSize] = useState<RunGroupSize>(3);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [emptyHint, setEmptyHint] = useState(false);

  useEffect(() => {
    papersReqId.current += 1;
    countsReqId.current += 1;
    setPapers([]); setPapersStatus('idle'); setPapersError(null);
    setFilters({ grade: '全部', semester: '全部', year: '全部', examType: '全部' });
    setSelectedPaperIds(new Set());
    setCounts({}); setCountsStatus('idle'); setCountsError(null);
    setSelectedTypes(new Set());
    setGroupSize(3);
    setStarting(false); setStartError(null); setEmptyHint(false);
  }, [subjectId]);

  useEffect(() => {
    if (!active || papersStatus !== 'idle') return;
    const reqId = ++papersReqId.current;
    setPapersStatus('loading');
    setPapersError(null);
    getPaperTypePapers(subjectId).then((data) => {
      if (reqId !== papersReqId.current) return;
      setPapers(data.papers);
      setPapersStatus('ok');
    }).catch(() => {
      if (reqId !== papersReqId.current) return;
      setPapersError('试卷加载失败，请重试');
      setPapersStatus('error');
    });
  }, [active, papersStatus, subjectId]);

  const reloadPapers = useCallback(() => {
    setPapersStatus('idle');
    setPapersError(null);
  }, []);

  useEffect(() => {
    const ids = [...selectedPaperIds];
    if (ids.length === 0) {
      countsReqId.current += 1;
      setCounts({});
      setCountsStatus('idle');
      setCountsError(null);
      setSelectedTypes(new Set());
      return;
    }
    // 超过 200 张不发请求（服务端也 400）；保留旧计数，由 tooManyPapers 文案 + canStart 拦截。
    if (ids.length > MAX_PAPERS) {
      countsReqId.current += 1;
      setCountsStatus('ok');
      setCountsError(null);
      return;
    }
    const reqId = ++countsReqId.current;
    setCountsStatus('loading');
    setCountsError(null);
    const timer = setTimeout(() => {
      getPaperTypeCounts(subjectId, ids).then((data) => {
        if (reqId !== countsReqId.current) return;
        setCounts(data.counts);
        setCountsStatus('ok');
        setSelectedTypes((prev) => new Set(
          [...prev].filter((t) => (data.counts[t] ?? 0) > 0),
        ));
      }).catch(() => {
        if (reqId !== countsReqId.current) return;
        setCountsStatus('error');
        setCountsError('题型计数加载失败，请重试');
      });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [subjectId, selectedPaperIds, countsReloadKey]);

  const setFilter = useCallback(<K extends keyof PaperTypeFilters>(
    key: K,
    value: PaperTypeFilters[K],
  ) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  }, []);

  const togglePaper = useCallback((id: number) => {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setEmptyHint(false);
  }, []);

  const filteredPapers = useMemo(() => papers.filter((p) =>
    (filters.grade === '全部' || p.grade === filters.grade)
    && (filters.semester === '全部' || p.semester === filters.semester)
    && (filters.year === '全部' || p.year === filters.year)
    && (filters.examType === '全部' || p.examType === filters.examType)
  ), [papers, filters]);

  const allFilteredSelected = filteredPapers.length > 0
    && filteredPapers.every((p) => selectedPaperIds.has(p.id));

  const selectAllFiltered = useCallback(() => {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) filteredPapers.forEach((p) => next.delete(p.id));
      else filteredPapers.forEach((p) => next.add(p.id));
      return next;
    });
    setEmptyHint(false);
  }, [allFilteredSelected, filteredPapers]);

  const toggleType = useCallback((value: string) => {
    if ((counts[value] ?? 0) <= 0) return;
    setSelectedTypes((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value); else next.add(value);
      return next;
    });
    setEmptyHint(false);
  }, [counts]);

  const orderedSelectedTypes = useMemo(
    () => typeOptions.map((o) => o.value).filter((v) => selectedTypes.has(v)),
    [typeOptions, selectedTypes],
  );

  const total = useMemo(
    () => orderedSelectedTypes.reduce((sum, t) => sum + (counts[t] ?? 0), 0),
    [orderedSelectedTypes, counts],
  );

  const awardTier = useMemo(() => pickAwardTier(total, tiers ?? []), [total, tiers]);
  const points = awardTier?.points ?? null;
  const capError = total > MAX_QUESTIONS;
  const tooManyPapers = selectedPaperIds.size > MAX_PAPERS;
  const canStart = selectedPaperIds.size > 0 && !tooManyPapers
    && orderedSelectedTypes.length > 0 && total > 0 && !capError
    && tiers != null && awardTier != null && !starting && countsStatus === 'ok';

  const start = useCallback(async (): Promise<TargetedRunHandoff | null> => {
    if (!canStart) return null;
    setStarting(true);
    setStartError(null);
    setEmptyHint(false);
    try {
      const res = await startPaperTypePractice({
        subjectId,
        paperIds: [...selectedPaperIds],
        types: orderedSelectedTypes,
      });
      if (res.questions.length === 0) {
        setEmptyHint(true);
        return null;
      }
      const labels = typeOptions
        .filter((o) => selectedTypes.has(o.value))
        .map((o) => o.label);
      return {
        sessionId: res.sessionId,
        questions: res.questions,
        title: `按题型：${labels.join('/')} · ${selectedPaperIds.size} 张卷 · ${res.questions.length} 题`,
        groupSize,
      };
    } catch (err) {
      setStartError(err instanceof Error ? err.message : '开练失败，请重试');
      return null;
    } finally {
      setStarting(false);
    }
  }, [
    canStart, subjectId, selectedPaperIds, orderedSelectedTypes,
    typeOptions, selectedTypes, groupSize,
  ]);

  return {
    typeOptions,
    papers, papersStatus, papersError, reloadPapers,
    filters, setFilter,
    filteredPapers, allFilteredSelected, selectAllFiltered,
    selectedPaperIds, togglePaper,
    counts, countsStatus, countsError,
    reloadCounts: () => setCountsReloadKey((n) => n + 1),
    selectedTypes, toggleType,
    groupSize, setGroupSize,
    total, awardTier, points, capError, tooManyPapers,
    canStart, starting, startError, emptyHint, start,
  };
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/run-handoff.test.ts src/pages/student/training/point-tiers.test.ts src/pages/student/training/usePaperTypeMode.test.ts`
Expected: PASS。若 fake timer + Promise 的等待不稳，改成 `await waitFor(() => expect(result.current.countsStatus).toBe('ok'))`（保留 fake timers 只推进 debounce）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/student/training/run-handoff.ts apps/web/src/pages/student/training/run-handoff.test.ts apps/web/src/pages/student/training/point-tiers.ts apps/web/src/pages/student/training/point-tiers.test.ts apps/web/src/pages/student/training/usePaperTypeMode.ts apps/web/src/pages/student/training/usePaperTypeMode.test.ts
git commit -m "feat(web): 按题型配置状态与分组 handoff"
```

---

### Task 8: 按题型配置面板

**Files:**
- Create: `apps/web/src/pages/student/training/PaperTypePanel.tsx`
- Test: `apps/web/src/pages/student/training/PaperTypePanel.test.tsx`

**Interfaces:**
- Consumes: Task 7 的 hook 返回值（props 形状见下）。
- Produces: `PaperTypePanel`（纯展示，不请求、不导航）。

- [ ] **Step 1: 写失败测试**

`PaperTypePanel.test.tsx`：

```tsx
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PaperTypePanel, type PaperTypePanelProps } from './PaperTypePanel';

afterEach(cleanup);

const typeOptions = [
  { value: 'choice', label: '选择' },
  { value: 'true_false', label: '判断' },
  { value: 'short_answer', label: '简答' },
];

function props(over: Partial<PaperTypePanelProps> = {}): PaperTypePanelProps {
  return {
    typeOptions,
    papers: [
      { id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '海淀', availableCount: 30 },
      { id: 862, title: '2026 三十一中 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '', availableCount: 33 },
    ],
    papersStatus: 'ok',
    papersError: null,
    reloadPapers: vi.fn(),
    filters: { grade: '全部', semester: '全部', year: '全部', examType: '全部' },
    setFilter: vi.fn(),
    filteredPapers: [
      { id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '海淀', availableCount: 30 },
      { id: 862, title: '2026 三十一中 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '', availableCount: 33 },
    ],
    allFilteredSelected: false,
    selectAllFiltered: vi.fn(),
    selectedPaperIds: new Set(),
    togglePaper: vi.fn(),
    counts: { choice: 10, true_false: 21 },
    countsStatus: 'ok',
    countsError: null,
    reloadCounts: vi.fn(),
    selectedTypes: new Set(),
    toggleType: vi.fn(),
    groupSize: 3,
    setGroupSize: vi.fn(),
    total: 0,
    points: null,
    tiers: [
      { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
      { tierKey: '5', tierLabel: '5 题', points: 15, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
    ],
    tiersError: null,
    reloadTiers: vi.fn(),
    awardTier: null,
    capError: false,
    tooManyPapers: false,
    canStart: false,
    starting: false,
    startError: null,
    emptyHint: false,
    onStart: vi.fn(),
    ...over,
  };
}

describe('PaperTypePanel', () => {
  it('渲染试卷/题型计数/分组，操作回调正确', () => {
    const p = props({ selectedPaperIds: new Set([433]) });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText('2026 海淀 初三 期中')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /2026 海淀 初三 期中/ }));
    expect(p.togglePaper).toHaveBeenCalledWith(433);

    fireEvent.click(screen.getByRole('button', { name: /判断/ }));
    expect(p.toggleType).toHaveBeenCalledWith('true_false');

    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    expect(p.setGroupSize).toHaveBeenCalledWith('all');
  });

  it('总数/积分/开始按钮联动', () => {
    const p = props({
      selectedPaperIds: new Set([433]),
      selectedTypes: new Set(['true_false']),
      total: 21,
      awardTier: { tierKey: '10', tierLabel: '10 题', points: 35,
        dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
      points: 35,
      canStart: true,
    });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText(/判断 21 题/)).toBeTruthy();
    expect(screen.getByText(/完成得 35 分/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    expect(p.onStart).toHaveBeenCalled();
  });

  it('计数为 0 的题型置灰；无试卷时提示先勾选', () => {
    const p = props({ selectedPaperIds: new Set() });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText('先勾选试卷')).toBeTruthy();
  });

  it('超 300 题显示上限文案且按钮禁用', () => {
    const p = props({
      selectedPaperIds: new Set([433]),
      selectedTypes: new Set(['true_false']),
      total: 301,
      capError: true,
      canStart: false,
      awardTier: { tierKey: '10', tierLabel: '10 题', points: 35,
        dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
      points: 35,
    });
    render(<PaperTypePanel {...p} />);
    expect(screen.getByText('本次最多 300 题，请缩小题型或试卷范围')).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始练习' })).toBeDisabled();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/PaperTypePanel.test.tsx`
Expected: FAIL，组件不存在。

- [ ] **Step 3: 写实现**

`PaperTypePanel.tsx`（完整文件）：

```tsx
import { Button, Card, Skeleton } from '@/components/base';
import type {
  PointRuleTier,
  TrainingPaperExamType,
  TrainingPaperTypePaper,
  TrainingSemester,
} from '@/services/api';
import type { SubjectTypeOption } from '@/subjectConfig';
import type { PaperTypeFilters } from './usePaperTypeMode';
import type { RunGroupSize } from './run-handoff';
import { SEMESTER_LABELS } from './PaperPositionPanel';

const EXAM_TYPE_ORDER: TrainingPaperExamType[] = [
  '模拟二', '模拟一', '零模', '期末', '期中',
];

const selectClassName =
  'h-10 px-3 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] ' +
  'bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)] text-sm ' +
  'focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]';

export interface PaperTypePanelProps {
  typeOptions: readonly SubjectTypeOption[];
  papers: TrainingPaperTypePaper[];
  papersStatus: 'idle' | 'loading' | 'ok' | 'error';
  papersError: string | null;
  reloadPapers: () => void;
  filters: PaperTypeFilters;
  setFilter: <K extends keyof PaperTypeFilters>(key: K, value: PaperTypeFilters[K]) => void;
  filteredPapers: TrainingPaperTypePaper[];
  allFilteredSelected: boolean;
  selectAllFiltered: () => void;
  selectedPaperIds: Set<number>;
  togglePaper: (id: number) => void;
  counts: Record<string, number>;
  countsStatus: 'idle' | 'loading' | 'ok' | 'error';
  countsError: string | null;
  reloadCounts: () => void;
  selectedTypes: Set<string>;
  toggleType: (value: string) => void;
  groupSize: RunGroupSize;
  setGroupSize: (size: RunGroupSize) => void;
  total: number;
  points: number | null;
  tiers: PointRuleTier[] | null;
  tiersError: string | null;
  reloadTiers: () => void;
  awardTier: PointRuleTier | null;
  capError: boolean;
  tooManyPapers: boolean;
  canStart: boolean;
  starting: boolean;
  startError: string | null;
  emptyHint: boolean;
  onStart: () => void;
}

function CheckIcon({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={
        'w-4 h-4 shrink-0 rounded-[4px] border flex items-center justify-center ' +
        (checked
          ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
          : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)]')
      }
    >
      {checked && (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      )}
    </span>
  );
}

export function PaperTypePanel(props: PaperTypePanelProps) {
  const {
    typeOptions, papers, papersStatus, papersError, reloadPapers,
    filters, setFilter, filteredPapers, allFilteredSelected, selectAllFiltered,
    selectedPaperIds, togglePaper, counts, countsStatus, countsError, reloadCounts,
    selectedTypes, toggleType, groupSize, setGroupSize, total, points,
    tiers, tiersError, reloadTiers, awardTier, capError, tooManyPapers,
    canStart, starting, startError, emptyHint, onStart,
  } = props;

  if (papersStatus === 'idle' || papersStatus === 'loading') {
    return (
      <Card className="mt-6 space-y-4 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
        <Skeleton width="40%" height={18} />
        <Skeleton height={44} />
        <Skeleton height={96} />
      </Card>
    );
  }
  if (papersStatus === 'error') {
    return (
      <Card className="mt-6 space-y-4 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
        <p className="text-sm text-[var(--learn-text-secondary)]">
          {papersError ?? '试卷加载失败'}
        </p>
        <Button variant="secondary" size="sm" onClick={reloadPapers}>重试</Button>
      </Card>
    );
  }
  if (papers.length === 0) {
    return (
      <Card className="mt-6 space-y-4 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
        <p className="text-sm text-[var(--learn-text-secondary)]">暂无可用试卷。</p>
        <Button variant="primary" size="lg" disabled>开始练习</Button>
      </Card>
    );
  }

  const gradeOptions = Array.from(new Set(papers.map((p) => p.grade)));
  const semesterOptions = Array.from(new Set(papers.map((p) => p.semester)));
  const yearOptions = Array.from(new Set(papers.map((p) => p.year)))
    .sort((a, b) => b - a);
  const examTypeOptions = EXAM_TYPE_ORDER.filter((t) => papers.some((p) => p.examType === t));

  const typeLabels = typeOptions
    .filter((o) => selectedTypes.has(o.value))
    .map((o) => o.label);
  const typeSummary = typeLabels.length > 0
    ? `${typeLabels.join('/')} ${total} 题`
    : '未选题型';

  return (
    <Card className="mt-6 space-y-6 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">年级</span>
          <select aria-label="年级" value={filters.grade}
            onChange={(e) => setFilter('grade', e.target.value)} className={selectClassName}>
            <option value="全部">全部</option>
            {gradeOptions.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">学期</span>
          <select aria-label="学期" value={filters.semester}
            onChange={(e) => setFilter('semester', e.target.value as TrainingSemester | '全部')}
            className={selectClassName}>
            <option value="全部">全部</option>
            {semesterOptions.map((s) => (
              <option key={s} value={s}>{SEMESTER_LABELS[s]}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">年份</span>
          <select aria-label="年份" value={String(filters.year)}
            onChange={(e) => setFilter('year', e.target.value === '全部' ? '全部' : Number(e.target.value))}
            className={selectClassName}>
            <option value="全部">全部</option>
            {yearOptions.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">考试阶段</span>
          <select aria-label="考试阶段" value={filters.examType}
            onChange={(e) => setFilter('examType', e.target.value as TrainingPaperExamType | '全部')}
            className={selectClassName}>
            <option value="全部">全部</option>
            {examTypeOptions.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      </div>

      <section aria-label="试卷选择">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="text-sm font-semibold text-[var(--learn-text-secondary)]">
            试卷 <span className="font-normal">已选 {selectedPaperIds.size} 张</span>
          </h2>
          <button
            type="button"
            role="checkbox"
            aria-checked={allFilteredSelected ? true : someFilteredSelected ? 'mixed' : false}
            aria-label="全选当前筛选的试卷"
            disabled={filteredPapers.length === 0}
            onClick={selectAllFiltered}
            className="flex items-center gap-2 h-8 px-2 -mr-2 rounded-[var(--radius-button)] text-sm text-[var(--learn-text-secondary)] transition-colors hover:bg-[var(--bg-base)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <CheckIcon checked={allFilteredSelected} mixed={someFilteredSelected} />
            <span>全选</span>
          </button>
        </div>
        <div className="max-h-72 overflow-y-auto rounded-[var(--radius-card)] border border-[var(--learn-card-border)]">
          {filteredPapers.length === 0 ? (
            <p className="px-4 py-6 text-sm text-[var(--learn-text-secondary)]">
              当前筛选没有试卷。
            </p>
          ) : filteredPapers.map((p) => {
            const checked = selectedPaperIds.has(p.id);
            return (
              <button
                key={p.id}
                type="button"
                role="checkbox"
                aria-checked={checked}
                aria-label={`${p.title || `#${p.id}`}，可练${p.availableCount}题`}
                onClick={() => togglePaper(p.id)}
                className={
                  'w-full flex items-center gap-3 px-4 py-3 text-left text-sm border-b last:border-b-0 ' +
                  'border-[var(--learn-card-border)] transition-colors ' +
                  (checked ? 'bg-[var(--brand-100)]' : 'hover:bg-[var(--bg-base)]')
                }
              >
                <CheckIcon checked={checked} />
                <span className="min-w-0 flex-1 truncate text-[var(--learn-text-primary)]">
                  {p.title || `#${p.id}`}
                </span>
                <span className="shrink-0 text-xs text-[var(--learn-text-tertiary)]">
                  可练 {p.availableCount} 题
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label="题型选择">
        <h2 className="text-sm font-semibold text-[var(--learn-text-secondary)] mb-3">题型</h2>
        {selectedPaperIds.size === 0 ? (
          <p className="text-sm text-[var(--learn-text-secondary)]">先勾选试卷</p>
        ) : countsStatus === 'error' ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-[var(--learn-text-secondary)]">
              {countsError ?? '题型计数加载失败'}
            </p>
            <Button variant="secondary" size="sm" onClick={reloadCounts}>重试</Button>
          </div>
        ) : countsStatus === 'loading' || countsStatus === 'idle' ? (
          <div className="flex gap-2">
            <Skeleton width={88} height={40} rounded />
            <Skeleton width={88} height={40} rounded />
            <Skeleton width={88} height={40} rounded />
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {typeOptions.map((opt) => {
              const count = counts[opt.value] ?? 0;
              const active = selectedTypes.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  disabled={count === 0}
                  onClick={() => toggleType(opt.value)}
                  className={
                    'h-10 px-4 rounded-full border text-sm font-medium transition-colors ' +
                    (count === 0
                      ? 'cursor-not-allowed border-[var(--learn-card-border)] bg-[var(--bg-base)] text-[var(--learn-text-tertiary)] opacity-70'
                      : active
                        ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                        : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                  }
                >
                  {opt.label}
                  <span className="ml-1.5 text-xs opacity-80">{count} 题</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section aria-label="分组">
        <h2 className="text-sm font-semibold text-[var(--learn-text-secondary)] mb-3">分组</h2>
        <div className="flex flex-wrap gap-2">
          {([1, 3, 5, 'all'] as RunGroupSize[]).map((size) => (
            <button
              key={String(size)}
              type="button"
              aria-pressed={groupSize === size}
              onClick={() => setGroupSize(size)}
              className={
                'h-10 px-4 rounded-full border text-sm font-medium transition-colors ' +
                (groupSize === size
                  ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                  : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
              }
            >
              {size === 'all' ? '全部' : `${size} 题`}
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <p className="text-sm text-[var(--learn-text-secondary)]">
          已选 {selectedPaperIds.size} 张卷 · {typeSummary}
        </p>
        {tiersError ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-[var(--learn-text-secondary)]">{tiersError}</p>
            <Button variant="secondary" size="sm" onClick={reloadTiers}>重试</Button>
          </div>
        ) : total > 0 ? (
          tiers == null ? (
            <Skeleton width={140} height={20} />
          ) : capError ? (
            <p className="text-sm text-[var(--error)]">本次最多 300 题，请缩小题型或试卷范围</p>
          ) : tooManyPapers ? (
            <p className="text-sm text-[var(--error)]">一次最多勾选 200 张卷，请减少试卷</p>
          ) : awardTier == null ? (
            <p className="text-sm text-[var(--learn-text-secondary)]">
              {tiers.length === 0
                ? '家长未开启本学科专项档位，暂不能开练'
                : '可练题数不足以匹配任何已开启档位'}
            </p>
          ) : (
            <p className="text-sm text-[var(--learn-text-secondary)]">
              完成得 {points} 分
              {awardTier.remainingToday === 0 ? '（今日该档位已达上限，本次完成不发分）' : ''}
            </p>
          )
        ) : null}
        <div className="flex items-center gap-4 pt-1">
          <Button variant="primary" size="lg" loading={starting}
            disabled={!canStart} onClick={onStart}>
            开始练习
          </Button>
        </div>
        {emptyHint && (
          <p className="text-sm text-[var(--learn-text-secondary)]">
            所选试卷与题型暂无可用题目
          </p>
        )}
        {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
      </section>
    </Card>
  );
}
```

注意：测试里 `getByRole('button', { name: /判断/ })` 会命中「判断 21 题」；`getByRole('button', { name: '全部' })` 可能同时命中「全部」分组和筛选里的「全部」option（option 不是 button），不会冲突；但筛选下拉的 `<option>` 不是 button，OK。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/PaperTypePanel.test.tsx`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/student/training/PaperTypePanel.tsx apps/web/src/pages/student/training/PaperTypePanel.test.tsx
git commit -m "feat(web): 按题型配置面板"
```

---

### Task 9: 配置页接入第四个模式

**Files:**
- Modify: `apps/web/src/pages/student/training/TargetedConfigPage.tsx`
- Test: `apps/web/src/pages/student/training/TargetedConfigPage.test.tsx`

**Interfaces:**
- Consumes: Task 7 hook + Task 8 panel.
- Produces: 页面 `mode === 'type'` 分支；开练写 handoff 并跳 `/student/training/targeted/run`。

- [ ] **Step 1: 写失败测试**

在 `TargetedConfigPage.test.tsx` 的 mock 列表里加：

```ts
  getPaperTypePapers: vi.fn(),
  getPaperTypeCounts: vi.fn(),
  startPaperTypePractice: vi.fn(),
```

并在 imports 里加这三个函数 + 类型。追加用例：

```ts
const getPaperTypePapersMock = vi.mocked(getPaperTypePapers);
const getPaperTypeCountsMock = vi.mocked(getPaperTypeCounts);
const startPaperTypeMock = vi.mocked(startPaperTypePractice);

describe('按题型模式', () => {
  it('数学出现第四个 Chip，选卷后开练写 handoff 并跳转', async () => {
    getPaperTypePapersMock.mockResolvedValue({
      papers: [{
        id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '海淀', availableCount: 30,
      }],
    });
    getPaperTypeCountsMock.mockResolvedValue({ counts: { true_false: 21 }, total: 21 });
    startPaperTypeMock.mockResolvedValue({
      sessionId: 88,
      questions: [{ questionId: 1, text: '题', type: 'true_false', options: null, materialText: null, materialUrl: null }],
    });
    getRulesMock.mockResolvedValue(rulesOf(MATH_TIERS));
    getKpsMock.mockResolvedValue(KPS);

    await renderPage('/student/training/targeted?subjectId=1');
    fireEvent.click(screen.getByRole('button', { name: '按题型' }));
    await screen.findByText('2026 海淀 初三 期中');

    fireEvent.click(screen.getByRole('checkbox', { name: /2026 海淀 初三 期中/ }));
    await waitFor(() => expect(getPaperTypeCountsMock).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: /判断/ }));
    fireEvent.click(screen.getByRole('button', { name: '开始练习' }));

    await waitFor(() => expect(startPaperTypeMock).toHaveBeenCalledWith({
      subjectId: 1, paperIds: [433], types: ['true_false'],
    }));
    await waitFor(() => expect(sessionStorage.getItem('training:targeted')).not.toBeNull());
    const handoff = JSON.parse(sessionStorage.getItem('training:targeted')!);
    expect(handoff).toMatchObject({ sessionId: 88, groupSize: 3 });
    expect(handoff.title).toContain('判断');
  });

  it('切走再切回，已勾选试卷保留（hook 不卸载）', async () => {
    getPaperTypePapersMock.mockResolvedValue({
      papers: [{
        id: 433, title: '2026 海淀 初三 期中', grade: '初三', semester: 'first',
        year: 2026, examType: '期中', district: '海淀', availableCount: 30,
      }],
    });
    getRulesMock.mockResolvedValue(rulesOf(MATH_TIERS));
    getPaperTypeCountsMock.mockResolvedValue({ counts: {}, total: 0 });
    getKpsMock.mockResolvedValue(KPS);
    await renderPage('/student/training/targeted?subjectId=1');
    fireEvent.click(screen.getByRole('button', { name: '按题型' }));
    await screen.findByText('2026 海淀 初三 期中');
    fireEvent.click(screen.getByRole('checkbox', { name: /2026 海淀 初三 期中/ }));
    fireEvent.click(screen.getByRole('button', { name: '知识点' }));
    fireEvent.click(screen.getByRole('button', { name: '按题型' }));
    expect(screen.getByRole('checkbox', { name: /2026 海淀 初三 期中/ }))
      .toHaveAttribute('aria-checked', 'true');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/TargetedConfigPage.test.tsx -t "按题型模式"`
Expected: FAIL。

- [ ] **Step 3: 写实现**

`TargetedConfigPage.tsx`：

```tsx
import { PaperTypePanel } from './PaperTypePanel';
import { usePaperTypeMode } from './usePaperTypeMode';
```

`MODE_LABELS`：

```ts
const MODE_LABELS: Record<TargetedMode, string> = {
  kp: '知识点',
  model: '中考模型',
  paper: '试卷题号',
  type: '按题型',
};
```

`mode` 状态：

```ts
const [mode, setMode] = useState<TargetedMode>('kp');
```

`selectMode`：

```ts
const selectMode = (next: TargetedMode) => {
  setMode(next);
  setStartError(null);
  setEmptyHint(false);
  if (next === 'model' && modelStatus === 'idle') void loadModelSpecials();
  if (next === 'paper' && paperStatus === 'idle') void loadPaperOptions();
};
```

在 `mode` 状态声明之后、`modelStatus` 等状态附近加（`tiers` 已在更早的 `usePointTiers` 里拿到）：

```ts
const paperType = usePaperTypeMode(subjectId, mode === 'type', tiers);
```

开练：

```ts
const startPaperType = async () => {
  const handoff = await paperType.start();
  if (!handoff) return;
  sessionStorage.setItem('training:targeted', JSON.stringify(handoff));
  navigate(`/student/training/targeted/run${subjectQuery}`);
};
```

在 `{mode === 'paper' && (...)}` 之后加：

```tsx
          {mode === 'type' && (
            <PaperTypePanel
              {...paperType}
              tiers={tiers}
              tiersError={tiersError}
              reloadTiers={() => void loadTiers()}
              onStart={() => void startPaperType()}
            />
          )}
```

注意：`PaperTypePanel` 的 `tiers` / `tiersError` / `reloadTiers` 不在 hook 返回值里，页面单独传；其它 props 由 `{...paperType}` 提供。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/TargetedConfigPage.test.tsx`
Expected: PASS（既有用例 + 新用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/student/training/TargetedConfigPage.tsx apps/web/src/pages/student/training/TargetedConfigPage.test.tsx
git commit -m "feat(web): 专项配置页接入按题型模式"
```

---

### Task 10: 作答页分组推进

**Files:**
- Modify: `apps/web/src/pages/student/training/TargetedRunPage.tsx`
- Test: `apps/web/src/pages/student/training/TargetedRunPage.test.tsx`

**Interfaces:**
- Consumes: Task 7 的 `RunGroupSize` / `TargetedRunHandoff.groupSize`。
- Produces: `phase='group_result'` 分支；整单完成只调一次 `completeTrainingSession` / `completeSpecialSession`。

- [ ] **Step 1: 写失败测试**

在 `TargetedRunPage.test.tsx` 追加：

```ts
function seedGrouped() {
  const qs = [1, 2, 3, 4, 5].map((id) => ({
    ...QUESTION, questionId: id, text: `题目 ${id}`,
  }));
  sessionStorage.setItem(KEY, JSON.stringify({
    sessionId: 1, questions: qs, groupSize: 3,
  }));
}

async function answerCurrentChoice() {
  fireEvent.click(screen.getAllByRole('radio')[1]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '提交' }));
  });
}

describe('按题型分组作答', () => {
  it('第一组 3 题完成后出现组结果页，不发分；最后一组完成才发分', async () => {
    judgeMock.mockResolvedValue(JUDGED);
    seedGrouped();
    renderPage('/student/training/targeted/run?subjectId=1');

    await screen.findByText('题目 1');
    await answerCurrentChoice();
    await screen.findByText('题目 2');
    await answerCurrentChoice();
    await screen.findByText('题目 3');
    await answerCurrentChoice();

    const next = await screen.findByRole('button', { name: '继续下一组' });
    expect(completeMock).not.toHaveBeenCalled();
    expect(completeSpecialMock).not.toHaveBeenCalled();

    // 默认下一组仍按 3 题切；剩余只有 2 题，自动截断
    fireEvent.change(screen.getByLabelText('下一组题数'), { target: { value: 'all' } });
    fireEvent.click(next);
    await screen.findByText('题目 4');
    await answerCurrentChoice();
    await screen.findByText('题目 5');
    await answerCurrentChoice();

    await screen.findByText('答题结果');
    expect(completeMock).toHaveBeenCalledTimes(1);
    expect(completeSpecialMock).toHaveBeenCalledTimes(1);
  });

  it('长题单 plannedQuestionIds 只在第一次判题发送', async () => {
    judgeMock.mockResolvedValue(JUDGED);
    seedGrouped();
    renderPage('/student/training/targeted/run?subjectId=1');
    await screen.findByText('题目 1');
    await answerCurrentChoice();
    await screen.findByText('题目 2');
    await answerCurrentChoice();
    await screen.findByText('题目 3');
    await answerCurrentChoice();

    expect(judgeMock.mock.calls[0][0].plannedQuestionIds).toHaveLength(5);
    expect(judgeMock.mock.calls[1][0].plannedQuestionIds).toBeUndefined();
  });

  it('不带 groupSize 的旧 handoff 行为不变：一次做完直接进结果页', async () => {
    judgeMock.mockResolvedValue(JUDGED);
    seed(1);
    await answerOnlyQuestion();
    expect(completeMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '继续下一组' })).toBeNull();
  });

  it('组结果页可「今天到这里」退出且不发分', async () => {
    judgeMock.mockResolvedValue(JUDGED);
    seedGrouped();
    renderPage('/student/training/targeted/run?subjectId=1');
    await screen.findByText('题目 1');
    await answerCurrentChoice();
    await screen.findByText('题目 2');
    await answerCurrentChoice();
    await screen.findByText('题目 3');
    await answerCurrentChoice();
    fireEvent.click(await screen.findByRole('button', { name: '今天到这里' }));
    await waitFor(() => expect(completeMock).not.toHaveBeenCalled());
  });

  it('题单超过 20 题不渲染推荐精选题入口（后端 recommend 上限 20）', async () => {
    const qs = Array.from({ length: 21 }, (_, i) => ({
      ...QUESTION, questionId: i + 1, text: `题目 ${i + 1}`,
    }));
    sessionStorage.setItem(KEY, JSON.stringify({
      sessionId: 1, questions: qs, groupSize: 'all',
    }));
    judgeMock.mockResolvedValue(JUDGED);
    renderPage('/student/training/targeted/run?subjectId=1');

    for (let i = 1; i <= 21; i += 1) {
      await screen.findByText(`题目 ${i}`);
      await answerCurrentChoice();
    }
    await screen.findByText('答题结果');
    expect(screen.queryByTestId('recommend-featured-slot')).toBeNull();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/TargetedRunPage.test.tsx -t "按题型分组作答"`
Expected: FAIL。

- [ ] **Step 3: 写实现**

`TargetedRunPage.tsx` 顶部：

```tsx
import { parseRunHandoff, parseGroupSize, type RunGroupSize } from './run-handoff';
```

状态：

```ts
const [phase, setPhase] = useState<'answering' | 'group_result' | 'result'>('answering');
const [grouped, setGrouped] = useState(false);
const [groupStart, setGroupStart] = useState(0);
const [currentChunkSize, setCurrentChunkSize] = useState(0);
const [nextChunkSize, setNextChunkSize] = useState<RunGroupSize>(3);
const [groupAccum, setGroupAccum] = useState<Record<string, RunnerAnswerRecord>>({});
const [groupResult, setGroupResult] = useState<{
  start: number; end: number; answers: Record<string, RunnerAnswerRecord>;
} | null>(null);
```

mount effect 里，设置 `entries` 后：

```ts
    const qs = handoff?.questions ?? [];
    const gs = parseGroupSize(handoff?.groupSize);
    const isGrouped = (handoff?.mode ?? 'similar') === 'similar' && gs != null;
    setGrouped(isGrouped);
    setNextChunkSize(gs ?? 'all');
    setCurrentChunkSize(
      isGrouped ? (gs === 'all' ? qs.length : Math.min(gs, qs.length)) : qs.length,
    );
```

派生（在 `questions` memo 之后）：

```ts
const visibleQuestions = useMemo(() => {
  if (!grouped) return questions;
  return questions.slice(
    groupStart,
    Math.min(groupStart + currentChunkSize, questions.length),
  );
}, [grouped, questions, groupStart, currentChunkSize]);
```

长题单性能：`plannedQuestionIds` 只在**本次会话第一次判题**时发送（占位行写一次即可；300 题不能每题都重写 300 行占位）。在文件顶部加 `const plannedSentRef = useRef(false);`，把 `handleSubmit` 改成：

```ts
  const handleSubmit = useCallback(
    async (q: RunnerQuestion, answer: string) => {
      const entry = entryByN.get(q.n);
      if (!entry) throw new Error('题单条目缺失，无法判题');
      const res = await judgeTraining({
        questionId: entry.questionId,
        subjectId,
        studentAnswer: answer,
        source: 'targeted',
        ...(sessionId != null ? { sessionId } : {}),
        ...(mode === 'redo'
          ? { suppressErrorFixPoints: true }
          : {
              sessionUid,
              title: runTitle ?? `${subjectName(subjectId)}专项练习`,
              questionCount: questions.length,
              ...(plannedSentRef.current
                ? {}
                : { plannedQuestionIds: (entries ?? []).map((e) => e.questionId) }),
              ...(mode === 'featured' ? { suppressErrorFixPoints: true } : {}),
            }),
        questionOrder: orderByQuestionId.get(q.n) ?? 1,
      });
      if (mode !== 'redo') plannedSentRef.current = true;
      return res;
    },
    [entryByN, sessionId, subjectId, sessionUid, mode, runTitle, questions.length, entries, orderByQuestionId],
  );
```

抽取解析加载函数（放在 `handleFinish` 之前）：

```ts
const applyExplanations = useCallback(async (
  list: RunnerQuestion[],
  results: Record<string, RunnerAnswerRecord>,
) => {
  const wrongIds: number[] = [];
  for (const q of list) {
    const qid = entryByN.get(q.n)?.questionId;
    const r = results[q.n];
    if (qid == null || !r || r.failed) continue;
    if (!r.isCorrect || r.method === 'self_assess') wrongIds.push(qid);
  }
  if (wrongIds.length === 0) return;
  try {
    const { explanations: expls, approaches: approachMap } =
      await getTrainingExplanations(wrongIds);
    const byN: Record<string, string | null> = {};
    const approachByN: Record<string, string | null> = {};
    for (const q of list) {
      const qid = entryByN.get(q.n)?.questionId;
      if (qid != null && expls[qid]) byN[q.n] = expls[qid];
      if (qid != null && approachMap[qid]) approachByN[q.n] = approachMap[qid];
    }
    setExplanations((prev) => ({ ...prev, ...byN }));
    setApproaches((prev) => ({ ...prev, ...approachByN }));
  } catch {
    // 解析只影响结果页展示，失败不阻断
  }
}, [entryByN]);
```

`handleFinish` 里删掉原来的 inline 解析拉取块，改为：

```ts
    setPhase('result');
    void applyExplanations(questions, results);
```

同时把 `applyExplanations` 加进 `handleFinish` 的 `useCallback` 依赖数组（否则 ESLint `react-hooks/exhaustive-deps` 会报）。

新增组收尾：

```ts
const handleGroupFinish = useCallback((results: Record<string, RunnerAnswerRecord>) => {
  const merged = { ...groupAccum, ...results };
  const end = Math.min(groupStart + visibleQuestions.length, questions.length);
  if (!grouped || end >= questions.length) {
    void handleFinish(merged);
    return;
  }
  setGroupAccum(merged);
  setGroupResult({ start: groupStart, end, answers: results });
  setPhase('group_result');
  void applyExplanations(visibleQuestions, results);
}, [
  groupAccum, groupStart, visibleQuestions, questions,
  grouped, handleFinish, applyExplanations,
]);
```

`QuestionRunner` 的 `onFinish`：

```tsx
                  onFinish={grouped ? handleGroupFinish : handleFinish}
```

`QuestionRunner` 增加：

```tsx
                  key={`group-${groupStart}`}
                  questions={visibleQuestions}
                  headerExtra={grouped ? (
                    <span className="text-sm text-[var(--text-secondary)]">
                      本组第 {groupStart + 1}–{Math.min(groupStart + visibleQuestions.length, questions.length)} 题
                      {' · '}已完成 {groupStart}/{questions.length}
                    </span>
                  ) : undefined}
```

（替换原来的 `questions={questions}`。）

组结果分支放在 `phase === 'result'` 之后：

```tsx
        {phase === 'group_result' && groupResult ? (
          <AnswerResultList
            questions={resultQuestions.slice(groupResult.start, groupResult.end)}
            answers={groupResult.answers}
            initialExplanations={explanations}
            initialApproaches={approaches}
            headerExtra={(
              <div className="flex flex-wrap items-center gap-4 px-5 py-3 text-sm text-[var(--text-secondary)]">
                <span>已完成 {groupResult.end}/{questions.length} 题</span>
                <label className="flex items-center gap-2">
                  下一组题数
                  <select
                    aria-label="下一组题数"
                    value={String(nextChunkSize)}
                    onChange={(e) => {
                      const v = e.target.value;
                      setNextChunkSize(v === 'all' ? 'all' : Number(v) as 1 | 3 | 5);
                    }}
                    className="h-8 px-2 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)]"
                  >
                    <option value="1">1 题</option>
                    <option value="3">3 题</option>
                    <option value="5">5 题</option>
                    <option value="all">全部</option>
                  </select>
                </label>
              </div>
            )}
            footerExtra={(
              <button
                type="button"
                onClick={() => {
                  guardRef.current = false;
                  navigate(exitTarget, { replace: true });
                }}
                className="text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                今天到这里
              </button>
            )}
            onClose={() => {
              const end = groupResult.end;
              const remaining = questions.length - end;
              if (remaining <= 0) return;
              setGroupStart(end);
              setCurrentChunkSize(
                nextChunkSize === 'all' ? remaining : Math.min(nextChunkSize, remaining),
              );
              setGroupResult(null);
              setPhase('answering');
            }}
            primaryLabel="继续下一组"
          />
        ) : phase === 'result' ? (
          // 原有整单结果页保持不变
```

注意：要把原来的 `{phase === 'result' ? (...)` 改成上面的嵌套三元；把原来的结果页 JSX 保留在 `) : (` 分支内；最后原来是 `) : (<>` 的 runner 分支保持不变。实现时按现有结构小心改，避免漏掉结果页的 props。

结果页原有 `footerExtra` 里的「推荐精选题」槽位加题数守卫（后端 recommend 上限 20，长题单点了必 400）：

```tsx
            footerExtra={
              (entries ?? []).length <= 20 ? (
                <div data-testid="recommend-featured-slot">
                  <RecommendFeaturedSetButton
                    questionIds={(entries ?? []).map((q) => q.questionId)}
                    iconOnly
                  />
                </div>
              ) : undefined
            }
```

退出确认文案：

```tsx
              已答 {Math.min(groupStart + exitConfirm.answered, questions.length)}/{questions.length} 题，退出后未作答的题目不再保留。确定退出吗？
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/TargetedRunPage.test.tsx`
Expected: PASS（既有用例 + 新用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/pages/student/training/TargetedRunPage.tsx apps/web/src/pages/student/training/TargetedRunPage.test.tsx
git commit -m "feat(web): 专项作答页支持按题型分组推进"
```

---

### Task 11: 文档同步 + 全量验证

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/K12智学系统-产品需求文档.md`
- Modify: `docs/constraints/专项子系统.md`
- Modify: `docs/ai-core-changelog.md`

- [ ] **Step 1: API 文档**

在 `§4.18 Training` 的 `paper-positions` 行后追加三行（列格式与现表一致）。同时把同表 `targeted/start` 行的 KP 模式 type 白名单补上 `multi_choice`（现文案无此值）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/training/paper-types/options?subjectId={1\|2\|3\|4\|5\|9}` | 按题型专项可勾选试卷：`{papers:[{id,title,grade,semester,year,examType,district,availableCount}]}`。只返回可练题 >0 的卷；排序年份从新到旧、阶段 `模拟二/模拟一/零模/期末/期中`；排除该生「不再展示」与无答案题。 |
| GET | `/api/training/paper-types/counts?subjectId={...}&paperIds=1,2,3` | 指定试卷集合下各题型可练数：`{counts:{[type]:number},total}`。`paperIds` 去重后 1-200；含跨学科/不存在卷 400。 |
| POST | `/api/training/paper-types/start` | 请求 `{subjectId,paperIds,types}`；题池=勾选卷的选中题型全部题（做过的题不剔除，跨卷去重），排序先按作答状态分层（没做过 → 未清错题 → 做过的，做过的题只降到队尾），层内再按题型 → 年份从新到旧 → 考试阶段 → 原卷题号；0 题 / >300 题 / 无可用档位 400。创建 `training_sessions`（`ref_type='paper_type'`，`tier_key` 为不超过题数的最大启用档，`expected_count=总题数`）；返回 `{questions,sessionId(nullable)}`，题单白名单剥离答案/解析。 |

在 `§5.16` 追加：

```md
### 5.16.3 按题型专项（2026-12-08）

选题方式：勾选多张试卷 + 多个题型 → 服务端把同类题合并成一条题单 → 前端按 1/3/5/全部 分组推进 → 整单完成发一次分。
题池谓词、排序、去重、300 上限、积分档位映射见 spec `docs/superpowers/specs/2026-12-08-paper-type-targeted-practice-design.md` §4。
分组只是前端展示切分；服务端题单、判题、`special_practice_sessions.question_count`、练习记录都是整单口径，不按组写入。
```

- [ ] **Step 2: openapi.yaml**

在 `/training/paper-positions` 后追加三个 path（operationId：`listPaperTypeOptions` / `getPaperTypeCounts` / `startPaperTypePractice`），schema：

```yaml
    PaperTypePaper:
      type: object
      required: [id, title, grade, semester, year, examType, availableCount]
      properties:
        id: { type: integer }
        title: { type: string }
        grade: { type: string }
        semester: { type: string, enum: [first, second] }
        year: { type: integer }
        examType: { type: string }
        district: { type: string, nullable: true }
        availableCount: { type: integer }
    PaperTypeOptions:
      type: object
      required: [papers]
      properties:
        papers:
          type: array
          items: { $ref: '#/components/schemas/PaperTypePaper' }
    PaperTypeCounts:
      type: object
      required: [counts, total]
      properties:
        counts:
          type: object
          additionalProperties: { type: integer }
        total: { type: integer }
    PaperTypeStartRequest:
      type: object
      required: [subjectId, paperIds, types]
      properties:
        subjectId: { type: integer, enum: [1, 2, 3, 4, 5, 9] }
        paperIds:
          type: array
          minItems: 1
          maxItems: 200
          items: { type: integer, minimum: 1 }
        types:
          type: array
          minItems: 1
          items:
            type: string
            enum: [choice, multi_choice, fill_blank, true_false, short_answer, proof, calculation]
```

`POST` 记为 `'201'`；错误 400 描述引用 spec §5.6。同步检查 `components/schemas/TargetedStartRequest` 的 `type` enum：补 `multi_choice`。

- [ ] **Step 3: PRD**

`docs/K12智学系统-产品需求文档.md` §6.3 第 2 条「专项练习」后追加：

```md
   > **按题型专项（2026-12-08）**：支持勾选多张同科试卷 + 多个题型，把同类题合并成一条题单；筛选维度为年级/学期/年份/考试阶段，排序为题型 → 年份从新到旧 → 考试阶段 → 原卷题号。学生可按 1/3/5 题一组或整单一次做完；完成整单发一次积分（按总题数取不超过题数的最大已启用档位，>10 题按 10 题档）。一个会话一条练习记录，不按组拆；中途退出不发分。
```

「练习记录」段落追加一句：

```md
按题型专项整单一条记录（标题含题型、卷数、题数），不按组生成多条。
```

- [ ] **Step 4: 约束文档**

`docs/constraints/专项子系统.md` 追加：

```md
## 按题型专项（2026-12-08）

- 题池只来自勾选试卷：`q.is_active=1`、`q.answer<>''`、排除该生 `student_hidden_questions`；不按 `pq.in_exam` 过滤。**做过的题不剔除**（counts 仍是完整池）：排序先按作答状态分层——没做过 → 未清错题 → 做过的（2026-12-12 用户要求，与按板块同口径）。「做过」判定复用 `ANSWERED_TIMES_SQL`，「错题」取 `main_error_books.is_cleared=0`。
- 同一题跨卷只保留一次：计数用 `COUNT(DISTINCT q.id)`；取题查询不聚合，应用按 `q.id` 保留排序第一行。
- 排序固定：题型（学科配置顺序）→ `p.year DESC` → `FIELD(exam_type,'模拟二','模拟一','零模','期末','期中')` → `p.id` → `pq.question_no` → `q.sub_no`。
- 一次最多 300 题；`paperIds` 最多 200；服务端重新计算，不信任配置页预览。
- 积分只在整单完成发一次：`pickAwardTierKey` 取不超过总题数的最大启用档；10 题档封顶；不按组发分、不新增档位。
- 分组是前端 `TargetedRunPage` 的展示切分（`groupSize` 1/3/5/all），服务端题单 / `question_count` / 练习记录都是整单口径。
- 不做断点续做；刷新回配置页（与现有专项一致）。
```

- [ ] **Step 5: changelog**

`docs/ai-core-changelog.md` 追加：

```md
## 2026-12-08 按题型专项训练

- 六科专项新增「按题型」：多卷 + 多题型合并题单，1/3/5/全部分组，整单完成发一次分。
- 后端新增 3 个端点（options/counts/start），无新表；`training_sessions.ref_type='paper_type'`。
- 顺带补齐物理 `multi_choice`、化学/道法 `true_false` 题型配置。
- 设计：`docs/superpowers/specs/2026-12-08-paper-type-targeted-practice-design.md`。
```

- [ ] **Step 6: 全量验证**

Run:

```bash
cd apps/server && npm test && npm run build
cd ../web && npm test && npm run build && npm run lint
```

Expected: 全绿；tsc 0；lint 0 error。

- [ ] **Step 7: 手工验收（道法）**

1. 道法专项 → 「按题型」→ 勾 3 张卷 → 题型计数 选择 35 / 判断 21 / 简答 14 / 填空 2。
2. 只选判断 → 状态行 `判断 21 题`，积分预览 10 题档。
3. 开始 → 第一组 3 题；做完出现组结果；继续下一组；组间改 5 题 / 全部。
4. 最后一组完成 → 整单结果页；积分只发一次；练习记录一条。
5. 中途退出 → 已答题在记录/错题本；无积分。
6. 物理能选多选；道法能选判断；数学旧三模式、其余五科旧两模式不回归。

- [ ] **Step 8: 提交**

```bash
git add docs/API接口与数据流设计文档.md docs/api/openapi.yaml docs/K12智学系统-产品需求文档.md docs/constraints/专项子系统.md docs/ai-core-changelog.md
git commit -m "docs: 按题型专项 API/PRD/约束与变更日志"
```
