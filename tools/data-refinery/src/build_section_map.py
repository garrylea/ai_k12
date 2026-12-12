# src/build_section_map.py
"""语文板块映射构建：存量全量回填 + 新导入单卷构建。

三表幂等口径（spec §5.2 第 7 步）：
- paper_section_map：按卷 delete+rebuild（sections 为空时保留旧映射）。
- passage_genre：upsert，不按卷删（文章跨卷共享）。
- question_section_override：题目级、与单卷链接解耦；单卷只 upsert 不删，
  全量回填末尾按规范板块做一次全局对账。
规范板块（spec §5.3）：每 q.id 按 year/exam/paper/question_no/sub_no/qid 取第一行。

防静默误分类（spec「不静默乱猜」）：map 的大题标题与题目知识点冲突时以知识点为准，
并记 kp_corrected 供审计；大题内知识点跨 ≥3 个顶层根视为 mixed，mixed 组且无知识点
判定的题进复核，不硬归。
"""
from __future__ import annotations
import argparse
import json
import re
from pathlib import Path

import pymysql

from config import RefineryConfig
from section_analyzer import SECTION_TYPED_SUBJECTS, analyze_sections
from chinese_sections import title_to_category, rule_genre
from subject_codes import subject_code_for_parts

ROOT = Path(__file__).resolve().parents[1]
MD_ROOT = ROOT / "output" / "md"
REVIEW_PATH = ROOT / "output" / "section_map_review.jsonl"
EXAM_FIELD = ("模拟二", "模拟一", "零模", "期末", "期中")
MATERIAL_URL_MAX = 300  # passage_genre.material_url 列宽
CHINESE_SUBJECT_ID = 2
CHINESE_SUBJECT_NAME = "语文"
OVERRIDE_CHUNK = 500

_TITLE_PREFIX_RE = re.compile(r"^#{0,6}\s*")

ROW_SQL = (
    "SELECT q.id, pq.question_no, pq.group_id, q.group_order, q.material_url, "
    "q.sub_no, q.is_active, q.answer "
    "FROM paper_questions pq JOIN questions q ON q.id=pq.question_id "
    "WHERE pq.paper_id=%s ORDER BY pq.question_no"
)

INSERT_MAP_SQL = (
    "INSERT INTO paper_section_map (paper_id, group_id, category, title) "
    "VALUES (%s,%s,%s,%s) ON DUPLICATE KEY UPDATE category=VALUES(category), title=VALUES(title)"
)

INSERT_OVERRIDE_SQL = (
    "INSERT INTO question_section_override (question_id, category) VALUES (%s,%s) "
    "ON DUPLICATE KEY UPDATE category=VALUES(category)"
)

CONFLICT_SQL = (
    "SELECT q.id, COUNT(DISTINCT CASE WHEN COALESCE(o.category,m.category)='reading' "
    "THEN g.genre ELSE COALESCE(o.category,m.category) END) AS nb "
    "FROM paper_questions pq JOIN questions q ON q.id=pq.question_id "
    "JOIN exam_papers p ON p.id=pq.paper_id "
    "LEFT JOIN paper_section_map m ON m.paper_id=pq.paper_id AND m.group_id=pq.group_id "
    "LEFT JOIN passage_genre g ON g.material_url=q.material_url "
    "LEFT JOIN question_section_override o ON o.question_id=q.id "
    "WHERE p.subject_id=2 AND q.is_active=1 AND COALESCE(q.answer,'')<>'' "
    "GROUP BY q.id HAVING nb>1"
)

# 全量回填末尾的兜底对账：所有出现的卷都能由非空 group_id+map 解析、且 map 类别与
# override 一致的，说明 override 冗余（无卷位置需要它），删除；有任一卷位置仍需要
# （NULL group 或类别分歧）则保留——类别分歧正是 kp_corrected，不能删。
RECONCILE_OVERRIDES_SQL = (
    "DELETE o FROM question_section_override o WHERE NOT EXISTS ("
    "SELECT 1 FROM paper_questions pq "
    "LEFT JOIN paper_section_map m ON m.paper_id=pq.paper_id AND m.group_id=pq.group_id "
    "WHERE pq.question_id=o.question_id "
    "AND (pq.group_id IS NULL OR m.category IS NULL OR m.category <> o.category))"
)


