"""试卷题切分器：按题号切分 + 答案对齐（统一扫描算法）。

与教材卡的 card_splitter（按 400 字贪心合并）不同，试卷题按题号切分，
题干原文原封不动，保留所有图片引用。详见
docs/superpowers/specs/2026-09-05-exam-question-splitter-design.md。
"""

import re
from dataclasses import dataclass
from pathlib import Path

from answer_blocks import (
    AnswerFragment,
    AnswerIssue,
    AnswerLine,
    AnswerParseResult,
    AnswerQuestion,
    answer_table_numbers,
    is_answer_structure_line,
    parse_answer_table,
)
from answer_sections import split_answer_sections

# 主题号（行首）：1-2 位数字 + . + 非数字字符（不要求空格，兼容 9.xxx / 9. xxx / 9.$...$），
# 或 + 4 位年份+中文（'6.2025年...'，. 后是年份数字仍算题号），或 + :（'21: 在...' 冒号格式）。
# 仍排除小数（9.5）与 4 位日期（2026.5）。
# 语文参考答案段常用全角句点（'1．C（2 分）'），故分隔符含 ．(U+FF0E) / ：(U+FF1A)。
# 2026 西城模拟二实测题号后是中文逗号/顿号（'23，结合文中…'/'24、简要分析…'），
# 题号分隔符扩为 [.．、，]。只放宽「数字+标点」这个标记位，不动全局标点归一化表。
_MAIN_STEM_RE = re.compile(
    # 允许 markdown 标题前缀：MinerU 常把题号行识别成 `## 2. 甲组同学推荐…`
    # `(?![ \t]+\d)` 排除子题号被空格拆开的形态（`1.1 材料` → `1. 1 材料`），
    # 否则同一道题会被切成题1 两次（昌平一中 2024 实测）。
    # 但只挡 1-2 位且后面不再接数字的情况：`12. 2024 年…`（题12 正文以年份开头）
    # 会被裸的 `\d` 误挡，整题被上一题吞掉（西城北京四中 2024 期中实测）。
    r'^\s*#{0,6}\s*(\d{1,2})[.．、，](?![ \t]+\d{1,2}(?![0-9]))(?:\D|(?:19|20)\d{2}\s*[年月])'
    r'|^\s*#{0,6}\s*(\d{1,2})[:：]\s*\S'
    # '8（1）转朱阁…'：题号后直接跟小问号，OCR 丢了点。语文默写题常见。
    r'|^\s*#{0,6}\s*(\d{1,2})\s*[（(]\s*\d{1,2}\s*[）)](?=\s*\S)'
)
# 主题号前缀剥离：只消费 ^\s*\d{1,2}[.:．：]，不消费其后内容字符（避免无空格格式 '9.若' 丢首字）
# 另支持 '8（1）…'：只剥题号 8，保留小问号（由 is_sub_stem 继续处理）
# 以及 `## 2. …`：MinerU 会把题号行识别成 markdown 标题
_STEM_PREFIX_RE = re.compile(
    r'^\s*#{0,6}\s*\d{1,2}[.:．：、，]'
    r'|^\s*#{0,6}\s*\d{1,2}(?=\s*[（(]\s*\d{1,2}\s*[）)])'
)
# 紧凑格式（行内，答案区一行多题号）：(?<!\d) 防止把 19.5 的小数点误切
_INLINE_STEM_RE = re.compile(r'(?<!\d)(\d{1,2})[.．]\D')
# 题干区行内粘连的下一题：句末标点 + 题号 + 内容（'…楼房。16.根据…'）
_GLUED_STEM_RE = re.compile(r'[。；！？]\s*(\d{1,2})[.．]\s*(?=[^\d\s])')
# 小问号：行首 (N) 或（N）
_SUB_STEM_RE = re.compile(r'^\s*[\(（](\d{1,2})[\)）]')
# 大题分组标题：行首可选 markdown # 前缀 + 中文序号 + 、（兼容 "## 一、选择题"）
_GROUP_HEADER_RE = re.compile(r'^#{0,6}\s*([一二三四五六七八九十]+)、')
# 卷内部分标题：'## 第一部分 选择题' / '## 第二部分 非选择题'（关闭当前题，不进 content）
_PART_HEADER_RE = re.compile(r'^#{0,6}\s*第[一二三四五六七八九十]+部分\s*[:：]?\s*(\S*)')
# 疑似题号的小数/年份行：'数字.数字' 开头（题号+年份 '6.2025年' 或小数 '9.5'）——
# 选择题区里靠前瞻判定是否题号（见 _has_next_stem）
_AMBIGUOUS_NUM_RE = re.compile(r'^\s*(\d{1,2})\.\d')
# 日期/页码陷阱：行首 4 位数字 + . + 数字（如 2026.5）
_DATE_TRAP_RE = re.compile(r'^\s*\d{4}\.\d')
# 答案关键字（行内搜索）
# 答案关键字（行内搜索）：不匹配单独的"答案"（"试题答案"会误匹配），
# 只匹配"参考答案"/"答案及评分"/"评分参考"等标题特征
# 答案段入口：总标题「参考答案 / 评分参考」，或逐题「6.答案：…」。
# 后者没有总标题（和平街一中 2024 直接从「6..答案：」开始），只认总标题会把
# 整段答案当成题目切出来（38 题、题9 内容只剩「C（2分）」）。
# **不能**收裸的「答案：」——阅读材料里的问答（昌平一中 2024「跑步知识问答」
# 的「答案: 这是一种…」）会被误判成答案区入口，题14 之后整段消失。
_ANSWER_KEYWORD_RE = re.compile(
    r'参考答案|答案及评分|评分参考'
    # 标题式答案区：「# 数学答案」（35中 2026 期中实测）。
    # 必须带 # 且有学科前缀：裸「## 答案」的正文常用 **1. 答案：** 加粗格式，
    # 归到答案区反而比配对答案 md 更脏（海淀 2026 二模实测），所以不认裸标题。
    r'|^\s*#{1,6}\s*(?:数学|语文|英语|物理|化学|生物|历史|地理|政治|道法)'
    r'\s*(?:试题|试卷)?\s*答案\s*$'
    r'|^\s*#{0,6}\s*\d{1,2}[.．]{1,2}\s*答案[：:]'
)
# 行内粘连的大题标题（OCR 把下一节标题并在上一题题干末尾）：
# '16.…（100 字左右）四、现代文阅读（共 23分）' -> 题干去掉尾部标题，后续题归「四」
_INLINE_GROUP_RE = re.compile(
    r'[（(]?\s*([一二三四五六七八九十]{1,3})、([^。；\n]{2,20}?)[（(]共?\s*\d+\s*分[）)]\s*$')
# 子小节标题：（一）（共 6 分）/ ## （二）（共 10 分）——材料归属的边界
_SECTION_HEADER_RE = re.compile(r'^#{0,6}\s*[（(]\s*[一二三四五六七八九十]+\s*[）)]')
# 卷首考试说明：`1. 本试卷共9页…` / `2. 在试卷和答题卡上…`。它们带有序号，
# 会被 is_main_stem 当成题1/2，之后真题再建一次 → 同卷两道题1，入库互相覆盖。
_NOTICE_RE = re.compile(
    r'本试卷|答题[卡纸]|机读卡|考试时间|考试结束|满分|共\s*\d+\s*页|准考证|班级'
)

# 材料块标题：材料一 / 材料 1 / ## 材料二
_MATERIAL_HEAD_RE = re.compile(r'^#{0,6}\s*材料\s*[一二三四五六七八九十\d]')


def is_date_trap(line: str) -> bool:
    """行首是否为日期/页码格式（如 2026.5），不当题号。"""
    return bool(_DATE_TRAP_RE.match(line))


def _header_key(line: str) -> str:
    """大题/部分标题的归一化键（去 Markdown 标题前缀与首尾空白）。"""
    return re.sub(r"^#{1,6}\s*", "", line.strip()).strip()


def is_group_header(line: str) -> tuple[bool, str | None]:
    """行首是否为大题分组标题（如 '三、解答题'）。返回 (是否, 组号)。"""
    m = _GROUP_HEADER_RE.match(line)
    if m:
        return True, m.group(1)
    return False, None


# 语文小节标题：`## （三）阅读《岳阳楼记》，完成 12-14 题` / `（二）古诗阅读（共4分）`。
# 它和「第X部分」「一、」一样是**材料边界**：不重置 scope 会把上一篇诗文带进下一篇
# （2026-11-21 实测 5175/5461/5475：材料里同时有前一首诗和下一篇文言文）。
# 不能把所有「（X）」都当边界：文言文/多材料小节里的子篇用**裸** `## （一）` / `## （二）`
# （paper 17 愚公移山/郭守敬），那是文章内部结构，重置会把前一篇丢掉。
# 判据：括号后要有内容，且带「分/题」或学科小节词（阅读/默写/文言文…）；足够长的
# 引导句（≥12 字，如「（三）通过官网学生进行了…」）也算。
_CN_SECTION_HEAD_RE = re.compile(
    r"^(?:#{0,6}\s*)?[（(][一二三四五六七八九十]+[）)]\s*(.*)$"
)
_SECTION_TOPIC_RE = re.compile(
    r"阅读|默写|古诗|文言文|现代文|名著|综合性学习|积累|写作|作文|说明文|议论文|小说|分|题"
)


def is_section_header(line: str) -> bool:
    """行首是否为语文小节标题（`（三）阅读…` / `## （二）古诗阅读…`）。"""
    m = _CN_SECTION_HEAD_RE.match(line.strip())
    if not m:
        return False
    tail = re.sub(r"\s+", "", m.group(1))
    return bool(_SECTION_TOPIC_RE.search(tail)) or len(tail) >= 12


def is_part_header(line: str) -> tuple[bool, str | None]:
    """行首是否为卷内部分标题（如 '## 第二部分 非选择题'）。

    返回 (是否, 部分类型)：'choice'（选择题）/ 'non_choice'（非选择题）/
    None（标题没带类型，如 '第3部分'）。部分标题是大分区（选择/非选择题），
    不是大题分组：命中时关闭当前题、丢弃该行，不改变 group_id/分数状态
    （大题分组由后续 '一、选择题' 决定）。部分类型供状态机判定「选择题区」
    （选择题区里行首 '数字.数字' 大概率是题号而非小数）。
    """
    m = _PART_HEADER_RE.match(line)
    if m:
        tail = m.group(1)
        if "选择" in tail:
            return True, "choice"
        if "填空" in tail or "解答" in tail or "判断" in tail or "计算" in tail:
            return True, "non_choice"
        return True, None
    return False, None


def is_main_stem(line: str) -> tuple[bool, int | None]:
    """行首是否为主题号（如 '9.' '9. ' '9.$...$' '6.2025年' '21: 在...'）。

    排除 4 位年份（2026.5，见 is_date_trap）和纯小数（9.5，. 后数字非年份）。
    返回 (是否, 题号 N)。
    """
    m = _MAIN_STEM_RE.match(line)
    if m:
        n = int(m.group(1) or m.group(2) or m.group(3))
        # 题号从 1 开始：OCR 在图片/表格两栏处常把「10.」误读成「0.」，
        # 若按题号采纳就会生成一条 group_order=0 的幽灵题（通州 2026 期末物理实测）。
        return (True, n) if n >= 1 else (False, None)
    return False, None


