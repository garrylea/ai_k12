import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { QuestionRunner } from '@/components/business/answer/QuestionRunner';
import { RunExitGuard } from '@/components/business/answer/RunExitGuard';
import type { RunnerAnswerRecord, RunnerQuestion } from '@/components/business/answer/types';
import { BackButton, Button, Card } from '@/components/base';
import { CelebrationOverlay } from '@/components/business';
import { DraftIconButton, DraftPanel } from '@/components/business/DraftPanel';
import {
  completePaperPractice,
  getPaperPracticeSession,
  getTrainingHint,
  judgeTraining,
  selfAssessTraining,
  updatePaperPracticeBatchSize,
  type PaperPracticeCompletion,
  type PaperPracticeSession,
} from '@/services/api';
import { parseSubjectId } from '@/constants';
import { formatPaperQuestionNo } from '@/utils/questionSource';
import { normalizeOptions } from './normalizeOptions';
import { usePointsFeedback } from './points-feedback';

type Phase = 'loading' | 'answering' | 'batch_result' | 'completed' | 'error';

const SPINNER = (
  <svg
    className="animate-spin text-[var(--brand-500)]"
    width="40"
    height="40"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
  </svg>
);

function questionTitle(q: RunnerQuestion): string {
  return formatPaperQuestionNo(q.questionNo, q.subNo)?.replace('试卷', '') ?? `第 ${q.n} 题`;
}

interface LastAnswerResult {
  questionNo: number | null;
  subNo: number | null;
  isCorrect: boolean | null;
  noStandardAnswer: boolean;
  referenceAnswer: string | null;
}

function LastResultNotice({
  result,
  onClose,
  floating = false,
}: {
  result: LastAnswerResult;
  onClose?: () => void;
  floating?: boolean;
}) {
  return (
    <div
      className={floating
        ? 'fixed bottom-5 left-1/2 z-40 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border bg-[var(--bg-card)] p-4 shadow-xl'
        : 'rounded-xl border border-[var(--learn-card-border)] bg-[var(--bg-base)] p-4'}
      role="status"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={`text-sm font-semibold ${
            result.noStandardAnswer
              ? 'text-[var(--text-secondary)]'
              : result.isCorrect
                ? 'text-[var(--success)]'
                : 'text-[var(--error)]'
          }`}>
            {result.questionNo != null ? `第 ${result.questionNo} 题 · ` : ''}
            {result.noStandardAnswer
              ? '该题暂无标准答案'
              : result.isCorrect
                ? '回答正确'
                : '回答错误'}
          </p>
          {!result.noStandardAnswer && result.referenceAnswer && (
            <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--text-secondary)]">
              正确答案：{result.referenceAnswer}
            </p>
          )}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-[var(--text-tertiary)]"
          >
            关闭
          </button>
        )}
      </div>
    </div>
  );
}

