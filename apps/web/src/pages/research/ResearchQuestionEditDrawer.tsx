import { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  MarkdownImg,
  MarkdownSvg,
  markdownComponents,
  markdownRehypePlugins,
  markdownRemarkPlugins,
  markdownRemarkPluginsWithBreaks,
  preprocessMarkdown,
  preprocessMaterialMarkdown,
} from '@/components/markdown';
import { invalidateMaterialDoc, useMaterialDoc } from '@/hooks/useMaterialDoc';
import { splitOptionsFromContent } from './splitOptionsFromContent';
import { ConfirmDialog } from '@/components/base/ConfirmDialog';
import { toast } from '@/components/base/Toast';
import { DraftWhiteboard } from '@/components/business/DraftWhiteboard';
import { ensureJpeg } from '@/utils/image-convert';
import { compressImageFile, MAX_IMAGE_BYTES } from '@/utils/image-compress';
import {
  ApiError,
  createResearchQuestion,
  deleteResearchImages,
  forkResearchPaperQuestion,
  getResearchTagOptions,
  updateResearchMaterial,
  updateResearchPaperQuestion,
  uploadResearchImage,
  type ResearchQuestionDetail,
  type ResearchTagOptions,
} from '@/services/api';

/** 抽屉宽度会话记忆：模块级，本会话内跨开关 / 跨试卷保持，刷新归 null。 */
let lastWidthPx: number | null = null;
/** 宽度上限：视口 92%（与原 class 的 92vw 一致）；下限保书写空间，窄屏时等于上限=禁调。 */
const WIDTH_MAX_PX = () => window.innerWidth * 0.92;
const WIDTH_MIN_PX = () => Math.min(360, WIDTH_MAX_PX());
/** 草稿栏宽度（占两栏行的 %）：默认 2/3；会话内记忆，刷新归默认；夹紧 [40, 80] 保左栏可读。 */
let lastDraftWidthPct: number | null = null;
const DRAFT_W_DEFAULT_PCT = 200 / 3; // 66.67%，草稿占约 2/3
const DRAFT_W_MIN_PCT = 40;
const DRAFT_W_MAX_PCT = 80;

export interface ResearchQuestionEditDrawerProps {
  /** 五字段原值，勿剥离；传 null 进入新增模式 */
  question: ResearchQuestionDetail | null;
  /** 新增模式默认题号（默认最大题号+1，可手改） */
  createQuestionNo?: number;
  onClose: () => void;
  onSaved: () => void;
  /** 所属试卷 id：共享材料保存时随请求下发（管线按卷同步兄弟题、审计锚到卷） */
  paperId: number;
  /** 学科 id：拉取知识点 / 中考模型可选项 */
  subjectId: number;
  /** 学科名（`subjects.name`，如 数学/语文）：非理科不默认展开草稿 */
  subjectName: string;
  /** 与本题共享同一 materialUrl 的其它题号（详情页算好传入），用于共享材料的影响面提示 */
  sharedWith?: number[];
  /** 本题被其它试卷引用：保存时选择生成新题或更新原题 */
  shared?: boolean;
  /** 本卷共用同一 materialUrl 且自身跨卷共享的其它题 id（不含当前题，由抽屉自己 fork） */
  materialCohortSharedIds?: number[];
  /** 当前题 fork 成功后回调（父页据此更新编辑对象 id 与 shared 标记） */
  onQuestionForked?: (newQuestionId: number) => void;
  /** 404 等陈旧态：父页关抽屉并重拉列表 */
  onStale?: () => void;
  /** 共享材料保存成功：详情页据此更新本题 materialUrl 并重拉列表 */
  onMaterialSaved?: (newUrl: string) => void;
}

type FieldKey = 'content' | 'options' | 'materialText' | 'answer' | 'explanation' | 'approach';
const FIELD_KEYS: readonly FieldKey[] = ['content', 'options', 'materialText', 'answer', 'explanation', 'approach'];
type Drafts = Record<FieldKey, string>;

/**
 * 状态机：closed/loading 在父组件（详情页加载数据后才挂载本抽屉），本组件从 editing 起步。
 * editing →(传图) uploading →(全部完成) editing
 * editing →(保存) validating →(校验过) saving →(成功) saved / (失败) error
 * editing →(取消且 dirty/有会话图) closing →(确认) 清理并 closed
 */
type Status = 'editing' | 'uploading' | 'validating' | 'saving' | 'saved' | 'error' | 'closing';

const FIELD_LABEL: Record<FieldKey, string> = {
  content: '题干',
  options: '选项',
  materialText: '私有资料',
  answer: '标准答案',
  explanation: '解析',
  approach: '思路',
};

/** 可纠正的题型全集（题库白名单）：管线把 short_answer 误识别成 true_false 时在这里改回。
 *  数学另含几综/代综/新定义/圆综四类解答综合题。 */
const TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'choice', label: '单选' },
  { value: 'multi_choice', label: '多选' },
  { value: 'true_false', label: '判断' },
  { value: 'fill_blank', label: '填空' },
  { value: 'short_answer', label: '简答' },
  { value: 'proof', label: '证明' },
  { value: 'calculation', label: '计算' },
  { value: 'geometry_synthesis', label: '几综' },
  { value: 'algebra_synthesis', label: '代综' },
  { value: 'new_definition', label: '新定义' },
  { value: 'circle_synthesis', label: '圆综' },
];
const TYPE_VALUES: ReadonlySet<string> = new Set(TYPE_OPTIONS.map((o) => o.value));
/** 既是 Markdown 预览域，也是唯一允许贴图的域：选项（JSON 文本域）不在其中，
 *  给它上传按钮会把 `![图N](url)` 写进 JSON，直接把题目变成不可保存状态。 */
const MARKDOWN_FIELDS: ReadonlySet<FieldKey> = new Set<FieldKey>([
  'content', 'materialText', 'answer', 'explanation', 'approach',
]);

const NOTICE = '本次修正仅影响之后的判题，不会修改已有作答记录、错题本、积分与掌握度。';
/** 理科：草稿白板默认展开（画图/演算对照）。文科类（语文/英语/政史地）默认收起。 */
const SCIENCE_SUBJECTS: ReadonlySet<string> = new Set(['数学', '物理', '化学', '生物']);
/** 共享材料标记写法（与管线注入 + 前端渲染口径一致，见 pdf_emphasis.py / global.css）。 */
const MATERIAL_MARKUP_HELP: ReadonlyArray<{
  label: string;
  demo: React.ReactNode;
  code: string;
}> = [
  {
    label: '波浪线',
    demo: <span style={{ textDecoration: 'underline wavy', textUnderlineOffset: '4px' }}>水稻种植史</span>,
    code: '<span style="text-decoration: underline wavy; text-underline-offset: 4px;">水稻种植史</span>',
  },
  {
    label: '加点字',
    demo: <><span className="cn-emphasis-dot">高</span><span className="cn-emphasis-dot">涨</span></>,
    code: '<span class="cn-emphasis-dot">高</span><span class="cn-emphasis-dot">涨</span>',
  },
  {
    label: '下划线',
    demo: <u>嘉年华</u>,
    code: '<u>嘉年华</u>',
  },
  {
    label: '加粗字',
    demo: <strong>加粗文字</strong>,
    code: '**加粗文字**',
  },
];
const failedToken = (n: number) => `［图${n} 上传失败］`;
/** 失败标记由本组件生成，预览里补一层标红 span；rehype-raw 会把内联 HTML 渲染成真实元素。 */
const FAILED_TOKEN_RE = /［图\d+ 上传失败］/g;

/** 可拖进草稿的 markdown 组件：img 换成开启 dragToDraft 的 MarkdownImg，
 *  内嵌 <svg> 走 MarkdownSvg（先栅格化成 PNG 再进草稿）。
 *  与训练轨题面图一致（pointer 事件；iPad 上原生 HTML5 拖拽不生效）。 */
