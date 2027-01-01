"""答案区块模型与版式解析。

本模块不依赖 question_splitter 或学科策略，负责把答案区拆成表格、裸选择、
统一编号块和未知块。HTML 表格解析从 question_splitter 迁入这里，旧导入名由
question_splitter 继续兼容导出。
"""

import html
import re
from dataclasses import dataclass

from page_markers import is_page_marker_line


@dataclass(frozen=True)
class AnswerQuestion:
    no: int
    group_id: str | None
    # 题目正文（含材料）：仅在答案区丢题号时用于找锚点，不参与常规解析。
    content: str = ""


@dataclass(frozen=True)
class AnswerLine:
    line_no: int
    text: str


@dataclass(frozen=True)
class AnswerBlock:
    kind: str
    lines: tuple[AnswerLine, ...]
    group_id: str | None


@dataclass(frozen=True)
class AnswerFragment:
    question_no: int
    text: str
    block_kind: str
    line_start: int
    line_end: int
    approach: str = ""
    explanation: str = ""


@dataclass(frozen=True)
class AnswerIssue:
    code: str
    severity: str
    message: str
    question_no: int | None
    line_start: int | None
    line_end: int | None
    excerpt: str


@dataclass
class AnswerParseResult:
    fragments: list[AnswerFragment]
    blocks: list[AnswerBlock]
    issues: list[AnswerIssue]


_GROUP_HEADER_RE = re.compile(
    r"^#{0,6}\s*([一二三四五六七八九十]+)、\s*(.*)$"
)
_INLINE_NUMBER_RE = re.compile(r"(?<!\d)\d{1,2}\s*[.．、]")
_COMPACT_CHOICE_TAIL_RE = re.compile(
    r"(?<![A-Za-z])(?P<answers>[A-Da-d]{2,}(?:[ \t]+[A-Da-d]{1,4})*)[ \t]*$"
)
_SECTION_HEADER_RE = re.compile(
    r"^#{0,6}\s*[（(]\s*[一二三四五六七八九十]+\s*[）)]"
)
_ANSWER_HEADING_PREFIX_RE = re.compile(r"^#{0,6}\s*")
_GROUPED_ANSWER_RE = re.compile(
    r"^\s*#{0,6}\s*(?P<start>\d{1,2})\s*[-–—~～至]\s*"
    r"(?P<end>\d{1,2})\s*[:：]\s*(?P<answers>.+?)\s*$"
)
_TOP_SUBQUESTION_RE = re.compile(
    r"(?m)^\s*[（(]\s*(?P<label>\d{1,2})\s*[）)]"
)
_HEADING_QUESTION_RE = re.compile(r"^[ \t]*#{1,6}[ \t]*")
_SUBQ1_HEADING_RE = re.compile(r"^[ \t]*#{1,6}[ \t]*[（(]\s*1\s*[）)]")
_TOP_SUBQ1_LINE_RE = re.compile(r"^[（(]\s*1\s*[）)]")
# 题号被 OCR 粘到上一行末尾：`……发展格局3.`（前一字符是中文/右括号等，排除公式 = 3.）
_TRAILING_QNO_RE = re.compile(
    r"(?<=[\u4e00-\u9fff）)】。，、；：])\s*(\d{1,2})\s*[.．]\s*$"
)
_ANCHOR_LABEL_RE = re.compile(r"^([^：:\n]{2,16}?)[ \t]*[：:]")
_ANCHOR_INLINE_RE = re.compile(r"[☆★●○•·]\s*([^：:\n]{2,16}?)[ \t]*[：:]")
_ANCHOR_SKIP = frozenset({"示例", "答案", "解析", "思路", "注意", "提示"})
_ANCHOR_LEAD_DECOR_RE = re.compile(r"^[ \t☆★●○•·\-*\d.、)）(（]+")
# 自建卷每题的第一个小标题必是 `### 答案`（规范化后带冒号）；用它区分
# 真正的题号行与思路/解析正文里的编号列表（列表末项后面可能紧跟 `### 解析`）。
_SELF_BUILT_QUESTION_HEADING_RE = re.compile(
    r"^#{3,6}[ \t]*(?:答案|正确答案|参考答案)(?=[ \t:：（(]|$)"
)


def is_answer_structure_line(line: str) -> bool:
    """答案区里不属于答案正文的页码/小节标题。"""
    return is_page_marker_line(line) or bool(_SECTION_HEADER_RE.match(line))


def _paren_spans(text: str) -> list[tuple[int, int]]:
    """成对括号（含全角、嵌套）的区间列表；未闭合的算到行尾。"""
    spans: list[tuple[int, int]] = []
    depth = 0
    start = 0
    for index, char in enumerate(text):
        if char in "（(":
            if depth == 0:
                start = index
            depth += 1
        elif char in "）)" and depth:
            depth -= 1
            if depth == 0:
                spans.append((start, index + 1))
    if depth:
        spans.append((start, len(text)))
    return spans


# 大题标题括号里的分值说明：`16、20、21题各4分` / `第17题5分`。
_SCORE_ALLOCATION_RE = re.compile(r"题各\s*\d+|题\s*\d+\s*分|每题\s*\d+\s*分")


def _split_group_header_with_tail(line: str) -> tuple[str | None, str]:
    match = _GROUP_HEADER_RE.match(line)
    if match is None:
        return None, line.strip()
    body = match.group(2).strip()
    # `三、实验探究题（共28分，16、20、21题各4分…）`：括号里的分值说明里也有
    # 「16、」，旧逻辑把它当行内首题，整段分值写成第 16 题答案、还抢占了真正
    # 的答案表（丰台 2026 物理）。括号内的题号一律不算答案起点。
    spans = _paren_spans(body)
    inline = next(
        (
            candidate
            for candidate in _INLINE_NUMBER_RE.finditer(body)
            if not any(start <= candidate.start() < end for start, end in spans)
        ),
        None,
    )
    if inline:
        tail = body[inline.start():].strip()
    else:
        compact = _COMPACT_CHOICE_TAIL_RE.search(body)
        tail = compact.group("answers").strip() if compact else ""
    if tail and _SCORE_ALLOCATION_RE.search(tail):
        tail = ""
    return match.group(1), tail


def _strip_answer_heading(line: str) -> tuple[bool, str]:
    stripped = _ANSWER_HEADING_PREFIX_RE.sub("", line).strip()
    for marker in ("参考答案", "评分参考", "答案及评分"):
        position = stripped.find(marker)
        if position < 0:
            continue
        tail = stripped[position + len(marker):].strip()
        tail = re.sub(r"^及评分(?:标准)?\s*", "", tail).strip()
        return True, tail
    return False, line


