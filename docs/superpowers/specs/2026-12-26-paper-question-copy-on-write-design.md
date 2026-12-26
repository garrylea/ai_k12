# 教研试卷引入题的写时复制编辑 — 设计 spec

日期：2026-12-26 ｜ 状态：已与用户对齐（保存时自动复制、不保留「同时改原题」入口）；v2 按评审修正管线重导保护、共享资料顺序、图片清理与恢复路径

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
| 「共享题」判定 | 事务内**锁定读** `paper_questions` 中存在 `question_id = ? AND paper_id <> 本卷` 的行 → 共享题 → 写时复制；否则本卷独占 → 原地更新 |
| 复制时机 | 保存时克隆，不是引用时复制；引用仍保持共享关联，不增加题量 |
| 副本字段 | 复制 `questions` 内容与元信息（含 `group_id`/`group_order`/`sub_no`/`difficulty`/`full_score`/`material_text`/`material_url`/`is_active`/`model_tagged_at`/`model_tag_source`）；**`content_hash = NULL`**（唯一索引，与新建口径一致）；**`source` / `source_year` / `grade_band` 写本卷试卷的值**（与新建题目同口径：`source=本卷标题`、`source_year=本卷年份`、`grade_band=本卷学段`）——保证管线重导时 `same_paper` 命中且保留副本，血缘靠审计 `clonedFromQuestionId`；**克隆时 `answer_verified` 固定写 `1`**（见下「管线重导保护」） |
| 管线重导保护 | 副本 `source=本卷标题` → `db_loader` 按 `(paper_id, group_order, sub_no)` 查到副本且 `same_paper=True`；副本 `content_hash=NULL` 与重导 `chash` 不等，但 `answer_verified=1` 命中「保留人工核验内容不覆盖」分支 → **不摘本卷关联、不把原题挂回本卷**（会打印一条 WARN，属预期噪声） |
| `answer_verified` 口径 | 克隆固定写 `1`（无论本次改没改 `answer`）。原因：`answer_verified` 在 server/web 没有任何判题或展示逻辑读取（已全仓核对），只被 `db_loader` 当「人工核验内容不被覆盖」的开关；若按「改题干/选项置 0」处理，重导会走 `_reusable_question(chash)` 命中原始题 → 删除副本关联、把原题挂回本卷，高危问题回归。独占题原地更新仍沿用现有口径（仅改 `answer` 时置 1） |
| 标签复制 | 本次没改知识点/模型标签 → 原样复制关联行（含 `source`/`confidence`/`reason`；知识点含 `weight`）；本次改了 → 在副本上写提交值（知识点 `role='primary'`；模型 `source='manual'`、`confidence=1.00`、`reason='人工标注'`，并置 `model_tagged_at` + `model_tag_source='manual'`） |
| 语文板块 override | `question_section_override` 有行则复制到副本 |
| 题级提示缓存 | `question_hints` 不复制（按 `question_id` 的缓存，副本重新生成） |
| 本卷关联 | `UPDATE paper_questions SET question_id = 副本id WHERE paper_id = ? AND question_id = 旧id`，`question_no / group_id / group_order / in_exam` 原样保留（题号不变、不重排） |
| 原题 | 不做任何修改（字段、标签、override、其它卷关联）——「原题不变」在编辑抽屉两条保存路径（题目保存 / 共享资料保存）上都成立 |
| 学生数据 | 全部按 `question_id` 挂：副本是新 id，无历史作答/错题/掌握度/历史会话；原题数据不动（本卷已有历史 `exam_answers` 仍指向原题） |
| 共享资料 | 抽屉对 `shared=true` 保存共享资料时**先调 fork 端点克隆**，再以 `paperId=本卷` 调 `PUT /api/research/materials`。克隆后 `edit_material_cli` 的 cohort（`JOIN paper_questions WHERE pq.paper_id=本卷`）只含副本 → `doc_key` 带本卷 `paper_scope`，生成**新文档**，原卷题与原文档都不动。**不能先改资料再保存题目**：原题还挂在本卷时 cohort 会更新原题 `material_url/content_hash` 并 `_unmark_publish_for_source(原卷source)` |
| 图片 | 副本与原题共用 `/uploads/research/` URL；`cleanupUnreferenced` 全局检查**本次补上 `material_text`**（现有 SQL 只查五列，会误删原题私有资料里的图）；原题仍引用旧图时命中跳过不删 |
| 审计 | 复用 `question.update` 动作：`target_type='question'`、`target_id=副本id`（独占时为原 id）、`paper_id=本卷`、`before_json`=原题旧值（只含变更字段；fork 时为 `{}`）、`after_json`=新值并**额外带 `clonedFromQuestionId: 旧id`**（独占时无此键）；不新增审计 action，审计页不改 |
| 详情接口 | 每道题新增 `shared: boolean` |
| 404 恢复 | 保存命中 404（关联已被并发切走/题目被删）时抽屉 toast 提示并触发 `onStale`（父页关抽屉 + 重拉列表），不停在 error 态让用户重复撞 404 |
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
   - `changed`：仅保留与旧值不同的字段（`options` 序列化后比较、`null` 落 SQL NULL；`materialText` 空白落 NULL）；`markVerified` 只用于独占原地分支；
   - `knowledgePointIds`：去重、1–3 个、校验属于**本题学科**；与旧值不同才记 `kpChanged`；
   - `modelTags`：仅数学；`normalizeManualModelTags`；与旧值不同才记 `modelChanged`；
   - 无任何变更 → 400/1001「无变更字段」；
   - 计算 `removedUrls` = 旧（五字段 + 私有资料）research 图 URL − 新 URL；
   - 构建 `beforeJson` / `afterJson`（只含变更字段；`options` 记解析后数组/null；`knowledgePointIds` / `modelTags` 记数组）。
