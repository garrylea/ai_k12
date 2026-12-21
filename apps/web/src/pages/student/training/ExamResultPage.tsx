import { useEffect, useMemo, useRef, useState } from 'react';
import { paperQuestionKey } from '@/utils/questionSource';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AnswerResultList } from '@/components/business/AnswerResultList';
import { CloseIcon } from '@/components/business/answer/resultNavIcons';
import { CelebrationOverlay } from '@/components/business';
import { RemediationOfferCard } from '@/components/business/RemediationOfferCard';
import {
  getExamResults,
  getExamSession,
  getTrainingExplanations,
  selfAssessTraining,
  type ExamResultItem,
  type ExamSummary,
} from '@/services/api';
import { usePointsFeedback } from './points-feedback';
import { parseSubjectId, getTrainingSubject, subjectName } from '@/constants';

/**
 * 客观题总数。优先用后端 `objectiveCount`（模型判过的主观题不计入）；老服务端没有
 * 该字段时回退成 `totalCount - subjectiveCount`（旧口径）。
 */
function objectiveTotal(summary: ExamSummary): number {
  return summary.objectiveCount ?? summary.totalCount - (summary.subjectiveCount ?? 0);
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
 * 考试结果页：mount 校验会话已交卷（未交卷踢回答题页），拉取结果渲染
 * 得分卡（正确数/总题数/正确率大字）+ 逐题结果列表；确认返回考试列表。
 */
export default function ExamResultPage() {
  const { sessionId } = useParams();
  const sid = Number(sessionId);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const subjectId = parseSubjectId(searchParams.get('subjectId'));

  /**
   * 交卷发分结果由 `ExamRunPage` 经导航 state 交接（结果页自己的 `getExamResults`
   * 是 GET，**不补发分**）。**可选**：重复交卷 / 已交卷分支 / 从考试列表重新进入没有这个键，
   * 此时不弹任何积分反馈、也不报错。
   *
   * **只认一次**：react-router 把 state 存在 `history.state.usr` 上，浏览器 F5 会原样恢复 →
   * 不处理的话刷新结果页会重放一遍烟花（发分在服务端有 `dedupe_key`，不会重复加分，
   * 但 UI 讲了个假故事）。所以首个渲染先把它**抓进本地 state**（庆祝照常弹），
   * 紧接着把这条 history entry 的 state 剥掉（见下方 effect）；重挂载时 state 已不在，
   * 本地 state 也随重挂载清空 → 不会庆祝。用 `useState` 惰性初值，只读一次。
   */
  const [examPoints] = useState<ExamSummary['points'] | undefined>(
    () => (location.state as { points?: ExamSummary['points'] } | null)?.points,
  );

  /**
   * 这条 history entry 上是否真有「待消费的 points」。只认 `points` 键——
   * 本页只拥有这一个 state 契约，若未来别的来源往这条 entry 塞了无关 state，
   * 不该被本页顺手清掉（Finding 3）。
   */
  const hasPointsState =
    location.state != null && Object.prototype.hasOwnProperty.call(location.state, 'points');

  const { award, celebrationProps } = usePointsFeedback();
  // 只庆祝一次：StrictMode 双跑 effect、summary 后续更新都不得重复弹
  const celebratedRef = useRef(false);

  const [summary, setSummary] = useState<ExamSummary | null>(null);
  const isSelectedExam = summary?.scope === 'selected';
  const backPath = isSelectedExam && summary?.paperId
    ? `/student/training/exam/setup/${summary.paperId}?subjectId=${subjectId}`
    : `/student/training/exam?subjectId=${subjectId}`;
  const backLabel = isSelectedExam ? '返回试卷准备页' : '返回考试列表';
  const [items, setItems] = useState<ExamResultItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 解析：初始为 getExamResults 的题库 explanation；
  // mount 后对仍为空的题后台补拉（只读库，有就给、没有给 null），完成后合并。
  // 注意 analysis 是模型判错的出错原因，不并入解析。
  const [explanations, setExplanations] = useState<Record<string, string | null>>({});

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        // 未交卷（直接访问 / 会话仍进行中）：踢回答题页继续考试
        const s = await getExamSession(sid);
        if (cancelled) return;
        if (s.status !== 'submitted') {
          navigate(`/student/training/exam/run/${sid}?subjectId=${subjectId}`, { replace: true });
          return;
        }
        const res = await getExamResults(sid);
        if (cancelled) return;
        setSummary(res);
        setItems(res.items);

        // 初始解析：只取题库 explanation；analysis 是出错原因，不混入解析
        const base: Record<string, string | null> = {};
        const missingIds: number[] = [];
        for (const it of res.items) {
          // 解析只取题库 explanation；exam_answers.analysis 是模型判错的出错原因，不再当解析兜底
          const text = it.explanation;
          base[paperQuestionKey(it.questionNo, it.subNo)] = text;
          // 所有题都可能显示「查看解析」：题库有解析就应直接展示，不能只看错题
          if (text == null && it.questionId != null) {
            missingIds.push(it.questionId);
          }
        }
        setExplanations(base);

        // 后台补拉（不阻塞首屏）：批量端点只读库（有就给、没有给 null），合并非空结果
        if (missingIds.length > 0) {
          try {
            const { explanations: fetched } = await getTrainingExplanations(missingIds);
            if (cancelled) return;
            setExplanations((prev) => {
              const next = { ...prev };
              for (const it of res.items) {
                const v = fetched[it.questionId];
                if (v != null && next[paperQuestionKey(it.questionNo, it.subNo)] == null) next[paperQuestionKey(it.questionNo, it.subNo)] = v;
              }
              return next;
            });
          } catch {
            // 补拉失败：没有就保持无解析入口（结果页不展示“解析生成中…”占位）
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载考试结果失败');
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [sid, navigate, subjectId]);

  // 一次性消费：抓到 points 后立刻把导航 state 从 history entry 里剥掉（`state: null`）。
  // 上面已把值抓进本地 state，所以剥掉**不会**影响本次庆祝；剥掉后 F5 / 前进后退
  // 恢复到的 entry 不再带 points → 不再重放（见文件头与上方 examPoints 注释）。
  // 守卫只认「真有 points 键」的 state，别的 state 不碰（Finding 3）。
  // 注意声明在庆祝 effect 之前：同一次 commit 内先干净地清掉 history，再照常庆祝。
  useEffect(() => {
    if (!hasPointsState) return;
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [hasPointsState, location.pathname, location.search, navigate]);

  // 交卷是**大任务**：走全屏 task 庆祝（不是轻反馈）。副标题要等 summary 到位才拼得出，
  // 所以放在这里而不是 load 里；「什么时候弹什么」全交给共享决策模块——
  // 0 分 / 无 points 一律静默。
  // 副标题只写**分数**（客观题对几道 / 正确率）；积分那一行由 `CelebrationOverlay`
  // 自己渲染的 `+N 分` 独占，两处都拼会重复显示（Task 7c 评审 Finding 2）。
  useEffect(() => {
    if (celebratedRef.current || !examPoints || !summary) return;
    celebratedRef.current = true;
    award({
      pointsAwarded: examPoints.awarded,
      levelUp: examPoints.levelUp,
      title: `${subjectName(subjectId)}测验`,
      celebrate: {
        title: summary.scope === 'selected' ? '选题测试已交卷！' : '本套试卷已交卷！',
        subtitle: summary.totalCount === 0
          ? `本次无可计分题${(summary.unscoredCount ?? 0) > 0 ? ` · 无参考答案 ${summary.unscoredCount} 题` : ''}`
          : objectiveTotal(summary) === 0
            // 全主观卷（含模型判过、subjectiveCount 为 0 的情形）：没有客观题可报，
            // 不能渲染「客观题 0/0 · 正确率 0%」——那看起来像考砸了。
            ? `本次无客观题${(summary.subjectiveCount ?? 0) > 0 ? ` · 待自评 ${summary.subjectiveCount} 题` : ''}`
            : `客观题 ${summary.correctCount}/${objectiveTotal(summary)} · 正确率 ${summary.accuracy}%`
              + ((summary.partialCount ?? 0) > 0 ? `（含 ${summary.partialCount} 题部分得分）` : ''),
        primaryLabel: '查看成绩',
      },
    });
  }, [examPoints, summary, award, subjectId]);

  const resultQuestions = useMemo(
    () => (items ?? []).map((it) => ({
      n: paperQuestionKey(it.questionNo, it.subNo), text: it.text,
      material: it.materialText, materialUrl: it.materialUrl,
      materialPosition: it.materialPosition ?? null,
      subNo: it.subNo ?? null,
      // 结果页题号用卷内题号（26 / 26(1)），与作答页「试卷第 X 题」一致
      noLabel: paperQuestionKey(it.questionNo, it.subNo),
    })),
    [items],
  );

  // q.n（= questionNo）-> questionId 映射（单题刷新解析/自评用）；旧响应可能缺 questionId
  const questionIdByN = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const it of items ?? []) map.set(paperQuestionKey(it.questionNo, it.subNo), it.questionId);
    return map;
  }, [items]);

  // 结果页按需生成解析：q.n → questionId，跳过 null（不可生成的题不进入映射）
  const explanationQuestionIdByN = useMemo<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const [key, questionId] of questionIdByN) {
      if (typeof questionId === 'number') map[key] = questionId;
    }
    return map;
  }, [questionIdByN]);

  // AnswerResultList 的 AnswerRecord 映射：isCorrect 后端为 0|1|null（null = 主观题待自评 或 无参考答案）。
  // method 只透传 `no_standard_answer` —— 它决定「无参考答案 · 不计分」这一新分支；
  // 其余（unanswered / failed / exact / ai）保持旧语义（由 isCorrect===null 判 self_assess），
  // 否则学生跳题（method='unanswered'、isCorrect=0、有标准答案）会被当成「该题暂无标准答案」。
  // 解析统一走 explanations prop
  const answers = useMemo(() => {
    const map: Record<
      string,
      {
        isCorrect: boolean;
        method: string;
        studentAnswer: string;
        failed: boolean;
        needsSelfAssess: boolean;
        selfAssessment: 'correct' | 'incorrect' | null;
        unscored: boolean;
        referenceAnswer: string | null;
        analysis: string | null;
      }
    > = {};
    for (const it of items ?? []) {
      const key = paperQuestionKey(it.questionNo, it.subNo);
      // 客观题（选择/多选/判断）判完就是 exact 判定，结果页据此给错题显示「正确答案」；
      // 主观题保持 ''（自评/跳题都靠 needsSelfAssess / unscored 分流）。
      const objectiveType = it.type === 'choice' || it.type === 'multi_choice' || it.type === 'true_false';
      map[key] = {
        isCorrect: it.isCorrect === 1,
        method: it.method === 'no_standard_answer'
          ? 'no_standard_answer'
          : (it.isCorrect === null ? 'self_assess' : (objectiveType ? 'exact' : '')),
        studentAnswer: it.answerText ?? '',
        failed: false,
        // 后端 needsSelfAssessment 只看 method，重进结果页会把已自评题再当待自评；
        // 这里以 selfAssessment 为空为准（无参考答案题永不要求自评）。
        needsSelfAssess:
          it.selfAssessment == null &&
          (it.needsSelfAssessment === true || (it.isCorrect === null && it.method !== 'no_standard_answer')),
        selfAssessment: it.selfAssessment ?? null,
        unscored: it.method === 'no_standard_answer',
        referenceAnswer: it.answer ?? null,
        analysis: it.analysis ?? null,
      };
    }
    return map;
  }, [items]);

  // 参考答案映射（key = q.n）：主观题自评时对照展示
  const referenceAnswers = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const it of items ?? []) map[paperQuestionKey(it.questionNo, it.subNo)] = it.answer ?? null;
    return map;
  }, [items]);

  // 与后端 examWrongIds 同口径：只数 is_correct === 0。
  // 自评为「做错」的主观题（isCorrect === null）不算——后端不为它建相似题组，
  // 前端若算进去，卡片会承诺一个后端不会兑现的数字。
  // 补偿套题入口按学科配置放行（只有数学 supportsRemediation=true，后端 remediation 也只认数学卷）。
  const remediationWrongCount = (items ?? []).filter((it) => it.isCorrect === 0).length;
  const remediationSupported = getTrainingSubject(subjectId)?.supportsRemediation === true;

  // 镜像 RemediationOfferCard 自身的守卫（RemediationOfferCard.tsx:17 的
  // `wrongCount === 0 || sessionId == null || state === 'done'`，宿主只能知道前两项）。
  // 宿主必须自己知道卡片会不会渲染：本页槽位挂在**始终渲染**的 headerExtra 块里，
  // 若无条件渲染槽位，全对试卷的分数卡下方会多出一条 16px 空白条。
  // 卡片内部 state === 'done'（点「生成练习」/「跳过」后自隐）宿主观察不到，故槽位另加 empty:hidden 兜底。
  const remediationOfferVisible = remediationSupported && remediationWrongCount > 0 && sid != null;

  // 自评提交后更新本地态（消除 needsSelfAssess / 记录 selfAssessment），未自评横幅随之消失
  const handleSelfAssess = async (n: string, assessment: 'correct' | 'incorrect') => {
    const qid = questionIdByN.get(n);
    if (qid == null) return;
    await selfAssessTraining({
      questionId: qid,
      subjectId,
      assessment,
      source: 'exam',
      sourceRefId: sid,
    });
    setItems((prev) =>
      (prev ?? []).map((it) =>
        paperQuestionKey(it.questionNo, it.subNo) === n ? { ...it, selfAssessment: assessment, needsSelfAssessment: false } : it,
      ),
    );
  };

  // mount 读取中 / 加载失败：不渲染结果
  if (items == null) {
    return (
      <div className="student-theme-container" data-theme="student-day" data-school="junior">
        <div className="flex h-screen flex-col items-center justify-center gap-4 bg-[var(--bg-page)] text-[var(--text-primary)]">
          {error ? (
            <>
              <p className="text-sm text-[var(--text-secondary)]">{error}</p>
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
              <p className="text-sm text-[var(--text-secondary)]">正在加载考试结果…</p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
        <AnswerResultList
          questions={resultQuestions}
          answers={answers}
          initialExplanations={explanations}
          explanationQuestionIdByN={explanationQuestionIdByN}
          referenceAnswers={referenceAnswers}
          onSelfAssess={handleSelfAssess}
          headerExtra={
            summary && (
              <div>
                {(() => {
                  // 未自评横幅：主观题尚未完成自评时提示（自评提交后 items 更新，横幅消失）。
                  // 无参考答案的题（method='no_standard_answer'）同样 isCorrect===null，但不能自评，必须排除。
                  const unassessed = (items ?? []).filter(
                    (it) => it.isCorrect === null && it.selfAssessment == null && it.method !== 'no_standard_answer',
                  ).length;
                  if (unassessed > 0) {
                    return (
                      <div className="flex items-center justify-center gap-2 py-2 bg-[var(--brand-100)] text-[13px] text-[var(--warning)]">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                          <circle cx="12" cy="12" r="10" />
                          <path d="M12 8v4" />
                          <path d="M12 16h.01" />
                        </svg>
                        还有 {unassessed} 题未自评，请在下方列表完成自评
                      </div>
                    );
                  }
                  return null;
                })()}
                <div className="flex items-center justify-center gap-10 py-5">
                  {summary.totalCount === 0 ? (
                    <div className="text-center">
                      <div className="text-base font-semibold text-[var(--text-secondary)]">本次无可计分题</div>
                      {(summary.unscoredCount ?? 0) > 0 && (
                        <div className="mt-1.5 text-xs text-[var(--text-tertiary)]">
                          {`无参考答案 ${summary.unscoredCount} 题 · 不计分`}
                        </div>
                      )}
                    </div>
                  ) : objectiveTotal(summary) === 0 ? (
                    // 全主观卷：没有客观题可计，不渲染 0/0 与 0% 的分数卡。
                    <div className="text-center">
                      <div className="text-base font-semibold text-[var(--text-secondary)]">本次无客观题</div>
                      {(summary.subjectiveCount ?? 0) > 0 && (
                        <div className="mt-1.5 text-xs text-[var(--text-tertiary)]">
                          {`待自评 ${summary.subjectiveCount} 题`}
                        </div>
                      )}
                      {(summary.unscoredCount ?? 0) > 0 && (
                        <div className="mt-1.5 text-xs text-[var(--text-tertiary)]">
                          {`无参考答案 ${summary.unscoredCount} 题 · 不计分`}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="text-center">
                        <div className="font-mono text-4xl font-bold leading-none text-[var(--success)]">{summary.correctCount}</div>
                        <div className="mt-1.5 text-xs text-[var(--text-secondary)]">客观题答对</div>
                      </div>
                      <div className="h-10 w-px bg-[var(--bg-subtle)]" aria-hidden="true" />
                      <div className="text-center">
                        <div className="font-mono text-4xl font-bold leading-none text-[var(--text-primary)]">
                          {objectiveTotal(summary)}
                        </div>
                        <div className="mt-1.5 text-xs text-[var(--text-secondary)]">客观题总数</div>
                      </div>
                      <div className="h-10 w-px bg-[var(--bg-subtle)]" aria-hidden="true" />
                      <div className="text-center">
                        <div className="font-mono text-4xl font-bold leading-none text-[var(--brand-500)]">{summary.accuracy}%</div>
                        <div className="mt-1.5 text-xs text-[var(--text-secondary)]">客观题正确率</div>
                      </div>
                      {(summary.subjectiveCount ?? 0) > 0 && (
                        <>
                          <div className="h-10 w-px bg-[var(--bg-subtle)]" aria-hidden="true" />
                          <div className="text-center">
                            <div className="font-mono text-4xl font-bold leading-none text-[var(--brand-500)]">{summary.subjectiveCount}</div>
                            <div className="mt-1.5 text-xs text-[var(--text-secondary)]">待自评</div>
                          </div>
                        </>
                      )}
                      {(summary.unscoredCount ?? 0) > 0 && (
                        <>
                          <div className="h-10 w-px bg-[var(--bg-subtle)]" aria-hidden="true" />
                          <div className="text-center">
                            <div className="font-mono text-4xl font-bold leading-none text-[var(--text-tertiary)]">{summary.unscoredCount}</div>
                            <div className="mt-1.5 text-xs text-[var(--text-secondary)]">无参考答案（不计分）</div>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </div>
                {/* 错题补偿套题询问卡槽位：remediationOfferVisible 为假时连槽位都不渲染，
                    否则始终渲染的 headerExtra 块里会多出一条空白条 */}
                {remediationOfferVisible && (
                  <div className="px-5 pb-4 empty:hidden" data-testid="remediation-offer-slot">
                    <RemediationOfferCard source="exam" sessionId={sid} wrongCount={remediationWrongCount} />
                  </div>
                )}
              </div>
            )
          }
          primaryLabel={backLabel}
          primaryIcon={isSelectedExam ? <CloseIcon /> : undefined}
          primaryIconOnly={isSelectedExam}
          onClose={() => navigate(backPath)}
        />
      </div>
      {/* 段位晋升 / 交卷全屏庆祝（决策表在 points-feedback，本页不自己判断何时弹） */}
      <CelebrationOverlay {...celebrationProps} />
    </div>
  );
}
