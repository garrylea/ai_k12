# 教研试卷引入题的写时复制编辑 — 设计 spec

日期：2026-12-26 ｜ 状态：已与用户对齐（保存时自动复制、不保留「同时改原题」入口）；v2 修正共享资料顺序、图片清理与恢复路径；v3 增加在途会话门禁、content_hash 重算、按 question_id 派生学生状态的边界；v4 按用户澄清收敛范围

> **2026-12-29 修订**：保存共享题改为弹窗二选一 ——「生成新题」（`sharedEditMode=clone`，即本文的写时复制）或「更新原题」（`sharedEditMode=update_original`，原地改原题、所有引用卷同步）。下文「不保留同时改原题入口」的决策作废，接口与前端口径以 `docs/API接口与数据流设计文档.md` §4.31 §2.5 为准。

**本次范围（硬约束）**：只改 `apps/server` + `apps/web`，**不改 `tools/data-refinery` 任何文件（含其 tests/）**。用户澄清的运维事实：一套试卷经 data-refinery 从 PDF **基本只导入一次**，导入有问题走手工调整，之后若无特殊情况不再重导；`apply_fixes` 手工调整路径亦不在考虑内。因此「管线重导会怎么处理副本」在本 spec 里**只作为假设记录**（§5），不为它设计保护机制、不加管线回归测试。需要管线算法时只**只读调用**它生成测试夹具。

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
| **在途会话门禁** | 共享题要改 `paper_questions.question_id` 前，事务内检查本卷是否存在**未交卷考试会话**（`exam_sessions.paper_id=? AND status='in_progress' AND deadline_at > NOW(3)`，已超时未收卷的不算在途）或**未完成分段练习**（`special_practice_sessions.paper_id=? AND completed_at IS NULL AND module IN (...paper_practice)`）；任一命中 → 回滚并返回 **409 / code 4202**：`本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试`。独占题原地更新不涉及题目 id，不受此门禁影响。`PUT` 与 `fork` 共用 |
| 复制时机 | 保存时克隆，不是引用时复制；引用仍保持共享关联，不增加题量 |
| 副本字段 | 复制 `questions` 内容与元信息（含 `group_id`/`group_order`/`sub_no`/`difficulty`/`full_score`/`material_text`/`material_url`/`is_active`/`model_tagged_at`/`model_tag_source`）；**`source` / `source_year` / `grade_band` 写本卷试卷的值**（`source=本卷标题`、`source_year=本卷年份`、`grade_band=本卷学段`）；**`answer_verified` 固定写 `1`**；**`content_hash` 按 `db_loader.py::content_hash` 同算法重算**（见下）；本次变更写在副本上 |
| **content_hash 重算** | 新增 TS `computeQuestionContentHash(content, options, materialText, materialUrl)` 对齐 `db_loader.py::content_hash`（归一题干 + `\x1f` + options 签名 + `\x1fmat:` + 材料指纹，SHA-256；差异点：options 签名按 Python `json.dumps(ensure_ascii=False)` 的分隔格式，材料指纹按码点切片）。克隆时用**最终值**（旧行 + 本次变更）重算；事务内先 `SELECT 1 FROM questions WHERE content_hash=? LIMIT 1` 命中 → 改存 NULL 并 `logger.warn`；INSERT 仍捕获 `ER_DUP_ENTRY` → 改存 NULL 重试一次并 warn。hash 冲突只剩「新内容与某一已有题完全相同」（如仅改答案/标签）的情形，此时退 NULL |
| 副本 `source` 口径 | `source=本卷标题` / `source_year=本卷年份` / `grade_band=本卷学段`（**无论在哪一卷编辑**）。理由：副本只属本卷，来源展示与按 source 的题库扫描都应归本卷，而不是继续挂着原卷标题。**不是**为了防管线重导（见 §5「管线重导：假设记录」） |
| `answer_verified` 口径 | 克隆固定写 `1`（无论本次改没改 `answer`）：副本是教研人工产物，语义上就是「已人工核验」。该列在 server/web 无判题/展示逻辑读取（已全仓核对）。独占题原地更新仍沿用现有口径（仅改 `answer` 时置 1）。「改了题干没改答案」的风险由编辑抽屉现有提示/校验承担，不靠把该列留 0 |
| **学生屏蔽继承** | 克隆时把 `student_hidden_questions` 里旧题的记录复制到副本：`INSERT IGNORE INTO student_hidden_questions (student_id, subject_id, question_id) SELECT student_id, subject_id, 新id FROM student_hidden_questions WHERE question_id = 旧id`（防「不再展示」被副本身份绕过） |
| 标签复制 | 本次没改知识点/模型标签 → 原样复制关联行（含 `source`/`confidence`/`reason`；知识点含 `weight`）；本次改了 → 在副本上写提交值（知识点 `role='primary'`；模型 `source='manual'`、`confidence=1.00`、`reason='人工标注'`，并置 `model_tagged_at` + `model_tag_source='manual'`） |
| 语文板块 override | `question_section_override` 有行则复制到副本 |
| 题级提示缓存 | `question_hints` 不复制（按 `question_id` 的缓存，副本重新生成） |
| 本卷关联 | `UPDATE paper_questions SET question_id = 副本id WHERE paper_id = ? AND question_id = 旧id`，`question_no / group_id / group_order / in_exam` 原样保留（题号不变、不重排） |
| 原题 | 不做任何修改（字段、标签、override、其它卷关联）——「原题不变」在编辑抽屉两条保存路径（题目保存 / 共享资料保存）上都成立 |
| 学生数据 | 按 `question_id` 派生的学生状态**不继承**（副本是新题身份）：无历史作答/错题/已做判定/精选题单门槛；掌握度按知识点连续（副本复制了知识点关联）。屏蔽记录按上一行复制。详见 §5「按 question_id 派生的学生状态」 |
| 共享资料 | 抽屉保存共享资料前，先把**本卷共用同一 `material_url` 且自身 `shared=true` 的题（含当前编辑这道）逐个 fork**（各自受在途会话门禁约束），再以 `paperId=本卷` 调 `PUT /api/research/materials`。**只 fork 共享的那些**：本卷独占的兄弟题保持原地跟着改，与抽屉现有「与第 X、Y 题共享，保存将同时影响 N+1 题」语义一致，也不无谓重置它们的学生状态。全部 fork 成功后 cohort（`JOIN paper_questions WHERE pq.paper_id=本卷`）里已无跨卷共享行 → `doc_key` 带本卷 `paper_scope` 生成**新文档**，原卷题与原文档都不动。**任一 fork 失败即中止、不调材料接口**（已 fork 的副本留着无害，重试时 fork 返回 `cloned:false` 幂等兜底）。**不能先改资料再保存题目**：跨卷共享的原题还挂在本卷时，cohort 会更新它的 `material_url/content_hash` 并 `_unmark_publish_for_source(原卷source)` |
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
   - 锁本卷关联行并取旧题重算 hash 所需字段：`SELECT pq.question_no, q.content, q.options, q.material_text, q.material_url FROM paper_questions pq JOIN questions q ON q.id = pq.question_id WHERE pq.paper_id = ? AND pq.question_id = ? FOR UPDATE`，不存在 → `link_not_found`（404「题目不在本卷」）。**注意**：InnoDB 该 `JOIN ... FOR UPDATE` 会同时锁住命中的 `questions` 行，跨卷编辑同一共享题在此串行（结果仍正确，见 §5「并发」）；
   - 共享判定（**锁定读**）：`SELECT 1 FROM paper_questions WHERE question_id = ? AND paper_id <> ? LIMIT 1 FOR UPDATE`；
   - **共享分支（写时复制）**：
     1. **在途会话门禁**：`SELECT 1 FROM exam_sessions WHERE paper_id = ? AND status = 'in_progress' AND deadline_at > NOW(3) LIMIT 1` 或 `SELECT 1 FROM special_practice_sessions WHERE paper_id = ? AND completed_at IS NULL AND module IN ('math_paper_practice','chinese_paper_practice','physics_paper_practice','politics_paper_practice') LIMIT 1` 命中 → 回滚，返回 `{ ok: false, reason: 'in_flight_sessions' }`（service → 409/4202，文案见 §2）；未命中继续；
     2. **重算 `content_hash`**：用最终值（`changed` 覆盖到旧行字段：`content`、`options`、`material_text`；`material_url` 取旧行），调 `computeQuestionContentHash`；事务内 `SELECT 1 FROM questions WHERE content_hash = ? LIMIT 1` 命中 → `content_hash` 取 NULL 并 `logger.warn`；
     3. 克隆：

        ```sql
        INSERT INTO questions
          (subject_id, group_id, group_order, sub_no, type, difficulty, full_score,
           content, options, answer, explanation, approach, material_text, material_url,
           grade_band, source, source_year, content_hash, answer_verified, is_active,
           model_tagged_at, model_tag_source)
        SELECT subject_id, group_id, group_order, sub_no, type, difficulty, full_score,
               content, options, answer, explanation, approach, material_text, material_url,
               ?, ?, ?, ?, 1, is_active, model_tagged_at, model_tag_source
          FROM questions WHERE id = ?
        ```

        参数依次为本卷 `grade_band`、本卷 `title`、本卷 `year`、上一步算出的 `content_hash`（可为 NULL）、旧 `question_id`。`answer_verified` 为字面量 `1`。**断言 `insertId > 0`（受影响行数 = 1）**，否则回滚返回 `{ ok: false, reason: 'question_not_found' }` → 404「题目不存在」；若 INSERT 抛 `ER_DUP_ENTRY`（`uniq_q_content_hash` 并发撞车）→ 以 `content_hash=NULL` 重试同一条 INSERT 一次并 `logger.warn`，再判 `insertId > 0`；
     4. 有正文字段变更时：`UPDATE questions SET <changed> WHERE id = newId`（副本 `answer_verified` 已是 `1`，不再拼该列）；
     5. 知识点：`kpChanged` → 在 `newId` 写新值（`(question_id, knowledge_point_id, role) VALUES (newId, ?, 'primary')`，`weight` 走默认）；否则 `INSERT INTO question_knowledge_points (question_id, knowledge_point_id, role, weight) SELECT newId, knowledge_point_id, role, weight FROM question_knowledge_points WHERE question_id = 旧id`；
     6. 模型标签：`modelChanged` → 在 `newId` 写提交值（`source='manual'`、`confidence=1.00`、`reason='人工标注'`）并 `UPDATE questions SET model_tagged_at=CURRENT_TIMESTAMP(3), model_tag_source='manual', updated_at=updated_at WHERE id=newId`；否则 `INSERT INTO question_model_tags (question_id, category, category_name, model, model_name, confidence, reason, source) SELECT newId, category, category_name, model, model_name, confidence, reason, source FROM question_model_tags WHERE question_id = 旧id`；
     7. 板块 override：`INSERT INTO question_section_override (question_id, category) SELECT newId, category FROM question_section_override WHERE question_id = 旧id`（旧题无行则 0 行）；
     8. 学生屏蔽继承：`INSERT IGNORE INTO student_hidden_questions (student_id, subject_id, question_id) SELECT student_id, subject_id, newId FROM student_hidden_questions WHERE question_id = 旧id`；
     9. 切换本卷关联：`UPDATE paper_questions SET question_id = newId WHERE paper_id = ? AND question_id = 旧id`（**只改 `question_id`**，题号/分组/`in_exam` 不动；`(paper_id, question_id)` 为 PK，一题一卷最多一行）；
     10. 同连接写审计：`action='question.update'`, `target_type='question'`, `target_id=newId`, `paper_id=paperId`, `before_json`, `after_json={...afterJson, clonedFromQuestionId: 旧id}`, `note`；
     11. `exam_papers.question_count` 不变（关联行数未变，不更新）；
     - 提交，返回 `{ ok: true, questionId: newId, cloned: true }`。
   - **独占分支**：与现有 `updateWithAudit` 相同——`UPDATE questions SET <changed>[, answer_verified = 1] WHERE id = 旧id`（`answer_verified = 1` 仅在本次改了 `answer` 时拼，仍是 SQL 字面量）、按需整体替换知识点/模型标签、同连接写审计（`target_id=旧id`, `paper_id=paperId`，`after_json` 无 `clonedFromQuestionId`）、提交，返回 `{ ok: true, questionId: 旧id, cloned: false }`。不查在途会话、不重算 `content_hash`。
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

