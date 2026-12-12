# 语文「按板块」专项训练设计

> 日期：2026-12-12
> 适用学科：语文（2）。其他学科不开放本模式。
> 关联：复用「按题型专项」（`2026-12-08-paper-type-targeted-practice-design.md`）的整条练习链路；本设计只新增分类轴与数据来源。

## 1. 背景与目标

语文专项页现有「按题型」模式按**作答格式**（选择/填空/简答，`questions.type`）分组。用户需要按**试卷大题板块**（内容分类）选题训练：基础知识 / 古诗文 / 名著阅读 / 阅读理解（细分非连续文本·记叙文·议论文）。

裁决（2026-12-12 用户）：

- **保留**语文现有「按题型」模式不动，**新增**「按板块」模式，两者并存。其他五科不变。
- 阅读理解拆成 **3 个独立 chip**（非连续文本 / 记叙文 / 议论文），不做父子展开。
- **说明文并入「非连续文本」**（同一类、不同叫法）；体裁分类时说明文/多材料信息类一律归非连续文本。
- 入口名称：语文新模式叫「按板块」；知识点模式里的「题型」下拉不动。
- 数据方案：**复用现有 `group_id`（大题序号），建按卷映射表**；**不在共享 `questions` 表加学科专属列**。

目标：学生勾选多张语文卷 + 多个板块，合并成一条题单训练，复用现有判题/错题本/积分/练习记录/作答器。

## 2. 范围

**做**：

- 三张专属映射表 + 一个板块映射构建程序（存量全量回填 + 新导入自动构建）。
- `import_cli` 末尾挂「板块映射构建」步（语文卷）。
- 后端三个端点（options/counts/start），与「按题型」同构，分组轴换成板块。
- 前端新模式 `section`：面板 + hook + 学科配置；复用 `TargetedRunPage` 作答。
- 文档同步：PRD §7.2、API 文档 + openapi.yaml、`constraints/专项子系统.md`。

**不做**：

- 不改 `questions` 共享表结构。
- 不改语文「按题型」模式、其他学科、切题/发布/入库核心脚本。
- 不改作答器、判题、积分档位、错题本、练习记录链路。
- 不处理重复卷（668/1722、669/1721 等同卷多行）——属既有数据治理问题，本设计不涉及。
- 不新增「其他」兜底 chip；判不出板块的题不进「按板块」池（仍可在「按题型」练）。

## 3. 板块类别

最终可选板块（6 个，chip 显示顺序即此顺序）：

| code | 标签 | 来源 |
|---|---|---|
| `basic` | 基础知识 | 大题「基础·运用」 |
| `classical` | 古诗文 | 大题「古诗文阅读」 |
| `famous_works` | 名著阅读 | 大题「名著阅读」 |
| `non_continuous` | 非连续文本 | 现代文阅读·文章体裁（含说明文/多材料信息类） |
| `narrative` | 记叙文 | 现代文阅读·文章体裁 |
| `argumentative` | 议论文 | 现代文阅读·文章体裁 |

中间类别（仅存在于映射表，不直接作为 chip）：

- `reading`：现代文阅读大题，须再按文章体裁细分成上面三个之一。
- `writing`：作文/写作大题，**排除**，不进练习池（且作文无参考答案，本就被题池谓词排除）。

## 4. 数据模型（三张专属表，不动 questions）

### 4.1 `paper_section_map` —— 卷级板块映射（用户要的映射表）

