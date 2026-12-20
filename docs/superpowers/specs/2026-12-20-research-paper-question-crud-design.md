# 教研试卷题目增删与跨卷引用 — 设计 spec

日期：2026-12-20 ｜ 状态：已与用户对齐（删除规则、题号规则均选推荐值）

## 1. 背景与目标

教研试卷详情页（`ResearchPaperDetailPage`）当前只能编辑已有题目，不能：

1. 在试卷中**新建一道题**并挂进本卷；
2. **引用其它试卷的题目**加入本卷：按关键词找到试卷 → 查看该卷题目 → 勾选加入；
3. 从本卷**删除一道题**。

目标：在教研空间补齐这三项能力，沿用现有权限（`@Roles('researcher')`）、审计、图片清理与题号口径；不新增表、不改学生端接口。

## 2. 已确认的决策

| 决策点 | 结论 |
|---|---|
| 删除语义 | 先解除本卷 `paper_questions` 关联；若该题仅属本卷且不被学生数据/错题本等 8 张表引用 → 物理删除 `questions` 行（commit 后清理其 research 图片）；否则保留题目只解绑。与现有删卷规则一致，其余题号不重排 |
| 题号规则 | 新建单题：默认当前最大题号 + 1，表单可手动改；跨卷引用：按勾选顺序依次追加到卷末，不提供手改 |
| 引用范围 | 只允许引用**同学科**、`is_active=1` 的题目；候选试卷列表按当前试卷 `subjectId` 过滤 |
| 引用多选 | 支持一次勾选多道题；已在当前卷的题目禁用勾选 |
| 新建表单 | 复用 `ResearchQuestionEditDrawer` 新增模式，字段与编辑一致（题号、题型、题干、选项、答案、解析、思路、私有资料、知识点、中考模型、备注） |
| 新建默认值 | `difficulty=2`、`sub_no=0`、`answer_verified=1`、`is_active=1`、`content_hash=NULL`、`material_url=NULL`、`source=试卷标题`、`source_year=试卷年份`、`grade_band=试卷学段` |
| `in_exam` | 新建/引用写 `paper_questions.in_exam`：语文（subjectId=2）且题干含「写一篇文章」→ 0，否则 1（与管线 `_in_exam_for` 一致） |
| 删后题号 | 不重排卷内其它题号 |
| 表结构 | **无变更**（不新增表/列/迁移） |

## 3. 后端接口（端点级）

统一前缀 `/api/research`，`@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles('researcher')`。
新控制器 `ResearchPaperQuestionsController`，路由前缀 `api/research/papers/:paperId/questions`（`paperId` 用 `ParseIntPipe`）。
入参校验统一走 zod + `parseBody`（裸 ZodError 会变 500/5000，必须转 400/1001）。

### 3.1 `POST /api/research/papers/:paperId/questions`（新建题目）— 201

**Body（zod，`CreateQuestionSchema`）**

| 字段 | 类型 | 规则 |
|---|---|---|
| `questionNo` | number | 必填，整数 1–9999 |
| `type` | string | 必填，`QUESTION_TYPES` 白名单 |
| `content` | string | 必填，1–20000 字 |
| `options` | array \| null | 可选；`[{label:string, text:string}]`，长度 1–10（空串/null 视为无选项） |
| `answer` | string | 必填，1–20000 字 |
| `explanation` | string | 可选，≤20000；空串落 NULL |
| `approach` | string | 可选，≤20000；空串落 NULL；禁止相对路径图片（同编辑校验） |
| `materialText` | string \| null | 可选，≤20000；空白落 NULL |
| `knowledgePointIds` | number[] | 可选；去重后 1–3 个，须属于本卷学科（`findValidKnowledgePointIds` 校验） |
| `modelTags` | array | 可选；仅数学；复用 `normalizeManualModelTags`（最多 2 大类 3 标签、模型驱动类必须选模型） |
| `confirmedSource` | literal true | 必填（前端新增表单自动置 true） |
| `note` | string | 可选，≤255，写审计 |

**逐步逻辑**

