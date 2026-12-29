# 真题三模式与试卷准备页实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在数学、物理真题考试中新增「选题测试」模式，并把模式选择弹层升级为独立的「试卷准备页」，同时保证整卷模拟、分段练习、家长端/练习记录/埋点等下游口径不被污染。

**Architecture:** 选题测试复用 `exam_sessions` / `exam_answers` 限时考试引擎，通过 `scope_key`（`full` 或 `selected:<题号>`）与 `question_ids` 限定会话范围；所有会话取题统一走 `loadSessionQuestions`。前端新增准备页与选题器；会话/结果响应带 `scope`/`questionNos`/`paperId`；家长端考试聚合只统计整卷，练习记录按 `examScope` 区分标题与标签。

**Tech Stack:** NestJS + mysql2 + Vitest（`apps/server`）；React + React Router 6 + Zustand + Tailwind CSS 变量 + Vitest/Testing Library（`apps/web`）；MySQL 幂等 SQL 迁移。

**Spec:** `docs/superpowers/specs/2026-12-20-exam-selection-modes-design.md`

## Global Constraints

- 仅数学（`subjectId=1`）、物理（`subjectId=4`）开放三模式与选题测试；其他学科保持现有整卷弹窗。
- 同一 `question_no` 下全部小问是一个整体，选题列表一项、展开为整组题目 ID。
- 选题测试时长 5–180 整数分钟；整卷模拟 10–300 整数分钟；选题不发任何积分。
- 不可改 `PaperPracticeRunPage` 或分段练习会话/批次/积分语义。
- 用户界面禁用 emoji，只用线性 SVG；配色/圆角/阴影/字号全部使用 `style.md` 现有 CSS 变量。
- 测试：`apps/server` 与 `apps/web` 均为 vitest `globals: false`，组件测试文件必须自带 `afterEach(() => cleanup())`。
- `updated_at` 只用列级 `ON UPDATE CURRENT_TIMESTAMP(3)`，不建触发器；新增表/列/索引必须同步 `tools/db/schema.sql` 与幂等迁移。
- 所有给用户的验证入口收口成一条命令；本计划内执行命令按任务列出，收尾只给一条。
- API 变更必须同步 `docs/API接口与数据流设计文档.md` 与 `docs/api/openapi.yaml`。

---

### Task 1: 数据库迁移与 schema 同步

**Files:**
- Create: `tools/db/migrations/2026-12-20_exam_selection_scope.sql`
- Modify: `tools/db/schema.sql:485-500`

**Interfaces:**
- Produces: `exam_sessions.scope_key VARCHAR(512) NOT NULL DEFAULT 'full'`、`exam_sessions.question_ids JSON DEFAULT NULL`、索引 `idx_es_student_paper_scope (student_id, paper_id, status, scope_key)`。

- [ ] **Step 1: 写幂等迁移**

创建 `tools/db/migrations/2026-12-20_exam_selection_scope.sql`：

```sql
-- 2026-12-20 真题选题测试：给 exam_sessions 增加范围字段。
-- scope_key: full=整卷模拟；selected:<排序题号逗号拼接>=选题测试。
-- question_ids: 选题测试展开后的题目 ID 数组（排序去重）；NULL=整卷。
-- 幂等：列/索引存在则跳过。

SET @has_scope_key := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'exam_sessions'
    AND COLUMN_NAME = 'scope_key'
);
SET @ddl := IF(
  @has_scope_key = 0,
  "ALTER TABLE exam_sessions ADD COLUMN scope_key VARCHAR(512) NOT NULL DEFAULT 'full' COMMENT 'full=整卷模拟；selected:<排序题号逗号拼接>=选题测试' AFTER subject_id",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_question_ids := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'exam_sessions'
    AND COLUMN_NAME = 'question_ids'
);
SET @ddl := IF(
  @has_question_ids = 0,
  "ALTER TABLE exam_sessions ADD COLUMN question_ids JSON DEFAULT NULL COMMENT '选题测试展开后的题目ID数组（排序去重）；NULL=整卷' AFTER scope_key",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_idx_scope := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'exam_sessions'
    AND INDEX_NAME = 'idx_es_student_paper_scope'
);
SET @ddl := IF(
  @has_idx_scope = 0,
  'ALTER TABLE exam_sessions ADD KEY idx_es_student_paper_scope (student_id, paper_id, status, scope_key)',
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
```

- [ ] **Step 2: 同步 schema.sql**

在 `tools/db/schema.sql` 的 `exam_sessions` 表定义中，`subject_id BIGINT NOT NULL,` 后插入：

```sql
  scope_key VARCHAR(512) NOT NULL DEFAULT 'full' COMMENT 'full=整卷模拟；selected:<排序题号逗号拼接>=选题测试',
  question_ids JSON DEFAULT NULL COMMENT '选题测试展开后的题目ID数组（排序去重）；NULL=整卷',
```

并在 `KEY idx_es_student_status (student_id, status),` 后插入：

```sql
  KEY idx_es_student_paper_scope (student_id, paper_id, status, scope_key),
```

- [ ] **Step 3: 验证迁移幂等与 schema 对账**

Run（本地 MySQL 可连接时）：

```bash
set -a; source .env; set +a; MYSQL_PWD="$DB_PASSWORD" mysql -h 127.0.0.1 -P "${DB_PORT:-3306}" -u "$DB_USER" "$DB_NAME" < tools/db/migrations/2026-12-20_exam_selection_scope.sql && MYSQL_PWD="$DB_PASSWORD" mysql -h 127.0.0.1 -P "${DB_PORT:-3306}" -u "$DB_USER" "$DB_NAME" < tools/db/migrations/2026-12-20_exam_selection_scope.sql && python3 tools/db/schema_reconcile.py
```

Expected: 两次执行均成功；对账无差异。若本机 MySQL 未运行，在计划执行记录里注明跳过，并在收尾统一补跑。

- [ ] **Step 4: Commit**

```bash
git add tools/db/migrations/2026-12-20_exam_selection_scope.sql tools/db/schema.sql
git commit -m "feat(db): exam_sessions 增加选题测试范围字段"
```

---

### Task 2: 后端范围工具、DTO、仓储与选题会话创建/续考

**Files:**
- Create: `apps/server/src/common/exam-scope.util.ts`
- Create: `apps/server/src/common/exam-scope.util.test.ts`
- Modify: `apps/server/src/modules/exams/dto/session-create.dto.ts`
- Modify: `apps/server/src/modules/exams/dto/paper-query.dto.ts`
- Modify: `apps/server/src/database/repositories/exam-sessions.repo.ts`
- Modify: `apps/server/src/modules/exams/exams.service.ts:27-171`
- Test: `apps/server/src/modules/exams/exams.service.test.ts`
- Test: `apps/server/src/database/repositories/exam-sessions.repo.test.ts`

**Interfaces:**
- Produces:
  - `ExamScope = 'full' | 'selected'`
  - `examScopeOf(scopeKey: string): ExamScope`
  - `selectedScopeKey(questionNos: number[]): string`
  - `parseScopeQuestionNos(scopeKey: string): number[]`
  - `parseSessionQuestionIdList(raw: unknown): number[] | null`（`null` = 整卷；非法抛 `InvalidExamScopeError`）
  - `examPracticeTitle(paperTitle: string, scopeKey: string): string`
  - Repo：`create(row)` 增加 `scopeKey?: string`、`questionIds?: number[] | null`；`findInProgressByStudentPaper(studentId, paperId, scopeKey = 'full')`；`countActiveSelectedSessions(studentId, paperId)`；`listInProgressByStudentPaper(studentId, paperId)`。
  - DTO：`SessionCreateDto.questionNos?: number[] | null`；`SessionCreatedDto/SessionStateDto/ExamSummaryDto` 增加 `paperId: number; scope: ExamScope; questionNos?: number[]`；`PaperDetailDto` 增加 `subjectId: number` 与每题 `subNo`/`materialPosition`/`hasAnswer: boolean`。

- [ ] **Step 1: 写范围工具与失败测试**

创建 `apps/server/src/common/exam-scope.util.ts`：

```ts
export type ExamScope = 'full' | 'selected';

export const FULL_SCOPE_KEY = 'full';
export const SELECTED_SCOPE_PREFIX = 'selected:';

export class InvalidExamScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidExamScopeError';
  }
}

export function examScopeOf(scopeKey: string): ExamScope {
  return scopeKey.startsWith(SELECTED_SCOPE_PREFIX) ? 'selected' : 'full';
}

export function selectedScopeKey(questionNos: number[]): string {
  const unique = [...new Set(questionNos)].sort((a, b) => a - b);
  return `${SELECTED_SCOPE_PREFIX}${unique.join(',')}`;
}

export function parseScopeQuestionNos(scopeKey: string): number[] {
  if (!scopeKey.startsWith(SELECTED_SCOPE_PREFIX)) return [];
  const raw = scopeKey.slice(SELECTED_SCOPE_PREFIX.length);
  if (!raw) return [];
  return [...new Set(
    raw.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0),
  )].sort((a, b) => a - b);
}

/** null=整卷；合法返回排序去重的正整数数组；非法抛 InvalidExamScopeError。 */
export function parseSessionQuestionIdList(raw: unknown): number[] | null {
  if (raw === null || raw === undefined) return null;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new InvalidExamScopeError('question_ids 不是合法 JSON');
    }
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new InvalidExamScopeError('question_ids 必须是非空数组');
  }
  const ids = value.map((v) => Number(v));
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw new InvalidExamScopeError('question_ids 含非法题目 id');
  }
  return [...new Set(ids)].sort((a, b) => a - b);
}

function formatQuestionNoSummary(nos: number[]): string {
  if (nos.length === 0) return '';
  const head = nos.length <= 6
    ? nos.join('、')
    : `${nos.slice(0, 3).join('、')} 等 ${nos.length} 题`;
  return nos.length <= 6 ? `第 ${head} 题` : `第 ${head}`;
}

export function examPracticeTitle(paperTitle: string, scopeKey: string): string {
  const base = paperTitle.trim();
  if (examScopeOf(scopeKey) !== 'selected') return base;
  const summary = formatQuestionNoSummary(parseScopeQuestionNos(scopeKey));
  const title = summary ? `选题测试：${base || '真题'} · ${summary}` : `选题测试：${base || '真题'}`;
  return title.slice(0, 120);
}
```

创建 `apps/server/src/common/exam-scope.util.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import {
  InvalidExamScopeError,
  examPracticeTitle,
  examScopeOf,
  parseScopeQuestionNos,
  parseSessionQuestionIdList,
  selectedScopeKey,
} from './exam-scope.util.js';

describe('exam-scope.util', () => {
  it('selectedScopeKey 去重升序并生成 scope_key', () => {
    expect(selectedScopeKey([26, 12, 26])).toBe('selected:12,26');
    expect(examScopeOf('full')).toBe('full');
    expect(examScopeOf('selected:12,26')).toBe('selected');
    expect(parseScopeQuestionNos('selected:26,12')).toEqual([12, 26]);
    expect(parseScopeQuestionNos('full')).toEqual([]);
  });

  it('parseSessionQuestionIdList：null 为整卷，兼容字符串/数组，非法抛错', () => {
    expect(parseSessionQuestionIdList(null)).toBeNull();
    expect(parseSessionQuestionIdList('[3, 1, 3]')).toEqual([1, 3]);
    expect(parseSessionQuestionIdList([2, 1])).toEqual([1, 2]);
    for (const bad of ['{bad', '[]', '{}', [0], ['x'], []]) {
      expect(() => parseSessionQuestionIdList(bad)).toThrow(InvalidExamScopeError);
    }
  });

  it('examPracticeTitle：整卷原样；选题带题号摘要并截断到 120 字', () => {
    expect(examPracticeTitle('2025 海淀一模', 'full')).toBe('2025 海淀一模');
    expect(examPracticeTitle('2025 海淀一模', 'selected:12,26'))
      .toBe('选题测试：2025 海淀一模 · 第 12、26 题');
    expect(examPracticeTitle('卷', 'selected:1,2,3,4,5,6,7,8'))
      .toBe('选题测试：卷 · 第 1、2、3 等 8 题');
    const long = '长'.repeat(100);
    expect(examPracticeTitle(long, 'selected:1').length).toBe(120);
  });
});
```

- [ ] **Step 2: 运行失败测试**

Run: `cd apps/server && npx vitest run src/common/exam-scope.util.test.ts`
Expected: FAIL —— 模块不存在（实现后转绿）。

- [ ] **Step 3: 扩展 DTO**

`apps/server/src/modules/exams/dto/session-create.dto.ts`：

