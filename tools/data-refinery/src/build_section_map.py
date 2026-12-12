# src/build_section_map.py
"""语文板块映射构建：存量全量回填 + 新导入单卷构建。

三表幂等口径（spec §5.2 第 7 步）：
- paper_section_map：按卷 delete+rebuild（sections 为空时保留旧映射）。
- passage_genre：upsert，不按卷删（文章跨卷共享）。
- question_section_override：题目级、与单卷链接解耦；单卷只 upsert 不删，
  全量回填末尾按「所有出现行」做一次全局对账。

防静默误分类（spec「不静默乱猜」）：只有**可疑大题**才允许知识点纠错，正常大题
标题优先；可疑且知识点也判不定时进复核，不硬归。KP 纠正审计单独写
section_map_kp_corrections.jsonl，review 文件只放真正未归类的题。
"""
from __future__ import annotations
import argparse
import json
import os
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
CORRECTIONS_PATH = ROOT / "output" / "section_map_kp_corrections.jsonl"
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

# override 哨兵：表示「该题必须排除（复核）」。运行时 CTE 需把 __review__ 当 NULL。
REVIEW = "__review__"

# 只清「qid 已不在任何卷」的孤儿 override。绝不按 map/group 形状删除——
# 纠正题的形状正是「所有出现都有 group_id+map」，按那个删会把纠错抹掉。
ORPHAN_OVERRIDES_SQL = (
    "DELETE o FROM question_section_override o WHERE NOT EXISTS ("
    "SELECT 1 FROM paper_questions pq WHERE pq.question_id=o.question_id)"
)


def expected_override(mapped: str | None, final: str | None) -> str | None:
    """按规范出现行算该 qid 应有的 override。

    - 复核（final=None）→ __review__ 哨兵；
    - writing → 不写（运行时本来就排除）；
    - final 与卷级 map 不同（KP 纠正 / NULL-group 推断）→ 写 final；
    - 与 map 相同 → 不写（冗余）。
    """
    if final is None:
        return REVIEW
    if final == "writing":
        return None
    if final != mapped:
        return final
    return None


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
    """单根派生：只有知识点落在**一个**顶层根下才判类别。

    混合根（如 C02+C03、C0110+C03）一律判不定——这正是 1753/1754（古诗文题同时
    带现代文 KP）、28 q10（名著题带 C03）过去被误纠的原因。
    """
    roots = {kp_root(c) for c in codes}
    if "C0110" in codes and roots <= {"C01"}:
        return "famous_works"
    if roots == {"C03"}:
        return "reading"
    if roots == {"C02"}:
        return "classical"
    if roots == {"C04"}:
        return "writing"
    if roots == {"C01"}:
        return "basic"
    return None


def group_is_suspicious(mapped: str | None, n: int, roots_n: int, has_mat: bool) -> bool:
    """大题标题是否可疑到需要用知识点纠错。

    正常大题标题优先；只有整卷标题坍塌（题数远超单题量）或名著组里混入整篇阅读
    才可疑。basic/classical 用 n>12：实测 730 的「一、基础·运用」n=9、roots=4、
    有 material_url，若按 roots/has_mat 判定会被误纠；1753 的「二、古诗文阅读」
    roots=3 同理。当前数据里真正需要拆的整卷坍塌是 23（n=24）。
    """
    if mapped == "famous_works":
        return n > 1 or has_mat
    if mapped in ("basic", "classical"):
        return n > 12
    return False  # reading 永不可疑；writing 硬排除；None 不参与组级门控


def decide_category(mapped: str | None, kp_cat: str | None,
                    inferred: str | None, suspicious: bool) -> tuple[str | None, bool]:
    """定本题最终类别，返回 (category, 是否走 KP 审计)。

    - 正常大题（非可疑）：标题胜，不纠错。
    - 可疑大题：KP 非空 → 用 KP 并记审计；KP 判不定 → 复核（不硬归）。
    - writing：硬排除，任何 KP 都不能覆盖。
    - 无 map（group_id NULL / 标题不属 6 类）：KP → 位置推断 → 复核。
    """
    if mapped == "writing":
        return "writing", False
    if mapped is not None and not suspicious:
        return mapped, False
    if mapped is not None:  # 可疑
        if kp_cat is None:
            return None, False
        return kp_cat, True
    if kp_cat is not None:
        return kp_cat, False
    return inferred, False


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


def cross_paper_conflicts(decisions: list[dict]) -> list[dict]:
    """同一 q.id 在不同卷解析出多个非空板块 → 跨卷冲突（可练题口径）。"""
    blocks: dict[int, set[str]] = {}
    for d in decisions:
        if not d.get("practiceable"):
            continue
        block = d.get("block")
        if block:
            blocks.setdefault(int(d["qid"]), set()).add(str(block))
    return [
        {"qid": qid, "reason": "cross_paper_conflict", "blocks": len(bs)}
        for qid, bs in sorted(blocks.items()) if len(bs) > 1
    ]