1. 校验 `paperId` 正整数（1001）；`parseBody` 校验 body（1001）。
2. 事务开始，`SELECT id, subject_id, title, year, grade_band FROM exam_papers WHERE id=? FOR UPDATE`；不存在 → 404「试卷不存在」。
3. 校验 `knowledgePointIds` / `modelTags`（同编辑口径）；`options` 序列化 JSON 字符串或 NULL。
4. `INSERT INTO questions (subject_id, sub_no, type, difficulty, content, options, answer, explanation, approach, material_text, material_url, grade_band, source, source_year, content_hash, answer_verified, is_active)`：
   - `subject_id`/`grade_band`/`source`/`source_year` 取试卷值；
   - `difficulty=2`、`sub_no=0`、`content_hash=NULL`、`material_url=NULL`、`answer_verified=1`、`is_active=1`。
5. `INSERT INTO paper_questions (paper_id, question_id, question_no, in_exam) VALUES (?, ?, ?, ?)`；`in_exam` 按 §2 规则；`group_id/group_order` 为 NULL。
6. 知识点：逐条 `INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role) VALUES (?, ?, 'primary')`。
7. 模型标签：传了 `modelTags` 则逐条插入 `source='manual'`、`confidence=1.00`、`reason='人工标注'`，并 `UPDATE questions SET model_tagged_at=CURRENT_TIMESTAMP(3), model_tag_source='manual', updated_at=updated_at WHERE id=?`（含传 `[]` 也锁人工决定）；未传则不写标签、不置锁。
8. `UPDATE exam_papers SET question_count=(SELECT COUNT(*) FROM paper_questions WHERE paper_id=?) WHERE id=?`。
9. 同连接写审计：`action='question.create'`, `target_type='question'`, `target_id=新 id`, `paper_id=paperId`, `after_json` 含 `{questionNo,type,content,options,answer,explanation,approach,materialText,knowledgePointIds,modelTags}`，`note`。
10. 提交；任一步失败整笔回滚。

**返回**：`{ questionId, questionNo }`。错误：1001、1003、1005、404。

### 3.2 `POST /api/research/papers/:paperId/questions/reference`（引用其它试卷题目）— 201

**Body（zod，`ReferenceQuestionsSchema`）**

| 字段 | 类型 | 规则 |
|---|---|---|
| `questionIds` | number[] | 必填，1–100 个正整数，不可重复（重复 → 1001） |

**逐步逻辑**

1. 校验 `paperId`、body；事务开始，锁试卷行 `FOR UPDATE`，不存在 → 404。
2. 批量查 `questions WHERE id IN (...)`，校验每个 id 存在、`subject_id = 试卷.subject_id`、`is_active=1`；任一不满足 → 400/1001（消息分别说明不存在 / 非本学科 / 已停用），整单不写入。
3. 查当前卷已有 `question_id`：命中的记为 `skipped: [{questionId, reason:'already_linked'}]`，不重复插入。
4. 取 `COALESCE(MAX(question_no),0)` 为基准；按请求数组顺序，对每个未跳过的题依次分配 `base+1, base+2, …`（若超过 9999 → 1001）。
5. 逐条 `INSERT INTO paper_questions (paper_id, question_id, question_no, in_exam)`；`in_exam` 按 §2 规则（用被引用题目的 content 判断）；审计同连接写 `action='paper.question_add'`, `target_type='paper'`, `target_id=paperId`, `paper_id=paperId`, `after_json={questionId, questionNo}`。
6. 更新 `exam_papers.question_count`（同 3.1 第 8 步）；提交；返回 `{ added: [{questionId, questionNo}], skipped: [{questionId, reason}] }`。

**错误**：1001、1003、1005、404。

### 3.3 `DELETE /api/research/papers/:paperId/questions/:questionId`（删除题目）— 200

**逐步逻辑**

