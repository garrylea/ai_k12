import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AnswerResultList } from '@/components/business/AnswerResultList';
import { CloseIcon, NextGroupIcon } from '@/components/business/answer/resultNavIcons';
import { QuestionRunner } from '@/components/business/answer/QuestionRunner';
import { RunExitGuard } from '@/components/business/answer/RunExitGuard';
import type { RunnerAnswerRecord, RunnerQuestion } from '@/components/business/answer/types';
import { BackButton, Button, Card, toast } from '@/components/base';
import { CelebrationOverlay } from '@/components/business';
import { DraftIconButton, DraftPanel } from '@/components/business/DraftPanel';
import RecommendFeaturedSetButton from '@/components/business/RecommendFeaturedSetButton';
import type { PracticeQuestion } from '@/components/business/AnswerModal';
import {
  completePaperPractice,
  getPaperPracticeSession,
  getTrainingHint,
  getTrainingExplanations,
  judgeTraining,
  recordPaperPracticeGroup,
  selfAssessTraining,
  updatePaperPracticeBatchSize,
  type PaperPracticeCompletion,
  type PaperPracticeSession,
  type PaperPracticeSummary,
} from '@/services/api';
import { parseSubjectId } from '@/constants';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
import { formatPaperQuestionNo, paperQuestionKey } from '@/utils/questionSource';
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

function BatchRecordNotice({
  recording,
  onRetry,
}: {
  recording: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-[var(--warning)]">本组记录暂未保存</p>
      <Button variant="secondary" size="sm" loading={recording} onClick={onRetry}>
        保存本组记录
      </Button>
    </div>
  );
}

