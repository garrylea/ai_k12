from answer_blocks import (
    AnswerBlock,
    AnswerIssue,
    AnswerLine,
    AnswerQuestion,
    parse_compact_choice,
    parse_numbered_block,
    parse_answer_table,
    prepare_answer_lines,
    split_answer_blocks,
)
from answer_region import parse_answer_region
from subject_strategies import get_strategy


def test_block_models_keep_source_line_and_group():
    line = AnswerLine(line_no=220, text="9. (-1,-2)")
    block = AnswerBlock(kind="numbered", lines=(line,), group_id="二")
    question = AnswerQuestion(no=9, group_id="二")
    issue = AnswerIssue(
        code="answer_missing",
        severity="error",
        message="Q9 缺答案",
        question_no=9,
        line_start=220,
        line_end=220,
        excerpt="9. (-1,-2)",
    )

    assert block.lines[0].line_no == 220
    assert question.group_id == "二"
    assert issue.question_no == 9


def test_question_splitter_reexports_migrated_table_parser():
    from question_splitter import parse_answer_table as compatibility_parser

    table = (
        "<table>"
        "<tr><td>题号</td><td>9</td><td>10</td></tr>"
        "<tr><td>答案</td><td>(-1,-2)</td><td>4</td></tr>"
        "</table>"
    )
    assert compatibility_parser(table) == {9: "(-1,-2)", 10: "4"}
    assert parse_answer_table(table) == {9: "(-1,-2)", 10: "4"}


def test_prepare_keeps_group_header_and_same_line_answers():
    lines = [
        "# 参考答案",
        "二、填空题(本题共 16分，每小题 2分)9. (-1,-2) 10. 4 11. <",
        "",
        "12.2(1+x)^2=5.8",
    ]
    prepared = prepare_answer_lines(lines, first_line_no=214)

    assert [(line.line_no, line.text) for line in prepared] == [
        (215, "二、填空题(本题共 16分，每小题 2分)9. (-1,-2) 10. 4 11. <"),
        (216, ""),
        (217, "12.2(1+x)^2=5.8"),
    ]
    blocks = split_answer_blocks(
        prepared,
        [
            AnswerQuestion(no=number, group_id="二")
            for number in range(9, 14)
        ],
    )
    assert blocks[0].group_id == "二"
    assert blocks[0].lines[0].text.startswith("9. (-1,-2)")


def test_prepare_keeps_answer_text_after_reference_heading():
    prepared = prepare_answer_lines(
        ["# 参考答案 9. A 10. B"],
        first_line_no=1,
    )
    assert [(line.line_no, line.text) for line in prepared] == [
        (1, "9. A 10. B"),
    ]


def test_split_blocks_keeps_blank_lines_inside_numbered_block():
    lines = [
        AnswerLine(1, "17. 解：第一行"),
        AnswerLine(2, ""),
        AnswerLine(3, "$$"),
        AnswerLine(4, "x=1"),
        AnswerLine(5, "$$"),
        AnswerLine(6, "18. 证明：结论"),
    ]
    blocks = split_answer_blocks(
        lines,
        [AnswerQuestion(no=17, group_id="三"), AnswerQuestion(no=18, group_id="三")],
    )

    assert blocks[0].kind == "numbered"
    assert [line.text for line in blocks[0].lines] == [
        "17. 解：第一行", "", "$$", "x=1", "$$",
    ]
    assert blocks[1].lines[0].text == "18. 证明：结论"


def test_split_blocks_repairs_missing_leading_number():
    """OCR 把「9．」吞成「．」时，按前后题号补回，避免第 9 题并进第 8 题。"""
    lines = [
        AnswerLine(1, "8．【分析】第八题【解答】故选：C。"),
        AnswerLine(2, "．【分析】第九题【解答】故选：B。"),
        AnswerLine(3, "10．【分析】第十题【解答】故选：D。"),
    ]
    blocks = split_answer_blocks(
        lines,
        [AnswerQuestion(no=n, group_id="一") for n in (8, 9, 10)],
    )
    assert [block.lines[0].text[:3] for block in blocks] == ["8．【", "9．【", "10．"]
    assert blocks[1].lines[0].text.startswith("9．【分析】第九题")


