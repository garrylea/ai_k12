import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { QuestionRunner } from '@/components/business/answer/QuestionRunner';
import type { RunnerAnswerRecord, RunnerQuestion } from '@/components/business/answer/types';
import { AnswerResultList } from '@/components/business/AnswerResultList';
import { DiscussDrawer, DiscussIconButton } from '@/components/business/DiscussDrawer';
import { DraftPanel, DraftIconButton } from '@/components/business/DraftPanel';
import { RunExitGuard } from '@/components/business/answer/RunExitGuard';
import { VariationOfferCard } from '@/components/business/VariationOfferCard';
import { CelebrationOverlay } from '@/components/business';
import { Modal } from '@/components/base';
import type { PracticeQuestion } from '@/components/business/AnswerModal';
import {
  bumpTrainingErrorLevels,
  completeSpecialSession,
  getTrainingExplanations,
  getTrainingHint,
  getTrainingVariations,
  judgeTraining,
  selfAssessTraining,
  type TrainingErrorBookEntry,
  type TrainingVariationItem,
} from '@/services/api';
import { normalizeOptions } from './normalizeOptions';
import { newSessionUid } from '@/utils/sessionUid';
import { usePointsFeedback } from './points-feedback';
import { parseSubjectId, subjectName } from '@/constants';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';
import { PrintIconButton } from '@/components/business/print/PrintIconButton';
import { PrintPreview } from '@/components/business/print/PrintPreview';

/** 列表页写入的题单键（读后即删，防止刷新后重复进入旧题单）。 */
const SESSION_KEY = 'training:errors';

type Phase = 'answering' | 'result';

