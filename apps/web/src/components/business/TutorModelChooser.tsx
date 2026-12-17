import { Modal } from '@/components/base';
import type { TutorModelMode } from '@/services/api';

/**
 * AI 讲一讲 / 辅线答疑 / 做题答疑共享的模型选择 UI：
 * - 本地模型可用才显示「本地模型」按钮（availability 由 useTutorModelAvailability 提供）；
 * - 云端模型始终可选；
 * - 本地模型中途失败且尚未输出时，弹窗确认是否切云端。
 */

const CHOICE_BTN =
  'px-4 py-2 rounded-lg border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] font-medium hover:bg-[var(--bg-base)] transition-colors';

export function TutorModelButtons({
  localAvailable,
  onSelect,
  className,
}: {
  localAvailable: boolean;
  onSelect: (mode: TutorModelMode) => void;
  className?: string;
}) {
  return (
    <div className={`flex items-center justify-center gap-2 ${className ?? ''}`}>
      {localAvailable && (
        <button type="button" onClick={() => onSelect('local')} className={CHOICE_BTN}>
          本地模型
        </button>
      )}
      <button type="button" onClick={() => onSelect('cloud')} className={CHOICE_BTN}>
        云端模型
      </button>
    </div>
  );
}

export function CloudSwitchConfirmModal({
  open,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal open={open} onClose={onCancel}>
      <div className="space-y-4">
        <p className="text-sm text-[var(--text-primary)]">本地模型不可用，是否使用云端模型？</p>
        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)]"
          >
            使用云端模型
          </button>
        </div>
      </div>
    </Modal>
  );
}