def _block(kind: str, *texts: str, group_id: str | None = "二") -> AnswerBlock:
    return AnswerBlock(
        kind=kind,
        lines=tuple(AnswerLine(i + 1, text) for i, text in enumerate(texts)),
        group_id=group_id,
    )


def test_miyun_header_tail_and_numeric_answers_are_split():
    block = _block(
        "numbered",
        "9. (-1,-2) 10.x1=4，x2=-4 11. <",
        "12.2（本题答案不唯一） $1 3 . 2(1+x)^2=5.8$ "
        "14. $\\sqrt{3}$ 15. $20^\\circ$",
    )
    fragments, issues = parse_numbered_block(block, list(range(9, 16)))
    got = {fragment.question_no: fragment.text for fragment in fragments}

    assert got[9] == "(-1,-2)"
    assert got[10] == "x1=4，x2=-4"
    assert got[11] == "<"
    assert got[12] == "2（本题答案不唯一）"
    assert got[13] == "2(1+x)^2=5.8"
    assert got[14] == "$\\sqrt{3}$"
    assert got[15] == "$20^\\circ$"
    assert not [issue for issue in issues if issue.code == "answer_missing"]


def test_decimal_in_previous_answer_is_not_next_question():
    block = _block(
        "numbered",
        "11. 距离约为 12.2 米。",
        "12. 20",
    )
    fragments, _issues = parse_numbered_block(block, [11, 12])
    assert [(fragment.question_no, fragment.text) for fragment in fragments] == [
        (11, "距离约为 12.2 米。"),
        (12, "20"),
    ]


def test_decimal_tail_after_full_stop_is_not_next_question():
    """`stroke-width="1.2"` 里的 2 不是第 2 题的起点。

    自建专项题5 第 1 题解析内嵌 SVG，第 2 题答案被切成了 SVG 尾巴：
    上一题的答案到 `1.` 截断、下一题从 `"/>` 开始。小数尾数前面是
    「数字 + 小数点」，即使小数点属于 _STRONG_PREFIXES 也不能当分隔符。
    """
    lines = [
        AnswerLine(1, "1."),
        AnswerLine(2, "### 答案：错误，$abc > 0$。"),
        AnswerLine(3, "### 解析：如图"),
        AnswerLine(
            4,
            '<line x1="20" y1="90" x2="320" y2="90" '
            'stroke="#333" stroke-width="1.2"/>',
        ),
        AnswerLine(5, "2."),
        AnswerLine(6, "### 答案：错误，$a - b + c < 0$。"),
    ]
    result = parse_answer_region(
        lines,
        [AnswerQuestion(no=number, group_id=None) for number in (1, 2)],
        first_line_no=1,
    )
    got = {fragment.question_no: fragment for fragment in result.fragments}

    assert got[1].text == "错误，$abc > 0$。"
    assert got[1].approach.endswith('stroke-width="1.2"/>')
    assert got[2].text == "错误，$a - b + c < 0$。"


def test_single_letter_is_not_compact_choice_key():
    block = _block("compact_choice", "A", group_id="一")
    fragments, issues = parse_compact_choice(block, [1, 2, 3])
    assert fragments == []
    assert issues[0].code == "compact_choice_count_mismatch"


def test_group_header_with_inline_compact_choices_keeps_answers():
    """大题标题后直接跟裸字母串时，仍按顺序写入本节各题。"""
    result = parse_answer_region(
        [
            AnswerLine(
                1,
                "## 一、选择题(共8道小题，每小题2分，共16分) BDAD CACB",
            ),
        ],
        [AnswerQuestion(no=number, group_id="一") for number in range(1, 9)],
        first_line_no=1,
    )
    got = {fragment.question_no: fragment.text for fragment in result.fragments}

    assert got == {
        1: "B",
        2: "D",
        3: "A",
        4: "D",
        5: "C",
        6: "A",
        7: "C",
        8: "B",
    }