```ts
import type { ExamScope } from '../../../common/exam-scope.util.js';

export interface SessionCreateDto {
  paperId: number;
  durationMinutes: number;
  judgeConsent?: 'allowed' | 'denied';
  /** 选题测试：原卷题号数组；不传或 null = 整卷模拟。 */
  questionNos?: number[] | null;
}

export interface SessionCreatedDto {
  sessionId: number;
  paperId: number;
  scope: ExamScope;
  questionNos?: number[];
  paperTitle: string;
  status?: 'in_progress' | 'submitted';
  deadlineAt: Date;
  remainingSeconds: number;
  questions: SessionQuestionDto[];
}

export interface SessionStateDto {
  sessionId: number;
  paperId: number;
  scope: ExamScope;
  questionNos?: number[];
  paperTitle: string;
  status: 'in_progress' | 'submitted';
  deadlineAt: Date;
  remainingSeconds: number;
  questions: SessionQuestionDto[];
  answered: Record<number, { answerText: string | null }>;
}

export interface ExamSummaryDto {
  paperId: number;
  scope: ExamScope;
  questionNos?: number[];
  correctCount: number;
  totalCount: number;
  accuracy: number;
  objectiveCount: number;
  subjectiveCount: number;
  partialCount?: number;
  unscoredCount: number;
  points?: PointsAwardDto;
}

/** GET /api/exams/sessions/in-progress 条目。 */
export interface InProgressExamSessionDto {
  sessionId: number;
  paperId: number;
  scope: ExamScope;
  questionNos?: number[];
  durationMinutes: number;
  deadlineAt: Date;
  remainingSeconds: number;
  questionCount: number;
}
```

`apps/server/src/modules/exams/dto/paper-query.dto.ts` 的 `PaperDetailDto` 改为：

```ts
export interface PaperDetailDto {
  id: number;
  title: string;
  subjectId: number;
  durationMinutes: number;
  questions: Array<{
    questionId: number;
    questionNo: number;
    subNo: number;
    text: string;
    type: string;
    options: unknown[] | null;
    materialText: string | null;
    materialUrl: string | null;
    materialPosition: string | null;
    hasAnswer: boolean;
  }>;
}
```

- [ ] **Step 4: 扩展 ExamSessionsRepository**

`ExamSessionRow` 增加：

```ts
  scope_key: string;
  question_ids: unknown;
```

`create` 改为：

```ts
  async create(row: {
    studentId: number;
    paperId: number;
    subjectId: number;
    durationMinutes: number;
    deadlineAt: Date;
    judgeConsent?: 'allowed' | 'denied' | null;
    scopeKey?: string;
    questionIds?: number[] | null;
  }): Promise<number> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `INSERT INTO exam_sessions
         (student_id, paper_id, subject_id, judge_consent, duration_minutes, deadline_at, scope_key, question_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.studentId, row.paperId, row.subjectId, row.judgeConsent ?? null,
        row.durationMinutes, row.deadlineAt,
        row.scopeKey ?? 'full',
        row.questionIds == null ? null : JSON.stringify(row.questionIds),
      ],
    );
    return result.insertId;
  }
