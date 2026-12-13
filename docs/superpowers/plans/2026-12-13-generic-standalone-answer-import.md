# Generic 理科纯答案导入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `import_cli --answers <答案 PDF>` 只凭数据库题号即可解析 generic 理科纯答案并写回题库。

**Architecture:** 导入编排先读 `paper_questions` 的卷面题号，再把它作为内部参数传给答案提取。generic 策略直接解析参考答案区，不切题干；共享答案块解析器负责区间答案和缺号边界。

**Tech Stack:** Python 3、pytest、pymysql、现有 answer_region / answer_blocks / answer_doc / answer_importer。

## Global Constraints

- `--answers` 用户命令不得增加参数。
- answer importer 仍按 `(paper_id, question_no)` 定位并写 `answer_verified=1`。
- 不读取试卷 Markdown，不把题干与答案拼接。
- 答案数量与区间题号数量不一致时整段不写，不猜测。
- 只有结构证据明确时才修复缺失题号；没有证据时跳过并记录 issue。
- 保持语文答案策略和现有英语区间答案行为不变。

---

### Task 1: 共享区间答案块

**Files:**
- Modify: `tools/data-refinery/src/answer_blocks.py`
- Modify: `tools/data-refinery/src/answer_region.py`
- Test: `tools/data-refinery/tests/test_answer_blocks.py`

**Interfaces:**
- Produces: `AnswerBlock(kind="grouped")`
- Produces: `parse_grouped_answer_block(block, expected_numbers) -> tuple[list[AnswerFragment], list[AnswerIssue]]`

- [ ] **Step 1: 写失败测试**

```python
def test_grouped_range_answers_expand_single_and_multi_choice():
    result = parse_answer_region(
        [
            AnswerLine(1, "1-3: A B C"),
            AnswerLine(2, "4-5: AD BCD"),
        ],
        [AnswerQuestion(no=n, group_id=None) for n in range(1, 6)],
        first_line_no=1,
    )
    assert {f.question_no: f.text for f in result.fragments} == {
        1: "A", 2: "B", 3: "C", 4: "AD", 5: "BCD",
    }


def test_grouped_range_answer_count_mismatch_does_not_guess():
    result = parse_answer_region(
        [AnswerLine(1, "1-3: AB")],
        [AnswerQuestion(no=n, group_id=None) for n in range(1, 4)],
        first_line_no=1,
    )
    assert result.fragments == []
    assert any(i.code == "grouped_answer_count_mismatch" for i in result.issues)
```

- [ ] **Step 2: 运行测试确认 RED**

Run:

```bash
cd tools/data-refinery
pytest -q tests/test_answer_blocks.py::test_grouped_range_answers_expand_single_and_multi_choice tests/test_answer_blocks.py::test_grouped_range_answer_count_mismatch_does_not_guess
```

Expected: FAIL；两个区间块被归为 unknown，没有解析出答案。

- [ ] **Step 3: 实现区间块**

在 `answer_blocks.py` 增加：

```python
_GROUPED_ANSWER_RE = re.compile(
    r"^\s*#{0,6}\s*(?P<start>\d{1,2})\s*[-–—~～至]\s*"
    r"(?P<end>\d{1,2})\s*[:：]\s*(?P<answers>.+?)\s*$"
)


def parse_grouped_answer_block(
    block: AnswerBlock,
    expected_numbers: list[int],
) -> tuple[list[AnswerFragment], list[AnswerIssue]]:
    text = "\n".join(line.text for line in block.lines).strip()
    match = _GROUPED_ANSWER_RE.match(text)
    if match is None:
        return [], [AnswerIssue(
            code="answer_block_unparsed",
            severity="error",
            message="未知答案块，未做猜测",
            question_no=None,
            line_start=block.lines[0].line_no,
            line_end=block.lines[-1].line_no,
            excerpt=text[:200],
        )]
    start, end = int(match.group("start")), int(match.group("end"))
    numbers = list(range(start, end + 1))
    allowed = set(expected_numbers)
    if start > end or any(number not in allowed for number in numbers):
        return [], [AnswerIssue(
            code="grouped_answer_out_of_scope",
            severity="error",
            message=f"区间答案 {start}-{end} 超出目标试卷题号",
            question_no=None,
            line_start=block.lines[0].line_no,
            line_end=block.lines[-1].line_no,
            excerpt=text[:200],
        )]
    raw = match.group("answers").strip()
    tokens = [token for token in re.split(r"[\s,，、]+", raw) if token]
    if len(tokens) != len(numbers):
        compact = re.sub(r"[\s,，、]+", "", raw)
        tokens = list(compact) if re.fullmatch(r"[A-Ha-h]+", compact) else []
    if len(tokens) != len(numbers) or any(
        not re.fullmatch(r"[A-Ha-h]{1,4}", token) for token in tokens
    ):
        return [], [AnswerIssue(
            code="grouped_answer_count_mismatch",
            severity="error",
            message=(
                f"区间答案 {start}-{end} 声明 {len(numbers)} 题，"
                f"实际 {len(tokens)} 个答案，整段不展开"
            ),
            question_no=None,
            line_start=block.lines[0].line_no,
            line_end=block.lines[-1].line_no,
            excerpt=text[:200],
        )]
    return [
        AnswerFragment(
            question_no=number,
            text=token.upper(),
            block_kind="grouped",
            line_start=block.lines[0].line_no,
            line_end=block.lines[-1].line_no,
        )
        for number, token in zip(numbers, tokens)
    ], []
```

