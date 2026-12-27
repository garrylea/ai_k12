# 自建题追加到已有试卷（import_cli --add）— 设计 spec

日期：2026-12-27 ｜ 状态：已按代码审查（qwen4，两轮）修订，待实现

**本次范围**：只改 `tools/data-refinery`（`import_cli.py`、`db_loader_cli.py`、`db_loader.py`、对应测试、使用手册示例），**不改数据库结构、不改 Web/Server**。

## 1. 背景与目标

现有 `import_cli.py --file <自建卷> --self-built` 会从手写 Markdown 新建一份自建专题试卷（新建 `exam_papers` 行并挂题）。实际使用中，如果题库里已经有一套同一专项的试卷（例如「自建专项题1」），新的自建题应当**追加到这套已有试卷里**，而不是另开一套新卷。

目标：给 `import_cli` 增加 `--add <关键词>`，把 `--self-built --file <新自建题>` 切出的题追加到关键词匹配到的已有试卷；多套匹配时由用户选择，选定后必须 `y` 确认才写库。

## 2. 已确认的决策

| 决策点 | 结论 |
|---|---|
| 目标试卷范围 | **任意已有试卷**（正式卷、自建卷都可以）；但必须与新自建题**同科**（学科从新自建 md 路径首段推导，与 `exam_papers.subject_id` 对应 `subjects.code` 比对） |
| 匹配方式 | `--add` 关键词沿用 `--answers` 的模糊查找规则：按空白分词（NFKC 归一），**所有词**都出现在 `exam_papers.title` 或 `source_key`（用现有 `_matches_tokens` / `_keyword_tokens`） |
| 0 命中 | 报错退出（rc 2），不跑任何后续阶段 |
| 1 命中 | 打印命中的试卷，仍要 `y` 确认 |
| 多命中 | 列出编号（`#id 标题（来源：leaf） 当前 N 题`）让用户选；非交互终端直接报错退出（不猜） |
| 确认 | 选定后打印 `#id / 标题 / source_key / 当前题数`，问 `y=确认追加 / 其他=取消`；只有 `y`/`yes` 才继续；非交互终端不确认、不写库 |
| 确认时机 | 在解析出新自建 md 之后、**运行 extract 之前**（取消不消耗 LLM 调用、不产生半截产物） |
| `--add` 参数约束 | 必须与 `--self-built` + 单份 `--file` 同用；与 `--files`、`--preview`、`--answers`、`--fix-only`、`--cards-only`、`--questions-only`、`--reload-paper`、`--chinese-passages` 互斥（parse 阶段报错） |
| `--dry-run` | 允许叠加：只解析并打印目标（非交互：0 命中报错 rc 2；多命中列候选报错 rc 2），不要求 `y`；extract/publish 干跑；**跳过第 5 步入库**（dry-run 的 extract/publish 不产出 published JSONL，见 §3.3） |
| `--skip-load` | 允许：跳过目标解析/确认与入库，只跑 extract/publish（与现有「只到 published」语义一致） |
| 追加后题目 `source` | **新插入行的 `source` 改写为目标卷 `source_key` 的尾段**（卷目录名），与卷内原有题一致；后续按卷名回查题号（`PAPER_QUESTION_NO_SQL`）和「来源」显示能对上。**复用题库已有题的行不改 `source`**（见「复用已有题」） |
| 追加后 `source_year` / `grade_band` | 新插入行优先取目标卷 `exam_papers.year` / `grade_band`（非 NULL 时），NULL 时退回新 md 切出的值 |
| 题号（小问共号） | `group_order = 目标卷当前最大 group_order + 偏移`，`question_no = 目标卷当前最大 question_no + 同一偏移`；**偏移 = 原卷面题号（JSONL 的 `group_order`），缺失时用避开本批所有原题号的兜底偏移（不用行序——行序会撞上别行的原题号）**。同一题的小问（同 `group_order`）共享同一 `group_order` 和 `question_no`，靠 `sub_no` 区分（与正常入库重排结果一致，满足「同原卷题号不得拆批」）。`sub_no` 不变 |
| `group_id` | 追加新题的 `group_id` 非空时改写为 `追加:{原值}`（`paper_questions.group_id` 与新建 `questions.group_id` 都写前缀；复用已有题时不改 `questions.group_id`，只在 `paper_questions` 写前缀）。避免与原卷大题标签（`一/二/…`）撞上 `paper_section_map` 的 `group_id` 关联；见「后续增强步骤」 |
| 重复/重跑 | **只防重复、不改表**：同 `content_hash` 已挂在目标卷里的题跳过（同一批里的重复题同样跳过）；重跑同一份未改动的 md 幂等；改了题干的题会被当成新题追加（不记追加来源） |
| 原卷其它数据 | **追加写入方法本身**绝不删除或修改目标卷原有的 `paper_questions` 关联与 `questions` 行；不新建/不更新目标卷 `exam_papers` 元数据（仅回写 `question_count`）。例外：第 5.5 步数学模型标签可能给目标卷原有未打标的在架初中数学题补写标签（仅新增、不改内容，沿用现有入口） |
| `question_count` | 追加结束后按目标卷 `paper_questions` 实际行数回写 `exam_papers.question_count` |
| 试卷元数据 | 追加模式**跳过第 4 步 paper_meta**，不生成新 md 的 sidecar（目标卷元数据不动），也不因 `build_self_built_meta` 交互提问 |
| 识别问题 / 人工补题（7/8/9 步） | 追加模式**跳过**（新 md 的本地题号 1..n 与入库后的偏移题号不一致，避免补题记录对错号） |
| 后续增强步骤 | 数学：5.5 步按目标卷 `paper_id` 对未打标题打中考模型标签（含原有未打标题）；语文：**跳过 6.5 步**（目标卷 md 不含追加题，重建会删旧 map 且映射不了追加题；追加语文题带 `追加:` 前缀 `group_id`，不自动归属板块、暂不参与板块练习；不自动产生复核记录，需手动跑 `build_section_map --paper-id` 才进复核清单） |
| 复用已有题 | 新题 `content_hash` 命中题库里别的卷的题时，沿用现有去重口径复用该 `questions` 行（不改写该行 `source`），只新增/确保 `paper_questions` 关联。该题在目标卷语境下按 `PAPER_QUESTION_NO_SQL` 仍可能显示原卷题号（既有跨卷去重语义） |
| 幂等方式 | 追加写入为新方法，不改 `load_questions` 的正常（含清理旧关联/重排）行为，避免追加时误删原卷题 |
| 重导目标卷 | 目标卷日后被正常重导/`--reload-paper` 时，既有 `load_questions` 清理（`DELETE ... NOT IN (linked_ids)`）会摘掉追加关联——属既有重导语义，不加保护，写进使用手册注记 |
| 表结构 | 无变更 |

