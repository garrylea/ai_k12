# 试卷题号专项练习开放到其它学科 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让语文 / 英语 / 物理 / 化学 / 道德与法治也能按「年级 + 学期 + 卷面题号」抽同类题练习，复用数学现有的面板、抽题三池、判题 / 积分 / 错题本 / 练习记录链路。

**Architecture:** 后端删除两道「仅数学」硬校验，其余 SQL 与业务逻辑本来就按 `subjectId` 参数化；前端把专项模式 Chip 从 `subjectId === 1` 改成学科配置里的 `targetedModes` 能力位。不新增表、列、端点、迁移或组件。

**Tech Stack:** NestJS + MySQL（`apps/server`，vitest）；React + Vite + TS（`apps/web`，vitest + Testing Library）。

**设计真源：** `docs/superpowers/specs/2026-11-28-paper-position-all-subjects-design.md`

## Global Constraints

- 开放学科：`subjectId` 1（数学）/ 2（语文）/ 3（英语）/ 4（物理）/ 5（化学）/ 9（道法）。生物 6 / 历史 7 / 地理 8 不在训练轨，不开入口。
- 「中考模型」仍只属于数学；其它学科只显示「知识点 / 试卷题号」两个 Chip。
- 各科共用同一份 `PaperPositionPanel` 与 `TargetedConfigPage` 的 paper 状态机，**禁止复制第二份**。
- 不新增表 / 列 / 端点 / 迁移；不改抽题三池顺序、判题口径、积分规则、错题本、练习记录结构。
- 入口总是显示；无卷 / 无可用档位走现有空态，不新增查询也不隐藏入口。
- UI 不用 emoji；颜色只用 `style.md` 的 token（本计划不新增任何颜色）。
- 不修改本机数据库数据；测试全部用 mock，不连真库。

---

## 文件结构

| 文件 | 动作 | 职责 |
|---|---|---|
| `apps/server/src/modules/training/training.controller.ts` | 修改 | 去掉 paper 模式的数学校验；档位错误文案通用化 |
| `apps/server/src/modules/training/training.service.ts` | 修改 | `resolvePaperOption` 去掉数学校验 |
| `apps/server/src/modules/training/training.controller.test.ts` | 修改 | 断言非数学 paper 请求可通过 |
| `apps/server/src/modules/training/training.service.test.ts` | 修改 | 断言非数学不再 400；新增语文 paper 会话测试 |
| `apps/web/src/subjectConfig.ts` | 修改 | 新增 `TargetedMode` 类型与 `targetedModes` 能力位 |
| `apps/web/src/pages/student/training/TargetedConfigPage.tsx` | 修改 | Chip 组由能力位驱动 |
| `apps/web/src/pages/student/training/TargetedConfigPage.test.tsx` | 修改 | 非数学入口可见 + 语文按题号开练 |
| `docs/API接口与数据流设计文档.md` | 修改 | 端点说明去数学化、抽题顺序纠偏 |
| `docs/api/openapi.yaml` | 修改 | `subjectId` 枚举与描述同步 |
| `tools/db/schema.sql` | 修改 | `ref_type` 注释补 `paper_position`（无 DDL） |

---

### Task 1: 后端放开试卷题号的学科限制

**Files:**
- Modify: `apps/server/src/modules/training/training.controller.test.ts:89-137`
- Modify: `apps/server/src/modules/training/training.service.test.ts:605-611`、`:768-800` 之后新增用例
- Modify: `apps/server/src/modules/training/training.controller.ts:195-303`
- Modify: `apps/server/src/modules/training/training.service.ts:870-930`

**Interfaces:**
- Consumes: 现有 `TrainingController.startTargetedPractice(dto, user)`、`TrainingService.listPaperPositions(studentId, subjectId, grade?, semester?)`、`TrainingService.startTargetedPractice(input)`；签名不变。
- Produces: 两个方法对任意 `subjectId` 都可调用；无卷时 `listPaperPositions` 返回 `{options: [], grade: null, semester: null, typicalQuestionCount: null, positions: []}`。会话仍写 `task_code = targetedTaskCode(subjectId)`、`ref_type='paper_position'`、`ref_id=题号`。

- [ ] **Step 1: 改控制器测试——非数学 paper 请求改为「应通过」**

打开 `apps/server/src/modules/training/training.controller.test.ts`，把 `describe('TrainingController.startTargetedPractice — 试卷题号校验')` 里的 `makeController` 改为同时返回 `pointRulesService`：

