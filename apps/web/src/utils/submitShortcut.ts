// apps/web/src/utils/submitShortcut.ts
// 答题提交快捷键：Cmd/Ctrl + Enter。
// 输入法组字中的回车是「确认候选词」，不是提交（与 WordPromptCard 同口径）。
interface ShortcutLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
}

export function isSubmitShortcut(e: ShortcutLike): boolean {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return false;
  if (e.nativeEvent?.isComposing || e.keyCode === 229) return false;
  return true;
}
