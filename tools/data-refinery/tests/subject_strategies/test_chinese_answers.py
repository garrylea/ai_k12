"""语文答案提取单测（纯函数，不连库、不调 LLM）。

2026-10-30 答案提取并入 `subject_strategies/chinese.py` 时从旧的答案提取测试
文件迁来，一律经 `get_strategy("chinese")` 入口调用。
"""

from pathlib import Path

from subject_strategies import get_strategy
from subject_strategies.types import ExtractedAnswer


def _case(text: str) -> list[ExtractedAnswer]:
    return get_strategy("chinese").extract_answers(
        text, Path("语文/初中/second/2025/卷-试卷.md"))


SAMPLE = """# 2025 海淀 初三 模拟二

## 一、基础·运用（共 4分）

1.小组成员请你确认文段中加点词语的读音。
2.请根据语境作出解释。

## 二、古诗文阅读（共 6分）

3.默写。

# 参考答案

## 一、基础·运用（共 4 分）

1．C（2 分）

2．示例：集知识性、创新性、趣味性于一体的科技盛会。（共 2分。根据语境，1分；合理解释，1分。有其他答法，视其合理程度给分）

## 二、古诗文阅读（共 6 分）

（一）（共 2 分）

3．益慕圣贤之道（1分。有错该空不得分）

（二）（共 4 分）

4．示例：晴川历历汉阳树 芳草萋萋鹦鹉洲（2分。共 2空，每空 1分）

## 五、写作（40 分）

## 5．评分参考

说明：1. 字数不足 600字，每少 50字扣 1分，最多扣 3分。

2.作文中如出现所在学校的校名或师生姓名，从总得分中扣 4分。
"""


def test_extract_basic_alignment_and_clean_answer():
    answers = {a.no: a for a in _case(SAMPLE)}
    assert sorted(answers) == [1, 2, 3, 4, 5]
    # 选择题：答案只留字母，纯分值不进解析（避免「（2 分）」噪声）
    assert answers[1].answer == "C"
    assert answers[1].explanation == ""
    # 示例答案：保留正文，评分说明进解析
    assert answers[2].answer.startswith("示例：集知识性")
    assert "给分" in answers[2].explanation
    # 填空：剥离「（1分。有错该空不得分）」
    assert answers[3].answer == "益慕圣贤之道"
    assert "不得分" in answers[3].explanation


def test_fullwidth_dot_question_numbers():
    answers = {a.no: a for a in _case(SAMPLE)}
    assert answers[4].answer.startswith("示例：晴川历历汉阳树")


def test_group_and_section_headers_not_in_answers():
    answers = {a.no: a for a in _case(SAMPLE)}
    joined = "\n".join(a.answer for a in answers.values())
    assert "基础·运用" not in joined
    assert "古诗文阅读" not in joined
    assert "（一）" not in joined


def test_regressing_number_in_answer_is_continuation_not_new_block():
    """作文评分细则「1. 字数不足…」是回退编号，不能串到第 1 题。"""
    answers = {a.no: a for a in _case(SAMPLE)}
    assert "字数不足" not in answers[1].answer
    assert "字数不足" in answers[5].answer
    assert "校名" in answers[5].answer


def test_sparse_missing_answer_records_issue_and_stays_empty():
    text = """# 卷

1. 第一题
2. 第二题

# 参考答案

1．A

3．C
"""
    answers = _case(text)
    by_no = {a.no: a for a in answers}
    # 没有第 2 题答案：不猜、不凭空造，只留空并记 issue
    assert by_no[1].answer == "A"
    assert by_no[3].answer == "C"
    # 未对齐的题不出现（由 CLI 与题库题号比对发现缺口）
    assert 2 not in by_no


def test_no_answer_section_returns_issue():
    answers = _case("# 卷\n\n1. 第一题\n2. 第二题\n")
    assert len(answers) == 1
    assert answers[0].no == 0
    assert "未找到参考答案段" in answers[0].issues[0]


def test_blank_answer_section_item_records_issue():
    # 光秃题号行「1．」：题号在、答案缺失 -> 留空 + issue，绝不猜
    text = (
        "# 卷\n\n1. 第一题\n\n# 参考答案\n\n"
        "1．\n2．B\n"
    )
    answers = {a.no: a for a in _case(text)}
    assert 1 in answers
    assert answers[1].answer == ""
    assert answers[1].issues
    assert answers[2].answer == "B"


def test_markdown_heading_question_number():
    """『## 27．评分参考』的 markdown 标题前缀不影响题号识别。"""
    text = """# 卷

1. 第一题

# 参考答案

1．A

## 2．评分参考

评分细则正文
"""
    answers = {a.no: a for a in _case(text)}
    assert answers[2].answer.startswith("评分参考")


