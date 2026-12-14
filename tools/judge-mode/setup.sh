#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT/apps/server/.env"
SQL="$ROOT/tools/db/migrations/2026-12-14_session_judge_consent.sql"

read_env() {
  grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- || true
}
DB_HOST="$(read_env DB_HOST)"; DB_HOST="${DB_HOST:-localhost}"
DB_PORT="$(read_env DB_PORT)"; DB_PORT="${DB_PORT:-3306}"
DB_USER="$(read_env DB_USER)"; DB_USER="${DB_USER:-ai_k12}"
DB_PASS="$(read_env DB_PASS)"; DB_PASS="${DB_PASS:-ai_k12}"
DB_NAME="$(read_env DB_NAME)"; DB_NAME="${DB_NAME:-ai_k12}"

echo "[judge-mode] 应用迁移 $SQL"
mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -p"$DB_PASS" "$DB_NAME" < "$SQL"

# 迁移含 DDL：按仓库约定收尾跑影子表对账 schema.sql ↔ 线上库。
# 脚本缺失或执行失败时 set -e 直接中止——单命令 setup 不能静默漏表/漏列。
echo "[judge-mode] 对账 schema"
( cd "$ROOT" && python3 tools/db/schema_reconcile.py )

echo "[judge-mode] 补齐 judgment 路由"
( cd "$ROOT/apps/server" && npx tsx src/scripts/seed-judgment-routes.ts )

echo "[judge-mode] 构建并重启"
bash "$ROOT/tools/services.sh" restart