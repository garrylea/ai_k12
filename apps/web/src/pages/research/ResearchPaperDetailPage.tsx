import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import {
  markdownComponents,
  markdownRehypePlugins,
  markdownRemarkPluginsWithBreaks,
  preprocessMarkdown,
} from '@/components/markdown';
import {
  deleteResearchPaperQuestion,
  getResearchPaper,
  renameResearchPaper,
  type ResearchPaperDetailResult,
  type ResearchQuestionDetail,
} from '@/services/api';
import { ConfirmDialog, Skeleton, toast } from '@/components/base';
import ResearchQuestionEditDrawer from './ResearchQuestionEditDrawer';
import ResearchQuestionReferenceDialog from './ResearchQuestionReferenceDialog';
import ResearchPaperExportDialog from './ResearchPaperExportDialog';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : '操作失败';
}

/** 与题干 / 编辑抽屉 / 学生端同一套富文本管线（Markdown + LaTeX + 原生 HTML + SVG）。 */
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

type HoverAnchor = { left: number; top: number; bottom: number };

/**
 * 悬停浮层的公共状态：120ms 延迟收起（鼠标从文字移到浮层时不闪）、
 * 表格滚动/窗口变化时立即收起（浮层会跟丢），但浮层内部滚动不算。
 */
function useHoverPreview() {
  const [anchor, setAnchor] = useState<HoverAnchor | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<number | null>(null);

  const cancelHide = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    cancelHide();
    closeTimer.current = window.setTimeout(() => {
      setAnchor(null);
      closeTimer.current = null;
    }, 120);
  }, [cancelHide]);

  useEffect(() => cancelHide, [cancelHide]);

  const openAt = useCallback((el: HTMLElement) => {
    cancelHide();
    const rect = el.getBoundingClientRect();
    setAnchor({ left: rect.left, top: rect.top, bottom: rect.bottom });
  }, [cancelHide]);

  useEffect(() => {
    if (!anchor) return;
    const hide = (event: Event) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      setAnchor(null);
    };
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [anchor]);

  return { anchor, panelRef, openAt, cancelHide, scheduleHide };
}

/** 固定定位的悬停浮层：夹在视口内，空间够就放下方，否则放上方。 */
function HoverPreviewPanel({
  anchor, panelRef, label, onMouseEnter, onMouseLeave, children,
}: {
  anchor: HoverAnchor | null;
  panelRef: React.MutableRefObject<HTMLDivElement | null>;
  label: string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  children: React.ReactNode;
}) {
  if (!anchor) return null;
  const width = Math.min(440, window.innerWidth - 24);
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
  const below = window.innerHeight - anchor.bottom - 14;
  const above = anchor.top - 14;
  const placeBelow = below >= 200 || below >= above;
  const maxHeight = Math.max(160, Math.min(window.innerHeight * 0.6, placeBelow ? below : above));
  return createPortal(
    <div
      ref={panelRef}
      role="tooltip"
      data-testid="markdown-hover-preview"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="overflow-auto rounded-xl border border-gray-200 bg-white p-3 text-xs shadow-xl"
      style={{
        position: 'fixed',
        left,
        width,
        maxHeight,
        zIndex: 60,
        ...(placeBelow
          ? { top: anchor.bottom + 6 }
          : { bottom: window.innerHeight - anchor.top + 6 }),
      }}
    >
      <div className="mb-1 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
        {label}
      </div>
      {children}
    </div>,
    document.body,
  );
}

/**
 * 表格里的答案 / 解析 / 思路单元格：内容铺满整个单元格（宽高随格子），
 * 超出可视区域时末尾补「……」；悬停用浮层展示完整富文本（表格列宽固定，全展开会把行撑得非常高）。
 */
