/**
 * 解析路由：`explanation` 场景按学科配置（数/物/化 qwen3.8-max→deepseek-flash；
 * 语/英/道 deepseek-flash 无 fallback）。读 YAML routes.explanation，幂等 upsert 进 llm_routes。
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
import { resolveSeedRoute } from './llm-route-seed.util.js';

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

  for (const rule of rules) {
    const resolved = resolveSeedRoute(rule, enabled);
    if (resolved.skipped) {
      console.warn(`[explanation-route] 跳过 ${rule.subject}：主模型 ${rule.primary} 与 fallback ${rule.fallback ?? '-'} 均未启用`);
      continue;
    }
    if (!enabled.has(rule.primary)) {
      console.warn(`[explanation-route] ${rule.subject} 主模型 ${rule.primary} 未启用，降级用 ${resolved.primary}`);
    }
    if (rule.fallback && !enabled.has(rule.fallback)) {
      console.warn(`[explanation-route] ${rule.subject} fallback ${rule.fallback} 未启用，按无 fallback 处理`);
    }

    const [existing] = await pool.execute<mysql.RowDataPacket[]>(
      'SELECT id FROM llm_routes WHERE scene = ? AND subject = ?',
      ['explanation', rule.subject],
    );
    if (existing.length > 0) {
      await pool.execute(
        `UPDATE llm_routes SET primary_model_key = ?, fallback_model_key = ?, updated_at = CURRENT_TIMESTAMP(3)
         WHERE scene = 'explanation' AND subject = ?`,
        [resolved.primary, resolved.fallback, rule.subject],
      );
      console.log(`[explanation-route] 路由 explanation/${rule.subject} 已更新 -> ${resolved.primary} / ${resolved.fallback ?? '-'}`);
    } else {
      await pool.execute(
        'INSERT INTO llm_routes (scene, subject, primary_model_key, fallback_model_key) VALUES (?, ?, ?, ?)',
        ['explanation', rule.subject, resolved.primary, resolved.fallback],
      );
      console.log(`[explanation-route] 路由 explanation/${rule.subject} 已插入 -> ${resolved.primary} / ${resolved.fallback ?? '-'}`);
    }
  }

  console.log('[explanation-route] 完成。重启后端（或后台保存路由）后生效。');
  await pool.end();
}

main().catch((e) => { console.error('[explanation-route] 失败:', e); process.exit(1); });
