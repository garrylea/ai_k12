import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader, PlusMinusIcon } from '@/components/base';
import { StudentAccountActions } from '@/components/business';
import {
  fetchDictationPassages,
  fetchDictationPassageContents,
  startDictation,
  type DictationPassageContentItem,
  type DictationPassageItem,
} from '@/services/api';

/** 题量档（与数学专项一致）。 */
const COUNT_OPTIONS = [3, 5, 8, 10];

/** 范围档 = 年级 + 册次：从篇目数据里推导，只有存在内容的组合才出现。 */
type RangeOption = { key: string; label: string; grade: string | null; semester: string };

const GRADE_ABBR: Record<string, string> = { 七年级: '七', 八年级: '八', 九年级: '九' };
const SEMESTER_ABBR: Record<string, string> = { 上册: '上', 下册: '下' };
const GRADE_ORDER = ['七年级', '八年级', '九年级'];

const rangeKeyOf = (grade: string | null, semester: string) => `${grade ?? ''}|${semester}`;

/** 「九年级 + 上册」→「九上」；年级缺失时退回「上册」（不编造年级）。 */
const rangeLabelOf = (grade: string | null, semester: string) =>
  grade ? `${GRADE_ABBR[grade] ?? grade}${SEMESTER_ABBR[semester] ?? semester}` : semester;

const PILL_BASE = 'px-5 py-2.5 rounded-full text-sm font-medium transition-colors';
const CARD_BORDER = { border: '1px solid rgba(226, 232, 240, 0.8)' } as const;
const CARD_STYLE = { ...CARD_BORDER, boxShadow: 'var(--shadow-card)' } as const;

type CardKey = 'dictation' | 'origin';

/** 卡片容器：标题行可点，展开后只渲染这张卡自己的内容。 */
function ModeCard({
  title,
  subtitle,
  open,
  onToggle,
  children,
}: {
  title: string;
  subtitle: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section
      className="rounded-3xl bg-white overflow-hidden"
      style={open ? { border: '1px solid var(--brand-500)', boxShadow: 'var(--shadow-card)' } : CARD_STYLE}
    >
      <button
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-4 px-6 py-5 text-left"
      >
        <span>
          <span className="block text-xl font-black tracking-tight text-[var(--text-primary)]">
            {title}
          </span>
          <span className="mt-1 block text-xs text-[var(--text-secondary)]">{subtitle}</span>
        </span>
        <PlusMinusIcon open={open} className="shrink-0 text-[var(--brand-500)]" />
      </button>
      {open && <div className="px-6 pb-6">{children}</div>}
    </section>
  );
}