```ts
  function makeController(allowed = ['1', '2', '3', '5', '10']) {
    const service = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }) };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue(allowed) };
    return {
      controller: new TrainingController(service as never, {} as never, {} as never, pointRulesService as never),
      service,
      pointRulesService,
    };
  }
```

把原来的 `it('缺 grade/semester 400；type 非 null 400；非数学 400', ...)` 改名为 `it('缺 grade/semester 400；type 非 null 400；semester 非法 400', ...)`，并**删除**其中这段：

```ts
    await expect(controller.startTargetedPractice({
      subjectId: 4, grade: '初三', semester: 'first', paperQuestionNo: 24, type: null, count: 2,
    }, USER)).rejects.toThrow('试卷题号仅支持数学');
```

在该 `it` 之后新增：

```ts
  it('非数学试卷题号不再 400：按该学科任务码校验档位并透传 paperPosition', async () => {
    const { controller, service, pointRulesService } = makeController();
    await controller.startTargetedPractice({
      subjectId: 4, grade: '初三', semester: 'first', paperQuestionNo: 24, type: null, count: 2,
    }, USER);
    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'physics_targeted');
    expect(service.startTargetedPractice).toHaveBeenCalledWith(expect.objectContaining({
      subjectId: 4,
      paperPosition: { grade: '初三', semester: 'first', questionNo: 24 },
      type: null,
      count: 2,
    }));
  });
```

- [ ] **Step 2: 改服务层测试——非数学不再抛错，并新增语文按题号开练**

打开 `apps/server/src/modules/training/training.service.test.ts`，把 `describe('TrainingService.listPaperPositions')` 里的「非数学 400」用例替换为：

```ts
  it('非数学不再 400：无卷时返回空选项', async () => {
    const deps = mk({ questionsRepo: { listPaperPositionOptions: vi.fn().mockResolvedValue([]) } as never });
    const r = await mkSvc(deps).listPaperPositions(7, 2);
    expect(r).toEqual({
      options: [], grade: null, semester: null, typicalQuestionCount: null, positions: [],
    });
  });

  it('语文有卷时正常返回选项与题号清单', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', question_count: 28, papers: 33 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([
          { question_no: 12, total: 18, wrong_count: 2, untried_count: 16 },
        ]),
      } as never,
    });
    const r = await mkSvc(deps).listPaperPositions(7, 2, '初三', 'first');
    expect(r.options).toEqual([
      { grade: '初三', semester: 'first', paperCount: 33, typicalQuestionCount: 28 },
    ]);
    expect(r.positions[11]).toEqual({ questionNo: 12, total: 18, wrongCount: 2, untriedCount: 16 });
  });
```

在 `describe('TrainingService.startTargetedPractice')` 中、数学 paper 用例之后新增：

```ts
  it('语文 paper 模式：会话 task_code=cn_targeted、ref_type=paper_position', async () => {
    const deps = mk({
      questionsRepo: {
        listPaperPositionOptions: vi.fn().mockResolvedValue([
          { grade: '初三', semester: 'first', question_count: 28, papers: 33 },
        ]),
        countPaperPositionQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionUntriedQuestions: vi.fn().mockResolvedValue([
          { ...questionRow, id: 501, subject_id: 2, question_no: 12 },
        ]),
        findPaperPositionWrongQuestions: vi.fn().mockResolvedValue([]),
        findPaperPositionAnsweredQuestions: vi.fn().mockResolvedValue([]),
      } as never,
    });
    const r = await mkSvc(deps).startTargetedPractice({
      studentId: 7, subjectId: 2,
      paperPosition: { grade: '初三', semester: 'first', questionNo: 12 },
      type: null, count: 1,
    });
    expect(r.questions.map((q) => q.questionId)).toEqual([501]);
    expect(deps.trainingSessionsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      student_id: 7, subject_id: 2, task_code: 'cn_targeted',
      tier_key: '1', ref_type: 'paper_position', ref_id: 12,
    }));
  });
```

- [ ] **Step 3: 跑测试确认按预期失败**

Run:

```bash
cd apps/server && npx vitest run src/modules/training/training.controller.test.ts src/modules/training/training.service.test.ts
```

Expected: 至少 2 个新增/修改用例 FAIL ——控制器仍抛「试卷题号仅支持数学」、服务层仍抛同一错误。

- [ ] **Step 4: 实现控制器改动**

`apps/server/src/modules/training/training.controller.ts`：

1. 删除 `startTargetedPractice` 里纸面模式内的这两行：

