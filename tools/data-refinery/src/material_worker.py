#!/usr/bin/env python3
"""常驻共享材料保存 worker（apps/server research-materials 服务专用）。

协议：stdin 每行一个 JSON 请求 `{"id","url","body","paperId"}`，
stdout 每行一个 JSON 响应 `{"id","ok":true,"data":{oldUrl,newUrl,note}}`
或 `{"id","ok":false,"error"}`。save 逻辑与 edit_material_cli.main 共用
`run_save`（同一套 doc_key/兄弟题同步/override 语义）。

为什么常驻：每次保存 spawn 新解释器要付 ~0.5s 的启动+导入成本
（pymysql/cryptography + apply_fixes 链路，2026-12-10 实测 0.86s/次），
worker 只在 server 启动后付一次，之后每次保存只剩 DB + 文件工作。
"""
from __future__ import annotations

import json
import sys

from edit_material_cli import MaterialSaveError, run_save


def _respond(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def main() -> int:
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        req: dict = {}
        try:
            req = json.loads(raw)
            data = run_save(
                str(req["url"]),
                str(req.get("body") or ""),
                int(req["paperId"]) if req.get("paperId") is not None else None,
            )
            _respond({"id": req.get("id"), "ok": True, "data": data})
        except (MaterialSaveError, KeyError, ValueError, TypeError) as exc:
            _respond({"id": req.get("id"), "ok": False, "error": str(exc)})
        except Exception as exc:  # noqa: BLE001 - 单个请求异常绝不能杀死常驻进程
            _respond({"id": req.get("id"), "ok": False,
                      "error": f"{type(exc).__name__}: {exc}"})
    return 0


if __name__ == "__main__":
    sys.exit(main())