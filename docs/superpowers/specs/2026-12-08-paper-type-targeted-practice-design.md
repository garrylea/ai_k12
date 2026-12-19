# 按题型专项训练（跨多张试卷 + 多题型 + 分组作答）设计

> 日期：2026-12-08
> 状态：设计已与用户逐项确认，待评审后进入实施计划
> 适用学科：数学（1）/ 语文（2）/ 英语（3）/ 物理（4）/ 化学（5）/ 道德与法治（9）

## 1. 背景与目标

现有专项练习的三种选题方式（知识点 / 中考模型 / 试卷题号）都不能回答这类需求：

> 我想把道法 2026 三次考试的**判断题**放在一起练，从最新的卷开始，一天做 3 题或一次做完。

问题本质是「**按题型筛选 + 跨多张试卷合并 + 长题单分组推进**」。本设计新增第四个专项模式「按题型」，复用现有专项的判题、错题本、掌握度、清零门禁、练习记录、积分与打印链路，不新造一套题库训练体系。

### 1.1 成功标准

- 学生可勾选任意多张同科试卷、任意多个题型，形成一条题单。
- 题单按「作答状态（没做过 → 未清错题 → 做过的）→ 题型 → 年份从新到旧 → 考试阶段 → 原卷题号」稳定排序，同一道题跨卷只出现一次。
- 学生可按 1 / 3 / 5 题一组推进，也可把整条题单当一组。
- 完成整条题单发一次积分；中途退出不发分，但已答题照常进历史与错题本。
- 六科入口一致；不因学科写 `if (subjectId === X)` 分支。

## 2. 已确认的产品口径（勿改）

1. **入口**：专项页「专项类型」新增第四个 Chip「按题型」，与知识点 / 中考模型 / 试卷题号并列。数学四项，其余五科三项（知识点 / 试卷题号 / 按题型）。
2. **选卷**：
   - 筛选维度：年级 / 学期 / 年份 / 考试阶段，每项单选，均含「全部」。
   - 考试阶段沿用现有值：`期中 / 期末 / 模拟一 / 模拟二 / 零模`（不把「模拟一」改叫「一模」）。
   - 筛选只影响列表展示；**已勾选的卷不随筛选变化而丢失**，方便先勾 2024、再切 2025 继续勾。
   - 试卷区标题右侧提供「全选」勾选组件（与行内勾选同款方块，部分选中显示横线），一次切换当前筛选下的全部试卷。
3. **题型**：多选。显示该题型在「当前已勾选试卷」中的可练题数；0 题置灰。换卷后自动重算，已选但变为 0 的题型自动取消。
4. **分组**：每组 1 / 3 / 5 题，或「全部」一组；默认 3 题。配置页选定初始值；每组结果页可改「下一组题数」，作答中不可改（避免当前组被重新切分）。
5. **题池**：只从勾选的试卷取题，不按题型去全题库捞题。**做过的题仍进池**（counts 不变），只在排序时降到队尾（2026-12-12）。
6. **排序**：先按作答状态分层（没做过 → 未清错题 → 做过的）；同层内按题型分组（顺序取学科题型配置顺序），同题型内：
   - 试卷年份 **从新到旧**；
   - 同年考试阶段 **模拟二 → 模拟一 → 零模 → 期末 → 期中**；
   - 同阶段按卷 id 升序；
   - 同卷按原卷题号、小问序号升序。
7. **上限**：一次题单最多 **300 题**；超过则禁止开始，提示缩小题型或试卷范围。
8. **积分**：完成整条题单一次性发一次分；按总题数取「**不超过题数、且家长已启用**」的最大档位（1 / 3 / 5 / 10），超过 10 题且 10 题档已启用时按 10 题档。例：21 题 → 10 题档 35 分；若 10 题档被家长停用，则落到 5 题档，依次类推。
9. **中途退出**：已答题照常写练习记录 / 错题本 / 掌握度；不发积分；未答题不保留。与现有专项一致。
10. **练习记录**：一个会话一条记录，标题 `按题型：判断/简答 · 3 张卷 · 21 题`；不按组拆成多条。
11. **刷新**（2026-12-19 修订）：支持刷新续答——专项运行器 `TargetedRunPage` 保留交接体并持久化当前题位/作答进度，刷新后留在作答页并回到刷新时那道题；原「不做断点续做、刷新回配置页」作废。

