"""语文古诗文课本图片 → deepseek-flash → chinese_passages 的子步骤 CLI。

由 import_cli.py --chinese-passages 按阶段调用；也可单独调试：
  python src/chinese_textbook_cli.py --toc     --book "七年级 下册"
  python src/chinese_textbook_cli.py --extract --book "七年级 下册"
  python src/chinese_textbook_cli.py --load    --book "七年级 下册"
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from chinese_textbook_client import build_flash_client, preflight_flash
from chinese_textbook_extract import (
    MAX_SPAN_PAGES, TOC_SCAN_PAGES, assemble_item, calibrate_offset,
    extract_passage, extract_toc,
)
from chinese_textbook_images import (
    find_book_dir, list_image_pages, read_book_meta,
)
from config import RefineryConfig
from dictation_loader import DictationLoader
from interpretation_loader import InterpretationLoader

SUBJECT_DIR = "语文"


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="语文古诗文课本图片直读（deepseek-flash）")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--toc", action="store_true")
    group.add_argument("--extract", action="store_true")
    group.add_argument("--load", action="store_true")
    parser.add_argument("--book", required=True, help="课本相对路径或关键词，如 '七年级 下册'")
    parser.add_argument("--input-dir", help="素材根目录（默认 config.input_dir = tools/crawler/data）")
    parser.add_argument("--output-dir", help="产物根目录（默认 config.output_dir/chinese_textbook）")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--offset", type=int, help="手动指定 图片页序号 - 印刷页码")
    parser.add_argument("--limit", type=int, help="只处理前 N 篇（打样）")
    parser.add_argument("--max-pages", type=int, default=MAX_SPAN_PAGES)
    parser.add_argument("--toc-scan-pages", type=int, default=TOC_SCAN_PAGES)
    parser.add_argument("--memorize-required", type=int, choices=(0, 1), default=1)
    parser.add_argument("--overwrite-existing", action="store_true")
    return parser.parse_args(argv)


def _book_out_dir(args, config, meta: dict, book_dir: Path) -> Path:
    root = Path(args.output_dir) if args.output_dir else config.output_dir / "chinese_textbook"
    return root / SUBJECT_DIR / meta["semester"] / book_dir.name


def _paths(args, config, meta, book_dir):
    out = _book_out_dir(args, config, meta, book_dir)
    return {
        "dir": out,
        "candidates": out / "candidates.json",
        "jsonl": out / f"{book_dir.name}.jsonl",
        "review": out / f"{book_dir.name}-review.md",
        "unresolved": out / f"{book_dir.name}-unresolved.md",
    }


def _load_book(args, config):
    input_root = Path(args.input_dir) if args.input_dir else config.input_dir
    book_dir = find_book_dir(input_root, args.book)
    meta = read_book_meta(book_dir)
    return book_dir, meta, list_image_pages(book_dir)


def run_toc(args, config) -> int:
    book_dir, meta, pages = _load_book(args, config)
    paths = _paths(args, config, meta, book_dir)
    client = build_flash_client(config)
    preflight_flash(client)
    candidates = extract_toc(client, pages[: args.toc_scan_pages])
    if args.dry_run:
        print(f"[dry-run] 课本：{book_dir.name}；目录候选 {len(candidates)} 篇")
        for c in candidates:
            print(f"  - {c['title']}（p{c['printed_page']}，{c['unit'] or '单元未知'}）")
        return 0
    paths["dir"].mkdir(parents=True, exist_ok=True)
    paths["candidates"].write_text(
        json.dumps(candidates, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[ok] 目录候选 {len(candidates)} 篇 -> {paths['candidates']}")
    return 0


def _render_review(meta, items, unresolved, warnings) -> str:
    lines = [f"# 古诗文提取过目清单：{meta['title']}", "",
             f"- 通过：**{len(items)}** 篇", f"- 未通过：**{len(unresolved)}** 篇",
             f"- 告警：**{len(warnings)}** 条", "", "## 通过篇目", "",
             "| 篇名 | 作者 | 朝代 | genre | form | 字数 | 句数 | 字词数 | 来源页 | 需复核 |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for it in items:
        flag = "；".join(it.get("_review_reasons") or []) if it.get("_needs_review") else ""
        lines.append(
            f"| {it['work_title']} | {it['author']} | {it['dynasty']} | {it['genre']} | "
            f"{it.get('_form','')} | {len(it['body'])} | {len(it['sentences'])} | "
            f"{len(it['key_terms'])} | {it.get('_source_pages')} | {flag} |"
        )
    if warnings:
        lines += ["", "## 告警", ""] + [f"- {w}" for w in warnings]
    if unresolved:
        lines += ["", "## 未通过", ""] + [f"- {u}" for u in unresolved]
    return "\n".join(lines) + "\n"


def run_extract(args, config) -> int:
    book_dir, meta, pages = _load_book(args, config)
    paths = _paths(args, config, meta, book_dir)
    if not paths["candidates"].exists():
        print(f"[ERROR] 候选清单不存在：{paths['candidates']}（先跑 --toc）")
        return 1
    candidates = json.loads(paths["candidates"].read_text(encoding="utf-8"))
    if args.limit:
        candidates = candidates[: args.limit]
    if not candidates:
        print("[ERROR] 候选清单为空")
        return 1
    pages_by_no = dict(pages)
    total_pages = max(pages_by_no) if pages_by_no else 0
    client = build_flash_client(config)
    preflight_flash(client)
    offset = args.offset if args.offset is not None else calibrate_offset(client, pages)
    items: list[dict] = []
    unresolved: list[str] = []
    warnings: list[str] = []
    for i, cand in enumerate(candidates):
        nxt = candidates[i + 1] if i + 1 < len(candidates) else None
        try:
            payload, errs, w = extract_passage(
                client, candidate=cand, next_candidate=nxt, offset=offset,
                pages_by_no=pages_by_no, total_pages=total_pages,
                max_span=args.max_pages,
            )
            warnings.extend(f"《{cand['title']}》{x}" for x in w)
            if payload is None:
                unresolved.append(f"《{cand['title']}》：{'；'.join(errs)}")
                continue
            item, aerrs, awarns = assemble_item(
                payload, meta=meta, book_name=meta["title"],
                sort_order=len(items) + 1, candidate=cand,
            )
            warnings.extend(f"《{cand['title']}》{x}" for x in awarns)
            if item is None:
                unresolved.append(f"《{cand['title']}》：{'；'.join(aerrs)}")
                continue
            items.append(item)
        except Exception as exc:
            unresolved.append(f"《{cand['title']}》：{type(exc).__name__}: {exc}")
    if args.dry_run:
        print(f"[dry-run] 通过 {len(items)} 篇，未通过 {len(unresolved)} 篇")
        for u in unresolved:
            print(f"  - {u}")
        return 0
    paths["dir"].mkdir(parents=True, exist_ok=True)
    with paths["jsonl"].open("w", encoding="utf-8") as f:
        for item in items:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")
    paths["review"].write_text(_render_review(meta, items, unresolved, warnings), encoding="utf-8")
    paths["unresolved"].write_text(
        "# 待人工处理\n\n" + ("\n".join(f"- {u}" for u in unresolved) if unresolved else "（无）") + "\n",
        encoding="utf-8")
    print(f"[ok] 通过 {len(items)} 篇 / 未通过 {len(unresolved)} 篇 -> {paths['jsonl']}")
    return 0 if items or not unresolved else 1


def _read_jsonl(path) -> list[dict]:
    return [json.loads(l) for l in
            Path(path).read_text(encoding="utf-8").splitlines() if l.strip()]


def run_load(args, config) -> int:
    book_dir, meta, _ = _load_book(args, config)
    paths = _paths(args, config, meta, book_dir)
    if not paths["jsonl"].exists():
        print(f"[ERROR] JSONL 不存在：{paths['jsonl']}（先跑 --extract）")
        return 1
    items = _read_jsonl(paths["jsonl"])
    if not items:
        print("[WARN] JSONL 没有可入库的篇目")
        return 1
    if args.dry_run:
        print(f"[dry-run] 将入库 {len(items)} 篇（memorize_required={args.memorize_required}，"
              f"skip_existing={not args.overwrite_existing}）")
        return 0
    dl = DictationLoader(config.db_host, config.db_port, config.db_user,
                         config.db_pass, config.db_name)
    try:
        stats = dl.load_passages(
            items, default_memorize_required=args.memorize_required,
            write_genre=True, skip_existing=not args.overwrite_existing,
            normalize_title_match=True,
        )
    finally:
        dl.close()
    skipped = {tuple(x) for x in stats.get("skipped_existing", [])}
    to_update = [it for it in items if (it["work_title"], it["semester"]) not in skipped]
    interp_updated = 0
    if to_update:
        il = InterpretationLoader(config.db_host, config.db_port, config.db_user,
                                  config.db_pass, config.db_name)
        try:
            istats = il.load_passages(to_update)
            interp_updated = istats.get("updated", 0)
            for s in istats.get("skipped", []):
                print(f"[WARN] 解释内容跳过：{s}")
        finally:
            il.close()
    print(f"[ok] 古诗文入库：基础行 {stats.get('passages_upserted', 0)} 篇，"
          f"跳过已有 {len(skipped)} 篇，解释内容更新 {interp_updated} 篇")
    return 0


def main(argv=None) -> int:
    args = parse_args(argv)
    config = RefineryConfig.from_env()
    if args.toc:
        return run_toc(args, config)
    if args.extract:
        return run_extract(args, config)
    return run_load(args, config)


if __name__ == "__main__":
    raise SystemExit(main())