3. 调用仓储事务方法 `updateQuestionInPaperWithAudit(input)`：
   - 锁 `exam_papers` 行并取本卷来源字段：`SELECT id, title, year, grade_band FROM exam_papers WHERE id = ? FOR UPDATE`，不存在 → `paper_not_found`（404「试卷不存在」）；
   - 锁本卷关联行：`SELECT pq.question_no FROM paper_questions pq JOIN questions q ON q.id = pq.question_id WHERE pq.paper_id = ? AND pq.question_id = ? FOR UPDATE`，不存在 → `link_not_found`（404「题目不在本卷」）。**注意**：InnoDB 该 `JOIN ... FOR UPDATE` 会同时锁住命中的 `questions` 行，跨卷编辑同一共享题在此串行（结果仍正确，见 §5 并发）；
   - 共享判定（**锁定读**，与上面的锁定读同事务、看最新已提交数据）：`SELECT 1 FROM paper_questions WHERE question_id = ? AND paper_id <> ? LIMIT 1 FOR UPDATE`；
   - **共享分支（写时复制）**：
     1. 克隆：

        ```sql
        INSERT INTO questions
          (subject_id, group_id, group_order, sub_no, type, difficulty, full_score,
           content, options, answer, explanation, approach, material_text, material_url,
           grade_band, source, source_year, content_hash, answer_verified, is_active,
           model_tagged_at, model_tag_source)
        SELECT subject_id, group_id, group_order, sub_no, type, difficulty, full_score,
               content, options, answer, explanation, approach, material_text, material_url,
               ?, ?, ?, NULL, 1, is_active, model_tagged_at, model_tag_source
          FROM questions WHERE id = ?
        ```

        参数依次为本卷 `grade_band`、本卷 `title`、本卷 `year`、旧 `question_id`。**断言 `insertId > 0`（受影响行数 = 1）**，否则回滚返回 `{ ok: false, reason: 'question_not_found' }` → 404「题目不存在」（防并发删题时 `insertId=0` 后 `SET question_id=0` 撞 FK 变 500）；
     2. 有正文字段变更时：`UPDATE questions SET <changed> WHERE id = newId`（副本 `answer_verified` 已是 `1`，不再拼该列）；
     3. 知识点：`kpChanged` → 在 `newId` 写新值（`(question_id, knowledge_point_id, role) VALUES (newId, ?, 'primary')`，`weight` 走默认）；否则 `INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role, weight) SELECT newId, knowledge_point_id, role, weight FROM question_knowledge_points WHERE question_id = 旧id`；
     4. 模型标签：`modelChanged` → 在 `newId` 写提交值（`source='manual'`、`confidence=1.00`、`reason='人工标注'`）并 `UPDATE questions SET model_tagged_at=CURRENT_TIMESTAMP(3), model_tag_source='manual', updated_at=updated_at WHERE id=newId`；否则 `INSERT INTO question_model_tags (question_id, category, category_name, model, model_name, confidence, reason, source) SELECT newId, category, category_name, model, model_name, confidence, reason, source FROM question_model_tags WHERE question_id = 旧id`；
     5. 板块 override：`INSERT INTO question_section_override (question_id, category) SELECT newId, category FROM question_section_override WHERE question_id = 旧id`（旧题无行则 0 行）；
     6. 切换本卷关联：`UPDATE paper_questions SET question_id = newId WHERE paper_id = ? AND question_id = 旧id`（**只改 `question_id`**，题号/分组/`in_exam` 不动；`(paper_id, question_id)` 为 PK，一题一卷最多一行）；
     7. 同连接写审计：`action='question.update'`, `target_type='question'`, `target_id=newId`, `paper_id=paperId`, `before_json`, `after_json={...afterJson, clonedFromQuestionId: 旧id}`, `note`；
     8. `exam_papers.question_count` 不变（关联行数未变，不更新）；
     - 提交，返回 `{ ok: true, questionId: newId, cloned: true }`。
   - **独占分支**：与现有 `updateWithAudit` 相同——`UPDATE questions SET <changed>[, answer_verified = 1] WHERE id = 旧id`（`answer_verified = 1` 仅在本次改了 `answer` 时拼，仍是 SQL 字面量）、按需整体替换知识点/模型标签、同连接写审计（`target_id=旧id`, `paper_id=paperId`，`after_json` 无 `clonedFromQuestionId`）、提交，返回 `{ ok: true, questionId: 旧id, cloned: false }`。
   - 任一环节失败整笔回滚；rollback 失败不盖原始错误；连接必释放。