## 3. CLI 与实现细节

### 3.1 `import_cli.py`：参数与校验

`parse_args` 新增：

```python
parser.add_argument("--add", metavar="KEYWORD",
    help="把本次自建题追加到已有试卷：按关键词模糊查找库内试卷（title/source_key，空格分词全命中），"
         "多套时终端选择，选定后 y 确认才入库。需与 --self-built + --file 同用")
```

校验（`parse_args` 末尾）：

- `args.add` 非 None 时：
  - `args.add.strip()` 为空 → `parser.error("--add 关键词不能为空")`
  - 未带 `--self-built` → error（`--add 需要与 --self-built 同用`）
  - 带 `--files` → error（`--add 只支持单份 --file，不能与 --files 同用`）
  - 未带 `--file` → error（`--add 需要 --file 指定新自建题`）
  - 命中互斥项（`preview / fix_only / cards_only / questions_only / reload_paper / chinese_passages / answers`）→ 沿用现有风格逐项 `parser.error("--add 不能与 --xxx 同用")`
- 其它既有校验保持：`--self-built` 已要求 `--file/--files` 且不能与 `--cards-only` 同用；`--answers` / `--fix-only` / `--chinese-passages` 的冲突清单同时补上 `(args.add, "--add")`（防止顺序绕过）。

### 3.2 `import_cli.py`：目标试卷解析与确认

新增模块内函数（便于单测，不直接依赖真实 DB 的纯筛选逻辑单独拆出）：

1. `_papers_for_subject(cfg, subject_code) -> list[tuple[int, str, str, int]]`
   查询同科试卷及**实际题数**（不信任可能滞后的 `question_count` 列）：
   ```sql
   SELECT ep.id, ep.title, ep.source_key,
          (SELECT COUNT(*) FROM paper_questions pq WHERE pq.paper_id = ep.id) AS cur_count
   FROM exam_papers ep JOIN subjects s ON s.id = ep.subject_id
   WHERE s.code = %s ORDER BY ep.id
   ```
