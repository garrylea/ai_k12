# 结果页解析按需流式生成（本地/云端可选）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 结果页的解析改为点击「查看解析」按需调用模型（本地/云端可选）、SSE 流式展示思考过程与最终解析、可停止，完成后只写最终解析；训练轨不再后台自动生成解析。

**Architecture:** 后端新增 `POST /api/training/questions/:questionId/explanation/stream`（student JWT，SSE）与 `ExplanationStreamService`；`ExplanationCapability` 增加显式模型覆盖（供缓存路径钉死 local）与真流式方法；`ExplanationCacheService` 显式传 `modelKey:'local'`；训练判题/自评不再 `ensureExplanation`；`explanation-wait` 降级纯只读。前端在 `services/api.ts` 加 SSE 消费函数，共享 `AnswerResultList` 增加由 `explanationQuestionIdByN` 门控的按需生成状态机与流式 UI，四个训练/考试结果页传入映射，`CleanupPhase` 不传保持原样。

**Tech Stack:** NestJS、TypeScript、Vitest、SSE（fetch ReadableStream）、React + Zustand、MySQL。

## Global Constraints

- 不用 WebSocket；流式统一 SSE。
- `POST` SSE 端点必须显式 `@HttpCode(200)`，openapi 按 `'200'` 记录。
- `ExplanationCacheService` 的主线后台生成路径**永远显式走本地模型**，不受 `explanation` 路由改动影响。
- 训练判题自动生成解析移除清单：`JudgeCoreService.judgeQuestion` 三处（`:456`、`:468`、`:477`）与 `TrainingService.selfAssess`（`:816`）；`judgeForPractice`/`PracticeService.selfAssess` 不动。
- 所有有参考答案的题显示「查看解析」；仅 `unscored` / `noAnswer` 不显示；`failed`、自判题、答对、答错都显示。`explanationQuestionIdByN` 缺省时恢复旧可见性（仅已有内容才显示按钮）。
- 云端失败文案固定：黑灰色「目前云端模型不可用，请联系运营人员！」。
- 思考链不入库；停止/失败/abort 不写库；只有正常完成且正文非空才写 `questions.explanation`。
- UI 不用 emoji、不新增装饰元素；颜色用现有 CSS token。
- 组件测试文件必须自己 `afterEach(() => cleanup())`；每个行为先写失败测试再实现。
- 任何交付命令保持单一入口；改完同步文档与测试。

---

### Task 1: explanation 路由配置（YAML + 幂等脚本）

**Files:**
- Modify: `apps/server/src/ai-core/model-routes.yaml`
- Create: `apps/server/src/scripts/set-explanation-route.ts`
- Test: `apps/server/src/ai-core/model-routes.explanation.test.ts`

**Interfaces:**
- Produces: `llm_routes.explanation` 6 学科云端配置（math/physics/chemistry: qwen3.8-max/deepseek-flash；chinese/english/politics: deepseek-flash/NULL）

- [ ] **Step 1: 写 YAML 断言测试**

```ts
import { describe, it, expect } from 'vitest';
import { routeConfig } from '../ai-core/config.js';

describe('explanation 路由配置', () => {
  it('云端按学科区分：math/physics/chemistry qwen3.8-max→deepseek-flash；语英道 deepseek-flash 无 fallback', () => {
    const rules = Object.fromEntries((routeConfig.routes.explanation ?? []).map((r) => [r.subject, r]));
    for (const s of ['math', 'physics', 'chemistry']) {
      expect(rules[s]).toMatchObject({ primary: 'qwen3.8-max', fallback: 'deepseek-flash' });
    }
    for (const s of ['chinese', 'english', 'politics']) {
      expect(rules[s].primary).toBe('deepseek-flash');
      expect(rules[s].fallback ?? null).toBeNull();
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/server && npx vitest run src/ai-core/model-routes.explanation.test.ts`
Expected: FAIL（当前是 local/deepseek-flash）

- [ ] **Step 3: 实现**

- `model-routes.yaml` 的 `routes.explanation` 改为：
```yaml
  explanation:
    - subject: math
      primary: qwen3.8-max
      fallback: deepseek-flash
    - subject: chinese
      primary: deepseek-flash
    - subject: english
      primary: deepseek-flash
    - subject: physics
      primary: qwen3.8-max
      fallback: deepseek-flash
    - subject: chemistry
      primary: qwen3.8-max
      fallback: deepseek-flash
    - subject: politics
      primary: deepseek-flash
```
- 新建 `set-explanation-route.ts`，参照 `set-title-route.ts`：读 `routeConfig.routes.explanation`，用 `resolveSeedRoute(rule, enabledModelKeys)`；对每条学科 upsert：
```ts
// 读 llm_models 启用集合 -> enabled
const [existing] = await pool.execute<mysql.RowDataPacket[]>(
  'SELECT id FROM llm_routes WHERE scene = ? AND subject = ?', ['explanation', rule.subject]);
if (existing.length > 0) {
  await pool.execute(
    `UPDATE llm_routes SET primary_model_key=?, fallback_model_key=?, updated_at=CURRENT_TIMESTAMP(3)
     WHERE scene='explanation' AND subject=?`,
    [resolved.primary, resolved.fallback, rule.subject]);
} else {
  await pool.execute(
    'INSERT INTO llm_routes (scene, subject, primary_model_key, fallback_model_key) VALUES (?,?,?,?)',
    ['explanation', rule.subject, resolved.primary, resolved.fallback]);
}
```
脚本对缺失模型发 warning 并按 `resolveSeedRoute` 规则处理，末尾 `console.log('[explanation-route] 完成。重启后端（或后台保存路由）后生效。')`。

- [ ] **Step 4: 运行测试与脚本（幂等两次）**