4. commit 之后：`removedUrls` 非空则 `images.cleanupUnreferenced(removedUrls, actor)`，失败只 `logger.warn`（`deletedImages=0`），不回滚。
5. 返回：

   ```ts
   {
     questionId: number;       // 共享=副本 id；独占=原题 id
     cloned: boolean;
     question: {               // 形状同 PATCH /api/research/questions/:id 的 question
       id: questionId;
       answerVerified: boolean; // 共享恒为 true（副本 answer_verified=1）；独占=本次改 answer 或旧值
       // + 本次变更字段新值、knowledgePointIds?、modelTags?
     };
     changedFields: string[];
     deletedImages: number;
   }
   ```

**错误**：1001（入参/无变更字段/知识点/模型标签/approach 相对路径图）、1003、1005、404（题目不存在 / 试卷不存在 / 题目不在本卷）。

**审计**：不新增 action 枚举；`ResearchAuditController` 与 `ResearchAuditPage` 不改。通过 `after_json.clonedFromQuestionId` 可追溯副本来源。

### 3.3 新增 `POST /api/research/papers/{paperId}/questions/{questionId}/fork`（纯克隆，无字段变更）— 201

用途：编辑抽屉在 `shared=true` 保存**共享资料**前先调本端点生成本卷副本（无字段变更；否则没有合法入口先克隆，且 `PUT` 要求「至少有一处变更」）。挂同一 controller，`@Post(':questionId/fork')`。无请求体。

