import { describe, it, expect } from 'vitest';
import { routeConfig } from '../ai-core/config.js';
import { applyExplanationRoutes, type ExplanationRouteLogger, type ExplanationRoutePool } from './explanation-route.util.js';

function makeFakePool() {
  const rows = new Map<string, { id: number; scene: string; subject: string; primary: string; fallback: string | null }>();
  let nextId = 1;
  const statements: string[] = [];
  const pool: ExplanationRoutePool = {
    async execute(sql: string, params: unknown[] = []) {
      statements.push(sql.trim().split(/\s+/)[0].toUpperCase());
      if (sql.startsWith('SELECT id FROM llm_routes')) {
        const [scene, subject] = params as [string, string];
        const hit = rows.get(`${scene}:${subject}`);
        return [hit ? [{ id: hit.id }] : [], []];
      }
      if (sql.startsWith('UPDATE llm_routes')) {
        const [primary, fallback, subject] = params as [string, string | null, string];
        const key = `explanation:${subject}`;
        const hit = rows.get(key);
        if (hit) {
          hit.primary = primary;
          hit.fallback = fallback;
        }
        return [{ affectedRows: hit ? 1 : 0 }, []];
      }
      if (sql.startsWith('INSERT INTO llm_routes')) {
        const [scene, subject, primary, fallback] = params as [string, string, string, string | null];
        rows.set(`${scene}:${subject}`, { id: nextId++, scene, subject, primary, fallback });
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`unexpected sql: ${sql}`);
    },
  };
  return { pool, rows, statements };
}

const silentLogger: ExplanationRouteLogger = { warn: () => {}, log: () => {} };

describe('applyExplanationRoutes — set-explanation-route 幂等 upsert', () => {
  it('按 YAML 六学科写入云端路由；重复执行只更新不产生重复行', async () => {
    const rules = routeConfig.routes.explanation ?? [];
    expect(rules).toHaveLength(6);
    const enabled = new Set(['qwen4-max', 'qwen3.8-max', 'deepseek-flash']);
    const { pool, rows, statements } = makeFakePool();

    await applyExplanationRoutes(pool, rules, enabled, silentLogger);
    expect(rows.size).toBe(6);
    expect(rows.get('explanation:math')).toMatchObject({ primary: 'qwen4-max', fallback: 'deepseek-flash' });
    for (const subject of ['physics', 'chemistry']) {
      expect(rows.get(`explanation:${subject}`)).toMatchObject({ primary: 'qwen3.8-max', fallback: 'deepseek-flash' });
    }
    for (const subject of ['chinese', 'english', 'politics']) {
      expect(rows.get(`explanation:${subject}`)).toMatchObject({ primary: 'deepseek-flash', fallback: null });
    }

    const insertsAfterFirst = statements.filter((s) => s === 'INSERT').length;
    expect(insertsAfterFirst).toBe(6);

    // 第二次执行：全部走 UPDATE，行数不变（幂等）
    await applyExplanationRoutes(pool, rules, enabled, silentLogger);
    expect(rows.size).toBe(6);
    expect(statements.filter((s) => s === 'INSERT').length).toBe(6);
    expect(statements.filter((s) => s === 'UPDATE').length).toBe(6);
    expect(rows.get('explanation:math')).toMatchObject({ primary: 'qwen4-max', fallback: 'deepseek-flash' });
  });

  it('主模型未启用时降级用 fallback；主备都未启用则跳过', async () => {
    const { pool, rows } = makeFakePool();
    await applyExplanationRoutes(pool, [
      { subject: 'math', primary: 'qwen4-max', fallback: 'deepseek-flash' },
      { subject: 'chinese', primary: 'kimi', fallback: null },
    ], new Set(['deepseek-flash']), silentLogger);
    expect(rows.size).toBe(1);
    expect(rows.get('explanation:math')).toMatchObject({ primary: 'deepseek-flash', fallback: null });
  });
});