**错误**：1001（入参/无变更字段/知识点/模型标签/approach 相对路径图）、1003、1005、404（题目不存在 / 试卷不存在 / 题目不在本卷）、**409/4202（在途会话门禁）**。

**审计**：不新增 action 枚举；`ResearchAuditController` 与 `ResearchAuditPage` 不改。通过 `after_json.clonedFromQuestionId` 可追溯副本来源。

### 3.3 新增 `POST /api/research/papers/{paperId}/questions/{questionId}/fork`（纯克隆，无字段变更）— 201

用途：编辑抽屉在 `shared=true` 保存**共享资料**前先调本端点生成本卷副本（无字段变更；否则没有合法入口先克隆，且 `PUT` 要求「至少有一处变更」）。挂同一 controller，`@Post(':questionId/fork')`。无请求体。

**端点本身仍是单题、幂等**：共享资料的「同卷共用一篇文章的兄弟题」由**前端循环调用**本端点逐个 fork（见 §4.3），后端不提供批量 fork、也不在单题 fork 里连带克隆兄弟题。每个调用各自独立事务；中途失败时已成功的副本保留（无害：它们已是本卷独占，重试时走非共享分支返回 `cloned:false`），由前端决定是否继续（本次约定：中止，不调材料接口）。

**逐步逻辑（service：`ResearchPaperQuestionsService.fork`）**

