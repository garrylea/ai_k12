"""answer_doc：Markdown 按卷答案文档解析（纯函数层）。

文档格式（spec 2026-09-10 §4.2）：

    # 试卷：<试卷标题>          —— 用于定位 exam_papers（可用库内 title 或素材原名；重名时 CLI 列候选）
    # 试卷                     —— 素材直转出的裸标题；无标题文本，需调用方给 --paper-id
    ## / ### <印刷题号>         —— 对应 paper_questions.question_no；素材直转出用 ###
    答案：<内容，可多行>         —— 必填；公式用 $...$ LaTeX
    思路：<内容，可多行>         —— 可选；写入 questions.approach
    解析：<内容，可多行>         —— 可选；写入 questions.explanation
    题型：calculation           —— 可选；仅需改标时写

另支持 README `--self-built` 段展示、以及答案 PDF 经 MinerU 直转常见的
「裸题号 + `###` 字段小标题」写法（字段小标题的冒号可有可无）：

    # 试卷
    1.
    ### 答案
    A
    ### 思路
    ...
    ### 解析
    ...

两种写法可混用；`1.` 与 `## 1` 都对应 paper_questions.question_no。

多行续接：字段行之后的行（含空行）接续到该字段；空行被保留，字段以
「下一字段行 / 下一题号 / `---` 分隔线 / 文件结束」结束。围栏代码块
（```）内的内容原样保留（含空行与缩进），用于内嵌 `<svg>` 图示。

字段名允许 Markdown 强调（LLM 生成的答案文档常见）：`**答案：** A`、
`**答案**：A`、`__答案：__ A`，以及列表项前缀 `- **答案：** A` 都能识别；
值若整体被 `**…**` / `__…__` 包住会剥掉外层强调（答案按纯文本存库）。
"""

import re
from dataclasses import dataclass, field

from answer_records import AnswerRecord, VALID_TYPES

# 标题兼容两种写法：规范的 `# 试卷：<标题>`，以及素材直转出的裸 `# 试卷`
# （此时没有标题文本，用字面量占位；定位卷靠调用方的 --paper-id）。
HEADING_PAPER_RE = re.compile(r"^#\s*试卷(?:[:：]\s*(.+?))?\s*$")
# 题号兼容 `## 1` 与素材直转出的 `### 1`（只认纯数字标题，带文字的小节标题不算题）。
HEADING_ITEM_RE = re.compile(r"^#{2,3}\s*(\d+)\s*$")
# README --self-built / MinerU 直转写法：题号是独立一行 `1.`，字段用 `### 答案`
# 这类小标题（冒号可有可无）。要求 `1.` 后无正文，避开解析正文里的编号列表。
NUMBERED_ITEM_RE = re.compile(r"^(\d+)[.、]\s*$")
# 字段行容忍 Markdown 强调与列表前缀：`**答案：** A` / `**答案**：A` / `- **答案：** A`
FIELD_RE = re.compile(
    r"^(?:[-*+]\s+)?(?:\*\*|__)?\s*(答案|思路|解析|题型)\s*(?:\*\*|__)?\s*"
    r"[:：]\s*(?:\*\*|__)?\s*(.*)$"
)
# `### 答案` / `### 思路` 这类小标题式字段（group 与 FIELD_RE 对齐）。
HEADING_FIELD_RE = re.compile(r"^#{3,6}\s*(答案|思路|解析|题型)\s*[:：]?\s*(.*)$")
_HR_RE = re.compile(r"^(---|\*\*\*|___)\s*$")
_FIELD_ATTR = {"答案": "answer", "思路": "approach", "解析": "explanation"}
_MULTILINE_FIELDS = ("答案", "思路", "解析")


def _strip_emphasis(value: str) -> str:
    """把整体被 `**…**` / `__…__` 包住的值剥成纯文本；内部还有强调则原样保留。"""
    for mark in ("**", "__"):
        if value.startswith(mark) and value.endswith(mark) and value.count(mark) == 2:
            return value[len(mark):-len(mark)].strip()
    return value



