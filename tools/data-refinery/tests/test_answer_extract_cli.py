"""answer_extract_cli 单测：学科识别、文档渲染、与 answer_importer 的格式衔接。"""

from pathlib import Path

from answer_doc import parse_answer_doc
from answer_extract_cli import (
    find_paper_md,
    has_no_answer_assignments,
    main,
    render_answer_doc,
)
from subject_strategies import get_strategy
from subject_strategies.types import ExtractedAnswer


def _answers():
    return [
        ExtractedAnswer(no=1, answer="C", explanation="（2 分）"),
        ExtractedAnswer(no=2, answer="示例：第一行\n第二行"),
        ExtractedAnswer(no=3, answer="", issues=["第 3 题答案段为空"]),
    ]


def test_render_doc_is_parseable_by_answer_importer():
    doc = render_answer_doc("2025 海淀 初三 模拟二", _answers())
    parsed = parse_answer_doc(doc)
    assert parsed.title == "2025 海淀 初三 模拟二"
    by_no = {it.no: it for it in parsed.items}
    assert by_no[1].answer == "C"
    assert by_no[1].explanation == "（2 分）"
    assert by_no[2].answer == "示例：第一行\n第二行"
    # 空答案题不写进文档（answer_doc 校验要求每题非空）
    assert 3 not in by_no


def test_render_doc_strips_markdown_heading_prefix_from_answer():
    doc = render_answer_doc("卷", [ExtractedAnswer(no=5, answer="## 评分参考\n正文")])
    parsed = parse_answer_doc(doc)
    assert parsed.items[0].answer == "评分参考\n正文"


def test_render_doc_includes_approach_and_explanation_fields():
    doc = render_answer_doc(
        "卷",
        [ExtractedAnswer(
            no=1,
            answer="C",
            approach="先观察图象。",
            explanation="所以选 C。",
        )],
    )
    parsed = parse_answer_doc(doc)
    item = parsed.items[0]
    assert item.answer == "C"
    assert item.approach == "先观察图象。"
    assert item.explanation == "所以选 C。"


def test_find_paper_md_unique_hit(tmp_path: Path):
    md = tmp_path / "语文/初中/second/2025/语文-初三(下)-202507-海淀-模拟二-试卷"
    md.mkdir(parents=True)
    f = md / "语文-初三(下)-202507-海淀-模拟二-试卷.md"
    f.write_text("# 卷", encoding="utf-8")
    assert find_paper_md(tmp_path, "语文/初中/second/2025") == f


def test_find_paper_md_ambiguous_returns_none(tmp_path: Path, capsys):
    for subj in ("语文", "数学"):
        d = tmp_path / subj / "初中/second/2025"
        d.mkdir(parents=True)
        (d / f"{subj}-初三(下)-202507-海淀-模拟二-试卷.md").write_text("# 卷", encoding="utf-8")
    assert find_paper_md(tmp_path, "202507-海淀") is None
    out = capsys.readouterr().err
    assert "命中 2 个文件" in out


def test_generic_answer_result_carries_missing_issue_details():
    text = """9. 第 9 题

10. 第 10 题

# 参考答案

9. (-1,-2)
"""
    answers = get_strategy("math").extract_answers(
        text,
        Path("数学/初中/first/2025/test.md"),
    )
    q10 = next(item for item in answers if item.no == 10)
    assert any(
        issue["code"] == "answer_missing"
        for issue in q10.issue_details
    )


def test_generic_extract_surfaces_global_unparsed_block_with_assignments():
    text = """1. 第一题

# 参考答案

## 一、选择题

1. C

## 二、填空题

无法识别的一段文本
"""
    answers = get_strategy("math").extract_answers(
        text,
        Path("数学/初中/first/2025/test.md"),
    )

    assert any(item.no == 1 and item.answer == "C" for item in answers)
    assert any(
        issue["code"] == "answer_block_unparsed"
        and issue["question_no"] is None
        for item in answers
        for issue in item.issue_details
    )


def test_generic_extract_answers_carries_approach_and_explanation():
    text = """1. 已知函数

# 参考答案

1. 【答案】C
【分析】先观察图象。
【详解】所以选 C。
"""
    answers = get_strategy("math").extract_answers(
        text,
        Path("数学/初中/first/2025/test.md"),
    )
    q1 = next(item for item in answers if item.no == 1)
    assert q1.answer == "C"
    assert q1.approach == "先观察图象。"
    assert q1.explanation == "所以选 C。"


def test_zero_assignment_sentinel_is_detectable():
    from subject_strategies.types import ExtractedAnswer

    answers = [
        ExtractedAnswer(
            no=0,
            issues=["答案区存在但未解析出任何答案"],
            issue_details=[{
                "code": "answer_region_no_assignments",
                "severity": "error",
            }],
        )
    ]
    assert has_no_answer_assignments(answers)


def test_english_strategy_uses_block_answer_parser():
    assert callable(get_strategy("english").parse_answers)


