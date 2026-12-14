# 判题模型路由与结果页统一自评 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 非客观题判题改为「本地优先 → 按学科配置的云端模型（一次性同意）→ 结果页自评」，作答全程不阻塞。

**Architecture:** 新增 `JudgeModeService` 统一解析本地/云端/自评模式与会话降级；`JudgmentCapability` 增加 `prefer=local/cloud` 与 `allowCloudFallback`；`JudgeCoreService.judgeQuestion` 按模式分流并把模型失败降级为自评；考试 `ExamsService` 按模式决定是否自评并修正客观题统计；前端删除训练轨内联自评，统一在结果页用 `AnswerResultList` 自评。

**Tech Stack:** NestJS + TypeScript ESM + Vitest（server）；React 19 + Zustand + Vitest（web）；MySQL 8；Mustache prompts；SSE 不涉及。

> **⚠️ 实施后修订（2026-12-14，云端同意改为会话级，覆盖本计划中的存储/端点细节）**：本计划 Task 1/Task 8/Task 10 里按学生持久化的方案**已废弃**——`student_settings.cloud_judge_consent`、`StudentSettingsRepository.cloud_judge_consent` 与 `POST /api/training/judge-consent` 均已删除；`GET /training/judge-mode` 不再返回 `consent`。现行实现：`judgeConsent?: 'allowed'|'denied'` 随 `POST /training/judge`、`POST /training/variations/answers`、`POST /training/remediation/answers` 请求携带（训练/变式/补偿不落库），`POST /api/exams/sessions` 接受后存入 `exam_sessions.judge_consent` 供本场考试复用；前端 `judgeConsentStore` 仅内存保存选择（开始入口 `reset` + `ensure`，作答页 `ensure` 不 reset）。迁移为 `tools/db/migrations/2026-12-14_session_judge_consent.sql`（加 `exam_sessions.judge_consent`、删学生列）。阅读下方任务时以本条为准，不要再按 `cloud_judge_consent` / `judge-consent` 端点实施。

---

## 文件地图（先看这里）

**后端新增**
- `tools/db/migrations/2026-12-13_cloud_judge_consent.sql`
- `apps/server/src/database/repositories/student-settings.repo.ts` + `.test.ts`
- `apps/server/src/ai-core/infra/local-model-probe.ts` + `.test.ts`
- `apps/server/src/modules/practice/judge-mode.service.ts` + `.test.ts`
- `apps/server/src/ai-core/prompts/judgment/chinese.md`
- `apps/server/src/ai-core/prompts/judgment/english.md`
- `apps/server/src/ai-core/prompts/judgment/general.md`
- `apps/server/src/scripts/seed-judgment-routes.ts`
- `tools/judge-mode/setup.sh`

**后端修改**
- `apps/server/src/database/repositories/index.ts`（导出新仓储）
- `tools/db/schema.sql`（student_settings 新列）
- `apps/server/src/ai-core/capabilities/judgment.capability.ts` + `.test.ts`
- `apps/server/src/ai-core/infra/prompt-builder.ts` + `.test.ts`
- `apps/server/src/ai-core/model-routes.yaml`
- `apps/server/src/modules/practice/judge-core.service.ts` + `.test.ts`
- `apps/server/src/modules/practice/practice.module.ts`
- `apps/server/src/modules/training/training.service.ts`（透传 session key）
- `apps/server/src/modules/training/training.controller.ts` + `.test.ts`
- `apps/server/src/modules/training/variation.service.ts`
- `apps/server/src/modules/training/remediation.service.ts`
- `apps/server/src/modules/exams/exams.service.ts` + `.test.ts`
- `apps/server/src/modules/exams/dto/session-create.dto.ts`
- `docs/API接口与数据流设计文档.md`、`docs/api/openapi.yaml`、`docs/constraints/ai-core.md`、`docs/constraints/专项子系统.md`

**前端新增**
- `apps/web/src/store/judgeConsentStore.ts` + `.test.ts`
- `apps/web/src/components/business/JudgeConsentHost.tsx` + `.test.tsx`

**前端修改**
- `apps/web/src/services/api.ts`（judge-mode / judge-consent）
- `apps/web/src/App.tsx`（挂 ConsentHost）
- `apps/web/src/components/business/answer/types.ts`（`RunnerAnswerRecord` 增 `needsSelfAssess` / `selfAssessment`）
- `apps/web/src/components/business/answer/QuestionRunner.tsx` + `.test.tsx`
- `apps/web/src/pages/student/training/TargetedRunPage.tsx` + `.test.tsx`
- `apps/web/src/pages/student/training/ErrorPracticeRunPage.tsx` + `.test.tsx`
- `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx` + `.test.tsx`
- `apps/web/src/pages/student/training/VariationRunPage.tsx` + `.test.tsx`
- `apps/web/src/pages/student/training/RemediationRunPage.tsx` + `.test.tsx`
- `apps/web/src/pages/student/training/ExamResultPage.tsx` + `.test.tsx`
- 各开始入口接线：`TargetedConfigPage.tsx`、`ErrorPracticePage.tsx`、`WeakPointGraphPage.tsx`、`ExamListPage.tsx`、`TrainingHomePage.tsx`（各自测试补齐）

**执行顺序：** Task 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11 → 12 → 13 → 14 → 15 → 16 → 17 → 18。后端每步独立可测；前端依赖后端新端点，故排在后面。

---

## Task 1: 学生云端判题同意字段与仓储

> **已被 2026-12-14 修订取代**：`student_settings.cloud_judge_consent` 与学生同意仓储已删除，迁移改为 `2026-12-14_session_judge_consent.sql`（`exam_sessions.judge_consent`）。本任务仅作历史参考，勿按此实施。

**Files:**
- Create: `tools/db/migrations/2026-12-13_cloud_judge_consent.sql`
- Modify: `tools/db/schema.sql`（`student_settings` 定义）
- Create: `apps/server/src/database/repositories/student-settings.repo.ts`
- Modify: `apps/server/src/database/repositories/index.ts`
- Test: `apps/server/src/database/repositories/student-settings.repo.test.ts`

- [ ] **Step 1: 写迁移 SQL**

`tools/db/migrations/2026-12-13_cloud_judge_consent.sql`：

```sql
-- 2026-12-13 云端判题一次性同意。
-- unasked=未问过；allowed=同意使用云端判题；denied=拒绝（结果页自评）。
-- 幂等：列已存在时跳过。
SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'student_settings'
    AND COLUMN_NAME = 'cloud_judge_consent'
);
SET @ddl := IF(
  @has_col = 0,
  "ALTER TABLE student_settings ADD COLUMN cloud_judge_consent VARCHAR(10) NOT NULL DEFAULT 'unasked' COMMENT 'unasked|allowed|denied：云端判题一次性同意' AFTER sound_enabled",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
```

- [ ] **Step 2: 同步 schema.sql**

在 `tools/db/schema.sql` 的 `student_settings` 表定义里，`sound_enabled` 行后加：

```sql
  cloud_judge_consent VARCHAR(10) NOT NULL DEFAULT 'unasked' COMMENT 'unasked|allowed|denied：云端判题一次性同意',
```

- [ ] **Step 3: 写失败测试**

`apps/server/src/database/repositories/student-settings.repo.test.ts`：

```ts
import { describe, expect, it, vi } from 'vitest';
import { StudentSettingsRepository } from './student-settings.repo.js';

function repoWith(rows: unknown[], affected = 1) {
  const execute = vi.fn()
    .mockResolvedValueOnce([rows, []])
    .mockResolvedValueOnce([{ affectedRows: affected }, []]);
  return { repo: new StudentSettingsRepository({ execute } as any), execute };
}

describe('StudentSettingsRepository.cloud_judge_consent', () => {
  it('缺行/未知值按 unasked', async () => {
    const { repo } = repoWith([]);
    expect(await repo.getCloudJudgeConsent(7)).toBe('unasked');
  });

  it('allowed/denied 原样返回', async () => {
    const allowed = repoWith([{ cloud_judge_consent: 'allowed' }]).repo;
    expect(await allowed.getCloudJudgeConsent(7)).toBe('allowed');
    const denied = repoWith([{ cloud_judge_consent: 'denied' }]).repo;
    expect(await denied.getCloudJudgeConsent(7)).toBe('denied');
  });

  it('写入用 upsert，缺行也能落库', async () => {
    const { repo, execute } = repoWith([]);
    await repo.setCloudJudgeConsent(7, 'denied');
    expect(execute).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO student_settings'),
      [7, 'denied'],
    );
  });
});
```

- [ ] **Step 4: 运行测试确认失败**

```bash
cd apps/server && npm test -- src/database/repositories/student-settings.repo.test.ts
```

Expected: FAIL（模块不存在）。

- [ ] **Step 5: 实现仓储**

`apps/server/src/database/repositories/student-settings.repo.ts`：

```ts
import { Inject, Injectable } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';

export type CloudJudgeConsent = 'unasked' | 'allowed' | 'denied';

@Injectable()
export class StudentSettingsRepository {
  constructor(@Inject('DATABASE_POOL') private readonly pool: Pick<Pool, 'execute'>) {}

  /** 缺行/未知值一律 unasked（失败安全：不弹窗、按自评）。 */
  async getCloudJudgeConsent(studentId: number): Promise<CloudJudgeConsent> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT cloud_judge_consent FROM student_settings WHERE student_id = ?',
      [studentId],
    );
    const value = (rows[0] as { cloud_judge_consent?: string } | undefined)?.cloud_judge_consent;
    return value === 'allowed' || value === 'denied' ? value : 'unasked';
  }

  async setCloudJudgeConsent(
    studentId: number,
    consent: Exclude<CloudJudgeConsent, 'unasked'>,
  ): Promise<void> {
    await this.pool.execute(
      `INSERT INTO student_settings (student_id, cloud_judge_consent)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE cloud_judge_consent = VALUES(cloud_judge_consent)`,
      [studentId, consent],
    );
  }
}
```

在 `apps/server/src/database/repositories/index.ts` 增加：

```ts
export { StudentSettingsRepository } from './student-settings.repo.js';
export type { CloudJudgeConsent } from './student-settings.repo.js';
```

- [ ] **Step 6: 运行测试确认通过**

```bash
cd apps/server && npm test -- src/database/repositories/student-settings.repo.test.ts
```

Expected: PASS（3 个用例）。

- [ ] **Step 7: 应用迁移并提交**

```bash
mysql -h localhost -u ai_k12 -pai_k12 ai_k12 < tools/db/migrations/2026-12-13_cloud_judge_consent.sql
git add tools/db/migrations/2026-12-13_cloud_judge_consent.sql tools/db/schema.sql apps/server/src/database/repositories/student-settings.repo.ts apps/server/src/database/repositories/student-settings.repo.test.ts apps/server/src/database/repositories/index.ts
git commit -m "feat(judge): 学生云端判题同意字段与仓储"
```

---

## Task 2: 本地模型探测

**Files:**
- Create: `apps/server/src/ai-core/infra/local-model-probe.ts`
- Test: `apps/server/src/ai-core/infra/local-model-probe.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalModelProbe } from './local-model-probe.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('LocalModelProbe', () => {
  it('2xx 视为在线，30s 内不再请求', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const probe = new LocalModelProbe();
    expect(await probe.isAvailable('http://192.168.1.8:12345')).toBe(true);
    expect(await probe.isAvailable('http://192.168.1.8:12345')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://192.168.1.8:12345/v1/models');
  });

  it('baseUrl 已带 /v1 时不重复拼', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    await new LocalModelProbe().isAvailable('http://x:12345/v1');
    expect(fetchMock.mock.calls[0][0]).toBe('http://x:12345/v1/models');
  });

  it('非 2xx / 网络错误 / 空 baseUrl 一律离线', async () => {
    const probe = new LocalModelProbe();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
    expect(await probe.isAvailable('http://x:1')).toBe(false);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await probe.isAvailable('http://y:1')).toBe(false);
    expect(await probe.isAvailable(null)).toBe(false);
  });

  it('invalidate 后下一次重新请求', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const probe = new LocalModelProbe();
    await probe.isAvailable('http://x:1');
    probe.invalidate();
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('在线缓存 30s 过期后重新探测', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const probe = new LocalModelProbe();
    await probe.isAvailable('http://x:1');
    vi.setSystemTime(Date.now() + 29_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('离线缓存 60s 内不重复探测', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
    const probe = new LocalModelProbe();
    await probe.isAvailable('http://x:1');
    vi.setSystemTime(Date.now() + 59_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server && npm test -- src/ai-core/infra/local-model-probe.test.ts
```

Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现探测**

`apps/server/src/ai-core/infra/local-model-probe.ts`：

```ts
/**
 * 本地 llama.cpp / LM Studio 可用性探测（OpenAI 兼容 GET /v1/models）。
 * 在线缓存 30s，离线缓存 60s；判题调用失败时由调用方 invalidate() 立即失效。
 */
export class LocalModelProbe {
  private readonly cache = new Map<string, { ok: boolean; until: number }>();

  async isAvailable(baseUrl: string | null | undefined): Promise<boolean> {
    if (!baseUrl) return false;
    const now = Date.now();
    const hit = this.cache.get(baseUrl);
    if (hit && hit.until > now) return hit.ok;

    const root = baseUrl.replace(/\/+$/, '');
    const modelsUrl = root.endsWith('/v1') ? `${root}/models` : `${root}/v1/models`;
    let ok = false;
    try {
      const res = await fetch(modelsUrl, { signal: AbortSignal.timeout(1500) });
      ok = res.ok;
    } catch {
      ok = false;
    }
    this.cache.set(baseUrl, { ok, until: now + (ok ? 30_000 : 60_000) });
    return ok;
  }

  /** 本地判题失败后调用：清掉缓存，下一次探测重新请求。 */
  invalidate(baseUrl?: string | null): void {
    if (baseUrl) this.cache.delete(baseUrl);
    else this.cache.clear();
  }
}
```

- [ ] **Step 4: 运行确认通过**

```bash
cd apps/server && npm test -- src/ai-core/infra/local-model-probe.test.ts
```

Expected: PASS（6 个用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/ai-core/infra/local-model-probe.ts apps/server/src/ai-core/infra/local-model-probe.test.ts
git commit -m "feat(judge): 本地判题模型可用性探测"
```

---

## Task 2b: 统一模型 baseUrl 归一化（探测与调用共用同一个根）

**Files:**
- Create: `apps/server/src/ai-core/infra/base-url.util.ts`
- Test: `apps/server/src/ai-core/infra/base-url.util.test.ts`
- Modify: `apps/server/src/ai-core/config.ts`
- Modify: `apps/server/src/ai-core/infra/model-config-registry.ts`

**Why:** `LocalModelProbe` 容忍 baseUrl 以 `/v1` 结尾，但 `OpenAICompatibleClient.chat()` 无条件拼 `${baseUrl}/v1/chat/completions`。若 `LOCAL_LLM_BASE_URL=http://host:12345/v1`（或带尾斜杠），探测会报在线，实际每次判题都打到 `/v1/v1/...` 而失败。配置加载时统一归一化成裸根，探测与调用共用同一个 baseUrl。

- [ ] **Step 1: 写失败测试**

`apps/server/src/ai-core/infra/base-url.util.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { normalizeModelBaseUrl } from './base-url.util.js';

describe('normalizeModelBaseUrl', () => {
  it('去掉末尾斜杠与 /v1', () => {
    expect(normalizeModelBaseUrl('http://host:12345')).toBe('http://host:12345');
    expect(normalizeModelBaseUrl('http://host:12345/')).toBe('http://host:12345');
    expect(normalizeModelBaseUrl('http://host:12345/v1')).toBe('http://host:12345');
    expect(normalizeModelBaseUrl('http://host:12345/v1/')).toBe('http://host:12345');
  });
});
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server && npm test -- src/ai-core/infra/base-url.util.test.ts
```

Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 util**