```ts
      if (dto.subjectId !== SUBJECT_MATH) {
        throw new BadRequestException('试卷题号仅支持数学');
      }
```

2. 把档位未开文案 `家长未开启数学专项档位` 改为 `家长未开启本学科专项档位`。

3. 更新方法上的 JSDoc（第 205-206 行附近），把

```ts
   *  **试卷题号（2026-11-18）**：`{grade, semester, paperQuestionNo}` 与 kpId / 模型三选一。
   *  只支持数学、不筛题型；服务层信任控制器已校验，因此互斥与非数学判断必须留在这里。 */
```

改为：

```ts
   *  **试卷题号（2026-11-18，2026-11-28 开放其它学科）**：`{grade, semester, paperQuestionNo}`
   *  与 kpId / 模型三选一。支持学科 1/2/3/4/5/9、不筛题型；无卷由数据层返回空，
   *  服务层信任控制器已校验，因此互斥与参数完整性判断必须留在这里。 */
```

- [ ] **Step 5: 实现服务层改动**

`apps/server/src/modules/training/training.service.ts` 的 `resolvePaperOption` 中删除：

```ts
    if (subjectId !== SUBJECT_MATH) {
      throw new BadRequestException('试卷题号仅支持数学');
    }
```

其余逻辑（grade/semester 配对、semester 枚举、选项聚合、众数、组合不存在 400）保持不变。

- [ ] **Step 6: 跑测试确认通过**

Run:

```bash
cd apps/server && npx vitest run src/modules/training/training.controller.test.ts src/modules/training/training.service.test.ts
```

Expected: PASS。特别确认「模型专项仅支持数学」仍保留（`training.service.test.ts:1024` 的用例应继续通过）。

- [ ] **Step 7: 提交**

```bash
git add apps/server/src/modules/training/training.controller.ts \
        apps/server/src/modules/training/training.service.ts \
        apps/server/src/modules/training/training.controller.test.ts \
        apps/server/src/modules/training/training.service.test.ts
git commit -m "feat(training): 试卷题号开放到语文/英语/物理/化学/道法"
```

---

### Task 2: 前端模式 Chip 改为学科能力位驱动

**Files:**
- Modify: `apps/web/src/subjectConfig.ts:40-147`
- Modify: `apps/web/src/pages/student/training/TargetedConfigPage.tsx:21-28`、`:137-138`、`:525-532`
- Modify: `apps/web/src/pages/student/training/TargetedConfigPage.test.tsx:705-710`

**Interfaces:**
- Consumes: `getTrainingSubject(subjectId)?.targetedModes`；现有 `KpChip`、`selectMode(next)`、paper 状态机。
- Produces: `export type TargetedMode = 'kp' | 'model' | 'paper'`；`TrainingSubjectConfig.targetedModes?: readonly TargetedMode[]`。数学 `['kp','model','paper']`，其余五科 `['kp','paper']`。

- [ ] **Step 1: 改前端测试为「非数学也显示试卷题号，但不显示中考模型」**

打开 `apps/web/src/pages/student/training/TargetedConfigPage.test.tsx`，把：

```ts
  it('非数学不显示试卷题号入口', async () => {
    getKpsMock.mockResolvedValue(KPS);
    getRulesMock.mockResolvedValue(rulesOf(MATH_TIERS));
    await renderPage('/?subjectId=2');
    expect(screen.queryByRole('button', { name: '试卷题号' })).toBeNull();
  });
```

替换为：

```ts
  it('非数学显示知识点/试卷题号，不显示中考模型', async () => {
    getKpsMock.mockResolvedValue(KPS);
    getRulesMock.mockResolvedValue(rulesOf(MATH_TIERS));
    await renderPage('/?subjectId=2');
    expect(screen.getByRole('button', { name: '知识点' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '试卷题号' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '中考模型' })).toBeNull();
  });

  it('语文按试卷题号开练：请求与载荷都带 subjectId=2', async () => {
    getKpsMock.mockResolvedValue(KPS);
    getRulesMock.mockResolvedValue({
      tasks: [{
        taskCode: 'cn_targeted',
        taskName: '语文专项',
        tiers: [tier({ tierKey: '1', tierLabel: '1 题', points: 2 })],
      }],
    });
    const OPTIONS = [
      { grade: '初三', semester: 'first' as const, paperCount: 33, typicalQuestionCount: 28 },
    ];
    getPaperPositionsMock.mockImplementation(async (_s, grade) => grade
      ? {
          options: OPTIONS, grade: '初三', semester: 'first', typicalQuestionCount: 28,
          positions: [{ questionNo: 12, total: 1, wrongCount: 0, untriedCount: 1 }],
        }
      : {
          options: OPTIONS, grade: null, semester: null, typicalQuestionCount: null, positions: [],
        });

    await renderPage('/?subjectId=2');
    fireEvent.click(screen.getByRole('button', { name: '试卷题号' }));
    await waitFor(() => expect(getPaperPositionsMock).toHaveBeenCalledWith(2, '初三', 'first'));

    fireEvent.click(await screen.findByRole('button', { name: '第12题，可练1题' }));
    fireEvent.click(await screen.findByRole('button', { name: /^1 题/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '开始练习' }));
    });

    expect(startMock).toHaveBeenCalledWith({
      subjectId: 2,
      grade: '初三',
      semester: 'first',
      paperQuestionNo: 12,
      type: null,
      count: 1,
    });
  });
```