Run: `cd apps/server && npx vitest run src/ai-core/model-routes.explanation.test.ts && npx tsx src/scripts/set-explanation-route.ts && npx tsx src/scripts/set-explanation-route.ts`
Expected: 测试 PASS；脚本第二次无异常且路由值保持一致。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/ai-core/model-routes.yaml apps/server/src/ai-core/model-routes.explanation.test.ts apps/server/src/scripts/set-explanation-route.ts
git commit -m "feat(routes): explanation 云端路由按学科配置并补幂等更新脚本"
```

---

### Task 2: ExplanationCapability 显式模型覆盖 + 真流式

**Files:**
- Modify: `apps/server/src/ai-core/capabilities/explanation.capability.ts`
- Test: `apps/server/src/ai-core/capabilities/explanation.capability.test.ts`

**Interfaces:**
- Consumes: `ModelClient.streamChat(request: ChatRequest): AsyncIterable<StreamChunk>`、`ModelRouter.route/getModel`、`PromptBuilder.build`
- Produces:
  - `ExplanationCapability.explain(request: ExplanationRequest, opts?: { modelKey?: string }): Promise<ExplanationResponse>`
  - `ExplanationCapability.streamByMode(request: ExplanationRequest, opts: { mode: 'local'|'cloud'; signal?: AbortSignal }): AsyncGenerator<ExplanationStreamDelta>`
  - `type ExplanationStreamDelta = { type:'meta'; mode:'local'|'cloud'; modelKey:string } | { type:'reasoning'; delta:string } | { type:'content'; delta:string } | { type:'finish'; content:string; finishReason?:string }`
  - `class ExplanationStreamError extends Error { code: 'local_unavailable'|'cloud_unavailable'|'generation_interrupted' }`

- [ ] **Step 1: 写失败测试（模型覆盖 + 流式事件/错误码）**

在 `explanation.capability.test.ts` 新增 `describe('ExplanationCapability — 流式与模型覆盖')`：

```ts
import { ExplanationStreamError } from './explanation.capability.js';

function mockStreamClient(handlers: Array<() => AsyncIterable<any>>) {
  let i = 0;
  const seenModels: any[] = [];
  const client = {
    streamChat: (req: any) => {
      seenModels.push(req.model);
      const handler = handlers[Math.min(i++, handlers.length - 1)];
      return handler();
    },
    chat: vi.fn(),
  };
  return { client: client as unknown as ModelClient, seenModels };
}

const baseReq = {
  mode: 'solution' as const, studentId: '', subject: 'math' as const,
  question: { content: '解方程 2x+3=7', answer: 'x=2' },
  wrongAnswer: '', knowledgePoint: { id: '', name: '' },
};

it('显式 modelKey=local 时即使 explanation 路由是云端也用 local', async () => {
  const { client, seenModels } = mockStreamClient([async function* () {
    yield { content: '题解' };
  }]);
  const cap = new ExplanationCapability({ modelClient: client });
  const res = await cap.explain(baseReq, { modelKey: 'local' });
  expect(res.content).toBe('题解');
  expect(seenModels[0].modelKey).toBe('local');
  expect(seenModels[0].provider).toBe('local');
});

it('streamByMode 本地：先发 meta，再 reasoning/content，最后 finish', async () => {
  const { client, seenModels } = mockStreamClient([async function* () {
    yield { reasoningContent: '先移项' };
    yield { content: 'x=2' };
  }]);
  const cap = new ExplanationCapability({ modelClient: client });
  const events = [];
  for await (const ev of cap.streamByMode(baseReq, { mode: 'local' })) events.push(ev);
  expect(events[0]).toEqual({ type: 'meta', mode: 'local', modelKey: 'local' });
  expect(events.some((e) => e.type === 'reasoning' && e.delta === '先移项')).toBe(true);
  expect(events.some((e) => e.type === 'content' && e.delta === 'x=2')).toBe(true);
  expect(events.at(-1)).toEqual({ type: 'finish', content: 'x=2', finishReason: undefined });
  expect(seenModels[0].modelKey).toBe('local');
});

it('streamByMode 云端 math：主失败且未输出时回退 deepseek-flash', async () => {
  const { client, seenModels } = mockStreamClient([
    async function* () { throw new Error('qwen down'); },
    async function* () { yield { content: '备选题解' }; },
  ]);
  const cap = new ExplanationCapability({ modelClient: client });
  const events = [];
  for await (const ev of cap.streamByMode(baseReq, { mode: 'cloud' })) events.push(ev);
  expect(seenModels.map((m) => m.modelKey)).toEqual(['qwen3.8-max', 'deepseek-flash']);
  expect(events.filter((e) => e.type === 'meta').map((e) => e.modelKey)).toEqual(['qwen3.8-max', 'deepseek-flash']);
  expect(events.at(-1)?.type).toBe('finish');
});

it('streamByMode 云端 chinese：主 deepseek-flash 失败无 fallback -> cloud_unavailable', async () => {
  const { client, seenModels } = mockStreamClient([
    async function* () { throw new Error('down'); },
  ]);
  const cap = new ExplanationCapability({ modelClient: client });
  const events = [];
  await expect((async () => {
    for await (const ev of cap.streamByMode({ ...baseReq, subject: 'chinese' }, { mode: 'cloud' })) events.push(ev);
  })()).rejects.toMatchObject({ code: 'cloud_unavailable' });
  expect(seenModels.map((m) => m.modelKey)).toEqual(['deepseek-flash']);
});

it('已输出 reasoning 后失败 -> generation_interrupted，不切模型', async () => {
  const { client, seenModels } = mockStreamClient([async function* () {
    yield { reasoningContent: '想了半步' };
    throw new Error('boom');
  }]);
  const cap = new ExplanationCapability({ modelClient: client });
  await expect((async () => {
    for await (const _ev of cap.streamByMode(baseReq, { mode: 'cloud' })) { /* drain */ }
  })()).rejects.toMatchObject({ code: 'generation_interrupted' });
  expect(seenModels.map((m) => m.modelKey)).toEqual(['qwen3.8-max']);
});