def prepare_answer_lines(
    lines: list[str], first_line_no: int
) -> list[AnswerLine]:
    """清洗答案结构行，保留原行号、大题标题和正文空行。"""
    out: list[AnswerLine] = []
    for offset, raw in enumerate(lines):
        text = raw.rstrip()
        is_heading, tail = _strip_answer_heading(text)
        if is_heading and not tail:
            continue
        if is_heading:
            text = tail
        if is_answer_structure_line(text):
            continue
        out.append(AnswerLine(line_no=first_line_no + offset, text=text))
    return out


def _line_start_question_no(text: str, numbers) -> int | None:
    """该行以哪个题号开头（没有则 None）。允许 OCR 把题号拆成 `1 3 .`。

    块边界只看行首：答案正文行里的 `7.5cm`、`15cm` 不是新题号，
    若用 ``re.search`` 全行匹配，会把一行答案拆成多个块、后半截整段丢
    （2026-11-27 北京各 85487 第 12 题）。行首裸题号（`9 $x\neq5$ ...`，
    顺义 2025 期末）也认，但后面紧跟数字或「分」的不算——那是空格拆开的
    公式数字（`2 2 x`）或分值说明（`1 分`）。
    """
    stripped = _HEADING_QUESTION_RE.sub("", text.lstrip(), count=1)
    for number in numbers:
        digits = r"\s*".join(str(number))
        if re.match(rf"{digits}\s*[.．、]", stripped):
            return number
        # 裸题号必须连写（`9 $x$`），不能是「2 2」这种空格拆开的公式数字；
        # 后面紧跟数字或「分」的也不算（`1 分` 是分值）。
        bare = re.match(rf"{number}\s+(\S)", stripped)
        if bare and not bare.group(1).isdigit() and bare.group(1) != "分":
            return number
    return None


def _line_starts_question(text: str, numbers) -> bool:
    return _line_start_question_no(text, numbers) is not None


_HEADING_SEPARATOR_ONLY_RE = re.compile(r"^[ \t]*[.．、][ \t]*(?=【)")
_LEADING_NUMBER_ONLY_RE = re.compile(r"^[ \t]*(\d{1,2})[ \t]*[.．、]")


def _headingless(text: str) -> str:
    return _HEADING_QUESTION_RE.sub("", text, count=1)


def _leading_question_no(text: str) -> int | None:
    match = _LEADING_NUMBER_ONLY_RE.match(_headingless(text))
    return int(match.group(1)) if match else None


def _norm_anchor(text: str) -> str:
    return re.sub(r"[\s　]+", "", text or "")


def _question_anchors(
    questions: list[AnswerQuestion],
) -> dict[int, list[str]]:
    """从题干/材料里抽出「画外音1：」「市民甲：」这类带冒号的标签。

    答案页题号被 MinerU 丢掉时，用它确认下一题的起点，避免把两题答案
    粘给上一题。标签要 ≥3 字且排除通用词，宁缺勿猜。
    """
    anchors: dict[int, list[str]] = {}
    for question in questions:
        labels: list[str] = []
        for raw_line in (question.content or "").splitlines():
            line = _ANCHOR_LEAD_DECOR_RE.sub("", raw_line, count=1)
            raw_labels = []
            match = _ANCHOR_LABEL_RE.match(line)
            if match:
                raw_labels.append(match.group(1))
            raw_labels.extend(
                inline.group(1) for inline in _ANCHOR_INLINE_RE.finditer(raw_line)
            )
            for raw_label in raw_labels:
                label = re.split(r"[（(]", _norm_anchor(raw_label))[0]
                if len(label) < 3 or label in _ANCHOR_SKIP:
                    continue
                if label not in labels:
                    labels.append(label)
        if labels:
            anchors[question.no] = labels
    return anchors


def _question_subq_labels(questions: list[AnswerQuestion]) -> dict[int, list[int]]:
    result: dict[int, list[int]] = {}
    for question in questions:
        result[question.no] = [
            int(match.group("label"))
            for match in _TOP_SUBQUESTION_RE.finditer(question.content or "")
        ]
    return result


def _split_trailing_question_markers(
    lines: list[AnswerLine], expected: set[int]
) -> list[AnswerLine]:
    """把粘在答案行尾的题号拆成独立行（`……发展格局3.` → 两行）。"""
    out: list[AnswerLine] = []
    last_no = 0
    for line in lines:
        headingless = _headingless(line.text)
        leading = _LEADING_NUMBER_ONLY_RE.match(headingless)
        if leading:
            last_no = int(leading.group(1))
        match = _TRAILING_QNO_RE.search(headingless)
        if match:
            number = int(match.group(1))
            prefix = headingless[:match.start()].rstrip()
            if (
                prefix
                and number in expected
                and number > last_no
                and prefix != headingless.strip()
            ):
                out.append(AnswerLine(line_no=line.line_no, text=prefix))
                out.append(AnswerLine(
                    line_no=line.line_no,
                    text=f"{number}．",
                ))
                last_no = number
                continue
        out.append(line)
    return out


