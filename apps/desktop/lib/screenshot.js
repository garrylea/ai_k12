'use strict';

/** PNG data URL 字符上限（base64 膨胀 4/3 → 约 48 MiB 二进制），截屏返回前与写剪贴板共用。 */
const MAX_DATA_URL_CHARS = 64 * 1024 * 1024;

/**
 * IPC 来源校验：主窗口 + 顶层主 frame（parent === null，不依赖对象引用相等）+ 生效服务器 origin。
 * @param {object} event ipcMain.handle 的 IpcMainInvokeEvent
 * @param {object|null} win 当前主窗口
 * @param {string} expectedUrlOrOrigin 生效服务器地址（WEB_URL）或其 origin
 */
function isTrustedSender(event, win, expectedUrlOrOrigin) {
  try {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    if (!event || event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame.parent !== null) return false;
    const url = new URL(frame.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.origin === new URL(expectedUrlOrOrigin).origin;
  } catch {
    return false;
  }
}

/**
 * 截图服务（依赖注入，便于单测）。不直接 require('electron')。
 */
function createScreenshotService({
  desktopCapturer,
  screen,
  clipboard,
  nativeImage,
  systemPreferences,
  log = () => {},
  platform = process.platform,
} = {}) {
  async function captureForWindow(win) {
    try {
      if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
        return { ok: false, code: 'forbidden' };
      }
      if (platform === 'darwin' && systemPreferences && typeof systemPreferences.getMediaAccessStatus === 'function') {
        const status = systemPreferences.getMediaAccessStatus('screen');
        if (status === 'denied' || status === 'restricted') return { ok: false, code: 'permission-denied' };
      }
      const display = screen.getDisplayMatching(win.getBounds());
      const scale = display.scaleFactor || 1;
      const thumbnailSize = {
        width: Math.round(display.size.width * scale),
        height: Math.round(display.size.height * scale),
      };
      const sources = await desktopCapturer.getSources({
        types: ['screen'], thumbnailSize, fetchWindowIcons: false,
      });
      const source = sources.find((s) => String(s.display_id) === String(display.id))
        || (sources.length === 1 ? sources[0] : null);
      if (!source) return { ok: false, code: 'empty' };
      const image = source.thumbnail;
      const size = image && typeof image.getSize === 'function' ? image.getSize() : { width: 0, height: 0 };
      if (!image || (typeof image.isEmpty === 'function' && image.isEmpty()) || !size.width || !size.height) {
        return { ok: false, code: platform === 'darwin' ? 'permission-denied' : 'empty' };
      }
      const dataUrl = image.toDataURL();
      if (typeof dataUrl !== 'string' || dataUrl.length > MAX_DATA_URL_CHARS) {
        return { ok: false, code: 'too-large' };
      }
      return { ok: true, dataUrl, width: size.width, height: size.height };
    } catch (err) {
      log(`[screenshot] capture-error err=${err && err.message}`);
      return { ok: false, code: 'error' };
    }
  }

  function writePngToClipboard(dataUrl) {
    try {
      if (typeof dataUrl !== 'string') return { ok: false };
      if (!dataUrl.startsWith('data:image/png;base64,')) return { ok: false };
      if (dataUrl.length > MAX_DATA_URL_CHARS) return { ok: false };
      const image = nativeImage.createFromDataURL(dataUrl);
      const size = image && typeof image.getSize === 'function' ? image.getSize() : { width: 0, height: 0 };
      if (!image || image.isEmpty() || !size.width || !size.height) return { ok: false };
      clipboard.writeImage(image);
      return { ok: true };
    } catch (err) {
      log(`[screenshot] clipboard-error err=${err && err.message}`);
      return { ok: false };
    }
  }

  return { captureForWindow, writePngToClipboard };
}

module.exports = { MAX_DATA_URL_CHARS, isTrustedSender, createScreenshotService };