def test_inline_multi_number_answer_lines():
    """答案 PDF 把多题答案粘在一行（八中 2026 期中语文答案实测）：
    `1.… 2.A`、`…4.D5.A6.D`、`(三)…12.A13.A14.①…`、`(一)…16.B17.A`。

    `(三)/(一)` 开头的行原本会被小节标题规则整行跳过（丢 12-14、16-17），
    行首题号又会把同行后面的题吞进同一块（题1 尾部粘「2.A」）。两种都要修好。
    """
    text = """# 卷

# 参考答案

1.书写：略（正楷书写，无错字、工整即可得分） 2.A

3.“典”指遵从学习前人的法度规范；“则”指可以流传后世的范式准则。4.D5.A6.D

(三)《醉翁亭记》12-14 题（7 分）12.A13.A14.①鱼鸟共乐 ②观听无邪 ③与民同乐

(一)非连续性文本 16-18 题（7 分）16.B17.A
"""
    answers = {a.no: a for a in _case(text)}
    assert sorted(answers) == [1, 2, 3, 4, 5, 6, 12, 13, 14, 16, 17]
    assert answers[1].answer.startswith("书写：略")
    assert "2.A" not in answers[1].answer
    assert answers[2].answer == "A"
    assert answers[3].answer.startswith("“典”指")
    assert "4.D5.A6.D" not in answers[3].answer
    assert answers[4].answer == "D"
    assert answers[5].answer == "A"
    assert answers[6].answer == "D"
    assert answers[12].answer == "A"
    assert answers[13].answer == "A"
    assert answers[14].answer.startswith("①鱼鸟共乐")
    assert answers[16].answer == "B"
    assert answers[17].answer == "A"
    joined = "\n".join(a.answer for a in answers.values())
    assert "12-14" not in joined and "16-18" not in joined and "7 分" not in joined


def test_inline_split_keeps_regressing_number_as_continuation():
    """行内拆分不能误伤回退编号：评分细则里的「1.… 2.…」仍是上一题续行。"""
    text = SAMPLE.replace(
        "说明：1. 字数不足 600字，每少 50字扣 1分，最多扣 3分。",
        "说明：1. 字数不足 600字，每少 50字扣 1分，最多扣 3分。 2.另一处扣 2分。",
    )
    answers = {a.no: a for a in _case(text)}
    assert sorted(answers) == [1, 2, 3, 4, 5]
    assert "字数不足" in answers[5].answer
    assert "另一处" in answers[5].answer


def test_subject_codes_shared_mapping():
    """publish/extract/答案提取共用一份学科映射（subject_codes）。"""
    from subject_codes import SUBJECT_NAME_TO_CODE, subject_code_for_path

    assert SUBJECT_NAME_TO_CODE["语文"] == "chinese"
    assert subject_code_for_path(Path("语文/初中/second/2025/x-试卷")) == "chinese"
    assert subject_code_for_path(Path("化学/初中/second/2025/x-试卷")) == "chemistry"
    # 识别不出回退 math（历史资产路径兼容），不会把语文误判成数学之外的值
    assert subject_code_for_path(Path("音乐/初中/second/2025/x-试卷")) == "math"
    # 答案提取显式传 default="" —— 未知学科目录返回空串、由 get_strategy 报错
    # （绝不能猜成 math：答案写错学科比提取失败更危险）
    assert subject_code_for_path(Path("音乐/初中/second/2025/x-试卷"), default="") == ""


def test_scoring_table_moved_to_explanation():
    """作文题的评分表整体进解析，答案只留标题。"""
    text = (
        "# 卷\n\n1. 第一题\n\n# 参考答案\n\n"
        "1．评分参考\n"
        "<table><tr><td>项目等级</td><td>内容(36分)</td></tr></table>\n"
        "说明：1. 字数不足 600字，每少 50字扣 1分。\n"
    )
    answers = {a.no: a for a in _case(text)}
    assert answers[1].answer == "评分参考"
    assert "<table" in answers[1].explanation
    assert "字数不足" in answers[1].explanation


def test_inline_answer_prefix_is_stripped():
    """答案 PDF 常见行内写法 `1.答案：略` / `6.答案示例：…`：
    「答案：」是标记不是正文，写入 questions.answer 前剥掉。

    回归：海淀九年级语文期中 2026 的答案 md 是 `N.答案：X（2 分）` 单行格式，
    不剥前缀会把「答案：」一起入库，前端直接显示「答案：答案：D」。
    """
    text = """# 卷

1. 第一题
2. 第二题
3. 第三题

# 语文试卷答案及评分参考

1.答案：略（1 分）

2.答案：D（2 分）

3.答案示例：集知识性、创新性、趣味性于一体。（2分。有其他答法，视其合理程度给分）
"""
    answers = {a.no: a for a in _case(text)}
    assert answers[1].answer == "略"
    assert answers[2].answer == "D"
    assert answers[3].answer.startswith("集知识性")
    assert "答案" not in answers[3].answer


