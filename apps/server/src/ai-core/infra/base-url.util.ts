/** 模型 baseUrl 统一为裸根：客户端自己拼 /v1/...，末尾 /v1 或斜杠会导致 /v1/v1。 */
export function normalizeModelBaseUrl(url: string): string {
  return url.replace(/\/+$/, '').replace(/\/v1$/, '');
}
