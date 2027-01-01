/** 本地健康探测超时：地址不可达时每次探测最多占用这么久（避免开考前被 1.5s 超时拖慢）。 */
const PROBE_TIMEOUT_MS = 600;

/**
 * 本地 llama.cpp / LM Studio 可用性探测（OpenAI 兼容 GET /v1/models）。
 * 在线缓存 30s，离线缓存 60s；判题调用失败时由调用方 invalidate() 立即失效。
 */
export class LocalModelProbe {
  private readonly cache = new Map<string, { ok: boolean; until: number }>();

  async isAvailable(baseUrl: string | null | undefined): Promise<boolean> {
    if (!baseUrl) return false;
    const now = Date.now();
    const hit = this.cache.get(baseUrl);
    if (hit && hit.until > now) return hit.ok;

    const root = baseUrl.replace(/\/+$/, '');
    const modelsUrl = root.endsWith('/v1') ? `${root}/models` : `${root}/v1/models`;
    let ok = false;
    try {
      const res = await fetch(modelsUrl, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      ok = res.ok;
    } catch {
      ok = false;
    }
    this.cache.set(baseUrl, { ok, until: now + (ok ? 30_000 : 60_000) });
    return ok;
  }

  /** 本地判题失败后调用：清掉缓存，下一次探测重新请求。 */
  invalidate(baseUrl?: string | null): void {
    if (baseUrl) this.cache.delete(baseUrl);
    else this.cache.clear();
  }

  /** 本地判题失败后：把该 baseUrl 强制缓存为离线 60s（不是简单清缓存）。 */
  markOffline(baseUrl?: string | null): void {
    if (!baseUrl) return;
    this.cache.set(baseUrl, { ok: false, until: Date.now() + 60_000 });
  }
}