export default function PaperPracticeRunPage() {
  const { sessionId } = useParams();
  const sid = Number(sessionId);
  const [searchParams] = useSearchParams();
  const subjectId = parseSubjectId(searchParams.get('subjectId'));
  const navigate = useNavigate();

  const [phase, setPhase] = useState<Phase>('loading');
  const [session, setSession] = useState<PaperPracticeSession | null>(null);
  const [batchResults, setBatchResults] = useState<Record<string, RunnerAnswerRecord> | null>(null);
  const [completion, setCompletion] = useState<PaperPracticeCompletion | null>(null);
  const [lastResult, setLastResult] = useState<LastAnswerResult | null>(null);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [currentQ, setCurrentQ] = useState<RunnerQuestion | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [runnerKey, setRunnerKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const guardRef = useRef(true);
  const bootRef = useRef(false);
  const { award, celebrationProps } = usePointsFeedback();

  const questions = useMemo<RunnerQuestion[]>(
    () => (session?.questions ?? []).map((q) => ({
      n: String(q.questionId),
      text: q.text,
      type: q.type,
      options: normalizeOptions(q.options),
      material: q.materialText,
      materialUrl: q.materialUrl,
      materialPosition: q.materialPosition ?? null,
      questionNo: q.questionNo,
      subNo: q.subNo,
    })),
    [session],
  );

  const questionById = useMemo(() => {
    const map = new Map<number, PaperPracticeSession['questions'][number]>();
    for (const q of session?.questions ?? []) map.set(q.questionId, q);
    return map;
  }, [session]);

  const runComplete = useCallback(async () => {
    setCompleting(true);
    setError(null);
    try {
      const result = await completePaperPractice(sid);
      setCompletion(result);
      setSession((current) => current == null ? current : {
        ...current,
        status: 'completed',
        questions: [],
        needsCompletion: false,
        summary: result.summary,
      });
      setPhase('completed');
      if (result.points) {
        award({
          pointsAwarded: result.points.pointsAwarded,
          levelUp: result.points.levelUp,
          title: '分段练习 · 完成整卷',
          celebrate: {
            title: '整卷完成',
            subtitle: `${result.summary.completedQuestionCount}/${result.summary.totalQuestionCount} 题`,
            primaryLabel: '继续',
          },
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '整卷结算失败，请重试');
      setPhase('batch_result');
    } finally {
      setCompleting(false);
    }
  }, [award, sid]);

  const load = useCallback(async () => {
    setPhase('loading');
    setError(null);
    try {
      const next = await getPaperPracticeSession(sid);
      setSession(next);
      setRunnerKey((key) => key + 1);
      if (next.status === 'completed') {
        setCompletion(next.summary ? {
          completed: true,
          summary: next.summary,
        } : null);
        setPhase('completed');
      } else if (next.needsCompletion) {
        setSession(next);
        await runComplete();
      } else {
        guardRef.current = true;
        setPhase('answering');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载分段练习失败');
      setPhase('error');
    }
  }, [runComplete, sid]);

  useEffect(() => {
    if (bootRef.current) return;
    bootRef.current = true;
    void load();
  }, [load]);

  const handleSubmit = useCallback(async (q: RunnerQuestion, answer: string) => {
    const source = questionById.get(Number(q.n));
    if (!source || !session) throw new Error('题目数据异常');
    setLastResult(null);
    const result = await judgeTraining({
      questionId: source.questionId,
      subjectId: session.subjectId,
      studentAnswer: answer,
      source: 'paper_practice',
      sessionUid: session.sessionUid,
      questionOrder: source.questionNo,
    });
    if (!result.needsSelfAssessment) {
      setLastResult({
        questionNo: source.questionNo,
        subNo: source.subNo ?? null,
        isCorrect: result.isCorrect ?? null,
        noStandardAnswer: result.noStandardAnswer === true,
        referenceAnswer: result.referenceAnswer ?? null,
      });
    }
    return result;
  }, [questionById, session]);

  const handleSelfAssess = useCallback(async (
    q: RunnerQuestion,
    assessment: 'correct' | 'incorrect',
  ) => {
    const source = questionById.get(Number(q.n));
    if (!source || !session) throw new Error('题目数据异常');
    await selfAssessTraining({
      questionId: source.questionId,
      subjectId: session.subjectId,
      assessment,
      source: 'paper_practice',
      sessionUid: session.sessionUid,
    });
  }, [questionById, session]);

  const handleFinish = useCallback(async (results: Record<string, RunnerAnswerRecord>) => {
    guardRef.current = false;
    setBatchResults(results);
    setPhase('batch_result');
    try {
      const next = await getPaperPracticeSession(sid);
      setSession(next);
      if (next.status === 'completed') {
        setCompletion(next.summary ? { completed: true, summary: next.summary } : null);
        setPhase('completed');
      } else if (next.needsCompletion) {
        await runComplete();
      } else {
        setPhase('batch_result');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载下一组失败，请重试');
      setPhase('batch_result');
    }
  }, [runComplete, sid]);

  const continueNext = () => {
    guardRef.current = true;
    setBatchResults(null);
    setLastResult(null);
    setError(null);
    setRunnerKey((key) => key + 1);
    setPhase('answering');
  };

  const exitToList = () => {
    guardRef.current = false;
    navigate(`/student/training/exam?subjectId=${subjectId}`);
  };

  if (phase === 'loading') {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex h-screen items-center justify-center bg-[var(--bg-page)]">
          {SPINNER}
        </div>
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] px-4">
          <p className="text-sm text-[var(--error)]">{error}</p>
          <div className="flex gap-3">
            <Button variant="secondary" onClick={exitToList}>返回试卷列表</Button>
            <Button variant="primary" onClick={() => void load()}>重试</Button>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'completed') {
    const summary = completion?.summary ?? session?.summary;
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex min-h-screen items-center justify-center bg-[var(--bg-page)] px-4">
          <Card className="w-full max-w-xl space-y-6">
            <div>
              <h1 className="text-2xl font-bold text-[var(--text-primary)]">整卷完成</h1>
              <p className="mt-2 text-sm text-[var(--text-secondary)]">{session?.paperTitle}</p>
            </div>
            {summary && (
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-xl bg-[var(--bg-base)] p-3">
                  <div className="text-xl font-bold text-[var(--text-primary)]">
                    {summary.completedQuestionCount}/{summary.totalQuestionCount}
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-secondary)]">完成题数</div>
                </div>
                <div className="rounded-xl bg-[var(--bg-base)] p-3">
                  <div className="text-xl font-bold text-[var(--text-primary)]">
                    {summary.objectiveCorrectCount}/{summary.objectiveTotalCount}
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-secondary)]">客观题正确</div>
                </div>
                <div className="rounded-xl bg-[var(--bg-base)] p-3">
                  <div className="text-xl font-bold text-[var(--text-primary)]">{summary.unscoredCount}</div>
                  <div className="mt-1 text-xs text-[var(--text-secondary)]">无参考答案</div>
                </div>
              </div>
            )}
            {lastResult && <LastResultNotice result={lastResult} />}
            {completion?.pointsAwardFailed && (
              <p className="text-sm text-[var(--text-secondary)]">
                整卷已完成，积分暂未到账。
              </p>
            )}
            <div className="flex justify-end">
              {completion?.pointsAwardFailed && (
                <Button variant="secondary" loading={completing} onClick={() => void runComplete()}>
                  重试发分
                </Button>
              )}
              <Button variant="primary" onClick={exitToList}>返回试卷列表</Button>
            </div>
          </Card>
        </div>
        <CelebrationOverlay {...celebrationProps} />
      </div>
    );
  }

  if (phase === 'batch_result') {
    const records = Object.values(batchResults ?? {});
    const correct = records.filter((r) => r.isCorrect === true && !r.failed).length;
    const failed = records.filter((r) => r.failed).length;
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex min-h-screen items-center justify-center bg-[var(--bg-page)] px-4">
          <Card className="w-full max-w-xl space-y-6">
            <div>
              <h1 className="text-2xl font-bold text-[var(--text-primary)]">本组完成</h1>
              <p className="mt-2 text-sm text-[var(--text-secondary)]">
                {session?.paperTitle} · 已完成 {session?.completedQuestionCount ?? 0}/{session?.totalQuestionCount ?? 0}
              </p>
            </div>
            <div className="flex gap-3 text-sm">
              <span className="rounded-full bg-[#E8F5EE] px-3 py-1 text-[var(--success)]">正确 {correct}</span>
              <span className="rounded-full bg-[#FCE8E6] px-3 py-1 text-[var(--error)]">错误 {records.length - correct - failed}</span>
              {failed > 0 && <span className="rounded-full bg-[var(--bg-subtle)] px-3 py-1 text-[var(--text-secondary)]">未判定 {failed}</span>}
            </div>
            {lastResult && <LastResultNotice result={lastResult} />}
            {error && <p className="text-sm text-[var(--error)]">{error}</p>}
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={exitToList}>今天到这里</Button>
              <Button
                variant="primary"
                loading={completing}
                onClick={() => {
                  if (error) void load();
                  else continueNext();
                }}
              >
                {error ? '重试' : '继续下一组'}
              </Button>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  if (!session || questions.length === 0) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)]">
          <p className="text-sm text-[var(--text-secondary)]">暂无可作答题目</p>
          <Button variant="secondary" onClick={exitToList}>返回试卷列表</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="relative flex h-screen flex-col bg-[var(--bg-page)] p-4 text-[var(--text-primary)] sm:p-6">
        <div className="flex min-h-0 flex-1">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <QuestionRunner
              key={`${session.sessionId}-${runnerKey}`}
              questions={questions}
              subjectId={subjectId}
              draftKeyPrefix={`paper-practice-${session.sessionId}`}
              variant="embedded"
              draftDisabled
              enableHint
              hints={hints}
              onRequestHint={async (q) => {
                const result = await getTrainingHint(Number(q.n));
                setHints((prev) => ({ ...prev, [q.n]: result.hint }));
                return result.hint;
              }}
              title={(idx) => questionTitle(questions[idx]!)}
              headerLeading={(
                <BackButton
                  to={`/student/training/exam?subjectId=${subjectId}`}
                  label="退出"
                  ariaLabel="退出分段练习"
                />
              )}
              headerExtra={(
                <div className="flex items-center gap-3">
                  <span className="text-sm text-[var(--text-secondary)]">
                    已完成 {session.completedQuestionCount}/{session.totalQuestionCount}
                  </span>
                  <label className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)]">
                    后续题量
                    <select
                      aria-label="后续题量"
                      value={session.batchSize}
                      onChange={(event) => {
                        const batchSize = Number(event.target.value);
                        if (batchSize !== 1 && batchSize !== 2 && batchSize !== 3) return;
                        setSession((current) => current ? { ...current, batchSize } : current);
                        void updatePaperPracticeBatchSize(session.sessionId, batchSize).catch(() => {
                          setSession((current) => current ? { ...current, batchSize: session.batchSize } : current);
                        });
                      }}
                      className="h-8 rounded-lg border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-2 text-[var(--text-secondary)]"
                    >
                      <option value={1}>1 题</option>
                      <option value={2}>2 题</option>
                      <option value={3}>3 题</option>
                    </select>
                  </label>
                </div>
              )}
              onSubmit={handleSubmit}
              onSelfAssess={handleSelfAssess}
              onFinish={(results) => { void handleFinish(results); }}
              onQuestionChange={setCurrentQ}
            />
            <div className="absolute right-0 top-0">
              {!draftOpen && <DraftIconButton onClick={() => setDraftOpen(true)} />}
            </div>
          </div>
          {draftOpen && currentQ && (
            <DraftPanel
              questionId={currentQ.n}
              draftKeyPrefix={`paper-practice-${session.sessionId}`}
              onClose={() => setDraftOpen(false)}
            />
          )}
        </div>

        {lastResult && (
          <LastResultNotice result={lastResult} onClose={() => setLastResult(null)} floating />
        )}

        <RunExitGuard
          guardRef={guardRef}
          title="离开分段练习"
          message="已提交的题目会保留，下次从第一道未完成题继续。"
          confirmLabel="确认离开"
          cancelLabel="继续练习"
        />
      </div>
    </div>
  );
}