def test_markdown_section_heading_not_appended_to_previous_answer():
    """不带数字序号的小节标题（'## 名著阅读（5分）'）不能拼进上一题答案。

    回归：海淀 2026 九年级语文期中答案，题15 末尾被拼上「名著阅读」（前端
    答案解析里会多出一行莫名的小节名）。
    """
    text = """# 卷

1. 第一题

# 参考答案

15.答案：
①甲
②乙

## 名著阅读（5分）

16.答案示例：简·爱离开桑菲尔德庄园。
"""
    answers = {a.no: a for a in _case(text)}
    assert answers[15].answer == "①甲\n②乙"
    assert "名著阅读" not in answers[15].answer
    assert answers[16].answer.startswith("简·爱")


def test_chinese_answer_headings_are_split_before_scoring_notes():
    text = """# 语文试卷答案及评分参考

1.【答案】C（2 分）
【分析】先看上下文。
【详解】结合语境可知 C。
"""
    got = _case(text)
    q1 = next(item for item in got if item.no == 1)
    assert q1.answer == "C"
    assert q1.approach == "先看上下文。"
    assert "结合语境可知 C。" in q1.explanation


def _untitled_paper(answers_start=1, skipped=(), with_group_header=True,
                    include_answers=True):
    """有答案版语文卷：答案区没有「参考答案」标题，直接用重复大题标题+重新编号。"""
    lines = ["## 一、基础·运用（共15分）"]
    for n in range(1, 28):
        lines.append(f"{n}. 第{n}题题干。")
    lines.append("## 五、根据题目，按要求写作。（40分）")
    lines.append("28. 从下面两个题目中任选一题，进行写作。")
    lines.append("")
    if not include_answers:
        return "\n".join(lines)
    if with_group_header:
        lines.append("## 一、基础与运用15分")
    for n in range(answers_start, 10):
        if n in skipped:
            continue
        lines.append(f"{n}. 答案{n}；评分：2分。")
    return "\n".join(lines)


def test_untitled_answer_section_restarting_at_one_is_recognized():
    """2026-12-26 燕山语文期末实测：答案区无标题，靠重复大题+题号从 1 重排识别。"""
    from question_splitter import split_page_result

    text = _untitled_paper()
    res = split_page_result(text, Path("语文/初中/first/2026/卷-试卷.md"),
                            strategy=get_strategy("chinese"))
    assert len(res.questions) == 28
    assert [q.group_order for q in res.questions] == list(range(1, 29))
    assert all(q.original_no is None for q in res.questions)
    assert res.questions[0].answer.startswith("答案1")
    assert res.questions[8].answer.startswith("答案9")
    assert res.questions[27].answer == ""
    answers = _case(text)
    assert sorted(a.no for a in answers) == list(range(1, 10))


def test_untitled_answer_section_allows_swallowed_numbers():
    """答案题号被吞：从 2 开始、缺 3，只要后续单调递增仍按答案区处理。"""
    text = _untitled_paper(answers_start=2, skipped=(3,))
    answers = _case(text)
    assert sorted(a.no for a in answers) == [2, 4, 5, 6, 7, 8, 9]
    assert next(a for a in answers if a.no == 4).answer.startswith("答案4")


def test_writing_requirements_are_not_mistaken_for_answer_section():
    """作文题后的「要求：1. 2. 3. …」不是答案区。"""
    from question_splitter import _find_answer_boundary

    text = _untitled_paper(with_group_header=False, include_answers=False)
    text += "\n要求：\n1. 请将作文题目抄写在答题卡上；\n2. 文体不限，诗歌除外；\n" \
            "3. 字数不少于 600 字；\n4. 不要出现校名；\n5. 书写工整。"
    lines = text.split("\n")
    assert _find_answer_boundary(lines, get_strategy("chinese")) is None


def test_answer_range_line_is_recognized_as_answer_boundary():
    from question_splitter import _find_answer_boundary

    text = _untitled_paper(with_group_header=False, include_answers=False)
    lines = text.split("\n")
    lines.extend(["", "1-8：A B C D A B C D"])
    boundary = _find_answer_boundary(lines, get_strategy("chinese"))
    assert boundary is not None
    assert lines[boundary].startswith("1-8")
