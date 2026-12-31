import type { ClientState, EndReason, HiddenReason } from '@/analytics/types';
import { clearAuthSession, getAuthToken, markSessionRevoked } from '@/services/authStorage';

const API_BASE = '/api';

export interface ApiResponse<T> {
  code: number;
  message: string;
  data: T;
  retryable?: boolean;  // present on AI/LLM error responses (see mapLLMErrorToClient)
}

/** 人工核实裁决状态（订阅批④）：confirm 2004 错误体 / 成功响应体 / 订单视图透传。 */
export type OrderClaimStatus = 'pending_review' | 'rejected' | 'approved';

export class ApiError extends Error {
  code: number;
  retryable?: boolean;
  /** HTTP 状态码（业务码 `code` 之外的原始信号）。网络层失败（DNS/断网）没有响应，为 undefined。
   *  调用方用它区分「客户端 4xx，重试也不会好」与「5xx / 网络抖动，可重试」。 */
  status?: number;
  /** 错误体里的额外业务字段（如 2004 转人工核实的 claimStatus），过滤器原样透传，无则为 undefined。 */
  claimStatus?: OrderClaimStatus | null;
  constructor(
    code: number,
    message: string,
    retryable?: boolean,
    status?: number,
    claimStatus?: OrderClaimStatus | null,
  ) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.status = status;
    this.claimStatus = claimStatus;
    this.name = 'ApiError';
  }
}

/**
 * 1003 的两种来源只靠业务码分不开：
 * - 会话失效（AuthMiddleware / JwtAuthGuard / RolesGuard）：文案固定为下面两条 → 必须回登录页；
 * - 业务失败（密码错、验证码错、无权访问他人数据、账号停用等）：也用 1003 → 留给页面展示。
 */
const SESSION_INVALID_MESSAGES = new Set(['未登录或 token 已过期', '账号已停用']);

/** 登录/注册/改密端点：这些端点的 1003 一律是业务失败，不当会话失效跳转。 */
function isAuthFlowPath(path: string): boolean {
  return path.startsWith('/auth/');
}

/**
 * 响应信封判定：fetchApi 与 multipart 裸 fetch 共用（uploadResearchImage 必须走裸 fetch
 * 保 boundary，但不能因此漏掉 2001/1013/1003 的全局跳转与 res.ok 检查）。
 *
 * `path` 仅用来区分「鉴权端点自己的 1003」与「业务接口的会话失效 1003」。
 */
async function handleApiResponse<T>(res: Response, json: ApiResponse<T>, path?: string): Promise<T> {
  if (json.code !== 0) {
    if (
      json.code === 1003 &&
      SESSION_INVALID_MESSAGES.has(json.message) &&
      path &&
      !isAuthFlowPath(path) &&
      window.location.pathname !== '/login'
    ) {
      // 会话已在服务端失效（token 过期 / 后端重启后签名或 seq 失配）。本地 JWT 的 exp 还没到、
      // RequireRole 只解码本地 token 仍放行，若不在这里拦，用户退出浅停留页会落到星图并在
      // 那里拿到一堆「加载失败」——正确落点是登录页。清本地登录态并整页跳 /login?reason=expired，
      // 让登录页显示「登录已过期」。与 1013/2001 同惯例：返回永不 resolve 的 Promise，页面即将整体跳走。
      clearAuthSession();
      window.location.assign('/login?reason=expired');
      return new Promise<T>(() => {});
    }
    if (json.code === 1013) {
      // 单点登录互踢（2026-10-10）：该账号已在别处重新登录。清本地登录态并回登录页，
      // kicked=1 供登录页展示提示。与 2001 同惯例：返回永不 resolve 的 Promise，页面即将整体跳走。
      //
      // 必须先置「已被踢」标记（2026-11-12）：考试页挂 beforeunload 守卫，而 Electron 对
      // 被 beforeunload 取消的 unload 是**静默放弃导航**（不弹框），整页跳 /login 会被吞掉。
      // 标记让守卫在这一次让路；否则 token 已清、后续只会收到 1003，页面再也回不到登录页。
      markSessionRevoked();
      clearAuthSession();
      window.location.assign('/login?kicked=1');
      return new Promise<T>(() => {});
    }
    if (json.code === 2001) {
      // 学生端硬门禁：订阅失效。全局跳锁定页（家长角色永远不会收到 2001，跳转对其无影响）。
      // ⚠️ **已经在锁定页就不再 assign**（2026-11-02）：assign 同一个 URL 仍是整页重载，
      // 而锁定页自己会发请求（PC App 的 device-commands 轮询 / learning-sessions）。
      // 少了这道判断 → 请求回 2001 → 重载 → 又发 → 又 2001 → 页面无限刷新。
      // 后端 SUBSCRIPTION_EXEMPT 豁免清单是主修，这里只是防止将来新增端点把循环带回来。
      if (window.location.pathname !== '/student/locked') {
        window.location.assign('/student/locked');
      }
      return new Promise<T>(() => {}); // 不 resolve：让调用方挂起，页面即将整体跳走
    }
    throw new ApiError(
      json.code,
      json.message,
      json.retryable,
      res.status,
      (json as ApiResponse<T> & { claimStatus?: OrderClaimStatus | null }).claimStatus,
    );
  }
  // 网关/代理可能回非 2xx 却带 code=0 的残缺信封；不能当成功（裸 fetch 路径同样受此保护）。
  // 用 === false 而非 !res.ok：测试桩常省略 ok 字段，真实 Response 必为 boolean。
  if (res.ok === false) {
    throw new ApiError(res.status, `请求失败（HTTP ${res.status}）`, res.status >= 500, res.status);
  }
  return json.data;
}

async function fetchApi<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.headers as Record<string, string>),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const json: ApiResponse<T> = await res.json();
  return handleApiResponse(res, json, path);
}

// --- Auth ---

export type UserRole = 'admin' | 'researcher' | 'parent' | 'student';

export interface LoginResult {
  token: string;
  user: {
    id: number;
    role: UserRole;
    name: string | null;
    username?: string;
    grade?: string | null;
    phone?: string;
    parentId?: number;
  };
}

export function login(username: string, password: string): Promise<LoginResult> {
  return fetchApi<LoginResult>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

/** 家长注册（注册即登录）。 */
export function registerParent(phone: string, password: string, name?: string): Promise<LoginResult> {
  return fetchApi<LoginResult>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ phone, password, name: name || undefined }),
  });
}

/** 忘记密码①：请求模拟验证码。家庭自部署无短信服务，验证码直接返回由页面展示（spec 裁决）。 */
export function requestPasswordReset(phone: string): Promise<{ code: string; expiresIn: number }> {
  return fetchApi<{ code: string; expiresIn: number }>('/auth/password/reset-request', {
    method: 'POST',
    body: JSON.stringify({ phone }),
  });
}

/** 忘记密码②：验证码 + 新密码重置。成功不失效已登录的其他设备 token。 */
export function resetPassword(phone: string, code: string, newPassword: string): Promise<{ success: boolean }> {
  return fetchApi<{ success: boolean }>('/auth/password/reset', {
    method: 'POST',
    body: JSON.stringify({ phone, code, newPassword }),
  });
}

// --- Parent: student accounts ---

export interface MyStudentItem {
  id: number;
  parentId: number;
  username: string;
  name: string;
  age: number | null;
  grade: string | null;
  schoolLevel: string | null;
  isActive: boolean;
}

export function listMyStudents(): Promise<MyStudentItem[]> {
  return fetchApi<MyStudentItem[]>('/parent/students');
}

export function createStudent(req: {
  name: string;
  username: string;
  password: string;
  age: number;
  grade: string;
}): Promise<{ id: number }> {
  return fetchApi<{ id: number }>('/parent/students', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

/**
 * 家长编辑孩子档案（姓名/年龄/年级）——学生端无此入口。
 * 年级/年龄还会在每次学生登录时按学年自动校准（见 auth.service.syncStudentGrade）。
 */
export function updateStudent(
  id: number,
  req: { name?: string; age?: number; grade?: string },
): Promise<MyStudentItem> {
  return fetchApi<MyStudentItem>(`/parent/students/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(req),
  });
}

export function resetStudentPassword(id: number, newPassword: string): Promise<null> {  return fetchApi<null>(`/parent/students/${id}/reset-password`, {
    method: 'PATCH',
    body: JSON.stringify({ newPassword }),
  });
}

export function setStudentStatus(id: number, isActive: boolean): Promise<null> {
  return fetchApi<null>(`/parent/students/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive }),
  });
}

// --- Parent: student subject configs（按学科配置教材：年级/册别/版本） ---

export interface SubjectConfigVersionOption {
  id: number;
  name: string;
  publisher: string | null;
  edition: string;
  gradeBand: string;
  terms: string[];
}

export interface SubjectConfigGradeOption {
  code: string;
  label: string;
  versions: SubjectConfigVersionOption[];
}

export interface SubjectConfigOption {
  subjectId: number;
  subjectName: string;
  grades: SubjectConfigGradeOption[];
}

export interface SubjectConfigState {
  subjectId: number;
  subjectName: string;
  configured: boolean;
  started: boolean;
  gradeCode: string | null;
  term: string | null;
  textbookVersionId: number | null;
  publisher: string | null;
  edition: string;
}

export interface SubjectConfigsResponse {
  studentId: number;
  studentName: string | null;
  subjects: SubjectConfigState[];
  options: SubjectConfigOption[];
}

export function getStudentSubjectConfigs(studentId: number): Promise<SubjectConfigsResponse> {
  return fetchApi<SubjectConfigsResponse>(`/parent/students/${studentId}/subject-configs`);
}

export function updateStudentSubjectConfig(
  studentId: number,
  subjectId: number,
  req: { gradeCode: string; term: 'first' | 'second'; textbookVersionId?: number },
): Promise<{ subjectId: number; textbookVersionId: number; semesterId: number; reset: boolean }> {
  return fetchApi(`/parent/students/${studentId}/subject-configs/${subjectId}`, {
    method: 'PUT',
    body: JSON.stringify(req),
  });
}

// --- Content ---

export interface SubjectItem {
  id: number;
  name: string;
  code: string;
  gradeBands: string[];
}

export function fetchSubjects(): Promise<SubjectItem[]> {
  return fetchApi<SubjectItem[]>('/content/subjects');
}

export interface VersionItem {
  id: number;
  subjectId: number;
  name: string;
  code: string;
  publisher: string | null;
  edition: string;
}

export function fetchVersions(subjectId: number): Promise<VersionItem[]> {
  return fetchApi<VersionItem[]>(`/content/versions?subjectId=${subjectId}`);
}

// --- Progress (Star Map) ---

export interface SectionData {
  id: string;
  title: string;
  order: number;
  knowledgePointCount: number;
  status: 'completed' | 'current' | 'locked';
  progress: number;
}

export interface ChapterData {
  id: string;
  title: string;
  order: number;
  importance: 'large' | 'medium' | 'small';
  status: 'completed' | 'current' | 'locked';
  progress: number;
  sections: SectionData[];
}

export interface StarMapData {
  subjectName: string;
  gradeName: string;
  publisher: string;
  totalUnits: number;
  completedUnits: number;
  chapters: ChapterData[];
}

export function fetchStarMap(studentId: number, subjectId: number): Promise<StarMapData> {
  return fetchApi<StarMapData>(
    `/progress/students/${studentId}/star-map?subjectId=${subjectId}`,
  );
}

// --- Lesson cards (P2.2 课程详情/卡片阅读) ---

export interface CardImage {
  url: string;
  alt?: string;
  position?: string;
}

export interface PracticeQuestionMeta {
  n: number;
  text: string;
}

export interface PracticeGroupMeta {
  intro?: string;
  questions: PracticeQuestionMeta[];
}

export interface CardMetadata {
  images?: CardImage[];
  layout_hint?: string;
  override_scroll?: 'allow' | 'disable';
  /** Practice-specific fields (populated by data-refinery for practice cards) */
  groups?: PracticeGroupMeta[];
  needs_fallback?: boolean;
}

export interface LessonCard {
  id: number;
  sortOrder: number;
  cardType: 'concept' | 'example' | 'practice' | 'explore' | 'summary' | 'reading';
  title: string | null;
  content: string;
  metadata: CardMetadata | null;
  textbookPage: string | null;
}

export interface LessonCardsData {
  lessonId: number;
  lessonName: string;
  totalCards: number;
  cards: LessonCard[];
}

export function fetchLessonCards(lessonId: number): Promise<LessonCardsData> {
  return fetchApi<LessonCardsData>(`/content/lessons/${lessonId}/cards`);
}

// --- Uncleared Errors (错题清零：进每节课前清空错题本里所有 practice 未清题) ---

export interface PreviousErrorDetail {
  errorBookId: number;
  cardId: number;
  questionN: string;
  questionText: string;
  questionId: number | null;
  /** 卡片所属课的 lesson_id（cards.lesson_id，可能为 null）。 */
  lessonId: number | null;
}

export interface UnclearedErrorsResult {
  errors: PreviousErrorDetail[];
}

/** 取学生某学科所有未清 practice 错题（计数 = errors.length，与详情同源）。
 * 传 lessonId 时只返回「当前课之前」的错题——本课练习刚产生的错题不触发清零门禁。 */
export function getUnclearedErrors(subjectId: number, lessonId?: number | string): Promise<UnclearedErrorsResult> {
  const lessonQuery = lessonId !== undefined && lessonId !== null && lessonId !== ''
    ? `&lessonId=${lessonId}` : '';
  return fetchApi<UnclearedErrorsResult>(`/practice/uncleared-errors?subjectId=${subjectId}${lessonQuery}`);
}

export function bumpErrorLevels(errorBookIds: number[]): Promise<void> {
  return fetchApi<void>('/practice/bump-error-levels', {
    method: 'POST',
    body: JSON.stringify({ errorBookIds }),
  });
}

/**
 * `POST /api/progress/update` 追加的可选积分反馈（计划一新增，向后兼容：
 * 老后端不返回该字段时 `points === undefined`）。
 * 幂等命中 / 无规则时 `awarded === 0`——**不是错误**，静默处理。
 *
 * 由服务端 `toPointsAwardDto` 产出（`progress/update` 与 `exams/submit` 共用）：
 * 发分失败时它整体返回 `undefined`，JSON 里**没有 `points` 键**，因此这里的 `balance`
 * 是**非空 number**——`balance: null` 只属于会话完成端点（`CompleteTrainingSessionResult`）。
 */
export interface UpdateProgressPoints {
  awarded: number;
  balance: number;
  /** 段位 code 字符串（不是对象）；非空表示本次升级，庆祝交给全屏 `CelebrationOverlay` */
  levelUp: { from: string; to: string } | null;
}

