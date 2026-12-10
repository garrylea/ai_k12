import { useCallback, useEffect, useState } from 'react';
import { resolveAsset } from '@/components/markdown';

// 文章文档（Markdown）按 URL 取文并缓存：同 URL 只请求一次，多个组件共享同一 Promise。
// 失败不入缓存，允许 MaterialBlock 的重试按钮再次发起。
const pending = new Map<string, Promise<string>>();
const resolved = new Map<string, string>();

export function getCachedMaterialDoc(url: string | null | undefined): string | null {
  if (!url) return null;
  return resolved.get(resolveAsset(url)) ?? null;
}

/**
 * 写盘后清缓存（2026-12-10 事故）：纯标记修改（加点字/波浪线）不换 doc_key，
 * 管线原地重写**同一个 URL** 的 content.md。缓存不失效时，保存后预览仍是旧文，
 * 再次编辑从旧底稿起步，保存即覆盖上一次修改（《说"闲"道"忙"》19:06→19:08 实测）。
 */
export function invalidateMaterialDoc(url: string | null | undefined): void {
  if (!url) return;
  const key = resolveAsset(url);
  resolved.delete(key);
  pending.delete(key);
}

export function preloadMaterialDoc(url: string): Promise<string> {
  const key = resolveAsset(url);
  const hit = resolved.get(key);
  if (hit !== undefined) return Promise.resolve(hit);
  const existing = pending.get(key);
  if (existing) return existing;
  const p = fetch(key)
    .then((r) => {
      if (!r.ok) throw new Error(String(r.status));
      return r.text();
    })
    .then((text) => {
      resolved.set(key, text);
      pending.delete(key);
      return text;
    })
    .catch((err) => {
      pending.delete(key);
      throw err;
    });
  pending.set(key, p);
  return p;
}

export type MaterialDocState = {
  text: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  retry: () => void;
  /** 文档被写过之后调用：清缓存并强制重拉（URL 不变时缓存会陈旧） */
  refresh: () => void;
};

export function useMaterialDoc(url: string | null | undefined): MaterialDocState {
  const initial = getCachedMaterialDoc(url);
  const [text, setText] = useState<string | null>(initial);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    !url ? 'idle' : initial !== null ? 'ready' : 'loading',
  );
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!url) { setText(null); setStatus('idle'); return; }
    const cached = getCachedMaterialDoc(url);
    if (cached !== null) { setText(cached); setStatus('ready'); return; }
    let alive = true;
    // 先清上一篇文章：QuestionRunner 换题是 prop 变化、不重挂载，
    // 不清就会在 B 题下显示 A 题的文章（派生状态必须带 key 归属）。
    setText(null);
    setStatus('loading');
    preloadMaterialDoc(url)
      .then((t) => { if (alive) { setText(t); setStatus('ready'); } })
      .catch(() => { if (alive) { setText(null); setStatus('error'); } });
    return () => { alive = false; };
  }, [url, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  // 写盘后刷新：先清缓存再 bump nonce，effect 才会真正重新 fetch（不清缓存会命中旧正文）
  const refresh = useCallback(() => {
    invalidateMaterialDoc(url);
    setNonce((n) => n + 1);
  }, [url]);

  return { text, status, retry, refresh };
}