const draggableMarkdownComponents = {
  ...markdownComponents,
  img: (props: { src?: string; alt?: string }) => <MarkdownImg {...props} dragToDraft />,
  svg: MarkdownSvg,
};

function initialDrafts(q: ResearchQuestionDetail | null): Drafts {
  if (q === null) {
    return { content: '', options: '', materialText: '', answer: '', explanation: '', approach: '' };
  }
  return {
    content: q.content,
    // 无选项题（填空/简答/证明）后端 parse 出 null：留空而不是写出 "null" 字面量。
    options: q.options === null ? '' : JSON.stringify(q.options, null, 2),
    // 私有资料：没有材料就是空框，保存时空串按 null 落库。
    materialText: q.materialText ?? '',
    answer: q.answer,
    explanation: q.explanation ?? '',
    approach: q.approach ?? '',
  };
}

/** 模型标签的稳定签名（用于判断是否改动）。 */
function modelTagSignature(tags: Array<{ category: string; model: string }>): string {
  return tags.map((t) => `${t.category}|${t.model}`).sort().join(',');
}

/** 选项卡片仅在这三种题型 + 合法非空 options 时渲染；与判题侧选择题类型一致。 */
const CHOICE_TYPES: ReadonlySet<string> = new Set(['choice', 'multi_choice', 'true_false']);

interface ChoiceOption {
  label: string;
  text: string;
}

/** 从实时选项 JSON 派生卡片数据；JSON 正在编辑或不合法时返回 null，不报错。 */
function parseChoiceOptions(type: string, optionsJson: string): ChoiceOption[] | null {
  if (!CHOICE_TYPES.has(type)) return null;
  if (!optionsJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(optionsJson);
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 10) return null;
    if (
      !parsed.every(
        (o) => o !== null && typeof o === 'object' &&
          typeof (o as { label?: unknown }).label === 'string' &&
          typeof (o as { text?: unknown }).text === 'string',
      )
    ) return null;
    return parsed as ChoiceOption[];
  } catch {
    return null;
  }
}

/** 点选写 answer：单选/判断再点同一项取消；多选按 options 出现顺序拼接。 */
function toggleAnswer(
  current: string,
  label: string,
  multi: boolean,
  options: ChoiceOption[],
): string {
  if (!multi) return current === label ? '' : label;
  const picked = new Set(current.split(''));
  if (picked.has(label)) picked.delete(label);
  else picked.add(label);
  return options.map((o) => o.label).filter((l) => picked.has(l)).join('');
}

/** 统一 markdown 渲染：/uploads/ 由 markdown.tsx 的 resolveAsset 特判透传。
 *  上传失败占位（spec §6.1「标红失败图」）在预览中染成错误色。
 *  插件与运行态一致（含 remarkBreaks）：学生看到的换行/公式/HTML/SVG 与这里预览相同。
 *  `dragToDraft`：预览里的图片/内嵌 SVG 可拖进右侧草稿（教研要拿解析/思路里的图对照标注；
 *  Pointer 事件，鼠标/触屏都能拖，同题面图口径）。选项卡片不开启。 */
function MaterialMarkupHelp({ testId }: { testId: string }) {
  return (
    <div
      data-testid={testId}
      className="mb-2 rounded-lg border border-gray-200 px-3 py-2 text-xs leading-relaxed"
      style={{ color: 'var(--text-secondary)', background: 'var(--bg-base)' }}
    >
      <p className="mb-2 font-semibold" style={{ color: 'var(--text-primary)' }}>
        材料标记写法（直接写进正文源码，保存后按效果显示）
      </p>
      <div className="space-y-2">
        {MATERIAL_MARKUP_HELP.map((item) => (
          <div key={item.label}>
            <div>
              {item.label}：{item.demo}
            </div>
            <code
              className="mt-0.5 block break-all rounded bg-gray-50 px-1.5 py-1"
              style={{ color: 'var(--text-primary)' }}
            >
              {item.code}
            </code>
          </div>
        ))}
      </div>
    </div>
  );
}

function MarkdownBlock({ text, dragToDraft = false }: { text: string; dragToDraft?: boolean }) {
  const decorated = text.replace(
    FAILED_TOKEN_RE,
    (marker) => `<span class="research-upload-failure" style="color:var(--error)">${marker}</span>`,
  );
  return (
    <ReactMarkdown
      remarkPlugins={markdownRemarkPluginsWithBreaks}
      rehypePlugins={markdownRehypePlugins}
      components={dragToDraft ? draggableMarkdownComponents : markdownComponents}
    >
      {preprocessMarkdown(decorated)}
    </ReactMarkdown>
  );
}

interface ChoiceOptionCardsProps {
  options: ChoiceOption[];
  answer: string;
  multi: boolean;
  disabled: boolean;
  onSelect: (answer: string) => void;
}

/** 选项卡片：点选即写标准答案（label 字符串），只改 answer，不动 options。 */
function ChoiceOptionCards({ options, answer, multi, disabled, onSelect }: ChoiceOptionCardsProps) {
  return (
    <div data-testid="choice-options" className="mt-2 flex flex-col gap-2">
      {options.map((opt, i) => {
        const selected = multi ? answer.split('').includes(opt.label) : answer === opt.label;
        return (
          <button
            key={`${opt.label}-${i}`}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            aria-label={`将${opt.label}设为正确答案`}
            onClick={() => onSelect(toggleAnswer(answer, opt.label, multi, options))}
            className={`w-full flex items-start gap-2 rounded-lg border p-2 text-left text-sm transition-colors ${selected ? 'border-[var(--brand-500)] bg-orange-50' : 'border-gray-200 hover:bg-gray-50'}`}
          >
            <span className="shrink-0 font-semibold" style={{ color: 'var(--text-primary)' }}>{opt.label}</span>
            <span className="min-w-0"><MarkdownBlock text={opt.text} /></span>
          </button>
        );
      })}
    </div>
  );
}

interface EditFieldProps {
  fieldKey: FieldKey;
  value: string;
  markdown: boolean;
  busy: boolean;
  onChange: (v: string) => void;
  /** caret = 触发时的光标/选区起点；父组件据此把图片占位插到光标处而不是字段末尾。 */
  onFiles: (files: File[], caret: number | null) => void;
  /** 把 textarea 元素交给父组件，供插入后回填光标、异步替换占位时平移光标。 */
  registerTextarea: (el: HTMLTextAreaElement | null) => void;
  /** 纯文本粘贴（无图片）时回调；返回 true 表示已消费，阻止浏览器默认粘贴。 */
  onPlainPaste?: (el: HTMLTextAreaElement, text: string) => boolean;
  onBlur?: () => void;
}

