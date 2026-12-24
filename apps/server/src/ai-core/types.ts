// ========== Multimodal Content Parts (Task 14a) ==========

export interface TextPart { type: 'text'; text: string; }
export interface ImagePart { type: 'image_url'; image_url: { url: string }; }
export type ContentPart = TextPart | ImagePart;

/** Coerce Message/ChatMessage content (string | ContentPart[]) to plain text. */
export function contentToText(content: string | ContentPart[]): string {
  if (typeof content === 'string') return content;
  return content.filter(p => p.type === 'text').map(p => (p as TextPart).text).join('\n');
}

// ========== Model Router Types (§3.1.2) ==========

export type Scene = 'tutoring' | 'grading' | 'judgment' | 'explanation' | 'variation' | 'analysis' | 'safety' | 'structuring' | 'hint' | 'title' | 'dictation_feedback' | 'interpretation_judge' | 'english_word_judge' | 'chinese_meaning_judge' | 'handwriting' | 'freeform_split' | 'freeform_judge' | 'freeform_tutor';
/**
 * AI 路由学科档位。2026-11-01 起物理/化学/道法**各自成档**（此前共用 math）。
 * 生物/历史/地理仍无入口，由 `subjectCodeOf` 回落 math。
 */
export type Subject = 'math' | 'chinese' | 'english' | 'physics' | 'chemistry' | 'politics';
export type Provider = 'kimi' | 'qwen' | 'gemini' | 'deepseek' | 'local';
export type Difficulty = 1 | 2 | 3;
export type Track = 'mainline' | 'auxiliary';

export interface RouteRequest {
  scene: Scene;
  subject: Subject;
  difficulty?: Difficulty;
  estimatedInputTokens?: number;
  requiresHeavyReasoning?: boolean;
  hasImage?: boolean;  // 仅供 SafetyGuard 放宽 off_topic 判定；路由不再据此切模型
  // （图片直接作为 image_url 部件送给辅导模型）
}

export interface ModelConfig {
  modelId: string;
  provider: Provider;
  baseUrl: string;
  contextWindow: number;
  maxOutputTokens: number;
  costPer1K: { input: number; output: number };
  supportsStreaming: boolean;
}

/**
 * 路由结果模型带 apiKey（registry 快照/新 YAML 路径不再剥离；供 ModelClient 直接取用），
 * 并带上**归因信息**——ModelClient 靠它把每次调用记进 llm_call_logs：
 * scene/subject/modelKey 由 ModelRouter 打标；isFallbackEntry 只有 fallback 条目为 true。
 */
export type RoutedModel = ModelConfig & {
  apiKey?: string;
  scene?: Scene;
  subject?: Subject;
  /** 路由条目 key（≠ modelId）。账本聚合按它，不按 modelId。 */
  modelKey?: string;
  isFallbackEntry?: boolean;
};

export interface RouteResult {
  primary: RoutedModel;
  fallback?: RoutedModel;
  reason: string;
}

// ========== Prompt Builder Types (§3.2.3) ==========

export type CapabilityType = 'tutoring' | 'grading' | 'judgment' | 'explanation' | 'variation' | 'analysis' | 'fallback' | 'structuring' | 'hint' | 'dictation_feedback' | 'interpretation_judge' | 'english_word_judge' | 'chinese_meaning_judge' | 'freeform_split' | 'freeform_judge' | 'freeform_tutor' | 'freeform_tag';
export type QuestionType = 'proof' | 'calculation' | 'short_answer' | 'reading' | 'essay' | 'translation';
export type ExplanationMode = 'error_analysis' | 'knowledge_retry' | 'solution';

// ========== Question Structuring Types ==========

export interface QuestionStructuringRequest {
  rawInput: string;           // text or markdown from MinerU
  inputType: 'text' | 'image_markdown';
  studentId: string;
  subjectHint?: string;       // e.g. 'math'
  gradeBand?: string;         // e.g. 'junior'
}

export interface StructuredOption {
  label: string;
  text: string;
  isCorrect: boolean;
}

/**
 * LLM output: raw structured question. subjectId/contentHash/knowledgePointIds
 * are resolved by the consuming ErrorBookService (Task 8), NOT by the LLM.
 */
