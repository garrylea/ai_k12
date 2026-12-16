import { resolveSeedRoute, type SeedRouteRule } from './llm-route-seed.util.js';

/** 最小执行接口：便于单测注入假实现（mysql2 Pool 结构兼容）。 */
export interface ExplanationRoutePool {
  execute(sql: string, params?: unknown[]): Promise<[any, any]>;
}

export interface ExplanationRouteLogger {
  warn(message: string): void;
  log(message: string): void;
}

/**
 * 按 YAML 规则幂等 upsert `llm_routes` 的 `explanation` 行（同 scene+subject 存在则更新，否则插入）。
 * 重复执行不会产生重复行；主模型未启用时按 resolveSeedRoute 降级/跳过。
 */
export async function applyExplanationRoutes(
  pool: ExplanationRoutePool,
  rules: SeedRouteRule[],
  enabled: Set<string>,
  logger: ExplanationRouteLogger = console,
): Promise<void> {
  for (const rule of rules) {
    const resolved = resolveSeedRoute(rule, enabled);
    if (resolved.skipped) {
      logger.warn(`[explanation-route] 跳过 ${rule.subject}：主模型 ${rule.primary} 与 fallback ${rule.fallback ?? '-'} 均未启用`);
      continue;
    }
    if (!enabled.has(rule.primary)) {
      logger.warn(`[explanation-route] ${rule.subject} 主模型 ${rule.primary} 未启用，降级用 ${resolved.primary}`);
    }
    if (rule.fallback && !enabled.has(rule.fallback)) {
      logger.warn(`[explanation-route] ${rule.subject} fallback ${rule.fallback} 未启用，按无 fallback 处理`);
    }

    const [existing] = await pool.execute(
      'SELECT id FROM llm_routes WHERE scene = ? AND subject = ?',
      ['explanation', rule.subject],
    );
    if (existing.length > 0) {
      await pool.execute(
        `UPDATE llm_routes SET primary_model_key = ?, fallback_model_key = ?, updated_at = CURRENT_TIMESTAMP(3)
         WHERE scene = 'explanation' AND subject = ?`,
        [resolved.primary, resolved.fallback, rule.subject],
      );
      logger.log(`[explanation-route] 路由 explanation/${rule.subject} 已更新 -> ${resolved.primary} / ${resolved.fallback ?? '-'}`);
    } else {
      await pool.execute(
        'INSERT INTO llm_routes (scene, subject, primary_model_key, fallback_model_key) VALUES (?, ?, ?, ?)',
        ['explanation', rule.subject, resolved.primary, resolved.fallback],
      );
      logger.log(`[explanation-route] 路由 explanation/${rule.subject} 已插入 -> ${resolved.primary} / ${resolved.fallback ?? '-'}`);
    }
  }
}