```

`findInProgressByStudentPaper` 改为按范围查找：

```ts
  async findInProgressByStudentPaper(
    studentId: number,
    paperId: number,
    scopeKey = 'full',
  ): Promise<ExamSessionRow | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress' AND scope_key = ?
       ORDER BY id DESC LIMIT 1`,
      [studentId, paperId, scopeKey],
    );
    return (rows[0] as ExamSessionRow) ?? null;
  }

  async countActiveSelectedSessions(studentId: number, paperId: number): Promise<number> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress'
         AND scope_key LIKE 'selected:%' AND deadline_at > NOW(3)`,
      [studentId, paperId],
    );
    return Number((rows[0] as { cnt?: number | string } | undefined)?.cnt ?? 0);
  }

  async listInProgressByStudentPaper(studentId: number, paperId: number): Promise<ExamSessionRow[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM exam_sessions
       WHERE student_id = ? AND paper_id = ? AND status = 'in_progress' AND deadline_at > NOW(3)
       ORDER BY (scope_key = 'full') DESC, started_at DESC, id DESC`,
      [studentId, paperId],
    );
    return rows as ExamSessionRow[];
  }
```

- [ ] **Step 5: 写 createSession 测试**

在 `apps/server/src/modules/exams/exams.service.test.ts` 追加（复用文件内 `mk` / `mkSvc` / `paperRow` / `paperQuestions` / `sessionRow`）：

```ts
describe('ExamsService.createSession — 选题测试', () => {
  const twoGroupQuestions = [
    ...paperQuestions,
    { questionId: 13, questionNo: 2, subNo: 1, text: '第 2 题第(1)问', type: 'choice', options: null, hasAnswer: 1 },
  ];
  const mkSelected = (overrides: any = {}) => mk({
    examPapersRepo: papersRepoWith(twoGroupQuestions),
    ...overrides,
  });

  it('传 questionNos：展开同题号全部小问、返回 scope/questionNos/paperId、落 scope_key 与 question_ids', async () => {
    const deps = mkSelected();
    const r = await mkSvc(deps).createSession(1, {
      paperId: 5, durationMinutes: 15, questionNos: [2],
    });
    expect(r).toMatchObject({ scope: 'selected', questionNos: [2], paperId: 5 });
    expect(r.questions.map((q) => q.questionId)).toEqual([11, 13]);
    expect(deps.examSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      scopeKey: 'selected:2', questionIds: [11, 13], durationMinutes: 15,
    }));
    expect(deps.examSessionsRepo.findInProgressByStudentPaper).toHaveBeenCalledWith(1, 5, 'selected:2');
  });

  it('选题时长边界：5/180 通过，4/181/小数 400', async () => {
    for (const durationMinutes of [5, 180]) {
      await expect(mkSvc(mkSelected()).createSession(1, { paperId: 5, durationMinutes, questionNos: [1] }))
        .resolves.toMatchObject({ scope: 'selected' });
    }
    for (const durationMinutes of [4, 181, 15.5]) {
      await expect(mkSvc(mkSelected()).createSession(1, { paperId: 5, durationMinutes, questionNos: [1] }))
        .rejects.toMatchObject({ status: 400 });
    }
  });

  it('questionNos 空数组/含其他卷题号 → 400 且不建会话', async () => {
    for (const questionNos of [[], [99], [0]]) {
      const deps = mkSelected();
      await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos }))
        .rejects.toMatchObject({ status: 400 });
      expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
    }
  });

  it('并行上限：无既有同范围会话且已有 3 场 → 409 code 4104', async () => {
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        countActiveSelectedSessions: vi.fn().mockResolvedValue(3),
      },
    });
    await expect(mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] }))
      .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 4104 }) });
  });

  it('同范围续考不占名额、不重置 deadline', async () => {
    const deadlineAt = new Date(Date.now() + 300000);
    const existing = sessionRow({ scope_key: 'selected:1', question_ids: '[10]', deadline_at: deadlineAt });
    const deps = mkSelected({
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findInProgressByStudentPaper: vi.fn().mockResolvedValue(existing),
        countActiveSelectedSessions: vi.fn().mockResolvedValue(3),
      },
    });
    const r = await mkSvc(deps).createSession(1, { paperId: 5, durationMinutes: 15, questionNos: [1] });
    expect(r.sessionId).toBe(77);
    expect(r.deadlineAt).toBe(deadlineAt);
    expect(r.scope).toBe('selected');
    expect(deps.examSessionsRepo.countActiveSelectedSessions).not.toHaveBeenCalled();
    expect(deps.examSessionsRepo.create).not.toHaveBeenCalled();
  });
});
```

在 `exam-sessions.repo.test.ts` 追加：

```ts
describe('ExamSessionsRepository — scope 字段', () => {
  it('create 写入 scope_key 与 question_ids JSON；缺省落入 full/null', async () => {
    const pool = mockPool([{ affectedRows: 1, insertId: 9 }]);
    const repo = new ExamSessionsRepository(pool as any);
    await repo.create({
      studentId: 7, paperId: 5, subjectId: 1, durationMinutes: 15,
      deadlineAt: new Date('2026-12-20T10:00:00Z'), scopeKey: 'selected:12,26', questionIds: [10, 11],
    });
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('scope_key, question_ids');
    expect(params.slice(6)).toEqual(['selected:12,26', '[10,11]']);
  });

  it('findInProgressByStudentPaper 按 scope_key 隔离', async () => {
    const pool = mockPool([]);
    const repo = new ExamSessionsRepository(pool as any);
    await repo.findInProgressByStudentPaper(7, 5, 'selected:12');
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain('scope_key = ?');
    expect(params).toEqual([7, 5, 'selected:12']);
  });

  it('countActiveSelectedSessions 只数未过期选题会话', async () => {
    const pool = mockPool([{ cnt: 2 }]);
    const repo = new ExamSessionsRepository(pool as any);
    await expect(repo.countActiveSelectedSessions(7, 5)).resolves.toBe(2);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain("scope_key LIKE 'selected:%'");
    expect(sql).toContain('deadline_at > NOW(3)');
    expect(params).toEqual([7, 5]);
  });
});
```

- [ ] **Step 6: 实现 createSession 分支**

在 `exams.service.ts` 顶部导入范围工具与 DTO（同时补 `InternalServerErrorException` 与 `type PaperQuestionRow` 从 `../../database/repositories/exam-papers.repo.js` 导入）：

```ts
import { InternalServerErrorException } from '@nestjs/common';
import type { PaperQuestionRow } from '../../database/repositories/exam-papers.repo.js';
import {
  FULL_SCOPE_KEY,
  InvalidExamScopeError,
  examScopeOf,
  parseScopeQuestionNos,
  parseSessionQuestionIdList,
  selectedScopeKey,
  type ExamScope,
} from '../../common/exam-scope.util.js';
```

将 `createSession` 替换为如下结构（保留原有 judgeConsent 解析与整卷续考逻辑）：

```ts
  async createSession(studentId: number, dto: SessionCreateDto): Promise<SessionCreatedDto> {
    const paper = await this.examPapersRepo.findById(dto.paperId);
    if (!paper) throw new NotFoundException(`试卷不存在：${dto.paperId}`);
    const judgeConsent = parseJudgeConsent(dto.judgeConsent);
    const hasSelected = dto.questionNos !== undefined && dto.questionNos !== null;

    if (!hasSelected) {
      const duration = dto.durationMinutes;
      if (!Number.isInteger(duration) || duration < MIN_DURATION || duration > MAX_DURATION) {
        throw new BadRequestException(`durationMinutes 仅允许 ${MIN_DURATION}-${MAX_DURATION} 的整数`);
      }
      const existing = await this.examSessionsRepo.findInProgressByStudentPaper(
        studentId, dto.paperId, FULL_SCOPE_KEY,
      );
      if (existing) {
        if (judgeConsent) {
          await this.examSessionsRepo.updateJudgeConsent(existing.id, judgeConsent);
          existing.judge_consent = judgeConsent;
        }
        if (this.isExpired(existing)) {
          await this.finalizeSession(existing);
          return {
            sessionId: existing.id, paperId: existing.paper_id, scope: 'full',
            paperTitle: paper.title, status: 'submitted',
            deadlineAt: existing.deadline_at, remainingSeconds: 0,
            questions: await this.loadSessionQuestions(existing),
          };
        }
        return {
          sessionId: existing.id, paperId: existing.paper_id, scope: 'full',
          paperTitle: paper.title, deadlineAt: existing.deadline_at,
          remainingSeconds: this.remainingSeconds(existing),
          questions: await this.loadSessionQuestions(existing),
        };
      }
      const deadlineAt = new Date(Date.now() + duration * 60000);
      const sessionId = await this.examSessionsRepo.create({
        studentId, paperId: dto.paperId, subjectId: paper.subject_id!,
        durationMinutes: duration, deadlineAt, judgeConsent: judgeConsent ?? null,
        scopeKey: FULL_SCOPE_KEY, questionIds: null,
      });
      const created = sessionRowStub(sessionId, dto.paperId, paper.subject_id!, FULL_SCOPE_KEY, null);
      return {
        sessionId, paperId: dto.paperId, scope: 'full', paperTitle: paper.title,
        deadlineAt, remainingSeconds: this.remainingSeconds({ deadline_at: deadlineAt }),
        questions: await this.loadSessionQuestions(created),
      };
    }

    const rawNos = dto.questionNos!;
    if (!Array.isArray(rawNos) || rawNos.length === 0
      || rawNos.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new BadRequestException('questionNos 须为非空正整数数组');
    }
    const duration = dto.durationMinutes;
    if (!Number.isInteger(duration) || duration < 5 || duration > 180) {
      throw new BadRequestException('选题测试时长仅允许 5–180 分钟');
    }
    const questionNos = [...new Set(rawNos)].sort((a, b) => a - b);
    const scopeKey = selectedScopeKey(questionNos);
    if (scopeKey.length > 512) throw new BadRequestException('选题数量过多');

    const allQuestions = await this.examPapersRepo.findQuestionsByPaperId(dto.paperId);
    const noSet = new Set(questionNos);
    const availableNos = new Set(allQuestions.map((q) => Number(q.questionNo)));
    if (questionNos.some((n) => !availableNos.has(n))) {
      throw new BadRequestException('题目不在该试卷题单中');
    }
    const selectedQuestions = allQuestions.filter((q) => noSet.has(Number(q.questionNo)));
    const questionIds = [...new Set(selectedQuestions.map((q) => Number(q.questionId)))].sort((a, b) => a - b);
    if (questionIds.length === 0) throw new BadRequestException('题目不在该试卷题单中');

    const existing = await this.examSessionsRepo.findInProgressByStudentPaper(
      studentId, dto.paperId, scopeKey,
    );
    if (existing) {
      if (judgeConsent) {
        await this.examSessionsRepo.updateJudgeConsent(existing.id, judgeConsent);
        existing.judge_consent = judgeConsent;
      }
      if (this.isExpired(existing)) {
        await this.finalizeSession(existing);
        return {
          sessionId: existing.id, paperId: existing.paper_id, scope: 'selected', questionNos,
          paperTitle: paper.title, status: 'submitted',
          deadlineAt: existing.deadline_at, remainingSeconds: 0,
          questions: await this.loadSessionQuestions(existing),
        };
      }
      return {
        sessionId: existing.id, paperId: existing.paper_id, scope: 'selected', questionNos,
        paperTitle: paper.title, deadlineAt: existing.deadline_at,
        remainingSeconds: this.remainingSeconds(existing),
        questions: await this.loadSessionQuestions(existing),
      };
    }

    const activeSelected = await this.examSessionsRepo.countActiveSelectedSessions(studentId, dto.paperId);
    if (activeSelected >= 3) {
      throw new ConflictException({
        code: 4104,
        message: '本卷进行中的选题测试已达上限，请先完成其中一场',
      });
    }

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
  }
```

说明：`sessionRowStub` 是不落库、仅供 `loadSessionQuestions` 使用的内存行，放在 `exams.service.ts` 文件内：

```ts
function sessionRowStub(
  id: number, paperId: number, subjectId: number, scopeKey: string, questionIds: number[] | null,
): ExamSessionRow {
  const now = new Date();
  return {
    id, student_id: 0, paper_id: paperId, subject_id: subjectId, judge_consent: null,
    status: 'in_progress', duration_minutes: 0, started_at: now, deadline_at: now,
    submitted_at: null, created_at: now, updated_at: now,
    scope_key: scopeKey, question_ids: questionIds,
  };
}
```

注意：新分支使用 `this.loadSessionQuestions`，在 Task 3 实现前会编译失败；本任务先写一个临时最小实现（Task 3 完善）：

```ts
  private async loadSessionQuestions(session: ExamSessionRow): Promise<PaperQuestionRow[]> {
    const all = await this.examPapersRepo.findQuestionsByPaperId(session.paper_id);
    let ids: number[] | null;
    try {
      ids = parseSessionQuestionIdList(session.question_ids);
    } catch (err) {
      this.logger.error(`invalid exam session question_ids (session=${session.id}): ${String(err)}`);
      throw new InternalServerErrorException('考试会话题目范围数据异常');
    }
    if (ids === null) return all;
    const set = new Set(ids);
    const scoped = all.filter((q) => set.has(Number(q.questionId)));
    if (scoped.length === 0) {
      this.logger.error(`empty exam session question scope (session=${session.id})`);
      throw new InternalServerErrorException('考试会话题目范围数据异常');
    }
    return scoped;
  }
```

- [ ] **Step 7: 运行测试并修正**

Run: `cd apps/server && npx vitest run src/common/exam-scope.util.test.ts src/database/repositories/exam-sessions.repo.test.ts src/modules/exams/exams.service.test.ts`
Expected: 新用例通过，旧整卷用例仅因新增响应字段/调用参数变化而需按新契约更新 `findInProgressByStudentPaper` 断言（补第三个参数 `'full'`）。

- [ ] **Step 8: Commit**

```bash
git add apps/server/src/common/exam-scope.util.ts apps/server/src/common/exam-scope.util.test.ts apps/server/src/modules/exams/dto apps/server/src/database/repositories/exam-sessions.repo.ts apps/server/src/database/repositories/exam-sessions.repo.test.ts apps/server/src/modules/exams/exams.service.ts apps/server/src/modules/exams/exams.service.test.ts
git commit -m "feat(exams): 支持选题测试会话创建、续考与并行上限"
```

---

### Task 3: 会话范围取题贯穿全部路径、积分与既有测试修正

**Files:**
- Modify: `apps/server/src/modules/exams/exams.service.ts`（`getSession` / `submitAnswer` / `submit` / `finalizeSession` / `getResults` / `loadSessionQuestions`）
- Test: `apps/server/src/modules/exams/exams.service.test.ts`

**Interfaces:**
- Consumes Task 2：`loadSessionQuestions`、`examScopeOf`、`parseScopeQuestionNos`、`sessionRowStub`。
- Produces：所有会话路径返回范围字段；选题会话不发积分；`exam_submitted` props 带 `scope`。

- [ ] **Step 1: 写范围过滤与积分测试**

在 `exams.service.test.ts` 追加：

```ts
describe('ExamsService — 选题会话范围贯穿', () => {
  const selectedSession = (o: any = {}) => sessionRow({
    scope_key: 'selected:1,2', question_ids: '[10, 11]', ...o,
  });

  it('getSession 只返回选中题并带 scope/questionNos/paperId', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession()),
      },
    });
    const r = await mkSvc(deps).getSession(1, 77);
    expect(r).toMatchObject({ scope: 'selected', questionNos: [1, 2], paperId: 5 });
    expect(r.questions.map((q) => q.questionId)).toEqual([10, 11]);
  });

  it('submitAnswer 拒绝不在会话范围的题', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession()),
      },
    });
    await expect(mkSvc(deps).submitAnswer(1, 77, { questionId: 12, answerText: 'x' }))
      .rejects.toMatchObject({ status: 400, message: '题目不在本次考试题单中' });
  });

  it('finalize 只处理选中题，不写未选中错题；选题不发积分；props 带 scope/selectedQuestionCount', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWith([paperQuestions[0], objectiveSecondQuestion, paperQuestions[2]]),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession({ question_ids: '[10]' })),
        findAnswersBySession: vi.fn().mockResolvedValue([]),
      },
    });
    const r = await mkSvc(deps).submit(1, 77);
    expect(r).toMatchObject({ scope: 'selected', questionNos: [1], paperId: 5 });
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledTimes(1);
    expect(deps.examSessionsRepo.upsertAnswer).toHaveBeenCalledWith(expect.objectContaining({ questionId: 10 }));
    expect(deps.mainErrorRepo.create).toHaveBeenCalledTimes(1);
    expect(deps.pointsService.award).not.toHaveBeenCalled();
    expect(r.points).toBeUndefined();
    expect(deps.events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'exam_submitted',
      props: { paperId: 5, scope: 'selected', selectedQuestionCount: 1 },
    }));
  });

  it('整卷 finalize 仍发积分且 props 为 scope=full', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(sessionRow()),
      },
    });
    await mkSvc(deps).submit(1, 77);
    expect(deps.pointsService.award).toHaveBeenCalledTimes(1);
    expect(deps.events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'exam_submitted', props: { paperId: 5, scope: 'full' },
    }));
  });

  it('question_ids 非法或与可考题交集为空 → 500 + logger.error', async () => {
    for (const question_ids of ['{bad', '[]', '[99999]']) {
      const deps = mk({
        examPapersRepo: papersRepoWithPaper(),
        examSessionsRepo: {
          ...mk().examSessionsRepo,
          findById: vi.fn().mockResolvedValue(selectedSession({ question_ids })),
        },
      });
      await expect(mkSvc(deps).getSession(1, 77)).rejects.toMatchObject({ status: 500 });
    }
    const badDeps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        findById: vi.fn().mockResolvedValue(selectedSession({ question_ids: '[]' })),
      },
    });
    const svc = mkSvc(badDeps);
    const errorSpy = vi.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
    await expect(svc.getSession(1, 77)).rejects.toMatchObject({ status: 500 });
    expect(errorSpy).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/exams/exams.service.test.ts -t "选题会话范围贯穿"`
Expected: FAIL（当前路径仍用全卷题单/响应缺字段/仍发积分）。

- [ ] **Step 3: 逐路径替换并补范围字段**

在 `exams.service.ts` 内执行以下替换（`loadSessionQuestions` 已由 Task 2 建好，保持硬失败逻辑）：

1. 新增私有方法：

```ts
  private scopeFields(session: ExamSessionRow): {
    paperId: number; scope: ExamScope; questionNos?: number[];
  } {
    const scopeKey = session.scope_key ?? FULL_SCOPE_KEY;
    const scope = examScopeOf(scopeKey);
    return scope === 'selected'
      ? { paperId: Number(session.paper_id), scope, questionNos: parseScopeQuestionNos(scopeKey) }
      : { paperId: Number(session.paper_id), scope };
  }
```

2. `getSession`：两处 `this.loadQuestions(session.paper_id)` 改为 `this.loadSessionQuestions(session)`；返回对象展开 `...this.scopeFields(session)`。`submitted`、过期、进行中三个分支都要加。

3. `submitAnswer`：

```ts
    const questions = await this.loadSessionQuestions(session);
    const q = questions.find((x) => x.questionId === dto.questionId);
    if (!q) throw new BadRequestException('题目不在本次考试题单中');
```

4. `submit` 已交卷分支：

```ts
    if (session.status === 'submitted') {
      const questions = await this.loadSessionQuestions(session);
      const answers = await this.examSessionsRepo.findAnswersBySession(sessionId);
      const subjectiveIds = new Set(
        questions.filter((q) => SUBJECTIVE_TYPES.has(q.type)).map((q) => q.questionId),
      );
      return {
        ...this.summarize(
          questions.length, answers,
          new Set(questions.map((q) => q.questionId)), subjectiveIds,
        ),
        ...this.scopeFields(session),
      };
    }
```

5. `finalizeSession`：`const questions = await this.loadSessionQuestions(session);`；替换 `awardPaperPoints` 块为：

```ts
    const scope = this.scopeFields(session);
    const points = scope.scope === 'full'
      ? toPointsAwardDto(await this.awardPaperPoints(session.student_id, session.id, session.subject_id))
      : undefined;
```

事件 props：

```ts
      props: {
        paperId: session.paper_id,
        scope: scope.scope,
        ...(scope.scope === 'selected' ? { selectedQuestionCount: scope.questionNos!.length } : {}),
      },
```

返回：

```ts
    return {
      ...this.summarize(questions.length, finalAnswers,
        new Set(questions.map((q) => q.questionId)), subjectiveIds),
      ...scope,
      ...(points !== undefined ? { points } : {}),
    };
```

6. `getResults` 返回：

```ts
    return { ...summary, ...this.scopeFields(session), items };
```

7. 删除已无引用的 `loadQuestions(paperId)` 私有方法（若仍被其他地方使用则保留；执行前 `grep -n "loadQuestions(" apps/server/src/modules/exams/exams.service.ts` 确认只被会话路径调用）。

- [ ] **Step 4: 运行全部 exams 测试**

Run: `cd apps/server && npx vitest run src/modules/exams src/common/exam-scope.util.test.ts src/database/repositories/exam-sessions.repo.test.ts`
Expected: PASS。同步更新旧测试：`getResults/submit/getSession/createSession` 断言补 `paperId`、`scope: 'full'`；旧埋点断言 `props: { paperId: 5 }` 改为 `{ paperId: 5, scope: 'full' }`。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/modules/exams/exams.service.ts apps/server/src/modules/exams/exams.service.test.ts
git commit -m "feat(exams): 会话题单统一按 scope 过滤并跳过选题积分"
```

---

### Task 4: 进行中会话接口、路由顺序与试卷详情增强

**Files:**
- Modify: `apps/server/src/modules/exams/exams.controller.ts`
- Modify: `apps/server/src/modules/exams/exams.service.ts`
- Create: `apps/server/src/modules/exams/exams.controller.test.ts`
- Test: `apps/server/src/modules/exams/exams.service.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/exams/sessions/in-progress?paperId=12` → `{ items: InProgressExamSessionDto[] }`
  - `ExamsService.listInProgress(studentId: number, paperId: number): Promise<{ items: InProgressExamSessionDto[] }>`
  - `GET /api/exams/papers/:id` 返回 `subjectId` 与每题 `hasAnswer`（并带 `subNo`/`materialPosition`）。

- [ ] **Step 1: 写测试**

在 `exams.service.test.ts` 追加：

```ts
describe('ExamsService.listInProgress', () => {
  it('返回未过期整卷/选题会话并按 scope/题目范围计算题数', async () => {
    const full = sessionRow({ id: 90, scope_key: 'full', question_ids: null });
    const sel = sessionRow({
      id: 91, scope_key: 'selected:1,2', question_ids: '[10,11]', started_at: new Date(), duration_minutes: 15,
    });
    const deps = mk({
      examPapersRepo: papersRepoWithPaper(),
      examSessionsRepo: {
        ...mk().examSessionsRepo,
        listInProgressByStudentPaper: vi.fn().mockResolvedValue([full, sel]),
      },
    });
    const r = await mkSvc(deps).listInProgress(1, 5);
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toMatchObject({ sessionId: 90, paperId: 5, scope: 'full', questionCount: 3 });
    expect(r.items[0].questionNos).toBeUndefined();
    expect(r.items[1]).toMatchObject({
      sessionId: 91, paperId: 5, scope: 'selected', questionNos: [1, 2], questionCount: 2, durationMinutes: 15,
    });
  });

  it('paperId 非正整数 → 400', async () => {
    await expect(mkSvc(mk()).listInProgress(1, 0)).rejects.toMatchObject({ status: 400 });
  });
});

describe('ExamsService.getPaperDetail — subjectId 与 hasAnswer', () => {
  it('返回 subjectId 与每题 hasAnswer 布尔，不下发答案正文', async () => {
    const deps = mk({
      examPapersRepo: papersRepoWith([
        { ...paperQuestions[0], hasAnswer: 1 },
        { ...paperQuestions[1], hasAnswer: 0 },
      ]),
    });
    const r = await mkSvc(deps).getPaperDetail(5);
    expect(r.subjectId).toBe(1);
    expect(r.questions.map((q) => q.hasAnswer)).toEqual([true, false]);
    expect((r.questions[0] as any).answer).toBeUndefined();
  });
});
```

创建 `apps/server/src/modules/exams/exams.controller.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';
import { ExamsController } from './exams.controller';

describe('ExamsController 路由顺序', () => {
  it('sessions/in-progress 必须声明在 sessions/:id 之前，避免被 ParseIntPipe 捕获', () => {
    const names = Object.getOwnPropertyNames(ExamsController.prototype);
    const inProgressIdx = names.indexOf('inProgress');
    const sessionIdx = names.indexOf('getSession');
    expect(inProgressIdx).toBeGreaterThan(-1);
    expect(sessionIdx).toBeGreaterThan(-1);
    expect(inProgressIdx).toBeLessThan(sessionIdx);
    expect(Reflect.getMetadata(PATH_METADATA, ExamsController.prototype.inProgress)).toBe('sessions/in-progress');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/exams -t "listInProgress|subjectId 与 hasAnswer|路由顺序"`
Expected: FAIL（方法/端点不存在）。

- [ ] **Step 3: 实现 service 方法**

`exams.service.ts` 新增：

```ts
  async listInProgress(studentId: number, paperId: number): Promise<{ items: InProgressExamSessionDto[] }> {
    if (!Number.isInteger(paperId) || paperId < 1) {
      throw new BadRequestException('paperId 须为正整数');
    }
    const sessions = await this.examSessionsRepo.listInProgressByStudentPaper(studentId, paperId);
    const items: InProgressExamSessionDto[] = [];
    for (const session of sessions) {
      const questions = await this.loadSessionQuestions(session);
      items.push({
        sessionId: Number(session.id),
        ...this.scopeFields(session),
        durationMinutes: Number(session.duration_minutes),
        deadlineAt: session.deadline_at,
        remainingSeconds: Math.max(0, this.remainingSeconds(session)),
        questionCount: questions.length,
      });
    }
    return { items };
  }
```

`getPaperDetail` 返回改为：

```ts
    return {
      id: paper.id,
      title: paper.title,
      subjectId: Number(paper.subject_id),
      durationMinutes: computeRecommendedDuration(questions),
      questions: questions.map((q) => ({
        ...this.toSessionQuestion(q),
        hasAnswer: Number(q.hasAnswer) !== 0,
      })),
    };
```

- [ ] **Step 4: 实现 controller 路由（严格放在 `@Get('sessions/:id')` 之前）**

在 `exams.controller.ts` 中，`@Get('sessions/:id')` 方法上方插入：

```ts
  /** 进行中会话（含整卷与选题测试）；必须声明在 sessions/:id 之前，否则被 ParseIntPipe 捕获。 */
  @Get('sessions/in-progress')
  async inProgress(
    @Query('paperId', ParseIntPipe) paperId: number,
    @CurrentUser() user: JwtUser,
  ) {
    return this.examsService.listInProgress(user.sub, paperId);
  }
```

- [ ] **Step 5: 运行测试**

Run: `cd apps/server && npx vitest run src/modules/exams`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/modules/exams/exams.controller.ts apps/server/src/modules/exams/exams.controller.test.ts apps/server/src/modules/exams/exams.service.ts apps/server/src/modules/exams/exams.service.test.ts
git commit -m "feat(exams): 新增进行中会话接口并补充试卷详情学科/是否计分字段"
```

---

### Task 5: 下游口径——家长端聚合、练习记录、测试

**Files:**
- Modify: `apps/server/src/database/repositories/parent-insights.repo.ts:334-408,506-560`
- Modify: `apps/server/src/modules/practice-history/practice-history.dto.ts`
- Modify: `apps/server/src/modules/practice-history/practice-history.service.ts:107-130,215-235`
- Test: `apps/server/src/database/repositories/parent-insights.repo.test.ts`
- Test: `apps/server/src/modules/practice-history/practice-history.service.test.ts`

**Interfaces:**
- Consumes `examPracticeTitle`、`examScopeOf`（Task 2）与 `ExamSessionRow.scope_key`。
- Produces `PracticeHistoryItem.examScope?: 'full' | 'selected'`。

- [ ] **Step 1: 写后端下游测试**

`parent-insights.repo.test.ts` 追加：

```ts
describe('ParentInsightsRepository：考试聚合只统计整卷', () => {
  it.each([
    ['getExamCounts', (repo: ParentInsightsRepository) => repo.getExamCounts(9)],
    ['getAccuracyBySubject', (repo: ParentInsightsRepository) => repo.getAccuracyBySubject(9)],
    ['getAccuracyTrend', (repo: ParentInsightsRepository) => repo.getAccuracyTrend(9, new Date(2026, 8, 12), new Date(2026, 8, 19))],
    ['listSubmittedExams', (repo: ParentInsightsRepository) => repo.listSubmittedExams(9, 20)],
  ])('%s 的 exam_sessions 分支限定 scope_key = full', async (_name, call) => {
    const pool = mockPool([]);
    await call(new ParentInsightsRepository(pool as any));
    const sqls = [
      ...pool.execute.mock.calls.map((c: any[]) => String(c[0])),
      ...pool.query.mock.calls.map((c: any[]) => String(c[0])),
    ].filter((s: string) => s.includes('exam_sessions'));
    expect(sqls.length).toBeGreaterThan(0);
    for (const sql of sqls) {
      if (sql.includes('FROM exam_sessions') && !sql.includes('UNION ALL SELECT submitted_at')) {
        expect(sql).toMatch(/scope_key\s*=\s*'full'/);
      }
    }
  });
});
```

`practice-history.service.test.ts` 追加：

```ts
describe('PracticeHistoryService — 选题测试标识', () => {
  it('列表：选题会话标题为「选题测试：卷名 · 题号」且 examScope=selected；整卷不变', async () => {
    const h = make();
    h.examSessionsRepo.listSubmittedByStudent.mockResolvedValue([
      mkExamSession({ id: 21, scope_key: 'selected:12,26', title: '2025 海淀一模', started_at: new Date('2026-12-20T10:00:00Z') }),
      mkExamSession({ id: 20, scope_key: 'full', title: '2024 西城期末', started_at: new Date('2026-12-19T10:00:00Z') }),
    ]);
    h.examSessionsRepo.countAnswerBreakdownBySession.mockResolvedValue({
      total: 2, correct: 1, unscored: 0, objectiveCount: 2, objectiveCorrectCount: 1,
      selfAssessCount: 0, selfAssessedCount: 0, selfAssessCorrectCount: 0,
    });
    h.examSessionsRepo.countSubmittedByStudent.mockResolvedValue(2);

    const r = await h.service.list({ studentId: 7 });
    expect(r.items[0]).toMatchObject({
      title: '选题测试：2025 海淀一模 · 第 12、26 题', examScope: 'selected', source: 'exam',
    });
    expect(r.items[1]).toMatchObject({ title: '2024 西城期末', examScope: 'full' });
    expect(r.total).toBe(2);
  });

  it('详情：考试会话标题同样走选题 helper', async () => {
    const h = make();
    h.examSessionsRepo.findByIdOwned.mockResolvedValue(
      mkExamSession({ id: 21, scope_key: 'selected:12', title: '2025 海淀一模' }),
    );
    h.examSessionsRepo.findAnswersWithQuestions.mockResolvedValue([]);
    h.examSessionsRepo.countAnswersBySession.mockResolvedValue({ total: 0, correct: 0, unscored: 0 });
    const r = await h.service.getDetail({ studentId: 7, source: 'exam', sessionId: 21 });
    expect(r?.session).toMatchObject({ title: '选题测试：2025 海淀一模 · 第 12 题', examScope: 'selected' });
  });
});
```

- [ ] **Step 2: 运行失败测试**

Run: `cd apps/server && npx vitest run src/database/repositories/parent-insights.repo.test.ts src/modules/practice-history/practice-history.service.test.ts`
Expected: FAIL（旧 SQL 无 scope 过滤；标题无 helper / 无 examScope 字段）。

- [ ] **Step 3: 修改家长端 SQL**

`parent-insights.repo.ts`：

- `getAccuracyBySubject` 的 exam 分支（`FROM exam_sessions es JOIN exam_answers ea ... WHERE es.student_id = ? AND es.status = 'submitted'`）追加 `AND es.scope_key = 'full'`。
- `getAccuracyTrend` 的 exam 分支同样追加 `AND es.scope_key = 'full'`。
- `getExamCounts` 的 WHERE 追加 `AND scope_key = 'full'`。
- `listSubmittedExams` 的 WHERE 追加 `AND es.scope_key = 'full'`。
- `buildActivitySources` 的 exam 支路不动。

- [ ] **Step 4: 修改练习记录 DTO 与服务**

`practice-history.dto.ts` 的 `PracticeHistoryItem` 增加：

```ts
  /** source='exam' 时区分整卷与选题测试。 */
  examScope?: 'full' | 'selected';
```

`practice-history.service.ts` 导入：

```ts
import { examPracticeTitle, examScopeOf } from '../../common/exam-scope.util.js';
```

列表映射：

```ts
      const scopeKey = e.scope_key ?? 'full';
      return {
        source: 'exam',
        sessionId: e.id,
        subjectId: e.subject_id,
        title: examPracticeTitle(e.title, scopeKey),
        examScope: examScopeOf(scopeKey),
        module: null,
        startedAt: e.started_at,
        completedAt: e.submitted_at,
        totalCount: c.total,
        correctCount: c.correct,
        unscoredCount: c.unscored,
        objectiveCount: c.objectiveCount,
        objectiveCorrectCount: c.objectiveCorrectCount,
        selfAssessCount: c.selfAssessCount,
        selfAssessedCount: c.selfAssessedCount,
        selfAssessCorrectCount: c.selfAssessCorrectCount,
        questionIds,
      };
```

详情映射：只替换 `return` 中 `session: { ... }` 对象（`title` 走 helper、新增 `examScope`）；同一 `return` 里的 `questions: answers.map(...)` 与自评/kp 逻辑保持原样不动（不要改写该行）：

```ts
      const scopeKey = session.scope_key ?? 'full';
      // return { session: { 下面这些字段 }, questions: <原 answers.map(...) 保持不变> }
      session: {
        source: 'exam', sessionId: session.id, subjectId: session.subject_id,
        title: examPracticeTitle(session.title ?? '', scopeKey),
        examScope: examScopeOf(scopeKey),
        module: null, startedAt: session.started_at,
        completedAt: session.submitted_at, totalCount: count.total, correctCount: count.correct,
        unscoredCount: count.unscored, questionIds,
      }
```

- [ ] **Step 5: 运行测试**

Run: `cd apps/server && npx vitest run src/database/repositories/parent-insights.repo.test.ts src/modules/practice-history`
Expected: PASS。旧测试若精确断言 props/标题，仅更新对应期望值。

- [ ] **Step 6: Commit**

```bash
git add apps/server/src/database/repositories/parent-insights.repo.ts apps/server/src/database/repositories/parent-insights.repo.test.ts apps/server/src/modules/practice-history
git commit -m "feat(insights): 家长端考试聚合只算整卷，练习记录区分选题测试"
```

---

### Task 6: 前端 API 类型、路由与列表页跳转

**Files:**
- Modify: `apps/web/src/services/api.ts:2719-2790,2874-2966,4605-4627`
- Modify: `apps/web/src/routes/routeTable.tsx:38-45,415-430`
- Modify: `apps/web/src/pages/student/training/ExamListPage.tsx:185-216,350-360`
- Test: `apps/web/src/pages/student/training/ExamListPage.test.tsx`

**Interfaces:**
- Produces:
  - `ExamScope = 'full' | 'selected'`
  - `InProgressExamSession` 类型与 `getInProgressExamSessions(paperId)`
  - `createExamSession(paperId, durationMinutes, judgeConsent?, questionNos?)`
  - `ExamPaperDetail { id; title; subjectId?: number; durationMinutes; questions: ExamQuestion[] }`
  - `ExamQuestion.hasAnswer?: boolean`
  - `ExamSessionInfo` / `ExamSummary` 增加 `paperId?: number; scope?: ExamScope; questionNos?: number[]`
  - `PracticeHistoryItem.examScope?: ExamScope`

- [ ] **Step 1: 写 ExamListPage 跳转测试**

在 `ExamListPage.test.tsx` 更新/新增：

```ts
it('数学/物理点击试卷卡片 → 直接进入试卷准备页，不再打开弹窗', async () => {
  const user = userEvent.setup();
  getExamPapersMock.mockResolvedValue([paper]);
  const router = renderAtRouter(1);
  await user.click(await screen.findByText('2025 海淀一模'));
  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/student/training/exam/setup/12');
    expect(router.state.location.search).toBe('?subjectId=1');
  });
  expect(screen.queryByRole('button', { name: '整卷模拟' })).toBeNull();
});
```

其中 `renderAtRouter` 用 `createMemoryRouter` 挂载：

```ts
function renderAtRouter(subjectId: number) {
  const router = createMemoryRouter([
    { path: '/student/training/exam', element: <ExamListPage /> },
    { path: '/student/training/exam/setup/:paperId', element: <div>准备页占位</div> },
  ], { initialEntries: [`/student/training/exam?subjectId=${subjectId}`] });
  render(<RouterProvider router={router} />);
  return router;
}
```

保留「语文不显示分段练习入口」用例，改为断言整卷时长档仍出现（非数学/物理保持弹窗）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamListPage.test.tsx`
Expected: FAIL（列表页仍在弹窗；准备页路由不存在）。

- [ ] **Step 3: 修改 api.ts 类型与请求**

在 `ExamQuestion`：

```ts
  /** 是否有标准答案（仅试卷详情下发；false = 不计分） */
  hasAnswer?: boolean;
```

`ExamPaperDetail`：

```ts
export interface ExamPaperDetail {
  id: number;
  title: string;
  /** 试卷真实学科；旧响应缺失时前端回退 query subjectId。 */
  subjectId?: number;
  durationMinutes: number;
  questions: ExamQuestion[];
}
```

`ExamSessionInfo` 与 `ExamSummary` 各增加：

```ts
  paperId?: number;
  scope?: 'full' | 'selected';
  questionNos?: number[];
```

新增类型与请求：

```ts
export interface InProgressExamSession {
  sessionId: number;
  paperId: number;
  scope: 'full' | 'selected';
  questionNos?: number[];
  durationMinutes: number;
  deadlineAt: string;
  remainingSeconds: number;
  questionCount: number;
}

export function getInProgressExamSessions(
  paperId: number,
): Promise<{ items: InProgressExamSession[] }> {
  const qs = new URLSearchParams({ paperId: String(paperId) });
  return fetchApi<{ items: InProgressExamSession[] }>(`/exams/sessions/in-progress?${qs.toString()}`);
}

export function createExamSession(
  paperId: number,
  durationMinutes: number,
  judgeConsent?: JudgeConsentChoice,
  questionNos?: number[],
): Promise<ExamSessionInfo> {
  return fetchApi<ExamSessionInfo>('/exams/sessions', {
    method: 'POST',
    body: JSON.stringify({
      paperId,
      durationMinutes,
      judgeConsent,
      ...(questionNos ? { questionNos } : {}),
    }),
  });
}
```

`PracticeHistoryItem` 增加：

```ts
  /** source='exam' 时区分整卷与选题测试。 */
  examScope?: 'full' | 'selected';
```

- [ ] **Step 4: 注册路由**

`routeTable.tsx` 导入 `ExamSetupPage` 并在 `exam` 列表路由之后、`exam/run` 之前加入：

```tsx
  {
    path: '/student/training/exam/setup/:paperId',
    element: (
      <RequireRole role="student">
        <ExamSetupPage />
      </RequireRole>
    ),
  },
```

- [ ] **Step 5: 修改 ExamListPage 点击行为**

`ExamListPage.tsx` 增加：

```ts
  const openPaper = (paper: ExamPaper) => {
    if (supportsPaperPractice) {
      navigate(`/student/training/exam/setup/${paper.id}?subjectId=${subjectId}`);
      return;
    }
    void openDurationModal(paper);
  };
```

卡片 `onClick={() => openPaper(paper)}`。保留 `openDurationModal` 与整卷弹窗给非数学/物理学科使用。

- [ ] **Step 6: 运行测试**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamListPage.test.tsx`
Expected: PASS（其他旧数学/物理「点击弹窗选分段练习」用例改写为跳转准备页断言；分段开始用例迁到 Task 8 的 `ExamSetupPage.test.tsx`）。

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/services/api.ts apps/web/src/routes/routeTable.tsx apps/web/src/pages/student/training/ExamListPage.tsx apps/web/src/pages/student/training/ExamListPage.test.tsx
git commit -m "feat(web): 真题列表数学物理跳转试卷准备页并扩展考试 API 类型"
```

---

### Task 7: 选题器组件（分组、多选、预览、悬停/键盘/触摸浮层）

**Files:**
- Create: `apps/web/src/pages/student/training/ExamQuestionPicker.tsx`
- Create: `apps/web/src/pages/student/training/ExamQuestionPicker.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface ExamQuestionPickerProps {
    questions: ExamQuestion[];
    selectedNos: ReadonlySet<number>;
    onToggle: (questionNo: number) => void;
    onSelectAll: () => void;
    onClear: () => void;
  }
  ```
- 依赖：`MaterialBlock`（材料/文章）、`components/markdown`（Markdown+KaTeX+HTML+图片 `resolveAsset`）、`normalizeOptions`（选项）。

- [ ] **Step 1: 写组件**

创建 `apps/web/src/pages/student/training/ExamQuestionPicker.tsx`：

```tsx
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import { MaterialBlock } from '@/components/business/answer/MaterialBlock';
import {
  markdownComponents,
  markdownRehypePlugins,
  markdownRemarkPluginsWithBreaks,
  preprocessMarkdown,
} from '@/components/markdown';
import type { ExamQuestion } from '@/services/api';
import { formatPaperQuestionNo } from '@/utils/questionSource';
import { normalizeOptions } from './normalizeOptions';

export interface ExamQuestionPickerProps {
  questions: ExamQuestion[];
  selectedNos: ReadonlySet<number>;
  onToggle: (questionNo: number) => void;
  onSelectAll: () => void;
  onClear: () => void;
}

export interface QuestionGroup {
  questionNo: number;
  rows: ExamQuestion[];
  allUnscored: boolean;
  preview: string;
}

function plainPreview(text: string): string {
  return text
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#>*_`~\\$]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function groupExamQuestions(questions: ExamQuestion[]): QuestionGroup[] {
  const byNo = new Map<number, ExamQuestion[]>();
  for (const q of questions) {
    const list = byNo.get(q.questionNo) ?? [];
    list.push(q);
    byNo.set(q.questionNo, list);
  }
  return [...byNo.entries()]
    .sort(([a], [b]) => a - b)
    .map(([questionNo, rows]) => {
      const sorted = [...rows].sort((a, b) => (a.subNo ?? 0) - (b.subNo ?? 0) || a.questionId - b.questionId);
      const joined = sorted.map((q) => q.text).join(' ');
      return {
        questionNo,
        rows: sorted,
        allUnscored: sorted.every((q) => q.hasAnswer === false),
        preview: plainPreview(joined).slice(0, 80),
      };
    });
}

function QuestionGroupBody({ group }: { group: QuestionGroup }) {
  return (
    <div className="md-prose space-y-3 text-sm leading-[1.7] text-[var(--text-primary)]">
      {group.rows.map((q) => {
        const hasMaterial = Boolean(q.materialText?.trim() || q.materialUrl);
        const materialBefore = Boolean(q.materialUrl) || q.materialPosition === 'before';
        const opts = normalizeOptions(q.options);
        const material = hasMaterial ? (
          <MaterialBlock url={q.materialUrl} text={q.materialText} variant="result" />
        ) : null;
        return (
          <div key={q.questionId} className="space-y-1.5" data-testid={`question-full-${q.questionId}`}>
            {materialBefore && material}
            <ReactMarkdown
              remarkPlugins={markdownRemarkPluginsWithBreaks}
              rehypePlugins={markdownRehypePlugins}
              components={markdownComponents}
            >
              {preprocessMarkdown(q.text)}
            </ReactMarkdown>
            {opts && (
              <ul className="space-y-1 pl-1">
                {opts.map((o) => (
                  <li key={o.label} className="flex gap-2">
                    <span className="shrink-0 font-medium">{o.label}.</span>
                    <span>{o.text}</span>
                  </li>
                ))}
              </ul>
            )}
            {!materialBefore && material}
          </div>
        );
      })}
    </div>
  );
}

interface PopoverState { questionNo: number; pinned: boolean }

export function ExamQuestionPicker({
  questions, selectedNos, onToggle, onSelectAll, onClear,
}: ExamQuestionPickerProps) {
  const groups = useMemo(() => groupExamQuestions(questions), [questions]);
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const triggerRefs = useRef(new Map<number, HTMLButtonElement>());
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearTimer = () => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const computePos = (questionNo: number) => {
    const el = triggerRefs.current.get(questionNo);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(560, window.innerWidth - 32);
    const left = Math.min(Math.max(16, r.left), Math.max(16, window.innerWidth - width - 16));
    const spaceBelow = window.innerHeight - r.bottom;
    const flipUp = spaceBelow < 300 && r.top > 300;
    setPos(flipUp
      ? { bottom: window.innerHeight - r.top + 8, left, width }
      : { top: r.bottom + 8, left, width });
    setPopover((prev) => prev && prev.questionNo === questionNo ? prev : { questionNo, pinned: false });
  };

  const openHover = (questionNo: number) => {
    clearTimer();
    setPopover((prev) => (prev?.pinned ? prev : { questionNo, pinned: false }));
  };
  const scheduleClose = () => {
    if (popover?.pinned) return;
    clearTimer();
    closeTimer.current = window.setTimeout(() => setPopover(null), 120);
  };
  const togglePinned = (questionNo: number) => {
    clearTimer();
    setPopover((prev) => (
      prev?.questionNo === questionNo && prev.pinned
        ? null
        : { questionNo, pinned: true }
    ));
  };

  useEffect(() => {
    if (popover) computePos(popover.questionNo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popover?.questionNo]);

  useEffect(() => {
    if (!popover) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (panelRef.current?.contains(target as Node)) return;
      if (target?.closest?.('[data-question-preview-trigger="true"]')) return;
      setPopover(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPopover(null); };
    const onResize = () => computePos(popover.questionNo);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popover]);

  useEffect(() => () => clearTimer(), []);

  const activeGroup = popover ? groups.find((g) => g.questionNo === popover.questionNo) ?? null : null;

  return (
    <div className="space-y-3" data-testid="exam-question-picker">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-medium text-[var(--learn-text-primary)]">
          已选 {selectedNos.size} 题
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSelectAll}
            className="h-9 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] px-3 text-sm text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]"
          >
            全选
          </button>
          <button
            type="button"
            onClick={onClear}
            className="h-9 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] px-3 text-sm text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]"
          >
            清空
          </button>
        </div>
      </div>

      <ul className="space-y-2">
        {groups.map((g) => {
          const active = selectedNos.has(g.questionNo);
          const expanded = popover?.questionNo === g.questionNo;
          return (
            <li
              key={g.questionNo}
              data-testid={`question-group-${g.questionNo}`}
              className={
                'flex items-stretch gap-2 rounded-[var(--radius-button)] border transition-colors '
                + (active
                  ? 'border-[var(--brand-500)] bg-[var(--brand-100)]'
                  : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)]')
              }
            >
              <button
                type="button"
                aria-pressed={active}
                aria-label={`第${g.questionNo}题${active ? '，已选' : ''}`}
                onClick={() => onToggle(g.questionNo)}
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center gap-2.5 rounded-l-[var(--radius-button)] px-3 py-3 text-left"
              >
                <span
                  aria-hidden="true"
                  className={
                    'flex h-5 w-5 items-center justify-center rounded-[5px] border transition-colors '
                    + (active
                      ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                      : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)]')
                  }
                >
                  {active && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  )}
                </span>
                <span className="whitespace-nowrap text-sm font-semibold text-[var(--learn-text-primary)]">
                  第 {g.questionNo} 题
                </span>
                {g.allUnscored && (
                  <span className="whitespace-nowrap rounded-[var(--radius-pill)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--learn-text-tertiary)]">
                    不计分
                  </span>
                )}
              </button>
              <button
                type="button"
                data-question-preview-trigger="true"
                aria-expanded={expanded}
                aria-label={`查看第${g.questionNo}题完整题干`}
                ref={(el) => {
                  if (el) triggerRefs.current.set(g.questionNo, el);
                  else triggerRefs.current.delete(g.questionNo);
                }}
                onClick={() => togglePinned(g.questionNo)}
                onMouseEnter={() => openHover(g.questionNo)}
                onMouseLeave={scheduleClose}
                className="min-h-[44px] min-w-0 flex-1 rounded-r-[var(--radius-button)] px-3 py-3 text-left text-sm leading-6 text-[var(--learn-text-secondary)]"
              >
                <span className="line-clamp-2 break-words">{g.preview || '（无题干文字）'}</span>
              </button>
            </li>
          );
        })}
      </ul>

      {activeGroup && pos && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label={`第${activeGroup.questionNo}题完整题干`}
          onMouseEnter={clearTimer}
          onMouseLeave={popover?.pinned ? undefined : scheduleClose}
          className="fixed z-[80] max-h-[min(70vh,34rem)] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--learn-card-border)] bg-[var(--bg-card)] p-4 shadow-[var(--shadow-elevated)]"
          style={{
            top: pos.top,
            bottom: pos.bottom,
            left: pos.left,
            width: pos.width,
          }}
          data-testid="question-full-popover"
        >
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-[var(--learn-text-primary)]">
              {formatPaperQuestionNo(activeGroup.questionNo, 0)?.replace('试卷', '') ?? `第 ${activeGroup.questionNo} 题`}
            </span>
            <button
              type="button"
              onClick={() => setPopover(null)}
              aria-label="关闭完整题干"
              className="-m-2 flex h-11 w-11 items-center justify-center rounded-full text-[var(--learn-text-secondary)] hover:bg-[var(--bg-base)]"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          <QuestionGroupBody group={activeGroup} />
        </div>,
        document.body,
      )}
    </div>
  );
}
```

- [ ] **Step 2: 写组件测试**

创建 `apps/web/src/pages/student/training/ExamQuestionPicker.test.tsx`：

```tsx
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ExamQuestionPicker } from './ExamQuestionPicker';
import type { ExamQuestion } from '@/services/api';

