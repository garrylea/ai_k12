# 教研试卷引入题的写时复制编辑 — 设计 spec

日期：2026-12-26 ｜ 状态：已与用户对齐（保存时自动复制、不保留「同时改原题」入口）

## 1. 背景与目标

教研在组装试卷时可从其它试卷**引用**题目（2026-12-20 跨卷引用，见 `2026-12-20-research-paper-question-crud-design.md`）。引用不是复制：只在 `paper_questions` 多插一条指向同一个 `questions.id` 的关联。因此现在在任意一卷编辑这道题，改的是 `questions` 全局那一行——**原卷和其它引用卷的题一起被改掉**。

目标：在本卷对引入的题做变形时，保存后自动在本卷形成一道**独立新题**（副本），原题及其它试卷完全不变。

已确认的两个交互决策：

| 决策点 | 结论 |
|---|---|
| 交互方式 | 保存时自动复制（无感写时复制）：点「编辑」共享题 → 保存即生成本卷副本，原题不变 |
| 是否保留「同时改原题」入口 | 不保留（最简）：在本卷编辑共享题一律只改本卷副本；要改原题去原卷改 |

## 2. 已确认的决策

| 决策点 | 结论 |
|---|---|
| 触发时机 | 编辑抽屉保存（非新建）时由后端自动判定，前端不传「是否复制」标志 |
| 「共享题」判定 | 事务内 `paper_questions` 中存在 `question_id = ? AND paper_id <> 本卷` 的行 → 共享题 → 写时复制；否则本卷独占 → 原地更新 |
| 复制时机 | 保存时克隆，不是引用时复制；引用仍保持共享关联，不增加题量 |
| 副本字段 | 复制 `questions` 全部内容与元信息（含 `group_id`/`group_order`/`sub_no`/`difficulty`/`full_score`/`material_text`/`material_url`/`grade_band`/`source`/`source_year`/`answer_verified`/`is_active`/`model_tagged_at`/`model_tag_source`）；**`content_hash = NULL`**（避开唯一索引，与新建口径一致）；本次变更写在副本上；`answer_verified` 仅本次改了 `answer` 时置 1 |
| 标签复制 | 本次没改知识点/模型标签 → 原样复制关联行（含 `source`/`confidence`/`reason`）；本次改了 → 在副本上写提交值（知识点 `role='primary'`；模型 `source='manual'`、`confidence=1.00`、`reason='人工标注'`，并置 `model_tagged_at` + `model_tag_source='manual'`） |
| 语文板块 override | `question_section_override` 有行则复制到副本 |
| 题级提示缓存 | `question_hints` 不复制（按 `question_id` 的缓存，副本重新生成） |
| 本卷关联 | `UPDATE paper_questions SET question_id = 副本id WHERE paper_id = ? AND question_id = 旧id`，`question_no / group_id / group_order / in_exam` 原样保留（题号不变、不重排） |
| 原题 | 不做任何修改（字段、标签、override、其它卷关联、审计前的旧值）——**与原题有关的数据一行都不改** |
| 学生数据 | 全部按 `question_id` 挂：副本是新 id，无历史作答/错题/掌握度/历史会话；原题数据不动（本卷已有历史 `exam_answers` 仍指向原题） |
| 共享资料 | `material_url` 原样复制（指向同一共享文档），**不复制/不修改文档本身**；改共享资料仍走 `PUT /api/research/materials`，按现有「同卷共享旧 URL 的题一并改挂」规则（与本端点无关） |
| 图片 | 副本与原题共用 `/uploads/research/` URL；现有 `cleanupUnreferenced` 全局查引用（questions 五列 + 学生作答三表），不会误删 |
| 审计 | 复用 `question.update` 动作：`target_type='question'`、`target_id=副本id`（独占时为原 id）、`paper_id=本卷`、`before_json`=原题旧值（只含变更字段）、`after_json`=新值并**额外带 `clonedFromQuestionId: 旧id`**（独占时无此键）；不新增审计 action，审计页不改 |
| 详情接口 | 每道题新增 `shared: boolean` |
| 表结构 | **无变更**（不新增表/列/迁移） |
| 旧接口 | `PATCH /api/research/questions/:id` 保留不动（不涉及试卷上下文的直接改题） |

## 3. 后端

统一权限：`@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles('researcher')`；未登录 401/1003、非教研 403/1005。
客户端入参错误一律 400/1001（zod + `parseBody`）。

### 3.1 详情接口扩展 `GET /api/research/papers/{id}`