/** 每个字段一个实例：上传控件、token 桶、draft 写入都由 fieldKey 路由，互不串字段。 */
function EditField({
  fieldKey, value, markdown, busy, onChange, onFiles, registerTextarea, onPlainPaste, onBlur,
}: EditFieldProps) {
  const label = FIELD_LABEL[fieldKey];
  const id = `research-field-${fieldKey}`;
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // 上传按钮走系统文件选择框：按钮自身会把焦点从 textarea 带走，
  // 所以记下最近一次真实光标；从未进过这个字段时为 null → 父组件按末尾处理（与旧行为一致）。
  const lastCaretRef = useRef<number | null>(null);

  /** 同时保留本地 ref（拿 selectionStart）并上报给父组件（插入后回填光标）。 */
  const attachTextarea = (el: HTMLTextAreaElement | null) => {
    textareaRef.current = el;
    registerTextarea(el);
  };
  const rememberCaret = (el: HTMLTextAreaElement) => {
    lastCaretRef.current = el.selectionStart;
  };

  return (
    <div data-field={fieldKey} className="mt-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
          {label}
        </label>
        {markdown && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              aria-label={`上传图片到${label}`}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = ''; // 同一文件可重复选
                if (files.length > 0) onFiles(files, lastCaretRef.current);
              }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="px-2.5 py-1 rounded-lg border border-gray-200 text-xs"
              style={{ color: 'var(--text-secondary)' }}
            >
              上传图片
            </button>
          </>
        )}
      </div>
      <textarea
        id={id}
        ref={attachTextarea}
        aria-label={label}
        value={value}
        disabled={busy}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onBlur?.()}
        onFocus={(e) => rememberCaret(e.currentTarget)}
        onClick={(e) => rememberCaret(e.currentTarget)}
        onKeyUp={(e) => rememberCaret(e.currentTarget)}
        onPaste={(e) => {
          if (!markdown) return; // JSON 域不接图，保持原生文本粘贴
          const files: File[] = [];
          // 事件对象在 await 后失效：同步读完 clipboardData 再交给上传流程
          for (const item of Array.from(e.clipboardData?.items ?? [])) {
            if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
            const file = item.getAsFile();
            if (file) files.push(file);
          }
          if (files.length === 0) {
            // 纯文本粘贴：题干可先尝试把 A–D 选项拆回选项字段
            const text = e.clipboardData?.getData('text/plain') ?? '';
            if (text && onPlainPaste?.(e.currentTarget, text)) e.preventDefault();
            return;
          }
          e.preventDefault();
          onFiles(files, e.currentTarget.selectionStart ?? null);
        }}
        onDrop={(e) => {
          if (!markdown) {
            // 选项 JSON 域：拦下文件拖拽避免浏览器导航，但绝不写进草稿
            if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault();
            return;
          }
          const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
          if (files.length === 0) {
            if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault();
            return;
          }
          e.preventDefault();
          onFiles(files, e.currentTarget.selectionStart ?? null);
        }}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault();
        }}
        placeholder={fieldKey === 'options' ? '按 [{"label":"A","text":"选项内容"}] 格式填写；无选项题留空' : `编辑${label}`}
        className="w-full min-h-[5rem] p-2 rounded-lg border border-gray-200 bg-transparent text-sm resize-y outline-none"
        style={{ color: 'var(--text-primary)' }}
      />
      {markdown && (
        <div data-testid={`preview-${fieldKey}`} className="md-prose mt-1 rounded-lg border border-gray-100 p-2 text-sm">
          {/* 教研编辑用：题干/私有资料/答案/解析/思路里的图与内嵌 SVG 都可拖进右侧草稿 */}
          <MarkdownBlock text={value} dragToDraft />
        </div>
      )}
    </div>
  );
}