class AnswerDocError(ValueError):
    """文档格式/内容不合法（缺答案、非法题型标注、缺标题等）。"""


@dataclass
class AnswerDocItem:
    no: int
    answer: str = ""
    approach: str = ""
    explanation: str = ""
    type_override: str | None = None


@dataclass
class AnswerDoc:
    title: str = ""
    items: list[AnswerDocItem] = field(default_factory=list)


def parse_answer_doc(text: str) -> AnswerDoc:
    doc = AnswerDoc()
    by_no: dict[int, AnswerDocItem] = {}
    current: AnswerDocItem | None = None
    field_name: str | None = None
    pending_blanks = 0
    in_fence = False

    for raw in text.splitlines():
        line = raw.rstrip()
        stripped = line.strip()

        # 围栏代码块内：原样保留（含空行与缩进），直到闭合围栏
        if in_fence:
            if current is not None and field_name in _MULTILINE_FIELDS:
                attr = _FIELD_ATTR[field_name]
                old = getattr(current, attr)
                setattr(current, attr, f"{old}\n{line}" if old else line)
            if stripped.startswith("```"):
                in_fence = False
            continue

        m = HEADING_PAPER_RE.match(line)
        if m:
            doc.title = m.group(1) or "试卷"
            current, field_name, pending_blanks = None, None, 0
            continue

        m = HEADING_ITEM_RE.match(line) or NUMBERED_ITEM_RE.match(line)
        if m:
            no = int(m.group(1))
            current = by_no.get(no)
            if current is None:
                current = AnswerDocItem(no=no)
                by_no[no] = current
                doc.items.append(current)
            field_name = None
            pending_blanks = 0
            continue

        if current is None:
            continue  # 标题前的杂项行忽略

        m = FIELD_RE.match(line) or HEADING_FIELD_RE.match(line)
        if m:
            field_name = m.group(1)
            value = _strip_emphasis(m.group(2).strip())
            pending_blanks = 0
            if field_name == "题型":
                current.type_override = value or None
            elif value:
                setattr(current, _FIELD_ATTR[field_name], value)
            continue

        if _HR_RE.match(line):
            field_name = None  # 分隔线结束当前字段，自身不进入内容
            pending_blanks = 0
            continue

        if field_name in _MULTILINE_FIELDS:
            if not stripped:
                pending_blanks += 1  # 空行保留为字段内空行，不断开续接
                continue
            attr = _FIELD_ATTR[field_name]
            old = getattr(current, attr)
            sep = "\n" * (pending_blanks + 1) if old else ""
            setattr(current, attr, f"{old}{sep}{stripped}")
            pending_blanks = 0
            if stripped.startswith("```"):
                in_fence = True
            continue

    _validate(doc)
    return doc


def _validate(doc: AnswerDoc) -> None:
    if not doc.title:
        raise AnswerDocError("缺少试卷标题（首行应为「# 试卷」或「# 试卷：<标题>」）")
    if not doc.items:
        raise AnswerDocError("文档中没有任何题目（需要「## / ### <题号>」标记）")
    for it in doc.items:
        if not it.answer.strip():
            raise AnswerDocError(f"第 {it.no} 题缺少「答案：」字段（每题必写答案）")
        if it.type_override is not None and it.type_override not in VALID_TYPES:
            raise AnswerDocError(
                f"第 {it.no} 题题型标注非法：{it.type_override}"
                f"（仅允许 {' | '.join(sorted(VALID_TYPES))}）"
            )


def doc_to_records(doc: AnswerDoc, paper_id: int) -> list[AnswerRecord]:
    """把文档条目转成统一的 AnswerRecord（paper_id + question_no 定位）。"""
    records: list[AnswerRecord] = []
    for it in doc.items:
        records.append(AnswerRecord(
            paper_id=paper_id,
            question_no=it.no,
            answer=it.answer.strip() or None,
            approach=it.approach.strip() or None,
            explanation=it.explanation.strip() or None,
            type=it.type_override,
        ))
    return records
