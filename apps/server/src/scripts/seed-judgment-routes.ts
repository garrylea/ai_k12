/**
 * 幂等补齐 judgment 路由：upsert models.local，只插入缺失的 (scene='judgment', subject)。
 * 不覆盖管理员已改过的云端模型。
 * 运行：cd apps/server && npx tsx src/scripts/seed-judgment-routes.ts
 */
import * as dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import mysql from 'mysql2/promise';
import { routeConfig } from '../ai-core/config.js';
import { encryptApiKey } from '../common/utils/api-key-crypto.js';
import { resolveSeedRoute } from './llm-route-seed.util.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '../../.env') });

async function main() {
  const pool = mysql.createPool({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'ai_k12',
    password: process.env.DB_PASS ?? 'ai_k12',
    database: process.env.DB_NAME ?? 'ai_k12',
  });

  // 1) models.local 必须存在（本地探测/判题依赖）
  const local = routeConfig.models.local;
  if (!local?.baseUrl || !local?.apiKey) {
    throw new Error('LOCAL_LLM_BASE_URL / LOCAL_LLM_API_KEY 未配置，无法 seed models.local');
  }
  const [localRows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT id FROM llm_models WHERE model_key = ?', ['local']);
  if (localRows.length > 0) {
    await pool.execute(
      `UPDATE llm_models SET name=?, provider_type=?, model_id=?, base_url=?, api_key=?,
         context_window=?, max_output_tokens=?, is_enabled=1, updated_at=CURRENT_TIMESTAMP(3)
       WHERE model_key='local'`,
      [local.modelId, local.provider, local.modelId, local.baseUrl, encryptApiKey(local.apiKey),
       local.contextWindow, local.maxOutputTokens],
    );
  } else {
    await pool.execute(
      `INSERT INTO llm_models (model_key,name,provider_type,model_id,base_url,api_key,context_window,max_output_tokens,is_enabled)
       VALUES ('local',?,?,?,?,?,?,?,1)`,
      [local.modelId, local.provider, local.modelId, local.baseUrl, encryptApiKey(local.apiKey),
       local.contextWindow, local.maxOutputTokens],
    );
  }

  // 2) 已存在的 judgment 路由跳过；缺失的按 YAML 插入（云端模型不存在则降级/跳过）
  const [modelRows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT model_key FROM llm_models WHERE is_enabled = 1');
  const seeded = new Set((modelRows as Array<{ model_key: string }>).map((r) => r.model_key));
  const routes = routeConfig.routes.judgment ?? [];
  for (const rule of routes) {
    const [exists] = await pool.execute<mysql.RowDataPacket[]>(
      'SELECT id FROM llm_routes WHERE scene = ? AND subject = ?', ['judgment', rule.subject]);
    if (exists.length > 0) {
      console.log(`[judgment-routes] 跳过已有 ${rule.subject}`);
      continue;
    }
    const resolved = resolveSeedRoute(rule, seeded);
    if (resolved.skipped) {
      console.warn(`[judgment-routes] 跳过 ${rule.subject}（模型均未配置）`);
      continue;
    }
    await pool.execute(
      'INSERT INTO llm_routes (scene, subject, primary_model_key, fallback_model_key) VALUES (?,?,?,?)',
      ['judgment', rule.subject, resolved.primary, resolved.fallback],
    );
    console.log(`[judgment-routes] 插入 ${rule.subject} -> ${resolved.primary} / ${resolved.fallback ?? '-'}`);
    if (resolved.primary === 'local' && !resolved.fallback) {
      console.warn(
        `[judgment-routes] 警告：${rule.subject} 的云端判题已禁用——配置的云端模型不在 llm_models 中`,
      );
    }
  }
  await pool.end();
}

main().catch((e) => { console.error('[judgment-routes] 失败:', e); process.exit(1); });