export default function ErrorPracticeRunPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const subjectId = parseSubjectId(searchParams.get('subjectId'));
  const subjectQuery = `?subjectId=${subjectId}`;
  // 作答历史 / 事务结算用的本轮练习会话 uid：判题、自评、收尾必须共用同一个
  const sessionUid = useMemo(() => newSessionUid(), []);

  const [phase, setPhase] = useState<Phase>('answering');
  const [hints, setHints] = useState<Record<string, string>>({});
  const [finalResults, setFinalResults] = useState<Record<string, RunnerAnswerRecord> | null>(null);
  // 「讲一讲」抽屉：打开时锚定当时题面（DiscussDrawer training 模式只需题面文本）
  const [discussQ, setDiscussQ] = useState<RunnerQuestion | null>(null);
  // 页面级草稿抽屉：始终可见图标，切题即清空（草稿不保存）
  const [draftOpen, setDraftOpen] = useState(false);
  // 末题提交后等待判题（本地大模型可能数秒）：等待页是独立视图，草稿面板与入口必须收起
  const [judging, setJudging] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [currentQ, setCurrentQ] = useState<RunnerQuestion | null>(null);
  // 退出确认（X 按钮）：answered 由 QuestionRunner 传出
  const [exitConfirm, setExitConfirm] = useState<{ open: boolean; answered: number }>({ open: false, answered: 0 });
  // X 确认后放行导航（同步置 ref.current=false 再 navigate，绕开 RunExitGuard 二次拦截——ref 是同步生效的）
  const guardRef = useRef(true);
  // null = mount 读取中（本页无异步请求，仅同步解析 sessionStorage 后立即落值）
  const [entries, setEntries] = useState<TrainingErrorBookEntry[] | null>(null);
  // 结果页错题思路/解析：末题后批量只读题库（key = q.n）；孤儿题（questionId null）不拉
  const [explanations, setExplanations] = useState<Record<string, string | null>>({});
  const [approaches, setApproaches] = useState<Record<string, string | null>>({});
  // 结果页变式提示卡（PRD §7.10）：null = 未查询/查询中；8s 补查的一次性 timer
  const [varPending, setVarPending] = useState<TrainingVariationItem[] | null>(null);
  const varRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // StrictMode 下 effect 会跑两次：ref 守卫保证「读 + 删」只执行一次，
  // 否则第二次读到空会误判为无题单而踢回列表页。
  const bootstrappedRef = useRef(false);

  // 甲类逐目标发分：分就在判题响应里，本页没有会话、**不调**完成接口。
  // 「什么时候弹什么」全交给共享决策模块（判错 / 未清错题 / 幂等命中都该静默）。
  const { award, celebrationProps } = usePointsFeedback();

  useEffect(() => {
    if (bootstrappedRef.current) return;
    bootstrappedRef.current = true;

    let parsed: TrainingErrorBookEntry[] = [];
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (raw) {
        const value: unknown = JSON.parse(raw);
        if (Array.isArray(value)) parsed = value as TrainingErrorBookEntry[];
      }
    } catch {
      // 解析失败视为空题单，回列表页
    }
    // 读后即删：无论内容是否有效都清掉，避免刷新/回退后带着旧题单重复进入
    sessionStorage.removeItem(SESSION_KEY);
    setEntries(parsed);

    // 作答页挂载不 reset：起始页刚做出的选择应沿用；刷新后 store 为空则重新询问。
    void useJudgeConsentStore.getState().ensure(subjectId);
  }, [subjectId]);

  // 空题单（直接访问 / 解析失败 / 刷新后读不到）回列表页
  useEffect(() => {
    if (entries !== null && entries.length === 0) {
      navigate(`/student/training/errors${subjectQuery}`, { replace: true });
    }
  }, [entries, navigate, subjectQuery]);

  // 卸载时清掉变式 8s 补查 timer（一次性 setTimeout，非轮询）
  useEffect(() => {
    return () => {
      if (varRetryTimerRef.current != null) clearTimeout(varRetryTimerRef.current);
    };
  }, []);

  // n（= String(errorBookId)）-> 错题条目映射
  const entryByN = useMemo(() => {
    const map = new Map<string, TrainingErrorBookEntry>();
    for (const e of entries ?? []) map.set(String(e.errorBookId), e);
    return map;
  }, [entries]);

  // 题号 = 题单里的 1-based 位置（作答历史回放用），不是 errorBookId
  const orderByN = useMemo(() => {
    const map = new Map<string, number>();
    (entries ?? []).forEach((e, i) => map.set(String(e.errorBookId), i + 1));
    return map;
  }, [entries]);

  // 结果页按需生成解析：q.n（= errorBookId）→ 真实 questionId；孤儿题（questionId null）跳过
  const explanationQuestionIdByN = useMemo<Record<string, number>>(
    () => Object.fromEntries(
      (entries ?? [])
        .filter((e): e is TrainingErrorBookEntry & { questionId: number } => e.questionId != null)
        .map((e) => [String(e.errorBookId), e.questionId]),
    ),
    [entries],
  );

  const questions: RunnerQuestion[] = useMemo(
    () =>
      (entries ?? []).map((e) => ({
        n: String(e.errorBookId),
        text: e.questionText,
        type: e.type ?? undefined,
        options: normalizeOptions(e.options),
        source: e.questionSource || e.source,
        questionNo: e.questionNo ?? undefined,
      })),
    [entries],
  );

  // AnswerResultList 的题目输入（n/text 与 RunnerQuestion 一致，共用 errorBookId 键）
  const resultQuestions: PracticeQuestion[] = useMemo(
    () => (entries ?? []).map((e, i) => ({
      n: String(e.errorBookId),
      text: e.questionText,
      // 题号 = 题单位次（errorBookId 是错题本行号，不是题号）
      noLabel: String(i + 1),
    })),
    [entries],
  );

  const handleSubmit = useCallback(
    async (q: RunnerQuestion, answer: string) => {
      const entry = entryByN.get(q.n);
      // Task 4 列表页已禁选孤儿题（questionId 为空进不了题单）
      if (!entry || entry.questionId == null) {
        throw new Error('该题未入库，无法判题');
      }
      // 发分是后端的事，这里只读响应；答对但本无未清错题（not_cleared）等 0 分由决策层静默
      // 带 sessionUid 走事务结算：主观题默认错并写作答历史，供自评确认时一次性落定。
      const res = await judgeTraining({
        questionId: entry.questionId,
        subjectId,
        studentAnswer: answer,
        source: 'error_practice',
        judgeConsent: useJudgeConsentStore.getState().consent ?? undefined,
        sessionUid,
        title: '错题练习',
        questionCount: questions.length,
        questionOrder: orderByN.get(q.n) ?? 1,
      });
      award({ pointsAwarded: res.pointsAwarded, awardReason: res.awardReason, title: '错题订正' });
      return res;
    },
    [entryByN, award, subjectId, sessionUid, questions.length, orderByN],
  );

  const handleRequestHint = useCallback(
    async (q: RunnerQuestion) => {
      const entry = entryByN.get(q.n);
      if (!entry || entry.questionId == null) {
        throw new Error('该题未入库，无法获取提示');
      }
      // 后端可能 503（AI 不可用）：直接 rethrow，QuestionRunner 内部 catch 置 hintState.error
      const res = await getTrainingHint(entry.questionId);
      setHints((prev) => ({ ...prev, [q.n]: res.hint }));
      return res.hint;
    },
    [entryByN],
  );

  // 变式提示卡（PRD §7.10）：错题 bump 后服务端已 fire-and-forget 生成变式（LLM 10-30s），
  // 立即查大概率还没落库——立即查一次，空则 8s 后补查一次（D7，非轮询），仍未命中静默
  //（错题本条目入口是兜底，不承诺）。errorBookId 缺省 = 查当前用户全部 pending 变式；
  // 结果页自评做错时只查这道题。查询失败 = null = 卡不渲染。
  const refreshVariationOffer = useCallback((errorBookId?: number) => {
    const fetchVarPending = () =>
      getTrainingVariations(errorBookId != null ? { errorBookId } : undefined)
        .then((r) => r.variations)
        .catch(() => null);
    void fetchVarPending().then((v) => {
      setVarPending(v);
      if ((v ?? []).length === 0) {
        if (varRetryTimerRef.current != null) clearTimeout(varRetryTimerRef.current);
        varRetryTimerRef.current = setTimeout(() => {
          void fetchVarPending().then((late) => setVarPending(late));
        }, 8000);
      }
    });
  }, []);

  const handleFinish = useCallback(
    async (results: Record<string, RunnerAnswerRecord>) => {
      setFinalResults(results);

      // 末题已答完 = 会话结束：立刻解除导航守卫，否则结果页「确认」的 navigate 会被
      // RunExitGuard 拦成「确认离开/继续答题」。守卫只保护「没答完就想走」。
      guardRef.current = false;

      // 专项会话收尾（Task 10）：置 completed_at，让作答历史里的本轮会话有结束状态。
      // best-effort：失败不阻断结果页（本页发分在判题响应里，不依赖这个端点）。
      completeSpecialSession(sessionUid).catch(() => {});

      // 仍错的题：递增错题级别（答对的由后端 judge 端点清零，failed 不算答错不 bump）
      // 待自评（needsSelfAssess）题在自评前还不知道对错，不能先按错 bump。
      const stillWrongIds = (entries ?? [])
        .filter((e) => {
          const r = results[String(e.errorBookId)];
          return r && !r.isCorrect && !r.failed && r.needsSelfAssess !== true;
        })
        .map((e) => e.errorBookId);

      if (stillWrongIds.length > 0) {
        try {
          await bumpTrainingErrorLevels(stillWrongIds);
        } catch {
          // best-effort：bump 失败不阻断结果页
        }
      }

      // 卡片文案是「本次仍错的错题」，故仅在仍错 >0 时走整套
      //（无仍错不查：查到旧 pending 也会因文案不符而不该弹）。
      if (stillWrongIds.length > 0) refreshVariationOffer();

      // 结果页先渲染：解析是后台补的（接口只读库，有就给、没有给 null），拉到再合并。
      // 以前 await 在 setPhase 之前，加上后端等在途生成，末题会卡在「判题中」60 秒
      // （2026-11-28 专项页同款问题，见 TargetedRunPage 注释）。
      setPhase('result');

      // 错题批量拉解析：孤儿题（questionId null）无解析不拉。
      // 客观题答错 + 主观题（self_assess，无论自评对错）都要解析。
      const wrongQids: number[] = [];
      for (const e of entries ?? []) {
        const r = results[String(e.errorBookId)];
        if (e.questionId == null || !r || r.failed) continue;
        if (!r.isCorrect || r.method === 'self_assess') wrongQids.push(e.questionId);
      }
      if (wrongQids.length > 0) {
        void getTrainingExplanations(wrongQids)
          .then(({ explanations: expls, approaches: approachMap }) => {
            const byN: Record<string, string | null> = {};
            const approachByN: Record<string, string | null> = {};
            for (const e of entries ?? []) {
              if (e.questionId != null && expls[e.questionId]) byN[String(e.errorBookId)] = expls[e.questionId];
              if (e.questionId != null && approachMap[e.questionId]) approachByN[String(e.errorBookId)] = approachMap[e.questionId];
            }
            setExplanations(byN);
            setApproaches(approachByN);
          })
          .catch(() => {
            // 拉取失败只影响解析入口，不阻断结果页
          });
      }
    },
    [entries, sessionUid, refreshVariationOffer],
  );

  // 结果页自评的参考答案映射（key = q.n）：判题记录已带出，缺省 null。
  const referenceAnswers = useMemo(
    () => Object.fromEntries(
      Object.entries(finalResults ?? {}).map(([n, r]) => [n, r.referenceAnswer ?? null]),
    ),
    [finalResults],
  );

  // 结果页统一自评：落库后把结论写回作答快照，消除「待自评」并即时刷新对错状态。
  const handleResultSelfAssess = useCallback(async (n: string, assessment: 'correct' | 'incorrect') => {
    const entry = entryByN.get(n);
    if (!entry || entry.questionId == null) throw new Error('该题未入库，无法自评');
    await selfAssessTraining({
      questionId: entry.questionId, subjectId, assessment, source: 'error_practice', sessionUid,
    });
    if (assessment === 'incorrect') {
      // 保持原内联自评语义：自评做错仍递增错题级别（best-effort，不阻断结果页）
      await bumpTrainingErrorLevels([entry.errorBookId]).catch(() => {});
      // 旧内联流程里这题在 handleFinish 前已是「判错」，会走变式查询；延迟自评后
      // 首轮收尾把它排除在 stillWrongIds 外，故这里补一次（只查本题，可能还在生成）。
      refreshVariationOffer(entry.errorBookId);
    }
    setFinalResults((prev) => {
      if (!prev?.[n]) return prev;
      return {
        ...prev,
        [n]: {
          ...prev[n],
          isCorrect: assessment === 'correct',
          method: 'self_assess',
          needsSelfAssess: false,
          selfAssessment: assessment,
        },
      };
    });
  }, [entryByN, subjectId, sessionUid, refreshVariationOffer]);

  // mount 读取中 / 空题单（正在被踢回列表页）：不渲染内容
  if (entries == null || entries.length === 0) return null;

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="relative h-screen flex flex-col p-4 sm:p-6 bg-[var(--bg-page)] text-[var(--text-primary)]">
        {phase === 'result' ? (
          <div className="flex-1 min-h-0 flex flex-col">
            {/* 变式提示卡槽位：varPending 为 null/空时连槽位都不渲染（宿主镜像卡片自身守卫），
                否则 AnswerResultList 会多画分隔线（同 remediation-offer-slot 的约定）。 */}
            {varPending != null && varPending.length > 0 && (
              <div className="shrink-0 px-1 pb-3" data-testid="variation-offer-slot">
                <VariationOfferCard variations={varPending} />
              </div>
            )}
            <div className="flex-1 min-h-0">
              <AnswerResultList
                questions={resultQuestions}
                answers={finalResults ?? {}}
                initialExplanations={explanations}
                initialApproaches={approaches}
                explanationQuestionIdByN={explanationQuestionIdByN}
                onSelfAssess={handleResultSelfAssess}
                referenceAnswers={referenceAnswers}
                onClose={() => navigate(`/student/training/errors${subjectQuery}`)}
                onExport={() => setPrintOpen(true)}
              />
            </div>
          </div>
        ) : (
          <>
            {/* 答题区与草稿面板并排：草稿占真实空间（不再是浮层遮挡），答题列随之被挤窄 */}
            <div className="flex-1 min-h-0 flex">
              <div className="relative flex-1 min-w-0 min-h-0 flex flex-col">
                <QuestionRunner
                  questions={questions}
                  subjectId={subjectId}
                  draftKeyPrefix="errp"
                  variant="embedded"
                  draftDisabled  // 内嵌草稿由页面级草稿面板替代（2026-09-07）
                  deferSelfAssess  // 训练轨统一在结果页自评（不在答题区内联自评）
                  enableHint
                  hints={hints}
                  onRequestHint={handleRequestHint}
                  headerActions={(q) => (
                    <DiscussIconButton onClick={() => setDiscussQ(q)} />
                  )}
                  onSubmit={handleSubmit}
                  onSelfAssess={async (q, assessment) => {
                    const entry = entryByN.get(q.n);
                    // 与判题同款守卫：孤儿题（questionId 为空）进不了自评落库
                    if (!entry || entry.questionId == null) throw new Error('该题未入库，无法自评');
                    await selfAssessTraining({
                      questionId: entry.questionId,
                      subjectId,
                      assessment,
                      source: 'error_practice',
                      // 与判题同一个会话 uid：自评确认据此回写作答历史的 is_correct
                      sessionUid,
                    });
                  }}
                  onFinish={handleFinish}
                  onQuestionChange={setCurrentQ}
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
                  draftKeyPrefix="errp"
                  onClose={() => setDraftOpen(false)}
                />
              )}
            </div>
            {discussQ && phase === 'answering' && (
              <DiscussDrawer
                mode="training"
                questionText={discussQ.text}
                // n = errorBookId，需经题单条目反查真实 questionId（孤儿题在列表页已禁选）
                questionId={entryByN.get(discussQ.n)?.questionId ?? undefined}
                onClose={() => setDiscussQ(null)}
              />
            )}
          </>
        )}

        {/* X 退出确认（带已答进度） */}
        {exitConfirm.open && (
          <Modal open onClose={() => setExitConfirm({ open: false, answered: 0 })} title="退出练习">
            <p className="text-sm text-[var(--text-secondary)]">
              已答 {exitConfirm.answered}/{questions.length} 题，退出后未作答的题目不再保留。确定退出吗？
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
                  navigate(`/student/training/errors${subjectQuery}`, { replace: true });
                }}
                className="h-10 px-4 rounded-[var(--radius-button)] bg-[var(--brand-500)] text-sm font-semibold text-white transition-colors hover:bg-[var(--brand-600)]"
              >
                确认退出
              </button>
            </div>
          </Modal>
        )}
        <PrintPreview
          open={printOpen}
          questions={questions}
          meta={{ subject: subjectName(subjectId) }}
          onClose={() => setPrintOpen(false)}
        />
        {/* 浏览器返回/路由跳转拦截（X 确认已同步置 guardRef.current=false 故不二次弹） */}
        <RunExitGuard
          guardRef={guardRef}
          title="离开练习"
          message="退出后未作答的题目将不再保留，确定要离开吗？"
          confirmLabel="确认离开"
        />
        {/* 段位晋升 / 全屏庆祝（决策表在 points-feedback，本页不自己判断何时弹） */}
        <CelebrationOverlay {...celebrationProps} />
      </div>
    </div>
  );
}