afterEach(() => cleanup());

const QUESTIONS: ExamQuestion[] = [
  {
    questionId: 1, questionNo: 12, subNo: 0, text: '如图 ![图](a.png) 所示，求 angle。', type: 'proof',
    options: null, materialText: null, materialUrl: null, hasAnswer: true,
  },
  {
    questionId: 2, questionNo: 12, subNo: 1, text: '（1）求证 AB=CD', type: 'proof',
    options: null, materialText: null, materialUrl: null, hasAnswer: true,
  },
  {
    questionId: 3, questionNo: 13, subNo: 0, text: '无答案题', type: 'choice',
    options: [{ label: 'A', text: '1' }], materialText: null, materialUrl: null, hasAnswer: false,
  },
];

function Harness({ onToggleSpy }: { onToggleSpy?: (n: number) => void }) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  return (
    <ExamQuestionPicker
      questions={QUESTIONS}
      selectedNos={selected}
      onToggle={(n) => {
        onToggleSpy?.(n);
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(n)) next.delete(n); else next.add(n);
          return next;
        });
      }}
      onSelectAll={() => setSelected(new Set([12, 13]))}
      onClear={() => setSelected(new Set())}
    />
  );
}

describe('ExamQuestionPicker', () => {
  it('同题号小问合并为一项、不显示题型、无答案组显示不计分', () => {
    render(<Harness />);
    expect(screen.getByTestId('question-group-12')).toBeTruthy();
    expect(screen.queryByTestId('question-group-12-1')).toBeNull();
    expect(screen.getByTestId('question-group-13')).toHaveTextContent('不计分');
    expect(screen.queryByText(/证明题|proof/)).toBeNull();
    expect(screen.queryByText('题型')).toBeNull();
  });

  it('点选择区切换选中且不打开浮层；点预览区打开浮层且不改变选中', () => {
    const spy = [];
    render(<Harness onToggleSpy={(n) => spy.push(n)} />);
    fireEvent.click(screen.getByRole('button', { name: /第12题/ }));
    expect(spy).toEqual([12]);
    expect(screen.queryByTestId('question-full-popover')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '查看第12题完整题干' }));
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    expect(spy).toEqual([12]);
    expect(screen.getByTestId('question-full-popover')).toHaveTextContent('（1）求证 AB=CD');
    expect(screen.getByTestId('question-full-popover').querySelector('img')).toBeTruthy();
  });

  it('鼠标悬停打开、移入浮层保持、移出延迟关闭；点击 pin 后移出不关闭', async () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: '查看第12题完整题干' });
    fireEvent.mouseEnter(trigger);
    const pop = screen.getByTestId('question-full-popover');
    fireEvent.mouseEnter(pop);
    fireEvent.mouseLeave(pop);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.click(trigger); // 悬停中点 = pin
    fireEvent.mouseLeave(pop);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.click(trigger); // 再点 = 关闭
    expect(screen.queryByTestId('question-full-popover')).toBeNull();
  });

  it('触摸一次点按另一题预览按钮直接切换内容；显式关闭按钮与 Escape 可关闭', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '查看第12题完整题干' }));
    fireEvent.pointerDown(screen.getByRole('button', { name: '查看第13题完整题干' }));
    fireEvent.click(screen.getByRole('button', { name: '查看第13题完整题干' }));
    const pop = screen.getByTestId('question-full-popover');
    expect(pop).toHaveTextContent('无答案题');
    fireEvent.click(screen.getByRole('button', { name: '关闭完整题干' }));
    expect(screen.queryByTestId('question-full-popover')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '查看第12题完整题干' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('question-full-popover')).toBeNull();
  });
});
```

- [ ] **Step 3: 运行测试**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamQuestionPicker.test.tsx`
Expected: PASS。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/pages/student/training/ExamQuestionPicker.tsx apps/web/src/pages/student/training/ExamQuestionPicker.test.tsx
git commit -m "feat(web): 新增真题选题器与悬停/键盘/触摸完整题干浮层"
```

---

### Task 8: 试卷准备页（三模式、配置区、进行中会话、开始流程）

**Files:**
- Create: `apps/web/src/pages/student/training/ExamSetupPage.tsx`
- Create: `apps/web/src/pages/student/training/ExamSetupPage.test.tsx`

**Interfaces:**
- Consumes Task 6 API 与 Task 7 `ExamQuestionPicker`。
- Produces：准备页 `/student/training/exam/setup/:paperId?subjectId=1|4`；所有开始流程与进行中续考流程。

- [ ] **Step 1: 写准备页**

创建 `apps/web/src/pages/student/training/ExamSetupPage.tsx`（核心实现，样式按现有 token；图标均为线性 SVG）：

```tsx
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, Card, PageHeader, Skeleton } from '@/components/base';
import { StudentAccountActions } from '@/components/business';
import {
  createExamSession,
  getExamPaperDetail,
  getInProgressExamSessions,
  getPaperPracticeStatuses,
  startPaperPractice,
  type ExamPaperDetail,
  type InProgressExamSession,
  type PaperPracticeBatchSize,
  type PaperPracticeStatusItem,
} from '@/services/api';
import { getTrainingSubject, parseSubjectId, subjectHomePath } from '@/constants';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
import { ExamQuestionPicker } from './ExamQuestionPicker';
import { formatPaperQuestionNo } from '@/utils/questionSource';

