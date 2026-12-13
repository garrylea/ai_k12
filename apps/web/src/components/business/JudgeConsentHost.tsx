import { useEffect, useRef } from 'react';
import { Modal } from '@/components/base';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/** 云端判题同意弹窗。不可关闭，必须二选一；写入失败时给出「本轮先自评」逃生口。 */
export function JudgeConsentHost() {
  const open = useJudgeConsentStore((s) => s.open);
  const resolving = useJudgeConsentStore((s) => s.resolving);
  const error = useJudgeConsentStore((s) => s.error);
  const choose = useJudgeConsentStore((s) => s.choose);
  const skip = useJudgeConsentStore((s) => s.skip);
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
        {error && <p className="text-sm text-[var(--error)]">{error}</p>}
        <div className="flex justify-end gap-3 pt-2">
          {error && (
            <button
              ref={firstButtonRef}
              type="button"
              onClick={skip}
              className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)]"
            >
              本轮先自评
            </button>
          )}
          <button
            ref={error ? undefined : firstButtonRef}
            type="button"
            disabled={resolving}
            onClick={() => void choose('denied')}
            className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)] disabled:opacity-50"
          >
            不允许
          </button>
          <button
            type="button"
            disabled={resolving}
            onClick={() => void choose('allowed')}
            className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)] disabled:opacity-50"
          >
            允许
          </button>
        </div>
      </div>
    </Modal>
  );
}