export interface StructuredQuestion {
  type: 'choice' | 'fill_blank' | 'true_false' | 'short_answer' | 'proof'
    | 'geometry_synthesis' | 'algebra_synthesis' | 'new_definition' | 'circle_synthesis';
  difficulty: 1 | 2 | 3;
  content: string;
  options?: StructuredOption[];
  answer: string;
  explanation: string;
  knowledgePoints: string[];  // names from LLM; service layer resolves to IDs
  quality: 'good' | 'poor';
  qualityIssues?: string[];
}

export interface PromptBuildRequest {
  capability: CapabilityType;
  subject: Subject;
  track?: Track;
  questionType?: QuestionType;
  mode?: ExplanationMode;
  /** 解析模板覆盖（语文记叙文 chinese_narrative / 非连续性文本 chinese_non_continuous / 议论文 chinese_argumentative）。 */
  explanationTemplate?: 'chinese_narrative' | 'chinese_non_continuous' | 'chinese_argumentative';
  context: PromptContext;
}

export interface PromptContext {
  student: { grade: string; gradeLevel: string };
  cardContent?: string;
  knowledgePoint?: { id: string; name: string; description?: string };
  question?: {
    content: string;
    answer?: string;
    difficulty?: Difficulty;
    rubric?: string;
    /** 解题思路（数学参考思路）；判题模板用 `{{#question.approach}}` 条件渲染。 */
    approach?: string | null;
    /** 阅读理解材料 / 物化题内材料；模板用 `{{#question.material}}` 条件渲染。2026-11-02。 */
    material?: string | null;
    /** 选项（explanation 需要，模板逐项渲染）。 */
    options?: QuestionOption[];
  };
  studentAnswer?: string;
  dialogueHistory?: Message[];
  /**
   * 模板尾部 `{{userMessage}}` 的内容。可选：模板自带宽裕正文的能力
   * （如 `freeform_split` 直接注入 markdown）不需要该字段。
   */
  userMessage?: string;
  customVariables?: Record<string, unknown>;
}

export interface PromptBuildResult {
  messages: ChatMessage[];
  estimatedTokens: number;
  templateVersion: string;
}

/** LLM API payload message (prompt sent to model). content is string for text-only
 *  or ContentPart[] for multimodal (image_url parts). */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

// ========== Model Client Types (§3.3.3-§3.3.5) ==========

export interface ChatRequest {
  /** 模型配置；apiKey 可选（DB/路由条目自带，ModelClient 优先于 env） */
  model: RoutedModel;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  stopSequences?: string[];
  responseFormat?: 'text' | 'json_object';
  timeout?: number;
  stream?: boolean;
  /**
   * 本次调用的重试次数上限（覆盖 ModelClient 的全局 retryOptions）。
   * 传 0 = 一次失败即抛，不重试（如「AI 补题失败就降级用题库」的路径）。
   * 不传 = 沿用全局策略（callWithRetry 默认行为）。
   */
  maxRetries?: number;
  /** 是否启用模型 thinking；false 时请求体下发 enable_thinking:false（默认 true）。
   *  注意：这是 DashScope 系（qwen/kimi/deepseek 等云端 OpenAI 兼容端点）的开关；
   *  本地 llama.cpp 不认这个字段，它要靠 `extraBody` 传 chat_template_kwargs。 */
  thinking?: boolean;
  /** 原样合并进 OpenAI 兼容请求体的额外字段（provider 专有开关逃生舱）。
   *  用于下发各端点自有的参数，例如本地 llama.cpp 关 thinking 的
   *  `LLAMA_CPP_NO_THINKING_BODY`（见 infra/model-client/local-client.ts）。 */
  extraBody?: Record<string, unknown>;
  signal?: AbortSignal;  // caller-controlled abort (e.g. client disconnect) combined with timeout
  /**
   * 归因信息（可选）。HTTP 路径不用传——走 AsyncLocalStorage 自动带出；
   * **后台路径必须显式传**（判错解析 ExplanationCacheService、会话标题生成等），
   * 否则账本里这条调用的 student_id 为 NULL，会污染「哪个学生最费 LLM」的统计。
   */
  meta?: {
    studentId?: number | null;
    scene?: Scene;
    subject?: Subject;
    dialogueId?: number | null;
    capability?: string;
  };
}

