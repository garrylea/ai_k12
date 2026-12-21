import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import {
  markdownRemarkPlugins,
  markdownRehypePlugins,
  markdownComponents,
  MarkdownImg,
  preprocessMarkdown,
} from '@/components/markdown';
import { Button, Card, PageHeader, Skeleton, Tag } from '@/components/base';
import { StudentAccountActions } from '@/components/business';
import RecommendFeaturedSetButton from '@/components/business/RecommendFeaturedSetButton';
import { getTrainingSubject, parseSubjectId, subjectHomePath, SUBJECT_MATH } from '@/constants';
import {
  getKnowledgePoints,
  getTrainingErrorBook,
  getTrainingVariations,
  type TrainingErrorBookEntry,
} from '@/services/api';
import { saveRedoQueue, type FreeformRedoItem } from './freeformRedoQueue';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/** 题型枚举与后端 questions.type 一致（见 ai-core/types.ts QuestionType）。 */
const TYPE_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'choice', label: '选择' },
  { value: 'fill_blank', label: '填空' },
  { value: 'true_false', label: '判断' },
  { value: 'short_answer', label: '解答' },
  { value: 'proof', label: '证明' },
  { value: 'calculation', label: '计算' },
  { value: 'geometry_synthesis', label: '几综' },
  { value: 'algebra_synthesis', label: '代综' },
  { value: 'new_definition', label: '新定义' },
  { value: 'circle_synthesis', label: '圆综' },
] as const;

const typeLabelMap: Record<string, string> = {
  choice: '选择',
  fill_blank: '填空',
  true_false: '判断',
  short_answer: '解答',
  proof: '证明',
  calculation: '计算',
  geometry_synthesis: '几综',
  algebra_synthesis: '代综',
  new_definition: '新定义',
  circle_synthesis: '圆综',
};

/** level 圆点配色：L1–L5 绿 → 深红。 */
const levelColor = ['#4A9B6E', '#D89844', '#C44A3F', '#A03020', '#7B1F1F'];

const EmptyStateIcon = () => (
  <svg
    className="w-14 h-14 text-[var(--learn-text-tertiary)]"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="3" width="16" height="18" rx="2.5" />
    <path d="M8.5 3v3.5a1.5 1.5 0 0 0 1.5 1.5h4a1.5 1.5 0 0 0 1.5-1.5V3" />
    <path d="M9 12.5l2 2 4-4.5" />
  </svg>
);

const selectClassName =
  'h-10 px-3 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] ' +
  'bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)] text-sm ' +
  'focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]';

const dateInputClassName =
  'h-10 px-3 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] ' +
  'bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)] text-sm ' +
  'focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]';

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 有标准答案才能进错题练习（2026-11-14：freeform 解禁，改按答案可用性判断）。 */
function isSelectable(entry: TrainingErrorBookEntry): boolean {
  return entry.answerable;
}

/** 做题错题走「重练」通道：写题单队列 → 做题页 ?redo=1（2026-11-10）。 */
function toRedoItems(entries: TrainingErrorBookEntry[]): FreeformRedoItem[] {
  return entries
    .filter((e) => e.questionId != null)
    .map((e) => ({
      errorBookId: e.errorBookId,
      questionId: e.questionId as number,
      questionText: e.questionText,
      type: e.type,
      fullScore: e.fullScore ?? null,
    }));
}