1. 校验两个 id 为正整数（1001）。
2. 事务开始，锁试卷行 `FOR UPDATE`（不存在 → 404）；`SELECT ... FROM paper_questions WHERE paper_id=? AND question_id=? FOR UPDATE`（不在本卷 → 404「题目不在本卷」）。
3. 读取题目快照（`questions` 行：五字段 + `material_text`、`type`、`sub_no` 等）用于审计与图片 URL 收集；`DELETE FROM paper_questions WHERE paper_id=? AND question_id=?`。
4. 判断是否保留题目：
   - 若 `paper_questions WHERE question_id=?` 仍有其它行 → **共享题**，保留，`deletedQuestion=false`、`retainedReason='shared'`；
   - 否则用现有 `BLOCKING_TABLES` 8 张表（`main_error_books`、`aux_error_books`、`answers`、`exam_answers`、`variation_questions`、`special_answer_records`、`remediation_set_items`、`featured_question_set_items`）检查该 `question_id` 是否被引用（**不排除本卷会话**——本卷历史考试会话仍保留，`exam_answers` 引用同样阻止物理删除）→ 被引用则保留，`retainedReason='referenced'`；
   - 否则 `DELETE FROM questions WHERE id=?`，`deletedQuestion=true`、`retainedReason=null`（`question_knowledge_points` / `question_model_tags` / `paper_questions` 走 ON DELETE CASCADE）。
5. 更新 `exam_papers.question_count` 为剩余 `paper_questions` 行数。
6. 同连接写审计：`action='question.delete'`, `target_type='question'`, `target_id=questionId`, `paper_id=paperId`, `before_json` 含题目快照关键字段（`questionNo,type,content,options,answer,explanation,approach,materialText`）, `after_json={questionDeleted, retainedReason}`。
7. 提交。
8. 若 `deletedQuestion=true`：commit 后用现有 `ResearchImagesService.cleanupUnreferenced(urls, actor)` 清理该题五字段 + 私有资料里的 `/uploads/research/` 图（失败只记日志，不影响响应）；返回 `deletedImages`。

**返回**：`{ paperId, questionId, deletedQuestion, retainedReason: 'shared'|'referenced'|null, deletedImages }`。
**错误**：1001、1003、1005、404。

### 3.4 复用接口（不新增搜索端点）

- 候选试卷搜索：`GET /api/research/papers?subjectId=<当前卷学科>&keyword=<关键词>&page=&pageSize=`（已有）。
- 某卷题目明细：`GET /api/research/papers/:id`（已有，返回 `questions` 含 `id/questionNo/type/content/...`）。

### 3.5 审计枚举同步

- `ResearchAuditController` 的 `action` 查询枚举加入：`question.create`、`question.delete`、`paper.question_add`。
- 前端 `ResearchAuditPage` 的 `ActionValue` 与 `ACTION_OPTIONS` 同步加入：
  - `question.create` = 新增题目
  - `question.delete` = 删除题目
  - `paper.question_add` = 引用题目
- `content_audit_logs.action` 为 `VARCHAR(32)`，无需迁移。

## 4. 前端设计

### 4.1 `apps/web/src/services/api.ts`

新增：

```ts
export function createResearchQuestion(paperId: number, body: {
  questionNo: number; type: string; content: string;
  options?: Array<{label:string;text:string}> | null;
  answer: string; explanation?: string; approach?: string;
  materialText?: string | null;
  knowledgePointIds?: number[]; modelTags?: Array<{category:string;model:string}>;
  confirmedSource: true; note?: string;
}): Promise<{ questionId: number; questionNo: number }>

export function referenceResearchQuestions(paperId: number, body: {
  questionIds: number[];
}): Promise<{
  added: Array<{ questionId: number; questionNo: number }>;
  skipped: Array<{ questionId: number; reason: string }>;
}>

export function deleteResearchPaperQuestion(paperId: number, questionId: number): Promise<{
  paperId: number; questionId: number; deletedQuestion: boolean;
  retainedReason: 'shared' | 'referenced' | null; deletedImages: number;
}>
```

### 4.2 试卷详情页 `ResearchPaperDetailPage`

