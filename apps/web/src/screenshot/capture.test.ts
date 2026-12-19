import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAPTURE_TIMEOUTS, captureErrorMessage, createScreenCapture, grabScreenFrame } from './capture';

function fakeStream() {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }], getVideoTracks: () => [{ stop }] } as unknown as MediaStream;
  return { stream, stop };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

  it('getDisplayMedia 在首个 await 前同步调用（保留手势）；AbortError 归 cancelled', async () => {
    const { stream } = fakeStream();
    const getDisplayMedia = vi.fn().mockResolvedValue(stream);
    const capture = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia,
      grabFrame: vi.fn().mockResolvedValue({ dataUrl: 'data:image/png;base64,AA', width: 10, height: 10 }),
    }));
    const pending = capture();
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: { displaySurface: 'monitor' }, audio: false });
    await expect(pending).resolves.toMatchObject({ ok: true });

    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const aborted = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockRejectedValue(abort),
      grabFrame: vi.fn(),
    }));
    await expect(aborted()).resolves.toEqual({ ok: false, code: 'cancelled' });
  });

  it('抓帧挂起超时 → failed，且停止全部 track', async () => {
    vi.useFakeTimers();
    const { stream, stop } = fakeStream();
    const grabFrame = vi.fn(() => new Promise<never>(() => {}));
    const capture = createScreenCapture(() => ({
      secureContext: true,
      getDisplayMedia: vi.fn().mockResolvedValue(stream),
      grabFrame,
    }));
    const pending = capture();
    await vi.advanceTimersByTimeAsync(0);
    expect(grabFrame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CAPTURE_TIMEOUTS.overall);
    await expect(pending).resolves.toEqual({ ok: false, code: 'failed' });
    expect(stop).toHaveBeenCalled();
  });

  it('桌面桥挂起超时 → failed', async () => {
    vi.useFakeTimers();
    const bridge = {
      isDesktop: true as const,
      setStudentMode: vi.fn(),
      captureScreen: vi.fn(() => new Promise<never>(() => {})),
    };
    const capture = createScreenCapture(() => ({ bridge, secureContext: false, grabFrame: vi.fn() }));
    const pending = capture();
    await vi.advanceTimersByTimeAsync(CAPTURE_TIMEOUTS.overall);
    await expect(pending).resolves.toEqual({ ok: false, code: 'failed' });
  });

  it('视频元数据等待有界超时 → reject 并清理 video', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('ImageCapture', undefined);
    const pause = vi.fn();
    const video = {
      muted: false,
      playsInline: false,
      srcObject: null as MediaStream | null,
      videoWidth: 0,
      videoHeight: 0,
      onloadedmetadata: null as (() => void) | null,
      onerror: null as (() => void) | null,
      play: vi.fn().mockResolvedValue(undefined),
      pause,
    };
    const origCreate = document.createElement.bind(document);
    const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => (
      tag === 'video' ? video as unknown as HTMLElement : origCreate(tag)
    ));
    const { stream } = fakeStream();
    const pending = grabScreenFrame(stream);
    const assertion = expect(pending).rejects.toThrow('video metadata timeout');
    await vi.advanceTimersByTimeAsync(CAPTURE_TIMEOUTS.metadata);
    await assertion;
    expect(pause).toHaveBeenCalled();
    expect(video.srcObject).toBeNull();
    spy.mockRestore();
  });

  it('grabScreenFrame 拒绝零尺寸 ImageCapture bitmap 并 close', async () => {
    const close = vi.fn();
    const bitmap = { width: 0, height: 0, close } as unknown as ImageBitmap;
    vi.stubGlobal('ImageCapture', class { grabFrame() { return Promise.resolve(bitmap); } });
    await expect(grabScreenFrame(fakeStream().stream)).rejects.toThrow('empty bitmap');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('grabScreenFrame 在 drawImage 抛错时也 close bitmap', async () => {
    const close = vi.fn();
    const bitmap = { width: 10, height: 10, close } as unknown as ImageBitmap;
    vi.stubGlobal('ImageCapture', class { grabFrame() { return Promise.resolve(bitmap); } });
    const ctx = { drawImage: vi.fn(() => { throw new Error('draw boom'); }) };
    const origCreate = document.createElement.bind(document);
    const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLElement;
      }
      return origCreate(tag);
    });
    await expect(grabScreenFrame(fakeStream().stream)).rejects.toThrow('draw boom');
    expect(close).toHaveBeenCalledTimes(1);
    spy.mockRestore();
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

    const forbiddenBridge = { isDesktop: true as const, setStudentMode: vi.fn(), captureScreen: vi.fn().mockResolvedValue({ ok: false, code: 'forbidden' }) };
    const forbidden = createScreenCapture(() => ({ bridge: forbiddenBridge, secureContext: false, grabFrame: vi.fn() }));
    await expect(forbidden()).resolves.toEqual({ ok: false, code: 'cancelled' });
  });
});