def override_plan(decisions: list[dict]) -> tuple[dict[int, str], set[int]]:
    """override 全局 plan：每个 qid 取规范出现行，算出唯一期望值。

    返回 (需 upsert 的 qid→category, 需删除 override 的 qid)。
    纠正题（final≠map）与复核题（__review__）都会 upsert，确保运行时与构建器一致。
    """
    by_qid: dict[int, list[dict]] = {}
    for d in decisions:
        by_qid.setdefault(int(d["qid"]), []).append(d)
    upserts: dict[int, str] = {}
    deletes: set[int] = set()
    for qid, rows in by_qid.items():
        canon = canonical_rows(rows)[0]
        exp = expected_override(canon.get("mapped"), canon.get("cat"))
        if exp is None:
            deletes.add(qid)
        else:
            upserts[qid] = exp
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
    """只清孤儿 override；纠正/复核行一律不动。"""
    with conn.cursor() as cur:
        cur.execute(ORPHAN_OVERRIDES_SQL)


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


def fetch_genres(conn, urls: list[str]) -> dict[str, str]:
    """取已落库的文章体裁：构建器判不定时以它为准，保证与运行时一致。"""
    urls = [u for u in urls if u]
    if not urls:
        return {}
    ph = ",".join(["%s"] * len(urls))
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT material_url, genre FROM passage_genre WHERE material_url IN ({ph})",
            tuple(urls))
        return {str(u): str(g) for u, g in cur.fetchall()}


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


def load_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except (ValueError, TypeError):
            continue
    return out


def load_review_keys(path: Path) -> set:
    return {review_key(it) for it in load_jsonl(path)}


def write_jsonl_temp(path: Path, items: list[dict]) -> Path:
    """写临时文件，commit 成功后再 os.replace，避免半途失败清空旧清单。"""
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        for it in items:
            f.write(json.dumps(it, ensure_ascii=False) + "\n")
    return tmp


def append_reviews(path: Path, items: list[dict], seen: set | None = None) -> int:
    new = dedupe_reviews(items, seen)
    if not new:
        return 0
    with path.open("a", encoding="utf-8") as f:
        for it in new:
            f.write(json.dumps(it, ensure_ascii=False) + "\n")
    return len(new)


