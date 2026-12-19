export interface ScreenshotKeyHandlers {
  /** 截图层生命周期非 idle（capturing/editing/copying）时为 true。 */
  isOpen: () => boolean;
  onStart: () => void;
  /** 非文字输入目标的键（keyGuard 已 stopImmediatePropagation + preventDefault；Tab 已单独走 onTab）。 */
  onOverlayKey: (event: KeyboardEvent) => void;
  onTextCommit: () => void;
  onTextCancel: () => void;
  onTab: (direction: 1 | -1, fromTextInput: boolean) => void;
}

let handlers: ScreenshotKeyHandlers | null = null;
let removeListener: (() => void) | null = null;

export function isScreenshotHotkey(e: KeyboardEvent): boolean {
  if (e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return false;
  return e.code === 'KeyX' || e.key.toLowerCase() === 'x';
}

function isInTextInput(target: EventTarget | null): boolean {
  return Boolean(
    target && typeof target === 'object' && 'closest' in target
      && (target as Element).closest('[data-screenshot-text-input]'),
  );
}

function handleKeydown(e: KeyboardEvent): void {
  if (!handlers) return;
  if (!handlers.isOpen()) {
    if (isScreenshotHotkey(e)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      handlers.onStart();
    }
    return;
  }
  // 打开态：先阻断同目标后续监听、document/window 冒泡、目标节点和 React root；DOM/React 层收不到本次 keydown。
  e.stopImmediatePropagation();
  if (isInTextInput(e.target)) {
    if (e.key === 'Tab') {
      e.preventDefault();
      handlers.onTab(e.shiftKey ? -1 : 1, true);
      return;
    }
    const composing = e.isComposing || e.keyCode === 229;
    if (composing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handlers.onTextCommit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      handlers.onTextCancel();
      return;
    }
    // 其余键不 preventDefault：字符输入 / Shift+Enter / 输入法 / 原生编辑键走浏览器默认动作。
    return;
  }
  e.preventDefault();
  if (e.key === 'Tab') {
    handlers.onTab(e.shiftKey ? -1 : 1, false);
    return;
  }
  handlers.onOverlayKey(e);
}

/**
 * 在 main.tsx 渲染前调用一次。幂等；应用里常驻不卸载。
 * 返回值仅供测试清理（app 代码忽略返回值）。
 */
export function installScreenshotKeyGuard(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (removeListener) return removeListener;
  const listener = (e: KeyboardEvent) => handleKeydown(e);
  window.addEventListener('keydown', listener, true);
  const remove = () => {
    window.removeEventListener('keydown', listener, true);
    if (removeListener === remove) removeListener = null;
  };
  removeListener = remove;
  return remove;
}

export function registerScreenshotKeyHandlers(next: ScreenshotKeyHandlers): () => void {
  handlers = next;
  return () => {
    if (handlers === next) handlers = null;
  };
}