2. `_filter_add_candidates(rows, keyword)`
   复用 `_keyword_tokens`（NFKC + 分词）与 `_matches_tokens`，匹配 `f"{title}\n{source_key}"`。
3. `_resolve_add_target(args, cfg) -> int | None`
   在 `_execute` 中 `_resolve_file` 成功之后、`_confirm_reload` 之前调用（仅 `args.add` 且非 `--skip-load`；`--add` 与 `--reload-paper` 互斥，不会同时生效）：
   - 新自建题学科：`subject_code_for_parts(Path(args._resolved_rel).parts, default=None)`（**必须显式传 `default=None`**，不能吃 `DEFAULT_SUBJECT_CODE="math"` 的静默回退）；为 None → error + rc 2（宁可不猜）。
   - `rows = _filter_add_candidates(_papers_for_subject(cfg, subject_code), args.add)`。
   - 0 命中 → 打印 `[ERROR] --add「kw」没有匹配到 {学科} 试卷`（提示换关键词/确认学科），返回 None。
   - 1 命中 → 打印 `[匹配] --add「kw」→ 试卷 #{id} {_paper_label(title, source_key)}（当前 N 题）`，`chosen = rows[0]`。
   - 多命中 → 列编号（`  {i}. #{id} {_paper_label(...)}  当前 {n} 题`）：
     - 非 TTY（含 `--dry-run`）→ 打印 `[ERROR] 非交互终端无法选择，请用更精确的 --add 关键词；或在交互终端运行`，返回 None。
     - TTY → 循环 `输入编号 1-{n}（直接回车取消）› `；空 = 取消，非数字/越界 = 提示重输；有效 = `chosen`。
   - `--dry-run`：打印目标后返回 pid（不做 y 确认；后续第 5 步不入库，见 §3.3）。
   - 非 `--dry-run`：打印
     ```
     [确认] 将把自建题「{新 md stem}」追加到试卷 #{id}：{_paper_label(title, source_key)}
             source_key={source_key}，当前 {cur_count} 题
             确认追加？ y=确认 / 其他=取消 ›
     ```
     只有 `y`/`yes` 继续；否则打印 `[取消] 未追加，未做任何改动` 返回 None。非 TTY → 打印 `[ERROR] 非交互终端无法确认追加，未做任何改动` 返回 None。
   - 成功返回 `chosen.id`；调用方写入 `args._add_paper_id = pid` 与 `args._resolved_paper_id = pid`（`_resolved_paper_id` 供 5.5 模型标签使用）。取消/失败返回 rc 2。

### 3.3 `import_cli.py`：流程装配

`_execute`：

- 现有 `args.self_built` 分支继续：`skip_convert = True`、`skip_answers = True`，打印自建卷提示。
- `args.add` 时额外：
  - `args.skip_meta = True`（不跑第 4 步）、`args.skip_sections = True`（不跑第 6.5 步板块映射）。
  - 第 7/8/9 步的入 stage 条件增加 `and not getattr(args, "add", None)`（追加模式跳过识别问题扫描/人工补题/补题入库）。
  - `_resolve_file` 之后若 `not args.skip_load`：调用 `_resolve_add_target`；返回 None → `return 2`；否则设置 `args._add_paper_id` / `args._resolved_paper_id`。
  - `args.dry_run` 时**不把 load 阶段加入 stages**，并打印 `[dry-run] 跳过入库阶段：dry-run 不产出 published JSONL`（`--preview` 已互斥，不存在其它预览路径）；非 dry-run 正常加入 load 阶段。
  - Stage 标签：load 步显示 `5/9 db_loader（追加到试卷 #{pid}，增量）`。
- **不新增任何阶段**：extract / publish / load / 5.5 模型标签沿用现有 stage 列表与函数，只改 load 的 argv 与 skip 标记；6.5 板块映射在追加模式下跳过。

`load_argv(args)` 追加分支（位于 `reload_paper` 分支之后）：

