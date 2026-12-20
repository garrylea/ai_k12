import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import { MaterialBlock } from '@/components/business/answer/MaterialBlock';
import {
  markdownComponents,
  markdownRehypePlugins,
  markdownRemarkPluginsWithBreaks,
  preprocessMarkdown,
} from '@/components/markdown';
import type { ExamQuestion } from '@/services/api';
import { formatPaperQuestionNo } from '@/utils/questionSource';
import { normalizeOptions } from './normalizeOptions';

export interface ExamQuestionPickerProps {
  questions: ExamQuestion[];
  selectedNos: ReadonlySet<number>;
  onToggle: (questionNo: number) => void;
  onSelectAll: () => void;
  onClear: () => void;
}

export interface QuestionGroup {
  questionNo: number;
  rows: ExamQuestion[];
  allUnscored: boolean;
  previewMarkdown: string;
}

export function groupExamQuestions(questions: ExamQuestion[]): QuestionGroup[] {
  const byNo = new Map<number, ExamQuestion[]>();
  for (const q of questions) {
    const list = byNo.get(q.questionNo) ?? [];
    list.push(q);
    byNo.set(q.questionNo, list);
  }
  return [...byNo.entries()]
    .sort(([a], [b]) => a - b)
    .map(([questionNo, rows]) => {
      const sorted = [...rows].sort((a, b) => (a.subNo ?? 0) - (b.subNo ?? 0) || a.questionId - b.questionId);
      return {
        questionNo,
        rows: sorted,
        allUnscored: sorted.every((q) => q.hasAnswer === false),
        previewMarkdown: sorted.map((q) => q.text).join('\n\n'),
      };
    });
}

interface MaterialEntry {
  key: string;
  url: string | null;
  text: string | null;
}

/**
 * 组内材料去重：同一材料的 url / text 只渲染一次。
 * url 文章与 `materialPosition === 'before'` 的材料放题干前，其余材料放题干后。
 */
function splitGroupMaterials(rows: ExamQuestion[]): { before: MaterialEntry[]; after: MaterialEntry[] } {
  const before: MaterialEntry[] = [];
  const after: MaterialEntry[] = [];
  const seen = new Set<string>();
  for (const q of rows) {
    const url = q.materialUrl?.trim() || null;
    if (url) {
      const key = `url:${url}`;
      if (!seen.has(key)) {
        seen.add(key);
        before.push({ key, url, text: null });
      }
    }
    const trimmedText = q.materialText?.trim() ?? '';
    const text = trimmedText ? q.materialText : null;
    if (text) {
      const key = `text:${trimmedText}`;
      if (!seen.has(key)) {
        seen.add(key);
        const entry = { key, url: null, text };
        if (q.materialPosition === 'before') before.push(entry);
        else after.push(entry);
      }
    }
  }
  return { before, after };
}

function QuestionGroupPreview({ markdown }: { markdown: string }) {
  return (
    <div
      className="md-prose max-h-[6.5rem] overflow-hidden text-left text-sm leading-6 text-[var(--learn-text-secondary)]"
      data-testid="question-preview-markdown"
    >
      <ReactMarkdown
        remarkPlugins={markdownRemarkPluginsWithBreaks}
        rehypePlugins={markdownRehypePlugins}
        components={markdownComponents}
      >
        {preprocessMarkdown(markdown)}
      </ReactMarkdown>
    </div>
  );
}

