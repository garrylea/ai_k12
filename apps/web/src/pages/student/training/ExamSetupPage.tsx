import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, Card, Modal, PageHeader, Skeleton } from '@/components/base';
import { StudentAccountActions } from '@/components/business';
import {
  ApiError,
  createExamSession,
  getExamPaperDetail,
  getInProgressExamSessions,
  getPaperPracticeStatuses,
  startPaperPractice,
  startPaperPracticeGroup,
  type ExamPaperDetail,
  type InProgressExamSession,
  type PaperPracticeBatchSize,
  type PaperPracticeStatusItem,
} from '@/services/api';
import { getTrainingSubject, parseSubjectId } from '@/constants';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
import { ExamQuestionPicker } from './ExamQuestionPicker';
import { formatPaperQuestionNo } from '@/utils/questionSource';
import { nextBatchDefaultMinutes } from './paperPracticeDuration';

const DURATION_OPTIONS = [60, 75, 90, 120] as const;
const SELECTED_DURATION_PRESETS = [15, 20, 30] as const;
const PRACTICE_BATCH_OPTIONS = [1, 2, 3] as const;
const SELECTED_MIN = 5;
const SELECTED_MAX = 180;
const SEGMENT_MIN = 1;
const SEGMENT_MAX = 300;

type SetupMode = 'full' | 'segment' | 'selected';

function nearestDuration(recommended: number): number {
  return DURATION_OPTIONS.reduce((best, cur) =>
    Math.abs(cur - recommended) < Math.abs(best - recommended) ? cur : best);
}

function remainingMinutes(item: InProgressExamSession): number {
  return Math.max(1, Math.ceil(item.remainingSeconds / 60));
}

function questionRangeLabel(nos: number[]): string {
  const head = nos.length <= 6 ? nos.join('、') : `${nos.slice(0, 3).join('、')} 等 ${nos.length} 题`;
  return nos.length <= 6 ? `第 ${head} 题` : `第 ${head}`;
}