def _repair_missing_leading_number(
    lines: list[AnswerLine],
    expected: set[int],
    questions: list[AnswerQuestion] | None = None,
) -> list[AnswerLine]:
    """补回 OCR/转换丢掉的题号。

    三类确定性证据：
    - `．【分析】…` 夹在 8 与 10 之间就是第 9 题；
    - `## （1）…` 位于 2 与 4 之间（且中间只缺 3）→ 第 3 题答案开头；
    - 正文行以题干里的空位标签开头（如 `画外音1：`），且前一题与后一题
      之间只缺这一题 → 该行就是缺号题的起点。
    其余情况原样保留，不猜。
    """
    question_list = list(questions or [])
    anchors = _question_anchors(question_list)
    subq_labels = _question_subq_labels(question_list)
    lines = _split_trailing_question_markers(lines, expected)
    next_explicit: list[int | None] = [None] * len(lines)
    upcoming: int | None = None
    for idx in range(len(lines) - 1, -1, -1):
        next_explicit[idx] = upcoming
        number = _leading_question_no(lines[idx].text)
        if number is not None:
            upcoming = number

    # 答案尾部整段丢题号（如第 10/11 题）：每题都以顶层 `(1)` 开头，
    # 且上一个显式题没有小问时，按 `(1)` 出现次数与缺失题号顺序一一补回。
    tail_repairs: dict[int, int] = {}
    explicit_indices = [
        idx for idx, line in enumerate(lines)
        if _leading_question_no(line.text) is not None
    ]
    if explicit_indices:
        last_idx = explicit_indices[-1]
        last_explicit = _leading_question_no(lines[last_idx].text) or 0
        tail_missing = sorted(n for n in expected if n > last_explicit)
        if (
            tail_missing
            and not subq_labels.get(last_explicit)
            and all(1 in subq_labels.get(n, []) for n in tail_missing)
        ):
            candidates = [
                idx for idx in range(last_idx + 1, len(lines))
                if _TOP_SUBQ1_LINE_RE.match(_headingless(lines[idx].text).strip())
            ]
            if len(candidates) == len(tail_missing):
                tail_repairs = dict(zip(candidates, tail_missing))

    repaired: list[AnswerLine] = []
    last_no = 0
    for idx, line in enumerate(lines):
        headingless = _headingless(line.text)
        leading = _LEADING_NUMBER_ONLY_RE.match(headingless)
        if leading:
            last_no = int(leading.group(1))
            repaired.append(AnswerLine(
                line_no=line.line_no,
                text=headingless if headingless != line.text else line.text,
            ))
            continue
        if _HEADING_SEPARATOR_ONLY_RE.match(line.text) and last_no + 1 in expected:
            last_no += 1
            rest = re.sub(r"^[ \t]*[.．、][ \t]*", "", line.text)
            repaired.append(AnswerLine(line_no=line.line_no, text=f"{last_no}．{rest}"))
            continue

        tail_no = tail_repairs.get(idx)
        if tail_no is not None:
            rest = headingless.strip()
            last_no = tail_no
            repaired.append(AnswerLine(line_no=line.line_no, text=f"{tail_no}．{rest}"))
            continue

        following = next_explicit[idx]
        if last_no and following is not None and following > last_no + 1:
            missing = [n for n in range(last_no + 1, following) if n in expected]
            if len(missing) == 1:
                missing_no = missing[0]
                rest = headingless.strip()
                is_subq1 = bool(_SUBQ1_HEADING_RE.match(line.text))
                norm = _norm_anchor(line.text)
                label_hit = any(
                    norm.startswith(label + "：") or norm.startswith(label + ":")
                    for label in anchors.get(missing_no, [])
                )
                if (is_subq1 or label_hit) and rest:
                    last_no = missing_no
                    repaired.append(AnswerLine(
                        line_no=line.line_no,
                        text=f"{missing_no}．{rest}",
                    ))
                    continue
        repaired.append(line)
    return repaired


def split_answer_blocks(
    lines: list[AnswerLine],
    questions: list[AnswerQuestion],
    *,
    allow_group_headers: bool = True,
) -> list[AnswerBlock]:
    """把答案区切成互不重叠的版式块。

    ``allow_group_headers=False``（自建专题卷）时，`一、选择题` 这类中文序号
    不再当大题标题：自建卷是按题号的平铺结构，解析正文里的「一、找对称点」
    分步若被当标题，会把该题解析从中间截断、后半段落进 unknown 而丢弃。
    """
    expected = {question.no for question in questions}
    working_lines = _repair_missing_leading_number(
        list(lines), expected, questions
    )
    blocks: list[AnswerBlock] = []
    group_id: str | None = None
    last_no = 0          # 已切出的最后一个题号：答案按题号递增，小数字不另起块
    index = 0

    def _table_span(start_index: int) -> tuple[str, int]:
        end_index = start_index
        while end_index < len(working_lines) and "</table>" not in working_lines[end_index].text:
            end_index += 1
        if end_index < len(working_lines):
            end_index += 1
        table_text = "\n".join(
            item.text for item in working_lines[start_index:end_index]
        )
        return table_text, end_index

    def _is_self_built_question_start(line_index: int) -> bool:
        """自建卷题号行后必须紧跟 `### 答案` 小标题。

        自建卷按题号平铺（`1.` 或 `1. 结论①…`），每题以 `### 答案` 开头；
        思路/解析正文里的 `1. 2. 3.` 编号列表后面是正文（末项后可能是
        `### 解析` 而不是 `### 答案`），不能被当下一题题号（2026-12-30
        物理压轴题：思路的 2./3. 把第 1 题解析切走）。
        """
        cursor = line_index + 1
        while cursor < len(working_lines):
            candidate = working_lines[cursor].text.strip()
            if candidate:
                return bool(_SELF_BUILT_QUESTION_HEADING_RE.match(candidate))
            cursor += 1
        return False

    def _next_question_no(text: str, line_index: int) -> int | None:
        num = _line_start_question_no(text, expected)
        if num is None:
            return None
        if not allow_group_headers and not _is_self_built_question_start(line_index):
            return None
        # `11.4 - 3 = 8.4` 行首是 `11.` 但紧跟数字，可能是小数/算式；只有
        # 题号比已切出的更大时才另起块。`1. 答案：B`（点后是空格）这类明确
        # 分隔符不受限，仍允许重开一套答案块（第二套会被当重复忽略）。
        ambiguous = re.match(r"^\d{1,2}[.．]\d", text.lstrip())
        if ambiguous and num <= last_no:
            return None
        return num

    while index < len(working_lines):
        line = working_lines[index]
        text = line.text.strip()
        if not text:
            index += 1
            continue

        if allow_group_headers:
            header_group, tail = _split_group_header_with_tail(text)
        else:
            header_group, tail = None, text
        if header_group is not None:
            group_id = header_group
            if not tail:
                index += 1
                continue
            line = AnswerLine(line_no=line.line_no, text=tail)
            working_lines[index] = line
            text = tail

        if text.startswith("<table"):
            _table_text, end = _table_span(index)
            blocks.append(AnswerBlock(
                "table", tuple(working_lines[index:end]), group_id
            ))
            index = end
            continue

        if _GROUPED_ANSWER_RE.match(text):
            blocks.append(AnswerBlock("grouped", (line,), group_id))
            index += 1
            continue

        if re.fullmatch(r"[A-Da-d](?:\s*[A-Da-d])+", text):
            blocks.append(AnswerBlock("compact_choice", (line,), group_id))
            index += 1
            continue

        number = _next_question_no(text, index)
        if number is not None:
            last_no = number
            end = index + 1
            while end < len(working_lines):
                next_text = working_lines[end].text.strip()
                if allow_group_headers and \
                        _split_group_header_with_tail(next_text)[0] is not None:
                    break
                if next_text.startswith("<table"):
                    # 评分量表/数据表属于当前题的答案正文；只有能解析出
                    # 逐题答案的答案表才另起一块（题号与当前题无关）。
                    table_text, table_end = _table_span(end)
                    if parse_answer_table(table_text):
                        break
                    end = table_end
                    continue
                if (
                    _GROUPED_ANSWER_RE.match(next_text)
                    or re.fullmatch(r"[A-Da-d](?:\s*[A-Da-d])+", next_text)
                ):
                    break
                # 只认题号比当前块更大的行。答案正文里的 `11.4 - 3 = 8.4`
                # 行首是 `11.`，若也当新题会把第 25 题的答案从中间截断
                # （2026-11-27 北京各 85434 第 25 题）。
                if _next_question_no(next_text, end) is not None:
                    break
                end += 1
            blocks.append(AnswerBlock(
                "numbered", tuple(working_lines[index:end]), group_id
            ))
            index = end
            continue

        end = index + 1
        while end < len(working_lines):
            next_text = working_lines[end].text.strip()
            if allow_group_headers and \
                    _split_group_header_with_tail(next_text)[0] is not None:
                break
            if (
                next_text.startswith("<table")
                or _GROUPED_ANSWER_RE.match(next_text)
                or re.fullmatch(r"[A-Da-d](?:\s*[A-Da-d])+", next_text)
            ):
                break
            if _next_question_no(next_text, end) is not None:
                break
            end += 1
        blocks.append(AnswerBlock(
            "unknown", tuple(working_lines[index:end]), group_id
        ))
        index = end

    return blocks