def _has_next_stem(lines: list[str], start: int, n: int,
                   is_stem=is_main_stem) -> bool:
    """lines[start:] 里（答案区/下一部分标题前）是否有比 n 更大的下一主题号。

    状态机判定用：选择题区行首 '数字.数字'（如 '6.2025年' 或小数 '9.5'），
    若后续能找到下一题号（'7.'/'7:' 等 >6 的行），则当前行是题号而非小数。
    扫描在答案关键字/部分标题/大分组标题前停止（那些不是题干续行）。

    `is_stem` 与主循环用同一个学科策略谓词（默认 `is_main_stem`）——题号规则
    一旦分科，「下一行是不是新题」必须跟着同一套规则判，否则策略只改一半。
    """
    for j in range(start, len(lines)):
        line = lines[j].strip()
        if not line:
            continue
        if is_answer_keyword(line) or is_part_header(line)[0] or is_group_header(line)[0]:
            return False
        if is_date_trap(line):
            continue
        ok, stem_no = is_stem(line)
        if ok and stem_no is not None and stem_no > n:
            return True
        # 该行是题干续行（非题号），继续找
    return False


def is_sub_stem(line: str) -> bool:
    """行首是否为小问号（如 '(1)' '（2）'）。"""
    return bool(_SUB_STEM_RE.match(line))


# 裸题号：行首 `11 在平面直角坐标系…`（OCR 把题号后的点丢了）。规则级只在题号连续、
# 独立成段、后文有下一题号或边界时才认，否则交给 LLM 复核（见 extract 第二遍）。
_BARE_STEM_RE = re.compile(r"^\s*#{0,6}\s*(\d{1,2})\s+(?=[^\d\s])")
# 答案区里题号独占一行（`19.` 后内容另起一行）：`_MAIN_STEM_RE` 要求点号后有
# 字符，裸题号认不出（2026 北京中学期末实测 Q19 答案被吞进 Q18）。只在答案区
# 生效，避免题干区的孤立数字行被切出空题。
_BARE_ANSWER_STEM_RE = re.compile(r"^\s*#{0,6}\s*(\d{1,2})\s*[.．]\s*$")
# OCR 丢了整个题号、只剩题号后的点：门头沟 2025 数学题 3/22 均为独立一行
# `．题干`。仅在已有上一题且题号连续时按上一题 +1 恢复，避免把普通句点当题号。
_ORPHAN_STEM_DOT_RE = re.compile(r"^\s*#{0,6}\s*[.．]\s*(?=\S)")


def _starts_with_measure_word(rest: str) -> bool:
    """数字后紧跟量词（`3 个苹果` / `2 分` / `2024 年`）的不是题号。

    这是裸题号规则级最常见的误判，必须先排除；题干几乎不以量词开头。
    """
    return rest[:1] in "个只名位元角分秒倍%年月日多余"


def _bare_stem_candidate(line: str) -> tuple[int, str] | None:
    """行首是裸题号 → 返回 (题号, 题干首行)；否则 None。"""
    m = _BARE_STEM_RE.match(line)
    if not m:
        return None
    n = int(m.group(1))
    if n < 1:  # 题号必须从 1 开始，0 是 OCR 误读（见 is_main_stem）
        return None
    rest = line[m.end():].strip()
    if not rest:
        return None
    return n, rest


def ambiguous_stem_candidate(line: str) -> tuple[int, str] | None:
    m = _AMBIGUOUS_NUM_RE.match(line)
    if not m:
        return None
    number = int(m.group(1))
    return number, _strip_main_stem_prefix(line)


def bare_stem_candidate(line: str) -> tuple[int, str] | None:
    return _bare_stem_candidate(line)


def orphan_stem_candidate(line: str) -> tuple[int, str] | None:
    m = _ORPHAN_STEM_DOT_RE.match(line)
    if not m:
        return None
    rest = line[m.end():].strip()
    return (rest,) if rest else None


def split_glued_next_stem(line: str, expected_no: int):
    return _split_glued_next_stem(line, expected_no)


def is_junk_stem_line(line: str) -> bool:
    return len(line.strip()) <= 40 and bool(_JUNK_QUESTION_RE.search(line))


def is_notice_stem_line(line: str) -> bool:
    return bool(_NOTICE_RE.search(line))


def _strip_bare_prefix(line: str) -> str:
    """剥掉行首裸题号前缀（`11 在平面…` -> `在平面…`），保留 markdown 标题符号已 lstrip。"""
    m = _BARE_STEM_RE.match(line)
    if not m:
        return line.lstrip("#").strip()
    return line[m.end():].strip()


def _ends_before_next_stem(lines: list[str], start: int, is_stem) -> bool:
    """从 start 往后扫：在遇到下一个主题号之前是否先到大题/部分/答案/文末边界。

    用于裸题号采纳条件④的"后文没有 N+1，但本节到此结束"分支（卷末最后一题）。
    """
    for j in range(start, len(lines)):
        line = lines[j].strip()
        if not line:
            continue
        if is_date_trap(line):
            continue
        if is_answer_keyword(line) or is_part_header(line)[0] or is_group_header(line)[0]:
            return True
        ok, sn = is_stem(line)
        if ok and sn is not None:
            return False
    return True


def _bare_stem_ok(lines, i, n, rest, last_stem_no, has_blank_before, is_stem) -> bool:
    """裸题号是否可以无 LLM 直接采纳（4 条全满足）。"""
    if not has_blank_before:
        return False
    if n != last_stem_no + 1:
        return False
    if len(rest) < 6:
        return False
    if _starts_with_measure_word(rest):
        return False
    if not re.search(r"[\u4e00-\u9fff]", rest):
        return False
    if _has_next_stem(lines, i + 1, n, is_stem=is_stem):
        return True
    return _ends_before_next_stem(lines, i + 1, is_stem)


def is_answer_keyword(line: str) -> bool:
    """行内是否含答案关键字（参考答案/答案/评分参考）。"""
    return bool(_ANSWER_KEYWORD_RE.search(line))


def split_inline_stems(line: str) -> list[tuple[int, str]]:
    """紧凑格式：一行多题号（答案区 '9. xxx 10. yyy 11. zzz'）。

    返回 [(题号 N, 答案文本), ...]。无匹配返回空列表。

    含 LaTeX 环境的行（\\begin{ / \\end{）不匹配（'x - 2. \\end{array}' 的 '2.'
    会被误当作题号）。含解答题标志（解：/证明：/∵/∴/\\therefore/\\because）
    的行也跳过——它们是展开格式，行内 LaTeX 小数 'b=2.' 不能当题号。
    """
    if '\\begin{' in line or '\\end{' in line:
        return []
    if '![](' in line:  # 图片引用行：文件名里的 'a3.jpg' 会误匹配为题号 3
        return []
    if re.search(r'解[：:]|证明[：:]|∵|∴|\\therefore|\\because', line):
        return []
    matches = list(_INLINE_STEM_RE.finditer(line))
    if not matches:
        return []
    results: list[tuple[int, str]] = []
    for i, m in enumerate(matches):
        n = int(m.group(1))
        # 答案文本从 . 后的 \D 字符开始（包含该字符），到下一题号起点前
        start = m.end() - 1  # 回退到 \D 字符位置
        end = matches[i + 1].start() if i + 1 < len(matches) else len(line)
        text = line[start:end].strip()
        results.append((n, text))
    return results


_INLINE_ANSWER_MARKER_RE = re.compile(
    r"(?<!\d)(?P<number>\d{1,2})(?:(?P<dot>[.．])\s*|\s+)(?=\S)"
)
_INLINE_MATH_SPAN_RE = re.compile(r"\$\$.*?\$\$|\$[^$\n]*\$")


def _mask_inline_math(line: str) -> str:
    """把行内公式换成等长空格，防止答案里的数字被当作下一题题号。"""
    return _INLINE_MATH_SPAN_RE.sub(lambda m: " " * len(m.group(0)), line)


def split_inline_fill_blank_answers(
    line: str, expected_start: int
) -> list[tuple[int, str]]:
    """按连续题号切开同一行的填空题答案，兼容部分题号后没有点。

    仅从 ``expected_start`` 开始逐题找题号，裸题号必须出现在行首或空白后；
    公式区间先遮掉，避免 ``x-5``、``\\sqrt{5}`` 里的数字切错。
    """
    masked = _mask_inline_math(line)
    markers: list[tuple[int, int, int]] = []
    cursor = 0
    expected = expected_start

    while True:
        match = _INLINE_ANSWER_MARKER_RE.search(line, cursor)
        if match is None:
            break
        number = int(match.group("number"))
        if number != expected:
            cursor = match.start() + 1
            continue
        if not masked[match.start():match.end("number")].strip():
            cursor = match.end()
            continue
        if match.group("dot") is None and match.start() > 0 \
                and masked[match.start() - 1] not in " \t；;。":
            cursor = match.start() + 1
            continue
        markers.append((number, match.start(), match.end()))
        cursor = match.end()
        expected += 1

    if len(markers) < 2:
        return []

    results: list[tuple[int, str]] = []
    for i, (number, _, content_start) in enumerate(markers):
        next_marker_start = markers[i + 1][1] if i + 1 < len(markers) else len(line)
        results.append((number, line[content_start:next_marker_start].strip()))
    return results


# 选择题答案裸串：'BBCA CACC' / 'ABCABCD'（无题号，按字母位置对应题号）。
# 仅在答案区使用；至少两个字母，避免把单个选项字母当答案表。
_COMPACT_ANSWER_KEY_RE = re.compile(r"^\s*([A-Da-d]+(?:\s+[A-Da-d]+)+)\s*$")


def split_compact_answer_key(line: str) -> list[str]:
    """答案区的选择题裸答案串 → 按序排列的大写字母列表，非裸串返回 []。"""
    m = _COMPACT_ANSWER_KEY_RE.match(line)
    if not m:
        return []
    return [c.upper() for c in re.sub(r"\s+", "", m.group(1))]


def _split_glued_next_stem(line: str, expected: int) -> tuple[str, int, str] | None:
    """题干区一行内粘连的下一题：``…6层以下楼房。16.根据材料三…``。

    MinerU 偶尔把选项行与下一题题干合成一行，行首匹配找不到 16，整段被吞进
    上一题的选项 D（大兴 2024 题15/16 实测）。只有题号正好等于「上一题+1」
    才拆——卷首「考试时间150分钟。2.在试卷…」那时还没有 current，调用方不会进来。
    """
    for m in _GLUED_STEM_RE.finditer(line):
        if int(m.group(1)) != expected:
            continue
        tail = line[m.end():].strip()
        if tail:
            return line[: m.start() + 1], expected, tail
    return None


_GLUED_ANSWER_RE = re.compile(
    r"(?<!\d)(?P<number>\d{1,2})\s*[.．]\s*"
    r"(?:(?:答案|解|证明)[：:]\s*"
    r"|(?=[（(]\s*\d{1,2}\s*[）)]\s*(?:答案|解|证明)))"
)
_SCORE_SPLIT_ANSWER_RE = re.compile(
    r"(?P<score>\d{1,2}\s*分)\s*"
    r"(?=(?:解|证明|答案)[：:]\s*[（(]\s*1\s*[）)])"
)


