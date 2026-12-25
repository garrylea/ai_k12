"""MinerU md 完整性修复：JSON 块是唯一事实源，md 丢块时按块序插回。

MinerU 的 md _writer 会丢弃 ``page_footnote`` 块；语文卷「注」横线下方的正文
（题后语段、下一大题标题、下一题题干）常被整块判成 footnote 而消失
（2026 海淀二模 / 海淀模拟一 / 西城模拟一 / 东城模拟一）。本模块不猜块语义，
只维护一个可验证的不变量：**除页码/页眉外，每个 JSON 块的文本在 md 中各出现一次**。

**只修 ``page_footnote``**（已验证的丢失类：4 份语文卷 22 块）。不做「全块完整性」：
MinerU 的 md 故意不写 ``header``/``footer``/``aside_text``（运行页眉/水印），
``equation`` 也被 md 重排过；实测全块插回会波及 126 份卷 1661 块（注入页眉/公式噪声）。
其余类型缺失一律不动。

做法：按 JSON 阅读序把块单调对齐到 md（短标题只认该位置之后的命中，避免
「材料一」误命中别处），找出缺失的 page_footnote 块，按 JSON 顺序成串插回
「下一个已存在块」之前（找不到后锚点时退到「上一个已存在块」之后，再退到文末）。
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


def _match_blocks_in_order(blocks: list[dict], md_text: str) -> tuple[list[int | None], list[int]]:
    """把 JSON 块按阅读序单调对齐到 md 文本，返回每块的命中行号与原始行。

    旧实现用「归一文本是不是全文子串」判存在、用「第一处子串」定锚点 —— 语文卷
    里「材料一 / 材料二」这种极短标题会命中别处（如某题题干末尾粘着的「材料一」），
    导致缺块被插到老远、整卷切题错位（2026 大兴期末 Q15）。这里按块顺序推进
    游标：每个块只能匹配游标之后的内容，且一个块的命中原文本不能被后一块复用。
    """
    lines = md_text.split("\n")
    norm_lines = [_norm(l) for l in lines]
    parts: list[str] = []
    char_line: list[int] = []
    for idx, nl in enumerate(norm_lines):
        parts.append(nl)
        char_line.extend([idx] * len(nl))
    flat = "".join(parts)

    matched_line: list[int | None] = [None] * len(blocks)
    cursor = 0
    for idx, b in enumerate(blocks):
        t = block_text(b)
        typ = b.get("type")
        if not t or typ in CHROME_TYPES or typ not in ANCHOR_TYPES:
            continue
        nt = _norm(t)
        if not nt:
            continue
        pos = flat.find(nt, cursor)
        if pos < 0:
            continue
        matched_line[idx] = char_line[pos] if pos < len(char_line) else max(len(lines) - 1, 0)
        cursor = pos + len(nt)
    return matched_line, lines


def repair_text(md_text: str, blocks: list[dict]) -> tuple[str, list[dict]]:
    """返回 (修复后文本, 插回块报告)。blocks 为 JSON 原始块数组（按阅读序）。"""
    matched_line, lines = _match_blocks_in_order(blocks, md_text)
    missing = [
        bool(_norm(block_text(b))) and b.get("type") in REPAIR_TYPES
        and matched_line[i] is None
        for i, b in enumerate(blocks)
    ]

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
            if matched_line[k] is not None:
                anchor_line = matched_line[k]
            k += 1
        if anchor_line is None:
            # 前锚点：串之前最后一个已存在块 → 插在其后
            p = i - 1
            while p >= 0 and anchor_line is None:
                if matched_line[p] is not None:
                    anchor_line = matched_line[p] + 1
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
