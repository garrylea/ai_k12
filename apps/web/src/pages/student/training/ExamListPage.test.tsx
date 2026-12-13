import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ExamListPage from './ExamListPage';
import {
  createExamSession,
  getExamPapers,
  getExamPaperDetail,
  getPaperPracticeStatuses,
  startPaperPractice,
} from '@/services/api';
import { getTrainingSubject } from '@/constants';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

/**
 * 考试列表页标题按学科配置渲染（不写学科分支）。
 * 英语/语文走 `getTrainingSubject().examListTitle`，防止新增学科时标题回落成「考试」。
 */

const getJudgeModeMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getExamPapers: vi.fn(),
    getExamPaperDetail: vi.fn(),
    getPaperPracticeStatuses: vi.fn(),
    startPaperPractice: vi.fn(),
    createExamSession: vi.fn(),
    getJudgeMode: getJudgeModeMock,
  };
});

const getExamPapersMock = vi.mocked(getExamPapers);
const getExamPaperDetailMock = vi.mocked(getExamPaperDetail);
const getPaperPracticeStatusesMock = vi.mocked(getPaperPracticeStatuses);
const startPaperPracticeMock = vi.mocked(startPaperPractice);
const createExamSessionMock = vi.mocked(createExamSession);

beforeEach(() => {
  getJudgeModeMock.mockReset();
  getJudgeModeMock.mockResolvedValue({
    localAvailable: true,
    cloudConfigured: false,
    cloudModelKey: null,
    consent: 'unasked',
    needsConsent: false,
    mode: 'local',
  });
  getExamPapersMock.mockReset();
  getExamPapersMock.mockResolvedValue([]);
  getExamPaperDetailMock.mockReset();
  getExamPaperDetailMock.mockResolvedValue({
    id: 12,
    title: '2025 海淀一模',
    durationMinutes: 90,
    questions: [],
  });
  getPaperPracticeStatusesMock.mockReset();
  getPaperPracticeStatusesMock.mockResolvedValue({ items: [] });
  startPaperPracticeMock.mockReset();
  startPaperPracticeMock.mockResolvedValue({ sessionId: 88 });
  createExamSessionMock.mockReset();
  createExamSessionMock.mockResolvedValue({
    sessionId: 99,
    deadlineAt: '2026-12-13T12:00:00.000Z',
    remainingSeconds: 5400,
    questions: [],
  });
});

afterEach(() => cleanup());

function renderAt(subjectId: number) {
  return render(
    <MemoryRouter initialEntries={[`/student/training/exam?subjectId=${subjectId}`]}>
      <Routes>
        <Route path="/student/training/exam" element={<ExamListPage />} />
        <Route path="/student/training/paper-practice/run/:sessionId" element={<div>分段练习页</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ExamListPage 标题读配置', () => {
  it.each([
    [3, '英语 · 真题'],
    [2, '语文 · 真题'],
  ])('subjectId=%i 显示「%s」', async (subjectId, title) => {
    renderAt(subjectId);
    expect(getTrainingSubject(subjectId)?.examListTitle).toBe(title);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByText('考试')).toBeNull();
  });

  it('请求带上了对应 subjectId', async () => {
    renderAt(3);
    expect(getExamPapersMock).toHaveBeenCalledWith(
      expect.objectContaining({ subjectId: 3 }),
    );
  });
});

describe('ExamListPage 分段练习入口', () => {
  const paper = {
    id: 12,
    title: '2025 海淀一模',
    year: 2025,
    district: '海淀',
    examType: '一模',
    gradeBand: null,
    questionCount: 43,
  };

  beforeEach(() => {
    getExamPapersMock.mockResolvedValue([paper]);
    getPaperPracticeStatusesMock.mockResolvedValue({
      items: [{
        paperId: 12,
        status: 'in_progress',
        sessionId: 77,
        completedQuestionCount: 12,
        totalQuestionCount: 43,
      }],
    });
  });

  it.each([1, 4])('subjectId=%i 显示进度并可选择每次题量', async (subjectId) => {
    const user = userEvent.setup();
    renderAt(subjectId);
    expect(await screen.findByText('分段练习 · 已完成 12/43')).toBeInTheDocument();
    await user.click(screen.getByText('2025 海淀一模'));
    await user.click(screen.getByRole('button', { name: '分段练习' }));
    expect(screen.getByRole('button', { name: '1 题' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '3 题' })).toBeInTheDocument();
  });

  it('开始分段练习后进入服务端返回的会话页', async () => {
    const user = userEvent.setup();
    renderAt(1);
    await user.click(await screen.findByText('2025 海淀一模'));
    await user.click(screen.getByRole('button', { name: '分段练习' }));
    await user.click(screen.getByRole('button', { name: '2 题' }));
    await user.click(screen.getByRole('button', { name: '开始分段练习' }));
    expect(startPaperPracticeMock).toHaveBeenCalledWith(12, 2);
    expect(await screen.findByText('分段练习页')).toBeInTheDocument();
  });

  it('needsConsent=true：整卷模拟等学生做出选择后才创建考试会话', async () => {
    getJudgeModeMock.mockResolvedValue({
      localAvailable: true,
      cloudConfigured: true,
      cloudModelKey: 'cloud-default',
      consent: 'unasked',
      needsConsent: true,
      mode: 'cloud',
    });
    const user = userEvent.setup();
    renderAt(1);

    await user.click(await screen.findByText('2025 海淀一模'));
    await user.click(await screen.findByRole('button', { name: '整卷模拟' }));
    await user.click(screen.getByRole('button', { name: '开始考试' }));

    // 弹窗等待期间不得创建会话（全局 host 未挂载，直接驱动 store 完成选择）
    expect(createExamSessionMock).not.toHaveBeenCalled();
    await act(async () => {
      useJudgeConsentStore.getState().skip();
    });

    await waitFor(() => expect(createExamSessionMock).toHaveBeenCalledWith(12, 90));
  });

  it('语文不显示分段练习入口', async () => {
    const user = userEvent.setup();
    renderAt(2);
    await user.click(await screen.findByText('2025 海淀一模'));
    expect(screen.queryByRole('button', { name: '分段练习' })).toBeNull();
    expect(screen.getByText('考试时长')).toBeInTheDocument();
  });
});