function CompletionSummary({
  summary,
  paperTitle,
}: {
  summary: PaperPracticeSummary;
  paperTitle: string;
}) {
  return (
    <div className="space-y-4 px-5 py-4">
      <div>
        <h2 className="text-xl font-bold text-[var(--text-primary)]">整卷完成</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">{paperTitle}</p>
      </div>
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
    </div>
  );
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
  const [batchQuestions, setBatchQuestions] = useState<RunnerQuestion[]>([]);
  const [explanations, setExplanations] = useState<Record<string, string | null>>({});
  const [approaches, setApproaches] = useState<Record<string, string | null>>({});
  const [completion, setCompletion] = useState<PaperPracticeCompletion | null>(null);
  const [lastResult, setLastResult] = useState<LastAnswerResult | null>(null);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [currentQ, setCurrentQ] = useState<RunnerQuestion | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  // 末题提交后等待判题（本地大模型可能数秒）：等待页是独立视图，草稿面板与入口必须收起
  const [judging, setJudging] = useState(false);
  const [runnerKey, setRunnerKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const [recordingBatch, setRecordingBatch] = useState(false);
  const [recordError, setRecordError] = useState(false);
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
      source: q.source ?? undefined,
    })),
    [session],
  );

  const questionById = useMemo(() => {
    const map = new Map<number, PaperPracticeSession['questions'][number]>();
    for (const q of session?.questions ?? []) map.set(q.questionId, q);
    return map;
  }, [session]);

  const resultQuestions = useMemo<PracticeQuestion[]>(
    () => batchQuestions.map((q, i) => ({
      n: q.n,
      text: q.text,
      material: q.material,
      materialUrl: q.materialUrl,
      materialPosition: q.materialPosition ?? null,
      // 优先卷内题号；没有卷关联时退回本组位次（q.n 是 questionId，不能当题号）
      noLabel: q.questionNo != null
        ? paperQuestionKey(q.questionNo, q.subNo)
        : String(i + 1),
    })),
    [batchQuestions],
  );

  const resultAnswers = useMemo<Record<string, RunnerAnswerRecord & { unscored?: boolean }>>(
    () => Object.fromEntries(
      Object.entries(batchResults ?? {}).map(([n, record]) => [
        n,
        { ...record, unscored: record.method === 'unanswered' },
      ]),
    ),
    [batchResults],
  );

  // 结果页自评的参考答案映射（key = q.n）：判题记录已带出，缺省 null。
  const referenceAnswers = useMemo(
    () => Object.fromEntries(
      Object.entries(batchResults ?? {}).map(([n, r]) => [n, r.referenceAnswer ?? null]),
    ),
    [batchResults],
  );

  const batchQuestionIds = useMemo(
    () => batchQuestions
      .map((q) => Number(q.n))
      .filter((questionId) => Number.isInteger(questionId) && questionId > 0),
    [batchQuestions],
  );

  // 结果页按需生成解析：q.n 就是 String(questionId)。整卷完成后会话 questions 会被清空，
  // 因此再合入本组题单兜底，保证整卷结果页也能按需生成。
  const explanationQuestionIdByN = useMemo<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const q of session?.questions ?? []) map[String(q.questionId)] = q.questionId;
    for (const q of batchQuestions) {
      const questionId = Number(q.n);
      if (Number.isInteger(questionId) && questionId > 0) map[String(questionId)] = questionId;
    }
    return map;
  }, [session, batchQuestions]);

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
    // 作答页挂载不 reset：起始页刚做出的选择应沿用；刷新后 store 为空则重新询问。
    void useJudgeConsentStore.getState().ensure(subjectId);
  }, [load, subjectId]);

  const handleSubmit = useCallback(async (q: RunnerQuestion, answer: string) => {
    const source = questionById.get(Number(q.n));
    if (!source || !session) throw new Error('题目数据异常');
    setLastResult(null);
    const result = await judgeTraining({
      questionId: source.questionId,
      subjectId: session.subjectId,
      studentAnswer: answer,
      source: 'paper_practice',
      judgeConsent: useJudgeConsentStore.getState().consent ?? undefined,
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

  // 结果页统一自评：落库后 patch batchResults（resultAnswers 由它派生），
  // 让结果页即时消除「待自评」并刷新对错状态。
  const handleResultSelfAssess = useCallback(async (n: string, assessment: 'correct' | 'incorrect') => {
    if (!session) throw new Error('会话数据异常');
    await selfAssessTraining({
      questionId: Number(n), subjectId: session.subjectId, assessment,
      source: 'paper_practice', sessionUid: session.sessionUid,
    });
    setBatchResults((prev) => prev ? {
      ...prev,
      [n]: {
        ...prev[n],
        isCorrect: assessment === 'correct',
        method: 'self_assess',
        needsSelfAssess: false,
        selfAssessment: assessment,
      },
    } : prev);
  }, [session]);

  const saveBatchRecord = useCallback(async (batch: RunnerQuestion[]): Promise<boolean> => {
    const questionIds = batch
      .map((q) => Number(q.n))
      .filter((questionId) => Number.isInteger(questionId) && questionId > 0);
    // 没有可上报的题目时视为已保存，避免挡住“继续下一组”。
    if (questionIds.length === 0) return true;
    setRecordingBatch(true);
    setRecordError(false);
    try {
      await recordPaperPracticeGroup(sid, questionIds);
      return true;
    } catch {
      setRecordError(true);
      return false;
    } finally {
      setRecordingBatch(false);
    }
  }, [sid]);

  const handleFinish = useCallback((results: Record<string, RunnerAnswerRecord>) => {
    guardRef.current = false;
    const completedBatch = questions;
    setBatchQuestions(completedBatch);
    setBatchResults(results);
    setLastResult(null);
    setExplanations({});
    setApproaches({});
    setError(null);
    setPhase('batch_result');

    // 只负责渲染结果页与拉解析；保存本组记录、抽下一组/整卷结算一律推迟到
    // 结果页自评完成、学生点“继续下一组”之后（见 advanceAfterResult）。
    // 自评模式下未确认的 default_incorrect 仍属未完成，提前记组会 409 并重抽同组。

    // 结果页先渲染；解析只读库中已有内容，到达后再合并，不能挡住“继续下一组”。
    const wrongQuestionIds: number[] = [];
    for (const q of completedBatch) {
      const record = results[q.n];
      if (!record || record.failed || record.method === 'unanswered') continue;
      // 客观题答错 + 主观题都查一次：主观题做对时后端不生成，但题库可能有已有解析。
      if (!record.isCorrect || record.method === 'self_assess') {
        wrongQuestionIds.push(Number(q.n));
      }
    }
    if (wrongQuestionIds.length > 0) {
      void getTrainingExplanations(wrongQuestionIds)
        .then(({ explanations: fetchedExplanations, approaches: fetchedApproaches }) => {
          const explanationByN: Record<string, string | null> = {};
          const approachByN: Record<string, string | null> = {};
          for (const q of completedBatch) {
            const questionId = Number(q.n);
            if (fetchedExplanations[questionId]) {
              explanationByN[q.n] = fetchedExplanations[questionId];
            }
            if (fetchedApproaches[questionId]) {
              approachByN[q.n] = fetchedApproaches[questionId];
            }
          }
          setExplanations(explanationByN);
          setApproaches(approachByN);
        })
        .catch(() => {
          // 解析拉取失败只影响“查看解析”入口，不影响结果列表与继续作答。
        });
    }
  }, [questions]);

  // 判题失败时“重新作答本组”：不保存记录、不取下一组，原题重新跑一遍。
  const resetBatchForRetry = useCallback(() => {
    guardRef.current = true;
    setBatchResults(null);
    setBatchQuestions([]);
    setExplanations({});
    setApproaches({});
    setLastResult(null);
    setError(null);
    setRecordError(false);
    setRunnerKey((key) => key + 1);
    setPhase('answering');
  }, []);

  // 结果页主操作：自评已确认后保存本组记录 → 抽下一组 / 完成整卷 / 进入下一组。
  const advanceAfterResult = useCallback(async () => {
    if (recordingBatch) return;
    // 必须先保存：服务端要求本组每道题都已确认（主观题未确认视为未完成）。
    const saved = await saveBatchRecord(batchQuestions);
    if (!saved) return; // 留在结果页，BatchRecordNotice 提供重试
    try {
      const next = await getPaperPracticeSession(sid);
      setSession(next);
      if (next.status === 'completed') {
        setCompletion(next.summary ? { completed: true, summary: next.summary } : null);
        setPhase('completed');
      } else if (next.needsCompletion) {
        await runComplete();
      } else {
        resetBatchForRetry();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载下一组失败，请重试');
      // 留在结果页，主按钮显示“重试加载”。
    }
  }, [batchQuestions, recordingBatch, resetBatchForRetry, runComplete, saveBatchRecord, sid]);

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
    if (summary && batchQuestions.length > 0) {
      return (
        <div className="student-theme-container" data-theme="student-day" data-school="junior">
          <AnswerResultList
            questions={resultQuestions}
            answers={resultAnswers}
            initialExplanations={explanations}
            initialApproaches={approaches}
            explanationQuestionIdByN={explanationQuestionIdByN}
            onSelfAssess={handleResultSelfAssess}
            referenceAnswers={referenceAnswers}
            headerExtra={(
              <div>
                <CompletionSummary summary={summary} paperTitle={session?.paperTitle ?? ''} />
                {recordError && (
                  <div className="border-t border-[var(--bg-subtle)] px-5 py-3">
                    <BatchRecordNotice
                      recording={recordingBatch}
                      onRetry={() => void saveBatchRecord(batchQuestions)}
                    />
                  </div>
                )}
                {completion?.pointsAwardFailed && (
                  <div className="flex items-center justify-between gap-3 border-t border-[var(--bg-subtle)] px-5 py-3">
                    <p className="text-sm text-[var(--text-secondary)]">
                      整卷已完成，积分暂未到账。
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={completing}
                      onClick={() => void runComplete()}
                    >
                      重试发分
                    </Button>
                  </div>
                )}
              </div>
            )}
            footerExtra={(
              <div data-testid="paper-practice-featured-slot">
                <RecommendFeaturedSetButton questionIds={batchQuestionIds} iconOnly />
              </div>
            )}
            onClose={exitToList}
            primaryLabel="返回试卷列表"
          />
          <CelebrationOverlay {...celebrationProps} />
        </div>
      );
    }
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
    if (batchQuestions.length === 0) {
      return (
        <div className="student-theme-container" data-theme="student-day" data-school="junior">
          <div className="flex h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] px-4">
            <p className="text-sm text-[var(--error)]">{error ?? '本组结果加载失败，请重试'}</p>
            <div className="flex gap-3">
              <Button variant="secondary" onClick={exitToList}>今天到这里</Button>
              <Button variant="primary" loading={completing} onClick={() => void load()}>
                重试
              </Button>
            </div>
          </div>
        </div>
      );
    }

    const records = Object.values(batchResults ?? {});
    const hasFailed = records.some((r) => r.failed);
    const pendingSelfAssessCount = records.filter((r) => r.needsSelfAssess === true).length;
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <AnswerResultList
          questions={resultQuestions}
          answers={resultAnswers}
          initialExplanations={explanations}
          initialApproaches={approaches}
          explanationQuestionIdByN={explanationQuestionIdByN}
          onSelfAssess={handleResultSelfAssess}
          referenceAnswers={referenceAnswers}
          headerExtra={
            error || hasFailed || recordError || pendingSelfAssessCount > 0 ? (
              <div className="space-y-2 px-5 py-3 text-sm">
                {recordError && (
                  <BatchRecordNotice
                    recording={recordingBatch}
                    onRetry={() => void saveBatchRecord(batchQuestions)}
                  />
                )}
                {pendingSelfAssessCount > 0 && (
                  <p className="text-[var(--warning)]">
                    还有 {pendingSelfAssessCount} 题未自评，完成后才能继续
                  </p>
                )}
                {error && <p className="text-[var(--error)]">{error}</p>}
                {hasFailed && (
                  <p className="text-[var(--text-secondary)]">
                    有题目未完成判定，请重新作答本组。
                  </p>
                )}
              </div>
            ) : undefined
          }
          footerExtra={(
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label="今天到这里"
                title="今天到这里"
                onClick={exitToList}
                className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-[var(--bg-subtle)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)]"
              >
                <CloseIcon />
              </button>
              <div data-testid="paper-practice-featured-slot">
                <RecommendFeaturedSetButton questionIds={batchQuestionIds} iconOnly />
              </div>
            </div>
          )}
          onClose={() => {
            if (error) {
              void advanceAfterResult();
              return;
            }
            if (pendingSelfAssessCount > 0) {
              toast('info', '请先完成本组自评');
              return;
            }
            if (hasFailed) {
              resetBatchForRetry();
              return;
            }
            void advanceAfterResult();
          }}
          primaryLabel={error ? '重试加载' : hasFailed ? '重新作答本组' : '继续下一组'}
          primaryIcon={error || hasFailed ? undefined : <NextGroupIcon />}
          primaryIconOnly={!error && !hasFailed}
        />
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
              deferSelfAssess  // 训练轨统一在结果页自评（不在答题区内联自评）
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
              onJudgingChange={setJudging}
            />
            <div className="absolute right-0 top-0">
              {!judging && !draftOpen && <DraftIconButton onClick={() => setDraftOpen(true)} />}
            </div>
          </div>
          {!judging && draftOpen && currentQ && (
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