def _split_glued_answers(
    line: str, current_number: int
) -> tuple[str, list[tuple[int, str]]] | None:
    """拆出上一题答案行内粘连的后续题号（``...6分26.解：...``）。

    只接受恰好从当前题号 +1 开始的连续编号，并要求题号后带「答案/解/证明：」。
    行内 LaTeX 先遮掉，避免 ``x=26.解...`` 这类公式内数字误触发。
    """
    masked = _mask_inline_math(line)
    markers: list[re.Match[str]] = []
    expected = current_number + 1
    for match in _GLUED_ANSWER_RE.finditer(masked):
        if int(match.group("number")) != expected:
            continue
        markers.append(match)
        expected += 1
    if not markers:
        return None

    head = line[:markers[0].start()].rstrip()
    parts: list[tuple[int, str]] = []
    for i, match in enumerate(markers):
        end = markers[i + 1].start() if i + 1 < len(markers) else len(line)
        parts.append((
            int(match.group("number")),
            line[match.end():end].strip(),
        ))
    return head, parts


def _split_score_prefixed_answer(
    line: str,
    current_number: int,
    question_numbers: set[int],
) -> tuple[str, str] | None:
    """拆出连题号都丢失、但前题分值后直接接下一题答案的边界。

    石景山 2025 数学第 25 题末尾 ``……6分解：（1）`` 实际已进入第 26 题。
    只有下一连续题确实存在、且 ``解/证明/答案`` 后紧接 ``(1)`` 时才拆。
    """
    if current_number + 1 not in question_numbers:
        return None
    match = _SCORE_SPLIT_ANSWER_RE.search(line)
    if match is None:
        return None
    head = line[:match.end()].rstrip()
    tail = line[match.end():].strip()
    if not tail:
        return None
    return head, tail


def parse_group_scores(header: str) -> tuple[str, object | None]:
    """解析分组标题的每题分数。

    返回 (kind, value)：
    - ('unified', N)：组内每题统一 N 分（选择题/填空题 '每题2分'）
    - ('map', {题号: 分数})：逐题给分（解答题 '第17-19题每题5分,第20题6分'）
    - ('none', None)：标题没给分数（如 '解答题(共78分)'）

    兼容全/半角括号、逗号，'第A-B题' 范围展开。
    """
    if re.search(r'第[\d-]+题', header):
        result: dict[int, int] = {}
        for nums, score in re.findall(r'第([\d-]+)题[^0-9]*?(\d+)\s*分', header):
            score = int(score)
            # 题号段可能带杂散连字符（源文本 '第-17-22题' 实测），按数字取首尾，
            # 不要 split('-')——多一个连字符就解包失败，整卷抽取直接报错。
            bounds = [int(n) for n in re.findall(r'\d+', nums)]
            if len(bounds) >= 2:
                result.update({n: score for n in range(bounds[0], bounds[-1] + 1)})
            elif bounds:
                result[bounds[0]] = score
        return ('map', result) if result else ('none', None)
    m = re.search(r'每题\s*(\d+)\s*分', header)
    if m:
        return ('unified', int(m.group(1)))
    return ('none', None)


# 选项标记：(A)/(a)/（A）/（a）
_OPTION_MARK_RE = re.compile(r'[\(（]([A-Da-d])[\)）]')
# 裸字母行内标记：'A. 文本'（点后须有内容）。前导不可是英文/数字（排除 '△ABC.'、'1A.' 之类），
# 但允许紧跟中文标点或括号（语文卷常见 '…的一项是(2分)A.呼之欲出 B.恰到好处'，无空格）。
# 分隔符含 、/，（西城模拟二 Q14 的 'C，交代了…'）；仍要求连续 A→B→C→D 才采纳，
# 正文枚举 'A、B、C、D 四点' 因 D 后无分隔符凑不齐四个，不会被误拆。
_BARE_INLINE_RE = re.compile(r'(?<![A-Za-z0-9])([A-D])[.．、，](?=\s*\S)')
# 兜底：MinerU 栅格化后选项间的空格会丢（`-2C.1` 这种数字紧贴下一选项字母）。
# 上面的负向前瞻 (?<![A-Za-z0-9]) 会把紧跟数字的 C/D 挡掉，导致凑不齐 ABCD。
# 只在严格正则失败后启用，且必须凑齐连续 A→B→C→D 四个标记才采纳。
_BARE_INLINE_LOOSE_RE = re.compile(r'([A-D])[.．、，](?=\s*\S)')
# 裸字母竖排行：行首单独 'A' / 'A.' / 'A、' / 'A，'（选项内容/配图在标记行之间）
_BARE_LINE_RE = re.compile(r'^\s*([A-D])\s*[.、．，]?\s*$')
# OCR 丢选项字母、只剩全角句点：`…电流．通过导体的…`（石景山 2024 物理 Q13
# 的 C、海淀 2024 物理 Q9 的 D 实测）。只认“中文/右括号 + ． + 中文/公式”
# 这种正文边界，避免把小数/LaTeX 里的点当成选项；且只在一个缺口里唯一命中时补。
_ORPHAN_OPTION_DOT_RE = re.compile(
    r'(?<=[\u4e00-\u9fff）)】”’])\s*(．)\s*(?=[\u4e00-\u9fff$（(“‘])'
)
# 行首小问起点 (1)/（1）/1）（OCR 常丢左括号）：用来判断 A-D 是否属于某个小问。
# 与 material_split._SUBQ1 同口径（那边管材料切分，这边管选项归属）。
_SUBQ1_LINE = re.compile(r'(?m)^[ \t]*[（(]?\s*1\s*[）)][ \t]*\S')


def _repair_missing_option_labels(
    content: str, matches: list
) -> list[tuple[int, int, str]] | None:
    """OCR 丢了 A/B/C/D 字母、只剩 ``．`` 时，按序列补回缺失标签。

    只在**唯一缺口**上生效：显式标签形成 A→B→?→D 或 A→B→C→? 的连续序列，
    且缺口里恰好只有一个符合正文边界的 ``．``。多个缺口/多个候选一律不猜，
    保持原来的“不拆”行为，避免把句子句点误当选项。
    """
    marks: list[tuple[int, int, str]] = []
    seen: set[str] = set()
    for m in sorted(matches, key=lambda item: item.start()):
        label = m.group(1).upper()
        if label in seen:
            continue
        seen.add(label)
        marks.append((m.start(), m.end(), label))
    if not marks:
        return None

    candidates: list[tuple[int, int, str]] = []
    for left, right in zip(marks, marks[1:]):
        if ord(right[2]) - ord(left[2]) != 2:
            continue
        gap = content[left[1]:right[0]]
        dots = list(_ORPHAN_OPTION_DOT_RE.finditer(gap))
        if len(dots) != 1:
            continue
        if len(gap[:dots[0].start(1)].strip()) < 4:
            continue
        if len(gap[dots[0].end(1):].strip()) < 4:
            continue
        candidates.append((
            left[1] + dots[0].start(1),
            left[1] + dots[0].end(1),
            chr(ord(left[2]) + 1),
        ))

    # 末尾缺 D：A→B→C→?，句点后面必须还有成段的选项正文。
    if marks[-1][2] == 'C':
        tail = content[marks[-1][1]:]
        dots = list(_ORPHAN_OPTION_DOT_RE.finditer(tail))
        if len(dots) == 1:
            before = tail[:dots[0].start(1)].strip()
            after = tail[dots[0].end(1):].strip()
            if len(before) >= 4 and len(after) >= 4:
                candidates.append((
                    marks[-1][1] + dots[0].start(1),
                    marks[-1][1] + dots[0].end(1),
                    'D',
                ))

    if len(candidates) != 1:
        return None
    return sorted(marks + candidates, key=lambda item: item[0])


def _find_option_marks(content: str) -> list[tuple[int, int, str]] | None:
    """找连续的 A,B,C,D 选项标记序列（括号式优先，裸字母式兜底）。

    返回 4 个 (start, end, label)（content 内绝对偏移），找不到返回 None。
    两种标记体系分开找（同一题不会混用括号式与裸字母式）：
    - 括号式 (A)(B)(C)(D)：全/半角括号均兼容
    - 裸字母式 'A. x B. y'（行内）或 'A' 单独成行（竖排，配图在标记行间）
    """
    bare_matches: list = []
    for pattern in (_OPTION_MARK_RE, _BARE_INLINE_RE):
        matches = list(pattern.finditer(content))
        if pattern is _BARE_INLINE_RE:
            bare_matches = matches
        for i, m in enumerate(matches):
            if m.group(1).upper() == 'A' and i + 3 < len(matches):
                seq = [matches[j].group(1).upper() for j in range(i, i + 4)]
                if seq == ['A', 'B', 'C', 'D']:
                    return [(m.start(), m.end(), m.group(1).upper())
                            for m in matches[i:i + 4]]

    # 显式字母凑不齐时，尝试补回 OCR 丢掉的单个字母（只剩全角句点）。
    repaired = _repair_missing_option_labels(content, bare_matches)
    if repaired:
        for i in range(len(repaired) - 3):
            if [mark[2] for mark in repaired[i:i + 4]] == ['A', 'B', 'C', 'D']:
                return repaired[i:i + 4]

    # 竖排裸字母：行级匹配（_BARE_INLINE_RE 匹配不到无点或行尾的标记）
    # 标记 span 取整行（判别「纯标记行」用：行内除标记无其他内容）
    line_marks: list[tuple[int, int, str]] = []  # (start_offset, end_offset, label)
    offset = 0
    for line in content.split('\n'):
        m = _BARE_LINE_RE.match(line)
        if m:
            line_marks.append((offset, offset + len(line), m.group(1)))
        offset += len(line) + 1
    for i in range(len(line_marks) - 3):
        if [mk[2] for mk in line_marks[i:i + 4]] == ['A', 'B', 'C', 'D']:
            return line_marks[i:i + 4]
    # 兜底：上面都凑不齐时，用宽松正则找连续 ABCD。只认严格连续的四个标记，
    # 这样孤立的 '1A.'（题号）或图片名 '图A.jpg' 凑不齐四个，不会被误当选项。
    loose = list(_BARE_INLINE_LOOSE_RE.finditer(content))
    for i, m in enumerate(loose):
        if m.group(1).upper() == 'A' and i + 3 < len(loose):
            seq = [loose[j].group(1).upper() for j in range(i, i + 4)]
            if seq == ['A', 'B', 'C', 'D']:
                return [(x.start(), x.end(), x.group(1).upper())
                        for x in loose[i:i + 4]]
    return None


def _line_bounds(content: str) -> list[tuple[int, int]]:
    """每行在 content 中的 (start, end) 偏移（不含换行符）。"""
    bounds: list[tuple[int, int]] = []
    off = 0
    for line in content.split('\n'):
        bounds.append((off, off + len(line)))
        off += len(line) + 1
    return bounds


def _line_of(bounds: list[tuple[int, int]], pos: int) -> int:
    """pos 所在行号。"""
    for i, (s, e) in enumerate(bounds):
        if s <= pos <= e:
            return i
    return len(bounds) - 1


def _first_image_line_above(lines: list[str], li: int) -> int | None:
    """li 行上方最近的图片行号（向上扫描到第一个图片行为止）；没有返回 None。"""
    for j in range(li - 1, -1, -1):
        if lines[j].strip().startswith('!['):
            return j
    return None


