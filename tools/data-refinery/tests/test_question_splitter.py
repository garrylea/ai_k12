from pathlib import Path

from question_splitter import (
    is_answer_structure_line, is_date_trap, is_group_header, is_main_stem,
    is_sub_stem, is_answer_keyword, split_inline_stems, bare_stem_candidate,
)
from question_splitter import split_page, RawQuestion
from question_splitter import split_page_result
from question_splitter import _strip_main_stem_prefix
from subject_strategies import get_strategy


def test_is_date_trap_matches_year_dot_month():
    assert is_date_trap("2026.5")
    assert is_date_trap("  2026.7")


def test_is_date_trap_rejects_question_number():
    assert not is_date_trap("9. 若代数式")
    assert not is_date_trap("9.5 之类的纯数字小数在题号行首也不会出现，但保险")


def test_is_main_stem_with_space():
    ok, n = is_main_stem("9. 若代数式 ...")
    assert ok and n == 9


def test_is_main_stem_without_space():
    ok, n = is_main_stem("9.若代数式 ...")
    assert ok and n == 9


def test_is_main_stem_with_formula_after_dot():
    ok, n = is_main_stem(r"9. $\frac{1}{x-3}$ 有意义")
    assert ok and n == 9


def test_is_main_stem_rejects_4digit_year():
    ok, _ = is_main_stem("2026.5")
    assert not ok  # 4 位数不在 1-2 位范围


def test_is_main_stem_rejects_decimal():
    ok, _ = is_main_stem("9.5")
    assert not ok  # . 后是数字，不是 \D


def test_is_main_stem_accepts_space_before_year():
    # 西城北京四中 2024 期中题12：「12. 2024 年 4 月 25 日，搭载着神舟十八号…」
    # 空格后是 4 位年份，不能被「空格+数字」的子题号护栏挡掉，否则整题被上一题吞掉
    ok, n = is_main_stem("12. 2024 年 4 月 25 日，搭载着神舟十八号载人飞船的长征二号 F 遥十八运载火箭")
    assert ok and n == 12


def test_is_main_stem_rejects_split_sub_number():
    # 昌平一中 2024：'1.1 材料' 被 OCR 拆成 '1. 1 材料'，不能当成主题号
    ok, _ = is_main_stem("1. 1 材料")
    assert not ok


def test_is_main_stem_rejects_zero():
    # 通州 2026 期末物理：铭牌表格两栏处 OCR 把「10.」误读成「0.」，
    # 题号必须从 1 开始，0 不是合法题号
    ok, _ = is_main_stem("0. 商场里有甲、乙两种电热水壶，其铭牌如图所示。下确的是")
    assert not ok
    ok, _ = is_main_stem("0．下确的是")
    assert not ok
    ok, _ = is_main_stem("0: 下确的是")
    assert not ok


def test_bare_stem_candidate_rejects_zero():
    assert bare_stem_candidate("0 商场里有甲、乙两种电热水壶") is None


def test_is_sub_stem_half_and_full_width():
    assert is_sub_stem("(1) 求证")
    assert is_sub_stem("（2）解：")
    assert not is_sub_stem("9. 若代数式")


def test_is_group_header():
    ok, gid = is_group_header("三、解答题（共68分，第17-19题每题5分）")
    assert ok and gid == "三"
    ok, _ = is_group_header("9. 若代数式")
    assert not ok


def test_is_answer_keyword():
    assert is_answer_keyword("参考答案")
    assert is_answer_keyword("数学答案及评分参考")
    assert is_answer_keyword("# 丰台区2025年...数学试卷参考答案")
    assert not is_answer_keyword("二、答案")  # 单独"答案"不匹配（"试题答案"会误匹配）
    assert not is_answer_keyword("3. 试题答案一律填涂或书写在答题卡上")  # 考生须知里的"答案"
    assert not is_answer_keyword("9. 若代数式")


def test_split_inline_stems_one_line_multiple():
    line = r"9. $x \neq 3$ 10. $3a(x-1)^2$ 11. $x = \frac{2}{3}$"
    result = split_inline_stems(line)
    assert len(result) == 3
    assert result[0][0] == 9
    assert r"x \neq 3" in result[0][1]
    assert result[1][0] == 10
    assert r"3a(x-1)^2" in result[1][1]
    assert result[2][0] == 11
    assert r"\frac{2}{3}" in result[2][1]


def test_split_inline_stems_no_match():
    assert split_inline_stems("无题号的纯文字") == []


def test_split_page_single_question():
    text = "9. 若代数式 $\\frac{1}{x-3}$ 有意义, 则实数 $x$ 的取值范围是 ____."
    result = split_page(text, Path("test.md"))
    assert len(result) == 1
    assert result[0].group_order == 9
    assert result[0].content.startswith("若代数式")  # 主题号"9."剥离
    assert "9." not in result[0].content[:5]