**逐步逻辑（service：`ResearchPaperQuestionsService.fork`）**

1. 校验 `paperId`、`questionId` 正整数 → 1001。
2. 仓储事务方法 `forkQuestionInPaper(paperId, questionId, actor)`：
   - 锁 `exam_papers` 行并取 `title/year/grade_band`（不存在 → `paper_not_found` → 404「试卷不存在」）；
   - 锁本卷关联行 `paper_questions JOIN questions ... FOR UPDATE`（不存在 → `link_not_found` → 404「题目不在本卷」）；
   - 共享判定锁定读（同 §3.2）；
   - **非共享**：不写任何数据，commit 返回 `{ questionId: 旧id, cloned: false }`（幂等兜底：抽屉状态过期再点保存资料不会重复克隆）；
   - **共享**：复用 §3.2 共享分支的克隆步骤 1/3/4/5/6（`INSERT ... SELECT` 同上，`answer_verified=1`、`content_hash=NULL`、`source/source_year/grade_band` 取本卷；复制知识点含 `weight`、模型标签、override；切本卷关联），不执行「变更字段 UPDATE」；同连接写审计 `action='question.update'`, `target_type='question'`, `target_id=副本id`, `paper_id=paperId`, `before_json={}`, `after_json={clonedFromQuestionId: 旧id}`, `note=null`；commit 返回 `{ questionId: 副本id, cloned: true }`。`insertId <= 0` → `question_not_found` → 404「题目不存在」。
