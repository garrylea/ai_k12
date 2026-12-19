import type { K12DesktopBridge } from '@/kiosk/desktopBridge';
import type { CaptureErrorCode, CaptureOutcome, CapturedScreen } from './types';

export interface ScreenCaptureEnv {
  bridge?: K12DesktopBridge;
  secureContext: boolean;
  getDisplayMedia?: (constraints?: MediaStreamConstraints) => Promise<MediaStream>;
  grabFrame: (stream: MediaStream) => Promise<CapturedScreen>;
}

async function grabScreenFrame(stream: MediaStream): Promise<CapturedScreen> {
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('no video track');
  let bitmap: ImageBitmap | null = null;
  const ImageCaptureCtor = (window as unknown as {
    ImageCapture?: new (t: MediaStreamTrack) => { grabFrame: () => Promise<ImageBitmap> };
  }).ImageCapture;
  if (ImageCaptureCtor) {
    try {
      bitmap = await new ImageCaptureCtor(track).grabFrame();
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
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('video metadata failed'));
      });
      await video.play();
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
      bitmap = await createImageBitmap(video);
    } finally {
      video.pause();
      video.srcObject = null;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close?.();
    throw new Error('no 2d context');
  }
  ctx.drawImage(bitmap, 0, 0);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close?.();
  return { dataUrl: canvas.toDataURL('image/png'), width, height };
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
        const result = await env.bridge.captureScreen();
        if (!result) return { ok: false, code: 'failed' };
        if (result.ok) {
          return { ok: true, screen: { dataUrl: result.dataUrl, width: result.width, height: result.height } };
        }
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
      const screen = await env.grabFrame(stream);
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