- 标题行新增两个按钮（data-testid：`paper-add-question`、`paper-reference-questions`）：`新增题目`、`引用其它试卷题目`。
- 表格操作列每行新增 `删除` 按钮（data-testid：`question-delete-${q.id}`，与 `编辑` 并列）；点击弹 `ConfirmDialog`：
  - message：`确定从本卷删除第 {questionNo} 题？若该题仅属于本卷且无学生作答记录，将同时从题库删除；否则只从本卷移除。`
  - 确认后调 `deleteResearchPaperQuestion`，按响应的 `deletedQuestion` toast：
    - true：`已删除第 N 题`
    - false：`已从本卷移除第 N 题（题目保留在题库）`
  - 完成后 `load()`；防连点用 ref 闸门。
- 新增题目：点按钮打开抽屉新增模式：
  - 传 `question={null}`、`createQuestionNo={maxQuestionNo + 1}`（空卷为 1）、`paperId/subjectId/subjectName`、`onClose`、`onSaved={() => { close; load(); }}`。
- 引用题目：打开 `ResearchQuestionReferenceDialog`（新组件）：
  - props：`paperId`、`subjectId`、`existingQuestionIds`（当前卷已有题 id 集合）、`onClose`、`onAdded`。
  - 状态机：
    - `searching`：关键词输入框（默认空，回车/点「搜索」触发）+ `listResearchPapers({subjectId, keyword, page, pageSize:10})`；显示试卷列表（标题、年份/区县/考试类型、题数）与分页（上一页/下一页）；空态「没有找到试卷」；错误提示可重试。
    - `paper-questions`：点击某套试卷 → `getResearchPaper(id)` 拉题目；加载中/失败重试/空题提示；列表每行 checkbox + `#题号` + 题型 + 题干富文本预览（`MarkdownBody`，限高裁切）。
    - 已在当前卷（`existingQuestionIds` 命中）或 `isActive=false` 的题：checkbox 禁用并标「已在本卷」/「已停用」。
    - 维护 `selectedIds`（勾选顺序用数组保存，保证追加题号顺序 = 勾选顺序）；切换试卷不清已选。
    - 底部「取消」与「加入本卷（N）」（N=已选数，0 禁用）；提交调 `referenceResearchQuestions(paperId, {questionIds: selected})`，成功后 toast `已加入 N 道题`，关闭并 `onAdded()`（详情页 `load()`）；失败 toast 错误并保留弹窗。
  - 关闭时若 `selectedIds` 非空不强制确认（弹窗轻量，直接关闭清空）。

### 4.3 编辑抽屉新增模式 `ResearchQuestionEditDrawer`

- props 调整（保持现有调用兼容）：
  - `question: ResearchQuestionDetail | null`（新增模式传 `null`）
  - `createQuestionNo?: number`（仅新增模式使用，默认 1）
- `const isCreate = question === null;` 派生 `initialQuestion`：
  - 新增模式初始：`content/options/materialText/answer/explanation/approach` 均为空串；`type` 默认 `'choice'`；知识点/模型标签为空；`questionKey = 'new'`（用于 key、DraftWhiteboard `questionId='research-new'`）。
- 头部标题：新增模式 `新增题目 #{questionNoDraft}`；`aria-label` 同步；按钮文案「创建」。
- 新增模式额外在题型上方渲染 `题号` 数字输入（aria-label="题号"，min=1，max=9999，默认 `createQuestionNo`）；切换空值/非法时禁止保存并提示。
- 新增模式隐藏：顶部 `NOTICE`、共享材料区块、`已对照原卷` 勾选框（提交时固定 `confirmedSource: true`）；保留备注。
- 校验差异：
  - 编辑模式保持原校验；
  - 新增模式：题干、标准答案必填；题号为 1–9999 整数；选项 JSON 合法（同现有）；知识点允许 0 个（不触发「至少保留 1 个」）；模型标签可选。
