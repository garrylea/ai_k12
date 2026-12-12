"""修复顺义二模 G2⇄G3 共享材料 override 死循环（2026-12-11 事故数据修复）。

根因：material_doc_overrides.jsonl 残留两条互逆 override（题5 修正写下
342bcccec7af→G3，题3 修正写下 cb494e40dd47→G2）。extracted 同步成新正文后，
publish 按新正文算出的 old_key 命中**上一次**的 override、复活旧正文，回灌再
拿 published 覆盖库——题3 的共享材料永远改不动。代码侧断环已修在
apply_fixes._correct_article_doc（写 override 时失效 old_key==new_key 的旧记录，
回归测试 test_article_fix_invalidates_reverse_override_cycle）。

本脚本修复该卷数据（归属经用户确认：题3/4→G2「第二组：青瓦韵四时」，
题5/6→G3「第三组：“四合”养心性」）：
  1. 删除该卷两条循环 override
  2. DB 题3/4 改挂 G2 文档、题5/6 改挂 G3 文档，两阶段重算 content_hash
  3. extracted 的 material_text 按组同步（publish 按它分组外置）
  4. manual_fixes 题3/题5 记录的 applied_hash 同步（防 needing_replay 误报）
  5. 重发布 + 回灌（questions-only）
  6. 复查 DB / published 一致，不一致退出码 1

用法（cd tools/data-refinery）：
    python3 repair_shunyi_g2g3_cycle.py
"""

import json
import subprocess
import sys
from pathlib import Path

import pymysql

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "src"))

from config import RefineryConfig  # noqa: E402
from db_loader import content_hash  # noqa: E402

REL = "语文/初中/second/2026/2026初三语文顺义二模"
SOURCE = "2026初三语文顺义二模"
G2_KEY = "342bcccec7af"   # 第二组：青瓦韵四时（成语题材料）
G3_KEY = "cb494e40dd47"   # 第三组：“四合”养心性（标点/填句题材料）
GROUP_DOC = {3: G2_KEY, 4: G2_KEY, 5: G3_KEY, 6: G3_KEY}


def _url(key: str) -> str:
    return f"materials/chinese/{key}/content.md"


def _read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines()
            if l.strip()]


def _write_jsonl(path: Path, rows: list[dict]) -> None:
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows),
                    encoding="utf-8")


