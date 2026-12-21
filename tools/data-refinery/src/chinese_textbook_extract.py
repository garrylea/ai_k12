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
from interpretation_split import attribute_terms, join_sentences

TOC_SCAN_PAGES = 12
TOC_BATCH_PAGES = 6   # deepseek-flash 上下文 1M，一次可放 5–6 张图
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

def offset_mode(pairs: list[tuple[int, int]], min_samples: int = 1,
                min_share: float = 0.5) -> int | None:
    """取页码偏移；只要有一个可读样本就能定偏移，多个样本仍要求过半一致。"""
    if len(pairs) < min_samples:
        return None
    counts: dict[int, int] = {}
    for img, printed in pairs:
        diff = img - printed
        counts[diff] = counts.get(diff, 0) + 1
    offset, n = max(counts.items(), key=lambda kv: kv[1])
    if len(pairs) == 1:
        return offset
    return offset if n / len(pairs) > min_share else None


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


# ---------- 正文 + 字词 + 译文提取 ----------

_REQUIRED_PASSAGE_KEYS = (
    "found", "work_title", "author", "dynasty", "genre", "form", "body",
    "sentences", "key_terms", "full_translation", "source_pages", "complete",
    "uncertain", "notes",
)


def normalize_body(raw: str) -> str:
    text = re.sub(r"\$\^\{[^}]*\}\$", "", raw or "")
    return re.sub(r"\s+", "", text)


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def build_passage_user_prompt(title: str, author: str, next_title: str,
                              page_nos: list[int]) -> str:
    ordered = "；".join(
        f"第{i + 1}张=page_{n:03d}（图片页序号{n}）" for i, n in enumerate(page_nos)
    )
    return (
        f"请处理目标篇目：《{title}》\n"
        f"目录作者：{author or '（无）'}\n"
        f"下一篇标题（边界，不收录其内容）：{next_title or '（无）'}\n"
        f"图片顺序与图片页序号：{ordered}\n"
        "请只输出 JSON。"
    )


def validate_passage_payload(data: dict) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["输出不是 JSON 对象"]
    for key in _REQUIRED_PASSAGE_KEYS:
        if key not in data:
            errors.append(f"缺少字段 {key}")
    if data.get("genre") not in ("poem", "prose"):
        errors.append(f"genre 非法：{data.get('genre')!r}（只能是 poem 或 prose）")
    if data.get("form") not in ("shi", "ci", "qu", "wen"):
        errors.append(f"form 非法：{data.get('form')!r}")
    body = normalize_body(str(data.get("body") or ""))
    if not body:
        errors.append("body 为空")
    sents = data.get("sentences")
    if not isinstance(sents, list) or not sents:
        errors.append("sentences 必须是非空数组")
    else:
        joined = ""
        for i, s in enumerate(sents):
            if not isinstance(s, dict):
                errors.append(f"sentences[{i}] 不是对象")
                continue
            text = _squash(str(s.get("text") or ""))
            trans = str(s.get("translation") or "").strip()
            if not text:
                errors.append(f"sentences[{i}].text 为空")
            if not trans:
                errors.append(f"sentences[{i}].translation 为空")
            joined += text
        if body and joined != body:
            errors.append("sentences 拼接与 body 不一致（含标点/引号必须逐字相等）")
    terms = data.get("key_terms")
    if not isinstance(terms, list):
        errors.append("key_terms 必须是数组")
    else:
        for i, t in enumerate(terms):
            if not isinstance(t, dict) or not str(t.get("term") or "").strip():
                errors.append(f"key_terms[{i}].term 为空或不是对象")
            elif not str(t.get("gloss") or "").strip():
                errors.append(f"key_terms[{i}].gloss 为空")
    if not str(data.get("full_translation") or "").strip():
        errors.append("full_translation 为空")
    if not isinstance(data.get("source_pages"), list):
        errors.append("source_pages 必须是数组")
    return errors


def window_for(candidate: dict, next_candidate: dict | None, offset: int,
               total_pages: int, max_span: int = MAX_SPAN_PAGES) -> list[int]:
    start = int(candidate["printed_page"]) + offset
    if start < 1 or start > total_pages:
        return []
    initial_end = min(total_pages, start + max_span - 1)
    if next_candidate:
        nxt = int(next_candidate["printed_page"]) + offset
        # 同页组合标题（词四首、古诗词诵读等）共享 printed_page：nxt == start 时
        # 不能把窗口压成 1 页，否则非最后一首必找不到正文；只在严格更晚的页才收紧上界。
        if 1 <= nxt <= total_pages and nxt > start:
            initial_end = min(initial_end, nxt)
    return list(range(start, initial_end + 1))


