import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalModelProbe } from './local-model-probe.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('LocalModelProbe', () => {
  it('2xx 视为在线，30s 内不再请求', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const probe = new LocalModelProbe();
    expect(await probe.isAvailable('http://192.168.1.8:12345')).toBe(true);
    expect(await probe.isAvailable('http://192.168.1.8:12345')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://192.168.1.8:12345/v1/models');
  });

  it('baseUrl 已带 /v1 时不重复拼', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    await new LocalModelProbe().isAvailable('http://x:12345/v1');
    expect(fetchMock.mock.calls[0][0]).toBe('http://x:12345/v1/models');
  });

  it('非 2xx / 网络错误 / 空 baseUrl 一律离线', async () => {
    const probe = new LocalModelProbe();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
    expect(await probe.isAvailable('http://x:1')).toBe(false);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await probe.isAvailable('http://y:1')).toBe(false);
    expect(await probe.isAvailable(null)).toBe(false);
  });

  it('invalidate 后下一次重新请求', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const probe = new LocalModelProbe();
    await probe.isAvailable('http://x:1');
    probe.invalidate();
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('在线缓存 30s 过期后重新探测', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const probe = new LocalModelProbe();
    await probe.isAvailable('http://x:1');
    vi.setSystemTime(Date.now() + 29_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('markOffline 后 60s 内强制离线且不探测，过期后恢复探测', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const probe = new LocalModelProbe();
    probe.markOffline('http://x:1');
    expect(await probe.isAvailable('http://x:1')).toBe(false);
    vi.setSystemTime(Date.now() + 59_000);
    expect(await probe.isAvailable('http://x:1')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 2_000);
    expect(await probe.isAvailable('http://x:1')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('markOffline 空 baseUrl 不缓存任何地址', () => {
    const probe = new LocalModelProbe();
    probe.markOffline(null);
    probe.markOffline(undefined);
  });

  it('离线缓存 60s 内不重复探测', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
    const probe = new LocalModelProbe();
    await probe.isAvailable('http://x:1');
    vi.setSystemTime(Date.now() + 59_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2_000);
    await probe.isAvailable('http://x:1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
