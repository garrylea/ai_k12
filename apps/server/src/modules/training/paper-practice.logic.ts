export interface PaperPracticeQuestionRow {
  questionId: number;
  questionNo: number;
  subNo: number;
  text: string;
  type: string;
  options: string | null;
  materialText: string | null;
  materialUrl: string | null;
  subjectId: number;
  hasAnswer: number;
  source: string | null;
}

export interface PaperQuestionGroup {
  questionNo: number;
  questions: PaperPracticeQuestionRow[];
}

export interface PaperPracticeAnswerState {
  judgedAt: Date | null;
  method: string | null;
  selfAssessState: string | null;
}

function compareQuestionRows(a: PaperPracticeQuestionRow, b: PaperPracticeQuestionRow): number {
  return a.questionNo - b.questionNo || a.subNo - b.subNo || a.questionId - b.questionId;
}

/** 分段练习分组默认时长（分钟/题）：按题型给默认值，学生在每组开始前可改。 */
export const PAPER_PRACTICE_TYPE_MINUTES: Record<string, number> = {
  choice: 5,
  multi_choice: 5,
  true_false: 5,
  fill_blank: 10,
  calculation: 10,
  short_answer: 10,
  proof: 15,
  circle_synthesis: 15,
  algebra_synthesis: 20,
  geometry_synthesis: 20,
  new_definition: 25,
};

export function questionDefaultMinutes(type: string): number {
  return PAPER_PRACTICE_TYPE_MINUTES[type] ?? 10;
}

/**
 * 一组（1–3 个原卷题号组）的默认时长：按原卷题号组累加。
 * 同一原卷题号的多个小问算一道题，只计一次时长（若小问题型不同取最长）。
 */
export function defaultGroupDurationMinutes(groups: PaperQuestionGroup[]): number {
  return groups.reduce((sum, group) => {
    const minutes = group.questions.length > 0
      ? Math.max(...group.questions.map((q) => questionDefaultMinutes(q.type)))
      : 0;
    return sum + minutes;
  }, 0);
}

export function groupPaperQuestions(rows: PaperPracticeQuestionRow[]): PaperQuestionGroup[] {
  const byQuestionNo = new Map<number, PaperPracticeQuestionRow[]>();
  for (const row of rows) {
    const group = byQuestionNo.get(row.questionNo) ?? [];
    group.push(row);
    byQuestionNo.set(row.questionNo, group);
  }

  return [...byQuestionNo.entries()]
    .sort(([a], [b]) => a - b)
    .map(([questionNo, questions]) => ({
      questionNo,
      questions: [...questions].sort(compareQuestionRows),
    }));
}

function isQuestionComplete(
  questionId: number,
  answers: ReadonlyMap<number, PaperPracticeAnswerState>,
): boolean {
  const answer = answers.get(questionId);
  if (!answer?.judgedAt) return false;
  if (answer.method === 'self_assess') {
    return answer.selfAssessState === 'confirmed_correct'
      || answer.selfAssessState === 'confirmed_incorrect';
  }
  return true;
}

export function isPaperQuestionGroupComplete(
  group: PaperQuestionGroup,
  answers: ReadonlyMap<number, PaperPracticeAnswerState>,
): boolean {
  return group.questions.every((q) => isQuestionComplete(q.questionId, answers));
}

/**
 * 组内每道题是否都已提交过（含待结果页确认的自评 default_incorrect）。
 * 用于刷新时判断：学生已经答完本组、应进入结果页（而非重新作答）。
 */
export function isPaperQuestionGroupAnswered(
  group: PaperQuestionGroup,
  answers: ReadonlyMap<number, PaperPracticeAnswerState>,
): boolean {
  return group.questions.every((q) => {
    const answer = answers.get(q.questionId);
    return !!answer?.judgedAt && answer.method != null && answer.method !== '';
  });
}

export function calculatePaperPracticeProgress(
  groups: PaperQuestionGroup[],
  answers: ReadonlyMap<number, PaperPracticeAnswerState>,
): { completedQuestionCount: number; totalQuestionCount: number } {
  return {
    completedQuestionCount: groups.filter((g) => isPaperQuestionGroupComplete(g, answers)).length,
    totalQuestionCount: groups.length,
  };
}

export function selectNextPaperPracticeGroups(
  groups: PaperQuestionGroup[],
  answers: ReadonlyMap<number, PaperPracticeAnswerState>,
  batchSize: 1 | 2 | 3,
): PaperQuestionGroup[] {
  return groups
    .filter((g) => !isPaperQuestionGroupComplete(g, answers))
    .slice(0, batchSize);
}