function MarkdownPreviewCell({ text, label }: { text: string | null; label: string }) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [clipped, setClipped] = useState(false);
  const { anchor, panelRef, openAt, cancelHide, scheduleHide } = useHoverPreview();

  const measure = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    // jsdom 里两者都是 0，判定为未截断（不影响现有渲染断言）
    setClipped(el.scrollHeight > el.clientHeight + 1);
  }, []);

  useLayoutEffect(measure, [measure, text]);

  // 图片 / KaTeX 是异步撑高的，高度变化后要重新判定是否还有内容被裁掉
  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, text]);

  if (!text || !text.trim()) {
    return (
      <span className="block px-4 py-3" style={{ color: 'var(--text-tertiary)' }}>
        —
      </span>
    );
  }
  const body = text;

  const handleEnter = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!clipped) return;
    openAt(event.currentTarget);
  };

  const panel = (() => {
    if (!anchor) return null;
    return (
      <HoverPreviewPanel
        anchor={anchor}
        panelRef={panelRef}
        label={label}
        onMouseEnter={cancelHide}
        onMouseLeave={scheduleHide}
      >
        <MarkdownBody text={body} />
      </HoverPreviewPanel>
    );
  })();

  return (
    <div
      className="absolute inset-x-4 inset-y-3"
      data-testid="markdown-preview-cell"
      onMouseEnter={handleEnter}
      onMouseLeave={scheduleHide}
    >
      <div
        ref={bodyRef}
        data-testid="markdown-preview-body"
        className="h-full overflow-hidden"
        style={{ color: 'var(--text-primary)' }}
      >
        <div ref={contentRef}>
          <MarkdownBody text={body} />
        </div>
      </div>
      {clipped && (
        <span
          className="pointer-events-none absolute bottom-0 right-0 select-none pl-2"
          style={{
            color: 'var(--text-secondary)',
            background: 'linear-gradient(to right, rgba(255,255,255,0), #fff 40%)',
          }}
        >
          ……
        </span>
      )}
      {panel}
    </div>
  );
}

/**
 * 来源列：单行截断，悬停用浮层展示完整来源。
 * 原生 title 在触屏 / 部分环境不弹、延迟也高；教研反馈截断后看不出处（2026-12-10）。
 */
function SourcePreviewCell({ text }: { text: string }) {
  const { anchor, panelRef, openAt, cancelHide, scheduleHide } = useHoverPreview();

  if (!text) {
    return <span style={{ color: 'var(--text-tertiary)' }}>—</span>;
  }

  return (
    <>
      <div
        data-testid="source-preview-text"
        className="max-w-[9rem] truncate"
        onMouseEnter={(event) => {
          const el = event.currentTarget;
          // 只有真的被截断才弹，没截断时信息已完整可见
          if (el.scrollWidth > el.clientWidth) openAt(el);
        }}
        onMouseLeave={scheduleHide}
      >
        {text}
      </div>
      <HoverPreviewPanel
        anchor={anchor}
        panelRef={panelRef}
        label="来源"
        onMouseEnter={cancelHide}
        onMouseLeave={scheduleHide}
      >
        <div className="whitespace-pre-wrap break-words" style={{ color: 'var(--text-primary)' }}>
          {text}
        </div>
      </HoverPreviewPanel>
    </>
  );
}

/**
 * 教研试卷详情：按路由 id 拉题目明细，表格给出每题的编辑入口。
 * 点击「编辑」把完整 question（含五字段原值）交给抽屉；抽屉实现属 Task 10，
 * 通过 ResearchQuestionEditDrawer 的 props 契约挂载。
 */