def test_inline_dotted_numeric_answers_split_consecutive_question_numbers():
    """连续题号后的 ``14.2`` 是第 14 题答案 2，不是第 13 题里的小数。"""
    result = parse_answer_region(
        [
            AnswerLine(1, "二、填空题（共8道小题，每空2分，共16分）"),
            AnswerLine(2, "9. 0.8    10. 答案不唯一    11. 8    12. y1<y2"),
            AnswerLine(3, "13. 5    14.2    15.8    16. $\\sqrt{13}$"),
        ],
        [AnswerQuestion(no=number, group_id="二") for number in range(9, 17)],
        first_line_no=1,
    )
    got = {fragment.question_no: fragment.text for fragment in result.fragments}

    assert got[13] == "5"
    assert got[14] == "2"
    assert got[15] == "8"
    assert got[16] == "$\\sqrt{13}$"


def test_chinese_enumeration_numbers_parse_76522_fill_blank_answers():
    """76522 的真实两行答案用顿号作题号分隔符，不能整块落入 unknown。"""
    result = parse_answer_region(
        [
            AnswerLine(
                295,
                "9、 $(-3, 4)$ 10、-2 11、2 < x < 5 "
                "12、 $(30 - x)(18 - x) = 288$",
            ),
            AnswerLine(
                297,
                "13、 $3\\sqrt{3}$ 14、 $a \\geq 1$ 15、> "
                "16、4； $2\\sqrt{3}$",
            ),
        ],
        [AnswerQuestion(no=number, group_id="二") for number in range(9, 17)],
        first_line_no=295,
    )
    got = {fragment.question_no: fragment.text for fragment in result.fragments}

    assert got == {
        9: "$(-3, 4)$",
        10: "-2",
        11: "2 < x < 5",
        12: "$(30 - x)(18 - x) = 288$",
        13: "$3\\sqrt{3}$",
        14: "$a \\geq 1$",
        15: ">",
        16: "4； $2\\sqrt{3}$",
    }
    assert not [
        issue for issue in result.issues
        if issue.code in {"answer_block_unparsed", "answer_missing"}
    ]


def test_region_reports_missing_without_writing_neighbor():
    lines = [
        AnswerLine(10, "9. (-1,-2) 10. 4"),
    ]
    result = parse_answer_region(
        lines,
        [AnswerQuestion(no=n, group_id="二") for n in range(9, 14)],
        first_line_no=10,
    )
    got = {fragment.question_no: fragment.text for fragment in result.fragments}

    assert got == {9: "(-1,-2)", 10: "4"}
    missing = {
        issue.question_no
        for issue in result.issues
        if issue.code == "answer_missing"
    }
    assert missing == {11, 12, 13}


def test_second_independent_answer_block_does_not_replace_first():
    lines = [
        AnswerLine(
            1,
            "<table>"
            "<tr><td>1</td><td>2</td><td>3</td></tr>"
            "<tr><td>B</td><td>C</td><td>A</td></tr>"
            "</table>",
        ),
        AnswerLine(2, ""),
        AnswerLine(3, "1. 答案：B"),
        AnswerLine(4, "解析：第一题说明"),
    ]
    result = parse_answer_region(
        lines,
        [AnswerQuestion(no=n, group_id="一") for n in (1, 2, 3)],
        first_line_no=1,
    )
    merged: dict[int, str] = {}
    for fragment in result.fragments:
        merged.setdefault(fragment.question_no, fragment.text)

    assert merged == {1: "B", 2: "C", 3: "A"}
    assert any(issue.code == "answer_duplicate_ignored" for issue in result.issues)


