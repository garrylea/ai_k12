"""题解内嵌分段解析：把 答案/解析/详解 标题拆回独立字段。"""

import re
from dataclasses import dataclass


_LABELS = (
    "答案", "正确答案", "参考答案",
    "解析", "分析", "思路", "解题思路",
    "详解", "解答", "点评", "点睛",
)
_TARGET = {
    "答案": "answer", "正确答案": "answer", "参考答案": "answer",
    "解析": "approach", "分析": "approach",
    "思路": "approach", "解题思路": "approach",
    "详解": "explanation", "解答": "explanation",
    "点评": "explanation", "点睛": "explanation",
}
_LABEL_ALT = "|".join(sorted(_LABELS, key=len, reverse=True))

# 括号标签（【分析】/【解答】）允许出现在行内任意位置：教师版题解常把
# 「【分析】…【解答】…」挤在同一行。点号标签（`解析：`）仍要求行首，避免把
# 正文里的「解析：」误当分节。两套匹配合并后按位置切分正文。
_BRACKET_HEADING_RE = re.compile(
    rf"[【\[]\s*(?P<bracket>{_LABEL_ALT})\s*[】\]]"
)
_PLAIN_HEADING_RE = re.compile(
    r"^[ \t]*(?:#{1,6}[ \t]*)?(?:[-*+][ \t]+)?(?:\*\*|__)?[ \t]*"
    rf"(?P<plain>{_LABEL_ALT})[ \t]*(?:\*\*|__)?[ \t]*[:：]",
    re.MULTILINE,
)
_NUMBERED_ANSWER_RE = re.compile(
    r"(?m)^[ \t]*\d{1,2}[ \t]*[.．][ \t]*答案[ \t]*[:：]"
)

# 「解析型」题解没写【答案】，答案藏在【解答】正文里：
#   选择题 `故选：C`（OCR 可能把字母包进 LaTeX：`故选： $\mathrm{...C...}$`）
#   填空题 `故答案为：异种`
#   计算题 `答：（1）…；（2）…`
#   选项字母被 OCR 吃掉时退回 `故 D正确`
_CHOICE_MARK_RE = re.compile(r"故选\s*[:：]?\s*([^\n]*)")
_CHOICE_LETTER_RE = re.compile(r"(?<![A-Za-z])[A-D](?![A-Za-z])")
_CORRECT_OPTION_RE = re.compile(r"故\s*([A-D])\s*正确")
_FILLED_ANSWER_RE = re.compile(r"故答案为\s*[:：]\s*(.+)")
_CALC_ANSWER_RE = re.compile(r"(?m)^[ \t]*答\s*[:：]\s*")
_TRAILING_STRAY_LETTER_RE = re.compile(r"\s+[A-D]\s*$")


@dataclass(frozen=True)
class AnswerSections:
    answer: str
    approach: str
    explanation: str
    recognized: bool
    issues: tuple[str, ...] = ()


def _join(parts: list[str]) -> str:
    return "\n\n".join(part.strip() for part in parts if part.strip())


def _fence_positions(text: str) -> list[int]:
    return [match.start() for match in re.finditer(r"(?m)^[ \t]*```", text)]


def _heading_matches(text: str):
    fences = _fence_positions(text)
    found = []
    for regex in (_BRACKET_HEADING_RE, _PLAIN_HEADING_RE):
        for match in regex.finditer(text):
            inside = sum(1 for pos in fences if pos < match.start()) % 2 == 1
            if not inside:
                found.append(match)
    found.sort(key=lambda m: m.start())
    unique = []
    for match in found:
        if unique and match.start() < unique[-1].end():
            continue
        unique.append(match)
    return unique


def _clean_body(body: str) -> str:
    """去掉分节标签周围残留的 Markdown 标记（`## `、`**`）。"""
    body = body.strip()
    body = re.sub(r"^#{1,6}[ \t]*", "", body)
    body = re.sub(r"[ \t]*#{1,6}[ \t]*$", "", body)
    body = re.sub(r"^(?:\*\*|__)+", "", body.strip())
    body = re.sub(r"(?:\*\*|__)+$", "", body)
    return body.strip()


def _derive_answer(text: str) -> str:
    """没有【答案】标题时，从【解答】正文推导答案；推不出返回空串。"""
    if not text:
        return ""
    match = _FILLED_ANSWER_RE.search(text)
    if match:
        return _clean_derived(match.group(1))
    match = _CALC_ANSWER_RE.search(text)
    if match:
        tail = re.split(r"【点评】", text[match.end():])[0]
        return _clean_derived(tail)
    match = _CHOICE_MARK_RE.search(text)
    if match:
        letters = _CHOICE_LETTER_RE.findall(match.group(1))
        if letters:
            return letters[0]
    match = _CORRECT_OPTION_RE.search(text)
    if match:
        return match.group(1)
    return ""


def _clean_derived(text: str) -> str:
    text = text.strip().lstrip("；;。，,").strip()
    # OCR 常在答案末尾多贴一个孤立的大写字母（`…R_0.$ C`），去掉
    return _TRAILING_STRAY_LETTER_RE.sub("", text).strip()


def split_answer_sections(text: str) -> AnswerSections:
    raw = text or ""
    if len(_fence_positions(raw)) % 2:
        return AnswerSections(raw.strip(), "", "", True, ("unclosed_code_fence",))

    matches = list(_heading_matches(raw))
    if not matches:
        return AnswerSections(raw.strip(), "", "", False)

    issues: list[str] = []
    if _NUMBERED_ANSWER_RE.search(raw):
        issues.append("numbered_answer_heading")

    answer_parts: list[str] = []
    approach_parts: list[str] = []
    explanation_parts: list[str] = []
    preamble = raw[:matches[0].start()].strip()
    if preamble:
        answer_parts.append(preamble)

    answer_headings = 0
    for index, match in enumerate(matches):
        groups = match.groupdict()
        label = groups.get("bracket") or groups.get("plain")
        target = _TARGET[label]
        end = matches[index + 1].start() if index + 1 < len(matches) else len(raw)
        body = _clean_body(raw[match.end():end])
        if target == "answer":
            answer_headings += 1
            if body:
                answer_parts.append(body)
        elif target == "approach" and body:
            approach_parts.append(body)
        elif target == "explanation" and body:
            explanation_parts.append(body)

    if answer_headings > 1:
        issues.append("multiple_answer_sections")

    explanation = _join(explanation_parts)
    approach = _join(approach_parts)
    answer = _join(answer_parts)
    if not answer:
        # 解析型题解（只有【分析】【解答】，无【答案】）从【解答】/【解析】
        # 正文抽答案（选择题常把 `故选：C` 写在【解析】里），抽得到就不算缺失；
        # 抽不到才退回原文并报 issue（由上层丢弃）。
        derived = _derive_answer(explanation) or _derive_answer(approach)
        if derived:
            answer = derived
        else:
            issues.append("answer_body_missing")
            answer = raw.strip()

    return AnswerSections(
        answer=answer,
        approach=approach,
        explanation=explanation,
        recognized=True,
        issues=tuple(issues),
    )


def merge_old_then_new(old: str | None, new: str | None) -> str | None:
    left = (old or "").strip()
    right = (new or "").strip()
    if not right or right in left:
        return left or None
    if not left:
        return right
    return f"{left}\n\n{right}"