1. 校验 `paperId`、`questionId` 正整数 → 1001。
2. 仓储事务方法 `forkQuestionInPaper(paperId, questionId, actor)`：
   - 锁 `exam_papers` 行并取 `title/year/grade_band`（不存在 → `paper_not_found` → 404「试卷不存在」）；
   - 锁本卷关联行并取 `content/options/material_text/material_url`（不存在 → `link_not_found` → 404「题目不在本卷」）；
   - 共享判定锁定读（同 §3.2）；
   - **非共享**：不写任何数据，commit 返回 `{ questionId: 旧id, cloned: false }`（幂等兜底：抽屉状态过期再点保存资料不会重复克隆）；
   - **共享**：跑 §3.2 共享分支的「在途会话门禁 → 重算 `content_hash`（旧行当前值；冲突退 NULL + warn / `ER_DUP_ENTRY` 重试一次）→ 克隆（`answer_verified=1`、`source/source_year/grade_band` 取本卷）→ 复制知识点（含 `weight`）/模型标签/override/学生屏蔽 → 切本卷关联」，不执行「变更字段 UPDATE」；同连接写审计 `action='question.update'`, `target_type='question'`, `target_id=副本id`, `paper_id=paperId`, `before_json={}`, `after_json={clonedFromQuestionId: 旧id}`, `note=null`；commit 返回 `{ questionId: 副本id, cloned: true }`。`insertId <= 0` → `question_not_found` → 404「题目不存在」；在途会话命中 → `in_flight_sessions` → 409/4202。