## 3. 不在本期范围

- 跨设备/关闭浏览器后的断点续做（2026-12-19 已补同标签页刷新续答；跨会话恢复仍不做）。
- 按组发积分、按组生成独立练习记录。
- 新增积分档位或自定义题量（学生自填 N）。
- AI 补题；题池不够就是不够。
- 修改试卷题号模式的行为。
- 新建题目快照表 / 会话题单表。

## 4. 题池与规则

### 4.1 进池谓词

令 `S` 为勾选的试卷 id 集合，`T` 为勾选的题型集合，`studentId` 来自 JWT：

```sql
FROM paper_questions pq
JOIN exam_papers p ON p.id = pq.paper_id
JOIN questions q ON q.id = pq.question_id
WHERE p.subject_id = :subjectId
  AND pq.paper_id IN (:paperIds)
  AND q.type IN (:types)
  AND q.is_active = 1
  AND q.answer <> ''
  AND NOT EXISTS (
    SELECT 1 FROM student_hidden_questions shq
    WHERE shq.student_id = :studentId
      AND shq.subject_id = :subjectId
      AND shq.question_id = q.id
  )
GROUP BY q.id
```

- `q.answer <> ''`：无参考答案的题不进池（判不了、会污染错题本，与现有专项 / 试卷题号同口径）。
- 「不再展示」按 `student_id + subject_id + question_id` 排除，与现有专项同口径。
- **不按 `pq.in_exam` 过滤**：学生是明确勾选了这张卷来练，不是组真题卷；与「试卷题号」模式保持一致。
- 一道题同时属于多张勾选卷时只保留一次：**计数查询用 `GROUP BY q.id`**；**取题查询不在 SQL 去重**，按 4.2 排序后由应用按 `q.id` 保留第一次出现的行（第一次出现即排序最靠前的那张卷）。

### 4.2 排序 SQL 口径

```sql
ORDER BY CASE WHEN ans.question_id IS NULL THEN 0
              WHEN EXISTS (SELECT 1 FROM main_error_books meb
                           WHERE meb.question_id = q.id AND meb.student_id = :studentId
                             AND meb.subject_id = :subjectId AND meb.is_cleared = 0) THEN 1
              ELSE 2 END,
         FIELD(q.type, :typesOrder),
         p.year DESC,
         FIELD(p.exam_type, '模拟二','模拟一','零模','期末','期中'),
         p.id ASC,
         pq.question_no ASC,
         q.sub_no ASC,
         q.id ASC
```

- 作答状态：`ans` = `ANSWERED_TIMES_SQL`（专项 / 考试 / 主线练习 / 自评四处并集，跳过未答不算）。做过的题不剔除，只在层内降到队尾（2026-12-12）。

- `:typesOrder` 由前端按学科题型配置顺序传入（后端仍校验每个值在白名单内）。
- 取题查询**不聚合**：同一题跨多张卷会出现多行，应用按 `q.id` 保留排序最靠前的第一行；这样重复题落在它所属最新那张卷的位置，不会因为 `MIN/MAX` 聚合串到另一年。
- 无 `year` 的卷排在最后（MySQL `DESC` 下 NULL 在后）；当前数据无此情况。

### 4.3 可练数

- **每个题型的可练数** = 满足 4.1 的该题型去重题数。
- **整单总数** = 各已选题型可练数之和（每题只有一个 `type`，不会重复计数）。
- 可练数与「做过 / 没做过」无关。
- 配置页显示的可练数与开练接口实际返回的题数必须同源；开练以服务端实际题池为准。

### 4.4 积分档位映射

纯函数 `pickAwardTier(total, enabledTierKeys)`：

1. 只考虑家长**已启用**的档位（`point_rules.is_active = 1`），解析为正整数。
2. 取 `<= total` 的最大档；`total >= 10` 时即 10 题档。
3. 不存在这样的档位 → 配置页禁止开始，服务端 400。

