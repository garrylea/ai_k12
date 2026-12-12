"""MinerU md 完整性修复：JSON 块是唯一事实源，md 丢块时按块序插回。

MinerU 的 md _writer 会丢弃 ``page_footnote`` 块；语文卷「注」横线下方的正文
（题后语段、下一大题标题、下一题题干）常被整块判成 footnote 而消失
（2026 海淀二模 / 海淀模拟一 / 西城模拟一 / 东城模拟一）。本模块不猜块语义，
只维护一个可验证的不变量：**除页码/页眉外，每个 JSON 块的文本在 md 中各出现一次**。

**只修 ``page_footnote``**（已验证的丢失类：4 份语文卷 22 块）。不做「全块完整性」：
MinerU 的 md 故意不写 ``header``/``footer``/``aside_text``（运行页眉/水印），
``equation`` 也被 md 重排过；实测全块插回会波及 126 份卷 1661 块（注入页眉/公式噪声）。
其余类型缺失一律不动。

做法：找出 md 中缺失的 page_footnote 块，按 JSON 顺序成串插回「下一个已存在块」之前
（找不到后锚点时退到「上一个已存在块」之后，再退到文末）。
只读 sidecar，不改 md 文件；调用方（extract 的 _load_prepared_text）在内存里用修复后的文本切题。
"""

from __future__ import annotations

import json
import re
from pathlib import Path

# 页码/运行页眉页脚不是正文，缺失也不插回
CHROME_TYPES = frozenset({"page_number", "page_header", "page_footer"})
# 只修复这一类：MinerU md writer 丢弃、但语文卷里实为正文/注释的块
REPAIR_TYPES = frozenset({"page_footnote"})
# 可用于定位插入点的「已存在于 md」块类型（运行页眉/公式不参与锚定）
ANCHOR_TYPES = frozenset({"text", "table", "page_footnote"})


def block_text(item: dict) -> str:
    """块的正文：文本块用 text，表格块用 table_body。"""
    return str(item.get("text") or item.get("table_body") or "").strip()


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def load_raw_blocks(md_path: Path) -> list[dict] | None:
    """读 MinerU JSON sidecar（保留 table_body）；缺少/损坏返回 None。"""
    json_path = Path(md_path).with_suffix(".json")
    if not json_path.exists():
        return None
    try:
        data = json.loads(json_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, list):
        return None
    return [b for b in data if isinstance(b, dict)]


def _line_of(norm_lines: list[str], needle: str) -> int | None:
    if not needle:
        return None
    for i, nl in enumerate(norm_lines):
        if needle in nl:
            return i
    return None


def repair_text(md_text: str, blocks: list[dict]) -> tuple[str, list[dict]]:
    """返回 (修复后文本, 插回块报告)。blocks 为 JSON 原始块数组（按阅读序）。"""
    norm_md = _norm(md_text)
    in_md: list[bool | None] = []   # 可锚定块是否已在 md 中
    missing: list[bool] = []        # 可修复块是否缺失
    for b in blocks:
        t = block_text(b)
        typ = b.get("type")
        if not t or typ in CHROME_TYPES or typ not in ANCHOR_TYPES:
            in_md.append(None)
        else:
            in_md.append(_norm(t) in norm_md)
        missing.append(bool(t) and typ in REPAIR_TYPES and _norm(t) not in norm_md)

    lines = md_text.split("\n")
    norm_lines = [_norm(l) for l in lines]

    # 收集缺失串 → (插入行号, 串起始块序, 文本列表, 报告)
    insertions: list[tuple[int, int, list[str], list[dict]]] = []
    i = 0
    n = len(blocks)
    while i < n:
        if not missing[i]:
            i += 1
            continue
        j = i
        while j < n and missing[j]:
            j += 1
        run = blocks[i:j]
        # 后锚点：串之后第一个已存在块
        anchor_line = None
        k = j
        while k < n and anchor_line is None:
            if in_md[k] is True:
                anchor_line = _line_of(norm_lines, _norm(block_text(blocks[k])))
            k += 1
        if anchor_line is None:
            # 前锚点：串之前最后一个已存在块 → 插在其后
            p = i - 1
            while p >= 0 and anchor_line is None:
                if in_md[p] is True:
                    loc = _line_of(norm_lines, _norm(block_text(blocks[p])))
                    if loc is not None:
                        anchor_line = loc + 1
                p -= 1
        if anchor_line is None:
            anchor_line = len(lines)
        texts = [block_text(b) for b in run]
        report = [
            {"page": b.get("page_idx"), "type": b.get("type"),
             "text": block_text(b), "line": anchor_line + 1}
            for b in run
        ]
        insertions.append((anchor_line, i, texts, report))
        i = j

    if not insertions:
        return md_text, []

    report: list[dict] = []
    for anchor_line, _start, texts, rep in sorted(
            insertions, key=lambda x: (x[0], x[1]), reverse=True):
        lines[anchor_line:anchor_line] = texts
        report = rep + report
    return "\n".join(lines), report


def repair_md(md_path: Path, md_text: str) -> tuple[str, list[dict]]:
    """读 sidecar 并修复；无 sidecar 时原样返回（no-op）。"""
    blocks = load_raw_blocks(md_path)
    if not blocks:
        return md_text, []
    return repair_text(md_text, blocks)