/** usage 的来源：provider=端点回了真值；estimated=估算兜底；unavailable=完全拿不到 */
export type UsageSource = 'provider' | 'estimated' | 'unavailable';

export interface ChatResponse {
  id: string;
  model: string;
  content: string;
  reasoningContent?: string;          // thinking 内容(reasoner 模型的 reasoning_content 聚合)
  finishReason: 'stop' | 'length' | 'content_filter' | 'error';
  /**
   * token 与成本。**NULL = 算不出，绝不是 0**（0 只代表真免费，如本地模型）——
   * 与家长端 answered=0 → rate=null 同一纪律。source 缺省视为 'unavailable'。
   */
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    cost: number | null;
    source?: UsageSource;
  };
  latencyMs: number;
}

export interface StreamChunk {
  content: string;
  reasoningContent?: string;          // 增量 thinking delta(reasoning_content)
  finishReason?: 'stop' | 'length' | 'content_filter' | 'error';
  /** 仅在端点回传 usage 时出现（openai 兼容端点开了 include_usage 会放最后一个 chunk） */
  usage?: { inputTokens: number; outputTokens: number };
}

// Streaming event yielded by capability streaming methods (e.g. tutorStream)
// and forwarded to the frontend over SSE. `delta` appends; when `replace` is
// true the frontend SETS content to `delta` (used to strip the structured-
// question JSON block after the stream completes).
export interface StreamEvent {
  type: 'reasoning' | 'content' | 'done' | 'error';
  delta?: string;
  replace?: boolean;
  fallback?: boolean;
  structuredQuestion?: StructuredQuestionOutput;  // surfaced on `done` for ingestion
  message?: string;                   // error detail (human-readable)
  code?: number;                      // error code (see mapLLMErrorToClient) - error events only
  retryable?: boolean;                // whether the frontend should offer a retry button - error events only
}

// ========== LLM Client Error Hierarchy (§3.3.4, based on ../llm-client.js) ==========

export interface ErrorContext {
  provider: string;
  statusCode: number;          // 0 if no response received
  providerCode: string | null; // provider-specific error code string
  retryable: boolean;
  retryAfterMs: number | null; // parsed Retry-After header, if any
  hint: string;                // human-readable remediation hint
  modelId: string;
}

/** Abstract base for every LLM client error. Subclasses set default retryable. */
export class LLMClientError extends Error {
  provider: string;
  statusCode: number;
  providerCode: string | null;
  retryable: boolean;
  retryAfterMs: number | null;
  hint: string;
  modelId: string;

  constructor(message: string, ctx: ErrorContext) {
    super(message);
    this.name = new.target.name;
    this.provider = ctx.provider;
    this.statusCode = ctx.statusCode;
    this.providerCode = ctx.providerCode;
    this.retryable = ctx.retryable;
    this.retryAfterMs = ctx.retryAfterMs;
    this.hint = ctx.hint;
    this.modelId = ctx.modelId;
  }

  toString(): string {
    return `[${this.name}] provider=${this.provider} status=${this.statusCode} ` +
      `code=${this.providerCode ?? '-'} retryable=${this.retryable} :: ${this.message}`;
  }
}

/** 401 - API key missing/invalid/revoked. Non-retryable. */
export class AuthenticationError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Authentication failed (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: false });
  }
}

/** 402 / 429-insufficient_quota / qwen arrearage. Non-retryable. */
export class InsufficientQuotaError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Quota or balance exhausted (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: false });
  }
}

/** 403 - account tier/region/model permission denied. Non-retryable. */
export class PermissionError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Permission denied (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: false });
  }
}

/** 404 - model name/endpoint not found. Non-retryable. */
export class ResourceNotFoundError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Resource not found (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: false });
  }
}

/** 413 - request payload exceeded input-size cap. Non-retryable. (was CONTEXT_TOO_LONG) */
export class RequestTooLargeError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Request payload too large (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: false });
  }
}

/** 400/422 - request body failed validation. Non-retryable. */
export class ValidationFailedError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Request validation failed (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: false });
  }
}

