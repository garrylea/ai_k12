import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '@/components/base/Toast';
import { captureErrorMessage, captureScreen } from './capture';
import { ScreenshotCopyError, writePngToClipboard } from './clipboard';
import { registerScreenshotKeyHandlers } from './keyGuard';
import { canvasToBlob } from './render';
import { ScreenshotOverlay, type ScreenshotKeyApi } from './ScreenshotOverlay';
import type { CapturedScreen } from './types';

type Lifecycle = 'idle' | 'capturing' | 'editing' | 'copying';

/**
 * 根级截图宿主：挂 App.tsx 根节点（与 ToastContainer 同级）。
 * keyGuard 的热键/键盘事件都通过这里注册的回调分发；截图层打开时 DOM/React 层收不到 keydown。
 */
export function ScreenshotHost() {
  const lifecycleRef = useRef<Lifecycle>('idle');
  const mountedRef = useRef(true);
  const apiRef = useRef<ScreenshotKeyApi | null>(null);
  const [screen, setScreen] = useState<CapturedScreen | null>(null);
  const [open, setOpen] = useState(false);
  const [copying, setCopying] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const start = useCallback(async () => {
    if (lifecycleRef.current !== 'idle') return;
    lifecycleRef.current = 'capturing';
    try {
      const outcome = await captureScreen();
      if (!mountedRef.current) {
        lifecycleRef.current = 'idle';
        return;
      }
      if (outcome.ok) {
        setScreen(outcome.screen);
        setCopying(false);
        setOpen(true);
        lifecycleRef.current = 'editing';
        return;
      }
      lifecycleRef.current = 'idle';
      if (outcome.code === 'cancelled') return;
      toast('error', captureErrorMessage(outcome.code));
    } catch {
      lifecycleRef.current = 'idle';
      if (mountedRef.current) toast('error', captureErrorMessage('failed'));
    }
  }, []);

  const close = useCallback(() => {
    lifecycleRef.current = 'idle';
    setOpen(false);
    setCopying(false);
    setScreen(null);
  }, []);

  const handleComplete = useCallback((canvas: HTMLCanvasElement) => {
    if (lifecycleRef.current !== 'editing') return;
    lifecycleRef.current = 'copying';
    setCopying(true);
    // 必须在当前手势/按键调用栈里同步启动 toBlob 与 writePngToClipboard（Safari 要求）。
    const blobPromise = canvasToBlob(canvas);
    const writePromise = writePngToClipboard(blobPromise);
    void writePromise.then(() => {
      if (!mountedRef.current) return;
      lifecycleRef.current = 'idle';
      setOpen(false);
      setCopying(false);
      setScreen(null);
      toast('success', '截图已复制到剪贴板');
    }, (err: unknown) => {
      if (!mountedRef.current) return;
      lifecycleRef.current = 'editing';
      setCopying(false);
      toast('error', err instanceof ScreenshotCopyError ? err.message : '复制失败，请重试');
    });
  }, []);

  useEffect(() => registerScreenshotKeyHandlers({
    isOpen: () => lifecycleRef.current !== 'idle',
    onStart: () => { void start(); },
    onOverlayKey: (e) => apiRef.current?.handleKey(e),
    onTextCommit: () => apiRef.current?.commitText(),
    onTextCancel: () => apiRef.current?.cancelText(),
    onTab: (direction, fromTextInput) => apiRef.current?.focusNext(direction, fromTextInput),
  }), [start]);

  if (!open || !screen) return null;
  return (
    <ScreenshotOverlay
      screen={screen}
      copying={copying}
      apiRef={apiRef}
      onComplete={handleComplete}
      onCancel={close}
    />
  );
}