- 保存：
  - 新增模式调 `createResearchQuestion(paperId, { questionNo, type, content, options, explanation, approach, materialText, answer, knowledgePointIds?, modelTags?, confirmedSource: true, note? })`
  - `knowledgePointIds` 仅当选中 1–3 个时下发；`modelTags` 仅当 `modelDraft.length > 0` 时下发；`explanation/approach/materialText` 空串下发空串/null 按后端落 NULL。
  - 成功后清 `sessionUrlsRef`、`setStatus('saved')`、调 `onSaved()`；失败 toast + `status='error'`。
- 取消/丢弃确认逻辑不变（新增模式 `dirty` 相对空初值判断，填过内容才弹确认）。

### 4.4 审计页

`ResearchAuditPage` 增加三个 action 选项与类型联合；不改表格渲染。

## 5. 校验与边界汇总

- 所有新端点：未登录 401/1003、非教研 403/1005（沿用现有 guard）。
- 试卷/题目 title 长度：`exam_papers.title` VARCHAR(200)，新建题 `source=title` 不超长。
- `question_no` 范围 1–9999；`paper_questions.question_no` 为 SMALLINT，安全。
- 并发：新增/引用/删除均在事务内对 `exam_papers` 行 `FOR UPDATE`，避免并发分配相同题号与 `question_count` 漂移。
- 图片清理：只有物理删除题目时才清理该题独占的 `/uploads/research/` 图；共享题/被引用题保留不动。
- 失败回滚：审计、`paper_questions`、`questions`、`question_count` 同一事务；任一步失败整笔回滚。
- 引用列表接口不新增端点，候选题目直接复用详情接口（返回五字段，候选弹窗只展示题号/题型/题干）。

## 6. 测试

### 后端

- `research-paper-questions.service.test.ts`：
  - 新建成功：传给 repo 的字段默认值（difficulty=2、answer_verified=1、content_hash=NULL、source=卷标题）、`in_exam` 规则（语文作文 0 / 其它 1）、知识点/模型标签校验失败 1001、试卷不存在 404、无 `knowledgePointIds` 时不写关联。
  - 引用成功：跳过已在本卷、按顺序分配题号、跨学科/停用/不存在 400、审计条目数。
  - 删除：独占无引用 → deletedQuestion=true 且清图调用；共享题 → false + retainedReason='shared' 且不删题；被 8 张表之一引用 → false + 'referenced'；题目不在本卷 404；`question_count` 更新。
- `research-paper-questions.controller.test.ts`：路由/参数/角色守卫、Zod 错误转 400/1001。
- 仓储层测试（mock pool 验证 SQL/事务连接、审计同连接、`FOR UPDATE`、`in_exam`、`question_count` 更新）。
- 审计控制器测试：新 action 枚举被接受。

### 前端

- `ResearchPaperDetailPage.test.tsx`：新增两个顶部按钮；点删除出现确认框、确认后调 API 并刷新；点新增打开抽屉（新增模式 props）；点引用打开引用弹窗。
- `ResearchQuestionEditDrawer.test.tsx`：新增模式渲染「新增题目」标题、题号输入、无「已对照原卷」；填题干/答案后点创建调 `createResearchQuestion`；题号非法/题干空禁用或提示。
- `ResearchQuestionReferenceDialog.test.tsx`：关键词搜索调用 `listResearchPapers({subjectId, keyword})`；选卷拉题目；已在本卷禁用；勾选多题后按顺序提交 `questionIds`；跳过项 toast。
- `ResearchAuditPage.test.tsx`：筛选下拉包含三个新动作。

### 文档

- `docs/API接口与数据流设计文档.md`：§4.31 端点清单 + 端点级细节 + 审计 action 枚举 + 版本变更行。
- `docs/api/openapi.yaml`：同步三个 path、请求/响应 schema、审计 action 枚举。
- `docs/ai-core-changelog.md`：记录本次改动（按项目文档维护约定）。

## 7. 不在本次范围

- 不提供题目排序拖拽/批量重排题号。
- 不提供共享资料的跨卷引用或新建共享材料文档。
- 不提供批量删除多道题（逐题删除）。
- 不改学生端任何接口与判题逻辑。
- 不支持编辑 `sub_no` / `group_id` / 难度 / 分值（新建时用默认值）。