def clean_title(title: str | None) -> str:
    """去掉 OCR 留下的 markdown 标题前缀，只存「一、基础·运用…」。"""
    return _TITLE_PREFIX_RE.sub("", title or "")


def is_chinese_paper(subject_id, source_key: str | None) -> bool:
    if int(subject_id or 0) == CHINESE_SUBJECT_ID:
        return True
    return (source_key or "").split("/")[0] == CHINESE_SUBJECT_NAME


def resolve_block(final_section: str | None, genre: str | None) -> str | None:
    if final_section is None or final_section == "writing":
        return None
    if final_section == "reading":
        return genre
    return final_section


def section_subject_for_analysis(subject: str | None) -> str:
    """analyze_sections 对非「大题标题带题型」的学科会直接返回空 sections。

    语文只借它的大题标题/题号区间（不借题型映射），必须传空 subject 才拿得到
    ``Section`` 列表；否则整卷零 section，板块全落复核。
    """
    return subject if subject in SECTION_TYPED_SUBJECTS else ""


def kp_root(code: str) -> str:
    """知识点顶层根：C0101/C0110 → C01，C0301 → C03。"""
    return (code or "")[:3]


def derive_kp_category(codes: list[str]) -> str | None:
    """知识点码 → 板块。优先级：C0110 > C03* > C02* > C01*（spec §5.2）。"""
    if any(c == "C0110" for c in codes):
        return "famous_works"
    if any(c.startswith("C03") for c in codes):
        return "reading"
    if any(c.startswith("C02") for c in codes):
        return "classical"
    if any(c.startswith("C01") for c in codes):
        return "basic"
    return None


def decide_category(mapped: str | None, kp_cat: str | None,
                    inferred: str | None, mixed: bool) -> tuple[str | None, bool]:
    """定本题最终类别，返回 (category, 是否被知识点纠正)。

    顺序：map 与 KP 冲突 → KP 为准；map 缺失 → KP；都无 → 位置推断。
    mixed 大题里没有 KP 判定的题不硬归（进复核），作文除外（要计入 excluded）。
    """
    if mapped and kp_cat and mapped != kp_cat:
        cat, corrected = kp_cat, True
    elif mapped is None and kp_cat is not None:
        cat, corrected = kp_cat, False
    elif mapped is not None:
        cat, corrected = mapped, False
    else:
        cat, corrected = inferred, False
    if mixed and kp_cat is None and cat != "writing":
        return None, False
    return cat, corrected


def _order_key(r: dict):
    exam_rank = EXAM_FIELD.index(r["exam_type"]) if r["exam_type"] in EXAM_FIELD else len(EXAM_FIELD)
    return (-int(r["year"] or 0), exam_rank, int(r["paper_id"]),
            int(r["question_no"] or 0), int(r.get("sub_no") or 0), int(r["qid"]))


def canonical_rows(rows: list[dict]) -> list[dict]:
    """每 qid 取排序第一行（规范板块，spec §5.3）。"""
    best: dict[int, dict] = {}
    for r in rows:
        qid = int(r["qid"])
        if qid not in best or _order_key(r) < _order_key(best[qid]):
            best[qid] = r
    return list(best.values())


def summarize_decisions(decisions: list[dict]) -> dict:
    """可练题按 distinct q.id 的验收计数：classified / review / excluded。"""
    canon = canonical_rows([d for d in decisions if d.get("practiceable")])
    out = {"classified": 0, "review": 0, "excluded": 0}
    for r in canon:
        block = r.get("block")
        if block == "writing":
            out["excluded"] += 1
        elif block:
            out["classified"] += 1
        else:
            out["review"] += 1
    return out


def override_plan(decisions: list[dict]) -> tuple[dict[int, str], set[int]]:
    """全量回填末尾的 override 全局规范：按 q.id 规范行决定写/删。"""
    upserts: dict[int, str] = {}
    deletes: set[int] = set()
    for r in canonical_rows(decisions):
        qid = int(r["qid"])
        cat, mapped = r.get("cat"), r.get("mapped")
        if cat is not None and cat != mapped:
            upserts[qid] = cat
        else:
            deletes.add(qid)
    return upserts, deletes


def apply_override_plan(conn, upserts: dict[int, str], deletes: set[int]) -> None:
    with conn.cursor() as cur:
        dl = list(deletes)
        for i in range(0, len(dl), OVERRIDE_CHUNK):
            chunk = dl[i:i + OVERRIDE_CHUNK]
            ph = ",".join(["%s"] * len(chunk))
            cur.execute(
                f"DELETE FROM question_section_override WHERE question_id IN ({ph})",
                tuple(chunk))
        for qid, cat in upserts.items():
            cur.execute(INSERT_OVERRIDE_SQL, (qid, cat))