_MATH_OPERATORS = set("=+-×÷")
_STRONG_PREFIXES = set("；。.$")
_ANSWER_MARK_RE = re.compile(
    r'^\s*(?:答案(?:示例|要点)?\s*\d*\s*[:：]\s*|(?:解|证明|原式|原不等式组)[：:]\s*)'
)
_TRAILING_SCORE_RE = re.compile(r'[（(]\s*(?:共)?\s*\d+(?:\.\d+)?\s*分\s*[）)]\s*$')
_SCORE_BOUNDARY_RE = re.compile(
    r"(?P<score>\d{1,2}\s*分)\s*(?=(?:解|证明|答案)[：:]\s*[（(]\s*1\s*[）)])"
)


def _strip_answer_prefix(text: str) -> str:
    text = _ANSWER_MARK_RE.sub("", text.strip(), count=1)
    while True:
        stripped = _TRAILING_SCORE_RE.sub("", text).rstrip()
        if stripped == text:
            return text
        text = stripped


def _line_start_offsets(text: str) -> set[int]:
    starts = {0}
    starts.update(i + 1 for i, char in enumerate(text) if char == "\n")
    return starts


def _is_inside_math(text: str, pos: int) -> bool:
    """pos 是否落在 `$...$` / `$$...$$` 公式内（按出现顺序成对切换）。

    区分两种「看起来像题号」的裸数字：
    - `9 $x \\neq 5$ 10 ...`：9/10 在公式外，仍是题号（顺义 2025 期末）；
    - `$15cm$`、`$$... + 2 4 0 x ...$$`：数字在公式内，不是题号。
    """
    inside = False
    index = 0
    while index < pos:
        if text[index] != "$":
            index += 1
            continue
        if text.startswith("$$", index):
            inside = not inside
            index += 2
            continue
        inside = not inside
        index += 1
    return inside


def _is_compact_previous(previous_answer: str | None) -> bool:
    """上一段答案是否短且无中文——用来确认「连续内联答案」里的下一个题号。"""
    return bool(
        previous_answer
        and len(previous_answer) <= 40
        and not re.search(r"[\u3400-\u9fff。；;]", previous_answer)
    )


def _marker_allowed(
    text: str,
    match: re.Match[str],
    line_starts: set[int],
    previous_answer: str | None = None,
) -> bool:
    before = text[:match.start()].rstrip()
    previous = before[-1:] if before else ""
    raw_previous = text[match.start() - 1:match.start()] if match.start() else ""
    at_line_start = match.start() in line_starts or not before
    separator = match.group("separator")
    has_separator = separator is not None
    has_dot = separator in {".", "．"}
    separator_end = match.end("separator") if has_separator else match.end()
    followed_by_digit = has_dot and text[separator_end:separator_end + 1].isdigit()

    if raw_previous and (
        (raw_previous.isalnum() and raw_previous != "分")
        or raw_previous in _MATH_OPERATORS
    ):
        return False
    if has_dot and followed_by_digit and not at_line_start:
        return (
            previous in _STRONG_PREFIXES
            or previous == "分"
            or _is_compact_previous(previous_answer)
        )
    if not has_separator:
        # 不带点的题号必须是连写数字；「2 4」这种数字拆开的形式只在带点
        # （`1 3 .`）时成立，否则和公式里的空格数字分不开。
        if re.search(r"\s", match.group("number")):
            return False
        # 小数尾数不是题号：`1.2` 里的 2，前两位是「数字 + 小数点」。
        # SVG 的 `stroke-width="1.2"` 曾被当成第 2 题起点，把第 2 题答案
        # 切成了第 1 题解析里 SVG 的尾巴（自建专项题5/6/7，2026-12-04）。
        if match.start() >= 2:
            left = text[match.start() - 2:match.start()]
            if left[0].isdigit() and left[1] in ".．":
                return False
        after = text[match.end():]
        next_char = after.lstrip()[:1]
        # 「1 分」是分值说明、`2 2 x` 是空格拆开的公式数字，都不是题号。
        if next_char.isdigit() or next_char == "分":
            return False
        if at_line_start:
            return True
        # 行中间的裸题号只有落在公式外才可能成立；公式里的
        # `\therefore x^{2} - 4 x = 4`（4）、`+ 2 4 0 x`（24）、`$15cm$`（15）
        # 一律不是题号（2026-11-27 北京各 85487）。
        if _is_inside_math(text, match.start()):
            return False
        # 公式外的裸题号也得能确认是「新答案的起点」，否则教学答案里的
        # `(2) 28;`、`（2 分）` 会被当成第 28/2 题，把上一题拦腰截断。
        followed_by_math = after.lstrip().startswith("$")
        return (
            followed_by_math
            or previous in _STRONG_PREFIXES
            or previous == "分"
        )
    return (
        at_line_start
        or raw_previous.isspace()
        or previous in _STRONG_PREFIXES
        or previous == "分"
        or previous in ")]）】"
    )


def _find_marker(
    text: str,
    start: int,
    expected_no: int,
    line_starts: set[int],
    previous_marker_end: int | None = None,
) -> re.Match[str] | None:
    digits = r"\s*".join(str(expected_no))
    pattern = re.compile(
        # `(?!\d)` 不能省：否则「…+ 240x …」里的 24 会被当成第 24 题的题号，
        # 把第 23 题答案从数字中间切开（2026-11-27 北京各 85487 实测）。
        rf"(?<!\d)(?P<number>{digits})(?!\d)\s*(?P<separator>[.．、])?"
        rf"(?:\s*(?=\S)|(?=\n|$))"
    )
    for match in pattern.finditer(text, start):
        previous_answer = (
            text[previous_marker_end:match.start()].strip()
            if previous_marker_end is not None
            else None
        )
        if _marker_allowed(text, match, line_starts, previous_answer):
            return match
    return None


