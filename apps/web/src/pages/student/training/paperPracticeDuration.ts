// apps/web/src/pages/student/training/paperPracticeDuration.ts
//
// 分段练习「本组限时」默认值（分钟/题），与后端
// apps/server/src/modules/training/paper-practice.logic.ts 的
// PAPER_PRACTICE_TYPE_MINUTES / defaultGroupDurationMinutes 保持同一口径。
// 准备页在开始前要展示默认档位与三档预设，必须在本地按题型算出下一组默认时长。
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

export interface DurationQuestion {
  questionNo: number;
  subNo?: number | null;
  type: string;
}

/**
 * 下一组默认时长：按原卷题号分组、按题号升序，跳过已完成的前 completedGroupCount 组，
 * 取接下来 batchSize 组；同题号多小问算一道题只计一次（题型不同取最长）。
 */
export function nextBatchDefaultMinutes(
  questions: DurationQuestion[],
  batchSize: number,
  completedGroupCount: number,
): number {
  const byNo = new Map<number, DurationQuestion[]>();
  for (const q of questions) {
    const group = byNo.get(q.questionNo) ?? [];
    group.push(q);
    byNo.set(q.questionNo, group);
  }
  const groups = [...byNo.entries()]
    .sort(([a], [b]) => a - b)
    .slice(Math.max(0, completedGroupCount), Math.max(0, completedGroupCount) + Math.max(1, batchSize));
  const total = groups.reduce((sum, [, group]) => {
    const minutes = group.length > 0
      ? Math.max(...group.map((q) => questionDefaultMinutes(q.type)))
      : 0;
    return sum + minutes;
  }, 0);
  return total > 0 ? total : 10;
}