`split_answer_blocks()` 在分组标题之后、表格之前识别该行并生成 `AnswerBlock("grouped", (line,), group_id)`；其他块扫描遇到下一行 grouped 时也要断开。`answer_region._parse_block()` 增加 grouped 分支。

- [ ] **Step 4: 运行测试确认 GREEN**

Run:

```bash
cd tools/data-refinery
pytest -q tests/test_answer_blocks.py tests/subject_strategies/test_english.py
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/answer_blocks.py tools/data-refinery/src/answer_region.py tools/data-refinery/tests/test_answer_blocks.py
git commit -m "feat(refinery): parse grouped answer ranges"
```

### Task 2: 缺号结构修复

**Files:**
- Modify: `tools/data-refinery/src/answer_blocks.py`
- Test: `tools/data-refinery/tests/test_answer_blocks.py`

**Interfaces:**
- Produces issue code: `answer_number_gap_repaired`
- Produces issue code: `answer_number_gap_ambiguous`
- Produces issue code: `answer_subquestion_missing`

- [ ] **Step 1: 写失败测试**

```python
def test_single_missing_number_repeated_subquestion_splits_without_pollution():
    result = parse_answer_region(
        [AnswerLine(
            1,
            "29. (1) q29-step\n\n(2) q29-final\n\n"
            "(2) q30-step\n\n(3) q30-table",
        )],
        [AnswerQuestion(no=n, group_id=None) for n in (29, 30, 31)],
        first_line_no=1,
    )
    got = {f.question_no: f.text for f in result.fragments}
    assert got[29] == "(1) q29-step\n\n(2) q29-final"
    assert got[30] == "(2) q30-step\n\n(3) q30-table"
    assert "q30" not in got[29]
    assert any(i.code == "answer_number_gap_repaired" for i in result.issues)
    assert any(i.code == "answer_subquestion_missing" for i in result.issues)


def test_missing_number_without_structure_is_ambiguous_and_skipped():
    result = parse_answer_region(
        [AnswerLine(1, "29. q29\n\nunknown q30\n\n31. q31")],
        [AnswerQuestion(no=n, group_id=None) for n in (29, 30, 31)],
        first_line_no=1,
    )
    got = {f.question_no for f in result.fragments}
    assert 29 not in got
    assert got == {31}
    assert any(i.code == "answer_number_gap_ambiguous" for i in result.issues)
```

- [ ] **Step 2: 运行测试确认 RED**

Run:

```bash
cd tools/data-refinery
pytest -q tests/test_answer_blocks.py::test_single_missing_number_repeated_subquestion_splits_without_pollution tests/test_answer_blocks.py::test_missing_number_without_structure_is_ambiguous_and_skipped
```

Expected: FAIL；第 30 题内容仍并进第 29 题，或 ambiguous issue 不存在。

- [ ] **Step 3: 实现受限拆分**

在 `parse_numbered_block()` 中，当相邻 markers 的题号差为 2 时：

```python
_TOP_SUBQUESTION_RE = re.compile(
    r"(?m)^\s*[（(]\s*(?P<label>\d{1,2})\s*[）)]"
)


def _split_missing_number_by_subquestion(
    answer: str,
    missing_no: int,
) -> tuple[str, str] | None:
    seen: set[int] = set()
    for match in _TOP_SUBQUESTION_RE.finditer(answer):
        label = int(match.group("label"))
        if label in seen:
            head = answer[:match.start()].rstrip()
            tail = answer[match.start():].strip()
            if head and tail:
                return head, tail
        seen.add(label)
    return None
```