it('本地失败且未输出 -> local_unavailable，不切云端', async () => {
  const { client, seenModels } = mockStreamClient([async function* () { throw new Error('local down'); }]);
  const cap = new ExplanationCapability({ modelClient: client });
  await expect((async () => {
    for await (const _ev of cap.streamByMode(baseReq, { mode: 'local' })) { /* drain */ }
  })()).rejects.toMatchObject({ code: 'local_unavailable' });
  expect(seenModels).toHaveLength(1);
  expect(seenModels[0].modelKey).toBe('local');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/server && npx vitest run src/ai-core/capabilities/explanation.capability.test.ts`
Expected: FAIL（`streamByMode`/`ExplanationStreamError` 不存在、`explain` 不识别 opts）

- [ ] **Step 3: 实现**

`explanation.capability.ts`：
1. 导出 `ExplanationStreamDelta`、`ExplanationStreamError`。
2. 取 router 改为调用时获取（避免构造期 registry 未就绪）：`private getRouter(): ModelRouter { return new ModelRouter(getModelConfigRegistry()); }`
3. 抽出 `private async buildPrompt(request)`（现 `explain` 里的 prompt 构造逻辑保持不变）。
4. `private resolveModelByKey(modelKey, request): RoutedModel`：优先从 `getModelConfigRegistry()?.getSnapshot().models[modelKey]` 取，没有则 `this.getRouter().getModel(modelKey)`；映射为 `{ ...cfg, scene:'explanation', subject: request.subject, modelKey }`；缺失抛 `new Error(\`model ${modelKey} not configured\`)`。
5. `explain(request, opts?)`：`model = opts?.modelKey ? this.resolveModelByKey(opts.modelKey, request) : this.getRouter().route({scene:'explanation', subject: request.subject}).primary`，其余不变。
6. `streamByMode`：

```ts
async *streamByMode(
  request: ExplanationRequest,
  opts: { mode: 'local' | 'cloud'; signal?: AbortSignal },
): AsyncGenerator<ExplanationStreamDelta> {
  const promptResult = await this.buildPrompt(request);
  const router = this.getRouter();
  let candidates: Array<{ model: RoutedModel; mode: 'local' | 'cloud' }>;
  if (opts.mode === 'local') {
    candidates = [{ model: this.resolveModelByKey('local', request), mode: 'local' }];
  } else {
    const route = router.route({ scene: 'explanation', subject: request.subject });
    const list = [route.primary];
    if (route.fallback && route.fallback.modelKey !== route.primary.modelKey) list.push(route.fallback);
    candidates = list.map((m) => ({ model: m, mode: 'cloud' as const }));
  }
  const timeout = timeoutConfig.timeout.explanation ?? timeoutConfig.timeout.default;
  for (let i = 0; i < candidates.length; i++) {
    const { model, mode } = candidates[i];
    let emitted = false;
    try {
      yield { type: 'meta', mode, modelKey: model.modelKey ?? '' };
      const chunks = this.modelClient.streamChat({
        model,
        messages: promptResult.messages,
        timeout,
        signal: opts.signal,
        meta: { studentId: null, capability: 'explanation' },
      });
      let content = '';
      let finishReason: string | undefined;
      for await (const chunk of chunks) {
        if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (chunk.reasoningContent) {
          emitted = true;
          yield { type: 'reasoning', delta: chunk.reasoningContent };
        }
        if (chunk.content) {
          emitted = true;
          content += chunk.content;
          yield { type: 'content', delta: chunk.content };
        }
        if (chunk.finishReason) finishReason = chunk.finishReason;
      }
      yield { type: 'finish', content, finishReason };
      return;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      if (emitted) throw new ExplanationStreamError('generation_interrupted', '生成中断，请重试');
      if (i === candidates.length - 1) {
        throw mode === 'local'
          ? new ExplanationStreamError('local_unavailable', '本地模型不可用')
          : new ExplanationStreamError('cloud_unavailable', '目前云端模型不可用，请联系运营人员！');
      }
    }
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/server && npx vitest run src/ai-core/capabilities/explanation.capability.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/ai-core/capabilities/explanation.capability.ts apps/server/src/ai-core/capabilities/explanation.capability.test.ts
git commit -m "feat(ai-core): ExplanationCapability 支持显式模型覆盖与真流式"
```

---

### Task 3: 缓存路径钉死 local + 移除训练轨自动解析

**Files:**
- Modify: `apps/server/src/modules/practice/explanation-cache.service.ts`
- Modify: `apps/server/src/modules/practice/judge-core.service.ts`
- Modify: `apps/server/src/modules/training/training.service.ts`
- Test: `apps/server/src/modules/practice/explanation-cache.service.test.ts`
- Test: `apps/server/src/modules/practice/judge-core.service.test.ts`
- Test: `apps/server/src/modules/training/training.service.test.ts`

**Interfaces:**
- Consumes: Task 2 `explain(request, { modelKey })`
- Produces: 主线缓存始终以 `{ modelKey: 'local' }` 调 `ExplanationCapability.explain`

- [ ] **Step 1: 更新失败测试**

1. `explanation-cache.service.test.ts` 增加守卫断言：
```ts
it('缓存生成显式传 modelKey=local（不受 explanation 云端路由影响）', async () => {
  deps.explanation.explain.mockResolvedValue({ content: '题解', mode: 'solution' });
  deps.questionsRepo.findById.mockResolvedValue(makeQuestion());
  const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
  svc.ensureExplanation(makeQuestion({ answer: 'B' }));
  await svc.waitExplanation(1, 5000);
  expect(deps.explanation.explain).toHaveBeenCalledWith(expect.anything(), { modelKey: 'local' });
});
```
2. `judge-core.service.test.ts` 中针对 `judgeQuestion` 的错误分支断言改为 `not.toHaveBeenCalled()`（涉及 remediation `:965`、variation `:1033`、choice 错题 `:78` 以及 training 普通错题相关断言）；保留 `judgeForPractice`（practice 路径）的断言不动。
3. `training.service.test.ts` `TrainingService.selfAssess` 的 `incorrect` 用例：断言改为 `expect(deps.explanationCache.ensureExplanation).not.toHaveBeenCalled()` 并改测试名去掉「触发 ensureExplanation」。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/practice/explanation-cache.service.test.ts src/modules/practice/judge-core.service.test.ts src/modules/training/training.service.test.ts`
Expected: FAIL（缓存调用仍只带一个参数；训练判题仍调用 ensureExplanation）

- [ ] **Step 3: 实现**

- `explanation-cache.service.ts` `generate()` 调用：
```ts
const result = await this.explanation.explain({
  mode: 'solution', studentId: '',
  subject: ROUTE_SUBJECTS[subjectCode ?? ''] ?? 'math',
  subjectLabel: SUBJECT_LABELS[subjectCode ?? ''],
  question: { content: q.content, answer: q.answer ?? undefined, options: parseQuestionOptions(q.options), material },
  wrongAnswer: '', knowledgePoint: { id: '', name: '' },
}, { modelKey: 'local' });
```
- `judge-core.service.ts` 删除 `judgeQuestion` 内 `:456`、`:468`、`:477` 三处 `this.explanationCache.ensureExplanation(q);`（可顺手删除仅用于它的注释；保留 `judgeForPractice` 的两处）。
- `training.service.ts` 删除 `selfAssess` 末尾的 `if (input.assessment === 'incorrect') { this.explanationCache.ensureExplanation(q); }`；若 `explanationCache` 在本服务其它地方仍用则保留注入。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/server && npx vitest run src/modules/practice/explanation-cache.service.test.ts src/modules/practice/judge-core.service.test.ts src/modules/training/training.service.test.ts src/modules/practice/practice.service.test.ts`
Expected: PASS（practice.service 的主线 card 用例仍绿）

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/modules/practice/explanation-cache.service.ts apps/server/src/modules/practice/explanation-cache.service.test.ts apps/server/src/modules/practice/judge-core.service.ts apps/server/src/modules/practice/judge-core.service.test.ts apps/server/src/modules/training/training.service.ts apps/server/src/modules/training/training.service.test.ts
git commit -m "refactor(training): 缓存解析钉死本地模型并移除训练轨自动生成"
```

---

### Task 4: ExplanationStreamService + SSE 端点 + explanation-wait 只读化

**Files:**
- Create: `apps/server/src/modules/training/explanation-stream.service.ts`
- Test: `apps/server/src/modules/training/explanation-stream.service.test.ts`
- Modify: `apps/server/src/modules/training/training.controller.ts`
- Modify: `apps/server/src/modules/training/training.module.ts`
- Modify: `apps/server/src/modules/practice/practice.module.ts`（导出 `ExplanationCapability`）
- Modify: `apps/server/src/modules/training/training.service.ts`（`waitForExplanation` 改只读）
- Test: `apps/server/src/modules/training/training.controller.test.ts` / `training.service.test.ts` 补回归

**Interfaces:**
- Consumes: Task 2 `ExplanationCapability.streamByMode`、`ExplanationStreamError`；`QuestionsRepository`、`MaterialDocService`
- Produces: `POST /api/training/questions/:questionId/explanation/stream`（HTTP 200, `data: {"type":"meta"...}\n\n` 格式）、`ExplanationStreamSseEvent`

- [ ] **Step 1: 写服务测试（先红）**

`explanation-stream.service.test.ts` 创建 service deps mock：
```ts
const baseQ = { id: 99, subject_id: 1, type: 'choice', content: '题', answer: 'B', explanation: null, approach: '', options: null, material_text: null, material_url: null };
const capability = {
  streamByMode: vi.fn(),
};
const repo = {
  findById: vi.fn().mockResolvedValue(baseQ),
  findSubjectCode: vi.fn().mockResolvedValue('chinese'),
  updateExplanation: vi.fn().mockResolvedValue(undefined),
};
```
测试点（每个 `it` 一条）：
1. 无参考答案 → `prepare` 抛 400（message「该题暂无参考答案」）。
2. 已有 explanation → `prepare` 返回 `{kind:'done'}`，不调 capability、不占 inFlight/频控。
3. 长答案（`answer='x'.repeat(100)`）→ ~~直接 done~~ **2026-12-21 起仍进入 stream，不直写参考答案**（`prepared.kind==='stream'`）。
4. `prepare` 后同题再次 `prepare` → 409；release 后可以再次 prepare。
5. 同学生先 prepare 一道进入 stream 后，再 prepare 另一题 → 409；release 后可。
6. 同一学生 10 次进入 stream 后第 11 次 → 429；被 409/429 拒绝的请求不占窗口（先 prepare 11 次含 release 再验证计数/超额时间可用 `vi.useFakeTimers()` 推进 10 分钟）。
7. `generate` 事件转发：mock `streamByMode` 产生 meta/reasoning/content/finish → 输出对应 SSE 事件，`done` 含保存后 explanation/approach；`updateExplanation` 被调用且只写最终 content（不含 reasoning）；`finish.content` 为空 → error `generation_interrupted` 不写库。
8. abort：signal aborted / generator throw AbortError → 不写库，`release` 清理 inFlight。
9. 并发写库：`updateExplanation` 前重读 `findById` 返回已有 explanation 时不再覆盖，`done` 返回已有内容。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/server && npx vitest run src/modules/training/explanation-stream.service.test.ts`
Expected: FAIL（服务不存在）

- [ ] **Step 3: 实现服务**

`ExplanationStreamService`（`@Injectable()`，依赖 `QuestionsRepository`、`ExplanationCapability`、`@Optional() MaterialDocService`）：

```ts
export type ExplanationModelMode = 'local' | 'cloud';
export type ExplanationStreamSseEvent =
  | { type: 'meta'; mode: ExplanationModelMode; modelKey: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'content'; delta: string }
  | { type: 'done'; questionId: number; explanation: string; approach: string | null }
  | { type: 'error'; code: 'local_unavailable' | 'cloud_unavailable' | 'generation_interrupted'; message: string };

export type PreparedExplanationStream =
  | { kind: 'done'; payload: { questionId: number; explanation: string; approach: string | null } }
  | { kind: 'stream'; questionId: number; studentId: number; mode: ExplanationModelMode; question: QuestionRow; derivedSubject: string; release: () => void };
```
- 常量：`MAX_ACTIVE_PER_STUDENT = 1`, `RATE_WINDOW_MS = 10 * 60_000`, `MAX_STARTS_PER_WINDOW = 10`, `LONG_ANSWER_MIN_LEN = 100`。
- `prepare({questionId, studentId, mode})` 严格按序：
  1. `findById` 空 → `throw new NotFoundException({ code: 4004, message: '题目不存在' })`；
  2. `!q.answer?.trim()` → `throw new BadRequestException({ code: 1001, message: '该题暂无参考答案' })`；
  3. `q.explanation?.trim()` → `{ kind:'done', payload:{ questionId, explanation:q.explanation.trim(), approach:q.approach?.trim() || null } }`（不登记 inFlight/频控）；
  4. `q.answer.length >= LONG_ANSWER_MIN_LEN` → `await updateExplanation(q.id, q.answer)` → `{ kind:'done', ... }`（不登记）；
  5. 检查 inFlight → `throw new ConflictException({ code: 1001, message: '该题解析正在生成中，请稍后再试' })`；
  6. 检查每学生 active>=1 → `throw new ConflictException({ code: 1001, message: '请先停止当前解析生成' })`；
  7. 清理该生 10 分钟前时间戳；`starts.length >= 10` → `throw new HttpException({ code: 1001, message: '生成过于频繁，请稍后再试' }, 429)`；
  8. 登记 `inFlight.set(questionId, {mode, startedAt: Date.now()})`、`activeByStudent.set(studentId, 1)`、`starts.push(now)`；返回 `{kind:'stream', ..., release}`（release 幂等：删除该题 inFlight、active 归零/删除、保留 starts 窗口）。
- `async *generate(prepared, signal)`：
  - 用 `findSubjectCode`（失败回退 subjectCodeOf(q.subject_id) 或 'math'），`materialDoc?.getText(q.material_url)` + `q.material_text` 拼 `material`，构建 `ExplanationRequest`（`mode:'solution'`, `subject`, `subjectLabel: SUBJECT_LABELS[code]`, `question:{content,answer,options:parseQuestionOptions(q.options),material}`, `wrongAnswer:'',knowledgePoint`）；
  - `for await (const d of capability.streamByMode(req, {mode: prepared.mode, signal}))`：`meta/reasoning/content` 直接转 SSE 事件；`finish`：`const finalText = d.content.trim()`；若空 throw `ExplanationStreamError('generation_interrupted','生成结果为空，请重试')`；若 signal aborted 不写；重读 `findById`：若已有 explanation 则 `done` 返回已有；否则 `await updateExplanation(id, finalText)` 并 `done`；
  - catch `ExplanationStreamError` 原样抛；其他非 abort 异常包成 `generation_interrupted`；abort 原样抛（controller 不写 error）。
- Controller `@Post('questions/:questionId/explanation/stream') @HttpCode(200)`：校验 `mode` 仅 `local|cloud`；`prepared = await service.prepare(...)`；设置 SSE headers (`Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`) + `flushHeaders`；`done` 时写 `data: {"type":"done",...}\n\n` 后 end；stream 时建 AbortController，`res.on('close', ...abort)`，循环写 `data: ${JSON.stringify(ev)}\n\n`；catch 非 abort 写 `error` 事件（`ExplanationStreamError` 用其 code/message，其它用 `generation_interrupted` + `解析生成失败，请重试`）；finally release + end。
- Module：`PracticeModule.exports` 加 `ExplanationCapability`；`TrainingModule.providers` 加 `ExplanationStreamService`（已 import PracticeModule 和 MaterialDocService 导出）。
- `TrainingService.waitForExplanation` 改为只读：
```ts
async waitForExplanation(questionId: number): Promise<{ explanation: string | null }> {
  const q = await this.questionsRepo.findById(questionId);
  return { explanation: q?.explanation?.trim() || null };
}
```
（不调 `explanationCache.waitExplanation`、不写 `admin_notifications`；controller 注释同步。）

- [ ] **Step 4: 补 controller/service 回归并运行**

在 `training.service.test.ts` 的 `TrainingService.waitForExplanation` 用例改为：DB 有返回、无返回 null、不调用 `explanationCache.waitExplanation`、不调用 `notificationsRepo.create`。controller 测试至少验证 `@HttpCode(200)`/SSE 响应头与 `mode` 非法 400。
Run: `cd apps/server && npx vitest run src/modules/training/explanation-stream.service.test.ts src/modules/training/training.service.test.ts src/modules/training/training.controller.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/modules/training/explanation-stream.service.ts apps/server/src/modules/training/explanation-stream.service.test.ts apps/server/src/modules/training/training.controller.ts apps/server/src/modules/training/training.controller.test.ts apps/server/src/modules/training/training.service.ts apps/server/src/modules/training/training.service.test.ts apps/server/src/modules/training/training.module.ts apps/server/src/modules/practice/practice.module.ts
git commit -m "feat(training): 新增解析流式端点与并发频控，explanation-wait 改只读"
```

---

### Task 5: 前端 API 流式封装 + 删除死代码

**Files:**
- Modify: `apps/web/src/services/api.ts`
- Create: `apps/web/src/services/api.explanation-stream.test.ts`（或复用现有 api 测试文件）

**Interfaces:**
- Consumes: Task 4 SSE endpoint (`data: {"type":...}`)
- Produces:
  - `export type ExplanationModelMode = 'local' | 'cloud'`
  - `export type ExplanationStreamEvent = {type:'meta';mode:ExplanationModelMode;modelKey:string} | {type:'reasoning';delta:string} | {type:'content';delta:string} | {type:'done';questionId:number;explanation:string;approach:string|null} | {type:'error';code:'local_unavailable'|'cloud_unavailable'|'generation_interrupted';message:string}`
  - `export async function* streamTrainingExplanation(questionId: number, mode: ExplanationModelMode, signal?: AbortSignal): AsyncIterable<ExplanationStreamEvent>`

- [ ] **Step 1: 写失败测试**

用 mock `global.fetch` 返回 `ReadableStream` 分片 `data: {"type":"meta",...}\n\n`、`data: {"type":"content","delta":"解"}\n\n`、`data: {"type":"done",...}\n\n`，断言 generator 依次产出事件；再 mock `fetch` 返回 409 JSON `{message:'该题解析正在生成中，请稍后再试'}`，断言抛出的 Error 含该 message 且带 `status=409`；断言 `signal` 被传入 fetch init。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/services/api.explanation-stream.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

在 `api.ts` 仿 `streamTutorEvents` 增加类型与函数：

```ts
export type ExplanationModelMode = 'local' | 'cloud';
export type ExplanationStreamEvent =
  | { type: 'meta'; mode: ExplanationModelMode; modelKey: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'content'; delta: string }
  | { type: 'done'; questionId: number; explanation: string; approach: string | null }
  | { type: 'error'; code: 'local_unavailable' | 'cloud_unavailable' | 'generation_interrupted'; message: string };

export async function* streamTrainingExplanation(
  questionId: number, mode: ExplanationModelMode, signal?: AbortSignal,
): AsyncIterable<ExplanationStreamEvent> {
  const token = getAuthToken() ?? '';
  const res = await fetch(`${API_BASE}/training/questions/${questionId}/explanation/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ mode }),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw Object.assign(new Error(body?.message ?? '解析生成失败，请重试'), { status: res.status });
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith('data: ')) continue;
      try { yield JSON.parse(line.slice(6)) as ExplanationStreamEvent; } catch { /* skip malformed */ }
    }
  }
  buffer += decoder.decode();
  const tail = buffer.trim();
  if (tail.startsWith('data: ')) {
    try { yield JSON.parse(tail.slice(6)) as ExplanationStreamEvent; } catch { /* skip */ }
  }
}
```
删除 `waitTrainingExplanation`（`api.ts` 无任何调用方，并删对应 import/测试引用搜索确认）。

- [ ] **Step 4: 运行测试确认通过并向 grep 确认无 `waitTrainingExplanation`**

Run: `cd apps/web && npx vitest run src/services/api.explanation-stream.test.ts && grep -rn "waitTrainingExplanation" src || true`
Expected: PASS、grep 无输出

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/services/api.ts apps/web/src/services/api.explanation-stream.test.ts
git commit -m "feat(web): 新增解析流式消费函数并删除失效的 explanation-wait 封装"
```