function QuestionGroupBody({ group }: { group: QuestionGroup }) {
  const { before, after } = splitGroupMaterials(group.rows);
  return (
    <div className="md-prose space-y-3 text-sm leading-[1.7] text-[var(--text-primary)]">
      {before.map((m) => (
        <MaterialBlock key={m.key} url={m.url} text={m.text} variant="result" />
      ))}
      {group.rows.map((q) => {
        const opts = normalizeOptions(q.options);
        return (
          <div key={q.questionId} className="space-y-1.5" data-testid={`question-full-${q.questionId}`}>
            <ReactMarkdown
              remarkPlugins={markdownRemarkPluginsWithBreaks}
              rehypePlugins={markdownRehypePlugins}
              components={markdownComponents}
            >
              {preprocessMarkdown(q.text)}
            </ReactMarkdown>
            {opts && (
              <ul className="space-y-1 pl-1">
                {opts.map((o) => (
                  <li key={o.label} className="flex gap-2">
                    <span className="shrink-0 font-medium">{o.label}.</span>
                    <div className="min-w-0 flex-1">
                      <ReactMarkdown
                        remarkPlugins={markdownRemarkPluginsWithBreaks}
                        rehypePlugins={markdownRehypePlugins}
                        components={markdownComponents}
                      >
                        {preprocessMarkdown(o.text)}
                      </ReactMarkdown>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      {after.map((m) => (
        <MaterialBlock key={m.key} url={m.url} text={m.text} variant="result" />
      ))}
    </div>
  );
}

interface PopoverState { questionNo: number; pinned: boolean }

export function ExamQuestionPicker({
  questions, selectedNos, onToggle, onSelectAll, onClear,
}: ExamQuestionPickerProps) {
  const groups = useMemo(() => groupExamQuestions(questions), [questions]);
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const triggerRefs = useRef(new Map<number, HTMLButtonElement>());
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<number | null>(null);
  const previewPointerType = useRef<string | null>(null);

  const clearTimer = () => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const computePos = (questionNo: number) => {
    const el = triggerRefs.current.get(questionNo);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(560, window.innerWidth - 32);
    const left = Math.min(Math.max(16, r.left), Math.max(16, window.innerWidth - width - 16));
    const spaceBelow = window.innerHeight - r.bottom;
    const flipUp = spaceBelow < 300 && r.top > 300;
    setPos(flipUp
      ? { bottom: window.innerHeight - r.top + 8, left, width }
      : { top: r.bottom + 8, left, width });
    setPopover((prev) => prev && prev.questionNo === questionNo ? prev : { questionNo, pinned: false });
  };

  const openHover = (questionNo: number) => {
    clearTimer();
    setPopover((prev) => (prev?.pinned ? prev : { questionNo, pinned: false }));
  };
  const scheduleClose = () => {
    if (popover?.pinned) return;
    clearTimer();
    closeTimer.current = window.setTimeout(() => setPopover(null), 120);
  };
  const togglePinned = (questionNo: number) => {
    clearTimer();
    setPopover((prev) => (
      prev?.questionNo === questionNo && prev.pinned
        ? null
        : { questionNo, pinned: true }
    ));
  };

  useEffect(() => {
    if (popover) computePos(popover.questionNo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popover?.questionNo]);

  useEffect(() => {
    if (!popover) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (panelRef.current && target && panelRef.current.contains(target)) return;
      if (target?.closest?.('[data-question-preview-trigger="true"]')) return;
      setPopover(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPopover(null); };
    const onResize = () => computePos(popover.questionNo);
    const onScroll = (e: Event) => {
      const target = e.target instanceof Node ? e.target : null;
      if (target && panelRef.current?.contains(target)) return;
      if (popover.pinned) computePos(popover.questionNo);
      else {
        clearTimer();
        setPopover(null);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [popover]);

  useEffect(() => () => clearTimer(), []);

  const activeGroup = popover ? groups.find((g) => g.questionNo === popover.questionNo) ?? null : null;

  return (
    <div className="space-y-3" data-testid="exam-question-picker">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-medium text-[var(--learn-text-primary)]">
          已选 {selectedNos.size} 题
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSelectAll}
            className="h-9 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] px-3 text-sm text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]"
          >
            全选
          </button>
          <button
            type="button"
            onClick={onClear}
            className="h-9 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] px-3 text-sm text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]"
          >
            清空
          </button>
        </div>
      </div>

      <ul className="space-y-2">
        {groups.map((g) => {
          const active = selectedNos.has(g.questionNo);
          const expanded = popover?.questionNo === g.questionNo;
          return (
            <li
              key={g.questionNo}
              data-testid={`question-group-${g.questionNo}`}
              className={
                'relative rounded-[var(--radius-button)] border transition-colors '
                + (active
                  ? 'border-[var(--brand-500)] bg-[var(--brand-100)]'
                  : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] hover:border-[var(--brand-500)]')
              }
            >
              <button
                type="button"
                aria-pressed={active}
                aria-label={`第${g.questionNo}题`}
                onClick={() => onToggle(g.questionNo)}
                className="absolute inset-0 z-0 cursor-pointer rounded-[var(--radius-button)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-500)]"
              />
              <div className="pointer-events-none relative z-10 flex items-start gap-2.5 px-3 py-3">
                <span
                  aria-hidden="true"
                  className={
                    'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border transition-colors '
                    + (active
                      ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                      : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)]')
                  }
                >
                  {active && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  )}
                </span>
                <span className="mt-0.5 whitespace-nowrap text-sm font-semibold text-[var(--learn-text-primary)]">
                  第 {g.questionNo} 题
                </span>
                {g.allUnscored && (
                  <span className="mt-0.5 whitespace-nowrap rounded-[var(--radius-pill)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--learn-text-tertiary)]">
                    不计分
                  </span>
                )}
                <button
                  type="button"
                  data-question-preview-trigger="true"
                  aria-expanded={expanded}
                  aria-label={`查看第${g.questionNo}题完整题干`}
                  ref={(el) => {
                    if (el) triggerRefs.current.set(g.questionNo, el);
                    else triggerRefs.current.delete(g.questionNo);
                  }}
                  onPointerDown={(e) => {
                    previewPointerType.current = e.pointerType || 'mouse';
                  }}
                  onClick={(e) => {
                    const pointerType = previewPointerType.current;
                    previewPointerType.current = null;
                    if (pointerType === 'mouse') {
                      onToggle(g.questionNo);
                      return;
                    }
                    if (pointerType && pointerType !== 'mouse') {
                      togglePinned(g.questionNo);
                      return;
                    }
                    if (e.detail === 0) {
                      togglePinned(g.questionNo);
                      return;
                    }
                    onToggle(g.questionNo);
                  }}
                  onMouseEnter={() => openHover(g.questionNo)}
                  onMouseLeave={scheduleClose}
                  className="pointer-events-auto min-h-[44px] min-w-0 flex-1 cursor-pointer rounded-[var(--radius-button)] text-left"
                >
                  <QuestionGroupPreview markdown={g.previewMarkdown} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {activeGroup && pos && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label={`第${activeGroup.questionNo}题完整题干`}
          onMouseEnter={clearTimer}
          onMouseLeave={popover?.pinned ? undefined : scheduleClose}
          className="fixed z-[80] max-h-[min(70vh,34rem)] overflow-y-auto rounded-[var(--radius-card)] border border-[var(--learn-card-border)] bg-[var(--bg-card)] p-4 shadow-[var(--shadow-elevated)]"
          style={{
            top: pos.top,
            bottom: pos.bottom,
            left: pos.left,
            width: pos.width,
          }}
          data-testid="question-full-popover"
        >
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-[var(--learn-text-primary)]">
              {formatPaperQuestionNo(activeGroup.questionNo, 0)?.replace('试卷', '') ?? `第 ${activeGroup.questionNo} 题`}
            </span>
            <button
              type="button"
              onClick={() => setPopover(null)}
              aria-label="关闭完整题干"
              className="-m-2 flex h-11 w-11 items-center justify-center rounded-full text-[var(--learn-text-secondary)] hover:bg-[var(--bg-base)]"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          <QuestionGroupBody group={activeGroup} />
        </div>,
        document.body,
      )}
    </div>
  );
}
