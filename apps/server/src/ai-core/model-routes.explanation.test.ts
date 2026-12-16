import { describe, it, expect } from 'vitest';
import { routeConfig } from './config.js';

describe('explanation 路由配置', () => {
  it('云端按学科区分：math/physics/chemistry qwen3.8-max→deepseek-flash；语英道 deepseek-flash 无 fallback', () => {
    const rules = Object.fromEntries((routeConfig.routes.explanation ?? []).map((r) => [r.subject, r]));
    for (const s of ['math', 'physics', 'chemistry']) {
      expect(rules[s]).toMatchObject({ primary: 'qwen3.8-max', fallback: 'deepseek-flash' });
    }
    for (const s of ['chinese', 'english', 'politics']) {
      expect(rules[s].primary).toBe('deepseek-flash');
      expect(rules[s].fallback ?? null).toBeNull();
    }
  });
});
