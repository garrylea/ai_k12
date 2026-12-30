"""自建专题卷：答案小标题归一 + 四列拆分 + 非标准目录元数据。"""

from pathlib import Path

from question_splitter import split_page_result
from self_built import (build_self_built_meta, materialize_self_built_images,
                        normalize_self_built_markdown)
from subject_strategies import get_strategy

REL = Path("数学/初中/自建题/自建专项题1.md")

SAMPLE = """## 试卷

1. 若 $a>0$，判断 $a+1>0$ 是否正确，并说明理由。

2. 判断 $|x| \\geq 0$ 是否正确，并说明理由。

## 参考答案

1.
### 答案
正确。

### 思路
由 $a>0$ 得 $a+1>1>0$。

### 解析
因为 $a>0$，所以 $a+1>0$。

<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>

2.
### 答案
正确。

### 思路
绝对值非负。

### 解析
$|x| \\geq 0$ 对任意实数成立。
"""


def test_normalize_adds_colons_and_maps_jiexi():
    text, changed = normalize_self_built_markdown(SAMPLE)
    assert changed > 0
    assert "# 参考答案" in text
    assert "### 答案：" in text
    assert "### 思路：" in text
    assert "### 详解：" in text
    # 题目区/正文里的「解析」不应被带冒号
    assert "### 解析\n" not in text


def test_normalize_is_idempotent():
    once, _ = normalize_self_built_markdown(SAMPLE)
    twice, changed = normalize_self_built_markdown(once)
    assert twice == once
    assert changed == 0


def test_normalize_only_touches_answer_section():
    text = (
        "## 试卷\n\n1. 题干\n### 解析\n这是题目里的说明\n\n"
        "## 参考答案\n\n1.\n### 答案\n正确。\n"
    )
    out, _ = normalize_self_built_markdown(text)
    assert "### 解析\n这是题目里的说明" in out   # 题目区不动
    assert "### 答案：" in out                   # 答案区归一


def test_split_gives_four_columns():
    text, _ = normalize_self_built_markdown(SAMPLE)
    result = split_page_result(text, REL, strategy=get_strategy("math"))
    assert len(result.questions) == 2

    first, second = result.questions
    assert first.answer.strip() == "正确。"
    assert "a>0" in (first.approach or "")
    assert "因为 $a>0$" in (first.explanation or "")
    assert "<svg" in (first.explanation or "")

    assert second.answer.strip() == "正确。"
    assert (second.approach or "").strip() == "绝对值非负。"
    assert "$|x| \\geq 0$" in (second.explanation or "")


# 老师手写解析常用「一、二、三」分步（找对称点 / 列条件 / 联立）。这些行
# 与正式卷的「一、选择题」大题标题长得一样，旧逻辑会在中途把该题解析截断，
# 其余内容落进 unknown 块被丢弃（2026-12-04 初三上期末-代数综合压轴 Q2）。
STRUCTURED_EXPLANATION = """## 试卷

1. 求 $b$ 的值。

2. 求 $m$ 的取值范围。

## 参考答案

1.
### 答案
$b=-2$
### 思路
代入求解。
### 解析
将点 $(2,3)$ 代入得 $b=-2$。

2.
### 答案
$m\\le -2$ 或 $m>1$
### 思路
先求对称点。
### 解析
由第 1 问得抛物线 $y=x^{2}-2x+3$。

一、找对称点

设对称点为 $M'$，则 $x_{M'}=2-m$。

二、列等价条件

条件一：$M'$ 与 $M$ 不重合。

三、联立

去掉 $m=1$，得 $m\\le -2$ 或 $m>1$。
"""


def test_self_built_explanation_keeps_chinese_subheadings():
    """自建卷解析里的「一、二、三」分步不能被当成大题标题截断。"""
    text, _ = normalize_self_built_markdown(STRUCTURED_EXPLANATION)
    result = split_page_result(
        text, REL, strategy=get_strategy("math"), self_built=True,
    )
    assert len(result.questions) == 2

    first, second = result.questions
    assert first.answer.strip() == "$b=-2$"
    explanation = second.explanation or ""
    for marker in ("一、找对称点", "二、列等价条件", "三、联立"):
        assert marker in explanation
    assert "去掉 $m=1$" in explanation
    assert not [
        issue for issue in result.answer_result.issues
        if issue.code == "answer_block_unparsed"
    ]


# 每题的答案/思路/解析都带「(1)(2)」小问号。旧逻辑把第 2 题的解析从
# 第 1 题块里按重复小问号劈出来、并丢弃真正的第 2 题块（2026-12-30 西城数学错题整理）。
MULTI_SUBQUESTION_SAMPLE = """## 试卷

1. 已知 $a=1$。（1）求 $a+1$；（2）求 $a+2$。

2. 已知 $b=2$。（1）求 $b+1$；（2）求 $b+2$。

## 参考答案

1.
### 答案
（1）$2$；（2）$3$。
### 思路
（1）代入 $a=1$ 求和；（2）同理。
### 解析
（1）$a+1=2$；
（2）$a+2=3$。

2.
### 答案
（1）$3$；（2）$4$。
### 思路
（1）代入 $b=2$ 求和；（2）同理。
### 解析
（1）$b+1=3$；
（2）$b+2=4$。
"""