- 题目列表查询（`ResearchPapersRepository.findPaperDetail`）每行新增：

  ```sql
  EXISTS(SELECT 1 FROM paper_questions pq2
          WHERE pq2.question_id = q.id AND pq2.paper_id <> pq.paper_id) AS shared
  ```

- `ResearchQuestionDetail`（后端接口与前端 `api.ts` 类型）新增 `shared: boolean`；`toQuestionDetail` 输出 `shared: Number(row.shared) === 1`。
- 其余字段与语义不变。前端类型可标可选 `shared?: boolean` 兼容旧响应（实际缺省按 false 处理）。

### 3.2 新增 `PUT /api/research/papers/{paperId}/questions/{questionId}`（写时复制编辑）— 200

挂在 `ResearchPaperQuestionsController`（前缀 `api/research/papers/:paperId/questions`），`@Put(':questionId')`；`paperId`、`questionId` 用 `ParseIntPipe`。

**Body**：复用 `UpdateQuestionSchema`（与 `PATCH /api/research/questions/:id` 完全一致）：
`type?` / `answer?` / `content?` / `options?`（数组或 null）/ `explanation?` / `approach?` / `materialText?` / `knowledgePointIds?`（1–3 个本学科知识点）/ `modelTags?`（仅数学）/ `confirmedSource: true`（必须）/ `note?`（≤255）。

**逐步逻辑（service：`ResearchPaperQuestionsService.update`）**

1. 校验 `paperId`、`questionId` 正整数（非法 → 400/1001）。
2. 复用现有 `PATCH` 的口径做校验与 diff（把 `ResearchQuestionsService.update` 的「parse → 读旧题 → 计算变更/校验知识点与模型标签 → 图片差集 → 审计快照」抽成共享函数，两边都调它，行为不变）：
   - `parseBody(UpdateQuestionSchema, raw)`；
   - 读旧题，不存在 → 404「题目不存在」；
   - `changed`：仅保留与旧值不同的字段（`options` 序列化后比较、`null` 落 SQL NULL；`materialText` 空白落 NULL）；`markVerified = changed` 含 `answer`；
   - `knowledgePointIds`：去重、1–3 个、校验属于**本题学科**；与旧值不同才记 `kpChanged`；
   - `modelTags`：仅数学；`normalizeManualModelTags`；与旧值不同才记 `modelChanged`；
   - 无任何变更 → 400/1001「无变更字段」；
   - 计算 `removedUrls` = 旧（五字段 + 私有资料）research 图 URL − 新 URL；
   - 构建 `beforeJson` / `afterJson`（只含变更字段；`options` 记解析后数组/null；`knowledgePointIds` / `modelTags` 记数组）。
3. 调用仓储事务方法 `updateQuestionInPaperWithAudit(input)`：
   - 锁 `exam_papers` 行：`SELECT id FROM exam_papers WHERE id = ? FOR UPDATE`，不存在 → 404「试卷不存在」；
   - 锁本卷关联行：`SELECT pq.question_no FROM paper_questions pq JOIN questions q ON q.id = pq.question_id WHERE pq.paper_id = ? AND pq.question_id = ? FOR UPDATE`，不存在 → 404「题目不在本卷」；
   - 判定共享：`SELECT 1 FROM paper_questions WHERE question_id = ? AND paper_id <> ? LIMIT 1`；
   - **共享分支（写时复制）**：
     1. `INSERT INTO questions (subject_id, group_id, group_order, sub_no, type, difficulty, full_score, content, options, answer, explanation, approach, material_text, material_url, grade_band, source, source_year, content_hash, answer_verified, is_active, model_tagged_at, model_tag_source) SELECT subject_id, group_id, group_order, sub_no, type, difficulty, full_score, content, options, answer, explanation, approach, material_text, material_url, grade_band, source, source_year, NULL, answer_verified, is_active, model_tagged_at, model_tag_source FROM questions WHERE id = ?` → `newId`；
     2. 有正文字段变更时：`UPDATE questions SET <changed>, [answer_verified = 1] WHERE id = newId`（`answer_verified` 仍是 SQL 字面量，不占位符）；
     3. 知识点：`kpChanged` → 在 `newId` 写新值（`role='primary'`）；否则 `INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role) SELECT newId, knowledge_point_id, role FROM question_knowledge_points WHERE question_id = 旧id`；
     4. 模型标签：`modelChanged` → 在 `newId` 写提交值（`source='manual'`、`confidence=1.00`、`reason='人工标注'`）并 `UPDATE questions SET model_tagged_at=CURRENT_TIMESTAMP(3), model_tag_source='manual', updated_at=updated_at WHERE id=newId`；否则 `INSERT INTO question_model_tags (question_id, category, category_name, model, model_name, confidence, reason, source) SELECT newId, category, category_name, model, model_name, confidence, reason, source FROM question_model_tags WHERE question_id = 旧id`；
     5. 板块 override：`INSERT INTO question_section_override (question_id, category) SELECT newId, category FROM question_section_override WHERE question_id = 旧id`（旧题无行则 0 行）；
     6. 切换本卷关联：`UPDATE paper_questions SET question_id = newId WHERE paper_id = ? AND question_id = 旧id`（**只改 `question_id`**，题号/分组/`in_exam` 不动）；
     7. 同连接写审计：`action='question.update'`, `target_type='question'`, `target_id=newId`, `paper_id=paperId`, `before_json`, `after_json={...afterJson, clonedFromQuestionId: 旧id}`, `note`；
     8. `exam_papers.question_count` 不变（关联行数未变，不更新）；
     - 提交，返回 `{ questionId: newId, cloned: true }`。
   - **独占分支**：与现有 `updateWithAudit` 相同——`UPDATE questions` 旧题、按需整体替换知识点/模型标签、同连接写审计（`target_id=旧id`, `paper_id=paperId`，`after_json` 无 `clonedFromQuestionId`）、提交，返回 `{ questionId: 旧id, cloned: false }`。
   - 任一环节失败整笔回滚；rollback 失败不盖原始错误；连接必释放。
