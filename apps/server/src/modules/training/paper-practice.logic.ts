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