def extract_passage(client, *, candidate: dict, next_candidate: dict | None,
                    offset: int, pages_by_no: dict[int, Path], total_pages: int,
                    max_span: int = MAX_SPAN_PAGES, max_retries: int = 1
                    ) -> tuple[dict | None, list[str], list[str]]:
    prompt = _load_prompt("chinese_passage")
    window = window_for(candidate, next_candidate, offset, total_pages, max_span)
    if not window:
        return None, [f"目标起始页不在课本图片范围内（printed_page={candidate.get('printed_page')}，offset={offset}）"], []
    hard_end = min(total_pages, int(candidate["printed_page"]) + offset + max_span - 1)
    title = str(candidate.get("title") or "")
    author = str(candidate.get("author") or "")
    next_title = str(next_candidate.get("title") or "") if next_candidate else ""
    retries = 0
    last_errors: list[str] = []
    while True:
        user = build_passage_user_prompt(title, author, next_title, window)
        if last_errors:
            user += "\n上次输出未通过校验，请修正以下问题后重新输出完整 JSON：\n- " + "\n- ".join(last_errors)
        try:
            resp = client.complete_with_images(
                prompt, user,
                [encode_image_data_url(pages_by_no[n]) for n in window],
            )
            data = parse_json_object(resp.content)
        except Exception as exc:
            last_errors = [f"调用或解析失败：{exc}"]
            if retries < max_retries:
                retries += 1
                continue
            return None, last_errors, []
        if not data.get("found"):
            return None, ["模型未在给定页中找到目标篇目"], []
        if data.get("uncertain"):
            note = str(data.get("notes") or "无说明")
            return None, [f"模型标记不确定：{note}"], []
        if data.get("complete") is not True:
            if window[-1] < hard_end:
                window.append(window[-1] + 1)
                last_errors = []
                continue
            return None, ["正文未完整且已达最大页数"], []
        errors = validate_passage_payload(data)
        if not errors:
            return data, [], []
        last_errors = errors
        if retries < max_retries:
            retries += 1
            continue
        return None, errors, []


def assemble_item(payload: dict, *, meta: dict, book_name: str, sort_order: int,
                  candidate: dict) -> tuple[dict | None, list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    body = normalize_body(str(payload.get("body") or ""))
    sents_raw = payload.get("sentences") or []
    sentences = [
        {"text": _squash(str(s.get("text") or "")),
         "translation": str(s.get("translation") or "").strip()}
        for s in sents_raw if isinstance(s, dict)
    ]
    if join_sentences([s["text"] for s in sentences]) != body:
        return None, ["切句拼不回正文"], warnings
    input_terms: list[InputKeyTerm] = []
    for t in payload.get("key_terms") or []:
        if isinstance(t, dict):
            input_terms.append(InputKeyTerm(
                term=str(t.get("term") or ""), gloss=str(t.get("gloss") or "")))
    attr = attribute_terms([s["text"] for s in sentences], input_terms, src="textbook")
    for dropped in attr.dropped_terms:
        warnings.append(f"丢弃字词「{dropped}」：在正文里定位不到（挂不到句子）")
    key_terms = attr.key_terms
    full_translation = str(payload.get("full_translation") or "").strip()
    check = check_passage(
        body=body, sentences=[s["text"] for s in sentences],
        translations=[s["translation"] for s in sentences],
        key_terms=key_terms, full_translation=full_translation,
    )
    if not check.ok:
        return None, check.errors, warnings + check.warnings
    warnings.extend(check.warnings)
    cand_author = str(candidate.get("author") or "").strip()
    model_author = str(payload.get("author") or "").strip()
    author = cand_author or model_author
    if cand_author and model_author and cand_author != model_author:
        warnings.append(f"作者分歧：目录作「{cand_author}」，模型作「{model_author}」，已采用目录")
    item = {
        "subject_id": "chinese",
        "work_title": str(candidate["title"]),
        "author": author,
        "dynasty": str(payload.get("dynasty") or "").strip(),
        "body": body,
        "genre": payload["genre"],
        "semester": meta["semester"],
        "grade_band": meta["grade_band"],
        "grade": meta["grade"],
        "_sort_order": sort_order,
        "source_ref": f"{book_name} {candidate.get('unit') or ''}".strip(),
        "verified": 1,
        "key_terms": key_terms,
        "sentences": sentences,
        "full_translation": full_translation,
        "_form": payload["form"],
        "_source_pages": payload.get("source_pages") or [],
        "_needs_review": bool(candidate.get("uncertain") or payload.get("uncertain") or warnings),
        "_review_reasons": list(warnings),
        "_notes": str(payload.get("notes") or "").strip(),
    }
    return item, errors, warnings