```ts
/** 模型 baseUrl 统一为裸根：客户端自己拼 /v1/...，末尾 /v1 或斜杠会导致 /v1/v1。 */
export function normalizeModelBaseUrl(url: string): string {
  return url.replace(/\/+$/, '').replace(/\/v1$/, '');
}
```

- [ ] **Step 4: 在 config.ts 应用**

在 `apps/server/src/ai-core/config.ts` 顶部 import：

```ts
import { normalizeModelBaseUrl } from './infra/base-url.util.js';
```

在 `export const routeConfig = loadYaml<RouteConfig>('model-routes.yaml');` 之后加：

```ts
for (const model of Object.values(routeConfig.models)) {
  if (model.baseUrl) model.baseUrl = normalizeModelBaseUrl(model.baseUrl);
}
```

- [ ] **Step 5: 在 registry reload 应用**

`apps/server/src/ai-core/infra/model-config-registry.ts` 顶部 import：

```ts
import { normalizeModelBaseUrl } from './base-url.util.js';
```

`reload()` 里 DB 模型映射改：

```ts
          baseUrl: normalizeModelBaseUrl(m.baseUrl),
```

- [ ] **Step 6: 运行测试并提交**

```bash
cd apps/server && npm test -- src/ai-core/infra/base-url.util.test.ts src/ai-core/infra/model-config-registry.test.ts src/ai-core/infra/model-router.test.ts
```

Expected: PASS。提交：

```bash
git add apps/server/src/ai-core/infra/base-url.util.ts apps/server/src/ai-core/infra/base-url.util.test.ts apps/server/src/ai-core/config.ts apps/server/src/ai-core/infra/model-config-registry.ts
git commit -m "fix(ai-core): 统一模型 baseUrl 归一化，避免探测与调用根不一致"
```

---

## Task 3: JudgeModeService（模式解析 + 会话降级）

> **已被 2026-12-14 修订取代**：`status()` 不再读同意、不返回 `consent`；`resolve(subjectId, sessionKey?, consent?)` 的云端分支改为判断本次请求的 `judgeConsent==='allowed'`。勿按下方的 `StudentSettingsRepository` 实现。