def parse_numbered_block(
    block: AnswerBlock,
    expected_numbers: list[int],
    *,
    later_numbers: set[int] | frozenset[int] = frozenset(),
    self_built: bool = False,
) -> tuple[list[AnswerFragment], list[AnswerIssue]]:
    """按期望题号切分统一编号块，答案正文保留原始换行。

    ``later_numbers``：后续答案块自己的题号。块尾按重复小问号补拆下一题时，
    若下一题已有独立块（如自建卷每题单列一块），不能再从本块里劈一份——
    否则答案正文里按「答案/思路/详解」重复出现的 `(1)(2)` 会被误判成下一题，
    抢走真正下一题的答案（2026-12-30 西城数学错题整理）。

    ``self_built``：自建卷每题已单独成块（见 ``split_answer_blocks``），
    块内只取首行题号；正文「思路/解析」里的 `1. 2. 3.` 编号列表不再当题号。
    """
    if self_built:
        expected_numbers = expected_numbers[:1]
    text = "\n".join(line.text for line in block.lines)
    starts = _line_start_offsets(text)
    markers: list[tuple[int, re.Match[str]]] = []
    cursor = 0
    previous_marker_end: int | None = None
    for number in expected_numbers:
        marker = _find_marker(
            text, cursor, number, starts, previous_marker_end,
        )
        if marker is None:
            continue
        markers.append((number, marker))
        cursor = marker.end()
        previous_marker_end = marker.end()

    fragments: list[AnswerFragment] = []
    issues: list[AnswerIssue] = []
    for index, (number, marker) in enumerate(markers):
        has_next = index + 1 < len(markers)
        end = markers[index + 1][1].start() if has_next else len(text)
        if has_next and end > 0 and text[end - 1] == "$":
            end -= 1
        answer = text[marker.end():end].strip()
        current_formula = marker.start() > 0 and text[marker.start() - 1] == "$"
        if current_formula and answer.endswith("$"):
            answer = answer[:-1].rstrip()
        answer = _strip_answer_prefix(answer)
        line_start = block.lines[0].line_no
        line_end = block.lines[-1].line_no
        answer_parts = [(number, answer)]
        next_marker_no = markers[index + 1][0] if has_next else None
        next_expected = next(
            (candidate for candidate in expected_numbers if candidate > number),
            None,
        )
        missing_numbers = (
            [candidate for candidate in expected_numbers
             if number < candidate < next_marker_no]
            if next_marker_no is not None
            else []
        )
        if missing_numbers:
            boundary = _SCORE_BOUNDARY_RE.search(answer)
            if len(missing_numbers) == 1 and boundary is not None:
                head = answer[:boundary.end()].strip()
                tail = _strip_answer_prefix(answer[boundary.end():])
                answer_parts = [(number, head), (missing_numbers[0], tail)]
            elif len(missing_numbers) == 1:
                split = _split_missing_number_by_subquestion(
                    answer, missing_numbers[0],
                )
                if split is None:
                    issues.append(AnswerIssue(
                        code="answer_number_gap_ambiguous",
                        severity="error",
                        message=(
                            f"第 {number} 与 {next_marker_no} 题之间缺少"
                            f"第 {missing_numbers[0]} 题号，边界不确定，当前块不写入"
                        ),
                        question_no=missing_numbers[0],
                        line_start=line_start,
                        line_end=line_end,
                        excerpt=answer[:200],
                    ))
                    continue
                head, tail = split
                answer_parts = [(number, head), (missing_numbers[0], tail)]
                issues.append(AnswerIssue(
                    code="answer_number_gap_repaired",
                    severity="warning",
                    message=(
                        f"第 {missing_numbers[0]} 题号缺失，"
                        "依据重复小问号拆分"
                    ),
                    question_no=missing_numbers[0],
                    line_start=line_start,
                    line_end=line_end,
                    excerpt=tail[:200],
                ))
                first_sub = _TOP_SUBQUESTION_RE.search(tail)
                if first_sub and int(first_sub.group("label")) > 1:
                    issues.append(AnswerIssue(
                        code="answer_subquestion_missing",
                        severity="warning",
                        message=(
                            f"第 {missing_numbers[0]} 题答案从"
                            f"小问({first_sub.group('label')})开始，"
                            "前序小问缺失"
                        ),
                        question_no=missing_numbers[0],
                        line_start=line_start,
                        line_end=line_end,
                        excerpt=tail[:200],
                    ))
            else:
                for missing_no in missing_numbers:
                    issues.append(AnswerIssue(
                        code="answer_number_gap_ambiguous",
                        severity="error",
                        message=(
                            f"第 {number} 与 {next_marker_no} 题之间缺少"
                            f"第 {missing_no} 题号，边界不确定，当前块不写入"
                        ),
                        question_no=missing_no,
                        line_start=line_start,
                        line_end=line_end,
                        excerpt=answer[:200],
                    ))
                continue
        elif (
            not has_next
            and next_expected == number + 1
            and next_expected not in later_numbers
        ):
            split = _split_missing_number_by_subquestion(
                answer, next_expected,
            )
            if split is not None:
                head, tail = split
                answer_parts = [(number, head), (next_expected, tail)]
                issues.append(AnswerIssue(
                    code="answer_number_gap_repaired",
                    severity="warning",
                    message=(
                        f"第 {next_expected} 题号缺失，"
                        "依据重复小问号拆分"
                    ),
                    question_no=next_expected,
                    line_start=line_start,
                    line_end=line_end,
                    excerpt=tail[:200],
                ))
                first_sub = _TOP_SUBQUESTION_RE.search(tail)
                if first_sub and int(first_sub.group("label")) > 1:
                    issues.append(AnswerIssue(
                        code="answer_subquestion_missing",
                        severity="warning",
                        message=(
                            f"第 {next_expected} 题答案从"
                            f"小问({first_sub.group('label')})开始，"
                            "前序小问缺失"
                        ),
                        question_no=next_expected,
                        line_start=line_start,
                        line_end=line_end,
                        excerpt=tail[:200],
                    ))
        if len(answer_parts) == 1 and not missing_numbers and (
            (has_next and markers[index + 1][0] == number + 2)
            or (not has_next and next_expected == number + 1)
        ):
            boundary = _SCORE_BOUNDARY_RE.search(answer)
            if boundary is not None:
                head = answer[:boundary.end()].strip()
                tail = _strip_answer_prefix(answer[boundary.end():])
                answer_parts = [(number, head), (number + 1, tail)]
        for answer_no, answer_text in answer_parts:
            if not answer_text:
                issues.append(AnswerIssue(
                    code="answer_empty",
                    severity="error",
                    message=f"第 {answer_no} 题答案为空",
                    question_no=answer_no,
                    line_start=line_start,
                    line_end=line_end,
                    excerpt="",
                ))
                continue
            fragments.append(AnswerFragment(
                question_no=answer_no,
                text=answer_text,
                block_kind="numbered",
                line_start=line_start,
                line_end=line_end,
            ))
    return fragments, issues


