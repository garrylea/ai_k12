"""答案区「## 二、古诗文阅读 / ## 三、名著阅读」大题标题不得拼进上一题答案。

2026 海淀二模：答案 md 拼进试卷后，legacy 答案状态机只跳「（一）」式小节，
不跳「汉字序号、」大题标题，导致 7/15 题答案尾部带上下一节标题。
同时不能误伤自建卷解析里的「一、二、三」分步（非小节关键词）。
"""

from pathlib import Path

from question_splitter import split_page, split_page_result
from subject_strategies import get_strategy

PAPER = """一、基础运用（共13分）
7.文段使用修辞手法的一项是(2分)A.第①句 B.第②句 C.第③句 D.第④句
## 二、古诗文阅读（共17分）
8.默写填空(2分)
15.根据材料填写恰当内容(3分)
## 三、名著阅读（5分）
16.谈谈看法(5分)
# 参考答案
7. C（2 分）
## 二、古诗文阅读（共17分）
8. 安得广厦千万间，大庇天下寒士俱欢颜。
15. ①高山流水 ②生我者父母 ③信士
## 三、名著阅读（共5分）
16. 保尔柯察金为信仰奋斗。
"""

SELF_BUILT = """## 试卷

1. 求 b 的值。

## 参考答案

1.
### 答案
b=-2
### 解析
一、找对称点

设对称点为 M。

二、列等价条件

条件一：不重合。
"""


def test_answer_does_not_swallow_next_section_heading():
    qs = {q.group_order: q for q in split_page(PAPER, Path("x.md"),
                                              strategy=get_strategy("chinese"))}
    assert "古诗文阅读" not in (qs[7].answer or "")
    assert "名著阅读" not in (qs[15].answer or "")
    assert "C" in (qs[7].answer or "")


def test_self_built_chinese_explanation_keeps_step_subheadings():
    from self_built import normalize_self_built_markdown
    text, _ = normalize_self_built_markdown(SELF_BUILT)
    res = split_page_result(text, Path("数学/初中/自建题/x.md"),
                            strategy=get_strategy("chinese"), self_built=True)
    # 语文 legacy 不拆四列，分步留在 answer 文本里；关键是没被当大题标题截断
    body = res.questions[0].answer or ""
    assert "一、找对称点" in body
    assert "二、列等价条件" in body
    assert "条件一：不重合" in body