说明：

- 不让学生选题量档位；档位由题单总题数自动决定。
- 今日该档位次数已用完仍允许练习，但配置页提前提示「今日该档位已达上限，本次完成不发分」（与现有档位「只置灰不禁用」一致）。
- 数学 / 物理存在 2 题档，其余学科默认没有；映射按实际启用列表算，不写死。

## 5. 后端设计

### 5.1 新增端点总览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/training/paper-types/options?subjectId=` | 该学科可勾选试卷清单 + 每张卷可练数 |
| GET | `/api/training/paper-types/counts?subjectId=&paperIds=1,2,3` | 指定试卷集合下各题型可练数 |
| POST | `/api/training/paper-types/start` | 开练：生成整条题单 + 建 `training_sessions` |

三个端点都在 `TrainingController`，student JWT，沿用现有 `JwtAuthGuard + RolesGuard`。

### 5.2 GET `/api/training/paper-types/options`

**入参**

- `subjectId`：必填，正整数，仅 `1/2/3/4/5/9`；其它值 400 `subjectId 仅支持 1/2/3/4/5/9`。
- `studentId`：JWT `user.sub`，用于排除「不再展示」。

**逻辑**

1. 按学科取试卷，只保留 `semester IN ('first','second')` 且 `grade / year / exam_type` 均非空的卷（缺一项就无法参与筛选/排序；当前数据均齐备）。
2. 计算每张卷的可练题数（同一套 4.1 谓词，只按 `paper_id` 分组）。
3. 只返回可练数 `> 0` 的试卷。
4. 排序：`year DESC, FIELD(exam_type, '模拟二','模拟一','零模','期末','期中'), id ASC`。
5. 不按学生年级过滤（与现有试卷题号 / 分段练习一致；初二学生也能看到初三卷）。

**响应 200**

```json
{
  "papers": [
    {
      "id": 433,
      "title": "2026 海淀 初三 期中",
      "grade": "初三",
      "semester": "first",
      "year": 2026,
      "examType": "期中",
      "district": "海淀",
      "availableCount": 30
    }
  ]
}
```

- `availableCount` 是该卷满足 4.1 的去重可练题数（跨题型合计，已排除隐藏 / 无答案）。
- 无试卷时返回 `{ "papers": [] }`，不是错误。

### 5.3 GET `/api/training/paper-types/counts`

**入参**

- `subjectId`：同 5.2。
- `paperIds`：逗号分隔的正整数，去重后 1-200 个；空 / 非整数 / 超 200 → 400。
- `types`：不传；计数总是返回全部题型，前端按学科配置只展示已知题型。

**逻辑**

1. 校验每个 `paperId` 都属于该学科：`SELECT id FROM exam_papers WHERE subject_id = ? AND id IN (...)`；有任何一个不存在 → 400 `paperIds 含无效试卷`。
2. 按 4.1 谓词 + `GROUP BY q.type` 计数。
3. 返回只包含实际有题的题型；前端对缺失题型填 0。

**响应 200**

```json
{
  "counts": { "choice": 12, "true_false": 21, "short_answer": 14, "fill_blank": 2 },
  "total": 49
}
```

- `total` 是各题型计数之和（去重题数）。
- 不返回题单内容，不泄露答案。

### 5.4 POST `/api/training/paper-types/start`

**请求体**

```json
{ "subjectId": 9, "paperIds": [433, 862, 1096], "types": ["true_false"] }
```

**校验顺序（全部在控制器 / 服务层完成，不信任前端预览）**

1. `subjectId` 白名单，同 5.2。
2. `paperIds`：数组、非空、去重后 ≤ 200、全部正整数；每个 id 属于该学科（同 5.3）→ 否则 400 `paperIds 含无效试卷`。
3. `types`：数组、非空、去重但保留传入顺序，每个值在全局题型白名单内：
   `choice | multi_choice | fill_blank | true_false | short_answer | proof | calculation`
   → 否则 400 `types 含非法题型`。
