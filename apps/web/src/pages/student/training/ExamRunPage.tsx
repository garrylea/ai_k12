import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { paperQuestionKey } from '@/utils/questionSource';
import { QuestionRunner } from '@/components/business/answer/QuestionRunner';
import { RunExitGuard } from '@/components/business/answer/RunExitGuard';
import { DraftPanel, DraftIconButton } from '@/components/business/DraftPanel';
import { PrintIconButton } from '@/components/business/print/PrintIconButton';
import { PrintPreview } from '@/components/business/print/PrintPreview';
import type { RunnerQuestion } from '@/components/business/answer/types';
import {
  ApiError,
  getExamSession,
  submitExamAnswer,
  submitExamSession,
  type ExamSessionInfo,
  type JudgeResult,
} from '@/services/api';
import { normalizeOptions } from './normalizeOptions';
import { parseSubjectId, subjectName } from '@/constants';
import { BackButton } from '@/components/base';
import { useParentUnlocked } from '@/kiosk/parentUnlockContext';

/** 列表页开考时写入的会话键（读后即删，防止刷新后重复消费旧会话）。 */
const SESSION_KEY = 'exam:session';

/** 续考/刷新时恢复当时题位用的键（按考试会话隔离，存题目标识 q.n）。 */
function currentQuestionKey(sessionId: number): string {
  return `exam:current-question:${sessionId}`;
}

/** 剩余时间低于该秒数时倒计时变红（--error）。 */
const LOW_TIME_SECONDS = 5 * 60;

interface DeadlineAnchor {
  deadlineAtMs: number;
  /** 服务端时钟 - 浏览器时钟；按每次响应重算，避免本机时钟偏差影响考试。 */
  clockOffsetMs: number;
}

