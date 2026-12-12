# src/build_section_map.py
"""语文板块映射构建：存量全量回填 + 新导入单卷构建。

三表幂等口径（spec §5.2 第 7 步）：
- paper_section_map：按卷 delete+rebuild。
- passage_genre：upsert，不按卷删（文章跨卷共享）。
- question_section_override：题目级；本题有 group_id 且映射到类别时清掉 stale override，
  无 group_id 时按位置/KP 兜底 upsert。
规范板块（spec §5.3）：每 q.id 按 year/exam/paper/question_no/sub_no/qid 取第一行。
"""
from __future__ import annotations
import argparse
import json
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


def _order_key(r: dict):
    exam_rank = EXAM_FIELD.index(r["exam_type"]) if r["exam_type"] in EXAM_FIELD else len(EXAM_FIELD)
    return (-int(r["year"]), exam_rank, int(r["paper_id"]),
            int(r["question_no"]), int(r["sub_no"]), int(r["qid"]))


def canonical_rows(rows: list[dict]) -> list[dict]:
    """每 qid 取排序第一行（规范板块）。"""
    best: dict[int, dict] = {}
    for r in rows:
        qid = int(r["qid"])
        if qid not in best or _order_key(r) < _order_key(best[qid]):
            best[qid] = r
    return list(best.values())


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


def _classify_genre_llm(cfg, article: str) -> str | None:
    """规则判不定才调本地模型；不可达/非法只告警返回 None。"""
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


def build_paper(conn, cfg, paper_id: int, source_key: str, apply: bool) -> dict:
    """构建单卷映射。返回验收计数 {classified, review, unclassified}。"""
    md = MD_ROOT / f"{source_key}.md"
    stats = {"classified": 0, "review": 0, "unclassified": 0}
    if not md.exists():
        print(f"[skip] paper={paper_id} 无 md：{md}", flush=True)
        return stats
    subject = subject_code_for_parts(Path(source_key).parts, default="chinese")
    _mapping, sections = analyze_sections(
        md.read_text(encoding="utf-8", errors="ignore"),
        section_subject_for_analysis(subject))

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
                cur.execute(
                    "INSERT INTO paper_section_map (paper_id, group_id, category, title) "
                    "VALUES (%s,%s,%s,%s) ON DUPLICATE KEY UPDATE category=VALUES(category), title=VALUES(title)",
                    (paper_id, s.gid, cat, s.title),
                )

    with conn.cursor() as cur:
        cur.execute(
            "SELECT q.id, pq.question_no, pq.group_id, q.group_order, q.material_url "
            "FROM paper_questions pq JOIN questions q ON q.id=pq.question_id "
            "WHERE pq.paper_id=%s ORDER BY pq.question_no", (paper_id,))
        rows = cur.fetchall()

    reading_urls: dict[str, str] = {}
    for r in rows:
        if gid_cat.get(r[2]) == "reading" and r[4]:
            reading_urls.setdefault(r[4], "")
    for url in list(reading_urls):
        article = _read_article(url)
        genre = rule_genre(article) or _classify_genre_llm(cfg, article)
        if genre and apply:
            upsert_genre(conn, url, genre)
        reading_urls[url] = genre or ""

    review = []
    overrides: dict[int, str] = {}
    covered: list[int] = []
    for r in rows:
        qid, qno, gid, group_order, url = r
        cat = gid_cat.get(gid)
        if cat is None and gid is None:
            cat = _infer_by_position(sections, group_order, qno) or _infer_by_kp(conn, qid)
            if cat:
                overrides[qid] = cat
        elif cat is not None:
            covered.append(qid)  # 本题有 group_id 且映射到类别 → 清 stale override
        block = resolve_block(cat, reading_urls.get(url) if cat == "reading" else None)
        if not block:
            review.append({"paper_id": paper_id, "question_no": qno, "qid": qid, "reason": "no_block"})
            stats["review"] += 1
        else:
            stats["classified"] += 1

    if apply:
        with conn.cursor() as cur:
            if covered:
                ph = ",".join(["%s"] * len(covered))
                cur.execute(
                    f"DELETE FROM question_section_override WHERE question_id IN ({ph})",
                    tuple(covered))
            for qid, cat in overrides.items():
                cur.execute(
                    "INSERT INTO question_section_override (question_id, category) VALUES (%s,%s) "
                    "ON DUPLICATE KEY UPDATE category=VALUES(category)", (qid, cat))

    if apply and review:
        with REVIEW_PATH.open("a", encoding="utf-8") as f:
            for item in review:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")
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


def _infer_by_kp(conn, qid: int) -> str | None:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT kp.code FROM question_knowledge_points qkp "
            "JOIN knowledge_points kp ON kp.id=qkp.knowledge_point_id "
            "WHERE qkp.question_id=%s", (qid,))
        codes = [r[0] for r in cur.fetchall()]
    if any(c == "C0110" for c in codes):
        return "famous_works"
    if any(c.startswith("C02") for c in codes):
        return "classical"
    if any(c.startswith("C03") for c in codes):
        return "reading"
    if any(c.startswith("C01") for c in codes):
        return "basic"
    return None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paper-id", type=int)
    ap.add_argument("--subject", default="语文")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args(argv)
    cfg = RefineryConfig.from_env()
    conn = pymysql.connect(host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
                           password=cfg.db_pass, database=cfg.db_name,
                           charset="utf8mb4", autocommit=False)
    total = {"classified": 0, "review": 0, "unclassified": 0}
    try:
        with conn.cursor() as cur:
            if args.paper_id:
                cur.execute("SELECT id, source_key FROM exam_papers WHERE id=%s", (args.paper_id,))
            else:
                cur.execute("SELECT id, source_key FROM exam_papers ORDER BY id")
            papers = cur.fetchall()
        for pid, key in papers:
            if key.split("/")[0] != args.subject:
                continue
            st = build_paper(conn, cfg, pid, key, args.apply)
            for k in total:
                total[k] += st[k]
        if not args.paper_id and args.apply:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT q.id, COUNT(DISTINCT CASE WHEN COALESCE(o.category,m.category)='reading' "
                    "THEN g.genre ELSE COALESCE(o.category,m.category) END) AS nb "
                    "FROM paper_questions pq JOIN questions q ON q.id=pq.question_id "
                    "JOIN exam_papers p ON p.id=pq.paper_id "
                    "LEFT JOIN paper_section_map m ON m.paper_id=pq.paper_id AND m.group_id=pq.group_id "
                    "LEFT JOIN passage_genre g ON g.material_url=q.material_url "
                    "LEFT JOIN question_section_override o ON o.question_id=q.id "
                    "WHERE p.subject_id=2 GROUP BY q.id HAVING nb>1")
                conflicts = cur.fetchall()
            with REVIEW_PATH.open("a", encoding="utf-8") as f:
                for qid, nb in conflicts:
                    f.write(json.dumps({"qid": int(qid), "reason": "cross_paper_conflict", "blocks": int(nb)}, ensure_ascii=False) + "\n")
            print(f"[conflict] {len(conflicts)} 道跨卷板块冲突题已记入复核清单", flush=True)
        if args.apply:
            conn.commit()
            print(f"[ok] 归类 {total['classified']} / 复核 {total['review']}", flush=True)
        else:
            conn.rollback()
            print(f"[dry-run] 将归类 {total['classified']} / 复核 {total['review']}；确认后加 --apply", flush=True)
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())