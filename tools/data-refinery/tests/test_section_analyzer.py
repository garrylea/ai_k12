"""按大题区间判题型（section_analyzer）。"""

from section_analyzer import analyze_sections

PHYSICS_MD = """## 一、单项选择题（共4分）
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

## 二、多项选择题（共4分）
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

## 三、实验解答题（共8分）
5. 如图 16 是四个热学实验。请解释：
A. 说明____
B. 说明____
C. 说明____
D. 说明____
6. 小明做实验

## 四、科普阅读题（共4分）
7. 阅读短文，回答问题

## 五、计算题（共4分）
8. 求电流
"""


def test_physics_sections_map_types_by_range():
    mapping, sections = analyze_sections(PHYSICS_MD, "physics")

    assert [s.type for s in sections] == [
        "choice", "multi_choice", "short_answer", "short_answer", "calculation",
    ]
    # 实验题里出现 A/B/C/D 也必须是 short_answer（人大附第 22 题事故）
    assert mapping[5] == "short_answer"
    assert mapping[6] == "short_answer"
    assert mapping[1] == "choice" and mapping[3] == "multi_choice"


def test_missing_header_classifies_each_question_by_features():
    """大题标题丢了：缺口内逐题按题面判，不再整段压一个题型。

    旧实现把缺口整段推成 short_answer，会推翻前面「能拆出 4 个选项 → choice」的
    校正；现在只有真正拆得出完整选项组的题才升为 choice。
    """
    md = """## 一、单项选择题（共4分，每小题2分）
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

## 三、实验解答题（共4分）
5. 小明做实验
6. 小红做实验
"""
    mapping, sections = analyze_sections(md, "physics")

    assert any(s.inferred and s.type == "choice" for s in sections)
    assert mapping[3] == "choice" and mapping[4] == "choice"
    assert mapping[5] == "short_answer"


def test_gap_without_options_keeps_caller_type():
    """缺口里拆不出选项的题不写进 mapping —— 没扫到 A–D 不等于不是选择题。"""
    md = """## 一、选择题（共2题，每题2分，共4分）
1. 甲
A. 1
B. 2
C. 3
D. 4
2. 乙

3. 丙（选项在图片里）

## 二、填空题（共4分）
4. 丁
"""
    mapping, _sections = analyze_sections(md, "math")

    assert mapping[1] == "choice"
    assert 3 not in mapping, "缺口里判不出的题必须保留 labeler 结果"


def test_compilation_numbering_does_not_invent_types():
    """汇编卷题号是原卷号（8/16/26 重复出现），缺口对不上任何题时不许凭空造题型。

    2026-12-03 综合题汇编：md 里第 1 题印的是原卷「8.」，缺口 1–7 在正文里没有
    对应题号，旧实现照样把 1–7 全填成 short_answer，把 4 个选项的选择题改坏。
    """
    md = """## 一、选填压轴

8. 第一题（原卷号 8）
A. ①③ B. ①④ C. ②③ D. ②④

16. 第二题（原卷号 16）

16. 第三题（原卷号 16）

## 二、代综

26. 第四题（原卷号 26）
"""
    mapping, _sections = analyze_sections(md, "math")

    assert mapping == {}, "缺口没有对应题号，不许按题号区间硬填题型"


def test_math_answer_section_is_not_overridden():
    """数学「解答题」是混排（证明/计算），不能整节压成 short_answer。"""
    md = """## 一、选择题（共4分）
1. 甲
A. 1
B. 2
C. 3
D. 4
## 二、填空题（共4分）
2. 乙
## 三、解答题（共8分）
3. 丙
4. 丁
"""
    mapping, sections = analyze_sections(md, "math")

    assert mapping[1] == "choice"
    assert mapping[2] == "fill_blank"
    assert 3 not in mapping and 4 not in mapping, "解答题不整节覆盖"


def test_other_subjects_not_touched():
    mapping, sections = analyze_sections(PHYSICS_MD, "chinese")
    assert mapping == {} and sections == []


def test_politics_each_question_score_bounds_section():
    """「每题 2 分」与「每小题 2 分」同义：选择题大题不能铺到后面的材料大题。

    事故（2026-11-06 海淀道法）：「二、选择题（共15题，每题2分，共30分）」只覆盖
    11–25；旧正则只认「每小题」，`_expected_count` 得 None，11–30 整段判 choice，
    26–30（60 分材料题）被当选择题拆不出选项 → needs_review → is_active=0。
    """
    md = """## 一、判断题（共2题，每题1分，共2分）
1. 陈述甲
2. 陈述乙

## 二、选择题（共2题，每题2分，共4分）
3. 题干甲
A. 1
B. 2
C. 3
D. 4
4. 题干乙
A. 1
B. 2
C. 3
D. 4

## 第二部分
本部分共 2 题，共 26 分。
5. (14 分) 材料甲
(1) 小问
(2) 小问
6. (12 分) 材料乙
结合材料，谈谈你的看法。
"""
    mapping, sections = analyze_sections(md, "politics")
    assert [(s.start_no, s.end_no, s.type) for s in sections] == [
        (1, 2, "true_false"), (3, 4, "choice"),
    ]
    assert mapping[4] == "choice"
    # 超出「共 2 题」的 5–6 是材料题：缺口里逐题判（拆不出选项 → 不覆盖），
    # 不能顺着选择题大题铺过去，也不该被硬压成某个题型。
    assert 5 not in mapping and 6 not in mapping
