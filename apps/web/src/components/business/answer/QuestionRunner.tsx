// apps/web/src/components/business/answer/QuestionRunner.tsx
// 共享答题组件：布局与 fire-and-forget 判题取自 CleanupPhase，hint 交互取自
// AnswerModal。variant 只影响外壳（modal 加 fixed 遮罩），内部答题区一致。
// 不做（YAGNI，父层负责）：庆祝页、bumpErrorLevels、DiscussDrawer、结果列表渲染。
// 收敛扩展（AnswerModal/CleanupPhase 挂载用）：startIndex / onClose / showPrevButton /
// headerActions / judgingSlot / modalExtras 均为可选，缺省时行为与扩展前完全一致。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  markdownRemarkPlugins,
  markdownRemarkPluginsWithBreaks,
  markdownRehypePlugins,
  markdownComponents,
  makeAnswerComponents,
  preprocessMarkdown,
  draggableQuestionMarkdownComponents,
  MarkdownImg,
  ANSWER_IMG_CLASS,
} from '@/components/markdown';
import { MaterialBlock } from './MaterialBlock';
import { materialSlots } from './materialPlacement';
import { LatexEditor } from '../LatexEditor';
import { autoWrapMath, normalizeAnswerMath } from '../LatexPreview';
import { PreviewDraftPanel } from '../PreviewDraftPanel';
import type { PreviewScrollSync } from '../preview-scroll-sync';
import { clearDraft } from '../draft-store';
import { trackEvent } from '@/analytics/tracker';
import { ChoiceOptionList } from './ChoiceOptionList';
import type { RunnerAnswerRecord, RunnerJudgeOutcome, RunnerQuestion, RunnerSelfAssessContext } from './types';
import { isMathLikeSubject, selfAssessEligible } from '@/constants';
import { formatPaperQuestionNo, formatQuestionSource } from '@/utils/questionSource';
import { isSubmitShortcut } from '@/utils/submitShortcut';

/** 数学 subject_id（tools/db/schema.sql subjects seed 首行）——仅数学启用内嵌草稿（PRD §7.12） */
const MATH_SUBJECT_ID = 1;
/** 题干拖拽调高的下限；作答区保底：理科与 min-h-[140px] 对齐，非理科保 80px */
const STEM_MIN_PX = 72;
const STEM_ANSWER_MIN_PX_NON_SCIENCE = 80;
const STEM_ANSWER_MIN_PX_SCIENCE = 140;

/**
 * 自动左右模式（2026-12-25 引入，2026-12-26 用户修订）：
 * 仅非理科（语文 / 英语 / 道法）：题干 + 材料渲染高度超过 7 行 → 左题面 / 右作答区；7 行以内保持上下布局。
 * 理科（数学 / 物理 / 化学）恢复该改动前的原样：上下布局 + 左输入 / 右预览（草稿）双栏，不参与左右切换与测量。
 * 行高折算：embedded 题干 18px×1.7≈31px、材料 14px×1.7≈24px，取折中 28px → 7 行 ≈ 196px；
 * modal 题干 20px×1.7≈34px，按 32px 折算。
 */
const LONG_STEM_LINE_COUNT = 7;
const EMBEDDED_LINE_HEIGHT_PX = 28;
const MODAL_LINE_HEIGHT_PX = 32;
/** 卡片宽度下限：草稿面板展开/窄屏时卡片被挤窄，低于该值退回上下布局，保证题面与作答区都可用 */
const SPLIT_MIN_CARD_WIDTH = 640;

/**
 * 学生作答专用 components（作答大图）：手绘/拍照的图按题面小图会被压成细线。
 * 模块级常量：渲染里现造组件表会让 <img> 每次重挂、反复下载。
 * 与结果页「你的答案」同口径（AnswerResultList.tsx）。
 */
const answerComponents = makeAnswerComponents();

const SPINNER_SVG = (
  <svg className="animate-spin text-[var(--brand-500)]" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
  </svg>
);