def _split_missing_number_by_subquestion(
    answer: str,
    missing_no: int,
) -> tuple[str, str] | None:
    """用重复顶层小问号拆出缺失题；没有结构证据时返回 None。"""
    seen: set[int] = set()
    for match in _TOP_SUBQUESTION_RE.finditer(answer):
        label = int(match.group("label"))
        if label in seen:
            head = answer[:match.start()].rstrip()
            tail = answer[match.start():].strip()
            if head and tail:
                return head, tail
        seen.add(label)
    return None


def parse_compact_choice(
    block: AnswerBlock,
    expected_numbers: list[int],
) -> tuple[list[AnswerFragment], list[AnswerIssue]]:
    """按题号顺序展开裸字母答案串，数量不等时整串不写。"""
    text = " ".join(line.text for line in block.lines).strip()
    letters = re.findall(r"[A-Da-d]", text)
    line_start = block.lines[0].line_no
    line_end = block.lines[-1].line_no
    if len(letters) < 2 or len(letters) != len(expected_numbers):
        issue = AnswerIssue(
            code="compact_choice_count_mismatch",
            severity="error",
            message=(
                f"裸答案 {len(letters)} 项，期望题号 {len(expected_numbers)} 项，"
                "整串不展开"
            ),
            question_no=None,
            line_start=line_start,
            line_end=line_end,
            excerpt=text[:200],
        )
        return [], [issue]
    return [
        AnswerFragment(
            question_no=number,
            text=letter.upper(),
            block_kind="compact_choice",
            line_start=line_start,
            line_end=line_end,
        )
        for number, letter in zip(expected_numbers, letters)
    ], []


def parse_grouped_answer_block(
    block: AnswerBlock,
    expected_numbers: list[int],
) -> tuple[list[AnswerFragment], list[AnswerIssue]]:
    """展开 `起始-结束: 答案串`；数量或范围不一致时整块不写。"""
    text = "\n".join(line.text for line in block.lines).strip()
    match = _GROUPED_ANSWER_RE.match(text)
    line_start = block.lines[0].line_no
    line_end = block.lines[-1].line_no
    if match is None:
        return [], [AnswerIssue(
            code="answer_block_unparsed",
            severity="error",
            message="未知答案块，未做猜测",
            question_no=None,
            line_start=line_start,
            line_end=line_end,
            excerpt=text[:200],
        )]

    start, end = int(match.group("start")), int(match.group("end"))
    numbers = list(range(start, end + 1))
    allowed = set(expected_numbers)
    if start > end or any(number not in allowed for number in numbers):
        return [], [AnswerIssue(
            code="grouped_answer_out_of_scope",
            severity="error",
            message=f"区间答案 {start}-{end} 超出目标试卷题号",
            question_no=None,
            line_start=line_start,
            line_end=line_end,
            excerpt=text[:200],
        )]

    raw = match.group("answers").strip()
    tokens = [token for token in re.split(r"[\s,，、]+", raw) if token]
    if len(tokens) != len(numbers):
        compact = re.sub(r"[\s,，、]+", "", raw)
        if re.fullmatch(r"[A-Ha-h]+", compact):
            tokens = list(compact)
    if len(tokens) != len(numbers) or any(
        not re.fullmatch(r"[A-Ha-h]{1,4}", token) for token in tokens
    ):
        return [], [AnswerIssue(
            code="grouped_answer_count_mismatch",
            severity="error",
            message=(
                f"区间答案 {start}-{end} 声明 {len(numbers)} 题，"
                f"实际 {len(tokens)} 个答案，整段不展开"
            ),
            question_no=None,
            line_start=line_start,
            line_end=line_end,
            excerpt=text[:200],
        )]

    return [
        AnswerFragment(
            question_no=number,
            text=token.upper(),
            block_kind="grouped",
            line_start=line_start,
            line_end=line_end,
        )
        for number, token in zip(numbers, tokens)
    ], []


# OCR 常把题号行里的某一格识别成「9.」（石景山 2024 物理实测）：多出来的点
# 不能只让那一题失效，否则整行都不是数字行、这组答案全丢。
_CELL_DIGITS_RE = re.compile(r"^\d{1,2}[.．]?$")
_CELL_CHOICE_RE = re.compile(r"^[A-D]{1,4}$")
_CELL_SPACED_CHOICE_RE = re.compile(r"^[A-D](?:\s+[A-D]){0,3}$")
_ANSWER_LABEL_RE = re.compile(r"答案|选项|解答|answer|key", re.IGNORECASE)


def _cell_number(text: str) -> int:
    """题号格转 int：去掉 OCR 多贴的点号。"""
    return int(re.sub(r"[.．]$", "", text.strip()))


def _compact_choice_cells(cells: list[str]) -> list[str]:
    """把空格分隔的多选答案格（'A B C'）压成连续字母（'ABC'）。"""
    return [re.sub(r"\s+", "", c) if _CELL_SPACED_CHOICE_RE.match(c) else c
            for c in cells]


@dataclass(frozen=True)
class _TableCell:
    text: str
    colspan: int = 1


_IMG_TAG_RE = re.compile(
    r"<img\b[^>]*\bsrc\s*=\s*[\"']([^\"']+)[\"'][^>]*>", re.IGNORECASE
)


def _cell_text(body: str, keep_media: bool = False) -> str:
    """单元格 HTML → 文本。keep_media 时把 `<img src>` 还原成 Markdown 图片。

    答案格里嵌图（丰台 2026 物理 20/26 题的小问就是电路图）时，整格剥标签
    会把答案变成空串；只有「逐行题号+答案」版式需要保留图，选择题格子保持
    纯文本（否则图会被当成非选项内容，整组被跳过）。
    """
    if keep_media:
        body = _IMG_TAG_RE.sub(lambda m: f"![]({m.group(1)})", body)
    return html.unescape(re.sub(r"<[^>]+>", "", body)).strip()


def _table_cell_rows(
    line: str, *, keep_media: bool = False
) -> list[list[_TableCell]]:
    """HTML 表格 → 行×单元格（保留题号/答案格的 colspan）。"""
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", line, re.DOTALL)
    result: list[list[_TableCell]] = []
    for row in rows:
        cells: list[_TableCell] = []
        for attrs, body in re.findall(
            r"<td([^>]*)>(.*?)</td>", row, re.DOTALL
        ):
            span_match = re.search(
                r"\bcolspan\s*=\s*[\"']?(\d+)", attrs, re.IGNORECASE
            )
            colspan = int(span_match.group(1)) if span_match else 1
            cells.append(_TableCell(
                text=_cell_text(body, keep_media=keep_media),
                colspan=max(1, colspan),
            ))
        result.append(cells)
    return result


def _table_rows(line: str) -> list[list[str]]:
    """HTML 表格 → 行×格文本（剥标签、去首尾空白；rowspan/colspan 只留空文本）。"""
    return [
        [cell.text for cell in row]
        for row in _table_cell_rows(line)
    ]