- [ ] **Step 2: 跑测试确认失败**

Run:

```bash
cd apps/web && npx vitest run src/pages/student/training/TargetedConfigPage.test.tsx
```

Expected: 新增的两个用例 FAIL —— `subjectId=2` 看不到「试卷题号」按钮。

- [ ] **Step 3: 在学科配置里加能力位**

`apps/web/src/subjectConfig.ts`：

1. 在文件顶部常量之后新增类型：

```ts
/** 专项配置页的选题方式；数组顺序 = Chip 显示顺序，首个为默认。 */
export type TargetedMode = 'kp' | 'model' | 'paper';
```

2. 在 `TrainingSubjectConfig` 接口里、`targetedTaskCode` 之后新增：

```ts
  /** 专项配置页可选的选题方式；缺省按 ['kp'] 处理。 */
  targetedModes?: readonly TargetedMode[];
```

3. 给每个学科对象补字段（数学保留三项，其余五科二项）：

```ts
// 数学
    typeOptions: MATH_TYPE_OPTIONS, targetedTaskCode: 'math_targeted', isMathLike: true,
    targetedModes: ['kp', 'model', 'paper'],
    supportsRemediation: true,

// 语文
    typeOptions: CN_TYPE_OPTIONS, targetedTaskCode: 'cn_targeted', isMathLike: false,
    targetedModes: ['kp', 'paper'],
    examListTitle: '语文 · 真题', errorPracticeTitle: '语文 · 错题',

// 英语（只加 targetedModes 一行，targetedExtras 原样保留）
    typeOptions: EN_TYPE_OPTIONS, targetedTaskCode: 'en_targeted', isMathLike: false,
    targetedModes: ['kp', 'paper'],

// 物理
    typeOptions: PHYSICS_TYPE_OPTIONS, targetedTaskCode: 'physics_targeted', isMathLike: true,
    targetedModes: ['kp', 'paper'],

// 化学
    typeOptions: HUMANITIES_TYPE_OPTIONS, targetedTaskCode: 'chemistry_targeted', isMathLike: true,
    targetedModes: ['kp', 'paper'],

// 道法
    typeOptions: HUMANITIES_TYPE_OPTIONS, targetedTaskCode: 'politics_targeted', isMathLike: false,
    targetedModes: ['kp', 'paper'],
```

注意英语条目的 `targetedExtras` 保持原样，只加 `targetedModes` 一行。

- [ ] **Step 4: 让配置页按能力位渲染 Chip**

`apps/web/src/pages/student/training/TargetedConfigPage.tsx`：

1. 在 `KpChip` 组件之后新增标签表：

```ts
const MODE_LABELS: Record<TargetedMode, string> = {
  kp: '知识点',
  model: '中考模型',
  paper: '试卷题号',
};
```

2. 新增一行类型 import（新代码按 `constants.ts` 头部约定直接从 `@/subjectConfig` 取）：

```ts
import type { TargetedMode } from '@/subjectConfig';
```

3. 在 `const subject = getTrainingSubject(subjectId);` 之后新增：

```ts
  const targetedModes = subject?.targetedModes ?? ['kp'];
```

4. 把原来的 Chip 区块：

```tsx
          {/* 专项类型：知识点 / 中考模型 / 试卷题号（仅数学） */}
          {subjectId === SUBJECT_MATH && (
            <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="专项类型">
              <KpChip label="知识点" active={mode === 'kp'} onClick={() => selectMode('kp')} />
              <KpChip label="中考模型" active={mode === 'model'} onClick={() => selectMode('model')} />
              <KpChip label="试卷题号" active={mode === 'paper'} onClick={() => selectMode('paper')} />
            </div>
          )}
```

