import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { QuestionRunner } from '@/components/business/answer/QuestionRunner';
import type { RunnerAnswerRecord, RunnerQuestion } from '@/components/business/answer/types';
import { AnswerResultList } from '@/components/business/AnswerResultList';
import { CloseIcon, NextGroupIcon } from '@/components/business/answer/resultNavIcons';
import { RemediationOfferCard } from '@/components/business/RemediationOfferCard';
import { DiscussDrawer, DiscussIconButton } from '@/components/business/DiscussDrawer';
import { DraftPanel, DraftIconButton } from '@/components/business/DraftPanel';
import { RunExitGuard } from '@/components/business/answer/RunExitGuard';
import { PrintIconButton } from '@/components/business/print/PrintIconButton';
import { PrintPreview } from '@/components/business/print/PrintPreview';
import { Modal } from '@/components/base';
import { CelebrationOverlay } from '@/components/business';
import RecommendFeaturedSetButton from '@/components/business/RecommendFeaturedSetButton';
import type { PracticeQuestion } from '@/components/business/AnswerModal';
import {
  completeSpecialSession,
  getTrainingExplanations,
  getTrainingHint,
  judgeTraining,
  markTrainingHidden,
  selfAssessTraining,
  type TargetedPracticeQuestion,
} from '@/services/api';
import { toast } from '@/components/base/Toast';
import { normalizeOptions } from './normalizeOptions';
import { composeDiscussQuestionText } from './discussQuestionText';
import { parseRunHandoff, parseGroupSize, type RunGroupSize } from './run-handoff';
import { useSessionPointsCompletion } from './session-completion';
import { newSessionUid } from '@/utils/sessionUid';
import { SessionPointsRetryNotice } from './SessionPointsRetryNotice';
import { getTrainingSubject, parseSubjectId, subjectName } from '@/constants';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/** 配置页写入的题单键：本轮作答期间保留（刷新续答），完成/退出/离开时清空。 */
const SESSION_KEY = 'training:targeted';
/** 本轮作答进度（当前题/作答/判题结果/分组进度/hints）：随题单键一起清理。 */
const PROGRESS_KEY = 'training:targeted:progress';

type Phase = 'answering' | 'group_result' | 'result';

interface TargetedRunProgress {
  /** 与 handoff.sessionUid 绑定，防止旧题单的进度串到新一轮 */
  uid: string;
  /** 当前题在整条题单里的 0-based 下标（分组模式下 = groupStart + 组内下标） */
  currentIndex: number;
  answers: Record<string, string>;
  results: Record<string, RunnerAnswerRecord>;
  groupStart: number;
  chunkSize: number;
  nextChunkSize: RunGroupSize;
  groupAccum: Record<string, RunnerAnswerRecord>;
  phase: 'answering' | 'group_result';
  groupResult: { start: number; end: number; answers: Record<string, RunnerAnswerRecord> } | null;
  hints: Record<string, string>;
}

interface ParsedRunProgress extends Omit<TargetedRunProgress, 'nextChunkSize'> {
  nextChunkSize: RunGroupSize | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function parseStringMap(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof val === 'string') out[key] = val;
  }
  return out;
}

function parseAnswerMap(value: unknown): Record<string, RunnerAnswerRecord> {
  if (!isPlainObject(value)) return {};
  const out: Record<string, RunnerAnswerRecord> = {};
  for (const [key, val] of Object.entries(value)) {
    if (
      isPlainObject(val)
      && typeof val.isCorrect === 'boolean'
      && typeof val.method === 'string'
      && typeof val.studentAnswer === 'string'
    ) {
      out[key] = val as unknown as RunnerAnswerRecord;
    }
  }
  return out;
}

function parseProgress(raw: string | null, uid: string): ParsedRunProgress | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isPlainObject(value) || value.uid !== uid) return null;
    if (
      typeof value.currentIndex !== 'number'
      || !Number.isInteger(value.currentIndex)
      || value.currentIndex < 0
    ) return null;
    let groupResult: TargetedRunProgress['groupResult'] = null;
    const rawResult = value.groupResult;
    if (
      isPlainObject(rawResult)
      && typeof rawResult.start === 'number' && Number.isInteger(rawResult.start)
      && typeof rawResult.end === 'number' && Number.isInteger(rawResult.end)
      && rawResult.start >= 0 && rawResult.end > rawResult.start
    ) {
      groupResult = {
        start: rawResult.start,
        end: rawResult.end,
        answers: parseAnswerMap(rawResult.answers),
      };
    }
    const groupStart = typeof value.groupStart === 'number'
      && Number.isInteger(value.groupStart) && value.groupStart >= 0
      ? value.groupStart : 0;
    const chunkSize = typeof value.chunkSize === 'number'
      && Number.isInteger(value.chunkSize) && value.chunkSize > 0
      ? value.chunkSize : 0;
    return {
      uid,
      currentIndex: value.currentIndex,
      answers: parseStringMap(value.answers),
      results: parseAnswerMap(value.results),
      groupStart,
      chunkSize,
      nextChunkSize: parseGroupSize(value.nextChunkSize),
      groupAccum: parseAnswerMap(value.groupAccum),
      phase: value.phase === 'group_result' ? 'group_result' : 'answering',
      groupResult,
      hints: parseStringMap(value.hints),
    };
  } catch {
    return null;
  }
}