export default function ResearchQuestionEditDrawer({
  question,
  createQuestionNo,
  onClose,
  onSaved,
  paperId,
  subjectId,
  subjectName,
  sharedWith,
  shared = false,
  materialCohortSharedIds = [],
  onQuestionForked,
  onStale,
  onMaterialSaved,
}: ResearchQuestionEditDrawerProps) {
  const isCreate = question === null;
  const questionKey = question === null ? 'new' : String(question.id);
  const materialUrl = question?.materialUrl ?? null;
  const [activeQuestionId, setActiveQuestionId] = useState<number | null>(question?.id ?? null);
  const [isShared, setIsShared] = useState(shared === true);
  const [sharedSavePromptOpen, setSharedSavePromptOpen] = useState(false);
  const [questionNoDraft, setQuestionNoDraft] = useState(() => String(createQuestionNo ?? 1));
  const [drafts, setDrafts] = useState<Drafts>(() => initialDrafts(question));
  // 题型单独成 state：可纠正管线误判（如 short_answer 被识别成 true_false）。
  const [typeDraft, setTypeDraft] = useState(question?.type ?? 'choice');
  // 知识点 / 中考模型：标签与选项，人工改后随保存一起提交。
  const [tagOptions, setTagOptions] = useState<ResearchTagOptions | null>(null);
  const [tagOptionsError, setTagOptionsError] = useState('');
  const [kpDraft, setKpDraft] = useState<number[]>(
    () => (question?.knowledgePoints ?? []).map((p) => p.id).sort((a, b) => a - b),
  );
  const [modelDraft, setModelDraft] = useState<Array<{ category: string; model: string }>>(
    () => (question?.modelTags ?? []).map((t) => ({ category: t.category, model: t.model })),
  );
  const initialKpRef = useRef<number[]>(
    (question?.knowledgePoints ?? []).map((p) => p.id).sort((a, b) => a - b),
  );
  const initialModelRef = useRef(modelTagSignature(
    (question?.modelTags ?? []).map((t) => ({ category: t.category, model: t.model })),
  ));
  // 共享材料：双击预览进编辑；点区块外触发「确认修改」；保存走管线 CLI 真实落盘。
  const materialDoc = useMaterialDoc(materialUrl);
  const [materialEditing, setMaterialEditing] = useState(false);
  const [materialDraft, setMaterialDraft] = useState<string | null>(null);
  const [materialConfirm, setMaterialConfirm] = useState(false);
  const [materialSaving, setMaterialSaving] = useState(false);
  // 材料标记写法帮助（波浪线/加点字/下划线/加粗）开合
  const [materialHelpOpen, setMaterialHelpOpen] = useState(false);
  const materialSectionRef = useRef<HTMLDivElement>(null);
  //  outside-click 监听不随每次击键重挂：草稿最新值走 ref 镜像
  const materialDraftRef = useRef<string | null>(null);
  const materialOriginalRef = useRef('');
  const initialTypeRef = useRef(question?.type ?? 'choice');
  // 与 LatexEditor 的 valueRef 同口径：异步上传 await 期间也能拿到最新文本，
  // 避免旧快照覆盖老师在占位之后继续敲的内容。
  const draftsRef = useRef(drafts);
  const initialRef = useRef<Drafts>(initialDrafts(question));
  const questionIdRef = useRef(questionKey);
  // 各字段 textarea：插入图片后回填光标、异步替换占位时平移光标。
  const textareaRefs = useRef<Map<FieldKey, HTMLTextAreaElement>>(new Map());
  // 插入后待落的光标位：上传完成会替换占位串（长度变化），rAF 落光标前先按替换长度修正。
  const pendingCaretsRef = useRef<Map<FieldKey, number>>(new Map());
  const [status, setStatus] = useState<Status>('editing');
  // 「已对照原卷」默认勾选：教研员改题前通常已核对原卷，免去每次手动勾选。
  const [confirmedSource, setConfirmedSource] = useState(true);
  const [note, setNote] = useState('');
  const [uploadCount, setUploadCount] = useState(0);
  // 草稿白板开合：复用现成的手写白板组件；persist=false，关抽屉即卸载清空。
  // 理科默认展开（对照演算/画图）；非理科默认收起，不占编辑区（2026-12-10 用户要求）。
  const [draftOpen, setDraftOpen] = useState(() => SCIENCE_SUBJECTS.has(subjectName));
  const [draftWidthPct, setDraftWidthPct] = useState<number>(() =>
    lastDraftWidthPct === null
      ? DRAFT_W_DEFAULT_PCT
      : Math.min(DRAFT_W_MAX_PCT, Math.max(DRAFT_W_MIN_PCT, lastDraftWidthPct)),
  );
  const [draftDragging, setDraftDragging] = useState(false);
  const draftColRef = useRef<HTMLDivElement>(null);
  const draftWidthRef = useRef(draftWidthPct);
  const draftResizeStartRef = useRef<{ startX: number; startPct: number; baseW: number } | null>(null);

  const applyDraftWidth = useCallback((pct: number) => {
    const clamped = Math.min(DRAFT_W_MAX_PCT, Math.max(DRAFT_W_MIN_PCT, pct));
    draftWidthRef.current = clamped;
    setDraftWidthPct(clamped);
  }, []);

  const handleDraftResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    // 基准 = 两栏行的宽（width: N% 的参照），与 CSS 百分比同口径
    const row = draftColRef.current?.parentElement;
    const baseW = row?.getBoundingClientRect().width ?? 0;
    draftResizeStartRef.current = { startX: e.clientX, startPct: draftWidthRef.current, baseW };
    setDraftDragging(true);
  };

  const handleDraftResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = draftResizeStartRef.current;
    if (!start || start.baseW <= 0) return;
    // 向左拖 clientX 变小 → 草稿变宽（百分比增量）
    applyDraftWidth(start.startPct + ((start.startX - e.clientX) / start.baseW) * 100);
  };

  const endDraftResize = () => {
    if (!draftResizeStartRef.current) return; // pointerup / lostpointercapture 幂等收尾
    draftResizeStartRef.current = null;
    setDraftDragging(false);
    lastDraftWidthPct = draftWidthRef.current;
  };

  /** 选项卡片数据：从实时 JSON + 当前题型派生，改题型/JSON 即时更新；非选择题/非法 JSON → null。 */
  const choiceOptions = parseChoiceOptions(typeDraft, drafts.options);

  const [widthPx, setWidthPx] = useState<number | null>(() =>
    lastWidthPx === null ? null : Math.min(WIDTH_MAX_PX(), Math.max(WIDTH_MIN_PX(), lastWidthPx)),
  );
  const [dragging, setDragging] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const widthPxRef = useRef(widthPx);
  const resizeStartRef = useRef<{ startX: number; startPx: number } | null>(null);

  const applyWidth = useCallback((px: number) => {
    const clamped = Math.min(WIDTH_MAX_PX(), Math.max(WIDTH_MIN_PX(), px));
    widthPxRef.current = clamped;
    setWidthPx(clamped);
  }, []);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const startPx =
      drawerRef.current?.getBoundingClientRect().width ||
      widthPxRef.current ||
      Math.min(512, WIDTH_MAX_PX());
    resizeStartRef.current = { startX: e.clientX, startPx };
    setDragging(true);
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = resizeStartRef.current;
    if (!start) return;
    // 向左拖 clientX 变小 → 变宽；向右拖变窄（右侧抽屉的直觉方向）
    applyWidth(start.startPx + (start.startX - e.clientX));
  };

  const endResize = () => {
    if (!resizeStartRef.current) return; // pointerup / lostpointercapture 各触发一次，幂等收尾
    resizeStartRef.current = null;
    setDragging(false);
    lastWidthPx = widthPxRef.current; // 落定即写会话记忆
  };

  const tokensRef = useRef<Map<FieldKey, Set<string>>>(
    new Map(FIELD_KEYS.map((key) => [key, new Set<string>()])),
  );
  const abortRef = useRef<Map<string, AbortController>>(new Map());
  const sessionUrlsRef = useRef<Set<string>>(new Set());
  const seqRef = useRef(0);

  const setField = useCallback((key: FieldKey, value: string) => {
    draftsRef.current = { ...draftsRef.current, [key]: value };
    setDrafts(draftsRef.current);
  }, []);

  /** 题型为单选/多选且尚未填选项时，从题干里拆出连续 A–C/A–D 选项并写回两个字段。 */
  const subNo = question?.subNo ?? 0;
  const extractOptionsFromStem = useCallback((content: string): boolean => {
    if (typeDraft !== 'choice' && typeDraft !== 'multi_choice') return false;
    if (draftsRef.current.options.trim() !== '') return false;
    const split = splitOptionsFromContent(content, subNo);
    if (!split) return false;
    draftsRef.current = {
      ...draftsRef.current,
      content: split.stem,
      options: JSON.stringify(split.options, null, 2),
    };
    setDrafts(draftsRef.current);
    return true;
  }, [typeDraft, subNo]);

  const handleContentPaste = useCallback((el: HTMLTextAreaElement, text: string): boolean => {
    const current = draftsRef.current.content;
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? current.length;
    const pasted = text.replace(/\r\n?/g, '\n');
    return extractOptionsFromStem(current.slice(0, start) + pasted + current.slice(end));
  }, [extractOptionsFromStem]);

  const handleContentBlur = useCallback(() => {
    extractOptionsFromStem(draftsRef.current.content);
  }, [extractOptionsFromStem]);

  /** 精确替换「指定字段」的占位串；找不到（老师已删掉占位）就丢弃结果，绝不追加。 */
  const replaceToken = useCallback((key: FieldKey, token: string, replacement: string) => {
    const cur = draftsRef.current[key];
    const idx = cur.indexOf(token);
    if (idx < 0) return;
    const el = textareaRefs.current.get(key) ?? null;
    const focused = el !== null && document.activeElement === el;
    const selStart = el && focused ? el.selectionStart : null;
    const selEnd = el && focused ? el.selectionEnd : null;
    setField(key, cur.slice(0, idx) + replacement + cur.slice(idx + token.length));
    // 光标在占位之后时随替换长度平移，别让异步上传把正在输入的光标拽走。
    const shift = (p: number) =>
      p <= idx ? p : p <= idx + token.length ? idx + replacement.length : p + replacement.length - token.length;
    const pending = pendingCaretsRef.current.get(key);
    if (pending !== undefined) pendingCaretsRef.current.set(key, shift(pending));
    if (!focused || selStart === null || selEnd === null) return;
    requestAnimationFrame(() => {
      const node = textareaRefs.current.get(key);
      if (!node || document.activeElement !== node) return;
      node.setSelectionRange(shift(selStart), shift(selEnd));
    });
  }, [setField]);

  /** 切题/关闭时按「发起时归属」失效在途上传：abort + 清占位。
   *  绝不在 setState 的函数式 updater 里写 ref（updater 可能被 React 延后到渲染阶段执行，
   *  会覆盖调用方随后同步写入的 ref，造成切题后旧题草稿复活）。 */
  const abortAllUploads = useCallback(() => {
    const tokensByField = Array.from(tokensRef.current.entries());
    for (const ctrl of abortRef.current.values()) ctrl.abort();
    abortRef.current.clear();
    const cleaned = { ...draftsRef.current };
    let changed = false;
    for (const [key, tokens] of tokensByField) {
      if (tokens.size === 0) continue;
      let text = cleaned[key];
      for (const token of tokens) text = text.split(token).join('');
      if (text !== cleaned[key]) {
        cleaned[key] = text;
        changed = true;
      }
    }
    if (changed) {
      draftsRef.current = cleaned;
      setDrafts(cleaned); // 值式提交：ref 与 state 同一次写入，顺序确定
    }
    for (const tokens of tokensRef.current.values()) tokens.clear();
  }, []);

  // 父组件可能在抽屉开着时换成另一题：重置全部草稿并让旧上传按归属失效。
  useEffect(() => {
    if (questionKey === questionIdRef.current) return;
    questionIdRef.current = questionKey;
    abortAllUploads();
    const fresh = initialDrafts(question);
    initialRef.current = fresh;
    draftsRef.current = fresh;
    setDrafts(fresh);
    setConfirmedSource(true);
    setNote('');
    setUploadCount(0);
    setStatus('editing');
    const nextType = question?.type ?? 'choice';
    setTypeDraft(nextType);
    setQuestionNoDraft(String(createQuestionNo ?? 1));
    const freshKps = (question?.knowledgePoints ?? []).map((p) => p.id).sort((a, b) => a - b);
    initialKpRef.current = freshKps;
    setKpDraft(freshKps);
    const freshTags = (question?.modelTags ?? []).map((t) => ({ category: t.category, model: t.model }));
    initialModelRef.current = modelTagSignature(freshTags);
    setModelDraft(freshTags);
    setActiveQuestionId(question?.id ?? null);
    setIsShared(shared === true);
    setSharedSavePromptOpen(false);
    setMaterialEditing(false);
    setMaterialDraft(null);
    setMaterialConfirm(false);
    setMaterialSaving(false);
    setMaterialHelpOpen(false);
    materialDraftRef.current = null;
    initialTypeRef.current = nextType;
    pendingCaretsRef.current.clear();
    sessionUrlsRef.current.clear();
  }, [question, questionKey, createQuestionNo, shared, abortAllUploads]);

  const loadTagOptions = useCallback(() => {
    if (!subjectId) return;
    setTagOptionsError('');
    getResearchTagOptions(subjectId)
      .then((res) => setTagOptions(res))
      .catch((err: unknown) => {
        setTagOptionsError(err instanceof Error ? err.message : '选项加载失败');
      });
  }, [subjectId]);

  useEffect(() => {
    loadTagOptions();
  }, [loadTagOptions]);

  /** 双击预览进入编辑：草稿与「进入编辑时的原文」都记下来，退出时比对是否脏。 */
  const enterMaterialEdit = useCallback(() => {
    if (materialDoc.status !== 'ready' || materialDoc.text == null) return;
    materialOriginalRef.current = materialDoc.text;
    materialDraftRef.current = materialDoc.text;
    setMaterialDraft(materialDoc.text);
    setMaterialEditing(true);
  }, [materialDoc.status, materialDoc.text]);

  /** 保存共享材料：先逐个 fork 本卷跨卷共享的题（含当前题），再走管线 CLI（doc_key 重算 + 同卷共享题同步 + override 防冲掉）。 */
  const saveMaterial = useCallback(async () => {
    const content = materialDraftRef.current;
    if (!materialUrl || content == null || materialSaving) return;
    if (!confirmedSource) {
      toast('error', '请先勾选「已对照原卷」再保存共享资料');
      setMaterialConfirm(false);
      return;
    }
    setMaterialSaving(true);
    try {
      // 当前题排第一；去重。即使当前题不共享也要跑（兄弟题可能有跨卷共享的）。
      const forkIds = [...new Set([
        ...(isShared && activeQuestionId != null ? [activeQuestionId] : []),
        ...materialCohortSharedIds,
      ])];
      for (const id of forkIds) {
        const forked = await forkResearchPaperQuestion(paperId, id);
        if (id === activeQuestionId) {
          if (forked.cloned) {
            // 记住新 id：父页随后的 question.id 变化不应触发「切题重置」
            questionIdRef.current = String(forked.questionId);
            setActiveQuestionId(forked.questionId);
            onQuestionForked?.(forked.questionId);
          }
          setIsShared(false);
        }
      }
      const res = await updateResearchMaterial({
        url: materialUrl,
        content,
        paperId,
        confirmedSource: true,
        note: note.trim() || undefined,
      });
      toast('success', '共享资料已保存，共用该资料的题目已同步');
      setMaterialConfirm(false);
      setMaterialEditing(false);
      setMaterialDraft(null);
      materialDraftRef.current = null;
      // 纯标记修改不换 doc_key → 同一 URL 原地重写；必须清缓存并重拉，
      // 否则预览显示旧文、再次编辑基于旧底稿，保存会覆盖上一次修改（2026-12-10 事故）
      invalidateMaterialDoc(res.newUrl);
      onMaterialSaved?.(res.newUrl);
      materialDoc.refresh();
    } catch (err) {
      // 保存失败留在编辑态，草稿不丢
      setMaterialConfirm(false);
      toast('error', err instanceof Error ? err.message : '共享资料保存失败');
      if (err instanceof ApiError && err.status === 404) onStale?.();
    } finally {
      setMaterialSaving(false);
    }
  }, [
    materialUrl, paperId, confirmedSource, note, onMaterialSaved, materialSaving, materialDoc,
    isShared, activeQuestionId, materialCohortSharedIds, onQuestionForked, onStale,
  ]);

  /** 点区块外：内容没变静默退出；变了弹「确认修改」。确认弹窗/保存中不重复触发。 */
  const requestMaterialExit = useCallback(() => {
    if (materialConfirm || materialSaving) return;
    const dirty = (materialDraftRef.current ?? '') !== materialOriginalRef.current;
    if (!dirty) {
      setMaterialEditing(false);
      setMaterialDraft(null);
      materialDraftRef.current = null;
      return;
    }
    setMaterialConfirm(true);
  }, [materialConfirm, materialSaving]);

  useEffect(() => {
    if (!materialEditing) return;
    const onDown = (e: MouseEvent) => {
      const el = materialSectionRef.current;
      if (el && !el.contains(e.target as Node)) requestMaterialExit();
    };
    // 同步挂载即可：触发编辑的是 dblclick，其前的 mousedown 已经发生，不会误伤
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [materialEditing, requestMaterialExit]);

  useEffect(() => () => abortAllUploads(), [abortAllUploads]);

  useEffect(() => {
    if (uploadCount > 0 && (status === 'editing' || status === 'error')) {
      setStatus('uploading');
    } else if (uploadCount === 0 && status === 'uploading') {
      setStatus('editing');
    }
  }, [uploadCount, status]);

  const handleFiles = useCallback((key: FieldKey, files: File[], caret: number | null) => {
    const accepted: File[] = [];
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      if (file.size > MAX_IMAGE_BYTES) {
        toast('error', '图片过大（最大 5MB）');
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length === 0) return;

    const current = draftsRef.current[key];
    const imageCount = (current.match(/!\[[^\]]*\]\([^)]*\)/g) ?? []).length;
    // 软上限：超过 6 张只提示，仍照常上传（与 LatexEditor 一致）。
    if (imageCount + accepted.length > 6) toast('error', '图片较多，建议精简');

    const planned = accepted.map(() => {
      const n = ++seqRef.current;
      return { token: `__UPLOAD_${key}_${n}__`, n };
    });
    const bucket = tokensRef.current.get(key) as Set<string>;
    planned.forEach(({ token }) => bucket.add(token));

    // 批量占位一次插入：落在光标处，而不是永远追加到字段末尾。
    // 前后补换行保证 markdown 图片独占一行；多张图按选择顺序竖排。
    const at = caret === null ? current.length : Math.max(0, Math.min(caret, current.length));
    const needsLead = at > 0 && current[at - 1] !== '\n';
    const needsTail = at < current.length && current[at] !== '\n';
    const block = `${needsLead ? '\n' : ''}${planned.map(({ token }) => token).join('\n')}${needsTail ? '\n' : ''}`;
    setField(key, current.slice(0, at) + block + current.slice(at));
    setUploadCount((count) => count + accepted.length);

    // 受控 textarea 整体换值会把光标甩到末尾：算好的落点插完再摆回去。
    // 若上传先完成并替换了占位，replaceToken 会把这里记下的目标位一起按新长度平移。
    pendingCaretsRef.current.set(key, at + block.length);
    requestAnimationFrame(() => {
      const node = textareaRefs.current.get(key);
      const pos = pendingCaretsRef.current.get(key);
      pendingCaretsRef.current.delete(key);
      if (!node || pos === undefined) return;
      node.focus();
      node.setSelectionRange(pos, pos);
    });

    void (async () => {
      for (let i = 0; i < accepted.length; i += 1) {
        const { token, n } = planned[i];
        const ctrl = new AbortController();
        abortRef.current.set(token, ctrl);
        try {
          const jpeg = await ensureJpeg(accepted[i]);
          if (ctrl.signal.aborted) throw new Error('aborted');
          const compressed = await compressImageFile(jpeg);
          if (ctrl.signal.aborted) throw new Error('aborted');
          const { url } = await uploadResearchImage(compressed, ctrl.signal);
          sessionUrlsRef.current.add(url);
          replaceToken(key, token, `![图${n}](${url})`);
        } catch {
          if (ctrl.signal.aborted) {
            replaceToken(key, token, '');
          } else {
            replaceToken(key, token, failedToken(n));
            toast('error', '图片上传失败，请重试');
          }
        } finally {
          abortRef.current.delete(token);
          bucket.delete(token);
          setUploadCount((count) => count - 1);
        }
      }
    })();
  }, [replaceToken, setField]);

  const kpSignature = (ids: number[]) => ids.slice().sort((a, b) => a - b).join(',');
  const kpChanged = kpSignature(kpDraft) !== kpSignature(initialKpRef.current);
  const modelChanged = modelTagSignature(modelDraft) !== initialModelRef.current;

  const toggleKp = (id: number) => {
    setKpDraft((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      return prev.length >= 3 ? prev : [...prev, id];
    });
  };
  const toggleModel = (category: string, model: string) => {
    setModelDraft((prev) => {
      const exists = prev.some((t) => t.category === category && t.model === model);
      if (exists) return prev.filter((t) => !(t.category === category && t.model === model));
      const base = model === ''
        ? prev.filter((t) => t.category !== category)
        : prev.filter((t) => !(t.category === category && t.model === ''));
      if (base.length >= 3) return prev;
      if (!base.some((t) => t.category === category)
          && new Set(base.map((t) => t.category)).size >= 2) return prev;
      return [...base, { category, model }];
    });
  };
  const parsedQuestionNo = Number(questionNoDraft);
  const questionNoValid = Number.isInteger(parsedQuestionNo)
    && parsedQuestionNo >= 1 && parsedQuestionNo <= 9999;
  const dirty =
    typeDraft !== initialTypeRef.current ||
    (isCreate && questionNoDraft !== String(createQuestionNo ?? 1)) ||
    kpChanged || modelChanged ||
    FIELD_KEYS.some((key) => drafts[key] !== initialRef.current[key]);
  const busy = status === 'validating' || status === 'saving' || status === 'saved';
  // 四个禁用条件（任一即禁）：无字段变更 / 未对照原卷 / 上传在 flight / saving 中。
  const createReady = questionNoValid
    && drafts.content.trim() !== '' && drafts.answer.trim() !== '';
  const saveDisabled =
    (isCreate ? !createReady : (!dirty || !confirmedSource)) || uploadCount > 0 ||
    busy || status === 'closing';

  /** 六字段共用同一套编辑/预览/传图接线；渲染顺序在 JSX 里显式排列。 */
  const fieldNode = (key: FieldKey) => (
    <EditField
      key={`${questionKey}-${key}`}
      fieldKey={key}
      value={drafts[key]}
      markdown={MARKDOWN_FIELDS.has(key)}
      busy={busy}
      onChange={(v) => setField(key, v)}
      onFiles={(files, caret) => handleFiles(key, files, caret)}
      onPlainPaste={key === 'content' ? handleContentPaste : undefined}
      onBlur={key === 'content' ? handleContentBlur : undefined}
      registerTextarea={(el) => {
        if (el) textareaRefs.current.set(key, el);
        else textareaRefs.current.delete(key);
      }}
    />
  );

  const handleSave = async (sharedEditMode?: 'clone' | 'update_original') => {
    if (saveDisabled) return;
    setStatus('validating');

    // 空串 / 字面 null = 无选项题：选项保持 null，绝不捏造假选项把题改成选择题。
    const rawOptions = drafts.options.trim();
    let options: Array<{ label: string; text: string }> | null = null;
    if (rawOptions !== '' && rawOptions !== 'null') {
      try {
        const parsed = JSON.parse(rawOptions) as unknown;
        if (
          !Array.isArray(parsed) || parsed.length === 0 || parsed.length > 10 ||
          !parsed.every((o) => o !== null && typeof o === 'object' &&
            typeof (o as { label?: unknown }).label === 'string' &&
            typeof (o as { text?: unknown }).text === 'string')
        ) {
          throw new Error('bad options');
        }
        options = (parsed as Array<{ label: string; text: string }>).map((o) => ({ label: o.label, text: o.text }));
      } catch {
        toast('error', '选项格式有误，请按 JSON 数组填写');
        setStatus('editing');
        return;
      }
    }
    if (!drafts.content.trim() || !drafts.answer.trim()) {
      toast('error', '题干与标准答案不能为空');
      setStatus('editing');
      return;
    }
    if (isCreate && !questionNoValid) {
      toast('error', '题号须为 1–9999 的整数');
      setStatus('editing');
      return;
    }
    if (!isCreate && kpChanged && kpDraft.length === 0) {
      toast('error', '知识点至少保留 1 个');
      setStatus('editing');
      return;
    }

    const trimmedNote = note.trim();

    if (isCreate) {
      const createBody: Parameters<typeof createResearchQuestion>[1] = {
        questionNo: parsedQuestionNo,
        type: typeDraft,
        content: drafts.content,
        options,
        answer: drafts.answer,
        explanation: drafts.explanation,
        approach: drafts.approach,
        materialText: drafts.materialText.trim() ? drafts.materialText : null,
        confirmedSource: true,
      };
      if (kpDraft.length > 0) {
        createBody.knowledgePointIds = kpDraft.slice().sort((a, b) => a - b);
      }
      if (modelDraft.length > 0) {
        createBody.modelTags = modelDraft.map((t) => ({ category: t.category, model: t.model }));
      }
      if (trimmedNote) createBody.note = trimmedNote;

      setStatus('saving');
      try {
        await createResearchQuestion(paperId, createBody);
        sessionUrlsRef.current.clear();
        setStatus('saved');
        onSaved();
      } catch (err) {
        toast('error', err instanceof Error ? err.message : '操作失败');
        setStatus('error');
      }
      return;
    }

    if (isShared && sharedEditMode === undefined) {
      setStatus('editing');
      setSharedSavePromptOpen(true);
      return;
    }

    const initial = initialRef.current;
    const body: Parameters<typeof updateResearchPaperQuestion>[2] = { confirmedSource: true };
    if (isShared && sharedEditMode) body.sharedEditMode = sharedEditMode;
    if (typeDraft !== initialTypeRef.current) body.type = typeDraft;
    if (kpChanged) body.knowledgePointIds = kpDraft.slice().sort((a, b) => a - b);
    if (modelChanged) {
      body.modelTags = modelDraft.map((t) => ({ category: t.category, model: t.model }));
    }
    if (drafts.content !== initial.content) body.content = drafts.content;
    // 选项未改就完全不带该 key：null 选项永不被后端重写成 "null" 或假数组。
    if (drafts.options !== initial.options) body.options = options;
    // 私有资料与题干同口径编辑；空串 = 清空（后端落 NULL）
    if (drafts.materialText !== initial.materialText) {
      body.materialText = drafts.materialText.trim() ? drafts.materialText : null;
    }
    if (drafts.answer !== initial.answer) body.answer = drafts.answer;
    if (drafts.explanation !== initial.explanation) body.explanation = drafts.explanation;
    if (drafts.approach !== initial.approach) body.approach = drafts.approach;
    if (trimmedNote) body.note = trimmedNote;

    setStatus('saving');
    try {
      await updateResearchPaperQuestion(paperId, activeQuestionId ?? question!.id, body);
      // 已入库的图被服务端引用，取消清理不再负责它们
      sessionUrlsRef.current.clear();
      setStatus('saved');
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast('error', err instanceof Error ? err.message : '操作失败');
        setStatus('editing');
        onStale?.();
        return;
      }
      toast('error', err instanceof Error ? err.message : '操作失败');
      setStatus('error');
    }
  };

  const requestCancel = () => {
    if (!dirty && uploadCount === 0 && sessionUrlsRef.current.size === 0) {
      onClose();
      return;
    }
    setStatus('closing');
  };

  const discard = async () => {
    abortAllUploads();
    const urls = Array.from(sessionUrlsRef.current);
    sessionUrlsRef.current.clear();
    if (urls.length > 0) {
      try {
        await deleteResearchImages(urls);
      } catch {
        // 清理失败不阻断关闭；服务端 gc 是兜底
      }
    }
    onClose();
  };

  const questionLabel = isCreate
    ? `新增题目${questionNoValid ? ` #${parsedQuestionNo}` : ''}`
    : `编辑题目 #${question?.questionNo ?? ''}${question?.subNo ? `(${question.subNo})` : ''}`;

  return (
    <aside
      ref={drawerRef}
      role="dialog"
      aria-label={questionLabel}
      data-status={status}
      style={{
        width: !draftOpen && widthPx !== null ? `${widthPx}px` : undefined,
      }}
      className={`fixed inset-y-0 right-0 z-50 bg-white shadow-2xl border-l border-gray-200 ${
        draftOpen ? 'w-[min(96vw,96rem)]' : 'w-[min(92vw,32rem)]'
      }`}
    >
      {/* 左缘拖拽条：10px 命中区 + z-10；草稿展开时让位给栏间分割条 */}
      {!draftOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整抽屉宽度"
          draggable={false}
          className={`absolute left-0 top-0 bottom-0 w-[10px] z-10 cursor-col-resize touch-none flex items-center justify-center group ${dragging ? 'select-none' : ''}`}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}
        >
          <span className="w-[2px] h-14 rounded-full bg-gray-200 group-hover:bg-gray-400 transition-colors" />
        </div>
      )}

      <div className="flex h-full flex-col">
        <header className="flex shrink-0 items-center justify-between px-6 pt-6">
        <h2 className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>
          {questionLabel}
        </h2>
        <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setDraftOpen((v) => !v)}
          title={draftOpen ? '收起草稿' : '展开草稿'}
          aria-label={draftOpen ? '收起草稿' : '展开草稿'}
          aria-pressed={draftOpen}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-gray-100 transition-colors"
        >
          {/* 线性 SVG：笔 + 纸，草稿入口语义 */}
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-5 h-5"
            aria-hidden="true"
          >
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
        </button>
        <button
          type="button"
          onClick={requestCancel}
          title="关闭抽屉"
          aria-label="关闭抽屉"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-gray-100 transition-colors"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-5 h-5"
            aria-hidden="true"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
        </div>
      </header>

      {/* 草稿展开：左栏编辑内容 + 中间分割条 + 右栏白板；两栏等高铺满抽屉 */}
      <div className="flex min-h-0 flex-1">
        {/* 左栏：原编辑内容（独立滚动）+ 底部常驻操作栏 */}
        <div className={`flex min-w-0 min-h-0 flex-1 flex-col ${draftDragging ? 'select-none' : ''}`}>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {!isCreate && (
            <p className="static-notice mt-4 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {NOTICE}
            </p>
          )}
          {!isCreate && isShared && (
            <p
              data-testid="paper-question-clone-notice"
              className="static-notice mt-2 text-sm"
              style={{ color: 'var(--text-secondary)' }}
            >
              本题被其它试卷引用，保存时可选择生成新题或更新原题
            </p>
          )}

          {isCreate && (
            <div data-field="questionNo" className="mt-4">
              <label
                htmlFor="research-field-questionNo"
                className="mb-1 block text-sm font-semibold"
                style={{ color: 'var(--text-secondary)' }}
              >
                题号
              </label>
              <input
                id="research-field-questionNo"
                aria-label="题号"
                type="number"
                min={1}
                max={9999}
                step={1}
                value={questionNoDraft}
                disabled={busy}
                onChange={(e) => setQuestionNoDraft(e.target.value)}
                className="w-40 px-3 py-2 rounded-lg border border-gray-200 bg-white text-sm"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          )}

          {/* 题型可纠正：管线误判（如 short_answer → true_false）只能在这里改回，改后随保存一起提交 */}
          <div data-field="type" className="mt-4">
            <label
              htmlFor="research-field-type"
              className="mb-1 block text-sm font-semibold"
              style={{ color: 'var(--text-secondary)' }}
            >
              题型
            </label>
            <select
              id="research-field-type"
              aria-label="题型"
              value={typeDraft}
              disabled={busy}
              onChange={(e) => setTypeDraft(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white text-sm"
              style={{ color: 'var(--text-primary)' }}
            >
              {TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              {/* 库里出现白名单外的旧值时不至于显示空白；选中它也等于保持原值 */}
              {!TYPE_VALUES.has(typeDraft) && <option value={typeDraft}>{typeDraft}</option>}
            </select>
          </div>

          {/* 知识点 / 中考模型：人工修正后随保存一起提交；人工改过的题后续自动打标不再覆盖。 */}
          <div data-field="knowledgePoints" className="mt-4">
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
                知识点
              </label>
              {tagOptions && (
                <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  {`已选 ${kpDraft.length}/3`}
                </span>
              )}
            </div>
            {tagOptionsError ? (
              <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-tertiary)' }}>
                <span>选项加载失败</span>
                <button
                  type="button"
                  onClick={loadTagOptions}
                  className="text-[var(--brand-500)] underline"
                >
                  重试
                </button>
              </div>
            ) : !tagOptions ? (
              <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>选项加载中…</p>
            ) : tagOptions.knowledgePoints.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>本学科暂无知识点</p>
            ) : (
              <div
                role="group"
                aria-label="知识点"
                className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-gray-200 bg-white p-2"
              >
                {tagOptions.knowledgePoints.map((kp) => {
                  const checked = kpDraft.includes(kp.id);
                  const disabled = busy || (!checked && kpDraft.length >= 3);
                  return (
                    <label
                      key={kp.id}
                      className={`inline-flex items-center gap-1 rounded-full border border-gray-200 px-2 py-0.5 text-xs ${
                        disabled ? 'opacity-40' : 'cursor-pointer'
                      }`}
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <input
                        type="checkbox"
                        aria-label={`知识点 ${kp.name}`}
                        checked={checked}
                        disabled={disabled}
                        onChange={() => toggleKp(kp.id)}
                      />
                      <span>{kp.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {tagOptions && tagOptions.modelTagCategories.length > 0 && (
            <div data-field="modelTags" className="mt-4">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  中考模型
                </label>
                <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  {`已选 ${modelDraft.length}/3 · 大类 ${new Set(modelDraft.map((t) => t.category)).size}/2`}
                </span>
              </div>
              <p className="mb-1 text-xs" style={{ color: 'var(--text-tertiary)' }}>
                保存后此题的模型标签不再被自动打标覆盖
              </p>
              <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-gray-200 bg-white p-2">
                {tagOptions.modelTagCategories.map((cat) => {
                  const selected = modelDraft.filter((t) => t.category === cat.category);
                  const categorySelected = selected.length > 0;
                  const atTagLimit = modelDraft.length >= 3;
                  const categoryLimitReached =
                    !categorySelected && new Set(modelDraft.map((t) => t.category)).size >= 2;
                  return (
                    <fieldset key={cat.category} className="border-0 p-0">
                      <legend className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        {cat.categoryName}
                      </legend>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {!cat.modelDriven && (
                          <label
                            className={`inline-flex items-center gap-1 rounded-full border border-gray-200 px-2 py-0.5 text-xs ${
                              busy || (!selected.some((t) => t.model === '')
                                && (atTagLimit || categoryLimitReached))
                                ? 'opacity-40'
                                : 'cursor-pointer'
                            }`}
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <input
                              type="checkbox"
                              aria-label={`${cat.categoryName} 仅标大类`}
                              checked={selected.some((t) => t.model === '')}
                              disabled={busy || (!selected.some((t) => t.model === '')
                                && (atTagLimit || categoryLimitReached))}
                              onChange={() => toggleModel(cat.category, '')}
                            />
                            <span>仅标大类</span>
                          </label>
                        )}
                        {cat.models.map((m) => {
                          const checked = selected.some((t) => t.model === m.model);
                          const disabled = busy || (!checked && (atTagLimit || categoryLimitReached));
                          return (
                            <label
                              key={m.model}
                              className={`inline-flex items-center gap-1 rounded-full border border-gray-200 px-2 py-0.5 text-xs ${
                                disabled ? 'opacity-40' : 'cursor-pointer'
                              }`}
                              style={{ color: 'var(--text-primary)' }}
                            >
                              <input
                                type="checkbox"
                                aria-label={`${cat.categoryName} ${m.modelName}`}
                                checked={checked}
                                disabled={disabled}
                                onChange={() => toggleModel(cat.category, m.model)}
                              />
                              <span>{m.modelName}</span>
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>
                  );
                })}
              </div>
            </div>
          )}

          {/* 材料位置固定在题干/选项之后、答案之前（用户 2026-12-10 要求） */}
          {fieldNode('content')}
          {choiceOptions && (
            <ChoiceOptionCards
              options={choiceOptions}
              answer={drafts.answer}
              multi={typeDraft === 'multi_choice'}
              disabled={busy}
              onSelect={(next) => setField('answer', next)}
            />
          )}
          {fieldNode('options')}

          {/* 共享材料：外置文章按 materialUrl 拉取。双击预览进编辑（源码态），
              点区块外触发「确认修改」；保存走管线 CLI——doc_key 重算、同卷共享题
              material_url/content_hash 同步、override 防下次 publish 冲掉。 */}
          {materialUrl && (
            <div data-field="shared-material" ref={materialSectionRef} className="mt-4">
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    共享资料
                  </span>
                  <button
                    type="button"
                    aria-label="材料标记帮助"
                    title="材料标记帮助"
                    onClick={() => setMaterialHelpOpen((v) => !v)}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-gray-200"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none"
                      stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                      <circle cx="8" cy="8" r="6.4" />
                      <path d="M6.1 6.2a1.9 1.9 0 1 1 2.7 1.75c-.55.28-.9.62-.9 1.2v.2"
                        strokeLinecap="round" />
                      <circle cx="8" cy="11.4" r="0.75" fill="currentColor" stroke="none" />
                    </svg>
                  </button>
                </div>
                {!materialEditing && materialDoc.status === 'ready' && (
                  <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                    双击正文编辑
                  </span>
                )}
              </div>
              {materialHelpOpen && <MaterialMarkupHelp testId="material-help" />}
              {materialEditing && sharedWith && sharedWith.length > 0 && (
                <p className="mb-1 text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  {`与第 ${sharedWith.join('、')} 题共享，保存将同时影响 ${sharedWith.length + 1} 题`}
                </p>
              )}
              {materialEditing ? (
                <textarea
                  aria-label="共享资料源码"
                  autoFocus
                  value={materialDraft ?? ''}
                  onChange={(e) => {
                    materialDraftRef.current = e.target.value;
                    setMaterialDraft(e.target.value);
                  }}
                  className="w-full min-h-[16rem] p-2 rounded-lg border border-gray-200 bg-transparent text-sm font-mono resize-y outline-none"
                  style={{ color: 'var(--text-primary)' }}
                />
              ) : materialDoc.status === 'loading' ? (
                <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>材料加载中…</p>
              ) : materialDoc.status === 'error' && !materialDoc.text ? (
                <button
                  type="button"
                  onClick={materialDoc.retry}
                  className="text-xs text-[var(--brand-500)] underline"
                >
                  材料加载失败，点击重试
                </button>
              ) : materialDoc.text ? (
                <div
                  data-testid="material-preview"
                  onDoubleClick={enterMaterialEdit}
                  className="md-prose max-h-[40vh] overflow-y-auto rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm leading-[1.7]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <ReactMarkdown
                    remarkPlugins={markdownRemarkPlugins}
                    rehypePlugins={markdownRehypePlugins}
                    components={draggableMarkdownComponents}
                  >
                    {preprocessMaterialMarkdown(materialDoc.text)}
                  </ReactMarkdown>
                </div>
              ) : null}
            </div>
          )}

          {/* 私有资料（material_text）：只属本题，与共享资料可同时存在；
              与题干同口径的文本框——没有材料时就是空框，可直接补录。 */}
          {fieldNode('materialText')}

          {fieldNode('answer')}
          {fieldNode('explanation')}
          {fieldNode('approach')}

      {!isCreate && (
        <div className="mt-4">
          <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--text-primary)' }}>
            <input
              type="checkbox"
              checked={confirmedSource}
              onChange={(e) => setConfirmedSource(e.target.checked)}
            />
            已对照原卷
          </label>
        </div>
      )}

      <div className="mt-4">
        <label htmlFor="research-note" className="mb-1 block text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
          备注
        </label>
        <textarea
          id="research-note"
          placeholder="备注（写审计）"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="w-full min-h-[3rem] p-2 rounded-lg border border-gray-200 bg-transparent text-sm resize-y outline-none"
          style={{ color: 'var(--text-primary)' }}
        />
      </div>

          </div>{/* 滚动区结束 */}

          {/* 常驻操作栏：与编辑栏同宽、固定在栏底，内容在其上方滚动；不与内容重叠 */}
          <footer className="shrink-0 flex items-center justify-end gap-3 border-t border-gray-200 bg-white px-6 py-3 shadow-[0_-2px_8px_rgba(0,0,0,0.04)]">
            <button
              type="button"
              onClick={requestCancel}
              className="px-5 py-2 rounded-lg border border-gray-200 text-sm hover:bg-gray-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saveDisabled}
              onClick={() => void handleSave()}
              className="px-5 py-2 rounded-lg text-sm font-semibold bg-[var(--brand-500)] text-white disabled:opacity-50"
            >
              {isCreate ? '创建' : '保存'}
            </button>
          </footer>
        </div>{/* 左栏结束 */}

        {/* 中间分割条：拖拽调右栏（草稿）宽度，10px 命中区 */}
        {draftOpen && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="调整草稿宽度"
              draggable={false}
              className="w-[10px] shrink-0 cursor-col-resize touch-none flex items-center justify-center group"
              onPointerDown={handleDraftResizePointerDown}
              onPointerMove={handleDraftResizePointerMove}
              onPointerUp={endDraftResize}
              onPointerCancel={endDraftResize}
              onLostPointerCapture={endDraftResize}
            >
              <span className="w-[3px] h-14 rounded-full bg-gray-300 group-hover:bg-[var(--brand-500)] transition-colors" />
            </div>

            {/* 右栏：现成手写白板，persist=false → 关闭即清空 */}
            <div
              ref={draftColRef}
              data-testid="research-draft-whiteboard"
              className="shrink-0 min-w-0 flex flex-col border-l border-gray-200"
              style={{ width: `${draftWidthPct}%` }}
            >
              <DraftWhiteboard questionId={`research-${question?.id ?? 'new'}`} persist={false} />
            </div>
          </>
        )}
      </div>{/* 两栏行结束 */}

      <ConfirmDialog
        open={status === 'closing'}
        message="丢弃未保存的修改？"
        onCancel={() => setStatus('editing')}
        onConfirm={() => void discard()}
      />
      {sharedSavePromptOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="保存方式"
          data-testid="shared-save-dialog"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSharedSavePromptOpen(false);
          }}
        >
          <div className="w-[92vw] max-w-sm rounded-2xl bg-white p-6 shadow-xl">
            <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              是更新原题还是生成新题？
            </p>
            <div className="mt-6 flex justify-center gap-4">
              <button
                type="button"
                onClick={() => setSharedSavePromptOpen(false)}
                title="取消"
                aria-label="取消"
                className="flex h-10 w-10 items-center justify-center rounded-full border border-gray-200 text-[var(--text-tertiary)] hover:bg-gray-50"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
              <button
                type="button"
                data-testid="shared-save-clone"
                onClick={() => {
                  setSharedSavePromptOpen(false);
                  void handleSave('clone');
                }}
                title="生成新题"
                aria-label="生成新题"
                className="flex h-10 w-10 items-center justify-center rounded-full border border-gray-200 text-[var(--text-secondary)] hover:bg-gray-50"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="11" height="11" rx="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              </button>
              <button
                type="button"
                data-testid="shared-save-update"
                onClick={() => {
                  setSharedSavePromptOpen(false);
                  void handleSave('update_original');
                }}
                title="更新原题"
                aria-label="更新原题"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--brand-500)] text-white hover:opacity-90"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={materialConfirm}
        title="确认修改："
        message={
          sharedWith && sharedWith.length > 0
            ? `保存共享资料的修改？第 ${sharedWith.join('、')} 题与本题共用该资料，将一并更新。`
            : '保存共享资料的修改？'
        }
        onCancel={() => {
          // 放弃修改：丢弃草稿回预览
          setMaterialConfirm(false);
          setMaterialEditing(false);
          setMaterialDraft(null);
          materialDraftRef.current = null;
        }}
        onConfirm={() => void saveMaterial()}
      />
      </div>{/* flex-col 外壳结束 */}
    </aside>
  );
}
