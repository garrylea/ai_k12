from pathlib import Path

from question_splitter import split_page_result
from subject_strategies import get_strategy


def _paper(rows):
    return "\n\n".join(
        f"{no}. 第{index}题 题干内容。\n答案：{answer}"
        for index, (no, answer) in enumerate(rows, start=1)
    )


def test_repeated_numbers_are_renumbered_in_order():
    text = _paper([
        (8, "D"), (16, "4"), (8, "C"), (16, "5"),
        (8, "A"), (16, "6"), (8, "B"), (16, "7"),
    ])
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    assert [q.group_order for q in result.questions] == list(range(1, 9))
    assert [q.original_no for q in result.questions] == [
        8, 16, 8, 16, 8, 16, 8, 16,
    ]
    assert all(q.group_id is None for q in result.questions)
    assert [q.answer for q in result.questions] == [
        "D", "4", "C", "5", "A", "6", "B", "7",
    ]


def test_answer_without_marker_restarts_at_second_sub_one():
    text = """8. 第1题 如图。

(1) 求角的大小；
(2) 求证结论。

(1) ∵已知条件，
∴结论成立。
16. 第2题
答案：4
8. 第3题
答案：C
16. 第4题
答案：5
8. 第5题
答案：A
16. 第6题
答案：6
8. 第7题
答案：B
16. 第8题
答案：7
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    q1 = result.questions[0]
    assert "∵已知条件" not in q1.content
    assert "∵已知条件" in (q1.approach or "")
    assert q1.answer == ""


def test_answer_reused_question_number_is_bound_to_previous_question():
    text = """27. 第1题 如图，求值。

(1) 求角；
(2) 求证。

27.（1）135°；（2）45°；（3）√2/2
8. 第2题
答案：C
16. 第3题
答案：5
8. 第4题
答案：A
16. 第5题
答案：6
8. 第6题
答案：B
16. 第7题
答案：7
8. 第8题
答案：D
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    assert len(result.questions) == 8
    assert result.questions[0].answer.startswith("（1）135°")
    assert "27.（1）" not in result.questions[0].content


def test_normal_paper_with_few_duplicates_is_not_renumbered():
    text = "\n".join(
        f"{no}. 第{i}题"
        for i, no in enumerate([1, 2, 3, 4, 5, 5, 6], start=1)
    )
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    assert [q.group_order for q in result.questions] == [1, 2, 3, 4, 5, 6]
    assert all(q.group_id is None for q in result.questions)


def test_compilation_preserves_section_group_headers():
    text = """## 一、选填压轴
8. 第1题
答案：D
16. 第2题
答案：4
## 二、代综
8. 第3题
答案：C
16. 第4题
答案：5
8. 第5题
答案：A
16. 第6题
答案：6
8. 第7题
答案：B
16. 第8题
答案：7
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    assert [q.group_id for q in result.questions] == [
        "一", "一", "二", "二", "二", "二", "二", "二",
    ]
    assert [q.original_no for q in result.questions] == [
        8, 16, 8, 16, 8, 16, 8, 16,
    ]


def test_image_after_short_answer_returns_to_question():
    """MinerU 把右栏配图排在「答案：D」后面时，图属于题干，不属于答案。"""
    text = """8. 第1题 如图。
答案：D
![](images/fig1.jpg)
16. 第2题
答案：4
8. 第3题
答案：C
16. 第4题
答案：5
8. 第5题
答案：A
16. 第6题
答案：6
8. 第7题
答案：B
16. 第8题
答案：7
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    q1 = result.questions[0]
    assert "images/fig1.jpg" in q1.content
    assert q1.approach == ""
    assert q1.answer == "D"


def test_long_answer_goes_to_approach_short_answer_stays_in_answer():
    text = """8. 第1题 求证。

(1) 求证结论；
(2) 求值。

(1) ∵已知，
∴结论成立。
16. 第2题
答案：（1）30；（2）36
8. 第3题
答案：C
16. 第4题
答案：5
8. 第5题
答案：A
16. 第6题
答案：6
8. 第7题
答案：B
16. 第8题
答案：7
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    assert result.questions[0].answer == ""
    assert "∵已知" in (result.questions[0].approach or "")
    assert result.questions[1].answer == "（1）30；（2）36"