4. 读取该生对应学科 `*_targeted` 的已启用档位；空 → 400 `家长未开启本学科专项档位`。
5. 按 4.1 / 4.2 取全部行（**不 limit**），应用按 `q.id` 去重并保留排序最靠前的第一行；去重后的题数即 `total`。
   - `total = 0` → 400 `所选试卷与题型暂无可用题目`。
   - `total > 300` → 400 `本次题单超过 300 题，请缩小题型或试卷范围`。
6. `pickAwardTier(total, enabledTiers)`；无可用档 → 400 `可练题数不足以匹配任何已开启档位`。
7. 建 `training_sessions`：
   - `task_code = targetedTaskCode(subjectId)`
   - `subject_id`
   - `tier_key = String(pickedTier)`
   - `expected_count = total`
   - `ref_type = 'paper_type'`
   - `ref_id = NULL`
   - 插入失败：只 `warn`，返回 `sessionId: null`，**不阻断作答**（与现有专项一致：积分是激励层，不能挡住学习路径）。
8. 题单序列化：与 `targeted/start` 完全同形，白名单剥离 `answer / explanation / approach`：
   `{questionId, text, type, options, materialText, materialUrl, subNo, materialPosition, source, questionNo}`。

**响应 201（Nest POST 默认）**

```json
{
  "sessionId": 1234,
  "questions": [ { "questionId": 1, "text": "...", "type": "true_false", "...": "..." } ]
}
```

- `sessionId` 可为 `null`（建会话失败，不发分）。
- 不返回 `tierKey / points`：配置页的积分预览由本地档位计算，实际发分由完成端点按会话记录执行。

### 5.5 数据库写入与复用

- **不新增表、不新增列、不写迁移**。
- `training_sessions.ref_type` 新增取值 `'paper_type'`（列宽 24，足够）；该列无 CHECK 约束。
- `special_practice_sessions` / `special_answer_records` 由现有判题链路在首次判题时惰性创建：
  - `module = targetedSessionModule(subjectId)`（如 `politics_targeted`）；
  - `title` 由前端 handoff 提供；
  - `question_count = total`（整条题单题数，不是本组题数）。
- 判题请求继续走现有 `judgeTraining`：
  - `source='targeted'`；
  - `sessionUid` 由前端生成；
  - `questionOrder` 用**整单 1-based 序号**；
  - `plannedQuestionIds` 传整条题单，但**只在本会话第一次判题时发送**：占位行写一次即可，300 题的长题单不能每题都重写 300 行占位（现有 10 题专项不受影响）；
  - `questionCount` 传整单题数。
- 完成时调现有两个端点：
  - `POST /api/training/sessions/:id/complete`（按 `tier_key` 发一次分）；
  - `POST /api/training/special-sessions/:sessionUid/complete`（置会话完成）。

### 5.6 错误矩阵

| 场景 | HTTP | message |
|---|---|---|
| subjectId 不在白名单 | 400 | `subjectId 仅支持 1/2/3/4/5/9` |
| paperIds 空 / 超 200 / 非整数 | 400 | `paperIds 不能为空` / `paperIds 最多 200 个` / `paperIds 格式错误` |
| paperIds 含跨学科或不存在的卷 | 400 | `paperIds 含无效试卷` |
| types 空 / 非法值 | 400 | `types 不能为空` / `types 含非法题型` |
| 题池 0 题 | 400 | `所选试卷与题型暂无可用题目` |
| 题池 > 300 题 | 400 | `本次题单超过 300 题，请缩小题型或试卷范围` |
| 家长未开启任何档位 | 400 | `家长未开启本学科专项档位` |
| 无 `<= total` 的启用档位 | 400 | `可练题数不足以匹配任何已开启档位` |
| 建会话 DB 失败 | 201 | 正常返回题单，`sessionId: null` |

## 6. 前端设计

### 6.1 学科配置

`apps/web/src/subjectConfig.ts`：

