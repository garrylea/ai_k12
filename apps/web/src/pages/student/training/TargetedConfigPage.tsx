import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Card, PageHeader, Skeleton } from '@/components/base';
import { StudentAccountActions } from '@/components/business';
import {
  getKnowledgePoints,
  getModelSpecials,
  getPaperPositions,
  startTargetedPractice,
  type TrainingKnowledgePoint,
  type TrainingModelSpecial,
  type TrainingPaperExamType,
  type TrainingPaperPosition,
  type TrainingPaperPositionOption,
  type TrainingSemester,
} from '@/services/api';
import { MATH_TASK_CODE, pickPracticeCount, tierStatus, usePointTiers } from './point-tiers';
import { ModelSpecialPanel } from './ModelSpecialPanel';
import { PaperPositionPanel, SEMESTER_LABELS } from './PaperPositionPanel';
import { PaperTypePanel } from './PaperTypePanel';
import { usePaperSectionMode } from './usePaperSectionMode';
import { usePaperTypeMode } from './usePaperTypeMode';
import { TierChip } from './TierChip';
import type { TargetedRunHandoff } from './run-handoff';
import {
  getTrainingSubject,
  MATH_TYPE_OPTIONS,
  parseSubjectId,
  subjectHomePath,
  subjectName,
  SUBJECT_MATH,
} from '@/constants';
import type { TargetedMode } from '@/subjectConfig';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

const selectClassName =
  'h-10 px-3 rounded-[var(--radius-button)] border border-[var(--learn-card-border)] ' +
  'bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)] text-sm ' +
  'focus:outline-none focus:ring-2 focus:ring-[var(--brand-100)]';

/** 一级知识点 Chip（单选）。 */
function KpChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        'h-10 px-4 rounded-full border text-sm font-medium transition-colors ' +
        (active
          ? 'border-[var(--brand-500)] bg-[var(--brand-500)] text-[var(--text-on-brand)]'
          : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-secondary)] hover:border-[var(--brand-500)]')
      }
    >
      {label}
    </button>
  );
}

const MODE_LABELS: Record<TargetedMode, string> = {
  kp: '知识点',
  model: '中考模型',
  paper: '试卷题号',
  type: '按题型',
  section: '按板块',
};

/** 二级知识点列表项（单选）。count=0 的考点没有可抽题，置灰不可选。 */
function KpListItem({
  name,
  count,
  active,
  onClick,
}: {
  name: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  const empty = count === 0;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={empty}
      aria-pressed={active}
      className={
        'flex items-center gap-3 rounded-[var(--radius-card)] border px-4 py-3 text-left text-sm transition-colors ' +
        (empty
          ? 'cursor-not-allowed border-[var(--learn-card-border)] bg-[var(--bg-base)] text-[var(--learn-text-tertiary)] opacity-70'
          : active
            ? 'border-[var(--brand-500)] bg-[var(--brand-100)] text-[var(--learn-text-primary)]'
            : 'border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] text-[var(--learn-text-primary)] hover:border-[var(--brand-500)]')
      }
    >
      <span
        className={
          'w-4 h-4 shrink-0 rounded-full border-2 ' +
          (active ? 'border-[var(--brand-500)] bg-[var(--brand-500)]' : 'border-[var(--learn-card-border)]')
        }
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="shrink-0 text-xs text-[var(--learn-text-tertiary)]">
        {empty ? '暂无题目' : `${count} 题`}
      </span>
    </button>
  );
}