```python
if getattr(args, "_add_paper_id", None) and not args.skip_load:
    argv = _common(args)
    exact = getattr(args, "_resolved_rel", None)
    if exact:
        argv += ["--file-exact", exact]
    elif args.file:
        argv += ["--file", args.file]
    argv += ["--append-paper-id", str(args._add_paper_id)]
    return argv
```

（追加模式不传 `--load-cards`，走 db_loader_cli 的专用追加分支；`--dry-run` 在 stages 装配时就不入 load 阶段。）

### 3.4 后续增强步骤复用情况

- **5.5 数学中考模型标签：复用现有入口，无需改动**：`_model_tags_entry` → `_paper_question_ids_for_model_tags(cfg, args)` 直接使用 `args._resolved_paper_id`（已设为目标卷 pid），查询目标卷内未打标的在架初中数学题；可能顺带给目标卷原有未打标题补标签（仅新增 `model_tagged_at`/标签行，不改题干/答案）。
- **6.5 语文板块映射：追加模式跳过**：`build_section_map.build_paper` 从目标卷自己的 md 解析大题区间并 `DELETE` + 重建该卷映射，目标卷 md 里没有追加题；跑它既会重写旧 map，也映射不了追加题。追加的新语文题带 `追加:{原组}` 前缀 `group_id`，不会误挂原卷大题 map；当前不自动归属任何板块、不进入板块练习（服务端 counts/start 按 `block IS NOT NULL` / `block IN (...)` 过滤，无映射即排除）。**追加时跳过 6.5，不会自动生成复核记录**；日后手动对该卷跑 `build_section_map --paper-id <卷> --apply`，才会按现有「非空 gid 无 map」口径生成复核项（后续若要自动归属另做）。
- `_resolved_subject_is_math(args)` 按新 md 路径首段判断；目标卷已校验同科，一致。

### 3.5 `db_loader_cli.py`：追加模式入口

- `parse_args` 新增隐蔽参数 `parser.add_argument("--append-paper-id", type=int, help=argparse.SUPPRESS)`。
- `main()` 在 `--reload-source` 分支之前处理：
  ```python
  if args.append_paper_id:
      return _run_append_paper(args, cfg)
  ```
- 文件末尾改为 `raise SystemExit(main())`，让 standalone 运行时 `_run_append_paper` 的 rc 2 真正成为退出码（`SystemExit(None)` 仍等价退出码 0，不改既有分支行为）；`import_cli` 进程内调用本来就读返回值。
- `_run_append_paper(args, cfg) -> int`：
  1. `published_dir = Path(args.input_dir) if args.input_dir else cfg.output_dir / "published"`。
  2. 收集 published JSONL：`scope = scope_from_args(args)`；
     `files = [p for p in sorted(published_dir.rglob("*.jsonl")) if _match_source(p.name, args.source) and match_scope(p.relative_to(published_dir), scope) and _match_kind(p, args)]`。
     - 0 个 → 打印 `[ERROR] published 下没有匹配到要追加的自建题 JSONL（--file-exact ...）`，rc 2。
     - >1 个 → 逐个打印，rc 2（不猜）。
  3. 读取 `qs`；空列表 → `[ERROR] 新自建题切出 0 题，未追加`，rc 2。
  4. 连接 DB（`try/finally: loader.close()` 包裹；异常时连接关闭回滚未提交事务），读取目标卷：
     ```sql
     SELECT ep.id, ep.title, ep.source_key, ep.year, ep.grade_band, s.code
     FROM exam_papers ep JOIN subjects s ON s.id = ep.subject_id
     WHERE ep.id = %s
     ```
     不存在 → error rc 2。
  5. 校验学科：从 published jsonl 相对路径首段用 `subject_code_for_parts(Path(rel).parts, default=None)` 推导；为 None 或与 `s.code` 不同 → error（打印两边学科）rc 2。
  6. 目标卷 `source` 尾段：`source_leaf = source_key.rstrip("/").rsplit("/", 1)[-1]`。
  7. `result = loader.append_questions_to_paper(qs, paper_id=pid, source=source_leaf, paper_year=row.year, paper_grade_band=row.grade_band, dry_run=args.dry_run)`（方法保留 `dry_run` 支持只读模拟；从 `import_cli` 进来时 dry-run 已在 stages 跳过本步）。
  8. 打印汇总：
     - dry-run：`[dry-run] 计划追加 {planned} 题（跳过已存在 {skipped} 题），当前本卷共 {total} 题`，逐条在原题号/新题号。
     - 实写：`[ok] 追加到试卷 #{pid}「{title}」{appended} 题（跳过已存在 {skipped} 题），本卷现共 {total} 题`；复用已有题时另打印提示。
  9. 返回 0。

