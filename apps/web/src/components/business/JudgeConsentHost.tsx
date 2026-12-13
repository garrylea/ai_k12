import { useEffect, useRef } from 'react';
import { Modal } from '@/components/base';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/** 云端判题一次性同意弹窗。不可关闭，必须二选一；写入失败时给出「本轮先自评」逃生口。 */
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
          使用云端大模型判题？
        </h2>
        <p className="text-sm leading-[1.7] text-[var(--text-secondary)]">
          本地判题模型未启动。使用云端大模型可以自动判断填空、简答等题目；不使用则由你在结果页对照参考答案自评。该选择只需确认一次。
        </p>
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
            自己判断
          </button>
          <button
            type="button"
            disabled={resolving}
            onClick={() => void choose('allowed')}
            className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)] disabled:opacity-50"
          >
            使用云端判题
          </button>
        </div>
      </div>
    </Modal>
  );
}