export default function TargetedConfigPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const subjectId = parseSubjectId(searchParams.get('subjectId'));
  const subject = getTrainingSubject(subjectId);
  const typeOptions = subject?.typeOptions ?? MATH_TYPE_OPTIONS;
  const targetedModes = subject?.targetedModes ?? ['kp'];
  const extras = subject?.targetedExtras ?? [];
  const subjectQuery = `?subjectId=${subjectId}`;
  // 云端判题首次开练前需要学生同意：弹窗由全局 <JudgeConsentHost /> 渲染，这里只等待选择
  const ensureJudgeConsent = useJudgeConsentStore((s) => s.ensure);
  // 每次开练都是新一轮会话：先清空上一轮选择，再由 ensure 重新询问
  const resetJudgeConsent = useJudgeConsentStore((s) => s.reset);

  // KP 平铺列表（mount 拉一次）
  const [kps, setKps] = useState<TrainingKnowledgePoint[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // 级联选择状态
  const [parentKpId, setParentKpId] = useState<number | null>(null);
  const [childKpId, setChildKpId] = useState<number | null>(null);

  // 题型 / 题量（题量档位来自积分规则，家长可改；`tiers == null` = 仍在加载）
  const [type, setType] = useState('');
  const {
    tiers,
    tierKey,
    setTierKey,
    error: tiersError,
    retry: loadTiers,
  } = usePointTiers(subject?.targetedTaskCode ?? MATH_TASK_CODE);

  // 开练状态
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [emptyHint, setEmptyHint] = useState(false);

  // 专项模式：知识点（原行为）/ 中考模型 / 试卷题号 / 按题型
  const [mode, setMode] = useState<TargetedMode>('kp');
  // 按题型：hook 必须无条件调用（切走时 active=false，只停请求不丢已选状态）
  const paperType = usePaperTypeMode(subjectId, mode === 'type', tiers);
  // 按板块：与按题型同构，hook 无条件调用（切走时 active=false）
  const paperSection = usePaperSectionMode(subjectId, mode === 'section', tiers);
  const [modelStatus, setModelStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelSpecials, setModelSpecials] = useState<TrainingModelSpecial[]>([]);
  const [selectedModel, setSelectedModel] = useState<TrainingModelSpecial | null>(null);
  const [modelTierKey, setModelTierKey] = useState<string | null>(null);

  // 试卷题号：选项（年级+学期）与题号清单是两次请求，状态分开存
  const [paperStatus, setPaperStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [paperError, setPaperError] = useState<string | null>(null);
  const [paperOptions, setPaperOptions] = useState<TrainingPaperPositionOption[]>([]);
  const [paperGrade, setPaperGrade] = useState<string | null>(null);
  const [paperSemester, setPaperSemester] = useState<TrainingSemester | null>(null);
  const [paperExamType, setPaperExamType] = useState<TrainingPaperExamType | null>(null);
  const [posStatus, setPosStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [posError, setPosError] = useState<string | null>(null);
  const [paperPositions, setPaperPositions] = useState<TrainingPaperPosition[]>([]);
  const [typicalQuestionCount, setTypicalQuestionCount] = useState<number | null>(null);
  const [paperQuestionNo, setPaperQuestionNo] = useState<number | null>(null);
  const [paperTierKey, setPaperTierKey] = useState<string | null>(null);

  // 学科 query 的当前值：并发请求回来时用它判断响应是否已过期
  const subjectIdRef = useRef(subjectId);
  // 题号清单请求的序号：切年级/学期时后发的请求赢，乱序回来的旧响应必须丢弃
  const paperReqIdRef = useRef(0);
  // 选项是针对哪个学科拉到的：切学科的那一帧 mode/grade/semester 还没重置，
  // 用它挡住「新学科 + 旧年级」的无用请求
  const paperOptionsSubjectRef = useRef<number | null>(null);

  useEffect(() => {
    subjectIdRef.current = subjectId;
  }, [subjectId]);

  const loadKps = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await getKnowledgePoints(subjectId);
      setKps(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载知识点失败');
      setKps([]);
    }
  }, [subjectId]);

  useEffect(() => {
    void loadKps();
  }, [loadKps]);

  const loadModelSpecials = useCallback(async () => {
    const requested = subjectId;
    setModelStatus('loading');
    setModelError(null);
    try {
      const data = await getModelSpecials(requested);
      // 请求期间切了学科：丢弃过期响应，否则会把上个学科的模型画到新学科下
      if (subjectIdRef.current !== requested) return;
      setModelSpecials(data.specials);
      setSelectedModel(data.specials[0] ?? null);
      setModelStatus('ok');
    } catch {
      if (subjectIdRef.current !== requested) return;
      setModelStatus('error');
      // 固定学生向文案：HTTP 错误串对小学生无意义，也不该暴露给前端页面
      setModelError('模型专项加载失败');
      setModelSpecials([]);
      setSelectedModel(null);
    }
  }, [subjectId]);

  const loadPaperOptions = useCallback(async () => {
    const requested = subjectId;
    setPaperStatus('loading');
    setPaperError(null);
    try {
      const data = await getPaperPositions(requested);
      if (subjectIdRef.current !== requested) return;
      paperOptionsSubjectRef.current = requested;
      setPaperOptions(data.options);
      // 默认年级/学期必须回写到页面状态：面板只在显示层兜底，不会通知页面，
      // 页面状态留 null 的话位置加载 effect 永远不触发（Task 7 review）。
      const first = data.options[0] ?? null;
      setPaperGrade(first?.grade ?? null);
      setPaperSemester(first?.semester ?? null);
      setPaperExamType(first?.examType ?? null);
      setPaperQuestionNo(null);
      setPaperTierKey(null);
      setPaperStatus('ok');
    } catch {
      if (subjectIdRef.current !== requested) return;
      setPaperStatus('error');
      setPaperError('试卷题号加载失败');
      setPaperOptions([]);
      setPaperGrade(null);
      setPaperSemester(null);
      setPaperExamType(null);
    }
  }, [subjectId]);

  const loadPaperPositions = useCallback(async (
    subject: number, grade: string, semester: TrainingSemester,
    examType: TrainingPaperExamType,
  ) => {
    const reqId = ++paperReqIdRef.current;
    setPosStatus('loading');
    setPosError(null);
    // 清掉上个年级/学期的卷长，避免加载中面板仍显示「共 N 题」
    setTypicalQuestionCount(null);
    try {
      const data = await getPaperPositions(subject, grade, semester, examType);
      // 只有最后发出的那次请求可以落地：极快切学期时先发的响应可能后到，
      // 放过它会让题号清单与当前年级/学期错位（开练带错 paperQuestionNo）。
      if (reqId !== paperReqIdRef.current) return;
      if (subjectIdRef.current !== subject) return;
      setPaperPositions(data.positions);
      setTypicalQuestionCount(data.typicalQuestionCount);
      setPosStatus('ok');
    } catch {
      if (reqId !== paperReqIdRef.current) return;
      if (subjectIdRef.current !== subject) return;
      setPosStatus('error');
      setPosError('试卷题号加载失败');
      setPaperPositions([]);
      setTypicalQuestionCount(null);
    }
  }, []);

  useEffect(() => {
    // 学科 query 变化时回到知识点模式并清空模型缓存
    setMode('kp');
    setModelStatus('idle');
    setModelError(null);
    setModelSpecials([]);
    setSelectedModel(null);
    setModelTierKey(null);
    // 试卷题号状态一并清空（与模型模式一致）
    setPaperStatus('idle');
    setPaperError(null);
    setPaperOptions([]);
    setPaperGrade(null);
    setPaperSemester(null);
    setPaperExamType(null);
    setPosStatus('idle');
    setPosError(null);
    setPaperPositions([]);
    setTypicalQuestionCount(null);
    setPaperQuestionNo(null);
    setPaperTierKey(null);
    // 作废在途请求：旧学科的题号清单回来时不能落到新学科下
    paperReqIdRef.current += 1;
    paperOptionsSubjectRef.current = null;
  }, [subjectId]);

  const eligibleModelTiers = useMemo(() => {
    if (!selectedModel || tiers == null) return [];
    return tiers.filter((t) => {
      const n = Number(t.tierKey);
      return Number.isInteger(n) && n >= 1 && n <= selectedModel.questionCount;
    });
  }, [selectedModel, tiers]);

  useEffect(() => {
    if (mode !== 'model') return;
    if (!selectedModel || eligibleModelTiers.length === 0) {
      setModelTierKey(null);
      return;
    }
    if (modelTierKey == null || !eligibleModelTiers.some((t) => t.tierKey === modelTierKey)) {
      const count = pickPracticeCount(eligibleModelTiers);
      setModelTierKey(count == null ? null : String(count));
    }
  }, [mode, selectedModel, eligibleModelTiers, modelTierKey]);

  const selectedPosition = useMemo(
    () => paperPositions.find((p) => p.questionNo === paperQuestionNo) ?? null,
    [paperPositions, paperQuestionNo],
  );
  // 做过的题也要能回头练，档位上限按后端 total（含做过最久的池）。
  const paperAvailable = selectedPosition?.total ?? 0;
  const eligiblePaperTiers = useMemo(() => {
    if (!selectedPosition || tiers == null) return [];
    return tiers.filter((t) => {
      const n = Number(t.tierKey);
      return Number.isInteger(n) && n >= 1 && n <= paperAvailable;
    });
  }, [selectedPosition, tiers, paperAvailable]);

  useEffect(() => {
    if (mode !== 'paper') return;
    if (!selectedPosition || eligiblePaperTiers.length === 0) {
      setPaperTierKey(null);
      return;
    }
    if (paperTierKey == null || !eligiblePaperTiers.some((t) => t.tierKey === paperTierKey)) {
      const count = pickPracticeCount(eligiblePaperTiers);
      setPaperTierKey(count == null ? null : String(count));
    }
  }, [mode, selectedPosition, eligiblePaperTiers, paperTierKey]);

  useEffect(() => {
    if (mode !== 'paper' || !paperGrade || !paperSemester || !paperExamType) return;
    // 选项还没到当前学科手里：切学科的那一帧 grade/semester 仍是旧值，
    // 此时发请求会拿新学科 + 旧年级，必错；等选项落地后 effect 会再跑。
    if (paperOptionsSubjectRef.current !== subjectId) return;
    setPaperQuestionNo(null);
    setPaperTierKey(null);
    setEmptyHint(false);
    void loadPaperPositions(subjectId, paperGrade, paperSemester, paperExamType);
  }, [mode, subjectId, paperGrade, paperSemester, paperExamType, loadPaperPositions]);

  const selectModel = (next: TrainingModelSpecial) => {
    setSelectedModel(next);
    setModelTierKey(null);
    setStartError(null);
    setEmptyHint(false);
  };

  const selectMode = (next: TargetedMode) => {
    setMode(next);
    setStartError(null);
    setEmptyHint(false);
    if (next === 'model' && modelStatus === 'idle') void loadModelSpecials();
    if (next === 'paper' && paperStatus === 'idle') void loadPaperOptions();
  };

  const canStartModel = selectedModel != null
    && selectedModel.questionCount > 0
    && modelTierKey != null
    && eligibleModelTiers.some((t) => t.tierKey === modelTierKey)
    && !starting;

  const startModelPractice = async () => {
    if (!canStartModel || selectedModel == null || modelTierKey == null) return;
    setStarting(true);
    setStartError(null);
    setEmptyHint(false);
    try {
      resetJudgeConsent();
      await ensureJudgeConsent(subjectId);
      const res = await startTargetedPractice({
        subjectId,
        category: selectedModel.category,
        model: selectedModel.model,
        type: null,
        count: Number(modelTierKey),
      });
      if (res.questions.length === 0) {
        setEmptyHint(true);
        return;
      }
      const handoff: TargetedRunHandoff = {
        sessionId: res.sessionId,
        questions: res.questions,
        title: selectedModel.modelName,
      };
      sessionStorage.setItem('training:targeted', JSON.stringify(handoff));
      navigate(`/student/training/targeted/run${subjectQuery}`);
    } catch (err) {
      setStartError(err instanceof Error ? err.message : '开练失败，请重试');
    } finally {
      setStarting(false);
    }
  };

  const canStartPaper = paperQuestionNo != null
    && paperGrade != null
    && paperSemester != null
    && paperExamType != null
    && paperTierKey != null
    && eligiblePaperTiers.some((t) => t.tierKey === paperTierKey)
    && !starting;

  const startPaperPractice = async () => {
    if (
      !canStartPaper || paperQuestionNo == null || paperGrade == null
      || paperSemester == null || paperExamType == null || paperTierKey == null
    ) return;
    setStarting(true);
    setStartError(null);
    setEmptyHint(false);
    try {
      resetJudgeConsent();
      await ensureJudgeConsent(subjectId);
      const res = await startTargetedPractice({
        subjectId,
        grade: paperGrade,
        semester: paperSemester,
        examType: paperExamType,
        paperQuestionNo,
        type: null,
        count: Number(paperTierKey),
      });
      if (res.questions.length === 0) {
        setEmptyHint(true);
        return;
      }
      const handoff: TargetedRunHandoff = {
        sessionId: res.sessionId,
        questions: res.questions,
        title: `${paperGrade}${SEMESTER_LABELS[paperSemester]}`
          + (paperExamType === '全部' ? '' : ` · ${paperExamType}`)
          + ` · 第${paperQuestionNo}题`,
      };
      sessionStorage.setItem('training:targeted', JSON.stringify(handoff));
      navigate(`/student/training/targeted/run${subjectQuery}`);
    } catch (err) {
      setStartError(err instanceof Error ? err.message : '开练失败，请重试');
    } finally {
      setStarting(false);
    }
  };

  // 按题型：题单 + 会话 id + 标题 + 分组由 hook 一并产出，页面只负责交接与跳转
  const startPaperType = async () => {
    resetJudgeConsent();
    await ensureJudgeConsent(subjectId);
    const handoff = await paperType.start();
    if (!handoff) return;
    sessionStorage.setItem('training:targeted', JSON.stringify(handoff));
    navigate(`/student/training/targeted/run${subjectQuery}`);
  };

  // 按板块：与按题型同一交接口径
  const startPaperSection = async () => {
    resetJudgeConsent();
    await ensureJudgeConsent(subjectId);
    const handoff = await paperSection.start();
    if (!handoff) return;
    sessionStorage.setItem('training:targeted', JSON.stringify(handoff));
    navigate(`/student/training/targeted/run${subjectQuery}`);
  };

  // 平铺列表 -> 一级 / 当前一级的二级
  const parentKps = useMemo(
    () => (kps ?? []).filter((k) => k.parentKpId == null),
    [kps],
  );
  const childKps = useMemo(
    () => (kps ?? []).filter((k) => k.parentKpId === parentKpId),
    [kps, parentKpId],
  );

  const selectParent = (id: number) => {
    if (parentKpId === id) return;
    setParentKpId(id);
    // 切一级必清二级（不同一级下二级 id 不重叠，但语义上重置更明确）
    setChildKpId(null);
    setEmptyHint(false);
  };

  const canStart = parentKpId != null && childKpId != null && tierKey != null && !starting;

  const startPractice = async () => {
    if (!canStart || childKpId == null || tierKey == null) return;
    setStarting(true);
    setStartError(null);
    setEmptyHint(false);
    try {
      resetJudgeConsent();
      await ensureJudgeConsent(subjectId);
      const res = await startTargetedPractice({
        subjectId,
        kpId: childKpId,
        type: type || null,
        // tierKey 对这两个任务是纯数字字符串（家长端不能新增档位），直接当题量
        count: Number(tierKey),
      });
      if (res.questions.length === 0) {
        // 空集合非错误：提示后留在配置页，学生可换专项/题型再试
        setEmptyHint(true);
        return;
      }
      // 题单 + 会话 id 交给 run 页（作答期间保留以支持刷新续答，完成/退出时清空）：
      // sessionId 是收尾发分的唯一凭据，
      // 丢掉它 run 页就没法调 completeTrainingSession（可能是 null = 降级不发分）
      const handoff: TargetedRunHandoff = { sessionId: res.sessionId, questions: res.questions };
      sessionStorage.setItem('training:targeted', JSON.stringify(handoff));
      navigate(`/student/training/targeted/run${subjectQuery}`);
    } catch (err) {
      setStartError(err instanceof Error ? err.message : '开练失败，请重试');
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="student-theme-container" data-theme="student-day" data-school="junior">
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
        <div className="mx-auto w-full max-w-[64rem] px-4 sm:px-8 pt-6 sm:pt-8 pb-16">
          {/* 顶栏 */}
          <PageHeader
            to={subjectHomePath(subjectId)}
            caption="返回训练"
            title={subjectId === SUBJECT_MATH ? '专项练习' : `${subjectName(subjectId)} · 专项`}
            actions={<StudentAccountActions />}
          />

          {/* 学科专属入口（如英语背单词）：由学科配置驱动，不写学科分支 */}
          {extras.length > 0 && (
            <div className="mt-6 flex flex-wrap gap-3">
              {extras.map((extra) => (
                <div
                  key={extra.key}
                  className="flex items-center gap-3 rounded-[var(--radius-card)] border border-[var(--learn-card-border)] bg-[var(--learn-card-bg)] px-4 py-3"
                >
                  <span className="text-sm font-semibold text-[var(--learn-text-primary)]">
                    {extra.label}
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => navigate(extra.to)}>
                    {extra.cta}
                  </Button>
                </div>
              ))}
            </div>
          )}

          {/* 工具条：不再展示清单入口 */}
          <div className="flex justify-end mb-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/student/training/targeted/hidden${subjectQuery}`)}
            >
              我的不再展示清单
            </Button>
          </div>

          {/* 专项类型：由学科能力位驱动（数学三项，其它学科两项） */}
          {targetedModes.length > 1 && (
            <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="专项类型">
              {targetedModes.map((m) => (
                <KpChip
                  key={m}
                  label={MODE_LABELS[m]}
                  active={mode === m}
                  onClick={() => selectMode(m)}
                />
              ))}
            </div>
          )}

          {/* 配置区 */}
          {mode === 'kp' && (
            <Card className="mt-6 space-y-6 bg-[var(--learn-card-bg)] border border-[var(--learn-card-border)]">
              {/* 知识点两级选择 */}
              <section aria-label="知识点选择">
                <h2 className="text-sm font-semibold text-[var(--learn-text-secondary)] mb-3">知识点</h2>
                {kps == null && !loadError ? (
                  <div className="space-y-3">
                    <Skeleton width="40%" height={14} />
                    <Skeleton height={40} />
                  </div>
                ) : loadError ? (
                  <div className="flex items-center gap-4">
                    <p className="text-sm text-[var(--learn-text-secondary)]">{loadError}</p>
                    <Button variant="secondary" size="sm" onClick={() => void loadKps()}>
                      重试
                    </Button>
                  </div>
                ) : parentKps.length === 0 ? (
                  <p className="text-sm text-[var(--learn-text-secondary)]">暂无可选知识点</p>
                ) : (
                  <div className="space-y-4">
                    {/* 一级 Chip 组（单选） */}
                    <div className="flex flex-wrap gap-2">
                      {parentKps.map((kp) => (
                        <KpChip
                          key={kp.id}
                          label={kp.name}
                          active={parentKpId === kp.id}
                          onClick={() => selectParent(kp.id)}
                        />
                      ))}
                    </div>
                    {/* 二级列表（单选；未选一级时提示引导） */}
                    {parentKpId != null &&
                      (childKps.length === 0 ? (
                        <p className="text-sm text-[var(--learn-text-tertiary)]">
                          该专项下暂无细分知识点
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {childKps.map((kp) => (
                            <KpListItem
                              key={kp.id}
                              name={kp.name}
                              count={kp.questionCount}
                              active={childKpId === kp.id}
                              onClick={() => {
                                setChildKpId(kp.id);
                                setEmptyHint(false);
                              }}
                            />
                          ))}
                        </div>
                      ))}
                  </div>
                )}
              </section>

              {/* 题型 + 题量 */}
              <section className="flex flex-wrap items-end gap-6" aria-label="题型与题量">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[var(--learn-text-secondary)]">题型</span>
                  <select
                    value={type}
                    onChange={(e) => {
                      setType(e.target.value);
                      setEmptyHint(false);
                    }}
                    className={selectClassName}
                    aria-label="题型筛选"
                  >
                    {typeOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[var(--learn-text-secondary)]">题量</span>
                  {tiersError ? (
                    <div className="flex items-center gap-3">
                      <p className="text-sm text-[var(--learn-text-secondary)]">{tiersError}</p>
                      <Button variant="secondary" size="sm" onClick={() => void loadTiers()}>
                        重试
                      </Button>
                    </div>
                  ) : tiers == null ? (
                    <div className="flex flex-wrap gap-2" data-testid="tier-skeleton">
                      <Skeleton width={72} height={44} rounded />
                      <Skeleton width={72} height={44} rounded />
                      <Skeleton width={72} height={44} rounded />
                    </div>
                  ) : tiers.length === 0 ? (
                    <p className="text-sm text-[var(--learn-text-secondary)]">家长已停用该任务</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {tiers.map((tier) => {
                        const { text, capped } = tierStatus(tier);
                        return (
                          <TierChip
                            key={tier.tierKey}
                            label={tier.tierLabel}
                            points={tier.points}
                            status={text}
                            active={tierKey === tier.tierKey}
                            capped={capped}
                            onClick={() => {
                              setTierKey(tier.tierKey);
                              setEmptyHint(false);
                            }}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>

              {/* 开练 + 反馈 */}
              <section className="flex flex-col gap-3">
                <div className="flex items-center gap-4">
                  <Button
                    variant="primary"
                    size="lg"
                    loading={starting}
                    disabled={!canStart}
                    onClick={() => void startPractice()}
                  >
                    开始练习
                  </Button>
                  {parentKpId != null && childKpId == null && !starting && (
                    <span className="text-xs text-[var(--learn-text-tertiary)]">
                      请先选择细分知识点
                    </span>
                  )}
                </div>
                {emptyHint && (
                  <p className="text-sm text-[var(--learn-text-secondary)]">该专项题目已练完或全部标记不再展示。可更换专项/题型，或在「我的不再展示清单」中重置。</p>
                )}
                {startError && (
                  <p className="text-sm text-[var(--error)]">{startError}</p>
                )}
              </section>
            </Card>
          )}
          {mode === 'model' && (
            <ModelSpecialPanel
              specials={modelSpecials}
              selectedModel={selectedModel}
              onSelectModel={selectModel}
              status={modelStatus}
              error={modelError}
              tiers={tiers}
              tiersError={tiersError}
              eligibleTiers={eligibleModelTiers}
              tierKey={modelTierKey}
              starting={starting}
              startError={startError}
              emptyHint={emptyHint}
              onRetry={() => void loadModelSpecials()}
              onRetryTiers={() => void loadTiers()}
              onSelectTier={setModelTierKey}
              onStart={() => void startModelPractice()}
            />
          )}
          {mode === 'paper' && (
            <PaperPositionPanel
              options={paperOptions}
              optionsStatus={paperStatus}
              optionsError={paperError}
              grade={paperGrade}
              semester={paperSemester}
              examType={paperExamType}
              onSelectGrade={(g) => {
                setPaperGrade(g);
                const next = paperOptions.find((o) => o.grade === g);
                if (next) {
                  setPaperSemester(next.semester);
                  setPaperExamType(next.examType);
                }
              }}
              onSelectSemester={(nextSemester) => {
                setPaperSemester(nextSemester);
                const next = paperOptions.find((o) =>
                  o.grade === paperGrade && o.semester === nextSemester);
                if (next) setPaperExamType(next.examType);
              }}
              onSelectExamType={setPaperExamType}
              positionsStatus={posStatus}
              positionsError={posError}
              positions={paperPositions}
              typicalQuestionCount={typicalQuestionCount}
              selectedQuestionNo={paperQuestionNo}
              onSelectQuestionNo={(n) => { setPaperQuestionNo(n); setEmptyHint(false); }}
              tiers={tiers}
              tiersError={tiersError}
              eligibleTiers={eligiblePaperTiers}
              tierKey={paperTierKey}
              starting={starting}
              startError={startError}
              emptyHint={emptyHint}
              onRetryOptions={() => void loadPaperOptions()}
              onRetryPositions={() => {
                if (paperGrade && paperSemester && paperExamType) {
                  void loadPaperPositions(subjectId, paperGrade, paperSemester, paperExamType);
                }
              }}
              onRetryTiers={() => void loadTiers()}
              onSelectTier={(k) => { setPaperTierKey(k); setEmptyHint(false); }}
              onStart={() => void startPaperPractice()}
            />
          )}
          {mode === 'type' && (
            <PaperTypePanel
              {...paperType}
              tiers={tiers}
              tiersError={tiersError}
              reloadTiers={() => void loadTiers()}
              onStart={() => void startPaperType()}
            />
          )}
          {mode === 'section' && (
            <PaperTypePanel
              {...paperSection}
              noun="板块"
              tiers={tiers}
              tiersError={tiersError}
              reloadTiers={() => void loadTiers()}
              onStart={() => void startPaperSection()}
            />
          )}
        </div>
      </div>
    </div>
  );
}