/** 406 / gemini SAFETY - content safety filtered. Non-retryable. (ai-core extension, llm-client.js has no equivalent) */
export class ContentFilteredError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Content filtered (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: false });
  }
}

/** 429 rate limit (retryable body code). Surfaced after retries exhausted. */
export class RateLimitError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Rate limit hit (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: true });
  }
}

/** 5xx upstream server failure. Surfaced after retries exhausted. */
export class ServerError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Server error (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: true });
  }
}

/** AbortController timeout / network failure. Surfaced after retries exhausted. */
export class TimeoutError extends LLMClientError {
  constructor(ctx: ErrorContext) {
    super(`[${ctx.provider}] Request timed out (status=${ctx.statusCode}): ${ctx.hint}`, { ...ctx, retryable: true });
  }
}

// ========== Retry Options (§3.3.5, based on ../llm-client.js) ==========

export interface RetryOptions {
  maxRetries: number;       // max retry attempts after the first try
  baseDelayMs: number;      // base for exponential backoff
  maxBackoffMs: number;     // upper cap for jittered delay
  onRetry?: (err: LLMClientError | Error, attempt: number, delayMs: number) => void;
}

// ========== Safety Guard Types (§3.4.3) ==========

export interface SafetyCheckRequest {
  studentId: string;
  message: string;
  dialogueHistory: Message[];
  track: Track;
  // True when an image attachment is present. A photo of a problem is
  // inherently learning-related, so off_topic keyword classification is
  // relaxed when this is true (anomaly/abuse text still blocks).
  hasImage?: boolean;
}

export type Classification = 'learning' | 'off_topic' | 'anomaly';
export type AnomalyType = 'emotional' | 'sensitive' | 'abusive';
export type AlertLevel = 'none' | 'info' | 'warning' | 'critical';

export interface SafetyCheckResult {
  isLearningRelated: boolean;
  classification: Classification;
  anomalyType?: AnomalyType;
  alertLevel: AlertLevel;
  shouldBlock: boolean;
  blockResponse?: string;
  alertPayload?: SafetyAlert;
}

export interface SafetyAlert {
  studentId: string;
  level: AlertLevel;
  type: 'off_topic' | 'emotional' | 'sensitive' | 'abusive';
  message: string;
  timestamp: Date;
}

// ========== Response Parser Types (§3.5.3-§3.5.4) ==========

export type ParseMode = 'text' | 'latex' | 'json' | 'hybrid';

export interface ParseRequest {
  rawContent: string;
  mode: ParseMode;
  schema?: object;
  defaultResult?: unknown;
}

export interface ParseResult<T = unknown> {
  success: boolean;
  data: T | null;
  rawText?: string;
  errors?: string[];
}

export interface GradingResult {
  totalScore: number;
  maxScore: number;
  steps: StepGrade[];
  feedback: string;
  suggestions: string[];
  reasoning?: string;                // thinking(reasoning_content), filled by capability (not LLM JSON)
}

export interface StepGrade {
  stepNumber: number;
  description: string;
  score: number;
  maxScore: number;
  isCorrect: boolean;
  comment: string;
  errorType?: 'logic' | 'calculation' | 'format' | 'missing';
}

// ========== Fallback Handler Types (§3.6.3) ==========

export interface FallbackRequest {
  studentId: string;
  dialogueId: string;
  knowledgePoint: { id: string; name: string; subject: Subject };
  question?: { content: string; answer?: string };
  dialogueHistory: Message[];
  track: Track;
}

export interface FallbackResponse {
  type: 'fallback';
  content: string;
  includesCompleteAnswer: true;
  summary: string;
  recommendations: string[];
  reasoning?: string;                // thinking(reasoning_content) for frontend display
}

// ========== Tutoring Types (§4.1.4) ==========

/**
 * 训练轨「讲一讲」的当前题目上下文（由服务端按会话题面锚解析）：
 * - text：完整题目（题干 + 选项 + 材料），图片引用已按出现顺序替换为【图1】…【图N】；
 * - images：与占位符一一对应的图片 data URL，作为多模态 image_url 部件追加到本轮用户消息。
 */
export interface TutoringQuestionContext {
  text: string;
  images: Array<{ label: string; dataUrl: string }>;
}

