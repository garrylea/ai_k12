"""题后材料/语段的块级语义（2026 海淀二模 15/6 题根因的第二层）。

md 行启发式分不开「材料二正文」和「要填的语段」；这里用题干显式指代 +
空标记定位，把语段归题干、材料N/注归材料；跨块【甲】【乙】回补同大题材料；
题后材料去重按节作用域（不被下一节同名「材料一」误伤）。
"""

from pathlib import Path

from question_splitter import split_page
from subject_strategies import get_strategy

FILL_PAPER = """## （三）阅读《伯牙鼓琴》，完成13-15题。（共7分）
## 伯牙鼓琴
伯牙鼓琴，锺子期听之。
15.根据《伯牙鼓琴》及两则材料，在后面语段的横线处填写恰当的内容。(3分)
## 材料一
管仲曰：吾始困时，尝与鲍叔贾。
（取材于《史记》）
## 材料二
范式字巨卿。少游太学。
（取材于《后汉书》）
注：①[贾]做买卖。
世间知己，贵在彼此相知。① ，这份懂；② ，这份知；③ ，这份信。
## 三、名著阅读（5分）
16. 学校将举办读书会。
"""

PLACEHOLDER_PAPER = """一、基础运用（共10分）
## 东美园·【甲】
东美园是位于美术馆东侧的一个口袋公园，雕塑与园林浑然一体。
4.下列成语使用不恰当的一项是(2分)A.别具一格 B.鳞次栉比 C.浑然一体 D.悠然自得

北太平庄·【乙】

北太平庄街道联动高校、社区，对辖区内枯裂树洞进行艺术修复与创意改造，将特色资源融入创作。
5.文段中的画线句存在问题，请你修改。(2分)
6.在【甲】【乙】处填写文字，最恰当的一项是(2分)A.①④ B.①③ C.②④ D.②③
"""

DEDUP_PAPER = """## （一）阅读，完成11-12题。（共5分）
## 游山西村
莫笑农家腊酒浑，丰年留客足鸡豚。
11.第一题(2分)
12.结合上述材料说说情感。(2分)
材料一
第一段补充材料内容足够长，描写了山村风光与农家待客的热情，足以支撑情感分析题目的作答需要。
## （二）阅读，完成13题。（共5分）
材料一
第二段补充材料内容足够长，描写了城市街景与市民生活的繁忙，足以支撑另一道情感分析题目的作答。
13.第二题(2分)
"""


def _split(text):
    qs = split_page(text, Path("x.md"), strategy=get_strategy("chinese"))
    return {q.group_order: q for q in qs}


def test_fill_paragraph_goes_to_content_and_materials_to_material():
    q = _split(FILL_PAPER)
    assert "世间知己" in q[15].content
    mat = q[15].material_text or ""
    assert "材料一" in mat and "材料二" in mat and "注：" in mat
    assert "世间知己" not in mat
    assert 16 in q


def test_placeholder_material_merged_from_same_group():
    q = _split(PLACEHOLDER_PAPER)
    mat = q[6].material_text or ""
    assert "【甲】" in mat and "【乙】" in mat
    # 占位标题不能被吞进上一题选项 D / 题干
    assert "【乙】" not in q[4].content


def test_post_material_dedup_scoped_to_section():
    q = _split(DEDUP_PAPER)
    assert "第一段补充材料" in (q[12].material_text or "")
    assert "第二段补充材料" not in (q[12].material_text or "")