def test_region_with_no_assignments_has_sentinel_issue():
    result = parse_answer_region(
        [AnswerLine(1, "无法识别的一段文本")],
        [AnswerQuestion(no=9, group_id="二")],
        first_line_no=1,
    )
    assert any(
        issue.code == "answer_region_no_assignments"
        for issue in result.issues
    )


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
    assert any(
        issue.code == "grouped_answer_count_mismatch"
        for issue in result.issues
    )


def test_single_missing_number_repeated_subquestion_splits_without_pollution():
    result = parse_answer_region(
        [
            AnswerLine(1, "29. (1) q29-step"),
            AnswerLine(2, ""),
            AnswerLine(3, "(2) q29-final"),
            AnswerLine(4, ""),
            AnswerLine(5, "(2) q30-step"),
            AnswerLine(6, ""),
            AnswerLine(7, "(3) q30-table"),
            AnswerLine(8, ""),
            AnswerLine(9, "31. q31"),
        ],
        [AnswerQuestion(no=n, group_id=None) for n in (29, 30, 31)],
        first_line_no=1,
    )
    got = {fragment.question_no: fragment.text for fragment in result.fragments}

    assert got[29] == "(1) q29-step\n\n(2) q29-final"
    assert got[30] == "(2) q30-step\n\n(3) q30-table"
    assert "q30" not in got[29]
    assert any(
        issue.code == "answer_number_gap_repaired"
        for issue in result.issues
    )
    assert any(
        issue.code == "answer_subquestion_missing"
        for issue in result.issues
    )


def test_missing_number_without_structure_is_ambiguous_and_skipped():
    result = parse_answer_region(
        [AnswerLine(1, "29. q29\n\nunknown q30\n\n31. q31")],
        [AnswerQuestion(no=n, group_id=None) for n in (29, 30, 31)],
        first_line_no=1,
    )
    got = {fragment.question_no for fragment in result.fragments}

    assert 29 not in got
    assert got == {31}
    assert any(
        issue.code == "answer_number_gap_ambiguous"
        for issue in result.issues
    )


CHINESE_ANSWER_PAPER = """# 参考答案

1. 答案：B

2. 答案：C
"""


def test_chinese_parse_answers_adapter_keeps_existing_result():
    strategy = get_strategy("chinese")
    result = strategy.parse_answers(
        [
            AnswerLine(i + 1, line)
            for i, line in enumerate(CHINESE_ANSWER_PAPER.splitlines())
        ],
        [
            AnswerQuestion(no=1, group_id=None),
            AnswerQuestion(no=2, group_id=None),
        ],
        first_line_no=1,
    )
    by_no = {fragment.question_no: fragment.text for fragment in result.fragments}
    assert by_no[1] == "B"
    assert by_no[2] == "C"


def test_generic_strategy_exposes_block_answer_parser():
    strategy = get_strategy("math")
    assert callable(strategy.parse_answers)


def test_number_prefix_of_formula_is_not_next_question():
    """公式里带空格的「2 4 0」不能把第 24 题号切出来（2026-11-27 北京各 85487 原样数据）。

    上一版只用 ``240x``（数字连写）做 case，漏掉了 MinerU 实际输出的
    ``+ 2 4 0 x - 5 4 0 0`` 这种数字之间带空格的公式。
    """
    block = _block(
        "numbered",
        "23.【答案】（1） $w = -2x^{2} + 240x - 5400$ ; （2）1600.",
        "",
        "$$",
        "\\therefore w = - 2 x ^ {2} + 2 4 0 x - 5 4 0 0.",
        "$$",
        "",
        "故答案为： $w = -2x^{2} + 240x - 5400$ .",
        "",
        "24.【答案】（1）见解析；",
        "",
        "(2) $\\angle B = 30^{\\circ}$ , $AC = 2\\sqrt{3}$ .",
    )
    fragments, _issues = parse_numbered_block(block, [23, 24])
    got = {fragment.question_no: fragment.text for fragment in fragments}
    assert "2 4 0 x" in got[23] and "5 4 0 0" in got[23]
    assert "（1）见解析" in got[24]
    assert "2\\sqrt{3}" in got[24]
    assert "5 4 0 0" not in got[24]