export interface TutoringRequest {
  studentId: string;
  mode: Track;
  cardId?: string;
  knowledgeId?: string;
  message: string;
  attachments?: Attachment[];
  dialogueId?: string;
  retry?: boolean;        // P2: true when regenerating after an error - skip
                          // re-persisting the (already-stored) user message.
  forceFallback?: boolean; // 学生明确索要完整解析但题库查不到 -> 直接走 AI 兜底
                           // （完整解析），不再苏格拉底式追问。
  /** 路由场景覆盖：做题入口的答疑固定走 `freeform_tutor`（千问），其余走 `tutoring`。 */
  routeScene?: 'tutoring' | 'freeform_tutor';
  /** 模型模式：local 只调本地模型；cloud 走路由主模型→备选模型。不传=旧行为（主模型单次）。 */
  modelMode?: 'local' | 'cloud';
  /** 做题页学科（1=数学 4=物理 5=化学）：只用于选学科模块模板，不参与路由。 */
  subjectId?: number;
  /** 做题页学习档案：填进答疑提示词的年级/教材/已学内容/卡点。 */
  learningProfile?: {
    grade?: string;
    textbook?: string;
    learnedContent?: string;
    stuckPoint?: string;
  };
  /** 训练轨讲一讲：本题完整题面 + 题干/选项图片（仅注入本轮模型输入，不落库）。 */
  questionContext?: TutoringQuestionContext;
}

export interface Attachment {
  type: 'image' | 'file';
  url: string;
  imageUrl?: string;          // base64 data URL for multimodal LLM input (image only)
  extractedText?: string;     // text content for txt/md/pdf attachments
  extractedImages?: string[]; // PDF extracted image paths (for routing to multimodal model)
  fileId?: string;            // reference to uploaded_files row
  fileName?: string;          // original file name (derived from uploaded_files.url basename)
}

/** Structured question output from the tutoring model (Task 14a). The model
 *  appends this as a JSON block at the end of its Socratic reply; the backend
 *  extracts it and ingests into the questions bank (dedup via content_hash).
 *  Uses the same StructuredOption type as StructuredQuestion for choice questions.
 */
export interface StructuredQuestionOutput {
  type: 'choice' | 'fill_blank' | 'true_false' | 'short_answer' | 'proof'
    | 'geometry_synthesis' | 'algebra_synthesis' | 'new_definition' | 'circle_synthesis';
  difficulty: 1 | 2 | 3;
  content: string;
  options?: StructuredOption[];
  answer: string;
  approach?: string;                // 解题思路（存 questions.approach，供「详细解析」复用）
  explanation: string;
  knowledgePoints: string[];
  quality: 'good' | 'poor';
}

export interface TutoringResponse {
  dialogueId: string;
  message: {
    role: 'assistant';
    content: string;
    type: 'socratic' | 'fallback' | 'block' | 'complete';
  };
  reasoning?: string;                // thinking(reasoning_content) for frontend display
  safety: { isLearningRelated: boolean; alertLevel: AlertLevel };
  isFallback: boolean;
  consecutiveFailCount: number;
  structuredQuestion?: StructuredQuestionOutput;  // Task 14a: extracted from model reply
}

// ========== Grading Types (§4.2.3) ==========

export interface GradingRequest {
  questionId: string;
  questionType: 'proof' | 'calculation' | 'reading' | 'essay' | 'translation';
  subject: Subject;
  questionContent: string;
  standardAnswer?: string;
  rubric?: string;
  maxScore: number;
  studentAnswer: string;
}

// ========== Judgment Types (对错判定, 非判分) ==========

export interface JudgmentRequest {
  questionContent: string;
  standardAnswer: string;
  reference: string;
  /** 解题思路（数学参考思路，仅作参考，不是唯一解法）。 */
  approach?: string | null;
  studentAnswer: string;
  subject: Subject;
  /** 数学题型映射：几综/证明→proof，代综/计算→calculation，新定义/简答→short_answer。 */
  questionType: 'proof' | 'calculation' | 'short_answer';
  /** 材料（语文/英语阅读材料、物化题内材料）。有值时拼进 prompt，无材料不传。 */
  material?: string | null;
  /** 判题图片：题干/答案/解析/思路里的本地图（题图/答案图/解析图/思路图）及学生作答图（作答图）。 */
  images?: Array<{ label: string; dataUrl: string }>;
}

