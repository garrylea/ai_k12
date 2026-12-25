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


GLUED_HEAD_PAPER = """## （三）阅读《岳阳楼记》，完成13-15题。（共7分）
## 岳阳楼记
庆历四年春，滕子京谪守巴陵郡。
15.根据《岳阳楼记》和下面的材料，在后面语段中的横线上填写恰当的内容。(3分)材料一
齐宣王见孟子于雪宫①。乐以天下，忧以天下，然而不王者，未之有也。
（节选自《孟子》）
【注】①雪宫：齐宣王的离宫。
材料二
岁大蝗旱，江、淮、京东滋甚。仲淹疏五河，导太湖注之海，募人兴作。
（节选自《宋史·范仲淹传》）
【注】①循行：巡视、巡行。
先忧后乐，是中国志士仁人的精神底色。是对孟子“①”的继承；②，奏请免除苛税；③，治理水患。
## 四、现代文阅读（共25分）
16. 第一题
"""


def test_glued_material_heading_split_from_tail_into_private_post_material():
    q = _split(GLUED_HEAD_PAPER)
    c = q[15].content
    assert c.startswith("根据《岳阳楼记》和下面的材料")
    assert "先忧后乐" in c
    assert "材料一" not in c and "材料二" not in c and "齐宣王" not in c
    post = q[15].post_material_appended or ""
    assert post.startswith("材料一\n齐宣王") or post.startswith("材料一")
    assert "材料二" in post and "【注】①循行" in post
    assert "先忧后乐" not in post
    # 共享文章仍在 material_text 里，写 JSONL 时会把私有材料拆到 _post_material_text
    assert "岳阳楼记" in (q[15].material_text or "")
    assert "先忧后乐" not in (q[15].material_text or "")


def test_real_daxing_2026_full_paper_questions_14_to_27():
    """大兴 2026 期末整卷：Q15 修好后 Q14/16/17-19/20-27 的构成都要正确且未被带偏。"""
    from pathlib import Path

    import pytest

    from question_extract import preview_split_questions
    from markdown_scanner import MarkdownSource

    root = Path(__file__).resolve().parents[1]
    md_path = (root / "output/md/语文/初中/first/2026"
               / "语文-初三(上)-202607-大兴-期末-试卷及答案"
               / "语文-初三(上)-202607-大兴-期末-试卷及答案.md")
    if not md_path.exists():
        pytest.skip("真实卷素材不在本机")
    src = MarkdownSource(md_path=md_path,
                         rel_path=md_path.parent.relative_to(root / "output/md"),
                         kind="questions")
    qs, strategy = preview_split_questions(src)
    by_no = {int(q.group_order): q for q in qs}
    # 全卷 26 题（原卷 27 题，Q9 在现有切题里原本就缺号；不因本次改动新增/减少）
    assert set(by_no) == {1,2,3,4,5,6,7,8,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27}
    assert [by_no[n].group_id for n in (13,14,15)] == ["二", "二", "二"]
    assert [by_no[n].group_id for n in (16,17,18,19)] == ["三", "四", "四", "四"]

    # Q14：选项 D 不再混入 Q15 的“先忧后乐”语段
    stem14, opts14 = strategy.split_options(by_no[14].content)
    assert len(opts14) == 4
    assert "先忧后乐" not in opts14[3]["text"]
    assert opts14[3]["text"].endswith("批判。")

    # Q15：要求 + 先忧后乐语段为题干；材料一/材料二为私有题后材料
    q15 = by_no[15]
    assert q15.content.startswith(
        "根据《岳阳楼记》和下面的材料，在后面语段中的横线上填写恰当的内容。(3分)\n\n先忧后乐")
    assert "材料一" not in q15.content and "齐宣王" not in q15.content
    post15 = q15.post_material_appended or ""
    assert post15.startswith("材料一\n齐宣王见孟子于雪宫")
    assert "材料二\n岁大蝗旱" in post15 and "【注】①循行" in post15
    assert "先忧后乐" not in post15
    assert "岳阳楼记" in (q15.material_text or "")

    # Q16：整本书阅读独立成题，无材料串入
    assert by_no[16].content.startswith("“命运拐点”指人生轨迹")
    assert not (by_no[16].material_text or "").strip()

    # Q17-19：现代文阅读三则材料完整（含材料一乡村振兴），不再混入宋史材料
    for n in (17, 18, 19):
        mat = by_no[n].material_text or ""
        assert "材料一" in mat and "乡村振兴是中华民族伟大复兴" in mat
        assert "## 材料二" in mat and "多元共治" in mat
        assert "## 材料三" in mat and "云南怒江" in mat
        assert "范仲淹传" not in mat
    assert by_no[17].content.startswith("根据以上三则材料")
    assert by_no[18].content.startswith("根据材料二的文字内容和图表信息")
    assert by_no[19].content.startswith("从以上三则材料可以看出")

    # Q20-26：现代文《讲究》/《青少年阅读》材料归属不变
    for n in (20, 21, 22, 23):
        mat = by_no[n].material_text or ""
        assert "讲究" in mat and "302室" in mat
    for n in (24, 25, 26):
        mat = by_no[n].material_text or ""
        assert "青少年阅读现状" in mat
    assert by_no[27].content.startswith("从下面两道题目中任选一题")