export function updateProgress(data: { subjectId: number; lessonId: number; cardSortOrder: number }): Promise<{ advanced: boolean; nextLessonId?: number; completed?: boolean; nextUnlockType?: string; reason?: string; currentLessonId?: number; points?: UpdateProgressPoints }> {
  return fetchApi<{ advanced: boolean; nextLessonId?: number; completed?: boolean; nextUnlockType?: string; reason?: string; currentLessonId?: number; points?: UpdateProgressPoints }>('/progress/update', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// --- Files (auxiliary upload) ---

export interface UploadedFileResult {
  fileId: number;
  url: string;
  taskId?: number;  // PDF extraction task ID returned by backend for PDF files
}

/** `source` 决定后端登记的来源（自由输入做题的题图传 `freeform`，其余默认 `auxiliary`）。 */
export type UploadSource = 'auxiliary' | 'freeform';

export async function uploadFile(file: File, signal?: AbortSignal, source?: UploadSource): Promise<UploadedFileResult> {
  const token = getAuthToken();
  const form = new FormData();
  form.append('file', file);
  const qs = source ? `?source=${source}` : '';
  const res = await fetch(`${API_BASE}/files/upload${qs}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    // NOTE: do NOT set Content-Type - browser sets multipart boundary
    body: form,
    signal,
  });
  const json: ApiResponse<UploadedFileResult> = await res.json();
  if (json.code !== 0) throw new ApiError(json.code, json.message, json.retryable, res.status);
  return json.data;
}

// --- Conversations (auxiliary) ---

// 会话场景分型：与后端 ai_dialogues.scene 对应，用于按系统隔离对话历史。
export type AiConversationScene = 'aux_qna' | 'aux_training' | 'aux_freeform' | 'mainline_question' | 'mainline_card';

export interface ConversationItem {
  id: number;
  track: 'mainline' | 'auxiliary';
  scene: AiConversationScene;
  title: string | null;
  status: string;
  created_at: string;
}

export function createConversation(req: {
  track: 'mainline' | 'auxiliary';
  scene?: AiConversationScene;
  subjectId?: number;
  knowledgePointId?: number;
  cardId?: number;
  // 训练讲一讲：按题锚定 + 题面锚消息（scene='aux_training' 时用）
  questionId?: number;
  questionText?: string;
}): Promise<ConversationItem> {
  return fetchApi<ConversationItem>('/conversations', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

export function listConversations(
  track: 'auxiliary',
  scenes: AiConversationScene[],
  cursor?: number,
  opts?: { hasChat?: boolean },
): Promise<ConversationItem[]> {
  const params = new URLSearchParams({ track, scene: scenes.join(',') });
  if (cursor) params.set('cursor', String(cursor));
  if (opts?.hasChat) params.set('hasChat', '1');
  return fetchApi<ConversationItem[]>(`/conversations?${params.toString()}`);
}

// Fetch ALL conversations by walking the cursor-paginated list endpoint
// (backend ConversationsService.PAGE_SIZE = 10, ORDER BY id DESC, cursor = id).
// Used by the sidebar so the "展开全部" button can reveal history beyond the
// first page. Capped at 50 pages (500 items) as a safety valve against a
// runaway loop; a K12 student won't approach that.
export async function listAllConversations(
  track: 'auxiliary',
  scenes: AiConversationScene[],
  opts?: { hasChat?: boolean },
): Promise<ConversationItem[]> {
  const PAGE = 10;
  const all: ConversationItem[] = [];
  let cursor: number | undefined;
  for (let i = 0; i < 50; i++) {
    const page = await listConversations(track, scenes, cursor, opts);
    all.push(...page);
    if (page.length < PAGE) break;
    cursor = page[page.length - 1].id;
  }
  return all;
}

export function renameConversation(id: number, title: string): Promise<void> {
  return fetchApi<void>(`/conversations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
}

export function deleteConversation(id: number): Promise<void> {
  return fetchApi<void>(`/conversations/${id}`, { method: 'DELETE' });
}

export interface MessageItem {
  id: number;
  dialogue_id: number;
  role: 'system' | 'user' | 'assistant';
  content: string;
  reasoning: string | null;
  type: string | null;
  attachments: string | null;
  created_at: string;
}

export function getMessages(dialogueId: number, lastMessageId?: number): Promise<MessageItem[]> {
  const qs = lastMessageId ? `?lastMessageId=${lastMessageId}` : '';
  return fetchApi<MessageItem[]>(`/conversations/${dialogueId}/messages${qs}`);
}

export function deleteMessage(dialogueId: number, messageId: number): Promise<void> {
  return fetchApi(`/conversations/${dialogueId}/messages/${messageId}`, { method: 'DELETE' });
}

// --- AI Tutor (auxiliary) ---

export interface AttachmentRequest {
  type: 'image' | 'file';
  fileId: string;
  taskId?: number;  // PDF extraction task ID
}

export interface TutorResponse {
  dialogueId: string;
  message: { role: string; content: string; type?: string };
  reasoning?: string;
  safety: { isLearningRelated: boolean; alertLevel: string };
  fallback: boolean;
  consecutiveFailCount: number;
}

export type TutorModelMode = 'local' | 'cloud';

/** AI 讲一讲打开时探测本地模型是否可用（GET /v1/models，不打模型推理）。 */
export function getTutorModelOptions(): Promise<{ localAvailable: boolean; localModelLabel?: string | null }> {
  return fetchApi<{ localAvailable: boolean; localModelLabel?: string | null }>('/ai/tutor/model-options');
}

export function tutor(req: {
  mode: 'mainline' | 'auxiliary';
  message: string;
  dialogueId?: string;
  knowledgeId?: string;
  cardId?: string;
  attachments?: AttachmentRequest[];
  modelMode?: TutorModelMode;
  retry?: boolean;  // P2: regenerate after error - skip re-persisting the user message
}): Promise<TutorResponse> {
  return fetchApi<TutorResponse>('/ai/tutor', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

// SSE 流式辅导（/ai/tutor/stream）。复用于辅线答疑（useAuxChat）与主线课堂讨论
// （useDiscussChat）。消费 reasoning/content(含 replace)/done/error 事件。
export interface TutorStreamRequest {
  mode: 'mainline' | 'auxiliary';
  message: string;
  dialogueId?: string;
  cardId?: string;
  knowledgeId?: string;
  attachments?: AttachmentRequest[];
  /** 做题页：1=数学 4=物理 5=化学，决定答疑用哪个学科模块模板 */
  subjectId?: number;
  /** 做题页学习档案（年级/教材/已学内容/卡点），填进答疑提示词变量；只在该入口生效 */
  /** AI 讲一讲模型选择：local=仅本地；cloud=云端主模型失败自动走备选 */
  modelMode?: TutorModelMode;
  /** 重试上一轮（用户消息已落库，不再重复写） */
  retry?: boolean;
}

export interface TutorStreamEvent {
  type: 'reasoning' | 'content' | 'done' | 'error';
  delta?: string;
  replace?: boolean;
  message?: string;
  /** error 事件专用：后端错误码（缺省由消费方兜 5000）。 */
  code?: number;
  /** error 事件专用：是否可重试（缺省由消费方兜 true）。 */
  retryable?: boolean;
}

export async function* streamTutorEvents(
  req: TutorStreamRequest,
  signal?: AbortSignal,
): AsyncIterable<TutorStreamEvent> {
  const token = getAuthToken() ?? '';
  const res = await fetch(`${API_BASE}/ai/tutor/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok || !res.body) throw new Error('stream unavailable');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;
      try {
        yield JSON.parse(trimmed.slice(6)) as TutorStreamEvent;
      } catch {
        // skip non-JSON lines
      }
    }
  }
  // Flush the final partial line so we don't silently drop the last event
  // (e.g. a { type: 'done' } not terminated by \n).
  buffer += decoder.decode();
  if (buffer.trim().startsWith('data: ') && buffer.trim() !== 'data: [DONE]') {
    try { yield JSON.parse(buffer.trim().slice(6)) as TutorStreamEvent; } catch { /* skip */ }
  }
}

// --- Refinery (auxiliary extraction) ---

export function extract(req: { fileId: number; source: 'auxiliary' }): Promise<{ taskId: number }> {
  return fetchApi<{ taskId: number }>('/refinery/extract', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

export interface ExtractTaskResult {
  id: number;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  result: { markdown: string; structured: unknown } | null;
  errorMessage: string | null;
}

export function getExtractTask(taskId: number): Promise<ExtractTaskResult> {
  return fetchApi<ExtractTaskResult>(`/refinery/tasks/${taskId}`);
}

// SSE 监听 MinerU 提取结果（替代轮询 GET /api/refinery/tasks/:taskId）
export async function* streamExtraction(
  taskId: number,
  signal?: AbortSignal,
): AsyncIterable<{ type: 'done' | 'error'; message?: string }> {
  const token = getAuthToken() ?? '';
  const res = await fetch(`${API_BASE}/refinery/tasks/${taskId}/stream`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  });
  if (!res.ok || !res.body) throw new Error('extraction stream unavailable');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ') || trimmed === 'data: [DONE]') continue;
      try {
        yield JSON.parse(trimmed.slice(6));
      } catch {
        // skip non-JSON lines
      }
    }
  }
  // Flush any final partial line + decoder state so we don't silently drop
  // the last event (e.g. a { type: 'done' } not terminated by \n).
  buffer += decoder.decode(); // flush decoder state
  if (buffer.trim().startsWith('data: ') && buffer.trim() !== 'data: [DONE]') {
    try { yield JSON.parse(buffer.trim().slice(6)); } catch { /* skip */ }
  }
}

// --- Freeform（自由输入做题：题图/文字 → 候选题 → 判题） ---

export interface FreeformCandidate {
  id: string;
  no: string;
  content: string;
  figureUrls: string[];
  suggestedSubject: 'math' | 'physics' | 'chemistry' | null;
  confidence: number;
}

export interface FreeformFigure {
  url: string;
  name: string;
  page: number;
}

export interface FreeformRecognizeResult {
  candidates: FreeformCandidate[];
  figures: FreeformFigure[];
}

/** 识别请求：附件只传 `fileId`，后端收的是 `fileIds: string[]`（按数组顺序当题图顺序）。 */
export function recognizeFreeform(body: {
  text?: string;
  attachments: AttachmentRequest[];
}): Promise<FreeformRecognizeResult> {
  return fetchApi<FreeformRecognizeResult>('/freeform/recognize', {
    method: 'POST',
    body: JSON.stringify({ text: body.text, fileIds: body.attachments.map((a) => a.fileId) }),
  });
}

export type FreeformJudgeEvent =
  | { type: 'start'; dialogueId: string; questionId: number | null }
  | { type: 'reasoning'; delta: string }
  | { type: 'content'; delta: string; replace?: boolean }
  | {
      type: 'result';
      questionId: number;
      totalScore: number;
      maxScore: number;
      verdict: 'correct' | 'partial' | 'incorrect';
      /** 模型给出的标准答案（Markdown+LaTeX），用于结果卡「正确答案」 */
      correctAnswer: string;
      errorBookId?: number;
    }
  | { type: 'error'; code: number; message: string; retryable: boolean }
  | { type: 'done' };

export interface FreeformJudgeBody {
  dialogueId?: string;
  subjectId: number;
  maxScore: number;
  questionId?: number;
  questionContent: string;
  questionImages?: AttachmentRequest[];
  figureUrls?: string[];
  answer: string;
  draftFileId?: string;
}

/**
 * 判题 SSE（`POST /api/freeform/judge/stream`）。
 *
 * 与 `streamTutorEvents` 同一套 buffer 解析：按 `\n` 切、最后一段留到下一轮；
 * 流结束再 flush 解码器与残留行——最后一个事件若没有以 `\n\n` 结尾，不 flush 就会静默丢掉。
 * 非 JSON 行（含 `data: [DONE]`）直接跳过。
 */
export async function* streamFreeformJudge(
  body: FreeformJudgeBody,
  signal?: AbortSignal,
): AsyncIterable<FreeformJudgeEvent> {
  const token = getAuthToken() ?? '';
  const res = await fetch(`${API_BASE}/freeform/judge/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error('freeform judge stream unavailable');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ') || trimmed === 'data: [DONE]') continue;
      try {
        yield JSON.parse(trimmed.slice(6)) as FreeformJudgeEvent;
      } catch {
        // skip non-JSON lines
      }
    }
  }
  buffer += decoder.decode(); // flush decoder state
  const tail = buffer.trim();
  if (tail.startsWith('data: ') && tail !== 'data: [DONE]') {
    try {
      yield JSON.parse(tail.slice(6)) as FreeformJudgeEvent;
    } catch {
      // skip
    }
  }
}

// --- Practice (mainline 课堂练习判对错) ---

export interface JudgeResult {
  questionId: number | null;
  /** null = 未判定（主观题待自评 / 客观题空答案不计对错） */
  isCorrect: boolean | null;
  method: 'exact' | 'ai' | 'self_assess' | 'unanswered';
  errorType?: 'logic' | 'calculation' | 'format' | 'missing' | null;
  /** 模型判错时的出错原因（简答/证明等非客观题） */
  analysis?: string | null;
  /** 道法简答题按采分点逐点核对（仅 politics + short_answer 判错时有值） */
  hitPoints?: string[] | null;
  missingPoints?: string[] | null;
  wrongPoints?: string[] | null;
  errorBookId?: number;
  /** 主观题 self_assess 模式：渲染自评 UI，参考答案/解析随判题返回 */
  needsSelfAssessment?: boolean;
  referenceAnswer?: string | null;
  explanation?: string | null;
  /** 客观题空答案：不计对错（中性展示） */
  noStandardAnswer?: boolean;
  /**
   * 本次**实际入账**的积分（甲类逐目标发分）。`0 = 本次没加`：答错 / `source='exam'` /
   * 未清掉任何错题（`not_cleared`）/ 无题库身份（`questionId=null`）/ 幂等命中
   * （`duplicate`，本次未入账）/ 已达上限（`daily_limit`）/ `no_rule` / `tier_inactive` /
   * 发分失败。**只有 `> 0` 才弹「+N 分」轻反馈。**
   */
  pointsAwarded: number;
  /**
   * 未发分原因，**缺省 = 静默**。`duplicate`（幂等命中）刻意不在枚举内——本次没入账，
   * 一律按 0 静默处理，不能弹假 `+N 分`（openapi `PointsAwardReason`）。
   */
  awardReason?: PointsAwardReason;
}

export function judgePractice(payload: {
  cardId: number;
  lessonId: number;
  subjectId: number;
  questionN: string;
  questionText: string;
  studentAnswer: string;
}): Promise<JudgeResult> {
  return fetchApi<JudgeResult>('/practice/judge', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Practice results（课堂练习判题结果持久化） ---

export interface PracticeResult {
  questionN: string;
  questionText: string;
  studentAnswer: string;
  isCorrect: boolean;
  method: 'exact' | 'ai';
  analysis: string | null;
  errorType: 'logic' | 'calculation' | 'format' | 'missing' | null;
}

export function getPracticeResults(cardId: number): Promise<PracticeResult[]> {
  return fetchApi<PracticeResult[]>(`/practice/results?cardId=${cardId}`);
}

export function resetPracticeCard(cardId: number): Promise<void> {
  return fetchApi<void>(`/practice/results?cardId=${cardId}`, { method: 'DELETE' });
}

export function resetPracticeLesson(lessonId: number): Promise<void> {
  return fetchApi<void>(`/practice/results?lessonId=${lessonId}`, { method: 'DELETE' });
}

// --- Practice hint (课堂练习提示 - AI 生成 + Card 级缓存) ---

export interface HintResult {
  hint: string;
  /** true = 命中后端 cards.hints 缓存直返；false = 本次 AI 新生成并已写回缓存。 */
  cached: boolean;
}

export function getPracticeHint(payload: {
  cardId: number;
  lessonId: number;
  subjectId: number;
  questionText: string;
}): Promise<HintResult> {
  return fetchApi<HintResult>('/practice/hint', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Practice discuss (课堂练习「让 AI 讲一讲」- 苏格拉底讨论) ---
// 打开讨论即：① 记入主线错题本（幂等）；② 创建带 card_id 的 mainline 对话。
// 前端拿到 dialogueId 后走 streamTutorEvents（mode='mainline'）做苏格拉底讨论。

export interface DiscussStartResult {
  /** mainline 对话 id，喂给 streamTutorEvents。 */
  dialogueId: string;
  /** 本次命中或新建的错题本记录 id。 */
  errorBookId: number;
  /** 题库中的题目 id（未命中为 null）。 */
  questionId: number | null;
}

export function startDiscuss(payload: {
  cardId: number;
  lessonId: number;
  subjectId: number;
  questionText: string;
}): Promise<DiscussStartResult> {
  return fetchApi<DiscussStartResult>('/practice/discuss', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// 卡片级「思辨答疑」：find-or-create 该学生在该卡片的 mainline 对话。
// 与题目级区别：讨论整张卡片（非某题）、不入错题本，故只返回 dialogueId。
export function startCardDiscuss(payload: {
  cardId: number;
  lessonId: number;
  subjectId: number;
}): Promise<{ dialogueId: string }> {
  return fetchApi<{ dialogueId: string }>('/practice/discuss-card', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Admin: models & routes ---
export interface AdminModelItem {
  modelKey: string; name: string; providerType: string; modelId: string;
  baseUrl: string; apiKeyMasked: string; contextWindow: number; maxOutputTokens: number; isEnabled: boolean;
}
export function listAdminModels(): Promise<AdminModelItem[]> { return fetchApi('/admin/models'); }
export function createAdminModel(req: { modelKey: string; name: string; providerType: string; modelId: string; baseUrl: string; apiKey: string; contextWindow?: number; maxOutputTokens?: number }): Promise<null> {
  return fetchApi('/admin/models', { method: 'POST', body: JSON.stringify(req) });
}
export function updateAdminModel(modelKey: string, req: Partial<{ name: string; providerType: string; modelId: string; baseUrl: string; apiKey: string }>): Promise<null> {
  return fetchApi(`/admin/models/${modelKey}`, { method: 'PATCH', body: JSON.stringify(req) });
}
export function setAdminModelStatus(modelKey: string, isEnabled: boolean): Promise<null> {
  return fetchApi(`/admin/models/${modelKey}/status`, { method: 'PATCH', body: JSON.stringify({ isEnabled }) });
}
export interface AdminRouteItem { scene: string; subject: string; primaryModelKey: string; fallbackModelKey: string | null; }
export function listAdminRoutes(): Promise<{ routes: AdminRouteItem[]; scenes: string[]; providerTypes: string[] }> { return fetchApi('/admin/routes'); }
export function saveAdminRoutes(routes: AdminRouteItem[]): Promise<null> {
  return fetchApi('/admin/routes', { method: 'PUT', body: JSON.stringify({ routes }) });
}
export function validateModelConnection(modelKey: string): Promise<{ ok: boolean; latencyMs: number; sample: string }> {
  return fetchApi('/admin/routes/validate-connection', { method: 'POST', body: JSON.stringify({ modelKey }) });
}

// --- Admin: 打标模型套餐（llm_plans，仅 label_model_tags.py 使用） ---
export interface AdminLlmPlanModel {
  id: number; modelId: string; modelKey: string | null;
  isDefault: boolean; isLabelDefault: boolean; isEnabled: boolean;
  lastTestAt: string | null; lastTestOk: boolean | null; lastTestMessage: string | null;
}
export interface AdminLlmPlanItem {
  id: number; planKey: string; vendor: string; displayName: string;
  planType: string; protocol: string; providerType: string;
  baseUrl: string; apiKeyMasked: string; priority: number; isEnabled: boolean;
  source: string | null; notes: string | null; models: AdminLlmPlanModel[];
}
export interface AdminLlmPlansResponse {
  plans: AdminLlmPlanItem[];
  protocols: string[];
  providerTypes: string[];
}
export interface AdminLlmPlanCreateRequest {
  planKey: string; vendor: string; displayName: string; planType: string;
  protocol: string; providerType: string; baseUrl: string; apiKey: string;
  priority?: number; notes?: string | null;
}
export type AdminLlmPlanUpdateRequest = Omit<Partial<AdminLlmPlanCreateRequest>, 'planKey'>;
export function listAdminLlmPlans(): Promise<AdminLlmPlansResponse> {
  return fetchApi('/admin/llm-plans');
}
export function createAdminLlmPlan(req: AdminLlmPlanCreateRequest): Promise<null> {
  return fetchApi('/admin/llm-plans', { method: 'POST', body: JSON.stringify(req) });
}
export function updateAdminLlmPlan(planKey: string, req: AdminLlmPlanUpdateRequest): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}`, { method: 'PATCH', body: JSON.stringify(req) });
}
export function setAdminLlmPlanStatus(planKey: string, isEnabled: boolean): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}/status`, { method: 'PATCH', body: JSON.stringify({ isEnabled }) });
}
export function deleteAdminLlmPlan(planKey: string): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}`, { method: 'DELETE' });
}
export function addAdminLlmPlanModel(planKey: string, req: { modelId: string; modelKey?: string | null }): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}/models`, { method: 'POST', body: JSON.stringify(req) });
}
export function updateAdminLlmPlanModel(planKey: string, id: number, req: { modelKey?: string | null; isEnabled?: boolean }): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}/models/${id}`, { method: 'PATCH', body: JSON.stringify(req) });
}
export function deleteAdminLlmPlanModel(planKey: string, id: number): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}/models/${id}`, { method: 'DELETE' });
}
export function setAdminLlmPlanModelDefault(planKey: string, id: number): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}/models/${id}/default`, { method: 'POST' });
}
export function setAdminLlmPlanModelLabelDefault(planKey: string, id: number): Promise<null> {
  return fetchApi(`/admin/llm-plans/${planKey}/models/${id}/label-default`, { method: 'POST' });
}
export function validateAdminLlmPlanModel(planKey: string, id: number): Promise<{ ok: boolean; latencyMs: number; sample: string }> {
  return fetchApi(`/admin/llm-plans/${planKey}/models/${id}/validate`, { method: 'POST' });
}

// --- Admin: 识图（MinerU）配置 ---
export interface AdminMineruConfig {
  enabled: boolean;
  bin: string;
  tokenMasked: string;
  tokenSource: 'db' | 'env' | 'none';
  timeoutMs: number;
  concurrency: number;
}
export function getAdminMineruConfig(): Promise<AdminMineruConfig> {
  return fetchApi('/admin/mineru');
}
export function saveAdminMineruConfig(req: { enabled: boolean; bin: string; token?: string; timeoutMs: number; concurrency: number }): Promise<null> {
  return fetchApi('/admin/mineru', { method: 'PUT', body: JSON.stringify(req) });
}
export function validateMineruConfig(): Promise<{ ok: boolean; latencyMs: number; sample: string }> {
  return fetchApi('/admin/mineru/validate', { method: 'POST' });
}

// --- Admin: accounts ---
export interface AdminParentItem { id: number; phone: string; name: string | null; isActive: boolean; studentCount: number; createdAt: string; }
export function searchParents(search: string): Promise<AdminParentItem[]> { return fetchApi(`/admin/parents?search=${encodeURIComponent(search)}`); }
export function setParentStatus(id: number, isActive: boolean): Promise<null> {
  return fetchApi(`/admin/parents/${id}/status`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
}
export interface AdminStudentItem { id: number; username: string; name: string; grade: string | null; isActive: boolean; parentId: number; }
export function searchStudents(search: string): Promise<AdminStudentItem[]> { return fetchApi(`/admin/students?search=${encodeURIComponent(search)}`); }
export function setStudentStatusAdmin(id: number, isActive: boolean): Promise<null> {
  return fetchApi(`/admin/students/${id}/status`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
}

// --- Admin: 教研员账号（仅 researcher，无创建 admin 的入口） ---
export interface AdminResearcherItem { id: number; username: string; name: string | null; isActive: boolean; createdAt: string; }
export function listResearchers(search: string): Promise<{ items: AdminResearcherItem[]; total: number }> {
  return fetchApi(`/admin/staff?search=${encodeURIComponent(search)}`);
}
export function createResearcher(req: { username: string; name?: string; password: string }): Promise<{ id: number; username: string; name: string | null; isActive: boolean }> {
  return fetchApi('/admin/staff', { method: 'POST', body: JSON.stringify(req) });
}
export function setResearcherStatus(id: number, isActive: boolean): Promise<null> {
  return fetchApi(`/admin/staff/${id}/status`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
}
export function resetResearcherPassword(id: number, password: string): Promise<null> {
  return fetchApi(`/admin/staff/${id}/password`, { method: 'PATCH', body: JSON.stringify({ password }) });
}

// --- Admin: messages ---
export function sendAdminMessage(req: { type: string; title: string; content: string; parentId?: number }): Promise<null> {
  return fetchApi('/admin/messages', { method: 'POST', body: JSON.stringify(req) });
}
export interface AdminMessageItem { id: number; type: string; title: string; isBroadcast: boolean; reachCount: number; readCount: number; createdAt: string; }
export function listAdminMessages(): Promise<AdminMessageItem[]> { return fetchApi('/admin/messages'); }
export function deleteAdminMessage(id: number): Promise<null> { return fetchApi(`/admin/messages/${id}`, { method: 'DELETE' }); }

// --- Admin: notifications（系统通知，如题解生成失败待人工补） ---
export interface AdminNotificationItem {
  id: number;
  type: string;
  questionId: number | null;
  title: string;
  content: string;
  isRead: boolean;
  createdAt: string;
}
export function listAdminNotifications(): Promise<AdminNotificationItem[]> { return fetchApi('/admin/notifications'); }
export function adminNotificationsUnreadCount(): Promise<number> { return fetchApi('/admin/notifications/unread-count'); }
export function markAdminNotificationRead(id: number): Promise<null> {
  return fetchApi(`/admin/notifications/${id}/read`, { method: 'POST' });
}

// --- Admin: chat ---
export function createAdminDialogue(modelKey: string): Promise<{ id: number }> {
  return fetchApi('/admin/chat/dialogues', { method: 'POST', body: JSON.stringify({ modelKey }) });
}
export function listAdminDialogues(): Promise<Array<{ id: number; modelKey: string; title: string | null; updatedAt: string }>> { return fetchApi('/admin/chat/dialogues'); }
export function deleteAdminDialogue(id: number): Promise<null> { return fetchApi(`/admin/chat/dialogues/${id}`, { method: 'DELETE' }); }
export interface AdminChatMessage { id: number; role: 'user' | 'assistant'; content: string; reasoning: string | null; }
export function listAdminChatMessages(dialogueId: number): Promise<AdminChatMessage[]> {
  return fetchApi(`/admin/chat/messages?dialogueId=${dialogueId}`);
}
export async function* streamAdminChat(dialogueId: number, message: string): AsyncGenerator<{ type: string; delta?: string; code?: number; message?: string }> {
  const token = getAuthToken();
  const res = await fetch('/api/admin/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ dialogueId, message }),
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split('\n\n');
    buf = parts.pop() ?? '';
    for (const p of parts) {
      if (p.startsWith('data: ')) yield JSON.parse(p.slice(6));
    }
  }
}

// --- Admin: dashboard & password ---
export interface AdminDashboard {
  parentCount: number; studentCount: number; todayAiCalls: number; enabledModelCount: number;
  recentParents: AdminParentItem[];
}
export function fetchAdminDashboard(): Promise<AdminDashboard> { return fetchApi('/admin/dashboard'); }
export function changeAdminPassword(oldPassword: string, newPassword: string): Promise<null> {
  return fetchApi('/admin/password', { method: 'PATCH', body: JSON.stringify({ oldPassword, newPassword }) });
}

// --- Admin: 预警数据（保留期清理） ---
export interface AdminAlertRetentionPreview {
  /** 固定 30（后端常量，接口不带参数）。 */
  retentionDays: number;
  /** `created_at < cutoff` 的预警会被清理；ISO 字符串。 */
  cutoff: string;
  total: number;
  unread: number;
}
export interface AdminAlertPurgeResult {
  retentionDays: number;
  cutoff: string;
  deleted: number;
}
/** 预览：有多少条 30 天前的预警（含未读）。 */
export function getExpiredAlertStats(): Promise<AdminAlertRetentionPreview> {
  return fetchApi('/admin/alerts/expired');
}
/** 执行清理：物理删除 30 天前的预警（含未读）。 */
export function purgeExpiredAlerts(): Promise<AdminAlertPurgeResult> {
  return fetchApi('/admin/alerts/expired', { method: 'DELETE' });
}

// --- Research: 教研内容纠错（2026-11-19，仅 researcher 可访问） ---

export interface ResearchPaperItem {
  id: number;
  subjectId: number;
  subjectName: string;
  title: string;
  grade: string | null;
  gradeBand: string | null;
  semester: string | null;
  year: number | null;
  district: string | null;
  examType: string | null;
  sourceKey: string;
  questionCount: number;
  sessionCount: number;
  createdAt: string;
}

export interface ResearchPaperListResult {
  items: ResearchPaperItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ResearchPaperDeletePreview {
  paperId: number;
  title: string;
  subjectName: string;
  questionCount: number;
  sharedCount: number;
  exclusiveCount: number;
  deletableCount: number;
  retainedCount: number;
  sessionCount: number;
  answerCount: number;
}

export interface ResearchPaperDeleteResult {
  paperId: number;
  deletedQuestions: number;
  retainedQuestions: number;
  deletedSessions: number;
  deletedAnswers: number;
  deletedImages: number;
}

/** 教研可见的题目原值：五字段（answer/content/options/explanation/approach）按当前值下发。 */
export interface ResearchQuestionDetail {
  id: number;
  questionNo: number;
  /** 小问序号（0=非小问）；旧响应可能没有 → 可选 */
  subNo?: number;
  type: string;
  content: string;
  /** 无选项/坏 JSON 为 null（后端 parseOptions 口径）；填空/简答/证明题常为 null。 */
  options: Array<{ label: string; text: string }> | null;
  answer: string;
  explanation: string | null;
  approach: string | null;
  source: string | null;
  sourceYear: number | null;
  /** 共享文章外置文档（materials/chinese/{doc_key}/content.md，经 /assets/* 静态服务取正文）；无外置文章为 null */
  materialUrl: string | null;
  /** 题内素材（题目自带的小段材料原文）；外置文章题为 null */
  materialText: string | null;
  answerVerified: boolean;
  isActive: boolean;
  /** 被其它试卷关联（写时复制编辑判定用）；老响应可能没有 → 可选，缺省按 false 处理 */
  shared?: boolean;
  knowledgePoints: Array<{ id: number; name: string }>;
  modelTags: Array<{
    category: string;
    categoryName: string;
    model: string;
    modelName: string;
    source: string;
    confidence: number;
  }>;
}

export interface ResearchTagOptions {
  knowledgePoints: Array<{ id: number; name: string; parentKpId: number | null }>;
  modelTagCategories: Array<{
    category: string;
    categoryName: string;
    modelDriven: boolean;
    models: Array<{ model: string; modelName: string }>;
  }>;
}

export interface ResearchPaperDetailResult {
  paper: ResearchPaperItem;
  questions: ResearchQuestionDetail[];
}

export interface ResearchQuestionUpdateResult {
  question: { id: number; answerVerified: boolean } & Record<string, unknown>;
  changedFields: string[];
  deletedImages: number;
}

export interface ResearchImageCleanupResult {
  deleted: number;
  skipped: number;
}

export interface ResearchImageGcResult extends ResearchImageCleanupResult {
  scanned: number;
  failed: number;
}

/** 对齐 content_audit_logs 行的 DTO（before/after 由后端解析为对象或原字符串）。 */
export interface AuditItem {
  id: number;
  actorId: number;
  actorRole: string;
  actorName: string | null;
  action: string;
  targetType: string;
  targetId: number;
  paperId: number | null;
  beforeJson: unknown;
  afterJson: unknown;
  note: string | null;
  createdAt: string;
}

export interface ResearchAuditListResult {
  items: AuditItem[];
  total: number;
  page: number;
  pageSize: number;
}

export function listResearchPapers(params: {
  subjectId?: number;
  year?: number;
  gradeBand?: string;
  keyword?: string;
  page: number;
  pageSize: number;
}): Promise<ResearchPaperListResult> {
  const qs = new URLSearchParams();
  if (params.subjectId !== undefined) qs.set('subjectId', String(params.subjectId));
  if (params.year !== undefined) qs.set('year', String(params.year));
  if (params.gradeBand) qs.set('gradeBand', params.gradeBand);
  if (params.keyword) qs.set('keyword', params.keyword);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));
  return fetchApi(`/research/papers?${qs.toString()}`);
}

export function getResearchPaper(id: number): Promise<ResearchPaperDetailResult> {
  return fetchApi(`/research/papers/${id}`);
}

/** 教研编辑抽屉可选项：本学科知识点 + 数学模型大类/模型。 */
export function getResearchTagOptions(subjectId: number): Promise<ResearchTagOptions> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi(`/research/questions/tag-options?${qs.toString()}`);
}

/** 手动创建空白试卷（教研）：标题/学科/学段必填，其余元数据可选。 */
export function createResearchPaper(body: {
  title: string;
  subjectId: number;
  gradeBand: 'primary' | 'junior' | 'senior';
  grade?: string;
  semester?: 'first' | 'second';
  year?: number;
  district?: string;
  examType?: string;
}): Promise<{ id: number; title: string }> {
  return fetchApi('/research/papers', { method: 'POST', body: JSON.stringify(body) });
}

/** 改试卷名称：只改 title；无实际变更时后端返回 1001。 */
export function renameResearchPaper(id: number, title: string): Promise<{ id: number; title: string }> {
  return fetchApi(`/research/papers/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) });
}