3. 返回 `{ questionId: number, cloned: boolean }`。错误：1001、1003、1005、404、409/4202。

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
  - `materialCohortSharedIds`：**本卷共用同一共享资料、且自身跨卷共享的其它题 id**（不含当前编辑这道，它由抽屉自己 fork）。由现有 `sharedWith` 的同源过滤加上 `shared` 与 `id` 得到：

    ```ts
    const materialCohortSharedIds = (data?.questions ?? [])
      .filter((x) => editingQuestion.materialUrl
        && x.materialUrl === editingQuestion.materialUrl
        && x.id !== editingQuestion.id
        && x.shared === true)
      .map((x) => x.id);
    ```

    `editingQuestion.materialUrl` 为空时是 `[]`。现有 `sharedWith`（题号数组，用于「将一并影响 N+1 题」提示）保持不变。
- `onMaterialSaved` 仍更新 `materialUrl` 并 `load()`。

### 4.3 `ResearchQuestionEditDrawer`

- props 新增：`shared?: boolean`、`onQuestionForked?: (newQuestionId: number) => void`、`onStale?: () => void`、`materialCohortSharedIds?: number[]`（默认 `[]`）。
- 内部状态：
  - `const [activeQuestionId, setActiveQuestionId] = useState<number | null>(question?.id ?? null)`（编辑模式保存/fork 都用它，fork 后更新）；
  - `const [isShared, setIsShared] = useState(shared === true)`（初始来自 props，fork 后置 false，提示随即消失）。
- 共享题编辑时（`!isCreate && isShared`），在现有顶部 `NOTICE` 下方加一条提示（`data-testid="paper-question-clone-notice"`，样式同 static-notice）：
  `本题被其它试卷引用，保存后将在本卷生成副本，原题不变`
  （非共享题 / 新建模式不渲染）。
- 编辑分支保存：把 `updateResearchQuestion(question!.id, body)` 改为 `updateResearchPaperQuestion(paperId, activeQuestionId!, body)`；成功处理不变（清 `sessionUrlsRef`、`saved`、`onSaved()`）。
- **404 恢复**：编辑分支 catch 中，若 `err instanceof ApiError && err.status === 404`：`toast('error', err.message)` → `onStale?.()` → `return`（不设 `status='error'`、不留抽屉死循环）；其它错误保持现状（toast + `status='error'`）；**409/4202（在途会话门禁）走普通错误分支**——toast 显示后端文案、抽屉保留、`status='error'` 时保存按钮仍可重试（`saveDisabled` 只看 dirty/confirmedSource/uploadCount/busy/closing，`error` 不在 busy 内），学生交卷/完成后再次点保存即可。
- **共享资料保存（`saveMaterial`）**：
  1. 现有 `confirmedSource` 检查不变；
  2. 算出本次要 fork 的集合（去重，**当前题排第一**）：`[...(isShared && activeQuestionId != null ? [activeQuestionId] : []), ...materialCohortSharedIds]`。注意**即使当前题不共享也要跑**——兄弟题里可能有跨卷共享的；集合为空则直接跳到第 4 步；
  3. **顺序逐个** `await forkResearchPaperQuestion(paperId, id)`：
     - 当前题：`res.cloned` → `setActiveQuestionId(res.questionId)`、`setIsShared(false)`、`onQuestionForked?.(res.questionId)`；`res.cloned === false` 也 `setIsShared(false)`（幂等兜底）；
     - 兄弟题：成功即可，不改抽屉状态（它们的 id 与抽屉无关）；
     - **任一抛错 → 立即中止，不继续 fork、不调材料接口**，走第 5 步错误处理；
  4. 全部 fork 成功后再按现有流程 `updateResearchMaterial({ url: materialUrl, content, paperId, confirmedSource: true, note })`（此时本卷 cohort 里已无跨卷共享行，CLI 只改本卷独占副本/兄弟题并生成带本卷 scope 的新文档）；
  5. fork 或材料保存失败：toast 错误、留在材料编辑态（草稿不丢）；若错误是 `ApiError.status === 404` → 额外 `onStale?.()`；409/4202 显示后端文案、留编辑态可重试；
  6. **部分 fork 成功后失败**：已 fork 的副本保留（它们已是本卷独占），抽屉若已指向副本则 `activeQuestionId`/父页 `editingQuestion.id` 均已更新且 `isShared=false`。重试时对这些 id 再调 fork 会走非共享分支返回 `cloned:false`，**不会二次克隆**；父页列表此时可能仍把兄弟题标为 `shared`，重试会再 fork 一次同样幂等无害。材料保存成功后现有 `onMaterialSaved` 会 `load()`，列表与 `materialCohortSharedIds` 随之刷新为空。
- 按钮文案、校验、dirty 判断不变；不新增按钮、不弹二次确认。
- 新建模式仍调 `createResearchQuestion`，不变。

## 5. 边界与校验汇总