# 纯图片行（用于图选项排版的图片下移修正）
_PURE_IMAGE_LINE_RE = re.compile(r'^!\[[^\]]*\]\([^)]*\)\s*$')


def _trailing_image_line(text: str) -> str | None:
    """text 最后一个非空行若是纯图片行，返回该图片 markdown；否则 None。"""
    stripped = text.rstrip()
    if not stripped:
        return None
    last_line = stripped.rsplit('\n', 1)[-1].strip()
    if _PURE_IMAGE_LINE_RE.match(last_line):
        return last_line
    return None


def _strip_trailing_image_line(text: str, img: str) -> str:
    """从 text 末尾移除指定的图片行（及之后的空白），返回剩余部分。"""
    idx = text.rstrip().rfind(img)
    if idx < 0:
        return text
    return text.rstrip()[:idx].rstrip()


def _shift_images_to_options(stem: str, opts: list[dict]) -> tuple[str, list[dict]]:
    """图选项排版修正（2026-11-03 汇文物理卷事故）。

    排版「图\\nA.文字\\n图\\nB.文字」时，默认分支把每张图当作**上方**选项的尾部
    → off-by-one（题干吃了图A、A 吃了图B…，D 没图）。检测到「题干尾部有图 +
    A/B/C 段尾部都有图」时，每张图下移给**下方**选项：stem 图 → A 头部；
    A 图 → B 头部；B 图 → C 头部；C 图 → D 头部。

    不触发的情况（安全）：
    - 题干配图（stem 有图但 A/B/C 是纯文字选项）→ A/B/C 段尾部无图，不触发
    - 标记独占行的图选项（'图\\nA\\n图\\nB'）→ 走 _pure 分支，不进默认分支
    - 混合（部分选项有图、部分没有）→ A/B/C 不是全部尾部有图，不触发
    """
    stem_img = _trailing_image_line(stem)
    if stem_img is None:
        return stem, opts
    abc_imgs = [_trailing_image_line(opts[j]["text"]) for j in range(3)]
    if any(img is None for img in abc_imgs):
        return stem, opts
    new_stem = _strip_trailing_image_line(stem, stem_img)
    new_opts: list[dict] = []
    for j in range(4):
        old_text = opts[j]["text"]
        if j < 3:
            old_text = _strip_trailing_image_line(old_text, abc_imgs[j])
        img = stem_img if j == 0 else abc_imgs[j - 1]
        new_text = f"{img}\n{old_text}" if old_text else img
        new_opts.append({"label": opts[j]["label"], "text": new_text.strip()})
    return new_stem, new_opts


_OPTION_IMG_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")


def _image_only(seg: str) -> bool:
    """段内除图片 markdown 外没有其他文字。"""
    return bool(_OPTION_IMG_RE.search(seg)) and not _OPTION_IMG_RE.sub("", seg).strip()


def _split_image_options_missing_d(content: str) -> tuple[str, list[dict] | None] | None:
    """纯图选项 + D 标签被 MinerU 丢掉时的兜底拆分（35中 2026 期中题1 实测）。

    形态：``A.\\n<img1>\\nB.\\n<img2>\\nC.\\n<img3>\\n<img4>`` —— 每段只有图，
    C 段多出最后一张图；按「最后一张 = D」拆成 4 项。

    只在极窄条件下生效，避免把文字选项题或题干配图误拆：
    - 恰好找到 A、B、C 三个标记，且之后没有第 4 个标记；
    - A/B 段各恰好 1 张图、C 段恰好 2 张图，且段内没有其他文字。

    Returns:
        (stem, opts) 或 None（不满足条件）。
    """
    for pattern in (_OPTION_MARK_RE, _BARE_INLINE_RE):
        matches = list(pattern.finditer(content))
        for i, m in enumerate(matches):
            if m.group(1).upper() != "A" or i + 2 >= len(matches):
                continue
            seq = [matches[j].group(1).upper() for j in range(i, i + 3)]
            if seq != ["A", "B", "C"]:
                continue
            if i + 3 < len(matches) and matches[i + 3].group(1).upper() == "D":
                continue  # 完整的 A-D，交给主逻辑
            marks = matches[i:i + 3]
            segs = [
                content[marks[0].end():marks[1].start()],
                content[marks[1].end():marks[2].start()],
                content[marks[2].end():],
            ]
            imgs = [_OPTION_IMG_RE.findall(seg) for seg in segs]
            if [len(x) for x in imgs] != [1, 1, 2]:
                continue
            if not all(_image_only(seg) for seg in segs):
                continue
            stem = content[:marks[0].start()].strip()
            if not stem:
                continue
            opts = [
                {"label": "A", "text": imgs[0][0]},
                {"label": "B", "text": imgs[1][0]},
                {"label": "C", "text": imgs[2][0]},
                {"label": "D", "text": imgs[2][1]},
            ]
            return stem, opts
    return None


def split_options(content: str) -> tuple[str, list[dict] | None]:
    """通用 A–D 拆分（所有走 generic 的学科共用；语文走 ChineseStrategy）。

    必须找到连续 A,B,C,D 四个标记才能拆；语文的甲乙丙丁 / ①②③ / 3–6 项
    规则在 `subject_strategies/chinese.py`，不在这里。

    content 里找连续的 A,B,C,D 选项标记序列（括号式 (A)(B)(C)(D) 或裸字母式
    'A. x B. y' / 竖排 'A' 单独成行）：
    - 找到：题干 = 第一个标记前的内容（+ 行内布局时末标记行后的尾部内容），
      options = 4 个 {label, text}
    - 找不到（非选择题或格式不符）：返回 (原 content, None)

    布局按标记分布判别：
    - 行内布局（4 个标记同一行，如西城模拟二 题3「题干+选项一行+图片下一行」）：
      (D) 文本止于所在行行尾，行后的尾部内容（题干配图等）整体归题干，
      D 行尾的 '[图]' 占位符一并剥掉（MinerU 的图片位置标记）
    - 跨行布局 + 内容在标记上方（图选项标准排版：字母标在图/内容下方，
      MinerU 线性化为 '图[+说明]\\nA\\n图\\nB\\n...\\nD'，标记独占行且 D 后
      无内容）：B/C/D 取上一标记行与本标记行之间的所有行；A 取其上方最近的
      图片行到 A 行之间的内容，更早的图归题干
    - 跨行布局（默认，标记在上、内容/图在标记行之间，如 'A.\\n图\\nB.\\n图'）：
      选项 = 标记间内容；若 A/B/C 三段都不含图（选项同构无图），D 行后的
      尾部内容（题干配图等）归题干、D 只取本行剩余，否则 D 取到 content 末尾
      （自配图不被截走归题干）
    """
    marks = _find_option_marks(content)
    if not marks:
        image_split = _split_image_options_missing_d(content)
        if image_split is not None:
            return image_split
        return content, None
    # 小问内的选项不是整题选项：实验/多问题的大题里，`A./B./C./D.` 常属于某个
    # 小问（「(1)…(选填选项前的字母)A. … B. … C. … D. …」）。抽成顶层 options 会
    # 让小问丢掉 A-D，而整题 type 是 short_answer 又不渲染 options → 学生看不到选项，
    # 小问无法作答（2026-11-03 汇文题19/20）。
    # 判据：行首 `(1)` 出现在第一个 A 标记之前 → A-D 在小问内部 → 不拆，保留原文。
    m_subq = _SUBQ1_LINE.search(content)
    if m_subq is not None and m_subq.start() < marks[0][0]:
        return content, None
    a_start, _, _ = marks[0]
    d_start, d_end, _ = marks[3]
    if '\n' not in content[a_start:d_end]:
        # 行内布局：D 止于所在行行尾，尾部内容（题干配图等）归题干
        d_line_end = content.find('\n', d_end)
        if d_line_end == -1:
            d_line_end = len(content)
        trailing = content[d_line_end:].strip()
        stem = content[:a_start].strip()
        if trailing:
            stem = (stem + "\n" + trailing) if stem else trailing
        d_text = re.sub(r'\s*\[图\]\s*$', '', content[d_end:d_line_end])
        opts: list[dict] = []
        for j in range(4):
            if j == 3:
                text = d_text
            else:
                text = content[marks[j][1]:marks[j + 1][0]]
            opts.append({"label": marks[j][2], "text": text.strip()})
        return stem, opts

    # 跨行布局
    lines = content.split('\n')
    bounds = _line_bounds(content)
    mark_line = [_line_of(bounds, m[0]) for m in marks]
    d_line = mark_line[3]
    d_rest = content[d_end:bounds[d_line][1]].strip()      # D 行内剩余
    after_d = '\n'.join(lines[d_line + 1:]).strip()        # D 行之后
    # 纯标记行：行内除标记外无其他内容（'A'/'A.'/'(A)' 独占一行；
    # '(A) 30°' 或行内 'A. x' 不算——那是标记在上内容在下的排版）
    def _pure(k: int) -> bool:
        s, _ = bounds[mark_line[k]]
        line = lines[mark_line[k]]
        rest = (line[:marks[k][0] - s] + line[marks[k][1] - s:]).strip()
        return not rest

    if all(_pure(k) for k in range(4)) and not d_rest and not after_d:
        # 内容在标记上方（图选项标准排版：字母标在图/内容下方，MinerU 线性化
        # 为 '内容\nA\n内容\nB\n...\nD'，D 后无内容）：
        # B/C/D 取上一标记行与本标记行之间的所有行；A 取其上方最近的图片行
        # 到 A 行之间的内容（更早的图归题干；无图则退化为 stem 全取）
        a_img = _first_image_line_above(lines, mark_line[0])
        if a_img is not None:
            stem = '\n'.join(lines[:a_img]).strip()
            a_text = '\n'.join(lines[a_img:mark_line[0]]).strip()
        else:
            # A 上方一张图都没有：可能是「题干 + A 的文字选项（A 本身没配图）」，
            # 也可能是「只有题干、A 真的缺内容」。按空行分段，≥2 段时最后一段归 A、
            # 其余归题干（2026-11-01 人大附题2：A 在原卷上确实没有配图，旧逻辑把
            # 题干整段塞给 A，stem 变成空串，入库后真题库显示空白题干）。
            head = '\n'.join(lines[:mark_line[0]]).strip()
            blocks = [b.strip() for b in re.split(r'\n\s*\n', head) if b.strip()]
            if len(blocks) >= 2:
                stem = '\n\n'.join(blocks[:-1])
                a_text = blocks[-1]
            else:
                stem, a_text = '', head
        opts = [{"label": marks[0][2], "text": a_text}]
        for k in range(1, 4):
            seg = '\n'.join(lines[mark_line[k - 1] + 1:mark_line[k]]).strip()
            opts.append({"label": marks[k][2], "text": seg})
        return stem, opts

    # 默认（标记在上、内容/图在标记行之间，如 'A.\n图\nB.\n图'）：
    # 选项 = 标记间内容，D 取到末尾（自配图不被截走）
    #
    # 题内上下文修正（方案 B）：若 A/B/C 三段都不含图片引用 ![](，
    # 则 D 行之后的尾部内容（题干配图等）不应归 D 而归题干——选项同构
    # （A/B/C 都没图，D 凭空有图不合常理）。修复海淀2026 模拟二 题1
    # 类排版：'(A) 圆柱 (B) 圆锥\n(C) 三棱柱 (D) 长方体\n\n![](图1)\n\n![](图2)'
    # 否则保持原行为（各选项自配图，D 自配图不被截走）。
    stem = content[:a_start].strip()
    # 先算 A/B/C 三段文本，判定是否含图
    abc_texts = [content[marks[j][1]:marks[j + 1][0]] for j in range(3)]
    abc_has_image = any('![](' in t for t in abc_texts)
    if not abc_has_image and after_d:
        # A/B/C 都没图 + D 行后有尾部内容 → 尾部归题干，D 只吃本行剩余（d_rest）
        stem = (stem + "\n" + after_d) if stem else after_d
        d_text = d_rest
    else:
        # 默认：D 取到末尾（自配图不被截走）
        d_text = content[d_end:]
    opts: list[dict] = []
    for j in range(4):
        if j == 3:
            text = d_text
        else:
            text = content[marks[j][1]:marks[j + 1][0]]
        opts.append({"label": marks[j][2], "text": text.strip()})
    # 图选项排版修正（2026-11-03 汇文物理卷）：图在标签上方时默认 off-by-one
    # （题干吃图A、A 吃图B…）。_shift_images_to_options 检测到此排版时把每张图
    # 下移给下方选项；非此排版（题干配图/纯文字选项）原样返回。
    return _shift_images_to_options(stem, opts)


