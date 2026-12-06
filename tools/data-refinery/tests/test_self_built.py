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