export default function ResearchPaperDetailPage() {
  const { id } = useParams<{ id: string }>();
  const paperId = Number(id);
  const [data, setData] = useState<ResearchPaperDetailResult | null>(null);
  const [error, setError] = useState('');
  const [editingQuestion, setEditingQuestion] = useState<ResearchQuestionDetail | null>(null);
  const [creatingQuestion, setCreatingQuestion] = useState(false);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ResearchQuestionDetail | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  // 卷名可纠正（管线按文件/目录合成标题，常有错字）：内联编辑，保存后重拉详情。
  const [titleDraft, setTitleDraft] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [savingTitle, setSavingTitle] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const load = useCallback(() => {
    if (!Number.isInteger(paperId) || paperId <= 0) {
      setError('试卷编号无效');
      setData(null);
      return;
    }
    setError('');
    getResearchPaper(paperId)
      .then(setData)
      .catch((err: unknown) => {
        setData(null);
        setError(errMessage(err));
      });
  }, [paperId]);

  useEffect(() => {
    load();
  }, [load]);

  const startEditTitle = () => {
    if (!data) return;
    setTitleDraft(data.paper.title);
    setEditingTitle(true);
  };

  const saveTitle = async () => {
    if (!data || savingTitle) return;
    const next = titleDraft.trim();
    if (!next || next === data.paper.title) return;
    setSavingTitle(true);
    try {
      await renameResearchPaper(data.paper.id, next);
      setEditingTitle(false);
      toast('success', '试卷名称已更新');
      load();
    } catch (err) {
      toast('error', errMessage(err));
    } finally {
      setSavingTitle(false);
    }
  };

  const nextQuestionNo = Math.max(0, ...(data?.questions ?? []).map((q) => q.questionNo)) + 1;

  /** 新增 / 引用两个入口：顶栏与列表右下角各一处（题多时不用滚回顶部）。 */
  const renderEntryButtons = (where: 'top' | 'bottom') => {
    const suffix = where === 'top' ? '' : '-bottom';
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid={`paper-add-question${suffix}`}
          aria-label="新增题目"
          title="新增题目"
          onClick={() => setCreatingQuestion(true)}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--brand-500)] text-white hover:opacity-90"
        >
          新增
        </button>
        <button
          type="button"
          data-testid={`paper-reference-questions${suffix}`}
          aria-label="引用其它试卷题目"
          title="引用其它试卷题目"
          onClick={() => setReferenceOpen(true)}
          className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs hover:bg-gray-50"
          style={{ color: 'var(--text-secondary)' }}
        >
          引用
        </button>
      </div>
    );
  };

  const confirmDeleteQuestion = async () => {
    if (!deleteTarget || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    const label = `${deleteTarget.questionNo}${deleteTarget.subNo ? `(${deleteTarget.subNo})` : ''}`;
    try {
      const res = await deleteResearchPaperQuestion(paperId, deleteTarget.id);
      toast(
        'success',
        res.deletedQuestion
          ? `已删除第 ${label} 题`
          : `已从本卷移除第 ${label} 题（题目保留在题库）`,
      );
      setDeleteTarget(null);
      load();
    } catch (err) {
      toast('error', errMessage(err));
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-black tracking-tight" style={{ color: 'var(--text-primary)' }}>
          {data ? data.paper.title : '试卷题目明细'}
        </h1>
        {data && !editingTitle && (
          <button
            type="button"
            data-testid="paper-title-edit"
            onClick={startEditTitle}
            className="px-2.5 py-1 rounded-lg border border-gray-200 text-xs"
            style={{ color: 'var(--text-secondary)' }}
          >
            编辑名称
          </button>
        )}
        {data && (
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              data-testid="paper-export"
              aria-label="导出 Markdown"
              title="导出 Markdown"
              disabled={data.questions.length === 0}
              onClick={() => setExportOpen(true)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ color: 'var(--text-secondary)' }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <path d="M14 4h6v6" />
                <path d="M20 4l-9 9" />
                <path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />
              </svg>
            </button>
            {renderEntryButtons('top')}
          </div>
        )}
      </div>

      {data && editingTitle && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="试卷名称"
            value={titleDraft}
            maxLength={200}
            disabled={savingTitle}
            onChange={(e) => setTitleDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditingTitle(false);
              if (e.key === 'Enter') void saveTitle();
            }}
            className="min-w-[20rem] flex-1 px-3 py-2 rounded-lg border border-gray-200 text-sm"
            style={{ color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            disabled={savingTitle || !titleDraft.trim() || titleDraft.trim() === data.paper.title}
            onClick={() => void saveTitle()}
            className="px-4 py-2 rounded-lg text-sm font-semibold bg-[var(--brand-500)] text-white disabled:opacity-50"
          >
            保存
          </button>
          <button
            type="button"
            disabled={savingTitle}
            onClick={() => setEditingTitle(false)}
            className="px-4 py-2 rounded-lg border border-gray-200 text-sm hover:bg-gray-50"
          >
            取消
          </button>
        </div>
      )}

      {error ? (
        <div data-testid="detail-error" className="bg-white rounded-2xl border border-dashed border-gray-200 p-10 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
          试卷详情加载失败，请稍后重试
        </div>
      ) : data === null ? (
        <div data-testid="detail-loading" className="bg-white rounded-2xl border border-gray-200 p-5 space-y-3">
          <Skeleton width={180} height={16} />
          <Skeleton width="80%" height={14} />
          <Skeleton width="60%" height={14} />
        </div>
      ) : data.questions.length === 0 ? (
        <div data-testid="detail-empty" className="bg-white rounded-2xl border border-dashed border-gray-200 p-10 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
          该试卷暂无题目
        </div>
      ) : (
        <div data-testid="detail-table" className="bg-white rounded-2xl border border-gray-200 overflow-x-auto">
          <table className="w-full min-w-[1380px] table-fixed text-sm">
            <colgroup>
              <col className="w-16" />
              {/* 题型列要放得下 geometry_synthesis 这类英文枚举（18 字符），
                  w-20 会被挤进题干列；固定列加宽后同步抬 min-w，免得题干变窄 */}
              <col className="w-44" />
              <col />
              <col className="w-[10.5rem]" />
              <col className="w-56" />
              <col className="w-48" />
              <col className="w-28" />
              <col className="w-[9.5rem]" />
            </colgroup>
            <thead className="bg-gray-50" style={{ color: 'var(--text-secondary)' }}>
              <tr>
                <th className="text-left px-4 py-3 font-medium">题号</th>
                <th className="text-left px-4 py-3 font-medium">题型</th>
                <th className="text-left px-4 py-3 font-medium">题干</th>
                <th className="text-left px-4 py-3 font-medium">答案</th>
                <th className="text-left px-4 py-3 font-medium">解析</th>
                <th className="text-left px-4 py-3 font-medium">思路</th>
                <th className="text-left px-4 py-3 font-medium">来源</th>
                <th className="text-right px-4 py-3 font-medium whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody style={{ color: 'var(--text-primary)' }}>
              {data.questions.map((q) => (
                <tr key={q.id} className="border-t border-gray-100">
                  <td className="px-4 py-3">{q.questionNo}{q.subNo ? `(${q.subNo})` : ''}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{q.type}</td>
                  <td className="px-4 py-3">
                    <MarkdownBody text={q.content} />
                  </td>
                  {/* 答案与解析/思路同口径渲染富文本；格子高度随行高，超出才裁掉并在悬停时看全文 */}
                  <td className={`relative p-0 align-top ${q.answer.trim() ? 'h-20' : ''}`}>
                    <MarkdownPreviewCell text={q.answer} label="答案" />
                  </td>
                  {/* 显示正文而不是「有/无」：教研改完解析/思路要能在列表里立刻看到变化（PRD §7.14 的明细含这两列） */}
                  <td className={`relative p-0 align-top text-xs ${q.explanation?.trim() ? 'h-28' : ''}`}>
                    <MarkdownPreviewCell text={q.explanation} label="解析" />
                  </td>
                  <td className={`relative p-0 align-top text-xs ${q.approach?.trim() ? 'h-28' : ''}`}>
                    <MarkdownPreviewCell text={q.approach} label="思路" />
                  </td>
                  <td className="px-4 py-3">
                    <SourcePreviewCell
                      text={q.source ? `${q.source}${q.sourceYear ? ` ${q.sourceYear}` : ''}` : ''}
                    />
                  </td>
                  {/* whitespace-nowrap + 最小宽度：列被挤压时按钮不再竖排折行，编辑与删除并排 */}
                  <td className="px-4 py-3 text-right whitespace-nowrap min-w-[9rem]">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        data-testid={`question-edit-${q.id}`}
                        onClick={() => setEditingQuestion(q)}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap bg-[var(--brand-500)] text-white hover:opacity-90"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        data-testid={`question-delete-${q.id}`}
                        disabled={deleting}
                        onClick={() => setDeleteTarget(q)}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50"
                      >
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div
            data-testid="detail-actions-bottom"
            className="flex justify-end border-t border-gray-100 px-4 py-3"
          >
            {renderEntryButtons('bottom')}
          </div>
        </div>
      )}

      {editingQuestion && (
        <ResearchQuestionEditDrawer
          question={editingQuestion}
          paperId={paperId}
          subjectId={data?.paper.subjectId ?? 0}
          subjectName={data?.paper.subjectName ?? ''}
          sharedWith={[...new Set(
            (data?.questions ?? [])
              .filter((x) => editingQuestion.materialUrl
                && x.materialUrl === editingQuestion.materialUrl
                && x.questionNo !== editingQuestion.questionNo)
              .map((x) => x.questionNo),
          )]}
          shared={editingQuestion.shared === true}
          materialCohortSharedIds={(data?.questions ?? [])
            .filter((x) => editingQuestion.materialUrl
              && x.materialUrl === editingQuestion.materialUrl
              && x.id !== editingQuestion.id
              && x.shared === true)
            .map((x) => x.id)}
          onQuestionForked={(newId) => {
            setEditingQuestion((prev) => (prev ? { ...prev, id: newId, shared: false } : prev));
            load();
          }}
          onStale={() => {
            setEditingQuestion(null);
            load();
          }}
          onClose={() => setEditingQuestion(null)}
          onSaved={() => {
            setEditingQuestion(null);
            load();
          }}
          onMaterialSaved={(newUrl) => {
            // 材料保存成功：抽屉内即时切到新文档预览，列表数据同步重拉
            setEditingQuestion((prev) => (prev ? { ...prev, materialUrl: newUrl } : prev));
            load();
          }}
        />
      )}

      {creatingQuestion && (
        <ResearchQuestionEditDrawer
          question={null}
          createQuestionNo={nextQuestionNo}
          paperId={paperId}
          subjectId={data?.paper.subjectId ?? 0}
          subjectName={data?.paper.subjectName ?? ''}
          onClose={() => setCreatingQuestion(false)}
          onSaved={() => {
            setCreatingQuestion(false);
            load();
          }}
        />
      )}

      {referenceOpen && data && (
        <ResearchQuestionReferenceDialog
          paperId={paperId}
          subjectId={data.paper.subjectId}
          existingQuestionIds={data.questions.map((q) => q.id)}
          onClose={() => setReferenceOpen(false)}
          onAdded={() => {
            setReferenceOpen(false);
            load();
          }}
        />
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除题目："
        message={deleteTarget
          ? `确定从本卷删除第 ${deleteTarget.questionNo}${deleteTarget.subNo ? `(${deleteTarget.subNo})` : ''} 题？若该题仅属于本卷且无学生作答记录，将同时从题库删除；否则只从本卷移除。`
          : ''}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={() => void confirmDeleteQuestion()}
      />

      {exportOpen && data && (
        <ResearchPaperExportDialog
          paper={{ id: data.paper.id, title: data.paper.title }}
          questions={data.questions}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  );
}