def test_self_built_repeated_subquestions_do_not_spill_to_next_question():
    text, _ = normalize_self_built_markdown(MULTI_SUBQUESTION_SAMPLE)
    result = split_page_result(
        text, REL, strategy=get_strategy("math"), self_built=True,
    )
    assert len(result.questions) == 2

    first, second = result.questions
    assert first.answer.strip() == "（1）$2$；（2）$3$。"
    assert "代入 $a=1$" in (first.approach or "")
    assert "a+2=3" in (first.explanation or "")

    assert second.answer.strip() == "（1）$3$；（2）$4$。"
    assert "代入 $b=2$" in (second.approach or "")
    assert "b+2=4" in (second.explanation or "")
    assert not [
        issue for issue in result.answer_result.issues
        if issue.code == "answer_number_gap_repaired"
    ]
    assert not [
        issue for issue in result.answer_result.issues
        if issue.code == "answer_duplicate_ignored"
    ]


def test_build_meta_on_nonstandard_path():
    meta = build_self_built_meta(
        "数学/初中/自建题/自建专项题1.jsonl", SAMPLE,
        year="2025", term="下",
    )
    assert meta is not None
    assert meta.subject == "数学"
    assert meta.grade_band == "junior"
    assert meta.grade == "初三"
    assert meta.semester == "second"
    assert meta.year == 2025
    assert meta.exam_type == "期末"
    assert meta.title == "自建专项题1"


def test_build_meta_prefers_explicit_title_and_grade():
    text = SAMPLE.replace("## 试卷", "## 试卷：二次函数判断专题")
    meta = build_self_built_meta(
        "数学/初中/自建题/初二自建专项题2.jsonl", text,
    )
    assert meta is not None
    assert meta.title == "二次函数判断专题"
    assert meta.grade == "初二"


def test_build_meta_detects_term_and_exam_type_from_title():
    text = SAMPLE.replace("## 试卷", "## 试卷：2025 初三（下）模拟二自建专题")
    meta = build_self_built_meta(
        "数学/初中/自建题/自建专项题2.jsonl", text,
    )
    assert meta is not None
    assert meta.grade == "初三"
    assert meta.semester == "second"
    assert meta.year == 2025
    assert meta.exam_type == "模拟二"


def test_build_meta_rejects_bad_path():
    assert build_self_built_meta("自建题/自建专项题1.jsonl", SAMPLE) is None
    assert build_self_built_meta("数学/自建题/自建专项题1.jsonl", SAMPLE) is None


def test_materialize_foreign_canonical_image(tmp_path):
    """别的卷的 questions/... 引用要拷到本卷 images/ 并改写，避免目录对不上。"""
    md = tmp_path / "md/数学/初中/自建题/自建专项题1.md"
    md.parent.mkdir(parents=True)
    src = tmp_path / "assets/questions/math/old/1/stem_01.jpg"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"fake-jpg")

    text = "题干\n![](questions/math/old/1/stem_01.jpg)\n"
    out, copied = materialize_self_built_images(md, text, tmp_path / "assets")

    assert copied == 1
    assert "questions/math/old" not in out
    assert "images/selfbuilt_" in out
    copied_file = md.parent / out.split("](")[1].rstrip(")\n")
    assert copied_file.is_file()
    assert copied_file.read_bytes() == b"fake-jpg"


def test_materialize_keeps_missing_source(tmp_path):
    md = tmp_path / "md/数学/初中/自建题/自建专项题1.md"
    md.parent.mkdir(parents=True)
    text = "![](questions/math/missing/1/stem_01.jpg)"
    out, copied = materialize_self_built_images(md, text, tmp_path / "assets")
    assert copied == 0
    assert out == text


# 物理压轴题（2026-12-30）：思路正文用 `1. 2. 3.` 分步，末项后紧跟 `### 解析`。
# 旧逻辑把这些编号列表当成下一题题号，把第 1 题思路/解析切给第 2/3 题，
# 每题只剩答案；另外题干文字后紧接 `<svg>` 时切题会丢掉原 md 的空行。
NUMBERED_APPROACH_SAMPLE = """## 试卷

1. 求电流。
（1）求 $I$；
<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>

2. 求电压。
<svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>

## 参考答案

1.
### 答案
$I=1\\text{ A}$
### 思路
1. **第一步**：识别串联电路。
2. **第二步**：列欧姆定律。
3. **第三步**：代入数据。
### 解析
由 $I=U/R$ 得 $I=1\\text{ A}$。

2.
### 答案
$U=2\\text{ V}$
### 思路
1. **第一步**：求总电阻。
### 解析
$U=IR=2\\text{ V}$。
"""


def test_self_built_numbered_approach_steps_stay_in_same_question():
    text, _ = normalize_self_built_markdown(NUMBERED_APPROACH_SAMPLE)
    result = split_page_result(
        text, REL, strategy=get_strategy("physics"), self_built=True,
    )
    assert len(result.questions) == 2

    first, second = result.questions
    assert first.answer.strip() == "$I=1\\text{ A}$"
    for marker in ("第一步", "第二步", "第三步"):
        assert marker in (first.approach or "")
    assert "由 $I=U/R$" in (first.explanation or "")

    assert second.answer.strip() == "$U=2\\text{ V}$"
    assert "求总电阻" in (second.approach or "")
    assert "$U=IR=2\\text{ V}$" in (second.explanation or "")


def test_self_built_stem_forces_blank_line_before_svg():
    text, _ = normalize_self_built_markdown(NUMBERED_APPROACH_SAMPLE)
    result = split_page_result(
        text, REL, strategy=get_strategy("physics"), self_built=True,
    )
    first, second = result.questions
    assert "（1）求 $I$；\n\n<svg" in first.content
    assert "求电压。\n\n<svg" in second.content