export interface JudgmentResult {
  isCorrect: boolean;
  analysis?: string | null;
  errorType?: 'logic' | 'calculation' | 'format' | 'missing' | null;
  /** 道法简答题按标准答案采分点逐点核对（仅 politics+short_answer 提示词输出，判错时有值）。 */
  hitPoints?: string[] | null;
  missingPoints?: string[] | null;
  wrongPoints?: string[] | null;
  reasoning?: string;
}

// ========== Explanation Types (§4.3.3) ==========

/** 选择题选项（与 questions.options 的 JSON 同形）。 */
export interface QuestionOption {
  label: string;
  text: string;
}

export interface ExplanationRequest {
  mode: 'error_analysis' | 'knowledge_retry' | 'solution';
  studentId: string;
  subject: Subject;
  /**
   * 选项必须传：只给「参考答案：D」不给 A/B/C/D 各是什么，模型无法核对，
   * 只会顺着答案编理由（2026-11-01 北师大实验物理卷第 1 题事故）。
   * material：阅读理解材料（语文/英语）或物化题内材料；有值时在题目前渲染。
   */
  question: {
    content: string;
    answer?: string;
    options?: QuestionOption[];
    material?: string | null;
    /** 题目满分（questions.full_score）；无分值传 null/缺省，用于确定解析要点数量。 */
    fullScore?: number | null;
  };
  /** 提示词里的学科角色名（「数学/物理/道德与法治」）。subject 是路由键，2026-11-01 起物化道各自成档。 */
  subjectLabel?: string;
  /** 题干/答案里的本地图片（题图N/答案图N），以 image_url 部件附在最后一条用户消息后。 */
  images?: Array<{ label: string; dataUrl: string }>;
  wrongAnswer: string;
  errorHistory?: { question: string; wrongAnswer: string; attempts: number }[];
  knowledgePoint: { id: string; name: string };
  /** 解析模板覆盖（语文记叙文 chinese_narrative / 非连续性文本 chinese_non_continuous / 议论文 chinese_argumentative）。 */
  explanationTemplate?: 'chinese_narrative' | 'chinese_non_continuous' | 'chinese_argumentative';
}

// ========== Hint Types (课堂练习提示 - 苏格拉底式启发，不给答案) ==========

export interface HintRequest {
  questionContent: string;
  subject: Subject;
}

export interface HintResponse {
  content: string;
  reasoning?: string;                // thinking(reasoning_content) for frontend display
}

// ========== Variation Types (§4.4.4) ==========

export interface VariationRequest {
  originalQuestion: { content: string; answer?: string; difficulty?: Difficulty };
  knowledgePoint: { id: string; name: string };
  count: number;
  targetDifficulty?: Difficulty;
  /** 2026-11-06：变式生成按学科选 prompt/路由（默认数学，现有调用方不变）。 */
  subject?: 'math' | 'physics';
  /** 2026-11-06：本次调用的硬上限（毫秒），不传走 retry.yaml 的 variation 超时。 */
  timeoutMs?: number;
  /** 2026-11-06：本次调用的重试次数上限；不传沿用模型客户端全局策略。 */
  maxRetries?: number;
}

export interface VariationQuestion {
  content: string;
  options?: { label: string; text: string; isCorrect: boolean }[];
  answer: string;
  explanation: string;
  difficulty: Difficulty;
  variationType: '换数' | '换场景' | '调整条件' | '组合';
}

export interface VariationResponse {
  variations: VariationQuestion[];
  generatedBy: string;
  reasoning?: string;                // thinking(reasoning_content) for frontend display
}

// ========== Analytics Types (§4.5.2-§4.5.3) ==========

export interface AnalyticsRequest {
  studentId: string;
  subject: Subject;
  period: 'weekly' | 'monthly' | 'semester';
  stats: {
    totalStudyMinutes: number;
    completedLessons: number;
    totalLessons: number;
    accuracyRate: number;
    accuracyTrend: { week: string; rate: number }[];
    topWeakPoints: { knowledgePoint: string; errorCount: number; mastery: number }[];
    streak: number;
    timeDistribution: { label: string; minutes: number }[];
  };
}