@dataclass
class RawQuestion:
    """切分后的原始题（answer/explanation 由答案对齐阶段填入）。"""
    group_order: int                # 题号 N（主题号）
    group_id: str | None            # 大题分组（"一"/"二"/"三"...），无分组为 None
    content: str                    # 题干原文（主题号"N."已剥离，小问号"(N)"保留）
    answer: str = ""                # 答案（答案对齐阶段填入）
    approach: str = ""              # 解题思路（题解中的解析/分析）
    explanation: str | None = None  # 解析（答案对齐阶段填入）
    score: int | None = None        # 每题满分（分组标题解析），无则为 None
    sub_no: int = 0
    original_no: int | None = None  # 汇编/题集重编号前的原题号（仅元数据）
    material_text: str | None = None  # 同节共享材料（策略的 material_policy 开启时填）
    multi_choice: bool = False      # 所在大题标题写的是「多项选择题」→ 题型应为 multi_choice
    # 题后材料（题号之后的独立材料块）：标注时看合并视图，写 JSONL 时拆回两列
    post_material_base: str | None = None       # 切题器原本挂的共享材料
    post_material_appended: str | None = None   # 找回的题后材料块
    post_material_pending: list[dict] | None = None  # 归属判不出，交 LLM 兜底


_SVG_BLOCK_LINE_RE = re.compile(r"^\s*<svg\b", re.IGNORECASE)


def _ensure_blank_line_before_svg(text: str) -> str:
    """题干里的 `<svg>` 前强制留一个空行。

    切题时逐行拼接题干会丢掉原 md 里的空行；`文字\n<svg>` 没有空行时
    CommonMark 把 `<svg>` 当段落内联 HTML，前端图形渲染异常。这里补成
    `文字\n\n<svg>`（已有空行时不动，幂等）。
    """
    if not text or "<svg" not in text.lower():
        return text
    out: list[str] = []
    for line in text.split("\n"):
        if _SVG_BLOCK_LINE_RE.match(line) and out and out[-1].strip():
            out.append("")
        out.append(line)
    return "\n".join(out)


def _strip_main_stem_prefix(line: str) -> str:
    """剥离行首主题号 'N.' 前缀，保留剩余内容（不消费 . 后的内容字符）。

    '9. 若代数式' -> '若代数式'
    '9.若代数式' -> '若代数式'
    '9. $\\frac{1}{x-3}$' -> '$\\frac{1}{x-3}$'
    """
    stripped = _STEM_PREFIX_RE.sub('', line, count=1)
    if stripped != line:
        return stripped.strip()
    orphan = _ORPHAN_STEM_DOT_RE.match(line)
    if orphan:
        return line[orphan.end():].strip()
    return line.strip()


# 答案区单行里的前缀标记：「答案：」「答案示例 2：」「答案要点：」/「解：」。
# 语文答案 PDF 常见 `1.答案：D（2 分）`，题号被切走之后还剩「答案：D（2 分）」，
# 不剥前缀/分值，选择题答案就永远对不上选项 label（'答案: C (2 分)' ≠ 'C'）。
_ANSWER_MARK_RE = re.compile(
    r'^\s*(?:答案(?:示例|要点)?\s*\d*\s*[:：]\s*|(?:解|证明|原式|原不等式组)[：:]\s*)'
)
# 答案末尾的纯分值括号（'（2 分）'/'（共 2分）'）——是评分说明，不是答案正文
_TRAILING_SCORE_RE = re.compile(r'[（(]\s*(?:共)?\s*\d+(?:\.\d+)?\s*分\s*[）)]\s*$')


def _strip_answer_prefix(text: str) -> str:
    """剥离答案文本开头的标记与末尾纯分值，只留内容。

    '答案：D（2 分）' -> 'D'；'解：x=2' -> 'x=2'；'答案示例：…（2分）' -> '…'。
    """
    text = _ANSWER_MARK_RE.sub('', text.strip(), count=1)
    while True:
        stripped = _TRAILING_SCORE_RE.sub('', text).rstrip()
        if stripped == text:
            return text
        text = stripped


def split_inline_group_header(text: str) -> tuple[str, str | None]:
    """拆出行尾粘连的大题标题。

    语文/OCR 常把下一节标题并在上一题题干末尾：
    '…（100 字左右）四、现代文阅读（共 23分）' -> ('…（100 字左右）', '四')
    无匹配返回 (原文, None)。
    """
    m = _INLINE_GROUP_RE.search(text)
    if not m:
        return text, None
    return text[:m.start()].rstrip(), m.group(1)


# 卷首/卷尾非题目文字：Ocr 常把「试卷说明」的第 N 条或卷尾署名切成一道题，
# 占掉一个真实题号（北师大实验 2024 期中：命题人那行占用了题 4）。
_JUNK_QUESTION_RE = re.compile(r"命题人|审核人|校对人|命题学校|第\s*\d+\s*页\s*共|共\s*\d+\s*页")


def is_junk_question(q: RawQuestion) -> bool:
    """这条"题"其实是卷首页脚/署名，不是题目。

    判据全部满足才算：内容很短、没有任何选项/答案/材料、命中页脚关键词、
    且不带 (1)(2) 这类小问（真实验题即使短也有小问）。
    """
    text = (q.content or "").strip()
    if not text or len(text) > 60:
        return False
    if getattr(q, "material_text", None):
        return False
    if not _JUNK_QUESTION_RE.search(text):
        return False
    if re.search(r"[（(]\s*1\s*[）)]", text):
        return False
    # 带问号/「下列」「正确」的是真题目，即使短也不丢
    if re.search(r"[？?]", text) or re.search(r"下列|正确|如图|错误", text):
        return False
    return True


