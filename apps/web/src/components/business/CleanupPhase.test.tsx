import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CleanupPhase } from './CleanupPhase';
import { judgePractice, getTrainingExplanations, type JudgeResult, type PreviousErrorDetail } from '@/services/api';
import { usePointsStore } from '@/store/pointsStore';

/**
 * 错题清零阶段的发分可见性（终审修复 Finding 1）。
 *
 * 主线清零是 `error_fix` 的第二个入口（spec §6.5）：后端在 judge 响应里回带
 * `pointsAwarded` / `awardReason`。本组件必须把这两个字段交给共享决策表——
 * 之前只 `return judgePractice(...)` 就丢掉了，学生清掉错题、账本 +3，界面却毫无动静。
 *
 * 这里把 `QuestionRunner` 换成最小桩：本用例的被测对象是 CleanupPhase 的接线，
 * 不是答题核心（后者有自己的测试）。
 *
 * vitest globals:false —— 必须显式 import + 自己写 afterEach(cleanup)。
 */
vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    judgePractice: vi.fn(),
    bumpErrorLevels: vi.fn(),
    getTrainingExplanations: vi.fn(),
    selfAssessPractice: vi.fn(),
  };
});

vi.mock('./answer/QuestionRunner', () => ({
  QuestionRunner: ({
    onSubmit,
    onFinish,
  }: {
    onSubmit: (q: { n: string; text: string }, answer: string) => Promise<unknown>;
    onFinish: (results: Record<string, { isCorrect: boolean; method: string; errorType: null; studentAnswer: string }>) => void;
  }) => (
    <>
      <button type="button" onClick={() => void onSubmit({ n: '1', text: '题面' }, '我的答案')}>
        提交
      </button>
      {/* 收尾（末题判题全部完成）→ 父层 handleFinish */}
      <button
        type="button"
        onClick={() => onFinish({ '1': { isCorrect: false, method: 'exact', errorType: null, studentAnswer: '我的答案' } })}
      >
        完成
      </button>
    </>
  ),
}));

const judgePracticeMock = vi.mocked(judgePractice);

// 捕获 AnswerResultList 收到的 props（仍渲染真实组件，不影响既有用例）
const resultListProps = vi.hoisted(() => ({
  latest: null as { explanationQuestionIdByN?: Record<string, number> } | null,
}));
vi.mock('./AnswerResultList', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./AnswerResultList')>();
  return {
    ...actual,
    AnswerResultList: (props: Parameters<typeof actual.AnswerResultList>[0]) => {
      resultListProps.latest = props;
      return actual.AnswerResultList(props);
    },
  };
});

const ERROR: PreviousErrorDetail = {
  errorBookId: 1,
  cardId: 10,
  questionN: '1',
  questionText: '题面',
  questionId: 100,
  lessonId: 7,
};

function renderPhase() {
  return render(
    <CleanupPhase errors={[ERROR]} lessonId={7} subjectId={3} onComplete={() => {}} />,
  );
}

afterEach(() => {
  cleanup();
  usePointsStore.setState({ queue: [], revision: 0 });
});

beforeEach(() => {
  judgePracticeMock.mockReset();
  usePointsStore.setState({ queue: [], revision: 0 });
});

describe('CleanupPhase 发分反馈', () => {
  it('清零判题带 pointsAwarded > 0 → 弹「错题订正」轻反馈（不再静默吞掉）', async () => {
    judgePracticeMock.mockResolvedValue({
      questionId: 100,
      isCorrect: true,
      method: 'exact',
      pointsAwarded: 3,
    });

    renderPhase();
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => expect(usePointsStore.getState().queue).toHaveLength(1));
    expect(usePointsStore.getState().queue[0]).toMatchObject({ points: 3, title: '错题订正' });
  });

  it('判题回 0 分且无 reason（本无未清错题 / 幂等命中）→ 静默，不弹「已达上限」假文案', async () => {
    const result: JudgeResult = {
      questionId: 100,
      isCorrect: true,
      method: 'exact',
      pointsAwarded: 0,
      awardReason: 'not_cleared',
    };
    judgePracticeMock.mockResolvedValue(result);

    renderPhase();
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => expect(judgePracticeMock).toHaveBeenCalledTimes(1));
    expect(usePointsStore.getState().queue).toHaveLength(0);
  });

  it('判题回 0 分 + daily_limit → 弹中性「已达上限」文案（决策表原样生效）', async () => {
    judgePracticeMock.mockResolvedValue({
      questionId: 100,
      isCorrect: true,
      method: 'exact',
      pointsAwarded: 0,
      awardReason: 'daily_limit',
    });

    renderPhase();
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => expect(usePointsStore.getState().queue).toHaveLength(1));
    expect(usePointsStore.getState().queue[0]).toMatchObject({ points: 0, title: '错题订正' });
  });

  it('结果页不传 explanationQuestionIdByN：无内容题不出现「查看解析」按钮', async () => {
    vi.mocked(getTrainingExplanations).mockResolvedValue({ explanations: {}, approaches: {} });

    renderPhase();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    expect(resultListProps.latest?.explanationQuestionIdByN).toBeUndefined();
    expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull();
  });

  /**
   * 2026-11-28：与专项页同款——解析请求不得挡住结果页（当时后端还会等 in-flight 生成，60s 兜底）。
   */
  it('解析请求未返回 → 结果页立即出现，不卡在「判题中」', async () => {
    vi.mocked(getTrainingExplanations).mockReturnValue(new Promise(() => {}));

    renderPhase();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));

    expect(await screen.findByText('答题结果')).toBeInTheDocument();
    expect(screen.queryByText('判题中，请稍候…')).toBeNull();
  });
});