def test_bare_digit_inside_display_math_is_not_next_question():
    """``\\therefore x ^ {2} - 4 x = 4`` 里的 4 不是第 4 题（2026-11-27 北京各 85487）。"""
    block = _block(
        "numbered",
        "2.【答案】 $A$",
        "",
        "【解答】解： $\\because x^{2}-4x-4=0,$",
        "",
        "$$",
        "\\therefore x ^ {2} - 4 x = 4,",
        "$$",
        "",
        "则 $x^{2}-4x+4=4+4$ ，即 $(x-2)^{2}=8$ ，",
        "",
        "故选：A.",
        "",
        "【点评】配方法.",
    )
    fragments, _issues = parse_numbered_block(block, [2, 3, 4])
    got = {fragment.question_no: fragment.text for fragment in fragments}
    assert 4 not in got
    assert "x = 4," in got[2] and "点评" in got[2]


def test_number_inside_inline_math_with_unit_is_not_next_question():
    """``$15cm$`` 里的 15 不是第 15 题（2026-11-27 北京各 85487）。"""
    block = _block(
        "numbered",
        "12.【答案】相切.",
        "",
        "【分析】由 $\\odot O$ 的直径为 $15cm$ ，求得 $\\odot O$ 的半径为 $7.5cm$ ，"
        "而圆心 $O$ 与直线 $l$ 的距离为 $7.5cm$ ，所以 $l$ 与 $\\odot O$ 相切.",
    )
    fragments, _issues = parse_numbered_block(block, [12, 13, 15])
    got = {fragment.question_no: fragment.text for fragment in fragments}
    assert 15 not in got
    assert "15cm" in got[12]


def test_decimal_line_does_not_truncate_previous_answer():
    """`11.4 - 3 = 8.4` 行首是 `11.`，不能把第 25 题答案截断（85434 第 25 题）。"""
    lines = [
        AnswerLine(1, "25.【答案】(1) ① a = -1/15 ; ② 8.4 km"),
        AnswerLine(2, ""),
        AnswerLine(3, "【解答】解：①将点代入求解。"),
        AnswerLine(4, "解得 $x = 11.4$"),
        AnswerLine(5, ""),
        AnswerLine(6, "11.4 - 3 = 8.4 (km)"),
        AnswerLine(7, ""),
        AnswerLine(8, "∴这两个位置之间的距离 8.4km."),
        AnswerLine(9, ""),
        AnswerLine(10, "【小问 2 详解】解：当水平距离超过 15km 时，求得 a = -2/27."),
        AnswerLine(11, ""),
        AnswerLine(12, "26.【答案】(1) 1 (2) m >= 1/2"),
    ]
    result = parse_answer_region(
        lines,
        [
            AnswerQuestion(no=25, group_id=None),
            AnswerQuestion(no=26, group_id=None),
        ],
        first_line_no=1,
    )
    got = {fragment.question_no: fragment for fragment in result.fragments}
    assert got[25].text == "(1) ① a = -1/15 ; ② 8.4 km"
    assert "8.4 (km)" in got[25].explanation
    assert "小问 2 详解" in got[25].explanation
    assert "(1) 1" in got[26].text


def test_answer_guard_stays_after_stem_chain_landing():
    """题干链修好 Q25 槽位后，答案正文 11.4 仍不能开题 11。"""
    lines = [
        AnswerLine(1, "25.【答案】(1) ① a = -1/15 ; ② 8.4 km"),
        AnswerLine(2, "【解答】解得 $x = 11.4$"),
        AnswerLine(3, "11.4 - 3 = 8.4 (km)"),
        AnswerLine(4, "26.【答案】1"),
    ]
    result = parse_answer_region(
        lines,
        [AnswerQuestion(no=25, group_id=None), AnswerQuestion(no=26, group_id=None)],
        first_line_no=1,
    )
    got = {fragment.question_no: fragment for fragment in result.fragments}
    assert got[25].text == "(1) ① a = -1/15 ; ② 8.4 km"
    assert "11.4 - 3 = 8.4" in got[25].explanation
    assert 11 not in got