**Files:**
- Create: `apps/server/src/modules/practice/judge-mode.service.ts`
- Test: `apps/server/src/modules/practice/judge-mode.service.test.ts`
- Modify: `apps/server/src/modules/practice/practice.module.ts`（provide/export）

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it, vi } from 'vitest';
import { JudgeModeService } from './judge-mode.service.js';
import { getModelConfigRegistry, setModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';

const local = { provider: 'local', modelId: 'Qwen3.8-27B', baseUrl: 'http://local:12345', apiKey: 'x' };
const qwen = { provider: 'qwen', modelId: 'qwen3.8-max', baseUrl: 'https://qwen', apiKey: 'sk-q' };

function registryWith(routes: any[], models: Record<string, any>, defaultKey = 'qwen3.8-max') {
  return { getSnapshot: () => ({ models, routes: { judgment: routes }, default: { primary: defaultKey, fallback: null } }) } as any;
}

function make(opts: {
  localOk?: boolean;
  consent?: 'unasked' | 'allowed' | 'denied';
  consentReadFails?: boolean;
  routes?: any[];
  models?: Record<string, any>;
}) {
  const probe = { isAvailable: vi.fn().mockResolvedValue(opts.localOk ?? false), invalidate: vi.fn() };
  const settingsRepo = {
    getCloudJudgeConsent: vi.fn().mockImplementation(() =>
      opts.consentReadFails
        ? Promise.reject(new Error('db down'))
        : Promise.resolve(opts.consent ?? 'unasked')),
  };
  const registry = registryWith(
    opts.routes ?? [{ subject: 'math', primary: 'local', fallback: 'qwen3.8-max' }],
    opts.models ?? { local, 'qwen3.8-max': qwen },
  );
  const svc = new JudgeModeService(settingsRepo as any, probe as any, registry as any);
  return { svc, probe, settingsRepo };
}

describe('JudgeModeService', () => {
  it('本地在线 -> local，不问云端', async () => {
    const { svc } = make({ localOk: true, consent: 'unasked' });
    const r = await svc.status(1, 1);
    expect(r.mode).toBe('local');
    expect(r.needsConsent).toBe(false);
  });

  it('本地离线 + 云端已配置 + 未表态 -> 弹窗 + self_assess', async () => {
    const { svc } = make({ localOk: false, consent: 'unasked' });
    const r = await svc.status(1, 1);
    expect(r.cloudConfigured).toBe(true);
    expect(r.cloudModelKey).toBe('qwen3.8-max');
    expect(r.needsConsent).toBe(true);
    expect(r.mode).toBe('self_assess');
  });

  it('本地离线 + 同意 -> cloud，但每次仍提醒', async () => {
    const { svc } = make({ localOk: false, consent: 'allowed' });
    const r = await svc.status(1, 1);
    expect(r.mode).toBe('cloud');
    expect(r.needsConsent).toBe(true);
  });

  it('本地离线 + 拒绝 -> self_assess，但每次仍提醒', async () => {
    const { svc } = make({ localOk: false, consent: 'denied' });
    const r = await svc.status(1, 1);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(true);
  });

  it('显式 local-only 路由 -> 云端未配置，不回落默认', async () => {
    const { svc } = make({
      localOk: false,
      routes: [{ subject: 'math', primary: 'local', fallback: null }],
    });
    const r = await svc.status(1, 1);
    expect(r.cloudConfigured).toBe(false);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(false);
  });

  it('路由缺失 -> 默认路由兜底云端，本地离线仍提醒', async () => {
    const { svc } = make({ localOk: false, consent: 'denied', routes: [] });
    const r = await svc.status(1, 2);
    expect(r.cloudConfigured).toBe(true);
    expect(r.mode).toBe('self_assess');
    expect(r.needsConsent).toBe(true);
  });

  it('会话降级 self_assess 优先于本地在线', async () => {
    const { svc } = make({ localOk: true });
    svc.markDegraded('sp:1:u', 'self_assess');
    expect((await svc.resolve(1, 1, 'sp:1:u')).mode).toBe('self_assess');
  });

  it('cloudAllowed 只看同意+配置', async () => {
    const allowed = make({ localOk: false, consent: 'allowed' }).svc;
    expect(await allowed.cloudAllowed(1, 1)).toBe(true);
    const denied = make({ localOk: false, consent: 'denied' }).svc;
    expect(await denied.cloudAllowed(1, 1)).toBe(false);
  });

  it('同意读取失败 -> 仍提醒（本地离线），模式按自评', async () => {
    const { svc } = make({ localOk: false, consentReadFails: true });
    const r = await svc.status(1, 1);
    expect(r.needsConsent).toBe(true);
    expect(r.mode).toBe('self_assess');
  });

  it('setConsent 后清本地探测缓存（用户可能在弹窗后启动本地模型）', async () => {
    const { svc, probe } = make({ localOk: false });
    await svc.setConsent(1, 'allowed');
    expect(probe.invalidate).toHaveBeenCalled();
  });

  it('运行时注册表在调用时生效（不在构造时捕获）', async () => {
    const fake = registryWith(
      [{ subject: 'math', primary: 'local', fallback: 'qwen3.8-max' }],
      { local, 'qwen3.8-max': qwen },
    );
    const original = getModelConfigRegistry();
    setModelConfigRegistry(fake);
    try {
      const probe = { isAvailable: vi.fn().mockResolvedValue(false), invalidate: vi.fn() };
      const settingsRepo = { getCloudJudgeConsent: vi.fn().mockResolvedValue('unasked') };
      const svc = new JudgeModeService(settingsRepo as any, probe as any);
      const r = await svc.status(1, 1);
      expect(r.cloudConfigured).toBe(true);
      expect(r.cloudModelKey).toBe('qwen3.8-max');
    } finally {
      setModelConfigRegistry(original as any);
    }
  });

  it('会话降级 cloud 仍需要当前同意', async () => {
    const denied = make({ localOk: false, consent: 'denied' }).svc;
    denied.markDegraded('sp:1:u', 'cloud');
    expect((await denied.resolve(1, 1, 'sp:1:u')).mode).toBe('self_assess');

    const allowed = make({ localOk: false, consent: 'allowed' }).svc;
    allowed.markDegraded('sp:1:u', 'cloud');
    expect((await allowed.resolve(1, 1, 'sp:1:u')).mode).toBe('cloud');
  });

  it('降级 TTL 6h 后失效', async () => {
    vi.useFakeTimers();
    try {
      const { svc } = make({ localOk: true });
      svc.markDegraded('sp:1:u', 'self_assess');
      vi.setSystemTime(Date.now() + 6 * 60 * 60 * 1000 + 1);
      expect((await svc.resolve(1, 1, 'sp:1:u')).mode).toBe('local');
    } finally {
      vi.useRealTimers();
    }
  });
});
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server && npm test -- src/modules/practice/judge-mode.service.test.ts
```

Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现服务**

`apps/server/src/modules/practice/judge-mode.service.ts`：

```ts
import { Injectable, Logger, Optional } from '@nestjs/common';
import { LocalModelProbe } from '../../ai-core/infra/local-model-probe.js';
import { getModelConfigRegistry, ModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';
import { subjectCodeOf } from '../../common/subject-config.js';
import {
  StudentSettingsRepository,
  type CloudJudgeConsent,
} from '../../database/repositories/student-settings.repo.js';

export type JudgeMode = 'local' | 'cloud' | 'self_assess';

export interface JudgeModeStatus {
  mode: JudgeMode;
  localAvailable: boolean;
  cloudConfigured: boolean;
  cloudModelKey: string | null;
  consent: CloudJudgeConsent;
  needsConsent: boolean;
}

interface RouteModels {
  localBaseUrl: string | null;
  cloudModelKey: string | null;
  cloudConfigured: boolean;
}

/** 会话级降级 TTL：覆盖考试最长 300 分钟。 */
const DEGRADE_TTL_MS = 6 * 60 * 60 * 1000;

@Injectable()
export class JudgeModeService {
  private readonly logger = new Logger(JudgeModeService.name);
  private readonly probe: LocalModelProbe;
  private readonly registryIn?: ModelConfigRegistry;
  private yamlFallback?: ModelConfigRegistry;
  private readonly warnedMissingRoute = new Set<string>();
  private readonly degraded = new Map<string, { mode: 'cloud' | 'self_assess'; expiresAt: number }>();

  constructor(
    private readonly settingsRepo: StudentSettingsRepository,
    @Optional() probeIn?: LocalModelProbe,
    @Optional() registryIn?: ModelConfigRegistry,
  ) {
    this.probe = probeIn ?? new LocalModelProbe();
    this.registryIn = registryIn;
  }

  /**
   * 运行时注册表必须在**调用时**取：ConfigModule.onModuleInit 才 setModelConfigRegistry，
   * 而 Nest 先构造全部 provider 再跑 onModuleInit。构造时取会永远拿到 undefined 并回落
   * YAML，导致 DB/后台配置的 judgment 路由被忽略。
   */
  private getRegistry(): ModelConfigRegistry {
    return this.registryIn
      ?? getModelConfigRegistry()
      ?? (this.yamlFallback ??= new ModelConfigRegistry());
  }

  async status(studentId: number, subjectId: number): Promise<JudgeModeStatus> {
    const route = this.routeModels(subjectId);
    const [localAvailable, consentResult] = await Promise.all([
      this.probeLocal(route.localBaseUrl),
      this.readConsentSafe(studentId),
    ]);
    const { consent, readFailed } = consentResult;
    // 提醒弹窗的目的是让用户及时开启本地模型、避免误用云端产生费用：
    // 本地离线 + 云端已配置时**每次都提醒**，与上次 consent 无关；consent 只决定模式。
    const needsConsent = !localAvailable && route.cloudConfigured;
    const mode: JudgeMode = localAvailable
      ? 'local'
      : !readFailed && route.cloudConfigured && consent === 'allowed'
        ? 'cloud'
        : 'self_assess';
    return {
      mode,
      localAvailable,
      cloudConfigured: route.cloudConfigured,
      cloudModelKey: route.cloudModelKey,
      consent,
      needsConsent,
    };
  }

  /** 判题前解析：会话降级优先于实时探测。 */
  async resolve(studentId: number, subjectId: number, sessionKey?: string | null): Promise<JudgeModeStatus> {
    const status = await this.status(studentId, subjectId);
    const degraded = sessionKey ? this.getDegraded(sessionKey) : null;
    if (degraded === 'self_assess') return { ...status, mode: 'self_assess' };
    if (degraded === 'cloud') {
      // 降级到云端仍必须满足当前同意；管理员重置为 denied/unasked 后不得继续用云端。
      return { ...status, mode: status.cloudConfigured && status.consent === 'allowed' ? 'cloud' : 'self_assess' };
    }
    return status;
  }

  /** 本地失败后是否允许改用云端：必须已同意且该学科配置了云端模型。读取失败按不允许。 */
  async cloudAllowed(studentId: number, subjectId: number): Promise<boolean> {
    const route = this.routeModels(subjectId);
    if (!route.cloudConfigured) return false;
    const { consent, readFailed } = await this.readConsentSafe(studentId);
    return !readFailed && consent === 'allowed';
  }

  /** 同意读取失败：按 unasked 处理、模式按自评；提醒仍按「本地离线 + 云端已配置」弹出。 */
  private async readConsentSafe(
    studentId: number,
  ): Promise<{ consent: CloudJudgeConsent; readFailed: boolean }> {
    try {
      return { consent: await this.settingsRepo.getCloudJudgeConsent(studentId), readFailed: false };
    } catch (err) {
      this.logger.warn(`read cloud_judge_consent failed (student=${studentId}): ${err}`);
      return { consent: 'unasked', readFailed: true };
    }
  }

  /** 探测失败一律按离线，不让注入 probe 的意外异常打断 status。 */
  private async probeLocal(baseUrl: string | null): Promise<boolean> {
    if (!baseUrl) return false;
    try {
      return await this.probe.isAvailable(baseUrl);
    } catch (err) {
      this.logger.warn(`local probe failed (baseUrl=${baseUrl}): ${err}`);
      return false;
    }
  }

  async setConsent(studentId: number, consent: 'allowed' | 'denied'): Promise<void> {
    await this.settingsRepo.setCloudJudgeConsent(studentId, consent);
    // 用户可能在弹窗后才启动本地模型：清探测缓存，下一次判题重新探测，本地可用即走本地。
    this.probe.invalidate();
  }

  markDegraded(sessionKey: string | null | undefined, mode: 'cloud' | 'self_assess'): void {
    if (!sessionKey) return;
    this.degraded.set(sessionKey, { mode, expiresAt: Date.now() + DEGRADE_TTL_MS });
  }

  invalidateLocal(): void {
    this.probe.invalidate();
  }

  private getDegraded(sessionKey: string): 'cloud' | 'self_assess' | null {
    const hit = this.degraded.get(sessionKey);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      this.degraded.delete(sessionKey);
      return null;
    }
    return hit.mode;
  }

  /**
   * 判定该学科的本地/云端模型：
   * - 路由存在：primary/fallback 中第一个 local 为本地；第一个非 local 为云端；
   *   两者都是 local（或 fallback 为空）= 显式本地 only，云端未配置。
   * - 路由缺失：默认路由 primary 作云端；全局 models.local 作本地。
   */
  private routeModels(subjectId: number): RouteModels {
    const snap = this.getRegistry().getSnapshot();
    const subject = subjectCodeOf(subjectId);
    const rules = snap.routes['judgment'] ?? [];
    const rule = rules.find((r) => r.subject === subject) ?? rules.find((r) => r.subject === '*');

    const pick = (key: string | null | undefined) => (key ? snap.models[key] : undefined);

    let localKey: string | null = null;
    let cloudKey: string | null = null;

    if (rule) {
      const keys = [rule.primary, rule.fallback ?? null].filter((k): k is string => !!k);
      for (const key of keys) {
        const model = pick(key);
        if (!model) continue;
        if (model.provider === 'local') localKey ??= key;
        else cloudKey ??= key;
      }
    } else {
      if (!this.warnedMissingRoute.has(subject)) {
        this.warnedMissingRoute.add(subject);
        this.logger.warn(`judgment route missing for subject=${subject}; falling back to default cloud model`);
      }
      const defaultModel = pick(snap.default.primary);
      if (defaultModel && defaultModel.provider !== 'local') cloudKey = snap.default.primary;
      if (snap.models['local']) localKey = 'local';
    }
    if (!localKey && snap.models['local']) localKey = 'local';

    const localModel = pick(localKey);
    const cloudModel = pick(cloudKey);
    return {
      localBaseUrl: localModel?.baseUrl ?? null,
      cloudModelKey: cloudModel ? cloudKey : null,
      cloudConfigured: !!cloudModel && !!cloudModel.baseUrl && !!cloudModel.apiKey,
    };
  }
}
```

- [ ] **Step 4: 接入模块**

`apps/server/src/modules/practice/practice.module.ts`：

```ts
import { JudgeModeService } from './judge-mode.service.js';
import { StudentSettingsRepository } from '../../database/repositories/index.js';
```

在 `providers` 增加 `JudgeModeService, StudentSettingsRepository`，在 `exports` 增加 `JudgeModeService`：

```ts
  providers: [
    // ...原有 providers...
    JudgeModeService,
    StudentSettingsRepository,
  ],
  exports: [PracticeService, JudgeCoreService, ExplanationCacheService, MasteryService, MaterialDocService, JudgeModeService],
```

- [ ] **Step 5: 运行测试确认通过**

```bash
cd apps/server && npm test -- src/modules/practice/judge-mode.service.test.ts
```

Expected: PASS（15 个用例）。

- [ ] **Step 6: 提交**

```bash
git add apps/server/src/modules/practice/judge-mode.service.ts apps/server/src/modules/practice/judge-mode.service.test.ts apps/server/src/modules/practice/practice.module.ts
git commit -m "feat(judge): 判题模式解析与会话降级服务"
```

---

## Task 3b: 管理端路由保存后 reload 运行时注册表

**Files:**
- Modify: `apps/server/src/modules/admin/admin.module.ts`
- Test: `apps/server/src/modules/admin/admin.module.test.ts`（新建）

**Why:** `AdminModule` 的 `ModelConfigRegistry` provider 在 provider 构造期求值 `getModelConfigRegistry() ?? new ModelConfigRegistry()`；此时 `ConfigModule.onModuleInit` 还没 set 全局单例，于是注入给 `AdminModelsService` 的是一份**无 deps 的 YAML registry**，`saveRoutes` 的 `reload()` 是空操作。管理员改 `judgment` 路由后，`JudgeModeService`/`JudgmentCapability` 读不到新配置，直到重启。改为每次 `reload()` 都委托给当前全局注册表。

- [ ] **Step 1: 写失败测试**

`apps/server/src/modules/admin/admin.module.test.ts`：

```ts
import { describe, expect, it, vi } from 'vitest';
import { createAdminRegistryProxy } from './admin.module.js';
import { getModelConfigRegistry, setModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';

describe('createAdminRegistryProxy', () => {
  it('reload 委托给当前全局注册表', async () => {
    const original = getModelConfigRegistry();
    const reload = vi.fn().mockResolvedValue(undefined);
    setModelConfigRegistry({ reload } as any);
    try {
      await createAdminRegistryProxy().reload();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      setModelConfigRegistry(original as any);
    }
  });

  it('全局未初始化时 reload 不抛错', async () => {
    const original = getModelConfigRegistry();
    setModelConfigRegistry(undefined as any);
    try {
      await expect(createAdminRegistryProxy().reload()).resolves.toBeUndefined();
    } finally {
      setModelConfigRegistry(original as any);
    }
  });
});
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server && npm test -- src/modules/admin/admin.module.test.ts
```

Expected: FAIL（`createAdminRegistryProxy` 不存在）。

- [ ] **Step 3: 实现代理并替换 provider**

`apps/server/src/modules/admin/admin.module.ts`：

```ts
import { ModelConfigRegistry, getModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';

/** 管理端保存路由后必须 reload 运行时全局注册表（ConfigModule.onModuleInit 才创建它）。 */
export function createAdminRegistryProxy(): Pick<ModelConfigRegistry, 'reload'> {
  return { reload: () => getModelConfigRegistry()?.reload() ?? Promise.resolve() };
}
```

把 providers 里的：

```ts
{ provide: ModelConfigRegistry, useFactory: () => getModelConfigRegistry() ?? new ModelConfigRegistry() },
```

替换为：

```ts
{ provide: ModelConfigRegistry, useFactory: () => createAdminRegistryProxy() },
```

- [ ] **Step 4: 运行测试并提交**

```bash
cd apps/server && npm test -- src/modules/admin/admin.module.test.ts src/modules/admin/admin-models.service.test.ts
```

Expected: PASS。

```bash
git add apps/server/src/modules/admin/admin.module.ts apps/server/src/modules/admin/admin.module.test.ts
git commit -m "fix(admin): 路由保存后 reload 运行时注册表

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Task 4: JudgmentCapability 本地/云端偏好与学科提示词

**Files:**
- Modify: `apps/server/src/ai-core/capabilities/judgment.capability.ts`
- Modify: `apps/server/src/ai-core/infra/prompt-builder.ts:71-75`
- Modify: `apps/server/src/ai-core/capabilities/judgment.capability.test.ts`
- Modify: `apps/server/src/ai-core/infra/prompt-builder.test.ts`
- Create: `apps/server/src/ai-core/prompts/judgment/chinese.md`
- Create: `apps/server/src/ai-core/prompts/judgment/english.md`
- Create: `apps/server/src/ai-core/prompts/judgment/general.md`

- [ ] **Step 1: 写提示词模板**

`judgment/chinese.md`：

```md
---
version: "1.0"
description: "判断语文非客观题对错（非判分）"
---

## System Prompt

你是一位严谨的中学语文老师。判断学生的**作答是否正确或意思到位**（只判对错，不打分）。

### 判断规则
1. 对照题目与参考答案/解析，判断学生答案是否**语义等价、要点命中**；不要求与参考答案逐字一致。
2. 参考答案以「示例：…」「参考答案：…」给出时，它只是一个示例；学生用自己的话答到同样的意思即判对。
3. 只答对部分要点、明显遗漏关键点、或与题意相反 -> isCorrect=false，并在 errorType 标注。
4. 允许合理的同义表述、语序调整、标点差异；错别字影响语义时判错，不影响语义时不因错别字判错。
5. 输出合法 JSON，不要 markdown 代码块标记。

### 输出格式
严格输出 JSON，不加额外文字：
{
  "isCorrect": false,
  "errorType": "logic"
}

errorType 枚举：logic（理解/逻辑错）/ format（表述歧义）/ missing（要点遗漏）。答对时 errorType 为 null。

---

## User Message

{{#question.material}}
**阅读材料**：
{{question.material}}

{{/question.material}}
**题目**：
{{question.content}}

**参考答案（可能是示例）**：
{{question.answer}}

**参考解析**：
{{question.rubric}}

**学生作答**：
{{studentAnswer}}

请判断对错并输出 JSON。
```

`judgment/english.md`：

```md
---
version: "1.0"
description: "判断英语非客观题对错（非判分）"
---

## System Prompt

你是一位严谨的中学英语老师。判断学生的**作答是否正确或意思到位**（只判对错，不打分）。

### 判断规则
1. 对照题目与参考答案/解析，判断学生答案是否**语义等价、要点命中**；不要求与参考答案逐字一致。
2. 容忍同义词、同义句型、词序差异、大小写与标点差异；语法错误影响语义时判错，不影响语义时不因小错判错。
3. 明显遗漏关键信息、与题意相反、或答非所问 -> isCorrect=false，并在 errorType 标注。
4. 输出合法 JSON，不要 markdown 代码块标记。

### 输出格式
严格输出 JSON，不加额外文字：
{
  "isCorrect": false,
  "errorType": "logic"
}

errorType 枚举：logic（理解/逻辑错）/ format（表述歧义）/ missing（要点遗漏）。答对时 errorType 为 null。

---

## User Message

{{#question.material}}
**阅读材料**：
{{question.material}}

{{/question.material}}
**题目**：
{{question.content}}

**参考答案（可能是示例）**：
{{question.answer}}

**参考解析**：
{{question.rubric}}

**学生作答**：
{{studentAnswer}}

请判断对错并输出 JSON。
```

`judgment/general.md`：

```md
---
version: "1.0"
description: "判断物理/化学/道法非客观题对错（非判分）"
---

## System Prompt

你是一位严谨的中学{{subjectLabel}}老师。判断学生的**作答是否正确**（只判对错，不打分）。

### 判断规则
1. 对照题目与参考答案/解析，核验学生的结果与关键推理；结论正确且关键步骤成立 -> isCorrect=true。
2. 结果错误、关键依据错误、逻辑断裂、漏答关键要点 -> isCorrect=false，并在 errorType 标注。
3. 学生答案与标准答案**等价**即判对（同义表述、单位换算、公式变形），解法不必与参考答案相同。
4. 理科公式用 `$...$` 包裹的 LaTeX（行内）；不要写裸 LaTeX。
5. 输出合法 JSON，不要 markdown 代码块标记。

### 输出格式
严格输出 JSON，不加额外文字：
{
  "isCorrect": false,
  "errorType": "logic"
}

errorType 枚举：logic（逻辑错）/ calculation（计算错）/ format（格式歧义）/ missing（要点遗漏）。答对时 errorType 为 null。

---

## User Message

{{#question.material}}
**阅读材料**：
{{question.material}}

{{/question.material}}
**题目**：
{{question.content}}

**参考答案（参考）**：
{{question.answer}}

**参考解析**：
{{question.rubric}}

**学生作答**：
{{studentAnswer}}

请判断对错并输出 JSON。
```

- [ ] **Step 2: 修改 PromptBuilder**

`apps/server/src/ai-core/infra/prompt-builder.ts` 的 `judgment` 分支替换为：

```ts
    if (capability === 'judgment') {
      // 数学走原有模板；语文/英语/物化道按学科走通用判题模板（2026-12-13）。
      if (subject === 'chinese') return 'judgment/chinese.md';
      if (subject === 'english') return 'judgment/english.md';
      if (subject === 'physics' || subject === 'chemistry' || subject === 'politics') {
        return 'judgment/general.md';
      }
      if (questionType === 'proof') return `judgment/math-proof.md`;
      return `judgment/math-calculation.md`;
    }
```

在 `apps/server/src/ai-core/infra/prompt-builder.test.ts` 增加：

```ts
it('judgment 按学科选模板：语文/英语/物化道', async () => {
  const pb = new PromptBuilder(resolve(__dirname, '../prompts'));
  const buildFor = (subject: string, label = '') => pb.build({
    capability: 'judgment',
    subject,
    questionType: 'calculation',
    context: {
      student: { grade: '', gradeLevel: '' },
      question: { content: 'q', answer: 'a', rubric: '', material: null },
      studentAnswer: 's',
      userMessage: '请判断对错',
      customVariables: { subjectLabel: label },
    },
  } as any);
  expect((await buildFor('chinese')).messages[0].content).toContain('中学语文老师');
  expect((await buildFor('english')).messages[0].content).toContain('中学英语老师');
  expect((await buildFor('physics', '物理')).messages[0].content).toContain('中学物理老师');
});
```

- [ ] **Step 3: 修改 JudgmentCapability**

`apps/server/src/ai-core/capabilities/judgment.capability.ts`：

```ts
import { SUBJECT_LABELS } from './explanation.capability.js';

export interface JudgmentOptions {
  /** auto=按路由 primary→fallback；local=只用本地；cloud=只用云端。 */
  prefer?: 'auto' | 'local' | 'cloud';
  /** 是否允许 capability 内部自动走 fallback。默认仅 auto 为 true；local/cloud 默认 false，避免未经同意的云端回退。 */
  allowFallback?: boolean;
}
```

另外，把构造期的 `this.modelRouter = deps?.modelRouter ?? new ModelRouter(getModelConfigRegistry())` 改成**调用期解析**（理由同 Task 3：Nest 先构造 provider、后跑 `ConfigModule.onModuleInit`，构造期取会永久回落 YAML）：

```ts
export class JudgmentCapability {
  private readonly modelRouterOverride?: ModelRouter;
  constructor(deps?: JudgmentCapabilityDeps) {
    this.modelRouterOverride = deps?.modelRouter;
    // promptBuilder / modelClient 保持原样
  }
```

`judge` 方法改为（注意第一行）：

```ts
  async judge(request: JudgmentRequest, options: JudgmentOptions = {}): Promise<JudgmentResult> {
    const router = this.modelRouterOverride ?? new ModelRouter(getModelConfigRegistry());
    const routeResult = router.route({
      scene: 'judgment',
      subject: request.subject,
    });
    const { primary, fallback } = this.pickModels(routeResult, options, request.subject);

    const promptResult = await this.promptBuilder.build({
      capability: 'judgment',
      subject: request.subject,
      questionType: request.questionType,
      context: {
        student: { grade: '', gradeLevel: '' },
        question: {
          content: request.questionContent,
          answer: request.standardAnswer,
          rubric: request.reference,
          material: request.material ?? null,
        },
        studentAnswer: request.studentAnswer,
        userMessage: '请判断对错',
        customVariables: { subjectLabel: SUBJECT_LABELS[request.subject] ?? '' },
      },
    });

    try {
      return await this.callModel(primary, promptResult);
    } catch (primaryErr) {
      if (!fallback) throw primaryErr;
      try {
        return await this.callModel(fallback, promptResult);
      } catch (fallbackErr) {
        throw new Error(
          `Judgment failed: primary(${primary.modelId})=${errorMessage(primaryErr)}; ` +
          `fallback(${fallback.modelId})=${errorMessage(fallbackErr)}`,
        );
      }
    }
  }

  /** 全局 `models.local` 兜底：学科路由还没配 local（如 Task 9 前的 chinese/english）时也能本地判。 */
  private globalLocalModel(subject: JudgmentRequest['subject']): RoutedModel | null {
    const model = getModelConfigRegistry()?.getSnapshot().models['local'];
    return model ? { ...model, scene: 'judgment', subject, modelKey: 'local' } : null;
  }

  private pickModels(
    routeResult: { primary: RoutedModel; fallback?: RoutedModel },
    options: JudgmentOptions,
    subject: JudgmentRequest['subject'],
  ): { primary: RoutedModel; fallback?: RoutedModel } {
    const prefer = options.prefer ?? 'auto';
    const allowFallback = options.allowFallback ?? (prefer === 'auto');
    const isLocal = (m: RoutedModel) => m.provider === 'local';
    // 选中的主模型不能带 isFallbackEntry（否则云端判题被记成 fallback）；
    // 选中的备选必须带标记（否则真正的 fallback 被少记）。
    const asPrimary = (m: RoutedModel): RoutedModel => {
      const { isFallbackEntry, ...rest } = m;
      return rest;
    };
    const asFallback = (m: RoutedModel): RoutedModel => ({ ...m, isFallbackEntry: true });

    if (prefer === 'auto') {
      return {
        primary: asPrimary(routeResult.primary),
        fallback: allowFallback && routeResult.fallback ? asFallback(routeResult.fallback) : undefined,
      };
    }
    if (prefer === 'local') {
      const local = [routeResult.primary, routeResult.fallback]
        .find((m): m is RoutedModel => !!m && isLocal(m)) ?? this.globalLocalModel(subject);
      if (!local) throw new Error('judgment: no local model configured');
      const cloud = [routeResult.primary, routeResult.fallback].find((m): m is RoutedModel => !!m && !isLocal(m));
      return {
        primary: asPrimary(local),
        fallback: allowFallback && cloud ? asFallback(cloud) : undefined,
      };
    }
    const cloud = [routeResult.primary, routeResult.fallback].find((m): m is RoutedModel => !!m && !isLocal(m));
    if (!cloud) throw new Error('judgment: no cloud model configured');
    return { primary: asPrimary(cloud), fallback: undefined };
  }
```

在 `judgment.capability.test.ts` 增加（并 import `getModelConfigRegistry, setModelConfigRegistry` from `'../infra/model-config-registry.js'`）：

```ts
it('prefer=local/cloud 选择模型；allowFallback=false 不调 fallback', async () => {
  mockChat.mockResolvedValueOnce({ content: '{"isCorrect":true}', reasoningContent: '' });
  const cap = new JudgmentCapability({ modelClient: mockModelClient, modelRouter: routerWith(primaryModel, fallbackModel) });
  await cap.judge(judgeRequest, { prefer: 'local', allowFallback: false });
  expect(mockChat).toHaveBeenCalledTimes(1);
  expect(mockChat.mock.calls[0][0].model.modelId).toBe('Qwen3.8-27B');

  mockChat.mockReset();
  mockChat.mockRejectedValueOnce(new Error('local down'));
  await expect(cap.judge(judgeRequest, { prefer: 'local', allowFallback: false })).rejects.toThrow('local down');
  expect(mockChat).toHaveBeenCalledTimes(1);

  mockChat.mockReset();
  mockChat.mockResolvedValueOnce({ content: '{"isCorrect":true}', reasoningContent: '' });
  await cap.judge(judgeRequest, { prefer: 'cloud', allowFallback: false });
  expect(mockChat.mock.calls[0][0].model.modelId).toBe('deepseek-flash');
});

it('运行时注册表在构造后才设置也生效（不在构造时捕获）', async () => {
  const original = getModelConfigRegistry();
  setModelConfigRegistry(undefined as any);
  try {
    const cap = new JudgmentCapability({ modelClient: mockModelClient }); // 构造时全局不存在
    setModelConfigRegistry({
      getSnapshot: () => ({
        models: { local: primaryModel, 'fake-cloud': fallbackModel },
        routes: { judgment: [{ subject: 'chinese', primary: 'local', fallback: 'fake-cloud' }] },
        default: { primary: 'fake-cloud', fallback: null },
      }),
    } as any);
    mockChat.mockResolvedValueOnce({ content: '{"isCorrect":true}', reasoningContent: '' });
    const r = await cap.judge({ ...judgeRequest, subject: 'chinese' }); // chinese 不在 YAML judgment
    expect(r.isCorrect).toBe(true);
    expect(mockChat.mock.calls[0][0].model.modelId).toBe('Qwen3.8-27B'); // 旧实现会落 YAML qwen3.8-max
  } finally {
    setModelConfigRegistry(original as any);
  }
});
```

- [ ] **Step 4: 运行测试**

```bash
cd apps/server && npm test -- src/ai-core/capabilities/judgment.capability.test.ts src/ai-core/infra/prompt-builder.test.ts
```

Expected: PASS（含新增用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/ai-core/capabilities/judgment.capability.ts apps/server/src/ai-core/capabilities/judgment.capability.test.ts apps/server/src/ai-core/infra/prompt-builder.ts apps/server/src/ai-core/infra/prompt-builder.test.ts apps/server/src/ai-core/prompts/judgment
git commit -m "feat(ai-core): 判题支持本地/云端偏好与学科提示词"
```

---

## Task 5: JudgeCoreService 按模式分流与降级自评

**Files:**
- Modify: `apps/server/src/modules/practice/judge-core.service.ts`
- Test: `apps/server/src/modules/practice/judge-core.service.test.ts`

- [ ] **Step 1: 写失败测试**

在 `judge-core.service.test.ts` 增加（复用 `mk` 辅助，追加 `judgeMode` 依赖）：

```ts
it('模型模式：fill_blank 归一化不等 -> 调本地判题', async () => {
  const deps = mk({
    questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'fill_blank', answer: '2/3', options: null, subject_id: 1, content: 'q', explanation: '' }) },
    judgeMode: { resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: true }), cloudAllowed: vi.fn(), markDegraded: vi.fn(), invalidateLocal: vi.fn() },
    judgment: { judge: vi.fn().mockResolvedValue({ isCorrect: true, errorType: null }) },
  });
  const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '0.666', source: 'targeted' });
  expect(r.isCorrect).toBe(true);
  expect(r.method).toBe('ai');
  expect(deps.judgment.judge).toHaveBeenCalledWith(expect.anything(), { prefer: 'local', allowFallback: false });
});

