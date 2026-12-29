import {
  useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import {
  markdownComponents,
  markdownRehypePlugins,
  markdownRemarkPluginsWithBreaks,
  preprocessMarkdown,
} from '@/components/markdown';
import { Skeleton, toast } from '@/components/base';
import { TRAINING_SUBJECTS } from '@/subjectConfig';
import {
  getResearchPaper,
  listResearchPapers,
  referenceResearchQuestions,
  type ResearchPaperItem,
  type ResearchPaperListResult,
  type ResearchQuestionDetail,
} from '@/services/api';

const PAGE_SIZE = 10;

interface PaperFilterDraft {
  subjectId: string;
  year: string;
  keyword: string;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : '操作失败';
}

function MarkdownBody({ text }: { text: string }) {
  return (
    <div className="md-prose">
      <ReactMarkdown
        remarkPlugins={markdownRemarkPluginsWithBreaks}
        rehypePlugins={markdownRehypePlugins}
        components={markdownComponents}
      >
        {preprocessMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
}

/**
 * 列表里的题干预览：限高裁切；只有真的被裁掉时鼠标悬停才弹出完整题面浮层
 * （放在 body 的 fixed div，避免被右侧滚动容器裁切；图片/KaTeX/SVG 走同一套富文本管线）。
 */
function QuestionPreview({
  questionId,
  text,
  onClippedChange,
}: {
  questionId: number;
  text: string;
  onClippedChange: (id: number, clipped: boolean) => void;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [clipped, setClipped] = useState(false);

  const measure = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    // jsdom 里两者都是 0，判定为未截断（不影响现有渲染断言）
    setClipped(el.scrollHeight > el.clientHeight + 1);
  }, []);

  useLayoutEffect(measure, [measure, text]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, text]);

  useEffect(() => {
    onClippedChange(questionId, clipped);
  }, [questionId, clipped, onClippedChange]);

  return (
    <div
      ref={bodyRef}
      data-testid={`reference-question-body-${questionId}`}
      className="max-h-24 overflow-hidden text-xs leading-relaxed"
      style={{ color: 'var(--text-primary)' }}
    >
      <div ref={contentRef}>
        <MarkdownBody text={text} />
      </div>
    </div>
  );
}

interface HoverAnchor {
  left: number;
  top: number;
  bottom: number;
}

/** 完整题面浮层：夹在视口内，下方空间够就放下方，否则放上方；内容可滚动。 */
function QuestionHoverPanel({
  questionId,
  content,
  anchor,
  panelRef,
  onMouseEnter,
  onMouseLeave,
}: {
  questionId: number;
  content: string;
  anchor: HoverAnchor;
  panelRef: React.MutableRefObject<HTMLDivElement | null>;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const width = Math.min(560, window.innerWidth - 24);
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
  const below = window.innerHeight - anchor.bottom - 14;
  const above = anchor.top - 14;
  const placeBelow = below >= 240 || below >= above;
  const maxHeight = Math.max(180, Math.min(window.innerHeight * 0.7, placeBelow ? below : above));
  return createPortal(
    <div
      ref={panelRef}
      role="tooltip"
      data-testid="reference-question-hover-panel"
      data-question-id={questionId}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="overflow-auto rounded-xl border border-gray-200 bg-white p-3 text-xs shadow-xl"
      style={{
        position: 'fixed',
        left,
        width,
        maxHeight,
        zIndex: 70,
        ...(placeBelow
          ? { top: anchor.bottom + 6 }
          : { bottom: window.innerHeight - anchor.top + 6 }),
      }}
    >
      <div style={{ color: 'var(--text-primary)' }}>
        <MarkdownBody text={content} />
      </div>
    </div>,
    document.body,
  );
}

export interface ResearchQuestionReferenceDialogProps {
  paperId: number;
  subjectId: number;
  /** 当前卷已有题 id：候选里禁选并标「已在本卷」 */
  existingQuestionIds: number[];
  onClose: () => void;
  onAdded: () => void;
}

/**
 * 引用其它试卷题目弹窗：按学科/年份/关键词筛选试卷 → 选一套 → 勾选题目（可多选）→ 加入本卷。
 * 只建本卷关联，不复制题目；切换试卷保留已勾选集合，提交顺序 = 勾选顺序。
 */
export default function ResearchQuestionReferenceDialog({
  paperId,
  subjectId,
  existingQuestionIds,
  onClose,
  onAdded,
}: ResearchQuestionReferenceDialogProps) {
  const initialFilter: PaperFilterDraft = {
    subjectId: String(subjectId),
    year: '',
    keyword: '',
  };
  const [draft, setDraft] = useState<PaperFilterDraft>(initialFilter);
  const [applied, setApplied] = useState<PaperFilterDraft>(initialFilter);
  const [page, setPage] = useState(1);
  const [papers, setPapers] = useState<ResearchPaperListResult | null>(null);
  const [papersLoading, setPapersLoading] = useState(true);
  const [papersError, setPapersError] = useState('');
  const papersRequestRef = useRef(0);

  const [selectedPaper, setSelectedPaper] = useState<ResearchPaperItem | null>(null);
  const [candidates, setCandidates] = useState<ResearchQuestionDetail[] | null>(null);
  const [questionsLoading, setQuestionsLoading] = useState(false);
  const [questionsError, setQuestionsError] = useState('');
  const questionsRequestRef = useRef(0);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [clippedIds, setClippedIds] = useState<Set<number>>(() => new Set());
  const handleClippedChange = useCallback((id: number, clipped: boolean) => {
    setClippedIds((prev) => {
      if (prev.has(id) === clipped) return prev;
      const next = new Set(prev);
      if (clipped) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // 完整题面悬停浮层：120ms 延迟收起，鼠标从题干移到浮层时不闪。
  const [hoverPreview, setHoverPreview] = useState<{
    questionId: number;
    anchor: HoverAnchor;
  } | null>(null);
  const hoverPanelRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const cancelHoverHide = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);
  const scheduleHoverHide = useCallback(() => {
    cancelHoverHide();
    hoverTimerRef.current = window.setTimeout(() => {
      setHoverPreview(null);
      hoverTimerRef.current = null;
    }, 120);
  }, [cancelHoverHide]);
  const openHoverPreview = useCallback((questionId: number, el: HTMLElement) => {
    cancelHoverHide();
    const rect = el.getBoundingClientRect();
    setHoverPreview({
      questionId,
      anchor: { left: rect.left, top: rect.top, bottom: rect.bottom },
    });
  }, [cancelHoverHide]);
  useEffect(() => cancelHoverHide, [cancelHoverHide]);
  useEffect(() => {
    if (!hoverPreview) return;
    const hide = (event: Event) => {
      if (hoverPanelRef.current?.contains(event.target as Node)) return;
      setHoverPreview(null);
    };
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [hoverPreview]);

  const existingSet = new Set(existingQuestionIds);

  const loadPapers = useCallback(() => {
    const requestId = ++papersRequestRef.current;
    setPapersLoading(true);
    setPapersError('');
    const params: Parameters<typeof listResearchPapers>[0] = {
      page, pageSize: PAGE_SIZE,
    };
    if (applied.subjectId) params.subjectId = Number(applied.subjectId);
    if (applied.year) params.year = Number(applied.year);
    if (applied.keyword.trim()) params.keyword = applied.keyword.trim();
    listResearchPapers(params)
      .then((res) => {
        if (requestId === papersRequestRef.current) setPapers(res);
      })
      .catch((err: unknown) => {
        if (requestId !== papersRequestRef.current) return;
        setPapers(null);
        setPapersError(errMessage(err));
      })
      .finally(() => {
        if (requestId === papersRequestRef.current) setPapersLoading(false);
      });
  }, [page, applied]);

  useEffect(() => {
    loadPapers();
  }, [loadPapers]);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setApplied({ ...draft, keyword: draft.keyword.trim() });
  };

  const selectPaper = (paper: ResearchPaperItem) => {
    setSelectedPaper(paper);
    setHoverPreview(null);
    setClippedIds(new Set());
    setCandidates(null);
    setQuestionsError('');
    const requestId = ++questionsRequestRef.current;
    setQuestionsLoading(true);
    getResearchPaper(paper.id)
      .then((res) => {
        if (requestId === questionsRequestRef.current) setCandidates(res.questions);
      })
      .catch((err: unknown) => {
        if (requestId !== questionsRequestRef.current) return;
        setQuestionsError(errMessage(err));
      })
      .finally(() => {
        if (requestId === questionsRequestRef.current) setQuestionsLoading(false);
      });
  };

  const toggleQuestion = (id: number) => {
    setSelectedIds((prev) => (
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    ));
  };

  const submit = async () => {
    if (selectedIds.length === 0 || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await referenceResearchQuestions(paperId, { questionIds: selectedIds });
      const skippedText = res.skipped.length > 0
        ? `，跳过 ${res.skipped.length} 道已在本卷的题`
        : '';
      toast('success', `已加入 ${res.added.length} 道题${skippedText}`);
      onAdded();
    } catch (err) {
      toast('error', errMessage(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const totalPages = papers ? Math.max(1, Math.ceil(papers.total / PAGE_SIZE)) : 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="引用其它试卷题目"
      onMouseDown={(e) => {
        // 必须用 mousedown 判定：在弹窗内拖选文字、松手落在遮罩上时，
        // 浏览器把 click 派发到共同祖先（遮罩），用 onClick 会把弹窗误关。
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[86vh] w-[min(96vw,56rem)] flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <header className="flex shrink-0 items-center justify-between border-b border-gray-200 px-5 py-4">
          <h2 className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>
            引用其它试卷题目
          </h2>
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-gray-100"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          <section className="flex w-80 shrink-0 flex-col border-r border-gray-200">
            <form onSubmit={submitSearch} className="flex shrink-0 flex-col gap-2 border-b border-gray-100 p-3">
              <div className="flex gap-2">
                <select
                  data-testid="reference-subject-filter"
                  aria-label="学科"
                  value={draft.subjectId}
                  onChange={(e) => setDraft({ ...draft, subjectId: e.target.value })}
                  className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <option value="">全部学科</option>
                  {TRAINING_SUBJECTS.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <input
                  data-testid="reference-year-input"
                  aria-label="年份"
                  value={draft.year}
                  onChange={(e) => setDraft({
                    ...draft,
                    year: e.target.value.replace(/\D/g, '').slice(0, 4),
                  })}
                  placeholder="年份"
                  inputMode="numeric"
                  className="w-20 shrink-0 rounded-lg border border-gray-200 px-2 py-1.5 text-sm"
                  style={{ color: 'var(--text-primary)' }}
                />
              </div>
              <div className="flex gap-2">
                <input
                  data-testid="reference-keyword-input"
                  value={draft.keyword}
                  onChange={(e) => setDraft({ ...draft, keyword: e.target.value })}
                  placeholder="搜索试卷名称或来源"
                  maxLength={50}
                  className="min-w-0 flex-1 rounded-lg border border-gray-200 px-3 py-1.5 text-sm"
                  style={{ color: 'var(--text-primary)' }}
                />
                <button
                  type="submit"
                  data-testid="reference-search-submit"
                  className="shrink-0 rounded-lg border border-gray-200 px-3 py-1.5 text-sm hover:bg-gray-50"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  搜索
                </button>
              </div>
            </form>

            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {papersLoading ? (
                <div className="space-y-2 p-2">
                  <Skeleton width="100%" height={16} />
                  <Skeleton width="80%" height={16} />
                  <Skeleton width="90%" height={16} />
                </div>
              ) : papersError ? (
                <div className="p-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  <p>试卷加载失败：{papersError}</p>
                  <button type="button" onClick={loadPapers} className="mt-2 text-[var(--brand-500)] underline">
                    重试
                  </button>
                </div>
              ) : !papers || papers.items.length === 0 ? (
                <p className="p-3 text-xs" style={{ color: 'var(--text-tertiary)' }}>没有找到试卷</p>
              ) : (
                <div className="space-y-1">
                  {papers.items.map((p) => {
                    const active = selectedPaper?.id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        data-testid={`reference-paper-${p.id}`}
                        onClick={() => selectPaper(p)}
                        className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${
                          active
                            ? 'border-[var(--brand-500)] bg-orange-50'
                            : 'border-transparent hover:bg-gray-50'
                        }`}
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <div className="font-medium">{p.title}</div>
                        <div className="mt-0.5 text-xs" style={{ color: 'var(--text-tertiary)' }}>
                          {[p.year, p.district, p.examType].filter(Boolean).join(' · ')}
                          {` · ${p.questionCount} 题`}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {papers && papers.total > PAGE_SIZE && (
              <div className="flex shrink-0 items-center justify-between border-t border-gray-100 px-3 py-2 text-xs">
                <button
                  type="button"
                  aria-label="上一页"
                  disabled={page <= 1 || papersLoading}
                  onClick={() => setPage((p) => p - 1)}
                  className="rounded border border-gray-200 px-2 py-1 disabled:opacity-40"
                >
                  上一页
                </button>
                <span style={{ color: 'var(--text-tertiary)' }}>{`${page} / ${totalPages}`}</span>
                <button
                  type="button"
                  aria-label="下一页"
                  disabled={page >= totalPages || papersLoading}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-gray-200 px-2 py-1 disabled:opacity-40"
                >
                  下一页
                </button>
              </div>
            )}
          </section>

          <section className="min-w-0 flex-1 overflow-y-auto p-4">
            {!selectedPaper ? (
              <p className="py-10 text-center text-sm" style={{ color: 'var(--text-tertiary)' }}>
                先在左侧选择一套试卷
              </p>
            ) : questionsLoading ? (
              <div className="space-y-3">
                <Skeleton width="60%" height={16} />
                <Skeleton width="90%" height={14} />
                <Skeleton width="80%" height={14} />
              </div>
            ) : questionsError ? (
              <div className="py-6 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
                <p>题目加载失败：{questionsError}</p>
                <button
                  type="button"
                  onClick={() => selectPaper(selectedPaper)}
                  className="mt-2 text-[var(--brand-500)] underline"
                >
                  重试
                </button>
              </div>
            ) : !candidates || candidates.length === 0 ? (
              <p className="py-10 text-center text-sm" style={{ color: 'var(--text-tertiary)' }}>
                该试卷暂无题目
              </p>
            ) : (
              <div className="space-y-2">
                <div className="pb-1 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {selectedPaper.title}
                </div>
                {candidates.map((q) => {
                  const already = existingSet.has(q.id);
                  const inactive = !q.isActive;
                  const disabled = already || inactive;
                  const checked = selectedIds.includes(q.id);
                  return (
                    <label
                      key={q.id}
                      data-testid={`reference-question-${q.id}`}
                      onMouseEnter={(e) => {
                        if (clippedIds.has(q.id)) openHoverPreview(q.id, e.currentTarget);
                      }}
                      onMouseLeave={scheduleHoverHide}
                      className={`flex items-start gap-2 rounded-lg border border-gray-200 p-3 ${
                        disabled ? 'opacity-60' : 'cursor-pointer hover:bg-gray-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        aria-label={`选择第 ${q.questionNo}${q.subNo ? `(${q.subNo})` : ''} 题`}
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggleQuestion(q.id)}
                        className="mt-1"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {`${q.questionNo}${q.subNo ? `(${q.subNo})` : ''}`}
                          </span>
                          <span style={{ color: 'var(--text-tertiary)' }}>{q.type}</span>
                          {already && (
                            <span className="rounded bg-gray-100 px-1.5 py-0.5" style={{ color: 'var(--text-secondary)' }}>
                              已在本卷
                            </span>
                          )}
                          {inactive && (
                            <span className="rounded bg-gray-100 px-1.5 py-0.5" style={{ color: 'var(--text-secondary)' }}>
                              已停用
                            </span>
                          )}
                        </div>
                        <QuestionPreview
                          questionId={q.id}
                          text={q.content}
                          onClippedChange={handleClippedChange}
                        />
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-gray-200 px-5 py-3">
          <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {`已选 ${selectedIds.length} 道`}
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-gray-200 px-4 py-2 text-sm hover:bg-gray-50"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="reference-submit"
              disabled={selectedIds.length === 0 || submitting}
              onClick={() => void submit()}
              className="rounded-lg bg-[var(--brand-500)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {`加入本卷（${selectedIds.length}）`}
            </button>
          </div>
        </footer>
      </div>
      {hoverPreview && (() => {
        const hovered = candidates?.find((q) => q.id === hoverPreview.questionId);
        if (!hovered) return null;
        return (
          <QuestionHoverPanel
            questionId={hovered.id}
            content={hovered.content}
            anchor={hoverPreview.anchor}
            panelRef={hoverPanelRef}
            onMouseEnter={cancelHoverHide}
            onMouseLeave={scheduleHoverHide}
          />
        );
      })()}
    </div>
  );
}
