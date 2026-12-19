import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const mainSrc = readFileSync(path.join(DESKTOP, 'main.js'), 'utf8');
const preloadSrc = readFileSync(path.join(DESKTOP, 'preload.js'), 'utf8');
const require = createRequire(import.meta.url);
const { REQUIRED } = require('./scripts/verify-asar.js');

describe('screenshot wiring guard', () => {
  it('preload 只经 contextBridge 暴露两个截图窄接口', () => {
    expect(preloadSrc).toMatch(/captureScreen:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(\s*'screenshot:capture'\s*\)/);
    expect(preloadSrc).toMatch(/writeClipboardImage:\s*\(dataUrl\)\s*=>\s*ipcRenderer\.invoke\(\s*'screenshot:write-clipboard',\s*dataUrl\s*\)/);
    expect(preloadSrc).toMatch(/contextBridge\.exposeInMainWorld\(\s*'k12Desktop'/);
    expect(preloadSrc).not.toMatch(/require\(\s*'fs'\s*\)/);
  });

  it('main 引入服务并注册两个 IPC，每个 handler 都做 sender+origin 校验（传 WEB_URL）', () => {
    expect(mainSrc).toMatch(/require\(\s*'\.\/lib\/screenshot\.js'\s*\)/);
    expect(mainSrc).toMatch(/ipcMain\.handle\(\s*'screenshot:capture'\s*,\s*async\s*\(event\)\s*=>\s*\{[\s\S]*?isTrustedSender\(\s*event,\s*win,\s*WEB_URL\s*\)[\s\S]*?captureForWindow\(\s*win\s*\)/);
    expect(mainSrc).toMatch(/ipcMain\.handle\(\s*'screenshot:write-clipboard'\s*,\s*\(event,\s*dataUrl\)\s*=>\s*\{[\s\S]*?isTrustedSender\(\s*event,\s*win,\s*WEB_URL\s*\)[\s\S]*?writePngToClipboard\(\s*dataUrl\s*\)/);
    expect(mainSrc).toMatch(/desktopCapturer/);
    expect(mainSrc).toMatch(/clipboard/);
    expect(mainSrc).toMatch(/nativeImage/);
    expect(mainSrc).toMatch(/systemPreferences/);
  });

  it('两个 handler 拒绝不可信 sender 时用 appendKioskLog 记日志并直接返回 forbidden/false', () => {
    expect(mainSrc).toMatch(/ipcMain\.handle\(\s*'screenshot:capture'\s*,\s*async\s*\(event\)\s*=>\s*\{\s*if\s*\(!isTrustedSender\(\s*event,\s*win,\s*WEB_URL\s*\)\)\s*\{[\s\S]*?appendKioskLog\([^)]*rejected[^)]*\)[\s\S]*?return\s*\{\s*ok:\s*false,\s*code:\s*'forbidden'\s*\};/);
    expect(mainSrc).toMatch(/ipcMain\.handle\(\s*'screenshot:write-clipboard'\s*,\s*\(event,\s*dataUrl\)\s*=>\s*\{\s*if\s*\(!isTrustedSender\(\s*event,\s*win,\s*WEB_URL\s*\)\)\s*\{[\s\S]*?appendKioskLog\([^)]*rejected[^)]*\)[\s\S]*?return\s*\{\s*ok:\s*false\s*\};/);
  });

  it('出包必需清单包含 lib/screenshot.js', () => {
    expect(REQUIRED).toContain('lib/screenshot.js');
  });
});