def test_main_does_not_write_doc_when_answer_region_has_zero_assignments(
    tmp_path: Path, monkeypatch
):
    from subject_strategies.types import ExtractedAnswer

    md_dir = tmp_path / "md"
    paper_dir = md_dir / "数学/初中/first/2025/试卷"
    paper_dir.mkdir(parents=True)
    (paper_dir / "试卷.md").write_text("# 参考答案\n\n无法识别", encoding="utf-8")

    class ZeroAnswers:
        def extract_answers(self, _text, _path):
            return [
                ExtractedAnswer(
                    no=0,
                    issues=["答案区存在但未解析出任何答案"],
                    issue_details=[{
                        "code": "answer_region_no_assignments",
                        "severity": "error",
                    }],
                )
            ]

    monkeypatch.setattr("answer_extract_cli.get_strategy", lambda _subject: ZeroAnswers())
    out_doc = tmp_path / "out.md"
    rc = main([
        "--file", "试卷",
        "--input-dir", str(md_dir),
        "--output-dir", str(tmp_path / "out"),
        "--out", str(out_doc),
        "--subject", "math",
    ])
    assert rc == 2
    assert not out_doc.exists()


def test_main_uses_external_question_numbers_for_standalone_answers(
    tmp_path: Path, monkeypatch
):
    md_dir = tmp_path / "md"
    answer_dir = md_dir / "物理/初中/first/2026/海淀-答案"
    answer_dir.mkdir(parents=True)
    (answer_dir / "海淀-答案.md").write_text(
        "## 参考答案\n\n1-2: A BD\n\n3. 第三题答案\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(
        "answer_extract_cli.refine_answers_with_local_llm",
        lambda answers, *args, **kwargs: (answers, None),
    )
    out_doc = tmp_path / "answer.md"

    rc = main([
        "--file", "海淀-答案",
        "--input-dir", str(md_dir),
        "--output-dir", str(tmp_path / "out"),
        "--out", str(out_doc),
        "--subject", "physics",
        "--question-numbers", "1,2,3",
    ])

    assert rc == 0
    parsed = parse_answer_doc(out_doc.read_text(encoding="utf-8"))
    assert {item.no: item.answer for item in parsed.items} == {
        1: "A",
        2: "BD",
        3: "第三题答案",
    }


def test_main_strips_qr_images_from_standalone_answers(
    tmp_path: Path, monkeypatch
):
    md_dir = tmp_path / "md"
    answer_dir = md_dir / "物理/初中/first/2026/海淀-答案"
    (answer_dir / "images").mkdir(parents=True)
    qr_fixture = Path(__file__).parent / "fixtures" / "qr_weixin.jpg"
    (answer_dir / "images" / "qr.jpg").write_bytes(qr_fixture.read_bytes())
    (answer_dir / "海淀-答案.md").write_text(
        "## 参考答案\n\n1. 前文 ![](images/qr.jpg) 后文\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(
        "answer_extract_cli.refine_answers_with_local_llm",
        lambda answers, *args, **kwargs: (answers, None),
    )
    out_doc = tmp_path / "answer.md"

    rc = main([
        "--file", "海淀-答案",
        "--input-dir", str(md_dir),
        "--output-dir", str(tmp_path / "out"),
        "--out", str(out_doc),
        "--subject", "physics",
        "--question-numbers", "1",
    ])

    assert rc == 0
    parsed = parse_answer_doc(out_doc.read_text(encoding="utf-8"))
    assert "images/qr.jpg" not in parsed.items[0].answer
    assert "前文" in parsed.items[0].answer
    assert "后文" in parsed.items[0].answer


ANSWER_MD_WITH_CROSS_PAGE_FOOTER = """# 海淀区2026年九年级

# 语文试卷答案及评分参考

## 一、基础·运用（共 13 分）

10.答案示例 1：先天下之忧而忧 后天下之乐而乐

答案示例 2：

安得广厦千万间 大庇天下寒士俱欢颜

（2分，每空 1 分。有错该空不得分）语文试卷答案及评分参考 第 1页（共 5页）

（二）（共 5 分）

11.答案：

①美酒佳肴

②自己渡河登山受阻

（2分，每空 1 分。有其他答法，视其合理程度给分）
"""


def test_main_strips_page_footer_from_cross_page_answer(tmp_path, capsys):
    """答案跨页页脚不能写进答案正文；评分说明仍进解析。"""
    md_dir = tmp_path / "md"
    paper_dir = md_dir / "语文/初中/second/2026/语文-初三(下)-202607-海淀-模拟二-答案"
    paper_dir.mkdir(parents=True)
    md = paper_dir / "语文-初三(下)-202607-海淀-模拟二-答案.md"
    md.write_text(ANSWER_MD_WITH_CROSS_PAGE_FOOTER, encoding="utf-8")

    out_doc = tmp_path / "answer.md"
    rc = main([
        "--file", "202607-海淀",
        "--input-dir", str(md_dir),
        "--output-dir", str(tmp_path / "out"),
        "--out", str(out_doc),
        "--subject", "chinese",
    ])
    assert rc == 0

    doc = parse_answer_doc(out_doc.read_text(encoding="utf-8"))
    by_no = {it.no: it for it in doc.items}
    assert "语文试卷答案及评分参考" not in by_no[10].answer
    assert "第1页" not in by_no[10].answer
    assert "有错该空不得分" in by_no[10].explanation
    assert "①美酒佳肴" in by_no[11].answer

    out = capsys.readouterr().out
    assert "[page-marker]" in out
    assert "删除 1 处页码/页眉标记" in out