def _split_questions_only(text: str, md_path: Path,
                          strategy=None, *,
                          forced_stem_lines: set[int] | None = None,
                          forced_stem_map: dict[int, tuple[int, str, str]] | None = None,
                          consumed_lines: set[int] | None = None,
                          suppressed_ranges: list[tuple[int, int]] | None = None,
                          suspects_out: list | None = None) -> list[RawQuestion]:
    """按题号切分试卷 MD 并对齐答案，返回 RawQuestion 列表。

    Args:
        text: 试卷 MD 全文（已 strip_chrome + normalize_fullwidth_parens）
        md_path: MD 文件路径（用于诊断日志，本函数不读）
        strategy: 学科策略；None 时用 generic（A–D / 无材料归属）。
            入口 `extract_questions_file` 一定显式传 `get_strategy(subject_code)`，
            不会落到这个默认值上。
        forced_stem_lines: 行索引集合（0 基，按 split('\n')）。这些行是 LLM 复核后
            认定的裸题号（`11 xxx` 这种 OCR 丢了点），切题时强制当题号处理。
            仅供 extract 第二遍调用；通常调用方不传。
        forced_stem_map: 第二遍切题的强制题号表 `{行索引: (题号, form, recovery)}`。
            提供的行强制当题号并绕过所有局部纠正（卷末小号合并、十位错认、
            卷首署名/重复题号护栏），优先级最高。form 为 'inline_glued' 时
            走行内粘连拆分分支，其余 form 在 is_stem 位置直接采纳。
        consumed_lines: chain 已消费的行内粘连行索引；仅在 forced_stem_map 缺省时
            用于防止重复拆分。有 map 时行内粘连完全由 map 控制。
        suppressed_ranges: 未确认 gap 的行区间 [(start, end)]，这些行整体跳过，
            绝不并进上一题。
        suspects_out: 若提供，规则没认、又没满足裸题号采纳条件的候选行会追加进去，
            供调用方批量交 LLM 复核。第一遍切分时传；第二遍（带 forced）不传。

    Returns:
        RawQuestion 列表，按题号顺序
    """
    if strategy is None:
        from subject_strategies import get_strategy
        strategy = get_strategy("generic")
    policy = strategy.material_policy()
    # 第二遍切题：未确认 gap 的行整体跳过；chain 已消费的行内粘连行仅在没有
    # forced map 时用于防止重复拆分（有 map 时完全由 map 控制）。
    suppressed = {
        i
        for start, end in (suppressed_ranges or [])
        for i in range(start, end + 1)
    }
    consumed = set(consumed_lines or ())
    questions: list[RawQuestion] = []
    current: RawQuestion | None = None
    current_group_id: str | None = None
    current_multi = False          # 当前大题是否「多项选择题」
    # 当前分组的分数状态：unified（组内每题统一分）或 map（逐题给分）
    current_unified_score: int | None = None
    current_score_map: dict[int, int] | None = None
    last_stem_no = 0   # 题干区已建的最大题号（纠正 OCR 十位错认，如 23→33）
    seen_stems: set[int] = set()  # 已建题号（防答案区/考试说明重复建题）
    warned_dup = False            # 重复题号只告警一次，避免刷屏
    # 跨页重复的大题/部分标题：只用于告警，不改变切分行为
    seen_group_headers: set[str] = set()
    seen_part_headers: set[str] = set()
    jump_warnings: list[tuple[int, int, int]] = []  # (from, to, line_no)
    # 材料分段（policy.attach）：scope = 一个大题/子小节/材料块
    scope_id = 0
    scope_pending: list[str] = []
    scope_materials: dict[int, str] = {}
    scope_has_stem = False
    # 两题之间的独立材料段（语文常见：题4选项后、题5之前的一整段文段）。
    # 旧逻辑会把它并进上一题正文，导致下一题缺材料。这里先挂起，遇到下一题再归属。
    between_material: list[str] = []
    blank_before = False

    def _start_scope() -> None:
        """进入新小节：重置待归属材料。"""
        nonlocal scope_id, scope_pending, scope_has_stem, between_material
        scope_id += 1
        scope_pending = []
        scope_has_stem = False
        between_material = []

    def _material_for_new_stem() -> str | None:
        """首题到来：把此前累积的材料锁定为该节共享材料。"""
        nonlocal scope_has_stem
        if not scope_has_stem:
            text_ = "\n".join(scope_pending).strip()
            if text_:
                scope_materials[scope_id] = text_
            scope_has_stem = True
        return scope_materials.get(scope_id)

    lines = text.split('\n')
    current_part_kind: str | None = None  # 状态机：当前所在部分（'choice'/'non_choice'）
    for i, line in enumerate(lines):
        if not line.strip():
            blank_before = True
            continue
        has_blank_before = blank_before
        blank_before = False

        if is_date_trap(line):
            continue

        # 未确认 gap 的行整行跳过：既不建题，也绝不并进上一题。
        if i in suppressed:
            continue

        # 强制题号表：在行首算一次，供下面的行内粘连分支和 is_stem 决策共用。
        # 注意真正的「强制采纳」（ok, n = True, forced[0]）仍放在 is_answer_keyword
        # 与各标题/边界之后，保证这些结构行优先于 forced。
        forced = (forced_stem_map or {}).get(i)

        part_ok, part_kind = is_part_header(line)
        if part_ok:
            # 卷内部分标题（'## 第二部分 非选择题'）：关闭当前题、丢弃该行，
            # 不改 group_id/分数状态（大题分组由后续 '一、选择题' 决定）
            key = _header_key(line)
            if current is not None and key in seen_part_headers:
                print(f"[WARN] {md_path.stem}: 重复部分标题「{key}」出现在第 {i + 1} 行，"
                      f"当前题 {current.group_order} 可能被截断，请核对 PDF", flush=True)
            seen_part_headers.add(key)
            if current is not None:
                questions.append(current)
                current = None
            current_part_kind = part_kind
            # 不带「选择/非选择」字样的部分标题（'第一部分 北京城市发展史上的水源问题'）
            # 是材料分区，不是题型分区：标题 + 其后正文是下一题的共享材料，必须开新 scope。
            # 否则下一题仍挂着上一部分的材料 —— 东直门 2024 题3/5/6 全部拿到了「前言」，
            # 模型只能判「材料不完整」，把正常题标成待复核。
            if policy.attach and part_kind is None:
                _start_scope()
                scope_pending.append(line)
            continue

        # 语文小节标题（`## （三）阅读《岳阳楼记》，完成 12-14 题`）：新小节 = 新材料域。
        # 旧逻辑只认「第X部分」「一、」，导致上一篇的诗文一直累加到下一篇
        # （2026-11-21 实测 5175/5461/5475 三卷 8 题）。
        # 标题只做边界：**不**进 pending —— 阅读小节有正文会盖过它，但默写等无文章
        # 小节会把它当成唯一材料（东城模拟一 Q6「(一)默写。(共4分)」实测）。
        if policy.attach and is_section_header(line):
            if current is not None:
                questions.append(current)
                current = None
            _start_scope()
            continue

        ok, gid = is_group_header(line)

        # 题干区行内粘连（MinerU 把选项行与下一题合并成一行）：
        # '…6层以下楼房。16.根据材料三…'。不拆的话整段被吞进上一题的选项 D，
        # 题16 直接消失（大兴 2024 实测）。只在题号 == 上一题+1 时生效。
        # `current is None` 也要拆：科普材料还没结束、题号粘在材料段落末尾
        # （`…能量守恒定律。24. 请根据上述材料…`，丰台 2026 物理题 24 整题消失）。
        if not ok and (current is not None or last_stem_no > 0) and (
            (forced is not None and forced[1] == "inline_glued")
            or (forced_stem_map is None and i not in consumed)
        ):
            if current is not None:
                expected = (
                    forced[0] if forced is not None else current.group_order + 1
                )
            else:
                expected = forced[0] if forced is not None else last_stem_no + 1
            glued = _split_glued_next_stem(line, expected)
            if glued is not None:
                head, tail_no, tail = glued
                body, inline_gid = split_inline_group_header(head)
                if body:
                    if current is not None:
                        current.content += "\n" + body
                    elif policy.attach:
                        # 题号前的材料：前半段仍属材料，别丢（物理/化学走
                        # attach_pre_material，直接保留原文，无需在这里挂）
                        scope_pending.append(body)
                if inline_gid:
                    current_group_id = inline_gid
                    current_unified_score = None
                    current_score_map = None
                if current is not None:
                    questions.append(current)
                if current_score_map is not None:
                    q_score = current_score_map.get(tail_no)
                elif current_unified_score is not None:
                    q_score = current_unified_score
                else:
                    q_score = None
                current = RawQuestion(
                    group_order=tail_no,
                    group_id=current_group_id,
                    content=tail,
                    score=q_score,
                    multi_choice=current_multi,
                    material_text=_material_for_new_stem() if policy.attach else None,
                )
                last_stem_no = max(last_stem_no, tail_no)
                seen_stems.add(tail_no)
                continue

        if ok:
            key = _header_key(line)
            if current is not None and key in seen_group_headers:
                print(f"[WARN] {md_path.stem}: 重复大题标题「{key}」出现在第 {i + 1} 行，"
                      f"当前题 {current.group_order} 可能被截断，请核对 PDF", flush=True)
            seen_group_headers.add(key)
            if current is not None:
                questions.append(current)
                current = None
            current_group_id = gid
            # 「多项选择题」大题：这一节所有题都是多选（2026-11-01 人大附卷实测）
            current_multi = ("多项选择" in line) or ("多选题" in line)
            if policy.attach:
                _start_scope()
            # 解析每题分数（选择/填空'每题N分'统一分，解答题'第X题N分'逐题 map）
            score_kind, score_val = parse_group_scores(line)
            if score_kind == 'unified':
                current_unified_score = score_val
                current_score_map = None
            elif score_kind == 'map':
                current_unified_score = None
                current_score_map = score_val
            else:
                current_unified_score = None
                current_score_map = None
            continue

        if is_answer_keyword(line):
            if current is not None:
                questions.append(current)
                current = None
            break
        # 题号判定走学科策略（`is_stem`），内核不再自己判——
        # 各科的 is_stem 目前都委托 is_main_stem，行为等价。
        # 第二遍带 forced map 时，非 inline_glued 行直接采纳强制题号，绕过规则判定。
        form = None
        if forced is not None and forced[1] != "inline_glued":
            ok, n = True, forced[0]
            form = forced[1]
        else:
            ok, n = strategy.is_stem(line)
        accepted_bare = False
        if not ok and current_part_kind == 'choice':
            # 状态机：选择题区行首 '数字.数字'（题号+年份 '6.2025年' 或疑似小数
            # '9.5'）——若后续存在更大题号（'7.'），说明当前行是题号而非小数
            amb = _AMBIGUOUS_NUM_RE.match(line)
            if amb and _has_next_stem(lines, i + 1, int(amb.group(1)),
                                      is_stem=strategy.is_stem):
                ok, n = True, int(amb.group(1))
        if not ok and has_blank_before \
                and last_stem_no > 0:
            orphan = _ORPHAN_STEM_DOT_RE.match(line)
            if orphan:
                orphan_rest = line[orphan.end():].strip()
                if len(orphan_rest) >= 6 \
                        and re.search(r"[\u4e00-\u9fff]", orphan_rest):
                    ok, n = True, last_stem_no + 1
        # 裸题号（OCR 丢了点）：`11 在平面直角坐标系…`。规则级 4 条全满足才认；
        # 拿不准的攒进 suspects_out 交 LLM 复核，第二遍带 forced_stem_lines 直接采纳。
        if not ok:
            cand = _bare_stem_candidate(line)
            if cand is not None:
                bn, rest = cand
                if forced_stem_lines and i in forced_stem_lines:
                    ok, n = True, bn
                    accepted_bare = True
                elif _bare_stem_ok(lines, i, bn, rest, last_stem_no,
                                   has_blank_before, strategy.is_stem):
                    ok, n = True, bn
                    accepted_bare = True
                elif suspects_out is not None and abs(bn - (last_stem_no + 1)) <= 1 \
                        and len(rest) >= 6 and re.search(r"[\u4e00-\u9fff]", rest):
                    suspects_out.append({
                        "line_no": i,
                        "expected": last_stem_no + 1,
                        "number": bn,
                        "text": line.strip()[:120],
                        "before": "\n".join(lines[max(0, i - 2):i]),
                        "after": "\n".join(lines[i + 1:i + 3]),
                    })

        # 兜底：题号必须从 1 开始。无论 n 来自规则判定、forced map 还是
        # LLM 第二遍，0/负号一律不当题号，降级为正文并入上一题。
        if ok and n is not None and n < 1:
            ok = False

        # 题干区
        if policy.attach:
            # 文段标题（「绿绸叠翠」「流光溢彩」）：下一题换材料，上一题到此结束
            if current is not None and has_blank_before and policy.is_material_title(lines, i, line):
                questions.append(current)
                current = None
                _start_scope()
                scope_pending.append(line)
                continue
            # 材料块标题（材料一/材料二…）先判：同一节内连续材料并入同批；跨节时开启新集
            if _MATERIAL_HEAD_RE.match(line):
                if scope_has_stem:
                    if current is not None:
                        questions.append(current)
                        current = None
                    _start_scope()
                scope_pending.append(line)
                continue
            # markdown 小标题（非大题/非部分/非材料标题）：新的材料块
            # （如「活动概况」「前沿科技体验」）。若本节还没出题，说明仍是同一批材料，
            # 继续累积（「## 蜘蛛的信」「## 苔藓的回信」同属 (二) 的材料）。
            # `## 2. 甲组同学推荐…` 是题号行（MinerU 把它识别成标题），交给下面的 ok 分支。
            if line.lstrip().startswith("#") and not ok:
                if scope_has_stem:
                    if current is not None:
                        questions.append(current)
                        current = None
                    _start_scope()
                scope_pending.append(line)
                continue
            # 子小节标题（（一）（二）…）：新材料集开始，关闭上一题
            if _SECTION_HEADER_RE.match(line):
                if current is not None:
                    questions.append(current)
                    current = None
                _start_scope()
                continue

        if ok:
            if not forced:
                # 卷首页脚/署名可能带题号（「4. 命题人: 李岩」「第 3 页 共 8 页」）。
                # 这类行会先占掉题号，随后该条被 is_junk_question 删掉 → 留下缺号；
                # 真正的第 4 题又被「重复题号」跳过（2026-11-01 北师大实验实测）。
                if len(line.strip()) <= 40 and _JUNK_QUESTION_RE.search(line):
                    continue
                # 作文题后的「要求：1. 文体不限 2. 字数…」会被 is_main_stem 认成
                # 1/2/3/4，拆出来就是 4 道没有题干的空题（北京五中 2024 实测）。
                # 只在「卷末大题（≥20）之后回到个位数」时合并——MinerU 输出顺序错乱
                # 时也会有 18→14 这类回退（汇文 2024 题18 排在题14 前面），那是真题，
                # 不能并进上一题。
                if last_stem_no >= 20 and n <= 5:
                    if current is not None:
                        current.content += "\n" + line
                    continue
                # 卷首考试说明（题1 之前）：直接丢弃，不占题号
                if last_stem_no == 0 and _NOTICE_RE.search(line):
                    continue
                # 重复题号：答案区残留或 OCR 重复（同一题号出现两次）。直接跳过，
                # 保留第一次出现的真题。**不能顺延**：OCR 把大段内容识别成重复题号时，
                # 顺延会连锁撞上后面的真实题号，题号一路膨胀（一零一 2024 从 4 溢到 29）。
                if n in seen_stems:
                    repair = getattr(strategy, "repair_duplicate_stem", None)
                    repaired = (
                        repair(n, last_stem_no, current_group_id, current, line)
                        if callable(repair) else None
                    )
                    if repaired is not None and repaired not in seen_stems:
                        print(f"[WARN] 题号重复（{n}），按完形空格标记恢复为 {repaired}",
                              flush=True)
                        n = repaired
                    else:
                        if not warned_dup:
                            print(f"[WARN] 题号重复（{n} 起），重复段已跳过；缺的题请看缺号告警",
                                  flush=True)
                            warned_dup = True
                        continue
            else:
                # 强制题号优先于所有局部护栏；冲突必须显式报错，不能静默跳过。
                if n in seen_stems:
                    raise ValueError(f"forced stem duplicate at line {i + 1}: {n}")
            seen_stems.add(n)
            # OCR 十位错认：22 之后写成 33、再往后又是 24 → 33 实际是 23
            # （清华附中 2024 题23 实测）。只在前跳一位且个位吻合时纠正，
            # 真跳号（试卷本身缺题）不动，留给缺号告警。forced 行跳过此纠正。
            if not forced and last_stem_no and n > last_stem_no + 1:
                if n % 10 == (last_stem_no + 1) % 10:
                    print(f"[WARN] 题号疑似 OCR 错认：{last_stem_no} 之后出现 {n}，"
                          f"按 {last_stem_no + 1} 处理", flush=True)
                    n = last_stem_no + 1
                else:
                    jump_warnings.append((last_stem_no, n, i + 1))
            last_stem_no = max(last_stem_no, n)
            if current is not None:
                questions.append(current)
            # 从分组分数状态确定本题分数
            if current_score_map is not None:
                q_score = current_score_map.get(n)
            elif current_unified_score is not None:
                q_score = current_unified_score
            else:
                q_score = None
            if forced is not None and form == "bare":
                content = _strip_bare_prefix(line)
            elif forced is not None:
                content = _strip_main_stem_prefix(line)
            elif accepted_bare:
                content = _strip_bare_prefix(line)
            else:
                content = _strip_main_stem_prefix(line)
            material = _material_for_new_stem() if policy.attach else None
            if policy.attach and between_material:
                extra = "\n".join(between_material).strip()
                # 两题之间的文段是**新的材料域**：本题和本节后续题都挂它，且不能
                # 再叠加上一题的材料（否则题5 会拿到题2/题3 的「发言稿一」）。
                scope_materials[scope_id] = extra
                material = extra
                between_material = []
            # 行尾粘连的下一节标题：题干去掉标题，后续题归新分组
            content, inline_gid = split_inline_group_header(content)
            current = RawQuestion(
                group_order=n,
                group_id=current_group_id,
                content=content,
                score=q_score,
                multi_choice=current_multi,
                material_text=material,
            )
            if inline_gid:
                # 行内标题属于下一节：本题（上一节最后一题）到此结束，
                # 否则后续材料段落会被吞进本题题干
                questions.append(current)
                current = None
                current_group_id = inline_gid
                current_unified_score = None
                current_score_map = None
                if policy.attach:
                    _start_scope()
            continue

        if is_sub_stem(line):
            if current is not None:
                current.content += "\n" + line
            elif policy.attach and not scope_has_stem:
                # 材料区的 (N) 段号与小问号同形：语文阅读文章正文常以 (1)(2)…
                # 编段，题号还没出现时它们属于共享材料，不能当小问丢弃——否则
                # 整篇文章被剥空只剩标题和「（取材于…）」行（顺义 2026 语文
                # Q20-23《黄河的味道》、Q24-26《说“闲”道“忙”》实测）。
                scope_pending.append(line)
            elif policy.attach:
                # 本节已出题却没有开着的题：无处归属，丢弃但必须留痕。
                print(f"[WARN] {md_path.stem}: 第 {i + 1} 行小问形态行无题干可归属，"
                      f"已丢弃：{line.strip()[:40]}", flush=True)
            continue

        # 两题之间的独立文段（语文综合运用/阅读常见）：上一题选项已完整，
        # 空行后的长段落归下一题材料，不能并进上一题正文（大兴 2024 题4/题5 实测）。
        if (policy.attach and current is not None and has_blank_before
                and policy.looks_like_between_material(current.content, line)):
            between_material.append(line)
            continue

        if current is not None:
            body, inline_gid = split_inline_group_header(line)
            if body:
                current.content += "\n" + body
            if inline_gid:
                current_group_id = inline_gid
                current_unified_score = None
                current_score_map = None
                if policy.attach:
                    _start_scope()
            continue

        # 题号之前的共享材料（语文阅读：材料写在题号前面）
        if policy.attach and not scope_has_stem:
            scope_pending.append(line)

    # 末尾 flush 残留题
    if current is not None:
        questions.append(current)

    if jump_warnings:
        detail = "、".join(f"{a}→{b}@{line}" for a, b, line in jump_warnings[:8])
        more = "…" if len(jump_warnings) > 8 else ""
        print(f"[WARN] {md_path.stem}: 题号跳跃 {len(jump_warnings)} 处"
              f"（{detail}{more}），可能是跨页假题号/OCR 缺题，请核对 PDF", flush=True)

    for question in questions:
        question.content = _ensure_blank_line_before_svg(question.content)
    return questions


