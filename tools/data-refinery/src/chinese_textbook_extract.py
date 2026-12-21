"""语文古诗文课本 → deepseek-flash 提取的纯程序部分：目录、偏移、正文 schema/重试/组装。"""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path

from chinese_textbook_client import parse_json_object
from chinese_textbook_images import encode_image_data_url
from extract_cli import _load_prompt
from interpretation_check import check_passage
from interpretation_input import InputKeyTerm, norm_title
from interpretation_split import attribute_terms

TOC_SCAN_PAGES = 12
TOC_BATCH_PAGES = 4
MAX_SPAN_PAGES = 6


def _chunks(seq, size):
    for i in range(0, len(seq), size):
        yield seq[i:i + size]


def _norm_title(text: str) -> str:
    return norm_title(text)


# ---------- 目录抽取 ----------

def _toc_user_prompt(page_nos: list[int]) -> str:
    ordered = "；".join(
        f"第{i + 1}张=page_{n:03d}（图片页序号{n}）" for i, n in enumerate(page_nos)
    )
    return (
        f"图片页序号与顺序：{ordered}。\n"
        "请识别这些页里哪些是目录页，并抽取古诗、词、曲、文言文条目。只输出 JSON。"
    )


def validate_toc_payload(data: dict, sent_pages: set[int]) -> list[dict]:
    if not isinstance(data, dict):
        raise ValueError("目录输出不是 JSON 对象")
    pages = data.get("pages")
    if not isinstance(pages, list):
        raise ValueError("目录输出缺少 pages 数组")
    seen: set[int] = set()
    out: list[dict] = []
    for p in pages:
        if not isinstance(p, dict):
            raise ValueError("pages 中存在非对象项")
        ip = p.get("image_page")
        if not isinstance(ip, int) or isinstance(ip, bool) or ip not in sent_pages:
            raise ValueError(f"返回的 image_page 不在发送的图片页序号里：{ip!r}")
        seen.add(ip)
        if not p.get("is_toc"):
            continue
        entries = p.get("entries") or []
        if not isinstance(entries, list):
            raise ValueError(f"image_page={ip} 的 entries 不是数组")
        for e in entries:
            if not isinstance(e, dict):
                raise ValueError("entries 中存在非对象项")
            if e.get("is_ancient") is not True:
                continue  # 非古诗文条目不关心/不校验，避免现代文无页码把整批打挂
            title = re.sub(r"^\d+\*?\s*", "", str(e.get("title") or "").strip())
            printed = e.get("printed_page")
            if not title or not isinstance(printed, int) or isinstance(printed, bool) or printed <= 0:
                raise ValueError(f"目录条目缺合法 title/printed_page：{e!r}")
            out.append({
                "title": title,
                "author": str(e.get("author") or "").strip(),
                "printed_page": printed,
                "unit": str(e.get("unit") or "").strip(),
                "uncertain": bool(e.get("uncertain", False)),
            })
    missing = sent_pages - seen
    if missing:
        raise ValueError(f"模型未返回这些图片页的结果：{sorted(missing)}")
    return out


def extract_toc(client, page_items: list[tuple[int, Path]], *,
                batch_size: int = TOC_BATCH_PAGES) -> list[dict]:
    prompt = _load_prompt("chinese_toc")
    raw: list[dict] = []
    for batch in _chunks(list(page_items), batch_size):
        nos = [n for n, _ in batch]
        resp = client.complete_with_images(
            prompt, _toc_user_prompt(nos),
            [encode_image_data_url(p) for _, p in batch],
        )
        data = parse_json_object(resp.content)
        raw.extend(validate_toc_payload(data, set(nos)))
    dedup: dict[tuple[str, int], dict] = {}
    for e in raw:
        key = (_norm_title(e["title"]), e["printed_page"])
        dedup.setdefault(key, e)
    return sorted(dedup.values(), key=lambda e: e["printed_page"])


# ---------- 印刷页码偏移 ----------

def offset_mode(pairs: list[tuple[int, int]], min_samples: int = 3,
                min_share: float = 0.5) -> int | None:
    if len(pairs) < min_samples:
        return None
    counts: dict[int, int] = {}
    for img, printed in pairs:
        diff = img - printed
        counts[diff] = counts.get(diff, 0) + 1
    offset, n = max(counts.items(), key=lambda kv: kv[1])
    return offset if n / len(pairs) >= min_share else None


def select_offset_sample_pages(page_nos: list[int]) -> list[int]:
    n = len(page_nos)
    if n == 0:
        raise ValueError("课本没有图片页")
    indices = [min(n - 1, max(0, int(n * f))) for f in (0.25, 0.5, 0.75)]
    out: list[int] = []
    for idx in indices:
        if page_nos[idx] not in out:
            out.append(page_nos[idx])
    for n in page_nos:
        if len(out) >= min(3, len(page_nos)):
            break
        if n not in out:
            out.append(n)
    return out


def _page_number_user_prompt(page_nos: list[int]) -> str:
    ordered = "；".join(
        f"第{i + 1}张=page_{n:03d}（图片页序号{n}）" for i, n in enumerate(page_nos)
    )
    return f"图片顺序与图片页序号：{ordered}。请只输出 JSON。"


def calibrate_offset(client, page_items: list[tuple[int, Path]]) -> int:
    by_no = dict(page_items)
    sample_nos = select_offset_sample_pages(sorted(by_no))
    resp = client.complete_with_images(
        _load_prompt("chinese_page_number"),
        _page_number_user_prompt(sample_nos),
        [encode_image_data_url(by_no[n]) for n in sample_nos],
    )
    data = parse_json_object(resp.content)
    pages = data.get("pages")
    if not isinstance(pages, list):
        raise ValueError("页码校准输出缺少 pages 数组")
    pages_by_no = {p.get("image_page"): p for p in pages if isinstance(p, dict)}
    if set(pages_by_no) != set(sample_nos):
        raise ValueError("页码校准返回的 image_page 与发送的图片页序号不一致")
    pairs: list[tuple[int, int]] = []
    for n in sample_nos:
        p = pages_by_no[n]
        printed = p.get("printed_page")
        if p.get("readable") and isinstance(printed, int) and not isinstance(printed, bool):
            pairs.append((n, printed))
    offset = offset_mode(pairs)
    if offset is None:
        raise ValueError("印刷页码偏移不可靠（样本不足/不一致），请用 --offset 手动指定")
    return offset
