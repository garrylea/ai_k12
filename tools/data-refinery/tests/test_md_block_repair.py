"""MinerU md 完整性修复：JSON 块是事实源，md 丢块时按块序插回（不变量）。

背景：MinerU 把「注」横线下方的正文整块判成 page_footnote，生成 md 时丢弃，
导致语文卷第 15 题语段 / 第 16 题题干消失（2026 海淀二模等 4 份卷）。
修复不猜块类型语义，只保证「非页码/页眉块在 md 中各出现一次」。
"""

from pathlib import Path

import pytest

from md_block_repair import block_text, repair_text

ROOT = Path(__file__).resolve().parents[1]


def _blk(text, type="text", page=0):
    return {"text": text, "type": type, "page_idx": page, "bbox": [0, 0, 100, 100]}


# md 里已有：材料二正文 + 取材 + 表格 + 下一大题；JSON 里 additionally 有
# 注 / 语段 / 三、名著阅读 / 16 题干 四块被 MinerU 丢成 page_footnote。
MD = (
    "## 材料二\n"
    "范式字巨卿。少游太学。\n"
    "（取材于《后汉书》）\n"
    "<table><tr><td>话题</td><td>名著</td></tr></table>\n"
    "## 四、现代文阅读（共25分）\n"
    "17. 第一题\n"
)
BLOCKS = [
    _blk("材料二", "text"),
    _blk("范式字巨卿。少游太学。", "text"),
    _blk("（取材于《后汉书》）", "text"),
    _blk("注：①[贾]做买卖。", "page_footnote"),
    _blk("世间知己，贵在彼此相知。① ② ③", "page_footnote"),
    _blk("三、名著阅读（5分）", "page_footnote"),
    _blk("16. 学校将举办读书会。", "page_footnote"),
    _blk("3", "page_number"),
    _blk("<table><tr><td>话题</td><td>名著</td></tr></table>", "table"),
    _blk("四、现代文阅读（共25分）", "text"),
    _blk("17. 第一题", "text"),
]


def test_missing_footnote_blocks_inserted_in_order_before_next_present_block():
    fixed, report = repair_text(MD, BLOCKS)
    assert "注：①[贾]做买卖。" in fixed
    assert "世间知己，贵在彼此相知。① ② ③" in fixed
    assert "三、名著阅读（5分）" in fixed
    assert "16. 学校将举办读书会。" in fixed
    # 顺序：取材 → 注 → 语段 → 标题 → 16 题干 → 表格
    i_qu = fixed.index("（取材于《后汉书》）")
    i_zhu = fixed.index("注：①[贾]做买卖。")
    i_yu = fixed.index("世间知己")
    i_head = fixed.index("三、名著阅读（5分）")
    i_16 = fixed.index("16. 学校将举办读书会。")
    i_tab = fixed.index("<table>")
    assert i_qu < i_zhu < i_yu < i_head < i_16 < i_tab
    assert len(report) == 4


def test_completeness_invariant_after_repair():
    fixed, _ = repair_text(MD, BLOCKS)
    norm = "".join(fixed.split())
    for b in BLOCKS:
        if b["type"] in ("page_number",):
            continue
        t = "".join(block_text(b).split())
        assert t in norm, f"块仍缺失: {t[:30]}"


def test_page_number_not_inserted():
    fixed, report = repair_text(MD, BLOCKS)
    # 页码块不该被当正文插回（md 里本来也没有裸 "3" 行）
    assert all("page_number" != r["type"] for r in report)


def test_noop_when_all_blocks_present():
    md = "\n".join(block_text(b) for b in BLOCKS if b["type"] != "page_number")
    fixed, report = repair_text(md, BLOCKS)
    assert report == []
    assert fixed == md


def test_running_chrome_and_equation_not_inserted():
    """header/footer/aside_text 是 MinerU 故意不写进 md 的运行页眉/水印，
    equation 是 md 重排过的公式；缺失也不插回（否则 126 份卷被注入噪声）。"""
    blocks = [
        _blk("范式字巨卿。", "text"),
        _blk("北京中考", "header"),
        _blk("九年级数学第1页", "footer"),
        _blk("水印文字", "aside_text"),
        _blk("$$\\angle A = \\angle B$$", "equation"),
        _blk("世间知己。①", "page_footnote"),
        _blk("17. 第一题", "text"),
    ]
    md = "范式字巨卿。\n17. 第一题\n"
    fixed, report = repair_text(md, blocks)
    assert "北京中考" not in fixed
    assert "九年级数学第1页" not in fixed
    assert "水印文字" not in fixed
    assert "\\angle" not in fixed
    assert "世间知己。①" in fixed
    assert [r["type"] for r in report] == ["page_footnote"]


