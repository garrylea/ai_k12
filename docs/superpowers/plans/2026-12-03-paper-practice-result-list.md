# 分段练习结果列表 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将分段练习完成页替换为专项同款逐题结果列表，并支持错题解析、精选题推荐、继续下一组与今天到这里图标操作。

**Architecture:** 分段练习页保留 `QuestionRunner` 和现有判题链路，只对当前小组保存题目快照与判题结果，然后复用 `AnswerResultList`。错题解析继续调用只读批量解析接口；精选推荐复用 `RecommendFeaturedSetButton`。`AnswerResultList` 仅增加主操作图标/可访问名覆盖能力，不改变默认确认行为。

**Tech Stack:** React 18、TypeScript、React Router、Vitest、Testing Library、Tailwind CSS。

## Global Constraints

- 不改变判题、自评、错题本、积分和分段会话规则。
- 解析拉取只读，不等待生成，不阻断结果列表。
- 图标只用线性 SVG，不使用 emoji；图标按钮必须保留 `aria-label` 与 `title`。
- 结果列表不新增题号展示，沿用专项结果页口径。
- 保留工作区已有未提交改动，不触碰数据管线文件。

---

### Task 1: AnswerResultList 主操作可设图标

**Files:**
- Modify: `apps/web/src/components/business/AnswerResultList.tsx`
- Test: `apps/web/src/components/business/AnswerResultList.test.tsx`

**Interfaces:**
- Produces: `primaryLabel?: string`、`primaryIcon?: ReactNode`、`primaryIconOnly?: boolean`。
- Default behavior remains the text-only `确认` button.

- [x] **Step 1: Write the failing test**

```tsx
it('主操作可用纯图标并保留可访问名', () => {
  render(
    <AnswerResultList
      questions={[{ n: '1', text: '题面' }]}
      answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
      onClose={() => {}}
      primaryLabel="继续下一组"
      primaryIcon={<svg data-testid="next-icon" />}
      primaryIconOnly
    />,
  );
  const button = screen.getByRole('button', { name: '继续下一组' });
  expect(button).toHaveTextContent('');
  expect(button.querySelector('[data-testid="next-icon"]')).not.toBeNull();
});
```

- [x] **Step 2: Run test to verify RED**

Run: `cd apps/web && npm test -- src/components/business/AnswerResultList.test.tsx`
Expected: FAIL because the button still renders the default `确认` label.

- [x] **Step 3: Implement the optional primary action props**

Only render `primaryLabel` text when `primaryIconOnly` is false. Add `aria-label`/`title`
from `primaryLabel` when icon-only.

- [x] **Step 4: Run test to verify GREEN**

Run: `cd apps/web && npm test -- src/components/business/AnswerResultList.test.tsx`
Expected: PASS.

### Task 2: 分段练习复用结果列表

**Files:**
- Modify: `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx`
- Test: `apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx`

**Interfaces:**
- Consumes: `AnswerResultList` primary action props and `RecommendFeaturedSetButton`.
- Produces: batch result view with current-batch question snapshot, answer records,
  explanations, approaches, recommendation, icon-only continue and exit actions.

- [x] **Step 1: Write failing page tests**

Cover:

1. Completed batch renders `答题结果` and `继续下一组`, not the old `本组完成` statistics card.
2. Wrong answer fetches `getTrainingExplanations([101])` and the expanded solution is visible.
3. Recommendation sends the current batch question IDs.
4. Continue and today actions are icon-only but retain accessible names.

- [x] **Step 2: Run test to verify RED**

Run: `cd apps/web && npm test -- src/pages/student/training/PaperPracticeRunPage.test.tsx`
Expected: FAIL because the page still renders `本组完成`.

- [x] **Step 3: Implement the result view**

Snapshot `questions` and `batchResults` in `handleFinish`; map `RunnerAnswerRecord` to
`AnswerResultList` records with `unscored = method === 'unanswered'`; fetch explanations
for failed-judging-excluded wrong/self-assessed questions after rendering.

Use `RecommendFeaturedSetButton` with `iconOnly` and the snapshot question IDs. Configure
`AnswerResultList` primary action as a circular icon-only right arrow named `继续下一组`;
put an icon-only left-exit button named `今天到这里` first in `footerExtra`, followed by the
recommendation icon.

- [x] **Step 4: Run focused tests**

Run: `cd apps/web && npm test -- src/pages/student/training/PaperPracticeRunPage.test.tsx`
Expected: PASS.

### Task 3: Final group and verification

**Files:**
- Modify: `apps/web/src/pages/student/training/PaperPracticeRunPage.tsx`
- Test: `apps/web/src/pages/student/training/PaperPracticeRunPage.test.tsx`

- [x] **Step 1: Extend the completion test**

Assert the final group still shows `答题结果`, whole-paper summary, recommendation, and
`返回试卷列表`.

- [x] **Step 2: Run focused tests**

Run: `cd apps/web && npm test -- src/components/business/AnswerResultList.test.tsx src/pages/student/training/PaperPracticeRunPage.test.tsx`
Expected: PASS.

- [x] **Step 3: Run type/build verification**

Run: `cd apps/web && npm run build`
Expected: exit 0.
