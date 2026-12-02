import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import PaperPracticeRunPage from './PaperPracticeRunPage';
import {
  completePaperPractice,
  getMyPoints,
  getPaperPracticeSession,
  judgeTraining,
  selfAssessTraining,
  updatePaperPracticeBatchSize,
  type JudgeResult,
  type PaperPracticeQuestion,
  type PaperPracticeSession,
} from '@/services/api';
import { usePointsStore } from '@/store/pointsStore';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getPaperPracticeSession: vi.fn(),
    judgeTraining: vi.fn(),
    selfAssessTraining: vi.fn(),
    completePaperPractice: vi.fn(),
    updatePaperPracticeBatchSize: vi.fn(),
    getMyPoints: vi.fn(),
  };
});

const getSessionMock = vi.mocked(getPaperPracticeSession);
const judgeMock = vi.mocked(judgeTraining);
const selfAssessMock = vi.mocked(selfAssessTraining);
const completeMock = vi.mocked(completePaperPractice);
const updateBatchMock = vi.mocked(updatePaperPracticeBatchSize);
const getMyPointsMock = vi.mocked(getMyPoints);

function question(overrides: Partial<PaperPracticeQuestion> = {}): PaperPracticeQuestion {
  return {
    questionId: 101,
    questionNo: 1,
    subNo: 0,
    text: '1 + 1 = ?',
    type: 'choice',
    options: [{ label: 'A', text: '1' }, { label: 'B', text: '2' }],
    materialText: null,
    materialUrl: null,
    materialPosition: null,
    ...overrides,
  };
}

function session(overrides: Partial<PaperPracticeSession> = {}): PaperPracticeSession {
  return {
    sessionId: 88,
    sessionUid: 'paper-practice:7:12:1',
    paperId: 12,
    paperTitle: '2025 海淀一模',
    subjectId: 1,
    status: 'in_progress',
    batchSize: 2,
    completedQuestionCount: 0,
    totalQuestionCount: 3,
    questions: [question()],
    needsCompletion: false,
    ...overrides,
  };
}

function judged(overrides: Partial<JudgeResult> = {}): JudgeResult {
  return {
    questionId: 101,
    isCorrect: true,
    method: 'exact',
    referenceAnswer: 'B',
    pointsAwarded: 0,
    ...overrides,
  } as JudgeResult;
}

function renderPage() {
  const router = createMemoryRouter(
    [
      { path: '/student/training/paper-practice/run/:sessionId', element: <PaperPracticeRunPage /> },
      { path: '/student/training/exam', element: <div>考试列表</div> },
    ],
    { initialEntries: ['/student/training/paper-practice/run/88?subjectId=1'] },
  );
  return render(<RouterProvider router={router} />);
}

async function submitCurrentChoice() {
  fireEvent.click(screen.getAllByRole('radio')[1]);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '提交' }));
  });
}

beforeEach(() => {
  getSessionMock.mockReset();
  judgeMock.mockReset();
  selfAssessMock.mockReset();
  completeMock.mockReset();
  updateBatchMock.mockReset();
  getMyPointsMock.mockReset();
  getSessionMock.mockResolvedValue(session());
  judgeMock.mockResolvedValue(judged());
  selfAssessMock.mockResolvedValue({});
  updateBatchMock.mockResolvedValue(session({ batchSize: 3 }));
  getMyPointsMock.mockResolvedValue({
    balance: 100,
    totalEarned: 100,
    todayEarned: 50,
    level: { code: 'zhutie', name: '铸铁', index: 1, threshold: 0 },
    nextLevel: null,
    pointsToNextLevel: null,
    progressPercent: 100,
  });
});

afterEach(() => {
  cleanup();
  usePointsStore.setState({ queue: [], revision: 0 });
});

describe('PaperPracticeRunPage', () => {
  it('uses original paper question numbers and submits with paper_practice context', async () => {
    getSessionMock.mockResolvedValue(session({
      questions: [
        question({ questionNo: 26, subNo: 1 }),
        question({ questionId: 102, questionNo: 27 }),
      ],
    }));
    renderPage();

    expect(await screen.findByText('第 26 题(1)')).toBeInTheDocument();
    await submitCurrentChoice();

    expect(judgeMock).toHaveBeenCalledWith(expect.objectContaining({
      questionId: 101,
      subjectId: 1,
      source: 'paper_practice',
      sessionUid: 'paper-practice:7:12:1',
      questionOrder: 26,
    }));
    expect(await screen.findByText(/回答正确/)).toBeInTheDocument();
    expect(screen.getByText(/正确答案：B/)).toBeInTheDocument();
  });

  it('shows the batch summary and loads the next original-question group', async () => {
    getSessionMock
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(session({
        completedQuestionCount: 1,
        questions: [question({ questionId: 102, questionNo: 2 })],
      }));
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect(await screen.findByText('本组完成')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '继续下一组' }));
    expect(await screen.findByText('第 2 题')).toBeInTheDocument();
  });

  it('updates the batch size for subsequent groups without replacing current questions', async () => {
    renderPage();
    await screen.findByText('第 1 题');

    fireEvent.change(screen.getByLabelText('后续题量'), { target: { value: '3' } });

    expect(updateBatchMock).toHaveBeenCalledWith(88, 3);
    expect(screen.getByText('第 1 题')).toBeInTheDocument();
  });

  it('completes the whole paper when no question groups remain', async () => {
    getSessionMock
      .mockResolvedValueOnce(session())
      .mockResolvedValueOnce(session({ needsCompletion: true, questions: [] }));
    completeMock.mockResolvedValue({
      completed: true,
      summary: {
        completedQuestionCount: 3,
        totalQuestionCount: 3,
        objectiveCorrectCount: 3,
        objectiveTotalCount: 3,
        selfAssessmentCount: 0,
        unscoredCount: 0,
      },
      points: { pointsAwarded: 50, balance: 150, totalEarned: 150, levelUp: null },
    });
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect((await screen.findAllByRole('heading', { name: '整卷完成' })).length).toBeGreaterThan(0);
    expect(completeMock).toHaveBeenCalledWith(88);
    expect(screen.getAllByText('3/3').length).toBeGreaterThan(0);
  });

  it('shows the latest answer result inside the one-question batch summary', async () => {
    getSessionMock.mockResolvedValue(session());
    renderPage();

    await screen.findByText('第 1 题');
    await submitCurrentChoice();

    expect(await screen.findByText('本组完成')).toBeInTheDocument();
    expect(screen.getByText(/回答正确/)).toBeInTheDocument();
    expect(screen.getByText(/正确答案：B/)).toBeInTheDocument();
  });
});