- `TargetedMode` 增加 `'type'`；`TargetedConfigPage` 的 `mode` 状态与 `selectMode()` 参数改用 `TargetedMode`，不再写字面量联合。
- `targetedModes`：数学 `['kp','model','paper','type']`；语文/英语/物理/化学/道法 `['kp','paper','type']`。
- `MODE_LABELS` 增加 `type: '按题型'`。
- 补齐题型配置（同时修复现有下拉选项缺口）：
  - 物理：在 `choice` 后增加 `{value:'multi_choice', label:'多选'}`（当前 117 道多选无法筛选）。
  - 道德与法治 / 化学：增加 `{value:'true_false', label:'判断'}`（道法当前 21 道判断无法筛选；化学当前无判断题，配置多一项不影响）。
  - 不新增其它学科的判断题选项（无数据，避免空选项）。
- 后端 `TARGETED_TYPES` 白名单增加 `multi_choice`；题型白名单统一放在 `common` 常量，KP 模式与新端点共用，错误文案同步列出 `multi_choice`。

### 6.2 配置面板状态（`usePaperTypeMode` hook + `PaperTypePanel`）

**为什么用 hook**：面板状态（筛选 / 勾选 / 计数 / 开练）必须跨「切到别的专项类型再切回来」保留；若把状态放在条件渲染的面板内，切走即卸载丢状态。hook 挂在 `TargetedConfigPage` 顶层，面板只负责渲染，与现有 `usePointTiers` 模式一致。

hook 入参：`subjectId`、`active`（当前是否处于按题型模式）、`tiers`（页面已用 `usePointTiers` 拉过，不重复请求）。
`active` 第一次为 true 时才拉试卷，避免页面初次加载多一次请求。

状态：

```ts
type PapersStatus = 'idle' | 'loading' | 'ok' | 'error';
type CountsStatus = 'idle' | 'loading' | 'ok' | 'error';
type GroupSize = 1 | 3 | 5 | 'all';

{
  papers: Paper[]; papersStatus; papersError;
  filters: { grade: string | '全部'; semester: string | '全部'; year: number | '全部'; examType: string | '全部' };
  selectedPaperIds: Set<number>;
  counts: Record<string, number>; countsStatus; countsError;
  selectedTypes: Set<string>;
  groupSize: GroupSize;
  starting; startError; emptyHint;
}
```

状态机 / effect：

1. `subjectId` 变化：全部重置，`papersStatus='idle'`，作废在途请求（reqId 递增）。
2. `active` 变 true 且 `papersStatus==='idle'`：拉 options。
   - 成功 → `papersStatus='ok'`；失败 → `'error'`，固定文案 `试卷加载失败，请重试`（不回显 HTTP 错误串）。
3. 勾选/取消试卷：更新 `selectedPaperIds`。
   - 选空 → 清空 counts、清空 `selectedTypes`、`countsStatus='idle'`。
   - 非空 → 250ms 防抖拉 counts；在途响应用 reqId 丢弃过期结果；拉取期间 `countsStatus='loading'`。
4. counts 成功：合并 `counts`；把 `selectedTypes` 中计数为 0 的项删掉。
   - counts 失败 → `countsStatus='error'`，固定文案 `题型计数加载失败，请重试`；面板提供重试，开始按钮禁用。
5. 勾选题型：仅允许计数 `> 0`。
6. 派生：
   - `total = sum(selectedTypes.map(t => counts[t] ?? 0))`；
   - `filteredPapers = papers.filter(filters)`；
   - `allFilteredSelected = filteredPapers.length > 0 && filteredPapers.every(p => selected)`；
   - `activeTiers = (tiers ?? []).filter(t => t.isActive)`；
   - `awardTier = pickAwardTier(total, activeTiers)`（前端纯函数，与后端同规则）；
   - `points = awardTier?.points ?? null`；
   - `capError = total > 300`。
7. `canStart = selectedPaperIds.size > 0 && selectedTypes.size > 0 && total > 0 && !capError && tiers != null && awardTier != null && !starting && countsStatus === 'ok'`。
   - `tiers == null`（加载中）显示骨架并禁止开始；`tiersError` 显示重试；`tiers` 为空显示「家长未开启本学科专项档位」。