def reconcile_overrides(conn) -> None:
    with conn.cursor() as cur:
        cur.execute(RECONCILE_OVERRIDES_SQL)


def upsert_genre(conn, material_url: str, genre: str) -> None:
    if len(material_url) > MATERIAL_URL_MAX:
        print(f"[WARN] material_url 超 {MATERIAL_URL_MAX} 字，跳过体裁写入：{material_url[:60]}…", flush=True)
        return
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO passage_genre (material_url, genre) VALUES (%s, %s) "
            "ON DUPLICATE KEY UPDATE genre=VALUES(genre)",
            (material_url, genre),
        )


def fetch_kp_codes(conn, qids: list[int]) -> dict[int, list[str]]:
    """一次取全卷题目的知识点码（禁止逐题查库）。"""
    qids = [int(q) for q in qids]
    if not qids:
        return {}
    ph = ",".join(["%s"] * len(qids))
    with conn.cursor() as cur:
        cur.execute(
            "SELECT qkp.question_id, kp.code FROM question_knowledge_points qkp "
            "JOIN knowledge_points kp ON kp.id=qkp.knowledge_point_id "
            f"WHERE qkp.question_id IN ({ph}) AND kp.code IS NOT NULL",
            tuple(qids))
        out: dict[int, list[str]] = {}
        for qid, code in cur.fetchall():
            out.setdefault(int(qid), []).append(code)
    return out


def _classify_genre_llm(cfg, article: str) -> str | None:
    """规则判不定才调本地模型；非本地 provider / 不可达只告警返回 None。"""
    if (getattr(cfg, "llm_provider", "") or "").lower() != "local":
        print("[WARN] 体裁模型只允许本地 provider，已跳过并交复核", flush=True)
        return None
    try:
        from llm import create_llm_client
        llm = create_llm_client(
            provider=cfg.llm_provider,
            api_key=cfg.llm_api_key or "",
            auth_token=cfg.llm_auth_token,
            model=cfg.llm_model,
            base_url=cfg.llm_base_url,
            timeout=cfg.llm_timeout,
            max_tokens=cfg.llm_max_tokens,
            max_retries=cfg.llm_max_retries,
        )
        prompt = (
            "判断下面这篇现代文阅读文章的体裁，只输出一个词："
            "non_continuous（非连续文本/说明文/多材料信息类）、narrative（记叙文）、argumentative（议论文）。\n\n"
            + article[:4000]
        )
        resp = llm.complete("你是语文教研助手，只输出体裁英文码。", prompt)
        out = (getattr(resp, "content", "") or "").strip().lower()
        for g in ("non_continuous", "narrative", "argumentative"):
            if g in out:
                return g
    except Exception as e:  # noqa: BLE001
        print(f"[WARN] 体裁判定模型不可达：{e}", flush=True)
    return None


def review_key(item: dict):
    return (item.get("paper_id"), item.get("question_no"), item.get("qid"), item.get("reason"))


def dedupe_reviews(items: list[dict], seen: set | None = None) -> list[dict]:
    seen = set() if seen is None else seen
    out = []
    for it in items:
        k = review_key(it)
        if k in seen:
            continue
        seen.add(k)
        out.append(it)
    return out


def load_review_keys(path: Path) -> set:
    if not path.exists():
        return set()
    keys = set()
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            keys.add(review_key(json.loads(line)))
        except (ValueError, TypeError):
            continue
    return keys


def append_reviews(path: Path, items: list[dict], seen: set | None = None) -> int:
    new = dedupe_reviews(items, seen)
    if not new:
        return 0
    with path.open("a", encoding="utf-8") as f:
        for it in new:
            f.write(json.dumps(it, ensure_ascii=False) + "\n")
    return len(new)