export function getResearchPaperDeletePreview(id: number): Promise<ResearchPaperDeletePreview> {
  return fetchApi(`/research/papers/${id}/delete-preview`);
}

export function deleteResearchPaper(id: number): Promise<ResearchPaperDeleteResult> {
  return fetchApi(`/research/papers/${id}`, { method: 'DELETE' });
}

/** 题目可编辑字段更正：题型 + 五字段 + 知识点/中考模型；confirmedSource 必须由调用方显式确认；无变更字段时后端返回 1001。 */
export interface ResearchQuestionUpdateBody {
  /** 补正管线误判的题型（如 short_answer 被识别成 true_false）。 */
  type?: string;
  answer?: string;
  content?: string;
  /** 不传 = 保持原值；显式 null = 清空选项（无选项题保持 null 不被重写）。 */
  options?: Array<{ label: string; text: string }> | null;
  explanation?: string;
  approach?: string;
  /** 私有资料（只属本题的补充语段）。不传 = 保持原值；null = 清空。 */
  materialText?: string | null;
  /** 1–3 个本学科知识点 id；不传 = 保持原值。 */
  knowledgePointIds?: number[];
  /** 中考模型（仅数学）；不传 = 保持原值；[] = 清空并锁定人工决定。 */
  modelTags?: Array<{ category: string; model: string }>;
  confirmedSource: true;
  note?: string;
}

