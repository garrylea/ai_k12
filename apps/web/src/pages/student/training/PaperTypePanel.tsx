import { Button, Card, Skeleton } from '@/components/base';
import type {
  PointRuleTier,
  TrainingPaperExamType,
  TrainingPaperTypePaper,
  TrainingSemester,
} from '@/services/api';
import type { SubjectTypeOption } from '@/subjectConfig';
import type { PaperTypeFilters } from './usePaperTypeMode';
import type { RunGroupSize } from './run-handoff';
import { SEMESTER_LABELS } from './PaperPositionPanel';

const EXAM_TYPE_ORDER: TrainingPaperExamType[] = [
  '模拟二', '模拟一', '零模', '期末', '期中',
];

const selectClassName =
  'h-10 px-3 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] ' +
  'bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)] text-sm ' +
  'focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]';

export interface PaperTypePanelProps {
  typeOptions: readonly SubjectTypeOption[];
  papers: TrainingPaperTypePaper[];
  papersStatus: 'idle' | 'loading' | 'ok' | 'error';
  papersError: string | null;
  reloadPapers: () => void;
  filters: PaperTypeFilters;
  setFilter: <K extends keyof PaperTypeFilters>(key: K, value: PaperTypeFilters[K]) => void;
  filteredPapers: TrainingPaperTypePaper[];
  allFilteredSelected: boolean;
  selectAllFiltered: () => void;
  selectedPaperIds: Set<number>;
  togglePaper: (id: number) => void;
  counts: Record<string, number>;
  countsStatus: 'idle' | 'loading' | 'ok' | 'error';
  countsError: string | null;
  reloadCounts: () => void;
  selectedTypes: Set<string>;
  toggleType: (value: string) => void;
  groupSize: RunGroupSize;
  setGroupSize: (size: RunGroupSize) => void;
  total: number;
  points: number | null;
  tiers: PointRuleTier[] | null;
  tiersError: string | null;
  reloadTiers: () => void;
  awardTier: PointRuleTier | null;
  capError: boolean;
  tooManyPapers: boolean;
  canStart: boolean;
  starting: boolean;
  startError: string | null;
  emptyHint: boolean;
  onStart: () => void;
  noun?: string;
}

function CheckIcon({ checked, mixed = false }: { checked: boolean; mixed?: boolean }) {
  const active = checked || mixed;
  return (
    <span
      aria-hidden="true"
      className={
        'w-4 h-4 shrink-0 rounded-[4px] border flex items-center justify-center ' +
        (active
          ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
          : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)]')
      }
    >
      {checked && (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      )}
      {mixed && <span className="h-[2px] w-2 rounded-full bg-current" />}
    </span>
  );
}

