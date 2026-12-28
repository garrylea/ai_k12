import { describe, it, expect } from 'vitest';
import { routeConfig } from './config.js';

describe('hint 路由配置', () => {
  it('理科（数/物/化）qwen4-max→deepseek-flash；文科（语/英/道）deepseek-flash→qwen3.8-max', () => {
    const rules = Object.fromEntries((routeConfig.routes.hint ?? []).map((r) => [r.subject, r]));
    for (const s of ['math', 'physics', 'chemistry']) {
      expect(rules[s]).toMatchObject({ primary: 'qwen4-max', fallback: 'deepseek-flash' });
    }
    for (const s of ['chinese', 'english', 'politics']) {
      expect(rules[s]).toMatchObject({ primary: 'deepseek-flash', fallback: 'qwen3.8-max' });
    }
  });
});