it('模型失败且云端不可用 -> 降级自评，不抛 503', async () => {
  const deps = mk({
    questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: '参考答案', options: null, subject_id: 2, content: 'q', explanation: '解析' }) },
    judgeMode: {
      resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: false }),
      cloudAllowed: vi.fn().mockResolvedValue(false),
      markDegraded: vi.fn(), invalidateLocal: vi.fn(),
    },
    judgment: { judge: vi.fn().mockRejectedValue(new Error('local down')) },
  });
  const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 2, questionId: 10, studentAnswer: '我的答案', source: 'targeted', judgeSessionKey: 'sp:1:u' });
  expect(r.isCorrect).toBeNull();
  expect(r.method).toBe('self_assess');
  expect(r.needsSelfAssessment).toBe(true);
  expect(r.referenceAnswer).toBe('参考答案');
  expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'self_assess');
});

it('本地失败但云端已同意 -> 切云端成功，会话标记 cloud', async () => {
  const deps = mk({
    questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'fill_blank', answer: '答案', options: null, subject_id: 1, content: 'q', explanation: '' }) },
    judgeMode: {
      resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: true }),
      cloudAllowed: vi.fn().mockResolvedValue(true),
      markDegraded: vi.fn(), invalidateLocal: vi.fn(),
    },
    judgment: { judge: vi.fn()
      .mockRejectedValueOnce(new Error('local down'))
      .mockResolvedValueOnce({ isCorrect: false, errorType: 'missing' }) },
  });
  const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: '错', source: 'targeted', judgeSessionKey: 'sp:1:u' });
  expect(r.isCorrect).toBe(false);
  expect(deps.judgeMode.invalidateLocal).toHaveBeenCalled();
  expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'cloud');
});

it('模式 cloud：直接云端成功', async () => {
  const deps = mk({
    questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: 'a', options: null, subject_id: 2, content: 'q', explanation: '' }) },
    judgeMode: { resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }), cloudAllowed: vi.fn(), markDegraded: vi.fn(), invalidateLocal: vi.fn() },
    judgment: { judge: vi.fn().mockResolvedValue({ isCorrect: true, errorType: null }) },
  });
  const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 2, questionId: 10, studentAnswer: 'x', source: 'targeted' });
  expect(r.method).toBe('ai');
  expect(deps.judgment.judge).toHaveBeenCalledWith(expect.anything(), { prefer: 'cloud', allowFallback: false });
});

it('模式 cloud 失败 -> 降级自评', async () => {
  const deps = mk({
    questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: 'a', options: null, subject_id: 2, content: 'q', explanation: '' }) },
    judgeMode: { resolve: vi.fn().mockResolvedValue({ mode: 'cloud', cloudConfigured: true }), cloudAllowed: vi.fn(), markDegraded: vi.fn(), invalidateLocal: vi.fn() },
    judgment: { judge: vi.fn().mockRejectedValue(new Error('cloud down')) },
  });
  const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 2, questionId: 10, studentAnswer: 'x', source: 'targeted', judgeSessionKey: 'sp:1:u' });
  expect(r.method).toBe('self_assess');
  expect(r.needsSelfAssessment).toBe(true);
  expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'self_assess');
});

it('本地失败 -> 云端也失败 -> 降级自评', async () => {
  const deps = mk({
    questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'fill_blank', answer: 'a', options: null, subject_id: 1, content: 'q', explanation: '' }) },
    judgeMode: { resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: true }), cloudAllowed: vi.fn().mockResolvedValue(true), markDegraded: vi.fn(), invalidateLocal: vi.fn() },
    judgment: { judge: vi.fn().mockRejectedValue(new Error('both down')) },
  });
  const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 1, questionId: 10, studentAnswer: 'x', source: 'targeted', judgeSessionKey: 'sp:1:u' });
  expect(r.method).toBe('self_assess');
  expect(deps.judgeMode.invalidateLocal).toHaveBeenCalled();
  expect(deps.judgeMode.markDegraded).toHaveBeenCalledWith('sp:1:u', 'self_assess');
});

it('降级自评 + defaultIncorrect：默认错且不写掌握度', async () => {
  const deps = mk({
    questionsRepo: { findById: vi.fn().mockResolvedValue({ id: 10, type: 'short_answer', answer: 'a', options: null, subject_id: 2, content: 'q', explanation: '' }) },
    judgeMode: { resolve: vi.fn().mockResolvedValue({ mode: 'local', cloudConfigured: false }), cloudAllowed: vi.fn().mockResolvedValue(false), markDegraded: vi.fn(), invalidateLocal: vi.fn() },
    judgment: { judge: vi.fn().mockRejectedValue(new Error('local down')) },
  });
  const r = await mkSvc(deps).judgeQuestion({ studentId: 1, subjectId: 2, questionId: 10, studentAnswer: 'x', source: 'targeted', judgeSessionKey: 'sp:1:u', defaultIncorrect: true });
  expect(r.isCorrect).toBe(false);
  expect(r.needsSelfAssessment).toBe(true);
  expect(deps.masteryService.recordFromJudge).not.toHaveBeenCalled();
});
```

同时更新 `mkSvc` 构造，把 `deps.judgeMode` 作为最后一个参数传入（新增可选构造参数）：

```ts
const mkSvc = (deps: ReturnType<typeof mk>) =>
  new JudgeCoreService(
    deps.questionsRepo, deps.mainErrorRepo, deps.structuring, deps.judgment as any,
    deps.explanationCache as any, deps.selfAssessRepo as any, deps.pointsService as any,
    deps.masteryService as any, undefined, deps.materialDoc as any, (deps as any).judgeMode,
  );
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server && npm test -- src/modules/practice/judge-core.service.test.ts
```

Expected: FAIL（新用例失败/构造参数不匹配）。

- [ ] **Step 3: 实现**

`judge-core.service.ts`：

1. 导入 `JudgeModeService`、`JudgeMode`：

```ts
import { JudgeModeService, type JudgeMode } from './judge-mode.service.js';
```

2. `JudgeCoreQuestionInput` 增加：

```ts
  /** 会话级降级 key（服务端派生：sp:/exam:/redo:/variation:/remediation:）。 */
  judgeSessionKey?: string;
```

3. 构造函数末尾增加可选依赖：

```ts
    @Optional() private readonly materialDoc?: MaterialDocService,
    @Optional() private readonly judgeMode?: JudgeModeService,
```

4. 新增自评输出与模型判题辅助：

```ts
  /** 自评结果（模型不可用或模式为自评时统一出口）。 */
  private selfAssessOut(q: QuestionRow | null, questionId: number | null, defaultIncorrect?: boolean): JudgeOutput {
    return {
      questionId: questionId ?? q?.id ?? null,
      isCorrect: defaultIncorrect ? false : null,
      method: 'self_assess',
      errorType: null,
      errorBookId: undefined,
      needsSelfAssessment: true,
      referenceAnswer: q?.answer ?? null,
      explanation: q?.explanation ?? null,
      pointsAwarded: 0,
    };
  }

  /**
   * 模型判题 + 会话级兜底。返回 null 表示应走自评。
   * 本地失败 -> 云端（若已同意且配置）-> 仍失败则标记 self_assess。
   */
  private async judgeModel(
    q: QuestionRow,
    input: JudgeCoreQuestionInput,
    mode: JudgeMode,
  ): Promise<{ isCorrect: boolean; errorType: JudgeOutput['errorType'] } | null> {
    if (!this.judgeMode || mode === 'self_assess') return null;
    const request = {
      questionContent: q.content,
      standardAnswer: q.answer ?? '',
      reference: q.explanation ?? '',
      studentAnswer: input.studentAnswer,
      subject: subjectCodeOf(q.subject_id),
      material: await this.resolveMaterial(q),
      questionType: (q.type === 'proof' ? 'proof' : 'calculation') as 'proof' | 'calculation',
    };
    const call = (prefer: 'local' | 'cloud') =>
      this.judgment.judge(request, { prefer, allowFallback: false });

    try {
      if (mode === 'local') {
        try {
          const r = await call('local');
          return { isCorrect: r.isCorrect, errorType: r.errorType ?? null };
        } catch (localErr) {
          this.logger.warn(`judgment local failed (q=${q.id}): ${localErr}`);
          this.judgeMode.invalidateLocal();
          if (await this.judgeMode.cloudAllowed(input.studentId, Number(q.subject_id))) {
            try {
              const r = await call('cloud');
              this.judgeMode.markDegraded(input.judgeSessionKey, 'cloud');
              return { isCorrect: r.isCorrect, errorType: r.errorType ?? null };
            } catch (cloudErr) {
              this.logger.warn(`judgment cloud failed (q=${q.id}): ${cloudErr}`);
            }
          }
          this.judgeMode.markDegraded(input.judgeSessionKey, 'self_assess');
          return null;
        }
      }
      const r = await call('cloud');
      return { isCorrect: r.isCorrect, errorType: r.errorType ?? null };
    } catch (err) {
      this.logger.warn(`judgment cloud failed (q=${q.id}): ${err}`);
      this.judgeMode.markDegraded(input.judgeSessionKey, 'self_assess');
      return null;
    }
  }
```

5. `judgeQuestion` 的路由段替换（保留空答案守卫与 `EXACT_ONLY` 分支不变）。**模式解析必须放在最后一个 `else` 里**——选择题/判断题/全等填空题不应因模式解析多一次 DB 查询或探测等待：

```ts
    let score: number | undefined;
    if (EXACT_ONLY_TYPES.has(q.type)) {
      isCorrect = compareAnswer(input.studentAnswer, q.answer, q.options, q.type);
      score = q.type === 'multi_choice'
        ? multiChoiceScore(input.studentAnswer, q.answer)
        : (isCorrect ? 1 : 0);
      method = 'exact';
    } else if ((q.type === 'fill_blank' || q.type === 'calculation')
               && compareAnswer(input.studentAnswer, q.answer, q.options)) {
      isCorrect = true;
      method = 'exact';
    } else {
      let mode: JudgeMode = 'self_assess';
      if (this.judgeMode) {
        try {
          mode = (await this.judgeMode.resolve(
            input.studentId, Number(q.subject_id), input.judgeSessionKey ?? null,
          )).mode;
        } catch (err) {
          this.logger.warn(`judge mode resolve failed (q=${q.id}): ${err}`);
        }
      }
      if (mode === 'self_assess') {
        return this.selfAssessAndFinish(q, input, moduleName, input.defaultIncorrect);
      }
      const judged = await this.judgeModel(q, input, mode);
      if (!judged) {
        return this.selfAssessAndFinish(q, input, moduleName, input.defaultIncorrect);
      }
      isCorrect = judged.isCorrect;
      errorType = judged.errorType;
      method = 'ai';
    }