export default function ErrorPracticePage() {
  const navigate = useNavigate();

  // 筛选条件。kpId 支持从 URL 预填（薄弱点图谱「看这个知识点的错题」跳进来时带 ?kpId=）——
  // 用 useState 惰性初始化，mount 时的 load() 就会带上它，不需要额外的同步 effect。
  const [searchParams] = useSearchParams();
  const subjectId = parseSubjectId(searchParams.get('subjectId'));
  const subjectQuery = `?subjectId=${subjectId}`;
  // 云端判题首次开练前需要学生同意：弹窗由全局 <JudgeConsentHost /> 渲染
  const ensureJudgeConsent = useJudgeConsentStore((s) => s.ensure);
  const resetJudgeConsent = useJudgeConsentStore((s) => s.reset);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [type, setType] = useState('');
  const [kpId, setKpId] = useState(() => searchParams.get('kpId') ?? '');
  // 专项下拉：二级 KP 平铺（label 为「一级名 / 二级名」）
  const [kpOptions, setKpOptions] = useState<Array<{ value: string; label: string }>>([]);

  const [entries, setEntries] = useState<TrainingErrorBookEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 已勾选的 errorBookId 集合
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // 每条错题条目的 pending 变式数（2026-10-11 变式入口）：key = errorBookId
  const [pendingVarCount, setPendingVarCount] = useState<Map<number, number>>(new Map());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getTrainingErrorBook({
        subjectId,
        from: from || undefined,
        to: to || undefined,
        type: type || undefined,
        kpId: kpId ? Number(kpId) : undefined,
      });
      setEntries(data);
      setSelected(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载错题列表失败');
      setEntries([]);
      setSelected(new Set());
    } finally {
      setLoading(false);
    }
  }, [subjectId, from, to, type, kpId]);

  // mount 时拉默认列表（全部数学错题；仅 mount 一次，筛选由「查询」按钮触发）
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // mount 时拉 KP 树填专项下拉：只列二级 KP（parentKpId 非空），
  // label 为「一级名 / 二级名」（一级自身是分组概念，不做筛选项）；失败静默（下拉退化为「全部」）。
  useEffect(() => {
    let cancelled = false;
    getKnowledgePoints(subjectId)
      .then((kps) => {
        if (cancelled) return;
        const nameById = new Map(kps.map((k) => [k.id, k.name]));
        const secondLevel = kps
          .filter((k) => k.parentKpId != null)
          .map((k) => ({
            value: String(k.id),
            label: `${nameById.get(k.parentKpId!) ?? '其他'} / ${k.name}`,
          }));
        setKpOptions(secondLevel);
      })
      .catch(() => {
        // KP 拉取失败不阻断错题列表：专项下拉保持「全部」占位
      });
    return () => {
      cancelled = true;
    };
  }, [subjectId]);

  // mount 时拉 pending 变式计数（与错题列表并行）：失败静默（入口退化不显示，不阻断列表）。
  // 生成由 bump 端点后台触发，本页只读；一个数据源（GET /training/variations/me）两处消费
  //（此处 + 重做结果页提示卡），不在 error-book 端点上扩展。
  useEffect(() => {
    let cancelled = false;
    getTrainingVariations()
      .then((res) => {
        if (cancelled) return;
        const counts = new Map<number, number>();
        for (const v of res.variations) {
          counts.set(v.errorBookId, (counts.get(v.errorBookId) ?? 0) + 1);
        }
        setPendingVarCount(counts);
      })
      .catch(() => {
        // 失败保持空 Map：条目不显示变式入口
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = (entry: TrainingErrorBookEntry) => {
    if (entry.questionId == null) return; // 孤儿题禁选
    if (!isSelectable(entry)) return; // 做题记录禁选
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(entry.errorBookId)) next.delete(entry.errorBookId);
      else next.add(entry.errorBookId);
      return next;
    });
  };

  // 可选条目数（freeform 不进分母）：底部「已选 0 / N」的 N
  const selectableCount = useMemo(
    () => entries.filter(isSelectable).length,
    [entries],
  );

  // 「一条 freeform 都没有」与「一条可选都没有」是两回事：全孤儿题也有 selectableCount === 0，
  // 但那时不该显示「做题记录」的提示（2026-11-08 评审）。
  const freeformCount = useMemo(
    () => entries.filter((e) => e.source === 'freeform').length,
    [entries],
  );
  // 全部是做题错题、且一条都不能练：底部替换成说明句（孤儿题维持原计数句）
  const allFreeformNotSelectable =
    entries.length > 0 && freeformCount === entries.length && selectableCount === 0;

  const selectedCount = useMemo(
    () => entries.filter((e) => isSelectable(e) && selected.has(e.errorBookId)).length,
    [entries, selected],
  );

  const freeformEntries = useMemo(
    () => entries.filter((e) => e.source === 'freeform' && e.questionId != null),
    [entries],
  );

  const startRedo = (list: TrainingErrorBookEntry[]) => {
    const items = toRedoItems(list);
    if (items.length === 0) return;
    saveRedoQueue({ subjectId, items, index: 0 });
    navigate('/student/solve?redo=1');
  };

  const startPractice = async () => {
    if (selectedCount === 0) return;
    resetJudgeConsent();
    await ensureJudgeConsent(subjectId);
    const chosen = entries.filter((e) => isSelectable(e) && selected.has(e.errorBookId));
    // 题单交给 run 页（读后即删），避免 URL 超长
    sessionStorage.setItem('training:errors', JSON.stringify(chosen));
    navigate(`/student/training/errors/run${subjectQuery}`);
  };

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
        <div className="mx-auto w-full max-w-[64rem] px-4 sm:px-8 pt-6 sm:pt-8 pb-32">
          {/* 顶栏 */}
          <PageHeader
            to={subjectHomePath(subjectId)}
            caption="返回训练"
            title={getTrainingSubject(subjectId)?.errorPracticeTitle ?? '错题练习'}
            actions={<StudentAccountActions />}
          />

          {/* 筛选区 */}
          <Card className="mt-6 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
            <div className="flex flex-wrap items-end gap-4">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[var(--learn-text-secondary)]">错题时间从</span>
                <input
                  type="date"
                  value={from}
                  max={to || undefined}
                  onChange={(e) => setFrom(e.target.value)}
                  className={dateInputClassName}
                  aria-label="错题时间从"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[var(--learn-text-secondary)]">到</span>
                <input
                  type="date"
                  value={to}
                  min={from || undefined}
                  onChange={(e) => setTo(e.target.value)}
                  className={dateInputClassName}
                  aria-label="错题时间到"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[var(--learn-text-secondary)]">题型</span>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className={selectClassName}
                  aria-label="题型筛选"
                >
                  {TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[var(--learn-text-secondary)]">专项</span>
                <select
                  value={kpId}
                  onChange={(e) => setKpId(e.target.value)}
                  className={selectClassName}
                  aria-label="专项筛选"
                >
                  <option value="">全部</option>
                  {kpOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>
              <Button variant="primary" size="md" loading={loading} onClick={() => void load()}>
                查询
              </Button>
              {freeformEntries.length > 0 && (
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => startRedo(freeformEntries)}
                  data-testid="redo-all-freeform"
                >
                  重练做题错题（{freeformEntries.length}）
                </Button>
              )}
            </div>
          </Card>

          {/* 列表 */}
          <div className="mt-6 space-y-3">
            {loading ? (
              // 加载骨架
              Array.from({ length: 4 }).map((_, i) => (
                <Card key={i} className="space-y-3 py-5 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
                  <Skeleton width="30%" height={14} />
                  <Skeleton height={40} />
                  <Skeleton width="20%" height={12} />
                </Card>
              ))
            ) : error ? (
              <div className="flex flex-col items-center gap-4 py-16">
                <p className="text-[var(--learn-text-secondary)]">{error}</p>
                <Button variant="secondary" size="md" onClick={() => void load()}>重试</Button>
              </div>
            ) : entries.length === 0 ? (
              // 空态
              <div className="flex flex-col items-center gap-4 py-16">
                <EmptyStateIcon />
                <p className="text-[var(--learn-text-secondary)]">当前筛选下没有待练错题</p>
              </div>
            ) : (
              entries.map((entry) => {
                const isSelected = selected.has(entry.errorBookId);
                const isOrphan = entry.questionId == null;
                const isFreeform = entry.source === 'freeform';
                const notSelectable = !isSelectable(entry);
                const varCount = pendingVarCount.get(entry.errorBookId) ?? 0;
                return (
                  <Card
                    key={entry.errorBookId}
                    className={
                      isOrphan
                        ? 'bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)] opacity-70'
                        : notSelectable
                          // 不可选行不降透明度：要能正常读题，靠禁用复选框 + 提示表达原因
                          ? 'bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]'
                          : 'cursor-pointer hover:shadow-[var(--shadow-elevated)] bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]'
                    }
                    onClick={isOrphan || notSelectable ? undefined : () => toggle(entry)}
                  >
                    <div className="flex items-start gap-4">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={isOrphan || notSelectable}
                        onChange={() => toggle(entry)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={
                          isOrphan
                            ? '该题未入库，不可选择'
                            : notSelectable
                              ? '该题暂无标准答案，暂不支持练习'
                              : `选择错题 ${entry.errorBookId}`
                        }
                        className="mt-1 w-5 h-5 shrink-0 accent-[var(--brand-500)] cursor-pointer disabled:cursor-not-allowed"
                      />
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Tag variant="knowledge" className="!bg-[var(--learn-btn-primary)] !text-white">{entry.type ? (typeLabelMap[entry.type] ?? entry.type) : '未分类'}</Tag>
                          {entry.source === 'freeform' && <Tag variant="neutral">做题</Tag>}
                          {entry.level >= 1 && entry.level <= 5 && (
                            <span
                              className="inline-flex items-center justify-center w-6 h-6 rounded-full text-white text-[10px] font-bold"
                              style={{ backgroundColor: levelColor[entry.level - 1] }}
                              title={`错题级别 L${entry.level}`}
                            >
                              L{entry.level}
                            </span>
                          )}
                          <div className="ml-auto flex shrink-0 items-center gap-1">
                            <span className="text-xs text-[var(--learn-text-tertiary)]">
                              {formatDate(entry.createdAt)}
                            </span>
                            {/* 推荐为精选题单：行内只留共享图标，具体结果由 toast 反馈 */}
                            <RecommendFeaturedSetButton
                              questionIds={entry.questionId == null ? [] : [entry.questionId]}
                              disabledReason={
                                entry.questionId == null
                                  ? '该题暂不支持推荐'
                                  : entry.source === 'freeform'
                                    ? '做题题暂不支持推荐'
                                    : !entry.answerable
                                      ? '暂无标准答案'
                                      : undefined
                              }
                              iconOnly
                            />
                          </div>
                        </div>
                        {/* 题面 Markdown + LaTeX 渲染：line-clamp 截两行，<p> 内联化以兼容 -webkit-line-clamp */}
                        <div className="text-sm text-[var(--learn-text-primary)] line-clamp-2 [&_p]:inline [&_p]:m-0 [&_img]:inline-block [&_img]:h-[24px] [&_img]:align-middle">
                          <ReactMarkdown
                            remarkPlugins={markdownRemarkPlugins}
                            rehypePlugins={markdownRehypePlugins}
                            components={{
                              // 继承 markdownComponents 的 table/th/td 边框样式（题干 HTML 表格画表格线），
                              // 仅 override img：列表题面小图 inline 尺寸（配合 line-clamp）。
                              ...markdownComponents,
                              img: (props: { src?: string; alt?: string }) => (
                                <MarkdownImg {...props} className="inline-block my-1 max-w-full h-[24px] object-contain rounded align-middle" />
                              ),
                            }}
                          >
                            {preprocessMarkdown(entry.questionText)}
                          </ReactMarkdown>
                        </div>
                        {isOrphan && (
                          <p className="text-xs text-[var(--learn-text-tertiary)]">
                            该题未入库，暂不支持线上重做
                          </p>
                        )}
                        {((notSelectable && !isOrphan) || isFreeform) && (
                          <div className="flex items-center gap-3">
                            {notSelectable && !isOrphan && (
                              <p className="text-xs text-[var(--learn-text-tertiary)]">
                                该题暂无标准答案，暂不支持练习
                              </p>
                            )}
                            {isFreeform && entry.questionId != null && (
                              <button
                                type="button"
                                data-testid={`redo-freeform-${entry.errorBookId}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startRedo([entry]);
                                }}
                                className="ml-auto shrink-0 inline-flex items-center rounded-lg border border-[var(--learn-card-border)] px-3 py-1.5 text-xs font-medium text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)] hover:text-[var(--brand-500)] transition-colors"
                              >
                                重练
                              </button>
                            )}
                          </div>
                        )}
                        {/* 错题升级变式入口（2026-10-11）：整块是按钮，stopPropagation 防触发条目勾选 */}
                        {varCount > 0 && subjectId === SUBJECT_MATH && (
                          <button
                            type="button"
                            data-testid={`variation-entry-${entry.errorBookId}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/student/training/variations/run?errorBookId=${entry.errorBookId}`);
                            }}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--learn-text-secondary)] hover:text-[var(--brand-600)] transition-colors cursor-pointer"
                          >
                            <svg
                              className="w-3.5 h-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
                            </svg>
                            {varCount} 道变式待练
                          </button>
                        )}
                      </div>
                    </div>
                  </Card>
                );
              })
            )}
          </div>
        </div>

        {/* 底部操作栏（固定） */}
        {entries.length > 0 && (
          <div className="fixed bottom-0 left-0 right-0 border-t border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] shadow-[var(--shadow-card)]">
            <div className="mx-auto w-full max-w-[64rem] px-4 sm:px-8 py-4 flex items-center justify-between">
              <span className="text-sm text-[var(--learn-text-secondary)]">
                {allFreeformNotSelectable
                  ? '当前筛选下没有可练习的错题'
                  : `已选 ${selectedCount} / ${selectableCount} 题`}
              </span>
              <Button
                variant="primary"
                size="lg"
                disabled={selectedCount === 0}
                onClick={() => void startPractice()}
              >
                开始练习（{selectedCount} 题）
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
