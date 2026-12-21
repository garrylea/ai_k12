/**
 * 解析路由：`explanation` 场景按学科配置（数学 qwen4-max→deepseek-flash；
 * 物/化 qwen3.8-max→deepseek-flash；语/英/道 deepseek-flash 无 fallback）。读 YAML routes.explanation，幂等 upsert 进 llm_routes。
 * 已 seed 的库靠本脚本补/更新路由（seed-llm-config.ts 是 skip-if-exists）。
 *
 * 运行：cd apps/server && npx tsx src/scripts/set-explanation-route.ts
 * 生效：脚本不改内存 registry —— 重启后端，或后台保存一次路由触发 reload。
 */
import * as dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import mysql from 'mysql2/promise';
import { routeConfig } from '../ai-core/config.js';
import { applyExplanationRoutes, type ExplanationRoutePool } from './explanation-route.util.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '../../.env') });

async function main() {
  const rules = routeConfig.routes.explanation ?? [];
  if (rules.length === 0) throw new Error('YAML 缺少 routes.explanation');

  const pool = mysql.createPool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'ai_k12',
    password: process.env.DB_PASS ?? 'ai_k12',
    database: process.env.DB_NAME ?? 'ai_k12',
  });

  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT model_key FROM llm_models WHERE is_enabled = 1',
  );
  const enabled = new Set(rows.map((r) => r.model_key));

  await applyExplanationRoutes(pool as unknown as ExplanationRoutePool, rules, enabled);

  console.log('[explanation-route] 完成。重启后端（或后台保存路由）后生效。');
  await pool.end();
}

main().catch((e) => { console.error('[explanation-route] 失败:', e); process.exit(1); });