4. commit 之后：`removedUrls` 非空则 `images.cleanupUnreferenced(removedUrls, actor)`，失败只 `logger.warn`（`deletedImages=0`），不回滚。
5. 返回：

   ```ts
   {
     questionId: number;       // 共享=副本 id；独占=原题 id
     cloned: boolean;
     question: {               // 形状同 PATCH /api/research/questions/:id 的 question
       id: questionId;
       answerVerified: boolean;
       // + 本次变更字段新值、knowledgePointIds?、modelTags?
     };
     changedFields: string[];
     deletedImages: number;
   }
   ```

**错误**：1001（入参/无变更字段/知识点/模型标签/approach 相对路径图）、1003、1005、404（题目不存在 / 试卷不存在 / 题目不在本卷）。

**审计**：不新增 action 枚举；`ResearchAuditController` 与 `ResearchAuditPage` 不改。通过 `after_json.clonedFromQuestionId` 可追溯副本来源。

## 4. 前端

### 4.1 `apps/web/src/services/api.ts`

- `ResearchQuestionDetail` 新增 `shared?: boolean`。
- 新增：

  ```ts
  export interface ResearchPaperQuestionUpdateResult extends ResearchQuestionUpdateResult {
    questionId: number;
    cloned: boolean;
  }

  export function updateResearchPaperQuestion(
    paperId: number,
    questionId: number,
    body: /* 与 updateResearchQuestion 的 body 同形状 */,
  ): Promise<ResearchPaperQuestionUpdateResult> {
    return fetchApi(`/research/papers/${paperId}/questions/${questionId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }
  ```

- 现有 `updateResearchQuestion` 保留。

### 4.2 `ResearchPaperDetailPage`

- 编辑抽屉传 `shared={editingQuestion.shared === true}`；其余不变。

### 4.3 `ResearchQuestionEditDrawer`

- props 新增 `shared?: boolean`（默认 `false`）。
- 共享题编辑时，在现有顶部 `NOTICE` 下方加一条提示（`data-testid="paper-question-clone-notice"`，样式同 static-notice）：
  `本题被其它试卷引用，保存后将在本卷生成副本，原题不变`
  （非共享题不渲染；新建模式不渲染）。
- 编辑分支保存：把 `updateResearchQuestion(question!.id, body)` 改为 `updateResearchPaperQuestion(paperId, question!.id, body)`；成功处理不变（清 `sessionUrlsRef`、`saved`、`onSaved()`）。
- 按钮文案、校验、dirty 判断、共享资料编辑（`PUT /api/research/materials`）均不变；不新增按钮、不弹二次确认。
- 新建模式仍调 `createResearchQuestion`，不变。

## 5. 边界与校验汇总

- **未登录/非教研**：401/1003、403/1005（沿用 guard 测试）。
- **并发**：
  - 两个卷同时编辑同一共享题 → 各自克隆互不影响（各自锁自己的 `exam_papers` 行；题目行本身只读复制）。
  - 同一卷并发编辑同一题 → 后到者等锁；若前一笔已把本卷关联切到副本，则后到者按原 `question_id` 查不到关联 → 404「题目不在本卷」（前端刷新后重试）。
- **`content_hash`**：副本写 NULL，不重算；唯一索引不冲突。
- **图片**：差集只算「本次保存从副本/原题上移除的 URL」；原题仍引用旧图时，`cleanupUnreferenced` 全局引用检查命中 → 跳过不删。副本引用的图同样受全局检查保护。
- **删除副本**：走现有 `DELETE /api/research/papers/{paperId}/questions/{questionId}`；副本仅属本卷且无 8 张阻塞表引用时物理删除，原题不动；共享资料文档不受影响。
- **`in_exam` / 题号 / 分组**：切关联时原值保留，不重算不重排。
- **学生数据**：副本无历史作答/错题/掌握度；原题数据不动。本卷已有 `exam_answers` 仍按旧 `question_id` 保留，切关联后新会话用副本 id。
- **共享资料**：`material_url` 复制同一文档引用；修改文档正文仍是独立能力（`PUT /api/research/materials`，`edit_material_cli` 会同步同卷共享旧 URL 的题）——本次不复制/不拆分共享文档。
- **语文作文等特殊规则**：副本不重算 `in_exam`。
- **模型标签**：未改标签时副本复制原 `source='llm'` 行及 `model_tagged_at/model_tag_source`，自动打标增量行为与原来一致；人工改过则写 `source='manual'` 并锁人工决定。
- **回滚**：克隆、UPDATE、标签复制、override 复制、关联切换、审计全部同一事务；任一步失败整笔回滚，原题/副本/关联均不落库。
- **文档**：
  - `docs/API接口与数据流设计文档.md`：§4.31 端点清单表加本端点；§2 详情响应补 `shared`；在 §2.4 之后加 §2.5 端点级说明；版本历史加 `v4.72`。
  - `docs/api/openapi.yaml`：`/research/papers/{paperId}/questions/{questionId}` 下补 `put`（requestBody 复用 `UpdateQuestionBody`，响应新 schema `UpdatePaperQuestionResult`），`ResearchQuestionDetail` 补 `shared`。
  - `docs/ai-core-changelog.md`：记录本次改动。

## 6. 测试

### 后端

- `research-questions.repo.test.ts`：`updateQuestionInPaperWithAudit`
  - 共享分支：INSERT SELECT 复制字段且 `content_hash` 为 NULL；UPDATE 副本变更；标签复制/新写分支；override 复制；`UPDATE paper_questions` 仅切 `question_id`；审计 `target_id=副本id` 且 `after_json.clonedFromQuestionId=旧id`；不更新 `question_count`。
  - 独占分支：原地 UPDATE + 审计 `target_id=旧id` 且无 `clonedFromQuestionId`；不产生副本。
  - 试卷不存在 / 关联不存在 → `paper_not_found` / `link_not_found`；异常回滚。
- `research-paper-questions.service.test.ts`：`update` 共享/独占透传与返回形状、无变更 400、知识点/模型校验、图片差集与清理失败吞掉、404 映射。
- `research-paper-questions.controller.test.ts`：`PUT :questionId` 路由、参数、角色守卫、zod 错误 400/1001。
- `research-papers.service.test.ts` / `research-papers.repo.test.ts`：详情题的 `shared` 标记（被其它卷关联 true / 仅本卷 false）。
- `research-questions.service.test.ts`：重构后现有 `PATCH` 行为测试保持全绿（回归钉子）。

### 前端

- `apps/web/src/services/api.test.ts`：`updateResearchPaperQuestion` 的 URL/method/body 断言。
- `ResearchQuestionEditDrawer.test.tsx`：
  - `shared=true` 时显示提示；`shared=false`/未传时不显示；
  - 编辑保存调 `updateResearchPaperQuestion(paperId, questionId, body)` 而非 `updateResearchQuestion`；
  - 现有新建/编辑用例同步 mock 新函数。
- `ResearchPaperDetailPage.test.tsx`：编辑共享题时传给抽屉 `shared=true`（非共享 false）。

### 文档与全量验证

- `cd apps/server && npm test && npm run build`
- `cd apps/web && npm test && npm run build && npm run lint`

## 7. 不在本次范围

- 共享资料文档的副本化（给某卷单独一份 `material_url`）。
- 保留「同时修改原题（影响 N 份试卷）」的勾选入口。
- 引用时即复制（引用仍为共享关联）。
- 副本与原题的血缘表/字段（溯源仅审计 `after_json.clonedFromQuestionId`）。
- 改题号/分组/难度/分值/`in_exam`。
- 迁移或清理原题上的学生历史数据。