拆分成功时生成当前题和 `missing_no` 两部分，并追加：

- `answer_number_gap_repaired` warning；
- 缺失题第一部分小问号大于 1 时的 `answer_subquestion_missing` warning。

拆分失败时当前块不输出答案，并追加 `answer_number_gap_ambiguous`。

- [ ] **Step 4: 运行测试确认 GREEN**

Run:

```bash
cd tools/data-refinery
pytest -q tests/test_answer_blocks.py tests/test_answer_block_corpus.py
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/answer_blocks.py tools/data-refinery/tests/test_answer_blocks.py
git commit -m "fix(refinery): split missing answer number at subquestion reset"
```

### Task 3: generic 纯答案解析

**Files:**
- Modify: `tools/data-refinery/src/subject_strategies/generic.py`
- Modify: `tools/data-refinery/src/answer_extract_cli.py`
- Test: `tools/data-refinery/tests/subject_strategies/test_natural_sciences.py`
- Test: `tools/data-refinery/tests/test_answer_extract_cli.py`

**Interfaces:**
- Produces: `BlockAnswerMixin.extract_answers_with_numbers(text, md_path, numbers) -> list[ExtractedAnswer]`
- Produces CLI argument: `--question-numbers 1,2,3`

- [ ] **Step 1: 写失败测试**

```python
def test_physics_standalone_answers_use_external_question_numbers():
    text = """## 参考答案

1-2: A BD

3. 第三题答案
"""
    answers = get_strategy("physics").extract_answers_with_numbers(
        text,
        Path("物理/初中/first/2026/答案.md"),
        [1, 2, 3],
    )
    assert {a.no: a.answer for a in answers if a.no > 0} == {
        1: "A", 2: "BD", 3: "第三题答案",
    }
```

- [ ] **Step 2: 运行测试确认 RED**

Run:

```bash
cd tools/data-refinery
pytest -q tests/subject_strategies/test_natural_sciences.py::test_physics_standalone_answers_use_external_question_numbers
```

Expected: FAIL with `AttributeError: extract_answers_with_numbers`。

- [ ] **Step 3: 实现纯答案入口**

在 `generic.py` 增加：

```python
def extract_answers_with_numbers(
    text: str,
    md_path: Path,
    numbers: list[int],
    strategy,
) -> list[ExtractedAnswer]:
    lines = text.splitlines()
    answer_index = next(
        (i for i, line in enumerate(lines) if is_answer_keyword(line)),
        None,
    )
    if answer_index is None:
        return [ExtractedAnswer(
            no=0,
            issues=[f"{md_path.name} 未找到参考答案段"],
        )]
    answer_lines = [
        AnswerLine(line_no=i + 1, text=line)
        for i, line in enumerate(lines[answer_index:], start=answer_index)
    ]
    questions = [
        AnswerQuestion(no=number, group_id=None)
        for number in sorted(set(numbers))
    ]
    result = strategy.parse_answers(
        answer_lines,
        questions,
        first_line_no=answer_index + 1,
    )
    return _answers_from_parse_result(result, questions)
```

把 `parse_result` 转 `ExtractedAnswer` 的循环抽成 `_answers_from_parse_result()`，保留每题 issue_details 和全局 no=0 issue。`BlockAnswerMixin` 提供 `extract_answers_with_numbers()` 转发到该函数。

`answer_extract_cli.py` 增加 `--question-numbers`。有该参数时调用 `strategy.extract_answers_with_numbers()`；没有合法正题号或没有任何答案时返回 2。

- [ ] **Step 4: 运行测试确认 GREEN**

Run:

```bash
cd tools/data-refinery
pytest -q tests/subject_strategies/test_natural_sciences.py tests/test_answer_extract_cli.py
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/subject_strategies/generic.py tools/data-refinery/src/answer_extract_cli.py tools/data-refinery/tests/subject_strategies/test_natural_sciences.py tools/data-refinery/tests/test_answer_extract_cli.py
git commit -m "feat(refinery): parse standalone generic answers by question numbers"
```

### Task 4: import_cli 数据库题号接入

**Files:**
- Modify: `tools/data-refinery/src/import_cli.py`
- Test: `tools/data-refinery/tests/test_import_cli.py`

**Interfaces:**
- Consumes: `answer_extract_cli --question-numbers`
- Produces: `_lookup_paper_question_numbers(cfg, paper_id) -> list[int]`