8. 开练：
   - 调 `POST paper-types/start`；
   - 返回空题单 → `emptyHint=true`；
   - 成功 → 组 handoff：
     ```ts
     {
       sessionId: res.sessionId,
       questions: res.questions,
       title: `按题型：${labels.join('/')} · ${selectedPaperIds.size} 张卷 · ${res.questions.length} 题`,
       groupSize
     }
     ```
     写 `sessionStorage['training:targeted']`，`navigate('/student/training/targeted/run?subjectId=...')`。
   - 失败 → `startError`（固定文案优先，`err.message` 兜底与现有页面一致）。

### 6.3 面板 UI

按顺序：

1. **筛选行**：4 个 `select`（年级 / 学期 / 年份 / 考试阶段），选项从 `papers` 去重生成，每项含「全部」。年份按从新到旧；考试阶段固定顺序 `模拟二 → 模拟一 → 零模 → 期末 → 期中`（没有的不用显示）。
2. **试卷区**：
   - 标题「试卷」+ 已选张数。
   - 「全选」勾选组件（同款方块，部分选中显示横线），点击全选/取消全选当前筛选。
   - 列表：`max-h` + 滚动；每行是 `role="checkbox"` 的按钮，含勾选方块、卷名、`可练 N 题`。卷名为空时用 `#id`。
   - `availableCount === 0` 的卷不出现（后端已过滤）。
3. **题型区**：多选 Chip（`aria-pressed`），标签取学科 `typeOptions`；右侧显示 `N 题`；0 题置灰。
   - 未勾选任何试卷时显示「先勾选试卷」。
   - counts 加载中显示骨架，错误显示重试。
4. **分组区**：`每组 1 / 3 / 5 / 全部` 单选 Chip。
5. **底部**：
   - 状态行：`已选 X 张卷 · 判断 21 题 · 完成得 35 分`（多题型用 `判断/简答 30 题`）。
   - 若 `points == null` 且有档位 → `可练题数不足以匹配任何已开启档位`；无档位 → `家长未开启本学科专项档位，暂不能开练`。
   - 若 `total > 300` → `本次最多 300 题，请缩小题型或试卷范围`。
   - 若所选档位 `remainingToday === 0` → `今日该档位已达上限，本次完成不发分`（仍可开始）。
   - 主按钮「开始练习」，loading 态 `开练中…`。
   - `emptyHint` → `所选试卷与题型暂无可用题目`；`startError` → 错误文案。
6. 所有颜色只用 token；不出现 emoji；不用装饰元素。

### 6.4 作答页分组（复用 `TargetedRunPage`）

`TargetedRunHandoff` 增加可选字段：

```ts
groupSize?: 1 | 3 | 5 | 'all';
```

- 字段缺失（历史回放 / 错题重做 / 精选题单 / 旧客户端）→ 按现有行为：整条题单一次做完，直接进结果页。
- 字段存在 → 进入分组模式。

新增状态：

```ts
phase: 'answering' | 'group_result' | 'result';
groupStart: number;            // 已完成题数 = 当前组起始下标
currentChunkSize: number;      // 当前组题数，组开始时冻结
nextChunkSize: GroupSize;      // 下一组题数，组结果页可改
groupAccum: Record<string, RunnerAnswerRecord>;  // 之前各组结果
groupResult: { start: number; end: number; answers: Record<string, RunnerAnswerRecord> } | null;
```

初始化：

- `grouped = mode === 'similar' && handoff.groupSize 是 1 | 3 | 5 | 'all'`；不满足即旧行为。
- `groupStart = 0`；
- `nextChunkSize = grouped ? handoff.groupSize : 'all'`；
- `currentChunkSize = grouped ? (groupSize === 'all' ? questions.length : Math.min(groupSize, questions.length)) : questions.length`；
- 非 `grouped` 时：不渲染分组头部 / 组结果页，`onFinish` 直接走现有整单收尾。

派生：

```ts
const visibleQuestions = questions.slice(groupStart, Math.min(groupStart + currentChunkSize, questions.length));
```

流程：