---

### Task 6: AnswerResultList 按需生成状态机与 UI

**Files:**
- Modify: `apps/web/src/components/business/AnswerResultList.tsx`
- Test: `apps/web/src/components/business/AnswerResultList.test.tsx`

**Interfaces:**
- Consumes: Task 5 `streamTrainingExplanation`、`ExplanationModelMode`、`ExplanationStreamEvent`
- Produces: 新 prop `explanationQuestionIdByN?: Record<string, number>`（`q.n → questionId`）；未传时行为与现在完全一致（旧可见性 + 不发请求）

- [ ] **Step 1: 写失败测试（组件渲染测试）**

在 `AnswerResultList.test.tsx` 补用例（`afterEach(() => cleanup())` 已有）：
1. **可见性**：传 `explanationQuestionIdByN={{'1':101}}`。
   - `failed:true` 无内容 → 有「查看解析」按钮；
   - `method:'self_assess'` 无内容 → 有「查看解析」；
   - 客观题答对无内容 → 有「查看解析」；
   - `unscored:true` / `method:'unanswered'` → 无按钮；
   - 不传 prop 且无内容 → 无按钮。
2. **已有内容展开**：无 prop 但 `initialExplanations={{'1':'已有'}}` 仍有「查看解析」并展开；传 prop 也一样。
3. **只有思路**：`initialApproaches={{'1':'思路'}}` 无 explanation、传 prop → 点击展开后有「生成详解」，点击出现「本地模型」「云端模型」。
4. **选模型/流式**：mock `streamTrainingExplanation` 异步产出 `meta` → `reasoning(先移项)` → `content(x=2)` → `done`；点击「查看解析」→「本地模型」后显示思考过程与最终解析；完成后再次展开直接显示解析（展开区有 `x=2`）。
5. **停止**：mock stream 在 content 后挂起；点击「停止」后 AbortSignal.aborted 为 true，界面出现「已停止，未保存」与「重新生成」；不出现 done 内容。
6. **本地不可用**：mock stream 首事件 `{type:'error', code:'local_unavailable', message:'本地模型不可用'}` → 出现「本地模型不可用，是否使用云端模型？」；点「使用云端模型」再次调用 mock 时 mode='cloud'。
7. **云端失败**：mock stream 产出 `{type:'error', code:'cloud_unavailable', message:'目前云端模型不可用，请联系运营人员！'}` → 页面出现该文案。
8. **离开页面 abort**：流进行中 `unmount()` → signal.aborted 为 true。
9. **空思考容忍**：仅 content 无 reasoning → 不渲染思考区标题/空白块，正文正常。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/components/business/AnswerResultList.test.tsx`
Expected: FAIL（无 prop、无生成 UI）

- [ ] **Step 3: 实现组件**

在 `AnswerResultList`：
- Props 加 `explanationQuestionIdByN?: Record<string, number>`；`const onDemandEnabled = explanationQuestionIdByN != null;`
- 新状态：
```ts
type ExplanationGenState =
  | { phase: 'idle' }
  | { phase: 'choose' }
  | { phase: 'streaming'; mode: ExplanationModelMode; reasoning: string; content: string }
  | { phase: 'stopped'; mode: ExplanationModelMode; reasoning: string; content: string }
  | { phase: 'confirm_cloud'; message: string }
  | { phase: 'error'; code?: string; message: string; reasoning: string; content: string };