- [ ] **Step 1: 写失败测试**

```python
def test_pdf_answers_passes_database_question_numbers(monkeypatch, tmp_path):
    monkeypatch.setattr(
        import_cli,
        "_lookup_paper_question_numbers",
        lambda cfg, pid: [1, 2, 3],
    )
    case = TestAnswersFileEntry()
    rc, _, extract_calls, _, _ = case._run_pdf(monkeypatch, tmp_path)
    assert rc == 0
    assert "--question-numbers" in extract_calls[0]
    index = extract_calls[0].index("--question-numbers")
    assert extract_calls[0][index + 1] == "1,2,3"
```

- [ ] **Step 2: 运行测试确认 RED**

Run:

```bash
cd tools/data-refinery
pytest -q tests/test_import_cli.py::test_pdf_answers_passes_database_question_numbers
```

Expected: FAIL；extract 参数中没有 `--question-numbers`。

- [ ] **Step 3: 实现题号查询和传递**

在 `import_cli.py` 增加：

```python
def _lookup_paper_question_numbers(cfg, paper_id: int) -> list[int]:
    import pymysql

    conn = pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
        connect_timeout=5,
    )
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT question_no FROM ("
                " SELECT DISTINCT pq.question_no, pq.group_order, q.sub_no"
                " FROM paper_questions pq"
                " JOIN questions q ON q.id=pq.question_id"
                " WHERE pq.paper_id=%s"
                ") t ORDER BY group_order, sub_no, question_no",
                (paper_id,),
            )
            return [int(row[0]) for row in cur.fetchall()]
    finally:
        conn.close()
```

`_run_pdf_answers()` 在定位 paper_id 后、转换 PDF 前调用该函数。空清单直接返回 2。调用 `answer_extract_cli.main()` 时追加：

```python
"--question-numbers", ",".join(map(str, question_numbers)),
```

- [ ] **Step 4: 运行测试确认 GREEN**

Run:

```bash
cd tools/data-refinery
pytest -q tests/test_import_cli.py tests/test_answer_extract_cli.py
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/import_cli.py tools/data-refinery/tests/test_import_cli.py
git commit -m "feat(refinery): pass paper question numbers to standalone answers"
```

### Task 5: 真实海淀答案验证

**Files:**
- Output verification: `tools/data-refinery/output/answers/物理-初三(上)-202607-海淀-期末-答案.md`

**Interfaces:**
- Consumes: `extract_answers_with_numbers()`

- [ ] **Step 1: 真实文件 dry-run**

Run:

```bash
cd tools/data-refinery
python src/answer_extract_cli.py \
  --input-dir output/md/物理/初中/first/2026/物理-初三(上)-202607-海淀-期末-答案 \
  --file 物理-初三\(上\)-202607-海淀-期末-答案 \
  --subject physics \
  --question-numbers 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34 \
  --no-llm --dry-run
```

Expected:

- 有答案 33 题；
- 第 1–29、31–34 有答案；
- 第 29 题不包含“更换不同阻值的定值电阻”；
- 第 30 题包含该步骤和 `P=UI`；
- 第 30 题记录缺失 `(1)` issue。

- [ ] **Step 2: 全链路 dry-run**

Run:

```bash
cd tools/data-refinery
python src/import_cli.py \
  --answers "/Users/lichao/Downloads/claude/imooc/ai_k12/tools/crawler/data/物理/初中/first/2026/物理-初三(上)-202607-海淀-期末-答案.pdf" \
  --paper-id 1502 --dry-run
```

Expected: importer dry-run 输出待更新题号与答案 diff；不写数据库。

### Task 6: 全量验证

**Files:**
- No source files changed.

- [ ] **Step 1: 运行答案链回归**

Run:

```bash
cd tools/data-refinery
pytest -q tests/test_answer_blocks.py tests/test_answer_block_corpus.py tests/test_answer_extract_cli.py tests/test_import_cli.py tests/subject_strategies/test_natural_sciences.py tests/subject_strategies/test_english.py tests/subject_strategies/test_chinese_answers.py
```

Expected: 全部通过。

- [ ] **Step 2: 运行静态检查**

Run:

```bash
git diff --check
python -m compileall -q tools/data-refinery/src
```

Expected: 两条均 exit 0。

- [ ] **Step 3: 检查工作树**

Run:

```bash
git status --short
```

Expected: 只包含本次实现文件，不包含用户已有的无关修改。