def _strip_leading_label(cells: list[str], ok) -> list[str]:
    """丢掉行首「不是内容」的那一格。"""
    body = list(cells)
    if body and body[0] and not ok(body[0]):
        body = body[1:]
    return body


def _number_cells(cells: list[str]) -> list[str]:
    """取出题号行的数字格；不是题号行返回 []。"""
    body = _strip_leading_label(cells, lambda c: bool(_CELL_DIGITS_RE.match(c)))
    while body and not body[-1]:
        body.pop()
    if len(body) >= 2 and all(_CELL_DIGITS_RE.match(c) for c in body):
        return body
    return []


def _choice_body(cells: list[str]) -> list[str]:
    body = _strip_leading_label(_compact_choice_cells(cells),
                                lambda c: bool(_CELL_CHOICE_RE.match(c)))
    while body and not body[-1]:
        body.pop()
    return body


def _looks_like_choice_row(cells: list[str]) -> bool:
    """像答案行（全是 A–D 组合），但未必和题号行对齐。"""
    body = _choice_body(cells)
    return len(body) >= 2 and any(body) and all(
        not c or _CELL_CHOICE_RE.match(c) for c in body)


def _choice_cells(cells: list[str], expected: int) -> list[str]:
    """取出答案行的选项格；不是答案行、或列数对不上返回 []。"""
    body = _choice_body(cells)
    if len(body) == expected + 1 and body[0] == "":
        body = body[1:]
    if len(body) == expected and any(body) and all(
            not c or _CELL_CHOICE_RE.match(c) for c in body):
        return body
    return []


def _is_answer_label(cell: str) -> bool:
    """答案表行首标签（答案/选项/正确答案/answer/key…）。"""
    text = re.sub(r"[\s:：]+", "", cell or "")
    return bool(text and _ANSWER_LABEL_RE.search(text))


def _freeform_cells(cells: list[str], expected: int) -> list[str]:
    """提取带「答案」标签的自由文本答案格。"""
    body = list(cells)
    while body and not body[-1]:
        body.pop()
    if len(body) == expected + 1:
        if not _is_answer_label(body[0]):
            return []
        body = body[1:]
    else:
        return []
    if len(body) != expected or not any(c.strip() for c in body):
        return []
    return body


def _span_aligned_answers(
    number_row: list[_TableCell],
    answer_row: list[_TableCell],
) -> dict[int, str]:
    """按题号行的 colspan 把答案格合并回每一题。"""
    header = list(number_row)
    if header and not _CELL_DIGITS_RE.match(header[0].text):
        header = header[1:]
    if len(header) < 2 or not all(
        _CELL_DIGITS_RE.match(cell.text) for cell in header
    ):
        return {}

    answer_cells = list(answer_row)
    labeled = bool(answer_cells and _is_answer_label(answer_cells[0].text))
    if labeled:
        answer_cells = answer_cells[1:]

    slots: list[str] = []
    for cell in answer_cells:
        slots.append(cell.text)
        slots.extend("" for _ in range(cell.colspan - 1))

    header_width = sum(cell.colspan for cell in header)
    if len(slots) != header_width:
        return {}
    if not labeled and not all(
        not text or _CELL_CHOICE_RE.match(_compact_choice_cells([text])[0])
        for text in slots
    ):
        return {}

    result: dict[int, str] = {}
    offset = 0
    for cell in header:
        values = slots[offset:offset + cell.colspan]
        offset += cell.colspan
        merged = "；".join(value for value in values if value)
        if merged:
            result[_cell_number(cell.text)] = merged
    return result


def _parse_horizontal(
    rows: list[list[str]],
    cell_rows: list[list[_TableCell]] | None = None,
) -> dict[int, str]:
    """横向表：数字行 + 下一行答案行，一张表里可以有多组。"""
    result: dict[int, str] = {}
    for i in range(len(rows) - 1):
        nums = _number_cells(rows[i])
        if not nums:
            continue
        answers = _choice_cells(rows[i + 1], len(nums))
        if not answers:
            answers = _freeform_cells(rows[i + 1], len(nums))
        if not answers and cell_rows is not None:
            aligned = _span_aligned_answers(cell_rows[i], cell_rows[i + 1])
            if aligned:
                result.update(aligned)
                continue
        if not answers:
            if _looks_like_choice_row(rows[i + 1]):
                print(f"[WARN] 答案表列数不齐（题号 {nums[:3]}…，答案 "
                      f"{len(_choice_body(rows[i + 1]))} 格），该组不写", flush=True)
            continue
        for n, a in zip(nums, answers):
            if a:
                result[_cell_number(n)] = a
    return result


def _parse_vertical(rows: list[list[str]]) -> dict[int, str]:
    """纵向表：一行一对「题号 | 答案」，表头行自动跳过。"""
    result: dict[int, str] = {}
    pairs = 0
    has_answer_header = any(
        _is_answer_label(cell)
        for row in rows
        for cell in row
    )
    for row in rows:
        body = [c for c in _compact_choice_cells(row) if c]
        if len(body) != 2 or not _CELL_DIGITS_RE.match(body[0]):
            continue
        if not (_CELL_CHOICE_RE.match(body[1]) or has_answer_header):
            continue
        pairs += 1
        result[_cell_number(body[0])] = body[1]
    return result if pairs >= 2 else {}


# 「1分」「1分1分2分」这类纯分值格；纵向三列表的第三列。
_SCORE_CELL_RE = re.compile(
    r"^\s*\d+(?:\.\d+)?\s*分(?:\s*\d+(?:\.\d+)?\s*分)*\s*$"
)


def _is_score_label(cell: str) -> bool:
    return re.sub(r"[\s:：]+", "", cell or "") in ("得分", "分值")


def _is_number_label(cell: str) -> bool:
    return re.sub(r"[\s:：]+", "", cell or "") in ("题号", "序号")


def _header_roles(rows: list[list[str]]) -> tuple[int | None, list[str] | None]:
    """找到「题号 | 答案 | 得分…」表头，返回行号与逐列角色。

    只认同时含题号标签和答案标签的行。角色按表头文字取，不按位置猜：
    多出来的「备注」「评分标准」列归 other，不会被拼进答案。
    """
    for index, row in enumerate(rows):
        texts = [cell.strip() for cell in row]
        if len(texts) < 2:
            continue
        if not any(_is_number_label(text) for text in texts):
            continue
        if not any(_is_answer_label(text) for text in texts):
            continue
        roles = []
        for text in texts:
            if _is_number_label(text):
                roles.append("number")
            elif _is_score_label(text):
                roles.append("score")
            elif _is_answer_label(text):
                roles.append("answer")
            else:
                roles.append("other")
        return index, roles
    return None, None