export default function ExamSetupPage() {
  const navigate = useNavigate();
  const { paperId: paperIdParam } = useParams();
  const paperId = Number(paperIdParam);
  const [searchParams] = useSearchParams();
  const querySubjectId = parseSubjectId(searchParams.get('subjectId'));
  const ensureJudgeConsent = useJudgeConsentStore((s) => s.ensure);
  const resetJudgeConsent = useJudgeConsentStore((s) => s.reset);

  const [detail, setDetail] = useState<ExamPaperDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [practiceStatus, setPracticeStatus] = useState<PaperPracticeStatusItem | null>(null);
  const [inProgress, setInProgress] = useState<InProgressExamSession[]>([]);

  const [mode, setMode] = useState<SetupMode>('segment');
  const [duration, setDuration] = useState<number>(DURATION_OPTIONS[0]);
  const [batchSize, setBatchSize] = useState<PaperPracticeBatchSize>(1);
  const [selectedNos, setSelectedNos] = useState<Set<number>>(() => new Set());
  const [presetDuration, setPresetDuration] = useState<number>(15);
  const [customDuration, setCustomDuration] = useState('');
  const [segmentPresetDuration, setSegmentPresetDuration] = useState<number>(10);
  const [segmentCustomDuration, setSegmentCustomDuration] = useState('');
  const [starting, setStarting] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [finishConfirm, setFinishConfirm] = useState<{
    pendingNos: number[];
    pendingDuration: number;
    active: InProgressExamSession[];
  } | null>(null);

  const load = useCallback(async () => {
    if (!Number.isInteger(paperId) || paperId < 1) {
      setError('试卷不存在'); setLoading(false); return;
    }
    setLoading(true); setError(null);
    try {
      const d = await getExamPaperDetail(paperId);
      setDetail(d);
      setDuration(nearestDuration(d.durationMinutes));
      const sid = d.subjectId ?? querySubjectId;
      const [statusRes, progressRes] = await Promise.all([
        getPaperPracticeStatuses(sid).catch(() => null),
        getInProgressExamSessions(paperId).catch(() => null),
      ]);
      const status = statusRes?.items.find((i) => i.paperId === paperId) ?? null;
      setPracticeStatus(status);
      setInProgress(progressRes?.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载试卷失败');
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [paperId, querySubjectId]);

  useEffect(() => { void load(); }, [load]);

  const subjectId = detail?.subjectId ?? querySubjectId;
  const subject = getTrainingSubject(subjectId);
  const supported = subject?.supportsPaperPractice === true;
  const supportsSelectedExam = subject?.supportsSelectedExam === true;
  const activeFull = inProgress.find((x) => x.scope === 'full') ?? null;
  const activeSelected = inProgress.filter((x) => x.scope === 'selected');

  const customTrimmed = customDuration.trim();
  const customNum = Number(customTrimmed);
  const customInvalid = customTrimmed !== '' && (
    !Number.isInteger(customNum) || customNum < SELECTED_MIN || customNum > SELECTED_MAX
  );
  const selectedDuration = customTrimmed === '' ? presetDuration : customNum;
  const selectedDurationValid = customTrimmed === '' || !customInvalid;
  const canStartSelected = selectedNos.size > 0 && selectedDurationValid && !starting && !recovering && finishConfirm === null;

  const selectedQuestions = useMemo(() => detail?.questions ?? [], [detail]);

  // 分段练习：本组限时（与选题测试同款预设 + 自定义），默认值按下一组题型在本地算出。
  const segmentBaseMinutes = useMemo(() => nextBatchDefaultMinutes(
    selectedQuestions,
    batchSize,
    practiceStatus?.status === 'in_progress' ? practiceStatus.completedQuestionCount : 0,
  ), [selectedQuestions, batchSize, practiceStatus]);
  const segmentDurationPresets = useMemo(() => {
    const raw = [segmentBaseMinutes, segmentBaseMinutes * 2, segmentBaseMinutes * 3];
    return [...new Set(raw)].filter((m) => m >= SEGMENT_MIN && m <= SEGMENT_MAX);
  }, [segmentBaseMinutes]);
  useEffect(() => {
    setSegmentPresetDuration(segmentBaseMinutes);
    setSegmentCustomDuration('');
  }, [segmentBaseMinutes]);
  const segmentCustomTrimmed = segmentCustomDuration.trim();
  const segmentCustomNum = Number(segmentCustomTrimmed);
  const segmentCustomInvalid = segmentCustomTrimmed !== '' && (
    !Number.isInteger(segmentCustomNum)
    || segmentCustomNum < SEGMENT_MIN
    || segmentCustomNum > SEGMENT_MAX
  );
  const segmentDuration = segmentCustomTrimmed === '' ? segmentPresetDuration : segmentCustomNum;
  const segmentDurationValid = segmentCustomTrimmed === ''
    ? segmentPresetDuration >= SEGMENT_MIN && segmentPresetDuration <= SEGMENT_MAX
    : !segmentCustomInvalid;

  const handOffExam = useCallback((session: Awaited<ReturnType<typeof createExamSession>>) => {
    sessionStorage.setItem('exam:session', JSON.stringify(session));
    navigate(`/student/training/exam/run/${session.sessionId}?subjectId=${subjectId}`);
  }, [navigate, subjectId]);

  type StartErrorHandler = (err: unknown) => Promise<boolean> | boolean;

  const runStart = async (
    action: (consent: 'allowed' | 'denied' | undefined) => Promise<void>,
    onError?: StartErrorHandler,
  ) => {
    if (starting || recovering) return;
    setStarting(true); setStartError(null);
    try {
      resetJudgeConsent();
      await ensureJudgeConsent(subjectId);
      const consent = useJudgeConsentStore.getState().consent ?? undefined;
      await action(consent);
    } catch (err) {
      setStarting(false);
      if (onError) {
        let handled: boolean;
        setRecovering(true);
        try {
          handled = await onError(err);
        } catch {
          handled = false;
        } finally {
          setRecovering(false);
        }
        if (handled) return;
      }
      setStartError(err instanceof Error ? err.message : '开始失败，请重试');
    }
  };

  const startFull = () => runStart(async (consent) => {
    const session = await createExamSession(paperId, duration, consent);
    handOffExam(session);
  });

  const startSegment = () => {
    if (!segmentDurationValid) {
      setStartError(`请输入 ${SEGMENT_MIN}–${SEGMENT_MAX} 的整数分钟`);
      return;
    }
    void runStart(async () => {
      const { sessionId } = await startPaperPractice(paperId, batchSize);
      await startPaperPracticeGroup(sessionId, segmentDuration);
      navigate(`/student/training/paper-practice/run/${sessionId}?subjectId=${subjectId}`);
    });
  };

  const startSelected = () => {
    if (selectedNos.size === 0 || !selectedDurationValid) return;
    const pendingNos = [...selectedNos].sort((a, b) => a - b);
    const pendingDuration = selectedDuration;

    if (activeSelected.length > 0) {
      setStartError(null);
      setFinishConfirm({ pendingNos, pendingDuration, active: activeSelected });
      return;
    }

    void runStart(
      async (consent) => {
        const session = await createExamSession(paperId, pendingDuration, consent, pendingNos);
        handOffExam(session);
      },
      async (err) => {
        if (!(err instanceof ApiError) || err.code !== 4104) return false;
        const res = await getInProgressExamSessions(paperId).catch(() => null);
        if (res) setInProgress(res.items);
        const refreshedSelected = (res?.items ?? []).filter((x) => x.scope === 'selected');
        if (refreshedSelected.length > 0) {
          setFinishConfirm({ pendingNos, pendingDuration, active: refreshedSelected });
          return true;
        }
        try {
          const consent = useJudgeConsentStore.getState().consent ?? undefined;
          const session = await createExamSession(paperId, pendingDuration, consent, pendingNos);
          handOffExam(session);
        } catch (retryErr) {
          setStartError(retryErr instanceof Error ? retryErr.message : '开始失败，请重试');
        }
        return true;
      },
    );
  };

  const resumeSelected = (
    item: InProgressExamSession,
    onError?: StartErrorHandler,
  ) => runStart(async (consent) => {
    const session = await createExamSession(
      paperId, item.durationMinutes, consent, item.questionNos ?? [],
    );
    handOffExam(session);
  }, onError);

  const closeFinishConfirm = () => {
    if (!starting) setFinishConfirm(null);
  };

  const confirmFinishAndStart = () => {
    if (!finishConfirm) return;
    const { pendingNos, pendingDuration } = finishConfirm;
    void runStart(
      async (consent) => {
        const session = await createExamSession(paperId, pendingDuration, consent, pendingNos, true);
        handOffExam(session);
      },
      () => {
        setFinishConfirm(null);
        return false;
      },
    );
  };

  const handleFinishSecondary = () => {
    if (!finishConfirm) return;
    if (finishConfirm.active.length !== 1) {
      setFinishConfirm(null);
      return;
    }
    const target = finishConfirm.active[0];
    void resumeSelected(target, () => {
      setFinishConfirm(null);
      return false;
    });
  };

  const toggleNo = (no: number) => setSelectedNos((prev) => {
    const next = new Set(prev);
    if (next.has(no)) next.delete(no); else next.add(no);
    return next;
  });

  if (loading) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="min-h-screen bg-[var(--bg-page)] px-4 pt-6 sm:px-8 sm:pt-8">
          <div className="mx-auto max-w-[64rem] space-y-4">
            <Skeleton width="35%" height={20} />
            <Skeleton height={160} />
            <Skeleton height={260} />
          </div>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] text-[var(--text-primary)]">
          <p className="text-sm text-[var(--learn-text-secondary)]">{error ?? '试卷不存在'}</p>
          <div className="flex gap-3">
            <Button variant="secondary" size="md" onClick={() => navigate(`/student/training/exam?subjectId=${querySubjectId}`)}>返回真题列表</Button>
            <Button variant="primary" size="md" onClick={() => void load()}>重试</Button>
          </div>
        </div>
      </div>
    );
  }

  if (!supported) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] text-[var(--text-primary)]">
          <p className="text-sm text-[var(--learn-text-secondary)]">该学科暂不支持此页面</p>
          <Button variant="secondary" size="md" onClick={() => navigate(`/student/training/exam?subjectId=${subjectId}`)}>返回真题列表</Button>
        </div>
      </div>
    );
  }

  const modes: Array<{ key: SetupMode; title: string; desc: string; badge?: string }> = [
    { key: 'full', title: '全卷模拟', desc: '整卷限时，交卷出分', badge: activeFull ? `进行中 · 剩余 ${remainingMinutes(activeFull)} 分钟` : undefined },
    { key: 'segment', title: '分段练习', desc: '每次 1–3 题，分组限时', badge: practiceStatus?.status === 'in_progress' ? `已完成 ${practiceStatus.completedQuestionCount}/${practiceStatus.totalQuestionCount}` : practiceStatus?.status === 'completed' ? '已完成' : undefined },
    ...(supportsSelectedExam
      ? [{ key: 'selected' as const, title: '选题测试', desc: '自选题目，限时小卷', badge: activeSelected.length > 0 ? (activeSelected.length === 1 ? `进行中 · 剩余 ${remainingMinutes(activeSelected[0])} 分钟` : `进行中 ${activeSelected.length} 场`) : undefined }]
      : []),
  ];

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
        <div className="mx-auto w-full max-w-[64rem] px-4 pb-16 pt-6 sm:px-8 sm:pt-8">
          <PageHeader
            to={`/student/training/exam?subjectId=${subjectId}`}
            caption="返回真题列表"
            title={detail.title}
            actions={<StudentAccountActions />}
          />
          <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-[var(--learn-text-secondary)]">
            <span>共 {selectedQuestions.length} 题</span>
            <span>·</span>
            <span>推荐时长 {detail.durationMinutes} 分钟</span>
          </div>

          <div
            className={`mt-6 grid gap-3 ${supportsSelectedExam ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}
            role="radiogroup"
            aria-label="考试模式"
          >
            {modes.map((m) => {
              const active = mode === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-pressed={active}
                  onClick={() => { setStartError(null); setMode(m.key); }}
                  className={
                    'rounded-[var(--radius-card)] border p-4 text-left transition-colors '
                    + (active
                      ? 'border-[var(--brand-500)] bg-[var(--brand-100)]'
                      : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] hover:border-[var(--brand-500)]')
                  }
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-base font-semibold text-[var(--learn-text-primary)]">{m.title}</span>
                    <span
                      aria-hidden="true"
                      className={
                        'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border '
                        + (active
                          ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                          : 'border-[var(--learn-card-border)]')
                      }
                    >
                      {active && (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      )}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-[var(--learn-text-secondary)]">{m.desc}</p>
                  {m.badge && (
                    <p className="mt-2 text-xs font-medium text-[var(--brand-600)]">{m.badge}</p>
                  )}
                </button>
              );
            })}
          </div>

          <Card className="mt-5 border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] p-5">
            {mode === 'full' && (
              <div className="space-y-5">
                <div>
                  <div className="text-xs font-medium text-[var(--learn-text-secondary)]">考试时长</div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {DURATION_OPTIONS.map((d) => {
                      const active = duration === d;
                      const recommended = nearestDuration(detail.durationMinutes) === d;
                      return (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setDuration(d)}
                          className={
                            'inline-flex h-10 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors '
                            + (active
                              ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                              : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                          }
                        >
                          {d} 分钟
                          {recommended && <span aria-hidden="true" className="rounded-[var(--radius-pill)] bg-[var(--brand-100)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--brand-600)]">推荐</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
                <div className="flex justify-end">
                  <Button variant="primary" size="md" loading={starting} onClick={() => void startFull()}>
                    {activeFull ? '继续全卷模拟' : '开始全卷模拟'}
                  </Button>
                </div>
              </div>
            )}

            {mode === 'segment' && (
              <div className="space-y-5">
                <div>
                  <div className="text-xs font-medium text-[var(--learn-text-secondary)]">每次题量</div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {PRACTICE_BATCH_OPTIONS.map((size) => (
                      <button
                        key={size}
                        type="button"
                        aria-pressed={batchSize === size}
                        onClick={() => setBatchSize(size)}
                        className={
                          'h-10 min-w-[4rem] rounded-full border px-4 text-sm font-medium transition-colors '
                          + (batchSize === size
                            ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                            : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                        }
                      >
                        {size} 题
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="text-xs font-medium text-[var(--learn-text-secondary)]">本组限时</div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {segmentDurationPresets.map((m) => {
                      const active = segmentCustomTrimmed === '' && segmentPresetDuration === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={active}
                          onClick={() => { setSegmentCustomDuration(''); setSegmentPresetDuration(m); }}
                          className={
                            'h-9 rounded-full border px-3 text-sm font-medium transition-colors '
                            + (active
                              ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                              : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                          }
                        >
                          {m} 分钟
                        </button>
                      );
                    })}
                  </div>
                  <label className="mt-3 flex items-center gap-2">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={SEGMENT_MIN}
                      max={SEGMENT_MAX}
                      value={segmentCustomDuration}
                      onChange={(e) => setSegmentCustomDuration(e.target.value)}
                      placeholder="自定义分钟"
                      aria-label="自定义本组时长"
                      className="h-10 w-32 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-3 text-sm text-[var(--learn-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]"
                    />
                    <span className="text-sm text-[var(--learn-text-secondary)]">分钟</span>
                  </label>
                  {segmentCustomInvalid && (
                    <p className="mt-1.5 text-xs text-[var(--error)]">请输入 {SEGMENT_MIN}–{SEGMENT_MAX} 的整数分钟</p>
                  )}
                </div>
                {practiceStatus?.status === 'in_progress' && (
                  <p className="text-sm text-[var(--learn-text-secondary)]">
                    已完成 {practiceStatus.completedQuestionCount}/{practiceStatus.totalQuestionCount}，下次从未完成题继续
                  </p>
                )}
                {practiceStatus?.status === 'completed' && (
                  <p className="text-sm text-[var(--learn-text-secondary)]">已完成，可再次练习</p>
                )}
                {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="md"
                    loading={starting}
                    disabled={!segmentDurationValid}
                    onClick={startSegment}
                  >
                    开始
                  </Button>
                </div>
              </div>
            )}

            {mode === 'selected' && (
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
                <ExamQuestionPicker
                  questions={selectedQuestions}
                  selectedNos={selectedNos}
                  onToggle={toggleNo}
                  onSelectAll={() => setSelectedNos(new Set(selectedQuestions.map((q) => q.questionNo)))}
                  onClear={() => setSelectedNos(new Set())}
                />
                <div className="space-y-4 rounded-[var(--radius-card)] border border-[var(--learn-card-border)] bg-[var(--bg-base)] p-4 lg:sticky lg:top-6 lg:self-start">
                  {activeSelected.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-[var(--learn-text-secondary)]">进行中的选题测试</div>
                      {activeSelected.map((item) => (
                        <div key={item.sessionId} className="flex items-center justify-between gap-2 text-sm">
                          <span className="text-[var(--learn-text-primary)]">
                            {questionRangeLabel(item.questionNos ?? [])} · 剩余 {remainingMinutes(item)} 分钟
                          </span>
                          <Button variant="secondary" size="sm" disabled={starting || recovering || finishConfirm !== null} onClick={() => void resumeSelected(item)}>继续</Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div>
                    <div className="text-sm font-semibold text-[var(--learn-text-primary)]">
                      已选 {selectedNos.size} 题
                    </div>
                    {selectedNos.size > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {[...selectedNos].sort((a, b) => a - b).map((no) => (
                          <button
                            key={no}
                            type="button"
                            onClick={() => toggleNo(no)}
                            className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--brand-100)] px-2 py-0.5 text-xs font-medium text-[var(--brand-600)]"
                            aria-label={`移除第${no}题`}
                          >
                            {formatPaperQuestionNo(no, 0)?.replace('试卷', '') ?? `第 ${no} 题`} ×
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-xs font-medium text-[var(--learn-text-secondary)]">测试时长</div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {SELECTED_DURATION_PRESETS.map((m) => {
                        const active = customTrimmed === '' && presetDuration === m;
                        return (
                          <button
                            key={m}
                            type="button"
                            aria-pressed={active}
                            onClick={() => { setCustomDuration(''); setPresetDuration(m); }}
                            className={
                              'h-9 rounded-full border px-3 text-sm font-medium transition-colors '
                              + (active
                                ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
                                : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
                            }
                          >
                            {m} 分钟
                          </button>
                        );
                      })}
                    </div>
                    <label className="mt-3 flex items-center gap-2">
                      <input
                        type="number"
                        inputMode="numeric"
                        min={SELECTED_MIN}
                        max={SELECTED_MAX}
                        value={customDuration}
                        onChange={(e) => setCustomDuration(e.target.value)}
                        placeholder="自定义分钟"
                        aria-label="自定义测试时长"
                        className="h-10 w-32 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-3 text-sm text-[var(--learn-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]"
                      />
                      <span className="text-sm text-[var(--learn-text-secondary)]">分钟</span>
                    </label>
                    {customInvalid && (
                      <p className="mt-1.5 text-xs text-[var(--error)]">请输入 {SELECTED_MIN}–{SELECTED_MAX} 的整数分钟</p>
                    )}
                  </div>
                  {startError && <p className="text-sm text-[var(--error)]">{startError}</p>}
                  <Button
                    variant="primary"
                    size="md"
                    loading={starting}
                    disabled={!canStartSelected}
                    onClick={() => void startSelected()}
                    className="w-full"
                  >
                    开始选题测试
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
      <Modal
        open={finishConfirm !== null}
        onClose={closeFinishConfirm}
        title="开始新的选题测试？"
      >
        {finishConfirm && (
          <div className="space-y-4 text-sm text-[var(--learn-text-primary)]">
            <div className="space-y-1.5">
              {finishConfirm.active.map((item) => (
                <div key={item.sessionId}>
                  {questionRangeLabel(item.questionNos ?? [])} · 剩余 {remainingMinutes(item)} 分钟
                </div>
              ))}
            </div>
            <p className="text-[var(--learn-text-secondary)]">
              开始新测试后，以上测试将提前结束，当前作答按交卷处理。
            </p>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                size="md"
                disabled={starting}
                onClick={handleFinishSecondary}
              >
                {finishConfirm.active.length === 1 ? '继续原测试' : '取消'}
              </Button>
              <Button
                variant="primary"
                size="md"
                loading={starting}
                disabled={starting}
                onClick={confirmFinishAndStart}
              >
                放弃并开始新测试
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
