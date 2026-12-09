import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PrintPaper, type PrintMeta } from './PrintPaper';
import { usePdfPrint } from './usePrint';
import { preloadMaterialDoc } from '@/hooks/useMaterialDoc';
import { fetchTargetedAnswers, type TargetedAnswer } from '@/services/api';
import type { RunnerQuestion } from '@/components/business/answer/types';

interface PrintPreviewProps {
  open: boolean;
  questions: RunnerQuestion[];
  meta?: PrintMeta;
  onClose: () => void;
  /**
   * 是否提供「带答案」选项。只有 q.n === questionId 的页面能开：
   * 专项练习的 n 就是题目 id；错题页 n=errorBookId、变式页 n=variationId，开了会取错答案。
   */
  canIncludeAnswers?: boolean;
}

export function PrintPreview({
  open,
  questions,
  meta,
  onClose,
  canIncludeAnswers = false,
}: PrintPreviewProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const print = usePdfPrint();

  // 打印前预取所有文章 doc（最多等 3s）：材料区是异步取文的，不预取会在 PDF 里
  // 印出「材料加载中…」；3s 封顶保证断网/慢网也能出纸（失败的重试按钮仍可点）。
  const [docsReady, setDocsReady] = useState(false);
  useEffect(() => {
    if (!open) { setDocsReady(false); return; }
    let alive = true;
    const urls = Array.from(new Set(questions.map((q) => q.materialUrl).filter(Boolean))) as string[];
    const timeout = new Promise<void>((r) => setTimeout(r, 3000));
    Promise.race([
      Promise.all(urls.map((u) => preloadMaterialDoc(u))).then(() => undefined),
      timeout,
    ]).catch(() => undefined).finally(() => { if (alive) setDocsReady(true); });
    return () => { alive = false; };
  }, [open, questions]);

  // 带答案：勾选时才按题号拉取（作答过程中不下发答案，防从网络请求里直接看到）。
  const [includeAnswers, setIncludeAnswers] = useState(false);
  const [answers, setAnswers] = useState<TargetedAnswer[] | null>(null);
  const [answersLoading, setAnswersLoading] = useState(false);
  const [answersError, setAnswersError] = useState(false);

  useEffect(() => {
    if (!open || !canIncludeAnswers || !includeAnswers || answers !== null) return;
    const ids = Array.from(
      new Set(questions.map((q) => Number(q.n)).filter((id) => Number.isInteger(id) && id > 0)),
    );
    if (ids.length === 0) { setAnswers([]); return; }
    let alive = true;
    setAnswersLoading(true);
    setAnswersError(false);
    fetchTargetedAnswers(ids)
      .then((rows) => { if (alive) setAnswers(rows); })
      .catch(() => { if (alive) setAnswersError(true); })
      .finally(() => { if (alive) setAnswersLoading(false); });
    return () => { alive = false; };
  }, [open, canIncludeAnswers, includeAnswers, answers, questions]);

  useEffect(() => {
    if (open) return;
    // 关闭即清空，下次打开重新按勾选拉取，避免印出上一次的答案。
    setIncludeAnswers(false);
    setAnswers(null);
    setAnswersError(false);
    setAnswersLoading(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    document.body.classList.add('print-open');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.classList.remove('print-open');
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  // 勾了带答案但还没拉到（加载中/失败）时不许导出，否则答案页会被漏印。
  const answersNotReady =
    canIncludeAnswers && includeAnswers && (answers === null || answersLoading || answersError);
  const showAnswers = canIncludeAnswers && includeAnswers;

  return createPortal(
    <div className="print-portal" role="dialog" aria-modal="true" aria-label="打印预览">
      <div className="print-toolbar">
        <p className="print-toolbar-hint">
          在打印面板左侧「更多设置」里取消勾选「页眉和页脚」，再选「另存为 PDF」；否则浏览器会多印网址和日期
        </p>
        <div className="print-toolbar-actions">
          {canIncludeAnswers && (
            <label className="print-answer-toggle">
              <input
                type="checkbox"
                checked={includeAnswers}
                onChange={(e) => setIncludeAnswers(e.target.checked)}
              />
              带答案（另起一页）
            </label>
          )}
          {showAnswers && answersLoading && (
            <span className="print-toolbar-hint">答案加载中…</span>
          )}
          {showAnswers && answersError && (
            <span className="print-toolbar-hint print-answer-error">答案加载失败，取消勾选或重试</span>
          )}
          <button
            type="button"
            className="print-btn print-btn--primary"
            disabled={!docsReady || answersNotReady}
            onClick={() => void print(sheetRef.current)}
          >
            导出 PDF
          </button>
          <button type="button" className="print-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>

      <div className="print-scroll">
        {docsReady ? (
          <PrintPaper
            ref={sheetRef}
            questions={questions}
            meta={meta}
            answers={showAnswers ? answers : null}
          />
        ) : (
          <p className="print-toolbar-hint">材料加载中…</p>
        )}
      </div>
    </div>,
    document.body,
  );
}