def test_real_haidi_paper_recovers_q15_paragraph_and_q16_stem():
    md_path = (ROOT / "output/md/语文/初中/second/2026/2026初三语文海淀二模"
               / "2026初三语文海淀二模.md")
    json_path = md_path.with_suffix(".json")
    if not md_path.exists() or not json_path.exists():
        pytest.skip("真实卷素材不在本机")
    import json
    blocks = json.loads(json_path.read_text(encoding="utf-8"))
    fixed, report = repair_text(md_path.read_text(encoding="utf-8"), blocks)
    assert "世间知己，贵在彼此相知" in fixed
    assert "16. 学校将举办读书会" in fixed
    assert "三、名著阅读" in fixed
    assert report, "应报告被插回的块"


def test_duplicate_short_heading_anchors_in_order_not_first_substring():
    """短标题「材料一/材料二」不能被前面题干行里的同名文字劫持。

    大兴 2026 Q15 实测：题干行尾粘着「材料一」、以及前面另有「材料二」，
    旧实现把缺失块插到 Q15 之前（先忧后乐跑进 Q14 选项 D），这里钉住正确位置。
    """
    md = (
        "14. 下列理解正确的一项是(2分)选项D末尾\n"
        "15. 根据材料填写恰当的内容。(3分)材料一\n"
        "材料一正文。\n"
        "材料二\n"
        "材料二正文（节选自《宋史》）。\n"
        "## 材料二\n"
        "现代文材料二正文。\n"
    )
    blocks = [
        _blk("14. 下列理解正确的一项是(2分)选项D末尾"),
        _blk("15. 根据材料填写恰当的内容。(3分)材料一"),
        _blk("材料一正文。"),
        _blk("材料二"),
        _blk("材料二正文（节选自《宋史》）。"),
        _blk("注：①循行：巡视。", "page_footnote"),
        _blk("先忧后乐，是中国志士仁人的精神底色。① ② ③", "page_footnote"),
        _blk("三、整本书阅读（5分）", "page_footnote"),
        _blk("材料一", "page_footnote"),
        _blk("现代文材料一正文。", "page_footnote"),
        _blk("材料二"),
        _blk("现代文材料二正文。"),
    ]
    fixed, report = repair_text(md, blocks)
    assert fixed.index("14.") < fixed.index("15.") < fixed.index("先忧后乐")
    # 缺块插在宋史节选之后、下一页材料二之前（而不是 Q15 题干之前）
    i_shi = fixed.index("材料二正文（节选自《宋史》）。")
    i_note = fixed.index("注：①循行：巡视。")
    i_xian = fixed.index("先忧后乐")
    i_head3 = fixed.index("三、整本书阅读（5分）")
    i_ng = fixed.index("材料一\n现代文材料一正文。")
    i_p4 = fixed.index("## 材料二")
    i_ng_body = fixed.index("现代文材料二正文。", i_p4)
    assert i_shi < i_note < i_xian < i_head3 < i_ng < i_p4 < i_ng_body
    assert len(report) == 5


def test_real_daxing_2026_q15_blocks_repaired_in_place():
    md_path = (ROOT / "output/md/语文/初中/first/2026"
               / "语文-初三(上)-202607-大兴-期末-试卷及答案"
               / "语文-初三(上)-202607-大兴-期末-试卷及答案.md")
    json_path = md_path.with_suffix(".json")
    if not md_path.exists() or not json_path.exists():
        pytest.skip("真实卷素材不在本机")
    import json
    blocks = json.loads(json_path.read_text(encoding="utf-8"))
    fixed, report = repair_text(md_path.read_text(encoding="utf-8"), blocks)
    assert len(report) == 8
    # 先忧后乐在宋史材料之后、整本书阅读之前；材料一/乡村振兴在现代文阅读材料二之前
    i_shi = fixed.index("(节选自《宋史·范仲淹传》，有删改)")
    i_xian = fixed.index("先忧后乐，是中国志士仁人的精神底色")
    i_head3 = fixed.index("三、整本书阅读(5分)")
    i_modern = fixed.index("四、现代文阅读(共25分)")
    i_mat1 = fixed.index("材料一\n乡村振兴是中华民族伟大复兴的重大任务")
    i_mat2 = fixed.index("## 材料二")
    i_mat2_body = fixed.index("乡村振兴离不开全社会的共同参与", i_mat2)
    assert i_shi < i_xian < i_head3 < i_modern < i_mat1 < i_mat2 < i_mat2_body
