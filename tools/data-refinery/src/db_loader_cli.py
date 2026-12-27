"""db_loader 子命令：把 published JSONL 加载进 MySQL（cards + questions）。

- 输入默认 `output/published/`（publish 产物，资产路径已改写）。
- kind 检测：文件名含 试卷/答案 -> questions；否则 -> cards。
- cards：按书目录分组、按页顺序收集，renumber sort_order 后入库；派生 textbook_versions/semesters/units/lessons。
- questions：按文件入库，subject_id 别名归一。
- 幂等：full-reload（按 source 先 DELETE cards/questions 再重插；结构 find-or-create）。
"""

import argparse
import json
from pathlib import Path

from config import RefineryConfig
from db_loader import DbLoader
from material_kind import SCOPE_KIND, kind_of_jsonl
from paper_head import apply_sidecar, load_sidecar, meta_from_sidecar
from paper_meta import parse_paper_meta
from scope_filter import describe, match_scope, scope_from_args
from subject_codes import subject_code_for_parts


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="把 published JSONL 加载进 MySQL")
    parser.add_argument("--input-dir", help="published 输入目录（默认 output/published）")
    parser.add_argument("--source", choices=["all", "zgkao", "smartedu"], default="all", help="素材来源过滤")
    parser.add_argument("--load-toc", action="store_true", help="只 load_toc_structure()，不入库 card（需配合 --toc-path）")
    parser.add_argument("--load-cards", action="store_true", help="只 card/questions 入库，不建骨架")
    parser.add_argument("--toc-path", help="TOC JSON 路径（--load-toc 时必传；--load-cards 时可选）")
    parser.add_argument("--toc-dir", help="TOC 目录（如 output/toc）：--load-toc 遍历目录建骨架；"
                        "--load-cards 时按书自动匹配 merged TOC（先建骨架再挂卡）；优先于 --toc-path")
    parser.add_argument("--purge-business-data", action="store_true",
                        help="full-reload 前清空引用 cards/questions 的业务数据"
                             "（answers/错题本/变式题/作业提交/progress，不可恢复）；"
                             "默认遇业务数据报错退出，防止误删学生数据")
    parser.add_argument("--reload-source", help="只重载指定 source 的试卷题（文件名去扩展名）："
                        "删该卷旧题（含 paper_questions/QKP 关联）后从 published 重插")
    parser.add_argument("--purge-paper-data", action="store_true",
                        help="配合 --reload-source：该卷题被 answers/错题本/变式题等业务表引用时，"
                             "显式删这些业务记录后重载（学生数据不可恢复）")
    parser.add_argument("--subject",
                        help="学科过滤（中文名或 code，如 语文 / chinese），逗号分隔多个；"
                             "按素材路径首段匹配，未命中学科一律不碰")
    parser.add_argument("--stage", help="学段过滤（初中/小学/高中 或 junior/primary/senior），逗号分隔多个")
    parser.add_argument("--term", help="学期过滤（上/下 或 first/second；教材也可写 上册/下册），逗号分隔多个")
    parser.add_argument("--year", help="年份过滤（4 位，仅试卷素材，如 2025），逗号分隔多个")
    parser.add_argument("--file", help="关键词（空格等分隔符分词，所有词都命中相对路径，如 '2025 海淀'）")
    parser.add_argument("--file-exact", help=argparse.SUPPRESS)
    parser.add_argument("--append-paper-id", type=int, help=argparse.SUPPRESS)
    kind_group = parser.add_mutually_exclusive_group()
    kind_group.add_argument("--questions-only", action="store_true", help="只加载试卷题，不碰教材卡")
    kind_group.add_argument("--cards-only", action="store_true", help="只加载教材卡，不碰试卷题")
    parser.add_argument("--dry-run", action="store_true", help="只打印，不入库")
    args = parser.parse_args(argv)
    if args.append_paper_id is not None and args.append_paper_id <= 0:
        parser.error("--append-paper-id 必须是正整数")
    return args


def _match_kind(path: Path, args) -> bool:
    """题/卡类型过滤（--questions-only / --cards-only）。"""
    if args.questions_only and _kind(path) != "questions":
        return False
    if args.cards_only and _kind(path) != "cards":
        return False
    return True