### 3.6 `db_loader.py`：`append_questions_to_paper`

新增方法（**不改 `load_questions` 正常路径**）：

```python
def append_questions_to_paper(
    self, questions: list[dict], *, paper_id: int, source: str,
    paper_year: int | None = None, paper_grade_band: str | None = None,
    dry_run: bool = False,
) -> dict:
```

逻辑：

1. 读目标卷现有数据（只读）：
   - 已有题哈希集合：
     ```sql
     SELECT q.content_hash FROM paper_questions pq
     JOIN questions q ON q.id = pq.question_id WHERE pq.paper_id=%s
     ```
   - 编号基线：
     ```sql
     SELECT COALESCE(MAX(COALESCE(pq.group_order, q.group_order, pq.question_no)), 0),
            COALESCE(MAX(pq.question_no), 0),
            COUNT(*)
     FROM paper_questions pq JOIN questions q ON q.id = pq.question_id
     WHERE pq.paper_id=%s
     ```
     得 `base_go`、`base_no`、`current_total`。
2. 预取知识点字典 `kp_map`（同 `load_questions` 的 `SELECT id, subject_id, code FROM knowledge_points`）。
3. 循环前预收集本批兜底编号要避开的原题号：
   ```python
   used_offsets = {q.get("group_order") for q in questions
                   if isinstance(q.get("group_order"), int) and q.get("group_order") > 0}
   next_fallback = 1
   ```
   逐题（按 JSONL 行序）：
   - `chash = content_hash(content, opts, q.get("material_text"), q.get("material_url"))`，先做 `assert_materialized_images(...)`（与正常入库同校验，context 带 `paper_id` 与原题号）。
   - `chash in existing_hashes` → `skipped += 1`，打印 `[skip] 题{原题号} 内容已在试卷 #{paper_id} 中，跳过`，`continue`（不更新已有题）。
   - 偏移与编号（**题号与小问共号关键**）：
     ```python
     go_raw = q.get("group_order")
     if isinstance(go_raw, int) and go_raw > 0:
         offset = go_raw
     else:
         # 兜底不用行序：行序可能撞上别行的原题号（如 go=[2,None,3] 时行序 2 撞原题号 2）；
         # 也不用「已用最大偏移+1」：缺号行在前时仍会撞上后面行的原题号。
         while next_fallback in used_offsets:
             next_fallback += 1
         offset = next_fallback
         used_offsets.add(offset)
         next_fallback += 1
     new_go = base_go + offset
     new_no = base_no + offset      # 与 group_order 同一偏移；同 group_order 的小问共享 question_no
     ```
   - `group_id`：`raw_gid = q.get("group_id")`；`new_gid = f"追加:{raw_gid}" if raw_gid else None`。
   - `dry_run`：只记录 `plan`（`offset → new_go / new_no / new_gid`、题干前 40 字），不写；`existing_hashes.add(chash)` 后 continue。
   - 构造入库字段：`sid = _subject_id_by_code(normalize_subject(q.get("subject_id")))`；
     `source = source`（参数）；`source_year = paper_year if paper_year is not None else q.get("source_year")`；`grade_band = paper_grade_band or q.get("grade_band")`。
   - 去重复用：`qid = self._reusable_question(chash, opts)`；
     - `None` → `INSERT INTO questions (...)`（列同正常入库：`group_id=new_gid`、`group_order=new_go`、`sub_no` 原值、`type/difficulty/full_score/content/options/answer/explanation/approach/material_text/material_url/grade_band/source/source_year/content_hash/is_active (needs_review ? 0 : 1)`），`qid = LAST_INSERT_ID()`，`new_questions += 1`。
     - 非 `None` → 复用该行 `qid`（不改该行任何列；打印 `[reuse] 题{原题号} 复用题库已有题 #{qid}`），`reused += 1`。
   - 知识点：对 `q.get("knowledge_points") or []` 逐 code `INSERT IGNORE INTO question_knowledge_points (question_id, knowledge_point_id, role) VALUES (%s,%s,'primary')`（未知 code 告警跳过，同正常路径）。
   - 关联：`INSERT IGNORE INTO paper_questions (paper_id, question_id, question_no, group_id, group_order) VALUES (%s,%s,%s,%s,%s)`（`question_no=new_no`、`group_id=new_gid`、`group_order=new_go`）；再 `UPDATE paper_questions SET in_exam=%s WHERE paper_id=%s AND question_id=%s`（`_in_exam_for(sid, content)`）。
   - `existing_hashes.add(chash)`（同批重复题跳过）。
   - `appended = new_questions + reused`。