@dataclass
class SplitPageResult:
    questions: list[RawQuestion]
    answer_result: AnswerParseResult | None
    stem_chain_result: object | None = None


# 无标题答案区的兜底判据（2026-12-26 燕山语文期末实测）：有答案版 PDF 把答案
# 直接附在试卷后面、没有「参考答案」字样，答案区重新用「一、…」大题标题并从
# 1 开始编号。识别信号：前面题号已经走到 25+ 且出现写作/作文题之后，题号从
# 小号重新单调递增（允许吞号），或出现 `1-8: …` / 题号-答案表格。
_WRITING_QUESTION_RE = re.compile(r'写作|作文|写一篇|请以.{0,20}为题')
_ANSWER_RANGE_LINE_RE = re.compile(
    r'^\s*#{0,6}\s*\d{1,2}\s*[-–—~～至]\s*\d{1,2}\s*(?:题)?\s*(?:[:：]|的?答案)'
)
_ANSWER_RESTART_MIN_NO = 25
_ANSWER_RESTART_MIN_STEMS = 5
_REQUIREMENT_HEAD_RE = re.compile(r'^\s*#{0,6}\s*(?:写作)?要求\s*[:：]?\s*$|注意\s*[:：]?\s*$')


def _is_answer_table_line(line: str) -> bool:
    """`1-8: ABC…` 区间答案行，或「题号/答案」HTML 表格行。"""
    stripped = line.strip()
    if _ANSWER_RANGE_LINE_RE.match(stripped):
        return True
    return (
        '<table' in stripped
        and '答案' in stripped
        and ('题号' in stripped or '题目' in stripped)
    )


def _is_monotonic_answer_restart(lines, start, is_stem) -> bool:
    """从 start 起题号是否「小号开头 + 单调递增」（允许吞号）。"""
    first_no: int | None = None
    prev = 0
    count = 0
    for line in lines[start:]:
        ok, number = is_stem(line)
        if not ok or number is None:
            continue
        if first_no is None:
            if number > 5:
                return False
            first_no = number
        elif number <= prev:
            break
        prev = number
        count += 1
        if count >= _ANSWER_RESTART_MIN_STEMS:
            return True
    return False


def _in_requirement_block(lines: list[str], index: int) -> bool:
    """重启的 1. 是否紧跟作文「要求：」编号（不是答案区）。"""
    j = index - 1
    while j >= 0 and not lines[j].strip():
        j -= 1
    return j >= 0 and bool(_REQUIREMENT_HEAD_RE.match(lines[j]))


def _backtrack_answer_section_heading(lines: list[str], index: int) -> int:
    """重启题号前若是「一、…」大题标题，把边界前移到该标题行。"""
    j = index - 1
    while j >= 0 and not lines[j].strip():
        j -= 1
    if j >= 0:
        line = lines[j]
        if is_group_header(line)[0] or is_section_header(line):
            return j
    return index


def _find_fallback_answer_boundary(lines: list[str], strategy=None) -> int | None:
    is_stem = strategy.is_stem if strategy is not None else is_main_stem
    max_no = 0
    saw_writing = False
    seen_groups: set[str] = set()
    for index, line in enumerate(lines):
        ok, number = is_stem(line)
        if ok and number is not None:
            if (
                number == 1
                and max_no >= _ANSWER_RESTART_MIN_NO
                and saw_writing
                and not _in_requirement_block(lines, index)
                and _is_monotonic_answer_restart(lines, index, is_stem)
            ):
                return _backtrack_answer_section_heading(lines, index)
            if number > max_no:
                max_no = number
            if number >= _ANSWER_RESTART_MIN_NO and _WRITING_QUESTION_RE.search(line):
                saw_writing = True
            continue
        is_group, gid = is_group_header(line)
        if is_group and gid:
            if (
                gid in seen_groups
                and max_no >= _ANSWER_RESTART_MIN_NO
                and saw_writing
                and _is_monotonic_answer_restart(lines, index + 1, is_stem)
            ):
                return index
            seen_groups.add(gid)
        if max_no >= _ANSWER_RESTART_MIN_NO and _WRITING_QUESTION_RE.search(line):
            saw_writing = True
        if max_no >= _ANSWER_RESTART_MIN_NO and saw_writing and _is_answer_table_line(line):
            return index
    return None


def _find_answer_boundary(lines: list[str], strategy=None) -> int | None:
    for index, line in enumerate(lines):
        if is_answer_keyword(line):
            return index
    return _find_fallback_answer_boundary(lines, strategy)


# 「一题一解析」汇编（如 2026 北京九上期中几综解析版）：题干后面紧跟
# 【解析】/【分析】/【解答】/【答案】，没有卷末统一答案区。旧逻辑找不到答案
# 边界，会把整段解析当题干正文，答案字段全空。这里只在「全卷无统一答案区」
# 时启用，按题号把解析块从题干切出，再复用 answer_sections 拆字段。
_INLINE_SOLUTION_LABELS = (
    "正确答案", "参考答案", "解题思路", "解析", "分析", "思路",
    "详解", "解答", "点评", "点睛", "答案",
)
_INLINE_SOLUTION_HEADING_RE = re.compile(
    r"[【\[]\s*(?P<label>"
    + "|".join(sorted(_INLINE_SOLUTION_LABELS, key=len, reverse=True))
    + r")\s*[】\]]"
)


@dataclass(frozen=True)
class _InlineSolution:
    question_no: int
    text: str
    line_start: int
    line_end: int


