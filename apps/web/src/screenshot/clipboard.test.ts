import { describe, expect, it, vi } from 'vitest';
import { createClipboardWriter, ScreenshotCopyError } from './clipboard';

describe('clipboard writer', () => {
  it('Web 在构造函数返回前同步构造 ClipboardItem 并发起 write（Safari 要求）', async () => {
    let resolveBlob!: (b: Blob) => void;
    const blobPromise = new Promise<Blob>((resolve) => { resolveBlob = resolve; });
    const itemCtor = vi.fn((items: Record<string, Promise<Blob>>) => items as never);
    const write = vi.fn().mockResolvedValue(undefined);
    const writer = createClipboardWriter(() => ({ ClipboardItemCtor: itemCtor as never, write }));
    const writePromise = writer(blobPromise);
    // 此时 blobPromise 尚未 resolve，但 write 必须已被同步调用
    expect(itemCtor).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(itemCtor.mock.calls[0][0]['image/png']).toBe(blobPromise);
    resolveBlob(new Blob(['x'], { type: 'image/png' }));
    await expect(writePromise).resolves.toBeUndefined();
  });

  it('Web 缺 API 或 write reject 抛 ScreenshotCopyError', async () => {
    const noApi = createClipboardWriter(() => ({}));
    await expect(noApi(Promise.resolve(new Blob()))).rejects.toBeInstanceOf(ScreenshotCopyError);
    const fail = createClipboardWriter(() => ({
      ClipboardItemCtor: vi.fn() as never,
      write: vi.fn().mockRejectedValue(new Error('denied')),
    }));
    await expect(fail(Promise.resolve(new Blob()))).rejects.toThrow('复制失败：浏览器未允许写入剪贴板');
  });

  it('Electron 走桥：blob → dataURL → writeClipboardImage；{ok:false} 抛错', async () => {
    const bridge = { isDesktop: true as const, setStudentMode: vi.fn(), writeClipboardImage: vi.fn().mockResolvedValue({ ok: true }) };
    const blobToDataUrl = vi.fn().mockResolvedValue('data:image/png;base64,CC');
    const ok = createClipboardWriter(() => ({ bridge, blobToDataUrl }));
    await expect(ok(Promise.resolve(new Blob()))).resolves.toBeUndefined();
    expect(blobToDataUrl).toHaveBeenCalled();
    expect(bridge.writeClipboardImage).toHaveBeenCalledWith('data:image/png;base64,CC');

    bridge.writeClipboardImage.mockResolvedValue({ ok: false });
    const failed = createClipboardWriter(() => ({ bridge, blobToDataUrl }));
    await expect(failed(Promise.resolve(new Blob()))).rejects.toThrow('复制失败，请重试');
  });
});
