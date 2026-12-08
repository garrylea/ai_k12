/**
 * 按题型专项的积分档位：取「不超过总题数、且家长已启用」的最大档。
 * 数字解析失败 / 0 / 负数 / 大于总题数的档一律忽略。
 */
export function pickAwardTierKey(
  total: number,
  enabledTierKeys: readonly string[],
): string | null {
  if (!Number.isInteger(total) || total < 1) return null;
  let best: { key: string; n: number } | null = null;
  for (const key of enabledTierKeys) {
    const n = Number(key);
    if (!Number.isInteger(n) || n < 1 || n > total) continue;
    if (best == null || n > best.n) best = { key, n };
  }
  return best?.key ?? null;
}