const ChevronLeftIcon = () => (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

// 自定义 img：题面图走 MarkdownImg 的 bucketHeight 模式——按宽高比分桶固定高度
// （>5→60px / 其它→120px，见 markdown.tsx MarkdownImg 注释），
// resolveAsset / 破图隐藏仍由 MarkdownImg 处理。className 不带固定高（分桶算法给），
// 保留 margin/居中/max-w-full/object-contain/圆角。
const questionMarkdownComponents = {
  // 继承 markdownComponents 的 table/th/td 边框样式（题干里的 HTML 表格画表格线），
  // 仅 override img：题面图走 MarkdownImg 的 bucketHeight 模式（按宽高比分桶固定高度）。
  ...markdownComponents,
  img: (props: { src?: string; alt?: string }) => (
    <MarkdownImg {...props} bucketHeight className="block mx-auto my-4 max-w-full object-contain rounded-lg" />
  ),
};

// 题干里的图允许拖进草稿（学生要照着图标注）；提示/解析/参考答案仍用不拖的版本，避免误拖。
// 拖拽版由 @/components/markdown 统一导出（MaterialBlock 也用同一份，别在本地再定义）。

export interface QuestionRunnerProps {
  questions: RunnerQuestion[];
  /** 学科 id（subjects seed 首行 = 数学）；与 draftDisabled 一起决定内嵌草稿 tab 是否启用 */
  subjectId: number;
  /** 单题草稿键 = `${draftKeyPrefix}-${q.n}` */
  draftKeyPrefix: string;
  variant: 'modal' | 'embedded';
  /** 默认 false；训练轨答题页置 true——内嵌草稿由页面级草稿抽屉替代（主线 AnswerModal/CleanupPhase 保持草稿 tab） */
  draftDisabled?: boolean;
  /** 默认 'auto'：type=choice/true_false 且有 options 时点选作答，否则文本作答 */
  answerMode?: 'auto' | 'text';
  /**
   * 文本作答的输入形态（2026-10-28）：
   * - `'latex'`：左输入 + 右预览两栏（数学/物理/化学需要公式与预览）
   * - `'plain'`：整宽纯文本框（语文/英语等文字学科不需要 LaTeX 预览）
   * 缺省按 `subjectId` 自动判定（见 `isMathLikeSubject`）。
   */
  answerInput?: 'latex' | 'plain';
  enableHint?: boolean;
  /** 提示缓存（key = q.n），父层持有（session 缓存） */
  hints?: Record<string, string>;
  /** 拉取提示：父层请求后端并回写 hints；组件内部只管展示态（show/loading/error） */
  onRequestHint?: (q: RunnerQuestion) => Promise<string>;
  /** 默认 true；考试置 false（不渲染判题对错反馈，judging 文案用「正在提交」） */
  showResultFeedback?: boolean;
  /** 训练轨：提交后立即下一题，自评统一到结果页（默认 false，保留主线内联自评）。 */
  deferSelfAssess?: boolean;
  /** true = 等提交成功后再生效切题；失败停留本题、保留输入/草稿并提示。考试专用，缺省 false 保持既有 fire-and-forget。 */
  blockingSubmit?: boolean;
  onSubmit: (q: RunnerQuestion, answer: string) => Promise<RunnerJudgeOutcome>;
  /** 主观题自评提交（self_assess 模式）：学生点「我做对了/我做错了」后调用；父层落库。
   *  缺省时自评不落库但仍强制选择后才放行（防跳过）。 */
  onSelfAssess?: (q: RunnerQuestion, assessment: 'correct' | 'incorrect', ctx: RunnerSelfAssessContext) => Promise<void>;
  onFinish: (results: Record<string, RunnerAnswerRecord>) => void;
  /** 考试倒计时等插槽：渲染在标题行右侧 */
  headerExtra?: ReactNode;
  /** 标题行最左侧插槽（考试页家长解锁后的「退出」）：渲染在「第 N 题」之前。缺省时标题照旧贴左 */
  headerLeading?: ReactNode;
  /** 顶部标题：固定文案或随题位变化的函数（CleanupPhase「错题巩固 — 第 i/n 题」）；默认「第 {i+1}/{n} 题」 */
  title?: string | ((index: number, total: number) => string);
  /** 初始题位（AnswerModal 续答语义）；默认 0 */
  startIndex?: number;
  /** 提供时作答态底部左侧渲染关闭 X，参数 answered = 已提交判题数（父层退出确认文案用；判题等待态的关闭入口由父层 judgingSlot 自理） */
  onClose?: (answered: number) => void;
  /** 默认 true；false 隐藏「上一题」（AnswerModal 旧行为无回退，行为保持） */
  showPrevButton?: boolean;
  /** 题面右侧操作插槽（hint 按钮旁），收到当前题——AnswerModal 的「让 AI 讲一讲」入口 */
  headerActions?: (q: RunnerQuestion) => ReactNode;
  /** 元动作插槽（如「不再展示」）：始终渲染，不 gate（区别于 headerActions 的「先看提示」门禁）。 */
  questionMetaActions?: (q: RunnerQuestion) => ReactNode;
  /** 覆盖内置判题等待视图（AnswerModal 的逐题进度页外壳） */
  judgingSlot?: ReactNode;
  /** modal 外壳内追加浮层（DiscussDrawer 等 absolute 定位）；作答态与自评态渲染 */
  modalExtras?: ReactNode;
  /** 当前题变化时回调（父层追踪当前题，供页面级草稿抽屉做 key 触发清空）；首次 mount 也触发 */
  onQuestionChange?: (q: RunnerQuestion, idx: number) => void;
  /** 进入/离开判题等待态时回调：父层据此收起作答期侧栏（如页面级草稿面板）；末题等待期间为 true */
  onJudgingChange?: (judging: boolean) => void;
  /** 初始作答映射（key = q.n）：续考/恢复场景传入后端已存的作答文本，首次 mount 时写入本地
   *  作答映射（answerByNRef），回看已答题目即恢复。仅在挂载时生效一次。 */
  initialAnswers?: Record<string, string>;
  /** 初始判题结果映射（key = q.n）：专项练习刷新续答恢复已答进度用（结果页与提交去重）。
   *  仅在挂载时生效一次。 */
  initialResults?: Record<string, RunnerAnswerRecord>;
  /** 作答文本 / 判题结果变化时的快照回调（专项练习刷新续答持久化用）。 */
  onProgressChange?: (progress: {
    answers: Record<string, string>;
    results: Record<string, RunnerAnswerRecord>;
  }) => void;
  /** 考试倒计时到点自动交卷前调用：把作答区当前尚未提交的答案按「提交」同路径保存，
   *  返回 Promise 等待保存结束（空答案/上传中/已提交未改动时直接返回）。挂载时写入，卸载置空。 */
  flushAnswerRef?: { current: (() => Promise<void>) | null };
}

export function QuestionRunner({
  questions,
  subjectId,
  draftKeyPrefix,
  variant,
  draftDisabled = false,
  answerMode = 'auto',
  answerInput,
  enableHint = false,
  hints,
  onRequestHint,
  showResultFeedback = true,
  deferSelfAssess = false,
  blockingSubmit = false,
  onSubmit,
  onSelfAssess,
  onFinish,
  headerExtra,
  headerLeading,
  title,
  startIndex,
  onClose,
  showPrevButton = true,
  headerActions,
  questionMetaActions,
  judgingSlot,
  modalExtras,
  onQuestionChange,
  onJudgingChange,
  initialAnswers,
  initialResults,
  onProgressChange,
  flushAnswerRef,
}: QuestionRunnerProps) {
  const [idx, setIdx] = useState(startIndex ?? 0);
  const [answer, setAnswer] = useState('');
  // 题干区高度：null = 沿用默认 max-h 上限；拖拽后为固定 px（仅文本作答题显示分隔条）
  const [stemHeightPx, setStemHeightPx] = useState<number | null>(null);
  const [stemDragging, setStemDragging] = useState(false);
  const stemRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const stemContentRef = useRef<HTMLDivElement>(null);
  // 自动左右模式（仅非理科）：卡片实际宽度（草稿面板展开会把卡片挤窄）+ 当前题题干内容高度是否超 7 行
  const [cardWidth, setCardWidth] = useState<number | null>(null);
  const [stemMeasure, setStemMeasure] = useState<{ n: string; tooLong: boolean } | null>(null);
  const stemResizeRef = useRef<{ startY: number; startStemPx: number; maxStemPx: number } | null>(null);
  // 有作答图正在上传（LatexEditor 回传）。上传期间禁提交：此时文本里只有
  // ［图N 上传中…］占位，提上去会把占位标记当答案落库。
  const [answerUploading, setAnswerUploading] = useState(false);
  // 文本兜底，只负责另一种失效：上传途中切题，占位串跟着答案留在旧题里，而 answerUploading
  // 已被切题 effect 归零 —— 此时扫文中的占位文本才拦得住「带着占位标记提交」。
  // （编辑器仍在场时的上传态由 answerUploading 负责，两条判据各管一段，别互相替代。）
  const hasPendingUpload = /上传中…/.test(answer);
  // 失败标记同样不能当答案交上去：上传失败后文本里留的是 ［图N 上传失败］，
  // 放行会把它送进 AI 判题、并长期存进错题本（spec §4.1 第 8 步）。
  // 与上传中分开判定，是为了让 tooltip 说清该重试还是该删标记。
  const hasUploadFailure = /上传失败］/.test(answer);
  // 文本作答形态：理科（数学/物理/化学）保留左输入+右预览；语文/英语等单栏纯文本
  const latexInput = (answerInput ?? (isMathLikeSubject(subjectId) ? 'latex' : 'plain')) === 'latex';
  // 非理科（语文/英语等文字学科）：阅读量大、作答字数少 —— 题干上限提到 2/3，作答区不再留理科保底；
  // 理科反过来（题干 1/3、作答区 2/3），因为它要写演算过程。两套比例的取舍见下方两处 className。
  const nonScienceSubject = !isMathLikeSubject(subjectId);
  // 左输入区 → 右预览区的滚动跟随通道（ref 而非 state：滚动 60fps 不触发本组件重渲染，
  // 否则题干 ReactMarkdown 每帧重解析；机制见 PreviewScrollSync 注释）
  const previewScrollSync = useRef<PreviewScrollSync>({ ratio: 0 });
  // answering：作答中；judging：末题已交，等待后台判题全部完成；self_assess：主观题自评视图
  const [phase, setPhase] = useState<'answering' | 'judging' | 'self_assess'>('answering');
  /** 考试阻塞分支只等后端确认答案已保存；模型判题已在服务端转为后台任务。 */
  const [saving, setSaving] = useState(false);
  // P1（2026-11-26）：自评题已作答 / 判题 409 时的拦截提示；停留当前题，不重发请求、不 advance。
  const [submitBlocked, setSubmitBlocked] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [hintState, setHintState] = useState<{ show: boolean; loading: boolean; error: boolean }>({
    show: false,
    loading: false,
    error: false,
  });
  // 本地追踪判题结果（避免父层闭包过期问题），onFinish 时快照交给父层
  const resultsRef = useRef<Record<string, RunnerAnswerRecord>>(
    initialResults ? { ...initialResults } : {},
  );
  // 已提交题集合（同步写入，不等异步判题返回）：回看时识别"已提交且未改"的题（只翻页不重判）。
  const submittedRef = useRef<Set<string>>(new Set(Object.keys(initialResults ?? {})));
  // 各题最后一次成功提交的答案文本（key = q.n）：回看时判断答案是否改过。
  // 向右箭头按钮统一决定：未提交过 / 改过答案 -> 提交（保存+重判）；已提交且未改 -> 只翻页。
  const submittedAnswersRef = useRef<Record<string, string>>(
    initialResults
      ? Object.fromEntries(Object.entries(initialResults).map(([n, r]) => [n, r.studentAnswer ?? '']))
      : {},
  );
  const pendingRef = useRef<Map<number, Promise<unknown>>>(new Map());
  // 重交竞态防护：每次提交递增该题的序号，慢的旧 promise resolve 时序号不匹配即丢弃，
  // 防止首次提交的慢 AI 判题结果覆盖学生重交后的新结果。
  const seqRef = useRef<Record<string, number>>({});
  // 考试按钮提交与倒计时自动补交共用：记录在途 promise，超时与点击撞车时不重复提交
  const submitInFlightRef = useRef<Promise<void> | null>(null);
  // 自动补交（倒计时 flush）只读 ref：注册的回调不捕获旧渲染的作答/阶段状态
  const phaseRef = useRef(phase);
  const savingRef = useRef(saving);
  const answerUploadingRef = useRef(answerUploading);
  phaseRef.current = phase;
  savingRef.current = saving;
  answerUploadingRef.current = answerUploading;

  // 主观题自评视图（self_assess 模式）：提交后判题即时返回待自评 + 参考答案/解析，
  // 学生点「我做对了/我做错了」后才放行下一题（强制自评，不跳过）。
  const [selfAssess, setSelfAssess] = useState<{
    question: RunnerQuestion;
    submittedAnswer: string;
    questionId: number | null;
    referenceAnswer: string;
    explanation: string;
    assessing: boolean;
    error: boolean;
  } | null>(null);

  const total = questions.length;
  const q = questions[idx];
  const slots = materialSlots(q);

  // 自动左右模式：仅非理科（语文/英语/道法）且非 latexInput 时启用；理科保持原上下布局，完全不参与测量与切换。
  // 决策按题号记：换题后旧题的判定立刻失效（先以全宽上下布局测量，再决定是否切左右）。
  const splitEligible = nonScienceSubject && !latexInput;
  const stemTooLong = !!q && stemMeasure?.n === q.n && stemMeasure.tooLong;
  const cardWideEnough = cardWidth !== null && cardWidth >= SPLIT_MIN_CARD_WIDTH;
  const splitLayout = splitEligible && stemTooLong && cardWideEnough;
  const longStemHeightPx =
    LONG_STEM_LINE_COUNT * (variant === 'modal' ? MODAL_LINE_HEIGHT_PX : EMBEDDED_LINE_HEIGHT_PX);

  // 观察卡片宽度（草稿面板开合/拖拽、窗口缩放都会改变它）：仅非理科需要。
  useLayoutEffect(() => {
    if (!splitEligible || phase !== 'answering') return;
    const card = cardRef.current;
    if (!card) return;
    const update = () => {
      const w = card.getBoundingClientRect().width;
      if (w > 0) setCardWidth((prev) => (prev !== null && Math.abs(prev - w) < 1 ? prev : w));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(card);
    return () => ro.disconnect();
  }, [splitEligible, phase, q?.n]);

  // 测量题干 + 材料的内容高度（含异步加载的材料文档、图片）：仅非理科、且仅在上下布局（全宽）时测量；
  // 左右模式的左栏只有半宽，按半宽测会把原本不超过 7 行的题也判成超长。
  useLayoutEffect(() => {
    if (!splitEligible || phase !== 'answering' || !cardWideEnough || splitLayout) return;
    const n = q?.n;
    const el = stemContentRef.current;
    if (!n || !el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h <= 0) return; // jsdom / 尚未布局：按 7 行以内处理，保持上下布局
      const tooLong = h > longStemHeightPx;
      setStemMeasure((prev) => (prev && prev.n === n && prev.tooLong === tooLong ? prev : { n, tooLong }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [splitEligible, phase, q?.n, q?.materialUrl, q?.text, slots.above, slots.below, cardWideEnough, splitLayout, longStemHeightPx]);

  // 当前题变化通知父层（页面级草稿抽屉依赖它拿 key 触发清空）；父层应 useCallback 稳定引用避免重跑
  const onQuestionChangeRef = useRef(onQuestionChange);
  onQuestionChangeRef.current = onQuestionChange;
  useLayoutEffect(() => {
    if (q) onQuestionChangeRef.current?.(q, idx);
  }, [idx, q]);

  // 判题等待态通知父层（等待页切换为独立视图，作答期草稿等侧栏须收起）；卸载时复位
  const onJudgingChangeRef = useRef(onJudgingChange);
  onJudgingChangeRef.current = onJudgingChange;
  useEffect(() => {
    const judging = phase === 'judging';
    onJudgingChangeRef.current?.(judging);
    return () => {
      if (judging) onJudgingChangeRef.current?.(false);
    };
  }, [phase]);

  const requestHint = enableHint ? onRequestHint : undefined;

  // 作答按 q.n 持久化（事件回调写入）—— 切题时按 q.n 回填，避免「回看上一题
  // 答案消失」。currentNRef 在渲染期同步为当前 q.n，供 updateAnswer 在事件
  // 回调里定位写入的键。resultsRef 仅记判题结果（onFinish 快照），不复用它
  // 回填输入：判题 pending 期间 resultsRef 还没落 studentAnswer，会回填空。
  const currentNRef = useRef<string>('');
  currentNRef.current = q?.n ?? '';
  // 初始作答（续考恢复）在挂载时并入映射：首次 mount 的 initialAnswers 即为最终数据
  // （父层都是数据就绪后才挂载本组件），之后切题回填即可取到已答内容。
  const answerByNRef = useRef<Record<string, string>>(initialAnswers ?? {});
  const onProgressChangeRef = useRef(onProgressChange);
  onProgressChangeRef.current = onProgressChange;
  const notifyProgress = useCallback(() => {
    onProgressChangeRef.current?.({
      answers: { ...answerByNRef.current },
      results: { ...resultsRef.current },
    });
  }, []);
  // 写哪一题由「发起时」的题号决定，而不是写入时的 currentNRef：作答图的上传是异步的，
  // 结果回来时学生可能已经切题（切到选择题时编辑器甚至已卸载、valueRef 冻结在旧题文本）。
  // 按 currentNRef 落笔会让旧题的整段文本/URL 写进新题 —— 新选择题会凭空变成「有答案、可提交」。
  // 因此：始终更新该题的作答缓存；只有还停在该题时才驱动输入框，否则等切回来由回填 effect 取出
  // （spec §4.1 第 9 步）。
  const updateAnswerFor = useCallback((n: string, next: string) => {
    if (!n) return;
    answerByNRef.current[n] = next;
    if (currentNRef.current === n) setAnswer(next);
    notifyProgress();
  }, [notifyProgress]);
  const updateAnswer = useCallback((next: string) => updateAnswerFor(currentNRef.current, next), [updateAnswerFor]);

  /** 迟到上传结果按「题号 + 占位串」精确补丁写回：
   *  不能整段覆盖——学生切走再回来可能已经继续打字，快照会把它吞掉。 */
  const replaceAnswerTokenFor = useCallback((n: string, token: string, replacement: string) => {
    if (!n) return;
    const cur = answerByNRef.current[n] ?? '';
    const idx = cur.indexOf(token);
    if (idx < 0) return; // 占位已被学生删掉 → 丢弃结果，绝不追加
    const next = cur.slice(0, idx) + replacement + cur.slice(idx + token.length);
    answerByNRef.current[n] = next;
    if (currentNRef.current === n) setAnswer(next);
    notifyProgress();
  }, [notifyProgress]);

  // 切题时重置提示面板展示态（提示文本本身存于 props.hints，跨题保留），
  // 并回填当前题已记录的作答（answerByNRef）——「上一题」回退时恢复之前
  // 选中/填写的值，新题回填空串。useLayoutEffect 同步在 paint 前回填，
  // 避免旧题答案在新题上闪一帧。
  useLayoutEffect(() => {
    setHintState({ show: false, loading: false, error: false });
    setSubmitBlocked(null); // 切题后清掉上一题的拦截提示（409 留在本题时不会触发本 effect）
    setSubmitError(null);
    setSaving(false);
    const nq = questions[idx];
    setAnswer(nq ? (answerByNRef.current[nq.n] ?? '') : '');
    // 上传归属上一题的文本，切题后必须归零：切到选择题时 LatexEditor 会卸载，它不再回传 false；
    // 旧题里残留的「上传中…」由 hasPendingUpload 兜底，两者各管一段。
    setAnswerUploading(false);
  }, [idx, questions]);

  // 提交后切下一题；末题进入等待态，等所有后台判题完成后交结果给父层。
  // （自评完成后走同一出口，保证末题自评也正确触发 onFinish。）
  const advance = useCallback((fromIdx: number) => {
    if (fromIdx + 1 < total) {
      // 自评完成/保存确认返回后切下一题：phase 复位回作答态
      // （inline 分支期间曾置 'judging'，自评分支曾置 'self_assess'）
      setPhase('answering');
      setIdx(fromIdx + 1);
    } else {
      // 末题：进入等待态，等所有后台判题完成后交结果给父层
      setPhase('judging');
      void Promise.allSettled([...pendingRef.current.values()]).then(() => {
        onFinish({ ...resultsRef.current });
      });
    }
  }, [total, onFinish]);

  const handleSubmit = useCallback(async () => {
    if (!answer.trim() || phase !== 'answering' || saving || !q) return;

    const thisIdx = idx;
    const submittedAnswer = answer;
    const question = q;

    // 主观题/新学科非客观题：同步等判题返回——needsSelfAssessment 时进入自评视图。
    // 名单由 subjectConfig.selfAssessEligible 统一口径（数学与历史行为逐字一致）。
    // `question.type ?? ''`：RunnerQuestion.type 可选（types.ts:10），但 selfAssessEligible
    // 形参要求 string——空串既不在 OBJECTIVE_TYPES、也不是 short_answer/proof，
    // 数学返回 false（fire-and-forget，与历史 `undefined === 'short_answer'` 行为一致），
    // 非数学返回 true（走自评），符合旧逻辑。
    const inlineSelfAssess = !deferSelfAssess && showResultFeedback && selfAssessEligible(subjectId, question.type ?? '');

    // P1：回退到已作答的自评题再次提交，会让后端结算撞「已有不同作答/已确认」409。
    // 前端在入口拦住：不发请求、不写失败结果、不 advance，停留本题并提示重做入口。
    // deferSelfAssess（训练轨延迟到结果页自评）只拦**真正会走自评结算的记录**：
    // 判题走 fire-and-forget，若放行自评题重交，409 会被记成 failed 覆盖原待自评记录，
    // 该题就再也自评不了；客观题重交不触发自评结算，保持既有允许行为。
    // failed:true 是网络/5xx 失败、题从未落库，不能当「已作答」拦住回退重试（spec §1 硬约束 6）。
    const prior = resultsRef.current[question.n];
    const priorIsSelfAssess = prior?.method === 'self_assess' || prior?.needsSelfAssess === true;
    if (prior && !prior.failed && (inlineSelfAssess || (deferSelfAssess && priorIsSelfAssess))) {
      setSubmitBlocked('本题已作答，如需重做请重新进入练习');
      return;
    }
    // 判题在途兜底：fire-and-forget 的 `.then` 还没写入 resultsRef，`prior` 不存在，
    // 此时回退重交仍会撞 409→failed。自评题按「非客观题」在途即拦；客观题重交放行。
    const inFlight = submittedRef.current.has(question.n);
    const nonObjective = !['choice', 'multi_choice', 'true_false'].includes(question.type ?? '');
    if (deferSelfAssess && !prior && inFlight && nonObjective) {
      setSubmitBlocked('本题已作答，如需重做请重新进入练习');
      return;
    }
    setSubmitBlocked(null);

    // 客观题 / 非阻塞分支的既有语义不变（提交即清本地草稿与输入）。
    // 内联自评题不在这里清：请求成功前保留答案与草稿，失败（含 409/5xx）可重试（spec §7）。
    // 考试阻塞提交同样等到成功后再清，网络/5xx 时学生能直接重试原答案。
    if (!inlineSelfAssess && !blockingSubmit) {
      clearDraft(`${draftKeyPrefix}-${question.n}`);
      setAnswer('');
    }
    setSubmitError(null);

    const seq = (seqRef.current[question.n] ?? 0) + 1;
    seqRef.current[question.n] = seq;

    // 主观题（解答/证明）：同步等待判题返回——self_assess 模式即时返回待自评
    // （进入自评视图，强制自评后放行）；ai 模式返回判定结果（记录后切题）。
    // showResultFeedback=false（考试）：不在此自评（交卷后结果页自评），走 fire-and-forget。
    if (inlineSelfAssess) {
      setPhase('judging');
      try {
        const res = await Promise.resolve(onSubmit(question, submittedAnswer));
        if (seqRef.current[question.n] !== seq) return; // 过期结果，丢弃
        // 请求成功后才清本地草稿与输入框：失败分支（409/5xx/网络）保留作答供重试。
        // 只清可见输入，answerByNRef 不动——回退仍能从缓存恢复本题答案（既有语义）。
        clearDraft(`${draftKeyPrefix}-${question.n}`);
        setAnswer('');
        if (res.needsSelfAssessment) {
          setSelfAssess({
            question,
            submittedAnswer,
            questionId: res.questionId ?? null,
            referenceAnswer: res.referenceAnswer ?? '',
            explanation: res.explanation ?? '',
            assessing: false,
            error: false,
          });
          setPhase('self_assess');
          // 埋点：参考答案块首次展示（答案在提交回调里即时可见，故在发起时刻记一次）。
          trackEvent('answer_revealed', { refType: 'question', refId: res.questionId ?? undefined });
          return;
        }
        // ai 模式 / 客观题语义的返回：noStandardAnswer（空答案守卫）也走这里——中性记录不进自评
        submittedRef.current.add(question.n);
        submittedAnswersRef.current[question.n] = submittedAnswer;
        resultsRef.current[question.n] = {
          isCorrect: res.isCorrect ?? false,
          method: res.method,
          errorType: res.errorType ?? null,
          analysis: res.analysis ?? null,
          hitPoints: res.hitPoints ?? null,
          missingPoints: res.missingPoints ?? null,
          wrongPoints: res.wrongPoints ?? null,
          studentAnswer: submittedAnswer,
          // 客观题也带标准答案：结果页要直接显示「正确答案：C」（2026-12-01）
          referenceAnswer: res.referenceAnswer ?? null,
        };
        notifyProgress();
        advance(thisIdx);
      } catch (e: unknown) {
        if (seqRef.current[question.n] !== seq) return;
        // 409 = 后端结算判定这题已有不同作答/已确认（通常是回退改答案绕过了前置拦截）。
        // 与网络/5xx 区别对待：停留当前题 + 提示，**不**写 failed、**不** advance。
        if ((e as { status?: number } | null)?.status === 409) {
          setPhase('answering');
          setSubmitBlocked('本题已作答，如需重做请重新进入练习');
          return;
        }
        resultsRef.current[question.n] = {
          isCorrect: false, method: 'ai', errorType: null, studentAnswer: submittedAnswer, failed: true,
        };
        submittedRef.current.add(question.n);
        notifyProgress();
        advance(thisIdx);
      }
      return;
    }

    // 考试阻塞提交：失败不能静默翻页。成功才清草稿/输入并 advance；失败停在本题保留作答。
    if (blockingSubmit) {
      setSaving(true);
      try {
        const res = await Promise.resolve(onSubmit(question, submittedAnswer));
        if (seqRef.current[question.n] !== seq) return;
        clearDraft(`${draftKeyPrefix}-${question.n}`);
        setAnswer('');
        resultsRef.current[question.n] = {
          isCorrect: res.isCorrect ?? false,
          method: res.method,
          errorType: res.errorType ?? null,
          analysis: res.analysis ?? null,
          hitPoints: res.hitPoints ?? null,
          missingPoints: res.missingPoints ?? null,
          wrongPoints: res.wrongPoints ?? null,
          studentAnswer: submittedAnswer,
          referenceAnswer: res.referenceAnswer ?? null,
        };
        submittedRef.current.add(question.n);
        submittedAnswersRef.current[question.n] = submittedAnswer;
        notifyProgress();
        advance(thisIdx);
      } catch (e: unknown) {
        if (seqRef.current[question.n] !== seq) return;
        setSubmitError(e instanceof Error && e.message ? e.message : '请检查网络后重试');
      } finally {
        if (seqRef.current[question.n] === seq) setSaving(false);
      }
      return;
    }

    // fire-and-forget：不 await，判题在后台进行，学生立即切下一题。
    // showResultFeedback=false 时结果仍记入 resultsRef（供 onFinish），仅 UI 不显示对错。
    const p = Promise.resolve(onSubmit(question, submittedAnswer))
      .then((res: RunnerJudgeOutcome) => {
        if (seqRef.current[question.n] !== seq) return res; // 过期结果（已被重交覆盖），丢弃
        submittedAnswersRef.current[question.n] = submittedAnswer;
        resultsRef.current[question.n] = {
          isCorrect: res.isCorrect ?? false,
          method: res.method,
          errorType: res.errorType ?? null,
          analysis: res.analysis ?? null,
          hitPoints: res.hitPoints ?? null,
          missingPoints: res.missingPoints ?? null,
          wrongPoints: res.wrongPoints ?? null,
          studentAnswer: submittedAnswer,
          referenceAnswer: res.referenceAnswer ?? null,
          needsSelfAssess: res.needsSelfAssessment === true,
        };
        notifyProgress();
        return res;
      })
      .catch(() => {
        if (seqRef.current[question.n] !== seq) return; // 过期结果，丢弃
        resultsRef.current[question.n] = {
          isCorrect: false,
          method: 'ai',
          errorType: null,
          studentAnswer: submittedAnswer,
          failed: true,
        };
        notifyProgress();
      });

    pendingRef.current.set(thisIdx, p);
    submittedRef.current.add(question.n);

    advance(thisIdx);
  }, [answer, phase, saving, q, idx, draftKeyPrefix, showResultFeedback, deferSelfAssess, blockingSubmit, subjectId, onSubmit, advance, notifyProgress]);

  // 考试提交按钮与倒计时自动补交共用：记录在途 promise，撞车时不重复提交
  const runSubmit = useCallback(() => {
    if (submitInFlightRef.current) return submitInFlightRef.current;
    const p = handleSubmit().finally(() => {
      if (submitInFlightRef.current === p) submitInFlightRef.current = null;
    });
    submitInFlightRef.current = p;
    return p;
  }, [handleSubmit]);
  const runSubmitRef = useRef(runSubmit);
  runSubmitRef.current = runSubmit;

  // 考试倒计时归零自动交卷前，父层经 flushAnswerRef 调这里：等同帮学生点一次「提交」。
  // 判据与提交按钮 disabled 同口径：空答案 / 上传中或占位未完成 / 已提交且未改动都不交；
  // 正在提交中则等它说完，不重复发请求。
  useEffect(() => {
    if (!flushAnswerRef) return;
    const flush = async (): Promise<void> => {
      if (submitInFlightRef.current) {
        await submitInFlightRef.current;
        return;
      }
      const n = currentNRef.current;
      const text = answerByNRef.current[n] ?? '';
      if (!n || phaseRef.current !== 'answering' || savingRef.current) return;
      if (!text.trim() || answerUploadingRef.current) return;
      if (/上传中…/.test(text) || /上传失败］/.test(text)) return;
      if (submittedRef.current.has(n) && submittedAnswersRef.current[n] === text) return;
      await runSubmitRef.current();
    };
    flushAnswerRef.current = flush;
    return () => {
      if (flushAnswerRef.current === flush) flushAnswerRef.current = null;
    };
  }, [flushAnswerRef]);

  // 自评提交：学生点「我做对了/我做错了」——先经父层落库（onSelfAssess 可缺省），
  // 成功后本地记录布尔结果并放行；落库失败留在自评视图可重试。
  const handleSelfAssess = useCallback(async (assessment: 'correct' | 'incorrect') => {
    if (!selfAssess || selfAssess.assessing) return;
    setSelfAssess((s) => (s ? { ...s, assessing: true, error: false } : s));
    const { question, submittedAnswer, questionId } = selfAssess;
    try {
      if (onSelfAssess) {
        await onSelfAssess(question, assessment, { questionId, studentAnswer: submittedAnswer });
      }
    } catch {
      // 落库失败：留在自评视图可重试（尚未写入 resultsRef，重试成功后一次性写入）
      setSelfAssess((s) => (s ? { ...s, assessing: false, error: true } : s));
      return;
    }
    resultsRef.current[question.n] = {
      isCorrect: assessment === 'correct',
      method: 'self_assess',
      errorType: null,
      studentAnswer: submittedAnswer,
    };
    submittedRef.current.add(question.n);
    submittedAnswersRef.current[question.n] = submittedAnswer;
    notifyProgress();
    const idxOf = questions.findIndex((x) => x.n === question.n);
    setSelfAssess(null);
    advance(idxOf < 0 ? idx : idxOf);
  }, [selfAssess, onSelfAssess, questions, advance, idx, notifyProgress]);

  if (!q) return null;

  // 已提交且答案与最后一次成功提交一致：向右箭头按钮只翻页，不重复判题；
  // 未提交过或改过答案则走提交（保存 + 重新判题）。
  const lastSubmittedAnswer = submittedAnswersRef.current[q.n];
  const unchangedSubmitted =
    submittedRef.current.has(q.n) &&
    lastSubmittedAnswer !== undefined &&
    answer === lastSubmittedAnswer;

  // ===== 选择题判定：auto 模式下 choice/multi_choice/true_false 走点选 =====
  const choiceOptions: Array<{ label: string; text: string }> | null = (() => {
    if (answerMode !== 'auto') return null;
    if (q.type !== 'choice' && q.type !== 'multi_choice' && q.type !== 'true_false') return null;
    if (q.options && q.options.length > 0) return q.options;
    if (q.type === 'true_false') {
      return [
        { label: '对', text: '对' },
        { label: '错', text: '错' },
      ];
    }
    return null;
  })();

  /** 多选题：点一下切换选中，答案按字母序存（"BD"），与判题侧集合比对一致。 */
  const isMultiChoice = q.type === 'multi_choice' && !!choiceOptions;
  const toggleMulti = (label: string) => {
    const picked = new Set(answer.split(''));
    if (picked.has(label)) picked.delete(label);
    else picked.add(label);
    updateAnswer([...picked].sort().join(''));
  };

  // 文本作答题的题干区可拖拽调高：仅拖过才切显式高度；选择题沿用原 max-h 规则
  const stemResized = !choiceOptions && stemHeightPx !== null;
  const minAnswerPx = nonScienceSubject ? STEM_ANSWER_MIN_PX_NON_SCIENCE : STEM_ANSWER_MIN_PX_SCIENCE;

  const handleStemResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const stemEl = stemRef.current;
    const answerEl = answerRef.current;
    if (!stemEl || !answerEl) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const startStemPx = stemEl.getBoundingClientRect().height;
    const startAnswerPx = answerEl.getBoundingClientRect().height;
    // 上限按起点「题干 + 作答」总高算：拖动只改二者分配，不给卡片新增溢出
    const maxStemPx = Math.max(STEM_MIN_PX, startStemPx + startAnswerPx - minAnswerPx);
    stemResizeRef.current = { startY: e.clientY, startStemPx, maxStemPx };
    setStemDragging(true);
  };

  const handleStemResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = stemResizeRef.current;
    if (!start) return;
    const next = start.startStemPx + (e.clientY - start.startY);
    setStemHeightPx(Math.round(Math.min(start.maxStemPx, Math.max(STEM_MIN_PX, next))));
  };

  const endStemResize = () => {
    if (!stemResizeRef.current) return; // pointerup / lostpointercapture 幂等收尾
    stemResizeRef.current = null;
    setStemDragging(false);
  };

  const resetStemHeight = () => {
    if (stemResizeRef.current) return; // 拖拽落定瞬间不误触发双击
    setStemHeightPx(null);
  };

  const handleHintClick = async () => {
    if (!requestHint) return;
    if (hintState.show) {
      setHintState((s) => ({ ...s, show: false })); // 已展开 -> 收起
      return;
    }
    setHintState((s) => ({ ...s, show: true }));
    if (hints?.[q.n] || hintState.loading) return; // 已缓存或正在拉取 -> 直显/等待
    setHintState((s) => ({ ...s, loading: true, error: false }));
    try {
      await requestHint(q);
    } catch {
      setHintState((s) => ({ ...s, error: true }));
    } finally {
      setHintState((s) => ({ ...s, loading: false }));
    }
  };

  // ========== JUDGING 态 ==========
  const judgingView = (
    <div className="flex-1 min-h-0 flex items-center justify-center">
      <div className="text-center space-y-4 p-8 rounded-xl" style={{ backgroundColor: 'var(--learn-card-bg)' }}>
        {SPINNER_SVG}
        <h2 className="text-lg font-bold text-[var(--text-primary)]">
          {showResultFeedback ? '判题中，请稍候…' : '正在交卷，请稍候…'}
        </h2>
        <p className="text-sm text-[var(--text-tertiary)]">
          {showResultFeedback ? 'AI 正在判定你的答案，请耐心等待' : '正在汇总本场答案与成绩'}
        </p>
      </div>
    </div>
  );

  // ========== SELF-ASSESS 态（主观题 self_assess 模式） ==========
  const selfAssessView = selfAssess && (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <h1 className="font-bold shrink-0" style={{ fontSize: 'var(--fs-learn-h1)', lineHeight: '1.75rem', color: 'var(--learn-heading-1)' }}>
        对照参考答案，自评这道题
      </h1>
      {formatQuestionSource(selfAssess.question.source) && (
        <p
          data-testid="question-source"
          title={selfAssess.question.source ?? ''}
          className="shrink-0 -mt-2 truncate text-xs text-[var(--text-tertiary)]"
        >
          来源：{formatQuestionSource(selfAssess.question.source)}
          {formatPaperQuestionNo(selfAssess.question.questionNo, (selfAssess.question as RunnerQuestion).subNo)
            ? ` · ${formatPaperQuestionNo(selfAssess.question.questionNo, (selfAssess.question as RunnerQuestion).subNo)}`
            : ''}
        </p>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 rounded-xl border border-[var(--learn-card-border)] shadow-sm"
           style={{ backgroundColor: 'var(--learn-card-bg)' }}>
        {/* 自评必须能对照「自己写的」和「参考答案」：只给参考答案，学生记不住刚才写的步骤，
            也就无从判断对错（2026-11-15 学生反馈）。渲染口径与结果页「你的答案」一致。 */}
        <div className="text-xs font-semibold text-[var(--text-tertiary)] mb-1.5">你的作答</div>
        <div
          data-testid="self-assess-my-answer"
          className="mb-4 rounded-lg bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] leading-[1.7]"
        >
          {selfAssess.submittedAnswer.trim() ? (
            <ReactMarkdown
              remarkPlugins={markdownRemarkPluginsWithBreaks}
              rehypePlugins={markdownRehypePlugins}
              components={answerComponents}
            >
              {preprocessMarkdown(autoWrapMath(selfAssess.submittedAnswer))}
            </ReactMarkdown>
          ) : (
            <span className="text-[var(--text-tertiary)]">（未作答）</span>
          )}
        </div>
        <div className="text-xs font-semibold text-[var(--text-tertiary)] mb-1.5">参考答案</div>
        <div className="text-sm text-[var(--text-primary)] leading-[1.7]">
          {/* 与「你的作答」同口径：保留换行 + 裸 LaTeX 自动补 $ */}
          <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={questionMarkdownComponents}>
            {preprocessMarkdown(normalizeAnswerMath(selfAssess.referenceAnswer || '（暂无参考答案）'))}
          </ReactMarkdown>
        </div>
        {selfAssess.explanation && (
          <>
            <div className="text-xs font-semibold text-[var(--text-tertiary)] mt-4 mb-1.5">解题思路与解析</div>
            <div className="text-sm text-[var(--text-primary)] leading-[1.7]">
              <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={questionMarkdownComponents}>
                {preprocessMarkdown(normalizeAnswerMath(selfAssess.explanation))}
              </ReactMarkdown>
            </div>
          </>
        )}
      </div>
      <div className="shrink-0 flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--learn-card-border)]"
           style={{ backgroundColor: 'var(--learn-card-bg)' }}>
        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
          你刚才的作答是对的（过程/结论与参考一致）还是错的（思路或结果有误）？
          {selfAssess.error && <span className="block text-[var(--error)]">自评提交失败，请重试。</span>}
        </p>
        <div className="flex gap-2 shrink-0">
          <button
            onClick={() => void handleSelfAssess('incorrect')}
            disabled={selfAssess.assessing}
            className="h-10 px-4 rounded-lg border border-[var(--error)] text-[var(--error)] text-sm font-medium disabled:opacity-40 hover:bg-[#FCE8E6] transition-colors"
          >
            我做错了
          </button>
          <button
            onClick={() => void handleSelfAssess('correct')}
            disabled={selfAssess.assessing}
            className="h-10 px-4 rounded-lg border border-[var(--success)] text-[var(--success)] text-sm font-medium disabled:opacity-40 hover:bg-[#E8F5EE] transition-colors"
          >
            我做对了
          </button>
        </div>
      </div>
    </div>
  );

  // 题型标签：跟在题号后面，避免「多选」被当成单选（2026-11-01 用户要求）
  const QUESTION_TYPE_LABEL: Record<string, string> = {
    choice: '单选',
    multi_choice: '多选',
    true_false: '判断',
    fill_blank: '填空',
    short_answer: '简答',
    proof: '证明',
    calculation: '计算',
    geometry_synthesis: '几综',
    algebra_synthesis: '代综',
    new_definition: '新定义',
    circle_synthesis: '圆综',
  };
  const typeLabel = QUESTION_TYPE_LABEL[q.type ?? ''] ?? '';
  const isMultiType = q.type === 'multi_choice';

  // 题面内容（测量高度用于非理科自动左右模式）：材料 + 题干 + 提示按钮；来源行与提示抽屉不计入测量。
  // 理科不包测量 div（与 2026-12-25 改动前 DOM 完全一致）。
  const stemContent = (
    <>
      {/* 材料位置固定规则（用户 2026-11-21）：material_url 文章 → 题干上方；material_text 题中素材 → 题干下方。
          理科保留独立滚动区（题目短路，避免材料把题面推出可视区）；
          非理科去掉独立上限，交给上面这层统一滚动 —— 否则 38vh 会先卡住，题干区多出的空间白给 */}
      <MaterialBlock
        url={q.materialUrl}
        text={slots.above}
        variant="answer"
        draggable
        testId="question-material"
        className={nonScienceSubject ? '' : 'max-h-[38vh] overflow-y-auto'}
      />
      <div className="flex gap-3">
        <div className="flex-1 min-w-0">
          <div
            className={`${variant === 'embedded' ? 'text-lg' : 'text-xl'} text-[var(--text-primary)] [&>*]:font-bold leading-[1.7]`}
          >
            <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={draggableQuestionMarkdownComponents}>
              {preprocessMarkdown(q.text)}
            </ReactMarkdown>
          </div>
        </div>
        {(requestHint || headerActions || questionMetaActions) && (
          <div className="flex flex-col gap-2 shrink-0">
            {/* 元动作（始终可见，不 gate）：如「不再展示」按钮 */}
            {questionMetaActions && questionMetaActions(q)}
            {requestHint && (
              <button
                onClick={handleHintClick}
                className="w-[38px] h-[38px] rounded-xl border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] flex items-center justify-center text-[var(--warning)] shadow-sm hover:bg-[var(--brand-100)] transition-colors"
                title="提示"
                aria-label="提示"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              </button>
            )}
            {/* 渐进式：提示开启时，「讲一讲」等 headerActions 仅在看过提示后出现（hints 有缓存即视为看过）；提示未开启时不 gate（向后兼容） */}
            {headerActions && (!requestHint || hints?.[q.n]) && headerActions(q)}
          </div>
        )}
      </div>
      {/* 题中素材（material_text）：固定显示在题干下方（用户 2026-11-21 规则），如「题干在前、材料在后」的文段题 */}
      <MaterialBlock
        url={null}
        text={slots.below}
        variant="answer"
        draggable
        testId="question-material-text"
        className={`mt-3 ${nonScienceSubject ? '' : 'max-h-[38vh] overflow-y-auto'}`}
      />
    </>
  );
  const stemExtras = (
    <>
      {/* 题目来源 + 卷内题号：专项练习传 questions.source / question_no；出问题时可据此溯源（2026-11-15 / 2026-11-16） */}
      {formatQuestionSource(q.source) && (
        <p
          data-testid="question-source"
          title={q.source ?? ''}
          className="mt-3 truncate text-xs text-[var(--text-tertiary)]"
        >
          来源：{formatQuestionSource(q.source)}
          {formatPaperQuestionNo(q.questionNo, q.subNo) ? ` · ${formatPaperQuestionNo(q.questionNo, q.subNo)}` : ''}
        </p>
      )}
      {/* 提示抽屉 */}
      {hintState.show && (
        <div className="mt-3 p-3 rounded-lg bg-[var(--brand-100)] border-l-[3px] border-[var(--warning)]">
          {hintState.loading ? (
            <div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
              <svg className="animate-spin text-[var(--warning)]" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
              <span>正在生成提示…</span>
            </div>
          ) : hints?.[q.n] ? (
            <div className="text-sm text-[var(--text-primary)] leading-relaxed">
              <ReactMarkdown remarkPlugins={markdownRemarkPlugins} rehypePlugins={markdownRehypePlugins} components={questionMarkdownComponents}>
                {preprocessMarkdown(hints[q.n])}
              </ReactMarkdown>
            </div>
          ) : (
            <p className="text-sm text-[var(--text-primary)] leading-relaxed">
              {hintState.error ? '提示生成失败，请稍后再试。' : '暂无提示'}
            </p>
          )}
        </div>
      )}
    </>
  );
  // 作答区内容：选择题点选 / 理科文本作答（左编辑右预览草稿）/ 非理科文本作答（整宽纯文本）。
  const answerBody = (
    choiceOptions ? (
      <div className="flex-1 min-h-0 overflow-auto">
        <ChoiceOptionList
          options={choiceOptions}
          value={answer}
          onChange={isMultiChoice ? toggleMulti : updateAnswer}
          disabled={saving}
          multiple={isMultiChoice}
          trueFalse={q.type === 'true_false'}
        />
      </div>
    ) : latexInput ? (
      <>
        {/* min-w-0：训练轨草稿面板并排占位后答题列会窄到 ~440px，两个 50% 分栏默认
            min-width:auto 会被内容撑破、把面板顶出可视区。
            key={q.n}：编辑器实例随题重建。切到另一道 LaTeX 题时若不重建，实例会被复用，
            它的 valueRef 跟着换成新题文本 —— 迟到的 replaceToken 精确匹配落空，图片结果
            被静默丢弃、原题占位永远结算不掉。重建后旧实例的 valueRef 冻在原题文本上，
            迟到的替换仍然命中，再经 onReplaceToken → replaceAnswerTokenFor(原题号) 补丁写回。
            onChange / onReplaceToken 都捕获渲染时的题号（不是写入时的 currentNRef）：上传结果
            可能在切题后才回来，写哪题由发起时决定（见 updateAnswerFor / replaceAnswerTokenFor）。 */}
        <div className="w-1/2 min-w-0 border-r border-[var(--bg-subtle)] flex flex-col">
          <LatexEditor
            key={q.n}
            value={answer}
            disabled={saving}
            onChange={(next) => updateAnswerFor(q.n, next)}
            onReplaceToken={(token, replacement) => replaceAnswerTokenFor(q.n, token, replacement)}
            scrollSync={previewScrollSync}
            onUploadingChange={setAnswerUploading}
          />
        </div>
        {/* 右半区：预览 / 草稿 tab。主线保留数学草稿（PRD §7.12）；训练轨答题页传 draftDisabled
            关闭——页面级 DraftPanel 取代内嵌草稿，其余上下文（AnswerModal 弹窗 / CleanupPhase
            错题巩固）不受影响，仍按 subjectId === MATH_SUBJECT_ID 启用 */}
        <div className="w-1/2 min-w-0">
          <PreviewDraftPanel
            answer={answer}
            questionId={`${draftKeyPrefix}-${q.n}`}
            enabled={!draftDisabled && subjectId === MATH_SUBJECT_ID}
            scrollSync={previewScrollSync}
            imgClassName={ANSWER_IMG_CLASS}
          />
        </div>
      </>
    ) : (
      /* 语文/英语等文字学科：整宽纯文本，不渲染 LaTeX 符号面板与右侧预览（2026-10-28） */
      <div className="flex-1 min-w-0 flex flex-col">
        <textarea
          value={answer}
          onChange={(e) => updateAnswer(e.target.value)}
          disabled={saving}
          placeholder="请在此作答"
          aria-label="作答区"
          className="flex-1 w-full p-4 resize-none outline-none bg-transparent text-[var(--text-primary)] text-base leading-[1.8]"
        />
      </div>
    )
  );

  // ========== ANSWERING 态 ==========
  // 提交按钮与 Cmd/Ctrl+Enter 快捷键共用同一判定：禁用态下快捷键静默不响应。
  const submitDisabled = saving || !answer.trim() || answerUploading || hasPendingUpload || hasUploadFailure;
  const handleSubmitAction = () => {
    if (unchangedSubmitted) {
      // 已提交且未改答案：纯翻页，不再重复提交判题
      setIdx((i) => Math.min(total - 1, i + 1));
      return;
    }
    void runSubmit();
  };
  const handleAnswerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (phase !== 'answering' || !isSubmitShortcut(e) || submitDisabled) return;
    e.preventDefault();
    handleSubmitAction();
  };
  const answeringView = (
    <div className="flex-1 min-h-0 flex flex-col gap-3" onKeyDown={handleAnswerKeyDown}>
      {/* 标题行：默认「第 i/n 题」，headerLeading（考试页「退出」）贴左，headerExtra（考试倒计时等）靠右 */}
      <div className="shrink-0 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {headerLeading}
          <h1 className="font-bold" style={{ fontSize: 'var(--fs-learn-h1)', lineHeight: '1.75rem', color: 'var(--learn-heading-1)' }}>
            {typeof title === 'function' ? title(idx, total) : (title ?? `第 ${idx + 1}/${total} 题`)}
            {typeLabel && (
              <span
                data-testid="question-type"
                className={`ml-2 align-middle text-sm font-medium ${
                  isMultiType ? 'text-[var(--brand-500)]' : 'text-[var(--text-tertiary)]'
                }`}
              >
                （{typeLabel}）
              </span>
            )}
          </h1>
        </div>
        {headerExtra}
      </div>

      <div
        ref={cardRef}
        data-testid="question-card"
        className={`flex-1 min-h-0 flex flex-col rounded-xl overflow-hidden border border-[var(--learn-card-border)] shadow-sm ${
          stemDragging ? 'select-none' : ''
        }`}
        style={{ backgroundColor: 'var(--learn-card-bg)' }}
      >
        {splitLayout ? (
          /* 左右模式（仅非理科：语文/英语/道法；题干 + 材料超过 7 行且卡片够宽）：
             左题面独立滚动，右作答/选项独立滚动；底栏（上一题 / 提交）仍横跨整卡。
             理科（数学/物理/化学）不进入此分支，走下方与原实现完全一致的上下布局。 */
          <div data-testid="question-split" className="flex-1 min-h-0 flex flex-row">
            <div
              ref={stemRef}
              data-testid="question-stem"
              className="w-1/2 min-w-0 overflow-y-auto p-4 border-r border-[var(--bg-subtle)]"
            >
              <div ref={stemContentRef} data-testid="question-stem-content" className="flow-root">
                {stemContent}
              </div>
              {stemExtras}
            </div>
            <div data-testid="question-answer" className="w-1/2 min-w-0 flex flex-col">
              {answerBody}
            </div>
          </div>
        ) : (
          <>
            {/* 题面 + 提示按钮 + 提示抽屉：超出滚动。非理科（语文/英语）阅读量大 → 上限 2/3，
                够短则按内容完整显示、剩下的全给作答区；理科维持原比例（选择题 60% 靠选项区可压缩，
                其它题型 1/3，给演算作答留 2/3）。 */}
            <div
              ref={stemRef}
              data-testid="question-stem"
              className={`shrink-0 overflow-y-auto p-4 border-b border-[var(--bg-subtle)] ${
                stemResized
                  ? ''
                  : nonScienceSubject
                    ? 'max-h-[66.67%]'
                    : choiceOptions
                      ? 'max-h-[60%]'
                      : 'max-h-[33%]'
              }`}
              style={stemResized ? { height: stemHeightPx } : undefined}
            >
              {splitEligible ? (
                <div ref={stemContentRef} data-testid="question-stem-content" className="flow-root">
                  {stemContent}
                </div>
              ) : (
                stemContent
              )}
              {stemExtras}
            </div>

            {/* 题干/作答分隔条：仅文本作答题显示，上下拖拽调题干高度，双击恢复默认比例 */}
            {!choiceOptions && (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="调整题干高度（双击恢复默认）"
                draggable={false}
                className="shrink-0 h-[10px] cursor-row-resize touch-none select-none flex items-center justify-center group"
                onPointerDown={handleStemResizePointerDown}
                onPointerMove={handleStemResizePointerMove}
                onPointerUp={endStemResize}
                onPointerCancel={endStemResize}
                onLostPointerCapture={endStemResize}
                onDoubleClick={resetStemHeight}
              >
                <span className="w-10 h-[3px] rounded-full bg-[var(--text-tertiary)] opacity-30 group-hover:opacity-70 group-hover:bg-[var(--brand-500)] group-active:opacity-100 group-active:bg-[var(--brand-500)] transition-all" />
              </div>
            )}

            {/* 作答区：选择题点选（flex-1 吃剩余空间、无保底——题干可占 60%，选项靠内部滚动兜底，
                避免 140px 保底把底部提交按钮顶出可视区）/ 理科文本作答（左编辑右预览草稿，占卡片 2/3：
                flex-[2] + 保底高度，题面限高 1/3 时不被挤没）/ 非理科文本作答（单栏 textarea，题干可占
                2/3，故无保底：带保底会与 66.67% 的题干相加溢出卡片、把提交按钮裁掉） */}
            <div
              ref={answerRef}
              data-testid="question-answer"
              className={choiceOptions || nonScienceSubject ? 'flex-1 min-h-0 flex' : 'flex-[2] min-h-[140px] flex'}
            >
              {answerBody}
            </div>
          </>
        )}

        {/* P1 拦截提示（已作答的自评题 / 判题 409）：停留当前题，不重发请求 */}
        {submitBlocked && (
          <p
            data-testid="submit-blocked"
            role="alert"
            className="shrink-0 px-3 pb-2 text-sm text-[var(--error)]"
          >
            {submitBlocked}
          </p>
        )}
        {submitError && (
          <p
            role="alert"
            className="shrink-0 px-3 pb-2 text-sm text-[var(--error)]"
          >
            答案保存失败：{submitError}
          </p>
        )}

        {/* 底部：关闭（可选）/ 上一题 / 提交 */}
        <div className="shrink-0 flex items-center justify-between p-3 border-t border-[var(--bg-subtle)]">
          <div className="flex items-center gap-2">
            {onClose && (
              <button
                onClick={() => onClose(Object.keys(resultsRef.current).length)}
                disabled={saving}
                className="w-10 h-10 rounded-full border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-base)] transition-colors"
                title="关闭"
                aria-label="关闭"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
            {showPrevButton && (
              <button
                onClick={() => setIdx((i) => Math.max(0, i - 1))}
                disabled={saving || idx <= 0}
                className="flex items-center gap-1 h-10 px-4 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-tertiary)] text-sm disabled:opacity-40 hover:bg-[var(--bg-base)] transition-colors"
              >
                <ChevronLeftIcon />
                <span>上一题</span>
              </button>
            )}
          </div>
          <button
            onClick={handleSubmitAction}
            disabled={submitDisabled}
            className="w-12 h-12 rounded-full bg-[var(--brand-500)] text-white flex items-center justify-center disabled:opacity-40 hover:bg-[var(--brand-600)] transition-all shadow-md"
            title={
              saving
                ? '正在保存答案'
                : !answer.trim()
                  ? '请先作答'
                  : answerUploading
                    ? '图片上传中'
                    : hasPendingUpload
                      ? '有图片未上传完成，请删除标记后重试'
                      : hasUploadFailure
                        ? '有图片上传失败，请删除标记后重新粘贴'
                        : '提交'
            }
            aria-label="提交"
            aria-busy={saving}
          >
            {saving ? (
              <svg className="animate-spin" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="12 5 19 12 12 19" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  const view = phase === 'self_assess' ? selfAssessView
    : phase === 'judging' ? (judgingSlot ?? judgingView)
    : answeringView;

  // ========== 外壳：variant 只影响这里，内部答题区完全一致 ==========
  if (variant === 'modal') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" role="dialog" aria-modal="true">
        {/* relative：modalExtras（DiscussDrawer 等 absolute 浮层）以本壳为定位容器 */}
        <div className="relative w-[92vw] max-w-5xl h-[88vh] flex flex-col p-3">
          {view}
          {(phase === 'answering' || phase === 'self_assess') && modalExtras}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col" style={{ maxWidth: 'var(--learn-card-max-w)', width: '100%', margin: '0 auto' }}>
      {view}
    </div>
  );
}