export default function TargetedRunPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const subjectId = parseSubjectId(searchParams.get('subjectId'));
  const subjectQuery = `?subjectId=${subjectId}`;
  /**
   * 练习记录详情页 / 精选题单 Tab 发起的练习带 `returnTo`。只放行两个固定落点：
   * `/student/featured-sets`，以及**固定形状**的练习记录详情路径
   * （`/student/practice-history/{exam|special}/{数字}`）。不用前缀判断——前缀判断会放过
   * `/student/practice-history/../../admin/x` 这类穿越路径。其它值退回专项配置页。
   */
  const returnToRaw = searchParams.get('returnTo');
  const exitTarget =
    returnToRaw === '/student/featured-sets'
      || (returnToRaw && /^\/student\/practice-history\/(exam|special)\/\d+$/.test(returnToRaw))
      ? returnToRaw
      : `/student/training/targeted${subjectQuery}`;
  /** 仅数学显示补偿套题，读学科配置（后端 remediation 也只认 math_targeted 会话）。 */
  const remediationSupported = getTrainingSubject(subjectId)?.supportsRemediation === true;

  const [phase, setPhase] = useState<Phase>('answering');
  // 按题型分组作答（Task 10）：groupSize 只对 similar 模式生效；缺省/非法 = 旧行为（整条一次做完）。
  const [grouped, setGrouped] = useState(false);
  const [groupStart, setGroupStart] = useState(0);
  const [currentChunkSize, setCurrentChunkSize] = useState(0);
  const [nextChunkSize, setNextChunkSize] = useState<RunGroupSize>(3);
  // 已完成分组的累计作答结果（key = q.n），最后一组收尾时与当前组结果合并
  const [groupAccum, setGroupAccum] = useState<Record<string, RunnerAnswerRecord>>({});
  // 组结果页锚定的区间与当前组作答（start/end 是题单 0-based 切片）
  const [groupResult, setGroupResult] = useState<{
    start: number; end: number; answers: Record<string, RunnerAnswerRecord>;
  } | null>(null);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [finalResults, setFinalResults] = useState<Record<string, RunnerAnswerRecord> | null>(null);
  // 「讲一讲」抽屉：打开时锚定当时题面（DiscussDrawer training 模式只需题面文本）
  const [discussQ, setDiscussQ] = useState<RunnerQuestion | null>(null);
  // 页面级草稿抽屉：始终可见图标，切题即清空（草稿不保存）；currentQ 由 QuestionRunner.onQuestionChange 喂
  const [draftOpen, setDraftOpen] = useState(false);
  // 末题提交后等待判题（本地大模型可能数秒）：等待页是独立视图，草稿面板与入口必须收起
  const [judging, setJudging] = useState(false);
  // 打印预览：答题态与结果态共用同一个入口
  const [printOpen, setPrintOpen] = useState(false);
  const [currentQ, setCurrentQ] = useState<RunnerQuestion | null>(null);
  // 退出确认（X 按钮）：answered 由 QuestionRunner 传出
  const [exitConfirm, setExitConfirm] = useState<{ open: boolean; answered: number }>({ open: false, answered: 0 });
  // 「不再展示」确认 Modal：open 时锚定当前题 questionId
  const [markConfirm, setMarkConfirm] = useState<{ open: boolean; questionId: number | null }>(
    { open: false, questionId: null },
  );
  const [marking, setMarking] = useState(false);
  // 结果页错题思路/解析：末题后批量只读题库（key = q.n）；null = 题库暂无
  const [explanations, setExplanations] = useState<Record<string, string | null>>({});
  const [approaches, setApproaches] = useState<Record<string, string | null>>({});
  // X 确认后放行导航（同步置 ref.current=false 再 navigate，绕开 RunExitGuard 二次拦截——ref 是同步生效的）
  const guardRef = useRef(true);
  // 题单占位行只在本次会话第一次判题时发送（长题单不能每题都重写 N 行占位）
  const plannedSentRef = useRef(false);
  // null = mount 读取中（本页无异步请求，仅同步解析 sessionStorage 后立即落值）
  const [entries, setEntries] = useState<TargetedPracticeQuestion[] | null>(null);
  // 配置页交接来的会话 id：收尾发分的唯一凭据；null = 会话 INSERT 降级（不发分）
  const [sessionId, setSessionId] = useState<number | null>(null);
  // 三种模式共用一个页面：similar（等同普通专项，带会话发分）/ redo（单题、写记录但不发分）
  // / featured（精选题单：sessionId 恒 null 不发分，sessionUid 用服务端生成的那个）
  const [mode, setMode] = useState<'similar' | 'redo' | 'featured'>('similar');
  // 交接体里的标题（练习记录详情页会写；配置页老入口没有 → 用默认标题）
  const [runTitle, setRunTitle] = useState<string | null>(null);
  // 作答历史（2026-11-01）：本次练习 UUID，判题时带上 → 后端写 special_answer_records。
  // featured 必须在 mount effect 里覆盖成服务端 open 端点生成的 uid（见下），绝不能自备。
  const [sessionUid, setSessionUid] = useState(() => newSessionUid());

  // 完成发分（乙类会话页唯一入口）：末题收尾时调 complete；失败可重试
  // redo 的 sessionId 恒为 null → hook 内部直接跳过，不发分、不报错
  const { complete: completeSession, retry, needsRetry, unrecoverable, retrying, celebrationProps } =
    useSessionPointsCompletion(
      sessionId,
      runTitle ?? `${subjectName(subjectId)}专项 · ${entries?.length ?? 0} 题`,
    );

  // StrictMode 下 effect 会跑两次：ref 守卫保证交接体只解析一次。
  const bootstrappedRef = useRef(false);
  // 刷新续答：QuestionRunner 挂载时的起始题位（组内 0-based）与已答快照（仅首挂生效）
  const [initialLocalIndex, setInitialLocalIndex] = useState(0);
  const [runnerRestore, setRunnerRestore] = useState<{
    answers: Record<string, string>;
    results: Record<string, RunnerAnswerRecord>;
  } | null>(null);
  // 续答进度对象（与 sessionUid 绑定）与写开关：离开/完成后置 null 并停写
  const progressRef = useRef<TargetedRunProgress | null>(null);
  const persistEnabledRef = useRef(false);
  // 组结果页解析预取去重键（刷新恢复组结果页时补拉一次）
  const groupExplanationKeyRef = useRef<string | null>(null);

  const writeProgress = useCallback(() => {
    if (!persistEnabledRef.current) return;
    const p = progressRef.current;
    if (!p) return;
    try {
      sessionStorage.setItem(PROGRESS_KEY, JSON.stringify(p));
    } catch {
      // 存储不可用只影响刷新续答，不阻断作答
    }
  }, []);

  const clearRunStorage = useCallback(() => {
    persistEnabledRef.current = false;
    progressRef.current = null;
    try {
      sessionStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(PROGRESS_KEY);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (bootstrappedRef.current) return;
    bootstrappedRef.current = true;

    // 交接体是 { sessionId, questions, title?, mode?, sessionUid? }；形状不对/解析失败一律视为空题单
    const handoff = parseRunHandoff<TargetedPracticeQuestion>(sessionStorage.getItem(SESSION_KEY));
    if (!handoff) {
      try {
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(PROGRESS_KEY);
      } catch {
        // ignore
      }
    }
    const qs = handoff?.questions ?? [];
    setEntries(qs);
    setSessionId(handoff?.sessionId ?? null);
    setMode(handoff?.mode ?? 'similar');
    setRunTitle(handoff?.title ?? null);
    // 按题型分组：只有 similar 模式认 groupSize；旧入口不写它 → 整条一次做完（无分组 UI）。
    const gs = parseGroupSize(handoff?.groupSize);
    const isGrouped = (handoff?.mode ?? 'similar') === 'similar' && gs != null;
    setGrouped(isGrouped);
    const defaultNext: RunGroupSize = gs ?? 'all';
    const defaultChunk = isGrouped
      ? (typeof gs === 'number' ? Math.min(gs, qs.length) : qs.length)
      : qs.length;
    setNextChunkSize(defaultNext);
    setCurrentChunkSize(defaultChunk);

    // featured 的 uid 来自服务端（openFeaturedSet），原样沿用；普通/重做入口不带这个字段，
    // 生成后写回交接体——刷新后同一轮判题/自评/收尾仍归同一个会话 uid。
    const uid = handoff?.sessionUid ?? newSessionUid();
    if (handoff) {
      setSessionUid(uid);
      if (!handoff.sessionUid) {
        try {
          sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...handoff, sessionUid: uid }));
        } catch {
          // ignore
        }
      }
    }

    const restored = handoff && qs.length > 0
      ? parseProgress(sessionStorage.getItem(PROGRESS_KEY), uid)
      : null;
    if (handoff && qs.length > 0) {
      let groupStartVal = 0;
      let chunkVal = defaultChunk;
      let nextVal: RunGroupSize = defaultNext;
      let currentIdx = restored ? Math.min(restored.currentIndex, qs.length - 1) : 0;
      let phaseVal: 'answering' | 'group_result' = 'answering';
      let groupResultVal: TargetedRunProgress['groupResult'] = null;

      if (isGrouped && restored && restored.groupStart < qs.length) {
        groupStartVal = restored.groupStart;
        const remaining = qs.length - groupStartVal;
        const savedChunk = restored.chunkSize > 0 ? restored.chunkSize : defaultChunk;
        chunkVal = Math.min(savedChunk, remaining);
        if (restored.nextChunkSize != null) nextVal = restored.nextChunkSize;
        if (
          restored.phase === 'group_result'
          && restored.groupResult
          && restored.groupResult.start === groupStartVal
          && restored.groupResult.end > groupStartVal
          && restored.groupResult.end <= qs.length
        ) {
          groupResultVal = restored.groupResult;
          phaseVal = 'group_result';
        }
      }
      if (currentIdx < groupStartVal || currentIdx >= groupStartVal + chunkVal) {
        currentIdx = groupStartVal;
      }

      setGroupStart(groupStartVal);
      setCurrentChunkSize(chunkVal);
      setNextChunkSize(nextVal);
      if (restored) {
        setGroupAccum(restored.groupAccum);
        setHints(restored.hints);
        setRunnerRestore({ answers: restored.answers, results: restored.results });
      }
      if (groupResultVal) {
        setGroupResult(groupResultVal);
        setPhase('group_result');
        setInitialLocalIndex(0);
      } else {
        setInitialLocalIndex(isGrouped ? currentIdx - groupStartVal : currentIdx);
      }
      progressRef.current = {
        uid,
        currentIndex: groupResultVal ? groupResultVal.end : currentIdx,
        answers: restored?.answers ?? {},
        results: restored?.results ?? {},
        groupStart: groupStartVal,
        chunkSize: chunkVal,
        nextChunkSize: nextVal,
        groupAccum: restored?.groupAccum ?? {},
        phase: phaseVal,
        groupResult: groupResultVal,
        hints: restored?.hints ?? {},
      };
      persistEnabledRef.current = true;
      writeProgress();
    }

    // 作答页挂载不 reset：起始页刚做出的选择应沿用；刷新后 store 为空则重新询问。
    void useJudgeConsentStore.getState().ensure(subjectId);
  }, [subjectId, writeProgress]);

  // 空题单（直接访问 / 解析失败 / 刷新后读不到）：回来源页（练习记录详情 / 配置页）
  useEffect(() => {
    if (entries !== null && entries.length === 0) {
      clearRunStorage();
      navigate(exitTarget, { replace: true });
    }
  }, [entries, navigate, exitTarget, clearRunStorage]);

  // n（= String(questionId)）-> 题单条目映射
  const entryByN = useMemo(() => {
    const map = new Map<string, TargetedPracticeQuestion>();
    for (const e of entries ?? []) map.set(String(e.questionId), e);
    return map;
  }, [entries]);

  // 题号 = 题单里的 1-based 位置（旧实现误把 questionId 当题号，答题历史里会显示成 101）
  const orderByQuestionId = useMemo(() => {
    const map = new Map<string, number>();
    (entries ?? []).forEach((e, i) => map.set(String(e.questionId), i + 1));
    return map;
  }, [entries]);

  // 结果页按需生成解析：q.n → questionId（本页 q.n 就是 String(questionId)）
  const explanationQuestionIdByN = useMemo<Record<string, number>>(
    () => Object.fromEntries((entries ?? []).map((e) => [String(e.questionId), e.questionId])),
    [entries],
  );

  const questions: RunnerQuestion[] = useMemo(
    () =>
      (entries ?? []).map((e) => ({
        n: String(e.questionId),
        text: e.text,
        type: e.type,
        options: normalizeOptions(e.options),
        material: e.materialText,
        materialUrl: e.materialUrl,
        materialPosition: e.materialPosition ?? null,
        source: e.source ?? null,
        questionNo: e.questionNo ?? null,
        subNo: e.subNo ?? null,
      })),
    [entries],
  );

  // 当前分组 = 本组要交给 QuestionRunner 的题目切片；未分组时就是整条题单。
  const visibleQuestions = useMemo(() => {
    if (!grouped) return questions;
    return questions.slice(
      groupStart,
      Math.min(groupStart + currentChunkSize, questions.length),
    );
  }, [grouped, questions, groupStart, currentChunkSize]);

  // AnswerResultList 的题目输入（n/text 与 RunnerQuestion 一致，共用 questionId 键）
  const resultQuestions: PracticeQuestion[] = useMemo(
    () => (entries ?? []).map((e, i) => ({
      n: String(e.questionId), text: e.text,
      material: e.materialText, materialUrl: e.materialUrl,
      materialPosition: e.materialPosition ?? null,
      // 题号 = 整条题单里的 1-based 位次（不是 questionId）；分组结果页切片后仍保留原题号
      noLabel: String(i + 1),
    })),
    [entries],
  );

  // 补偿套题用：本轮真正答错（且判题成功）的题号。
  // - isCorrect !== true 覆盖「客观题答错」与「主观题自评做错」；
  // - !r.failed 排除判题请求失败的题（没判过 ≠ 答错，后端也不会为它建组）；
  // - needsSelfAssess !== true 排除**待自评**的题：自评前还不知道对错，
  //   否则结果页会把「即将自评」的题算成错题、卡片上的 N 虚高（自评 patch 后自动重算）。
  // 后端不信任这些题号（逐个回查错题本，只认 source==='targeted' 的未清错题），
  // 但前端要尽量对齐，否则卡片上的 N 会虚高。
  const remediationWrongIds = useMemo(() => {
    if (!finalResults) return [];
    return questions
      .filter((q) => {
        const r = finalResults[q.n];
        return r && r.isCorrect !== true && !r.failed && r.needsSelfAssess !== true;
      })
      .map((q) => Number(q.n));
  }, [finalResults, questions]);

  // 镜像 RemediationOfferCard 自身的守卫（RemediationOfferCard.tsx:17 的
  // `wrongCount === 0 || sessionId == null || state === 'done'`，宿主只能知道前两项）。
  // 宿主必须自己知道卡片到底会不会渲染，因为 AnswerResultList 对**任何 truthy 的 headerExtra**
  // 都画一条 border-b（AnswerResultList.tsx:157-158）——若无条件渲染包裹槽位，全对轮次
  // 会凭空多出一条分隔线与 16px 空带（空 div 仍让外层 space-y-3 非空、headerExtra 仍 truthy）。
  // 卡片内部 state === 'done'（点「生成练习」/「跳过」后自隐）宿主观察不到，故槽位另加 empty:hidden 兜底。
  const remediationOfferVisible = remediationSupported && remediationWrongIds.length > 0 && sessionId != null;

  const handleSubmit = useCallback(
    async (q: RunnerQuestion, answer: string) => {
      const entry = entryByN.get(q.n);
      if (!entry) {
        throw new Error('题单条目缺失，无法判题');
      }
      const res = await judgeTraining({
        questionId: entry.questionId,
        subjectId,
        studentAnswer: answer,
        source: 'targeted',
        // 会话级云端同意：起始页选择后沿用到本轮作答
        judgeConsent: useJudgeConsentStore.getState().consent ?? undefined,
        // 会话留痕（后端累加 judged_count）；sessionId 为 null 时不带这个字段
        ...(sessionId != null ? { sessionId } : {}),
        // 三种模式分流（2026-12-14）：redo 也建专项会话、写作答记录（练习记录可见），
        // 但不发分（sessionId 恒 null）；featured 走完整会话链路但额外压制错题积分
        // （真正的保证在服务端 session，见 Task 7）；similar 走普通专项。
        sessionUid,
        title: runTitle ?? `${subjectName(subjectId)}专项练习`,
        questionCount: questions.length,
        // 重做是单题且判题即写作答行，不需要整轮题单占位。
        // 分组推进时只写「已进入的题单前缀」（截至当前组末尾），不提前把后续组的题写成
        // 未作答占位，否则中途退出后练习记录会显示整条板块题单及其答案。
        ...(mode !== 'redo' && !plannedSentRef.current
          ? {
              plannedQuestionIds: (entries ?? [])
                .slice(0, groupStart + visibleQuestions.length)
                .map((e) => e.questionId),
            }
          : {}),
        ...(mode !== 'similar' ? { suppressErrorFixPoints: true } : {}),
        questionOrder: orderByQuestionId.get(q.n) ?? 1,
      });
      if (mode !== 'redo') plannedSentRef.current = true;
      return res;
    },
    [
      entryByN, sessionId, subjectId, sessionUid, mode, runTitle, questions.length,
      entries, orderByQuestionId, groupStart, visibleQuestions.length,
    ],
  );

  const handleRequestHint = useCallback(
    async (q: RunnerQuestion) => {
      const entry = entryByN.get(q.n);
      if (!entry) {
        throw new Error('题单条目缺失，无法获取提示');
      }
      // 后端可能 503（AI 不可用）：直接 rethrow，QuestionRunner 内部 catch 置 hintState.error
      const res = await getTrainingHint(entry.questionId);
      setHints((prev) => ({ ...prev, [q.n]: res.hint }));
      if (progressRef.current) {
        progressRef.current.hints = { ...progressRef.current.hints, [q.n]: res.hint };
        writeProgress();
      }
      return res.hint;
    },
    [entryByN, writeProgress],
  );

  const handleQuestionChange = useCallback(
    (q: RunnerQuestion, idx: number) => {
      setCurrentQ(q);
      if (!progressRef.current) return;
      const globalIdx = grouped ? groupStart + idx : idx;
      if (progressRef.current.currentIndex !== globalIdx) {
        progressRef.current.currentIndex = globalIdx;
        writeProgress();
      }
    },
    [grouped, groupStart, writeProgress],
  );

  const handleRunnerProgress = useCallback(
    (progress: { answers: Record<string, string>; results: Record<string, RunnerAnswerRecord> }) => {
      if (!progressRef.current) return;
      progressRef.current.answers = progress.answers;
      progressRef.current.results = progress.results;
      writeProgress();
    },
    [writeProgress],
  );

  // 结果页自评的参考答案映射（key = q.n）：判题时已随记录带出，缺省 null。
  const referenceAnswersFor = useCallback((answers: Record<string, RunnerAnswerRecord>) =>
    Object.fromEntries(Object.entries(answers).map(([n, r]) => [n, r.referenceAnswer ?? null])), []);

  // 结果页统一自评：落库后把结论写回三份作答快照（整单 / 组结果 / 已累计组），
  // 让结果页即时消除「待自评」状态，补偿错题计数也随之重算。
  const handleResultSelfAssess = useCallback(async (n: string, assessment: 'correct' | 'incorrect') => {
    const entry = entryByN.get(n);
    if (!entry) throw new Error('题单条目缺失，无法自评');
    await selfAssessTraining({
      questionId: entry.questionId,
      subjectId,
      assessment,
      source: 'targeted',
      sessionUid,
      suppressErrorFixPoints: mode !== 'similar',
    });
    const patch = (prev: Record<string, RunnerAnswerRecord>) => {
      const r = prev[n];
      if (!r) return prev;
      return {
        ...prev,
        [n]: {
          ...r,
          isCorrect: assessment === 'correct',
          method: 'self_assess',
          needsSelfAssess: false,
          selfAssessment: assessment,
        },
      };
    };
    setFinalResults((prev) => (prev ? patch(prev) : prev));
    setGroupResult((prev) => (prev ? { ...prev, answers: patch(prev.answers) } : prev));
    setGroupAccum((prev) => (prev[n] ? patch(prev) : prev));
    if (progressRef.current) {
      progressRef.current.groupAccum = patch(progressRef.current.groupAccum);
      if (progressRef.current.groupResult) {
        progressRef.current.groupResult = {
          ...progressRef.current.groupResult,
          answers: patch(progressRef.current.groupResult.answers),
        };
      }
      writeProgress();
    }
  }, [entryByN, subjectId, mode, sessionUid, writeProgress]);

  // 参考答案映射只在渲染期读取；memoize 避免每次渲染新建对象。
  const groupReferenceAnswers = useMemo(
    () => referenceAnswersFor(groupResult?.answers ?? {}),
    [referenceAnswersFor, groupResult],
  );
  const finalReferenceAnswers = useMemo(
    () => referenceAnswersFor(finalResults ?? {}),
    [referenceAnswersFor, finalResults],
  );

  // 批量拉取解析/思路并合并进结果页缓存（整单收尾与组结果页共用）。
  // 解析只影响结果页展示，失败不阻断；先渲染结果页再后台补拉（见 handleFinish 注释）。
  const applyExplanations = useCallback(async (list: RunnerQuestion[]) => {
    // 结果页所有题都提供「查看解析」：题库已有思路/解析的题必须一并预取，
    // 不能只看错题——答对的题也可能已有解析，漏拉会让点击时误进模型选择。
    const ids: number[] = [];
    for (const q of list) {
      const qid = entryByN.get(q.n)?.questionId;
      if (qid != null) ids.push(qid);
    }
    if (ids.length === 0) return;
    try {
      const { explanations: expls, approaches: approachMap } =
        await getTrainingExplanations(ids);
      const byN: Record<string, string | null> = {};
      const approachByN: Record<string, string | null> = {};
      for (const q of list) {
        const qid = entryByN.get(q.n)?.questionId;
        if (qid != null && expls[qid]) byN[q.n] = expls[qid];
        if (qid != null && approachMap[qid]) approachByN[q.n] = approachMap[qid];
      }
      setExplanations((prev) => ({ ...prev, ...byN }));
      setApproaches((prev) => ({ ...prev, ...approachByN }));
    } catch {
      // 解析只影响结果页展示，失败不阻断
    }
  }, [entryByN]);

  // 组结果页（含刷新恢复）：进入时预取本组解析一次
  useEffect(() => {
    if (phase !== 'group_result' || !groupResult) return;
    const key = `${groupResult.start}-${groupResult.end}`;
    if (groupExplanationKeyRef.current === key) return;
    groupExplanationKeyRef.current = key;
    void applyExplanations(questions.slice(groupResult.start, groupResult.end));
  }, [phase, groupResult, questions, applyExplanations]);

  const handleFinish = useCallback(async (results: Record<string, RunnerAnswerRecord>) => {
    // 本轮结束：清掉续答存储，避免刷新结果页/回到旧 URL 又进入作答
    clearRunStorage();
    setFinalResults(results);

    // 末题已答完 = 会话结束：立刻解除导航守卫，否则结果页「确认」的 navigate 会被
    // RunExitGuard 拦成「确认离开/继续答题」（1/3/5 题都一样）。守卫只保护「没答完就想走」。
    guardRef.current = false;

    // 收尾发分：用配置页交接来的 sessionId 调 complete（幂等，内部防重入）。
    // sessionId 为 null 时 hook 内部直接跳过——不发分、不反馈、不报错。
    completeSession();

    // 专项会话收尾（Task 10）：判题已写 special_answer_records，此处置会话 completed_at。
    // 三种模式都调（featured 用服务端 uid；redo 自 2026-12-14 也建会话，只是不发分）。
    // best-effort，不阻断发分与结果页。featured/redo 的 sessionId 恒 null → 上面 completeSession
    // 内部直接跳过，绝不会调 completeTrainingSession / 弹积分反馈。
    completeSpecialSession(sessionUid).catch(() => {});

    // 与错题重做的差异点：专项练习答错已由后端 judge 端点自动入错题本，
    // 收尾无需 bump，直接进结果页。
    // ⚠️ 必须**先**渲染结果页：解析是后台补的（接口只读库，有就给、没有给 null），
    // 拉取结果到了再合并。以前把 `await getTrainingExplanations` 放在 setPhase 之前，
    // 加上后端当时会等在途生成，末题会停在「判题中」满 60 秒（2026-11-28 用户实测）。
    setPhase('result');
    void applyExplanations(questions);
  }, [questions, completeSession, sessionUid, applyExplanations, clearRunStorage]);

  // 一组题答完：非最后一组进组结果页（不发分），最后一组/未分组走整单收尾。
  const handleGroupFinish = useCallback((results: Record<string, RunnerAnswerRecord>) => {
    const merged = { ...groupAccum, ...results };
    const end = Math.min(groupStart + visibleQuestions.length, questions.length);
    if (!grouped || end >= questions.length) {
      void handleFinish(merged);
      return;
    }
    setGroupAccum(merged);
    setGroupResult({ start: groupStart, end, answers: results });
    setPhase('group_result');
    if (progressRef.current) {
      progressRef.current.groupAccum = merged;
      progressRef.current.groupResult = { start: groupStart, end, answers: results };
      progressRef.current.phase = 'group_result';
      progressRef.current.currentIndex = end;
      writeProgress();
    }
    groupExplanationKeyRef.current = `${groupStart}-${end}`;
    void applyExplanations(visibleQuestions);
  }, [
    groupAccum, groupStart, visibleQuestions, questions,
    grouped, handleFinish, applyExplanations, writeProgress,
  ]);

  const confirmMarkHidden = useCallback(async () => {
    if (markConfirm.questionId == null) return;
    setMarking(true);
    try {
      await markTrainingHidden({ questionId: markConfirm.questionId, subjectId });
      toast('success', '已加入不再展示清单');
    } catch (err) {
      toast('error', err instanceof Error ? err.message : '标记失败，请重试');
    } finally {
      setMarking(false);
      setMarkConfirm({ open: false, questionId: null });
    }
  }, [markConfirm.questionId, subjectId]);

  // mount 读取中 / 空题单（正在被踢回配置页）：不渲染内容
  if (entries == null || entries.length === 0) return null;

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="relative h-screen flex flex-col p-4 sm:p-6 bg-[var(--bg-page)] text-[var(--text-primary)]">
        {phase === 'group_result' && groupResult ? (
          <AnswerResultList
            questions={resultQuestions.slice(groupResult.start, groupResult.end)}
            answers={groupResult.answers}
            initialExplanations={explanations}
            initialApproaches={approaches}
            explanationQuestionIdByN={explanationQuestionIdByN}
            onSelfAssess={handleResultSelfAssess}
            referenceAnswers={groupReferenceAnswers}
            headerExtra={(
              <div className="flex flex-wrap items-center gap-4 px-5 py-3 text-sm text-[var(--text-secondary)]">
                <span>已完成 {groupResult.end}/{questions.length} 题</span>
                <label className="flex items-center gap-2">
                  下一组题数
                  <select
                    aria-label="下一组题数"
                    value={String(nextChunkSize)}
                    onChange={(e) => {
                      const v = e.target.value;
                      const next: RunGroupSize = v === 'all' ? 'all' : Number(v) as 1 | 3 | 5;
                      setNextChunkSize(next);
                      if (progressRef.current) {
                        progressRef.current.nextChunkSize = next;
                        writeProgress();
                      }
                    }}
                    className="h-8 px-2 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)]"
                  >
                    <option value="1">1 题</option>
                    <option value="3">3 题</option>
                    <option value="5">5 题</option>
                    <option value="all">全部</option>
                  </select>
                </label>
              </div>
            )}
            footerExtra={(
              <button
                type="button"
                aria-label="今天到这里"
                title="今天到这里"
                onClick={() => {
                  guardRef.current = false;
                  clearRunStorage();
                  navigate(exitTarget, { replace: true });
                }}
                className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)]"
              >
                <CloseIcon />
              </button>
            )}
            onClose={() => {
              const end = groupResult.end;
              const remaining = questions.length - end;
              if (remaining <= 0) return;
              // 新的一组：首次判题时重新发送截至本组末尾的 plannedQuestionIds 前缀
              plannedSentRef.current = false;
              const nextChunk = nextChunkSize === 'all'
                ? remaining
                : Math.min(nextChunkSize, remaining);
              setGroupStart(end);
              setCurrentChunkSize(nextChunk);
              setGroupResult(null);
              setPhase('answering');
              setInitialLocalIndex(0);
              if (progressRef.current) {
                progressRef.current.groupStart = end;
                progressRef.current.chunkSize = nextChunk;
                progressRef.current.groupResult = null;
                progressRef.current.phase = 'answering';
                progressRef.current.currentIndex = end;
                writeProgress();
              }
            }}
            primaryLabel="继续下一组"
            primaryIcon={<NextGroupIcon />}
            primaryIconOnly
          />
        ) : phase === 'result' ? (
          <AnswerResultList
            questions={resultQuestions}
            answers={finalResults ?? {}}
            initialExplanations={explanations}
            initialApproaches={approaches}
            explanationQuestionIdByN={explanationQuestionIdByN}
            onSelfAssess={handleResultSelfAssess}
            referenceAnswers={finalReferenceAnswers}
            // 发分失败时挂在结果弹窗顶部：可重试的（网络 / award_failed）给出口；
            // 客户端 4xx（token 失效 / 会话被删）重试必然失败，只给诚实说明
            headerExtra={
              needsRetry || unrecoverable || remediationOfferVisible ? (
                <div className="space-y-3">
                  {needsRetry || unrecoverable ? (
                    <div className="px-5 py-3">
                      <SessionPointsRetryNotice
                        variant={unrecoverable ? 'unrecoverable' : 'retry'}
                        retrying={retrying}
                        onRetry={retry}
                      />
                    </div>
                  ) : undefined}
                  {/* 错题补偿套题询问卡槽位：remediationOfferVisible 为假时连槽位都不渲染 */}
                  {remediationOfferVisible && (
                    <div className="px-5 pb-4 empty:hidden" data-testid="remediation-offer-slot">
                      <RemediationOfferCard
                        source="targeted"
                        sessionId={sessionId}
                        wrongCount={remediationWrongIds.length}
                        wrongQuestionIds={remediationWrongIds}
                      />
                    </div>
                  )}
                </div>
              ) : undefined
            }
            footerExtra={
              (entries ?? []).length <= 20 ? (
                <div data-testid="recommend-featured-slot">
                  <RecommendFeaturedSetButton
                    questionIds={(entries ?? []).map((q) => q.questionId)}
                    iconOnly
                  />
                </div>
              ) : undefined
            }
            onClose={() => {
              clearRunStorage();
              navigate(exitTarget);
            }}
            onExport={() => setPrintOpen(true)}
          />
        ) : (
          <>
            {/* 答题区与草稿面板并排：草稿占真实空间（不再是浮层遮挡），答题列随之被挤窄 */}
            <div className="flex-1 min-h-0 flex">
              <div className="relative flex-1 min-w-0 min-h-0 flex flex-col">
                <QuestionRunner
                  key={`group-${groupStart}`}
                  questions={visibleQuestions}
                  startIndex={initialLocalIndex}
                  initialAnswers={runnerRestore?.answers}
                  initialResults={runnerRestore?.results}
                  onProgressChange={handleRunnerProgress}
                  headerExtra={grouped ? (
                    <span className="text-sm text-[var(--text-secondary)]">
                      本组第 {groupStart + 1}–{Math.min(groupStart + visibleQuestions.length, questions.length)} 题
                      {' · '}已完成 {groupStart}/{questions.length}
                    </span>
                  ) : undefined}
                  subjectId={subjectId}
                  draftKeyPrefix="tp"
                  variant="embedded"
                  draftDisabled  // 内嵌草稿由页面级草稿面板替代（2026-09-07）
                  deferSelfAssess  // 训练轨统一在结果页自评（不在答题区内联自评）
                  enableHint
                  hints={hints}
                  onRequestHint={handleRequestHint}
                  headerActions={(q) => (
                    <DiscussIconButton onClick={() => setDiscussQ(q)} />
                  )}
                  questionMetaActions={(q) => {
                    const qid = Number(q.n);
                    return (
                      <button
                        type="button"
                        disabled={marking}
                        onClick={() => setMarkConfirm({ open: true, questionId: qid })}
                        title="不再展示"
                        aria-label="不再展示这道题"
                        className="w-[38px] h-[38px] rounded-xl border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] flex items-center justify-center text-[var(--text-secondary)] shadow-sm hover:bg-[var(--bg-base)] transition-colors"
                      >
                        {/* 眼斜杠图标（线性 SVG）——视觉权重低于提示/讲一讲 */}
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
                          <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
                          <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
                          <line x1="2" y1="2" x2="22" y2="22" />
                        </svg>
                      </button>
                    );
                  }}
                  onSubmit={handleSubmit}
                  onSelfAssess={async (q, assessment) => {
                    const entry = entryByN.get(q.n);
                    if (!entry) throw new Error('题单条目缺失，无法自评');
                    await selfAssessTraining({
                      questionId: entry.questionId,
                      subjectId,
                      assessment,
                      source: 'targeted',
                      // 自评回写作答历史对错（2026-11-26）：重做不记录，故同 judge 不传 uid
                      ...(mode === 'redo' ? {} : { sessionUid }),
                      // 重做/精选不发错题积分：错题本仍要更新，但最终保证在服务端 session
                      suppressErrorFixPoints: mode === 'redo' || mode === 'featured',
                    });
                  }}
                  onFinish={grouped ? handleGroupFinish : handleFinish}
                  onQuestionChange={handleQuestionChange}
                  onJudgingChange={setJudging}
                  onClose={(answered) => setExitConfirm({ open: true, answered })}
                />
                {/* 导出常驻；草稿按钮随面板开合。锚在答题列右上角 → 草稿面板展开时随列左移，不会压住面板收起钮 */}
                <div className="absolute top-0 right-0 flex items-center gap-2">
                  <PrintIconButton onClick={() => setPrintOpen(true)} />
                  {!judging && !draftOpen && <DraftIconButton onClick={() => setDraftOpen(true)} />}
                </div>
              </div>
              {/* DOM 顺序：DraftPanel 必须排在 DiscussDrawer 之前（面板内 canvas 是 absolute，抽屉要盖住它） */}
              {!judging && draftOpen && currentQ && (
                <DraftPanel
                  questionId={currentQ.n}
                  draftKeyPrefix="tp"
                  onClose={() => setDraftOpen(false)}
                />
              )}
            </div>
            {discussQ && phase === 'answering' && (
              <DiscussDrawer
                mode="training"
                questionText={discussQ.text}
                questionContextText={composeDiscussQuestionText(discussQ)}
                questionId={Number(discussQ.n)}
                onClose={() => setDiscussQ(null)}
              />
            )}
          </>
        )}

        {/* X 退出确认（带已答进度） */}
        {exitConfirm.open && (
          <Modal open onClose={() => setExitConfirm({ open: false, answered: 0 })} title="退出练习">
            <p className="text-sm text-[var(--text-secondary)]">
              已答 {Math.min(groupStart + exitConfirm.answered, questions.length)}/{questions.length} 题，退出后未作答的题目不再保留。确定退出吗？
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                onClick={() => setExitConfirm({ open: false, answered: 0 })}
                className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)]"
              >
                继续答题
              </button>
              <button
                onClick={() => {
                  guardRef.current = false;
                  clearRunStorage();
                  navigate(exitTarget, { replace: true });
                }}
                className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)]"
              >
                确认退出
              </button>
            </div>
          </Modal>
        )}
        {/* 「不再展示」确认 */}
        {markConfirm.open && (
          <Modal
            open
            onClose={() => setMarkConfirm({ open: false, questionId: null })}
            title="不再展示"
          >
            <p className="text-sm text-[var(--text-secondary)]">
              标记后，下次专项练习将不再抽到这道题。当前题仍可继续作答。可在「专项练习」配置页的「我的不再展示清单」中撤销。
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                onClick={() => setMarkConfirm({ open: false, questionId: null })}
                className="h-10 px-4 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)]"
              >
                取消
              </button>
              <button
                onClick={() => void confirmMarkHidden()}
                disabled={marking}
                className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)] disabled:opacity-50"
              >
                {marking ? '提交中…' : '确认不再展示'}
              </button>
            </div>
          </Modal>
        )}
        {/* 段位晋升 / 全屏庆祝（决策表在 points-feedback，本页不自己判断何时弹） */}
        <CelebrationOverlay {...celebrationProps} />

        {/* 打印预览：答题态 / 结果态共用，导出题干、选项与来源卷子 */}
        <PrintPreview
          open={printOpen}
          questions={questions}
          meta={{ subject: subjectName(subjectId) }}
          canIncludeAnswers
          onClose={() => setPrintOpen(false)}
        />
        {/* 浏览器返回/路由跳转拦截（X 确认已同步置 guardRef.current=false 故不二次弹） */}
        <RunExitGuard
          guardRef={guardRef}
          title="离开练习"
          message="退出后未作答的题目将不再保留，确定要离开吗？"
          confirmLabel="确认离开"
          onLeave={clearRunStorage}
        />
      </div>
    </div>
  );
}
