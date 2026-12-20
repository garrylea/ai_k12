export type ExamScope = 'full' | 'selected';

export const FULL_SCOPE_KEY = 'full';
export const SELECTED_SCOPE_PREFIX = 'selected:';

export class InvalidExamScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidExamScopeError';
  }
}

export function examScopeOf(scopeKey: string): ExamScope {
  return scopeKey.startsWith(SELECTED_SCOPE_PREFIX) ? 'selected' : 'full';
}

export function selectedScopeKey(questionNos: number[]): string {
  const unique = [...new Set(questionNos)].sort((a, b) => a - b);
  return `${SELECTED_SCOPE_PREFIX}${unique.join(',')}`;
}

export function parseScopeQuestionNos(scopeKey: string): number[] {
  if (!scopeKey.startsWith(SELECTED_SCOPE_PREFIX)) return [];
  const raw = scopeKey.slice(SELECTED_SCOPE_PREFIX.length);
  if (!raw) return [];
  return [...new Set(
    raw.split(',').map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0),
  )].sort((a, b) => a - b);
}

/** null=整卷；合法返回排序去重的正整数数组；非法抛 InvalidExamScopeError。 */
export function parseSessionQuestionIdList(raw: unknown): number[] | null {
  if (raw === null || raw === undefined) return null;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new InvalidExamScopeError('question_ids 不是合法 JSON');
    }
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new InvalidExamScopeError('question_ids 必须是非空数组');
  }
  if (value.some((v) => typeof v !== 'number' || !Number.isInteger(v) || v <= 0)) {
    throw new InvalidExamScopeError('question_ids 含非法题目 id');
  }
  const ids = value as number[];
  return [...new Set(ids)].sort((a, b) => a - b);
}

function formatQuestionNoSummary(nos: number[]): string {
  if (nos.length === 0) return '';
  const head = nos.length <= 6
    ? nos.join('、')
    : `${nos.slice(0, 3).join('、')} 等 ${nos.length} 题`;
  return nos.length <= 6 ? `第 ${head} 题` : `第 ${head}`;
}

export function examPracticeTitle(paperTitle: string, scopeKey: string): string {
  const base = paperTitle.trim();
  if (examScopeOf(scopeKey) !== 'selected') return base;
  const summary = formatQuestionNoSummary(parseScopeQuestionNos(scopeKey));
  const title = summary ? `选题测试：${base || '真题'} · ${summary}` : `选题测试：${base || '真题'}`;
  return title.slice(0, 120);
}
