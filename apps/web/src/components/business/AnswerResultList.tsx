import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  streamTrainingExplanation,
  type ExplanationModelMode,
} from '@/services/api';
import { autoWrapMath, normalizeAnswerMath } from './LatexPreview';
import {
  markdownRemarkPlugins,
  markdownRemarkPluginsWithBreaks,
  markdownRehypePlugins,
  markdownComponents,
  makeAnswerComponents,
  preprocessMarkdown,
} from '@/components/markdown';
import { MaterialBlock } from './answer/MaterialBlock';
import { materialSlots } from './answer/materialPlacement';
import type { PracticeQuestion } from './AnswerModal';

interface AnswerRecord {
  isCorrect: boolean;
  method: string;
  analysis?: string | null;
  errorType?: string | null;
  /** 道法简答题按标准答案采分点逐点核对（仅 politics + short_answer 判错时有值） */
  hitPoints?: string[] | null;
  missingPoints?: string[] | null;
  wrongPoints?: string[] | null;
  studentAnswer: string;
  /** 题目标答（客观题=选项字母，主观题=参考答案）；结果页「正确答案」用 */
  referenceAnswer?: string | null;
  /** 判定失败（超时/服务异常）的前端标记 */
  failed?: boolean;
  /** 主观题待自评（考试结果页）：渲染自评按钮 */
  needsSelfAssess?: boolean;
  /** 已有自评结果（重进结果页恢复）：'correct' | 'incorrect' */
  selfAssessment?: 'correct' | 'incorrect' | null;
  /** 无参考答案（method='no_standard_answer'）：不判对错、不计分、不要求自评 */
  unscored?: boolean;
}

interface Props {
  questions: PracticeQuestion[];
  answers: Record<string, AnswerRecord>;
  onClose: () => void;
  /** 底部主操作文案，默认「确认」；图标模式下同时作为 aria-label / title。 */
  primaryLabel?: string;
  /** 底部主操作图标（线性 SVG）；只在宿主明确传入时渲染。 */
  primaryIcon?: ReactNode;
  /** 视觉上只显示图标，可访问名仍取 primaryLabel。 */
  primaryIconOnly?: boolean;
  /** 插入在头部与列表之间的内容（考试结果页的得分卡等）。 */
  headerExtra?: ReactNode;
  /** 底部操作栏左侧扩展动作；考试结果页不传。 */
  footerExtra?: ReactNode;
  /** 批量拉取的解析（父层末题后调 getTrainingExplanations 获得），key = q.n；缺省 {} */
  initialExplanations?: Record<string, string | null>;
  /** 与解析同批拉取的解题思路，展开时先于详解展示；key = q.n；缺省 {} */
  initialApproaches?: Record<string, string | null>;
  /** 主观题参考答案（key = q.n；考试与训练结果页都传，训练轨延迟自评时对照展示） */
  referenceAnswers?: Record<string, string | null>;
  /** 结果页自评提交（考试与训练结果页都传）；返回后父层更新 answers 消除 needsSelfAssess */
  onSelfAssess?: (n: string, assessment: 'correct' | 'incorrect') => Promise<void>;
  /** 结果页导出当前题单为 PDF（专项/错题页传；考试结果页不传） */
  onExport?: () => void;
  /** 按需生成解析：q.n → questionId；不传时结果页只展示题库已有内容，不发生成请求 */
  explanationQuestionIdByN?: Record<string, number>;
}

/**
 * 学生答案专用 components（作答大图）。
 * 模块级常量：渲染里现造组件表会让 <img> 每次重挂、反复下载。
 * 只用于「你的答案」这一处 —— 题面/参考答案/解析仍用题面小图样式。
 */
const answerComponents = makeAnswerComponents();

/**
 * 每题状态：待定（主观题尚未自评）/ 已判定对错 / 未判定 / 无参考答案。
 * 主观题的对错由学生自评决定，不能只看 `isCorrect`——考试结果页自评前它是 false，
 * 自评后后端也不会回填，必须读 `selfAssessment`。
 */
type ResultStatus = 'failed' | 'unscored' | 'pending' | 'no_answer' | 'correct' | 'wrong';

type ExplanationGenState =
  | { phase: 'idle' }
  | { phase: 'choose' }
  | { phase: 'streaming'; mode: ExplanationModelMode; reasoning: string; content: string }
  | { phase: 'stopped'; mode: ExplanationModelMode; reasoning: string; content: string }
  | { phase: 'confirm_cloud'; message: string }
  | { phase: 'error'; code?: string; message: string; reasoning: string; content: string };