- **未登录/非教研**：401/1003、403/1005（沿用 guard 测试）。
- **在途会话门禁（P0）**：
  - 命中条件：本卷存在未超时的 `exam_sessions`（`status='in_progress' AND deadline_at > NOW(3)`，含选题/整卷；**已超时未收卷的会话不算在途**——学生已无法再作答，收卷可能尚未触发（访问路径懒收卷 / 定时扫描兜底），若把它算在途会永久卡住教研编辑）或 `special_practice_sessions` 中 `paper_id=本卷 AND completed_at IS NULL`（分段练习未完成）。
  - 命中时 `PUT`（仅共享克隆分支）与 `fork`（仅共享克隆分支）均返回 409 / `{ code: 4202, message: '本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试' }`；独占原地更新不检查、不受影响。
  - 门禁检查在事务内、判定共享之后（独占分支不碰会话表）；学生端 `sessionStorage` 缓存的 session 必对应库里一条 `in_progress` 会话（`POST /api/exams/sessions` 已创建），因此同样被拦截。
  - 已交卷考试 / 已完成分段练习的历史不受影响：结果页与批次详情按存储的旧 `question_id` 直接 `JOIN questions`，旧题行原样存在，不会变空白；只是历史展示旧版本题目内容。
  - **门禁覆盖范围已核**：`exam_sessions` 只有 `in_progress` / `submitted` 两个状态，故 `status='in_progress'` 覆盖全部未收卷会话（含超时未收卷）；按题型 / 按板块 / 按试卷定位专项走 `training_sessions`（`ref_type='paper_type'` 等），**不在门禁内也不需要**——它们的提交路径没有卷内成员校验（全仓只有 `paper-practice.service.ts` 有），换 id 不会 400/500，只落进下面「按 question_id 派生的学生状态」的新题身份语义。
  - **已知竞态（本次接受，不修）**：门禁是事务内普通 SELECT（RR 快照），学生端开考路径（`exams.service` / `exam-sessions.repo` / `exam-papers.repo`）全仓无 `FOR UPDATE`，因此「门禁通过后、commit 前学生恰好开考」的新会话仍会持旧 id。窗口极小；彻底挡住需让学生端开考也锁同一份 `exam_papers` 行，会碰学生考试路径，超出本次范围。
- **管线重导：假设记录，不是本次要保证的性质**：
  - **前提（用户澄清）**：一套试卷经 data-refinery 基本只导入一次，导入有问题走手工调整，之后若无特殊情况不再重导。本次**不改 data-refinery**，也不为「万一重导」设计保护机制或加管线测试。
  - 副本的 `source=本卷标题` + `answer_verified=1` 顺带与 `db_loader` 的既有口径相容：按 `(paper_id, group_order, sub_no)` 命中槽位时 `same_paper=True`，且 `answer_verified=1` 会命中「保留人工核验内容不覆盖」分支，不走 `_reusable_question` 复用/摘关联/孤儿清理。**但这是顺带效果，不是设计目标，也不构成保证。**
  - **已知限度（如实记录，不修）**：`db_loader.py` 的注释明确写着「`answer_verified=1` 保护的是人工核验过的题干/答案，**不是 is_active / 材料字段**」。若真的重导，且本次编辑改过 `type` 或 `materialText`（或管线侧 `needs_review`/`difficulty` 独立变化），那段 partial UPDATE 仍会把副本的 `type/difficulty/is_active/sub_no/material_text/material_url` 写回管线值；`content`/`answer`/`approach`/`explanation` 保住。**纯改 content/options/answer/explanation/approach 的变形不触发该 UPDATE**（题型、私有资料、is_active 都没变），主用途不受影响。
  - 若将来要重导某套已做过写时复制的卷，先人工确认该卷副本行；这属于运维约定，不在本次代码范围。
- **`content_hash` 重算（P1）**：
  - TS `computeQuestionContentHash` 与 `tools/data-refinery/src/db_loader.py::content_hash` 同算法：`normalize(content)`（NFKC + 去空白 + lower）+ 可选 `\x1f` + `options_signature`（`[{label,text}]` 按 `(label, normalize(text))` 排序后按 Python `json.dumps(ensure_ascii=False)` 格式序列化）+ 可选 `\x1fmat:` + `material_fingerprint(f"{material_url or ''}\n{material or ''}")`（≤50 码点全取，否则头 20 + 中点前后 5 + 尾 20；按 Unicode 码点而非 UTF-16 单元切片）→ SHA-256 hex。跨语言 fixture 测试锁定一致（选项/材料/无材料各一组）。
  - **重算的目的**：让副本与管线口径一致、不再是 NULL-hash 的「隐形行」——`answer_importer.py` 等按 `content_hash` 圈定范围的工具能识别它，`questionsRepo.findOrCreate` / `findByContentHash` 这类按 hash 的查找也不会必然落空。变式改了 content/options/material_text → 新 hash ≠ 原题。
  - **不要声称修好了 server 侧的 hash 防呆（本次不修，属既有问题）**：`variation-generator.service.ts:117` 的「AI 原样回显」防呆、`practice.service.ts:498`（`startDiscuss` 快查）、`judge-core.service.ts:804`（`findOrCreate`）用的都是 **`computeContentHash(content)`——只哈希题干**，不含选项/材料；而管线口径（以及本次重算）含选项签名 + 材料指纹。所以**凡是有选项或有材料的题，两者恒不相等**，这对管线建的**原题也一样成立**，不是副本引入的。重算副本 hash **不会**修好这些比较点；要修得让它们改用同一套多字段算法，会碰变式生成与判题路径，列入 §7 不在本次范围。
  - 冲突回退：预查已有同 hash（或 `ER_DUP_ENTRY`）→ 副本 `content_hash=NULL` + `logger.warn`。只剩「新内容与某一已有题完全相同」（典型：只改答案/标签/解析、内容未变）会走回退，后果见下一节「只改答案的共享题克隆」。
