import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { captureScreen } from './capture';
import { ScreenshotCopyError, writePngToClipboard } from './clipboard';
import { ScreenshotHost } from './ScreenshotHost';
import type { CaptureOutcome } from './types';
import type { ScreenshotKeyApi } from './ScreenshotOverlay';
import { installScreenshotKeyGuard } from './keyGuard';
import { ToastContainer } from '@/components/base/Toast';

vi.mock('./capture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./capture')>()),
  captureScreen: vi.fn(),
}));
vi.mock('./clipboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./clipboard')>()),
  writePngToClipboard: vi.fn(),
}));
vi.mock('./ScreenshotOverlay', () => ({
  ScreenshotOverlay: ({ apiRef, onComplete, onCancel }: {
    apiRef: { current: ScreenshotKeyApi | null };
    onComplete: (canvas: HTMLCanvasElement) => void;
    onCancel: () => void;
  }) => {
    const canvas = { toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })) } as unknown as HTMLCanvasElement;
    apiRef.current = {
      handleKey: (e: KeyboardEvent) => { if (e.key === 'Enter') onComplete(canvas); },
      commitText: () => {}, cancelText: () => {}, focusNext: () => {},
    };
    return <div data-testid="fake-overlay"><button onClick={onCancel}>取消</button></div>;
  },
}));

const captureMock = vi.mocked(captureScreen);
const writeMock = vi.mocked(writePngToClipboard);

function pressHotkey() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
}
function pressEnter() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

describe('ScreenshotHost', () => {
  let removeGuard: () => void;
  beforeEach(() => {
    removeGuard = installScreenshotKeyGuard();
    captureMock.mockReset();
    writeMock.mockReset();
  });
  afterEach(() => { cleanup(); removeGuard(); });

  it('热键触发取图失败 → toast 提示，不打开截图层', async () => {
    captureMock.mockResolvedValue({ ok: false, code: 'unsupported-insecure' });
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByText(/当前浏览器环境需通过 HTTPS/)).toBeTruthy());
    expect(screen.queryByTestId('fake-overlay')).toBeNull();
  });

  it('成功进入编辑；Enter 复制成功后关闭并 toast 成功', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    writeMock.mockResolvedValue(undefined);
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressEnter();
    await waitFor(() => expect(screen.queryByTestId('fake-overlay')).toBeNull());
    expect(writeMock).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('截图已复制到剪贴板')).toBeInTheDocument());
  });

  it('复制失败保留截图层并显示错误 toast', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    writeMock.mockRejectedValue(new ScreenshotCopyError('复制失败：浏览器未允许写入剪贴板'));
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressEnter();
    await waitFor(() => expect(screen.getByText('复制失败：浏览器未允许写入剪贴板')).toBeInTheDocument());
    expect(screen.getByTestId('fake-overlay')).toBeTruthy();
  });

  it('取消（cancelled）静默回到 idle、不弹 toast，可再次触发热键', async () => {
    captureMock.mockResolvedValueOnce({ ok: false, code: 'cancelled' });
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(captureMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('fake-overlay')).toBeNull();
    expect(screen.queryByText('截屏失败，请重试')).toBeNull();
    expect(screen.queryByText(/当前浏览器环境/)).toBeNull();

    captureMock.mockResolvedValueOnce({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    expect(captureMock).toHaveBeenCalledTimes(2);
  });

  it('captureScreen 意外 reject 时重置 lifecycle 并 toast 失败，之后热键可再次触发', async () => {
    captureMock.mockRejectedValueOnce(new Error('unexpected'));
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByText('截屏失败，请重试')).toBeInTheDocument());
    expect(screen.queryByTestId('fake-overlay')).toBeNull();

    captureMock.mockResolvedValueOnce({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    expect(captureMock).toHaveBeenCalledTimes(2);
  });

  it('capturing 期间重复热键被抑制（不并发取图）', async () => {
    let resolveCapture!: (value: CaptureOutcome) => void;
    captureMock.mockReturnValueOnce(new Promise<CaptureOutcome>((resolve) => { resolveCapture = resolve; }));
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(captureMock).toHaveBeenCalledTimes(1));
    pressHotkey();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(captureMock).toHaveBeenCalledTimes(1);
    resolveCapture({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
  });

  it('copying 期间热键被抑制', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    let resolveWrite!: () => void;
    writeMock.mockReturnValueOnce(new Promise<void>((resolve) => { resolveWrite = resolve; }));
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressEnter();
    await waitFor(() => expect(writeMock).toHaveBeenCalledTimes(1));
    pressHotkey();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(captureMock).toHaveBeenCalledTimes(1);
    resolveWrite();
    await waitFor(() => expect(screen.queryByTestId('fake-overlay')).toBeNull());
  });

  it('复制失败非 ScreenshotCopyError 时回退通用提示并保留截图层', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    writeMock.mockRejectedValue(new Error('unexpected clipboard failure'));
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressEnter();
    await waitFor(() => expect(screen.getByText('复制失败，请重试')).toBeInTheDocument());
    expect(screen.getByTestId('fake-overlay')).toBeTruthy();
  });

  it('重复热键在编辑态被忽略（不重复调用 captureScreen）', async () => {
    captureMock.mockResolvedValue({ ok: true, screen: { dataUrl: 'data:image/png;base64,AA', width: 100, height: 50 } });
    render(<><ScreenshotHost /><ToastContainer /></>);
    pressHotkey();
    await waitFor(() => expect(screen.getByTestId('fake-overlay')).toBeTruthy());
    pressHotkey();
    expect(captureMock).toHaveBeenCalledTimes(1);
  });
});