function remainingFromDeadline(anchor: DeadlineAnchor): number {
  return Math.max(0, Math.ceil((anchor.deadlineAtMs - (Date.now() + anchor.clockOffsetMs)) / 1000));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const SPINNER_SVG = (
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

/**
 * 考试进行页：限时答题 + 倒计时 + 续考恢复 + 归零自动交卷。
 * 常规不做页内退出；**家长主动解除锁定后**才在标题行给一个返回考试列表的入口
 * （spec 2026-11-12，PC App 专注模式下紧急退出）。答完末题即视为交卷（QuestionRunner onFinish）。
 */
export default function ExamRunPage() {
  const { sessionId } = useParams();
  const sid = Number(sessionId);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const subjectId = parseSubjectId(searchParams.get('subjectId'));

  const [session, setSession] = useState<ExamSessionInfo | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  /** 已答题号集合（n = String(questionNo)）：续考恢复的 answered + 本地成功提交（Set 去重，重交不重复计数）。 */
  const [answeredNs, setAnsweredNs] = useState<Set<string>>(new Set());
  // 页面级草稿抽屉：考试中始终可见图标；交卷等待/结果阶段不渲染抽屉
  const [draftOpen, setDraftOpen] = useState(false);
  // 末题交卷等待（保存答案 / 等交卷接口）：等待页是独立视图，草稿面板与入口必须收起
  const [judging, setJudging] = useState(false);
  // 导出 PDF：考试中可打印整卷题干（不带答案，避免开考时泄题）
  const [printOpen, setPrintOpen] = useState(false);
  const [currentQ, setCurrentQ] = useState<RunnerQuestion | null>(null);
  const deadlineAnchorRef = useRef<DeadlineAnchor | null>(null);
  /** 交卷去重：倒计时归零与 onFinish 可能并发触发。 */
  const submittingRef = useRef(false);
  /** 倒计时归零时先经它把回答区未提交的答案自动提交（QuestionRunner 挂载后写入）。 */
  const flushAnswerRef = useRef<(() => Promise<void>) | null>(null);
  // 交卷成功跳结果页前放行导航（同步置 ref.current=false 再 navigate，绕开 RunExitGuard 拦截——ref 是同步生效的）
  const guardRef = useRef(true);
  /** 家长主动解除锁定后，本页才给返回入口（未解锁时学生没有任何可见出口，这是既有设计）。 */
  const unlockedByParent = useParentUnlocked();
  // StrictMode 下 effect 会跑两次：ref 守卫保证 sessionStorage「读 + 删」只执行一次，
  // 否则第二次读到空会误判为无会话（走服务端拉取虽然也能恢复，但语义上应消费新开卷数据）。
  const bootstrappedRef = useRef(false);
  // 刷新/续考恢复的题位（QuestionRunner 只认初始 startIndex，须在 setSession 前同步写好）
  const startIndexRef = useRef(0);

  // mount：优先 sessionStorage（列表页刚开的卷），无则 getExamSession（刷新/续考恢复）
  useEffect(() => {
    if (bootstrappedRef.current) return;
    bootstrappedRef.current = true;

    const boot = async () => {
      let info: ExamSessionInfo | null = null;
      try {
        const raw = sessionStorage.getItem(SESSION_KEY);
        if (raw) {
          const value: unknown = JSON.parse(raw);
          if (
            typeof value === 'object' &&
            value != null &&
            'sessionId' in value &&
            (value as ExamSessionInfo).sessionId === sid
          ) {
            info = value as ExamSessionInfo;
          }
        }
      } catch {
        // 解析失败视为无会话，走续考恢复
      }
      // 读后即删：无论内容是否有效都清掉，避免刷新/回退后带着旧会话重复进入
      sessionStorage.removeItem(SESSION_KEY);

      if (!info) {
        try {
          info = await getExamSession(sid);
        } catch (err) {
          setLoadError(err instanceof Error ? err.message : '加载考试失败');
          return;
        }
      }
      if (!info) return;

      // 已交卷（如别处已自动收卷）：直接去结果页
      if (info.status === 'submitted') {
        try {
          sessionStorage.removeItem(currentQuestionKey(sid));
        } catch {
          // ignore
        }
        navigate(`/student/training/exam/result/${sid}?subjectId=${subjectId}`, { replace: true });
        return;
      }
      const savedN = (() => {
        try {
          return sessionStorage.getItem(currentQuestionKey(sid));
        } catch {
          return null;
        }
      })();
      const restoredIdx = savedN
        ? info.questions.findIndex(
            (q) => paperQuestionKey(q.questionNo, q.subNo) === savedN,
          )
        : -1;
      startIndexRef.current = restoredIdx >= 0 ? restoredIdx : 0;
      setSession(info);
      const deadlineAtMs = Date.parse(info.deadlineAt);
      const serverNowEstimateMs = Number.isFinite(deadlineAtMs)
        ? deadlineAtMs - info.remainingSeconds * 1000
        : Date.now();
      const anchor: DeadlineAnchor = {
        deadlineAtMs: Number.isFinite(deadlineAtMs)
          ? deadlineAtMs
          : Date.now() + info.remainingSeconds * 1000,
        clockOffsetMs: serverNowEstimateMs - Date.now(),
      };
      deadlineAnchorRef.current = anchor;
      setRemainingSeconds(remainingFromDeadline(anchor));
      // 续考恢复的已答进度（answered 键为 questionId 的字符串形态）
      const answeredKeys = new Set(Object.keys(info.answered ?? {}));
      setAnsweredNs(
        new Set(
          info.questions
            .filter((q) => answeredKeys.has(String(q.questionId)))
            .map((q) => paperQuestionKey(q.questionNo, q.subNo)),
        ),
      );
    };

    void boot();
  }, [sid, navigate, subjectId]);

  // 倒计时：每次都由服务端截止时间反推，而不是在上一次显示值上减一。
  // 页面隐藏/挂起会让 interval 暂停或降频；回到前台时下面的事件会立即按真实时间校正。
  useEffect(() => {
    if (session == null) return;
    const tick = () => {
      const anchor = deadlineAnchorRef.current;
      if (anchor) setRemainingSeconds(remainingFromDeadline(anchor));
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
  }, [session]);

  // 交卷（倒计时归零自动交卷与末题答完 onFinish 共用；submittingRef 去重）
  const handleSubmitExam = useCallback(async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitError(null);
    try {
      const summary = await submitExamSession(sid);
      try {
        sessionStorage.removeItem(currentQuestionKey(sid));
      } catch {
        // ignore
      }
      guardRef.current = false;
      // 交卷发分结果经导航 state 交给结果页：`getExamResults` 是 GET、不补发分，
      // 不在这里接住就永远拿不到。积分为可选（幂等/早退分支响应里没有这个键）——
      // 没有就**整个不带 state**：否则 history entry 上会挂一个 `{ points: undefined }`，
      // 结果页的 `location.state == null` 哨兵永远为假，白白触发一次 replace 导航。
      const to = `/student/training/exam/result/${sid}?subjectId=${subjectId}`;
      navigate(to, summary.points ? { replace: true, state: { points: summary.points } } : { replace: true });
    } catch (err) {
      submittingRef.current = false;
      setSubmitError(err instanceof Error ? err.message : '交卷失败，请重试');
    }
  }, [sid, navigate, subjectId]);

  // 到点自动交卷：先把回答区里尚未提交的答案自动提交（等同帮学生点一次「提交」），保存完成后再收卷。
  // 补交失败不阻断收卷：已提交的答案照常判分；失败重试交卷也走同一入口。
  const handleSubmitExamWithFlush = useCallback(async () => {
    try {
      await flushAnswerRef.current?.();
    } catch {
      // 补交失败由 QuestionRunner 自己提示，这里只保证继续收卷
    }
    await handleSubmitExam();
  }, [handleSubmitExam]);

  // 倒计时归零：自动补交当前答案后收卷
  useEffect(() => {
    if (session == null || remainingSeconds == null || remainingSeconds > 0) return;
    void handleSubmitExamWithFlush();
  }, [remainingSeconds, session, handleSubmitExamWithFlush]);

  const questions = useMemo<RunnerQuestion[]>(
    () =>
      (session?.questions ?? []).map((q) => ({
        n: paperQuestionKey(q.questionNo, q.subNo),
        text: q.text,
        type: q.type,
        options: normalizeOptions(q.options),
        material: q.materialText,
        materialUrl: q.materialUrl,
        materialPosition: q.materialPosition ?? null,
        subNo: q.subNo ?? null,
      })),
    [session],
  );

  // 打印题单：在 questions 基础上补题源与卷内题号，印出「来源：卷名 · 试卷第 N 题」。
  // 不直接加进 questions——作答页在卷名标题下，不重复显示每题来源。
  const printQuestions = useMemo<RunnerQuestion[]>(
    () =>
      (session?.questions ?? []).map((q) => ({
        n: paperQuestionKey(q.questionNo, q.subNo),
        text: q.text,
        type: q.type,
        options: normalizeOptions(q.options),
        material: q.materialText,
        materialUrl: q.materialUrl,
        materialPosition: q.materialPosition ?? null,
        subNo: q.subNo ?? null,
        source: q.source ?? null,
        questionNo: q.questionNo ?? null,
      })),
    [session],
  );

  // n（= String(questionNo)）-> questionId 映射（提交答案用后端 questionId）
  const questionIdMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of session?.questions ?? []) map.set(paperQuestionKey(q.questionNo, q.subNo), q.questionId);
    return map;
  }, [session]);

  // 续考/刷新恢复：后端 getSession 的 answered 以 questionId 为键存作答文本，
  // 转成 q.n（= questionNo）为键的初始作答映射喂给 QuestionRunner，回看已答题目才不为空。
  // 新开卷（sessionStorage 会话）无 answered，返回 undefined。
  const initialAnswers = useMemo<Record<string, string> | undefined>(() => {
    const info = session;
    if (!info?.answered) return undefined;
    const map: Record<string, string> = {};
    for (const q of info.questions) {
      const a = info.answered[String(q.questionId)];
      if (a?.answerText) map[paperQuestionKey(q.questionNo, q.subNo)] = a.answerText;
    }
    return Object.keys(map).length > 0 ? map : undefined;
  }, [session]);

  const handleSubmit = useCallback(
    async (q: RunnerQuestion, answer: string) => {
      const questionId = questionIdMap.get(q.n);
      if (questionId == null) throw new Error('题目数据异常');
      try {
        await submitExamAnswer(sid, questionId, answer);
        setAnsweredNs((prev) => {
          if (prev.has(q.n)) return prev;
          const next = new Set(prev);
          next.add(q.n);
          return next;
        });
        // 后端白名单不回传对错；占位 JudgeResult 仅为满足组件契约（结果页从 getExamResults 拉真数据，
        // 发分在交卷响应里，这里恒 0）
        return { questionId: 0, isCorrect: true, method: 'exact', analysis: null, pointsAwarded: 0 } as JudgeResult;
      } catch (err) {
        if (err instanceof ApiError && (err.code === 4101 || err.code === 4102)) {
          try {
            sessionStorage.removeItem(currentQuestionKey(sid));
          } catch {
            // ignore
          }
          guardRef.current = false;
          navigate(`/student/training/exam/result/${sid}?subjectId=${subjectId}`, { replace: true });
        }
        throw err;
      }
    },
    [sid, questionIdMap, navigate, subjectId],
  );

  const handleQuestionChange = useCallback((q: RunnerQuestion) => {
    setCurrentQ(q);
    try {
      sessionStorage.setItem(currentQuestionKey(sid), q.n);
    } catch {
      // 存储不可用只影响刷新恢复题位，不阻断考试
    }
  }, [sid]);

  const handleFinish = useCallback(() => {
    void handleSubmitExam();
  }, [handleSubmitExam]);

  // mount 读取中 / 加载失败：不渲染答题区
  if (session == null) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="relative flex h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] text-[var(--text-primary)]">
          {loadError ? (
            <>
              <p className="text-sm text-[var(--text-secondary)]">{loadError}</p>
              <button
                onClick={() => navigate(`/student/training/exam?subjectId=${subjectId}`)}
                className="h-10 rounded-[var(--radius-button)] border border-[var(--bg-subtle)] px-4 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-base)]"
              >
                返回考试列表
              </button>
            </>
          ) : (
            <>
              {SPINNER_SVG}
              <p className="text-sm text-[var(--text-secondary)]">正在加载考试…</p>
            </>
          )}
        </div>
      </div>
    );
  }

  const remaining = remainingSeconds ?? 0;
  const isSelectedExam = session.scope === 'selected';
  const examKindLabel = isSelectedExam ? '选题测试' : '考试';
  // 页眉带上试卷来源（exam_papers.title）；老会话没有该字段时退回只印学科与题数
  const paperSource = session.paperTitle?.trim();
  const printTitle = paperSource
    ? `${subjectName(subjectId)}${examKindLabel} · ${paperSource}（${questions.length} 题）`
    : `${subjectName(subjectId)}${examKindLabel} · ${questions.length} 题`;

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="relative flex h-screen flex-col p-4 sm:p-6 bg-[var(--bg-page)] text-[var(--text-primary)]">
        {/* 答题区与草稿面板并排：草稿占真实空间（不再是浮层遮挡），答题列随之被挤窄 */}
        <div className="flex-1 min-h-0 flex">
          <div className="flex-1 min-w-0 min-h-0 flex flex-col">
            <QuestionRunner
              questions={questions}
              startIndex={startIndexRef.current}
              subjectId={subjectId}
              draftKeyPrefix={`exam-${sid}`}
              variant="embedded"
              draftDisabled  // 内嵌草稿由页面级草稿面板替代（2026-09-07）
              showResultFeedback={false}
              blockingSubmit
              // 标题用**原始题号**（q.n = 卷内 question_no），不用顺序位 idx+1：
              // needs_review 题被 is_active=0 过滤后，顺序位会整体前移，页面
              // 「第8题」实际是题9（2026-11-03 汇文事故）。用题号后，隐藏题
              // 只会让题号跳号（学生知道该题没进本次考试），不会张冠李戴。
              title={(idx) => `第 ${questions[idx]?.n ?? idx + 1} 题`}
              onQuestionChange={handleQuestionChange}
              onJudgingChange={setJudging}
              initialAnswers={initialAnswers}
              flushAnswerRef={flushAnswerRef}
              // 超时等待由本页全屏层统一展示：末题自动补交后 QuestionRunner 会进入
              // judging 态再画一套「正在交卷」，和全屏层叠成两份等待信息，这里置空。
              judgingSlot={remaining <= 0 ? <></> : undefined}
              // 家长解锁后的出口：贴标题行最左侧（左上角），图标右侧带「退出」二字。
              // 只在这里给入口——未解锁时学生没有任何可见出口（既有设计）。
              headerLeading={
                unlockedByParent ? (
                  <BackButton
                    to={`/student/training/exam?subjectId=${subjectId}`}
                    label="退出"
                    ariaLabel="退出考试"
                  />
                ) : null
              }
              headerExtra={
                <div className="flex shrink-0 items-center gap-4">
                  <span className="text-sm text-[var(--text-secondary)]">
                    已答 {answeredNs.size}/{questions.length}
                  </span>
                  <span
                    className="font-mono text-2xl font-bold tabular-nums"
                    style={{ color: remaining < LOW_TIME_SECONDS ? 'var(--error)' : 'var(--text-primary)' }}
                    aria-label="剩余时间"
                  >
                    {pad2(Math.floor(remaining / 60))}:{pad2(remaining % 60)}
                  </span>
                </div>
              }
              onSubmit={handleSubmit}
              onFinish={handleFinish}
            />
          </div>
          {!judging && draftOpen && currentQ && (
            <DraftPanel
              questionId={currentQ.n}
              draftKeyPrefix={`exam-${sid}`}
              onClose={() => setDraftOpen(false)}
            />
          )}
        </div>

        {/* 导出常驻；草稿按钮随面板开合。页面背景层右上角 absolute 定位（居中答题列之外），
            仅面板收起时显示草稿入口（展开时面板头部自带收起按钮）。
            DOM 顺序：草稿这行排在最前，交卷失败层（fixed z-[60]）等浮层才能盖住它。 */}
        <div className="absolute top-4 right-4 flex items-center gap-2">
          <PrintIconButton onClick={() => setPrintOpen(true)} />
          {!judging && !draftOpen && <DraftIconButton onClick={() => setDraftOpen(true)} />}
        </div>

        {/* 打印预览：整卷题干与选项，不带答案（考试中不泄露答案） */}
        <PrintPreview
          open={printOpen}
          questions={printQuestions}
          meta={{
            subject: subjectName(subjectId),
            title: printTitle,
          }}
          onClose={() => setPrintOpen(false)}
        />

        {/* 常规无页内退出；家长解锁后标题行有返回入口。拦截浏览器返回/刷新（计时不停，可续考） */}
        <RunExitGuard
          guardRef={guardRef}
          blockBeforeUnload
          title="离开考试"
          message={isSelectedExam
            ? '离开后计时不会暂停，可回到准备页重选相同题号继续。确认离开吗？'
            : '离开后计时不会暂停，可从考试列表续考返回。确认离开吗？'}
          confirmLabel="确认离开"
          cancelLabel="继续考试"
        />

        {remaining <= 0 && (
          <div
            className="fixed inset-0 z-[55] flex items-center justify-center bg-[var(--bg-page)]"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col items-center gap-3 text-center">
              {SPINNER_SVG}
              <p className="text-base font-semibold text-[var(--text-primary)]">考试时间已到，正在交卷</p>
              <p className="text-sm text-[var(--text-secondary)]">正在保存当前答案并交卷，请稍候</p>
            </div>
          </div>
        )}

        {/* 交卷失败重试层（QuestionRunner 此时停在提交等待态，交卷成功即跳结果页） */}
        {submitError && (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40"
            role="alertdialog"
            aria-modal="true"
            aria-label="交卷失败"
          >
            <div className="mx-4 w-full max-w-sm rounded-2xl bg-[var(--bg-card)] p-6 text-center shadow-xl">
              <h2 className="text-base font-bold text-[var(--text-primary)]">交卷失败</h2>
              <p className="mt-2 text-sm text-[var(--text-secondary)]">{submitError}</p>
              <button
                onClick={() => void handleSubmitExamWithFlush()}
                className="mt-4 h-10 w-full rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)]"
              >
                重试交卷
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