- **按 `question_id` 派生的学生状态（P1，边界裁定）**：
  - **继承**：`student_hidden_questions` 克隆复制（见 §2）；知识点关联复制 → `student_knowledge_mastery`（UNIQUE(student_id, knowledge_point_id)）与数学薄弱点图谱连续，不受影响。
  - **不继承（新题身份，按设计不迁移）**：作答历史/错题本/已做鉴定（`ANSWERED_TIMES_SQL`）/按卷定位的 untried/wrong 池/精选题单「只能推荐自己做过的题」门槛对副本都从零开始；原题（仍挂原卷）的这些数据不受影响，历史结果按旧 id 渲染旧内容。影响：同一学生在同一卷重练时副本会被视为未做过的新题；错题池仍挂旧 id（属于原题版本）。
  - **题号显示漂移**：历史行/错题按旧 `question_id` 显示题号时，`PAPER_QUESTION_NO_SQL` 查 `paper_questions`——旧 id 不再挂本卷，若仍挂原卷则显示原卷题号（两份卷题号相同时无感），否则退回 `questions.group_order`。不改该 SQL（改它会影响全部历史口径、且无卷内别名表可用）。
  - **只改答案/解析/标签的共享题克隆（本次接受，如实记录）**：这类编辑不动 `content/options/material_text`，副本与原题**题干完全相同、答案可能不同**，且 hash 冲突回退为 NULL。全局抽题池（`findRandomByKpAndType` 等）**无内容级去重**，因此同一学生可能拿到原版或副本，判题依据的答案不同。这与已定交互「在本卷编辑共享题一律只改本卷副本；要改原题去原卷改」一致——本卷答案印错时就该只改本卷，故**不拦这类编辑**；代价是题库里出现同题干的两份题。本次不做池内内容级去重（列入 §7）。
  - **明确无需处理**：已存历史直接 `JOIN questions ON 存储的 question_id`，不经 `paper_questions`；`questions.group_id` 运行态没有任何查询按它过滤（分组走 `pq.question_no + q.sub_no`、语文板块走 `pq.group_id` 对 `paper_section_map` 按 `paper_id` 隔离）；`question_hints` 只是缓存（内容变了重生成更好）。
- **共享资料（中危修正）**：
  - **cohort 不只含当前题（v4 修正）**：`_correct_article_doc` 的 cohort 是「本卷所有共用该文章的题」——`JOIN paper_questions WHERE pq.paper_id=本卷`，命中条件 `url == old_url` **或** `same_article(body, material_text)`（`apply_fixes.py:641-657`）。语文阅读组多道小题共用一篇文章是常态，抽屉自己就在提示「与第 X、Y 题共享，保存将同时影响 N+1 题」（`ResearchQuestionEditDrawer.tsx:1374-1376`、确认弹窗 `:1518-1519`）。**只 fork 当前这一道不足以隔离**：兄弟题里任何一道自身跨卷共享，它的 `questions` 行就会被改 `material_url/content_hash`，原卷跟着变。
  - 抽屉路径（本次实现）：保存前把**本卷共用同一 `material_url` 且 `shared=true` 的题（含当前题）逐个 fork**（§4.3），全部成功后再调材料接口 → cohort 里已无跨卷共享行；`paper_scope = 本卷 source_key` 与原卷不同 → `doc_key` 必定不同 → 写新文档；原卷题 `material_url/content_hash` 与旧文档文件都不动；`_unmark_publish_for_source` 只作用于本卷 source。**本卷独占的兄弟题不 fork**，照现有语义跟着改挂新文档（它们只属本卷，不影响别的卷）。
  - 顺序无关：先保存题目（已克隆）再改资料也安全；两条路径都先把跨卷共享行变成「本卷独占副本」再改文档。
  - 任一 fork 失败（含 409 门禁）→ 中止、不调材料接口；已 fork 的副本无害，重试幂等（§4.3 第 6 步）。
  - 直接调 `PUT /api/research/materials`（带 `paperId=本卷`）绕过抽屉、且本卷仍挂着跨卷共享的原题时，仍会按旧语义更新本卷 cohort 里的原题——本 spec 只保证编辑抽屉路径；接口本身语义未改（`updateResearchMaterial` 不接收 questionId）。
- **图片（中危修正）**：
  - `ResearchImagesService.cleanupUnreferenced` 的 `questions` 引用检查 SQL **补上 `material_text`**：`WHERE content LIKE ? OR options LIKE ? OR answer LIKE ? OR explanation LIKE ? OR approach LIKE ? OR material_text LIKE ?`（6 个参数）；新增回归测试：图只嵌在私有资料里时，删其它题/副本不能删掉它还引用着的图；
  - 图片差集仍按「旧（五字段 + 私有资料）URL − 新 URL」计算；
  - 原题仍引用旧图时全局检查命中 → 跳过不删；副本与共享资料文档里的图同理。
- **并发**：
  - InnoDB `SELECT ... FROM paper_questions JOIN questions ... FOR UPDATE` 会同时锁 `questions` 行，因此两个卷同时编辑同一共享题会**串行**（不是互不影响）：A 先克隆并切走自己的关联；B 等锁后重新判定——原题只剩 B 自己挂着 → 属于独占 → 原地更新原题（结果正确：原题已归 B 独占）。共享判定使用 `FOR UPDATE` 锁定读，不会因 RR 快照把已提交的克隆误判成仍共享而多克隆一次。
  - 同一卷并发编辑同一题 → 后到者等锁；若前一笔已把本卷关联切到副本，则后到者按原 `question_id` 查不到关联 → 404「题目不在本卷」；前端按 §4.3 走 `onStale`（toast + 关抽屉 + 重拉列表），不再停在无法恢复的 error 态。
  - 克隆 `INSERT ... SELECT` 断言 `insertId > 0`，原题被并发删除时返回 404「题目不存在」而不是 500。
