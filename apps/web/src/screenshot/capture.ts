import type { K12DesktopBridge } from '@/kiosk/desktopBridge';
import type { CaptureErrorCode, CaptureOutcome, CapturedScreen } from './types';

export interface ScreenCaptureEnv {
  bridge?: K12DesktopBridge;
  secureContext: boolean;
  getDisplayMedia?: (constraints?: MediaStreamConstraints) => Promise<MediaStream>;
  grabFrame: (stream: MediaStream) => Promise<CapturedScreen>;
}

export const CAPTURE_TIMEOUTS = {
  metadata: 5_000,
  play: 5_000,
  frameGrab: 5_000,
  overall: 15_000,
} as const;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

export async function grabScreenFrame(stream: MediaStream): Promise<CapturedScreen> {
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('no video track');
  let bitmap: ImageBitmap | null = null;
  const ImageCaptureCtor = (window as unknown as {
    ImageCapture?: new (t: MediaStreamTrack) => { grabFrame: () => Promise<ImageBitmap> };
  }).ImageCapture;
  if (ImageCaptureCtor) {
    try {
      bitmap = await withTimeout(
        new ImageCaptureCtor(track).grabFrame(),
        CAPTURE_TIMEOUTS.frameGrab,
        'ImageCapture.grabFrame timeout',
      );
    } catch {
      bitmap = null;
    }
  }
  if (!bitmap) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    try {
      await withTimeout(new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('video metadata failed'));
      }), CAPTURE_TIMEOUTS.metadata, 'video metadata timeout');
      await withTimeout(Promise.resolve(video.play()), CAPTURE_TIMEOUTS.play, 'video play timeout');
      await new Promise<void>((resolve) => {
        const rvfc = (video as unknown as { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
        if (rvfc) {
          const timer = setTimeout(resolve, 300);
          rvfc.call(video, () => { clearTimeout(timer); resolve(); });
        } else {
          setTimeout(resolve, 50);
        }
      });
      if (!video.videoWidth || !video.videoHeight) throw new Error('empty video frame');
      bitmap = await withTimeout(createImageBitmap(video), CAPTURE_TIMEOUTS.frameGrab, 'frame grab timeout');
    } finally {
      video.pause();
      video.srcObject = null;
    }
  }
  try {
    if (!bitmap || bitmap.width <= 0 || bitmap.height <= 0) throw new Error('empty bitmap');
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.drawImage(bitmap, 0, 0);
    const width = bitmap.width;
    const height = bitmap.height;
    return { dataUrl: canvas.toDataURL('image/png'), width, height };
  } finally {
    bitmap?.close?.();
  }
}

function defaultEnv(): ScreenCaptureEnv {
  const bridge = typeof window !== 'undefined' ? window.k12Desktop : undefined;
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  const getDisplayMedia = media && typeof media.getDisplayMedia === 'function'
    ? media.getDisplayMedia.bind(media)
    : undefined;
  return {
    bridge,
    secureContext: typeof window !== 'undefined' && window.isSecureContext === true,
    getDisplayMedia: getDisplayMedia as ScreenCaptureEnv['getDisplayMedia'],
    grabFrame: grabScreenFrame,
  };
}

export function createScreenCapture(getEnv: () => ScreenCaptureEnv = defaultEnv) {
  return async function captureScreen(): Promise<CaptureOutcome> {
    const env = getEnv();
    if (env.bridge) {
      if (typeof env.bridge.captureScreen !== 'function') return { ok: false, code: 'bridge-unavailable' };
      try {
        const result = await withTimeout(
          env.bridge.captureScreen(),
          CAPTURE_TIMEOUTS.overall,
          'desktop capture timeout',
        );
        if (!result) return { ok: false, code: 'failed' };
        if (result.ok) {
          return { ok: true, screen: { dataUrl: result.dataUrl, width: result.width, height: result.height } };
        }
        // 来源校验失败由主进程记录日志，对用户静默（不弹通用失败 toast）。
        if (result.code === 'forbidden') return { ok: false, code: 'cancelled' };
        const code: CaptureErrorCode = result.code === 'permission-denied' || result.code === 'too-large'
          ? result.code
          : 'failed';
        return { ok: false, code };
      } catch {
        return { ok: false, code: 'failed' };
      }
    }
    if (!env.secureContext || !env.getDisplayMedia) return { ok: false, code: 'unsupported-insecure' };
    let stream: MediaStream | null = null;
    try {
      // 必须同步调用 getDisplayMedia（在任何 await 之前），保留用户手势激活。
      const pending = env.getDisplayMedia({ video: { displaySurface: 'monitor' } as MediaTrackConstraints, audio: false });
      stream = await pending;
      const screen = await withTimeout(env.grabFrame(stream), CAPTURE_TIMEOUTS.overall, 'capture timeout');
      return { ok: true, screen };
    } catch (err) {
      const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
      if (name === 'NotAllowedError' || name === 'AbortError') return { ok: false, code: 'cancelled' };
      return { ok: false, code: 'failed' };
    } finally {
      if (stream) {
        try {
          stream.getTracks().forEach((track) => track.stop());
        } catch {
          /* 清理失败不影响结果 */
        }
      }
    }
  };
}

export const captureScreen = createScreenCapture();

export function captureErrorMessage(code: CaptureErrorCode): string {
  if (code === 'unsupported-insecure') return '当前浏览器环境需通过 HTTPS 或 localhost 访问才能截屏，请使用 PC App';
  if (code === 'bridge-unavailable') return '桌面端截图功能未就绪，请重启 PC App';
  if (code === 'permission-denied') return '无法截屏：请在系统设置 → 隐私与安全性 → 屏幕录制中允许本应用，然后重试';
  if (code === 'too-large') return '截屏图片过大，无法复制到剪贴板';
  return '截屏失败，请重试';
}
