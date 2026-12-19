import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installScreenshotKeyGuard, registerScreenshotKeyHandlers, type ScreenshotKeyHandlers } from './keyGuard';

function keyEvent(init: Partial<KeyboardEventInit> & { key: string; code?: string }) {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
}

describe('keyGuard', () => {
  let removeGuard: () => void;
  let unregister: () => void;
  let handlers: ScreenshotKeyHandlers;

  beforeEach(() => {
    handlers = {
      isOpen: vi.fn(() => false),
      onStart: vi.fn(),
      onOverlayKey: vi.fn(),
      onTextCommit: vi.fn(),
      onTextCancel: vi.fn(),
      onTab: vi.fn(),
    };
    removeGuard = installScreenshotKeyGuard();
    unregister = registerScreenshotKeyHandlers(handlers);
  });

  afterEach(() => {
    unregister();
    removeGuard();
    document.body.innerHTML = '';
  });

  it('空闲态命中 Ctrl/Cmd+Shift+X：阻止默认、阻止后续监听、调用 onStart；忽略 repeat', () => {
    const latePage = vi.fn();
    window.addEventListener('keydown', latePage, true);
    const e = keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(latePage).not.toHaveBeenCalled();
    expect(handlers.onStart).toHaveBeenCalledTimes(1);

    window.dispatchEvent(keyEvent({ key: 'x', code: 'KeyX', metaKey: true, shiftKey: true, repeat: true }));
    expect(handlers.onStart).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', latePage, true);
  });

  it('热键负例：alt / 组合态 isComposing / keyCode 229 / 缺 shift / 缺 mod 均不触发', () => {
    const cases: KeyboardEvent[] = [
      keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true, altKey: true }),
      new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true, isComposing: true, bubbles: true, cancelable: true }),
      keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true }),
      keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true }),
      keyEvent({ key: 'x', code: 'KeyX', shiftKey: true }),
    ];
    Object.defineProperty(cases[2], 'keyCode', { value: 229 });
    for (const e of cases) {
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(handlers.onStart).not.toHaveBeenCalled();
  });

  it('未注册回调时热键静默忽略（不 preventDefault）', () => {
    unregister();
    const e = keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(handlers.onStart).not.toHaveBeenCalled();
  });

  it('打开期间阻断页面捕获监听与 overlay 内 DOM/React 监听，所有键交 onOverlayKey', () => {
    handlers.isOpen = () => true;
    const pageCapture = vi.fn();
    window.addEventListener('keydown', pageCapture, true);
    const button = document.createElement('button');
    const buttonListener = vi.fn();
    button.addEventListener('keydown', buttonListener);
    document.body.appendChild(button);
    const e = keyEvent({ key: 'a' });
    button.dispatchEvent(e);
    expect(pageCapture).not.toHaveBeenCalled();
    expect(buttonListener).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
    expect(handlers.onOverlayKey).toHaveBeenCalledWith(e);
    window.removeEventListener('keydown', pageCapture, true);
  });

  it('文字输入框：普通键不 preventDefault 且不调 onOverlayKey；Enter 提交、Shift+Enter 换行、组合态不提交；Esc 取消；Tab 焦点', () => {
    handlers.isOpen = () => true;
    const wrap = document.createElement('div');
    wrap.setAttribute('data-screenshot-text-input', 'true');
    const textarea = document.createElement('textarea');
    wrap.appendChild(textarea);
    document.body.appendChild(wrap);
    const textareaListener = vi.fn();
    textarea.addEventListener('keydown', textareaListener);

    const letter = keyEvent({ key: 'a' });
    textarea.dispatchEvent(letter);
    expect(letter.defaultPrevented).toBe(false);
    expect(textareaListener).not.toHaveBeenCalled();
    expect(handlers.onOverlayKey).not.toHaveBeenCalled();

    const enter = keyEvent({ key: 'Enter' });
    textarea.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(handlers.onTextCommit).toHaveBeenCalledTimes(1);

    const shiftEnter = keyEvent({ key: 'Enter', shiftKey: true });
    textarea.dispatchEvent(shiftEnter);
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(handlers.onTextCommit).toHaveBeenCalledTimes(1);

    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    textarea.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    expect(handlers.onTextCommit).toHaveBeenCalledTimes(1);

    const esc = keyEvent({ key: 'Escape' });
    textarea.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(handlers.onTextCancel).toHaveBeenCalledTimes(1);

    const tab = keyEvent({ key: 'Tab' });
    textarea.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(handlers.onTab).toHaveBeenCalledWith(1, true);

    const shiftTab = keyEvent({ key: 'Tab', shiftKey: true });
    textarea.dispatchEvent(shiftTab);
    expect(handlers.onTab).toHaveBeenLastCalledWith(-1, true);
  });

  it('文字输入框组合态下 Tab 不拦截、不提交文字也不触发焦点移动', () => {
    handlers.isOpen = () => true;
    const wrap = document.createElement('div');
    wrap.setAttribute('data-screenshot-text-input', 'true');
    const textarea = document.createElement('textarea');
    wrap.appendChild(textarea);
    document.body.appendChild(wrap);

    const tabComposing = keyEvent({ key: 'Tab' });
    Object.defineProperty(tabComposing, 'isComposing', { value: true });
    textarea.dispatchEvent(tabComposing);
    expect(tabComposing.defaultPrevented).toBe(false);
    expect(handlers.onTab).not.toHaveBeenCalled();
    expect(handlers.onTextCommit).not.toHaveBeenCalled();

    const tab229 = keyEvent({ key: 'Tab' });
    Object.defineProperty(tab229, 'keyCode', { value: 229 });
    textarea.dispatchEvent(tab229);
    expect(tab229.defaultPrevented).toBe(false);
    expect(handlers.onTab).not.toHaveBeenCalled();
    expect(handlers.onTextCommit).not.toHaveBeenCalled();
  });

  it('StrictMode 式双注册/清理幂等；Tab 非文字目标 prevented 并交 onTab', () => {
    handlers.isOpen = () => true;
    const h2 = { ...handlers, onOverlayKey: vi.fn() };
    const cleanup2 = registerScreenshotKeyHandlers(h2);
    unregister(); // 旧 cleanup 不得清掉新注册
    const div = document.createElement('div');
    document.body.appendChild(div);
    const tab = keyEvent({ key: 'Tab' });
    div.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(h2.onTab).toHaveBeenCalledWith(1, false);
    cleanup2();
  });
});