def build_paper(conn, cfg, paper_id: int, source_key: str, apply: bool,
                review_out: list | None = None, decisions: list | None = None,
                year: int | None = None, exam_type: str | None = None) -> dict:
    """构建单卷映射。返回验收计数 {classified, review, excluded, skipped}。"""
    stats = {"classified": 0, "review": 0, "excluded": 0, "skipped": 0}
    md = MD_ROOT / f"{source_key}.md"
    if not md.exists():
        print(f"[skip] paper={paper_id} 无 md：{md}", flush=True)
        stats["skipped"] = 1
        return stats
    subject = subject_code_for_parts(Path(source_key).parts, default="chinese")
    _mapping, sections = analyze_sections(
        md.read_text(encoding="utf-8", errors="ignore"),
        section_subject_for_analysis(subject))
    if not sections:
        # 解析不到大题区间：保留旧映射，避免 delete+rebuild 把可用数据删空。
        print(f"[WARN] paper={paper_id} 解析不到大题区间，保留旧映射并跳过：{md}", flush=True)
        stats["skipped"] = 1
        return stats

    gid_cat: dict[str, str] = {}
    with conn.cursor() as cur:
        if apply:
            cur.execute("DELETE FROM paper_section_map WHERE paper_id=%s", (paper_id,))
        for s in sections:
            cat = title_to_category(s.title)
            if cat is None:
                continue
            gid_cat[s.gid] = cat
            if apply:
                cur.execute(INSERT_MAP_SQL, (paper_id, s.gid, cat, clean_title(s.title)))

    with conn.cursor() as cur:
        cur.execute(ROW_SQL, (paper_id,))
        rows = cur.fetchall()

    kp_codes = fetch_kp_codes(conn, [int(r[0]) for r in rows])

    # 结构护栏：一个大题内跨 ≥3 个顶层 KP 根 → mixed，无 KP 判定的题不硬归。
    group_roots: dict[str, set[str]] = {}
    for r in rows:
        gid = r[2]
        if gid is None:
            continue
        for code in kp_codes.get(int(r[0]), []):
            group_roots.setdefault(gid, set()).add(kp_root(code))
    mixed_gids = {gid for gid, roots in group_roots.items() if len(roots) >= 3}

    own_review = review_out is None
    review: list[dict] = [] if own_review else review_out
    local_decisions: list[dict] = [] if decisions is None else decisions
    pending: list[tuple] = []
    reading_urls: dict[str, str] = {}
    overrides: dict[int, str] = {}

    # 1) 逐题定类别（map → KP 纠正/补位 → 位置推断），收集最终 reading 的文章。
    for r in rows:
        qid, qno, gid, group_order, url, sub_no, is_active, answer = r
        qid = int(qid)
        practiceable = bool(is_active) and (answer or "") != ""
        mapped = gid_cat.get(gid) if gid is not None else None
        kp_cat = derive_kp_category(kp_codes.get(qid, []))
        inferred = _infer_by_position(sections, group_order, qno)
        cat, corrected = decide_category(mapped, kp_cat, inferred, gid in mixed_gids)
        d = {
            "qid": qid, "question_no": int(qno), "sub_no": int(sub_no or 0),
            "paper_id": int(paper_id), "year": int(year or 0),
            "exam_type": exam_type or "", "group_id": gid, "mapped": mapped,
            "cat": cat, "block": None, "practiceable": practiceable,
        }
        local_decisions.append(d)
        if cat == "writing":
            # 作文是明确排除，不属于复核。
            d["block"] = "writing"
            if practiceable:
                stats["excluded"] += 1
            continue
        if corrected:
            # 纠正审计不区分可练/不可练：两条流水都要能解释（复核 bucket 只计可练）。
            review.append({
                "paper_id": int(paper_id), "question_no": int(qno), "qid": qid,
                "reason": "kp_corrected", "mapped": mapped, "kp": kp_cat,
            })
        # map 不能解析或与最终类别不一致时，写题目级 override（运行时 override 优先）。
        if cat is not None and cat != mapped:
            overrides[qid] = cat
        if cat == "reading" and url:
            reading_urls.setdefault(url, "")
        pending.append((r, d, cat))

    # 2) 所有最终 category=reading 的题（不只 mapped reading 组）都参与体裁判定。
    for url in list(reading_urls):
        article = _read_article(url)
        genre = rule_genre(article) or _classify_genre_llm(cfg, article)
        if genre and apply:
            upsert_genre(conn, url, genre)
        reading_urls[url] = genre or ""

    # 3) resolve_block + 计数/复核。
    for r, d, cat in pending:
        qid, qno, url = int(r[0]), int(r[1]), r[4]
        block = resolve_block(cat, reading_urls.get(url) if cat == "reading" else None)
        d["block"] = block
        if not block:
            if d["practiceable"]:
                review.append({
                    "paper_id": int(paper_id), "question_no": qno,
                    "qid": qid, "reason": "no_block",
                })
                stats["review"] += 1
        elif d["practiceable"]:
            stats["classified"] += 1

    # 单卷只 upsert，不删除任何 override（删除只由全量末尾的全局对账做）。
    if apply:
        with conn.cursor() as cur:
            for qid, cat in overrides.items():
                cur.execute(INSERT_OVERRIDE_SQL, (qid, cat))

    if own_review and apply and review:
        append_reviews(REVIEW_PATH, review, load_review_keys(REVIEW_PATH))
    return stats


