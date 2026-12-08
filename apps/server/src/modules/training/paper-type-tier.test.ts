import { describe, expect, it } from 'vitest';
import { pickAwardTierKey } from './paper-type-tier';

describe('pickAwardTierKey', () => {
  const tiers = ['1', '2', '3', '5', '10'];

  it('取不超过总题数的最大档', () => {
    expect(pickAwardTierKey(1, tiers)).toBe('1');
    expect(pickAwardTierKey(2, tiers)).toBe('2');
    expect(pickAwardTierKey(3, tiers)).toBe('3');
    expect(pickAwardTierKey(4, tiers)).toBe('3');
    expect(pickAwardTierKey(10, tiers)).toBe('10');
    expect(pickAwardTierKey(21, tiers)).toBe('10');
  });

  it('按实际启用的档位算，不写死 2 题档', () => {
    expect(pickAwardTierKey(2, ['1', '3', '5', '10'])).toBe('1');
    expect(pickAwardTierKey(4, ['3', '10'])).toBe('3');
    expect(pickAwardTierKey(2, ['3', '10'])).toBeNull();
  });

  it('忽略非数字 / 0 / 负数 / 超大档', () => {
    expect(pickAwardTierKey(5, ['0', '-1', 'abc', '6', '5'])).toBe('5');
    expect(pickAwardTierKey(0, tiers)).toBeNull();
    expect(pickAwardTierKey(Number.NaN, tiers)).toBeNull();
  });
});