export interface AnalyticsResponse {
  reportTitle: string;
  summary: string;
  highlights: { icon: string; title: string; description: string }[];
  weakPointAnalysis: string;
  suggestions: string[];
  encouragement: string;
  reasoning?: string;                // thinking(reasoning_content) for frontend display
}

// ========== Conversation Service Types (§6.1.2) ==========

export interface LoadContextRequest {
  dialogueId: string;
  tokenBudget?: number;
}

export interface LoadContextResponse {
  messages: Message[];
  student: { grade: string; gradeLevel: string; name: string };
  subject: Subject;
  cardContent?: string;
  currentKnowledgePoint?: { id: string; name: string; subject: string };
  currentDifficulty?: Difficulty;
  currentQuestion?: { content: string; answer?: string };
  consecutiveFailCount: number;
  dialogueMetadata: {
    track: Track;
    createdAt: Date;
    messageCount: number;
  };
}

export interface SaveMessageEntry {
  role: 'user' | 'assistant';
  content: string | ContentPart[];  // DB stores text only; ConversationService coerces arrays to text
  reasoning?: string;               // thinking(reasoning_content) - persisted for history replay
  type?: 'socratic' | 'hint' | 'explain' | 'fallback' | 'block' | 'transcription';
  model?: string;
  tokenInput?: number;
  tokenOutput?: number;
  latencyMs?: number;
  /**
   * 是否把该条消息记为「偏离学习」（写 `ai_messages.safety_flag = 1`）。
   *
   * 语义变更（2026-09-20）：过去 `safety_flag` 的唯一来源是「助手回复的
   * `type === 'block'`」（即被硬阻断的轮次）。删掉 off_topic 硬阻断后，闲聊
   * 不再产生 `block` 消息，改由**模型自报标记**（`tutoring.capability` 的
   * `offTopic`）显式传入 —— 否则家长端「对话回放」的偏离学习标签与计数会**全部归零**。
   * 现在 `safety_flag = 1` 有两个来源：① 被判闲聊（本字段）；② `type === 'block'`
   * （现在只剩 anomaly：情绪 / 敏感）。
   * 未传时回落到 `type === 'block'` 推导（向后兼容）。
   */
  safetyFlag?: boolean;
  // Durable attachment URLs (e.g. /uploads/xxx.jpg) to persist alongside the
  // message so history can re-render images. Base64 data URLs are NOT stored
  // here (too large) - only the server URL.
  attachments?: { type: 'image'; url: string }[];
}

// ========== Logging Types (§9.1) ==========

export interface AgentLog {
  timestamp: string;
  traceId: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  component: string;
  action: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  duration: number;
  error?: string;
}

// ========== Message Type (shared) ==========

/** Stored dialogue history entry (conversation state). content is string for
 *  text-only messages or ContentPart[] for multimodal (image_url parts).
 *  DB stores text only; ConversationService coerces arrays to text on save. */
export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string | ContentPart[];
}

// ========== Dictation Feedback Types（语文古诗文默写错因，2026-09-13） ==========

export interface DictationFeedbackRequest {
  workTitle: string;
  expected: { author: string; dynasty: string; body: string };
  student: { author: string; dynasty: string; body: string };
  /** 三字段各自是否匹配（程序已判好传入；模型只解释，不判对错） */
  fieldMatch: { author: boolean; dynasty: boolean; body: boolean };
  /** 已渲染成可读文本的正文差异，如 床前明月[光→先] */
  bodyDiffText: string;
}

export interface DictationFeedbackResponse {
  content: string;
  reasoning?: string;
}

// ========== Interpretation Judge Types（语文古诗文解释判题，2026-09-16） ==========

/** 待判的一个字词（**只含需要模型判的**——程序短路掉的项不进这里） */
export interface InterpretationJudgeTermInput {
  term: string;
  /** 标准释义 */
  gloss: string;
  /** 学生作答 */
  answer: string;
}