const STATUS_ICON: Record<ResultStatus, ReactNode> = {
  failed: (
    <svg data-icon="status-failed" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--text-tertiary)" strokeWidth="3" strokeLinecap="round">
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  ),
  unscored: (
    <svg data-icon="status-unscored" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--text-tertiary)" strokeWidth="2.5" strokeLinecap="round">
      <circle cx="12" cy="12" r="8" />
      <path d="M8 12h8" />
    </svg>
  ),
  // 待定：钟表轮廓，不是感叹号/叉号——学生还没自评，不能先画成错题。
  pending: (
    <svg data-icon="status-pending" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--brand-500)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l2.5 1.5" />
    </svg>
  ),
  no_answer: (
    <svg data-icon="status-no-answer" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--brand-500)" strokeWidth="2.5" strokeLinecap="round">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </svg>
  ),
  correct: (
    <svg data-icon="status-correct" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--success)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  ),
  wrong: (
    <svg data-icon="status-wrong" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--error)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  ),
};

const STATUS_TONE: Record<ResultStatus, string> = {
  failed: 'bg-[var(--bg-subtle)]',
  unscored: 'bg-[var(--bg-subtle)]',
  pending: 'bg-[var(--brand-100)]',
  no_answer: 'bg-[var(--brand-100)]',
  correct: 'bg-[#E8F5EE]',
  wrong: 'bg-[#FCE8E6]',
};

/**
 * 流式思考过程：可折叠 + 自动滚到底部（样式与【做题】页思考过程一致）。
 * 只在 reasoning 非空时由父组件渲染，空思考不出现空白面板。
 */
