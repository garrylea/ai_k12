"""模型套餐/渠道管理 CLI（同步 ~/.claude/~/.codex 配置、查看渠道、增删模型）。

用法（在 tools/data-refinery 下）：
    python3 src/llm_plans_cli.py sync            # 从本地 Claude/Codex 配置 + 旧 llm_models 同步（含 /models 探测）
    python3 src/llm_plans_cli.py sync --no-discover   # 不联网探测模型列表
    python3 src/llm_plans_cli.py list            # 列出渠道（--models 同时列模型）
    python3 src/llm_plans_cli.py resolve qwen4-max    # 看模型名解析到哪个渠道
    python3 src/llm_plans_cli.py add-model --plan PLAN_KEY --model MODEL_ID [--model-key 别名]
    python3 src/llm_plans_cli.py remove-model --plan PLAN_KEY --model MODEL_ID
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import pymysql

from api_key_crypto import decrypt_api_key, mask_api_key
from config import RefineryConfig
from llm_plans import (
    collect_legacy_from_db, collect_local_specs, resolve_model_plan, sync_specs,
)


def _connect():
    cfg = RefineryConfig.from_env()
    return pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
    )


def _cmd_sync(args) -> int:
    home = Path(os.path.expanduser(args.home))
    conn = _connect()
    try:
        specs = collect_local_specs(
            home, include_legacy=lambda: collect_legacy_from_db(conn))
        stats = sync_specs(conn, specs, discover=not args.no_discover)
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM llm_plans")
            plan_rows = cur.fetchone()[0]
            cur.execute("SELECT COUNT(*) FROM llm_plan_models")
            model_rows = cur.fetchone()[0]
        print(f"[sync] 渠道账户 {len(specs)} 个 → llm_plans {plan_rows} 行"
              f"（本轮写入 {stats['plans']} 个套餐），llm_plan_models {model_rows} 行"
              f"（探测新增 {stats['discovered']}）")
        return 0
    finally:
        conn.close()


def _cmd_list(args) -> int:
    conn = _connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, plan_key, vendor, display_name, plan_type, protocol, provider_type, "
                "       base_url, api_key, priority, is_enabled, source, notes "
                "FROM llm_plans ORDER BY vendor, plan_key"
            )
            plans = cur.fetchall()
            for row in plans:
                (pid, plan_key, vendor, display, plan_type, protocol, provider_type,
                 base_url, encrypted, priority, enabled, source, notes) = row
                try:
                    key_desc = mask_api_key(decrypt_api_key(encrypted))
                except ValueError:
                    key_desc = "<解密失败>"
                flag = "on" if enabled else "off"
                print(f"{plan_key} | {vendor} | {plan_type} | {protocol} | "
                      f"{provider_type} | {flag} | prio={priority} | key={key_desc} | "
                      f"{base_url}")
                if args.models:
                    cur.execute(
                        "SELECT model_id, model_key, is_default, is_label_default, "
                        "       last_test_ok, last_test_message "
                        "FROM llm_plan_models WHERE plan_id=%s AND is_enabled=1 ORDER BY model_id",
                        (pid,))
                    items = cur.fetchall()
                    names = []
                    for mid, alias, is_default, is_label_default, test_ok, test_msg in items:
                        flags = []
                        if is_label_default:
                            flags.append("打标默认")
                        if is_default:
                            flags.append("默认渠道")
                        if test_ok is None:
                            flags.append("未测试")
                        elif test_ok:
                            flags.append("可用")
                        else:
                            flags.append(f"不可用:{test_msg or ''}")
                        names.append(f"{mid}" + (f"={alias}" if alias else "")
                                     + (f" [{'/'.join(flags)}]" if flags else ""))
                    print("    models: " + (", ".join(names) if names else "-"))
        return 0
    finally:
        conn.close()


def _cmd_resolve(args) -> int:
    conn = _connect()
    try:
        found = resolve_model_plan(conn, args.model)
        if not found:
            print(f"[not-found] 没有启用的渠道提供模型 {args.model!r}")
            print("提示：先运行 python3 src/llm_plans_cli.py sync，或用 list --models 查看可用模型")
            return 1
        print(f"model={args.model} -> plan={found['plan_key']} protocol={found['protocol']} "
              f"provider_type={found['provider_type']} upstream_model={found['model_id']} "
              f"base_url={found['base_url']} key={mask_api_key(found['api_key'])}")
        return 0
    finally:
        conn.close()


def _cmd_add_model(args) -> int:
    conn = _connect()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM llm_plans WHERE plan_key=%s", (args.plan,))
            row = cur.fetchone()
            if not row:
                print(f"[error] 渠道不存在: {args.plan}")
                return 1
            cur.execute(
                "INSERT INTO llm_plan_models (plan_id, model_id, model_key) VALUES (%s,%s,%s) "
                "ON DUPLICATE KEY UPDATE model_key=COALESCE(VALUES(model_key), model_key)",
                (row[0], args.model, args.model_key),
            )
        conn.commit()
        print(f"[ok] {args.plan} += {args.model}" +
              (f" (别名 {args.model_key})" if args.model_key else ""))
        return 0
    finally:
        conn.close()


def _cmd_remove_model(args) -> int:
    conn = _connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE pm FROM llm_plan_models pm JOIN llm_plans p ON p.id=pm.plan_id "
                "WHERE p.plan_key=%s AND pm.model_id=%s",
                (args.plan, args.model),
            )
            deleted = cur.rowcount
        conn.commit()
        print(f"[ok] 删除 {deleted} 行")
        return 0
    finally:
        conn.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="LLM 套餐/渠道管理")
    sub = parser.add_subparsers(dest="command", required=True)

    p_sync = sub.add_parser("sync", help="从本地 Claude/Codex 配置 + llm_models 同步渠道与模型")
    p_sync.add_argument("--home", default="~", help="家目录（默认 ~，测试可指定）")
    p_sync.add_argument("--no-discover", action="store_true", help="不调用 /models 探测额外模型")
    p_sync.set_defaults(func=_cmd_sync)

    p_list = sub.add_parser("list", help="列出渠道")
    p_list.add_argument("--models", action="store_true", help="同时列出各渠道的模型")
    p_list.set_defaults(func=_cmd_list)

    p_resolve = sub.add_parser("resolve", help="按模型名解析渠道")
    p_resolve.add_argument("model")
    p_resolve.set_defaults(func=_cmd_resolve)

    p_add = sub.add_parser("add-model", help="给渠道添加模型")
    p_add.add_argument("--plan", required=True)
    p_add.add_argument("--model", required=True)
    p_add.add_argument("--model-key", default=None)
    p_add.set_defaults(func=_cmd_add_model)

    p_rm = sub.add_parser("remove-model", help="从渠道移除模型")
    p_rm.add_argument("--plan", required=True)
    p_rm.add_argument("--model", required=True)
    p_rm.set_defaults(func=_cmd_remove_model)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
