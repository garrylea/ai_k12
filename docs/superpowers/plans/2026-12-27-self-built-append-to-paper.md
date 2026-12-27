# 自建题追加到已有试卷（import_cli --add）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `import_cli.py --file <新自建题> --self-built --add <关键词>` 把新自建题切出的题目追加到关键词匹配到的已有试卷，并在目标确认后入库。

**Architecture:** 只在 `tools/data-refinery` 内改动：`import_cli.py` 负责参数校验、同科目标筛选/选择/确认和阶段装配；`db_loader_cli.py` 增加 `--append-paper-id` 只读校验 published JSONL/目标卷后委派；`db_loader.py` 新增 `append_questions_to_paper` 追加写入方法（不改 `load_questions`）。不改数据库结构、不改 Web/Server。

**Tech Stack:** Python 3 / argparse / pytest / pymysql（测试用假连接/替身，不连真实库）。

## Global Constraints

- 小问共号：追加题 `question_no` 与 `group_order` 用同一偏移（原 `group_order`，缺失时用避开本批所有原题号的兜底偏移）；`sub_no` 不变。
- `group_id` 非空时新题前缀 `追加:`；空 `group_id` 保持 NULL。
- 新插入行 `source` = 目标卷 `source_key` 尾段；`source_year`/`grade_band` 优先目标卷值。
- 复用已有题不改 `questions` 行，只插 `paper_questions` 关联（关联的 `group_id` 写前缀）。
- 绝不执行 `DELETE FROM paper_questions ...`、`PAPER_QUESTION_RENUMBER_SQL`、`_cleanup_orphan_questions`，不新建/更新 `exam_papers`（仅 `question_count` 回写）。
- 学科推导必须 `subject_code_for_parts(..., default=None)`，不得回退 `math`。
- 追加模式跳过 paper_meta(4)、sections(6.5)、review/fix/apply(7/8/9)；`--dry-run` 跳过第 5 步入库。
- 目标确认必须交互输入 `y`/`yes`；非 TTY 拒绝选择与确认。
- 不改数据库表结构。

---

### Task 1: `import_cli.py` 参数与 `load_argv`

**Files:**
- Modify: `tools/data-refinery/src/import_cli.py`
- Test: `tools/data-refinery/tests/test_import_cli_append.py`

**Interfaces:**
- Produces: `parse_args` 支持 `--add`；`load_argv(args)` 在 `args._add_paper_id` 存在时返回 `[... --file-exact <rel> --append-paper-id <pid>]`
- Consumes: 现有 `_common(args)`、`args.flags`

- [ ] **Step 1: 写失败测试** `test_import_cli_append.py`：
```python
import pytest
from import_cli import parse_args, load_argv

def test_add_requires_self_built_and_file():
    with pytest.raises(SystemExit):
        parse_args(["--file", "自建专项题2", "--add", "自建专项题1"])
    with pytest.raises(SystemExit):
        parse_args(["--file", "自建专项题2", "--self-built", "--add", " "])
    with pytest.raises(SystemExit):
        parse_args(["--files", "自建专项题2", "--self-built", "--add", "自建专项题1"])
    for flag in (["--preview"], ["--answers", "x.md"], ["--fix-only"],
                 ["--cards-only"], ["--questions-only"], ["--reload-paper"],
                 ["--chinese-passages"]):
        with pytest.raises(SystemExit):
            parse_args(["--file", "x", "--self-built", "--add", "卷", *flag])

def test_load_argv_add_branch_uses_append_paper_id():
    args = parse_args(["--file", "自建专项题2", "--self-built", "--add", "自建专项题1"])
    args._add_paper_id = 123
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    argv = load_argv(args)
    assert "--append-paper-id" in argv and argv[argv.index("--append-paper-id") + 1] == "123"
    assert "--file-exact" in argv and "数学/初中/自建题/自建专项题2" in argv
    assert "--load-cards" not in argv
```
- [ ] **Step 2: 运行测试确认失败**：`pytest tests/test_import_cli_append.py -q`
- [ ] **Step 3: 实现**：
  - `parse_args` 增加 `--add`（文案按 spec §3.1）。
  - 参数校验按 spec §3.1；`answers` 冲突清单补 `(args.add, "--add")`，`fix_only`、`chinese_passages` 冲突清单也补 `(args.add, "--add")`。
  - `load_argv` 在 `reload_paper` 分支之后加 `_add_paper_id` 分支。
- [ ] **Step 4: 运行测试通过**：`pytest tests/test_import_cli_append.py -q`
- [ ] **Step 5: Commit**：`git add ... && git commit -m "feat(refinery): import_cli --add 参数与追加 load argv"`

### Task 2: `import_cli.py` 目标试卷筛选/选择/确认与阶段装配

**Files:**
- Modify: `tools/data-refinery/src/import_cli.py`
- Test: `tools/data-refinery/tests/test_import_cli_append.py`

**Interfaces:**
- `_papers_for_subject(cfg, subject_code) -> list[tuple[int, str, str, int]]`（id,title,source_key,cur_count）
- `_filter_add_candidates(rows, keyword) -> list[tuple[int, str, str, int]]`
- `_resolve_add_target(args, cfg) -> int | None`
- Consumes: `_keyword_tokens`/`_matches_tokens`/`_paper_label`/`_papers_for_subject`；`subject_code_for_parts(..., default=None)`