export function PaperTypePanel(props: PaperTypePanelProps) {
  const {
    typeOptions, papers, papersStatus, papersError, reloadPapers,
    filters, setFilter, filteredPapers, allFilteredSelected, selectAllFiltered,
    selectedPaperIds, togglePaper, counts, countsStatus, countsError, reloadCounts,
    selectedTypes, toggleType, groupSize, setGroupSize, total, points,
    tiers, tiersError, reloadTiers, awardTier, capError, tooManyPapers,
    canStart, starting, startError, emptyHint, onStart, noun = '题型',
  } = props;

  if (papersStatus === 'idle' || papersStatus === 'loading') {
    return (
      <Card className="mt-6 space-y-4 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
        <Skeleton width="40%" height={18} />
        <Skeleton height={44} />
        <Skeleton height={96} />
      </Card>
    );
  }
  if (papersStatus === 'error') {
    return (
      <Card className="mt-6 space-y-4 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
        <p className="text-sm text-[var(--learn-text-secondary)]">
          {papersError ?? '试卷加载失败'}
        </p>
        <Button variant="secondary" size="sm" onClick={reloadPapers}>重试</Button>
      </Card>
    );
  }
  if (papers.length === 0) {
    return (
      <Card className="mt-6 space-y-4 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
        <p className="text-sm text-[var(--learn-text-secondary)]">暂无可用试卷。</p>
        <Button variant="primary" size="lg" disabled>开始练习</Button>
      </Card>
    );
  }

  const gradeOptions = Array.from(new Set(papers.map((p) => p.grade)));
  const semesterOptions = Array.from(new Set(papers.map((p) => p.semester)));
  const yearOptions = Array.from(new Set(papers.map((p) => p.year)))
    .sort((a, b) => b - a);
  const examTypeOptions = EXAM_TYPE_ORDER.filter((t) => papers.some((p) => p.examType === t));

  const typeLabels = typeOptions
    .filter((o) => selectedTypes.has(o.value))
    .map((o) => o.label);
  const typeSummary = typeLabels.length > 0
    ? `${typeLabels.join('/')} ${total} 题`
    : `未选${noun}`;

  // 表头全选：与行内勾选同款方块，部分选中显示横线（indeterminate）
  const someFilteredSelected = !allFilteredSelected
    && filteredPapers.some((p) => selectedPaperIds.has(p.id));

  return (
    <Card className="mt-6 space-y-6 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">年级</span>
          <select aria-label="年级" value={filters.grade}
            onChange={(e) => setFilter('grade', e.target.value)} className={selectClassName}>
            <option value="全部">全部</option>
            {gradeOptions.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">学期</span>
          <select aria-label="学期" value={filters.semester}
            onChange={(e) => setFilter('semester', e.target.value as TrainingSemester | '全部')}
            className={selectClassName}>
            <option value="全部">全部</option>
            {semesterOptions.map((s) => (
              <option key={s} value={s}>{SEMESTER_LABELS[s]}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">年份</span>
          <select aria-label="年份" value={String(filters.year)}
            onChange={(e) => setFilter('year', e.target.value === '全部' ? '全部' : Number(e.target.value))}
            className={selectClassName}>
            <option value="全部">全部</option>
            {yearOptions.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[var(--learn-text-secondary)]">考试阶段</span>
          <select aria-label="考试阶段" value={filters.examType}
            onChange={(e) => setFilter('examType', e.target.value as TrainingPaperExamType | '全部')}
            className={selectClassName}>
            <option value="全部">全部</option>
            {examTypeOptions.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      </div>

      <section aria-label="试卷选择">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="text-sm font-semibold text-[var(--learn-text-secondary)]">
            试卷 <span className="font-normal">已选 {selectedPaperIds.size} 张</span>
          </h2>
          <button
            type="button"
            role="checkbox"
            aria-checked={allFilteredSelected ? true : someFilteredSelected ? 'mixed' : false}
            aria-label="全选当前筛选的试卷"
            disabled={filteredPapers.length === 0}
            onClick={selectAllFiltered}
            className="flex items-center gap-2 h-8 px-2 -mr-2 rounded-[var(--radius-button)] text-sm text-[var(--learn-text-secondary)] transition-colors hover:bg-[var(--bg-base)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <CheckIcon checked={allFilteredSelected} mixed={someFilteredSelected} />
            <span>全选</span>
          </button>
        </div>
        <div className="max-h-72 overflow-y-auto rounded-[var(--radius-card)] border border-[var(--learn-card-border)]">
          {filteredPapers.length === 0 ? (
            <p className="px-4 py-6 text-sm text-[var(--learn-text-secondary)]">
              当前筛选没有试卷。
            </p>
          ) : filteredPapers.map((p) => {
            const checked = selectedPaperIds.has(p.id);
            return (
              <button
                key={p.id}
                type="button"
                role="checkbox"
                aria-checked={checked}
                aria-label={`${p.title || `#${p.id}`}，可练${p.availableCount}题`}
                onClick={() => togglePaper(p.id)}
                className={
                  'w-full flex items-center gap-3 px-4 py-3 text-left text-sm border-b last:border-b-0 ' +
                  'border-[var(--learn-card-border)] transition-colors ' +
                  (checked ? 'bg-[var(--brand-100)]' : 'hover:bg-[var(--bg-base)]')
                }
              >
                <CheckIcon checked={checked} />
                <span className="min-w-0 flex-1 truncate text-[var(--learn-text-primary)]">
                  {p.title || `#${p.id}`}
                </span>
                <span className="shrink-0 text-xs text-[var(--learn-text-tertiary)]">
                  可练 {p.availableCount} 题
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label={`${noun}选择`}>
        <h2 className="text-sm font-semibold text-[var(--learn-text-secondary)] mb-3">{noun}</h2>
        {selectedPaperIds.size === 0 ? (
          <p className="text-sm text-[var(--learn-text-secondary)]">先勾选试卷</p>
        ) : countsStatus === 'error' ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-[var(--learn-text-secondary)]">
              {countsError ?? `${noun}计数加载失败`}
            </p>
            <Button variant="secondary" size="sm" onClick={reloadCounts}>重试</Button>
          </div>
        ) : countsStatus === 'loading' || countsStatus === 'idle' ? (
          <div className="flex gap-2">
            <Skeleton width={88} height={40} rounded />
            <Skeleton width={88} height={40} rounded />
            <Skeleton width={88} height={40} rounded />
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {typeOptions.map((opt) => {
              const count = counts[opt.value] ?? 0;
              const active = selectedTypes.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  disabled={count === 0}
                  onClick={() => toggleType(opt.value)}
                  className={
                    'h-10 px-4 rounded-full border text-sm font-medium transition-colors ' +
                    (count === 0
                      ? 'cursor-not-allowed border-[var(--learn-card-border)] bg-[var(--bg-base)] text-[var(--learn-text-tertiary)] opacity-70'
                      : active
                        ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                        : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                  }
                >
                  {opt.label}
                  <span className="ml-1.5 text-xs opacity-80">{count} 题</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section aria-label="分组">
        <h2 className="text-sm font-semibold text-[var(--learn-text-secondary)] mb-3">分组</h2>
        <div className="flex flex-wrap gap-2">
          {([1, 3, 5, 'all'] as RunGroupSize[]).map((size) => (
            <button
              key={String(size)}
              type="button"
              aria-pressed={groupSize === size}
              onClick={() => setGroupSize(size)}
              className={
                'h-10 px-4 rounded-full border text-sm font-medium transition-colors ' +
                (groupSize === size
                  ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                  : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
              }
            >
              {size === 'all' ? '全部' : `${size} 题`}
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <p className="text-sm text-[var(--learn-text-secondary)]">
          已选 {selectedPaperIds.size} 张卷 · {typeSummary}
        </p>
        {tiersError ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-[var(--learn-text-secondary)]">{tiersError}</p>
            <Button variant="secondary" size="sm" onClick={reloadTiers}>重试</Button>
          </div>
        ) : tooManyPapers ? (
          <p className="text-sm text-[var(--error)]">一次最多勾选 200 张卷，请减少试卷</p>
        ) : total > 0 ? (
          tiers == null ? (
            <Skeleton width={140} height={20} />
          ) : capError ? (
            <p className="text-sm text-[var(--error)]">本次最多 300 题，请缩小{noun}或试卷范围</p>
          ) : awardTier == null ? (
            <p className="text-sm text-[var(--learn-text-secondary)]">
              {tiers.length === 0
                ? '家长未开启本学科专项档位，暂不能开练'
                : '可练题数不足以匹配任何已开启档位'}
            </p>
          ) : (
            <p className="text-sm text-[var(--learn-text-secondary)]">
              完成得 {points} 分
              {awardTier.remainingToday === 0 ? '（今日该档位已达上限，本次完成不发分）' : ''}
            </p>
          )
        ) : null}
        <div className="flex items-center gap-4 pt-1">
          <Button variant="primary" size="lg" loading={starting}
            disabled={!canStart} onClick={onStart}>
            开始练习
          </Button>
        </div>
        {emptyHint && (
          <p className="text-sm text-[var(--learn-text-secondary)]">
            所选试卷与{noun}暂无可用题目
          </p>
        )}
        {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
      </section>
    </Card>
  );
}
