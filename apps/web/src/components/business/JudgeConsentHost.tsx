import { useEffect, useRef } from 'react';
import { Modal } from '@/components/base';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/** 云端判题同意弹窗。不可关闭，必须二选一；选择只作用于本轮会话。 */
export function JudgeConsentHost() {
  const open = useJudgeConsentStore((s) => s.open);
  const choose = useJudgeConsentStore((s) => s.choose);
  const firstButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) firstButtonRef.current?.focus();
  }, [open]);

  return (
    <Modal open={open} onClose={() => {}}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="judge-consent-title"
        className="space-y-4"
      >
        <h2 id="judge-consent-title" className="text-xl font-semibold text-[var(--text-primary)]">
          是否允许使用云端大模型？
        </h2>
        <p className="text-xs text-[var(--text-tertiary)]">开启云端大模型会产生费用</p>
        <div className="flex justify-end gap-3 pt-2">
          <button
            ref={firstButtonRef}
            type="button"
            onClick={() => choose('denied')}
            className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)]"
          >
            不允许
          </button>
          <button
            type="button"
            onClick={() => choose('allowed')}
            className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)]"
          >
            允许
          </button>
        </div>
      </div>
    </Modal>
  );
}