/**
 * 从「题干 + 选项」混合文本中拆出选项。
 * 只在能确认连续 A→B→C→D 四个标记时拆；否则返回 null，调用方保持原文不动。
 * 规则与数据管线 question_splitter.split_options 的主流程同口径，不处理图选项等特殊版式。
 */
export interface SplitOption {
  label: string;
  text: string;
}

export interface SplitOptionsResult {
  stem: string;
  options: SplitOption[];
}

interface OptionMark {
  start: number;
  end: number;
  label: string;
}

/** 三个标记体系分别找（同一题不会混用）：括号式 / 行内裸字母 / 独占行裸字母。 */
const MARK_PATTERNS: readonly RegExp[] = [
  /[（(]([A-Da-d])[）)]/g,
  /(?<![A-Za-z0-9])([A-D])[.．、，](?=\s*\S)/g,
  /^[ \t]*([A-D])[ \t]*[.．、，]?[ \t]*$/gm,
];

/** 第一个选项标记前若有小问号 (1)，说明 A–D 属于小问内部，不能抽成整题选项。 */
const SUB_QUESTION_RE = /(?:^|\n)[ \t]*[（(]?\s*1\s*[）)][ \t]*\S/;

function findMarks(content: string, pattern: RegExp): OptionMark[] | null {
  const marks: OptionMark[] = [];
  for (const match of content.matchAll(pattern)) {
    const label = (match[1] ?? '').toUpperCase();
    const start = match.index;
    if (!label || start === undefined) continue;
    marks.push({ start, end: start + match[0].length, label });
  }
  for (let i = 0; i + 3 < marks.length; i += 1) {
    if (
      marks[i].label === 'A' &&
      marks[i + 1].label === 'B' &&
      marks[i + 2].label === 'C' &&
      marks[i + 3].label === 'D'
    ) {
      return marks.slice(i, i + 4);
    }
  }
  return null;
}

function buildResult(content: string, marks: OptionMark[]): SplitOptionsResult | null {
  const stem = content.slice(0, marks[0].start).trim();
  if (!stem || SUB_QUESTION_RE.test(stem)) return null;
  const options: SplitOption[] = marks.map((mark, i) => ({
    label: mark.label,
    text: content.slice(mark.end, i < marks.length - 1 ? marks[i + 1].start : content.length).trim(),
  }));
  if (options.some((option) => option.text === '')) return null;
  return { stem, options };
}

export function splitOptionsFromContent(content: string): SplitOptionsResult | null {
  for (const pattern of MARK_PATTERNS) {
    const marks = findMarks(content, pattern);
    if (!marks) continue;
    const result = buildResult(content, marks);
    if (result) return result;
  }
  return null;
}