4. 收尾（非 `dry_run`）：
   - `total = SELECT COUNT(*) FROM paper_questions WHERE paper_id=%s`；
   - `UPDATE exam_papers SET question_count=%s WHERE id=%s`；
   - `dup = self._check_duplicate_numbers(paper_id)`，有则打印 `[WARN] paper=... 卷内题号重复：...`；
   - `self._conn.commit()`。
   - `dry_run` 时同一条 `COUNT(*)` 只读查询给 `total = current_total`（不写）。
5. 返回：
   ```python
   {"paper_id": paper_id, "appended": appended, "new_questions": new_questions,
    "reused": reused, "skipped": skipped, "total": total,
    "planned": len(plan), "plan": plan}
   ```
   `dry_run` 时 `appended/new_questions/reused = 0`、`planned = len(plan)`、`total = current_total`。

**不做**的事（关键约束）：不调用 `PAPER_QUESTION_RENUMBER_SQL`、不执行 `DELETE FROM paper_questions ... NOT IN (...)`、不调用 `_cleanup_orphan_questions`、不更新/覆盖目标卷原有 `questions` 行、不创建 `exam_papers` 行、不碰 `paper_section_map`。这些只在正常 `load_questions`/6.5 路径里发生（6.5 已在追加模式跳过）。

## 4. 边界与错误处理

| 场景 | 行为 |
|---|---|
| `--add` 关键词 0 命中 | 报错 rc 2，不跑 extract/publish/入库 |
| 多命中但非交互终端 | 列出候选 + 报错 rc 2，不写库 |
| 用户取消选择 / 确认非 `y` | 打印取消文案，rc 2，不跑后续阶段、不写库 |
| 目标卷不存在（解析后到入库前被删） | db_loader error rc 2 |
| 新自建题学科与目标卷学科不同 | 选目标时已过滤掉；入库前再次校验，不一致 error rc 2 |
| 新 md 路径推导不出学科 | `subject_code_for_parts(..., default=None)` 返回 None → error rc 2（不回退 math） |
| 新 md 切出 0 题 / published 找不到或匹配多份 | error rc 2，不写库 |
| 含 (1)(2) 小问的新题 | 两个小问 `group_order` 与 `question_no` 相同（`base + 原 group_order`），`sub_no` 分别 1/2；分段练习不拆批、选题测试选一次拿整题 |
| 新 md 原题号有缺号/非连续 | `offset` 用原 `group_order`；`question_no` 与 `group_order` 同步 |
| 同批混有缺 `group_order` 的行 | 兜底偏移避开本批**所有**原题号（含后面行的），不与任何行撞号 |
| 语文追加 | 新题 `group_id` 前缀 `追加:`；跳过 6.5 板块映射；不误挂原卷板块 map，暂不参与板块练习 |
| 新题全部与卷内已有题重复 | 成功：`appended=0, skipped=n`，不改动原卷其他数据（`question_count` 回写实际值） |
| 同一份新 md 重复跑同一命令 | 第二次全部跳过（同 `content_hash`），幂等 |
| 新 md 修改题干后重跑 | 当作新题追加到卷尾（已确认的取舍，不改表） |
| 同批 md 内两道题内容完全相同 | 第二道跳过（`existing_hashes` 批内更新） |
| 复用题库已有同题（别的卷） | 复用 `questions` 行；只新增 `paper_questions` 关联（`paper_questions.group_id` 写 `追加:` 前缀），不改原题 `source`/`group_id` |
| 图片路径 | 走 publish 正常物化到 `output/assets`；追加不涉及旧卷图片改动；入库前 `assert_materialized_images` 兜底 |
| `--add` + `--dry-run` | 解析并打印目标（多命中列候选 rc 2），不要求 `y`；extract/publish 干跑；**跳过第 5 步入库**（不产出 published JSONL，不报找不到文件） |
| `--add` + `--skip-load` | 不解析目标、不入库，只跑 extract/publish |
| 目标卷日后正常重导 / `--reload-paper` | 既有重导清理会摘掉追加关联（既有语义，不加保护；使用手册告知） |