```sql
CREATE TABLE IF NOT EXISTS paper_section_map (
  paper_id BIGINT NOT NULL,
  group_id VARCHAR(50) NOT NULL,          -- 大题序号（一/二/三/四/五），来自 paper_questions.group_id
  category VARCHAR(20) NOT NULL,          -- basic/classical/famous_works/reading/writing
  title VARCHAR(200) DEFAULT NULL,        -- 大题原标题（证据留存）
  PRIMARY KEY (paper_id, group_id),
  CONSTRAINT fk_psm_paper FOREIGN KEY (paper_id) REFERENCES exam_papers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

作用：把**按卷漂移**的大题序号翻译成稳定板块类别。序号语义不全局统一（实证：朝阳 2026 二模无「三、名著阅读」，序号二→四；只有四大题的卷会三=现代文、四=写作），故必须按卷存。数据来源：构建程序解析该卷 md 的大题标题。

### 4.2 `passage_genre` —— 文章级体裁

```sql
CREATE TABLE IF NOT EXISTS passage_genre (
  material_url VARCHAR(300) NOT NULL,     -- 文章身份 = questions.material_url（materials/chinese/{doc_key}/content.md）
  genre VARCHAR(20) NOT NULL,             -- non_continuous/narrative/argumentative
  PRIMARY KEY (material_url)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

作用：现代文阅读内部细分。体裁是**文章属性**——同文章（同 `material_url`）下各题体裁相同，故按文章判一次。可练语文卷现代文阅读共约 82 篇文章。说明文/多材料信息类→`non_continuous`。**写入用 upsert，不按卷删除**（文章跨卷共享，见 §5.2 第 7 步）。

### 4.3 `question_section_override` —— 题目级例外（兜底）

```sql
CREATE TABLE IF NOT EXISTS question_section_override (
  question_id BIGINT NOT NULL,
  category VARCHAR(20) NOT NULL,          -- 与 map 同词表：basic/classical/famous_works/reading/writing
  PRIMARY KEY (question_id),
  CONSTRAINT fk_qso_question FOREIGN KEY (question_id) REFERENCES questions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

作用：覆盖映射表 join 不上的题——`group_id` 为 NULL（md 丢大题标题）的题。实证：可练语文卷 42 张里 6 张有 NULL group 题，共 13 题（如海淀 1722 第 16 题名著阅读、朝阳 1751 的 6 题）。独立扩展表（同 `question_hints` 性质），不污染共享表。category 用与 map 相同词表，reading 同样叠体裁。**按题目全局规范计算、与单卷链接解耦**（重建某卷不得误删别卷仍需要的 override，见 §5.2 第 7 步）。

### 4.4 迁移与 schema

- 迁移 `tools/db/migrations/2026-12-12_chinese_section_map.sql`（幂等，`CREATE TABLE IF NOT EXISTS`）。
- 三张表同时进 `tools/db/schema.sql`。
- 收尾跑 `python3 tools/db/schema_reconcile.py` 对账。

## 5. 每道题如何确定板块（分类保证）

### 5.1 运行时最终板块解析

对 `paper_questions` 里每道题（按卷位置）：

1. `final_section = COALESCE(question_section_override.category, paper_section_map.category)`
   （例外表优先，覆盖 NULL group 题；正常题例外表无行，取映射表）。
2. `final_block = CASE WHEN final_section='reading' THEN passage_genre.genre ELSE final_section END`
   （现代文阅读叠文章体裁；其余直接用板块）。
3. **排除** `final_block IS NULL`（判不出）或 `='writing'`（作文）。

join 键：map 按 `(paper_id, group_id)`；genre 按 `q.material_url`；override 按 `question_id`。

### 5.2 构建程序如何给每道题定板块（回填逻辑）

构建程序对每张语文卷：

1. **定位 md**：`output/md/{source_key}.md`（与现有 `backfill_section_types.py` 同一套定位）。
2. **解析大题**：复用 `section_analyzer.analyze_sections(md, subject='chinese')`，得各大题 `gid/title/start_no/end_no`。
3. **标题→类别**（关键词映射，硬证据是标题；按下列顺序匹配，先命中先定）：
   - 含「基础」→ `basic`（实测标题为「基础·运用」，含空格变体「基础 · 运用」；**「积累与运用」只是知识点树名，全树 0 份试卷用它作大题标题，不作触发词**）
   - 含「古诗文」「文言文」「古诗」「诗词」「词」→ `classical`（实测 11 份卷用「文言文阅读/古诗鉴赏/诗词鉴赏」变体）
   - 含「名著」「整本书」→ `famous_works`
   - 含「现代文」→ `reading`
   - 含「作文」或「写作」→ `writing`
   - **不属上述任何一类的大题**（实测 5 份卷有「综合性学习」等）→ 不写 map，该区间题走第 6 步复核清单，不硬塞进 6 类。
   - 写 `paper_section_map(paper_id, gid, category, title)`。
4. **现代文阅读体裁**：取该卷 reading 大题区间内的题，按 `material_url` 归文章；逐篇定体裁（**判据是文章正文内容，不是题干**——题干里的「论证」字样不代表文章是议论文）：
   - 规则优先：文章含「材料一/材料二/材料三」等多材料结构，或大题/小节标题写明「阅读下面的材料」→ `non_continuous`；文章以论点/论证/论据展开 → `argumentative`；文章写人记事叙事 → `narrative`。
   - 规则判不定 → 调**本地模型**（管线既有本地 Qwen 口径）读文章正文判体裁，说明文归 `non_continuous`。
   - 写 `passage_genre(material_url, genre)`。
5. **NULL group 题兜底**：对 `group_id` 为 NULL 的题，按卷内位置 + 题目知识点/内容推断类别（如知识点 C0110→`famous_works`，C02 根→`classical`）；写 `question_section_override`。
   - **区间匹配一律用原卷题号**（`questions.group_order` / JSONL `original_no`），**不用 `paper_questions.question_no`**——后者是 JSONL 行序，丢题/补题后会与卷面题号错位，按行序套 md 大题区间会张冠李戴（现有 `backfill_section_types.py` 同隐含此假设，本程序显式纠正）。
6. **判不出的题 + 跨卷冲突**：写人工复核清单 `output/section_map_review.jsonl`（paper_id/question_no/原因），**不静默乱猜**；该题暂不进「按板块」池。复核清单含两类：
   - 标题缺失/不属 6 类、且知识点/内容也判不出的题；
   - **跨卷板块冲突题**：同一 `q.id` 在不同卷解析出不同板块（实证可练池有 3 道：q5298 一/二、q5391 一/二、q5433 三/四）。冲突题按 §5.3 规范口径取一个板块进池，但冲突本身记入清单供抽检。
7. **幂等（三表分别处理，避免误删共享行）**：
   - `paper_section_map`：按卷 delete + rebuild（卷级，安全）。
   - `passage_genre`：**upsert**（`INSERT ... ON DUPLICATE KEY UPDATE`），**不按卷删除**——文章跨卷共享，删除式重建会在该卷本次未解析出某文章时误删别卷仍在用的体裁。无引用行的清理只在全量回填时做。
   - `question_section_override`：**按题目全局规范计算**，与单卷链接解耦——不能「删该卷题的 override 再重建」，否则一题在 A 卷丢标题（需 override）、在 B 卷有 group_id 时，重建 B 卷会删掉 A 卷仍需要的 override。重建时对该题综合其所有卷的解析结果定一个规范类别（见 §5.3）。
   - 重导（--redo/重抽）刷新该卷 map 与相关文章体裁，override 按题目级重算，不留残数据。

### 5.3 分类一致性（counts 与 start 必须同口径）

板块按「卷位置」解析，同一 `q.id` 跨卷可能得到不同板块（实证可练池有 3 道冲突题，见 §5.2 第 6 步）。若 counts 直接 `GROUP BY final_block + COUNT(DISTINCT q.id)`，冲突题会在两个板块各计一次，计数之和 > start 去重后的真实题数。故 **counts 与 start 都必须先给每题取一个规范板块，再计数/取题**：

- **规范板块（counts 与 start 共用同一派生表）**：对每个 `q.id`，在其所有命中的卷位置中，按「`p.year DESC` → `FIELD(p.exam_type,'模拟二','模拟一','零模','期末','期中')` → `p.id ASC` → `pq.question_no ASC` → `q.sub_no ASC` → `q.id ASC`」排序，用 `ROW_NUMBER() OVER (PARTITION BY q.id ORDER BY ...)` 取 **rn=1** 那一行的 `final_block` 作为该题规范板块，并保留该行的卷属性（year/exam_type/paper_id/question_no/sub_no）供 start 排序。**此排序不含板块 FIELD**——规范板块与用户选了哪些板块无关，保证 counts 对任意选择都与 start 一致。
- counts：对规范派生表 `WHERE rn=1 AND block IS NOT NULL AND block<>'writing'`，`GROUP BY block` 计数。`sum(counts) == start 题数`。
- start：对**同一规范派生表** `WHERE rn=1 AND block IN (blocks)`（已每题一行，无需再去重），再按 `FIELD(block, blocks顺序)` → `year DESC` → `FIELD(exam_type,...)` → `paper_id` → `question_no` → `sub_no` → `q.id` 排序输出。板块 FIELD 只用于**输出排序**，不参与规范板块的判定。
- 体裁按 `material_url` 全局唯一，跨卷天然一致；冲突只可能来自 map（卷级 group_id 差异）或 override 与 map 的分歧，均记入复核清单。

## 6. 管线集成（新导入自动构建）

现状：新卷走 `import_cli`（convert→extract→publish→db_loader→答案回填）。大题标题在 extract 已解析（用于校正题型）但未持久化；`group_id` 即那步留下的序号。

改法（最小改动，顺着现有 `backfill_section_types.py` 套路）：

1. **新增构建程序** `src/build_section_map.py`：实现 §5.2 逻辑；支持单卷（`--paper-id`）与全量（`--subject 语文`），dry-run / `--apply`。
2. **`import_cli` 末尾挂一步**（语文卷才跑）：入库 + 答案回填之后，对刚导入的卷自动调用构建程序。与现有「答案回填」步一样可跳过（`--skip-sections`）/重做。
3. **存量老卷**：用 `build_section_map.py --subject 语文 --apply` 一次性全量回填。
4. **核心脚本不动**：extract/publish/db_loader 不改；标题解析复用 `analyze_sections`，入库照旧。
5. 体裁判定的本地模型调用走管线既有本地 provider（不用远程 API）。

## 7. 后端端点（与「按题型」同构）

题池谓词与「按题型」**完全一致**：`q.is_active=1`、`q.answer<>''`、排除该生 `student_hidden_questions`；不按 `pq.in_exam` 过滤。**做过的题不剔除**（counts 仍是完整池）；start 排序先按作答状态分层：没做过 → 未清错题 → 做过的（2026-12-12 用户要求）。学科守卫：仅 `subjectId=2`。

### 7.1 GET `/api/training/paper-sections/options?subjectId=2`

可勾选试卷清单 + 每卷可练数。**直接复用** `listPaperTypePapers`（清单与可练数口径与「按题型」相同，与分类轴无关）。响应结构同 `paper-types/options`。

### 7.2 GET `/api/training/paper-sections/counts?subjectId=2&paperIds=1,2,3`

指定卷集合下各板块可练数。

- 校验 paperIds 全属语文（同 `findExistingPaperIds`）；≤200 张。
- 查询：`paper_questions` JOIN `questions`/`exam_papers`，LEFT JOIN map/genre/override，按 §5.1 解析每个卷位置的 `final_block`，套题池谓词，排除 `final_block IS NULL` 与 `='writing'`；**再按 §5.3 给每个 `q.id` 取规范板块（排序第一行），`GROUP BY 规范板块` 计数**。不得直接按卷位置 `GROUP BY final_block`，否则跨卷冲突题会重复计数、与 start 题数对不上。
- 响应 `{ counts: Record<block, number>, total }`；只返回实际有题的板块，前端对缺失板块填 0。

### 7.3 POST `/api/training/paper-sections/start`

请求 `{ subjectId:2, paperIds:[...], blocks:[...] }`。

- 校验：paperIds 非空、≤200、全属语文；blocks 非空、去重保序、每值在 6 板块白名单内（`basic/classical/famous_works/non_continuous/narrative/argumentative`），否则 400。
- 取题：用 §5.3 的**规范派生表**（与 counts 同一 CTE，每题 rn=1 一行）+ 题池谓词 + `block IN (blocks)`；不 LIMIT。规范派生表已每题一行，**无需再去重**。
- 上限：>300 题 → 400 `本次题单超过 300 题，请缩小板块或试卷范围`；0 题 → 400 `所选试卷与板块暂无可用题目`。
- 输出排序：作答状态分层（没做过 → 未清错题 → 做过的）→ `FIELD(block, blocks顺序)` → `year DESC` → `FIELD(exam_type,'模拟二','模拟一','零模','期末','期中')` → `paper_id ASC` → `question_no ASC` → `sub_no ASC` → `q.id ASC`（板块 FIELD 仅用于输出排序，规范板块判定见 §5.3，不含板块 FIELD）。「做过」判定用 `ANSWERED_TIMES_SQL`（专项/考试/主线练习/自评四处并集，跳过未答不算），「错题」取 `main_error_books.is_cleared=0`。
- 建会话：`training_sessions.ref_type='paper_section'`（新取值，列宽足够，无 CHECK）；`task_code=cn_targeted`；`tier_key=pickAwardTierKey(题数, enabledTiers)`；建会话失败只丢积分不阻断（与「按题型」同口径）。
- 响应 `{ questions:[{questionId,text,type,options,materialText,materialUrl,subNo,materialPosition,source,questionNo}], sessionId }`（与「按题型」start 同结构；`type` 仍回 `q.type` 作答格式，供作答器判题/自评用）。

## 8. 前端

### 8.1 学科配置 `subjectConfig.ts`

- `TargetedMode` 增 `'section'`。
- 语文 `targetedModes`：`['kp','paper','type','section']`（其他学科不变）。
- `MODE_LABELS` 增 `section:'按板块'`。
- 新增 `CN_SECTION_OPTIONS`（6 项，顺序即 §3 表序）：basic/classical/famous_works/non_continuous/narrative/argumentative。
- 语文「按题型」的 `CN_TYPE_OPTIONS` 不动。

### 8.2 面板与 hook

- 新增 `usePaperSectionMode` + `SectionPanel`，**镜像** `usePaperTypeMode`/`PaperTypePanel`：
  - 同一套试卷筛选（年级/学期/年份/考试阶段）、勾选、全选、可练数显示。
  - chip 取 `CN_SECTION_OPTIONS`，计数取 `paper-sections/counts`，0 题置灰，换卷重算、已选变 0 自动取消。
  - 每组题数 1/3/5/all；上限 300 题/200 卷；状态行 `已选 X 张卷 · 基础知识/古诗文 N 题 · 完成得 M 分`。
  - 调 `paper-sections/start`，handoff 复用 `TargetedRunHandoff`。
- hook 挂 `TargetedConfigPage` 顶层（跨模式切换保状态，与 `usePaperTypeMode` 一致）。
- 练习记录标题：`按板块：{labels.join('/')} · {n} 张卷 · {m} 题`。

### 8.3 作答

复用 `TargetedRunPage`（分组推进、判题/自评、错题入本、整单完成发积分）。语文非客观题自评口径不变。

## 9. 测试

- **后端**：repo/service 测试镜像 `paper-types`——counts/start 的题池谓词、去重、排序、上限、白名单校验、学科守卫、会话建立失败不阻断。新增板块解析（map+genre+override COALESCE/CASE）的断言：正常题、reading 叠体裁、NULL group 走 override、writing/NULL 排除。**跨卷冲突题专项断言：counts 之和 == start 去重题数（规范板块同序），冲突题不重复计数。**
- **构建程序**：标题→类别映射（含文言/古诗变体、综合性学习走复核）、体裁规则判定、NULL group 兜底（用原卷题号）、三表幂等（map 按卷重建 / genre upsert / override 题目级全局）、判不出与跨卷冲突进复核清单。
- **前端**：`SectionPanel` 渲染测试（CLAUDE.md 硬规则：组件改动必须补渲染测试）；`usePaperSectionMode` 状态测试镜像 `usePaperTypeMode.test.ts`；`afterEach(cleanup)`。
- **隐私/题池守卫**：排除隐藏题、`answer<>''`、`is_active=1` 断言。
- **回填验收口径**：全量回填后统计可练语文题的「成功归类 / 进复核清单 / 未归类」数量并打印；目标：非复核题 100% 有规范板块，复核清单逐条可解释（标题缺失/不属 6 类/跨卷冲突）。验收以此计数为准，不只看程序跑通。

## 10. 文档同步

- PRD §7.2：增「按板块专项（2026-12-12）」说明（语文新增、与按题型并存、6 板块、说明文并入非连续）。
- `docs/API接口与数据流设计文档.md` + `docs/api/openapi.yaml`：新增三个端点，两份同步（API 文档为主稿）。
- `docs/constraints/专项子系统.md`：增「按板块专项」节（题池谓词同按题型、分类轴=三表解析、排序、上限、积分口径）。
- `docs/ai-core-changelog.md`：记录本次设计与回填实测数字。

## 11. 边界与已知限制

- 判不出板块的题（极少数）不进「按板块」池，进人工复核清单；仍可在「按题型」练。
- **跨卷板块冲突题**（实证可练池 3 道）按 §5.3 规范口径取一个板块进池，冲突记入复核清单供抽检；counts 与 start 同口径，不重复计数。
- reading 题若 `material_url` 为空（发布异常），体裁 join 不上 → 该题暂排除并待复核（现代文阅读题正常应有 material_url）。
- 重复卷各自有 map 行，清单仍按既有行为显示（本设计不治理重复卷）。
- 体裁本地模型判定为辅助，规则优先；模型不可达时只告警、不阻塞构建，判不定的进复核清单。
- 「多材料 → 非连续」对**多材料的议论文**可能误判；此类篇目在复核清单中标出供抽检，必要时人工改判。