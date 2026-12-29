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
  ApiError,
  completePaperPractice,
  getPaperPracticeSession,
  getTrainingHint,
  getTrainingExplanations,
  judgeTraining,
  recordPaperPracticeGroup,
  selfAssessTraining,
  startPaperPracticeGroup,
  updatePaperPracticeBatchSize,
  type PaperPracticeCompletion,
  type PaperPracticeGroupResult,
  type PaperPracticeQuestion,
  type PaperPracticeSession,
  type PaperPracticeSummary,
} from '@/services/api';
import { parseSubjectId } from '@/constants';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
import { formatPaperQuestionNo, paperQuestionKey } from '@/utils/questionSource';
import { normalizeOptions } from './normalizeOptions';
import { usePointsFeedback } from './points-feedback';

type Phase = 'loading' | 'pre_start' | 'answering' | 'batch_result' | 'completed' | 'error';

interface DeadlineAnchor {
  deadlineAtMs: number;
  /** 服务端时钟 - 浏览器时钟；按会话响应重算，避免本机时钟偏差影响倒计时。 */
  clockOffsetMs: number;
}

function remainingFromDeadline(anchor: DeadlineAnchor): number {
  return Math.max(0, Math.ceil((anchor.deadlineAtMs - (Date.now() + anchor.clockOffsetMs)) / 1000));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function runnerQuestionOf(q: PaperPracticeQuestion): RunnerQuestion {
  return {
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
  };
}

function runnerRecordOf(
  record: NonNullable<PaperPracticeSession['activeRecords']>[number],
): RunnerAnswerRecord {
  return {
    isCorrect: record.isCorrect,
    method: record.method,
    studentAnswer: record.studentAnswer,
    referenceAnswer: record.referenceAnswer,
    analysis: record.analysis,
    needsSelfAssess: record.needsSelfAssess,
    selfAssessment: record.selfAssessment,
  };
}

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

function questionIdsOf(batch: RunnerQuestion[]): number[] {
  return batch
    .map((q) => Number(q.n))
    .filter((questionId) => Number.isInteger(questionId) && questionId > 0);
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
  const [groupDurationInput, setGroupDurationInput] = useState('5');
  const [startingGroup, setStartingGroup] = useState(false);
  const [groupStartError, setGroupStartError] = useState<string | null>(null);
  const [groupTimedOut, setGroupTimedOut] = useState(false);
  const [deadlineAnchor, setDeadlineAnchor] = useState<DeadlineAnchor | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [expiredFinalizing, setExpiredFinalizing] = useState(false);
  const [timeoutError, setTimeoutError] = useState<string | null>(null);
  const guardRef = useRef(true);
  const bootRef = useRef(false);
  const expiredRef = useRef(false);
  const finalizingRef = useRef(false);
  const { award, celebrationProps } = usePointsFeedback();

  const questions = useMemo<RunnerQuestion[]>(
    () => (session?.questions ?? []).map(runnerQuestionOf),
    [session],
  );

  const restoredInitialResults = useMemo<Record<string, RunnerAnswerRecord> | undefined>(() => {
    const records = session?.activeRecords ?? [];
    if (records.length === 0) return undefined;
    const map: Record<string, RunnerAnswerRecord> = {};
    for (const record of records) map[String(record.questionId)] = runnerRecordOf(record);
    return map;
  }, [session]);

  const restoredInitialAnswers = useMemo<Record<string, string> | undefined>(() => {
    const records = session?.activeRecords ?? [];
    const map: Record<string, string> = {};
    for (const record of records) {
      if (record.studentAnswer) map[String(record.questionId)] = record.studentAnswer;
    }
    return Object.keys(map).length > 0 ? map : undefined;
  }, [session]);

  const restoredStartIndex = useMemo(() => {
    const records = new Set((session?.activeRecords ?? []).map((record) => record.questionId));
    const index = (session?.questions ?? []).findIndex((q) => !records.has(q.questionId));
    return index < 0 ? 0 : index;
  }, [session]);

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

  // 结果页先渲染；解析只读库中已有内容，到达后再合并，不能挡住“继续下一组”。
  // 所有题都显示查看解析：题库已有思路/解析的题全部预取，否则答对题会被误判成无解析。
  const prefetchSolutions = useCallback((batch: RunnerQuestion[]) => {
    const questionIds = batch
      .map((q) => Number(q.n))
      .filter((questionId) => Number.isInteger(questionId) && questionId > 0);
    if (questionIds.length === 0) return;
    void getTrainingExplanations(questionIds)
      .then(({ explanations: fetchedExplanations, approaches: fetchedApproaches }) => {
        const explanationByN: Record<string, string | null> = {};
        const approachByN: Record<string, string | null> = {};
        for (const q of batch) {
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
  }, []);

  const applyGroupResult = useCallback((groupResult: PaperPracticeGroupResult) => {
    guardRef.current = false;
    finalizingRef.current = false;
    setExpiredFinalizing(false);
    setTimeoutError(null);
    const completedBatch = groupResult.questions.map(runnerQuestionOf);
    const results: Record<string, RunnerAnswerRecord> = {};
    for (const record of groupResult.records) {
      results[String(record.questionId)] = runnerRecordOf(record);
    }
    setBatchQuestions(completedBatch);
    setBatchResults(results);
    setExplanations({});
    setApproaches({});
    setError(null);
    setRecordError(false);
    setGroupTimedOut(groupResult.timedOut);
    setDeadlineAnchor(null);
    setRemainingSeconds(null);
    setPhase('batch_result');
    prefetchSolutions(completedBatch);
  }, [prefetchSolutions]);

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

  const applySession = useCallback((next: PaperPracticeSession) => {
    setSession(next);
    setRunnerKey((key) => key + 1);
    setGroupTimedOut(false);
    setTimeoutError(null);
    setExpiredFinalizing(false);
    finalizingRef.current = false;
    expiredRef.current = false;
    if (next.status === 'completed') {
      setCompletion(next.summary ? { completed: true, summary: next.summary } : null);
      setPhase('completed');
      return;
    }
    if (next.groupResult) {
      applyGroupResult(next.groupResult);
      return;
    }
    if (next.needsCompletion) {
      void runComplete();
      return;
    }
    if (next.activeGroup) {
      const deadlineAtMs = Date.parse(next.activeGroup.deadlineAt);
      const anchor: DeadlineAnchor = {
        deadlineAtMs: Number.isFinite(deadlineAtMs)
          ? deadlineAtMs
          : Date.now() + next.activeGroup.remainingSeconds * 1000,
        clockOffsetMs: Number.isFinite(deadlineAtMs)
          ? (deadlineAtMs - next.activeGroup.remainingSeconds * 1000) - Date.now()
          : 0,
      };
      setDeadlineAnchor(anchor);
      setRemainingSeconds(remainingFromDeadline(anchor));
      setGroupStartError(null);
      guardRef.current = true;
      setPhase('answering');
      return;
    }
    setDeadlineAnchor(null);
    setRemainingSeconds(null);
    setGroupDurationInput(String(next.defaultDurationMinutes ?? 5));
    setGroupStartError(null);
    guardRef.current = true;
    setPhase('pre_start');
  }, [applyGroupResult, runComplete]);

  const load = useCallback(async () => {
    setPhase('loading');
    setError(null);
    try {
      const next = await getPaperPracticeSession(sid);
      applySession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载分段练习失败');
      setPhase('error');
    }
  }, [applySession, sid]);

  const finalizeExpiredGroup = useCallback(async () => {
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    expiredRef.current = true;
    setExpiredFinalizing(true);
    setTimeoutError(null);
    try {
      const next = await getPaperPracticeSession(sid);
      if (next.groupResult) {
        applyGroupResult(next.groupResult);
      } else {
        applySession(next);
      }
    } catch (err) {
      finalizingRef.current = false;
      setExpiredFinalizing(false);
      setTimeoutError(err instanceof Error ? err.message : '本组交卷失败，请重试');
    }
  }, [applyGroupResult, applySession, sid]);

  // 本组倒计时：按服务端截止时间反推；离开页面/隐藏标签页不暂停（服务端 deadline 权威）。
  useEffect(() => {
    if (phase !== 'answering' || deadlineAnchor == null) return;
    const tick = () => {
      const left = remainingFromDeadline(deadlineAnchor);
      setRemainingSeconds(left);
      if (left <= 0 && !expiredRef.current) {
        expiredRef.current = true;
        void finalizeExpiredGroup();
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    window.addEventListener('pageshow', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
      window.removeEventListener('pageshow', tick);
    };
  }, [phase, deadlineAnchor, finalizeExpiredGroup]);

  useEffect(() => {
    if (bootRef.current) return;
    bootRef.current = true;
    void load();
    // 作答页挂载不 reset：起始页刚做出的选择应沿用；刷新后 store 为空则重新询问。
    void useJudgeConsentStore.getState().ensure(subjectId);
  }, [load, subjectId]);

  const handleStartGroup = useCallback(async () => {
    if (startingGroup) return;
    const minutes = Number(groupDurationInput);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 300) {
      setGroupStartError('请输入 1–300 的整数分钟');
      return;
    }
    setStartingGroup(true);
    setGroupStartError(null);
    try {
      const next = await startPaperPracticeGroup(sid, minutes);
      applySession(next);
    } catch (err) {
      setGroupStartError(err instanceof Error ? err.message : '开始本组失败，请重试');
    } finally {
      setStartingGroup(false);
    }
  }, [applySession, groupDurationInput, sid, startingGroup]);

  const handleSubmit = useCallback(async (q: RunnerQuestion, answer: string) => {
    const source = questionById.get(Number(q.n));
    if (!source || !session) throw new Error('题目数据异常');
    try {
      return await judgeTraining({
        questionId: source.questionId,
        subjectId: session.subjectId,
        studentAnswer: answer,
        source: 'paper_practice',
        judgeConsent: useJudgeConsentStore.getState().consent ?? undefined,
        sessionUid: session.sessionUid,
        questionOrder: source.questionNo,
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === 4102) {
        void finalizeExpiredGroup();
      }
      throw err;
    }
  }, [finalizeExpiredGroup, questionById, session]);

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
    const questionIds = questionIdsOf(batch);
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
    // 超时已由服务端收口：本地判题可能因 4102 失败并触发 onFinish，不能覆盖超时结果页。
    if (expiredRef.current) return;
    guardRef.current = false;
    const completedBatch = questions;
    setBatchQuestions(completedBatch);
    setBatchResults(results);
    setExplanations({});
    setApproaches({});
    setError(null);
    setGroupTimedOut(false);
    setDeadlineAnchor(null);
    setRemainingSeconds(null);
    setPhase('batch_result');

    // 只负责渲染结果页与拉解析；保存本组记录、抽下一组/整卷结算一律推迟到
    // 结果页自评完成、学生点“继续下一组”之后（见 advanceAfterResult）。
    // 自评模式下未确认的 default_incorrect 仍属未完成，提前记组会 409 并重抽同组。
    prefetchSolutions(completedBatch);
  }, [prefetchSolutions, questions]);

  // 判题失败时“重新作答本组”：不保存记录、不取下一组，原题重新跑一遍。
  const resetBatchForRetry = useCallback(() => {
    guardRef.current = true;
    setBatchResults(null);
    setBatchQuestions([]);
    setExplanations({});
    setApproaches({});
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
      applySession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载下一组失败，请重试');
      // 留在结果页，主按钮显示“重试加载”。
    }
  }, [applySession, batchQuestions, recordingBatch, saveBatchRecord, sid]);

  const exitToList = () => {
    guardRef.current = false;
    // 结果页直接点“今天到这里”/返回：也要把刚做完的这一组写进练习记录，
    // 不能只在“继续下一组”时才保存。自评未确认或有题判题失败的本组不算完成，跳过。
    if (phase === 'batch_result' && batchQuestions.length > 0) {
      const records = Object.values(batchResults ?? {});
      const canSave = !records.some((r) => r.failed || r.needsSelfAssess === true);
      const questionIds = questionIdsOf(batchQuestions);
      if (canSave && questionIds.length > 0) {
        void recordPaperPracticeGroup(sid, questionIds).catch(() => {
          // 退出时保存失败不阻断离开；下次进入会话由服务端补齐批次记录。
        });
      }
    }
    navigate(`/student/training/exam?subjectId=${subjectId}`);
  };

  const changeBatchSize = useCallback((batchSize: 1 | 2 | 3) => {
    if (!session) return;
    const previous = session.batchSize;
    setSession((current) => current ? { ...current, batchSize } : current);
    void updatePaperPracticeBatchSize(session.sessionId, batchSize)
      .then((next) => {
        if (phase === 'pre_start') {
          setSession((current) => current ? {
            ...current,
            batchSize: next.batchSize,
            questions: next.questions,
            defaultDurationMinutes: next.defaultDurationMinutes,
            completedQuestionCount: next.completedQuestionCount,
            totalQuestionCount: next.totalQuestionCount,
          } : current);
          if (next.defaultDurationMinutes != null) {
            setGroupDurationInput(String(next.defaultDurationMinutes));
          }
        }
      })
      .catch(() => {
        setSession((current) => current ? { ...current, batchSize: previous } : current);
      });
  }, [phase, session]);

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
            primaryIcon={<CloseIcon />}
            primaryIconOnly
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
              <button
                type="button"
                aria-label="返回试卷列表"
                title="返回试卷列表"
                onClick={exitToList}
                className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)]"
              >
                <CloseIcon />
              </button>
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
            error || hasFailed || recordError || pendingSelfAssessCount > 0 || groupTimedOut ? (
              <div className="space-y-2 px-5 py-3 text-sm">
                {groupTimedOut && (
                  <p className="text-[var(--warning)]">本组时间到，已自动交卷</p>
                )}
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

  if (phase === 'pre_start') {
    const nos = [...new Set(questions.map((q) => q.questionNo).filter((no): no is number => no != null))];
    const rangeLabel = nos.length === 0
      ? '分段练习'
      : nos.length === 1
        ? `第 ${nos[0]} 题`
        : `第 ${nos[0]}–${nos[nos.length - 1]} 题`;
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="relative flex h-screen flex-col bg-[var(--bg-page)] p-4 text-[var(--text-primary)] sm:p-6">
          <div className="mb-4 flex shrink-0 items-center justify-between gap-3">
            <BackButton
              to={`/student/training/exam?subjectId=${subjectId}`}
              label="退出"
              ariaLabel="退出分段练习"
            />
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
                    changeBatchSize(batchSize);
                  }}
                  className="h-8 rounded-lg border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-2 text-[var(--text-secondary)]"
                >
                  <option value={1}>1 题</option>
                  <option value={2}>2 题</option>
                  <option value={3}>3 题</option>
                </select>
              </label>
            </div>
          </div>
          <div className="flex flex-1 items-center justify-center">
            <Card className="w-full max-w-lg space-y-5">
              <div>
                <h1 className="text-xl font-bold text-[var(--text-primary)]">{rangeLabel}</h1>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">{session.paperTitle}</p>
              </div>
              <div>
                <label
                  htmlFor="paper-practice-group-duration"
                  className="text-xs font-medium text-[var(--text-secondary)]"
                >
                  本组限时
                </label>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    id="paper-practice-group-duration"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={300}
                    value={groupDurationInput}
                    onChange={(event) => setGroupDurationInput(event.target.value)}
                    className="h-10 w-28 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]"
                  />
                  <span className="text-sm text-[var(--text-secondary)]">分钟</span>
                </div>
              </div>
              {groupStartError && <p className="text-sm text-[var(--error)]">{groupStartError}</p>}
              <div className="flex justify-end">
                <Button variant="primary" size="md" loading={startingGroup} onClick={() => void handleStartGroup()}>
                  开始答题
                </Button>
              </div>
            </Card>
          </div>
        </div>
      </div>
    );
  }

  const remaining = remainingSeconds ?? 0;

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="relative flex h-screen flex-col bg-[var(--bg-page)] p-4 text-[var(--text-primary)] sm:p-6">
        <div className="flex min-h-0 flex-1">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <QuestionRunner
              key={`${session.sessionId}-${runnerKey}`}
              questions={questions}
              startIndex={restoredStartIndex}
              initialAnswers={restoredInitialAnswers}
              initialResults={restoredInitialResults}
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
                        changeBatchSize(batchSize);
                      }}
                      className="h-8 rounded-lg border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-2 text-[var(--text-secondary)]"
                    >
                      <option value={1}>1 题</option>
                      <option value={2}>2 题</option>
                      <option value={3}>3 题</option>
                    </select>
                  </label>
                  <span
                    className="font-mono text-2xl font-bold tabular-nums"
                    style={{ color: remaining < 300 ? 'var(--error)' : 'var(--text-primary)' }}
                    aria-label="本组剩余时间"
                  >
                    {pad2(Math.floor(remaining / 60))}:{pad2(remaining % 60)}
                  </span>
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

        {(expiredFinalizing || timeoutError || (remainingSeconds != null && remainingSeconds <= 0)) && (
          <div
            className="fixed inset-0 z-[55] flex items-center justify-center bg-[var(--bg-page)]/95"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col items-center gap-3 text-center">
              {timeoutError ? (
                <>
                  <p className="text-sm text-[var(--error)]">{timeoutError}</p>
                  <Button
                    variant="primary"
                    size="md"
                    onClick={() => {
                      finalizingRef.current = false;
                      expiredRef.current = true;
                      void finalizeExpiredGroup();
                    }}
                  >
                    重试
                  </Button>
                </>
              ) : (
                <>
                  {SPINNER}
                  <p className="text-base font-semibold text-[var(--text-primary)]">本组时间到，正在交卷</p>
                  <p className="text-sm text-[var(--text-secondary)]">正在保存已提交的答案，请稍候</p>
                </>
              )}
            </div>
          </div>
        )}

        <RunExitGuard
          guardRef={guardRef}
          title="离开分段练习"
          message="离开后本组计时不会暂停，可回来继续本组作答。"
          confirmLabel="确认离开"
          cancelLabel="继续练习"
        />
      </div>
    </div>
  );
}