def _stem_segments(lines: list[str], strategy) -> list[tuple[int, int, int | None]]:
    """按主题号定位分段：返回 [(start, end, 题号), ...]。

    只认「页首/空行后、题号连续或 # 标题」的行，避免把解析正文里的
    `1.` 枚举当成下一题。`#` 开头的汇编分节标题（`# 2.新题（难度不大）`）
    也作为边界，防止上一题的解析把它吞掉。
    """
    starts: list[tuple[int, int | None]] = []
    prev_no = 0
    for index, line in enumerate(lines):
        ok, number = strategy.is_stem(line)
        if not ok:
            continue
        headed = line.lstrip().startswith("#")
        if headed:
            starts.append((index, number))
            prev_no = max(prev_no, number)
            continue
        blank_before = index == 0 or not lines[index - 1].strip()
        if not blank_before and number != prev_no + 1:
            continue
        if number != prev_no + 1 and number != 1:
            continue
        starts.append((index, number))
        prev_no = number
    if not starts or starts[0][0] != 0:
        starts.insert(0, (0, None))
    # 去重（`## 1.新题` 与 `## 1. 2026…` 可能相邻）
    unique: list[tuple[int, int | None]] = []
    for item in starts:
        if unique and unique[-1][0] == item[0]:
            continue
        unique.append(item)
    ranges: list[tuple[int, int, int | None]] = []
    for i, (start, number) in enumerate(unique):
        end = unique[i + 1][0] if i + 1 < len(unique) else len(lines)
        ranges.append((start, end, number))
    return ranges


def _strip_dangling_markdown_line(text: str) -> str:
    """去掉解析标题前只剩 Markdown 标记的行（`## 【解析】` 的 `##`）。"""
    parts = text.rstrip().split("\n")
    if parts and re.fullmatch(r"[ \t]*#{1,6}[ \t]*", parts[-1]):
        parts.pop()
    return "\n".join(parts).strip()


def _is_chrome_header(line: str) -> bool:
    return is_group_header(line)[0] or is_part_header(line)[0]


def _split_inline_solutions(
    text: str, strategy,
) -> tuple[str, list[_InlineSolution]]:
    """把「每题紧跟一段解析」的文本拆成 题干文本 + 解析块。

    返回 (question_text, blocks)。没有解析标题时原样返回，不改变既有行为。
    """
    lines = text.split("\n")
    question_parts: list[str] = []
    blocks: list[_InlineSolution] = []
    for start, end, number in _stem_segments(lines, strategy):
        segment = "\n".join(lines[start:end])
        match = _INLINE_SOLUTION_HEADING_RE.search(segment)
        if match is None or number is None:
            if segment.strip():
                question_parts.append(segment.rstrip())
            continue
        prefix = _strip_dangling_markdown_line(segment[:match.start()])
        if prefix:
            question_parts.append(prefix)
        solution_lines = segment[match.start():].strip().split("\n")
        # 解析块尾部的「二、代综」等分节标题属于**下一题**的分组边界；
        # 留在解析里会把下一题的 group_id 带错（2026-12-02 汇编实测）。
        chrome = [line for line in solution_lines if _is_chrome_header(line)]
        if chrome:
            solution_lines = [
                line for line in solution_lines if not _is_chrome_header(line)
            ]
            question_parts.extend(chrome)
        solution = "\n".join(solution_lines).strip()
        if solution:
            prefix_lines = segment[:match.start()].count("\n")
            blocks.append(_InlineSolution(
                question_no=number,
                text=solution,
                line_start=start + prefix_lines + 1,
                line_end=end,
            ))
    if not blocks:
        return text, []
    return "\n\n".join(question_parts), blocks


def _merge_text(old: str, new: str, *, sep: str) -> str:
    old = (old or "").strip()
    new = (new or "").strip()
    if not new:
        return old
    if not old:
        return new
    return f"{old}{sep}{new}"


def _apply_inline_solutions(
    questions: list[RawQuestion],
    blocks: list[_InlineSolution],
) -> AnswerParseResult:
    """把解析块按题号挂回题目，产出与统一答案区同形的 AnswerParseResult。"""
    by_number = {question.group_order: question for question in questions}
    fragments: list[AnswerFragment] = []
    issues: list[AnswerIssue] = []
    covered: set[int] = set()

    for block in blocks:
        question = by_number.get(block.question_no)
        if question is None:
            issues.append(AnswerIssue(
                code="answer_block_unparsed",
                severity="error",
                message=f"第 {block.question_no} 题的解析块找不到对应题目",
                question_no=block.question_no,
                line_start=block.line_start,
                line_end=block.line_end,
                excerpt=block.text[:200],
            ))
            continue
        sections = split_answer_sections(block.text)
        if "unclosed_code_fence" in sections.issues:
            issues.append(AnswerIssue(
                code="answer_sections_ambiguous",
                severity="error",
                message=(
                    f"第 {block.question_no} 题的解析块含未闭合代码围栏，"
                    "未写入答案"
                ),
                question_no=block.question_no,
                line_start=block.line_start,
                line_end=block.line_end,
                excerpt=block.text[:200],
            ))
            continue
        answer = sections.answer
        if "answer_body_missing" in sections.issues:
            # 解析型（只有【解析】/【解答】）：正文已归 approach/explanation，
            # 不把整段解析重复塞进 answer；answer 交给补答案流程。
            answer = ""
        if not (answer or sections.approach or sections.explanation):
            issues.append(AnswerIssue(
                code="answer_block_unparsed",
                severity="error",
                message=f"第 {block.question_no} 题的解析块没有可用正文",
                question_no=block.question_no,
                line_start=block.line_start,
                line_end=block.line_end,
                excerpt=block.text[:200],
            ))
            continue
        question.answer = _merge_text(question.answer, answer, sep="\n")
        question.approach = _merge_text(
            question.approach, sections.approach, sep="\n\n",
        )
        question.explanation = _merge_text(
            question.explanation or "", sections.explanation, sep="\n\n",
        ) or None
        covered.add(block.question_no)
        fragments.append(AnswerFragment(
            question_no=block.question_no,
            text=answer,
            block_kind="inline_solution",
            line_start=block.line_start,
            line_end=block.line_end,
            approach=sections.approach,
            explanation=sections.explanation,
        ))

    for question in questions:
        if question.group_order in covered:
            continue
        issues.append(AnswerIssue(
            code="answer_missing",
            severity="error",
            message=f"第 {question.group_order} 题没有解析出答案",
            question_no=question.group_order,
            line_start=None,
            line_end=None,
            excerpt="",
        ))
    return AnswerParseResult(fragments=fragments, blocks=[], issues=issues)



def _apply_strategy_finalizers(
    questions: list[RawQuestion],
    lines: list[str],
    md_path: Path,
    strategy,
) -> list[RawQuestion]:
    attach_pre = getattr(strategy, "attach_pre_material", None)
    if callable(attach_pre):
        attach_pre(questions, lines)
    attach_post = getattr(strategy, "attach_post_material", None)
    if callable(attach_post):
        attach_post(questions, lines, md_path.stem)
    expand_subs = getattr(strategy, "expand_subquestions", None)
    if callable(expand_subs):
        questions = expand_subs(questions)
    return questions


def split_page_result(
    text: str,
    md_path: Path,
    strategy=None,
    *,
    forced_stem_lines: set[int] | None = None,
    forced_stem_map: dict[int, tuple[int, str, str]] | None = None,
    consumed_lines: set[int] | None = None,
    suppressed_ranges: list[tuple[int, int]] | None = None,
    suspects_out: list | None = None,
    stem_chain_result: object | None = None,
    self_built: bool = False,
) -> SplitPageResult:
    """切分题干后，把答案区整体交给策略的块级解析器。

    ``self_built``（自建专题卷）按题号平铺、解析正文自带「一、二、三」分步，
    不能把这些中文序号当成正式卷的大题标题来切块。
    """
    if strategy is None:
        from subject_strategies import get_strategy
        strategy = get_strategy("generic")

    lines = text.split("\n")
    answer_index = _find_answer_boundary(lines, strategy)
    inline_blocks: list[_InlineSolution] = []
    compilation_numbers: list[int] = []
    if answer_index is None:
        # 汇编/题集：原卷题号反复出现（8/16/26/27/28），不是 OCR 重复。
        # 按出现顺序重编号 1..N，原题号仅写进 group_id 作元数据。
        if not forced_stem_lines and not forced_stem_map:
            from compilation_split import build_compilation_text, looks_like_compilation
            if looks_like_compilation(lines, strategy):
                text, compilation_numbers = build_compilation_text(text, strategy)
                lines = text.split("\n")
        question_text, inline_blocks = _split_inline_solutions(text, strategy)
        answer_lines: list[AnswerLine] = []
        first_line_no = 1
    else:
        question_text = "\n".join(lines[:answer_index])
        answer_lines = [
            AnswerLine(line_no=index + 1, text=line)
            for index, line in enumerate(lines[answer_index:], start=answer_index)
        ]
        first_line_no = answer_index + 1

    questions = _split_questions_only(
        question_text,
        md_path,
        strategy,
        forced_stem_lines=forced_stem_lines,
        forced_stem_map=forced_stem_map,
        consumed_lines=consumed_lines,
        suppressed_ranges=suppressed_ranges,
        suspects_out=suspects_out,
    )
    answer_result = None
    if inline_blocks:
        answer_result = _apply_inline_solutions(questions, inline_blocks)
    elif answer_lines:
        answer_questions = [
            AnswerQuestion(
                no=question.group_order,
                group_id=question.group_id,
                content="\n".join(
                    part for part in (question.content, question.material_text)
                    if part
                ),
            )
            for question in questions
        ]
        answer_result = strategy.parse_answers(
            answer_lines,
            answer_questions,
            first_line_no=first_line_no,
            allow_group_headers=not self_built,
        )
        by_number: dict[int, list] = {}
        for fragment in answer_result.fragments:
            by_number.setdefault(fragment.question_no, []).append(fragment)
        for question in questions:
            parts = by_number.get(question.group_order, [])
            question.answer = "\n".join(
                fragment.text for fragment in parts if fragment.text
            )
            question.approach = "\n\n".join(
                fragment.approach for fragment in parts if fragment.approach
            )
            question.explanation = (
                "\n\n".join(
                    fragment.explanation
                    for fragment in parts
                    if fragment.explanation
                )
                or None
            )

    questions = _apply_strategy_finalizers(questions, lines, md_path, strategy)
    if compilation_numbers:
        if len(compilation_numbers) == len(questions):
            for question, original_no in zip(questions, compilation_numbers):
                question.original_no = original_no
        else:
            print(
                f"[WARN] {md_path.stem}: 汇编重编号结果 {len(compilation_numbers)} 题"
                f" 与切题结果 {len(questions)} 题不一致，原题号未写入 metadata",
                flush=True,
            )
    return SplitPageResult(
        questions=questions,
        answer_result=answer_result,
        stem_chain_result=stem_chain_result,
    )


def split_page(
    text: str,
    md_path: Path,
    strategy=None,
    *,
    forced_stem_lines: set[int] | None = None,
    forced_stem_map: dict[int, tuple[int, str, str]] | None = None,
    consumed_lines: set[int] | None = None,
    suppressed_ranges: list[tuple[int, int]] | None = None,
    suspects_out: list | None = None,
    self_built: bool = False,
) -> list[RawQuestion]:
    return split_page_result(
        text,
        md_path,
        strategy,
        forced_stem_lines=forced_stem_lines,
        forced_stem_map=forced_stem_map,
        consumed_lines=consumed_lines,
        suppressed_ranges=suppressed_ranges,
        suspects_out=suspects_out,
        self_built=self_built,
    ).questions
