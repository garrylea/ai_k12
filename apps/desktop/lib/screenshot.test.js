import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createScreenshotService, isTrustedSender, MAX_DATA_URL_CHARS } = require('./screenshot.js');

function makeImage({ width = 2880, height = 1800, empty = false, dataUrl = 'data:image/png;base64,AAAA' } = {}) {
  return {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    toDataURL: () => dataUrl,
  };
}

function makeDeps(overrides = {}) {
  const win = { isDestroyed: () => false, getBounds: () => ({ x: 0, y: 0, width: 1440, height: 900 }) };
  const display = { id: 7, scaleFactor: 2, size: { width: 1440, height: 900 } };
  const source = { display_id: '7', thumbnail: makeImage() };
  const deps = {
    platform: 'win32',
    desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '8', thumbnail: makeImage() }, source]) },
    screen: { getDisplayMatching: vi.fn().mockReturnValue(display) },
    clipboard: { writeImage: vi.fn() },
    nativeImage: { createFromDataURL: vi.fn().mockReturnValue(makeImage({ width: 10, height: 10 })) },
    systemPreferences: { getMediaAccessStatus: vi.fn().mockReturnValue('granted') },
    log: vi.fn(),
    ...overrides,
  };
  return { deps, win, source };
}

describe('screenshot service', () => {
  it('截当前窗口所在屏并按 scaleFactor 请求物理分辨率缩略图，返回 PNG 与尺寸', async () => {
    const { deps, win } = makeDeps();
    const service = createScreenshotService(deps);
    const result = await service.captureForWindow(win);
    expect(deps.screen.getDisplayMatching).toHaveBeenCalledWith(win.getBounds());
    expect(deps.desktopCapturer.getSources).toHaveBeenCalledWith({
      types: ['screen'], thumbnailSize: { width: 2880, height: 1800 }, fetchWindowIcons: false,
    });
    expect(result).toEqual({ ok: true, dataUrl: 'data:image/png;base64,AAAA', width: 2880, height: 1800 });
  });

  it('非整数 scaleFactor 1.25：缩略图尺寸取整并透传返回尺寸', async () => {
    const display = { id: 7, scaleFactor: 1.25, size: { width: 1440, height: 900 } };
    const { deps, win } = makeDeps({
      screen: { getDisplayMatching: vi.fn().mockReturnValue(display) },
      desktopCapturer: {
        getSources: vi.fn().mockResolvedValue([
          { display_id: '7', thumbnail: makeImage({ width: 1800, height: 1125 }) },
        ]),
      },
    });
    const result = await createScreenshotService(deps).captureForWindow(win);
    expect(deps.desktopCapturer.getSources).toHaveBeenCalledWith({
      types: ['screen'], thumbnailSize: { width: 1800, height: 1125 }, fetchWindowIcons: false,
    });
    expect(result).toEqual({ ok: true, dataUrl: 'data:image/png;base64,AAAA', width: 1800, height: 1125 });
  });

  it('无 display_id 匹配但只有一个源时兜底；多源无匹配返回 empty', async () => {
    const one = makeDeps({ desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '', thumbnail: makeImage({ width: 100, height: 50 }) }]) } });
    await expect(createScreenshotService(one.deps).captureForWindow(one.win)).resolves.toMatchObject({ ok: true, width: 100 });
    const multi = makeDeps({ desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '8', thumbnail: makeImage() }, { display_id: '9', thumbnail: makeImage() }]) } });
    await expect(createScreenshotService(multi.deps).captureForWindow(multi.win)).resolves.toEqual({ ok: false, code: 'empty' });
  });

  it('macOS 无屏幕录制权限直接 permission-denied 不调用 desktopCapturer；空图归 permission-denied', async () => {
    const denied = makeDeps({ platform: 'darwin', systemPreferences: { getMediaAccessStatus: vi.fn().mockReturnValue('denied') } });
    await expect(createScreenshotService(denied.deps).captureForWindow(denied.win)).resolves.toEqual({ ok: false, code: 'permission-denied' });
    expect(denied.deps.desktopCapturer.getSources).not.toHaveBeenCalled();

    const empty = makeDeps({ platform: 'darwin', desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '7', thumbnail: makeImage({ empty: true }) }]) } });
    await expect(createScreenshotService(empty.deps).captureForWindow(empty.win)).resolves.toEqual({ ok: false, code: 'permission-denied' });
  });

  it('超长 dataUrl 返回 too-large；异常归 error 不抛', async () => {
    const huge = makeDeps({ desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ display_id: '7', thumbnail: makeImage({ dataUrl: 'x'.repeat(MAX_DATA_URL_CHARS + 1) }) }]) } });
    await expect(createScreenshotService(huge.deps).captureForWindow(huge.win)).resolves.toEqual({ ok: false, code: 'too-large' });
    const err = makeDeps({ desktopCapturer: { getSources: vi.fn().mockRejectedValue(new Error('boom')) } });
    await expect(createScreenshotService(err.deps).captureForWindow(err.win)).resolves.toEqual({ ok: false, code: 'error' });
  });

  it('写剪贴板只接受合法 PNG data URL、限制长度且 nativeImage 非空', () => {
    const { deps } = makeDeps();
    const service = createScreenshotService(deps);
    expect(service.writePngToClipboard(123)).toEqual({ ok: false });
    expect(service.writePngToClipboard('data:image/jpeg;base64,AAAA')).toEqual({ ok: false });
    expect(service.writePngToClipboard('data:image/png;base64,' + 'A'.repeat(MAX_DATA_URL_CHARS))).toEqual({ ok: false });
    deps.nativeImage.createFromDataURL.mockReturnValueOnce(makeImage({ empty: true }));
    expect(service.writePngToClipboard('data:image/png;base64,AAAA')).toEqual({ ok: false });
    expect(deps.clipboard.writeImage).not.toHaveBeenCalled();
    expect(service.writePngToClipboard('data:image/png;base64,AAAA')).toEqual({ ok: true });
    expect(deps.clipboard.writeImage).toHaveBeenCalledTimes(1);
  });
});

describe('isTrustedSender', () => {
  const win = { isDestroyed: () => false, webContents: { id: 1 } };
  const event = (frame) => ({ sender: win.webContents, senderFrame: frame });
  const top = { parent: null, url: 'http://192.168.1.5:5173/student' };

  it('主窗口 + 主 frame(parent===null) + 同 origin 才通过', () => {
    expect(isTrustedSender(event(top), win, 'http://192.168.1.5:5173')).toBe(true);
  });

  it('拒绝不同 sender、空 frame、子 frame、非 http(s)、不同 origin/端口', () => {
    expect(isTrustedSender({ sender: {}, senderFrame: top }, win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event(null), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: {}, url: top.url }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: null, url: 'file:///tmp/a.html' }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: null, url: 'http://192.168.1.5:5174/' }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event({ parent: null, url: 'https://evil.example/' }), win, 'http://192.168.1.5:5173')).toBe(false);
    expect(isTrustedSender(event(top), null, 'http://192.168.1.5:5173')).toBe(false);
  });
});