## 5. 测试

- `tools/data-refinery/tests/test_import_cli_append.py`
  - `parse_args`：`--file X --self-built --add Y` 合法；缺 `--self-built`、缺 `--file`、空关键词、带 `--files`、带各互斥参数（`--preview/--answers/--fix-only/--cards-only/--questions-only/--reload-paper/--chinese-passages`）均 `SystemExit`。
  - `load_argv`：带 `_add_paper_id` 时输出 `--append-paper-id <pid>` + `--file-exact`，且不输出 `--load-cards`。
  - 候选筛选：同科过滤 + 空格分词全命中 title/source_key + NFKC 全半角兼容；实际题数取 `COUNT(*)` 而非 `question_count` 列。
  - 目标选择交互：0/1/多命中；多命中输入序号；确认仅 `y/yes` 通过，`n`/回车取消；非 TTY 拒绝选择与确认（用 monkeypatch `sys.stdin.isatty` 与输入流/helper 注入）。
  - 学科推导：路径首段不是学科名 → 返回 None 报错（断言不会回退成 math）。
  - stages 装配：`--add` 下 skip meta、skip sections(6.5)、skip 7/8/9 步；`_resolved_paper_id` 指向目标卷；`--add --dry-run` 不加入 load 阶段且无报错。
- `tools/data-refinery/tests/test_db_loader_append.py`
  - 用假连接（参考现有 `test_db_loader.py` 对 `_query/_exec` 的替身方式）验证：
    - 题号偏移：`group_order = base_go + go`、`question_no = base_no + go`；缺失 `group_order` 用避开本批原题号的兜底偏移（用例：`go=[2,None,3]` 与缺号行在前的混排，断言无撞号）；
    - **小问共号**：两行同 `group_order`、`sub_no=1/2` 的题得到相同 `question_no`/`group_order`；
    - `source`/`source_year`/`grade_band` 改写、`group_id` 前缀 `追加:`（空 `group_id` 保持 NULL）；
    - 重复哈希跳过、批内重复跳过、复用已有行不改原行只插关联；
    - `paper_questions` 插入与 `question_count` 回写、**不执行** `DELETE FROM paper_questions`/`PAPER_QUESTION_RENUMBER_SQL`/`_cleanup_orphan_questions`；
    - `dry_run` 不写库且返回 `planned`/`total` 正确。
- `tools/data-refinery/tests/test_db_loader_cli.py`
  - `--append-paper-id` 路由到追加分支（不进入普通 `--load-cards`/full-reload）；published 匹配不到/多份报错 rc 2；学科不一致报错 rc 2（`default=None` 不回退 math）。
  - standalone 入口 `raise SystemExit(main())` 后 rc 2 能被外层看到。
- 不新增真实 DB 集成测试（与现有数据管线测试风格一致：用替身/局部 fake）。

## 6. 文档

- `src/import_cli.py` 顶部用法示例与 argparse epilog 增加：
  ```
  python src/import_cli.py --file "自建专项题2" --self-built --add "自建专项题1"   # 追加自建题到已有试卷
  ```
- `docs/data-refinery-使用手册.md`：在自建专题卷说明后补 `--add` 用法、匹配/选择/确认流程、跳过步骤与重复保护；注明：
  - 追加的语文题暂不参与板块练习（未映射板块；不会自动产生复核记录，需手动对该卷跑 `build_section_map --paper-id` 才进复核清单）；
  - 目标卷日后若被正常重导/`--reload-paper`，追加关联会被既有重导清理摘掉。
- 不改 `docs/constraints/数据管线.md`（无新增硬约束）。

## 7. 不在本次范围

- 不做「记录追加来源、支持同 md 改内容后覆盖/升级上次追加题」（已确认只防重复、不改表）。
- 不做删除/替换目标卷已有题、不做重排原卷题号。
- 不做追加语文题的自动板块归属（当前只加前缀隔离，不重建 6.5）。
- 不改 Web/Server 展示、不改数据库表结构、不改现有 `--self-built` 独立建卷行为。