const [genByN, setGenByN] = useState<Record<string, ExplanationGenState>>({});
const abortByNRef = useRef<Record<string, AbortController>>({});
useEffect(() => () => {
  for (const ctrl of Object.values(abortByNRef.current)) ctrl.abort();
}, []);
```
- `startGeneration(qKey: string, questionId: number, mode: ExplanationModelMode)`：
  - 先 abort 同题已有流；`const ctrl = new AbortController(); abortByNRef.current[qKey] = ctrl;`
  - `let reasoning=''; let content='';` set streaming；
  - `try { for await (const ev of streamTrainingExplanation(questionId, mode, ctrl.signal)) { switch ev.type ... } }`
    - reasoning: `reasoning += ev.delta; setGen streaming({mode, reasoning, content})`
    - content: `content += ev.delta; setGen streaming(...)`
    - done: `setExplanations(prev=>({...prev,[qKey]: ev.explanation})); if(ev.approach) setApproaches(prev=>({...prev,[qKey]: ev.approach})); setExpandedN(qKey); setGenByN(prev=>{const n={...prev}; delete n[qKey]; return n;});`
    - error:
      - code==='local_unavailable' && !reasoning && !content → set `confirm_cloud`;
      - else set `error` state with message/code/reasoning/content;
  - catch err:
    - if ctrl.signal.aborted → set `stopped` with local vars；
    - else if 之前没收到任何 delta 且 mode==='local'? HTTP error local? 不猜；按 error message 显示 `error` state（本地不可用只由 SSE code 判定）；
  - finally: if abortByNRef.current[qKey] === ctrl delete.
- 停止按钮：`abortByNRef.current[qKey]?.abort()`
- 可见性计算：

```ts
const gen = genByN[q.n] ?? { phase: 'idle' };
const questionId = explanationQuestionIdByN?.[q.n] ?? null;
const canGenerate = onDemandEnabled && questionId != null && !unscored && !noAnswer;
// 旧页面（未传 prop）保持原口径
const showExistingButton = onDemandEnabled
  ? hasSolutionContent
  : (!failed && hasSolutionContent && (subjective || objectiveWrong));