def test_answer_region_splits_embedded_sections_after_number_assignment():
    result = parse_answer_region(
        [
            AnswerLine(1, "1. 【答案】C"),
            AnswerLine(2, "【分析】先配方。"),
            AnswerLine(3, "【详解】因此顶点为 (1, 2)。"),
            AnswerLine(4, "2. B"),
        ],
        [AnswerQuestion(no=1, group_id=None), AnswerQuestion(no=2, group_id=None)],
        first_line_no=1,
    )
    q1 = next(fragment for fragment in result.fragments if fragment.question_no == 1)
    assert q1.text == "C"
    assert q1.approach == "先配方。"
    assert q1.explanation == "因此顶点为 (1, 2)。"
    assert not any(issue.question_no == 1 for issue in result.issues)


def test_answer_region_skips_multiquestion_contamination():
    result = parse_answer_region(
        [AnswerLine(1, "1. 答案：A\n解析：第一题\n2. 答案：B")],
        [AnswerQuestion(no=1, group_id=None)],
        first_line_no=1,
    )
    assert not any(fragment.question_no == 1 for fragment in result.fragments)
    assert any(issue.code == "answer_sections_ambiguous" for issue in result.issues)


def test_group_header_score_allocation_is_not_an_answer():
    """大题标题里的分值说明不是答案（丰台 2026 物理第 16/25 题被写成标题）。

    `三、实验探究题（共28分，16、20、21题各4分…）` 旧逻辑把 `16、` 当成行内
    首题、整段分值说明写成第 16 题答案，并抢先占位、让后面真正的答案表被当
    重复忽略；`五、计算题（共8分，25、26题各4分）` 同病。
    """
    lines = [
        "三、实验探究题（共28分，16、20、21题各4分，17题2分，18、22、23题各3分，19题5分）",
        "<table><tr><td>16(4分)</td><td>(1)20 (2)2510.8</td></tr>"
        "<tr><td>17(2分)</td><td>(1)引力</td></tr></table>",
        "",
        "五、计算题（共8分，25、26题各4分）",
        "<table><tr><td>25(4分)</td><td>解:(1) $U=6V$</td></tr>"
        "<tr><td>26(4分)</td><td>解:(1) $I=4A$</td></tr></table>",
    ]
    questions = [AnswerQuestion(no=n, group_id=None) for n in (16, 17, 25, 26)]
    result = parse_answer_region(
        [AnswerLine(line_no=i + 1, text=t) for i, t in enumerate(lines)],
        questions,
        first_line_no=1,
    )
    got = {f.question_no: f.text for f in result.fragments}
    assert got == {16: "(1)20 (2)2510.8", 17: "(1)引力", 25: "解:(1) $U=6V$",
                   26: "解:(1) $I=4A$"}
    assert not [i for i in result.issues if i.code == "answer_duplicate_ignored"]


def test_group_header_keeps_inline_answers_after_its_parenthetical():
    """括号里的题量/分值说明要剥掉，括号后的行内答案照旧解析。"""
    lines = ["一、选择题(共8道小题，每小题2分，共16分) 1.B 2.D 3.A"]
    questions = [AnswerQuestion(no=n, group_id="一") for n in (1, 2, 3)]
    result = parse_answer_region(
        [AnswerLine(line_no=1, text=lines[0])],
        questions,
        first_line_no=1,
    )
    got = {f.question_no: f.text for f in result.fragments}
    assert got == {1: "B", 2: "D", 3: "A"}