1. `QuestionRunner` 只接收 `visibleQuestions`，`key={`group-${groupStart}`}` 强制重置组内序号。
2. `onSubmit / onSelfAssess / 提示 / 草稿` 仍按 `questionId` 走现有逻辑；`questionOrder` 用整单 1-based 下标。
3. `onFinish(results)`：
   - `merged = { ...groupAccum, ...results }`；
   - 若 `!grouped` 或 `groupStart + visible.length >= questions.length` → `handleFinish(merged)`（现有整单收尾：发分、完成会话、结果页）；
   - 否则 → `groupAccum=merged`，`groupResult={start, end, answers: results}`，`phase='group_result'`。
4. 组结果页：
   - `AnswerResultList` 只渲染本组题与本组答案；
   - 顶部进度 `已完成 end / total`；
   - 「下一组题数」`select`：1 / 3 / 5 / 全部，默认 `nextChunkSize`；
   - 主按钮「继续下一组」：`groupStart=end`，`currentChunkSize=clamp(nextChunkSize, 剩余题数)`，`phase='answering'`；
   - 次按钮「今天到这里」：放行导航，回专项配置页（不发分）；
   - 本组错题批量拉解析（只读库，失败忽略），成功合并进组结果页。
5. 作答中 `headerExtra`（仅 `grouped`）：`本组第 a–b 题 · 已完成 groupStart/total`。
6. 退出确认：`已答 ${groupStart + answered}/${total} 题`（`answered` 由 `QuestionRunner` 给）。
7. 最后一组完成后仍走现有整单结果页：所有题、所有组答案、积分反馈、错题补偿（数学）、打印。
8. 组结果页与最终结果页都不显示「按组发分」之类文案；积分只在整单结果页出现。
9. 整单结果页的「推荐精选题」按钮只在题单 **≤20 题**时渲染（后端 recommend 上限 20）；超过 20 题不显示该入口，避免点了必 400。

**不做**：组结果页不写入独立练习记录，不调用 `complete` / `completeSpecialSession`；只在最后一组完成后调用一次。

### 6.5 打印带答案分片

现有 `POST /api/training/targeted/answers` 单次最多 50 题。新题单可能 300 题，前端 `fetchTargetedAnswers` 改为**按 50 个一批串行请求并合并**：

- 顺序保持入参顺序；
- 任一批失败 → 整体失败，`PrintPreview` 显示「答案加载失败」（现有行为），不印半份答案；
- 不改后端 50 题上限（保留批量导出防护）。

### 6.6 记录与积分展示

- `training_sessions.tier_key` 由服务端按 4.4 决定，前端不能改。
- `useSessionPointsCompletion` 仍只在整单完成时调用一次；中途退出发分 hook 不触发。
- 配置页积分预览只做展示；实际以完成端点返回为准。

## 7. 测试计划

### 7.1 后端

1. `questions.repo`：
   - options：排除隐藏 / 无答案；`availableCount` 去重；排序 `year DESC` + 阶段顺序；只返回 `>0` 的卷。
   - counts：跨卷同题只计一次；隐藏 / 无答案排除；只返回有题的题型；`total` 等于各题型之和。
   - rows：题型优先、年份从新到旧、阶段顺序、卷 id、题号、小问序号；跨卷同题只出现一次。
2. 纯函数 `pickAwardTier`：
   - `1→1`；`2→2`（数学有 2 档）/ `2→1`（无 2 档）；`3→3`；`4→3`；`10→10`；`21→10`；
   - 档位 `3/10` 启用、`1/5` 停用时 `2→无`；
   - 非数字 / 0 / 负档位忽略。
3. controller/service：
   - 所有错误矩阵；
   - `paperIds` 跨学科 → 400；
   - 300 题边界：300 通过、301 拒绝；
   - 建会话字段：`ref_type='paper_type'`、`tier_key` 映射、`expected_count=total`；
   - 建会话失败 → `sessionId: null` 且题单正常返回；
   - 响应题单不含 `answer/explanation/approach`。
4. 回归：现有 `targeted/start` 的 KP / 模型 / 试卷题号行为不变；新增 `multi_choice` 白名单不破坏现有校验。

