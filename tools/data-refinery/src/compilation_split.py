"""汇编/题集模式：重复题号按出现顺序重编号，并把题后答案拆成标准题解块。

适用形态（2026-12-02 综合题汇编实测）：
- 同一份卷里 8、16、26、27、28 等原卷题号反复出现，代表不同学校的不同题；
- 答案紧跟在每题后，常见 `答案：D`，也有解答题直接以 `（1）∵…` 重新开始、
  不写“答案：”。

本模块只做「文本 -> 标准题干 + 【答案】/【解析】块 + 原题号列表」，
不负责切题与字段拆分；调用方把结果交回 question_splitter 的既有链路。
"""
from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass

from question_splitter import (
    _strip_main_stem_prefix,
    is_group_header,
    is_part_header,
)


_ANSWER_MARK_RE = re.compile(r"答案\s*[:：]")
_SUB_ONE_RE = re.compile(r"^\s*[（(]\s*1\s*[）)]")
_SUB_HIGH_RE = re.compile(r"[（(]\s*[2-9]\s*[）)]|[②③④⑤]")
_SOLUTION_HEAD_RE = re.compile(r"^\s*(?:解|证明)\s*[:：]")
_IMAGE_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_IMAGE_ONLY_RE = re.compile(r"(?:\s*!\[[^\]]*\]\([^)]*\)\s*)+")


@dataclass
class _Segment:
    no: int
    lines: list[str]
    answer: list[str] | None = None
    group_header: str | None = None


def _stem_parts(line: str, strategy) -> tuple[int, str] | None:
    ok, number = strategy.is_stem(line)
    if not ok:
        return None
    return number, _strip_main_stem_prefix(line)


def _is_chrome(line: str) -> bool:
    """汇编分节标题 / 部分标题，既不属于题干也不属于答案。"""
    return is_group_header(line)[0] or is_part_header(line)[0]


def looks_like_compilation(lines: list[str], strategy) -> bool:
    """题号重复足够多时判为汇编/题集，而不是单张卷。

    正常卷也会偶发一两个 OCR 重复题号；这里要求至少 8 个题号，且重复量
    达到四分之一（最少 3 个），避免把普通卷误判。
    """
    numbers: list[int] = []
    for line in lines:
        ok, number = strategy.is_stem(line)
        if ok:
            numbers.append(number)
    if len(numbers) < 8:
        return False
    duplicated = len(numbers) - len(set(numbers))
    repeated_distinct = sum(
        1 for count in Counter(numbers).values() if count >= 2
    )
    return (
        repeated_distinct >= 2
        and duplicated >= max(3, len(numbers) // 4)
    )


def _collect_segments(lines: list[str], strategy) -> list[_Segment]:
    segments: list[_Segment] = []
    current_header: str | None = None
    for line in lines:
        if is_group_header(line)[0] or is_part_header(line)[0]:
            current_header = line.strip()
            continue
        parts = _stem_parts(line, strategy)
        if parts is None:
            if segments:
                segments[-1].lines.append(line)
            continue
        number, body = parts
        segments.append(_Segment(
            no=number, lines=[body], group_header=current_header,
        ))
    return segments


def _merge_answer_reuse(segments: list[_Segment]) -> list[_Segment]:
    """把「同题号、无“答案：”、以（1）重新开始」的段并回上一题作答案。

    综合题汇编里有一类解答题答案直接写成 `27.（1）135°…`，没有“答案：”。
    """
    merged: list[_Segment] = []
    for segment in segments:
        first = next((line.strip() for line in segment.lines if line.strip()), "")
        if (
            merged
            and merged[-1].no == segment.no
            and merged[-1].answer is None
            and _SUB_ONE_RE.match(first)
        ):
            merged[-1].answer = segment.lines
            continue
        merged.append(segment)
    return merged


def _split_question_answer(segment: _Segment) -> None:
    """在题干段里找答案起点：答案： > 第二次（1） > 解/证明：。"""
    if segment.answer is not None:
        return
    lines = segment.lines

    for index, line in enumerate(lines):
        match = _ANSWER_MARK_RE.search(line)
        if match:
            prefix = line[:match.start()].strip()
            question = lines[:index] + ([prefix] if prefix else [])
            segment.lines = question
            segment.answer = [line[match.end():]] + lines[index + 1:]
            return

    seen_high = False
    for index, line in enumerate(lines):
        if _SUB_HIGH_RE.search(line):
            seen_high = True
        if seen_high and _SUB_ONE_RE.match(line):
            segment.lines = lines[:index]
            segment.answer = lines[index:]
            return

    seen_sub = any(
        _SUB_ONE_RE.match(line) or _SUB_HIGH_RE.search(line) for line in lines
    )
    if seen_sub:
        for index, line in enumerate(lines):
            if _SOLUTION_HEAD_RE.match(line):
                segment.lines = lines[:index]
                segment.answer = lines[index:]
                return

    segment.answer = []


def _split_short_answer(answer_lines: list[str]) -> tuple[str, str]:
    """短答案进 answer，长过程进解析。

    返回 (short, rest)。short 为空表示整段都是长过程；rest 里保留图片等
    不适合塞进 answer 的内容。
    """
    text = "\n".join(answer_lines).strip()
    if not text:
        return "", ""
    plain = _IMAGE_RE.sub("", text).strip()
    plain_lines = [line.strip() for line in plain.split("\n") if line.strip()]
    plain_joined = "\n".join(plain_lines)
    if (
        plain_joined
        and len(plain_joined) <= 300
        and len(plain_lines) <= 6
        and not re.search(r"∵|∴", plain_joined)
        and "证明" not in plain_joined
    ):
        images = "\n".join(_IMAGE_RE.findall(text)).strip()
        return plain_joined, images
    return "", text


def build_compilation_text(text: str, strategy) -> tuple[str, list[int]]:
    """把汇编文本改写成「1..N 顺序题号 + 【答案】/【解析】」的标准形态。

    返回 (synthetic_text, original_numbers)。original_numbers 与题目顺序一一
    对应，调用方用它把原题号写进 group_id（仅元数据，不参与组卷）。
    """
    lines = text.split("\n")
    segments = _merge_answer_reuse(_collect_segments(lines, strategy))
    for segment in segments:
        _split_question_answer(segment)

    out: list[str] = []
    original_numbers: list[int] = []
    seq = 0
    last_header: str | None = None
    for segment in segments:
        body = "\n".join(
            line for line in segment.lines if not _is_chrome(line)
        ).strip()
        if not body:
            continue
        if segment.group_header != last_header:
            if segment.group_header:
                out.append(segment.group_header)
            last_header = segment.group_header
        seq += 1
        original_numbers.append(segment.no)
        short, rest = _split_short_answer(segment.answer or [])
        # 短答案后面的纯图片通常是题目配图（MinerU 把右栏图排到了答案行后），
        # 不能跟着答案进 approach，否则题干会被判「缺图」。
        if short and rest and _IMAGE_ONLY_RE.fullmatch(rest.strip()):
            body = f"{body}\n\n{rest.strip()}"
            rest = ""
        out.append(f"{seq}. {body}")
        if short:
            out.append(f"【答案】{short}")
        if rest:
            out.append(f"【解析】{rest}")
        out.append("")
    return "\n".join(out), original_numbers
