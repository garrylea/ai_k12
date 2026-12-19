import type { K12DesktopBridge } from '@/kiosk/desktopBridge';

export class ScreenshotCopyError extends Error {}

type ClipboardItemCtor = new (items: Record<string, Blob | Promise<Blob>>) => ClipboardItem;

export interface ClipboardEnv {
  bridge?: K12DesktopBridge;
  ClipboardItemCtor?: ClipboardItemCtor;
  write?: (items: ClipboardItem[]) => Promise<void>;
  blobToDataUrl?: (blob: Blob) => Promise<string>;
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read blob failed'));
    reader.readAsDataURL(blob);
  });
}

function defaultEnv(): ClipboardEnv {
  const bridge = typeof window !== 'undefined' ? window.k12Desktop : undefined;
  if (bridge) return { bridge, blobToDataUrl };
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  const ClipboardItemCtor = typeof ClipboardItem !== 'undefined'
    ? (ClipboardItem as unknown as ClipboardItemCtor)
    : undefined;
  const write = clipboard && typeof clipboard.write === 'function'
    ? clipboard.write.bind(clipboard) as ClipboardEnv['write']
    : undefined;
  return { ClipboardItemCtor, write };
}

export function createClipboardWriter(getEnv: () => ClipboardEnv = defaultEnv) {
  return function writePngToClipboard(blobPromise: Promise<Blob>): Promise<void> {
    const env = getEnv();
    if (env.bridge) {
      const bridge = env.bridge;
      if (typeof bridge.writeClipboardImage !== 'function') {
        return Promise.reject(new ScreenshotCopyError('复制失败，请重试'));
      }
      const toDataUrl = env.blobToDataUrl ?? blobToDataUrl;
      return (async () => {
        try {
          const blob = await blobPromise;
          const dataUrl = await toDataUrl(blob);
          const result = await bridge.writeClipboardImage!(dataUrl);
          if (!result || result.ok !== true) throw new ScreenshotCopyError('复制失败，请重试');
        } catch (err) {
          if (err instanceof ScreenshotCopyError) throw err;
          throw new ScreenshotCopyError('复制失败，请重试');
        }
      })();
    }
    // Web：必须在本函数同步调用栈内构造 ClipboardItem 并调用 write（Safari 的 transient activation 要求）。
    if (!env.write || !env.ClipboardItemCtor) {
      return Promise.reject(new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板'));
    }
    try {
      const item = new env.ClipboardItemCtor({ 'image/png': blobPromise });
      const pending = env.write([item]);
      return pending.then(undefined, () => {
        throw new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板');
      });
    } catch {
      return Promise.reject(new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板'));
    }
  };
}

export const writePngToClipboard = createClipboardWriter();