def _read_article(material_url: str) -> str:
    p = ROOT / "output" / "assets" / material_url
    try:
        return p.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""


def _infer_by_position(sections, group_order, qno) -> str | None:
    no = group_order or qno
    for s in sections:
        if s.start_no <= no <= s.end_no:
            return title_to_category(s.title)
    return None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paper-id", type=int)
    ap.add_argument("--subject", default=CHINESE_SUBJECT_NAME)
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args(argv)

    if args.paper_id is None and args.subject != CHINESE_SUBJECT_NAME:
        print(f"[error] 只支持语文（收到 --subject={args.subject}）", flush=True)
        return 2

    cfg = RefineryConfig.from_env()
    conn = pymysql.connect(host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
                           password=cfg.db_pass, database=cfg.db_name,
                           charset="utf8mb4", autocommit=False)
    total_skipped = 0
    review_entries: list[dict] = []
    decisions: list[dict] = []
    try:
        with conn.cursor() as cur:
            cols = "id, source_key, year, exam_type, subject_id"
            if args.paper_id:
                cur.execute(f"SELECT {cols} FROM exam_papers WHERE id=%s", (args.paper_id,))
            else:
                cur.execute(f"SELECT {cols} FROM exam_papers ORDER BY id")
            papers = cur.fetchall()
        if args.paper_id:
            if not papers:
                print(f"[error] paper {args.paper_id} 不存在", flush=True)
                return 2
            if not is_chinese_paper(papers[0][4], papers[0][1]):
                print(f"[error] --paper-id {args.paper_id} 不是语文卷", flush=True)
                return 2
        papers = [p for p in papers if is_chinese_paper(p[4], p[1])]
        if not args.paper_id:
            papers = [p for p in papers if p[1].split("/")[0] == args.subject]

        if args.apply and not args.paper_id:
            REVIEW_PATH.write_text("", encoding="utf-8")
            seen: set | None = set()
        elif args.apply:
            seen = load_review_keys(REVIEW_PATH)
        else:
            seen = None

        for pid, key, yr, et, _sid in papers:
            st = build_paper(conn, cfg, pid, key, args.apply, review_out=review_entries,
                             decisions=decisions, year=yr, exam_type=et)
            total_skipped += st["skipped"]

        if args.apply and not args.paper_id:
            upserts, deletes = override_plan(decisions)
            apply_override_plan(conn, upserts, deletes)
            reconcile_overrides(conn)
            if seen is not None:
                with conn.cursor() as cur:
                    cur.execute(CONFLICT_SQL)
                    conflicts = cur.fetchall()
                for qid, nb in conflicts:
                    review_entries.append({
                        "qid": int(qid), "reason": "cross_paper_conflict",
                        "blocks": int(nb),
                    })

        summary = summarize_decisions(decisions)
        if args.apply:
            if seen is None:
                seen = set()
            append_reviews(REVIEW_PATH, review_entries, seen)
            conn.commit()
            print(
                f"[ok] 归类 {summary['classified']} / 复核 {summary['review']} / "
                f"排除(writing) {summary['excluded']} / 跳过 {total_skipped} 卷",
                flush=True)
        else:
            conn.rollback()
            print(
                f"[dry-run] 将归类 {summary['classified']} / 复核 {summary['review']} / "
                f"排除(writing) {summary['excluded']} / 跳过 {total_skipped} 卷；"
                "确认后加 --apply",
                flush=True)
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


# 保留给 Task 4：from build_section_map import main
__all__ = [
    "main", "build_paper", "resolve_block", "canonical_rows", "upsert_genre",
    "clean_title", "derive_kp_category", "decide_category", "summarize_decisions",
    "override_plan", "dedupe_reviews", "review_key", "is_chinese_paper",
]