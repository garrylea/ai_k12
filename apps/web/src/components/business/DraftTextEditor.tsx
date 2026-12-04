import { useEffect, useRef, useState } from 'react';

/** 原位文本输入框：Enter 确认、Shift+Enter 换行、Esc 取消；确认/取消按钮供 iPad 无键盘时使用。
 *  遮罩点击等同确认（空内容由父级按取消处理），避免点画布时误落笔。 */
export function DraftTextEditor({
  initial, x, y, width, onCommit, onCancel,
}: {
  initial: string;
  x: number;
  y: number;
  width: number;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(240, el.scrollHeight)}px`;
  }, [value]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      onCommit(value);
    }
  };

  return (
    <>
      <div
        className="absolute inset-0 z-20"
        onPointerDown={(e) => { e.preventDefault(); onCommit(value); }}
      />
      <div
        className="absolute z-30 rounded-xl border border-[var(--brand-500)] bg-[var(--learn-card-bg)] p-2 shadow-lg"
        style={{ left: x, top: y, width }}
      >
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          rows={3}
          placeholder="输入 Markdown / LaTeX / HTML / SVG"
          className="w-full resize-none rounded-lg border border-[var(--bg-subtle)] bg-[var(--bg-base)] px-2 py-1.5 text-sm leading-relaxed text-[var(--text-primary)] outline-none"
          style={{ fontFamily: 'var(--font-mono)', maxHeight: 240 }}
        />
        <div className="mt-1 flex items-center gap-2">
          <span className="flex-1 text-xs text-[var(--text-tertiary)]">Enter 确认 · Shift+Enter 换行</span>
          <button
            type="button"
            onClick={onCancel}
            title="取消文本"
            className="h-7 rounded-lg border border-[var(--bg-subtle)] px-2 text-xs text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onCommit(value)}
            title="确认文本"
            className="h-7 rounded-lg border border-[var(--brand-500)] bg-[var(--brand-100)] px-2 text-xs text-[var(--brand-500)]"
          >
            确认
          </button>
        </div>
      </div>
    </>
  );
}