function StreamingReasoningBlock({ reasoning, streaming }: { reasoning: string; streaming: boolean }) {
  // 流式期间默认展开实时滚动；完成后默认收起，点标题展开回看。
  const [open, setOpen] = useState(streaming);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 模型可能输出字面 "\n" 两字符而非真换行（同 AuxChatPanel 处理）。
  const normalized = reasoning.replace(/\\n/g, '\n');

  useEffect(() => {
    if (open && streaming && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [normalized, open, streaming]);

  return (
    <div
      className="mb-2 rounded-lg border border-[var(--bg-subtle)] bg-[var(--bg-card)] overflow-hidden"
      data-testid="result-gen-reasoning"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] transition-colors"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`w-3 h-3 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
        >
          <polyline points="9 18 15 12 9 6" />
        </svg>
        <span>{streaming ? '思考过程（实时）' : '思考过程'}</span>
      </button>
      {open && (
        <div
          ref={bodyRef}
          data-testid="result-gen-reasoning-body"
          className="max-h-60 overflow-auto px-2.5 pb-2 pt-1 text-xs leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)] border-t border-[var(--bg-subtle)]"
        >
          {normalized}
        </div>
      )}
    </div>
  );
}

export function AnswerResultList({
  questions,
  answers,
  onClose,
  primaryLabel = '确认',
  primaryIcon,
  primaryIconOnly = false,
  headerExtra,
  footerExtra,
  initialExplanations = {},
  initialApproaches = {},
  referenceAnswers,
  onSelfAssess,
  onExport,
  explanationQuestionIdByN,
}: Props) {
  const onDemandEnabled = explanationQuestionIdByN != null;
  const [expandedN, setExpandedN] = useState<string | null>(null);
  const [genByN, setGenByN] = useState<Record<string, ExplanationGenState>>({});
  // 生成完成后保留本轮思考链（不入库，仅本页展示用；刷新/重开结果页后不保留）。
  const [reasoningByN, setReasoningByN] = useState<Record<string, string>>({});
  const abortByNRef = useRef<Record<string, AbortController>>({});
  // 解析缓存：初值来自父层末题后批量拉取；父层后续补拉时合并。
  const [explanations, setExplanations] = useState<Record<string, string | null>>(initialExplanations);
  const [approaches, setApproaches] = useState<Record<string, string | null>>(initialApproaches);
  const [assessingN, setAssessingN] = useState<string | null>(null);
  // 自评落库失败：必须给学生可见反馈（调用方是 fire-and-forget，不能只留 unhandled rejection）。
  // 带题号：多道待自评题时只在该题行下显示，不能把错误扩散到所有主观题。
  const [assessError, setAssessError] = useState<{ n: string; message: string } | null>(null);

  // 父层异步补拉（如考试结果页 mount 后补拉）到达时合并：只接受非空值，
  // 不覆盖已展示/已刷新的解析。父层须 memoize/set-once 保持引用稳定，避免每渲染重置。
  useEffect(() => {
    setExplanations((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const [k, v] of Object.entries(initialExplanations)) {
        if (v != null && next[k] !== v) {
          next[k] = v;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [initialExplanations]);

  useEffect(() => {
    setApproaches((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const [k, v] of Object.entries(initialApproaches)) {
        if (v != null && next[k] !== v) {
          next[k] = v;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [initialApproaches]);

  const handleSelfAssess = async (n: string, assessment: 'correct' | 'incorrect') => {
    if (!onSelfAssess || assessingN) return;
    setAssessingN(n);
    setAssessError(null);
    try {
      await onSelfAssess(n, assessment);
    } catch {
      setAssessError({ n, message: '自评提交失败，请重试' });
    } finally {
      setAssessingN(null);
    }
  };

  useEffect(() => () => {
    for (const ctrl of Object.values(abortByNRef.current)) ctrl.abort();
  }, []);

  const setGenState = (qKey: string, state: ExplanationGenState | null) => {
    setGenByN(prev => {
      const next = { ...prev };
      if (state === null) delete next[qKey];
      else next[qKey] = state;
      return next;
    });
  };

  // 用户点「查看解析」时题库预取可能尚未返回而先进入了模型选择；一旦预取/其他来源
  // 带回已有思路或解析，就收起选择面板并直接展开已有内容，不让用户白白选模型。
  useEffect(() => {
    const readyKeys = Object.keys(genByN).filter((k) =>
      genByN[k].phase === 'choose' && !!explanations[k]?.trim(),
    );
    if (readyKeys.length === 0) return;
    setGenByN(prev => {
      let next: Record<string, ExplanationGenState> | null = null;
      for (const k of readyKeys) {
        if (prev[k]?.phase === 'choose') {
          if (!next) next = { ...prev };
          delete next[k];
        }
      }
      return next ?? prev;
    });
    setExpandedN(readyKeys[0]);
  }, [explanations, genByN]);

  const startGeneration = async (qKey: string, questionId: number, mode: ExplanationModelMode) => {
    abortByNRef.current[qKey]?.abort();
    const ctrl = new AbortController();
    abortByNRef.current[qKey] = ctrl;
    let reasoning = '';
    let content = '';
    setGenState(qKey, { phase: 'streaming', mode, reasoning, content });
    try {
      for await (const ev of streamTrainingExplanation(questionId, mode, ctrl.signal)) {
        if (ctrl.signal.aborted) break;
        switch (ev.type) {
          case 'meta':
            break;
          case 'reasoning':
            reasoning += ev.delta;
            setGenState(qKey, { phase: 'streaming', mode, reasoning, content });
            break;
          case 'content':
            content += ev.delta;
            setGenState(qKey, { phase: 'streaming', mode, reasoning, content });
            break;
          case 'done':
            setExplanations(prev => ({ ...prev, [qKey]: ev.explanation }));
            if (ev.approach) setApproaches(prev => ({ ...prev, [qKey]: ev.approach }));
            if (reasoning) setReasoningByN(prev => ({ ...prev, [qKey]: reasoning }));
            setExpandedN(qKey);
            setGenState(qKey, null);
            return;
          case 'error':
            if (ev.code === 'local_unavailable' && !reasoning && !content) {
              setGenState(qKey, { phase: 'confirm_cloud', message: ev.message });
            } else {
              setGenState(qKey, { phase: 'error', code: ev.code, message: ev.message, reasoning, content });
            }
            return;
        }
      }
      if (abortByNRef.current[qKey] === ctrl) {
        if (ctrl.signal.aborted) {
          setGenState(qKey, { phase: 'stopped', mode, reasoning, content });
        } else {
          // 流正常结束却没有 done/error（例如帧全被跳过）：不能停在 streaming 死等
          setGenState(qKey, { phase: 'error', message: '生成中断，请重试', reasoning, content });
        }
      }
    } catch (err) {
      if (abortByNRef.current[qKey] === ctrl) {
        if (ctrl.signal.aborted) {
          setGenState(qKey, { phase: 'stopped', mode, reasoning, content });
        } else {
          const message = err instanceof Error && err.message ? err.message : '解析生成失败，请重试';
          setGenState(qKey, { phase: 'error', message, reasoning, content });
        }
      }
    } finally {
      if (abortByNRef.current[qKey] === ctrl) delete abortByNRef.current[qKey];
    }
  };

  // 统计口径：unscored（无参考答案）不进任何对/错/主观/未判定计数，
  // 否则 974 卷 35 道无答案题会被算成 35 道错题。
  const failedCount = questions.filter(q => answers[q.n]?.failed).length;
  const unscoredCount = questions.filter(q => answers[q.n]?.unscored).length;
  const subjectiveCount = questions.filter(q => {
    const r = answers[q.n];
    return !!r && !r.unscored && (r.method === 'self_assess' || r.needsSelfAssess || r.method === 'unanswered');
  }).length;
  const correctCount = questions.filter(q => {
    const r = answers[q.n];
    return !!r && !r.unscored && r.isCorrect && !r.failed && r.method !== 'self_assess' && !r.needsSelfAssess && r.method !== 'unanswered' && r.method !== 'not_answered';
  }).length;
  const notAnsweredCount = questions.filter(q => {
    const r = answers[q.n];
    return !!r && !r.unscored && !r.failed && r.method === 'not_answered';
  }).length;
  const wrongCount = questions.length - correctCount - failedCount - subjectiveCount - unscoredCount - notAnsweredCount;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" role="dialog" aria-modal="true">
      <div className="w-[92vw] max-w-5xl max-h-[88vh] flex flex-col bg-[var(--bg-card)] rounded-2xl shadow-xl overflow-hidden">

        {/* ═══ Header: title + stats ═══ */}
        <div className="shrink-0 px-5 py-4 border-b border-[var(--bg-subtle)] flex items-center justify-between">
          <h2 className="text-[17px] font-bold text-[var(--text-primary)]">答题结果</h2>
          <div className="flex gap-4">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--success)]" />
              <span className="text-[13px] text-[var(--text-secondary)]">对 {correctCount}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[var(--error)]" />
              <span className="text-[13px] text-[var(--text-secondary)]">错 {wrongCount}</span>
            </div>
            {failedCount > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[var(--text-tertiary)]" />
                <span className="text-[13px] text-[var(--text-secondary)]">未判定 {failedCount}</span>
              </div>
            )}
            {subjectiveCount > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[var(--brand-500)]" />
                <span className="text-[13px] text-[var(--text-secondary)]">待自评 {subjectiveCount}</span>
              </div>
            )}
            {notAnsweredCount > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[var(--text-tertiary)]" />
                <span className="text-[13px] text-[var(--text-secondary)]">未作答 {notAnsweredCount}</span>
              </div>
            )}
            {unscoredCount > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[var(--text-tertiary)]" />
                <span className="text-[13px] text-[var(--text-secondary)]">无参考答案 {unscoredCount} 题</span>
              </div>
            )}
          </div>
        </div>

        {headerExtra && (
          <div className="shrink-0 border-b border-[var(--bg-subtle)]">{headerExtra}</div>
        )}

        {/* ═══ List ═══ */}
        <div className="flex-1 overflow-auto p-3">
          <div className="flex flex-col gap-2.5">
            {questions.map(q => {
              const a = answers[q.n];
              const failed = a?.failed;
              const correct = !!a?.isCorrect && !failed;
              const expanded = expandedN === q.n;
              const explanation = explanations[q.n]?.trim() || null;
              const approach = approaches[q.n]?.trim() || null;
              const hasSolutionContent = !!approach || !!explanation;
              const rec = a;
              const unscored = rec?.unscored === true;
              const subjective = !unscored && (!!rec?.needsSelfAssess || rec?.method === 'self_assess');
              const noAnswer = !unscored && rec?.method === 'unanswered';
              const notAnswered = !unscored && rec?.method === 'not_answered';
              const objectiveWrong = !correct && !noAnswer && !notAnswered && !unscored;
              // 主观题：待自评 = 还没给结论；有 selfAssessment 时以它为准（后端 isCorrect 不回填）。
              // 训练轨自评即时写入 selfAssessment；旧记录没有该字段时才回退 isCorrect。
              const pendingSelfAssess =
                subjective && rec?.selfAssessment == null && rec?.needsSelfAssess === true;
              const subjectiveCorrect = subjective && !pendingSelfAssess
                && (rec?.selfAssessment === 'correct'
                  || (rec?.selfAssessment == null && rec?.isCorrect === true));
              const status: ResultStatus = failed
                ? 'failed'
                : unscored
                  ? 'unscored'
                  : subjective
                    ? (pendingSelfAssess ? 'pending' : subjectiveCorrect ? 'correct' : 'wrong')
                    : noAnswer || notAnswered
                      ? 'no_answer'
                      : correct ? 'correct' : 'wrong';
              // 统一口径：有答案/思路/详解的题，无论学生是否作答都能看详情。
              // 非自评题答错或未作答（含超时未作答）直接给正确答案。
              const referenceAnswerForN = (referenceAnswers?.[q.n] ?? rec?.referenceAnswer ?? '').trim();
              const correctAnswerText = (objectiveWrong || notAnswered || noAnswer) && !failed && !subjective && !unscored
                ? referenceAnswerForN
                : '';
              const gen = genByN[q.n] ?? { phase: 'idle' };
              const questionId = explanationQuestionIdByN?.[q.n] ?? null;
              const canGenerate = onDemandEnabled && questionId != null && !unscored;
              // 旧页面（未传 prop）保持原口径（并放行未作答）；按需生成页面有内容即展示入口。
              const showExistingButton = onDemandEnabled
                ? hasSolutionContent && !unscored
                : (!failed && hasSolutionContent && !unscored && (subjective || objectiveWrong || notAnswered || noAnswer));
              // 主观题无思路/解析时直接展示参考答案（自评需要对照），不再用单独的「查看参考答案」按钮
              const referenceAnswerText = subjective && !failed && !unscored && !hasSolutionContent
                ? referenceAnswerForN
                : '';
              // 模型判错时的出错原因（简答/证明等非客观题）：判错直接展示，不依赖「查看解析」
              const errorAnalysis = !correct && !failed && !unscored && !noAnswer
                ? (rec?.analysis ?? '').trim()
                : '';
              // 道法简答题：按标准答案采分点逐点核对（答对/缺少/错误）。判错时优先展示结构化三组，
              // 其它学科/题型无该字段、或旧记录无字段时仍走 analysis 文本（判对不展示）。
              const pointGroups: Array<{ label: string; items: string[] }> = !correct && !failed && !unscored && !noAnswer
                ? [
                    { label: '答对', items: (rec?.hitPoints ?? []).filter((s) => s.trim()) },
                    { label: '缺少', items: (rec?.missingPoints ?? []).filter((s) => s.trim()) },
                    { label: '错误', items: (rec?.wrongPoints ?? []).filter((s) => s.trim()) },
                  ].filter((g) => g.items.length > 0)
                : [];
              const showGenerateEntry = canGenerate && !hasSolutionContent;
              const showGenButton = showExistingButton || showGenerateEntry;
              const explanationExpanded = onDemandEnabled
                ? expanded && hasSolutionContent && !unscored
                : expanded && !failed && hasSolutionContent && !unscored && (subjective || !correct);
              const handleGenButtonClick = () => {
                if (hasSolutionContent) {
                  setExpandedN(expanded ? null : q.n);
                  return;
                }
                if (gen.phase === 'choose' || gen.phase === 'idle' || gen.phase === 'stopped' || gen.phase === 'error' || gen.phase === 'confirm_cloud') {
                  setGenState(q.n, gen.phase === 'choose' ? null : { phase: 'choose' });
                }
              };
              // 不显示「解析生成中…」：结果页只读库、不轮询，生成走异步强模型（可达数分钟），
              // 展示生成状态只会长期停留在假提示上。有内容就显示入口，没有就不显示。
              const slots = materialSlots(q);
              return (
                <div key={q.n} className="bg-[var(--bg-card)] rounded-xl border border-[var(--bg-subtle)] overflow-hidden">
                  <div className="p-3.5 flex items-start gap-3">
                    {/* 题号：由调用方按自己的编号口径传入，不传不渲染 */}
                    {q.noLabel && (
                      <span
                        data-testid={`result-qno-${q.n}`}
                        className="shrink-0 mt-0.5 h-6 min-w-[1.5rem] rounded-md bg-[var(--bg-base)] px-1 text-center text-xs font-medium leading-6 text-[var(--text-secondary)] tabular-nums"
                      >
                        {q.noLabel}
                      </span>
                    )}
                    {/* Status icon */}
                    <div
                      data-testid={`result-status-${q.n}`}
                      data-status={status}
                      className={`shrink-0 w-6 h-6 rounded-full flex items-center justify-center mt-0.5 ${STATUS_TONE[status]}`}
                    >
                      {STATUS_ICON[status]}
                    </div>
                    {/* Content */}
                    <div className="flex-1 min-w-0">
                      {/* 材料位置固定规则：文章（material_url）在题干上方；题中素材（material_text）在题干下方 */}
                      <MaterialBlock
                        url={q.materialUrl}
                        text={slots.above}
                        variant="result"
                        testId="result-material"
                      />
                      <div className="md-prose text-sm font-medium text-[var(--text-primary)] leading-[1.6]">
                        <ReactMarkdown remarkPlugins={markdownRemarkPlugins} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                          {preprocessMarkdown(q.text)}
                        </ReactMarkdown>
                      </div>
                      <MaterialBlock
                        url={null}
                        text={slots.below}
                        variant="result"
                        testId="result-material-text"
                      />
                      <div className="mt-2 px-3 py-2 bg-[var(--bg-base)] rounded-lg">
                        <span className="text-xs text-[var(--text-tertiary)]">你的答案：</span>
                        {a?.studentAnswer ? (
                          <div className="md-prose text-[13px] text-[var(--text-primary)] leading-[1.6]">
                            <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={answerComponents}>
                              {preprocessMarkdown(autoWrapMath(a.studentAnswer))}
                            </ReactMarkdown>
                          </div>
                        ) : (
                          <span className="text-[13px] text-[var(--text-tertiary)]">（未作答）</span>
                        )}
                      </div>
                      {/* 客观错题：直接给正确答案（不依赖解析是否已生成） */}
                      {correctAnswerText && (
                        <div className="mt-1.5 px-3 py-2 bg-[var(--bg-base)] rounded-lg" data-testid={`result-correct-answer-${q.n}`}>
                          <span className="text-xs text-[var(--text-tertiary)]">正确答案：</span>
                          <div className="md-prose text-[13px] font-semibold text-[var(--success)] leading-[1.6]">
                            <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                              {preprocessMarkdown(normalizeAnswerMath(correctAnswerText))}
                            </ReactMarkdown>
                          </div>
                        </div>
                      )}
                      {/* 道法简答题判错：按标准答案采分点逐点核对（答对/缺少/错误） */}
                      {pointGroups.length > 0 && (
                        <div className="mt-1.5 px-3 py-2 bg-[var(--bg-base)] rounded-lg border-l-[3px] border-[var(--error)]" data-testid={`result-analysis-${q.n}`}>
                          <span className="text-xs font-semibold text-[var(--error)]">采分点核对：</span>
                          <ul className="mt-1 space-y-1 text-[13px] text-[var(--text-primary)] leading-[1.7]">
                            {pointGroups.map((g) => (
                              <li key={g.label}>
                                <span className="font-semibold">{g.label}：</span>
                                {g.items.join('；')}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {/* 模型判错：直接展示出错原因（简答/证明等非客观题） */}
                      {pointGroups.length === 0 && errorAnalysis && (
                        <div className="mt-1.5 px-3 py-2 bg-[var(--bg-base)] rounded-lg border-l-[3px] border-[var(--error)]" data-testid={`result-analysis-${q.n}`}>
                          <span className="text-xs font-semibold text-[var(--error)]">出错原因：</span>
                          <div className="md-prose mt-1 text-[13px] text-[var(--text-primary)] leading-[1.7]">
                            <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                              {preprocessMarkdown(normalizeAnswerMath(errorAnalysis))}
                            </ReactMarkdown>
                          </div>
                        </div>
                      )}
                      {/* 主观题无思路/解析：直接展示参考答案，供自评对照；不再另放「查看参考答案」按钮 */}
                      {referenceAnswerText && (
                        <div className="mt-1.5 px-3 py-2 bg-[var(--bg-base)] rounded-lg" data-testid={`result-reference-answer-${q.n}`}>
                          <span className="text-xs text-[var(--text-tertiary)]">参考答案：</span>
                          <div className="md-prose text-[13px] font-semibold text-[var(--text-primary)] leading-[1.6]">
                            <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                              {preprocessMarkdown(normalizeAnswerMath(referenceAnswerText))}
                            </ReactMarkdown>
                          </div>
                        </div>
                      )}
                      {/* 主观题 / 判题失败题：可自评（不选按错题处理） */}
                      {(subjective || failed) && !unscored && (
                        <div className="mt-2.5 flex flex-col gap-2">
                          {rec?.selfAssessment && (
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-[var(--text-tertiary)]">已自评：{rec.selfAssessment === 'correct' ? '做对了' : '做错了'}</span>
                            </div>
                          )}
                          {(rec?.needsSelfAssess || (failed && rec?.selfAssessment == null)) && onSelfAssess && (
                            <div className="flex items-center gap-2">
                              {!failed && (
                                <span className="text-xs text-[var(--text-secondary)]">对照参考答案，这题你做对了还是做错了？</span>
                              )}
                              <button
                                onClick={() => void handleSelfAssess(q.n, 'incorrect')}
                                disabled={assessingN != null}
                                className="px-3 py-1.5 rounded-lg border border-[var(--error)] text-[var(--error)] text-xs font-medium hover:bg-[#FCE8E6] transition-colors disabled:opacity-40"
                              >
                                我做错了
                              </button>
                              <button
                                onClick={() => void handleSelfAssess(q.n, 'correct')}
                                disabled={assessingN != null}
                                className="px-3 py-1.5 rounded-lg border border-[var(--success)] text-[var(--success)] text-xs font-medium hover:bg-[#E8F5EE] transition-colors disabled:opacity-40"
                              >
                                我做对了
                              </button>
                            </div>
                          )}
                          {assessError?.n === q.n && (
                            <span className="text-xs text-[var(--error)]">{assessError.message}</span>
                          )}
                        </div>
                      )}
                      {/* 无参考答案：不判对错、不计分、无自评按钮 */}
                      {unscored && !failed && (
                        <div className="mt-2.5">
                          <span className="text-xs text-[var(--text-tertiary)]">无参考答案 · 不计分</span>
                        </div>
                      )}
                      {/* 空答案守卫：不计对错 */}
                      {noAnswer && !failed && !subjective && (
                        <div className="mt-2.5">
                          <span className="text-xs text-[var(--text-tertiary)]">该题暂无标准答案，不计入对错</span>
                        </div>
                      )}
                      {/* 判定失败提示（有自评回调时显示可自评说明，下方有自评按钮） */}
                      {failed && (
                        <div className="mt-2 px-3 py-2 bg-[var(--bg-base)] rounded-lg">
                          <span className="text-xs text-[var(--text-tertiary)]">
                            {onSelfAssess ? 'AI 判定失败，请自评；不选按错题处理' : 'AI 判定失败，请稍后重试'}
                          </span>
                        </div>
                      )}
                      {/* 思路/解析：只展示题库中已有内容；按需生成页对无内容题提供生成入口。 */}
                      {showGenButton && (
                        <div className="mt-2.5 flex items-center gap-2">
                          {gen.phase !== 'streaming' && (
                            <button
                              onClick={handleGenButtonClick}
                              className="px-4 py-1.5 rounded-lg border border-[var(--warning)] bg-[var(--brand-100)] text-[var(--warning)] text-xs font-medium hover:bg-[var(--warning)] hover:text-white transition-colors"
                            >
                              {showExistingButton && expanded ? '收起解析' : '查看解析'}
                            </button>
                          )}
                        </div>
                      )}
                      {/* 按需生成解析区：选择模型 / 流式思考与正文 / 停止 / 错误与确认 */}
                      {gen.phase !== 'idle' && !(gen.phase === 'choose' && !!explanation) && (
                        <div className="mt-2.5 rounded-lg border border-[var(--bg-subtle)] bg-[var(--bg-base)] p-3" data-testid={`result-gen-${q.n}`}>
                          {gen.phase === 'choose' && (
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => questionId != null && void startGeneration(q.n, questionId, 'local')}
                                className="px-3 py-1.5 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-secondary)] text-xs font-medium hover:bg-[var(--bg-card)] transition-colors"
                              >
                                本地模型
                              </button>
                              <button
                                onClick={() => questionId != null && void startGeneration(q.n, questionId, 'cloud')}
                                className="px-3 py-1.5 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-secondary)] text-xs font-medium hover:bg-[var(--bg-card)] transition-colors"
                              >
                                云端模型
                              </button>
                            </div>
                          )}
                          {(gen.phase === 'streaming' || gen.phase === 'stopped' || gen.phase === 'error') && (
                            <>
                              {gen.reasoning && (
                                <StreamingReasoningBlock
                                  reasoning={gen.reasoning}
                                  streaming={gen.phase === 'streaming'}
                                />
                              )}
                              {gen.content && (
                                <div className="md-prose text-[13px] text-[var(--text-primary)] leading-[1.7]" data-testid={`result-gen-content-${q.n}`}>
                                  <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                                    {preprocessMarkdown(gen.content)}
                                  </ReactMarkdown>
                                </div>
                              )}
                              {gen.phase === 'streaming' && (
                                <div className="mt-2 flex items-center gap-2">
                                  <button
                                    onClick={() => abortByNRef.current[q.n]?.abort()}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-secondary)] text-xs font-medium hover:bg-[var(--bg-card)] transition-colors"
                                  >
                                    停止
                                  </button>
                                </div>
                              )}
                              {gen.phase === 'stopped' && (
                                <div className="mt-2 flex items-center gap-2">
                                  <span className="text-xs text-[var(--text-tertiary)]">已停止，未保存</span>
                                  <button
                                    onClick={() => setGenState(q.n, { phase: 'choose' })}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-secondary)] text-xs font-medium hover:bg-[var(--bg-card)] transition-colors"
                                  >
                                    重新生成
                                  </button>
                                </div>
                              )}
                              {gen.phase === 'error' && (
                                <div className="mt-2 flex flex-col gap-1.5">
                                  <span className="text-xs text-[var(--text-secondary)]">{gen.message}</span>
                                  <div>
                                    <button
                                      onClick={() => setGenState(q.n, { phase: 'choose' })}
                                      className="px-3 py-1.5 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-secondary)] text-xs font-medium hover:bg-[var(--bg-card)] transition-colors"
                                    >
                                      重试
                                    </button>
                                  </div>
                                </div>
                              )}
                            </>
                          )}
                          {gen.phase === 'confirm_cloud' && (
                            <div className="flex flex-col gap-2">
                              <span className="text-xs text-[var(--text-secondary)]">本地模型不可用，是否使用云端模型？</span>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => questionId != null && void startGeneration(q.n, questionId, 'cloud')}
                                  className="px-3 py-1.5 rounded-lg border border-[var(--brand-500)] text-[var(--brand-500)] text-xs font-medium hover:bg-[var(--brand-100)] transition-colors"
                                >
                                  使用云端模型
                                </button>
                                <button
                                  onClick={() => setGenState(q.n, { phase: 'choose' })}
                                  className="px-3 py-1.5 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-secondary)] text-xs font-medium hover:bg-[var(--bg-card)] transition-colors"
                                >
                                  取消
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  {/* 主观题展开：参考答案在上（无内容时参考答案已在卡片内直接展示，不重复） */}
                  {expanded && subjective && hasSolutionContent && referenceAnswerForN && (
                    <div className="px-4 pb-1 pt-3.5 pl-[50px]">
                      <div className="p-3.5 bg-[var(--bg-base)] rounded-[10px]">
                        <div className="text-xs font-semibold text-[var(--text-tertiary)] mb-1.5">参考答案</div>
                        <div className="md-prose text-[13px] text-[var(--text-primary)] leading-[1.7]">
                          {/* 与「你的答案」同口径：保留换行 + 裸 LaTeX 自动补 $（题库答案多为一行一步） */}
                          <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                            {preprocessMarkdown(normalizeAnswerMath(referenceAnswerForN))}
                          </ReactMarkdown>
                        </div>
                      </div>
                    </div>
                  )}
                  {/* Expanded explanation */}
                  {explanationExpanded && (
                    <div className="px-4 pb-3.5 pl-[50px]">
                      {reasoningByN[q.n] && (
                        <StreamingReasoningBlock reasoning={reasoningByN[q.n]} streaming={false} />
                      )}
                      <div className="p-3.5 bg-[var(--brand-100)] rounded-[10px] border-l-[3px] border-[var(--warning)]">
                        {a.errorType && (
                          <div className="text-xs font-semibold text-[var(--warning)] mb-1.5">错因：{a.errorType}</div>
                        )}
                        {approach && (
                          <div data-testid={`result-approach-${q.n}`} className="mb-3">
                            <div className="text-xs font-semibold text-[var(--warning)] mb-1">思路</div>
                            <div className="md-prose text-[13px] text-[var(--text-primary)] leading-[1.7]">
                              <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                                {preprocessMarkdown(normalizeAnswerMath(approach))}
                              </ReactMarkdown>
                            </div>
                          </div>
                        )}
                        {explanation && (
                          <div data-testid={`result-explanation-${q.n}`}>
                            <div className="text-xs font-semibold text-[var(--warning)] mb-1">解析</div>
                            <div className="md-prose text-[13px] text-[var(--text-primary)] leading-[1.7]">
                              <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={markdownComponents}>
                                {preprocessMarkdown(normalizeAnswerMath(explanation))}
                              </ReactMarkdown>
                            </div>
                          </div>
                        )}
                        {approach && !explanation && onDemandEnabled && canGenerate && gen.phase !== 'streaming' && (
                          <div className="mt-2">
                            <button
                              onClick={() => setGenState(q.n, { phase: 'choose' })}
                              className="px-3 py-1.5 rounded-lg border border-[var(--warning)] bg-[var(--bg-card)] text-[var(--warning)] text-xs font-medium hover:bg-[var(--warning)] hover:text-white transition-colors"
                            >
                              生成详解
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* ═══ Footer ═══ */}
        <div
          data-testid="answer-result-footer"
          className={`shrink-0 px-5 py-3 border-t border-[var(--bg-subtle)] flex flex-wrap items-center gap-3 ${
            footerExtra ? 'justify-between' : 'justify-center'
          }`}
        >
          {footerExtra && <div className="min-w-0">{footerExtra}</div>}
          <div className="ml-auto flex items-center justify-center gap-3">
            {onExport && (
              <button
                onClick={onExport}
                className="px-5 py-2.5 rounded-[10px] border border-[var(--bg-subtle)] text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-base)] transition-colors"
              >
                导出 PDF
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={primaryIconOnly ? primaryLabel : undefined}
              title={primaryIconOnly ? primaryLabel : undefined}
              className={
                primaryIconOnly
                  ? 'inline-flex h-12 w-12 items-center justify-center rounded-full border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] text-[var(--text-secondary)] hover:bg-[var(--bg-base)] hover:text-[var(--text-primary)] transition-colors'
                  : 'px-8 py-2.5 rounded-[10px] bg-[var(--brand-500)] text-white text-sm font-semibold hover:bg-[var(--brand-600)] transition-colors shadow-sm'
              }
            >
              {primaryIconOnly ? primaryIcon : (
                <>
                  {primaryIcon && <span className="inline-flex">{primaryIcon}</span>}
                  <span>{primaryLabel}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