/** 选诗模块（范围 + 指定篇目）：默写卡与原文卡共用同一套组件与状态。 */
function RangeSection({
  options,
  activeKey,
  onSelect,
}: {
  options: RangeOption[];
  activeKey: string | null;
  onSelect: (key: string | null) => void;
}) {
  return (
    <section>
      <h2 className="text-lg font-bold text-[var(--text-primary)]">选择范围</h2>
      <div className="flex flex-wrap gap-3 mt-3">
        {[{ key: null as string | null, label: '全部' }, ...options].map((opt) => {
          const active = activeKey === opt.key;
          return (
            <button
              key={opt.key ?? 'all'}
              onClick={() => onSelect(opt.key)}
              className={`${PILL_BASE} ${active ? 'text-white' : 'bg-white text-[var(--text-secondary)]'}`}
              style={active ? { backgroundColor: 'var(--brand-500)' } : CARD_BORDER}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function PassageListSection({
  visible,
  picked,
  label,
  open,
  onToggle,
  onTogglePick,
}: {
  visible: DictationPassageItem[];
  picked: number[];
  label: string;
  open: boolean;
  onToggle: () => void;
  onTogglePick: (passageId: number) => void;
}) {
  return (
    <section>
      <button
        onClick={onToggle}
        className="flex items-center gap-2 text-lg font-bold text-[var(--text-primary)]"
        aria-expanded={open}
      >
        {label}
        <PlusMinusIcon open={open} className="text-[var(--brand-500)]" />
      </button>

      {open && (
        <div className="mt-3 rounded-2xl bg-white p-4" style={CARD_BORDER}>
          {visible.length === 0 ? (
            <p className="text-sm text-[var(--text-secondary)]">该范围内暂无篇目</p>
          ) : (
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {visible.map((p) => (
                <li key={p.passageId}>
                  <label className="flex items-center gap-3 px-3 py-2 rounded-xl cursor-pointer hover:bg-[var(--bg-subtle)]">
                    <input
                      type="checkbox"
                      checked={picked.includes(p.passageId)}
                      onChange={() => onTogglePick(p.passageId)}
                      className="w-4 h-4"
                    />
                    <span className="text-sm text-[var(--text-primary)]">
                      《{p.workTitle}》
                    </span>
                    <span className="ml-auto shrink-0 text-xs text-[var(--text-tertiary)]">
                      {rangeLabelOf(p.grade, p.semester)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * 古诗文默写 / 原文页：两张独立折叠卡（默认展开「默写」）。
 * 点标题只展开对应卡片自己的内容；两卡共用下方选诗模块（范围 + 指定篇目状态）。
 */
export default function DictationConfigPage() {
  const navigate = useNavigate();
  const [openCard, setOpenCard] = useState<CardKey | null>('dictation');
  const [passages, setPassages] = useState<DictationPassageItem[]>([]);
  const [rangeKey, setRangeKey] = useState<string | null>(null);
  const [count, setCount] = useState<number>(5);
  const [picked, setPicked] = useState<number[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const [originPickerOpen, setOriginPickerOpen] = useState(true);
  const [contents, setContents] = useState<DictationPassageContentItem[]>([]);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchDictationPassages()
      .then((res) => { if (!cancelled) setPassages(res.passages); })
      .catch(() => { if (!cancelled) setListError('篇目加载失败，请稍后重试'); });
    return () => { cancelled = true; };
  }, []);

  const rangeOptions = useMemo(() => {
    const map = new Map<string, RangeOption>();
    for (const p of passages) {
      const key = rangeKeyOf(p.grade, p.semester);
      if (!map.has(key)) {
        map.set(key, {
          key,
          label: rangeLabelOf(p.grade, p.semester),
          grade: p.grade,
          semester: p.semester,
        });
      }
    }
    return [...map.values()].sort((a, b) => {
      const ai = a.grade ? GRADE_ORDER.indexOf(a.grade) : -1;
      const bi = b.grade ? GRADE_ORDER.indexOf(b.grade) : -1;
      if (ai !== bi) return (ai < 0 ? GRADE_ORDER.length : ai) - (bi < 0 ? GRADE_ORDER.length : bi);
      if (a.semester !== b.semester) return a.semester === '上册' ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [passages]);

  const activeRange = useMemo(
    () => rangeOptions.find((o) => o.key === rangeKey) ?? null,
    [rangeOptions, rangeKey],
  );

  const visible = useMemo(
    () => (activeRange == null
      ? passages
      : passages.filter((p) => p.grade === activeRange.grade && p.semester === activeRange.semester)),
    [passages, activeRange],
  );

  // 原文卡要看哪些篇目：勾了指定篇目就只看勾选的，否则当前范围全部
  const sourceIds = useMemo(
    () => (picked.length > 0 ? picked : visible.map((p) => p.passageId)),
    [picked, visible],
  );

  // 展开原文卡后按需取原文（作者/朝代/正文）
  useEffect(() => {
    if (openCard !== 'origin' || sourceIds.length === 0) {
      setContents([]);
      setContentLoading(false);
      setContentError(null);
      return;
    }
    let cancelled = false;
    setContents([]);
    setContentLoading(true);
    setContentError(null);
    fetchDictationPassageContents(sourceIds)
      .then((res) => {
        if (cancelled) return;
        setContents(res.passages);
        setContentLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setContentError('原文加载失败，请稍后重试');
        setContentLoading(false);
      });
    return () => { cancelled = true; };
  }, [openCard, sourceIds]);

  const orderedContents = useMemo(() => {
    const byId = new Map(contents.map((c) => [c.passageId, c]));
    return sourceIds
      .map((id) => byId.get(id))
      .filter((c): c is DictationPassageContentItem => c != null);
  }, [contents, sourceIds]);

  const selectedSummary = useMemo(() => {
    if (picked.length === 0) return '当前范围全部篇目';
    const titleById = new Map(passages.map((p) => [p.passageId, p.workTitle]));
    return picked.map((id) => `《${titleById.get(id) ?? id}》`).join('、');
  }, [picked, passages]);

  const handleSelectRange = (key: string | null) => {
    setRangeKey(key);
    setPicked([]);
  };

  const togglePick = (passageId: number) => {
    setPicked((prev) =>
      prev.includes(passageId) ? prev.filter((x) => x !== passageId) : [...prev, passageId],
    );
  };

  const handleToggleCard = (key: CardKey) => {
    const next = openCard === key ? null : key;
    setOpenCard(next);
    setListOpen(next === 'origin');
    if (next === 'origin') setOriginPickerOpen(true);
  };

  const handleStart = async () => {
    setLoading(true);
    setStartError(null);
    try {
      const usePicked = picked.length > 0;
      const res = await startDictation({
        grade: usePicked ? null : activeRange?.grade ?? null,
        semester: usePicked ? null : activeRange?.semester ?? null,
        passageIds: usePicked ? picked : null,
        count,
      });
      if (res.questions.length === 0) {
        setStartError('这个范围内暂时没有可练的篇目');
        setLoading(false);
        return;
      }
      sessionStorage.setItem('training:dictation', JSON.stringify(res.questions));
      navigate('/student/training/chinese/dictation/run');
    } catch {
      setStartError('开练失败，请稍后重试');
      setLoading(false);
    }
  };

  const rangeProps = {
    options: rangeOptions,
    activeKey: rangeKey,
    onSelect: handleSelectRange,
  };
  const pickerProps = {
    visible,
    picked,
    open: listOpen,
    onToggle: () => setListOpen((v) => !v),
    onTogglePick: togglePick,
  };

  return (
    <div
      data-theme="student-day"
      data-school="junior"
      className="student-theme-container min-h-screen flex flex-col items-center p-4"
      style={{ backgroundColor: 'var(--bg-page)' }}
    >
      <div className="w-full max-w-3xl px-4 sm:px-8 py-10">
        <PageHeader
          to="/student/training/chinese/special"
          caption="返回"
          title="古诗文默写"
          titleClassName="text-4xl font-extrabold"
          actions={<StudentAccountActions />}
        />

        <div className="mt-8 flex flex-col gap-5">
          {/* 默写卡：只放默写自己的配置与开始按钮 */}
          <ModeCard
            title="默写"
            subtitle="整篇默写 · 自动判对错"
            open={openCard === 'dictation'}
            onToggle={() => handleToggleCard('dictation')}
          >
            <div className="flex flex-col gap-8 pt-2">
              <RangeSection {...rangeProps} />
              <PassageListSection {...pickerProps} label="指定篇目（不选则随机抽）" />

              <section>
                <h2 className="text-lg font-bold text-[var(--text-primary)]">练几篇</h2>
                <div className="flex flex-wrap gap-3 mt-3">
                  {COUNT_OPTIONS.map((n) => {
                    const active = count === n;
                    return (
                      <button
                        key={n}
                        onClick={() => setCount(n)}
                        className={`w-16 h-11 rounded-xl text-sm font-medium transition-colors ${
                          active ? 'text-white' : 'bg-white text-[var(--text-secondary)]'
                        }`}
                        style={active ? { backgroundColor: 'var(--brand-500)' } : CARD_BORDER}
                      >
                        {n} 篇
                      </button>
                    );
                  })}
                </div>
              </section>

              {(startError ?? listError) && (
                <p className="text-sm text-[var(--error)]">{startError ?? listError}</p>
              )}

              <button
                onClick={handleStart}
                disabled={loading}
                className="w-full h-14 rounded-2xl text-white text-lg font-bold transition-opacity disabled:opacity-60"
                style={{ backgroundColor: 'var(--brand-500)' }}
              >
                {loading ? '正在抽题…' : picked.length > 0 ? `开始默写（指定 ${picked.length} 篇）` : `开始默写（随机 ${count} 篇）`}
              </button>
            </div>
          </ModeCard>

          {/* 原文卡：只放选诗与全文展示，不显示题量 / 开始默写 */}
          <ModeCard
            title="原文"
            subtitle="全文 · 作者 · 朝代"
            open={openCard === 'origin'}
            onToggle={() => handleToggleCard('origin')}
          >
            <div className="flex flex-col gap-8 pt-2">
              {/* 已选篇目摘要：在选诗区之上；确认后选诗区收起、这里可点修改重新展开 */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <p className="text-sm text-[var(--text-secondary)]">
                  已选：
                  <span className="font-medium text-[var(--text-primary)]">{selectedSummary}</span>
                </p>
                {!originPickerOpen && (
                  <button
                    onClick={() => { setOriginPickerOpen(true); setListOpen(true); }}
                    className="shrink-0 text-sm font-medium text-[var(--brand-500)]"
                  >
                    修改
                  </button>
                )}
              </div>

              {originPickerOpen && (
                <div className="flex flex-col gap-8">
                  <RangeSection {...rangeProps} />
                  <PassageListSection {...pickerProps} label="指定篇目（不选则显示全部）" />
                  <button
                    onClick={() => setOriginPickerOpen(false)}
                    className="self-end px-8 h-11 rounded-xl text-white text-sm font-bold transition-opacity"
                    style={{ backgroundColor: 'var(--brand-500)' }}
                  >
                    确认
                  </button>
                </div>
              )}

              {listError && <p className="text-sm text-[var(--error)]">{listError}</p>}

              <div className="rounded-2xl p-5" style={CARD_BORDER} aria-label="原文">
                {contentLoading ? (
                  <p className="text-sm text-[var(--text-secondary)]">正在加载原文…</p>
                ) : contentError ? (
                  <p className="text-sm text-[var(--error)]">{contentError}</p>
                ) : orderedContents.length === 0 ? (
                  <p className="text-sm text-[var(--text-secondary)]">该范围内暂无篇目</p>
                ) : (
                  <div className="flex flex-col gap-6">
                    {orderedContents.map((c) => (
                      <article key={c.passageId}>
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                          <h3 className="text-base font-bold text-[var(--text-primary)]">《{c.workTitle}》</h3>
                          <span className="text-xs text-[var(--text-secondary)]">
                            {[c.dynasty, c.author].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                        <p className="mt-2 text-sm leading-7 whitespace-pre-wrap text-[var(--text-primary)]">
                          {c.body}
                        </p>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </ModeCard>
        </div>
      </div>
    </div>
  );
}