/**
 * 逐句判题请求。
 *
 * `studentTranslation` 为 `null` 表示**整句翻译无需模型判**（已由程序短路判对/判空），
 * prompt 模板据此跳过整句段；`terms` 为空数组同理。
 * 两者都空时调用方**不该发起本请求**（判题服务里已短路，见 TrainingService.judgeInterpretation）。
 */
export interface InterpretationJudgeRequest {
  workTitle: string;
  /** 该句原文 */
  sentence: string;
  /** 该句标准译文 */
  standardTranslation: string;
  studentTranslation: string | null;
  terms: InterpretationJudgeTermInput[];
}

export interface InterpretationJudgeTermResult {
  term: string;
  correct: boolean;
  /** 判错时的改进提示；判对可不给 */
  comment?: string | null;
}

/** 模型输出。`terms` 允许少于请求项数（漏项由调用方标 undetermined），故用 default([])。 */
export interface InterpretationJudgeResponse {
  terms: InterpretationJudgeTermResult[];
  /** 请求未含整句翻译时为 null/缺省 */
  sentence?: { correct: boolean; comment?: string | null } | null;
  reasoning?: string;
}

// ========== Chinese Meaning Judge Types（古诗含义判题，2026-09-17） ==========

/** 含义专项待判的一个字词。 */
export interface ChineseMeaningJudgeTermInput {
  term: string;
  /** 标准释义（服务端从 key_terms 取，不下发给前端） */
  gloss: string;
  /** 学生作答 */
  answer: string;
}

export interface ChineseMeaningJudgeRequest {
  workTitle: string;
  /** 该句原文 */
  sentence: string;
  /** 该句字面译文——只作判「深层含义」的参考上下文，服务端内部用，不下发前端 */
  standardTranslation: string;
  standardMeaning: string;
  standardEmotion: string;
  /** 学生没作答时为 null（该项不判） */
  studentMeaning: string | null;
  studentEmotion: string | null;
  terms: ChineseMeaningJudgeTermInput[];
}

export interface ChineseMeaningJudgePartResult {
  correct: boolean;
  /** 判错时的改进提示；判对可不给 */
  comment?: string | null;
}

export interface ChineseMeaningJudgeTermResult {
  term: string;
  correct: boolean;
  comment?: string | null;
}

/** 模型输出。`terms` 允许少于请求项数（漏项由调用方标 undetermined）。 */
export interface ChineseMeaningJudgeResponse {
  terms: ChineseMeaningJudgeTermResult[];
  /** 请求未含该项时为 null/缺省 */
  meaning?: ChineseMeaningJudgePartResult | null;
  emotion?: ChineseMeaningJudgePartResult | null;
  reasoning?: string;
}

// ========== English Word Judge Types（英语背单词判题，2026-09-16） ==========

/**
 * 背单词判题模式。
 * - `common`   题面只有单词，问**常见义**；答到该词任一真实义项就算对（两档）。
 * - `extended` 题面是单词 + 锁定**僻义**的搭配（如 `address the problem`）；三档，
 *              多一档 `off_target` = 答成该词的常见义（学生答的没错，只是没答到考点）。
 *
 * 中→英方向**不走本能力**——那个方向答案是唯一的英文单词，纯程序比对即可（含拼写变体表）。
 */
export type EnglishWordJudgeMode = 'common' | 'extended';

export interface EnglishWordJudgeRequest {
  word: string;
  phonetic?: string | null;
  /** **本题**要考的那一个义项（由调用方选定，不让模型挑） */
  target: { pos: string; gloss: string };
  /** 僻义题的语境搭配；`common` 模式为 null */
  context: string | null;
  mode: EnglishWordJudgeMode;
  /** 该词的其他真实义项释义，供模型判断学生是不是答成了别的义项 */
  otherGlosses: string[];
  studentAnswer: string;
}

export interface EnglishWordJudgeResponse {
  /**
   * 三档之一。`common` 模式下**不应**出现 `off_target`（没有「考哪个义项」的问题），
   * 能力层会把模型误输出的 `off_target` 收敛成 `wrong`。
   */
  verdict: 'correct' | 'off_target' | 'wrong';
  /** 判错/判 off_target 时的具体提示；判对可为空 */
  comment?: string | null;
  reasoning?: string;
}