def _resolve_meta(output_dir: Path, rel: str):
    """试卷元数据：文件名优先，文件名不合规时用 sidecar（目录+卷面/用户选择）兜底。

    2026-11-03：手工丢进来的卷子名字不带「试卷」，原先这里返回 None，
    题目入库但不建 exam_papers，学生端看不到整卷。
    """
    meta = parse_paper_meta(rel)
    sidecar = load_sidecar(output_dir, rel)
    if meta is None:
        return meta_from_sidecar(rel, sidecar) if sidecar else None
    # 卷面元数据 sidecar：文件名缺区县/学校时用卷面首屏补，
    # district 不再写「北京各」这种集合名
    return apply_sidecar(meta, sidecar) if sidecar else meta


def _kind(path: Path) -> str:
    """按 JSONL 形状判，形状判不出再退回文件名。

    只看文件名会把「手工丢进来、名字不带试卷二字」的卷子当成教材卡，
    然后在教材路径上崩掉（2026-11-03 北京中学卷实测，题库 0 条）。
    """
    kind = kind_of_jsonl(path)
    if kind is not None:
        return SCOPE_KIND[kind]
    return "questions" if ("试卷" in path.name or "答案" in path.name) else "cards"


def _resolve_book_toc(toc_dir: Path, book_key: str) -> Path | None:
    """按书匹配 TOC：优先 toc_merge 的 merged sidecar，fallback 初始 toc。"""
    for suffix in (".merged.json", ".json"):
        p = toc_dir / f"{book_key}{suffix}"
        if p.exists():
            return p
    return None


def _collect_toc_files(toc_dir: Path) -> list[Path]:
    """收集目录下的 TOC 文件：merged 优先；同名初始 toc 在 merged 存在时跳过。

    排除 merge_report（非 TOC 结构）。
    """
    files: list[Path] = []
    for p in sorted(toc_dir.rglob("*.json")):
        if p.name.endswith(".merge_report.json"):
            continue
        if p.name.endswith(".merged.json"):
            files.append(p)
        elif not p.with_suffix(".merged.json").exists():
            files.append(p)
    return files


def _match_source(name: str, source: str) -> bool:
    if source == "all":
        return True
    if source == "zgkao":
        return "试卷" in name or "答案" in name
    if source == "smartedu":
        return "试卷" not in name and "答案" not in name
    return False


def _run_append_paper(args, cfg) -> int:
    """把 published 的新自建题 JSONL 追加到已有试卷（不新建 exam_papers）。"""
    published_dir = Path(args.input_dir) if args.input_dir else cfg.output_dir / "published"
    scope = scope_from_args(args)
    files = [
        p for p in sorted(published_dir.rglob("*.jsonl"))
        if _match_source(p.name, args.source)
        and match_scope(p.relative_to(published_dir), scope)
        and _match_kind(p, args)
    ]
    if len(files) != 1:
        if not files:
            print("[ERROR] published 下没有匹配到要追加的自建题 JSONL"
                  "（--file-exact / --file 无命中）", flush=True)
        else:
            print(f"[ERROR] published 下命中 {len(files)} 份 JSONL，追加模式只支持一份：",
                  flush=True)
            for p in files:
                print(f"  - {p.relative_to(published_dir).as_posix()}", flush=True)
        return 2
    path = files[0]
    rel = path.relative_to(published_dir).as_posix()
    qs = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
          if line.strip()]
    if not qs:
        print(f"[ERROR] 新自建题切出 0 题，未追加：{rel}", flush=True)
        return 2

    pid = int(args.append_paper_id)
    loader = DbLoader(cfg.db_host, cfg.db_port, cfg.db_user, cfg.db_pass, cfg.db_name)
    try:
        rows = loader._query(
            "SELECT ep.id, ep.title, ep.source_key, ep.year, ep.grade_band, s.code "
            "FROM exam_papers ep JOIN subjects s ON s.id = ep.subject_id "
            "WHERE ep.id = %s",
            (pid,),
        )
        if not rows:
            print(f"[ERROR] 目标试卷 #{pid} 不存在，未追加", flush=True)
            return 2
        row = rows[0]
        paper_code = str(row[5] or "")
        subject_code = subject_code_for_parts(Path(rel).parts, default=None)
        if not subject_code or subject_code != paper_code:
            print(f"[ERROR] 学科不一致，未追加：JSONL 推导={subject_code or '无法推导'}，"
                  f"目标试卷 #{pid} 学科={paper_code or '未知'}", flush=True)
            return 2
        source_leaf = str(row[2] or "").rstrip("/").rsplit("/", 1)[-1]
        result = loader.append_questions_to_paper(
            qs, paper_id=pid, source=source_leaf,
            paper_year=row[3], paper_grade_band=row[4],
            dry_run=args.dry_run,
        )
        if args.dry_run:
            for item in result.get("plan") or []:
                print(f"[dry-run] 偏移 {item['offset']} → "
                      f"group_order={item['group_order']} "
                      f"question_no={item['question_no']} "
                      f"group_id={item['group_id']}  {item['preview']}", flush=True)
            print(f"[dry-run] 计划追加 {result['planned']} 题"
                  f"（跳过已存在 {result['skipped']} 题），"
                  f"当前本卷共 {result['total']} 题", flush=True)
        else:
            extra = f"，其中复用已有题 {result['reused']} 道" if result["reused"] else ""
            print(f"[ok] 追加到试卷 #{pid}「{row[1]}」{result['appended']} 题"
                  f"（跳过已存在 {result['skipped']} 题{extra}），"
                  f"本卷现共 {result['total']} 题", flush=True)
        return 0
    finally:
        loader.close()