const DURATION_OPTIONS = [60, 75, 90, 120] as const;
const SELECTED_DURATION_PRESETS = [15, 20, 30] as const;
const PRACTICE_BATCH_OPTIONS = [1, 2, 3] as const;
const SELECTED_MIN = 5;
const SELECTED_MAX = 180;

type SetupMode = 'full' | 'segment' | 'selected';

function nearestDuration(recommended: number): number {
  return DURATION_OPTIONS.reduce((best, cur) =>
    Math.abs(cur - recommended) < Math.abs(best - recommended) ? cur : best);
}

function remainingMinutes(item: InProgressExamSession): number {
  return Math.max(1, Math.ceil(item.remainingSeconds / 60));
}

function questionRangeLabel(nos: number[]): string {
  const head = nos.length <= 6 ? nos.join('、') : `${nos.slice(0, 3).join('、')} 等 ${nos.length} 题`;
  return nos.length <= 6 ? `第 ${head} 题` : `第 ${head}`;
}

export default function ExamSetupPage() {
  const navigate = useNavigate();
  const { paperId: paperIdParam } = useParams();
  const paperId = Number(paperIdParam);
  const [searchParams] = useSearchParams();
  const querySubjectId = parseSubjectId(searchParams.get('subjectId'));
  const ensureJudgeConsent = useJudgeConsentStore((s) => s.ensure);
  const resetJudgeConsent = useJudgeConsentStore((s) => s.reset);

  const [detail, setDetail] = useState<ExamPaperDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [practiceStatus, setPracticeStatus] = useState<PaperPracticeStatusItem | null>(null);
  const [inProgress, setInProgress] = useState<InProgressExamSession[]>([]);

  const [mode, setMode] = useState<SetupMode>('segment');
  const [duration, setDuration] = useState<number>(DURATION_OPTIONS[0]);
  const [batchSize, setBatchSize] = useState<PaperPracticeBatchSize>(2);
  const [selectedNos, setSelectedNos] = useState<Set<number>>(() => new Set());
  const [presetDuration, setPresetDuration] = useState<number>(15);
  const [customDuration, setCustomDuration] = useState('');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!Number.isInteger(paperId) || paperId < 1) {
      setError('试卷不存在'); setLoading(false); return;
    }
    setLoading(true); setError(null);
    try {
      const d = await getExamPaperDetail(paperId);
      setDetail(d);
      setDuration(nearestDuration(d.durationMinutes));
      const sid = d.subjectId ?? querySubjectId;
      const [statusRes, progressRes] = await Promise.all([
        getPaperPracticeStatuses(sid).catch(() => null),
        getInProgressExamSessions(paperId).catch(() => null),
      ]);
      const status = statusRes?.items.find((i) => i.paperId === paperId) ?? null;
      setPracticeStatus(status);
      setInProgress(progressRes?.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载试卷失败');
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [paperId, querySubjectId]);

  useEffect(() => { void load(); }, [load]);

  const subjectId = detail?.subjectId ?? querySubjectId;
  const subject = getTrainingSubject(subjectId);
  const supported = subject?.supportsPaperPractice === true;
  const activeFull = inProgress.find((x) => x.scope === 'full') ?? null;
  const activeSelected = inProgress.filter((x) => x.scope === 'selected');

  const customTrimmed = customDuration.trim();
  const customNum = Number(customTrimmed);
  const customInvalid = customTrimmed !== '' && (
    !Number.isInteger(customNum) || customNum < SELECTED_MIN || customNum > SELECTED_MAX
  );
  const selectedDuration = customTrimmed === '' ? presetDuration : customNum;
  const selectedDurationValid = customTrimmed === '' || !customInvalid;
  const canStartSelected = selectedNos.size > 0 && selectedDurationValid && !starting;

  const selectedQuestions = useMemo(() => detail?.questions ?? [], [detail]);

  const handOffExam = useCallback((session: Awaited<ReturnType<typeof createExamSession>>) => {
    sessionStorage.setItem('exam:session', JSON.stringify(session));
    navigate(`/student/training/exam/run/${session.sessionId}?subjectId=${subjectId}`);
  }, [navigate, subjectId]);

  const runStart = async (action: (consent: 'allowed' | 'denied' | undefined) => Promise<void>) => {
    if (starting) return;
    setStarting(true); setStartError(null);
    try {
      resetJudgeConsent();
      await ensureJudgeConsent(subjectId);
      const consent = useJudgeConsentStore.getState().consent ?? undefined;
      await action(consent);
    } catch (err) {
      setStartError(err instanceof Error ? err.message : '开始失败，请重试');
      setStarting(false);
    }
  };

  const startFull = () => runStart(async (consent) => {
    const session = await createExamSession(paperId, duration, consent);
    handOffExam(session);
  });

  const startSegment = () => runStart(async () => {
    const { sessionId } = await startPaperPractice(paperId, batchSize);
    navigate(`/student/training/paper-practice/run/${sessionId}?subjectId=${subjectId}`);
  });

  const startSelected = () => runStart(async (consent) => {
    const nos = [...selectedNos].sort((a, b) => a - b);
    const session = await createExamSession(paperId, selectedDuration, consent, nos);
    handOffExam(session);
  });

  const resumeSelected = (item: InProgressExamSession) => runStart(async (consent) => {
    const session = await createExamSession(
      paperId, item.durationMinutes, consent, item.questionNos ?? [],
    );
    handOffExam(session);
  });

  const toggleNo = (no: number) => setSelectedNos((prev) => {
    const next = new Set(prev);
    if (next.has(no)) next.delete(no); else next.add(no);
    return next;
  });

  if (loading) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="min-h-screen bg-[var(--bg-page)] px-4 pt-6 sm:px-8 sm:pt-8">
          <div className="mx-auto max-w-[64rem] space-y-4">
            <Skeleton width="35%" height={20} />
            <Skeleton height={160} />
            <Skeleton height={260} />
          </div>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] text-[var(--text-primary)]">
          <p className="text-sm text-[var(--learn-text-secondary)]">{error ?? '试卷不存在'}</p>
          <div className="flex gap-3">
            <Button variant="secondary" size="md" onClick={() => navigate(`/student/training/exam?subjectId=${querySubjectId}`)}>返回真题列表</Button>
            <Button variant="primary" size="md" onClick={() => void load()}>重试</Button>
          </div>
        </div>
      </div>
    );
  }

  if (!supported) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] text-[var(--text-primary)]">
          <p className="text-sm text-[var(--learn-text-secondary)]">该学科暂不支持此页面</p>
          <Button variant="secondary" size="md" onClick={() => navigate(`/student/training/exam?subjectId=${subjectId}`)}>返回真题列表</Button>
        </div>
      </div>
    );
  }

  const modes: Array<{ key: SetupMode; title: string; desc: string; badge?: string }> = [
    { key: 'full', title: '全卷模拟', desc: '整卷限时，交卷出分', badge: activeFull ? `进行中 · 剩余 ${remainingMinutes(activeFull)} 分钟` : undefined },
    { key: 'segment', title: '分段练习', desc: '每次 1–3 题，随做随判', badge: practiceStatus?.status === 'in_progress' ? `已完成 ${practiceStatus.completedQuestionCount}/${practiceStatus.totalQuestionCount}` : practiceStatus?.status === 'completed' ? '已完成' : undefined },
    { key: 'selected', title: '选题测试', desc: '自选题目，限时小卷', badge: activeSelected.length > 0 ? (activeSelected.length === 1 ? `进行中 · 剩余 ${remainingMinutes(activeSelected[0])} 分钟` : `进行中 ${activeSelected.length} 场`) : undefined },
  ];

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
        <div className="mx-auto w-full max-w-[64rem] px-4 pb-16 pt-6 sm:px-8 sm:pt-8">
          <PageHeader
            to={`/student/training/exam?subjectId=${subjectId}`}
            caption="返回真题列表"
            title={detail.title}
            actions={<StudentAccountActions />}
          />
          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-[var(--learn-text-secondary)]">
            <span>共 {selectedQuestions.length} 题</span>
            <span>·</span>
            <span>推荐时长 {detail.durationMinutes} 分钟</span>
          </div>

          <div className="mt-6 grid gap-3 md:grid-cols-3" role="radiogroup" aria-label="考试模式">
            {modes.map((m) => {
              const active = mode === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-pressed={active}
                  onClick={() => { setStartError(null); setMode(m.key); }}
                  className={
                    'rounded-[var(--radius-md)] border p-4 text-left transition-colors '
                    + (active
                      ? 'border-[var(--brand-500)] bg-[var(--brand-100)]'
                      : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] hover:border-[var(--brand-500)]')
                  }
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-base font-semibold text-[var(--learn-text-primary)]">{m.title}</span>
                    <span
                      aria-hidden="true"
                      className={
                        'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border '
                        + (active
                          ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                          : 'border-[var(--learn-card-border)]')
                      }
                    >
                      {active && (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      )}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-[var(--learn-text-secondary)]">{m.desc}</p>
                  {m.badge && (
                    <p className="mt-2 text-xs font-medium text-[var(--brand-600)]">{m.badge}</p>
                  )}
                </button>
              );
            })}
          </div>

          <Card className="mt-5 border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] p-5">
            {mode === 'full' && (
              <div className="space-y-5">
                <div>
                  <div className="text-xs font-medium text-[var(--learn-text-secondary)]">考试时长</div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {DURATION_OPTIONS.map((d) => {
                      const active = duration === d;
                      const recommended = nearestDuration(detail.durationMinutes) === d;
                      return (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setDuration(d)}
                          className={
                            'inline-flex h-10 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors '
                            + (active
                              ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                              : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                          }
                        >
                          {d} 分钟
                          {recommended && <span className="rounded-[var(--radius-pill)] bg-[var(--brand-100)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--brand-600)]">推荐</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
                <div className="flex justify-end">
                  <Button variant="primary" size="md" loading={starting} onClick={() => void startFull()}>
                    {activeFull ? '继续全卷模拟' : '开始全卷模拟'}
                  </Button>
                </div>
              </div>
            )}

            {mode === 'segment' && (
              <div className="space-y-5">
                <div>
                  <div className="text-xs font-medium text-[var(--learn-text-secondary)]">每次题量</div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {PRACTICE_BATCH_OPTIONS.map((size) => (
                      <button
                        key={size}
                        type="button"
                        aria-pressed={batchSize === size}
                        onClick={() => setBatchSize(size)}
                        className={
                          'h-10 min-w-16 rounded-full border px-4 text-sm font-medium transition-colors '
                          + (batchSize === size
                            ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                            : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                        }
                      >
                        {size} 题
                      </button>
                    ))}
                  </div>
                  {practiceStatus?.status === 'in_progress' && (
                    <p className="mt-3 text-sm text-[var(--learn-text-secondary)]">
                      已完成 {practiceStatus.completedQuestionCount}/{practiceStatus.totalQuestionCount}，下次从未完成题继续
                    </p>
                  )}
                  {practiceStatus?.status === 'completed' && (
                    <p className="mt-3 text-sm text-[var(--learn-text-secondary)]">已完成，可再次练习</p>
                  )}
                </div>
                {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
                <div className="flex justify-end">
                  <Button variant="primary" size="md" loading={starting} onClick={() => void startSegment()}>
                    {practiceStatus?.status === 'in_progress' ? '继续分段练习' : practiceStatus?.status === 'completed' ? '重新分段练习' : '开始分段练习'}
                  </Button>
                </div>
              </div>
            )}

            {mode === 'selected' && (
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
                <ExamQuestionPicker
                  questions={selectedQuestions}
                  selectedNos={selectedNos}
                  onToggle={toggleNo}
                  onSelectAll={() => setSelectedNos(new Set(selectedQuestions.map((q) => q.questionNo)))}
                  onClear={() => setSelectedNos(new Set())}
                />
                <div className="space-y-4 rounded-[var(--radius-md)] border border-[var(--learn-card-border)] bg-[var(--bg-base)] p-4 lg:sticky lg:top-6 lg:self-start">
                  {activeSelected.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-[var(--learn-text-secondary)]">进行中的选题测试</div>
                      {activeSelected.map((item) => (
                        <div key={item.sessionId} className="flex items-center justify-between gap-2 text-sm">
                          <span className="text-[var(--learn-text-primary)]">
                            {questionRangeLabel(item.questionNos ?? [])} · 剩余 {remainingMinutes(item)} 分钟
                          </span>
                          <Button variant="secondary" size="sm" disabled={starting} onClick={() => void resumeSelected(item)}>继续</Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div>
                    <div className="text-sm font-semibold text-[var(--learn-text-primary)]">
                      已选 {selectedNos.size} 题
                    </div>
                    {selectedNos.size > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {[...selectedNos].sort((a, b) => a - b).map((no) => (
                          <button
                            key={no}
                            type="button"
                            onClick={() => toggleNo(no)}
                            className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--brand-100)] px-2 py-0.5 text-xs font-medium text-[var(--brand-600)]"
                            aria-label={`移除第${no}题`}
                          >
                            {formatPaperQuestionNo(no, 0)?.replace('试卷', '') ?? `第 ${no} 题`} ×
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-xs font-medium text-[var(--learn-text-secondary)]">测试时长</div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {SELECTED_DURATION_PRESETS.map((m) => {
                        const active = customTrimmed === '' && presetDuration === m;
                        return (
                          <button
                            key={m}
                            type="button"
                            aria-pressed={active}
                            onClick={() => { setCustomDuration(''); setPresetDuration(m); }}
                            className={
                              'h-9 rounded-full border px-3 text-sm font-medium transition-colors '
                              + (active
                                ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                                : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                            }
                          >
                            {m} 分钟
                          </button>
                        );
                      })}
                    </div>
                    <label className="mt-3 flex items-center gap-2">
                      <input
                        type="number"
                        inputMode="numeric"
                        min={SELECTED_MIN}
                        max={SELECTED_MAX}
                        value={customDuration}
                        onChange={(e) => setCustomDuration(e.target.value)}
                        placeholder="自定义分钟"
                        aria-label="自定义测试时长"
                        className="h-10 w-32 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-3 text-sm text-[var(--learn-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]"
                      />
                      <span className="text-sm text-[var(--learn-text-secondary)]">分钟</span>
                    </label>
                    {customInvalid && (
                      <p className="mt-1.5 text-xs text-[var(--error)]">请输入 {SELECTED_MIN}–{SELECTED_MAX} 的整数分钟</p>
                    )}
                  </div>
                  {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
                  <Button
                    variant="primary"
                    size="md"
                    loading={starting}
                    disabled={!canStartSelected}
                    onClick={() => void startSelected()}
                    className="w-full"
                  >
                    开始选题测试
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: 写准备页测试**

创建 `apps/web/src/pages/student/training/ExamSetupPage.test.tsx`，mock `@/services/api` 的 `getExamPaperDetail / getPaperPracticeStatuses / getInProgressExamSessions / startPaperPractice / createExamSession / getJudgeMode` 与 `ExamQuestionPicker` 可选真实使用；核心用例：

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ExamSetupPage from './ExamSetupPage';
import {
  createExamSession, getExamPaperDetail, getInProgressExamSessions, getJudgeMode,
  getPaperPracticeStatuses, startPaperPractice,
} from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getExamPaperDetail: vi.fn(),
    getPaperPracticeStatuses: vi.fn(),
    getInProgressExamSessions: vi.fn(),
    startPaperPractice: vi.fn(),
    createExamSession: vi.fn(),
    getJudgeMode: vi.fn(),
  };
});

afterEach(() => cleanup());

const detail = {
  id: 12, title: '2025 海淀一模', subjectId: 1, durationMinutes: 90,
  questions: [
    { questionId: 1, questionNo: 12, subNo: 0, text: '第 12 题题干', type: 'proof', options: null, materialText: null, materialUrl: null, hasAnswer: true },
    { questionId: 2, questionNo: 12, subNo: 1, text: '第 12 题第(1)问', type: 'proof', options: null, materialText: null, materialUrl: null, hasAnswer: true },
    { questionId: 3, questionNo: 26, subNo: 0, text: '第 26 题题干', type: 'choice', options: null, materialText: null, materialUrl: null, hasAnswer: true },
  ],
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/student/training/exam/setup/12?subjectId=1']}>
      <Routes>
        <Route path="/student/training/exam/setup/:paperId" element={<ExamSetupPage />} />
        <Route path="/student/training/exam/run/:sessionId" element={<div>考试运行页</div>} />
        <Route path="/student/training/paper-practice/run/:sessionId" element={<div>分段练习页</div>} />
        <Route path="/student/training/exam" element={<div>真题列表页</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(getJudgeMode).mockResolvedValue({
    localAvailable: true, cloudConfigured: false, cloudModelKey: null, needsConsent: false, mode: 'local',
  });
  vi.mocked(getExamPaperDetail).mockResolvedValue(detail as any);
  vi.mocked(getPaperPracticeStatuses).mockResolvedValue({ items: [] });
  vi.mocked(getInProgressExamSessions).mockResolvedValue({ items: [] });
  vi.mocked(startPaperPractice).mockResolvedValue({ sessionId: 88 });
  vi.mocked(createExamSession).mockResolvedValue({ sessionId: 99, deadlineAt: new Date().toISOString(), remainingSeconds: 900, questions: [] } as any);
});

it('默认分段练习：开始分段练习跳转', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('2025 海淀一模');
  await user.click(screen.getByRole('radio', { name: /分段练习/ }));
  await user.click(screen.getByRole('button', { name: '3 题' }));
  await user.click(screen.getByRole('button', { name: '开始分段练习' }));
  expect(startPaperPractice).toHaveBeenCalledWith(12, 3);
  expect(await screen.findByText('分段练习页')).toBeTruthy();
});

it('全卷模拟：选择时长后创建不带 questionNos 的会话', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('2025 海淀一模');
  await user.click(screen.getByRole('radio', { name: /全卷模拟/ }));
  await user.click(screen.getByRole('button', { name: '90 分钟' }));
  await user.click(screen.getByRole('button', { name: '开始全卷模拟' }));
  await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 90, undefined));
  expect(await screen.findByText('考试运行页')).toBeTruthy();
});

it('选题测试：同题号合并、未选禁用、自定义时长校验、开始传升序题号', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('2025 海淀一模');
  await user.click(screen.getByRole('radio', { name: /选题测试/ }));
  expect(screen.getByRole('button', { name: '开始选题测试' })).toHaveProperty('disabled', true);
  await user.click(screen.getByRole('button', { name: /第26题/ }));
  await user.click(screen.getByRole('button', { name: /第12题/ }));
  const custom = screen.getByLabelText('自定义测试时长');
  await user.type(custom, '181');
  expect(screen.getByText(/5–180/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '开始选题测试' })).toHaveProperty('disabled', true);
  await user.clear(custom);
  await user.type(custom, '45');
  await user.click(screen.getByRole('button', { name: '开始选题测试' }));
  await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 45, undefined, [12, 26]));
});

it('进行中选题：显示摘要，点继续按原时长与题号续考', async () => {
  vi.mocked(getInProgressExamSessions).mockResolvedValue({ items: [{
    sessionId: 77, paperId: 12, scope: 'selected', questionNos: [12, 26],
    durationMinutes: 20, deadlineAt: new Date(Date.now() + 600000).toISOString(), remainingSeconds: 600, questionCount: 3,
  }] });
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('2025 海淀一模');
  await user.click(screen.getByRole('radio', { name: /选题测试/ }));
  expect(screen.getByText(/第 12、26 题 · 剩余 10 分钟/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '继续' }));
  await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 20, undefined, [12, 26]));
});
```

- [ ] **Step 3: 运行测试**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamSetupPage.test.tsx src/pages/student/training/ExamQuestionPicker.test.tsx`
Expected: PASS。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/pages/student/training/ExamSetupPage.tsx apps/web/src/pages/student/training/ExamSetupPage.test.tsx
git commit -m "feat(web): 新增试卷准备页承载全卷/分段/选题三模式"
```

---

### Task 9: 运行页、结果页、练习记录按 scope 适配

**Files:**
- Modify: `apps/web/src/pages/student/training/ExamRunPage.tsx:347-352,430-445`
- Modify: `apps/web/src/pages/student/training/ExamResultPage.tsx:160-190,355-360,420-426`
- Modify: `apps/web/src/pages/student/PracticeHistoryPage.tsx:42-46`
- Tests: `ExamRunPage.test.tsx`、`ExamResultPage.test.tsx`、`PracticeHistoryPage.test.tsx`

**Interfaces:**
- Consumes `ExamSessionInfo.scope/questionNos`、`ExamSummary.scope/paperId`、`PracticeHistoryItem.examScope`。

- [ ] **Step 1: 写前端适配测试**

`ExamRunPage.test.tsx` 追加：

```ts
it('选题测试：页眉显示数学选题测试，离开提示引导回准备页', async () => {
  sessionMock.mockResolvedValue({ ...SESSION, scope: 'selected', questionNos: [1] });
  const router = renderPage(true);
  expect(await screen.findByText(/数学选题测试 · 2025 年期末卷（1 题）/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '退出考试' }));
  expect(await screen.findByText('离开考试')).toBeTruthy();
  expect(screen.getByText(/回到准备页重选相同题号继续/)).toBeTruthy();
  expect(router).toBeTruthy();
});
```

`ExamResultPage.test.tsx` 追加（复用文件内 `SESSION` / `SUMMARY` / `ITEM` / `sessionMock` / `resultsMock`；文件已导入 `createMemoryRouter`、`RouterProvider`、`fireEvent`）：

```ts
it('选题测试结果：返回按钮回本卷准备页', async () => {
  sessionMock.mockResolvedValue({ ...SESSION, scope: 'selected', paperId: 12, questionNos: [12, 26] });
  resultsMock.mockResolvedValue({
    ...SUMMARY, scope: 'selected', paperId: 12, questionNos: [12, 26], items: [ITEM],
  });
  const router = createMemoryRouter([
    { path: '/student/training/exam/result/:sessionId', element: <ExamResultPage /> },
    { path: '/student/training/exam/setup/:paperId', element: <div>准备页占位</div> },
    { path: '/student/training/exam', element: <div>真题列表占位</div> },
  ], { initialEntries: ['/student/training/exam/result/77?subjectId=1'] });
  render(<RouterProvider router={router} />);
  const back = await screen.findByRole('button', { name: '返回试卷准备页' });
  fireEvent.click(back);
  expect(await screen.findByText('准备页占位')).toBeTruthy();
});
```

`PracticeHistoryPage.test.tsx` 追加（复用文件内 `EXAM_ITEM` / `getPracticeHistoryMock`）：

```ts
it('选题测试记录显示「选题测试」来源标签', async () => {
  getPracticeHistoryMock.mockResolvedValue({
    items: [{
      ...EXAM_ITEM,
      examScope: 'selected',
      title: '选题测试：北师大物理实验卷 · 第 12、26 题',
    }],
    total: 1, page: 1, pageSize: 20,
  });
  render(<MemoryRouter><PracticeHistoryPage /></MemoryRouter>);
  expect(await screen.findByText('选题测试')).toBeInTheDocument();
  expect(screen.getByText('选题测试：北师大物理实验卷 · 第 12、26 题')).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamRunPage.test.tsx src/pages/student/training/ExamResultPage.test.tsx src/pages/student/PracticeHistoryPage.test.tsx`
Expected: FAIL（文案/返回目标/标签尚未适配）。

- [ ] **Step 3: 修改运行页**

`ExamRunPage.tsx`：

```ts
  const isSelectedExam = session.scope === 'selected';
  const examKindLabel = isSelectedExam ? '选题测试' : '考试';
  const printTitle = paperSource
    ? `${subjectName(subjectId)}${examKindLabel} · ${paperSource}（${questions.length} 题）`
    : `${subjectName(subjectId)}${examKindLabel} · ${questions.length} 题`;
```

`RunExitGuard` 的 `message` 改为：

```ts
          message={isSelectedExam
            ? '离开后计时不会暂停，可回到准备页重选相同题号继续。确认离开吗？'
            : '离开后计时不会暂停，可从考试列表续考返回。确认离开吗？'}
```

（保持 `title="离开考试"` 以兼容现有测试/文案。）

- [ ] **Step 4: 修改结果页**

`ExamResultPage.tsx`：

```ts
  const isSelectedExam = summary?.scope === 'selected';
  const backPath = isSelectedExam && summary?.paperId
    ? `/student/training/exam/setup/${summary.paperId}?subjectId=${subjectId}`
    : `/student/training/exam?subjectId=${subjectId}`;
  const backLabel = isSelectedExam ? '返回试卷准备页' : '返回考试列表';
```

- 庆祝标题：`title: isSelectedExam ? '选题测试已交卷！' : '本套试卷已交卷！'`（`award` 调用处；`isSelectedExam` 需在 effect 内根据 `summary?.scope` 计算，避免依赖未定义变量）。
- 给 `AnswerResultList` 传入 `primaryLabel={backLabel}`（覆盖默认「确认」），`onClose={() => navigate(backPath)}`；`items == null` 错误态的返回按钮保持回真题列表即可；正常态底部主按钮显示「返回试卷准备页 / 返回考试列表」并跳对应目标。
- `points` 缺省仍静默，不改。

- [ ] **Step 5: 修改练习记录来源标签**

`PracticeHistoryPage.tsx`：

```ts
function sourceLabelOf(item: PracticeHistoryItem): string {
  if (item.source === 'exam') return item.examScope === 'selected' ? '选题测试' : '考试';
  if (item.source === 'paper_practice') return '分段';
  if (item.module === 'freeform') return '做题';
  return '专项';
}
```

- [ ] **Step 6: 运行相关测试**

Run: `cd apps/web && npx vitest run src/pages/student/training/ExamRunPage.test.tsx src/pages/student/training/ExamResultPage.test.tsx src/pages/student/PracticeHistoryPage.test.tsx`
Expected: PASS。

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/pages/student/training/ExamRunPage.tsx apps/web/src/pages/student/training/ExamRunPage.test.tsx apps/web/src/pages/student/training/ExamResultPage.tsx apps/web/src/pages/student/training/ExamResultPage.test.tsx apps/web/src/pages/student/PracticeHistoryPage.tsx apps/web/src/pages/student/PracticeHistoryPage.test.tsx
git commit -m "feat(web): 考试运行/结果/练习记录按选题范围适配展示"
```

---

### Task 10: 文档同步、全量验证与收尾

**Files:**
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/K12智学系统-产品需求文档.md`（§6.3 / §6.4 / §7.13）
- Modify: `docs/UX-UI设计文档.md`（新页面规范、§1.5 主题归属、打印页眉/离开提示）
- Modify: `docs/K12智学系统-架构设计文档.md`（约 :715 exam_sessions 描述）
- Create: `docs/constraints/真题考试模式.md`
- Modify: `CLAUDE.md`（约束索引加一行，保持 ~15KB 内）
- Modify: `apps/server/src/modules/analytics/ops-analytics.service.test.ts` 或新增断言（埋点 props 回归）

**Interfaces:**
- 无新代码接口；交付契约与运行验证。

- [ ] **Step 1: 同步 API 文档与 OpenAPI**

`docs/API接口与数据流设计文档.md` 与 `docs/api/openapi.yaml` 必须同步：

- `POST /api/exams/sessions`：请求体增加 `questionNos`（可选整数数组/null）；描述整卷 10–300 与选题 5–180 时长差异、题号展开/校验、并行上限 409 `code=4104`、选题不发积分；响应 schema 增加 `paperId`、`scope`、`questionNos`。
- 新增 `GET /api/exams/sessions/in-progress?paperId=`，响应 `InProgressExamSession` 列表（`sessionId/paperId/scope/questionNos?/durationMinutes/deadlineAt/remainingSeconds/questionCount`）。
- `GET /api/exams/papers/{id}` 响应增加 `subjectId`、`questions[].subNo/materialPosition/hasAnswer`。
- `GET /api/exams/sessions/{id}`、`POST .../submit`、`GET .../results` 响应增加 `paperId/scope/questionNos?`。
- `PracticeHistoryItem`（及 OpenAPI 对应 schema）增加 `examScope`；家长端报告/仪表盘口径注明只统计整卷。

- [ ] **Step 2: 同步产品/UX/架构/约束文档**

- PRD §6.3：数学、物理真题三模式（全卷模拟 / 分段练习 / 选题测试）及选题测试规则（5–180 分钟、按题号整组、无积分、错题入本）。
- PRD §6.4：练习记录中选题测试标题格式与「选题测试」标识。
- PRD §7.13：选题测试不发「一套卷」积分。
- `UX-UI设计文档.md`：新增试卷准备页规范（模式卡、配置区、选题器、悬停/pin/触摸交互、44×44 热区、显式关闭按钮）；§1.5 登记准备页主题归属（与真题列表一致）；打印页眉/离开提示补选题分支。
- `架构设计文档.md`：训练轨 `exam_sessions` 描述补 `scope_key`/`question_ids`、整卷/选题隔离、进行中查询与懒过期/上限 3。
- 新建 `docs/constraints/真题考试模式.md`：

```md
# 真题考试模式硬约束

- 仅数学、物理开放三模式（全卷模拟 / 分段练习 / 选题测试）；其他学科保持整卷弹窗。
- 选题测试复用 `exam_sessions`：`scope_key='selected:<题号>'`、`question_ids=展开后的题目ID JSON`；整卷 `scope_key='full'`、`question_ids=NULL`。
- 所有会话路径必须经 `loadSessionQuestions` 取题；`question_ids` 解析/校验异常或与可考题交集为空 → 500 + `logger.error`，禁止降级为全卷或空题单。
- 整卷与选题、不同选题组合之间的续考按 `scope_key` 隔离；同学生同卷未过期选题会话最多 3 场；过期保持懒收卷（2026-12-29 修订：另加服务端每 60s 定时 sweep，处理 deadline + 5 分钟后仍 in_progress 的会话）。
- 选题测试不发任何积分；整卷积分不变。
- 家长端考试场次、考试史、学科正确率/趋势只统计 `scope_key='full'`；活跃天数包含选题交卷。
- 学生练习记录保留选题测试，标题 `选题测试：<卷名> · 题号摘要`，`examScope='selected'` 显示「选题测试」标签。
- `GET /api/exams/sessions/in-progress` 必须声明在 `sessions/:id` 之前，避免被 `ParseIntPipe` 捕获。
- 题干预览与选择区分离；触屏必须能点按打开/关闭完整题干，不能依赖 hover。
```

- `CLAUDE.md` 权威文档索引/约束清单补 `真题考试模式.md`（单行，不扩写细节）。

- [ ] **Step 3: 全量验证**

Run（唯一收尾验证命令，前后端测试与构建串行）：

```bash
(cd apps/server && npm test && npm run build) && (cd apps/web && npm test && npm run build && npm run lint) && python3 tools/db/schema_reconcile.py
```

Expected: 全部测试/构建/lint 通过；schema 对账通过。若本机 MySQL 未启动导致对账步骤失败，只记录该环境原因，不省略其它验证。

- [ ] **Step 4: 检查文档与 diff**

Run: `git status --short && git diff --stat`
Expected: 只包含本计划相关文件；无未跟踪临时文件。

- [ ] **Step 5: Commit**

```bash
git add docs/API接口与数据流设计文档.md docs/api/openapi.yaml docs/K12智学系统-产品需求文档.md docs/UX-UI设计文档.md docs/K12智学系统-架构设计文档.md docs/constraints/真题考试模式.md CLAUDE.md
git commit -m "docs: 同步真题三模式 API、PRD、UX、架构与约束"
```

---

## 自检记录（计划编写后）

- **Spec 覆盖**：三模式准备页（Task 6–8）、选题测试后端范围/上限/解析硬失败/积分（Task 2–3）、进行中查询与路由顺序（Task 4）、家长端/练习记录口径（Task 5、9）、触屏与浮层（Task 7）、scope 响应与结果返回目标（Task 3、4、9）、详情 `subjectId/hasAnswer`（Task 4）、文档与测试（Task 10）均有对应任务。
- **无占位符**：所有步骤含具体文件、代码或命令。
- **类型一致**：`scope`/`questionNos`/`paperId`/`examScope`/`hasAnswer`/`subjectId` 在 DTO、前端类型与测试中保持一致；`ExamSummary & { items }` 通过 `ExamSummary` 继承范围字段。