- **删除副本**：走现有 `DELETE /api/research/papers/{paperId}/questions/{questionId}`；副本仅属本卷且无 8 张阻塞表引用时物理删除（`student_hidden_questions` 对副本的复制行随 `ON DELETE CASCADE` 一并清掉），原题不动；共享资料文档不受影响。
- **`in_exam` / 题号 / 分组**：切关联时原值保留，不重算不重排。
- **语文作文等特殊规则**：副本不重算 `in_exam`。
- **模型标签**：未改标签时副本复制原 `source='llm'` 行及 `model_tagged_at/model_tag_source`，自动打标增量行为与原来一致；人工改过则写 `source='manual'` 并锁人工决定。
- **知识点 `weight`**：复制时一并 `SELECT weight`（当前全仓无人读写该列，属保真）。
- **回滚**：克隆、UPDATE、标签复制、override 复制、屏蔽复制、关联切换、审计全部同一事务；任一步失败整笔回滚，原题/副本/关联均不落库。
- **文档**：
  - `docs/API接口与数据流设计文档.md`：§4.31 端点清单表加 `PUT` 与 `POST .../fork`；§2 详情响应补 `shared`；在 §4.31 内部块 §2.4 之后加 §2.5（PUT）与 §2.6（fork）——**注意是 §4.31 下的内部编号，别和全局 §2.5「文件上传约定」混淆**；错误码表登记 `4202`；版本历史加 `v4.72 | 2026-12-26`。
  - `docs/api/openapi.yaml`：`/research/papers/{paperId}/questions/{questionId}` 下补 `put`（requestBody 复用 `UpdateQuestionBody`，响应新 schema `UpdatePaperQuestionResult`，错误响应含 409/4202）；新增 path `/research/papers/{paperId}/questions/{questionId}/fork` 的 `post`（201，响应 `ForkPaperQuestionResult`，错误含 409/4202）；`ResearchQuestionDetail` 补 `shared`。
  - `docs/ai-core-changelog.md`：记录本次改动。

## 6. 测试

### 后端

- `apps/server/src/common/utils/content-hash.util.spec.ts`：`computeQuestionContentHash` 与 Python `db_loader.content_hash` 的 fixture 一致（无选项无材料 / 带选项 / 带 material_text + material_url / 长材料中点切片 / 全角与空白归一）；相同题干不同选项/不同材料哈希不同。**期望 hex 由只读调用 Python 生成后写死**（`cd tools/data-refinery && python3 -c "from db_loader import content_hash; print(...)"`），不手写期望值、不改管线文件；`normalizeForHash` 已与 `normalize_content` 对齐，本次只补选项签名与材料指纹两段。
- `research-questions.repo.test.ts`：`updateQuestionInPaperWithAudit` 与 `forkQuestionInPaper`
  - 共享分支：在途会话检查 SQL（`exam_sessions.status='in_progress' AND deadline_at > NOW(3)` 与 `special_practice_sessions.completed_at IS NULL + module IN`）命中 → 回滚返回 `in_flight_sessions`、不执行克隆与切关联；独占分支不查这两张表。
  - INSERT SELECT 的列清单/取值（`content_hash` 用重算后的参数、`answer_verified` 字面量 1、`source/source_year/grade_band` 取本卷）；重算 hash 用「旧行 + changed 覆盖」的最终值；预查命中已有 hash → 传 NULL 并 warn；INSERT 抛 `ER_DUP_ENTRY` → 以 NULL 重试一次成功；`insertId <= 0` → `question_not_found` 且不继续切关联；UPDATE 副本变更；知识点复制 SQL 含 `weight`；标签复制/新写两分支；override 复制；`student_hidden_questions` 复制 SQL；`UPDATE paper_questions` 仅切 `question_id`；审计 `target_id=副本id` 且 `after_json.clonedFromQuestionId=旧id`；不更新 `question_count`；共享判定 SQL 带 `FOR UPDATE`。
  - 独占分支：原地 UPDATE + 审计 `target_id=旧id` 且无 `clonedFromQuestionId`；不产生副本、不重算 hash。
  - fork：共享 → 门禁检查 + 用旧行当前值重算 hash + 克隆并返回 `{questionId: 副本id, cloned: true}`、审计 `before_json={}`；非共享 → 不查门禁、不写任何 SQL、返回 `{questionId: 旧id, cloned: false}`；在途会话 → `in_flight_sessions`；试卷不存在/关联不存在/`question_not_found`；异常回滚。
