#!/usr/bin/env python3
"""按 material_url 修改共享文章正文（server research 端点专用）。

复用 ``apply_fixes._correct_article_doc``：doc_key 重算、content.md 落盘、
同卷兄弟题 material_url/content_hash 同步、material_doc_overrides.jsonl
防下次 publish 冲掉——全部走人工补题同一条久经实测的路径，不在 server 端
用 TS 重实现（两套 doc_key 算法必然漂移）。

用法（由 apps/server research-materials 服务 spawn）：
    python3 src/edit_material_cli.py --url materials/chinese/{key}/content.md \
        --body-file /tmp/body.md [--paper-id 1704]

stdout 最后一行输出 ``__RESULT__{json}``（oldUrl/newUrl/note），其余行是
WARN 日志；调用方按前缀取结果。失败退出码 2，原因在 stderr。
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime
from pathlib import Path

RESULT_PREFIX = "__RESULT__"


def _backup_doc(output_dir: Path, url: str) -> Path | None:
    """改写前把当前正文备份到 output/material_doc_backups/{key}_{时间}.md。

    纯标记修改不换 doc_key → 原地重写同一文件；没有备份时，一次误覆盖就
    永远找不回中间版本（2026-12-10《说"闲"道"忙"》19:06 内容被 19:08 覆盖实测）。
    """
    src = Path(output_dir) / "assets" / url
    if not src.exists():
        return None
    dest_dir = Path(output_dir) / "material_doc_backups"
    dest_dir.mkdir(parents=True, exist_ok=True)
    key = Path(url).parent.name
    dest = dest_dir / f"{key}_{datetime.now():%Y%m%d_%H%M%S_%f}.md"
    shutil.copy2(src, dest)
    return dest


def parse_args(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--url", required=True,
                   help="旧 material_url（materials/{subject}/{doc_key}/content.md）")
    p.add_argument("--body-file", required=True, help="新正文的 UTF-8 文件")
    p.add_argument("--paper-id", type=int, default=None,
                   help="试卷 id（research 详情页必带；缺省按 URL 反查第一份引用卷）")
    return p.parse_args(argv)


def _connect_db():
    import pymysql

    from config import RefineryConfig
    cfg = RefineryConfig.from_env()
    return pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
        connect_timeout=5,
    )


def _find_context(cur, url: str, paper_id: int | None):
    """(paper_id, rec) —— rec 由 exam_papers.source_key 拆成 rel_path + source。"""
    if paper_id is not None:
        cur.execute("SELECT id, source_key FROM exam_papers WHERE id=%s",
                    (paper_id,))
    else:
        cur.execute(
            "SELECT p.id, p.source_key FROM exam_papers p "
            "JOIN paper_questions pq ON pq.paper_id=p.id "
            "JOIN questions q ON q.id=pq.question_id "
            "WHERE q.material_url=%s LIMIT 1", (url,))
    row = cur.fetchone()
    if not row:
        return None
    rel_path, _, source = str(row[1]).rpartition("/")
    return int(row[0]), {"rel_path": rel_path, "source": source}


class MaterialSaveError(Exception):
    """可预期的业务失败（URL 不匹配 / 空正文）：调用方据此返回失败，不当崩溃。"""


def run_save(url: str, body: str, paper_id: int | None) -> dict:
    """保存共享材料（CLI 与常驻 worker 共用）。返回 {oldUrl,newUrl,note}。"""
    if not (body or "").strip():
        raise MaterialSaveError("新正文为空，拒绝写入（清空材料请走题目编辑）")

    from config import RefineryConfig
    cfg = RefineryConfig.from_env()

    conn = _connect_db()
    try:
        with conn.cursor() as cur:
            found = _find_context(cur, url, paper_id)
            if found is None:
                raise MaterialSaveError(f"没有找到引用 {url} 的试卷")
            paper_id, rec = found
            cur.execute(
                "SELECT COUNT(*) FROM paper_questions pq "
                "JOIN questions q ON q.id=pq.question_id "
                "WHERE pq.paper_id=%s AND q.material_url=%s",
                (paper_id, url))
            if int(cur.fetchone()[0]) == 0:
                raise MaterialSaveError(
                    f"试卷 {paper_id} 没有题目引用 {url}，paper-id 与 url 不匹配")

            backup = _backup_doc(cfg.output_dir, url)

            from apply_fixes import _correct_article_doc
            new_url, note = _correct_article_doc(
                cur, rec, body, url, cfg.output_dir, paper_id=paper_id)
        conn.commit()
    finally:
        conn.close()
    # backup 随结果返回而不是直接 print：常驻 worker 的 stdout 是 JSON 单行协议，
    # 混入日志行会被 server 判成不可解析。
    return {
        "oldUrl": url, "newUrl": new_url, "note": note,
        "backup": str(backup) if backup is not None else None,
    }


def main(argv=None) -> int:
    args = parse_args(argv)
    body = Path(args.body_file).read_text(encoding="utf-8")
    try:
        result = run_save(args.url, body, args.paper_id)
    except MaterialSaveError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 2
    if result.get("backup"):
        print(f"[backup] 旧正文已备份：{result['backup']}", file=sys.stderr)
    print(RESULT_PREFIX + json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
