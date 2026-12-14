// 题目来源的展示口径：questions.source（卷名或入库渠道串）与错题本 source 都可能到这里，
// 渠道串直接给学生看没有意义，统一换成能读懂的中文标签（2026-12-14）。
const SOURCE_LABELS: Record<string, string> = {
  auxiliary: '专项补充题',
  freeform: '答疑录入',
  freeform_figure: '答疑录入',
  practice: '练习录入',
  remediation: '补偿练习',
  variation: '变式练习',
  history_practice: '同类型练习生成',
  discuss: '主线讨论',
  exam: '真题考试',
  targeted: '专项练习',
  error_practice: '错题重练',
  paper_practice: '试卷分段练习',
};

export function formatQuestionSource(source: string | null | undefined): string | null {
  if (!source) return null;
  return SOURCE_LABELS[source] ?? source;
}

/**
 * 卷内题号展示串（paper_questions.question_no）。
 * 专项练习的题从各份试卷里抽出来，作答页的「第 i/n 题」是本次练习的位次，
 * 与卷内题号不是一回事，所以带「试卷」二字区分（2026-11-16 用户要求）。
 */
export function formatPaperQuestionNo(
  questionNo: number | null | undefined,
  subNo?: number | null,
): string | null {
  if (questionNo == null) return null;
  return subNo ? `试卷第 ${questionNo} 题(${subNo})` : `试卷第 ${questionNo} 题`;
}

/** 题目标识键：同题号的小问必须可区分（26(1)/26(2)），作答 Map 与 React key 都用它。 */
export function paperQuestionKey(
  questionNo: number | null | undefined,
  subNo?: number | null,
): string {
  return subNo ? `${questionNo}(${subNo})` : String(questionNo);
}
