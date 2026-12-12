"""语文「按板块」分类纯函数：标题→类别、文章体裁规则。无 DB/LLM 依赖。

板块码（6 个最终 chip）：basic/classical/famous_works/non_continuous/narrative/argumentative。
中间类别（仅 map/override 用）：reading（现代文阅读，须叠体裁）、writing（作文，排除）。
说明文并入 non_continuous（2026-12-12 用户裁决）。
"""
from __future__ import annotations

import re

SECTION_CATEGORIES = (
    "basic", "classical", "famous_works",
    "non_continuous", "narrative", "argumentative",
)
BLOCK_LABELS = {
    "basic": "基础知识", "classical": "古诗文", "famous_works": "名著阅读",
    "non_continuous": "非连续文本", "narrative": "记叙文", "argumentative": "议论文",
}
# map/override 词表（含中间类别）
MAP_CATEGORIES = SECTION_CATEGORIES + ("reading", "writing")

# 标题关键词→类别，按顺序先命中先定。
# 注意：「积累与运用」是知识点树名，实测 0 份卷用作大题标题，不作触发词。
_TITLE_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"基础"), "basic"),
    (re.compile(r"古诗文|文言文|古诗|诗词|词"), "classical"),
    (re.compile(r"名著|整本书"), "famous_works"),
    (re.compile(r"现代文"), "reading"),
    (re.compile(r"作文|写作"), "writing"),
]

_MULTI_MATERIAL_RE = re.compile(r"材料[一二三四五六七八九十1-9]")
_ARG_RE = re.compile(r"论点|论证|论据|综上所述|中心论点")
_NARR_RE = re.compile(r"那年|小时候|记得|父亲|母亲|往事|回忆")


def title_to_category(title: str) -> str | None:
    """大题标题→类别；不属 6 类（含综合性学习/噪声）返回 None，交复核。"""
    for pat, cat in _TITLE_RULES:
        if pat.search(title or ""):
            return cat
    return None


def rule_genre(article: str) -> str | None:
    """文章正文→体裁（规则优先）；判不定返回 None，交本地模型。
    判据是文章正文，不是题干。说明文/多材料信息类→non_continuous。
    """
    text = article or ""
    if len(_MULTI_MATERIAL_RE.findall(text)) >= 2:
        return "non_continuous"
    if _ARG_RE.search(text):
        return "argumentative"
    if _NARR_RE.search(text):
        return "narrative"
    return None