- `research-images.service.test.ts`：引用检查 SQL 含 `material_text LIKE ?`（6 个 like 参数）；图只出现在 `material_text` 时跳过不删。
- `research-paper-questions.service.test.ts`：`update` 共享/独占透传与返回形状、无变更 400、知识点/模型校验、图片差集与清理失败吞掉、404 映射；`in_flight_sessions` → 409 且 `{ code: 4202, message }`；`fork` 透传、非共享、404/409 映射。
- `research-paper-questions.controller.test.ts`：`PUT :questionId` 与 `POST :questionId/fork` 路由、参数、角色守卫、zod 错误 400/1001。
- `research-papers.service.test.ts` / `research-papers.repo.test.ts`：详情题的 `shared` 标记（被其它卷关联 true / 仅本卷 false）。
- `research-questions.service.test.ts`：重构后现有 `PATCH` 行为测试保持全绿（回归钉子）。
- **不加 `tools/data-refinery` 侧测试**（v4 删除）：原 v3 计划在 `tools/data-refinery/tests/test_db_loader.py` 加「重导不摘副本」回归钉子，超出本次范围（不改 data-refinery，且一套卷基本只导入一次），**整条删除**。跨语言 hash 夹具改为**只读调用** Python 生成常量（见本节第一条），不新增/修改管线任何文件。

### 前端

- `apps/web/src/services/api.test.ts`：`updateResearchPaperQuestion`（PUT `/research/papers/12/questions/34`）与 `forkResearchPaperQuestion`（POST `/research/papers/12/questions/34/fork`）的 URL/method/body 断言。
- `ResearchQuestionEditDrawer.test.tsx`：
  - `shared=true` 时显示提示；`shared=false`/未传时不显示；
  - 编辑保存调 `updateResearchPaperQuestion(paperId, questionId, body)` 而非 `updateResearchQuestion`；
  - 保存命中 404（ApiError status=404）→ 调 `onStale`、不设 `data-status="error"`；
  - 保存命中 409/4202 → toast 后端文案、抽屉保留、保存按钮仍可再次点击（不触发 `onStale`）；
  - 共享题保存共享资料：先调 `forkResearchPaperQuestion(paperId, 当前题id)`，再调 `updateResearchMaterial`；fork 返回 `cloned:true` 后后续保存题目用新 id、提示消失；
  - **cohort fork**：传 `materialCohortSharedIds=[b, c]` 时，按「当前题 → b → c」顺序各调一次 fork，全部成功后才调 `updateResearchMaterial`（断言调用顺序）；
  - **当前题不共享但兄弟题共享**（`shared=false` + `materialCohortSharedIds=[b]`）：仍 fork b，再调材料接口；
  - **中途失败即中止**：b 的 fork 抛错 → 不调 c 的 fork、**不调 `updateResearchMaterial`**、toast 错误、留在材料编辑态（草稿不丢）；抛 404 时额外调 `onStale`；抛 409/4202 时不调 `onStale`；
  - **幂等重试**：fork 返回 `cloned:false` 不二次克隆、不改 `activeQuestionId`；
  - 现有新建/编辑用例同步 mock 新函数。
- `ResearchPaperDetailPage.test.tsx`：编辑共享题时传给抽屉 `shared=true`（非共享 false）；`onQuestionForked` / `onStale` 触发后抽屉关闭/编辑对象 id 更新并重拉；**`materialCohortSharedIds` 计算**：同 `materialUrl` 且 `shared=true` 的其它题 id 入列，`shared=false` 的兄弟题与当前题自身不入列，`materialUrl` 为空时为 `[]`。

### 文档与全量验证

- `cd apps/server && npm test && npm run build`
- `cd apps/web && npm test && npm run build && npm run lint`
- **不跑、也不新增 data-refinery 测试**；收尾 `git status` 必须确认 `tools/` 无改动（只读调用 Python 生成夹具不算改动）。

## 7. 不在本次范围

- 在途考试/分段练习会话的答案键迁移或编辑冻结（本次用 409 门禁挡住写时复制，不做会话迁移）。
- 共享资料文档的副本体系重构（仅通过 fork-first 让抽屉路径生成新文档；`PUT /api/research/materials` 接口语义不变）。
- 保留「同时修改原题（影响 N 份试卷）」的勾选入口。
- 引用时即复制（引用仍为共享关联）。
- 副本与原题的血缘表/字段（溯源仅审计 `after_json.clonedFromQuestionId`）。
- 按 `question_id` 派生学生状态（作答历史/错题/已做判定/精选题单门槛）的迁移，以及 `PAPER_QUESTION_NO_SQL` 的历史题号重解析。
- 统一全系统 `content_hash` 口径（只在副本克隆处按 `db_loader` 算法重算）。
- **改 `tools/data-refinery` 任何文件（含 `tests/`）**，以及为「万一重导」设计保护机制或加管线回归测试（用户澄清：一套卷基本只导入一次）。
- **server 侧 content-only hash 比较点改用多字段算法**：`variation-generator.service.ts:117` 的「AI 原样回显」防呆、`practice.service.ts:498` 快查、`judge-core.service.ts:804` `findOrCreate`。它们与管线口径不一致是**既有问题、影响所有管线建的题**（不只副本），修它要碰变式生成与判题路径，单独排期。
- **全局抽题池的内容级去重**（同题干、不同答案的原题与副本并存时的选题口径）。
- **学生端开考加 `exam_papers` 行锁**以消除门禁与学生开考的竞态（本次接受该小窗口）。
- 改题号/分组/难度/分值/`in_exam`。
- 迁移或清理原题上的学生历史数据。