def main(argv=None):
    args = parse_args(argv)
    cfg = RefineryConfig.from_env()

    if args.append_paper_id:
        return _run_append_paper(args, cfg)

    # === TOC mode: build skeleton only (needs DB) ===
    if args.load_toc:
        if not args.toc_path and not args.toc_dir:
            print("[ERROR] --load-toc requires --toc-path or --toc-dir", flush=True)
            return
        if args.toc_dir and not Path(args.toc_dir).exists():
            print(f"[ERROR] TOC 目录不存在: {args.toc_dir}", flush=True)
            return
        toc_files = _collect_toc_files(Path(args.toc_dir)) if args.toc_dir \
            else [Path(args.toc_path)]
        if args.dry_run:
            for p in toc_files:
                print(f"[dry-run] {p}", flush=True)
            print(f"共 {len(toc_files)} 个 TOC 文件", flush=True)
            return
        loader = DbLoader(cfg.db_host, cfg.db_port, cfg.db_user, cfg.db_pass, cfg.db_name)
        try:
            total_ch = total_ls = 0
            for p in toc_files:
                result = loader.load_toc_structure(str(p))
                total_ch += result["chapters"]
                total_ls += result["lessons"]
                print(f"[ok] {p}: {result['chapters']} chapters, {result['lessons']} lessons", flush=True)
            print(f"TOC loaded: {total_ch} chapters, {total_ls} lessons", flush=True)
        finally:
            loader.close()
        return

    # === Reload-source mode: 只重载某张试卷的题 ===
    if args.reload_source:
        cfg = RefineryConfig.from_env()
        published_dir = Path(args.input_dir) if args.input_dir else cfg.output_dir / "published"
        source = args.reload_source
        # 从 published 找该 source 的 jsonl（stem = source）
        match = [p for p in sorted(published_dir.rglob("*.jsonl")) if p.stem == source]
        if not match:
            print(f"[ERROR] published 下找不到 source='{source}' 的 jsonl（文件名去扩展名）", flush=True)
            return
        qs = [json.loads(l) for l in match[0].read_text(encoding="utf-8").splitlines() if l.strip()]
        print(f"[reload] {match[0].relative_to(published_dir)}: {len(qs)} 题", flush=True)
        if args.dry_run:
            return
        loader = DbLoader(cfg.db_host, cfg.db_port, cfg.db_user, cfg.db_pass, cfg.db_name)
        try:
            # 先建/找 paper（拿 paper_id），再按 paper_id 删关联（覆盖新旧 source 格式）
            rel = match[0].relative_to(published_dir).as_posix()
            meta = _resolve_meta(cfg.output_dir, rel)
            paper_ctx = None
            if meta is not None and meta.file_type == "试卷":
                source_key = rel[: -len(".jsonl")]
                paper_id = loader.find_or_create_paper_from_meta(meta, source_key)
                paper_ctx = (meta, paper_id)
                # 按 paper_id 删 paper_questions 关联 + 孤立 questions
                result = loader.delete_paper(paper_id, purge_paper_data=args.purge_paper_data)
                if result["blocked"]:
                    print("[WARN] 该卷题被业务表引用，保留旧题行，仅清 paper_questions 关联后重插：", flush=True)
                    for t, n in result["blocked"].items():
                        print(f"  - {t}: {n} 行（旧题保留）", flush=True)
                    print("  如需删旧题行，加 --purge-paper-data（学生数据不可恢复）", flush=True)
                if result["deleted_pq"] or result["deleted_questions"]:
                    print(f"[reload] 删 paper_questions {result['deleted_pq']} 行 + "
                          f"孤立题 {result['deleted_questions']} 道"
                          f"（跨卷共享保留 {result['shared_preserved']}）", flush=True)
            else:
                print(f"[WARN] 无法解析试卷元数据，跳过删除直接重插", flush=True)
            # 重插（含 paper 归组）
            n = loader.load_questions(qs, paper=paper_ctx)
            print(f"[ok] {source} 重载完成：入库 {n} 题"
                  + (f"（paper={paper_ctx[1]}）" if paper_ctx else ""), flush=True)
        finally:
            loader.close()
        return

    # === Normal mode: card/question loading ===
    published_dir = Path(args.input_dir) if args.input_dir else cfg.output_dir / "published"
    scope = scope_from_args(args)
    kind_filtered = args.questions_only or args.cards_only
    files = [
        p for p in sorted(published_dir.rglob("*.jsonl"))
        if _match_source(p.name, args.source)
        and match_scope(p.relative_to(published_dir), scope)
        and _match_kind(p, args)
    ]
    if scope.active or kind_filtered:
        desc = describe(scope)
        if kind_filtered:
            desc = f"{desc} {'questions-only' if args.questions_only else 'cards-only'}"
        print(f"[scope] {desc} -> {len(files)} 个文件", flush=True)
    if not files:
        print("[scope] 没有匹配任何素材文件，未做任何改动", flush=True)
        return

    if args.dry_run:
        for p in files:
            print(f"{p.relative_to(published_dir)} ({_kind(p)})", flush=True)
        print(f"共 {len(files)} 个文件", flush=True)
        return

    # 范围过滤与 full-reload 互斥：full-reload 会 DELETE 全库 cards/questions，
    # 与「只改指定范围、不重写已完成数据」的原则冲突
    if not args.load_cards and (scope.active or kind_filtered):
        print("[ERROR] --subject / --stage / --term / --year / --file / --questions-only / "
              "--cards-only 只能配合 --load-cards 使用（默认 full-reload 会删除全库卡片/题目）",
              flush=True)
        return

    loader = DbLoader(cfg.db_host, cfg.db_port, cfg.db_user, cfg.db_pass, cfg.db_name)
    try:
        # When --load-cards is NOT specified, do full-reload (backward compatible default)
        if not args.load_cards:
            reset_cards = args.source in ("all", "smartedu")
            reset_questions = args.source in ("all", "zgkao")

            # full-reload 守卫：业务表 FK（RESTRICT）会挡住 DELETE，先预检再行动
            blocking = {t: n for t, n in loader.business_data_summary(
                reset_cards, reset_questions).items() if n > 0}
            if blocking and not args.purge_business_data:
                print("[ERROR] 检测到业务数据/人工核验内容，full-reload 会丢弃（业务数据还会被外键挡住）：", flush=True)
                for t, n in blocking.items():
                    print(f"  - {t}: {n} 行", flush=True)
                print("两种选择：", flush=True)
                print("  1) 加 --purge-business-data 显式清空上述业务数据后继续（学生侧数据不可恢复）", flush=True)
                print("  2) 改用 --load-cards 增量入库（不 reset，不动业务数据）", flush=True)
                return
            if blocking:
                purged = loader.purge_business_data(reset_cards, reset_questions)
                for t, n in purged.items():
                    print(f"[purge] DELETE {t}: {n} 行", flush=True)

            if reset_cards:
                loader.reset_cards()
                print("[reset] DELETE cards", flush=True)
            if reset_questions:
                loader.reset_questions()
                print("[reset] DELETE questions", flush=True)

        card_files = [p for p in files if _kind(p) == "cards"]
        q_files = [p for p in files if _kind(p) == "questions"]

        # cards 按书目录分组、按页顺序收集
        books: dict[str, list[Path]] = {}
        for p in card_files:
            book_key = "/".join(p.relative_to(published_dir).parts[:-1])
            books.setdefault(book_key, []).append(p)

        # --toc-dir：按书匹配 TOC（优先 merged sidecar）；命中则先建骨架（幂等
        # find-or-create，把 merge 补出的节建成 lesson 行）再挂卡；未命中退回 --toc-path
        toc_dir = Path(args.toc_dir) if args.toc_dir else None

        total_cards = 0
        failed_books = 0
        for book_key in sorted(books):
            pages = sorted(books[book_key])
            cards = []
            for p in pages:
                for line in p.read_text(encoding="utf-8").splitlines():
                    if line.strip():
                        cards.append(json.loads(line))
            book_rel = f"{book_key}/{pages[0].name}"
            book_toc = args.toc_path
            if toc_dir is not None:
                matched = _resolve_book_toc(toc_dir, book_key)
                if matched is not None:
                    result = loader.load_toc_structure(str(matched))
                    print(f"[toc] {book_key}: skeleton {result['chapters']} chapters, "
                          f"{result['lessons']} lessons", flush=True)
                    book_toc = str(matched)
                else:
                    book_toc = None
                    print(f"[WARN] {book_key}: TOC 目录下未找到该书目录，走动态建结构", flush=True)
            try:
                n = loader.load_book_cards(book_rel, cards, toc_path=book_toc)
            except RuntimeError as e:
                # 业务数据守卫（如该书有学生 progress 引用旧卡）：报错跳过该书，不影响其他书
                print(f"[ERROR] {e}", flush=True)
                failed_books += 1
                continue
            total_cards += n
            print(f"[ok] {book_key} -> {n} cards", flush=True)

        total_q = 0
        loaded_papers: list[tuple[str, int | None]] = []  # (source_name, paper_id)
        for p in q_files:
            qs = [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()]
            rel = p.relative_to(published_dir).as_posix()
            meta = _resolve_meta(cfg.output_dir, rel)
            paper_ctx = None
            if meta is not None and meta.file_type == "试卷":
                source_key = rel[: -len(".jsonl")]
                paper_id = loader.find_or_create_paper_from_meta(meta, source_key)
                paper_ctx = (meta, paper_id)
            elif meta is None:
                print(f"[WARN] {rel}: 无法解析试卷元数据，题目照常入库但不归组", flush=True)
            n = loader.load_questions(qs, paper=paper_ctx)
            total_q += n
            # n 只是「本次新增」；重跑时全为 0 很容易被读成「这卷没题」，所以补上总数
            print(f"[ok] {rel} -> 新增 {n} 题 / 本卷共 {len(qs)} 题"
                  + (f"（paper={paper_ctx[1]}）" if paper_ctx else ""), flush=True)
            loaded_papers.append((p.stem, paper_ctx[1] if paper_ctx else None))

        print(f"Loaded: 新增 {total_cards} 张卡 / 新增 {total_q} 题"
              f"（增量模式：已存在或已更新的不计入）"
              + (f"（{failed_books} 本书因业务数据守卫被跳过）" if failed_books else ""),
              flush=True)

        # 核对 SQL：让用户直接复制到 mysql 里确认本次入库数据（2026-11-03 用户反馈）
        # 只列题（cards 按书归集，核对要 JOIN textbook_versions/lessons，SQL 太复杂不拼）
        if loaded_papers:
            print("\n=== 核对 SQL（复制到 mysql 执行） ===", flush=True)
            for source_name, paper_id in loaded_papers:
                esc = source_name.replace("'", "''")
                print(f"-- {source_name}（共 N 题 / paper={paper_id}）：", flush=True)
                print("SELECT id, group_order, type, difficulty, is_active,", flush=True)
                print("       LEFT(content, 40) AS preview, answer,", flush=True)
                print("       JSON_LENGTH(options) AS opt_cnt", flush=True)
                print(f"FROM questions WHERE source='{esc}' ORDER BY group_order;", flush=True)
                if paper_id is not None:
                    print(f"-- 或按 paper_id 查（含 question_no 在卷内序号）：", flush=True)
                    print("SELECT q.id, pq.question_no, q.type, q.difficulty, q.is_active,", flush=True)
                    print("       LEFT(q.content, 40) AS preview, q.answer", flush=True)
                    print("FROM paper_questions pq JOIN questions q ON pq.question_id=q.id", flush=True)
                    print(f"WHERE pq.paper_id={paper_id} ORDER BY pq.question_no;", flush=True)
                print(flush=True)
    finally:
        loader.close()


if __name__ == "__main__":
    raise SystemExit(main())