export function updateResearchQuestion(
  id: number,
  body: ResearchQuestionUpdateBody,
): Promise<ResearchQuestionUpdateResult> {
  return fetchApi(`/research/questions/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
}

export interface ResearchPaperQuestionUpdateBody extends ResearchQuestionUpdateBody {
  /** 共享题保存方式：clone=本卷生成新题（默认）；update_original=原地更新原题（所有引用卷同步）。 */
  sharedEditMode?: 'clone' | 'update_original';
}

export interface ResearchPaperQuestionUpdateResult extends ResearchQuestionUpdateResult {
  /** 共享题=副本 id；独占题=原题 id */
  questionId: number;
  cloned: boolean;
}

/** 编辑本卷题目：共享题按 sharedEditMode 生成新题或更新原题，独占题原地更新。 */
export function updateResearchPaperQuestion(
  paperId: number,
  questionId: number,
  body: ResearchPaperQuestionUpdateBody,
): Promise<ResearchPaperQuestionUpdateResult> {
  return fetchApi(`/research/papers/${paperId}/questions/${questionId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export interface ForkResearchPaperQuestionResult {
  questionId: number;
  cloned: boolean;
}

/** 单题、幂等的纯克隆（共享资料保存前置）：共享题返回副本 id，非共享题原样返回 cloned=false。 */
export function forkResearchPaperQuestion(
  paperId: number,
  questionId: number,
): Promise<ForkResearchPaperQuestionResult> {
  return fetchApi(`/research/papers/${paperId}/questions/${questionId}/fork`, {
    method: 'POST',
  });
}

export interface ResearchQuestionCreateResult {
  questionId: number;
  questionNo: number;
}

export interface ResearchQuestionsReferenceResult {
  added: Array<{ questionId: number; questionNo: number }>;
  skipped: Array<{ questionId: number; reason: string }>;
}

export interface ResearchQuestionDeleteResult {
  paperId: number;
  questionId: number;
  deletedQuestion: boolean;
  retainedReason: 'shared' | 'referenced' | null;
  deletedImages: number;
}

/** 在试卷中新建一道题并挂入本卷。 */
export function createResearchQuestion(paperId: number, body: {
  questionNo: number;
  type: string;
  content: string;
  options?: Array<{ label: string; text: string }> | null;
  answer: string;
  explanation?: string;
  approach?: string;
  materialText?: string | null;
  knowledgePointIds?: number[];
  modelTags?: Array<{ category: string; model: string }>;
  confirmedSource: true;
  note?: string;
}): Promise<ResearchQuestionCreateResult> {
  return fetchApi(`/research/papers/${paperId}/questions`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** 引用其它试卷的题目加入本卷（不复制题目，只建本卷关联）。 */
export function referenceResearchQuestions(paperId: number, body: {
  questionIds: number[];
}): Promise<ResearchQuestionsReferenceResult> {
  return fetchApi(`/research/papers/${paperId}/questions/reference`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** 从本卷删除一道题；独占且无引用时后端会物理删除题目。 */
export function deleteResearchPaperQuestion(
  paperId: number,
  questionId: number,
): Promise<ResearchQuestionDeleteResult> {
  return fetchApi(`/research/papers/${paperId}/questions/${questionId}`, { method: 'DELETE' });
}

export interface ResearchMaterialUpdateResult {
  oldUrl: string;
  newUrl: string;
  note: string | null;
}

/**
 * 修改共享材料（外置文章文档）：server 走管线 edit_material_cli，
 * doc_key 变化时所有共享该材料的题目一并同步到新文档。
 */
export function updateResearchMaterial(body: {
  url: string;
  content: string;
  paperId: number;
  confirmedSource: true;
  note?: string;
}): Promise<ResearchMaterialUpdateResult> {
  return fetchApi('/research/materials', { method: 'PUT', body: JSON.stringify(body) });
}

/** multipart 上传：fetchApi 写死 Content-Type: application/json 会冲掉 boundary，必须走裸 fetch。 */
export async function uploadResearchImage(file: File, signal?: AbortSignal): Promise<{ fileId: number; url: string }> {
  const token = getAuthToken();
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${API_BASE}/research/images`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    // NOTE: do NOT set Content-Type - browser sets multipart boundary
    body: form,
    signal,
  });
  const json: ApiResponse<{ fileId: number; url: string }> = await res.json();
  return handleApiResponse(res, json, '/research/images');
}

/** 取消编辑时按 URL 清理未被引用的教研图片。 */
export function deleteResearchImages(urls: string[]): Promise<ResearchImageCleanupResult> {
  return fetchApi('/research/images', { method: 'DELETE', body: JSON.stringify({ urls }) });
}

export function gcResearchImages(olderThanHours = 24): Promise<ResearchImageGcResult> {
  return fetchApi('/research/images/gc', { method: 'POST', body: JSON.stringify({ olderThanHours }) });
}

export function listResearchAudit(params: {
  actorId?: number;
  action?:
    | 'paper.create'
    | 'paper.delete'
    | 'paper.update'
    | 'paper.question_add'
    | 'question.create'
    | 'question.delete'
    | 'question.update'
    | 'image.delete'
    | 'material.update';
  targetType?: 'paper' | 'question' | 'image' | 'material';
  targetId?: number;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}): Promise<ResearchAuditListResult> {
  const qs = new URLSearchParams();
  if (params.actorId !== undefined) qs.set('actorId', String(params.actorId));
  if (params.action) qs.set('action', params.action);
  if (params.targetType) qs.set('targetType', params.targetType);
  if (params.targetId !== undefined) qs.set('targetId', String(params.targetId));
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));
  return fetchApi(`/research/audit?${qs.toString()}`);
}

// --- Parent: messages ---
export interface ParentMessageItem { id: number; type: string; title: string; content: string; isRead: boolean; isBroadcast: boolean; createdAt: string; }
export function listMyMessages(): Promise<ParentMessageItem[]> { return fetchApi('/parent/messages'); }
export function getUnreadMessageCount(): Promise<number> { return fetchApi('/parent/messages/unread-count'); }
export function markMessageRead(id: number): Promise<null> { return fetchApi(`/parent/messages/${id}/read`, { method: 'PATCH' }); }

// --- Training（训练轨：错题练习 / 专项练习，P2 Task 1-3 端点） ---

export interface TrainingErrorBookEntry {
  errorBookId: number;
  questionId: number | null;
  questionText: string;
  type: string | null;
  /** questions.full_score；做题错题重练时作为满分（null 时前端按 10）。 */
  fullScore: number | null;
  level: number;
  createdAt: string;
  kpIds: number[];
  /** 选择题选项（JSON 数组：字符串选项或 {label,text}），非选择题/无选项为 null。 */
  options: unknown[] | null;
  /**
   * 题目来源（2026-11-08，Task 12 起后端返回）：`'freeform'` = 做题记录（自由提问）产生的题，
   * 前端据此显示「做题」标签；2026-11-14 起不再按来源禁选，改看 `answerable`。
   */
  source: string | null;
  /** 题目出处（questions.source：卷名或渠道串）；与上面的错题本渠道码 source 不同，2026-12-14 */
  questionSource?: string | null;
  /** 试卷题号；旧响应可能没有 → 可选 */
  questionNo?: number | null;
  /** 是否有标准答案（false = 纯图片题/标注失败）：false 时不可进错题练习。2026-11-14 */
  answerable: boolean;
}

export function getTrainingErrorBook(params: {
  subjectId: number;
  from?: string;
  to?: string;
  type?: string;
  kpId?: number;
}): Promise<TrainingErrorBookEntry[]> {
  const qs = new URLSearchParams();
  qs.set('subjectId', String(params.subjectId));
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.type) qs.set('type', params.type);
  if (params.kpId != null) qs.set('kpId', String(params.kpId));
  return fetchApi<TrainingErrorBookEntry[]>(`/training/error-book?${qs.toString()}`);
}

export function judgeTraining(payload: {
  questionId: number;
  subjectId: number;
  studentAnswer: string;
  source: 'targeted' | 'error_practice' | 'paper_practice';
  /**
   * 可选：本轮训练会话 id（乙类会话页收尾要拿它发分）。只用于后端累加
   * `training_sessions.judged_count` 审计留痕，不传也能判题。背单词的判题端点
   * **不接受**这个字段，别往 `judgeVocabularyWord` 上加。
   */
  sessionId?: number;
  /**
   * 作答历史（2026-11-01）：本轮专项练习的 UUID（`crypto.randomUUID()`），
   * 与 `sessionId` **不是**同一个东西——这里只用于把本题写入 `special_answer_records`
   * 供「练习记录」回放。不传则不记录（向后兼容）。
   */
  sessionUid?: string;
  title?: string;
  questionCount?: number;
  questionOrder?: number;
  /**
   * 单题重做 / 快速练习专用（2026-11-06）：只关闭错题本订正积分（`pointsAwarded=0`）。
   * 与作答记录无关——重做自 2026-12-14 起也带 `sessionUid` 写单题记录，
   * 本开关只负责压掉 `error_fix` 订正分。
   */
  suppressErrorFixPoints?: boolean;
  /** 本轮题单的 questionId 顺序快照（答题历史回放用）；重做不带。 */
  plannedQuestionIds?: number[];
  /** 本轮是否允许云端大模型判题（会话级，由前端同意弹窗决定）。 */
  judgeConsent?: JudgeConsentChoice;
}): Promise<JudgeResult> {
  return fetchApi<JudgeResult>('/training/judge', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface JudgeModeStatus {
  localAvailable: boolean;
  cloudConfigured: boolean;
  cloudModelKey: string | null;
  needsConsent: boolean;
  mode: 'local' | 'cloud' | 'self_assess';
}

export type JudgeConsentChoice = 'allowed' | 'denied';

export function getJudgeMode(
  subjectId: number,
  opts?: { forceProbe?: boolean },
): Promise<JudgeModeStatus> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  // 弹窗选择后强制重新探测本地：用户可能刚启动本地模型，不能被旧离线缓存挡住。
  if (opts?.forceProbe) qs.set('refresh', '1');
  return fetchApi<JudgeModeStatus>(`/training/judge-mode?${qs.toString()}`);
}

export function bumpTrainingErrorLevels(errorBookIds: number[]): Promise<void> {
  return fetchApi<void>('/training/bump-error-levels', {
    method: 'POST',
    body: JSON.stringify({ errorBookIds }),
  });
}

export function getTrainingHint(questionId: number): Promise<HintResult> {
  return fetchApi<HintResult>('/training/hint', {
    method: 'POST',
    body: JSON.stringify({ questionId }),
  });
}

// --- Training: explanations（判题解析缓存化，2026-09-08） ---

/** 批量拉思路/解析（末题后结果页用）：ids 逗号分隔；**只读库**——有就给、没有给 null，
 *  不等待在途生成、不触发新生成（2026-11-28）。返回键为 questionId 的映射。 */
export function getTrainingExplanations(ids: number[]): Promise<{
  explanations: Record<number, string | null>;
  approaches: Record<number, string | null>;
}> {
  const qs = new URLSearchParams({ ids: ids.join(',') });
  return fetchApi<{
    explanations: Record<number, string | null>;
    approaches: Record<number, string | null>;
  }>(`/training/questions/explanations?${qs.toString()}`);
}

export type ExplanationModelMode = 'local' | 'cloud';
export type ExplanationStreamEvent =
  | { type: 'meta'; mode: ExplanationModelMode; modelKey: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'content'; delta: string }
  | { type: 'done'; questionId: number; explanation: string; approach: string | null }
  | { type: 'error'; code: 'local_unavailable' | 'cloud_unavailable' | 'generation_interrupted'; message: string };

/** 训练题按需流式解析：POST SSE，消费 meta/reasoning/content/done/error 事件。
 *  SSE 头之前的 JSON 错误（400/404/409/429）带 status 抛出，不吞。 */
export async function* streamTrainingExplanation(
  questionId: number, mode: ExplanationModelMode, signal?: AbortSignal,
): AsyncIterable<ExplanationStreamEvent> {
  const token = getAuthToken() ?? '';
  const res = await fetch(`${API_BASE}/training/questions/${questionId}/explanation/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ mode }),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw Object.assign(new Error(body?.message ?? '解析生成失败，请重试'), { status: res.status });
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith('data: ')) continue;
      try { yield JSON.parse(line.slice(6)) as ExplanationStreamEvent; } catch { /* skip malformed */ }
    }
  }
  buffer += decoder.decode();
  const tail = buffer.trim();
  if (tail.startsWith('data: ')) {
    try { yield JSON.parse(tail.slice(6)) as ExplanationStreamEvent; } catch { /* skip */ }
  }
}

/** 主观题学生自评（self_assess 模式）：incorrect 入错题本 / correct 清零。 */
export function selfAssessTraining(payload: {
  questionId: number;
  subjectId: number;
  assessment: 'correct' | 'incorrect';
  source: 'targeted' | 'error_practice' | 'paper_practice' | 'exam';
  sourceRefId?: number;
  /** 专项练习本轮会话 uid（2026-11-26）：自评后据此把作答历史的 `is_correct` 从 NULL 补成最终结果。 */
  sessionUid?: string;
  /** 单题重做 / 精选题单：不发错题订正积分（与作答记录无关，见 `judgeTraining` 同名参数）。 */
  suppressErrorFixPoints?: boolean;
  /** 分段练习判题失败题（从未落库）自评时补带的原作答与卷内题号。 */
  studentAnswer?: string;
  questionOrder?: number;
}): Promise<{ errorBookId?: number }> {
  return fetchApi<{ errorBookId?: number }>('/training/self-assess', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 课堂练习主观题自评：补写 practice_results + 留痕 + 错题本写入/清零。 */
export function selfAssessPractice(payload: {
  cardId: number;
  lessonId: number;
  subjectId: number;
  questionN: string;
  questionText: string;
  questionId: number | null;
  studentAnswer: string;
  assessment: 'correct' | 'incorrect';
}): Promise<void> {
  return fetchApi<void>('/practice/self-assess', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Training: targeted practice（专项练习，Task 8 端点） ---

export interface TrainingKnowledgePoint {
  id: number;
  name: string;
  parentKpId: number | null;
  gradeBand: string;
  /** 该考点全局可抽题数（与抽题谓词同源）；0 = 前端置灰不可选 */
  questionCount: number;
}

/** 专项练习 KP 树：后端平铺透传（parentKpId 为 null 是一级），树形组装放前端。 */
export function getKnowledgePoints(subjectId: number): Promise<TrainingKnowledgePoint[]> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi<TrainingKnowledgePoint[]>(`/training/knowledge-points?${qs.toString()}`);
}

/** 模型微专题（白名单）；questionCount 是该生可练数。 */
export interface TrainingModelSpecial {
  category: string;
  categoryName: string;
  model: string;
  modelName: string;
  questionCount: number;
}

export function getModelSpecials(
  subjectId: number,
): Promise<{ specials: TrainingModelSpecial[] }> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi<{ specials: TrainingModelSpecial[] }>(
    `/training/model-specials?${qs.toString()}`,
  );
}

/** 试卷学期口径：后端只认 first | second（同时给 grade 才按此过滤）。 */
export type TrainingSemester = 'first' | 'second';

/** 试卷题号的考试阶段；值直接沿用 exam_papers.exam_type。 */
export type TrainingPaperExamType = '全部' | '期中' | '期末' | '模拟一' | '模拟二' | '零模';

/** 该生有试卷的「年级 + 学期 + 考试阶段」组合；typicalQuestionCount 为可练题号数。 */
export interface TrainingPaperPositionOption {
  grade: string;
  semester: TrainingSemester;
  examType: TrainingPaperExamType;
  paperCount: number;
  typicalQuestionCount: number;
}

/** 单个题号的抽题池统计：total = 可练总数，wrongCount = 错题数，untriedCount = 未做数。 */
export interface TrainingPaperPosition {
  questionNo: number;
  total: number;
  wrongCount: number;
  untriedCount: number;
}

export interface TrainingPaperPositionsResult {
  options: TrainingPaperPositionOption[];
  grade: string | null;
  semester: TrainingSemester | null;
  examType: TrainingPaperExamType | null;
  typicalQuestionCount: number | null;
  positions: TrainingPaperPosition[];
}

/** 试卷题号选项；带 grade+semester 时同时返回题号清单。 */
export function getPaperPositions(
  subjectId: number,
  grade?: string,
  semester?: TrainingSemester,
  examType?: TrainingPaperExamType,
): Promise<TrainingPaperPositionsResult> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  if (grade && semester) {
    qs.set('grade', grade);
    qs.set('semester', semester);
    if (examType) qs.set('examType', examType);
  }
  return fetchApi<TrainingPaperPositionsResult>(
    `/training/paper-positions?${qs.toString()}`,
  );
}

/** 按题型专项的可勾选试卷。 */
export interface TrainingPaperTypePaper {
  id: number;
  title: string;
  grade: string;
  semester: TrainingSemester;
  year: number;
  examType: TrainingPaperExamType;
  district: string | null;
  /** 该卷满足条件的去重可练题数（已排除隐藏/无答案）。 */
  availableCount: number;
}

export function getPaperTypePapers(
  subjectId: number,
): Promise<{ papers: TrainingPaperTypePaper[] }> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi<{ papers: TrainingPaperTypePaper[] }>(
    `/training/paper-types/options?${qs.toString()}`,
  );
}

/** 指定试卷集合下各题型可练数；counts 缺失的题型按 0 处理。 */
export function getPaperTypeCounts(
  subjectId: number,
  paperIds: number[],
): Promise<{ counts: Record<string, number>; total: number }> {
  const qs = new URLSearchParams({
    subjectId: String(subjectId),
    paperIds: paperIds.join(','),
  });
  return fetchApi<{ counts: Record<string, number>; total: number }>(
    `/training/paper-types/counts?${qs.toString()}`,
  );
}

/** 按题型专项开练：服务端返回整条题单；sessionId 可为 null（不发分）。 */
export function startPaperTypePractice(payload: {
  subjectId: number;
  paperIds: number[];
  types: string[];
}): Promise<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }> {
  return fetchApi<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }>(
    '/training/paper-types/start',
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

/** 语文按板块：指定卷集合下各板块可练数；counts 缺失板块按 0。 */
export function getPaperSectionCounts(
  subjectId: number,
  paperIds: number[],
): Promise<{ counts: Record<string, number>; total: number }> {
  const qs = new URLSearchParams({
    subjectId: String(subjectId),
    paperIds: paperIds.join(','),
  });
  return fetchApi<{ counts: Record<string, number>; total: number }>(
    `/training/paper-sections/counts?${qs.toString()}`,
  );
}

/** 语文按板块开练：服务端返回整条题单；sessionId 可为 null。 */
export function startPaperSectionPractice(payload: {
  subjectId: number;
  paperIds: number[];
  blocks: string[];
}): Promise<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }> {
  return fetchApi<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }>(
    '/training/paper-sections/start',
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

/** 专项练习题单条目：白名单序列化（无 answer/explanation），options 为 JSON 数组（字符串选项）。 */
export interface TargetedPracticeQuestion {
  questionId: number;
  text: string;
  type: string;
  options: unknown[] | null;
  /** 同节共享材料（语文阅读/文段题）；数学题通常 null */
  materialText: string | null;
  /** 文章文档（Markdown）地址；无文章为 null */
  materialUrl: string | null;
  /** 小问序号（0=非小问）；旧交接体可能没有 → 可选 */
  subNo?: number;
  /** 材料位置：'before'=题干上方；null/缺省=题干下方 */
  materialPosition?: string | null;
  /** 题目来源（questions.source）；旧交接体可能没有 → 可选 */
  source?: string | null;
  /** 该题在原试卷中的题号（paper_questions.question_no）；旧交接体/无卷关联可能没有 → 可选 */
  questionNo?: number | null;
}

/**
 * 专项练习开练入参（三种抽题口径，互斥）：
 * - 知识点（含语文/英语等既有专项）：`kpId`；
 * - 中考模型微专题：`category` + `model`，题型恒为不限（`type: null`）。
 * - 试卷题号：`grade` + `semester` + `examType` + `paperQuestionNo`，题型恒为不限。
 */
export type StartTargetedPayload =
  | {
      subjectId: number;
      kpId: number;
      category?: never;
      model?: never;
      grade?: never;
      semester?: never;
      examType?: never;
      paperQuestionNo?: never;
      type: string | null;
      count: number;
    }
  | {
      subjectId: number;
      kpId?: never;
      category: string;
      model: string;
      grade?: never;
      semester?: never;
      examType?: never;
      paperQuestionNo?: never;
      type: null;
      count: number;
    }
  | {
      subjectId: number;
      kpId?: never;
      category?: never;
      model?: never;
      grade: string;
      semester: TrainingSemester;
      examType: TrainingPaperExamType;
      paperQuestionNo: number;
      type: null;
      count: number;
    };

/** 专项练习开练：type 为 null 表示不限题型；抽不到题返回空数组（前端判空提示）。 */
export function startTargetedPractice(payload: StartTargetedPayload): Promise<{
  questions: TargetedPracticeQuestion[];
  /**
   * 训练会话 id，run 页收尾时拿它调 `completeTrainingSession` 发分（乙类唯一的发分入口）。
   * **可能是 null**（计划一 Task 12：会话 INSERT 未包住、DB 故障时降级为 null）——此时
   * 学习照走，只是不发分：run 页跳过 `complete`、不弹任何积分反馈、也不报错。
   */
  sessionId: number | null;
}> {
  return fetchApi<{
    questions: TargetedPracticeQuestion[];
    sessionId: number | null;
  }>('/training/targeted/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 打印带答案：单题的答案 + 思路 + 解析（`answer` 恒为字符串；思路/解析没有为 null）。 */
export interface TargetedAnswer {
  questionId: number;
  answer: string;
  approach?: string | null;
  explanation?: string | null;
}

/**
 * 打印带答案：按题号批量取「答案 + 思路 + 解析」（仅打印预览勾选「带答案」时调用）。
 * 与开练接口分离：作答过程中不提前下发答案。
 */
export async function fetchTargetedAnswers(
  questionIds: number[],
): Promise<TargetedAnswer[]> {
  const ids = [...new Set(questionIds.filter((x) => Number.isInteger(x) && x > 0))];
  const answers: TargetedAnswer[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const res = await fetchApi<{ answers: TargetedAnswer[] }>('/training/targeted/answers', {
      method: 'POST',
      body: JSON.stringify({ questionIds: chunk }),
    });
    answers.push(...res.answers);
  }
  return answers;
}

// --- 专项训练「不再展示」清单（2026-09-04） ---

/** 不再展示清单条目：题面预览（80 字截断）+ 首个 primary kp 名 + 标记时间。 */
export interface HiddenQuestion {
  questionId: number;
  questionText: string;
  type: string;
  kpName: string | null;
  markedAt: string;
}

/** 标记某题不再展示（幂等：重复标记不报错）。 */
export function markTrainingHidden(payload: {
  questionId: number;
  subjectId: number;
}): Promise<void> {
  return fetchApi<void>('/training/hidden/mark', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 拉取不再展示清单（按标记时间倒序）。 */
export function listTrainingHidden(subjectId: number): Promise<HiddenQuestion[]> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi<HiddenQuestion[]>(`/training/hidden?${qs.toString()}`);
}

/** 撤销单条标记。 */
export function unmarkTrainingHidden(questionId: number): Promise<void> {
  return fetchApi<void>(`/training/hidden/${questionId}`, { method: 'DELETE' });
}

/** 全部重置：清空该生所有不再展示标记。 */
export function unmarkAllTrainingHidden(): Promise<void> {
  return fetchApi<void>('/training/hidden', { method: 'DELETE' });
}

// --- Training: remediation set（错题补偿套题 / 相似题专项，2026-09-21） ---

export interface RemediationGenerateResult {
  setId: number;
  groupsCreated: number;
  itemsCreated: number;
  skippedNoKp: number;
  aiPendingCount: number;
}

export function generateRemediationSet(payload: {
  source: 'exam' | 'targeted';
  sessionId: number;
  wrongQuestionIds?: number[];
}): Promise<RemediationGenerateResult> {
  return fetchApi<RemediationGenerateResult>('/training/remediation/generate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface RemediationOverview {
  active: boolean;
  setId: number | null;
  groupCount: number;
  itemCount: number;
  correctCount: number;
}

export function getRemediationOverview(): Promise<RemediationOverview> {
  return fetchApi<RemediationOverview>('/training/remediation/me');
}

export interface RemediationQuestion {
  questionId: number;
  text: string;
  type: string;
  options: Array<{ label: string; text: string }> | null;
  /** 题目出处（questions.source），2026-12-14 */
  source?: string | null;
  questionNo?: number | null;
}

export interface RemediationQuestionsResult {
  questions: RemediationQuestion[];
  itemCount: number;
  correctCount: number;
}

export function getRemediationQuestions(): Promise<RemediationQuestionsResult> {
  return fetchApi<RemediationQuestionsResult>('/training/remediation/questions');
}

export interface RemediationAnswerResult {
  isCorrect: boolean | null;
  method: string;
  errorType: string | null;
  analysis?: string | null;
  needsSelfAssessment: boolean;
  referenceAnswer: string | null;
  explanation: string | null;
  points: {
    pointsAwarded: number;
    balance: number;
    totalEarned: number;
    levelUp: { from: { code: string; name: string }; to: { code: string; name: string } } | null;
    reason?: string;
  } | null;
  setCompleted: boolean;
  remainingCount: number;
}

export function submitRemediationAnswer(payload: {
  questionId: number;
  studentAnswer: string;
  judgeConsent?: JudgeConsentChoice;
}): Promise<RemediationAnswerResult> {
  return fetchApi<RemediationAnswerResult>('/training/remediation/answers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function selfAssessRemediation(payload: {
  questionId: number;
  assessment: 'correct' | 'incorrect';
}): Promise<RemediationAnswerResult> {
  return fetchApi<RemediationAnswerResult>('/training/remediation/self-assess', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Training: variations（错题升级变式，PRD §7.10 接线，2026-10-11） ---

export interface TrainingVariationItem {
  variationId: number;
  questionId: number;
  errorBookId: number;
  text: string;
  type: string;
  options: Array<{ label: string; text: string }> | null;
  difficulty: number;
  /** 题目出处（questions.source），2026-12-14 */
  source?: string | null;
  questionNo?: number | null;
}

export function getTrainingVariations(params?: { errorBookId?: number }): Promise<{
  variations: TrainingVariationItem[];
}> {
  const qs = params?.errorBookId != null ? `?errorBookId=${params.errorBookId}` : '';
  return fetchApi<{ variations: TrainingVariationItem[] }>(`/training/variations/me${qs}`);
}

/**
 * 判题结果（RunnerJudgeOutcome 的结构超集）。
 * **无 points 字段**：变式是纯加练、不发分（2026-10-11 用户裁决，与 RemediationAnswerResult 的差异点）；
 * 也无 setCompleted（变式无「套」概念，完成 = pending 清空）。
 */
export interface VariationAnswerResult {
  isCorrect: boolean | null;
  method: string;
  errorType: string | null;
  analysis?: string | null;
  needsSelfAssessment: boolean;
  referenceAnswer: string | null;
  explanation: string | null;
  remainingCount: number;
}

export function submitVariationAnswer(payload: {
  questionId: number;
  studentAnswer: string;
  judgeConsent?: JudgeConsentChoice;
}): Promise<VariationAnswerResult> {
  return fetchApi<VariationAnswerResult>('/training/variations/answers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function selfAssessVariation(payload: {
  questionId: number;
  assessment: 'correct' | 'incorrect';
}): Promise<VariationAnswerResult> {
  return fetchApi<VariationAnswerResult>('/training/variations/self-assess', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Training · 语文古诗文默写（2026-09-13） ---

export interface DictationPassageItem {
  passageId: number;
  workTitle: string;
  /** 七/八/九年级；null = 内容缺年级，只按册次展示。 */
  grade: string | null;
  semester: string;
}

export interface DictationPassageContentItem {
  passageId: number;
  workTitle: string;
  author: string;
  dynasty: string;
  body: string;
}

export function fetchDictationPassageContents(
  passageIds: number[],
): Promise<{ passages: DictationPassageContentItem[] }> {
  const query = encodeURIComponent(passageIds.join(','));
  return fetchApi<{ passages: DictationPassageContentItem[] }>(
    `/training/dictation/passages/content?passageIds=${query}`,
  );
}

export interface DictationQuestionItem {
  passageId: number;
  prompt: string;
  workTitle: string;
  semester: string;
}

export type DictationDiffOp =
  | { type: 'equal'; text: string }
  | { type: 'wrong'; expected: string; actual: string }
  | { type: 'missing'; text: string }
  | { type: 'extra'; text: string };

export interface DictationJudgeResult {
  passageId: number;
  isCorrect: boolean;
  fields: { author: { match: boolean }; dynasty: { match: boolean }; body: { match: boolean } };
  bodyDiff: DictationDiffOp[];
  reference: { author: string; dynasty: string; body: string };
  /** 判题接口恒为 null——错因已与判题解耦，改由 fetchDictationFeedback 单独取。 */
  feedback: string | null;
  /** true=判错且错因待补（应另调 fetchDictationFeedback）；答对恒 false。 */
  feedbackPending: boolean;
  /**
   * 本次实际入账的积分（甲类，整篇按 genre 档发一次）。**`0 = 本次没加`**：判错 /
   * 幂等命中（`duplicate`，本次未入账）/ `daily_limit` / `no_rule` / `tier_inactive` /
   * `genre_unset` / 发分失败。只有 `> 0` 才弹「+N 分」轻反馈。
   */
  pointsAwarded: number;
  /** 未发分原因，**缺省 = 静默**；`duplicate` 刻意不在枚举内，一律按 0 静默。 */
  awardReason?: PointsAwardReason;
}

export function fetchDictationPassages(): Promise<{ passages: DictationPassageItem[] }> {
  return fetchApi<{ passages: DictationPassageItem[] }>('/training/dictation/passages');
}

export function startDictation(payload: {
  grade?: string | null;
  semester: string | null;
  passageIds: number[] | null;
  count: number;
}): Promise<{ questions: DictationQuestionItem[] }> {
  return fetchApi<{ questions: DictationQuestionItem[] }>('/training/dictation/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- 语文专项手写输入：手写图 → 大模型转写（2026-10-08，正式学生端点） ---

export interface HandwritingTranscribeResult {
  text: string;
  modelKey: string;
  elapsedMs: number;
}

export function transcribeHandwriting(image: string): Promise<HandwritingTranscribeResult> {
  return fetchApi<HandwritingTranscribeResult>('/ai/handwriting/transcribe', {
    method: 'POST',
    body: JSON.stringify({ image }),
  });
}

export function judgeDictation(payload: {
  passageId: number;
  author: string;
  dynasty: string;
  body: string;
  /** 作答历史（2026-11-01）：见 judgeTraining 的同名字段说明。 */
  sessionUid?: string;
  title?: string;
  questionCount?: number;
  questionOrder?: number;
}): Promise<DictationJudgeResult> {
  return fetchApi<DictationJudgeResult>('/training/dictation/judge', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 错因文案（LLM，可选）：与判题解耦，判错后单独取；失败回 feedback=null。 */
export function fetchDictationFeedback(payload: {
  passageId: number;
  author: string;
  dynasty: string;
  body: string;
}): Promise<{ feedback: string | null }> {
  return fetchApi<{ feedback: string | null }>('/training/dictation/feedback', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Training · 语文古诗文解释（翻译）专项（2026-09-16） ---
//
// 三行对译 + **逐句判题**：
//   start 一次给全「原文 + 该句有哪些关键字词」（不含释义/译文——那是答案）
//   judge 判**一句**，回来才有标准释义/标准译文
//   fullTranslation 只在最后一句判完时下发

export interface InterpretationPassageItem {
  passageId: number;
  workTitle: string;
  /** 七/八/九年级；null = 内容缺年级，只按册次展示。 */
  grade: string | null;
  semester: string;
}

/**
 * 一个关键字词。**两个形式**（别合并）：
 *   `term`  原样带注音（`谪（zhé）守`）——展示用，学生要看得见读音
 *   `plain` 去注音（`谪守`）——在原文里高亮定位用；正文没有注音，用 term 去找永远找不到
 */
export interface InterpretationTermItem {
  term: string;
  plain: string;
}

export interface InterpretationSentenceItem {
  index: number;
  /** 该句原文 */
  text: string;
  /** 该句的关键字词（只有词名，没有释义） */
  terms: InterpretationTermItem[];
}

export interface InterpretationPassageDetail {
  passageId: number;
  workTitle: string;
  semester: string;
  sentences: InterpretationSentenceItem[];
}

/** 判定方式。`undetermined` 时 `correct` 为 `null`（模型没判出来 → 前端显示「未判定」）。 */
export type InterpretationMethod = 'exact' | 'ai' | 'unanswered' | 'undetermined';

export interface InterpretationTermResultItem {
  term: string;
  correct: boolean | null;
  method: InterpretationMethod;
  /** 标准释义 */
  standard: string;
  comment: string | null;
}

export interface InterpretationSentenceResultItem {
  correct: boolean | null;
  method: InterpretationMethod;
  /** 标准译文 */
  standard: string;
  comment: string | null;
}

export interface InterpretationJudgeResult {
  passageId: number;
  sentenceIndex: number;
  allCorrect: boolean;
  terms: InterpretationTermResultItem[];
  sentence: InterpretationSentenceResultItem;
  /** **仅当被判的是最后一句时**非 null——整篇译文提前下发等于泄题。 */
  fullTranslation: string | null;
  /**
   * 本次实际入账的积分（甲类，整篇最后一句判完才发一次）。**中间句恒为 0 且无 reason
   * → 必须静默**；`> 0` 才弹「+N 分」。其余 0 分来源同 `DictationJudgeResult`。
   */
  pointsAwarded: number;
  /** 未发分原因，**缺省 = 静默**；`duplicate` 刻意不在枚举内，一律按 0 静默。 */
  awardReason?: PointsAwardReason;
}

export function fetchInterpretationPassages(): Promise<{ passages: InterpretationPassageItem[] }> {
  return fetchApi<{ passages: InterpretationPassageItem[] }>('/training/interpretation/passages');
}

export function startInterpretation(payload: {
  grade?: string | null;
  semester: string | null;
  passageIds: number[] | null;
  count: number;
}): Promise<{ passages: InterpretationPassageDetail[] }> {
  return fetchApi<{ passages: InterpretationPassageDetail[] }>('/training/interpretation/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 判**一句**（该句的字词 + 整句翻译）。模型不可用时相关项回 correct=null + method=undetermined。 */
export function judgeInterpretation(payload: {
  passageId: number;
  sentenceIndex: number;
  terms: Array<{ term: string; answer: string }>;
  translation: string;
  /** 作答历史（2026-11-01）：见 judgeTraining 的同名字段说明。 */
  sessionUid?: string;
  title?: string;
  questionCount?: number;
  questionOrder?: number;
}): Promise<InterpretationJudgeResult> {
  return fetchApi<InterpretationJudgeResult>('/training/interpretation/judge', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Training · 语文古诗文「含义」专项（2026-09-17） ---
//
// 与解释专项的关键差别：`MeaningMethod` **没有 `exact`** —— 本专项不做归一化全等短路，
// 判题一律交给 LLM。另一个差别是 `sentence.answerable`：没有标准含义的句子只显示、不出题。

export interface MeaningTermItem { term: string; plain: string }

export interface MeaningSentenceItem {
  index: number;
  text: string;
  terms: MeaningTermItem[];
  /** false = 无标准含义，只在顶部原文条里显示，不进作答队列 */
  answerable: boolean;
}

export interface MeaningPassageItem {
  passageId: number;
  workTitle: string;
  /** 七/八/九年级；null = 内容缺年级，只按册次展示。 */
  grade: string | null;
  semester: string;
}

export interface MeaningPassageDetail {
  passageId: number;
  workTitle: string;
  grade: string | null;
  semester: string;
  sentences: MeaningSentenceItem[];
}

/** 判定方式。**没有 `exact`**（理解性作答不做字符串全等短路）。 */
export type MeaningMethod = 'ai' | 'unanswered' | 'undetermined';

export interface MeaningPartResult {
  correct: boolean | null;
  method: MeaningMethod;
  standard: string;
  comment: string | null;
}

export interface MeaningTermResultItem {
  term: string;
  correct: boolean | null;
  method: MeaningMethod;
  standard: string;
  comment: string | null;
}

export interface MeaningJudgeResult {
  passageId: number;
  sentenceIndex: number;
  allCorrect: boolean;
  terms: MeaningTermResultItem[];
  meaning: MeaningPartResult;
  emotion: MeaningPartResult;
  /**
   * 本次实际入账的积分（甲类，整篇最后一句判完才发一次）。**中间句恒为 0 且无 reason
   * → 必须静默**；`> 0` 才弹「+N 分」。其余 0 分来源同 `DictationJudgeResult`。
   */
  pointsAwarded: number;
  /** 未发分原因，**缺省 = 静默**；`duplicate` 刻意不在枚举内，一律按 0 静默。 */
  awardReason?: PointsAwardReason;
}

export function fetchMeaningPassages(): Promise<{ passages: MeaningPassageItem[] }> {
  return fetchApi<{ passages: MeaningPassageItem[] }>('/training/meaning/passages');
}

export function startMeaning(payload: {
  grade?: string | null;
  semester: string | null;
  passageIds: number[] | null;
  count: number;
}): Promise<{ passages: MeaningPassageDetail[] }> {
  return fetchApi<{ passages: MeaningPassageDetail[] }>('/training/meaning/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 判**一句**（该句的字词 + 深层含义 + 作者情感）。模型不可用时相关项回 correct=null。 */
export function judgeMeaning(payload: {
  passageId: number;
  sentenceIndex: number;
  terms: Array<{ term: string; answer: string }>;
  meaning: string;
  emotion: string;
  /** 作答历史（2026-11-01）：见 judgeTraining 的同名字段说明。 */
  sessionUid?: string;
  title?: string;
  questionCount?: number;
  questionOrder?: number;
}): Promise<MeaningJudgeResult> {
  return fetchApi<MeaningJudgeResult>('/training/meaning/judge', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Training · 英语背单词（2026-09-16） ---
//
// 独立子系统（不挂 questions、不进错题本、不参与主线清零门禁）。
// 字段与后端 modules/training/dto/vocabulary.dto.ts 一一对应，改一边要同步另一边。

/** 词库范围档位。存储是四层（小学/初中/高中必修/高中选择性必修），页面只暴露这三档。 */
export type VocabularyLevelPool = 'junior' | 'senior' | 'all';

/** 出题顺序。`letter` = 按 `letter` 指定字母开头的词，按字母序出。 */
export type VocabularyOrder = 'random' | 'alpha' | 'alpha_desc' | 'letter';

/**
 * 出题方向。`random` = 逐题随机（熟词僻义题恒为英→中，方向选择对它无效）；
 * `ph2en` = 看音标写单词（题面是音标，答案是英文单词）。
 */
export type VocabularyDirection = 'en2cn' | 'cn2en' | 'random' | 'ph2en';

/**
 * 题面类型（`random` 已在服务端落定）：`en2cn` 给单词问中文，`cn2en` 给中文问单词，
 * `ph2en` 给音标问单词。
 */
export type VocabularyPromptKind = 'en2cn' | 'cn2en' | 'ph2en';

/**
 * 判定结论五档。
 * - `off_target`：**答成常见义**——学生答的没错，只是没答到本题考的僻义。不计错。
 * - `unanswered`：学生点了「不认识」。不计错。
 * - `undetermined`：判题模型失败。不计错，也不算对。
 */
export type VocabularyVerdict = 'correct' | 'off_target' | 'wrong' | 'unanswered' | 'undetermined';

export type VocabularyJudgeMethod = 'exact' | 'ai';

/** 逐字符差异（答案是英文单词的方向答错时给：中→英、看音标写单词），供高亮「你差在哪」。 */
export type VocabularyCharDiffOp =
  | { type: 'equal'; text: string }
  | { type: 'wrong'; actual: string; expected: string };

export interface VocabularyPoolOption {
  key: VocabularyLevelPool;
  label: string;
  count: number;
}

export interface VocabularyOptions {
  pools: VocabularyPoolOption[];
  /** 今日已背（答对/答错/不认识/判题失败都算「见过」） */
  todayAnswered: number;
  counts: {
    notLearned: number;
    myWrong: number;
    commonWrong: number;
    extended: number;
  };
}

export interface VocabularyQuestionItem {
  wordId: number;
  senseIndex: number;
  promptKind: VocabularyPromptKind;
  /** 题面。`en2cn` 是英文单词；`cn2en` 是中文释义；`ph2en` 是音标 */
  prompt: string;
  /** **`cn2en` 与 `ph2en` 下恒为 null**（前者给了等于提示答案，后者的音标已经在 `prompt` 里） */
  phonetic: string | null;
  /** 锁定僻义的搭配（如 `address the problem`）；`cn2en` / `ph2en` 下恒为 null */
  context: string | null;
  /** 熟词僻义题（题面会给「熟词僻义」标记） */
  isExtendedSense: boolean;
  /**
   * 是否有词根族可展开。**必须 `promptKind === 'en2cn' && hasFamily` 才渲染「+」号**——
   * 族树里必然包含单词本身，答案是英文单词的题（中→英、看音标写单词）点开就等于直接看答案。
   */
  hasFamily: boolean;
}

export interface VocabularyStartResult {
  questions: VocabularyQuestionItem[];
  /** 抽题池命中数。为 0 时 questions 为空（提示「当前筛选下没有词」） */
  poolSize: number;
  /**
   * 训练会话 id，run 页收尾时拿它调 `completeTrainingSession` 发分（乙类唯一的发分入口）。
   * **可能是 null**（计划一 Task 12：会话 INSERT 未包住、DB 故障时降级为 null）——此时
   * 学习照走，只是不发分：run 页跳过 `complete`、不弹任何积分反馈、也不报错。
   */
  sessionId: number | null;
}

export interface VocabularyStandardMeaning {
  pos: string;
  gloss: string;
  extended: boolean;
  context?: string;
}

export interface VocabularyJudgeResult {
  wordId: number;
  senseIndex: number;
  verdict: VocabularyVerdict;
  method: VocabularyJudgeMethod;
  standard: {
    word: string;
    phonetic: string | null;
    /** 该词全部义项（判完就该让学生看见） */
    meanings: VocabularyStandardMeaning[];
    /** 本题考的那一个义项 */
    target: { pos: string; gloss: string; extended: boolean; context?: string };
  };
  spellingDiff: VocabularyCharDiffOp[] | null;
  /** 判错/未答到考点时的提示（模型给；程序判错时为 null） */
  comment: string | null;
  familyAvailable: boolean;
  progress: { learned: boolean; wrongCount: number };
}

export interface VocabularyAffix {
  type: 'prefix' | 'suffix';
  code: string;
  gloss: string;
  posHint?: string;
}

export interface WordFamilyMember {
  word: string;
  phonetic: string | null;
  gloss: string;
  pos: string;
  affixes: VocabularyAffix[];
  isHead: boolean;
  level: string;
}

export interface WordFamilyResult {
  root: { word: string; phonetic: string | null; gloss: string };
  members: WordFamilyMember[];
}

export function fetchVocabularyOptions(): Promise<VocabularyOptions> {
  return fetchApi<VocabularyOptions>('/training/vocabulary/options');
}

export function startVocabulary(payload: {
  levelPool: VocabularyLevelPool;
  count: number;
  order: VocabularyOrder;
  /** 仅 order='letter' 时给，单字母 a-z */
  letter?: string | null;
  direction: VocabularyDirection;
  onlyNotLearned?: boolean;
  onlyMyWrong?: boolean;
  onlyCommonWrong?: boolean;
  onlyExtendedSense?: boolean;
}): Promise<VocabularyStartResult> {
  return fetchApi<VocabularyStartResult>('/training/vocabulary/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * 判一个词。服务端中→英是纯程序比对、英→中先程序短路再可能调模型，
 * 所以耗时不固定——前端**不要等它**：提交即翻下一个词，判定回来再写进累积清单。
 */
export function judgeVocabularyWord(payload: {
  wordId: number;
  senseIndex: number;
  promptKind: VocabularyPromptKind;
  answer: string;
  /** 作答历史（2026-11-01）：见 judgeTraining 的同名字段说明。 */
  sessionUid?: string;
  title?: string;
  questionCount?: number;
  questionOrder?: number;
  /** 本题来自错词池：答对时服务端把该词移出错词池（只清错次，不删背过记录）。 */
  fromWrongPool?: boolean;
}): Promise<VocabularyJudgeResult> {
  return fetchApi<VocabularyJudgeResult>('/training/vocabulary/judge', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 「移除易错标记」：只清该学生自己的错次，不动 learned、不动全平台统计。 */
export function clearVocabularyWordProgress(wordId: number): Promise<{ ok: boolean }> {
  return fetchApi<{ ok: boolean }>('/training/vocabulary/progress/clear', {
    method: 'POST',
    body: JSON.stringify({ wordId }),
  });
}

/** 词根族（点「+」号懒加载）。没有族的词后端回 404，调用方按「无族」处理。 */
export function fetchWordFamily(wordId: number): Promise<WordFamilyResult> {
  return fetchApi<WordFamilyResult>(`/training/vocabulary/words/${wordId}/family`);
}

// --- Exams（考试模块：试卷列表 / 会话生命周期 / 结果，字段以后端 exams 白名单序列化为准） ---

export interface ExamPaper {
  id: number;
  title: string;
  year: number | null;
  district: string | null;
  examType: string | null;
  gradeBand: string | null;
  questionCount: number;
}

/** 选择题选项为 JSON 数组（字符串选项或 {label,text} 对象选项），非选择题为 null。 */
export type ExamQuestionOptions = Array<{ label: string; text: string }> | string[] | null;

export interface ExamQuestion {
  questionId: number;
  questionNo: number;
  /** 小问序号（0=非小问）；旧响应可能没有 → 可选 */
  subNo?: number;
  text: string;
  type: string;
  options: ExamQuestionOptions;
  /** 同节共享材料（语文阅读/文段题）；数学卷为 null */
  materialText: string | null;
  /** 文章文档（Markdown）地址；无文章为 null */
  materialUrl: string | null;
  /** 材料位置：'before'=题干上方；null=题干下方 */
  materialPosition?: string | null;
  /** 题目出处（questions.source，原卷名或渠道串；混编试卷打印每题题源用，2026-12-27） */
  source?: string | null;
  /** 是否有标准答案（仅试卷详情下发；false = 不计分） */
  hasAnswer?: boolean;
}

/** 试卷详情：题目元数据 + 推荐时长（不含 answer/explanation，防答案泄露）。 */
export interface ExamPaperDetail {
  id: number;
  title: string;
  /** 试卷真实学科；旧响应缺失时前端回退 query subjectId。 */
  subjectId?: number;
  durationMinutes: number;
  questions: ExamQuestion[];
}

/** 考试范围：整卷 / 选题。 */
export type ExamScope = 'full' | 'selected';

/**
 * 会话信息（create 与 getSession 响应共享 deadlineAt）：
 * create 返回 {sessionId, deadlineAt, remainingSeconds, questions}（无 status/answered）；
 * getSession 返回 {sessionId, status, deadlineAt, remainingSeconds, questions, answered}。
 * deadlineAt 是服务端权威截止时间，前端不得只靠 remainingSeconds + 本地递减计时。
 */
export interface ExamSessionInfo {
  sessionId: number;
  /** 试卷 id / 范围（选题会话）；旧响应可能缺失。 */
  paperId?: number;
  scope?: ExamScope;
  questionNos?: number[];
  /** 试卷标题（exam_papers.title）；打印页眉展示试卷来源用。 */
  paperTitle?: string;
  status?: 'in_progress' | 'submitted';
  deadlineAt: string;
  remainingSeconds: number;
  questions: ExamQuestion[];
  /** questionId（JSON 序列化后为字符串键）-> 作答文本；仅 getSession 返回。 */
  answered?: Record<string, { answerText: string | null }>;
}

/** 交卷/收卷汇总（submit 响应；getResults 内嵌同构字段）。accuracy 为百分比一位小数。 */
export interface ExamSummary {
  /** 试卷 id / 范围（选题会话）；旧响应可能缺失。 */
  paperId?: number;
  scope?: ExamScope;
  questionNos?: number[];
  correctCount: number;
  totalCount: number;
  accuracy: number;
  /** 主观题题数（self_assess 模式不判对错） */
  subjectiveCount?: number;
  /** 有定论且非主观题型的题数（模型判过的主观题不计入）。 */
  objectiveCount?: number;
  /** 多选「选对不全」的题数（各记 0.5 分，已计入 accuracy） */
  partialCount?: number;
  /** 无参考答案、不判不计的题数（method='no_standard_answer'，已从 totalCount 剔除） */
  unscoredCount?: number;
  /**
   * 交卷发分结果（丙类埋点 math_paper）。
   *
   * **可选**：交卷是幂等的——重复交卷 / 早退等分支不发分，`getResults` 也不补发分，
   * 此时 JSON 里**没有这个键**（不是 `awarded: 0`）。缺省 → 不弹任何积分反馈，也不报错。
   */
  points?: {
    awarded: number;
    balance: number;
    levelUp: { from: string; to: string } | null;
  };
}

export interface ExamResultItem {
  questionId: number;
  questionNo: number;
  /** 小问序号（0=非小问）；旧响应可能没有 → 可选 */
  subNo?: number;
  text: string;
  type: string;
  options: ExamQuestionOptions;
  /** 同节共享材料（语文阅读/文段题）；数学卷为 null */
  materialText: string | null;
  /** 文章文档（Markdown）地址；无文章为 null */
  materialUrl: string | null;
  /** 材料位置：'before'=题干上方；null=题干下方 */
  materialPosition?: string | null;
  answerText: string | null;
  /** null = 主观题待自评 或 无参考答案 */
  isCorrect: number | null;
  /** 该题最终落库 method：exact/ai/self_assess/unanswered/failed/no_standard_answer */
  method?: string | null;
  /** 是否有标准答案（method='no_standard_answer' 为 false） */
  hasStandardAnswer?: boolean;
  analysis: string | null;
  explanation: string | null;
  /** 参考答案 */
  answer?: string | null;
  needsSelfAssessment?: boolean;
  selfAssessment?: 'correct' | 'incorrect' | null;
}

export function getExamPapers(params: {
  subjectId: number;
  year?: number;
  district?: string;
  examType?: string;
  gradeBand?: string;
}): Promise<ExamPaper[]> {
  const qs = new URLSearchParams();
  qs.set('subjectId', String(params.subjectId));
  if (params.year != null) qs.set('year', String(params.year));
  if (params.district) qs.set('district', params.district);
  if (params.examType) qs.set('examType', params.examType);
  if (params.gradeBand) qs.set('gradeBand', params.gradeBand);
  return fetchApi<ExamPaper[]>(`/exams/papers?${qs.toString()}`);
}

export function getExamPaperDetail(id: number): Promise<ExamPaperDetail> {
  return fetchApi<ExamPaperDetail>(`/exams/papers/${id}`);
}

export interface InProgressExamSession {
  sessionId: number;
  paperId: number;
  scope: ExamScope;
  questionNos?: number[];
  durationMinutes: number;
  deadlineAt: string;
  remainingSeconds: number;
  questionCount: number;
}

export function getInProgressExamSessions(
  paperId: number,
): Promise<{ items: InProgressExamSession[] }> {
  const qs = new URLSearchParams({ paperId: String(paperId) });
  return fetchApi<{ items: InProgressExamSession[] }>(`/exams/sessions/in-progress?${qs.toString()}`);
}

export function createExamSession(
  paperId: number,
  durationMinutes: number,
  judgeConsent?: JudgeConsentChoice,
  questionNos?: number[],
  finishInProgress?: boolean,
): Promise<ExamSessionInfo> {
  return fetchApi<ExamSessionInfo>('/exams/sessions', {
    method: 'POST',
    body: JSON.stringify({
      paperId,
      durationMinutes,
      judgeConsent,
      ...(questionNos ? { questionNos } : {}),
      ...(finishInProgress === true ? { finishInProgress: true } : {}),
    }),
  });
}

export function getExamSession(sessionId: number): Promise<ExamSessionInfo> {
  return fetchApi<ExamSessionInfo>(`/exams/sessions/${sessionId}`);
}

export function submitExamAnswer(
  sessionId: number,
  questionId: number,
  answerText: string,
): Promise<{ saved: boolean }> {
  return fetchApi<{ saved: boolean }>(`/exams/sessions/${sessionId}/answers`, {
    method: 'POST',
    body: JSON.stringify({ questionId, answerText }),
  });
}

export function submitExamSession(sessionId: number): Promise<ExamSummary> {
  return fetchApi<ExamSummary>(`/exams/sessions/${sessionId}/submit`, { method: 'POST' });
}

export function getExamResults(sessionId: number): Promise<ExamSummary & { items: ExamResultItem[] }> {
  return fetchApi<ExamSummary & { items: ExamResultItem[] }>(`/exams/sessions/${sessionId}/results`);
}

// --- Paper practice（数学 / 语文 / 物理 / 道法真题卷分段练习） ---

export type PaperPracticeBatchSize = 1 | 2 | 3;
export type PaperPracticeStatus = 'not_started' | 'in_progress' | 'completed';

export interface PaperPracticeStatusItem {
  paperId: number;
  status: PaperPracticeStatus;
  sessionId?: number;
  completedQuestionCount: number;
  totalQuestionCount: number;
}

export type PaperPracticeQuestion = ExamQuestion & { source?: string | null };

export interface PaperPracticeSummary {
  completedQuestionCount: number;
  totalQuestionCount: number;
  objectiveCorrectCount: number;
  objectiveTotalCount: number;
  selfAssessmentCount: number;
  unscoredCount: number;
}

export interface PaperPracticeActiveGroup {
  questionIds: number[];
  deadlineAt: string;
  remainingSeconds: number;
}

export interface PaperPracticeResultRecord {
  questionId: number;
  isCorrect: boolean;
  method: string;
  studentAnswer: string;
  referenceAnswer: string | null;
  analysis: string | null;
  needsSelfAssess: boolean;
  selfAssessment: 'correct' | 'incorrect' | null;
}

export interface PaperPracticeGroupResult {
  timedOut: boolean;
  questions: PaperPracticeQuestion[];
  records: PaperPracticeResultRecord[];
}

export interface PaperPracticeSession {
  sessionId: number;
  sessionUid: string;
  paperId: number;
  paperTitle: string;
  subjectId: number;
  status: 'in_progress' | 'completed';
  batchSize: PaperPracticeBatchSize;
  completedQuestionCount: number;
  totalQuestionCount: number;
  questions: PaperPracticeQuestion[];
  defaultDurationMinutes?: number;
  activeGroup?: PaperPracticeActiveGroup;
  activeRecords?: PaperPracticeResultRecord[];
  groupResult?: PaperPracticeGroupResult;
  needsCompletion: boolean;
  summary?: PaperPracticeSummary;
}

export interface PaperPracticeCompletion {
  completed: true;
  summary: PaperPracticeSummary;
  points?: {
    pointsAwarded: number;
    balance: number;
    totalEarned: number;
    levelUp: { from: string; to: string } | null;
  };
  pointsAwardFailed?: true;
}

export function getPaperPracticeStatuses(subjectId: number): Promise<{ items: PaperPracticeStatusItem[] }> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi<{ items: PaperPracticeStatusItem[] }>(`/training/paper-practice/status?${qs.toString()}`);
}

export function startPaperPractice(
  paperId: number,
  batchSize: PaperPracticeBatchSize,
): Promise<{ sessionId: number }> {
  return fetchApi<{ sessionId: number }>('/training/paper-practice/start', {
    method: 'POST',
    body: JSON.stringify({ paperId, batchSize }),
  });
}

export function getPaperPracticeSession(sessionId: number): Promise<PaperPracticeSession> {
  return fetchApi<PaperPracticeSession>(`/training/paper-practice/sessions/${sessionId}`);
}

/** 开始当前组计时；durationMinutes 不传用服务端按题型算出的默认时长。 */
export function startPaperPracticeGroup(
  sessionId: number,
  durationMinutes?: number,
): Promise<PaperPracticeSession> {
  return fetchApi<PaperPracticeSession>(`/training/paper-practice/sessions/${sessionId}/groups/start`, {
    method: 'POST',
    body: JSON.stringify(durationMinutes == null ? {} : { durationMinutes }),
  });
}

export function updatePaperPracticeBatchSize(
  sessionId: number,
  batchSize: PaperPracticeBatchSize,
): Promise<PaperPracticeSession> {
  return fetchApi<PaperPracticeSession>(`/training/paper-practice/sessions/${sessionId}`, {
    method: 'PATCH',
    body: JSON.stringify({ batchSize }),
  });
}

export function completePaperPractice(sessionId: number): Promise<PaperPracticeCompletion> {
  return fetchApi<PaperPracticeCompletion>(`/training/paper-practice/sessions/${sessionId}/complete`, {
    method: 'POST',
  });
}

/** 每完成一次 1/2/3 题批次，落一条练习记录；同会话 + 同题组幂等。 */
export function recordPaperPracticeGroup(
  sessionId: number,
  questionIds: number[],
): Promise<{ recordId: number; created: boolean }> {
  return fetchApi<{ recordId: number; created: boolean }>(
    `/training/paper-practice/sessions/${sessionId}/groups/complete`,
    {
      method: 'POST',
      body: JSON.stringify({ questionIds }),
    },
  );
}

// --- Points（学生端积分：概览 / 流水 / 规则档位 / 奖励册 / 训练会话完成发分） ---
// 字段与后端 modules/points/dto/points.dto.ts 一一对应（wire 形状，不是 service 内部类型）。
// 契约见 docs/api/openapi.yaml 的 /points/me*；改一边要同步另一边。

/** 段位信息。`code` 有意用 string 而非 LevelCode 联合：后端新增段位时前端不该类型报错，
 *  图标侧 `LevelIcon` 对未知 code 已做回退。 */
export interface PointLevel {
  code: string;
  name: string;
  /** 段位序号（0 = 劈柴），可用于比较高低 */
  index: number;
  /** 该段位的累计积分门槛 */
  threshold: number;
}

/** `GET /api/points/me` —— 概览。新学生无积分行时也会返回全 0 + 劈柴，不是 404。 */
export interface MyPoints {
  balance: number;
  /** 累计获得；段位与进度都按它算（兑换只扣 balance、不影响它） */
  totalEarned: number;
  todayEarned: number;
  level: PointLevel;
  /** 已满级（王者）时为 null */
  nextLevel: PointLevel | null;
  /** 已满级时为 null */
  pointsToNextLevel: number | null;
  /** 0-100 整数；满级为 100 */
  progressPercent: number;
}

export type PointLedgerKind = 'earn' | 'redeem';

export interface PointLedgerEntry {
  id: number;
  kind: PointLedgerKind;
  /** 展示文案快照（家长后来改分值/档位名，历史流水不变） */
  title: string;
  /** earn 正数 / redeem 负数 */
  points: number;
  createdAt: string;
  refType: string | null;
}

/** `GET /api/points/me/ledger` —— 分页流水（最新在前）。 */
export interface PointLedgerPage {
  items: PointLedgerEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PointRuleTier {
  tierKey: string;
  /** 按钮文字，如「3 题」「15 词」 */
  tierLabel: string;
  points: number;
  /** null = 不限次数 */
  dailyLimit: number | null;
  /** 今日已发分条数；dailyLimit == null（不限）时为 null */
  completedToday: number | null;
  /** 今日还剩几次；dailyLimit == null（不限）时为 null。
   *  注意 === 0 时**仍可开练**，只是不发分——别拦着孩子练（计划 §3 Task 6）。 */
  remainingToday: number | null;
  /** 该档是否已启用。
   *  **学生端 `GET /points/me/rules` 恒为 `true`**（controller 把下架档过滤掉了，
   *  `points.controller.ts:71`）；**家长端 `.../points/rules` 才可能为 `false`**
   *  （要显示下架档并支持重新启用，计划 §1.1#1）。 */
  isActive: boolean;
}

export interface PointRuleTask {
  taskCode: string;
  taskName: string;
  /** **可能为空数组**（该任务档位被家长全部下架）：调用方不能写 `tiers[0].tierKey` 默认取值。 */
  tiers: PointRuleTier[];
}

/** `GET /api/points/me/rules` —— 训练配置页的「档位即可选项」数据源（只含已启用档位）。 */
export interface MyPointRules {
  tasks: PointRuleTask[];
}

export interface StudentRewardItem {
  id: number;
  name: string;
  description: string | null;
  pointsCost: number;
  minLevelCode: string | null;
  /** `minLevelCode` 对应的段位名；无段位门槛或脏 code 时为 null。
   *  段位表单一真源在后端，前端不维护段位表（spec §3.1）。 */
  minLevelName: string | null;
  /** 余额够不够 */
  affordable: boolean;
  /** 段位够不够 */
  levelOk: boolean;
  /** `max(0, pointsCost - balance)` */
  gap: number;
}

/** `GET /api/points/me/rewards` —— 奖励册（只含已上架；学生只能看，兑换在家长端）。 */
export interface MyRewards {
  balance: number;
  level: PointLevel;
  items: StudentRewardItem[];
}

/**
 * 未发分原因。`duplicate`（幂等命中）刻意不在枚举里——一律按 `pointsAwarded: 0` 静默处理。
 * `not_cleared` 只见于甲类逐目标发分：答对但本无未清错题行，没有可订正的错题，故不发分。
 */
export type PointsAwardReason =
  | 'daily_limit'
  | 'no_rule'
  | 'tier_inactive'
  | 'genre_unset'
  | 'not_cleared';

/** `POST /api/training/sessions/:id/complete` 的响应（数学专项 / 背单词专用）。 */
export interface CompleteTrainingSessionResult {
  /** 幂等命中、已达上限、无规则时都是 0——**不是错误** */
  pointsAwarded: number;
  /** 发分失败（`reason: 'award_failed'`）时为 **null**：不要拿它覆盖本地积分快照，
   *  会话留在 `in_progress`，允许重试（服务端会补发）。 */
  balance: number | null;
  totalEarned: number | null;
  /** 段位晋升的 from/to code；无晋升为 null */
  levelUp: { from: string; to: string } | null;
  /**
   * **与 openapi `CompleteSessionResult.reason` 枚举逐字一致**：
   * `daily_limit` / `no_rule` / `tier_inactive` 是发分引擎的正常未发分原因，
   * `already_completed` 是幂等命中，`award_failed` 是发分失败（`balance` 为 null、可重试）。
   *
   * 这里**不含** `genre_unset`（只由语文默写/解释端点产出）与 `not_cleared`
   * （只由甲类逐目标发分产出）——complete 端点永远不会返回它们。
   */
  reason?: 'daily_limit' | 'no_rule' | 'tier_inactive' | 'already_completed' | 'award_failed';
}

export function getMyPoints(): Promise<MyPoints> {
  return fetchApi<MyPoints>('/points/me');
}

/**
 * 服务端会话探针（2026-11-28，两处落点共用：`StudentIndexRedirect` / `StudentStayLayout` 退出本页）。
 *
 * 本地 JWT 的 `exp` 只看得见「本地有没有过期」，后端重启后注册表重建失败、账号被踢、token 被吊销时
 * 本地 token 仍「没过期」；而这些落点的下一个页面（学科选择）拉的是公开接口，发现不了会话已失效。
 * 所以发一次**学生本人维度**的受保护请求 `/points/me`（只读、新学生也返回全 0、不依赖入参）。
 *
 * 会话失效时 `handleApiResponse` 已清登录态并整页跳登录页，返回**永不 resolve** 的 Promise ——
 * 这里的 await 会一直挂起，调用方不会提前放行到目标页。其它失败（网络抖动 / 5xx）不应把用户
 * 当成登录过期踢走，吞掉并返回 false，由调用方照常放行。
 */
export async function probeStudentSession(): Promise<boolean> {
  try {
    await getMyPoints();
    return true;
  } catch {
    return false;
  }
}

export function getMyLedger(page = 1, pageSize = 20): Promise<PointLedgerPage> {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return fetchApi<PointLedgerPage>(`/points/me/ledger?${qs.toString()}`);
}

export function getMyPointRules(): Promise<MyPointRules> {
  return fetchApi<MyPointRules>('/points/me/rules');
}

export function getMyRewards(): Promise<MyRewards> {
  return fetchApi<MyRewards>('/points/me/rewards');
}

/**
 * 训练会话完成发分。**幂等**：重复调用（前端重试）返回
 * `reason: 'already_completed'` + `pointsAwarded: 0`，不报错。
 * 只有数学专项与背单词走会话；其余四个专项的 `pointsAwarded` 在判题响应里。
 */
export function completeTrainingSession(sessionId: number): Promise<CompleteTrainingSessionResult> {
  return fetchApi<CompleteTrainingSessionResult>(`/training/sessions/${sessionId}/complete`, {
    method: 'POST',
  });
}

/**
 * 专项会话收尾（Task 9/10）：按 sessionUid + JWT 学生 id 置 `completed_at`。
 * 用于「只判了、没走发分会话」的专项练习（错题练习 / 数学专项），让作答历史里
 * 的会话行有明确结束状态。只置状态、**不发分**（发分仍归判题响应 / completeTrainingSession）。
 * 与会话完成端点不同：重复调用不是幂等成功，而是 404/1002，故调用方须 best-effort
 * （`.catch(() => {})`），绝不让它阻断结果页。
 */
export function completeSpecialSession(sessionUid: string): Promise<{ completed: true }> {
  return fetchApi<{ completed: true }>(`/training/special-sessions/${sessionUid}/complete`, {
    method: 'POST',
  });
}

// --- Parent: points & rewards（家长端积分配置 / 奖励清单 / 兑换 / 兑换记录 / 兑换设置） ---
// 字段与后端 modules/points/parent-points.controller.ts 的 wire 形状一一对应；契约见
// docs/api/openapi.yaml 的 /parent/students/{id}*。类型**复用**上面 Points 分区的定义
// （学生端与家长端共用同一批 service / DTO），这里只新增家长端独有的形状。

/** 奖励清单一行（家长端视角：**含已下架行**，家长要能重新上架）。
 *  与学生端 `StudentRewardItem` 不同：那个带 `affordable`/`levelOk`/`gap` 等个人化判定。 */
export interface RewardCatalogView {
  id: number;
  name: string;
  description: string | null;
  pointsCost: number;
  /** 兑换所需最低段位 code；null = 无门槛 */
  minLevelCode: string | null;
  isActive: boolean;
  sortOrder: number;
}

/** 整表保存奖励清单的一条。无 `id` 新增、有 `id` 整行覆盖、清单里消失的 `id` 软删。
 *  **`isActive` 必填**：漏回传会把已下架的奖励静默重新上架。 */
export interface RewardCatalogItemInput {
  id?: number;
  name: string;
  description: string | null;
  pointsCost: number;
  minLevelCode: string | null;
  isActive: boolean;
  sortOrder: number;
}

export type RedemptionType = 'cash' | 'reward';
export type RedemptionStatus = 'pending' | 'fulfilled';

export interface RedemptionView {
  id: number;
  type: RedemptionType;
  /** 本次消耗的积分（cash 与 reward 都有） */
  pointsSpent: number;
  /** 换钱金额（由服务端按汇率 `pointsPerYuan` 推导）；`type='reward'` 时为 null */
  cashAmount: number | null;
  /** `type='reward'` 时的奖励 id；`type='cash'` 时为 null */
  rewardCatalogId: number | null;
  /** 兑换时的奖励名快照（奖励后来改名/软删也不变）；`type='cash'` 时为 null */
  rewardName: string | null;
  status: RedemptionStatus;
  note: string | null;
  ledgerId: number | null;
  createdAt: string;
  fulfilledAt: string | null;
}

export interface RedemptionList {
  items: RedemptionView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface RedeemResult {
  redemption: RedemptionView;
  /** 兑换后的实时余额 */
  balance: number;
  /** 累计获得（兑换只扣 balance、不影响它，故段位只升不降） */
  totalEarned: number;
  level: PointLevel;
}

/** `GET|PUT /api/parent/students/:id/points/settings` —— 兑换设置。 */
export interface PointsSettings {
  /** 多少积分兑 1 元 */
  pointsPerYuan: number;
  /** 关闭后 `POST .../points/redeem` 一律拒（3004 兑换已关闭；3003 是「奖励已下架」，见 plan §2.8） */
  rewardRedemptionEnabled: boolean;
}

/** 保存分值规则的一条。三个可改字段**全必填**（后端 Zod 三个都是必填，缺一个 400 1001）。
 *  `dailyLimit` 只允许 `null`（不限）或 1–99；填 0 会让该档位永久不发分。 */
export interface PointRuleSaveInput {
  taskCode: string;
  tierKey: string;
  points: number;
  dailyLimit: number | null;
  isActive: boolean;
}

/** `GET /api/points/levels` —— 全量段位表（9 项、升序）。**唯一不需要 `studentId`** 的积分端点，
 *  家长端用它填奖励的 `minLevelCode` 下拉（段位表单一真源在后端，前端不硬编码）。 */
export function getLevels(): Promise<{ levels: PointLevel[] }> {
  return fetchApi<{ levels: PointLevel[] }>('/points/levels');
}

/** `GET /api/parent/students/:id/points` —— 概览。**形状与学生端 `getMyPoints()` 完全相同**
 *  （后端 `ParentPointsController.getPoints` 直接复用 `PointsService.getOverview`），
 *  故复用 `MyPoints` 类型而不另造一份。 */
export function getParentPoints(studentId: number): Promise<MyPoints> {
  return fetchApi<MyPoints>(`/parent/students/${studentId}/points`);
}

/** `GET /api/parent/students/:id/points/rules` —— **含已下架档位**，家长要能看到并重新启用。 */
export function getParentPointRules(studentId: number): Promise<MyPointRules> {
  return fetchApi<MyPointRules>(`/parent/students/${studentId}/points/rules`);
}

/** 批量保存分值规则（一个事务，要么全成要么全不成）。 */
export function saveParentPointRules(
  studentId: number,
  rules: PointRuleSaveInput[],
): Promise<null> {
  return fetchApi<null>(`/parent/students/${studentId}/points/rules`, {
    method: 'PUT',
    body: JSON.stringify({ rules }),
  });
}

/** 流水分页。`pageSize` 省略时**不传该 query**，按后端默认 20（上限 100，越界 400）。
 *
 *  ⚠️ **当前无消费方**（终审 2026-09-18 裁决：保留）。家长端本期没有「积分流水」Tab
 *  ——学生端的流水在个人中心。这条留着是给后续**家长端流水页**预留（端点 §4.21 已
 *  在服务端实现并有集成用例），`api.test.ts` 的 query 拼接用例同步保留；若要删，
 *  请连用例一起删，别只删函数。 */
export function getParentPointLedger(
  studentId: number,
  page: number,
  pageSize?: number,
): Promise<PointLedgerPage> {
  const qs = new URLSearchParams({ page: String(page) });
  if (pageSize !== undefined) qs.set('pageSize', String(pageSize));
  return fetchApi<PointLedgerPage>(`/parent/students/${studentId}/points/ledger?${qs.toString()}`);
}

/** `GET /api/parent/students/:id/reward-catalog` —— **含已下架行**（整表 PUT 时要原样带回）。 */
export function getParentRewardCatalog(studentId: number): Promise<RewardCatalogView[]> {
  return fetchApi<RewardCatalogView[]>(`/parent/students/${studentId}/reward-catalog`);
}

/** 整表保存奖励清单，返回保存后的完整清单。清单里消失的 `id` 会被**软删**，
 *  因此必须把当前列表（含已下架的 `isActive: false` 行）原样整表提交。 */
export function saveParentRewardCatalog(
  studentId: number,
  items: RewardCatalogItemInput[],
): Promise<RewardCatalogView[]> {
  return fetchApi<RewardCatalogView[]>(`/parent/students/${studentId}/reward-catalog`, {
    method: 'PUT',
    body: JSON.stringify({ items }),
  });
}

/** 兑换（Nest `@Post` 默认 **201**）。余额不足 / 段位不够 / 开关关闭 / 已下架等业务拒绝
 *  由 service 抛 3001-3004 —— **不要**本地判余额后就乐观放行（并发下服务端才准）。 */
export function redeemParentPoints(
  studentId: number,
  body: { type: 'cash'; points: number } | { type: 'reward'; catalogId: number },
): Promise<RedeemResult> {
  return fetchApi<RedeemResult>(`/parent/students/${studentId}/points/redeem`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** 兑换记录分页（`pageSize` 由服务端固定 20，故这里只传 `page`）。 */
export function getParentRedemptions(studentId: number, page: number): Promise<RedemptionList> {
  const qs = new URLSearchParams({ page: String(page) });
  return fetchApi<RedemptionList>(`/parent/students/${studentId}/redemptions?${qs.toString()}`);
}

/** 只改兑换单状态（pending ⇄ fulfilled），**不动积分**。
 *  ⚠️ 路径里**没有 studentId**：服务端先按 id 反查兑换单拿 `student_id` 再校验归属。 */
export function setRedemptionStatus(
  redemptionId: number,
  status: RedemptionStatus,
): Promise<null> {
  return fetchApi<null>(`/parent/redemptions/${redemptionId}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export function getParentPointsSettings(studentId: number): Promise<PointsSettings> {
  return fetchApi<PointsSettings>(`/parent/students/${studentId}/points/settings`);
}

/** 部分更新兑换设置（至少给一个字段，空 patch 后端 400）。返回更新后的全量。 */
export function saveParentPointsSettings(
  studentId: number,
  patch: Partial<PointsSettings>,
): Promise<PointsSettings> {
  return fetchApi<PointsSettings>(`/parent/students/${studentId}/points/settings`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

// --- Parent: 学情可见性（仪表盘/报告/错题/对话回放） ---
// 形状与后端 `apps/server/src/modules/parent-insights/dto/parent-insights.dto.ts` 一一对应；
// `Date` 经 JSON 变成 ISO 字符串。

export interface ParentRateSummary {
  answered: number;
  correct: number;
  /** 未作答时是 null（不是 0）——「暂无数据」与「全错」是两回事。 */
  rate: number | null;
}

export interface ParentDashboardSubject {
  subjectId: number;
  subjectName: string;
  progress: {
    completedUnits: number;
    totalUnits: number;
    currentUnitName: string | null;
    currentLessonName: string | null;
    percent: number;
  };
  accuracy: ParentRateSummary;
  selfAssessed: { count: number; correctCount: number };
  errorBook: { uncleared: number; total: number };
  examCount: number;
}

export interface ParentDashboardStudent {
  studentId: number;
  name: string;
  grade: string | null;
  schoolLevel: string | null;
  lastActiveAt: string | null;
  /** 近 7 天有记录的天数（「学习时长」的代理指标）。 */
  activeDays7: number;
  /** 本期恒 0：`safety_alerts` 尚无写入。 */
  unreadAlerts: number;
  subjects: ParentDashboardSubject[];
}

export interface ParentDashboard {
  students: ParentDashboardStudent[];
  unreadAlerts: number;
}

export function getParentDashboard(): Promise<ParentDashboard> {
  return fetchApi<ParentDashboard>('/parent/dashboard');
}

export type ParentReportPeriod = 'weekly' | 'monthly';

export interface ParentTrendPoint {
  date: string;
  answered: number;
  correct: number;
  rate: number | null;
}

export interface ParentReportStats {
  activeDays: number;
  answered: number;
  correct: number;
  rate: number | null;
  selfAssessCount: number;
  errorsAdded: number;
  errorsCleared: number;
  examCount: number;
}

export interface ParentReportSubjectRow {
  subjectId: number;
  subjectName: string;
  answered: number;
  correct: number;
  rate: number | null;
}

export interface ParentWeakPoint {
  knowledgePointId: number;
  name: string;
  unclearedCount: number;
  totalWrongCount: number;
}

export interface ParentExamRecord {
  sessionId: number;
  paperTitle: string;
  subjectName: string;
  submittedAt: string;
  correctCount: number;
  objectiveCount: number;
  rate: number | null;
}

export interface ParentLearningReport {
  studentId: number;
  period: ParentReportPeriod;
  windowStart: string;
  windowEnd: string;
  stats: ParentReportStats;
  trend: ParentTrendPoint[];
  subjects: ParentReportSubjectRow[];
  weakPoints: ParentWeakPoint[];
  /** 未清零错题里映射不到知识点的条数——UI 必须显式提示口径。 */
  weakPointsUncoveredCount: number;
  exams: ParentExamRecord[];
}

export function getParentReport(
  studentId: number,
  period: ParentReportPeriod,
): Promise<ParentLearningReport> {
  const qs = new URLSearchParams();
  qs.set('period', period);
  return fetchApi<ParentLearningReport>(`/parent/students/${studentId}/reports?${qs.toString()}`);
}

// --- Parent: 学习时长（会话口径，埋点 Phase 1A） ---
// ⚠️ 与 `ParentDashboardStudent.activeDays7`（四路时间戳代理）是**两套口径**，
// 必须并列展示、文案区分，不得相互替换（spec §10 第 1 条）。

export interface ParentStudyTime {
  totalSeconds: number;
  /** 会话口径的「有学习的天数」，与 `activeDays7` 刻意不同。 */
  activeDays: number;
  byDay: Array<{ date: string; seconds: number }>;
  byModule: Array<{ module: string; seconds: number }>;
  /** 只含 `subject_id IS NOT NULL` 的会话——**选学科之前**开始的会话不在这个列表里，
   *  UI 标注「按学科」时要说明这一点（与 `totalSeconds` 对不上是正常的）。 */
  bySubject: Array<{ subjectId: number; seconds: number }>;
  /** 口径标记：永远是 'sessions'，用于 UI 上明确这是会话时长。 */
  source: 'sessions';
}

export interface ParentTodayUsage {
  date: string;
  activeSeconds: number;
  byModule: Array<{ module: string; seconds: number }>;
}

export function getParentStudyTime(
  studentId: number,
  from?: string,
  to?: string,
): Promise<ParentStudyTime> {
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return fetchApi<ParentStudyTime>(`/parent/students/${studentId}/study-time${suffix}`);
}

export function getParentTodayUsage(studentId: number): Promise<ParentTodayUsage> {
  return fetchApi<ParentTodayUsage>(`/parent/students/${studentId}/today-usage`);
}

// --- Parent: 专项学情 / 真掌握度 / 目标达成（埋点 Phase 1B） ---

/** 目标维度（与后端 `goals.metric` 的列注释逐字一致）。 */
export type ParentGoalMetric =
  | 'daily_study_minutes'
  | 'weekly_lessons'
  | 'daily_words'
  | 'weekly_passages'
  | 'weekly_clear_errors';

/**
 * 一个专项模块的窗口内聚合。
 * ⚠️ `rate` 为 `null` = **本期没有可判对错的作答**，不是 0——显示「暂无数据」，不要显示 0%。
 */
export interface ParentSpecialModule {
  /** 作答单位数：默写=篇、解释/含义=句、背单词=题。 */
  units: number;
  correct: number;
  rate: number | null;
  byDay: Array<{ date: string; count: number }>;
}

/**
 * 四个专项模块。后端**保证四个键都在**（没数据给 0 / `rate: null` / `byDay: []`），
 * 所以前端不必做「模块缺失」兜底；只有 `vocabulary` 多一个 `newWords`。
 */
export interface ParentSpecials {
  dictation: ParentSpecialModule;
  interpretation: ParentSpecialModule;
  meaning: ParentSpecialModule;
  vocabulary: ParentSpecialModule & { newWords: number };
}

/**
 * 真掌握度（`student_knowledge_mastery`）的一行。
 * `masteryScore` 是 **0..1 的比值**（后端已算好，前端不要再除 100）。
 * `lastSeenAt` 为 null = 从未见过。
 */
export interface ParentMasteryItem {
  knowledgePointId: number;
  name: string;
  masteryScore: number;
  level: number;
  correctCount: number;
  errorCount: number;
  lastSeenAt: string | null;
}

/**
 * `/mastery` 响应。三个覆盖率计数必须一起展示：题库只有 **38%** 的题绑了知识点，
 * 只列最弱几项会让家长以为「孩子的问题只有这几个」。
 */
export interface ParentMastery {
  items: ParentMasteryItem[];
  coveredQuestions: number;
  totalQuestions: number;
  /** = totalQuestions - coveredQuestions（后端算好，前端不要自己减）。 */
  uncovered: number;
}

/** 目标达成的一行。`rate` 允许 > 100（超额完成），前端**不要截断**。 */
export interface ParentGoalAttainmentItem {
  metric: ParentGoalMetric;
  /** 学科（P6.5 起所有目标都按学科）。**渲染 key 必须用 `${subjectId}:${metric}`** ——
   *  同一个 metric 会在多个学科各有一行，只用 metric 当 key 会撞。 */
  subjectId: number;
  subjectName: string;
  period: 'daily' | 'weekly';
  title: string;
  target: number;
  achieved: number;
  rate: number | null;
}

export interface ParentGoalAttainment {
  items: ParentGoalAttainmentItem[];
}

/**
 * 专项学情。`from`/`to` 形如 `YYYY-MM-DD`，缺省近 7 天；
 * 非法值后端**宽容回落**默认窗口、不报错（与 `getParentStudyTime` 一致）。
 */
export function getParentSpecials(
  studentId: number,
  from?: string,
  to?: string,
): Promise<ParentSpecials> {
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return fetchApi<ParentSpecials>(`/parent/students/${studentId}/specials${suffix}`);
}

/** 真掌握度。`limit` 缺省 10、上限 50（越界后端 400，前端不要传超）。 */
export function getParentMastery(studentId: number, limit?: number): Promise<ParentMastery> {
  const qs = new URLSearchParams();
  if (limit !== undefined) qs.set('limit', String(limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return fetchApi<ParentMastery>(`/parent/students/${studentId}/mastery${suffix}`);
}

/** 目标达成（首次调用后端会懒初始化四个默认目标）。 */
export function getParentGoalAttainment(studentId: number): Promise<ParentGoalAttainment> {
  return fetchApi<ParentGoalAttainment>(`/parent/students/${studentId}/goals/attainment`);
}

/**
 * 改某个目标的值。响应是**该 metric 的最新达成情况**——调用方应拿它原地替换该行，
 * 不要再发一次 GET（省一次往返，也避免写后读不一致的窗口）。
 */
export function putParentGoalTarget(
  studentId: number,
  metric: ParentGoalMetric,
  target: number,
  subjectId: number,
): Promise<ParentGoalAttainmentItem> {
  // subjectId 走 body（不是路径）：所有目标都按学科，但再加一条同深度模板路径没必要，
  // 也容易和 `goals/:metric` 的匹配产生歧义。
  return fetchApi<ParentGoalAttainmentItem>(
    `/parent/students/${studentId}/goals/${metric}`,
    { method: 'PUT', body: JSON.stringify({ target, subjectId }) },
  );
}

export interface ParentErrorQuestion {
  content: string;
  type: string;
  difficulty: number | null;
  knowledgePoints: Array<{ id: number; name: string }>;
}

export interface ParentErrorItem {
  id: number;
  questionId: number | null;
  /**
   * 轨道档位，由后端按 `source` 现算（分档表见 `apps/server` 的 `TRACK_SOURCES`）：
   * `main` = 课堂练习/讨论/考试；`training` = 训练轨错题 + 辅线答疑里问过的题。
   */
  track: 'main' | 'training';
  source: string;
  level: number;
  isCleared: boolean;
  /**
   * ⚠️ 列名历史误导：它装的**不是**学生作答，而是「题库未命中时保存的题面原文」
   * （`questionId` 非空时该字段为 null，题面取 `question.content`）。
   */
  wrongAnswerText: string | null;
  createdAt: string;
  clearedAt: string | null;
  /** `questionId` 为 null 时整个为 null，此时只能展示 `wrongAnswerText`。 */
  question: ParentErrorQuestion | null;
}

export interface ParentErrorPage {
  items: ParentErrorItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ParentErrorListParams {
  studentId: number;
  subject?: number;
  source?: string;
  track?: 'main' | 'training';
  cleared?: 'uncleared' | 'cleared' | 'all';
  from?: string;
  to?: string;
  /** 从 1 起；不传则后端取 1。`pageSize` 服务端固定 20，前端**不传**。 */
  page?: number;
}

export function getParentErrors(params: ParentErrorListParams): Promise<ParentErrorPage> {
  const qs = new URLSearchParams();
  if (params.subject !== undefined) qs.set('subject', String(params.subject));
  if (params.source) qs.set('source', params.source);
  if (params.track) qs.set('track', params.track);
  if (params.cleared) qs.set('cleared', params.cleared);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.page) qs.set('page', String(params.page));
  const query = qs.toString();
  return fetchApi<ParentErrorPage>(
    `/parent/students/${params.studentId}/errors${query ? `?${query}` : ''}`,
  );
}

// --- Parent: 行为管控 P6.6（spec §4.1/§4.2） ---

/**
 * 行为管控 —— **只含两个预警灵敏度阈值**。
 *
 * ⚠️ 奖励兑换开关**故意不在这里**：它归 `GET|PUT .../points/settings`（同一字段两个归属
 * 会打架，见 spec §4.1）。页面要展示兑换状态时另调 `getParentPointsSettings`。
 */
export interface ParentControls {
  /** 孩子切走页面连续多少分钟算「离开」（1..180，默认 5）。 */
  alertAwayMinutes: number;
  /** 孩子前台无操作连续多少分钟算「走神」（1..180，默认 15）。 */
  alertIdleMinutes: number;
  /**
   * 单次学习锁定分钟数（1..480）。`null` = 未设锁。
   * 语义是**学生登录起算的墙钟窗口**，不是每日累计（旧 `daily_time_limit_minutes`
   * 已于 2026-09-23 改名废除此语义）。
   */
  sessionLockMinutes: number | null;
}

export function getParentControls(studentId: number): Promise<ParentControls> {
  return fetchApi<ParentControls>(`/parent/students/${studentId}/controls`);
}

/**
 * 部分更新预警灵敏度。**至少给一个字段**（空 patch 后端 409/1001），
 * 且**只发改动过的字段**（后端语义是「未提供即不动」）。返回服务端回读的全量。
 */
export function putParentControls(
  studentId: number,
  patch: Partial<ParentControls>,
): Promise<ParentControls> {
  return fetchApi<ParentControls>(`/parent/students/${studentId}/controls`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

// --- Parent: PC App 学习管控（spec §5.4/§5.5）---

/** 家长端「进出时间」的一行。`online` 由后端算好下发，**前端不重算阈值**。 */
export interface ParentSessionItem {
  id: number;
  startedAt: string;
  /** `null` = 仍在进行中。 */
  endedAt: string | null;
  online: boolean;
  lockMinutes: number | null;
  lockExpiresAt: string | null;
  unlockedAt: string | null;
}

export interface ParentSessionPage {
  items: ParentSessionItem[];
  total: number;
}

/** 孩子每次进入/退出 PC App 的记录（近 `days` 天，倒序）。 */
export function getParentLearningSessions(
  studentId: number,
  days = 7,
  limit = 50,
): Promise<ParentSessionPage> {
  return fetchApi<ParentSessionPage>(
    `/parent/students/${studentId}/learning-sessions?days=${days}&limit=${limit}`,
  );
}

/**
 * 下发设备命令。本期只有 `'unlock'`。
 *
 * 服务端在**没有进行中会话时返回 409/1001**，所以调用方要么先确认有进行中的会话
 * （`getParentLearningSessions` 的 `items[0].endedAt === null`），要么把 409 的 message 展示出来。
 */
export function issueParentDeviceCommand(
  studentId: number,
  command: 'unlock',
): Promise<{ id: number; command: string; status: 'pending'; learningSessionId: number; createdAt: string }> {
  return fetchApi(`/parent/students/${studentId}/device-commands`, {
    method: 'POST',
    body: JSON.stringify({ command }),
  });
}

/** 一条家长端异常预警（`safety_alerts` 的展示投影，见 spec §4.3）。 */
export interface ParentAlertItem {
  id: number;
  studentId: number;
  /** join `students` 得到；两个 FK 都是 `ON DELETE CASCADE`，理论上取不到，前端兜底显示「未知学生」。 */
  studentName: string | null;
  /**
   * 必须与后端 6 值一致（含 `abusive`）。后端 DTO 用的是 `SafetyAlertRow['type']`，
   * 若这里收窄成 5 值，遇到 `abusive` 行会缺分支而 **tsc 不报**（见 Task 6 报告 §9 硬要求）。
   */
  type: 'off_topic' | 'emotional' | 'sensitive' | 'abusive' | 'away' | 'idle';
  level: 'info' | 'warning' | 'critical';
  message: string;
  context: string | null;
  /** 闲聊类预警带对话 id（可跳回放）；其余为 null。 */
  dialogueId: number | null;
  isRead: boolean;
  createdAt: string;
}

export interface ParentAlertPage {
  items: ParentAlertItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ParentAlertListParams {
  /** 不传 = **全部孩子**（spec §3.7）。传了就由后端校验归属。 */
  studentId?: number;
  /** 只看未读。后端只认 `'1'`。 */
  unreadOnly?: boolean;
  /** 从 1 起；不传则后端取 1。 */
  page?: number;
  /** 1..50；不传则后端取 20。 */
  pageSize?: number;
}

export function getParentAlerts(params: ParentAlertListParams = {}): Promise<ParentAlertPage> {
  const qs = new URLSearchParams();
  if (params.studentId !== undefined) qs.set('studentId', String(params.studentId));
  if (params.unreadOnly) qs.set('unreadOnly', '1');
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  const query = qs.toString();
  return fetchApi<ParentAlertPage>(`/parent/alerts${query ? `?${query}` : ''}`);
}

/** 轮询用的未读预警（spec §3.3：banner 只需要展示字段）。 */
export interface ParentUnreadAlertItem {
  id: number;
  type: string;
  level: string;
  message: string;
  studentName: string | null;
  createdAt: string;
}

export interface ParentUnreadAlerts {
  items: ParentUnreadAlertItem[];
  total: number;
}

export function getParentUnreadAlerts(): Promise<ParentUnreadAlerts> {
  return fetchApi<ParentUnreadAlerts>('/parent/alerts/unread');
}

/** 标记单条预警已读（幂等）。后端返回 `null`。 */
export function markParentAlertRead(alertId: number): Promise<null> {
  return fetchApi<null>(`/parent/alerts/${alertId}/read`, { method: 'PATCH' });
}

// --- Parent: 账号设置 P6.10（spec §4.5/§4.6） ---

/**
 * 家长自己的账号信息（**只读**）。
 *
 * ⚠️ 后端**不返回**订阅/额度/订单（那些表不存在，spec §2.7 的文档漂移已订正）——
 * 别照旧 openapi 的 `subscription`/`AIQuota` 补字段。
 */
export interface ParentAccount {
  id: number;
  /** 家长姓名，可空（注册时不强制）。 */
  name: string | null;
  phone: string;
}

export function getParentAccount(): Promise<ParentAccount> {
  return fetchApi<ParentAccount>('/parent/account');
}

/**
 * 家长改**自己**的密码。后端返回 `null`。
 *
 * 失败口径：旧密码错 → `401`/`1003`（页面据此给旧密码框标错）；新密码长度或
 * 与旧密码相同 → `409`/`1001`。**改后不失效旧 token**（本仓无 token 版本机制，
 * 旧 token 在 7 天有效期内仍可用）。
 */
export function changeParentPassword(oldPassword: string, newPassword: string): Promise<null> {
  return fetchApi<null>('/parent/password', {
    method: 'PATCH',
    body: JSON.stringify({ oldPassword, newPassword }),
  });
}

export interface ParentChatLogItem {
  id: number;
  track: string;
  scene: string;
  title: string | null;
  subjectId: number | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  /**
   * 该会话里 `safety_flag = 1` 的消息数（「偏离学习」）→ UI 打红色标记。
   * 两个来源（2026-09-20 裁决）：模型自报闲聊、或助手消息 `type === 'block'`
   * （现在只剩 anomaly：情绪 / 敏感被阻断）。故文案是「偏离学习」而非「闲聊」。
   */
  blockCount: number;
}

export interface ParentChatLogMessage {
  id: number;
  role: 'system' | 'user' | 'assistant';
  content: string;
  reasoning: string | null;
  type: string | null;
  model: string | null;
  safetyFlag: number;
  createdAt: string;
  /**
   * 孩子随消息发的图片 URL（形如 `/uploads/auxiliary/xxx.jpg`，由 Vite proxy 转给后端）。
   * 服务端已从 `attachments` 的 JSON 串里解析好，**无附件时是空数组**（不是 null）。
   * 注意不要对它用 `resolveAsset`——那是给 `/assets/` 相对路径补前缀的，`/uploads/` 已是绝对路径。
   */
  images: string[];
}

export interface ParentChatLogDetail extends ParentChatLogItem {
  messages: ParentChatLogMessage[];
}

export interface ParentChatLogPage {
  items: ParentChatLogItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ParentChatLogListParams {
  studentId: number;
  track?: 'mainline' | 'auxiliary';
  scene?: string;
  from?: string;
  to?: string;
  /** 只搜会话标题（不搜消息正文）。 */
  q?: string;
  page?: number;
}

export function getParentChatLogs(params: ParentChatLogListParams): Promise<ParentChatLogPage> {
  const qs = new URLSearchParams();
  if (params.track) qs.set('track', params.track);
  if (params.scene) qs.set('scene', params.scene);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.q) qs.set('q', params.q);
  if (params.page) qs.set('page', String(params.page));
  const query = qs.toString();
  return fetchApi<ParentChatLogPage>(
    `/parent/students/${params.studentId}/chat-logs${query ? `?${query}` : ''}`,
  );
}

export function getParentChatLogDetail(
  studentId: number,
  dialogueId: number,
): Promise<ParentChatLogDetail> {
  return fetchApi<ParentChatLogDetail>(
    `/parent/students/${studentId}/chat-logs/${dialogueId}`,
  );
}

// --- 学习会话采集（student 角色，埋点 Phase 1A） ---

export interface StartStudySessionBody {
  sessionUid: string;
  module: string;
  scene: string;
  subjectId?: number;
  refType?: string;
  refId?: number;
  screenClass?: string;
  inputType?: string;
  appShell?: string;
}

/** `@Post` 默认 201；`fetchApi` 只判 `code === 0`，无需特殊处理。 */
export function startStudySession(
  body: StartStudySessionBody,
): Promise<{ sessionUid: string; startedAt: string }> {
  return fetchApi<{ sessionUid: string; startedAt: string }>('/study-sessions', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function heartbeatStudySession(
  uid: string,
  state: ClientState,
  subjectId?: number | null,
  reason?: HiddenReason | null,
): Promise<{ activeSeconds: number | null }> {
  // subjectId 只在拿到时带：会话开头可能还没有学科（星图未加载完），后端会用它**补写**
  // 会话的 subject_id（只补不覆盖）——否则这段时长永远归不了科（P6.5）。
  // reason 只在 state='hidden' 时有意义（服务端据此分 away/idle 两口径累计，spec §3.3）；
  // 后端是**可选**字段（兼容旧客户端），所以只在有值时带上。
  return fetchApi<{ activeSeconds: number | null }>(
    `/study-sessions/${encodeURIComponent(uid)}/heartbeat`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        state,
        ...(subjectId ? { subjectId } : {}),
        ...(reason ? { reason } : {}),
      }),
    },
  );
}

export function endStudySession(
  uid: string,
  reason: EndReason,
): Promise<{ activeSeconds: number | null; endedAt: string | null }> {
  return fetchApi<{ activeSeconds: number | null; endedAt: string | null }>(
    `/study-sessions/${encodeURIComponent(uid)}/end`,
    { method: 'PATCH', body: JSON.stringify({ reason }) },
  );
}

// --- 数学薄弱点图谱（GET /api/knowledge-graph/*；spec 2026-09-23-math-weakpoint-graph-design） ---

/** 与后端 `knowledge-graph.dto.ts` 同形；改一处必须同步另一处。 */
export type MasteryConfidence = 'none' | 'insufficient' | 'ok';

export interface KnowledgeGraphNode {
  id: number;
  name: string;
  /** null = 一级知识点 */
  parentId: number | null;
  /** null = 从未作答（**不是 0**——0 是「很弱」） */
  masteryScore: number | null;
  level: number | null;
  correctCount: number | null;
  errorCount: number | null;
  /** ISO 字符串；未作答为 null */
  lastSeenAt: string | null;
  /** correct + error；未作答 = 0 */
  sampleSize: number;
  /** **由后端算好**，前端不重算阈值（阈值唯一真源在服务端 `MIN_SAMPLE_SIZE`） */
  confidence: MasteryConfidence;
  availableQuestionCount: number;
}

export interface KnowledgeGraphMastery {
  subjectId: number;
  nodes: KnowledgeGraphNode[];
  coverage: {
    coveredQuestions: number;
    totalQuestions: number;
    uncoveredUnclearedErrors: number;
  };
}

export interface WeakPointCandidate {
  knowledgePointId: number;
  name: string;
  parentId: number | null;
  masteryScore: number;
  level: number;
  correctCount: number;
  errorCount: number;
  sampleSize: number;
  availableQuestionCount: number;
  lastSeenAt: string | null;
}

export interface WeakPointRecommendation {
  subjectId: number;
  candidates: WeakPointCandidate[];
  /** 无候选时为 null（**不是错误**，端点仍 200） */
  recommendation: WeakPointCandidate | null;
  reason: 'ok' | 'no_qualified_candidate';
}

export function getKnowledgeGraphMastery(
  studentId: number,
  subjectId: number,
): Promise<KnowledgeGraphMastery> {
  const qs = new URLSearchParams({ subjectId: String(subjectId) });
  return fetchApi<KnowledgeGraphMastery>(
    `/knowledge-graph/students/${studentId}/mastery?${qs.toString()}`,
  );
}

export function getWeakPoints(
  studentId: number,
  subjectId: number,
  limit = 1,
): Promise<WeakPointRecommendation> {
  const qs = new URLSearchParams({ subjectId: String(subjectId), limit: String(limit) });
  return fetchApi<WeakPointRecommendation>(
    `/knowledge-graph/students/${studentId}/weak-points?${qs.toString()}`,
  );
}

// --- 学生端：学习会话与设备命令（spec §5.1–§5.3，PC App 学习管控）---

/**
 * `POST /api/student/learning-sessions` —— 取或建本次学习会话。
 *
 * **幂等**：服务端已有进行中的会话就原样返回（含**原来那个** `lockExpiresAt`），
 * 所以客户端重启后再调也不会重置锁定时钟。成功码是 **200**（本仓唯一覆盖 `@Post` 默认 201 的端点）。
 */
export interface StudentLearningSession {
  id: number;
  startedAt: string;
  /** 开始时的快照；`null` = 本次未设锁。 */
  lockMinutes: number | null;
  lockExpiresAt: string | null;
  unlockedAt: string | null;
}

export function openStudentLearningSession(): Promise<StudentLearningSession> {
  return fetchApi<StudentLearningSession>('/student/learning-sessions', { method: 'POST' });
}

/** `PATCH /api/student/learning-sessions/:id/end` —— 正常登出。幂等。 */
export function endStudentLearningSession(id: number): Promise<{ id: number; endedAt: string }> {
  return fetchApi<{ id: number; endedAt: string }>(`/student/learning-sessions/${id}/end`, {
    method: 'PATCH',
  });
}

/**
 * `GET /api/student/device-commands` —— 轮询（兼心跳，服务端据此刷 `last_seen_at`）。
 *
 * `lock` 是服务端对当前会话锁定态的权威描述，客户端拿它**对账**（家长在别处解除时，
 * 本地的 `lockExpiresAt` 会被这里带回的 `unlockedAt` 覆盖）。无进行中会话 → `lock: null`。
 */
export interface DeviceCommandPoll {
  commands: Array<{ id: number; command: string }>;
  lock: { sessionId: number; lockExpiresAt: string | null; unlockedAt: string | null } | null;
}

export function pollStudentDeviceCommands(): Promise<DeviceCommandPoll> {
  return fetchApi<DeviceCommandPoll>('/student/device-commands');
}

// --- 订阅 / 计费（家长端为主；spec §5.2，批③ Task 1） ---
// 端点：GET /api/quota/{subscription,plans,usage}、POST|GET /api/billing/orders*。
// `/usage` 仅家长（学生 token → 403/1005）。admin 的 mark-paid 端点是运营工具，前端不接。

export interface SubscriptionStatusView {
  status: 'trialing' | 'active' | 'expired';
  planCode: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  daysRemaining: number;
  source: 'trial' | 'order' | string;
}

export interface PlanView {
  planCode: string;
  name: string;
  priceCents: number;
  durationDays: number;
}

export interface UsageView {
  periodStart: string;
  periodEnd: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** token 量不到（NULL）的调用次数——报表要区分「缺口」与「真实读数」 */
  tokensUnknown: number;
  byDay: { date: string; calls: number; tokens: number }[];
}

export interface BillingOrderView {
  orderNo: string;
  paymentStatus: 'pending' | 'paid' | 'cancelled' | 'expired';
  amountCents: number;
  planName: string;
  channel: string;
  /** 支付渠道下发的内容（如二维码 payload）；未下发为 null */
  qrContent?: string | null;
  redirectUrl?: string | null;
  /** 待支付单的过期时间 */
  expiresAt?: string;
  paidAt?: string | null;
  createdAt: string;
  /** 人工核实裁决状态（批④）：confirm 2004/成功体透传；订单视图后端就绪后随轮询回填 */
  claimStatus?: OrderClaimStatus | null;
  /** 家长提交的转账备注（裁决参考） */
  claimNote?: string | null;
}

export function getSubscriptionStatus(): Promise<SubscriptionStatusView> {
  return fetchApi<SubscriptionStatusView>('/quota/subscription');
}

export function getSubscriptionPlans(): Promise<PlanView[]> {
  return fetchApi<PlanView[]>('/quota/plans');
}

export function getAiUsage(): Promise<UsageView> {
  return fetchApi<UsageView>('/quota/usage');
}

/** 创建订单。后端 Nest `@Post` 默认 **201**（复用 pending 单时也是 201）。
 *  `manual` = 线下转账（批④主路径）：不下发凭证（qrContent=null），入账走 admin 裁决。 */
export function createBillingOrder(
  planCode: string,
  channel: 'wechat' | 'alipay' | 'manual',
): Promise<BillingOrderView> {
  return fetchApi<BillingOrderView>('/billing/orders', {
    method: 'POST',
    body: JSON.stringify({ planCode, channel }),
  });
}

export function listBillingOrders(
  page: number,
  pageSize: number,
): Promise<{ items: BillingOrderView[]; total: number; page: number; pageSize: number }> {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return fetchApi(`/billing/orders?${qs.toString()}`);
}

export function getBillingOrder(orderNo: string): Promise<BillingOrderView> {
  return fetchApi<BillingOrderView>(`/billing/orders/${encodeURIComponent(orderNo)}`);
}

/** 取消待支付单。状态迁移端点，后端显式 200。 */
export function cancelBillingOrder(orderNo: string): Promise<void> {
  return fetchApi<void>(`/billing/orders/${encodeURIComponent(orderNo)}/cancel`, { method: 'POST' });
}

/**
 * 「我已付款」兜底。`'paid' | 'duplicate'`（并发已入账）对前端都是已支付。
 * `note`：转账备注（线下转账单必填；其余渠道可选），后端存 claim_note 供 admin 裁决参考；
 * 2004 错误体 / 成功体都带 claimStatus（pending_review / approved），由 ApiError.claimStatus 透出。
 */
export function confirmBillingOrderPaid(
  orderNo: string,
  note?: string,
): Promise<{ orderNo: string; paymentStatus: string; claimStatus?: OrderClaimStatus | null; currentPeriodEnd?: string }> {
  return fetchApi(`/billing/orders/${encodeURIComponent(orderNo)}/confirm-paid`, {
    method: 'POST',
    // 不带 note 时不发 body（与既有 wire 一致，api.test 有断言）
    ...(note !== undefined ? { body: JSON.stringify({ note }) } : {}),
  });
}

// --- 家长端：裁决结果通知（批④补丁；spec §3.2） ---

export interface BillingNoticeView {
  id: number;
  type: 'claim_approved' | 'claim_rejected';
  orderNo: string;
  /** 驳回原因；approve 为 null */
  reason: string | null;
  createdAt: string;
}

/** 未读裁决通知（无分页，服务端上限 50；total=items.length）。首拉失败由组件静默。 */
export function listUnreadBillingNotices(): Promise<{ items: BillingNoticeView[]; total: number }> {
  return fetchApi('/billing/notices/unread');
}

/** 「知道了」标已读。幂等（已读再 ack 仍 200）；1002/1005 由 ApiError 冒泡。 */
export function ackBillingNotice(id: number): Promise<{ ok: true }> {
  return fetchApi(`/billing/notices/${encodeURIComponent(String(id))}/ack`, { method: 'POST' });
}

// --- 管理端：订阅裁决 / 家庭订阅（订阅批④ Task 7；spec §2.3 / §5.25） ---
// 端点全部在 /api/admin/billing 下（@Roles('admin')）。管理端没有订单详情端点，
// 「现场核验」= 页面行内刷新 + 线下核实提示，**不调家长端 GET /billing/orders/{orderNo}**。

/** 待裁决列表行（service.listClaims 的映射，批④ Task 3 审定口径）。 */
export interface AdminBillingClaimView {
  orderNo: string;
  parentPhone: string;
  planName: string;
  amountCents: number;
  claimStatus: OrderClaimStatus;
  claimedAt: string;
  claimNote: string | null;
  paymentStatus: string;
}

/** 家庭订阅列表行（subscriptionsService.listFamilies 的映射，status 实时推导）。 */
export interface AdminFamilyView {
  parentId: number;
  phone: string;
  studentCount: number;
  status: 'trialing' | 'active' | 'expired';
  planCode: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
}

export function listBillingClaims(
  status: OrderClaimStatus = 'pending_review',
  page = 1,
  pageSize = 20,
): Promise<{ items: AdminBillingClaimView[]; total: number; page: number; pageSize: number }> {
  const qs = new URLSearchParams({ status, page: String(page), pageSize: String(pageSize) });
  return fetchApi(`/admin/billing/orders/claims?${qs.toString()}`);
}

/** 通过（入账 + 开通订阅）。'paid' 与幂等 'duplicate' 对 admin 都是成功。 */
export function approveBillingClaim(orderNo: string): Promise<{
  orderNo: string;
  paymentStatus: string;
  result: 'paid' | 'duplicate';
}> {
  return fetchApi(`/admin/billing/orders/${encodeURIComponent(orderNo)}/claims/approve`, {
    method: 'POST',
  });
}

/** 驳回（reason 追加进 claim_note，后端截断 200）。 */
export function rejectBillingClaim(
  orderNo: string,
  reason?: string,
): Promise<{ orderNo: string; claimStatus: OrderClaimStatus }> {
  return fetchApi(`/admin/billing/orders/${encodeURIComponent(orderNo)}/claims/reject`, {
    method: 'POST',
    ...(reason !== undefined ? { body: JSON.stringify({ reason }) } : {}),
  });
}

export function listBillingFamilies(
  keyword: string,
  page = 1,
  pageSize = 20,
): Promise<{ items: AdminFamilyView[]; total: number; page: number; pageSize: number }> {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (keyword.trim().length > 0) qs.set('keyword', keyword.trim());
  return fetchApi(`/admin/billing/families?${qs.toString()}`);
}

/** 设定试用截止（null = 收回）。trialEndsAt 键必须存在（null 合法，缺键语义不同）。返回写后新 StatusView。 */
export function setFamilyTrial(
  parentId: number,
  trialEndsAt: string | null,
): Promise<SubscriptionStatusView> {
  return fetchApi(`/admin/billing/families/${parentId}/trial`, {
    method: 'PUT',
    body: JSON.stringify({ trialEndsAt }),
  });
}

/** 赠送 / 扣减订阅天数（正负号即方向，0 由后端 400/1001）。返回写后新 StatusView。 */
export function grantFamilyDays(
  parentId: number,
  days: number,
  reason?: string,
): Promise<SubscriptionStatusView> {
  return fetchApi(`/admin/billing/families/${parentId}/grant`, {
    method: 'POST',
    // 不带 reason 时不发该键（与 confirmBillingOrderPaid 同口径）
    body: JSON.stringify(reason !== undefined ? { days, reason } : { days }),
  });
}

// --- Dev: 手写识别率调研 demo（2026-10-08，dev-only，不进导航） ---

export interface HandwritingModel {
  key: string;
  provider: string;
  modelId: string;
}

export interface HandwritingRecognizeResult {
  text: string;
  modelKey: string;
  elapsedMs: number;
}

export function listHandwritingModels(): Promise<{ models: HandwritingModel[] }> {
  return fetchApi('/dev/handwriting/models');
}

export function recognizeHandwriting(image: string, modelKey: string): Promise<HandwritingRecognizeResult> {
  return fetchApi('/dev/handwriting/recognize', {
    method: 'POST',
    body: JSON.stringify({ image, modelKey }),
  });
}

// --- Admin: Analytics（运营分析聚合，埋点 Phase 2）+ 学生端埋点上报（2026-10-09） ---
// 形状与后端 modules/analytics/ops-analytics.service.ts 的返回一一对应；改一边要同步另一边。
// 窗口参数 from/to 均为 YYYY-MM-DD、可选，缺省近 7 天（服务端 parseWindow）。

export type TrackEventPayload = {
  event: string;
  module?: string;
  scene?: string;
  subjectId?: number;
  refType?: string;
  refId?: number;
  sessionUid?: string;
  props?: Record<string, unknown>;
  clientTsMs?: number;
};

/** `POST /api/track/events`（student 角色）。批量 1-50 条；伪造/白名单外条目计入 rejected 而非报错。 */
export function trackEvents(events: TrackEventPayload[]): Promise<{ accepted: number; rejected: number }> {
  return fetchApi('/track/events', { method: 'POST', body: JSON.stringify({ events }) });
}

export type AdminAnalyticsWindow = { from?: string; to?: string };
const analyticsQs = (w: AdminAnalyticsWindow): string => {
  const p = new URLSearchParams();
  if (w.from) p.set('from', w.from);
  if (w.to) p.set('to', w.to);
  const s = p.toString();
  return s ? `?${s}` : '';
};

export type OverviewData = {
  dau: number;
  wau: number;
  totalSeconds: number;
  totalAnswers: number;
  /** 无作答时为 null（服务端不许写 0） */
  accuracy: number | null;
  moduleTop: { module: string; students: number; seconds: number }[];
};

export type ModulesData = {
  items: {
    module: string;
    students: number;
    seconds: number;
    answered: number;
    correct: number;
    accuracy: number | null;
    /** LLM 按模块归因（设计 §2.3）：API 段聚合后映射到学习模块；无调用 = 真实 0 */
    llmCalls: number;
    llmInputTokens: number;
    llmOutputTokens: number;
  }[];
};

export type FunnelData = {
  module: string;
  steps: { event: string; students: number }[];
  conversions: (number | null)[];
};

export type RetentionData = {
  cohortStart: string;
  cohortSize: number;
  days: { offset: number; retained: number; rate: number | null }[];
};

export type CohortCompareData = {
  metric: string;
  outcome: string;
  groups: { key: string; students: number; value: number | null }[];
  /** 恒为 'correlation-not-causation'，UI 必须展示 */
  disclaimer: string;
};

export type QualityData = {
  apiFailureRate: number | null;
  errorCodeDistribution: { code: number; count: number }[];
  llmTimeoutRate: number | null;
  llmFallbackRate: number | null;
  llmAttributionCoverage: number | null;
  questionsWithoutStandardAnswer: number;
  kpCoverage: { covered: number; total: number; rate: number | null };
  globalWordErrorRate: { wrong: number; total: number; rate: number | null };
  /** 无可靠数据源，恒 null（delta spec §7.2） */
  passageSkipRate: null;
};

export type LlmTokensData = {
  /** 分组维度：scene / model / day / student / module（module 分组的 NULL key = 无 HTTP 触发链的后台任务） */
  groupBy: string;
  items: { key: string | null; calls: number; inputTokens: number; outputTokens: number; unavailableCalls: number }[];
  attributed: number;
  unattributed: number;
  unavailableCalls: number;
};

/** GET /api/admin/analytics/api-usage（M5）：api_request_logs 按 module 聚合；NULL module = 无归属请求；按 calls DESC。 */
export type ApiUsageData = {
  items: {
    module: string | null;
    calls: number;
    failedCalls: number;
    /** failed=0 → 真实 0；分母 0 → null */
    failureRate: number | null;
    /** AVG(latency_ms) 取整；组内 latency 全缺失 → null */
    avgLatencyMs: number | null;
  }[];
};

export type Paged<T> = { items: T[]; page: number; pageSize: number; total: number };

export type DeviceDist = { key: string; students: number; seconds: number; sessions: number; accuracy: number | null };

export type DevicesData = {
  distributions: {
    platformClass: DeviceDist[];
    screenClass: DeviceDist[];
    inputType: DeviceDist[];
    appShell: DeviceDist[];
    browser: DeviceDist[];
  };
  multiDevice: { count: number; students: number }[];
  switches: { count: number; students: number };
};

export const getAdminOverview = (w: AdminAnalyticsWindow): Promise<OverviewData> =>
  fetchApi(`/admin/analytics/overview${analyticsQs(w)}`);

export const getAdminModules = (w: AdminAnalyticsWindow): Promise<ModulesData> =>
  fetchApi(`/admin/analytics/modules${analyticsQs(w)}`);

export const getAdminFunnel = (w: AdminAnalyticsWindow & { module: string }): Promise<FunnelData> => {
  const p = new URLSearchParams({ module: w.module });
  if (w.from) p.set('from', w.from);
  if (w.to) p.set('to', w.to);
  return fetchApi(`/admin/analytics/funnel?${p.toString()}`);
};

/** cohortStart 必填（YYYY-MM-DD，cohort = 首活跃日当天的学生）；days 缺省服务端取 '1,7,30'。 */
export const getAdminRetention = (cohortStart: string): Promise<RetentionData> =>
  fetchApi(`/admin/analytics/retention?cohortStart=${encodeURIComponent(cohortStart)}`);

export const getAdminCohortCompare = (
  w: AdminAnalyticsWindow & { metric: string; outcome: string },
): Promise<CohortCompareData> => {
  const p = new URLSearchParams({ metric: w.metric, outcome: w.outcome });
  if (w.from) p.set('from', w.from);
  if (w.to) p.set('to', w.to);
  return fetchApi(`/admin/analytics/cohort-compare?${p.toString()}`);
};

export const getAdminQuality = (w: AdminAnalyticsWindow): Promise<QualityData> =>
  fetchApi(`/admin/analytics/quality${analyticsQs(w)}`);

export const getAdminLlmTokens = (w: AdminAnalyticsWindow & { groupBy: string }): Promise<LlmTokensData> => {
  const p = new URLSearchParams({ groupBy: w.groupBy });
  if (w.from) p.set('from', w.from);
  if (w.to) p.set('to', w.to);
  return fetchApi(`/admin/analytics/llm-tokens?${p.toString()}`);
};

/** API 请求按模块聚合（M5）：calls/失败率/平均耗时；失败谓词与 /quality 同款；无分页。 */
export const getAdminApiUsage = (w: AdminAnalyticsWindow): Promise<ApiUsageData> =>
  fetchApi(`/admin/analytics/api-usage${analyticsQs(w)}`);

/** LLM 调用流水。⚠️ 无时间窗（服务端不带 from/to）：过滤参数是 scene/model/success，分页 20。 */
export const getAdminLlmCalls = (q: { page?: number; scene?: string; model?: string; success?: boolean }): Promise<Paged<Record<string, unknown>>> => {
  const p = new URLSearchParams();
  if (q.scene) p.set('scene', q.scene);
  if (q.model) p.set('model', q.model);
  if (q.success !== undefined) p.set('success', String(q.success));
  if (q.page !== undefined) p.set('page', String(q.page));
  const s = p.toString();
  return fetchApi(`/admin/analytics/llm-calls${s ? `?${s}` : ''}`);
};

/** 请求流水。⚠️ 无时间窗：过滤参数是 path（route LIKE）/status/minLatency，分页 20。 */
export const getAdminRequests = (q: { page?: number; path?: string; status?: number; minLatency?: number }): Promise<Paged<Record<string, unknown>>> => {
  const p = new URLSearchParams();
  if (q.path) p.set('path', q.path);
  if (q.status !== undefined) p.set('status', String(q.status));
  if (q.minLatency !== undefined) p.set('minLatency', String(q.minLatency));
  if (q.page !== undefined) p.set('page', String(q.page));
  const s = p.toString();
  return fetchApi(`/admin/analytics/requests${s ? `?${s}` : ''}`);
};

/** 事件流（全部 tier）。page 缺省 1。行是 behavior_events 原始行（蛇形列名，无 DTO 映射）。 */
export const getAdminEvents = (q: AdminAnalyticsWindow & { page?: number; event?: string; module?: string }): Promise<Paged<Record<string, unknown>>> => {
  const p = new URLSearchParams();
  if (q.event) p.set('event', q.event);
  if (q.module) p.set('module', q.module);
  if (q.from) p.set('from', q.from);
  if (q.to) p.set('to', q.to);
  if (q.page !== undefined) p.set('page', String(q.page));
  const s = p.toString();
  return fetchApi(`/admin/analytics/events${s ? `?${s}` : ''}`);
};

export const getAdminDevices = (w: AdminAnalyticsWindow): Promise<DevicesData> =>
  fetchApi(`/admin/analytics/devices${analyticsQs(w)}`);

// --- Practice History（学生端练习记录，2026-11-01） ---
// 契约见 docs/api/openapi.yaml 的 /student/practice-history*；改一边要同步另一边。

export type PracticeHistorySource = 'exam' | 'special' | 'paper_practice';

export interface PracticeHistoryItem {
  source: PracticeHistorySource;
  /** source='exam' 时区分整卷与选题测试。 */
  examScope?: ExamScope;
  sessionId: number;
  subjectId: number;
  title: string | null;
  module: string | null;
  startedAt: string;
  completedAt: string | null;
  /** 计分题数（已排除 method='no_standard_answer' 的无参考答案题）。 */
  totalCount: number;
  correctCount: number;
  /** 客观题题数与答对数；考试自评不混入客观题得分。 */
  objectiveCount?: number;
  objectiveCorrectCount?: number;
  /** 主观自评题数、已自评题数、其中自评做对数。 */
  selfAssessCount?: number;
  selfAssessedCount?: number;
  selfAssessCorrectCount?: number;
  /** 无参考答案、不判不计的题数（974 卷整卷无答案时 totalCount=0、unscoredCount=32（在架题；另有 3 道 is_active=0））。 */
  unscoredCount: number;
  /** 该记录包含的题目 id（列表行直接「推荐这套题」用；语文专项可能为空数组）。 */
  questionIds: number[];
}

export interface PracticeHistoryQuestion {
  questionId: number | null;
  questionOrder: number;
  answerText: string | null;
  isCorrect: boolean | null;
  score: number | null;
  method: string | null;
  /** 主观题最近一次自评；考试作答行 is_correct 保持 null，由独立自评表恢复。 */
  selfAssessment?: 'correct' | 'incorrect' | null;
  analysis: string | null;
  judgedAt: string | null;
  questionContent: string | null;
  /** 材料（语文/英语阅读材料、物化题内材料）；无材料为 null。 */
  materialText: string | null;
  /** 文章文档（Markdown）地址；无文章为 null */
  materialUrl: string | null;
  /** 材料位置：'before'=题干上方；null=题干下方 */
  materialPosition?: string | null;
  questionAnswer: string | null;
  questionAnalysis: string | null;
  /** 题库解题思路（questions.approach）；与 questionAnalysis 任一存在即可回放。 */
  questionApproach?: string | null;
  /** 题目来源（questions.source）：专项记录页展示，便于溯源。 */
  questionSource?: string | null;
  /** 该题在原试卷中的题号（专项记录）；考试/无卷关联为 null。 */
  questionNo?: number | null;
  refType: string | null;
  refId: number | null;
  sentenceIndex: number | null;
  passageTitle: string | null;
  passageSentence: string | null;
  /** 题目仍在架且归属本会话 → 可单题重做（不发分；2026-12-14 起会写一条单题记录）。 */
  canRedo: boolean;
  /** canRedo + 可练学科（数学/物理：有知识点；语文：全部知识点在积累与运用/古诗文）+ 不要求原题有答案 → 可同类型练习。 */
  canSimilar: boolean;
}

export interface PracticeHistoryDetail {
  session: PracticeHistoryItem;
  questions: PracticeHistoryQuestion[];
}

export interface PracticeHistoryListResult {
  items: PracticeHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

export function getPracticeHistory(params: {
  page?: number; pageSize?: number; subjectId?: number;
} = {}): Promise<PracticeHistoryListResult> {
  const q = new URLSearchParams();
  if (params.page !== undefined) q.set('page', String(params.page));
  if (params.pageSize !== undefined) q.set('pageSize', String(params.pageSize));
  if (params.subjectId !== undefined) q.set('subjectId', String(params.subjectId));
  const s = q.toString();
  return fetchApi<PracticeHistoryListResult>(`/student/practice-history${s ? `?${s}` : ''}`);
}

export function getPracticeHistoryDetail(
  source: PracticeHistorySource, sessionId: number,
): Promise<PracticeHistoryDetail> {
  return fetchApi<PracticeHistoryDetail>(`/student/practice-history/${source}/${sessionId}`);
}

/**
 * 单题重做（2026-11-06）：只回放这一道原题，**不发分**；答题页自 2026-12-14 起
 * 照常带 `sessionUid` 判题，因此会生成一条单题记录（可在练习记录回放）。
 * 返回体是答题页题单 + 结果页标题；`sessionId` 由页面固定写 null。
 */
export function redoPractice(
  source: PracticeHistorySource, sessionId: number, questionId: number,
): Promise<{ questions: TargetedPracticeQuestion[]; title: string }> {
  return fetchApi<{ questions: TargetedPracticeQuestion[]; title: string }>(
    `/student/practice-history/${source}/${sessionId}/questions/${questionId}/redo`,
    { method: 'POST' },
  );
}

/**
 * 同类型练习（2026-11-06）：按题目知识点出一份新题单，等同一轮专项训练。
 * `count` 只允许 1/2/3/5 且必须是学生当前可用档位（页面先按 `getMyPointRules` 取交集）。
 * `sessionId` 为 null = 本轮不发分（题目不足/建会话降级），答题照走。
 */
export function startSimilarPractice(
  source: PracticeHistorySource, sessionId: number, questionId: number, count: number,
): Promise<{ questions: TargetedPracticeQuestion[]; sessionId: number | null; title: string }> {
  return fetchApi<{ questions: TargetedPracticeQuestion[]; sessionId: number | null; title: string }>(
    `/student/practice-history/${source}/${sessionId}/questions/${questionId}/similar`,
    { method: 'POST', body: JSON.stringify({ count }) },
  );
}

// --- 精选题单 / featured sets（2026-11-28，契约见 docs/superpowers/plans/2026-11-28-curated-question-set.md） ---

export interface FeaturedSetListItem {
  publicationId: number;
  setId: number;
  title: string;
  subjectId: number;
  subjectName: string;
  questionCount: number;
  publishedAt: string;
  isRead: boolean;
}

export interface FeaturedSetPage {
  items: FeaturedSetListItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface FeaturedUnreadSummary {
  count: number;
  latest: { publicationId: number; title: string } | null;
}

export interface FeaturedRunPayload {
  mode: 'featured';
  sessionUid: string;
  subjectId: number;
  title: string;
  questions: TargetedPracticeQuestion[];
}

export interface ResearchFeaturedSetItem {
  setId: number;
  subjectId: number;
  subjectName: string;
  questionCount: number;
  recommendationCount: number;
  gradeDistribution: Array<{ gradeCode: string; count: number }>;
  reviewStatus: 'pending' | 'approved' | 'rejected';
  createdAt: string;
}

export interface ResearchFeaturedSetDetail extends ResearchFeaturedSetItem {
  questions: Array<{
    questionId: number;
    text: string;
    type: string;
    answer: string;
    approach: string | null;
    explanation: string | null;
  }>;
  publications: Array<{
    publicationId: number;
    gradeCode: string;
    title: string;
    reachCount: number;
    status: 'published' | 'withdrawn';
    publishedAt: string;
  }>;
}

/** 推荐入库：Nest `@Post` 默认 201；重复推荐同一题集幂等（alreadyRecommended=true）。 */
export function recommendFeaturedSet(questionIds: number[]): Promise<{ setId: number; alreadyRecommended: boolean }> {
  return fetchApi<{ setId: number; alreadyRecommended: boolean }>(
    '/student/featured-sets/recommend',
    { method: 'POST', body: JSON.stringify({ questionIds }) },
  );
}

export function listFeaturedSets(page = 1): Promise<FeaturedSetPage> {
  const qs = new URLSearchParams({ page: String(page) });
  return fetchApi<FeaturedSetPage>(`/student/featured-sets?${qs.toString()}`);
}

export function getFeaturedUnreadSummary(subjectId?: number): Promise<FeaturedUnreadSummary> {
  const qs = subjectId === undefined
    ? ''
    : `?${new URLSearchParams({ subjectId: String(subjectId) }).toString()}`;
  return fetchApi<FeaturedUnreadSummary>(`/student/featured-sets/unread-count${qs}`);
}

/** 开练：`@Post` 显式 200；服务端生成 sessionUid（运行器不得自行生成）。 */
export function openFeaturedSet(publicationId: number): Promise<FeaturedRunPayload> {
  return fetchApi<FeaturedRunPayload>(`/student/featured-sets/publications/${publicationId}/open`, {
    method: 'POST',
  });
}

export function listResearchFeaturedSets(
  status: string,
  page: number,
): Promise<{ items: ResearchFeaturedSetItem[]; total: number; page: number; pageSize: number }> {
  const qs = new URLSearchParams({ status, page: String(page) });
  return fetchApi<{ items: ResearchFeaturedSetItem[]; total: number; page: number; pageSize: number }>(
    `/research/featured-sets?${qs.toString()}`,
  );
}

export function getResearchFeaturedSet(id: number): Promise<ResearchFeaturedSetDetail> {
  return fetchApi<ResearchFeaturedSetDetail>(`/research/featured-sets/${id}`);
}

export function getResearchFeaturedPendingCount(): Promise<{ count: number }> {
  return fetchApi<{ count: number }>('/research/featured-sets/pending-count');
}

export function publishFeaturedSet(
  id: number,
  input: { title: string; gradeCode: string },
): Promise<{ publicationId: number }> {
  return fetchApi<{ publicationId: number }>(`/research/featured-sets/${id}/publish`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function rejectFeaturedSet(id: number): Promise<null> {
  return fetchApi<null>(`/research/featured-sets/${id}/reject`, { method: 'POST' });
}

export function reopenFeaturedSet(id: number): Promise<null> {
  return fetchApi<null>(`/research/featured-sets/${id}/reopen`, { method: 'POST' });
}

export function withdrawFeaturedPublication(id: number): Promise<null> {
  return fetchApi<null>(`/research/featured-sets/publications/${id}/withdraw`, { method: 'POST' });
}