```

并在 `selfAssessOut` 后加统一出口（避免两段重复）：

```ts
  private selfAssessAndFinish(
    q: QuestionRow,
    input: JudgeCoreQuestionInput,
    moduleName: string | null,
    defaultIncorrect?: boolean,
  ): JudgeOutput {
    const out = this.selfAssessOut(q, q.id, defaultIncorrect);
    this.events?.track({
      event: 'self_assess_answered', source: 'server', studentId: input.studentId,
      module: moduleName, refType: 'question', refId: input.questionId,
      props: { assessment: null },
    });
    if (defaultIncorrect) return out;
    return this.finishJudge(input.studentId, out);
  }
```

删除原 `isSelfAssessNonObjective` 分支与路由 2 的 try/catch（模型失败不再抛 503）；保留 `judgeForPractice` 原逻辑完全不动。

> 注意：
> - `judgeQuestion` 里原 `else` AI 分支、`const questionType`、`try/catch` 全部删除；`errorType` 变量仍由新分支赋值。
> - 删除 `isSelfAssessNonObjective` 及仅它使用的 imports（`isExplicitSelfAssessType` / `isSelfAssessSubject` / `prefersExactBeforeSelfAssess`）；`subjectCodeOf` / `subjectiveJudgeMode` / `SUBJECTIVE_TYPES` 保留（`judgeForPractice` 用）。
> - 原测试里「数学/英语 fill_blank 归一化不等 -> AI」的用例改两组：`judgeMode.resolve` mock 返回 `mode:'local'` 时断言 `judgment.judge(..., {prefer:'local', allowFallback:false})`；返回 `mode:'self_assess'` 时断言 `needsSelfAssessment`。这正是「不同意=自判」的显式行为变更。

- [ ] **Step 4: 运行测试**

```bash
cd apps/server && npm test -- src/modules/practice/judge-core.service.test.ts
```

Expected: PASS（原有用例按新模式调整后全绿；`defaultIncorrect` 用例保持默认错语义）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/modules/practice/judge-core.service.ts apps/server/src/modules/practice/judge-core.service.test.ts
git commit -m "feat(judge): 训练判题按会话模式分流并降级自评"
```

---

## Task 6: 各判题调用方传会话 key

**Files:**
- Modify: `apps/server/src/modules/training/training.service.ts`
- Modify: `apps/server/src/modules/training/variation.service.ts`
- Modify: `apps/server/src/modules/training/remediation.service.ts`
- Modify: `apps/server/src/modules/exams/exams.service.ts`
- Test: 对应 service test

- [ ] **Step 1: 训练轨**

`training.service.ts` 的 `judgeCore.judgeQuestion({...})` 调用增加：

```ts
      judgeSessionKey: input.sessionUid
        ? `sp:${input.studentId}:${input.sessionUid}`
        : `redo:${input.studentId}`,
```

- [ ] **Step 2: 变式 / 补偿**

`variation.service.ts` 的 `judgeQuestion` 调用增加：

```ts
      judgeSessionKey: `variation:${studentId}`,
```

`remediation.service.ts` 的 `judgeQuestion` 调用增加（`ctx` 来自 `requireItem`）：

```ts
      judgeSessionKey: `remediation:${studentId}:${ctx.set.id}`,
```

- [ ] **Step 3: 考试**

`exams.service.ts` 的 `judgePersistedAnswer` 内 `judgeCore.judgeQuestion` 调用增加：

```ts
        judgeSessionKey: `exam:${session.id}`,
```

- [ ] **Step 4: 测试与提交**

```bash
cd apps/server && npm test -- src/modules/training/training.service.test.ts src/modules/training/variation.service.test.ts src/modules/training/remediation.service.test.ts src/modules/exams/exams.service.test.ts
```

Expected: PASS（如 mock 断言入参，按新字段更新 expect）。

```bash
git add apps/server/src/modules/training/training.service.ts apps/server/src/modules/training/variation.service.ts apps/server/src/modules/training/remediation.service.ts apps/server/src/modules/exams/exams.service.ts
git commit -m "feat(judge): 判题调用方传入会话降级 key"
```

---

## Task 7: 考试按模式自评与客观题统计

**Files:**
- Modify: `apps/server/src/modules/exams/exams.service.ts`
- Modify: `apps/server/src/modules/exams/dto/session-create.dto.ts`
- Test: `apps/server/src/modules/exams/exams.service.test.ts`

- [ ] **Step 1: 写失败测试**

在 `exams.service.test.ts` 增加：

```ts
it('summarize：模型判过的主观题不计入客观题正确率', () => {
  const svc = makeService(); // 复用现有构造辅助
  const summary = (svc as any).summarize(
    4,
    [
      { question_id: 1, is_correct: 1, score: 1, method: 'exact' },   // 客观对
      { question_id: 2, is_correct: 0, score: 0, method: 'exact' },   // 客观错
      { question_id: 3, is_correct: 1, score: null, method: 'ai' },   // 主观简答，模型判对
      { question_id: 4, is_correct: null, score: null, method: 'self_assess' }, // 待自评
    ],
    new Set([1, 2, 3, 4]),
    new Set([3]),
  );
  expect(summary.objectiveCount).toBe(2);
  expect(summary.correctCount).toBe(1);
  expect(summary.accuracy).toBe(50);
  expect(summary.subjectiveCount).toBe(1); // 只算待自评
});
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server && npm test -- src/modules/exams/exams.service.test.ts
```

Expected: FAIL（`objectiveCount` 不存在 / 参数不匹配）。

- [ ] **Step 3: 修改 DTO**

`apps/server/src/modules/exams/dto/session-create.dto.ts` 的 `ExamSummaryDto` 增加：

```ts
  /** 有定论且非主观题型的题数（模型判过的主观题不计入）。 */
  objectiveCount: number;
```

- [ ] **Step 4: 修改 summarize**

`exams.service.ts`：

- 导入 `JudgeModeService`（由 PracticeModule 导出）。
- 构造函数在 `events` 之后增加可选依赖（保持既有 7 参构造不炸）：

```ts
  constructor(
    private readonly examPapersRepo: ExamPapersRepository,
    private readonly examSessionsRepo: ExamSessionsRepository,
    private readonly judgeCore: JudgeCoreService,
    private readonly mainErrorRepo: MainErrorBooksRepository,
    private readonly selfAssessRepo: QuestionSelfAssessmentsRepository,
    private readonly pointsService: PointsService,
    @Optional() private readonly events?: EventsService,
    @Optional() private readonly judgeMode?: JudgeModeService,
  ) {}
```

- 模式解析统一写成「缺依赖时按自评」：

```ts
const mode = this.judgeMode
  ? await this.judgeMode.resolve(session.student_id, session.subject_id, `exam:${session.id}`)
  : { mode: 'self_assess' as const };
```

> `exams.service.test.ts` 的 `makeService()`（或等价构造辅助）要补第 8 个参数 mock：
> `{ resolve: vi.fn().mockResolvedValue({ mode: 'self_assess', cloudConfigured: false }), cloudAllowed: vi.fn(), markDegraded: vi.fn(), invalidateLocal: vi.fn() }`。
> 原 `shouldSelfAssess` 的 4 组用例（`exams.service.test.ts:1060-1085`、`english-self-assess.test.ts`）改为 `selfAssessByMode(mode, type)` 的等价断言；`shouldSelfAssess` 可删除或保留为仅主线兼容（本设计训练/考试不再调用）。

- 增加纯 helper：

```ts
const EXACT_ONLY_TYPES = new Set(['choice', 'multi_choice', 'true_false']);
// 只有真正主观的题型直接自评；fill_blank/calculation 仍交给 judgeQuestion
// 先做归一化判等（相等 exact、不等才 self_assess），避免「化学填空逐字相同也不判」。
const SUBJECTIVE_TYPES = new Set(['short_answer', 'proof']);
export function selfAssessByMode(mode: 'local' | 'cloud' | 'self_assess', type: string): boolean {
  return mode === 'self_assess' && SUBJECTIVE_TYPES.has(type);
}
```

- `submitAnswer` 将 `shouldSelfAssess(...)` 替换为：

```ts
    const mode = this.judgeMode
      ? await this.judgeMode.resolve(session.student_id, session.subject_id, `exam:${session.id}`)
      : { mode: 'self_assess' as const };
    // 早退自评也要 bump version：让旧后台判题迟到时无法覆盖新 row。
    // 非自评分支复用同一个 judgeVersion，不要重复 nextJudgeVersion。
    const judgeVersion = this.nextJudgeVersion(session.id, dto.questionId);
    if (selfAssessByMode(mode.mode, q.type)) {
      // 原 self_assess 写库分支（answerText/isCorrect:null/method:'self_assess'/judgedAt）
      await this.examSessionsRepo.upsertAnswer({
        sessionId,
        questionId: dto.questionId,
        questionOrder: q.questionNo,
        answerText: dto.answerText,
        isCorrect: null,
        method: 'self_assess',
        judgedAt: new Date(),
      });
      return { saved: true };
    }
```

- `finalizeSession` 将 `shouldSelfAssess(...)` 替换为按模式 + 题型 + 是否作答判断，并把补判限定为在途行。精确改法（保留原 `hasAnswer=0` 分支不动）：

```ts
    const mode = this.judgeMode
      ? await this.judgeMode.resolve(session.student_id, session.subject_id, `exam:${session.id}`)
      : { mode: 'self_assess' as const };

    for (const q of questions) {
      // 1. hasAnswer=0：原样不动
      if (Number(q.hasAnswer) === 0) { /* 原分支 */ continue; }

      // 2. 自评模式：short_answer/proof（含未作答）落 self_assess；已判结果不覆盖
      if (selfAssessByMode(mode.mode, q.type)) {
        const a0 = byQuestion.get(q.questionId);
        if (a0 && a0.is_correct !== null) continue;
        /* 原自评分支 */
        continue;
      }

      const a = byQuestion.get(q.questionId);

      // 3. 新增：模型模式下，非客观题未作答也保持自评，不按错计
      if (!EXACT_ONLY_TYPES.has(q.type) && (!a || (a.answer_text == null && a.is_correct == null))) {
        await this.examSessionsRepo.upsertAnswer({
          sessionId: session.id,
          questionId: q.questionId,
          questionOrder: q.questionNo,
          answerText: a?.answer_text ?? null,
          isCorrect: null,
          score: null,
          method: 'self_assess',
          judgedAt: new Date(),
        });
        continue;
      }

      // 4. 新增：已落自评终态（降级/自评模式）不再补判
      if (a && a.method === 'self_assess') continue;

      if (!a || (a.answer_text == null && a.is_correct == null)) {
        // 未作答（客观题）：按错计 + 入错题本（原分支不动）
        await this.examSessionsRepo.upsertAnswer({
          sessionId: session.id,
          questionId: q.questionId,
          questionOrder: q.questionNo,
          answerText: a?.answer_text ?? null,
          isCorrect: 0,
          score: 0,
          method: 'unanswered',
          judgedAt: new Date(),
        });
        await this.writeExamErrorBookIfAnswerable(session, q);
      } else if (a.is_correct == null && !a.method) {
        // 在途：judgeCore 补判
        try {
          const out = await this.judgeCore.judgeQuestion({
            studentId: session.student_id,
            subjectId: session.subject_id,
            questionId: q.questionId,
            studentAnswer: a.answer_text!,
            source: 'exam',
            sourceRefId: session.id,
            judgeSessionKey: `exam:${session.id}`,
          });
          await this.examSessionsRepo.upsertAnswer({
            sessionId: session.id,
            questionId: q.questionId,
            questionOrder: q.questionNo,
            answerText: a.answer_text,
            isCorrect: out.isCorrect === null ? null : (out.isCorrect ? 1 : 0),
            score: out.score ?? null,
            method: out.method,
            errorType: out.errorType ?? null,
            judgedAt: new Date(),
          });
        } catch {
          if (EXACT_ONLY_TYPES.has(q.type)) {
            // 客观题异常：保持旧「失败按错计」
            await this.examSessionsRepo.upsertAnswer({
              sessionId: session.id,
              questionId: q.questionId,
              questionOrder: q.questionNo,
              answerText: a.answer_text,
              isCorrect: 0,
              score: 0,
              method: 'failed',
              judgedAt: new Date(),
            });
            await this.writeExamErrorBook(session, q.questionId);
          } else {
            // 非客观题异常：降级自评，不按错计
            await this.examSessionsRepo.upsertAnswer({
              sessionId: session.id,
              questionId: q.questionId,
              questionOrder: q.questionNo,
              answerText: a.answer_text,
              isCorrect: null,
              score: null,
              method: 'self_assess',
              judgedAt: new Date(),
            });
          }
        }
      }
      // else：已判题，跳过
    }
```

> `EXACT_ONLY_TYPES` 是 `exams.service.ts` 内新增的局部 `const new Set(['choice','multi_choice','true_false'])`（与 `selfAssessByMode` 共用）。

- `summarize` 签名与实现：

```ts
  private summarize(
    totalCount: number,
    answers: Array<Pick<ExamAnswerRow, 'question_id' | 'is_correct' | 'score' | 'method'>>,
    scopedQuestionIds?: Set<number>,
    subjectiveQuestionIds?: Set<number>,
  ): ExamSummaryDto {
    const scoped = scopedQuestionIds
      ? answers.filter((a) => scopedQuestionIds.has(a.question_id))
      : answers;
    const isSubjective = (id: number) => subjectiveQuestionIds?.has(id) ?? false;
    const unscoredCount = scoped.filter((a) => a.method === 'no_standard_answer').length;
    const effectiveTotal = Math.max(0, totalCount - unscoredCount);
    const subjectiveCount = scoped.filter(
      (a) => a.is_correct === null && a.method !== 'no_standard_answer',
    ).length;
    const objectiveAnswers = scoped.filter(
      (a) => !isSubjective(a.question_id) && a.method !== 'no_standard_answer' && a.is_correct !== null,
    );
    const objectiveCount = objectiveAnswers.length;
    const correctCount = objectiveAnswers.filter((a) => a.is_correct === 1).length;
    const earned = objectiveAnswers.reduce(
      (sum, a) => sum + (a.score == null ? (a.is_correct === 1 ? 1 : 0) : Number(a.score)),
      0,
    );
    const partialCount = objectiveAnswers.filter(
      (a) => a.score != null && Number(a.score) > 0 && Number(a.score) < 1,
    ).length;
    const accuracy = objectiveCount > 0 ? Math.round((earned / objectiveCount) * 1000) / 10 : 0;
    return { correctCount, totalCount: effectiveTotal, accuracy, subjectiveCount, partialCount, unscoredCount, objectiveCount };
  }
```

- 三个 `summarize` 调用点传入主观题 id 集合：

```ts
const subjectiveIds = new Set(
  questions.filter((q) => q.type === 'short_answer' || q.type === 'proof').map((q) => q.questionId),
);
return this.summarize(questions.length, answers, new Set(questions.map((q) => q.questionId)), subjectiveIds);
```

- [ ] **Step 5: 更新现有测试的 summary 断言**

现有 `ExamSummary` 断言补 `objectiveCount`（按各用例的题目类型计算）。运行：