3. 返回 `{ questionId: number, cloned: boolean }`。错误：1001、1003、1005、404。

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

  export interface ForkResearchPaperQuestionResult {
    questionId: number;
    cloned: boolean;
  }

  export function forkResearchPaperQuestion(
    paperId: number,
    questionId: number,
  ): Promise<ForkResearchPaperQuestionResult> {
    return fetchApi(`/research/papers/${paperId}/questions/${questionId}/fork`, {
      method: 'POST',
    });
  }
  ```

- 现有 `updateResearchQuestion` 保留。

### 4.2 `ResearchPaperDetailPage`

- 编辑抽屉新增回调与传参：
  - `shared={editingQuestion.shared === true}`
  - `onQuestionForked={(newId) => { setEditingQuestion((prev) => (prev ? { ...prev, id: newId, shared: false } : prev)); load(); }}`
  - `onStale={() => { setEditingQuestion(null); load(); }}`
- `onMaterialSaved` 仍更新 `materialUrl` 并 `load()`。

### 4.3 `ResearchQuestionEditDrawer`

- props 新增：`shared?: boolean`、`onQuestionForked?: (newQuestionId: number) => void`、`onStale?: () => void`。
- 内部状态：
  - `const [activeQuestionId, setActiveQuestionId] = useState<number | null>(question?.id ?? null)`（编辑模式保存/fork 都用它，fork 后更新）；
  - `const [isShared, setIsShared] = useState(shared === true)`（初始来自 props，fork 后置 false，提示随即消失）。
- 共享题编辑时（`!isCreate && isShared`），在现有顶部 `NOTICE` 下方加一条提示（`data-testid="paper-question-clone-notice"`，样式同 static-notice）：
  `本题被其它试卷引用，保存后将在本卷生成副本，原题不变`
  （非共享题 / 新建模式不渲染）。
- 编辑分支保存：把 `updateResearchQuestion(question!.id, body)` 改为 `updateResearchPaperQuestion(paperId, activeQuestionId!, body)`；成功处理不变（清 `sessionUrlsRef`、`saved`、`onSaved()`）。
- **404 恢复**：编辑分支 catch 中，若 `err instanceof ApiError && err.status === 404`：`toast('error', err.message)` → `onStale?.()` → `return`（不设 `status='error'`、不留抽屉死循环）；其它错误保持现状（toast + `status='error'`）。
- **共享资料保存（`saveMaterial`）**：
  1. 现有 `confirmedSource` 检查不变；
  2. `if (isShared && activeQuestionId != null)` 先 `const res = await forkResearchPaperQuestion(paperId, activeQuestionId)`；若 `res.cloned`：`setActiveQuestionId(res.questionId)`、`setIsShared(false)`、`onQuestionForked?.(res.questionId)`；若 `res.cloned === false` 也同步 `setIsShared(false)`（幂等兜底）；
  3. 再按现有流程 `updateResearchMaterial({ url: materialUrl, content, paperId, confirmedSource: true, note })`（此时本卷关联已是副本，CLI 只改副本并生成带本卷 scope 的新文档）；
  4. fork 或材料保存失败：toast 错误、留在材料编辑态（草稿不丢）；若错误是 `ApiError.status === 404` → 额外 `onStale?.()`；
  5. fork 成功但材料保存失败时，抽屉已指向副本（`activeQuestionId` 与父页 `editingQuestion.id` 均已更新，且 `isShared=false`），重试只重跑材料保存、不会二次克隆。
- 按钮文案、校验、dirty 判断不变；不新增按钮、不弹二次确认。
- 新建模式仍调 `createResearchQuestion`，不变。

## 5. 边界与校验汇总

- **未登录/非教研**：401/1003、403/1005（沿用 guard 测试）。
- **管线重导（高危修正）**：副本 `source=本卷标题` / `source_year=本卷年份` / `grade_band=本卷学段`、`content_hash=NULL`、`answer_verified=1`。
  - 重导按 `(paper_id, group_order, sub_no)` 查到本卷槽位（副本）→ `same_paper`（`exist.source == q.source`）为真；
  - `old_hash(NULL) != chash`，但 `verified=1` → 走「保留人工核验内容不覆盖」分支：不改副本内容、不删副本关联、不会用 `_reusable_question(chash)` 把原题挂回本卷；只打印 WARN（可接受噪声）；
  - `_cleanup_orphan_questions(本卷source)` 删不到仍挂在本卷的副本；副本不会被摘成孤儿；
  - 独占分支 `source=本卷标题`、`content_hash` 保持管线原 hash（现有 `PATCH` 不动 `content_hash`），重导 `old_hash==chash`，内容不会被覆盖；
  - 若把克隆的 `answer_verified` 写 0（评审曾建议「改题干/选项置 0」）：`same_paper=True` 但 `verified=0` → 走 `other = _reusable_question(chash)` 命中原题 → 解绑副本、把原题挂回本卷，变形静默消失，高危问题回归。**故克隆必须写 1**；`answer_verified` 不被 server/web 判题或展示读取（已全仓核对），只作重导保护开关。
- **共享资料（中危修正）**：
  - 抽屉路径：`shared=true` 保存共享资料前先 fork（§3.3）→ 本卷关联切到副本 → `edit_material_cli` cohort（`JOIN paper_questions WHERE pq.paper_id=本卷`）只含副本；`paper_scope = 本卷 source_key` 与原卷不同 → `doc_key` 必定不同 → 写新文档；原卷题 `material_url/content_hash` 与旧文档文件都不动；`_unmark_publish_for_source` 只作用于副本的 `source=本卷标题`。
  - 顺序无关：先保存题目（已克隆）再改资料也安全；两条路径都先变成「本卷独占副本」再改文档。
  - 直接调 `PUT /api/research/materials`（带 `paperId=本卷`）绕过抽屉、且本卷仍挂着跨卷共享的原题时，仍会按旧语义更新本卷 cohort 里的原题——本 spec 只保证编辑抽屉路径；接口本身语义未改（`updateResearchMaterial` 不接收 questionId）。
- **图片（中危修正）**：
  - `ResearchImagesService.cleanupUnreferenced` 的 `questions` 引用检查 SQL **补上 `material_text`**：`WHERE content LIKE ? OR options LIKE ? OR answer LIKE ? OR explanation LIKE ? OR approach LIKE ? OR material_text LIKE ?`（6 个参数）；新增回归测试：图只嵌在私有资料里时，删其它题/副本不能删掉它还引用着的图；
  - 图片差集仍按「旧（五字段 + 私有资料）URL − 新 URL」计算；
  - 原题仍引用旧图时全局检查命中 → 跳过不删；副本与共享资料文档里的图同理。
- **并发**：
  - InnoDB `SELECT ... FROM paper_questions JOIN questions ... FOR UPDATE` 会同时锁 `questions` 行，因此两个卷同时编辑同一共享题会**串行**（不是互不影响）：A 先克隆并切走自己的关联；B 等锁后重新判定——原题只剩 B 自己挂着 → 属于独占 → 原地更新原题（结果正确：原题已归 B 独占）。共享判定使用 `FOR UPDATE` 锁定读，不会因 RR 快照把已提交的克隆误判成仍共享而多克隆一次。
  - 同一卷并发编辑同一题 → 后到者等锁；若前一笔已把本卷关联切到副本，则后到者按原 `question_id` 查不到关联 → 404「题目不在本卷」；前端按 §4.3 走 `onStale`（toast + 关抽屉 + 重拉列表），不再停在无法恢复的 error 态。
  - 克隆 `INSERT ... SELECT` 断言 `insertId > 0`，原题被并发删除时返回 404「题目不存在」而不是 500。
- **`content_hash`**：副本写 NULL，不重算；唯一索引不冲突。
- **删除副本**：走现有 `DELETE /api/research/papers/{paperId}/questions/{questionId}`；副本仅属本卷且无 8 张阻塞表引用时物理删除，原题不动；共享资料文档不受影响。
- **`in_exam` / 题号 / 分组**：切关联时原值保留，不重算不重排。
- **学生数据**：副本无历史作答/错题/掌握度；原题数据不动。本卷已有 `exam_answers` 仍按旧 `question_id` 保留，切关联后新会话用副本 id。
- **语文作文等特殊规则**：副本不重算 `in_exam`。
- **模型标签**：未改标签时副本复制原 `source='llm'` 行及 `model_tagged_at/model_tag_source`，自动打标增量行为与原来一致；人工改过则写 `source='manual'` 并锁人工决定。
- **知识点 `weight`**：复制时一并 `SELECT weight`（当前全仓无人读写该列，属保真）。
- **回滚**：克隆、UPDATE、标签复制、override 复制、关联切换、审计全部同一事务；任一步失败整笔回滚，原题/副本/关联均不落库。
- **文档**：
  - `docs/API接口与数据流设计文档.md`：§4.31 端点清单表加 `PUT` 与 `POST .../fork`；§2 详情响应补 `shared`；在 §4.31 内部块 §2.4 之后加 §2.5（PUT）与 §2.6（fork）——**注意是 §4.31 下的内部编号，别和全局 §2.5「文件上传约定」混淆**；版本历史加 `v4.72 | 2026-12-26`。
  - `docs/api/openapi.yaml`：`/research/papers/{paperId}/questions/{questionId}` 下补 `put`（requestBody 复用 `UpdateQuestionBody`，响应新 schema `UpdatePaperQuestionResult`）；新增 path `/research/papers/{paperId}/questions/{questionId}/fork` 的 `post`（201，响应 `ForkPaperQuestionResult`）；`ResearchQuestionDetail` 补 `shared`。
  - `docs/ai-core-changelog.md`：记录本次改动。

## 6. 测试

### 后端

- `research-questions.repo.test.ts`：`updateQuestionInPaperWithAudit` 与 `forkQuestionInPaper`
  - 共享分支：INSERT SELECT 的列清单/取值（`content_hash` NULL、`answer_verified` 字面量 1、`source/source_year/grade_band` 参数取本卷）；`insertId <= 0` → `question_not_found` 且不继续切关联；UPDATE 副本变更；标签复制（含 `weight` 复制）/新写分支；override 复制；`UPDATE paper_questions` 仅切 `question_id`；审计 `target_id=副本id` 且 `after_json.clonedFromQuestionId=旧id`；不更新 `question_count`；共享判定 SQL 带 `FOR UPDATE`。
  - 独占分支：原地 UPDATE + 审计 `target_id=旧id` 且无 `clonedFromQuestionId`；不产生副本。
  - fork：共享 → 克隆并返回 `{questionId: 副本id, cloned: true}`、审计 `before_json={}`；非共享 → 不写任何 SQL、返回 `{questionId: 旧id, cloned: false}`；试卷不存在/关联不存在/`question_not_found`；异常回滚。
  - 试卷不存在 / 关联不存在 → `paper_not_found` / `link_not_found`；异常回滚。
- `research-images.service.test.ts`：引用检查 SQL 含 `material_text LIKE ?`（6 个 like 参数）；图只出现在 `material_text` 时跳过不删。
- `research-paper-questions.service.test.ts`：`update` 共享/独占透传与返回形状、无变更 400、知识点/模型校验、图片差集与清理失败吞掉、404 映射；`fork` 透传与 404 映射。
- `research-paper-questions.controller.test.ts`：`PUT :questionId` 与 `POST :questionId/fork` 路由、参数、角色守卫、zod 错误 400/1001。
- `research-papers.service.test.ts` / `research-papers.repo.test.ts`：详情题的 `shared` 标记（被其它卷关联 true / 仅本卷 false）。
- `research-questions.service.test.ts`：重构后现有 `PATCH` 行为测试保持全绿（回归钉子）。
- `tools/data-refinery/tests/test_db_loader.py`：回归钉子——同卷同槽位存在副本行（`source=本卷标题`、`content_hash=NULL`、`answer_verified=1`、答案不同）重导时：不 `INSERT INTO questions` 新行、不 `DELETE FROM paper_questions` 解绑副本、不改副本内容、不把原题挂回本卷（只打印 WARN）。

### 前端

- `apps/web/src/services/api.test.ts`：`updateResearchPaperQuestion`（PUT `/research/papers/12/questions/34`）与 `forkResearchPaperQuestion`（POST `/research/papers/12/questions/34/fork`）的 URL/method/body 断言。
- `ResearchQuestionEditDrawer.test.tsx`：
  - `shared=true` 时显示提示；`shared=false`/未传时不显示；
  - 编辑保存调 `updateResearchPaperQuestion(paperId, questionId, body)` 而非 `updateResearchQuestion`；
  - 保存命中 404（ApiError status=404）→ 调 `onStale`、不设 `data-status="error"`；
  - 共享题保存共享资料：先调 `forkResearchPaperQuestion`，再调 `updateResearchMaterial`；fork 返回 `cloned:true` 后后续操作使用新 id、提示消失；
  - 现有新建/编辑用例同步 mock 新函数。
- `ResearchPaperDetailPage.test.tsx`：编辑共享题时传给抽屉 `shared=true`（非共享 false）；`onQuestionForked` / `onStale` 触发后抽屉关闭/编辑对象 id 更新并重拉。

### 文档与全量验证

- `cd apps/server && npm test && npm run build`
- `cd apps/web && npm test && npm run build && npm run lint`
- `cd tools/data-refinery && pytest tests/test_db_loader.py`（或全量 pytest 对应子集）

## 7. 不在本次范围

- 共享资料文档的副本体系重构（仅通过 fork-first 让抽屉路径生成新文档；`PUT /api/research/materials` 接口语义不变）。
- 保留「同时修改原题（影响 N 份试卷）」的勾选入口。
- 引用时即复制（引用仍为共享关联）。
- 副本与原题的血缘表/字段（溯源仅审计 `after_json.clonedFromQuestionId`）。
- 改题号/分组/难度/分值/`in_exam`。
- 迁移或清理原题上的学生历史数据。