def test_split_page_two_questions():
    text = (
        "9. 若代数式 $\\frac{1}{x-3}$ 有意义, 则实数 $x$ 的取值范围是 ____.\n"
        "10. 分解因式: $3ax^{2} - 6ax + 3a = $ ____."
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 2
    assert result[0].group_order == 9
    assert result[1].group_order == 10
    assert result[0].content.startswith("若代数式")
    assert result[1].content.startswith("分解因式")


def test_split_page_zero_stem_merged_into_previous_question():
    # 通州 2026 期末物理实测：题10 的「10.」在铭牌图片/表格两栏处被 OCR
    # 重复识别成「0.」并截断了「下列正确的是」。该行必须并入题10 正文，
    # 不得生成一条 group_order=0 的幽灵题。
    text = (
        "10. 商场里有甲、乙两种电热水壶，其铭牌如图所示。下列正确的是\n"
        "0. 商场里有甲、乙两种电热水壶，其铭牌如图所示。下确的是\n"
        "11. 小通分别测量了小灯泡的电流值，下列说法中正确的是\n"
    )
    result = split_page(text, Path("test.md"))
    assert [q.group_order for q in result] == [10, 11]
    assert "下确的是" in result[0].content  # 重复行并入上一题正文


def test_split_page_sub_questions_merged_into_parent():
    """小问号 (1)(2) 合并到上一个主题号 content。"""
    text = (
        "16. 某商店共有 $a$ 种不同型号的口罩...\n"
        "(1) 若 m=69, n=71，则 a 的值为 ____\n"
        "(2) 若丙购买的口罩包含三种颜色, 则丙用于购买白色和蓝色的口罩最多一共花费 ____ 元."
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 1  # 小问没切分，合并到第 16 题
    assert result[0].group_order == 16
    assert "(1) 若 m=69" in result[0].content
    assert "(2) 若丙购买" in result[0].content


def test_split_page_group_header_assigns_group_id():
    """大题分组标题行关闭当前题，记 group_id，标题行丢弃。"""
    text = (
        "8. 最后一道选择题 ...\n"
        "二、填空题（本题共 8 小题）\n"
        "9. 若代数式 ... 有意义 ..."
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 2
    assert result[0].group_order == 8
    assert result[0].group_id is None  # 第一题前面没分组标题
    assert result[1].group_order == 9
    assert result[1].group_id == "二"  # 第二题归属"二"组
    assert "填空题" not in result[0].content  # 标题行没混进第 8 题
    assert "填空题" not in result[1].content  # 也没混进第 9 题


def test_split_page_date_trap_filtered():
    """日期行 2026.5 不当作题号。"""
    text = (
        "2026.5\n"
        "9. 若代数式 ..."
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 1
    assert result[0].group_order == 9


def test_split_page_empty_text():
    assert split_page("", Path("test.md")) == []


def test_split_page_preserves_image_refs():
    """图片引用 ![](path) 原样保留在 content。"""
    text = "3. 如图 ![图形](images/abc.jpg) 所示, 直线 $AB$ 与 $CD$ 相交于点 $O$."
    result = split_page(text, Path("test.md"))
    assert len(result) == 1
    assert "![图形](images/abc.jpg)" in result[0].content


def test_strip_main_stem_prefix_with_space():
    assert _strip_main_stem_prefix("9. 若代数式") == "若代数式"


def test_strip_main_stem_prefix_without_space():
    assert _strip_main_stem_prefix("9.若代数式") == "若代数式"


def test_strip_main_stem_prefix_with_formula():
    assert _strip_main_stem_prefix(r"9. $\frac{1}{x-3}$") == r"$\frac{1}{x-3}$"


def test_answer_alignment_compact_format():
    """紧凑格式：选择题/填空题答案一行多题号。"""
    text = (
        "9. 若代数式 $\\frac{1}{x-3}$ 有意义, 则实数 $x$ 的取值范围是 ____.\n"
        "10. 分解因式: $3ax^{2} - 6ax + 3a = $ ____.\n"
        "参考答案\n"
        "9. $x \\neq 3$ 10. $3a(x - 1)^2$"
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 2
    assert result[0].answer == r"$x \neq 3$"
    assert result[1].answer == r"$3a(x - 1)^2$"


def test_answer_alignment_expanded_format():
    """展开格式：解答题答案一题一段，含'解：'前缀，剥离前缀只留内容。"""
    text = (
        "17. 计算: $(\\frac{1}{3})^{-1} + 4\\sin 45^{\\circ} - \\sqrt{18} - (\\pi - 2026)^{0}$.\n"
        "参考答案\n"
        "17. 解: $3 + 4 \\times \\frac{\\sqrt{2}}{2} - 3\\sqrt{2} - 1 = 2$."
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 1
    assert result[0].answer == r"$3 + 4 \times \frac{\sqrt{2}}{2} - 3\sqrt{2} - 1 = 2$."
    assert "解:" not in result[0].answer  # "解："前缀剥离


def test_answer_alignment_multiline_answer():
    """答案跨多行，按下一题号起点切，自然包含多行。"""
    text = (
        "18. 解不等式组: $\\left\\{ ... \\right.$\n"
        "参考答案\n"
        "18. 解: 原不等式组为 $\\left\\{ ... \\right.$\n"
        "由不等式①得 $x > -3$\n"
        "由不等式②得 $x \\leq 2$\n"
        "所以原不等式组的解集为 $-3 < x \\leq 2$."
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 1
    assert "原不等式组为" in result[0].answer
    assert "解集为" in result[0].answer


def test_answer_alignment_sub_questions_merged():
    """一题多小问的答案（20题 (1)(2)(3)）合并到该题 answer。"""
    text = (
        "20. 如图, 在 Rt△ABC 中...\n"
        "(1) 求证: 四边形 AEBD 是平行四边形\n"
        "(2) 若 BE=2, 求 AB 的长\n"
        "参考答案\n"
        "20. (1) 证明: ∵ AE⊥AC, ...\n"
        "(2) 解: ∵ 在 Rt△ABC 中, ..."
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 1
    assert "证明: ∵ AE⊥AC" in result[0].answer
    assert "解: ∵ 在 Rt△ABC" in result[0].answer


def test_answer_alignment_missing_answer_stays_empty():
    """答案区没出现的题，answer 留空。"""
    text = (
        "9. 第一题\n"
        "10. 第二题\n"
        "参考答案\n"
        "9. 第一题答案"
        # 10 题没给答案
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 2
    assert result[0].answer == "第一题答案"
    assert result[1].answer == ""


def test_answer_keyword_only_section_header():
    """'参考答案' 关键字行本身丢弃，不进任何题 content。"""
    text = (
        "9. 题干\n"
        "参考答案\n"
        "9. 答案"
    )
    result = split_page(text, Path("test.md"))
    assert len(result) == 1
    assert "参考答案" not in result[0].content
    assert "参考答案" not in result[0].answer


# === 分数解析 ===

from question_splitter import parse_group_scores


def test_parse_group_scores_unified():
    """'每题2分' → 组内统一分。"""
    kind, val = parse_group_scores("## 一、选择题（共16分，每题2分）")
    assert kind == "unified"
    assert val == 2


def test_parse_group_scores_unified_halfwidth():
    """半角括号/逗号也能解析。"""
    kind, val = parse_group_scores("## 一、选择题(共16分,每题2分)")
    assert kind == "unified"
    assert val == 2


def test_parse_group_scores_map_range():
    """'第17-19题每题5分' → 范围展开为逐题 map。"""
    kind, val = parse_group_scores("三、解答题（共68分，第17-19题每题5分，第24题6分）")
    assert kind == "map"
    assert val[17] == 5 and val[18] == 5 and val[19] == 5
    assert val[24] == 6


def test_parse_group_scores_map_adjacent_range():
    """'第20-21题每题6分，第22-23题每题5分' → 相邻题同分用范围。"""
    kind, val = parse_group_scores(
        "三、解答题（共68分，第17-19题每题5分，第20-21题每题6分，第22-23题每题5分，"
        "第24题6分，第25题5分，第26题6分，第27-28题每题7分）"
    )
    assert kind == "map"
    assert val[20] == 6 and val[21] == 6  # 20-21 每题 6 分
    assert val[22] == 5 and val[23] == 5  # 22-23 每题 5 分
    assert val[27] == 7 and val[28] == 7
    assert sum(val.values()) == 68  # 解答题小计 68


def test_parse_group_scores_stray_hyphen():
    """'第-17-22题'：源文本多一个连字符（MinerU 产物实测）不能崩，按 17-22 展开。"""
    kind, val = parse_group_scores(
        "三、解答题（共12道小题；第-17-22题，每小题5分，第23-26题，每小题6分；"
        "第27-28题，每小题7分，共68分）"
    )
    assert kind == "map"
    assert val[17] == 5 and val[22] == 5
    assert val[23] == 6 and val[26] == 6
    assert val[27] == 7 and val[28] == 7


def test_parse_group_scores_none():
    """'解答题(共78分)' 无逐题分 → none。"""
    kind, val = parse_group_scores("## 三、解答题（共78分）")
    assert kind == "none"
    assert val is None


def test_split_page_fills_score():
    """切题时每题 score 从分组标题填入。"""
    text = (
        "## 一、选择题（共16分，每题2分）\n"
        "1. 题干一 (A) (B)\n"
        "2. 题干二\n"
        "## 二、填空题（共16分，每题2分）\n"
        "9. 填空一\n"
        "## 三、解答题（共68分，第17-19题每题5分，第24题6分）\n"
        "17. 解答一\n"
        "24. 解答八\n"
        "参考答案\n"
        "1. A 2. B\n"
        "9. 答案\n"
        "17. 解：过程\n"
        "24. 解：过程"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    assert by_order[1].score == 2
    assert by_order[2].score == 2
    assert by_order[9].score == 2
    assert by_order[17].score == 5
    assert by_order[24].score == 6


# ---------- split_options ----------

from question_splitter import split_options


def test_split_options_inline_no_trailing():
    """纯行内选项（题干+ABCD 同一行）：无尾部内容，题干/选项原样拆开。"""
    content = "下列结论中正确的是 (A) $c > a$ (B) $b + c > 0$ (C) 1 (D) 2"
    stem, opts = split_options(content)
    assert stem == "下列结论中正确的是"
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]
    assert opts[0]["text"] == "$c > a$"
    assert opts[3]["text"] == "2"


def test_split_options_trailing_image_goes_to_stem():
    """行内选项 + 尾部题干配图（西城模拟二 题3 真实格式）：
    D 选项文本止于 (D) 所在行行尾，之后的尾部内容（图片等）归题干。"""
    content = (
        "如图, 直线 $AB$ 与直线 $CD$ 相交于点 $O$ , 则 $\\angle AOE$ 的大小为 "
        "(A) $25^{\\circ}$ (B) $35^{\\circ}$ (C) $45^{\\circ}$ (D) $55^{\\circ}$\n"
        "![](images/9630d93f.jpg)"
    )
    stem, opts = split_options(content)
    assert opts[3]["text"] == "$55^{\\circ}$"  # D 不吞尾部图片
    assert "![](images/9630d93f.jpg)" in stem  # 图片归题干
    assert "$\\angle AOE$" in stem


def test_split_options_trailing_multiline_to_stem():
    """尾部内容多行（图片+文字）整体归题干，D 只取所在行剩余部分。"""
    content = (
        "主视图是 (A) 甲 (B) 乙 (C) 丙 (D) 丁\n"
        "![](images/a.jpg)\n"
        "备注文字"
    )
    stem, opts = split_options(content)
    assert opts[3]["text"] == "丁"
    assert "![](images/a.jpg)" in stem
    assert "备注文字" in stem


def test_split_options_vertical_option_images_stay():
    """竖排选项（标记跨行，各选项自配图在标记行之间）：图留在各自选项内，
    D 取到 content 末尾（自配图不被截走归题干）。"""
    content = (
        "主视图是\n"
        "(A)\n![](images/opt_a.jpg)\n"
        "(B)\n![](images/opt_b.jpg)\n"
        "(C)\n![](images/opt_c.jpg)\n"
        "(D)\n![](images/opt_d.jpg)"
    )
    stem, opts = split_options(content)
    assert opts[0]["text"] == "![](images/opt_a.jpg)"
    assert opts[1]["text"] == "![](images/opt_b.jpg)"
    assert opts[2]["text"] == "![](images/opt_c.jpg)"
    assert opts[3]["text"] == "![](images/opt_d.jpg)"
    assert stem == "主视图是"


def test_split_options_not_choice_returns_none():
    """非选择题（无 ABCD 连续标记）：原样返回 (content, None)。"""
    content = "解不等式组并写出解集"
    stem, opts = split_options(content)
    assert stem == content
    assert opts is None


# ---------- split_options：裸字母格式（A. / A 无括号） ----------


def test_split_options_bare_inline():
    """行内裸字母 '题干 A. x B. y C. z D. w'（东城卷格式）：拆开且无尾部。"""
    content = "估计 $1 + \\sqrt{5}$ 的值在 A. 1 和 2 之间 B. 2 和 3 之间 C. 3 和 4 之间 D. 4 和 5 之间"
    stem, opts = split_options(content)
    assert stem == "估计 $1 + \\sqrt{5}$ 的值在"
    assert opts[0]["text"] == "1 和 2 之间"
    assert opts[3]["text"] == "4 和 5 之间"


def test_split_options_bare_inline_trailing_image_to_stem():
    """行内裸字母 + 尾部题干配图 + '[图]' 占位符（东城2025 题2 真实格式）：
    图归题干，D 行尾的 '[图]' 占位符剥掉。"""
    content = (
        "如图, 直线 $AB, CD$ 交于点 $O$ , 则 $\\angle 2$ 的度数为 "
        "A. $55^\\circ$ B. $45^\\circ$ C. $35^\\circ$ D. $30^\\circ$ [图]\n"
        "![](images/94086eed.jpg)"
    )
    stem, opts = split_options(content)
    assert opts[3]["text"] == "$30^\\circ$"  # '[图]' 剥掉
    assert "![](images/94086eed.jpg)" in stem  # 图归题干


def test_split_options_bare_vertical_image_above_label():
    """竖排裸字母、图片在标记上方（东城2026 题1 真实格式：
    '图\\nA\\n图\\nB\\n图\\nC\\n图\\nD'，D 后无内容）：字母标在图下方，
    每个选项取它上方紧邻的图，stem 不吞 A 的图。"""
    content = (
        "下列几何图形中, 既是中心对称图形也是轴对称图形的是\n"
        "![](images/opt_a.jpg)\nA\n"
        "![](images/opt_b.jpg)\nB\n"
        "![](images/opt_c.jpg)\nC\n"
        "![](images/opt_d.jpg)\nD"
    )
    stem, opts = split_options(content)
    assert stem == "下列几何图形中, 既是中心对称图形也是轴对称图形的是"
    assert opts[0]["text"] == "![](images/opt_a.jpg)"
    assert opts[1]["text"] == "![](images/opt_b.jpg)"
    assert opts[2]["text"] == "![](images/opt_c.jpg)"
    assert opts[3]["text"] == "![](images/opt_d.jpg)"


def test_split_options_paren_vertical_image_above_label():
    """括号竖排、图片在标记上方 + 题干自配图（西城2026 题1 真实格式：
    '题干\\n题干图\\nA图\\n(A)\\nB图\\n(B)\\nC图\\n(C)\\nD图\\n(D)'）：
    各选项取上方紧邻图，题干图留在 stem。"""
    content = (
        "如右图是喜庆集会时所击的鼓的立体图形, 则这个图形的主视图是\n"
        "![](images/stem_drum.jpg)\n"
        "![](images/opt_a.jpg)\n(A)\n"
        "![](images/opt_b.jpg)\n(B)\n"
        "![](images/opt_c.jpg)\n(C)\n"
        "![](images/opt_d.jpg)\n(D)"
    )
    stem, opts = split_options(content)
    assert "![](images/stem_drum.jpg)" in stem
    assert "主视图是" in stem
    assert opts[0]["text"] == "![](images/opt_a.jpg)"
    assert opts[1]["text"] == "![](images/opt_b.jpg)"
    assert opts[2]["text"] == "![](images/opt_c.jpg)"
    assert opts[3]["text"] == "![](images/opt_d.jpg)"


def test_split_options_bare_vertical_label_above_image():
    """竖排裸字母带点、标记在上图在下（2024西城 题2 真实格式：
    'A.\\n图\\nB.\\n图\\nC.\\n图\\nD.\\n图'，D 后有图）：标记后跟自配图。"""
    content = (
        "下列4个图形中，是中心对称图形的是( )\n"
        "A.\n![](images/a.jpg)\n"
        "B.\n![](images/b.jpg)\n"
        "C.\n![](images/c.jpg)\n"
        "D.\n![](images/d.jpg)"
    )
    stem, opts = split_options(content)
    assert "是中心对称图形的是" in stem
    assert opts[0]["text"] == "![](images/a.jpg)"
    assert opts[1]["text"] == "![](images/b.jpg)"
    assert opts[2]["text"] == "![](images/c.jpg)"
    assert opts[3]["text"] == "![](images/d.jpg)"


def test_split_options_bare_multiline_marks():
    """裸字母跨行分布（'A. x B. y\\nC. z D. w'，东城2025 题4 格式）：
    标记跨行 → D 取到末尾。"""
    content = (
        "一元二次方程 $2x^{2} - 3x + 1 = 0$ 的根的情况是\n"
        "A. 有两个相等的实数根 B. 有两个不相等的实数根\n"
        "C. 只有一个实数根 D. 没有实数根"
    )
    stem, opts = split_options(content)
    assert stem.endswith("的根的情况是")
    assert opts[0]["text"] == "有两个相等的实数根"
    assert opts[1]["text"] == "有两个不相等的实数根"
    assert opts[2]["text"] == "只有一个实数根"
    assert opts[3]["text"] == "没有实数根"


def test_split_options_crossline_marks_trailing_image_to_stem():
    """跨行括号标记（'(A)(B)' 一行、'(C)(D)' 下一行）+ D 行后题干配图
    （海淀2026 模拟二 题1 真实格式）：A/B/C 都无图 → 尾部图归题干，不进 D。

    原默认分支 'D 取到末尾' 会把这俩题干配图错送给 D。方案 B：A/B/C 同构
    无图时，D 只吃本行剩余，尾部内容并入题干（镜像行内布局）。"""
    content = (
        "右图是某几何体的三视图，该几何体是\n"
        "(A) 圆柱 (B) 圆锥\n"
        "(C) 三棱柱 (D) 长方体\n"
        "\n"
        "![](images/stem1.jpg)\n"
        "\n"
        "![](images/stem2.jpg)"
    )
    stem, opts = split_options(content)
    assert opts[0]["text"] == "圆柱"
    assert opts[1]["text"] == "圆锥"
    assert opts[2]["text"] == "三棱柱"
    assert opts[3]["text"] == "长方体"  # D 不吞尾部图
    assert "![](images/stem1.jpg)" in stem  # 图归题干
    assert "![](images/stem2.jpg)" in stem
    assert "右图是某几何体的三视图" in stem


def test_split_options_crossline_marks_with_option_images_stay():
    """跨行标记 + A/B/C 各含自配图 + D 自配图：D 自配图保留不送给题干
    （方案 B 回归保护：A/B/C 含图时不动 D 的尾部，沿用默认 'D 取到末尾'）。"""
    content = (
        "主视图是\n"
        "(A) 甲\n![](images/opt_a.jpg)\n"
        "(B) 乙\n![](images/opt_b.jpg)\n"
        "(C) 丙\n![](images/opt_c.jpg)\n"
        "(D) 丁\n![](images/opt_d.jpg)"
    )
    stem, opts = split_options(content)
    assert opts[0]["text"] == "甲\n![](images/opt_a.jpg)"
    assert opts[1]["text"] == "乙\n![](images/opt_b.jpg)"
    assert opts[2]["text"] == "丙\n![](images/opt_c.jpg)"
    assert opts[3]["text"] == "丁\n![](images/opt_d.jpg)"  # D 自配图保留
    assert stem == "主视图是"


def test_split_options_enumeration_abcd_not_split():
    """题干里的枚举 'A、B、C、D 四点'（顿号后无空格）不当作选项。"""
    content = "如图, A、B、C、D 四点在圆上, 求证: 四边形 $ABCD$ 是正方形."
    stem, opts = split_options(content)
    assert stem == content
    assert opts is None


def test_split_options_content_above_with_caption():
    """内容在标记上方 + 说明文字（物理昌平 题2 真实格式：
    '图\\n说明文字\\nA\\n图\\n说明\\nB\\n...\\n图\\n说明\\nD'）：图+说明整体归
    各自标记，stem 只留题干文本。"""
    content = (
        "如图所示的光现象中, 由于光的反射形成的是\n"
        "![](images/a.jpg)\n桥在水中形成的倒影\nA\n"
        "![](images/b.jpg)\n日晷上呈现针的影子\nB\n"
        "![](images/c.jpg)\n透过放大镜看到放大的图案\nC\n"
        "![](images/d.jpg)\n人透过水球所成的像\nD"
    )
    stem, opts = split_options(content)
    assert stem == "如图所示的光现象中, 由于光的反射形成的是"
    assert opts[0]["text"] == "![](images/a.jpg)\n桥在水中形成的倒影"
    assert opts[1]["text"] == "![](images/b.jpg)\n日晷上呈现针的影子"
    assert opts[2]["text"] == "![](images/c.jpg)\n透过放大镜看到放大的图案"
    assert opts[3]["text"] == "![](images/d.jpg)\n人透过水球所成的像"


def test_split_page_part_header_closes_question():
    """'## 第二部分 非选择题' 部分标题：关闭当前题、标题行不混入题 content，
    后续题归下一个大题分组。"""
    text = (
        "8. 以下四个结论：\n"
        "(A) ①④ (B) ②③ (C) ①②④ (D) ①②③④\n"
        "## 第二部分 非选择题\n"
        "## 二、填空题（共16分，每题2分）\n"
        "9. 若代数式有意义"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    assert len(result) == 2
    # 题8 content 不带 '## 第二部分 非选择题' 污染
    assert "第二部分" not in by_order[8].content
    assert "## 第二部分" not in by_order[8].content
    # 题9 归属大题分组"二"（部分标题不占用分组）
    assert by_order[9].group_id == "二"


def test_is_main_stem_year_after_dot():
    """题号 + 年份格式 '6.2025年3月14日...'：. 后是 4 位年份+中文，当题号。"""
    ok, n = is_main_stem("6.2025年3月14日是第六个国际数学日")
    assert ok and n == 6


def test_is_main_stem_colon_format():
    """题号冒号格式 '21: 在平面直角坐标系...'：当题号。"""
    ok, n = is_main_stem("21: 在平面直角坐标系 $xOy$ 中")
    assert ok and n == 21


def test_strip_main_stem_prefix_colon_and_year():
    """剥离 '21:' 与 '6.2025年' 前缀。"""
    assert _strip_main_stem_prefix("21: 在平面直角坐标系") == "在平面直角坐标系"
    assert _strip_main_stem_prefix("6.2025年3月14日") == "2025年3月14日"


def test_split_page_ambiguous_stem_state_machine():
    """状态机：选择题区行首 '6.2025年3月14日...'（疑似小数）后跟 '7.' 题号
    → 6.xxx 是题号，拆出题6。"""
    text = (
        "## 第一部分 选择题\n"
        "## 一、选择题（共16分，每题2分）\n"
        "5. 第五题 (A) 1 (B) 2 (C) 3 (D) 4\n"
        "6.2025年3月14日是第六个国际数学日。某学校策划了三个挑战活动, 如果两人每人随机选择参加其中一个活动, 则她们恰好选到同一个活动的概率是\n"
        "7. 第七题 (A) 甲 (B) 乙 (C) 丙 (D) 丁"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    assert 6 in by_order
    assert by_order[6].content.startswith("2025年3月14日")
    assert "概率是" in by_order[6].content
    assert by_order[6].group_id == "一"


def test_split_page_colon_stem():
    """题号冒号格式 '21: 在平面直角坐标系...'：拆出题21（非选择题区）。"""
    text = (
        "## 第二部分 非选择题\n"
        "## 三、解答题（共68分）\n"
        "20. 第二十题\n"
        "21: 在平面直角坐标系 $xOy$ 中, 一次函数\n"
        "(1) 求 $k; b$ 的值;\n"
        "22. 第二十二题"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    assert 21 in by_order
    assert by_order[21].content.startswith("在平面直角坐标系")
    assert "(1) 求" in by_order[21].content
    assert "20. 第二十题" not in by_order[21].content


def test_is_main_stem_fullwidth_dot():
    """语文参考答案全角句点 '1．C（2 分）'：当题号（U+FF0E）。"""
    ok, n = is_main_stem("1．C（2 分）")
    assert ok and n == 1
    ok, n = is_main_stem("8．益慕圣贤之道（1分。有错该空不得分）")
    assert ok and n == 8


def test_strip_main_stem_prefix_fullwidth_dot():
    assert _strip_main_stem_prefix("8．益慕圣贤之道") == "益慕圣贤之道"


def test_split_page_fullwidth_dot_answers():
    """语文卷答案段全角题号：答案按题号对齐，不漂移、不丢。"""
    text = (
        "1. 第一题题干\n"
        "2. 第二题题干\n"
        "# 参考答案\n"
        "## 一、基础·运用（共 4 分）\n"
        "1．C（2 分）\n"
        "2．示例：集知识性、创新性、趣味性于一体的科技盛会。（共 2分）"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    # 末尾纯分值「（2 分）」是评分说明，不进答案正文（与语文策略口径一致）
    assert by_order[1].answer == "C"
    assert by_order[2].answer.startswith("示例：集知识性")
    assert "一、基础" not in by_order[2].answer


def test_split_page_mixed_half_and_fullwidth_dots():
    """同页答案半角/全角题号混排：都能识别。"""
    text = (
        "1. 第一题\n"
        "2. 第二题\n"
        "3. 第三题\n"
        "# 参考答案\n"
        "1．A（2 分）\n"
        "2. B（2 分）\n"
        "3．C"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    assert by_order[1].answer == "A"
    assert by_order[2].answer == "B"
    assert by_order[3].answer == "C"


def test_inline_group_header_split_from_stem():
    """OCR 把下一节标题粘在题干末尾：题干去掉标题，后续题归新分组。"""
    text = (
        "## 三、名著阅读（5 分）\n"
        "16. 名著题题干（100 字左右）四、现代文阅读（共 23分）\n"
        "材料一 某段材料\n"
        "17. 第一题\n"
        "18. 第二题\n"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    assert "现代文阅读" not in by_order[16].content
    assert "100 字左右" in by_order[16].content
    assert by_order[16].group_id == "三"
    assert by_order[17].group_id == "四"
    assert by_order[18].group_id == "四"


def test_inline_group_header_on_continuation_line():
    text = (
        "## 三、名著阅读（5 分）\n"
        "16. 名著题题干\n"
        "续行文字三、语言文字运用（共 10分）\n"
        "17. 下一题\n"
    )
    result = split_page(text, Path("test.md"))
    by_order = {q.group_order: q for q in result}
    assert "语言文字运用" not in by_order[16].content
    assert "续行文字" in by_order[16].content
    assert by_order[17].group_id == "三"


def test_attach_material_section_scoped():
    """attach_material：材料按（一）（二）分块，只归本节题；不跨节污染。"""
    text = (
        "## 四、现代文阅读（共 10 分）\n"
        "（一）（共 5 分）\n"
        "材料一 甲材料 ![](images/a.jpg)\n"
        "17. 第一题\n"
        "18. 第二题\n"
        "（二）（共 5 分）\n"
        "材料二 乙材料\n"
        "19. 第三题\n"
    )
    result = split_page(text, Path("test.md"), strategy=get_strategy("chinese"))
    by_order = {q.group_order: q for q in result}
    assert "甲材料" in by_order[17].material_text
    assert "images/a.jpg" in by_order[17].material_text
    assert "甲材料" in by_order[18].material_text
    assert "乙材料" in by_order[19].material_text
    assert "甲材料" not in by_order[19].material_text
    # 材料不重复进题干
    assert "甲材料" not in by_order[17].content


def test_attach_material_off_by_default():
    text = "## 一、选择题\n材料一 甲材料\n1. 第一题\n"
    result = split_page(text, Path("test.md"))
    assert result[0].material_text is None


def test_material_heads_accumulate_before_first_stem():
    """材料一/二/三 连续出现时并入同一批（不能各自开新集）。"""
    text = (
        "## 四、现代文阅读（共 9 分）\n"
        "材料一 甲\n"
        "材料二 乙\n"
        "材料三 丙\n"
        "17. 第一题\n"
        "18. 第二题\n"
    )
    result = split_page(text, Path("test.md"), strategy=get_strategy("chinese"))
    by_order = {q.group_order: q for q in result}
    for no in (17, 18):
        assert "甲" in by_order[no].material_text
        assert "乙" in by_order[no].material_text
        assert "丙" in by_order[no].material_text


def test_inline_group_header_closes_current_question():
    """行内标题之后是下一节材料：材料不能被吞进上一题题干。"""
    text = (
        "## 三、名著阅读（5 分）\n"
        "16. 名著题题干四、现代文阅读（共 8 分）\n"
        "## 材料一\n"
        "正文段落\n"
        "17. 第一题\n"
    )
    result = split_page(text, Path("test.md"), strategy=get_strategy("chinese"))
    by_order = {q.group_order: q for q in result}
    assert by_order[16].content == "名著题题干"
    assert "正文段落" not in by_order[16].content
    assert "正文段落" in by_order[17].material_text


def test_split_options_bare_inline_glued_after_punctuation():
    """语文卷无空格裸字母选项：'…的一项是(2分)A.甲 B.乙 C.丙 D.丁'。"""
    content = "下列成语使用不恰当的一项是(2分)A.呼之欲出 B.恰到好处 C.条分缕析 D.耳目一新"
    stem, opts = split_options(content)
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]
    assert opts[0]["text"] == "呼之欲出"
    assert stem.endswith("(2分)")


def test_split_options_bare_inline_after_chinese_punctuation():
    """选项紧跟句号/逗号也不能漏拆（题17/24 同类格式）。"""
    content = "下列说法不符合文意的一项是。A.甲项。B.乙项。C.丙项。D.丁项。"
    stem, opts = split_options(content)
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]


def test_split_options_chinese_three_cn_labels():
    """语文 3 选项 + 甲乙丙：必须拆出 3 项，label 归一 A/B/C，原标签保留。"""
    content = (
        "阅读全文，下列说法不恰当的一项是（2分）\n"
        "【甲】第②段举北斗卫星团队中青年人的例子，证明了青年人要珍惜时间。\n"
        "【乙】第④段“宝剑锋从磨砺出”论证人生道路上总会遇到荆棘坎坷。\n"
        "【丙】第⑤段引用习近平总书记的话，意在证明奋斗无止境。"
    )
    stem, opts = get_strategy("chinese").split_options(content)
    assert [o["label"] for o in opts] == ["A", "B", "C"]
    assert [o["original_label"] for o in opts] == ["甲", "乙", "丙"]
    assert "北斗卫星" in opts[0]["text"]
    assert "奋斗无止境" in opts[2]["text"]


def test_split_options_chinese_three_latin_labels():
    """语文 3 选项 + A/B/C：不能再要求必须 4 项。"""
    content = "你认为发言有误的学生是(2分)A.小兴 B.小红 C.小明"
    _, opts = get_strategy("chinese").split_options(content)
    assert [o["text"] for o in opts] == ["小兴", "小红", "小明"]


def test_split_options_math_still_requires_four():
    """数学默认规则不变：只有 3 个 A/B/C 时不拆（避免误判非选择题）。"""
    content = "你认为正确的是(2分)A.甲 B.乙 C.丙"
    assert split_options(content)[1] is None
    assert get_strategy("chinese").split_options(content)[1] is not None


def test_material_title_between_questions_moves_block():
    """两题之间的「文段标题 + 长段落」应归下一题材料，不能并进上一题正文。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "一、基础运用（共 10 分）\n"
        "绿绸叠翠\n\n"
        "登鼓楼南望，青翠如绸，绿意绵延，勾勒出丰盈通达的中轴绿廊。驻足于小巷人家，"
        "极具老北京情调的葫芦、丝瓜爬满藤架，处处绿意盎然。\n\n"
        "4.文段中的画线句存在问题，请你修改。(2分）\n\n"
        "流光溢彩\n\n"
        "夜幕降临，北京城的大街小巷都沉浸在五彩斑斓的灯海中。这夜京城从黑到亮再到靓，"
        "历经了上百年，【甲】建国十周年之际路灯遍及北京大街小巷。【乙】林立的摩天大楼霓虹闪烁。\n\n"
        "5.小组成员对【甲】【乙】两处使用的标点疑问，你认为正确的一项是（2分）"
        "A.【甲】；【乙】； B.【甲】；【乙】，C.【甲】。【乙】； D.【甲】。【乙】，\n"
    )
    questions = split_page(text, _Path("x.md"), strategy=get_strategy("chinese"))
    q4 = next(q for q in questions if q.group_order == 4)
    q5 = next(q for q in questions if q.group_order == 5)
    assert "夜幕降临" not in q4.content
    assert q5.material_text and "夜幕降临" in q5.material_text
    assert "【甲】" in q5.material_text and "【乙】" in q5.material_text


# --- 题号/选项分隔符放宽（西城 2026 模拟二：题号 23/24/25 与 Q14 的 C 选项用「，」）---


def test_is_main_stem_comma_separator():
    """题号后跟中文逗号 '23，结合文中…'：当题号。"""
    ok, n = is_main_stem("23，结合文中“我”的思想感情，简要分析。")
    assert ok and n == 23


def test_is_main_stem_dunhao_separator():
    """题号后跟顿号 '24、结合文中…'：当题号。"""
    ok, n = is_main_stem("24、结合文中“我”的思想感情，简要分析。")
    assert ok and n == 24


def test_is_main_stem_rejects_comma_before_digit():
    """逗号后是数字（'9，5'）不是题号，避免正文数字误判。"""
    ok, _ = is_main_stem("9，5")
    assert not ok


def test_is_main_stem_rejects_chinese_numeral_group_header():
    """大题标题 '一、选择题' 用中文数字，不能因放宽顿号被当题号。"""
    ok, _ = is_main_stem("一、选择题（共 12 分）")
    assert not ok


def test_strip_main_stem_prefix_comma():
    """剥前缀时连同中文逗号一起剥，题干不残留 '23，'。"""
    assert _strip_main_stem_prefix("23，结合文中“我”的思想感情") == "结合文中“我”的思想感情"


def test_split_page_comma_stems():
    """西城模拟二：题 23/24/25 题号后为中文逗号/顿号，必须逐题切开。"""
    text = (
        "22. 阅读下面的文字，完成题目。\n"
        "23，结合文中“我”的思想感情，谈谈你的理解。\n"
        "24、简要分析文中画线句的作用。\n"
        "25，任选一个角度，赏析本文的语言特色。"
    )
    result = split_page(text, Path("test.md"))
    assert [q.group_order for q in result] == [22, 23, 24, 25]
    assert result[1].content.startswith("结合文中")


def test_split_options_comma_separator():
    """西城模拟二 题14：C 选项后是中文逗号 'C，交代了…'，必须拆出 C/D。"""
    content = (
        "下列对文章的理解正确的一项是(2分)A.交代了故事背景。B.放弃了寻找。"
        "C，交代了刘子骥的结局。D. 批判渔人不守承诺。"
    )
    _, opts = split_options(content)
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]
    assert opts[2]["text"].startswith("交代了刘子骥")


def test_split_options_chinese_comma_separator():
    """题14 走 chinese.split_options，同样要拆出 'C，…'。"""
    content = (
        "下列对文章的理解正确的一项是(2分)A.交代了故事背景。B.放弃了寻找。"
        "C，交代了刘子骥的结局。D. 批判渔人不守承诺。"
    )
    _, opts = get_strategy("chinese").split_options(content)
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]
    assert opts[2]["text"].startswith("交代了刘子骥")


def test_split_options_enumeration_comma_not_split():
    """反例：正文枚举 'A，B，C，D 四点' 不能当选项（D 后是空格，凑不齐连续 4 标记）。"""
    content = "如图, A，B，C，D 四点均在圆上，求证：四边形 $ABCD$ 是正方形。"
    stem, opts = split_options(content)
    assert stem == content
    assert opts is None


def test_series_material_title_and_shared_untitled_block():
    """海淀 2026 期中：题1 只是书写题，其后「发言稿一…」是题2/3 的材料；
    题3 与题4 之间无标题的「奇稷农场」文段应同时挂给题4、题5。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "## 一、基础·运用（共13分）\n\n"
        "学校举办“海淀大课堂·多彩乡村行”研学活动，目前进入总结汇报阶段。"
        "初三年级要在学校总结会上交流发言，请你协助完成相关工作。\n\n"
        "1. 在年级发言稿的首页用正楷字书写活动主题：海淀大课堂·多彩乡村行。(1分)\n\n"
        "发言稿一 烽火古道 赤诚抗日\n\n"
        "平西地下交通线是抗日战争时期平西抗日根据地与北平之间的一条重要秘密交通线，"
        "它从西直门起，经海淀镇、西北旺、温泉、北安河，终至妙峰山。\n\n"
        "2. 你检查文段中标注的加点字的字音和加点词语的字形。根据词义判断，下列说法"
        "不正确的一项是(2分)\n"
        "A. 因为表达的是“紧急赶往”的意思，所以“奔赴”中“奔”的读音正确。\n"
        "B. 因为表达的是“承重运送”的意思，所以“驮载”中“载”的读音正确。\n"
        "C. 因为表达的是“来回较量，相机进退”的意思，所以“周旋”中无错字。\n"
        "D. 因为表达的是“声音震荡、往复萦绕”的意思，所以“回想”中无错字。\n\n"
        "3. 文段横线处需用上一个成语。你根据语境，帮助选择恰当的一项。(2分)\n"
        "A. 惊天动地\nB. 有惊无险\nC. 惊心动魄\nD. 惊涛骇浪\n\n"
        "在海淀温泉镇太舟坞村，你会看到这样的奇景：八十亩露地菜田里，一台台无人驾驶的"
        "农机往来穿梭，精准作业。你知道吗？它可是全国首个生产型大白菜无人农场——奇稷农场。\n\n"
        "4. 你从修辞角度判断，文段中画线句运用比喻不恰当的一项是(2分)\n"
        "A. 第①句\nB. 第②句\nC. 第③句\nD. 第④句\n\n"
        "5. 你对文段中“奇稷农场”的命名产生了兴趣。你根据释义与文段内容，"
        "解说这个命名的妙处。(2分)\n"
    )
    questions = split_page(text, _Path("x.md"), strategy=get_strategy("chinese"))
    q = {x.group_order: x for x in questions}
    assert "平西地下交通线" not in q[1].content
    assert "平西地下交通线" in q[2].material_text
    assert "平西地下交通线" in q[3].material_text
    assert "奇稷农场" in q[4].material_text
    assert "奇稷农场" in q[5].material_text
    assert "平西地下交通线" not in q[4].material_text


def test_part_header_starts_new_material_scope():
    """「第一部分 北京城市发展史上的水源问题」是材料分区，不是题型分区：
    其后正文必须归下一题材料，不能沿用上一部分的「前言」。
    东直门 2024 题3/5/6 因沿用前言，被模型判「材料不完整」。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "一、基础·运用（共13分）\n\n"
        "前言 江河与文明\n\n"
        "如果说水是生命之源，江河就是承载生命流动的血脉，人类文明起源于江河。\n\n"
        "1. 请用正楷字书写这十二个字。（1分）\n\n"
        "2. 对文段中画波浪线词语判断正确的一项是（2分）\n"
        "A. 起源 B. 滔滔 C. 奔踊 D. 广袤\n\n"
        "第一部分 北京城市发展史上的水源问题\n\n"
        "北京城早期城市功能有限，对地表水源的需求不多。10世纪初叶以后，北京逐步发展"
        "成为一个全国性的政治中心，城市功能渐趋复杂化。\n\n"
        "北京的水源存蓄，经历了【甲】【乙】【丙】的过程。\n\n"
        "3. 为文中【甲】【乙】【丙】三处选择词语最恰当的一项是（2分）\n"
        "A.修库 疏道 造河 B.造河 疏道 修库\n\n"
        "第三部分 北京河流的新变化\n\n"
        "亮马河曾是一条平平无奇的河流，这确是行之有效的，游客络绎不绝，令人心旷神怡。\n\n"
        "4. 下列成语使用不恰当的一项是（2分）\n"
        "A. 行之有效 B. 持之以恒\n"
    )
    questions = split_page(text, _Path("x.md"), strategy=get_strategy("chinese"))

    q2 = next(q for q in questions if q.group_order == 2)
    q3 = next(q for q in questions if q.group_order == 3)
    q4 = next(q for q in questions if q.group_order == 4)

    assert "前言" in q2.material_text and "【甲】" not in q2.material_text
    assert "第一部分" in q3.material_text and "【甲】" in q3.material_text
    assert "第三部分" in q4.material_text and "行之有效" in q4.material_text


def test_section_heading_starts_new_material_scope():
    """`## （三）阅读《岳阳楼记》，完成12-14题` 是新小节，不能把上一篇诗文带进来。

    昌平二中 2025 实测：13-14 题的材料里同时有《月夜忆舍弟》和《岳阳楼记》，
    原因是旧逻辑只认「第X部分」「一、」，小节标题不重置材料域。
    """
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "## 二、古诗文阅读（共15分）\n\n"
        "## （二）阅读《月夜忆舍弟》，完成10-11题。（共5分）\n\n"
        "## 月夜忆舍弟\n杜甫\n戍鼓断人行，边秋一雁声。\n\n"
        "10. 下列对诗歌理解不正确的一项是(2分)\n"
        "A. 甲\nB. 乙\nC. 丙\nD. 丁\n\n"
        "11. 请赏析颈联。(3分)\n\n"
        "## （三）阅读《岳阳楼记》，完成12-14题。（共7分）\n\n"
        "## 岳阳楼记\n范仲淹\n庆历四年春，滕子京谪守巴陵郡。越明年，政通人和，百废具兴。\n\n"
        "12. 下列加点词解释有误的一项是(2分)\n"
        "A. 甲\nB. 乙\nC. 丙\nD. 丁\n\n"
        "13. 翻译画线句。(2分)\n"
    )
    questions = split_page(text, _Path("x.md"), strategy=get_strategy("chinese"))
    q = {x.group_order: x for x in questions}

    assert "月夜忆舍弟" in q[10].material_text
    assert "月夜忆舍弟" not in q[12].material_text
    assert "岳阳楼记" in q[12].material_text
    assert "月夜忆舍弟" not in q[13].material_text


def test_bare_subheadings_stay_inside_material():
    """文言文小节里的 `## （一）` / `## （二）` 是文章内部子篇，不是新小节。

    海淀模拟二 2025 题13-15：愚公移山（子篇一）+ 郭守敬（子篇二）同属
    「（三）阅读两篇文言文」；把裸子篇当边界会把前一篇丢掉。
    """
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "## （三）阅读两篇文言文节选，完成13-15题。（共8分）\n"
        "## （一）\n太行、王屋二山，方七百里，高万仞。\n"
        "## （二）\n郭守敬字若思，顺德邢台人。\n"
        "13. 下列加点词解释有误的一项是(2分)\n"
        "A. 甲\nB. 乙\nC. 丙\nD. 丁\n"
    )
    questions = split_page(text, _Path("x.md"), strategy=get_strategy("chinese"))
    q = {x.group_order: x for x in questions}

    assert "太行" in q[13].material_text
    assert "郭守敬" in q[13].material_text


def test_section_heading_never_becomes_material():
    """小节标题只做材料边界，绝不进 material_text —— 两个方向钉在同一份卷子上。

    之前修「上一篇诗文串进下一篇」（2026-11-21 P0）时，让小节标题既重置材料域、
    又把自己存进 material_text；阅读小节有正文会盖过它，但默写小节无正文，
    标题就成了整道题的材料（东城模拟一 Q6 实测：「(一)默写。(共4分)」）。

    同一 fixture 同时断言：
    - 默写小节：没有材料，标题不能占位（新回归）
    - 阅读小节：文章在、上一节不在（旧 P0）
    - 文言文裸子篇：两篇都在（旧用例）
    - 任何材料都不含小节标题行（保证方向一致，不会解 A 出 B）
    """
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "## 二、古诗文阅读(共17分)\n\n"
        "(一)默写。(共4分)\n\n"
        "6. 第(1)～(4)题任选两题作答。\n"
        "(1)念天地之悠悠，____！(陈子昂《登幽州台歌》)\n\n"
        "# (二)阅读下面两首诗,完成第7~8题。(共5分)\n\n"
        "## 【甲】白雪歌送武判官归京\n北风卷地白草折。\n\n"
        "7. 下列理解不正确的一项是(2分)\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n\n"
        "## （三）阅读两篇文言文节选，完成9-10题。（共8分）\n"
        "## （一）\n太行、王屋二山，方七百里，高万仞。\n"
        "## （二）\n郭守敬字若思，顺德邢台人。\n"
        "9. 下列加点词解释有误的一项是(2分)\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
    )
    questions = split_page(text, _Path("x.md"), strategy=get_strategy("chinese"))
    q = {x.group_order: x for x in questions}

    # 默写题：标题不能变成材料；默写内容本来就在题干里
    assert q[6].material_text is None
    assert "念天地之悠悠" in q[6].content
    # 阅读题：文章在，上一节默写不在
    assert "白雪歌" in q[7].material_text
    assert "默写" not in q[7].material_text
    # 文言文两篇子篇都在
    assert "太行" in q[9].material_text and "郭守敬" in q[9].material_text
    # 任何题的材料都不含小节标题行本身
    for x in q.values():
        assert "(一)默写。" not in (x.material_text or "")
        assert "阅读下面两首诗" not in (x.material_text or "")
        assert "阅读两篇文言文" not in (x.material_text or "")


def test_incomplete_option_label_run_is_not_split():
    """OCR 丢了 B 的点号（A. ① B ② C. ③ D. ④）时不能拿 C/D 当选项：
    否则 C/D 被重编号成 A/B，A/B 的内容并进题干，学生看到错位选项。"""
    from question_splitter import split_options

    content = "其中未使用修辞方法的一句是(2分)\nA. ① B ② C. ③ D. ④"
    stem, opts = get_strategy("chinese").split_options(content)
    assert opts is None
    assert stem == content          # 原文完整保留，交标注判缺陷


def test_complete_four_labels_still_split():
    from question_splitter import split_options

    _, opts = get_strategy("chinese").split_options("题干\nA. ① B. ② C. ③ D. ④")
    assert [o["text"] for o in opts] == ["①", "②", "③", "④"]


def test_chinese_cn_labels_as_blank_placeholders_not_options():
    """【甲】【乙】【丙】三处填空（题干无选择提示）不能拆成 A/B/C 选项：
    拆了会把三段正文当选项，题干只剩「任务三」。"""
    from question_splitter import split_options

    content = (
        "任务三：品悟情感内涵\n"
        "我的分析：（共 3 分）\n"
        "【甲】文张岱记「崇祯五年」雪夜独往湖心亭看雪，表现他遗世独立的高洁情怀。\n"
        "【乙】文高濂雪后独登镇海楼赏积雪炊烟，表达他赏景的愉悦满足。\n"
        "【丙】诗中「孤舟」「独钓」写出柳宗元内心的孤寂。"
    )
    assert get_strategy("chinese").split_options(content)[1] is None


def test_chinese_cn_labels_with_choice_hint_are_options():
    from question_splitter import split_options

    content = (
        "阅读全文，下列说法不恰当的一项是（2分）\n"
        "【甲】第②段举北斗卫星团队的例子，证明青年人要珍惜时间。\n"
        "【乙】第④段论证人生道路上总会遇到荆棘坎坷。\n"
        "【丙】第⑤段引用名言证明奋斗无止境。"
    )
    _, opts = get_strategy("chinese").split_options(content)
    assert len(opts) == 3
    assert [o["original_label"] for o in opts] == ["甲", "乙", "丙"]


def test_glued_next_stem_is_split_out():
    """MinerU 把选项行和下一题合成一行（'…楼房。16.根据材料三…'）时，
    题16 不能消失、也不能留在题15 的选项 D 里。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "一、基础·运用（共13分）\n\n"
        "15.根据以上三则材料，下列情况不成立的是（2分）\n"
        "A.甲 B.乙 C.丙 D.70年代中期，建筑工人在北京旧城内新建的建筑大多为 6层以下楼房。"
        "16.根据材料三的图文信息，在文中横线处补写恰当的内容。（2分）答：\n\n"
        "17.为以上三则材料分别选择最恰当的小标题。（3分）\n"
    )
    questions = split_page(text, _Path("x.md"))

    assert [q.group_order for q in questions] == [15, 16, 17]
    q15 = next(q for q in questions if q.group_order == 15)
    q16 = next(q for q in questions if q.group_order == 16)
    assert "16.根据材料三" not in q15.content
    assert "根据材料三的图文信息" in q16.content


def test_orphan_dot_uses_next_consecutive_question_number():
    """OCR 丢了题号只剩 `．题干` 时，按上一题 +1 恢复连续题号。

    门头沟 2025 数学卷的题 3 和题 22 都呈现为独立一行的 `．…`；旧逻辑把
    题 3 并进题 2，把题 22 并进题 21，后续答案自然无题可写。
    """
    from pathlib import Path as _Path

    from question_splitter import split_page

    cases = [
        (
            "1. 第一题\n\n2. 第二题\nA.甲 B.乙 C.丙 D.丁\n\n"
            "．抛物线先向上平移后得到的表达式是\nA.甲 B.乙 C.丙 D.丁\n\n"
            "4. 第四题\n",
            (2, 3),
            "抛物线先向上平移",
        ),
        (
            "21. 第二十一题\n\n．一次活动中要围一个矩形花园\n\n23. 第二十三题\n",
            (21, 22),
            "一次活动中要围一个矩形花园",
        ),
    ]
    for text, (previous, orphan), expected_start in cases:
        qs = split_page(text, _Path("x.md"))
        by_no = {q.group_order: q for q in qs}
        assert orphan in by_no
        assert by_no[orphan].content.startswith(expected_start)
        assert expected_start not in by_no[previous].content


def test_exam_notice_numbers_are_not_split():
    """卷首考试说明（'150分钟。2.在试卷…'）不能被当成题号。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "本试卷满分100分。考试时间150分钟。2.在试卷和答题卡上准确填写学校名称。"
        "3.试题答案一律填涂或书写在答题纸上。\n\n"
        "一、基础·运用（共13分）\n\n"
        "1.下列词语中加点字读音正确的是（2分）\nA.甲 B.乙 C.丙 D.丁\n"
    )
    questions = split_page(text, _Path("x.md"))
    assert [q.group_order for q in questions] == [1]


def test_stem_with_sub_number_without_dot():
    """'8（1）转朱阁…'：题号后直接跟小问号，OCR 丢了点。不能把题8 整题丢掉。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "7. 文段中的画线句存在问题，请你修改。（2分）\n\n"
        "8（1）转朱阁，____，照无眠。（苏轼《水调歌头》）（1分）\n"
        "(2) ____，愁云惨淡万里凝。（岑参《白雪歌送武判官归京》）（1分）\n\n"
        "9. 下列加点字意思相同的一项是（2分）\nA.甲 B.乙 C.丙 D.丁\n"
    )
    questions = split_page(text, _Path("x.md"))
    assert [q.group_order for q in questions] == [7, 8, 9]
    q8 = next(q for q in questions if q.group_order == 8)
    assert q8.content.startswith("（1）转朱阁")


def test_stem_as_markdown_heading():
    """MinerU 会把题号行识别成 '## 2. 甲组同学推荐…'，不能被当成小标题吞掉。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "1. 在封面上用正楷字书写主题。（1分）\n\n"
        "## 2. 甲组同学推荐「天下第一山」——泰山\n\n"
        "泰山，风景壮丽。\n\n"
        "## 3. 乙组同学推荐「山城」——重庆\n\n"
        "重庆，地处华夏西南。\n\n"
        "4. 下列说法正确的一项是（2分）\nA.甲 B.乙 C.丙 D.丁\n"
    )
    questions = split_page(text, _Path("x.md"), strategy=get_strategy("chinese"))
    assert [q.group_order for q in questions] == [1, 2, 3, 4]
    q2 = next(q for q in questions if q.group_order == 2)
    assert "甲组同学推荐" in q2.content


def test_ocr_tens_digit_error_is_corrected():
    """OCR 把 23 认成 33（22 之后出现 33，再往后是 24）→ 按 23 处理，
    否则题23 消失、还多出一个 33。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "22. 文章回忆了小时候的一次拍照经历，作者为什么还要写？（2分）\n\n"
        "33. 结合文章内容，说说你对第②段加点词「概念」的理解。（3分）\n\n"
        "24. 作者是否自相矛盾？请简要分析。（4分）\n"
    )
    questions = split_page(text, _Path("x.md"))
    assert [q.group_order for q in questions] == [22, 23, 24]


def test_essay_requirements_are_not_new_questions():
    """作文题后的「要求：1. 文体不限 2. 字数…」不是新题：
    题号回退（24 → 1）一律当上一题续行，否则拆出 4 道没有题干的空题。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "24. 请以「疾风知劲草」为题目写一篇文章。\n\n"
        "要求:\n\n"
        "1. 文体不限(诗歌除外)。\n\n"
        "2. 字数在 600-800 之间。\n\n"
        "3. 文中不要出现真实的人名和校名。\n"
    )
    questions = split_page(text, _Path("x.md"))

    assert [q.group_order for q in questions] == [24]
    assert "字数在 600-800" in questions[0].content


def test_answer_section_without_overall_heading():
    """没有「参考答案」总标题、逐题写「6.答案：…」的卷子也要进答案区，
    否则整段答案会被当题目切出来（和平街一中 2024：38 题、题9 只剩「C（2分）」）。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "9. 下列加点字意思相同的一项是（2分）\nA.甲 B.乙 C.丙 D.丁\n\n"
        "10. 下列翻译正确的一项是（2分）\nA.甲 B.乙 C.丙 D.丁\n\n"
        "6..答案：②直挂云帆济沧海\n\n"
        "9．C （2分）\n\n"
        "10．D （2 分）\n"
    )
    questions = split_page(text, _Path("x.md"))

    assert [q.group_order for q in questions] == [9, 10]
    q9 = next(q for q in questions if q.group_order == 9)
    assert q9.answer.strip().startswith("C")
    assert "D （2 分）" not in q9.content


def test_exam_notice_numbers_do_not_create_duplicates():
    """卷首考试说明「1. 本试卷共12页…」不能占题号：否则真题1 重复，
    入库按 (paper_id, question_no) 互相覆盖（延庆 2025 重复 1-4）。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "1. 本试卷共12页，共五道大题，24个小题，满分100分。考试时间150分钟。\n\n"
        "2. 在试卷和答题纸上准确填写班级、姓名、学号。\n\n"
        "3. 答案一律填写在答题纸、机读卡上，在试卷上作答无效。\n\n"
        "1. 你画出了四处文字，下列说法正确的一项是（2分）\nA.甲 B.乙 C.丙 D.丁\n\n"
        "2. 在文中【甲】【乙】两处填入标点，正确的一项是（2分）\nA.甲 B.乙 C.丙 D.丁\n"
    )
    questions = split_page(text, _Path("x.md"))

    assert [q.group_order for q in questions] == [1, 2]
    assert "你画出了四处文字" in questions[0].content


def test_duplicate_stem_is_skipped_not_renumbered():
    """重复题号跳过，不能顺延：顺延会连锁撞上后面的真实题号，一路膨胀。"""
    from pathlib import Path as _Path

    from question_splitter import split_page

    text = (
        "1. 真题一（2分）\nA.甲 B.乙\n\n"
        "2. 真题二（2分）\nA.甲 B.乙\n\n"
        "2. 重复的题号（2分）\nA.甲 B.乙\n\n"
        "3. 真题三（2分）\nA.甲 B.乙\n"
    )
    questions = split_page(text, _Path("x.md"))

    assert [q.group_order for q in questions] == [1, 2, 3]


def test_is_junk_question_detects_signature_line():
    """卷尾署名被切成一道题（占掉真实题号）要能识别出来。"""
    from question_splitter import RawQuestion, is_junk_question

    q = RawQuestion(group_order=4, group_id=None, content="命题人: 李岩\n覃凌\n审核人：许建荣")
    assert is_junk_question(q) is True


def test_is_junk_question_keeps_short_real_question():
    from question_splitter import RawQuestion, is_junk_question

    q = RawQuestion(group_order=4, group_id=None, content="下列说法正确的是")
    assert is_junk_question(q) is False


def test_junk_numbered_line_does_not_steal_stem_number():
    """卷首「4. 命题人: 李岩」不能占掉真正的第 4 题（否则真 4 题被当重复跳过）。"""
    text = (
        "1. 第一题\n"
        "2. 第二题\n"
        "3. 第三题\n"
        "4. 命题人: 李岩\n"
        "4. 第四题（真）\n"
    )
    result = split_page(text, Path("test.md"))
    assert [q.group_order for q in result] == [1, 2, 3, 4]
    assert result[-1].content.startswith("第四题")


def test_options_label_below_content_without_image_for_a():
    """图在上、名称居中、字母在下的排版，且 A 本身没有配图。

    2026-11-01 人大附题2：旧逻辑把 A 上方所有文字都塞给 A，题干变成空串，
    入库后是一道空白题。现在按空行分段，最后一段归 A、其余归题干。
    """
    from question_splitter import split_options

    body = (
        "图1所示的物品中，通常情况下属于导体的是\n\n"
        "塑料笔杆\n\nA\n\n"
        "![](images/b.jpg)\n绘图橡皮\n\nB\n\n"
        "![](images/c.jpg)\n铅笔芯\n\n图1\n\nC\n\n"
        "![](images/d.jpg)\n胶条\n\nD"
    )
    stem, opts = split_options(body)

    assert stem == "图1所示的物品中，通常情况下属于导体的是"
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]
    assert opts[0]["text"] == "塑料笔杆"
    assert "绘图橡皮" in opts[1]["text"] and "images/b.jpg" in opts[1]["text"]


def test_multi_choice_group_marks_its_questions():
    """大题标题写「多项选择题」→ 这一节的题带 multi_choice 标记（人大附题16-20）。"""
    from question_splitter import split_page

    md = """## 一、单项选择题（共4分）
1. 甲
A. 1
B. 2
C. 3
D. 4
2. 乙
A. 1
B. 2
C. 3
D. 4

## 二、多项选择题（共4分，每小题选项多于一个）
3. 丙
A. 1
B. 2
C. 3
D. 4
4. 丁
A. 1
B. 2
C. 3
D. 4
"""
    qs = split_page(md, Path('卷A.md'))
    flags = {q.group_order: q.multi_choice for q in qs}
    assert flags == {1: False, 2: False, 3: True, 4: True}


# ---- 裸题号（OCR 丢了点）规则级 + LLM 兜底 ----

def _math_strategy():
    return get_strategy("math")


def test_bare_stem_accepted_when_continuous_with_next_stem():
    """`11 在平面直角坐标系…`：题号连续、独立成段、后文有 12 → 规则级认。"""
    md = """# 卷

1. 题一

2. 题二

3 在平面直角坐标系中求坐标

4. 题四
"""
    qs = split_page(md, Path('x.md'), strategy=_math_strategy())
    assert [q.group_order for q in qs] == [1, 2, 3, 4]
    assert qs[2].content.startswith("在平面直角坐标系")


def test_bare_stem_accepted_at_section_end_via_boundary():
    """最后一题裸题号、后文是大题标题：边界条件也算采纳。"""
    md = """# 卷

1. 题一

2 题二后面直接到大题标题

## 二、解答题
"""
    qs = split_page(md, Path('x.md'), strategy=_math_strategy())
    assert [q.group_order for q in qs] == [1, 2]
    assert qs[1].content.startswith("题二后面")


def test_bare_stem_rejected_when_measure_word_follows():
    """`3 个苹果` 不是题 3（量词开头）。"""
    md = """# 卷

1. 题一

2. 题二

3 个苹果分给五个小朋友

3. 真正的题三

4. 题四
"""
    qs = split_page(md, Path('x.md'), strategy=_math_strategy())
    assert [q.group_order for q in qs] == [1, 2, 3, 4]


def test_bare_stem_rejected_when_measure_word_collects_suspect():
    """`3 个苹果...`：题号连续但量词开头 → 规则否决，进 suspects 交 LLM 复核。"""
    md = """# 卷

1. 题一

2. 题二

3 个苹果分给五个小朋友求每人多少

4. 题四
"""
    suspects: list = []
    qs = split_page(md, Path('x.md'), strategy=_math_strategy(), suspects_out=suspects)
    # 量词开头 → 不认；真正的题 3 缺失，最终只有 1、2、4
    assert [q.group_order for q in qs] == [1, 2, 4]
    assert any(s["number"] == 3 for s in suspects)


def test_forced_stem_lines_override_rules():
    """LLM 复核通过的裸题号（forced）第二遍强制当题号，绕过规则级否决。"""
    md = """1. 题一

2 个苹果分给小朋友

3. 题三
"""
    # 第一遍规则会拒「2 个苹果」（量词开头）；带 forced 后第二遍强制当题号
    suspects: list = []
    first = split_page(md, Path('x.md'), strategy=_math_strategy(), suspects_out=suspects)
    assert 2 not in {q.group_order for q in first}
    qs = split_page(md, Path('x.md'), strategy=_math_strategy(), forced_stem_lines={2})
    assert 2 in {q.group_order for q in qs}
    assert qs[1].content.startswith("个苹果分给小朋友")


def test_split_options_image_above_inline_marker():
    """图选项排版「图\\nA.文字\\n图\\nB.文字」：图片在标签上方、标记行内带文字。

    默认分支会把每张图当上方选项的尾部 → off-by-one（题干吃图A、A吃图B…）。
    _shift_images_to_options 检测到此排版时把每张图下移给下方选项。

    事故：2026-11-03 汇文物理卷题1，4 张古代物品图各对应一个选项，原图都被
    挂给了上一个拥有者，入库后题干里多了一张图、D 选项没图。

    注意：文件名用 SHA-256 哈希风格（实际 MinerU 输出），不要用含大写字母+点
    的名字（如 图A.jpg）—— _BARE_INLINE_RE 会把文件名里的 'A.' 误当选项标记。
    """
    content = (
        "如图为我国古代劳动人民发明创造的一些物品，"
        "在通常情况下它们中属于导体的是（ ）\n\n"
        "![](images/a412abfc.jpg)  \n"
        "A. 木制的筷子\n\n"
        "![](images/9f659c97.jpg)  \n"
        "B. 竹制的书简\n\n"
        "![](images/1787d628.jpg)  \n"
        "C. 铜制的编钟\n\n"
        "![](images/8ab2a530.jpg)  \n"
        "D. 陶瓷制的茶具"
    )
    stem, opts = split_options(content)
    # stem 不含选项图
    assert "a412abfc" not in stem
    # 每张图归属正确选项
    assert "a412abfc" in opts[0]["text"] and "9f659c97" not in opts[0]["text"]
    assert "9f659c97" in opts[1]["text"] and "1787d628" not in opts[1]["text"]
    assert "1787d628" in opts[2]["text"] and "8ab2a530" not in opts[2]["text"]
    assert "8ab2a530" in opts[3]["text"]


def test_split_options_keeps_stem_image_when_options_have_no_image():
    """题干配图（stem 有图但选项是纯文字）不应触发图片下移。"""
    content = (
        "某学习小组连接了如图所示电路。\n\n"
        "![](images/题干图.jpg)\n\n"
        "A. 若M接C点，灯泡变暗 B. 若M接B点，灯泡变暗 "
        "C. 连接时滑片应移到右端 D. 连接时滑片应移到左端"
    )
    stem, opts = split_options(content)
    assert "题干图" in stem
    assert not any("题干图" in o["text"] for o in opts)


def test_subquestion_options_not_extracted_as_top_level():
    """小问内的 A-D 不抽成整题选项，留在原文（汇文题19/20）。

    实验/多问题的大题里，A-D 常属于某个小问（「(1)…(选填选项前的字母)A. … B. …」）。
    抽成顶层 options 会让小问丢掉 A-D，而整题 type=short_answer 又不渲染 options
    → 学生看不到选项。判据：行首 (1) 在第一个 A 标记之前。
    """
    content = (
        "小京用图甲所示的电路测量小灯泡的电阻。\n![](images/甲.jpg)\n"
        "(1)产生这种现象的原因可能是____。(选填选项前的字母)"
        "A. 滑动变阻器阻值太大 B. 电压表量程太小 C. 灯泡断路 D. 灯泡短路\n"
        "(2)电流为____A。"
    )
    stem, opts = split_options(content)
    assert opts is None, "小问内的 A-D 不应被抽成整题选项"
    assert "A. 滑动变阻器阻值太大" in stem
    assert "(2)电流为" in stem


def test_top_level_options_before_subquestions_still_split():
    """顶层选项在 (1) 之前 → 仍按整题选项拆（不要误伤正常选择题）。"""
    content = "题干（ ）A. 甲 B. 乙 C. 丙 D. 丁\n(1) 第一小问\n(2) 第二小问"
    stem, opts = split_options(content)
    assert opts is not None and len(opts) == 4
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]


# ---------- 真实卷回归：2025 汇文中学物理卷 题19 / 题20 ----------
# 两题都是「题干 + 多个小问」，其中某个小问是选择题（"选填选项前的字母 A. B. C. D."）。
# 事故：split_options 把某小问的 A-D 抽成整题 options，而整题 type=short_answer
# 不渲染 options → 小问丢了 A-D、学生无法作答。这里用真实原文钉住「不拆」。

# 题19 原文（stem 已被 split_material 切走后的 content）
_HUIWEN_Q19 = (
    "(1)正确连接电路后，闭合开关 S，发现灯泡不亮，电压表示数为零，电流表有示数，"
    "产生这种现象的原因可能是______。(选填选项前的字母)"
    "A. 滑动变阻器的最大阻值太大了 B. 电压表的量程选小了C. 灯泡 L断路 D. 灯泡 L短路\n"
    "(2)排除故障后进行实验，闭合开关 S，调节滑动变阻器的滑片 P，"
    "当电压表示数为 2.4V时，电流表示数如图乙所示，此时通过灯泡的电流为______A，"
    "灯泡 L 的电阻值为______Ω。"
)

# 题20 原文（stem 已被 split_material 切走后的 content；含表格、图2、(3) 被 OCR 成 "( )"）
_HUIWEN_Q20 = (
    "(1)为了保证实验过程中不拆卸电路元件，请你帮助小妍用笔将实物图连接完整。\n"
    "(2)在实验过程中，为了保证实验正确完成，必须要保持______不变。(选填选项前的字母)"
    "A. 电源电压 B. 电阻R的阻值 C. R两端的电压 D. 滑动变阻器的阻值\n"
    "( )开关闭合前，滑动变阻器阻值调至最大，实验中利用滑动变阻器除了可以起到保护电路"
    "的作用外，它的另外一个作用是\n"
    "电阻定律实验器(金属丝长度l，线直径d) 图2\n"
    "<table><tr><td>U/V</td><td>0.5</td><td>1.0</td></tr>"
    "<tr><td>I/A</td><td>0.05</td><td>0.10</td></tr></table>\n"
    "![](images/15f9717f.jpg)\n"
    "(4)该同学分析下表实验数据，发现 ______，由此可得实验结论：\n"
    "(5)该同学又仔细分析图像中坐标原点的含义：电压为 0，电流为 0，电阻______。"
)


def test_huiwen_q19_subquestion_options_stay_inline():
    """题19：小问(1) 的 A-D 不能抽成整题 options（真实原文）。"""
    stem, opts = split_options(_HUIWEN_Q19)
    assert opts is None
    assert "A. 滑动变阻器的最大阻值太大了" in stem
    assert "B. 电压表的量程选小了" in stem
    assert "C. 灯泡 L断路" in stem
    assert "D. 灯泡 L短路" in stem
    assert "(2)排除故障后进行实验" in stem          # 第二个小问没被吞


def test_huiwen_q20_subquestion_options_stay_inline():
    """题20：小问(2) 的 A-D 不能抽走，表格/图/后续小问都要留在原文。"""
    stem, opts = split_options(_HUIWEN_Q20)
    assert opts is None
    assert "A. 电源电压" in stem
    assert "D. 滑动变阻器的阻值" in stem
    assert "<table>" in stem                          # 表格没丢
    assert "(4)该同学分析下表实验数据" in stem         # 后续小问没丢
    assert "(5)该同学又仔细分析图像" in stem


def test_huiwen_q19_material_then_options_pipeline():
    """真实链路：split_material 先把题干切到材料，再 split_options 不应拆小问 A-D。"""
    from subject_strategies.material_split import split_material_rule

    raw = ("小京用图甲所示的电路测量小灯泡的电阻。\n"
           "![](images/fd1f7688.jpg)  \n甲\n![](images/cbdc46bf.jpg)  \n乙\n"
           + _HUIWEN_Q19)
    material, rest = split_material_rule(raw)
    assert material is not None and "小京用图甲" in material   # 题干进材料（既有设计）
    stem, opts = split_options(rest)
    assert opts is None
    assert "A. 滑动变阻器的最大阻值太大了" in stem


def test_answer_section_skips_section_header():
    text = (
        "一、选择题\n"
        "1. 题干一\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "2. 题干二\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "参考答案\n"
        "1. C\n"
        "（二）（共 5 分）\n"
        "2. B\n"
    )
    result = {q.group_order: q for q in split_page(text, Path("test.md"))}
    assert result[1].answer == "C"
    assert result[2].answer == "B"
    assert "（二）" not in result[1].answer


def test_answer_section_skips_page_marker():
    text = (
        "一、选择题\n"
        "1. 题干一\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "2. 题干二\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "参考答案\n"
        "1. C\n"
        "第5页（共8页）\n"
        "2. B\n"
    )
    result = {q.group_order: q for q in split_page(text, Path("test.md"))}
    assert result[1].answer == "C"
    assert result[2].answer == "B"
    assert "第5页" not in result[1].answer


def test_is_answer_structure_line_guards_table_rows():
    assert is_answer_structure_line("（二）（共 5 分）")
    assert is_answer_structure_line("第5页（共8页）")
    assert is_answer_structure_line("共6页")
    assert not is_answer_structure_line("<table><tr><td>第5页（共8页）</td></tr></table>")
    assert not is_answer_structure_line("答案正文")


def test_chinese_answer_alignment_skips_page_marker_and_section_header():
    text = (
        "# 参考答案\n"
        "10.答案：A\n"
        "（二）（共 5 分）\n"
        "第5页（共8页）\n"
        "11.答案：B\n"
    )
    answers = get_strategy("chinese").extract_answers(text, Path("test.md"))
    by_no = {a.no: a for a in answers}
    assert by_no[10].answer == "A"
    assert by_no[11].answer == "B"
    assert "第5页" not in by_no[10].answer
    assert "（二）" not in by_no[10].answer


def test_repeated_group_header_warns(capsys):
    text = (
        "一、选择题\n"
        "1. 题干一\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "一、选择题\n"
        "2. 题干二\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
    )
    result = split_page(text, Path("test.md"))
    assert [q.group_order for q in result] == [1, 2]
    out = capsys.readouterr().out
    assert "重复大题标题" in out
    assert "当前题 1 可能被截断" in out


def test_repeated_part_header_warns(capsys):
    text = (
        "第一部分 选择题\n"
        "1. 题干一\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "第一部分 选择题\n"
        "2. 题干二\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
    )
    result = split_page(text, Path("test.md"))
    assert [q.group_order for q in result] == [1, 2]
    out = capsys.readouterr().out
    assert "重复部分标题" in out
    assert "当前题 1 可能被截断" in out


def test_forward_stem_jump_warns(capsys):
    text = (
        "1. 题干一\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "3. 题干三\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
    )
    result = split_page(text, Path("test.md"))
    assert [q.group_order for q in result] == [1, 3]
    out = capsys.readouterr().out
    assert "题号跳跃 1 处" in out
    assert "1→3" in out
    assert "可能是跨页假题号/OCR 缺题" in out


def test_ocr_tens_correction_does_not_emit_jump_warning(capsys):
    text = (
        "22. 题干二十二\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "33. 题干二十三\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "24. 题干二十四\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
    )
    result = split_page(text, Path("test.md"))
    assert [q.group_order for q in result] == [22, 23, 24]
    out = capsys.readouterr().out
    assert "题号疑似 OCR 错认" in out
    assert "题号跳跃" not in out


def test_answer_keyword_accepts_heading_forms():
    """「# 数学答案」「## 答案」是答案区；作文题「寻找坚守的答案」不是。"""
    assert is_answer_keyword("# 数学答案")
    assert not is_answer_keyword("## 答案")  # 裸标题不认：正文多为加粗答案，解析更脏
    assert is_answer_keyword("# 数学试题答案")
    assert is_answer_keyword("## 语文答案")
    assert not is_answer_keyword("## 寻找坚守的答案")
    assert not is_answer_keyword("3. 试题答案一律填涂或书写在答题卡上")


def test_answer_table_under_math_heading():
    """35中 2026 期中实测：答案区标题是「# 数学答案」，答案在 table 里。"""
    text = (
        "1. 题干一\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "2. 题干二\nA. 甲\nB. 乙\nC. 丙\nD. 丁\n"
        "# 数学答案\n"
        "<table><tr><td>题号</td><td>1</td><td>2</td></tr>"
        "<tr><td>答案</td><td>D</td><td>A</td></tr></table>\n"
    )
    result = {q.group_order: q for q in split_page(text, Path("t.md"))}
    assert result[1].answer.strip() == "D"
    assert result[2].answer.strip() == "A"


# 纯图选项 + D 标签被 MinerU 丢掉（35中 2026 期中题1）


def test_image_options_missing_d_label():
    content = (
        "下列剪纸图形中，既是轴对称图形又是中心对称图形的是()\n"
        "A.\n![](images/a.jpg)\n"
        "B.\n![](images/b.jpg)\n"
        "C.\n![](images/c.jpg)\n![](images/d.jpg)"
    )
    stem, opts = split_options(content)
    assert "下列剪纸图形" in stem
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]
    assert opts[0]["text"] == "![](images/a.jpg)"
    assert opts[3]["text"] == "![](images/d.jpg)"


def test_image_options_three_images_no_d():
    """C 段只有 1 张图（共 3 张）：不知道 D 在哪，不能猜。"""
    content = (
        "题干\nA.\n![](images/a.jpg)\nB.\n![](images/b.jpg)\nC.\n![](images/c.jpg)"
    )
    assert split_options(content)[1] is None


def test_text_options_with_trailing_image_not_treated_as_image_options():
    """文字选项 + 题干配图：不能把最后那张图当成 D（35中题8 就是这种缺 D）。"""
    content = "题干\nA. 1    B. 2    C. 3\n![](images/fig.jpg)"
    assert split_options(content)[1] is None


def test_split_options_digits_glued_to_next_label():
    """MinerU 栅格化后选项间空格丢失（`-2C.1`、`-2D.1` 数字紧贴字母），
    严格正则的负向前瞻会把 C/D 挡掉。兜底须凑齐连续 ABCD 拆出 4 项（海淀数学(9) 题1）。"""
    content = (
        "一元二次方程 $x^{2} - x - 2 = 0$ 的二次项系数、一次项系数和常数项分别是"
        "A.0，1，2 B.0，-1，-2C.1，1，2D.1，-1，-2"
    )
    stem, opts = split_options(content)
    assert "分别是" in stem and "A." not in stem
    assert [o["label"] for o in opts] == ["A", "B", "C", "D"]
    assert opts[2]["text"] == "1，1，2" and opts[3]["text"] == "1，-1，-2"


def test_split_options_loose_fallback_ignores_lone_label():
    """兜底必须凑齐连续 ABCD：孤立 '1A.'（题号）不能当选项。"""
    stem, opts = split_options("1A. 这是第一题的题干文字，后面没有别的选项标记")
    assert opts is None


def test_split_options_loose_fallback_ignores_image_name():
    """图片名 '图A.jpg' 里的 'A.' 不能当选项（即便走宽松兜底也凑不齐四个）。"""
    content = "![](images/图A.jpg)\n这是一段题干文字"
    stem, opts = split_options(content)
    assert opts is None


POST_STEM_MATERIAL_PAPER = r"""## （二）阅读《游山西村》，完成 11-12 题。（共 6分）

## 游山西村

陆游

莫笑农家腊酒浑，丰年留客足鸡豚。山重水复疑无路，柳暗花明又一村。箫鼓追随春社近，衣冠简朴古风存。从今若许闲乘月，拄杖无时夜叩门。

11.根据你的理解，在下面横线上填写恰当的内容。（2分）

诗作开篇渲染了丰收之年的气象，一个“\_\_①\_\_”字描述了农家待客的盛情。

12.在记游抒情的古诗词中，诗人常通过所见来抒发所感。结合本诗画线句与《行香子》下片的相关句子，说说诗人是如何描绘农家风情画卷来抒发情感的。（4分）

## 行香子

## 秦观

树绕村庄，水满陂塘<sup>①</sup>。倚东风，豪兴徜徉<sup>②</sup>。小园几许<sup>③</sup>，收尽春光。有桃花红，李花白，菜花黄。 远远围墙，隐隐茅堂。飏<sup>④</sup>青旗<sup>⑤</sup>，流水桥旁。偶然乘兴，步过东冈。正莺儿啼，燕儿舞，蝶儿忙。

注：①〔陂(bēi)塘〕池塘。②〔徜徉〕闲游，安闲自在地步行。③〔几许〕多少，这里表示园子不大。④〔飏(yáng)〕飞扬，飘扬。⑤〔青旗〕酒店门口挂的青色酒榥。

## （三）阅读两篇文言文节选，完成 13-15 题。（共 8 分）

## （一）
太行、王屋二山，方七百里，高万仞，本在冀州之南。

13. “方七百里”中的“方”与下列词语中加点的“方”，意思相同的一项是(2分)
A. 甲
B. 乙
C. 丙
D. 丁
"""


def test_post_stem_material_attaches_to_citing_question():
    """海淀 202507 模拟二真题：题后《行香子》必须挂到引用它的题12。

    题前《游山西村》仍归本节共享材料（Q11/Q12），题后的《行香子》只归 Q12，
    不能漏掉、不能挂给 Q11/Q13、不能混进题干，也不能跨过下一节标题。
    """
    questions = split_page(
        POST_STEM_MATERIAL_PAPER, Path("x.md"), strategy=get_strategy("chinese"))
    q = {x.group_order: x for x in questions}

    assert "游山西村" in q[11].material_text
    assert "行香子" not in q[11].material_text

    assert "游山西村" in q[12].material_text
    assert "行香子" in q[12].material_text
    assert "秦观" in q[12].material_text
    assert "注：" in q[12].material_text
    assert "树绕村庄" not in q[12].content
    assert q[12].material_text.index("游山西村") < q[12].material_text.index("行香子")
    # 标注看到的是合并视图；发布用的 base 仍是原来的共享文章
    assert "游山西村" in q[12].post_material_base
    assert "行香子" not in q[12].post_material_base

    assert "太行" in q[13].material_text
    assert "行香子" not in q[13].material_text


# ---------- 答案区题号/答案形态（2026 东城、北京中学实测） ----------

def test_compact_choice_answer_key_assigns_by_position():
    """答案区裸字母串 'B C A D' 按位置对应 Q1–Q4。"""
    from pathlib import Path as _Path
    from question_splitter import split_page

    text = (
        "1. 下列图形是轴对称图形的是（ ）\nA.甲 B.乙 C.丙 D.丁\n\n"
        "2. 下列实数最小的是（ ）\nA.甲 B.乙 C.丙 D.丁\n\n"
        "3. 下列计算正确的是（ ）\nA.甲 B.乙 C.丙 D.丁\n\n"
        "4. 下列结论正确的是（ ）\nA.甲 B.乙 C.丙 D.丁\n\n"
        "# 参考答案\n\n## 一、选择题\n\nB C A D\n"
    )
    qs = split_page(text, _Path("x.md"))
    assert [q.answer for q in qs] == ["B", "C", "A", "D"]


def test_bare_answer_stem_line_starts_new_answer():
    """答案区题号独占一行（'19.'）时，正文另起一行也算该题答案。"""
    from pathlib import Path as _Path
    from question_splitter import split_page

    text = (
        "18. 已知 a 的值，求代数式的值。\n\n"
        "19. 画出函数图象并写出取值范围。\n\n"
        "# 参考答案\n\n"
        "18. 解：代入得 7。\n\n"
        "19.\n\n"
        "（1）图略\n"
        "(2) y 的取值范围\n"
    )
    qs = split_page(text, _Path("x.md"))
    by_no = {q.group_order: q.answer for q in qs}
    assert by_no[18] == "代入得 7。"
    assert "图略" in by_no[19] and "19." not in by_no[18]


def test_inline_fill_blank_answers_split_bare_question_numbers():
    """同一行填空题答案混用带点与裸题号时，必须按连续题号逐题切开。

    顺义 2025 数学期末第 9–16 题答案写在同一行，其中 9/10/13/16 没有点号。
    旧规则只认 `11.` 这类标记：9/10/13 全空，16 的答案被并进 15。
    """
    from pathlib import Path as _Path
    from question_splitter import split_page

    stems = "\n\n".join(f"{n}. 第 {n} 题" for n in range(1, 17))
    text = (
        stems
        + "\n\n# 参考答案\n\n"
        "<table><tr><td>题号</td><td>1</td><td>2</td><td>3</td>"
        "<td>4</td><td>5</td><td>6</td><td>7</td><td>8</td></tr>"
        "<tr><td>答案</td><td>A</td><td>B</td><td>A</td><td>C</td>"
        "<td>B</td><td>D</td><td>C</td><td>C</td></tr></table>\n\n"
        "9 $x { \\neq } 5$ 10 $y = - x ^ { 2 } + 2$ （答案不唯一）； "
        "11．0； 12．20；13 $\\frac { \\sqrt { 5 } } { 5 }$ ； "
        "14． $\\frac 1 3$ ； 15．②③； 16 $b { \\geqslant } 2$\n"
    )
    qs = split_page(text, _Path("x.md"))
    by_no = {q.group_order: q.answer for q in qs}

    assert by_no[9] == "$x { \\neq } 5$"
    assert by_no[10] == "$y = - x ^ { 2 } + 2$ （答案不唯一）；"
    assert by_no[11] == "0；"
    assert by_no[12] == "20；"
    assert by_no[13] == "$\\frac { \\sqrt { 5 } } { 5 }$ ；"
    assert by_no[14] == "$\\frac 1 3$ ；"
    assert by_no[15] == "②③；"
    assert by_no[16] == "$b { \\geqslant } 2$"


def test_glued_next_answer_number_splits_from_previous_answer():
    """上一题答案行尾粘着下一题的「26.解：」时，后续行必须归第 26 题。

    顺义 2025 数学卷第 25 题答案以「6 分26.解：」直接接第 26 题，
    第 26 题解析又延续多行；旧状态机把整段都写进第 25 题，第 26 题留空。
    """
    from pathlib import Path as _Path
    from question_splitter import split_page

    text = (
        "25. 第 25 题\n\n26. 第 26 题\n\n27. 第 27 题\n\n"
        "# 参考答案\n\n"
        "25.（1）证明：答案甲。 6 分26.解： (1) $x = b$\n"
        "方法二：综上可得 $b < 0$。 6 分\n\n"
        "27．解：答案丙。\n"
    )
    qs = split_page(text, _Path("x.md"))
    by_no = {q.group_order: q.answer for q in qs}

    assert by_no[25] == "（1）证明：答案甲。 6 分"
    assert by_no[26] == "(1) $x = b$\n方法二：综上可得 $b < 0$。 6 分"
    assert by_no[27] == "答案丙。"


def test_glued_answer_number_before_subquestion_splits():
    """下一题粘在行尾时也可能是 `24．（1）证明`，不要求标记后紧跟冒号。"""
    from pathlib import Path as _Path
    from question_splitter import split_page

    text = (
        "23. 第 23 题\n\n24. 第 24 题\n\n25. 第 25 题\n\n"
        "# 参考答案\n\n"
        "23. 解：答案为 129.2m.24．（1）证明：连接 OA。\n"
        "（2）解：答案为 6。\n\n"
        "25．解：下一题答案。\n"
    )
    qs = split_page(text, _Path("x.md"))
    by_no = {q.group_order: q.answer for q in qs}

    assert by_no[23] == "答案为 129.2m."
    assert by_no[24] == "（1）证明：连接 OA。\n（2）解：答案为 6。"
    assert by_no[25] == "下一题答案。"


def test_score_suffix_before_next_answer_starts_new_question():
    """OCR 连下一题题号也丢了时，前题 `6分解：（1）` 仍可恢复下一连续题。"""
    from pathlib import Path as _Path
    from question_splitter import split_page

    text = (
        "25. 第 25 题\n\n26. 第 26 题\n\n27. 第 27 题\n\n"
        "# 参考答案\n\n"
        "25. 解：由题意可得结论。……6分解：（1）抛物线对称轴为 x=1。\n"
        "（2）最终范围为 a=5。\n\n"
        "27．解：答案丙。\n"
    )
    qs = split_page(text, _Path("x.md"))
    by_no = {q.group_order: q.answer for q in qs}

    assert by_no[25] == "由题意可得结论。……6分"
    assert by_no[26] == "（1）抛物线对称轴为 x=1。\n（2）最终范围为 a=5。"
    assert by_no[27] == "答案丙。"


def test_second_answer_block_does_not_pollute_last_question():
    """第一套答案到 Q3 后，第二套从 1 重写的详解不得拼进 Q3 或重复写 Q1。"""
    from pathlib import Path as _Path
    from question_splitter import split_page

    text = (
        "1. 题一\nA.甲 B.乙 C.丙 D.丁\n\n"
        "2. 题二\nA.甲 B.乙 C.丙 D.丁\n\n"
        "3. 题三\nA.甲 B.乙 C.丙 D.丁\n\n"
        "# 参考答案\n\nB C A\n\n"
        "1. 答案：B\n\n解析：第一题说明。\n\n"
        "3. 答案：A\n\n解析：第三题说明。\n"
    )
    qs = split_page(text, _Path("x.md"))
    assert [q.answer for q in qs] == ["B", "C", "A"]


def test_answer_section_score_detail_is_not_new_question():
    """答案区回退的小题号（作文评分细则）仍当上一题续行，不新建题。"""
    from pathlib import Path as _Path
    from question_splitter import split_page

    text = (
        "24. 请以「疾风知劲草」为题写一篇文章。\n\n"
        "# 参考答案\n\n"
        "24. 略\n\n"
        "1. 字数不足 600 字扣 2 分。\n\n"
        "2. 错别字每 3 个扣 1 分。\n"
    )
    qs = split_page(text, _Path("x.md"))
    assert [q.group_order for q in qs] == [24]
    assert "字数不足 600 字" in qs[0].answer


MIYUN_BLOCK_PAPER = """9. 第 9 题

10. 第 10 题

11. 第 11 题

12. 第 12 题

13. 第 13 题

14. 第 14 题

15. 第 15 题

16. 第 16 题

# 参考答案

二、填空题(本题共 16分，每小题 2分)9. (-1,-2) 10.x1=4，x2=-4 11. <

12.2（本题答案不唯一） $1 3 . 2(1+x)^2=5.8$ 14. $\\sqrt{3}$
15. $20^\\circ$ 16. ① 2 ②1 ${ \\leqslant } m { \\leqslant } 4$
"""


def test_split_page_result_recovers_miyun_9_to_13():
    from question_splitter import split_page_result
    from subject_strategies import get_strategy

    result = split_page_result(
        MIYUN_BLOCK_PAPER,
        Path("x.md"),
        strategy=get_strategy("math"),
    )
    by_no = {question.group_order: question.answer for question in result.questions}

    assert by_no[9] == "(-1,-2)"
    assert by_no[10] == "x1=4，x2=-4"
    assert by_no[11] == "<"
    assert by_no[12] == "2（本题答案不唯一）"
    assert by_no[13] == "2(1+x)^2=5.8"
    assert result.answer_result is not None


def test_split_page_wrapper_keeps_list_contract():
    from question_splitter import split_page
    from subject_strategies import get_strategy

    questions = split_page(
        MIYUN_BLOCK_PAPER,
        Path("x.md"),
        strategy=get_strategy("math"),
    )
    assert isinstance(questions, list)
    assert questions[0].group_order == 9


# ---- Task 6: 第二遍切题 forced 优先级 / gap suppression ----

def test_forced_map_bypasses_end_of_paper_small_number_merge():
    md = """20. 第二十题

2. 该行最终题号是第二十一题

22. 第二十二题
"""
    lines = md.split("\n")
    forced_line = lines.index("2. 该行最终题号是第二十一题")
    qs = split_page(
        md,
        Path("x.md"),
        strategy=_math_strategy(),
        forced_stem_map={forced_line: (21, "main", "dropped_tens")},
    )
    assert [q.group_order for q in qs] == [20, 21, 22]
    assert qs[1].content.startswith("该行最终题号")


def test_suppressed_gap_range_is_not_appended_to_previous_question():
    md = """1. 第一题正文

26. 属于未确认 gap 的正文

27. 第二十七题
"""
    lines = md.split("\n")
    gap_line = lines.index("26. 属于未确认 gap 的正文")
    qs = split_page(
        md,
        Path("x.md"),
        strategy=_math_strategy(),
        suppressed_ranges=[(gap_line, gap_line)],
    )
    assert [q.group_order for q in qs] == [1, 27]
    assert "属于未确认 gap" not in qs[0].content


def test_split_page_result_carries_stem_chain_result():
    from question_splitter import split_page_result

    marker = object()
    result = split_page_result(
        "1. 第一题正文",
        Path("x.md"),
        strategy=_math_strategy(),
        stem_chain_result=marker,
    )
    assert result.stem_chain_result is marker


def test_inline_glued_is_controlled_by_forced_map_when_map_is_supplied():
    md = """1. 第一题正文。2. 第二题正文

3. 第三题正文
"""
    line_no = 0
    qs = split_page(
        md,
        Path("x.md"),
        strategy=_math_strategy(),
        forced_stem_map={line_no: (1, "main", "exact")},
    )
    assert [q.group_order for q in qs] == [1, 3]
    assert "2. 第二题正文" in qs[0].content


def test_85434_25_16_requires_chain_while_11_4_answer_guard_remains():
    stem_md = """24. 第二十四题题干

25.16 世纪中叶，我国发明了一种新式火箭。

(1) 若火箭第二级的引发点高度为 3.6km，求 a, b 的值。

26. 第二十六题题干

# 参考答案

24. 第二十四题答案

25.【答案】(1) ① a = -1/15 ; ② 8.4 km

【解答】解得 $x = 11.4$

11.4 - 3 = 8.4 (km)

∴这两个位置之间的距离 8.4km.

26. 第二十六题答案
"""
    from question_extract import _split_paper_questions

    split_result, _issues = _split_paper_questions(
        stem_md,
        Path("85434.md"),
        _math_strategy(),
        None,
        False,
    )
    qs = {q.group_order: q for q in split_result.questions}
    assert sorted(qs) == [24, 25, 26]
    assert "16 世纪中叶" not in qs[24].content
    assert qs[25].content.startswith("16 世纪中叶")
    assert qs[25].answer == "(1) ① a = -1/15 ; ② 8.4 km"
    assert "11.4 - 3 = 8.4" in qs[25].explanation
    assert "11.4 - 3 = 8.4" not in qs[24].answer


def test_split_page_result_distributes_answer_sections():
    from pathlib import Path
    from question_splitter import split_page_result
    from subject_strategies import get_strategy

    text = """1. 已知函数

2. 求值

# 参考答案

1. 【答案】C
【分析】先观察图象。
【详解】所以选 C。

2. B
"""
    result = split_page_result(
        text,
        Path("数学/初中/first/2025/test.md"),
        strategy=get_strategy("math"),
    )
    q1 = next(q for q in result.questions if q.group_order == 1)
    assert q1.answer == "C"
    assert q1.approach == "先观察图象。"
    assert q1.explanation == "所以选 C。"


# ---------- split_options：全角句点分隔 / OCR 丢选项字母 ----------


def test_split_options_accepts_fullwidth_period_separator():
    """MinerU 常见 `A．… B．…`：全角句点（U+FF0E）本来就是合法分隔符。"""
    content = "下列说法正确的是 A．甲 B．乙 C．丙 D．丁"
    stem, opts = split_options(content)
    assert stem == "下列说法正确的是"
    assert [opt["label"] for opt in opts] == ["A", "B", "C", "D"]
    assert [opt["text"] for opt in opts] == ["甲", "乙", "丙", "丁"]


def test_split_options_repairs_missing_middle_label_from_orphan_dot():
    """OCR 丢掉 C 字母、只剩 `．`（石景山 2024 物理 Q13 真实格式）。

    显式 A/B/D 之间只有一个正文边界的全角句点 → 补成 C，不能让整题选项丢失。
    """
    content = (
        "下列说法正确的是( )"
        "A．只有电子定向移动能形成电流"
        "B．电压使电荷定向移动形成电流"
        "．通过导体的电流为零时，导体的电阻也为零"
        "D．金属导体中电流的方向与自由电子定向移动的方向相反"
    )
    _, opts = split_options(content)
    assert [opt["label"] for opt in opts] == ["A", "B", "C", "D"]
    assert opts[2]["text"].startswith("通过导体的电流为零")


def test_split_options_repairs_missing_trailing_label_from_orphan_dot():
    """OCR 丢掉 D 字母、只剩 `．`（海淀 2024 物理 Q9 真实格式）。"""
    content = (
        "关于诗中所说的“磁针石”，下列说法正确的是"
        "A．磁针石只有一个磁极"
        "B．磁针石“指南方”，是由于受到地磁场的作用"
        "C．磁针石静止时，其 S极指向地理北极附近"
        "．磁针石周围存在无数条磁感线"
    )
    _, opts = split_options(content)
    assert [opt["label"] for opt in opts] == ["A", "B", "C", "D"]
    assert opts[3]["text"] == "磁针石周围存在无数条磁感线"


def test_split_options_does_not_guess_when_orphan_dot_not_unique():
    """一个缺口里出现两个全角句点 → 无法判断哪个是选项边界，不拆。"""
    content = "题干A．甲B．乙．丙．丁D．戊"
    _, opts = split_options(content)
    assert opts is None


def test_split_options_does_not_turn_sentence_dot_into_option():
    """只有一个短片段 + 尾句点：不足以当第四项，不硬补 D。"""
    content = "题干A．甲甲甲甲B．乙乙乙乙C．丙丙丙丙．短"
    _, opts = split_options(content)
    assert opts is None


# ---- 一题一解析（汇编解析版）----

def test_inline_solution_split_from_stem_and_bound_by_number():
    text = """## 1. 2026 海淀 几综
如图，在三角形中。
(1) 求证：AB=AC。
【解析】(1) 证明：因为 AB=AC。
延长 BO 交 AC 于点 D。
【方法一】构造全等
因为 …… 所以 ……
## 2. 2026 西城 几综
如图，在正方形中。
(1) 求证：AE=CF。
【解析】证明：因为 AE=CF。
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    assert [q.group_order for q in result.questions] == [1, 2]
    q1, q2 = result.questions

    assert "【解析】" not in q1.content
    assert "延长 BO" not in q1.content
    assert "延长 BO" in q1.approach
    assert "【方法一】" in q1.approach
    assert q1.answer == ""

    assert "【解析】" not in q2.content
    assert "AE=CF" in q2.approach
    assert result.answer_result is not None
    assert len(result.answer_result.fragments) == 2


def test_inline_solution_heading_glued_to_question_line():
    text = """1. 在三角形中，(2) 直接写出 α 的取值范围【解析】(1) 证明：略。
2. 下一题。
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    q1, q2 = result.questions
    assert q1.content.endswith("直接写出 α 的取值范围")
    assert "【解析】" not in q1.content
    assert q1.approach.startswith("(1) 证明")
    assert q2.content.startswith("下一题")


def test_inline_solution_missing_question_reports_answer_missing():
    text = """1. 第一题
【解析】第一题解析
2. 第二题没有解析
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    assert result.questions[0].approach == "第一题解析"
    assert result.questions[1].approach == ""
    missing = [
        issue.question_no
        for issue in result.answer_result.issues
        if issue.code == "answer_missing"
    ]
    assert missing == [2]


def test_inline_solution_stops_at_assembly_section_header():
    text = """1. 第一题
【解析】第一题解析
# 2.新题（难度不大）

3. 第三题
【解析】第三题解析
"""
    result = split_page_result(text, Path("x.md"), strategy=get_strategy("math"))
    by_no = {q.group_order: q for q in result.questions}
    assert "新题" not in (by_no[1].approach or "")
    assert "第三题" not in (by_no[1].approach or "")
    assert by_no[3].approach == "第三题解析"


def test_material_numbered_paragraphs_before_first_stem_kept():
    """文章正文的 (1)(2)… 是段号不是小问号：题号出现前材料区的段落要进共享材料。

    顺义 2026 语文 Q20-23《黄河的味道》实测：9 个 (N) 形态段落全被 is_sub_stem
    分支丢弃，共享材料被剥得只剩标题和「（取材于…）」两行。
    """
    text = (
        "## 四、现代文阅读（共 16 分）\n"
        "19. 上一题题干\n"
        "\n"
        "## 黄河的味道\n"
        "\n"
        "(1)站在壶口瀑布前,黄土在水花里翻滚成金黄绸布。\n"
        "\n"
        "(2)黄河支脉指引我们走近村庄,羊群如云朵撒满山冈。\n"
        "\n"
        "(取材于《光明日报》胡奂美同名文章)\n"
        "\n"
        "20. 本文以作者在黄河沿线的探寻为线索,根据提示完成表格。(2 分)\n"
        "21. 文章第(2)段画线句的描写生动传神,请分析其表达效果。(3分)\n"
    )
    result = split_page(text, Path("test.md"), strategy=get_strategy("chinese"))
    by_order = {q.group_order: q for q in result}
    assert "站在壶口瀑布前" in by_order[20].material_text
    assert "黄河支脉指引我们走近村庄" in by_order[20].material_text
    assert "取材于《光明日报》胡奂美同名文章" in by_order[20].material_text
    assert "黄河的味道" in by_order[20].material_text
    assert by_order[21].material_text == by_order[20].material_text
    # 材料不能混进题干
    assert "站在壶口瀑布前" not in by_order[20].content


def test_sub_stem_line_dropped_in_stem_scope_warns(capsys):
    """attach 学科里小问形态行无处归属被丢弃时，必须 WARN，不许静默。"""
    text = (
        "## 四、现代文阅读（共 10 分）\n"
        "19. 上一题题干\n"
        "## 第二部分 非选择题\n"
        "(1)孤儿小问形态行\n"
        "20. 下一题题干\n"
    )
    result = split_page(text, Path("test.md"), strategy=get_strategy("chinese"))
    by_order = {q.group_order: q for q in result}
    assert 20 in by_order
    out = capsys.readouterr().out
    assert "WARN" in out and "孤儿小问形态行" in out