def build_paper(conn, cfg, paper_id: int, source_key: str, apply: bool,
                review_out: list | None = None, corrections_out: list | None = None,
                decisions: list | None = None,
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

    # 组级可疑统计：n、不同顶层根数、是否有 material_url。
    group_n: dict[str, int] = {}
    group_roots: dict[str, set[str]] = {}
    group_mat: dict[str, bool] = {}
    for r in rows:
        gid = r[2]
        if gid is None:
            continue
        group_n[gid] = group_n.get(gid, 0) + 1
        if r[4]:
            group_mat[gid] = True
        for code in kp_codes.get(int(r[0]), []):
            group_roots.setdefault(gid, set()).add(kp_root(code))
    suspicious_gids = {
        gid for gid, mapped in gid_cat.items()
        if group_is_suspicious(mapped, group_n.get(gid, 0),
                               len(group_roots.get(gid, set())), group_mat.get(gid, False))
    }

    own_review = review_out is None
    own_corrections = corrections_out is None
    review: list[dict] = [] if own_review else review_out
    corrections: list[dict] = [] if own_corrections else corrections_out
    local_decisions: list[dict] = [] if decisions is None else decisions
    pending: list[tuple] = []
    reading_urls: dict[str, str] = {}
    overrides: dict[int, str] = {}

    # 1) 逐题定类别（正常组标题胜；可疑组 KP 纠错；无 map 走 KP/位置）。
    for r in rows:
        qid, qno, gid, group_order, url, sub_no, is_active, answer = r
        qid = int(qid)
        practiceable = bool(is_active) and (answer or "") != ""
        mapped = gid_cat.get(gid) if gid is not None else None
        suspicious = gid in suspicious_gids
        kp_cat = derive_kp_category(kp_codes.get(qid, []))
        # spec §5.2.5：位置推断只用于 NULL group_id。非空但无 map 的 gid 是
        # 「标题被 OCR 吞掉」的区间，按原卷题号套相邻大题会张冠李戴，宁可进复核。
        inferred = _infer_by_position(sections, group_order, qno) if gid is None else None
        cat, audit = decide_category(mapped, kp_cat, inferred, suspicious)
        d = {
            "qid": qid, "question_no": int(qno), "sub_no": int(sub_no or 0),
            "paper_id": int(paper_id), "year": int(year or 0),
            "exam_type": exam_type or "", "group_id": gid, "mapped": mapped,
            "suspicious": suspicious, "cat": cat, "block": None,
            "practiceable": practiceable,
        }
        local_decisions.append(d)
        if audit and cat != mapped:
            # 只审计真正改了板块的题（同类别确认不算 correction）。
            corrections.append({
                "paper_id": int(paper_id), "question_no": int(qno), "qid": qid,
                "reason": "kp_corrected", "mapped": mapped, "kp": kp_cat,
                "cat": cat,
            })
        if cat == "writing":
            # 作文是明确排除，不属于复核；writing 硬排除，KP 不得覆盖。
            d["block"] = "writing"
            if practiceable:
                stats["excluded"] += 1
            continue
        # 纠正题写纠正类别，复核题写 __review__ 哨兵；与 map 相同则不写。
        exp = expected_override(mapped, cat)
        if exp is not None:
            overrides[qid] = exp
        if cat == "reading" and url:
            reading_urls.setdefault(url, "")
        pending.append((r, d, cat))

    # 2) 所有最终 category=reading 的题都参与体裁判定；判不定时沿用库里已有体裁，
    #    否则构建器会把运行时仍能解析的题误记成复核（block 与 CTE 不一致）。
    existing_genres = fetch_genres(conn, list(reading_urls))
    for url in list(reading_urls):
        article = _read_article(url)
        genre = rule_genre(article) or _classify_genre_llm(cfg, article)
        if genre and apply:
            upsert_genre(conn, url, genre)
        reading_urls[url] = genre or existing_genres.get(url, "")

    # 3) resolve_block + 计数/复核（review 只放真正未归类的 no_block）。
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

    if apply:
        with conn.cursor() as cur:
            for qid, cat in overrides.items():
                cur.execute(INSERT_OVERRIDE_SQL, (qid, cat))

    if own_review and apply and review:
        append_reviews(REVIEW_PATH, review, load_review_keys(REVIEW_PATH))
    if own_corrections and apply and corrections:
        append_reviews(CORRECTIONS_PATH, corrections, load_review_keys(CORRECTIONS_PATH))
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
    occurrence_review: list[dict] = []
    corrections_entries: list[dict] = []
    decisions: list[dict] = []
    tmp_review = tmp_corrections = None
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

        for pid, key, yr, et, _sid in papers:
            st = build_paper(conn, cfg, pid, key, args.apply,
                             review_out=occurrence_review,
                             corrections_out=corrections_entries,
                             decisions=decisions, year=yr, exam_type=et)
            total_skipped += st["skipped"]

        # 复核文件按规范 q.id 去重（不是按卷位置），冲突题一题一行；
        # kp_corrected 审计走独立文件，绝不混进 review（避免 wc -l 误读）。
        canon_pract = canonical_rows([d for d in decisions if d.get("practiceable")])
        review_entries = [
            {"paper_id": d["paper_id"], "question_no": d["question_no"],
             "qid": d["qid"], "reason": "no_block"}
            for d in canon_pract if not d.get("block")
        ]
        conflict_map = {int(c["qid"]): int(c["blocks"])
                        for c in cross_paper_conflicts(decisions)}
        if args.apply and not args.paper_id:
            upserts, deletes = override_plan(decisions)
            apply_override_plan(conn, upserts, deletes)
            reconcile_overrides(conn)
            with conn.cursor() as cur:
                cur.execute(CONFLICT_SQL)
                for qid, nb in cur.fetchall():
                    conflict_map[int(qid)] = max(conflict_map.get(int(qid), 0), int(nb))
        review_entries += [
            {"qid": qid, "reason": "cross_paper_conflict", "blocks": nb}
            for qid, nb in sorted(conflict_map.items())
        ]
        review_entries = dedupe_reviews(review_entries, set())
        review_total = len(review_entries)

        summary = summarize_decisions(decisions)
        if args.apply:
            if args.paper_id:
                old_review = load_jsonl(REVIEW_PATH)
                old_corr = load_jsonl(CORRECTIONS_PATH)
                merged_review = old_review + dedupe_reviews(
                    review_entries, {review_key(x) for x in old_review})
                merged_corr = old_corr + dedupe_reviews(
                    corrections_entries, {review_key(x) for x in old_corr})
            else:
                merged_review = dedupe_reviews(review_entries, set())
                merged_corr = dedupe_reviews(corrections_entries, set())
            # 先落临时文件，commit 成功后再替换，失败不清空旧清单。
            tmp_review = write_jsonl_temp(REVIEW_PATH, merged_review)
            tmp_corrections = write_jsonl_temp(CORRECTIONS_PATH, merged_corr)
            conn.commit()
            os.replace(tmp_review, REVIEW_PATH)
            os.replace(tmp_corrections, CORRECTIONS_PATH)
            print(
                f"[ok] 归类 {summary['classified']} / 复核 {review_total} / "
                f"排除(writing) {summary['excluded']} / 跳过 {total_skipped} 卷",
                flush=True)
        else:
            conn.rollback()
            print(
                f"[dry-run] 将归类 {summary['classified']} / 复核 {review_total} / "
                f"排除(writing) {summary['excluded']} / 跳过 {total_skipped} 卷；"
                "确认后加 --apply",
                flush=True)
    finally:
        for tmp in (tmp_review, tmp_corrections):
            try:
                if tmp is not None and tmp.exists():
                    tmp.unlink()
            except OSError:
                pass
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


__all__ = [
    "main", "build_paper", "resolve_block", "canonical_rows", "upsert_genre",
    "clean_title", "derive_kp_category", "group_is_suspicious", "decide_category",
    "summarize_decisions", "cross_paper_conflicts", "override_plan",
    "expected_override", "REVIEW", "dedupe_reviews", "review_key", "is_chinese_paper",
]