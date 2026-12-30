import { useEffect, useRef, useState } from 'react';
import { Modal } from '@/components/base';
import type { ResearchQuestionDetail } from '@/services/api';
import { exportResearchPaperMarkdown, type ResearchExportPaper } from './researchPaperExport';

export interface ResearchPaperExportDialogProps {
  paper: ResearchExportPaper;
  questions: ResearchQuestionDetail[];
  onClose: () => void;
}

function summarizeStem(content: string, maxLength = 80): string {
  const compact = content.replace(/\s+/g, ' ').trim();
  return compact.length > maxLength ? `${compact.slice(0, maxLength)}…` : compact;
}

function questionLabel(q: Pick<ResearchQuestionDetail, 'questionNo' | 'subNo'>): string {
  return q.subNo ? `${q.questionNo}(${q.subNo})` : String(q.questionNo);
}

export default function ResearchPaperExportDialog({
  paper,
  questions,
  onClose,
}: ResearchPaperExportDialogProps) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(
    () => new Set(questions.map((q) => q.id)),
  );
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const exportingRef = useRef(false);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const allSelected = questions.length > 0 && selectedIds.size === questions.length;
  const someSelected = selectedIds.size > 0 && !allSelected;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const requestClose = () => {
    if (exportingRef.current) return;
    onClose();
  };

  const toggleAll = () => {
    if (exportingRef.current) return;
    setSelectedIds(allSelected ? new Set() : new Set(questions.map((q) => q.id)));
  };

  const toggleOne = (id: number) => {
    if (exportingRef.current) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDownload = async () => {
    if (exportingRef.current || selectedIds.size === 0) return;
    exportingRef.current = true;
    setExporting(true);
    setError('');
    const orderedIds = questions.filter((q) => selectedIds.has(q.id)).map((q) => q.id);
    let ok = false;
    try {
      await exportResearchPaperMarkdown({ paper, questions, selectedIds: orderedIds });
      ok = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败');
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
    if (ok) onClose();
  };

  return (
    <Modal open onClose={requestClose} size="lg">
      <div data-testid="export-dialog" className="space-y-4">
        <h2 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
          导出 Markdown
        </h2>
        <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-gray-200">
          <label
            className="flex items-center gap-2 border-b border-gray-200 px-3 py-2 text-sm font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            <input
              ref={selectAllRef}
              type="checkbox"
              data-testid="export-select-all"
              checked={allSelected}
              disabled={exporting}
              onChange={toggleAll}
            />
            全选
          </label>
          {questions.map((q) => (
            <label
              key={q.id}
              className="flex items-start gap-2 border-b border-gray-100 px-3 py-2 text-sm last:border-b-0"
              style={{ color: 'var(--text-primary)' }}
            >
              <input
                type="checkbox"
                data-testid={`export-question-${q.id}`}
                checked={selectedIds.has(q.id)}
                disabled={exporting}
                onChange={() => toggleOne(q.id)}
                className="mt-1"
              />
              <span className="w-14 shrink-0 font-medium" style={{ color: 'var(--text-secondary)' }}>
                {questionLabel(q)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {summarizeStem(q.content)}
              </span>
            </label>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            data-testid="export-error"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 whitespace-pre-wrap"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <span data-testid="export-selected-count" className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            已选 {selectedIds.size} / 共 {questions.length} 题
          </span>

          {error ? (
            <button
              type="button"
              data-testid="export-error-confirm"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-[var(--brand-500)] text-white hover:opacity-90"
            >
              确认
            </button>
          ) : (
            <div className="flex items-center gap-2">
              {exporting && (
                <span data-testid="export-progress" className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  导出中…
                </span>
              )}
              <button
                type="button"
                onClick={requestClose}
                disabled={exporting}
                title="取消"
                aria-label="取消"
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-gray-200 hover:bg-gray-50 disabled:opacity-40"
                style={{ color: 'var(--text-secondary)' }}
              >
                <svg
                  viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                  strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
              <button
                type="button"
                data-testid="export-download"
                title="下载"
                aria-label="下载"
                disabled={selectedIds.size === 0 || exporting}
                onClick={() => void handleDownload()}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--brand-500)] text-white hover:opacity-90 disabled:opacity-40"
              >
                {exporting ? (
                  <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="2" opacity="0.3" />
                    <path d="M12 4a8 8 0 0 1 8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true"
                  >
                    <path d="M12 3v12" />
                    <path d="M7 11l5 5 5-5" />
                    <path d="M4 20h16" />
                  </svg>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