def main() -> int:
    cfg = RefineryConfig.from_env()
    out = cfg.output_dir
    conn = pymysql.connect(host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
                           password=cfg.db_pass, database=cfg.db_name,
                           charset="utf8mb4")
    cur = conn.cursor()

    # ---- 前置核对 ----
    cur.execute("SELECT id FROM exam_papers WHERE source_key=%s", (f"{REL}/{SOURCE}",))
    row = cur.fetchone()
    if not row:
        print(f"[ERROR] 库里没有这份卷：{REL}/{SOURCE}")
        return 2
    paper_id = int(row[0])
    print(f"[check] paper={paper_id} {SOURCE}")

    bodies = {}
    for key in (G2_KEY, G3_KEY):
        p = out / "assets" / _url(key)
        if not p.exists():
            print(f"[ERROR] 文档不存在：{p}")
            return 2
        bodies[key] = p.read_text(encoding="utf-8").strip()
    assert "第二组" in bodies[G2_KEY] and "第三组" in bodies[G3_KEY], "文档内容与 key 不符"

    ph = ",".join(["%s"] * len(GROUP_DOC))
    cur.execute(
        "SELECT pq.group_order, q.id, q.content, q.options, q.material_text, q.material_url "
        "FROM paper_questions pq JOIN questions q ON q.id=pq.question_id "
        f"WHERE pq.paper_id=%s AND pq.group_order IN ({ph})",
        (paper_id, *GROUP_DOC))
    rows = cur.fetchall()
    if len(rows) != len(GROUP_DOC):
        print(f"[ERROR] 题3-6 不齐：只查到 {len(rows)} 行")
        return 2
    print("[before] " + " | ".join(
        f"题{r[0]}: #{r[1]} → {(r[5] or '无').split('/')[-2]}" for r in rows))

    # ---- 1. 删循环 override ----
    ov_path = out / "material_doc_overrides.jsonl"
    overrides = _read_jsonl(ov_path)
    kept = [r for r in overrides
            if not (r.get("provenance_source") == SOURCE
                    and r.get("old_key") in (G2_KEY, G3_KEY))]
    removed = len(overrides) - len(kept)
    _write_jsonl(ov_path, kept)
    print(f"[override] 删除 {removed} 条循环记录（期望 2）")

    # ---- 2. DB 改挂 + 两阶段重算 hash ----
    new_hash: dict[int, str] = {}
    for idx, (go, qid, content, opts_json, mt, _url_old) in enumerate(rows):
        cur.execute("UPDATE questions SET content_hash=%s WHERE id=%s",
                    (f"_tmp_repair_{idx}", qid))
    for go, qid, content, opts_json, mt, _url_old in rows:
        opts = json.loads(opts_json) if opts_json else None
        url = _url(GROUP_DOC[go])
        h = content_hash(content or "", opts, mt, url)
        try:
            cur.execute("UPDATE questions SET material_url=%s, content_hash=%s WHERE id=%s",
                        (url, h, qid))
        except pymysql.err.IntegrityError:
            cur.execute("UPDATE questions SET material_url=%s WHERE id=%s", (url, qid))
            print(f"[WARN] 题{go} hash 撞车，只改 URL（hash 保留旧值）")
            h = None
        new_hash[int(go)] = h
        print(f"[db] 题{go} #{qid} → {url.split('/')[-2]}")

    # ---- 3. extracted 按组同步 ----
    ext_path = out / "extracted" / REL / f"{SOURCE}.jsonl"
    ext = _read_jsonl(ext_path)
    n = 0
    for r in ext:
        go = r.get("group_order")
        if go in GROUP_DOC:
            body = bodies[GROUP_DOC[go]]
            if r.get("material_text") != body:
                r["material_text"] = body
                n += 1
            r.pop("_post_material_text", None)
    _write_jsonl(ext_path, ext)
    print(f"[extracted] 同步 {n} 行 material_text（题3/4→G2，题5/6→G3）")

    # ---- 4. manual_fixes applied_hash 同步 ----
    fix_path = out / "manual_fixes" / f"{SOURCE}.jsonl"
    fixes = _read_jsonl(fix_path)
    n = 0
    for r in fixes:
        go = r.get("group_order")
        if r.get("applied") and go in new_hash and new_hash[go]:
            if r.get("applied_hash") != new_hash[go]:
                r["applied_hash"] = new_hash[go]
                n += 1
    _write_jsonl(fix_path, fixes)
    print(f"[manual_fixes] 同步 {n} 条 applied_hash")
    conn.commit()

    # ---- 5. 重发布 + 回灌 ----
    for argv in (
        [sys.executable, "src/publish_cli.py", "--file-exact", REL, "--force"],
        [sys.executable, "src/db_loader_cli.py", "--load-cards", "--questions-only",
         "--file-exact", REL],
    ):
        print(f"\n[run] {' '.join(argv[1:])}", flush=True)
        rc = subprocess.call(argv, cwd=ROOT)
        if rc != 0:
            print(f"[ERROR] 上一步退出码 {rc}，中止（DB 修复已提交，可重跑本脚本续走）")
            return rc

    # ---- 6. 复查 ----
    cur.execute(
        "SELECT pq.group_order, q.material_url FROM paper_questions pq "
        "JOIN questions q ON q.id=pq.question_id "
        f"WHERE pq.paper_id=%s AND pq.group_order IN ({ph})", (paper_id, *GROUP_DOC))
    db_urls = {int(go): url for go, url in cur.fetchall()}
    pub_urls = {int(r["group_order"]): r.get("material_url")
                for r in _read_jsonl(out / "published" / REL / f"{SOURCE}.jsonl")
                if r.get("group_order") in GROUP_DOC}
    ok = True
    print("\n[verify] 题号 | DB | published | 期望")
    for go, key in GROUP_DOC.items():
        want = _url(key)
        good = db_urls.get(go) == want and pub_urls.get(go) == want
        ok &= good
        print(f"  题{go}: {(db_urls.get(go) or '无').split('/')[-2]} | "
              f"{(pub_urls.get(go) or '无').split('/')[-2]} | {key} "
              f"{'✓' if good else '✗ 不一致'}")
    conn.close()
    if not ok:
        print("[FAIL] 复查不一致，请检查上方输出")
        return 1
    print("[ok] 修复完成：题3/4→G2，题5/6→G3，DB 与 published 一致")
    return 0


if __name__ == "__main__":
    sys.exit(main())