```bash
cd apps/server && npm test -- src/modules/exams/exams.service.test.ts
```

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/server/src/modules/exams/exams.service.ts apps/server/src/modules/exams/exams.service.test.ts apps/server/src/modules/exams/dto/session-create.dto.ts
git commit -m "feat(exams): 考试按会话模式自评并修正客观题统计"
```

---

## Task 8: 判题模式/同意端点与模块接线

> **已被 2026-12-14 修订取代**：`POST /training/judge-consent` 已删除；同意改为请求体 `judgeConsent`（训练/变式/补偿）与 `exam_sessions.judge_consent`（考试）。下方按学生存储的端点实现仅作历史参考。

**Files:**
- Modify: `apps/server/src/modules/training/training.controller.ts`
- Modify: `apps/server/src/modules/training/training.module.ts`（如需）
- Test: `apps/server/src/modules/training/training.controller.test.ts`（或新增 `judge-mode.controller.test.ts`）

- [ ] **Step 1: 写失败测试**

```ts
it('GET /judge-mode 返回模式；POST /judge-consent 只回 consent', async () => {
  const judgeMode = {
    status: vi.fn().mockResolvedValue({
      mode: 'self_assess', localAvailable: false, cloudConfigured: true,
      cloudModelKey: 'qwen3.8-max', consent: 'unasked', needsConsent: true,
    }),
    setConsent: vi.fn().mockResolvedValue(undefined),
  };
  const ctrl = new TrainingController(
    {} as any, {} as any, {} as any, {} as any, undefined, undefined, judgeMode as any,
  );
  expect(await ctrl.judgeMode(1, { sub: 7 } as any)).toMatchObject({ needsConsent: true });
  expect(await ctrl.setJudgeConsent({ consent: 'denied' }, { sub: 7 } as any)).toEqual({ consent: 'denied' });
  expect(judgeMode.setConsent).toHaveBeenCalledWith(7, 'denied');
});
```

- [ ] **Step 2: 运行确认失败**

```bash
cd apps/server && npm test -- src/modules/training/training.controller.test.ts
```

Expected: FAIL（方法不存在）。

- [ ] **Step 3: 实现端点**

`training.controller.ts`：

```ts
import { JudgeModeService } from '../practice/judge-mode.service.js';
```

构造函数末尾增加（`@Optional()` 保持既有测试构造）：

```ts
    @Optional() private readonly paperPractice?: PaperPracticeService,
    @Optional() private readonly judgeModeService?: JudgeModeService,
```

新增端点：

```ts
  /** 判题模式（本地/云端/自评）+ 是否需要一次性同意。 */
  @Get('judge-mode')
  async judgeMode(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
  ) {
    if (!isTargetedSubject(subjectId)) throw new BadRequestException('subjectId 非法');
    return this.judgeModeService!.status(user.sub, subjectId);
  }

  /** 云端判题一次性同意。状态迁移类 POST -> 显式 200。 */
  @Post('judge-consent')
  @HttpCode(200)
  async setJudgeConsent(
    @Body() dto: { consent?: string },
    @CurrentUser() user: JwtUser,
  ) {
    if (dto.consent !== 'allowed' && dto.consent !== 'denied') {
      throw new BadRequestException('consent 仅允许 allowed | denied');
    }
    await this.judgeModeService!.setConsent(user.sub, dto.consent);
    return { consent: dto.consent };
  }
```

- [ ] **Step 4: 模块接线**

`TrainingModule` 已 `imports: [PracticeModule, ...]`；`PracticeModule` 已导出 `JudgeModeService`（Task 3），无需重复 provide。

- [ ] **Step 5: 运行测试并提交**

```bash
cd apps/server && npm test -- src/modules/training/training.controller.test.ts
```

Expected: PASS。

```bash
git add apps/server/src/modules/training/training.controller.ts apps/server/src/modules/training/training.controller.test.ts
git commit -m "feat(training): 判题模式与云端同意端点"
```

---

## Task 9: 路由 seed、一键 setup 与文档

**Files:**
- Create: `apps/server/src/scripts/seed-judgment-routes.ts`
- Create: `tools/judge-mode/setup.sh`
- Modify: `apps/server/src/ai-core/model-routes.yaml`（judgment 补齐 chinese/english）
- Modify: `docs/API接口与数据流设计文档.md`
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/constraints/ai-core.md`
- Modify: `docs/constraints/专项子系统.md`

- [ ] **Step 1: 补 YAML 路由**

`model-routes.yaml` 的 `judgment` 下增加：

```yaml
    - subject: chinese
      primary: local
      fallback: gemini-3.1-pro
    - subject: english
      primary: local
      fallback: kimi
```

- [ ] **Step 2: 写 seed 脚本**

`apps/server/src/scripts/seed-judgment-routes.ts`：

```ts
/**
 * 幂等补齐 judgment 路由：upsert models.local，只插入缺失的 (scene='judgment', subject)。
 * 不覆盖管理员已改过的云端模型。
 * 运行：cd apps/server && npx tsx src/scripts/seed-judgment-routes.ts
 */
import * as dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import mysql from 'mysql2/promise';
import { routeConfig } from '../ai-core/config.js';
import { encryptApiKey } from '../common/utils/api-key-crypto.js';
import { resolveSeedRoute } from './llm-route-seed.util.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '../../.env') });

async function main() {
  const pool = mysql.createPool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'ai_k12',
    password: process.env.DB_PASS ?? 'ai_k12',
    database: process.env.DB_NAME ?? 'ai_k12',
  });

  // 1) models.local 必须存在（本地探测/判题依赖）
  const local = routeConfig.models.local;
  if (!local?.baseUrl || !local?.apiKey) {
    throw new Error('LOCAL_LLM_BASE_URL / LOCAL_LLM_API_KEY 未配置，无法 seed models.local');
  }
  const [localRows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT id FROM llm_models WHERE model_key = ?', ['local']);
  if (localRows.length > 0) {
    await pool.execute(
      `UPDATE llm_models SET name=?, provider_type=?, model_id=?, base_url=?, api_key=?,
         context_window=?, max_output_tokens=?, is_enabled=1, updated_at=CURRENT_TIMESTAMP(3)
       WHERE model_key='local'`,
      [local.modelId, local.provider, local.modelId, local.baseUrl, encryptApiKey(local.apiKey),
       local.contextWindow, local.maxOutputTokens],
    );
  } else {
    await pool.execute(
      `INSERT INTO llm_models (model_key,name,provider_type,model_id,base_url,api_key,context_window,max_output_tokens,is_enabled)
       VALUES ('local',?,?,?,?,?,?,?,1)`,
      [local.modelId, local.provider, local.modelId, local.baseUrl, encryptApiKey(local.apiKey),
       local.contextWindow, local.maxOutputTokens],
    );
  }

  // 2) 已存在的 judgment 路由跳过；缺失的按 YAML 插入（云端模型不存在则降级/跳过）
  const [modelRows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT model_key FROM llm_models WHERE is_enabled = 1');
  const seeded = new Set((modelRows as Array<{ model_key: string }>).map((r) => r.model_key));
  const routes = routeConfig.routes.judgment ?? [];
  for (const rule of routes) {
    const [exists] = await pool.execute<mysql.RowDataPacket[]>(
      'SELECT id FROM llm_routes WHERE scene = ? AND subject = ?', ['judgment', rule.subject]);
    if (exists.length > 0) {
      console.log(`[judgment-routes] 跳过已有 ${rule.subject}`);
      continue;
    }
    const resolved = resolveSeedRoute(rule, seeded);
    if (resolved.skipped) {
      console.warn(`[judgment-routes] 跳过 ${rule.subject}（模型均未配置）`);
      continue;
    }
    await pool.execute(
      'INSERT INTO llm_routes (scene, subject, primary_model_key, fallback_model_key) VALUES (?,?,?,?)',
      ['judgment', rule.subject, resolved.primary, resolved.fallback],
    );
    console.log(`[judgment-routes] 插入 ${rule.subject} -> ${resolved.primary} / ${resolved.fallback ?? '-'}`);
  }
  await pool.end();
}

main().catch((e) => { console.error('[judgment-routes] 失败:', e); process.exit(1); });
```

- [ ] **Step 3: 写一键 setup**

`tools/judge-mode/setup.sh`：

```bash
#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT/apps/server/.env"
SQL="$ROOT/tools/db/migrations/2026-12-13_cloud_judge_consent.sql"

read_env() {
  grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- || true
}
DB_HOST="$(read_env DB_HOST)"; DB_HOST="${DB_HOST:-localhost}"
DB_PORT="$(read_env DB_PORT)"; DB_PORT="${DB_PORT:-3306}"
DB_USER="$(read_env DB_USER)"; DB_USER="${DB_USER:-ai_k12}"
DB_PASS="$(read_env DB_PASS)"; DB_PASS="${DB_PASS:-ai_k12}"
DB_NAME="$(read_env DB_NAME)"; DB_NAME="${DB_NAME:-ai_k12}"

echo "[judge-mode] 应用迁移 $SQL"
mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -p"$DB_PASS" "$DB_NAME" < "$SQL"

echo "[judge-mode] 补齐 judgment 路由"
( cd "$ROOT/apps/server" && npx tsx src/scripts/seed-judgment-routes.ts )

echo "[judge-mode] 构建并重启"
bash "$ROOT/tools/services.sh" restart
```

```bash
chmod +x tools/judge-mode/setup.sh
```

- [ ] **Step 4: 文档同步**

- `docs/API接口与数据流设计文档.md`：新增 `GET /api/training/judge-mode`、`POST /api/training/judge-consent`；在 `POST /api/training/judge` 与考试单题提交处注明「模型不可用降级自评，不再 503」；考试汇总补 `objectiveCount`。
- `docs/api/openapi.yaml`：同步上述端点与字段。
- `docs/constraints/ai-core.md`：改写「判题体系分层」——训练/考试按 `JudgeModeService` 模式分流，语文 fill_blank 先归一化短路，模型失败降级自评；`JUDGE_SUBJECTIVE_MODE` 仅主线。
- `docs/constraints/专项子系统.md`：闸门①/②/③ 改为「模式化；训练路径不再静态按学科自评；前端 `deferSelfAssess` 绕过内联自评」。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/scripts/seed-judgment-routes.ts tools/judge-mode/setup.sh apps/server/src/ai-core/model-routes.yaml docs/API接口与数据流设计文档.md docs/api/openapi.yaml docs/constraints/ai-core.md docs/constraints/专项子系统.md
git commit -m "chore(judge): judgment 路由 seed、一键 setup 与文档同步"
```

---

## Task 10: 前端 API 与云端同意弹窗

> **已被 2026-12-14 修订取代**：`judgeConsentStore` 改为仅内存保存选择、判题/开考请求携带 `judgeConsent`；无 `setJudgeConsent` API、无写入失败逃生口。下方实现仅作历史参考。

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Create: `apps/web/src/store/judgeConsentStore.ts` + `.test.ts`
- Create: `apps/web/src/components/business/JudgeConsentHost.tsx` + `.test.tsx`
- Modify: `apps/web/src/App.tsx`

- [ ] **Step 1: 写 API**

`apps/web/src/services/api.ts` 增加：

```ts
export interface JudgeModeStatus {
  localAvailable: boolean;
  cloudConfigured: boolean;
  cloudModelKey: string | null;
  consent: 'unasked' | 'allowed' | 'denied';
  needsConsent: boolean;
  mode: 'local' | 'cloud' | 'self_assess';
}

export function getJudgeMode(subjectId: number): Promise<JudgeModeStatus> {
  return fetchApi<JudgeModeStatus>(`/training/judge-mode?subjectId=${subjectId}`);
}

export type JudgeConsentChoice = 'allowed' | 'denied';

export function setJudgeConsent(
  consent: JudgeConsentChoice,
): Promise<{ consent: JudgeConsentChoice }> {
  return fetchApi<{ consent: JudgeConsentChoice }>('/training/judge-consent', {
    method: 'POST',
    body: JSON.stringify({ consent }),
  });
}
```

- [ ] **Step 2: 写 store 失败测试**

`apps/web/src/store/judgeConsentStore.test.ts`：

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useJudgeConsentStore } from './judgeConsentStore';
import { getJudgeMode, setJudgeConsent } from '@/services/api';

vi.mock('@/services/api', () => ({
  getJudgeMode: vi.fn(),
  setJudgeConsent: vi.fn(),
}));

describe('judgeConsentStore', () => {
  beforeEach(() => {
    vi.mocked(getJudgeMode).mockReset();
    vi.mocked(setJudgeConsent).mockReset();
    useJudgeConsentStore.setState({ open: false, subjectId: null, resolve: null, error: null, resolving: false });
  });

  it('needsConsent=false 直接放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue({ needsConsent: false } as any);
    await useJudgeConsentStore.getState().ensure(1);
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });

  it('needsConsent=true 打开弹窗，选择后落库并放行', async () => {
    vi.mocked(getJudgeMode).mockResolvedValue({ needsConsent: true } as any);
    vi.mocked(setJudgeConsent).mockResolvedValue({ consent: 'allowed' });
    const wait = useJudgeConsentStore.getState().ensure(1);
    await vi.waitFor(() => expect(useJudgeConsentStore.getState().open).toBe(true));
    await useJudgeConsentStore.getState().choose('allowed');
    await wait;
    expect(setJudgeConsent).toHaveBeenCalledWith('allowed');
    expect(useJudgeConsentStore.getState().open).toBe(false);
  });
});
```

- [ ] **Step 3b: 弹窗渲染测试**

`apps/web/src/components/business/JudgeConsentHost.test.tsx`：

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { JudgeConsentHost } from './JudgeConsentHost';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
import { setJudgeConsent } from '@/services/api';

vi.mock('@/services/api', () => ({ getJudgeMode: vi.fn(), setJudgeConsent: vi.fn() }));

afterEach(() => cleanup());