替换为：

```tsx
          {/* 专项类型：由学科能力位驱动（数学三项，其它学科两项） */}
          {targetedModes.length > 1 && (
            <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="专项类型">
              {targetedModes.map((m) => (
                <KpChip
                  key={m}
                  label={MODE_LABELS[m]}
                  active={mode === m}
                  onClick={() => selectMode(m)}
                />
              ))}
            </div>
          )}
```

5. `SUBJECT_MATH` 仍被页头标题（`subjectId === SUBJECT_MATH ? '专项练习' : ...`）使用，**保留 import，不要删**。

- [ ] **Step 5: 跑测试确认通过**

Run:

```bash
cd apps/web && npx vitest run src/pages/student/training/TargetedConfigPage.test.tsx
```

Expected: PASS，且原有「数学三种模式」「数学不显示背单词」等用例全绿。

- [ ] **Step 6: 类型检查**

Run:

```bash
cd apps/web && npx tsc -b
```

Expected: 0 error。

- [ ] **Step 7: 提交**

```bash
git add apps/web/src/subjectConfig.ts \
        apps/web/src/pages/student/training/TargetedConfigPage.tsx \
        apps/web/src/pages/student/training/TargetedConfigPage.test.tsx
git commit -m "feat(training): 专项模式入口改为学科能力位驱动"
```

---

### Task 3: 同步 API 文档与 schema 注释

**Files:**
- Modify: `docs/API接口与数据流设计文档.md:510`、`:511`、`:1734`
- Modify: `docs/api/openapi.yaml:6462-6520`、`:12220-12230`
- Modify: `tools/db/schema.sql:1366-1368`

**Interfaces:**
- Consumes: Task 1 的最终行为（任意学科、无卷返回空、抽题顺序「未做 → 未清错 → 做过最久」）。
- Produces: 文档与代码一致；无代码改动。

- [ ] **Step 1: 改 API 设计文档 §4 端点表**

`GET /api/training/paper-positions` 行：把

```
`subjectId` 必填且**仅支持 1（数学）**，否则 400；
```

改为：

```
`subjectId` 必填，支持 1/2/3/4/5/9（数学/语文/英语/物理/化学/道法）；某学科无卷时返回空选项；
```

`POST /api/training/targeted/start` 行：

1. 把

```
试卷题号模式：`subjectId` 必须 1、
```

改为：

```
试卷题号模式：`subjectId` 支持 1/2/3/4/5/9、
```

2. 把

```
`count` 必须是该生 `math_targeted` 已开启档位（未开 400 `家长未开启数学专项档位`，非档位值 400 `题量仅允许 …`）
```

改为：

```
`count` 必须是该生对应学科 `*_targeted` 已开启档位（未开 400 `家长未开启本学科专项档位`，非档位值 400 `题量仅允许 …`）
```

3. 把抽题顺序

```
先取未清错题本中的同题号题（level 降序、同级别最近入本在前），不足再用从未做过的同题号题补足，仍不足 400
```

改为：

```
先取从未做过的同题号题，不足再取未清错题本中的同题号题（level 降序、同级别最近入本在前），仍不足取做过里最久没碰的，仍不足 400
```

- [ ] **Step 2: 改 API 设计文档 §5.20 数据流段落**

把该段（以 `**试卷题号（2026-11-18，2026-11-25 改抽题顺序）**：` 开头）中的：

- `GET /api/training/paper-positions?subjectId=1` → `GET /api/training/paper-positions?subjectId={1|2|3|4|5|9}`
- `建 `training_sessions`（`math_targeted`, `ref_type='paper_position'`, `ref_id=题号`）` → `建 `training_sessions`（对应学科 *_targeted，`ref_type='paper_position'`, `ref_id=题号`）`
- 句末补一句：`2026-11-28 起语文/英语/物理/化学/道法同样支持；非数学目前只有初三卷，无卷时面板显示空态。`

- [ ] **Step 3: 改 openapi.yaml**

`/training/paper-positions` 的 `description`：把

```
student JWT。subjectId 仅支持 1（数学），否则 400。grade 与 semester 必须同时出现；
```

改为：

```
student JWT。subjectId 支持 1/2/3/4/5/9（数学/语文/英语/物理/化学/道法），某学科无卷时返回空选项。grade 与 semester 必须同时出现；
```

参数 schema：`schema: { type: integer, enum: [1] }` → `schema: { type: integer, enum: [1, 2, 3, 4, 5, 9] }`。

