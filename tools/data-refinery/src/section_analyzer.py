"""按大题判定题型：大题标题是硬证据，标题缺失时逐题按题面特征判。

为什么不能整节按单题特征猜：题干里出现 A/B/C/D 不等于选择题——物理实验题用 A/B/C/D
标四个实验图（人大附第 22 题「A 说明____；BD 说明____」），按「有 A–D 就是选择题」
会把整节实验题改错。所以**标题写明题型时以标题为准**（「实验解答题」「非选择题」
「填空题」…），这一条不变。

标题丢了（题号跳号）时，**不再整段推一个题型**：整段推会把缺口一律压成
short_answer，把前面「能拆出完整选项组 → choice」的确定性校正推翻（2026-12-03
综合题汇编第 1 题：4 个选项被缺口压成简答题）。改为逐题回看题面：能拆出完整选项组
的升为 choice；拆不出的**保持 labeler 结果**，绝不因「没扫到 A–D 文本」降级——选项
可能是图片、表格或排版噪声。

用法：
    from section_analyzer import analyze_sections
    mapping, sections = analyze_sections(md_text, subject="physics")
    # mapping: {题号: "choice" | "multi_choice" | "fill_blank" | "short_answer" | "calculation"}
    # 只含「能确定」的题；没把握的题不出现在 mapping 里，交给调用方保留原判定。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

# 大题标题：行首可选 markdown # 前缀 + 中文序号 + 、
_HEADER_RE = re.compile(r"(?m)^#{0,6}[ \t]*([一二三四五六七八九十]+)、[^\n]*")
# 卷内题号（主题号）：行首 1-2 位数字 + . 或 ．
_STEM_RE = re.compile(r"(?m)^[ \t]*(\d{1,2})[ \t]*[.．][ \t]*\S")
# 没有单独的「选项标记」正则：能否拆出完整选项组统一走学科策略的 split_options
# （行内 / 括号式 / 图选项都认），见 `_has_complete_options`。
# 大题标题里的分值与每题分值：共 30 分 / 每小题 2 分 → 这一节应有 15 题。
# 用来在大题标题**丢失**时定位「题型从第几题开始变」——卷面写明的题数是硬证据，
# 比「看有没有 A–D 选项」可靠（后者会把实验题的 A/B/C/D 当选项）。
_TOTAL_SCORE_RE = re.compile(r"共\s*(\d+)\s*分")
# 「每小题 2 分」与「每题 2 分」是一个意思：道法/历史卷常用后者，只认前者会让
# 「二、选择题（共15题，每题2分，共30分）」的区间一路铺到后面的材料大题
# （2026-11-06 海淀道法：26–30 共 60 分的材料题被当选择题，is_active=0）。
_EACH_SCORE_RE = re.compile(r"每\s*(?:小)?题\s*(\d+(?:\.\d+)?)\s*分")

# 答案段起点：到了答案区就没有题干了
_ANSWER_RE = re.compile(r"(?m)^#{0,6}[ \t]*(参考答案|答案及评分|评分参考)")

# 标题关键词 → 题型。顺序重要：非选择 → 多项选择 → 选择（「非选择题」里含「选择」）。
_COMMON_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"非选择"), "short_answer"),
    (re.compile(r"多项选择|多选"), "multi_choice"),
    (re.compile(r"单项选择|单选|选择题"), "choice"),
    (re.compile(r"判断"), "true_false"),
    (re.compile(r"填空"), "fill_blank"),
    (re.compile(r"计算"), "calculation"),
]

# 学段差异：数学的「解答题」一节里混着 proof/calculation/short_answer，**不能整节压成
# 一个题型**（否则几何证明会被改成 short_answer）；物化的「实验解答题」一节是短的
# 实验问答题，整节 short_answer 正是要修的错。
_SUBJECT_RULES: dict[str, list[tuple[re.Pattern[str], str]]] = {
    "physics": [(re.compile(r"实验|探究|作图|简答|科普|阅读|综合"), "short_answer")],
    "chemistry": [(re.compile(r"实验|探究|简答|阅读|综合"), "short_answer")],
    "politics": [(re.compile(r"简答|材料|阅读|综合"), "short_answer")],
    "math": [],
}

# 这些学科的大题标题可靠地带题型（语文/英语的大题是「积累与运用」「阅读」这种，
# 标题不带题型，按标题判会误伤，保持原逻辑）。
SECTION_TYPED_SUBJECTS = frozenset({"math", "physics", "chemistry", "politics"})


@dataclass
class Section:
    gid: str
    title: str
    type: str | None
    start_no: int
    end_no: int
    inferred: bool = False      # 题型不是标题明写的（标题缺失，或标题没写题型）


def _rules_for(subject: str) -> list[tuple[re.Pattern[str], str]]:
    return _COMMON_RULES + _SUBJECT_RULES.get(subject, [])


def _classify(title: str, subject: str) -> str | None:
    for pat, typ in _rules_for(subject):
        if pat.search(title):
            return typ
    return None


def _has_complete_options(block: str, subject: str) -> bool:
    """这一道题的题面里能不能拆出完整选项组。

    用的是**入库同一个** split_options（学科策略），不是自己再写一套 A–D 正则：
    行内 `A. … B. …`、括号式 `(A)`、图选项（`A.` 后跟图片）都认得，和写库时的
    判据保持一致，避免「这里拆得出、那里拆不出」。
    """
    try:
        from subject_strategies import get_strategy
        strategy = get_strategy(subject)
    except Exception:  # 未登记学科 / 循环导入兜底：不判，保留原标注
        return False
    _, opts = strategy.split_options(block)
    if not opts:
        return False
    low, high = strategy.choice_bounds()
    return low <= len(opts) <= high


def _classify_stems(text: str, lo: int, hi: int, subject: str) -> dict[int, str]:
    """缺口段内**逐题**按题面特征定型，只返回有把握的题（目前只有 choice）。

    只认落在 [lo, hi] 里的题号：缺口两侧的题（上一节尾巴、下一节开头）不能算进来，
    否则会把邻题的题型张冠李戴（汇编卷的题号会重复出现）。
    """
    marks = list(_STEM_RE.finditer(text))
    out: dict[int, str] = {}
    for i, m in enumerate(marks):
        n = int(m.group(1))
        if n < lo or n > hi or n in out:
            continue
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        if _has_complete_options(text[m.start():end], subject):
            out[n] = "choice"
    return out


def _expected_count(title: str) -> int | None:
    """标题写「共 X 分，每小题 Y 分」→ 本节应有几题。"""
    total = _TOTAL_SCORE_RE.search(title)
    each = _EACH_SCORE_RE.search(title)
    if not total or not each:
        return None
    try:
        t, e = float(total.group(1)), float(each.group(1))
    except ValueError:
        return None
    if e <= 0:
        return None
    n = int(round(t / e))
    return n if n > 0 else None


def analyze_sections(md_text: str, subject: str = "") -> tuple[dict[int, str], list[Section]]:
    """返回 ({题号: 题型}, [大题区间])。

    - 有标题、标题能判题型 → 按题号区间铺开（标题是硬证据）；
    - 题号从上一大题末号直接跳到本大题首号之前 → 中间缺了一个大题标题：
      在缺口里**逐题**回看题面，能拆出完整选项组的升为 choice，其余不动；
    - 标题在但没写题型（数学「解答题」这类混排）→ 不整节覆盖，保留单题判定。
    """
    if subject and subject not in SECTION_TYPED_SUBJECTS:
        return {}, []

    headers = list(_HEADER_RE.finditer(md_text))
    if not headers:
        return {}, []
    answer = _ANSWER_RE.search(md_text)
    paper_end = answer.start() if answer else len(md_text)

    raw: list[dict] = []
    for i, m in enumerate(headers):
        start = m.end()
        end = headers[i + 1].start() if i + 1 < len(headers) else paper_end
        line_start = md_text.rfind("\n", 0, m.end()) + 1
        line_end = md_text.find("\n", m.end())
        title = md_text[line_start: line_end if line_end != -1 else len(md_text)].strip()
        marks = [(start + mm.start(), int(mm.group(1)))
                 for mm in _STEM_RE.finditer(md_text[start:end])]
        raw.append({"gid": m.group(1), "title": title, "type": _classify(title, subject),
                    "start": start, "end": end, "marks": marks})

    mapping: dict[int, str] = {}
    sections: list[Section] = []
    prev_end = 0
    prev_text_end = 0

    for sec in raw:
        nums = [(pos, n) for pos, n in sec["marks"] if n > prev_end]
        if not nums:
            continue
        first = min(n for _, n in nums)
        # 缺标题：题号从 prev_end+1 直接跳到 first 之前。
        # 这一段没有大题标题可依，逐题看题面：拆得出完整选项组的才是选择题；
        # 判不出的题**不写进 mapping**（回调方保留 labeler 结果），绝不能整段压成
        # short_answer —— 选项在图片里、或题号是汇编原卷号（与入库序号不一致）时，
        # 整段推断会把原本判定正确的选择题全部改错。
        if first > prev_end + 1:
            lo, hi = prev_end + 1, first - 1
            gap_text = md_text[prev_text_end: sec["start"]]
            for n, t in sorted(_classify_stems(gap_text, lo, hi, subject).items()):
                mapping[n] = t
                sections.append(Section("?", "（大题标题缺失）", t, n, n, inferred=True))
            prev_end = hi

        start_no = prev_end + 1
        end_no = max(n for _, n in nums)
        typ = sec["type"]
        # 标题写明了本节题数、实际却多出题号 → 后面那段属于一个丢了标题的大题
        expected = _expected_count(sec["title"]) if typ else None
        if expected and start_no + expected - 1 < end_no:
            cut = start_no + expected - 1
            for n in range(start_no, cut + 1):
                mapping[n] = typ
            tail_start = next((pos for pos, n in nums if n > cut), None)
            gap_text = md_text[tail_start: sec["end"]] if tail_start is not None else ""
            sections.append(Section(sec["gid"], sec["title"], typ, start_no, cut, False))
            # 超出标题写明题数的尾巴同样是「缺标题」：逐题按特征判，不整段压题型。
            for n, t in sorted(_classify_stems(gap_text, cut + 1, end_no, subject).items()):
                mapping[n] = t
                sections.append(Section("?", "（大题标题缺失）", t, n, n, True))
            prev_end = max(prev_end, end_no)
            prev_text_end = sec["marks"][-1][0]
            continue
        if typ is None:
            # 标题在、但没写题型（数学「解答题」这类混排）：不整节覆盖，保留单题判定
            sections.append(Section(sec["gid"], sec["title"], None, start_no, end_no, True))
        else:
            sections.append(Section(sec["gid"], sec["title"], typ, start_no, end_no, False))
            for n in range(start_no, end_no + 1):
                mapping[n] = typ
        prev_end = max(prev_end, end_no)
        prev_text_end = sec["marks"][-1][0]

    return mapping, sections