### 7.2 前端

1. `PaperTypePanel.test.tsx`：
   - 试卷列表 / 筛选 / 勾选 / 表头「全选」勾选（含 indeterminate）；
   - 换卷触发 counts、换卷后计数为 0 的已选题型被取消；
   - 多题型求和、积分预览、300 题上限；
   - 无可用档位 / 今日上限文案；
   - 开练 payload 正确、handoff 带 `groupSize`、navigate 正确；
   - 错误 / 空题提示。
2. `TargetedConfigPage.test.tsx`：
   - 六科都出现「按题型」Chip；
   - 切换模式渲染面板；从按题型切走再切回，勾选状态保留（hook 不卸载）。
3. `TargetedRunPage.test.tsx`：
   - 带 `groupSize` 的 handoff 只渲染第一组；
   - 第一组完成 → 组结果页；继续下一组 → 第二组；
   - 组间改「下一组题数」生效；
   - 最后一组完成 → 整单结果页，`completeSession` / `completeSpecialSession` 只调用一次；
   - 组结果页不调用完成端点；
   - 不带 `groupSize` 的旧 handoff 行为完全不变；
   - 退出确认显示整单已答数。
4. API 层：`fetchTargetedAnswers` 超过 50 时分片并按顺序合并。

### 7.3 测试基线

- server：`npm test` 全绿，tsc 0。
- web：`npm test` 全绿，tsc 0。
- 组件改动必须补渲染测试，不能只靠 tsc + build。

## 8. 文档同步

1. `docs/API接口与数据流设计文档.md`：
   - §4.18 增加三个端点；
   - §5.16 增加「按题型专项（2026-12-08）」数据流小节（题池 / 排序 / 分组 / 积分口径）。
2. `docs/api/openapi.yaml`：同步三个端点与 schema（`PaperTypeOptions` / `PaperTypeCounts` / `PaperTypeStartRequest`）。
3. `docs/K12智学系统-产品需求文档.md`：
   - §6.3 第 2 条「专项练习」增加「按题型」口径；
   - 「练习记录」段落补一句：按题型整单一条记录，不按组拆。
4. `docs/constraints/专项子系统.md`：增加「按题型专项」硬约束小节（题池谓词、排序、300 上限、积分映射、前端分组、刷新续答〔2026-12-19 修订〕）。
5. `docs/ai-core-changelog.md`：追加 2026-12-08 实施日志。

## 9. 验收清单

用道法现有 3 张卷验收：

1. 进入道法专项 → 出现「按题型」。
2. 勾选 3 张卷 → 题型区显示：选择 35 / 判断 21 / 简答 14 / 填空 2。
3. 只选「判断」→ 状态行 `已选 3 张卷 · 判断 21 题`，积分预览按 10 题档。
4. 开始 → 题单 21 题；第一组 3 题。
5. 做完第一组 → 本组结果页；继续下一组 → 第 4-6 题；组间可改为 5 题或全部。
6. 最后一组完成 → 整单结果页；积分只发一次；练习记录一条，标题含「判断 · 3 张卷 · 21 题」。
7. 中途退出：已答题在练习记录和错题本中；无积分。
8. 物理按题型能选到「多选」；道法能选到「判断」。
9. 数学旧三模式、其它五科旧两模式行为不变。

## 10. 风险与已知限制

- **刷新丢上下文**（2026-12-19 已解决）：原 handoff 读后即删；现作答期间保留并按会话 uid 存进度，刷新回到原题；正常完成/退出仍清空存储。
- **长题单结果页**：300 题结果页较长；沿用现有列表，不做分页。
- **无答案题被排除**：学生看到的「可练」与卷面总题数不一致；这是现有专项的既定口径，不新增解释文案。
- **积分固定按 10 题档封顶**：>10 题的题单多练不多得；这是用户确认的口径，后续若要改需产品裁决。
- **语文共享材料**：按题型抽题不会自动补同卷其它题型的材料；依赖题目自身 `material_text/material_url`（与现有按知识点专项同风险）。