`400` 描述：把

```
非数学 / grade 与 semester 只给一个 / semester 非法值（`semester 仅允许 first | second`） / 组合不存在
```

改为：

```
grade 与 semester 只给一个 / semester 非法值（`semester 仅允许 first | second`） / 组合不存在
```

`/training/targeted/start` 的 `description`：把

```
试卷题号模式（传 paperQuestionNo+grade+semester 代替 kpId）：仅 subjectId=1，
type 必须 null，题号 1..typicalQuestionCount；未清错题同题号优先（level 降序、
同级别最近入本在前），不足用从未做过的同题号题补足，仍不足 400；
会话 ref_type='paper_position'、ref_id=题号。
```

改为：

```
试卷题号模式（传 paperQuestionNo+grade+semester 代替 kpId）：支持 subjectId=1/2/3/4/5/9，
type 必须 null，题号 1..typicalQuestionCount；先取从未做过的同题号题，不足再取
未清错题（level 降序、同级别最近入本在前），仍不足取做过里最久没碰的，仍不足 400；
会话 ref_type='paper_position'、ref_id=题号。
```

- [ ] **Step 4: 改 schema.sql 注释**

`tools/db/schema.sql` 中：

```sql
  -- 目标物类型：KP 模式写 'question'；模型微专题（倍长中线等）写 'model'
```

改为：

```sql
  -- 目标物类型：KP 模式写 'question'；模型微专题（倍长中线等）写 'model'；
  -- 按试卷题号专项写 'paper_position'（ref_id = 卷面题号）
```

- [ ] **Step 5: 全局自检**

Run:

```bash
cd /Users/lichao/Downloads/claude/imooc/ai_k12 && grep -rn "仅支持 1（数学）\|试卷题号仅支持数学\|未开启数学专项档位" docs/api/openapi.yaml docs/API接口与数据流设计文档.md apps/server/src/modules/training || true
```

Expected: 无输出。若仍有命中，说明漏改。

- [ ] **Step 6: 提交**

```bash
git add docs/API接口与数据流设计文档.md docs/api/openapi.yaml tools/db/schema.sql
git commit -m "docs(training): 同步试卷题号多学科口径"
```

---

### Task 4: 全量回归

**Files:**
- 不改文件；只跑测试。

**Interfaces:**
- Consumes: Task 1-3 的全部改动。
- Produces: 可交付状态（测试全绿）。

- [ ] **Step 1: 后端全量测试**

Run:

```bash
cd apps/server && npm test
```

Expected: 全绿。若失败，先看看是不是本计划改到的断言（`仅支持数学` / 会话 `task_code`），不要改与本次无关的用例。

- [ ] **Step 2: 前端全量测试**

Run:

```bash
cd apps/web && npm test
```

Expected: 全绿。

- [ ] **Step 3: 两端类型检查**

Run:

```bash
cd apps/server && npx tsc --noEmit
cd apps/web && npx tsc -b
```

Expected: 0 error。

- [ ] **Step 4: 提交测试修复（仅当上一步有改动）**

```bash
git add -A
git commit -m "test(training): 回归修复"
```

若无需修复，跳过本步，不要空提交。

---

## 手工冒烟清单（实施后由用户或用浏览器执行）

1. 语文初三学生：训练 → 语文 → 专项练习 → 点「试卷题号」→ 选第 12 题、1 题档 → 开始 → 作答 → 完成；检查练习记录标题为「初三上学期 · 第12题」、模块属于语文专项、按 `cn_targeted` 档位发分。
2. 物理初三学生：同样走一遍第 25 题，确认「试卷第 25 题」来源展示与材料在题干上方。
3. 初二学生：进语文专项 → 试卷题号 → 应能看到初三上下选项并可开练（与数学同口径），无白屏、无 400 报错。
4. 英语：确认专项页仍有「背单词」入口，且新增「试卷题号」不与之冲突；第 1 题只有 2 道可练时只出现 ≤2 的档位。

## 自检结果（写计划后已核对）

- 覆盖 spec §5.1（后端 3 处）→ Task 1；§5.2（前端能力位）→ Task 2；§8（文档）→ Task 3；§7（测试）→ Task 1/2/4；§3 用户裁决 → Global Constraints。
- 无占位符；测试代码均为可直接粘贴的完整用例。
- 类型一致：`TargetedMode` 只在 `subjectConfig.ts` 定义，配置页仅引用；`targetedModes` 名称前后一致。
- 未引入 spec 之外的能力（无新表、无新端点、无第二份组件）。
