import { describe, expect, it, vi } from 'vitest';
import { captureErrorMessage, createScreenCapture } from './capture';

function fakeStream() {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }], getVideoTracks: () => [{ stop }] } as unknown as MediaStream;
  return { stream, stop };
}

describe('captureScreen', () => {
  it('Web 非安全上下文直接返回 unsupported-insecure，不调用 getDisplayMedia', async () => {
    const getDisplayMedia = vi.fn();
    const capture = createScreenCapture(() => ({ secureContext: false, getDisplayMedia, grabFrame: vi.fn() }));
    await expect(capture()).resolves.toEqual({ ok: false, code: 'unsupported-insecure' });
    expect(getDisplayMedia).not.toHaveBeenCalled();
    expect(captureErrorMessage('unsupported-insecure')).toContain('HTTPS');
  });

  it('Web 成功时返回抓帧结果并停止所有 track', async () => {
    const { stream, stop } = fakeStream();
    const grabFrame = vi.fn().mockResolvedValue({ dataUrl: 'data:image/png;base64,AA', width: 800, height: 600 });
    const capture = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockResolvedValue(stream),
      grabFrame,
    }));
    await expect(capture()).resolves.toEqual({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 800, height: 600 } });
    expect(grabFrame).toHaveBeenCalledWith(stream);
    expect(stop).toHaveBeenCalled();
  });

  it('Web 抓帧异常也停止 track；NotAllowedError 归 cancelled', async () => {
    const a = fakeStream();
    const failed = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockResolvedValue(a.stream),
      grabFrame: vi.fn().mockRejectedValue(new Error('boom')),
    }));
    await expect(failed()).resolves.toEqual({ ok: false, code: 'failed' });
    expect(a.stop).toHaveBeenCalled();

    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const cancelled = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockRejectedValue(denied),
      grabFrame: vi.fn(),
    }));
    await expect(cancelled()).resolves.toEqual({ ok: false, code: 'cancelled' });
  });

  it('桌面桥：缺方法 → bridge-unavailable；透传结果与错误码', async () => {
    const missing = createScreenCapture(() => ({ bridge: { isDesktop: true, setStudentMode: vi.fn() } as never, secureContext: false, grabFrame: vi.fn() }));
    await expect(missing()).resolves.toEqual({ ok: false, code: 'bridge-unavailable' });

    const okBridge = { isDesktop: true as const, setStudentMode: vi.fn(), captureScreen: vi.fn().mockResolvedValue({ ok: true, dataUrl: 'data:image/png;base64,BB', width: 1440, height: 900 }) };
    const capture = createScreenCapture(() => ({ bridge: okBridge, secureContext: false, grabFrame: vi.fn() }));
    await expect(capture()).resolves.toEqual({ ok: true, screen: { dataUrl: 'data:image/png;base64,BB', width: 1440, height: 900 } });

    const deniedBridge = { isDesktop: true as const, setStudentMode: vi.fn(), captureScreen: vi.fn().mockResolvedValue({ ok: false, code: 'permission-denied' }) };
    const denied = createScreenCapture(() => ({ bridge: deniedBridge, secureContext: false, grabFrame: vi.fn() }));
    await expect(denied()).resolves.toEqual({ ok: false, code: 'permission-denied' });
    expect(captureErrorMessage('permission-denied')).toContain('屏幕录制');
  });
});