const showGenerateEntry = canGenerate && !hasSolutionContent;
const showGenButton = showExistingButton || showGenerateEntry;
```
按钮文案：有内容且展开 → 收起解析；有内容未展开 → 查看解析；无内容 → 查看解析（点击 `setGenByN({...choose})`）。无内容时再次点击可关闭 choose。
- **展开条件同步适配新可见性**：现有实现 `expanded && !failed && hasSolutionContent && (subjective || !correct)` 对 `onDemandEnabled` 页面改为 `expanded && hasSolutionContent`（不再排除 `failed` 与答对题）；未传 prop 的旧页面保持原条件不变。展开区仍按「思路 → 解析」渲染。
只有思路且 !explanation 且 onDemandEnabled && canGenerate：在展开的解析面板内渲染「生成详解」按钮（点击进入 choose）。
- 生成区（放在内容区、解析面板附近；有 `gen.phase !== 'idle'` 时渲染）：
  - choose：两按钮「本地模型」「云端模型」，点击调用 `startGeneration(q.n, questionId!, mode)`。
  - streaming：若 `reasoning` 非空渲染 `<div>` 思考过程（标题「思考过程（实时）」，`whitespace-pre-wrap`/Markdown 可简化为 pre-wrap），正文用 `ReactMarkdown`（`preprocessMarkdown(gen.content)`）；底部按钮「停止」。
  - stopped：展示已保留 reasoning/content（同样渲染）、文案「已停止，未保存」、按钮「重新生成」（→ choose）。
  - confirm_cloud：文案「本地模型不可用，是否使用云端模型？」按钮「使用云端模型」（`startGeneration(..., 'cloud')`）「取消」（→ choose）。
  - error：文案用 `text-[var(--text-secondary)]` 渲染 `gen.message`（cloud_unavailable 即指定黑灰文案）；保留已显示 partial（如有）；按钮「重试」（→ choose）；对于 code='cloud_unavailable' 不自动重试。
- 确保 `explanations`/`approaches` 仍由 `initialExplanations`/`initialApproaches` 合并；现有展开渲染逻辑保留。
- 不新增 emoji；按钮样式沿用现有圆角/边框 token。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/components/business/AnswerResultList.test.tsx`
Expected: PASS（含原有 27 条）

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/business/AnswerResultList.tsx apps/web/src/components/business/AnswerResultList.test.tsx
git commit -m "feat(web): 结果页解析支持按需选择模型流式生成与停止"
```

---

### Task 7: 四个结果页接入 + CleanupPhase 保持原样

**Files:**
- Modify: `apps/web/src/pages/student/training/TargetedRunPage.tsx`
- Modify: `apps/web/src/pages/student/training/ErrorPracticeRunPage.tsx`
- Modify: `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx`
- Modify: `apps/web/src/pages/student/training/ExamResultPage.tsx`
- Test: 对应四个 `*.test.tsx` + `CleanupPhase.test.tsx`

**Interfaces:**
- Consumes: Task 6 `explanationQuestionIdByN?: Record<string, number>`
- Produces: 四个页面的結果 `AnswerResultList` 传 `explanationQuestionIdByN`

- [ ] **Step 1: 写失败测试**

- `TargetedRunPage.test.tsx`：结果页（含分组）渲染时 `AnswerResultList` 收到正确 `explanationQuestionIdByN`（用 mock AnswerResultList 捕获 props 或点击无内容题的「查看解析」看到「本地模型」）。若现有测试 mock 组件，改成断言传入 map 等于 `{'<questionId>': questionId, ...}`。
- `ErrorPracticeRunPage.test.tsx`：断言 map 的 key 为 `String(errorBookId)`、值为 `questionId`。
- `PaperPracticeRunPage.test.tsx`：断言 map key 为 `String(questionId)`、值为 questionId，且分组结果页与整单结果页都传。
- `ExamResultPage.test.tsx`：断言 map key 为 `paperQuestionKey(questionNo, subNo)`、值为 `it.questionId`（可为 null 时跳过）。
- `CleanupPhase.test.tsx`：断言传给 `AnswerResultList` 的 `explanationQuestionIdByN` 为 `undefined`；无内容题不出现「查看解析」按钮。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/TargetedRunPage.test.tsx src/pages/student/training/ErrorPracticeRunPage.test.tsx src/pages/student/training/PaperPracticeRunPage.test.tsx src/pages/student/training/ExamResultPage.test.tsx src/components/business/CleanupPhase.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现**

- `TargetedRunPage`：`const explanationQuestionIdByN = useMemo(() => Object.fromEntries((entries ?? []).map((e) => [String(e.questionId), e.questionId])), [entries]);`，传给两处 `<AnswerResultList ... explanationQuestionIdByN={explanationQuestionIdByN} />`。
- `ErrorPracticeRunPage`：`useMemo` 从 `entries` 构建 `Record<string, number>`：`Object.fromEntries(entries.filter(e=>e.questionId!=null).map(e=>[String(e.errorBookId), e.questionId as number]))`，传给结果页 `AnswerResultList`。
- `PaperPracticeRunPage`：题单 `q.n` 本身是 `String(questionId)`：从 session questions 构建 `Object.fromEntries((session?.questions ?? []).map(q=>[String(q.questionId), q.questionId]))`，传给两处结果页。
- `ExamResultPage`：现有 `questionIdByN` 是 `Map<string, number | null>`；改为/另建 `Record<string, number>` 跳过 null：`Object.fromEntries([...questionIdByN].filter(([,v]): v is number => typeof v === 'number').map(([k,v])=>[k,v]))`，传给 `AnswerResultList`。同时保留原 map 给自评用。
- `CleanupPhase`：不传 `explanationQuestionIdByN`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/TargetedRunPage.test.tsx src/pages/student/training/ErrorPracticeRunPage.test.tsx src/pages/student/training/PaperPracticeRunPage.test.tsx src/pages/student/training/ExamResultPage.test.tsx src/components/business/CleanupPhase.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/pages/student/training/TargetedRunPage.tsx apps/web/src/pages/student/training/TargetedRunPage.test.tsx apps/web/src/pages/student/training/ErrorPracticeRunPage.tsx apps/web/src/pages/student/training/ErrorPracticeRunPage.test.tsx apps/web/src/pages/student/training/PaperPracticeRunPage.tsx apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx apps/web/src/pages/student/training/ExamResultPage.tsx apps/web/src/pages/student/training/ExamResultPage.test.tsx apps/web/src/components/business/CleanupPhase.test.tsx
git commit -m "feat(web): 训练与考试结果页接入按需解析映射"
```