- [ ] **Step 1: 写失败测试**：
  - `_filter_add_candidates`：空格分词全命中 title/source_key；NFKC 全半角；不匹配异词返回空。
  - `_resolve_add_target`：0 命中打印错误返回 None；1 命中非 TTY 拒绝确认；TTY 输入 `y` 返回 pid、输入 `n` 取消；多命中非 TTY 报错、TTY 输入序号+`y` 返回 pid；`--dry-run` 不要求 `y` 直接返回 pid（多命中仍拒绝）；路径学科推导不出（如 `数学x/...`）报错不返回数学卷。
  - stages：monkeypatch stages mains + `_collect_candidates` + `_resolve_file` 走通 `--file X --self-built --add Y`：paper_meta/section/review 不跑，`db_loader_main` 收到 `--append-paper-id`；`--add --dry-run` 时 `db_loader_main` 不被调用且 rc 0。
- [ ] **Step 2: 运行测试确认失败**
- [ ] **Step 3: 实现** `_papers_for_subject` / `_filter_add_candidates` / `_resolve_add_target` 与 `_execute` 装配（skip_meta、skip_sections、skip 7/8/9、dry-run 跳过 load stage、设置 `_add_paper_id` 与 `_resolved_paper_id`）。
- [ ] **Step 4: 运行测试通过**
- [ ] **Step 5: Commit**

### Task 3: `db_loader.py` 追加写入方法

**Files:**
- Modify: `tools/data-refinery/src/db_loader.py`
- Test: `tools/data-refinery/tests/test_db_loader_append.py`

**Interfaces:**
- `DbLoader.append_questions_to_paper(self, questions, *, paper_id, source, paper_year=None, paper_grade_band=None, dry_run=False) -> dict`
- 返回 `{"paper_id","appended","new_questions","reused","skipped","total","planned","plan"}`

- [ ] **Step 1: 写失败测试**（假 `_query`/`_exec` 替身，参考 `test_db_loader.py::_make_loader`）：
  - 编号：base_go/base_no 偏移；两行同 group_order、sub_no=1/2 得到相同 question_no/group_order；`go=[2,None,3]` 时缺失行兜底偏移避开 2/3。
  - 字段：`source`/`source_year`/`grade_band`、`group_id` 前缀 `追加:`（空保持 None）。
  - 重复：已有 hash 跳过；批内相同 hash 第二次跳过；复用已有题不改原行只插关联。
  - 写库：paper_questions INSERT、question_count 回写；断言未出现 `DELETE FROM paper_questions`、`PAPER_QUESTION_RENUMBER_SQL`；dry_run 无写操作且 planned/total 正确。
- [ ] **Step 2: 运行测试确认失败**
- [ ] **Step 3: 实现** `append_questions_to_paper`（按 spec §3.6，含兜底偏移 `used_offsets`/`next_fallback`）。
- [ ] **Step 4: 运行测试通过**
- [ ] **Step 5: Commit**

### Task 4: `db_loader_cli.py` 追加模式入口

**Files:**
- Modify: `tools/data-refinery/src/db_loader_cli.py`
- Test: `tools/data-refinery/tests/test_db_loader_cli.py`

**Interfaces:**
- `--append-paper-id <int>` 隐藏参数；`_run_append_paper(args, cfg) -> int`
- `main()` 返回 `_run_append_paper` 的 rc；文件末尾 `raise SystemExit(main())`

- [ ] **Step 1: 写失败测试**：
  - mock `RefineryConfig`/`DbLoader`：`--append-paper-id` 路由到追加分支，不调用 `load_questions`/reset；published 匹配 0 个或多份 rc 2；学科不一致 rc 2；路径首段非学科名时 rc 2（不得回退 math）；正常时调用 `append_questions_to_paper` 传 `source=leaf`、`paper_year`、`paper_grade_band` 并返回 0；`loader.close()` 被调用。
- [ ] **Step 2: 运行测试确认失败**
- [ ] **Step 3: 实现** 按 spec §3.5：导入 `subject_code_for_parts`，加 `_run_append_paper`，`try/finally loader.close()`，DB 读目标卷、学科校验（`default=None`）、构造 argv 结果打印，`raise SystemExit(main())`。
- [ ] **Step 4: 运行测试通过**
- [ ] **Step 5: Commit**

### Task 5: 文档与全量验证

**Files:**
- Modify: `tools/data-refinery/src/import_cli.py`（顶部 docstring 示例与 epilog）
- Modify: `docs/data-refinery-使用手册.md`
- Test: 现有全量 pytest + 新增测试

- [ ] **Step 1: 更新 import_cli 示例/epilog 与使用手册**（--add 用法、匹配/选择/确认、跳过步骤与重复保护、语文板块限制、目标卷重导会摘掉追加关联）。
- [ ] **Step 2: 运行 `pytest tests/test_import_cli_append.py tests/test_db_loader_append.py tests/test_db_loader_cli.py tests/test_import_cli.py tests/test_db_loader.py -q`**
- [ ] **Step 3: 运行全量 `pytest -q`（data-refinery）确认无回归**
- [ ] **Step 4: Commit**