def _parse_vertical_scored(rows: list[list[str]]) -> dict[int, str]:
    """纵向逐行答案表：一行一题，题号在首格，答案在中间，得分是版面信息。

    石景山 2025 物理：实验/科普/计算题的答案表是「题号 | 答案 | 得分」，
    第二列是自由文本（含公式、电路图），第三列写「1分1分2分」。旧
    `_parse_vertical` 写死「恰好两格且只认 A-D」，整卷 16 题以后答案全空。

    有表头时按**表头角色**取答案列（支持 4 列及以上的「答案1 | 答案2 |
    得分 | 备注」）；没有表头时退回「首格题号、末格分值、中间都是答案」，
    且超过 3 格不猜（防止把「得分 | 备注」拼进答案）。

    续行（rowspan 合并后第二行起只剩 `I_1/A`、`答案2:…`）归上一题；表头行
    和空行跳过。
    """
    header_index, roles = _header_roles(rows)
    result: dict[int, str] = {}
    current: int | None = None
    scored_rows = 0

    def _answer_of(body: list[str]) -> str:
        # 只按「最后一格本身是分值」丢，不能因为有「得分」表头就无条件丢：
        # rowspan 续行（`I_1/A`）行尾的空格被裁掉后，唯一剩下的那格就是答案。
        if body and _SCORE_CELL_RE.match(body[-1]):
            body = body[:-1]
        return "".join(cell for cell in body if cell).strip()

    for index, row in enumerate(rows):
        if index == header_index:
            continue
        cells = _compact_choice_cells([cell.strip() for cell in row])
        while cells and not cells[-1]:
            cells.pop()
        if not cells:
            continue
        if _is_score_label(cells[0]):
            continue

        if _CELL_DIGITS_RE.match(cells[0]):
            if _SCORE_CELL_RE.match(cells[-1]):
                scored_rows += 1
            if roles is not None and len(cells) == len(roles):
                answer = "".join(
                    cell for cell, role in zip(cells, roles) if role == "answer"
                ).strip()
            else:
                # 表头对不上、又没有表头时，超过三格说明有不认识的列，不猜。
                if len(cells) > 3:
                    continue
                answer = _answer_of(cells[1:])
            current = _cell_number(cells[0]) if answer else None
            if answer:
                result[current] = answer
            continue

        # 续行：只接在已切出的题后面，且只收非分值格（`答案2:…`、`I_1/A`）。
        if current is None or _SECTION_LABEL_RE.match(cells[0]):
            continue
        extra = _answer_of(cells)
        if extra:
            result[current] = f"{result[current]}\n{extra}"

    if header_index is None:
        # 没有表头时必须至少两行带分值才认，避免把普通三列表当答案。
        if scored_rows < 2:
            return {}
    return result


_NUMBERED_ANSWER_CELL_RE = re.compile(
    r"^\s*(\d{1,2})\s*[.．]\s*(.+?)\s*$"
)
# 「题号(分值)」标签格：`16(4分)` / `21（4分）`。分值只是版面信息。
_SCORED_LABEL_RE = re.compile(
    r"^\s*(\d{1,2})\s*[（(]\s*\d+(?:\.\d+)?\s*分\s*[）)]\s*$"
)
# 大题标题行（`四、科普阅读题(共4分)`）：同表里的分区标题，不是上一题的续行。
_SECTION_LABEL_RE = re.compile(r"^\s*[一二三四五六七八九十]+\s*、")


def _parse_cell_numbered(
    rows: list[list[_TableCell]]
) -> dict[int, str]:
    """解析每格都写成「题号. 答案」的答案网格。"""
    result: dict[int, str] = {}
    for row in rows:
        for cell in row:
            text = cell.text.strip()
            if not text:
                continue
            match = _NUMBERED_ANSWER_CELL_RE.match(text)
            if match is None:
                return {}
            result[int(match.group(1))] = match.group(2).strip()

    numbers = list(result)
    if len(numbers) < 2:
        return {}
    if numbers != list(range(numbers[0], numbers[-1] + 1)):
        return {}
    return result


def answer_table_numbers(line: str) -> set[int]:
    """这张表里声明了有答案的题号集合。"""
    return {_cell_number(n) for row in _table_rows(line) for n in _number_cells(row)}


def _parse_scored_rows(cell_rows: list[list[_TableCell]]) -> dict[int, str]:
    """逐行「题号(分值) | 答案正文」版式（丰台 2026 物理答案表）。

    题号带分值（`17(2分)`），答案在右侧一格（常带 colspan）。旧的三条分支都
    要求题号是纯数字，整张表被判成非答案表 → 17–26 题答案全空。

    只认首格形如 `N(分)` 的行：分值汇总表（`题号|16|17` + `分值|4|4`）与
    实验数据行（`U1/V`）都不匹配，所以一行也当答案，不要求成组出现
    （科普阅读题的小表只有一行 `24(4分)`）。

    带标签行之后的续行（答案格里的数据记录表 `U1/V`、评分说明）归上一题：
    「(2) 画出实验数据记录表格」的答案就是那张表的行标题，丢掉只剩「(2)」。
    大题标题（`四、科普阅读题(共4分)`）不是续行，跳过。
    """
    result: dict[int, str] = {}
    current: int | None = None
    for row in cell_rows:
        cells = [cell.text for cell in row]
        while cells and not cells[-1]:
            cells.pop()
        if not cells:
            continue
        match = _SCORED_LABEL_RE.match(cells[0])
        if match is not None:
            # 同一题的答案可能被拆成多格（`(1)…` + 图 + `(2)…`）；不插分隔符，
            # 保持原卷的连续写法。
            answer = "".join(cell for cell in cells[1:] if cell).strip()
            current = int(match.group(1)) if answer else None
            if answer:
                result[current] = answer
            continue
        if current is None or _SECTION_LABEL_RE.match(cells[0]):
            continue
        extra = " | ".join(cell for cell in cells if cell).strip()
        if extra:
            result[current] = f"{result[current]}\n{extra}"
    return result


def parse_answer_table(line: str) -> dict[int, str]:
    """解析 HTML 答案表（题号→答案），按版式分派而非按位置猜。"""
    # 「N(分) | 答案」逐行版式先判：它的标签格天生带分值，别的分支不会认；
    # 单行小表（科普阅读题只有 24 一题）也要能读，故不套 len(rows) < 2。
    scored = _parse_scored_rows(_table_cell_rows(line, keep_media=True))
    if scored:
        return scored
    cell_rows = _table_cell_rows(line)
    rows = [[cell.text for cell in row] for row in cell_rows]
    if len(rows) < 2:
        return {}
    media_rows = [
        [cell.text for cell in row]
        for row in _table_cell_rows(line, keep_media=True)
    ]
    return (
        _parse_horizontal(rows, cell_rows)
        or _parse_vertical_scored(media_rows)
        or _parse_vertical(rows)
        or _parse_cell_numbered(cell_rows)
    )