---

### Task 8: 文档同步 + 全量验证

**Files:**
- Modify: `docs/UX-UI设计文档.md` §5.14
- Modify: `docs/API接口与数据流设计文档.md`（端点表/§5 数据流/v4.55 变更日志）
- Modify: `docs/api/openapi.yaml`
- Modify: `docs/constraints/ai-core.md`（旧三学科描述修正、缓存钉 local、解析端点）
- Modify: `docs/constraints/专项子系统.md`
- Modify: `docs/ai-core-changelog.md`

**Interfaces:** 无新代码接口

- [ ] **Step 1: 文档更新**

- UX §5.14：查看解析可见范围、只有思路有「生成详解」、本地/云端两选项、流式思考+解析+停止、停止不保存、云端失败黑灰文案、模型不可用提示、无「解析生成中…」。
- API 文档：新增 `POST /api/training/questions/{questionId}/explanation/stream`（`'200'`、SSE 事件/错误码/409/429/长答案短路/免费路径优先）；`GET /api/training/questions/explanations` 说明保留只读预取；`GET .../explanation-wait` 改为纯只读废弃；`llm_routes.explanation` 云端按学科表；v4.55 变更日志；`openapi.yaml` 同步 path/schema 与说明。
- constraints/ai-core.md：修正「`llm_routes` 只有 math/chinese/english 三行」（六学科各自成档）；补「`ExplanationCacheService` 显式 `modelKey:'local'`，不受 `explanation` 云端路由影响；训练轨不再自动生成解析；新流式端点免费路径优先与并发频控」。
- 专项子系统.md：结果页解析按需流式口径。
- changelog 顶部记录本次实现与验证结果。

- [ ] **Step 2: 全量验证**

Run:
```bash
cd apps/server && npm test && npm run build
cd ../web && npm test && npm run build
```
Expected: 全部测试与构建通过；若 `Explanations` 测试因文案/可见性变更失败，按本计划口径修正测试而非改设计。

- [ ] **Step 3: Commit**

```bash
git add docs apps/server/src apps/web/src
git commit -m "docs: 同步结果页按需流式解析设计与接口文档"
```