describe('JudgeConsentHost', () => {
  beforeEach(() => {
    vi.mocked(setJudgeConsent).mockReset();
    useJudgeConsentStore.setState({ open: true, subjectId: 1, resolving: false, error: null, resolve: vi.fn() });
  });

  it('渲染两个不可绕过的选择，点拒绝落库并放行', async () => {
    vi.mocked(setJudgeConsent).mockResolvedValue({ consent: 'denied' });
    const resolve = useJudgeConsentStore.getState().resolve!;
    render(<JudgeConsentHost />);
    expect(screen.getByText('是否允许使用云端大模型？')).toBeTruthy();
    expect(screen.getByText('开启云端大模型会产生费用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '不允许' }));
    await waitFor(() => expect(setJudgeConsent).toHaveBeenCalledWith('denied'));
    expect(resolve).toHaveBeenCalled();
  });
});
```
```

> 实现时测试扩展为 9 个：并发 `ensure` 只查一次且两个 promise 都 settle；`getJudgeMode` reject 不弹窗；`choose` 失败保持弹窗 + error + `resolving=false`；点「本轮先自评」resolve 且不再调 `setJudgeConsent`；不可绕过（无关闭按钮、点遮罩不关）；打开聚焦第一个按钮。

- [ ] **Step 3: 实现 store**

`apps/web/src/store/judgeConsentStore.ts`：

```ts
import { create } from 'zustand';
import { getJudgeMode, setJudgeConsent } from '@/services/api';
import type { JudgeConsentChoice } from '@/services/api';

interface JudgeConsentState {
  open: boolean;
  resolving: boolean;
  error: string | null;
  resolve: (() => void) | null;
  ensure: (subjectId: number) => Promise<void>;
  choose: (consent: JudgeConsentChoice) => Promise<void>;
  /** 写入失败后的逃生口：不持久化同意，本轮按自评继续。 */
  skip: () => void;
}

/**
 * 共享 in-flight promise：防重入（双击开始按钮 / StrictMode 双跑）。
 * 必须在 `ensure` 第一次调用时**同步**赋值——不能等 `getJudgeMode` 返回才赋值，
 * 否则并发调用会各自发一次请求并互相覆盖 `resolve`。
 */
let pending: Promise<void> | null = null;

export const useJudgeConsentStore = create<JudgeConsentState>((set, get) => ({
  open: false,
  resolving: false,
  error: null,
  resolve: null,

  /** 开始专项/考试前调用：需要同意时弹窗并等待选择；查询失败按自评放行。 */
  ensure: (subjectId) => {
    if (pending) return pending;
    pending = (async () => {
      try {
        const status = await getJudgeMode(subjectId);
        if (!status.needsConsent) return;
        set({ open: true, error: null });
        await new Promise<void>((resolve) => set({ resolve }));
      } catch {
        // 失败安全：不弹窗、不阻塞；服务端按自评处理
      } finally {
        pending = null;
      }
    })();
    return pending;
  },

  choose: async (consent) => {
    const { resolve } = get();
    set({ resolving: true, error: null });
    try {
      await setJudgeConsent(consent);
      set({ open: false, resolving: false, resolve: null });
      resolve?.();
    } catch {
      set({ resolving: false, error: '保存失败，请重试' });
    }
  },

  skip: () => {
    const { resolve } = get();
    set({ open: false, resolving: false, error: null, resolve: null });
    resolve?.();
  },
}));
```

- [ ] **Step 4: 实现弹窗组件**

`apps/web/src/components/business/JudgeConsentHost.tsx`：

```tsx
import { useEffect, useRef } from 'react';
import { Modal } from '@/components/base';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/** 云端判题同意弹窗。不可关闭，必须二选一；写入失败时给出「本轮先自评」逃生口。 */
export function JudgeConsentHost() {
  const open = useJudgeConsentStore((s) => s.open);
  const resolving = useJudgeConsentStore((s) => s.resolving);
  const error = useJudgeConsentStore((s) => s.error);
  const choose = useJudgeConsentStore((s) => s.choose);
  const skip = useJudgeConsentStore((s) => s.skip);
  const firstButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) firstButtonRef.current?.focus();
  }, [open]);

  return (
    <Modal open={open} onClose={() => {}}>
      <div role="dialog" aria-modal="true" aria-labelledby="judge-consent-title" className="space-y-4">
        <h2 id="judge-consent-title" className="text-xl font-semibold text-[var(--text-primary)]">
          是否允许使用云端大模型？
        </h2>
        <p className="text-xs text-[var(--text-tertiary)]">开启云端大模型会产生费用</p>
        {error && <p className="text-sm text-[var(--error)]">{error}</p>}
        <div className="flex justify-end gap-3 pt-2">
          {error && (
            <button
              ref={firstButtonRef}
              type="button"
              onClick={skip}
              className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)]"
            >
              本轮先自评
            </button>
          )}
          <button
            ref={error ? undefined : firstButtonRef}
            type="button"
            disabled={resolving}
            onClick={() => void choose('denied')}
            className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)] disabled:opacity-50"
          >
            不允许
          </button>
          <button
            type="button"
            disabled={resolving}
            onClick={() => void choose('allowed')}
            className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)] disabled:opacity-50"
          >
            允许
          </button>
        </div>
      </div>
    </Modal>
  );
}
```

- [ ] **Step 5: 挂到根**

`apps/web/src/App.tsx`：

```tsx
import { JudgeConsentHost } from '@/components/business/JudgeConsentHost';
// ...
      <PointsToast />
      <JudgeConsentHost />
```

- [ ] **Step 6: 运行测试并提交**

```bash
cd apps/web && npm test -- src/store/judgeConsentStore.test.ts
```

Expected: PASS。

```bash
git add apps/web/src/services/api.ts apps/web/src/store/judgeConsentStore.ts apps/web/src/store/judgeConsentStore.test.ts apps/web/src/components/business/JudgeConsentHost.tsx apps/web/src/App.tsx
git commit -m "feat(web): 云端判题一次性同意弹窗"
```

---

## Task 11: QuestionRunner 延迟自评

**Files:**
- Modify: `apps/web/src/components/business/answer/types.ts`
- Modify: `apps/web/src/components/business/answer/QuestionRunner.tsx`
- Test: `apps/web/src/components/business/answer/QuestionRunner.test.tsx`

- [ ] **Step 1: 类型**

`RunnerAnswerRecord` 增加：

```ts
  /** 训练轨延迟自评：该题待结果页自评 */
  needsSelfAssess?: boolean;
  /** 结果页已自评结论 */
  selfAssessment?: 'correct' | 'incorrect' | null;
```

`QuestionRunner` props 增加：

```ts
  /** 训练轨：提交后立即下一题，自评统一到结果页（默认 false，保留主线内联自评）。 */
  deferSelfAssess?: boolean;
```

解构默认 `deferSelfAssess = false`。

- [ ] **Step 2: 失败测试**

在 `QuestionRunner.test.tsx` 的「内联自评闸门」describe 增加：

```ts
it('deferSelfAssess：needsSelfAssessment 仍立即下一题，记录待自评', async () => {
  const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({
    isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '参考答案',
  }));
  const onFinish = vi.fn();
  render(
    <QuestionRunner
      questions={[{ n: '1', text: '第一题', type: 'short_answer' }, { n: '2', text: '第二题', type: 'short_answer' }]}
      subjectId={1}
      draftKeyPrefix="test"
      variant="embedded"
      deferSelfAssess
      onSubmit={onSubmit}
      onFinish={onFinish}
    />,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '我的答案' } });
  fireEvent.click(screen.getByRole('button', { name: /提交/ }));
  expect(await screen.findByText('第二题')).toBeTruthy();
  expect(screen.queryByText('对照参考答案，自评这道题')).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '我的答案2' } });
  fireEvent.click(screen.getByRole('button', { name: /提交/ }));
  await waitFor(() => expect(onFinish).toHaveBeenCalled());
  const results = onFinish.mock.calls[0][0];
  expect(results['1'].needsSelfAssess).toBe(true);
  expect(results['1'].method).toBe('self_assess');
});
```

- [ ] **Step 3: 实现**

`QuestionRunner.tsx`：

```ts
  const inlineSelfAssess = !deferSelfAssess && showResultFeedback && selfAssessEligible(subjectId, question.type ?? '');
```

fire-and-forget `.then` 的记录增加：

```ts
          needsSelfAssess: res.needsSelfAssessment === true,
```

- [ ] **Step 4: 运行并提交**

```bash
cd apps/web && npm test -- src/components/business/answer/QuestionRunner.test.tsx
```

Expected: PASS（原内联自评用例仍绿，新用例通过）。

```bash
git add apps/web/src/components/business/answer/types.ts apps/web/src/components/business/answer/QuestionRunner.tsx apps/web/src/components/business/answer/QuestionRunner.test.tsx
git commit -m "feat(web): 训练作答支持延迟自评"
```

---

## Task 12: TargetedRunPage 结果页统一自评

**Files:**
- Modify: `apps/web/src/pages/student/training/TargetedRunPage.tsx`
- Test: `apps/web/src/pages/student/training/TargetedRunPage.test.tsx`

- [ ] **Step 1: 失败测试**

在 `TargetedRunPage.test.tsx` 增加 helper 与用例（`KEY` 是该文件已有常量）：

```ts
function seedQuestions(questions: TargetedPracticeQuestion[]) {
  sessionStorage.setItem(KEY, JSON.stringify({ sessionId: null, questions }));
}

it('结果页待自评项可自评，状态即时更新', async () => {
  seedQuestions([{
    questionId: 11, text: '主观题', type: 'short_answer',
    options: null, materialText: null, materialUrl: null,
  }]);
  vi.mocked(judgeTraining).mockResolvedValue({
    isCorrect: null, method: 'self_assess', needsSelfAssessment: true,
    referenceAnswer: '参考答案', pointsAwarded: 0,
  } as any);
  vi.mocked(selfAssessTraining).mockResolvedValue({});
  renderPage('/student/training/targeted/run');
  // 提交唯一题 -> 结果页
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: '我的答案' } });
  fireEvent.click(screen.getByRole('button', { name: /提交/ }));
  expect(await screen.findByText(/做对了还是做错了/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '我做对了' }));
  await waitFor(() => expect(selfAssessTraining).toHaveBeenCalledWith(expect.objectContaining({
    questionId: 11, assessment: 'correct', source: 'targeted',
  })));
});
```

- [ ] **Step 2: 实现**

在组件内增加：

```ts
  const referenceAnswersFor = useCallback((answers: Record<string, RunnerAnswerRecord>) =>
    Object.fromEntries(Object.entries(answers).map(([n, r]) => [n, r.referenceAnswer ?? null])), []);

  const handleResultSelfAssess = useCallback(async (n: string, assessment: 'correct' | 'incorrect') => {
    const entry = entryByN.get(n);
    if (!entry) throw new Error('题单条目缺失，无法自评');
    await selfAssessTraining({
      questionId: entry.questionId,
      subjectId,
      assessment,
      source: 'targeted',
      ...(mode === 'redo' ? {} : { sessionUid }),
      suppressErrorFixPoints: mode === 'redo' || mode === 'featured',
    });
    const patch = (prev: Record<string, RunnerAnswerRecord>) => {
      const r = prev[n];
      if (!r) return prev;
      return {
        ...prev,
        [n]: {
          ...r,
          isCorrect: assessment === 'correct',
          method: 'self_assess',
          needsSelfAssess: false,
          selfAssessment: assessment,
        },
      };
    };
    setFinalResults((prev) => (prev ? patch(prev) : prev));
    setGroupResult((prev) => (prev ? { ...prev, answers: patch(prev.answers) } : prev));
    setGroupAccum((prev) => (prev[n] ? patch(prev) : prev));
  }, [entryByN, subjectId, mode, sessionUid]);
```

在 `QuestionRunner` 上增加 `deferSelfAssess`。

**延迟自评必须保留 409 重交守卫（只拦自评题）**：`QuestionRunner` 的守卫条件改为
`prior && !prior.failed && (inlineSelfAssess || (deferSelfAssess && (prior.method === 'self_assess' || prior.needsSelfAssess === true)))`；
否则学生回看已答主观题、改答案再提交，后端 409 会被 fire-and-forget catch 记成 `failed`，覆盖原待自评记录。
**不要**把 defer 下所有已答题都拦掉——客观题重交不会触发自评结算，仍应允许。
另外加在途兜底：defer 下 `!prior` 但 `submittedRef.has(n)` 且题型非客观（非 choice/multi_choice/true_false）时也拦，
避免 fire-and-forget 判题结果还没回来就回退重交、后端 409 覆盖。

**结果页自评失败要可见且按题归属**：`AnswerResultList.handleSelfAssess` 加 `catch`，用 `{ n, message }` 记录失败（不要全局单值，否则所有主观题行都显示错误），在该题行下显示「自评提交失败，请重试」，不要让 reject 变成 unhandled rejection。

**待自评不能算错**：`remediationWrongIds` 的过滤条件改为

```ts
return r && r.isCorrect !== true && !r.failed && r.needsSelfAssess !== true;
```

否则结果页还没自评时，补偿套题卡片会把「即将自评」的题算成错题、N 虚高。自评 patch 后 `needsSelfAssess:false`/`isCorrect` 更新，计数会自动重算。

两个 `AnswerResultList`（`group_result` 与 `result`）增加：

```tsx
            onSelfAssess={handleResultSelfAssess}
            referenceAnswers={referenceAnswersFor(groupResult.answers)}
```

或（result 分支）：

```tsx
            onSelfAssess={handleResultSelfAssess}
            referenceAnswers={referenceAnswersFor(finalResults ?? {})}
```

- [ ] **Step 3: 运行并提交**

```bash
cd apps/web && npm test -- src/pages/student/training/TargetedRunPage.test.tsx
```

Expected: PASS。

```bash
git add apps/web/src/pages/student/training/TargetedRunPage.tsx apps/web/src/pages/student/training/TargetedRunPage.test.tsx
git commit -m "feat(web): 专项结果页统一自评"
```

---

## Task 13: 错题/分段结果页统一自评

**Files:**
- Modify: `apps/web/src/pages/student/training/ErrorPracticeRunPage.tsx` + `.test.tsx`
- Modify: `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx` + `.test.tsx`

- [ ] **Step 1: ErrorPracticeRunPage**

增加结果页自评 handler：

```ts
  const handleResultSelfAssess = useCallback(async (n: string, assessment: 'correct' | 'incorrect') => {
    const entry = entryByN.get(n);
    if (!entry || entry.questionId == null) throw new Error('该题未入库，无法自评');
    await selfAssessTraining({
      questionId: entry.questionId, subjectId, assessment, source: 'error_practice', sessionUid,
    });
    setFinalResults((prev) => {
      if (!prev?.[n]) return prev;
      return { ...prev, [n]: { ...prev[n], isCorrect: assessment === 'correct', method: 'self_assess', needsSelfAssess: false, selfAssessment: assessment } };
    });
  }, [entryByN, subjectId, sessionUid]);
```

- **待自评不能先按错 bump**：`handleFinish` 里的 `stillWrongIds` 过滤条件改为
  `return r && !r.isCorrect && !r.failed && r.needsSelfAssess !== true;`
  否则结果页还没自评时，主观题会先被 `bumpTrainingErrorLevels` 提升错题级别。
- **自评做错仍要补 bump + 变式查询**（保持原内联自评语义）：`handleResultSelfAssess` 里 `assessment === 'incorrect'` 时
  `await bumpTrainingErrorLevels([entry.errorBookId]).catch(() => {})`（best-effort，不阻断结果页），
  并复用 `handleFinish` 的 `fetchVarPending` 逻辑查该题的变式（bump 端点内部 fire-and-forget 生成变式，不查就永远不弹卡）。
  把 `handleFinish` 的变式查询/8s 补查抽成 helper。
- `QuestionRunner` 增加 `deferSelfAssess`。
- `AnswerResultList` 增加 `onSelfAssess={handleResultSelfAssess}` + `referenceAnswers`（从 `finalResults` 汇总）。

- [ ] **Step 2: PaperPracticeRunPage**

`n` 即 questionId，增加：

```ts
  const handleResultSelfAssess = useCallback(async (n: string, assessment: 'correct' | 'incorrect') => {
    if (!session) throw new Error('会话数据异常');
    await selfAssessTraining({
      questionId: Number(n), subjectId: session.subjectId, assessment,
      source: 'paper_practice', sessionUid: session.sessionUid,
    });
    setBatchResults((prev) => prev ? { ...prev, [n]: { ...prev[n], isCorrect: assessment === 'correct', method: 'self_assess', needsSelfAssess: false, selfAssessment: assessment } } : prev);
  }, [session]);
```

- `QuestionRunner` 增加 `deferSelfAssess`。
- 两处 `AnswerResultList` 增加 `onSelfAssess` + `referenceAnswers`（从 `resultAnswers` / `batchResults` 汇总）。

> `resultAnswers` 是 `batchResults` 的 `useMemo` 派生对象（`PaperPracticeRunPage.tsx:227`）；自评补丁必须写 `setBatchResults`，不要直接改 `resultAnswers`。

- [ ] **Step 3: 测试与提交**

```bash
cd apps/web && npm test -- src/pages/student/training/ErrorPracticeRunPage.test.tsx src/pages/student/training/PaperPracticeRunPage.test.tsx
```

Expected: PASS（新增「结果页自评」用例；原有内联自评断言改为结果页断言）。

```bash
git add apps/web/src/pages/student/training/ErrorPracticeRunPage.tsx apps/web/src/pages/student/training/ErrorPracticeRunPage.test.tsx apps/web/src/pages/student/training/PaperPracticeRunPage.tsx apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx
git commit -m "feat(web): 错题与分段结果页统一自评"
```

---

## Task 14: 变式/补偿新增结果阶段

**Files:**
- Modify: `apps/web/src/pages/student/training/VariationRunPage.tsx` + `.test.tsx`
- Modify: `apps/web/src/pages/student/training/RemediationRunPage.tsx` + `.test.tsx`

- [ ] **Step 1: VariationRunPage**

1. 导入结果列表与记录类型：

```ts
import { AnswerResultList } from '@/components/business/AnswerResultList';
import type { RunnerAnswerRecord, RunnerQuestion } from '@/components/business/answer/types';
```

2. 把现有 `handleFinish`（重拉/离开）**改名为** `reloadOrLeave`，逻辑一字不动；新增结果态与两个回调：

```ts
  const [resultAnswers, setResultAnswers] = useState<Record<string, RunnerAnswerRecord> | null>(null);

  const handleRunnerFinish = useCallback((answers: Record<string, RunnerAnswerRecord>) => {
    setResultAnswers(answers);
  }, []);

  const finishAfterResult = useCallback(async () => {
    setResultAnswers(null);
    await reloadOrLeave();
  }, [reloadOrLeave]);

  const handleResultSelfAssess = useCallback(
    async (n: string, assessment: 'correct' | 'incorrect') => {
      await selfAssessVariation({ questionId: questionIdOf(n), assessment });
      setResultAnswers((prev) => prev ? {
        ...prev,
        [n]: {
          ...prev[n],
          isCorrect: assessment === 'correct',
          method: 'self_assess',
          needsSelfAssess: false,
          selfAssessment: assessment,
        },
      } : prev);
    },
    [questionIdOf],
  );

  const referenceAnswers = useMemo(
    () => Object.fromEntries(
      Object.entries(resultAnswers ?? {}).map(([n, r]) => [n, r.referenceAnswer ?? null]),
    ),
    [resultAnswers],
  );
```

3. 结果阶段插在 `if (!loaded || !data) return null;` 之后：

```tsx
  if (resultAnswers) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="relative h-screen flex flex-col p-4 sm:p-6 bg-[var(--bg-page)] text-[var(--text-primary)]">
          <AnswerResultList
            questions={questions.map((q, i) => ({ n: q.n, text: q.text, noLabel: String(i + 1) }))}
            answers={resultAnswers}
            onSelfAssess={handleResultSelfAssess}
            referenceAnswers={referenceAnswers}
            onClose={() => void finishAfterResult()}
            primaryLabel="完成"
          />
        </div>
      </div>
    );
  }
```

4. `QuestionRunner` 增加 `onFinish={handleRunnerFinish}`（替换原 `onFinish={handleFinish}`）与 `deferSelfAssess`；原 `onSelfAssess` 可保留（defer 下不使用）。

- [ ] **Step 2: RemediationRunPage**

1. 同样导入 `AnswerResultList` / `RunnerAnswerRecord`。
2. 把现有 `handleFinish`（重拉/清零）改名为 `reloadOrLeave`，逻辑不动。
3. **改完成时序**：`handleSubmit` / `handleSelfAssess` 里原来 `if (res.setCompleted) handleCompleted()` 立即导航，改为只置标记，等结果页「完成」再走：

```ts
  const pendingCompletedRef = useRef(false);
  // handleSubmit / handleSelfAssess 内：
  if (res.setCompleted) pendingCompletedRef.current = true; // 不再直接 handleCompleted()
```

4. 新增：

```ts
  const [resultAnswers, setResultAnswers] = useState<Record<string, RunnerAnswerRecord> | null>(null);

  const handleResultSelfAssess = useCallback(
    async (n: string, assessment: 'correct' | 'incorrect') => {
      const res = await selfAssessRemediation({ questionId: Number(n), assessment });
      handlePoints(res);
      if (res.setCompleted) pendingCompletedRef.current = true;
      setResultAnswers((prev) => prev ? {
        ...prev,
        [n]: {
          ...prev[n],
          isCorrect: assessment === 'correct',
          method: 'self_assess',
          needsSelfAssess: false,
          selfAssessment: assessment,
        },
      } : prev);
    },
    [handlePoints],
  );

  const finishAfterResult = useCallback(async () => {
    setResultAnswers(null);
    if (pendingCompletedRef.current) {
      pendingCompletedRef.current = false;
      handleCompleted();
      return;
    }
    await reloadOrLeave();
  }, [handleCompleted, reloadOrLeave]);
```

5. 结果阶段（同 VariationRunPage 结构，`questions`/`resultAnswers`/`handleResultSelfAssess`/`referenceAnswers`/`finishAfterResult`）；`QuestionRunner` 增加 `onFinish={(answers) => setResultAnswers(answers)}` 与 `deferSelfAssess`。
6. `handleSubmit` 的完成判定不变（只改「置标记 vs 立即 navigate」）；`completedRef` 的幂等守卫仍由 `handleCompleted` 负责。

**结果页收尾时序（两个页面都要）**：
- `finishAfterResult` **不要提前** `setResultAnswers(null)`；只在 `reloadOrLeave` 的「有新一组」分支里清空并 `setData`/`setRound`（空/错误分支会 navigate 卸载）。
- 加 `finishingRef` 防双击「完成」重复重拉。
- `onFinish` 置 `resultOpenRef.current = true`；`finishAfterResult` 开头置 false；`handleResultSelfAssess` 在 `await` 后若 `!resultOpenRef.current` 直接 return（DB 写入照常，不改 state/pending）。
- 新一组分支重置 `pendingCompletedRef.current = false`，防迟到自评把下一轮误判完成。
- 可选：`AnswerResultList` 底部主按钮在 `assessingN != null` 时禁用。

- [ ] **Step 3: 测试与提交**

```bash
cd apps/web && npm test -- src/pages/student/training/VariationRunPage.test.tsx src/pages/student/training/RemediationRunPage.test.tsx
```

Expected: PASS（新增「待自评 -> 自评 -> 完成」用例）。

```bash
git add apps/web/src/pages/student/training/VariationRunPage.tsx apps/web/src/pages/student/training/VariationRunPage.test.tsx apps/web/src/pages/student/training/RemediationRunPage.tsx apps/web/src/pages/student/training/RemediationRunPage.test.tsx
git commit -m "feat(web): 变式与补偿统一结果页自评"
```

---

## Task 15: 考试结果页 objectiveCount 与待自评文案

**Files:**
- Modify: `apps/web/src/services/api.ts`（`ExamSummary`）
- Modify: `apps/web/src/pages/student/training/ExamResultPage.tsx` + `.test.tsx`

- [ ] **Step 1: 类型**

`ExamSummary` 增加：

```ts
  /** 有定论且非主观题型的题数（模型判过的主观题不计入）。 */
  objectiveCount?: number;
```

- [ ] **Step 2: 页面**

- 「客观题总数」用 `summary.objectiveCount ?? (summary.totalCount - (summary.subjectiveCount ?? 0))`。
- 「主观题（自评）」文案改「待自评」。
- **全主观卷**（`objectiveTotal === 0` 且 `totalCount > 0`）：庆祝副标题与成绩卡片区改为中性文案「本次无客观题」+（有 `subjectiveCount` 时）「待自评 N 题」，不要渲染「客观题 0/0 · 正确率 0%」。
- 庆祝横幅的 `客观题 correctCount/totalCount` 分母也用 `objectiveTotal(summary)`。

- [ ] **Step 3: 测试**

在 `ExamResultPage.test.tsx` 增加：

```ts
it('客观题总数用 objectiveCount；主观题卡片叫待自评', () => {
  render(<ExamResultPage />); // 按现有 summary mock 注入 objectiveCount: 2, subjectiveCount: 1
  expect(screen.getByText('客观题总数').previousElementSibling?.textContent).toBe('2');
  expect(screen.getByText('待自评')).toBeTruthy();
});
```

- [ ] **Step 4: 运行并提交**

```bash
cd apps/web && npm test -- src/pages/student/training/ExamResultPage.test.tsx
```

Expected: PASS。

```bash
git add apps/web/src/services/api.ts apps/web/src/pages/student/training/ExamResultPage.tsx apps/web/src/pages/student/training/ExamResultPage.test.tsx
git commit -m "feat(web): 考试结果页客观题口径与待自评文案"
```

---

## Task 16: 各开始入口接入云端同意

> **2026-12-14 修订**：开始入口改为 `reset()` 后 `ensure(subjectId)`；作答页（变式/补偿 run）挂载时 `ensure` 但不 reset。选择只存内存、随判题/开考请求携带，不再调用同意写入端点。

**Files:**
- Modify: `apps/web/src/pages/student/training/TargetedConfigPage.tsx`
- Modify: `apps/web/src/pages/student/training/ErrorPracticePage.tsx`
- Modify: `apps/web/src/pages/student/training/WeakPointGraphPage.tsx`
- Modify: `apps/web/src/pages/student/training/ExamListPage.tsx`
- Modify: `apps/web/src/pages/student/training/TrainingHomePage.tsx`
- Modify: `apps/web/src/components/business/FeaturedSetsCard.tsx`（`open`，精选题单列表页入口）
- Modify: `apps/web/src/pages/student/training/VariationRunPage.tsx`（mount）
- Modify: `apps/web/src/pages/student/training/RemediationRunPage.tsx`（mount）

- [ ] **Step 1: 引入**

各页加：

```ts
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
const ensureJudgeConsent = useJudgeConsentStore((s) => s.ensure);
```

- [ ] **Step 2: 各开始处 await**

在每个「真正发起开始请求」的函数**第一行**插入同一句（函数名按现有代码）：

| 文件 | 函数 | 插入位置 |
|---|---|---|
| `TargetedConfigPage.tsx` | `startPractice` | `startTargetedPractice` 之前 |
| `TargetedConfigPage.tsx` | `startModelPractice` | `startTargetedPractice` 之前 |
| `TargetedConfigPage.tsx` | `startPaperPractice` | `startTargetedPractice` 之前 |
| `TargetedConfigPage.tsx` | `startPaperType` | `paperType.start()` 之前 |
| `TargetedConfigPage.tsx` | `startPaperSection` | `paperSection.start()` 之前 |
| `ErrorPracticePage.tsx` | 开始错题练习的处理函数 | 导航/加载题单之前 |
| `WeakPointGraphPage.tsx` | 开始薄弱点练习的处理函数 | `startTargetedPractice` 之前 |
| `ExamListPage.tsx` | `startExam` | `createExamSession` 之前（时长弹窗确认后） |
| `ExamListPage.tsx` | `startPractice` | `startPaperPractice` 之前 |
| `TrainingHomePage.tsx` | 精选题单打开处理 | `openFeaturedSet` 之前 |
| `FeaturedSetsCard.tsx` | `open` | `openFeaturedSet` 之前（用 `item.subjectId`） |
| `VariationRunPage.tsx` | bootstrapped effect | `void load()` 同侧加 `void ensureJudgeConsent(MATH_SUBJECT_ID);` |
| `RemediationRunPage.tsx` | bootstrapped effect | `void load()` 同侧加 `void ensureJudgeConsent(MATH_SUBJECT_ID);` |

插入代码统一为：

```ts
  await ensureJudgeConsent(subjectId); // 变式/补偿页用 MATH_SUBJECT_ID
```

- [ ] **Step 3: 测试**

```bash
cd apps/web && npm test -- src/pages/student/training/TargetedConfigPage.test.tsx src/pages/student/training/ExamListPage.test.tsx
```

Expected: PASS（mock `getJudgeMode` 返回 `needsConsent:false`，原流程不变）。

- [ ] **Step 4: 提交**

```bash
git add apps/web/src/pages/student/training
git commit -m "feat(web): 各训练入口接入云端判题同意"
```

---

## Task 17: 全量回归与构建

- [ ] **Step 1: 后端全量测试**

```bash
cd apps/server && npm test
```

Expected: 全绿。重点回归：
- `judgeForPractice` 主线内联自评不变；
- 训练/考试新路由与降级；
- `exams.service` 汇总口径。

- [ ] **Step 2: 前端全量测试**

```bash
cd apps/web && npm test
```

Expected: 全绿。重点回归：
- 主线 `CleanupPhase` / `AnswerModal` 内联自评不变；
- 训练结果页自评；
- 考试结果页自评；
- 同意弹窗。

- [ ] **Step 3: 构建**

```bash
cd apps/server && npm run build
cd ../web && npm run build
```

Expected: 均成功（tsc + vite）。若 `npm run build` 报 prompt 模板未拷贝，确认 `scripts/copy-assets.mjs` 已包含 `prompts/`（现状已包含）。

- [ ] **Step 4: 应用迁移 + seed**

```bash
bash tools/judge-mode/setup.sh
```

Expected: 迁移幂等、seed 输出插入/跳过、`services.sh restart` 构建并重启成功。

- [ ] **Step 5: curl 手工验收**

```bash
# 学生登录拿 token 后（替换 $TOKEN）
curl -s "http://localhost:3001/api/training/judge-mode?subjectId=1" -H "Authorization: Bearer $TOKEN"
# 期望：localAvailable 根据 192.168.1.8:12345 实际状态；needsConsent 仅在离线+云端+unasked 时为 true

curl -s -X POST "http://localhost:3001/api/training/judge-consent" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"consent":"denied"}'
# 期望：{"consent":"denied"}
```

- [ ] **Step 6: 提交收尾（仅当本任务有测试/文档微调时）**

按实际改动文件显式 `git add <paths>` 后提交，不要 `git add -A`：

```bash
git add <本任务实际改动的测试/文档路径>
git commit -m "test: 判题模式全量回归"
```

---

## Task 18: 文档与约束同步复核

- [ ] **Step 1: 对照 CLAUDE.md 同步规则复查**

- `docs/API接口与数据流设计文档.md` ↔ `docs/api/openapi.yaml`：端点/字段/错误语义一致；
- `docs/constraints/ai-core.md`：判题分层、`JUDGE_SUBJECTIVE_MODE` 仅主线、语文 fill_blank 先短路；
- `docs/constraints/专项子系统.md`：闸门①/②/③ 新语义；
- `docs/superpowers/specs/2026-12-13-llm-judging-mode-design.md` 的「已确认决策」与实现一致。

- [ ] **Step 2: 最终提交**

```bash
git add docs
git commit -m "docs: 判题模式设计/API/约束同步复核"
```

---

## Self-Review（写计划后已自查）

- **Spec coverage:** 本地探测（Task 2）、模式解析（Task 3）、按学科云端模型（Task 3/9）、一次性同意（Task 1/8/10/16）、会话降级（Task 3/5/6）、作答不阻塞（Task 11）、结果页统一自评（Task 12/13/14）、考试计分不变（Task 7/15）、文档同步（Task 9/18）均有对应任务。
- **Placeholder scan:** 无 TBD/TODO；每条代码步骤给了实际代码；大文件修改给了精确锚点与新增代码。
- **Type consistency:** `JudgeMode`、`JudgeModeStatus`、`cloud_judge_consent`、`needsSelfAssess`、`objectiveCount` 在前后端任务中命名一致。
- **已知实施注意：**
  - `JudgeCoreService` 构造新增可选参数后，`judge-core.service.test.ts` 的 `mkSvc` 必须同步；
  - `ExamsService` 的 `summarize` 调用点有三处，全部要传主观题 id 集合；
  - `PaperPracticeRunPage` 的 `resultAnswers` 是派生对象，自评补丁要落到来源 state；
  - 训练页移除内联自评后，原 `onSelfAssess` 传给 `QuestionRunner` 的代码可保留（defer 下不使用），但结果页必须接同一套 handler；
  - `tools/judge-mode/setup.sh` 在首次执行前需 `chmod +x`。