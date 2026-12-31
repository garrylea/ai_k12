import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ExamSetupPage from './ExamSetupPage';
import {
  ApiError, createExamSession, getExamPaperDetail, getInProgressExamSessions, getJudgeMode,
  getPaperPracticeStatuses, startPaperPractice, startPaperPracticeGroup,
  type ExamPaperDetail, type ExamSessionInfo, type PaperPracticeSession,
} from '@/services/api';
import { useJudgeConsentStore } from '@/store/judgeConsentStore';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getExamPaperDetail: vi.fn(),
    getPaperPracticeStatuses: vi.fn(),
    getInProgressExamSessions: vi.fn(),
    startPaperPractice: vi.fn(),
    startPaperPracticeGroup: vi.fn(),
    createExamSession: vi.fn(),
    getJudgeMode: vi.fn(),
  };
});

afterEach(() => cleanup());

const detail = {
  id: 12, title: '2025 海淀一模', subjectId: 1, durationMinutes: 90,
  questions: [
    { questionId: 1, questionNo: 12, subNo: 0, text: '第 12 题题干', type: 'proof', options: null, materialText: null, materialUrl: null, hasAnswer: true },
    { questionId: 2, questionNo: 12, subNo: 1, text: '第 12 题第(1)问', type: 'proof', options: null, materialText: null, materialUrl: null, hasAnswer: true },
    { questionId: 3, questionNo: 26, subNo: 0, text: '第 26 题题干', type: 'choice', options: null, materialText: null, materialUrl: null, hasAnswer: true },
  ],
};

function renderPage(query: string = 'subjectId=1') {
  return render(
    <MemoryRouter initialEntries={[`/student/training/exam/setup/12?${query}`]}>
      <Routes>
        <Route path="/student/training/exam/setup/:paperId" element={<ExamSetupPage />} />
        <Route path="/student/training/exam/run/:sessionId" element={<div>考试运行页</div>} />
        <Route path="/student/training/paper-practice/run/:sessionId" element={<div>分段练习页</div>} />
        <Route path="/student/training/exam" element={<div>真题列表页</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useJudgeConsentStore.getState().reset();
  vi.mocked(getJudgeMode).mockReset();
  vi.mocked(getJudgeMode).mockResolvedValue({
    localAvailable: true, cloudConfigured: false, cloudModelKey: null, needsConsent: false, mode: 'local',
  });
  vi.mocked(getExamPaperDetail).mockReset();
  vi.mocked(getExamPaperDetail).mockResolvedValue(detail as unknown as ExamPaperDetail);
  vi.mocked(getPaperPracticeStatuses).mockReset();
  vi.mocked(getPaperPracticeStatuses).mockResolvedValue({ items: [] });
  vi.mocked(getInProgressExamSessions).mockReset();
  vi.mocked(getInProgressExamSessions).mockResolvedValue({ items: [] });
  vi.mocked(startPaperPractice).mockReset();
  vi.mocked(startPaperPractice).mockResolvedValue({ sessionId: 88 });
  vi.mocked(startPaperPracticeGroup).mockReset();
  vi.mocked(startPaperPracticeGroup).mockResolvedValue({} as PaperPracticeSession);
  vi.mocked(createExamSession).mockReset();
  vi.mocked(createExamSession).mockResolvedValue({ sessionId: 99, deadlineAt: new Date().toISOString(), remainingSeconds: 900, questions: [] } as unknown as ExamSessionInfo);
});

describe('ExamSetupPage', () => {
  it('默认分段练习：点击开始跳转', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('2025 海淀一模');
    expect(screen.getByRole('radio', { name: /分段练习/ })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: /分段练习/ }));
    await user.click(screen.getByRole('button', { name: '3 题' }));
    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitFor(() => expect(startPaperPractice).toHaveBeenCalledWith(12, 3));
    // 题号 12（proof 15）+ 26（choice 5）= 20 分钟默认本组限时
    await waitFor(() => expect(startPaperPracticeGroup).toHaveBeenCalledWith(88, 20));
    expect(await screen.findByText('分段练习页')).toBeTruthy();
  });

  it('分段练习：本组限时与选题测试同款预设，自定义优先且越界禁用开始', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('2025 海淀一模');
    // 默认 1 题：下一组为第 12 题（proof 15 分钟）→ 预设 15/30/45
    expect(screen.getByRole('button', { name: '15 分钟' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '30 分钟' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '45 分钟' })).toBeTruthy();
    const custom = screen.getByLabelText('自定义本组时长');
    await user.type(custom, '301');
    expect(screen.getByText('请输入 1–300 的整数分钟')).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始' })).toHaveProperty('disabled', true);
    await user.clear(custom);
    await user.type(custom, '25');
    expect(screen.getByRole('button', { name: '15 分钟' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitFor(() => expect(startPaperPractice).toHaveBeenCalledWith(12, 1));
    await waitFor(() => expect(startPaperPracticeGroup).toHaveBeenCalledWith(88, 25));
    expect(await screen.findByText('分段练习页')).toBeTruthy();
  });

  it('全卷模拟：选择时长后创建不带 questionNos 的会话', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /全卷模拟/ }));
    await user.click(screen.getByRole('button', { name: '90 分钟' }));
    await user.click(screen.getByRole('button', { name: '开始全卷模拟' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 90, undefined));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('选题测试：同题号合并、未选禁用、自定义时长校验、开始传升序题号', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    expect(screen.getByRole('button', { name: '开始选题测试' })).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: '第26题' }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    const custom = screen.getByLabelText('自定义测试时长');
    await user.type(custom, '181');
    expect(screen.getByText(/5–180/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始选题测试' })).toHaveProperty('disabled', true);
    await user.clear(custom);
    await user.type(custom, '45');
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 45, undefined, [12, 26]));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('进行中选题：显示摘要，点继续按原时长与题号续考', async () => {
    vi.mocked(getInProgressExamSessions).mockResolvedValue({ items: [{
      sessionId: 77, paperId: 12, scope: 'selected', questionNos: [12, 26],
      durationMinutes: 20, deadlineAt: new Date(Date.now() + 600000).toISOString(), remainingSeconds: 600, questionCount: 3,
    }] });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    expect(screen.getByText(/第 12、26 题 · 剩余 10 分钟/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '继续' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 20, undefined, [12, 26]));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('进行中全卷：显示剩余时间，继续全卷模拟创建整卷会话', async () => {
    vi.mocked(getInProgressExamSessions).mockResolvedValue({ items: [{
      sessionId: 66, paperId: 12, scope: 'full', questionNos: undefined,
      durationMinutes: 90, deadlineAt: new Date(Date.now() + 1200000).toISOString(), remainingSeconds: 1200, questionCount: 3,
    }] });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /全卷模拟/ }));
    expect(screen.getByText(/进行中 · 剩余 20 分钟/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '继续全卷模拟' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 90, undefined));
  });

  it('语文：显示全卷模拟与分段练习，不显示选题测试', async () => {
    vi.mocked(getExamPaperDetail).mockResolvedValue({ ...detail, subjectId: 2 } as unknown as ExamPaperDetail);
    const user = userEvent.setup();
    renderPage('subjectId=2');
    await screen.findByText('2025 海淀一模');
    await waitFor(() => expect(getPaperPracticeStatuses).toHaveBeenCalledWith(2));
    expect(screen.getByRole('radio', { name: /分段练习/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /全卷模拟/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /选题测试/ })).toBeNull();
    expect(screen.getByRole('button', { name: '1 题' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitFor(() => expect(startPaperPractice).toHaveBeenCalledWith(12, 1));
    await waitFor(() => expect(startPaperPracticeGroup).toHaveBeenCalledWith(88, 15));
    expect(await screen.findByText('分段练习页')).toBeTruthy();
  });

  it('道法：显示全卷模拟与分段练习，不显示选题测试', async () => {
    vi.mocked(getExamPaperDetail).mockResolvedValue({ ...detail, subjectId: 9 } as unknown as ExamPaperDetail);
    const user = userEvent.setup();
    renderPage('subjectId=9');
    await screen.findByText('2025 海淀一模');
    await waitFor(() => expect(getPaperPracticeStatuses).toHaveBeenCalledWith(9));
    expect(screen.getByRole('radio', { name: /分段练习/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /全卷模拟/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /选题测试/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: '开始' }));
    await waitFor(() => expect(startPaperPractice).toHaveBeenCalledWith(12, 1));
    await waitFor(() => expect(startPaperPracticeGroup).toHaveBeenCalledWith(88, 15));
    expect(await screen.findByText('分段练习页')).toBeTruthy();
  });

  it('学科以试卷详情的 subjectId 为准，忽略 query 回退', async () => {
    vi.mocked(getExamPaperDetail).mockResolvedValue({ ...detail, subjectId: 4 } as unknown as ExamPaperDetail);
    renderPage('subjectId=1');
    await screen.findByText('2025 海淀一模');
    await waitFor(() => expect(getPaperPracticeStatuses).toHaveBeenCalledWith(4));
    expect(screen.queryByText('该学科暂不支持此页面')).toBeNull();
  });

  it('详情缺 subjectId 时回退 query 的学科', async () => {
    const withoutSubject: Record<string, unknown> = { ...detail };
    delete withoutSubject.subjectId;
    vi.mocked(getExamPaperDetail).mockResolvedValue(withoutSubject as unknown as ExamPaperDetail);
    renderPage('subjectId=4');
    await screen.findByText('2025 海淀一模');
    await waitFor(() => expect(getPaperPracticeStatuses).toHaveBeenCalledWith(4));
  });

  const selectedInProgress = {
    sessionId: 77, paperId: 12, scope: 'selected' as const, questionNos: [12, 26],
    durationMinutes: 20, deadlineAt: new Date(Date.now() + 600000).toISOString(),
    remainingSeconds: 600, questionCount: 3,
  };

  async function openSelectedWithActive(user: ReturnType<typeof userEvent.setup>, items = [selectedInProgress]) {
    vi.mocked(getInProgressExamSessions).mockResolvedValue({ items });
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    return items;
  }

  it('有进行中选题点开始：不请求创建，弹确认弹层且文案不承诺不计成绩', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));

    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(screen.getByText('开始新测试后，以上测试将提前结束，当前作答按交卷处理。')).toBeTruthy();
    // 同一行在右侧进行中列表与弹层各出现一次
    expect(screen.getAllByText('第 12、26 题 · 剩余 10 分钟')).toHaveLength(2);
    expect(screen.queryByText(/不计成绩/)).toBeNull();
    expect(screen.queryByText(/不进练习记录/)).toBeNull();
    expect(createExamSession).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '放弃并开始新测试' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: '继续原测试' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: '开始选题测试' })).toHaveProperty('disabled', true);
  });

  it('同题号但改时长点开始同样弹确认；确认后以新时长和 finishInProgress=true 新建', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '第26题' }));
    await user.click(screen.getByRole('button', { name: '30 分钟' }));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(createExamSession).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '放弃并开始新测试' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 30, undefined, [12, 26], true));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('弹层次按钮「继续原测试」走续考且不传 finishInProgress', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '继续原测试' }));
    await waitFor(() => expect(createExamSession).toHaveBeenCalledWith(12, 20, undefined, [12, 26]));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('弹层关闭按钮不产生请求', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByText('开始新的选题测试？')).toBeNull());
    expect(createExamSession).not.toHaveBeenCalled();
  });

  it('确认后创建失败：关闭弹层并在页面显示错误', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user);
    vi.mocked(createExamSession).mockRejectedValueOnce(new Error('创建失败'));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    await user.click(await screen.findByRole('button', { name: '放弃并开始新测试' }));
    await waitFor(() => expect(screen.queryByText('开始新的选题测试？')).toBeNull());
    expect(await screen.findByText('创建失败')).toBeTruthy();
  });

  it('服务端 4104：重拉列表后弹确认，确认后带 finishInProgress=true 新建', async () => {
    const user = userEvent.setup();
    vi.mocked(getInProgressExamSessions)
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({ items: [selectedInProgress] });
    vi.mocked(createExamSession)
      .mockRejectedValueOnce(new ApiError(4104, '本卷存在进行中的选题测试，请确认放弃后再开始新测试', undefined, 409));
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));

    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(getInProgressExamSessions).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: '放弃并开始新测试' }));
    await waitFor(() => expect(createExamSession).toHaveBeenLastCalledWith(12, 15, undefined, [12], true));
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('服务端 4104 恢复中：开始按钮禁用且不重复发起创建，resolve 后弹确认且按钮可用', async () => {
    const user = userEvent.setup();
    let resolveRefresh: (value: { items: typeof selectedInProgress[] }) => void = () => {};
    const refreshPromise = new Promise<{ items: typeof selectedInProgress[] }>((resolve) => {
      resolveRefresh = resolve;
    });
    vi.mocked(getInProgressExamSessions)
      .mockResolvedValueOnce({ items: [] })
      .mockReturnValueOnce(refreshPromise);
    vi.mocked(createExamSession)
      .mockRejectedValueOnce(new ApiError(4104, '本卷存在进行中的选题测试，请确认放弃后再开始新测试', undefined, 409));
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));

    await waitFor(() => expect(getInProgressExamSessions).toHaveBeenCalledTimes(2));
    const startBtn = screen.getByRole('button', { name: '开始选题测试' });
    expect(startBtn).toHaveProperty('disabled', true);
    expect(createExamSession).toHaveBeenCalledTimes(1);
    await user.click(startBtn);
    expect(createExamSession).toHaveBeenCalledTimes(1);

    resolveRefresh({ items: [selectedInProgress] });
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(screen.getByRole('button', { name: '放弃并开始新测试' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: '继续原测试' })).toHaveProperty('disabled', false);
  });

  it('服务端 4104 且重拉为空：不带 flag 重试一次成功', async () => {
    const user = userEvent.setup();
    vi.mocked(createExamSession)
      .mockRejectedValueOnce(new ApiError(4104, '本卷存在进行中的选题测试，请确认放弃后再开始新测试', undefined, 409));
    renderPage();
    await screen.findByText('2025 海淀一模');
    await user.click(screen.getByRole('radio', { name: /选题测试/ }));
    await user.click(screen.getByRole('button', { name: '第12题' }));
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));

    await waitFor(() => expect(createExamSession).toHaveBeenCalledTimes(2));
    expect(createExamSession).toHaveBeenNthCalledWith(1, 12, 15, undefined, [12]);
    expect(createExamSession).toHaveBeenNthCalledWith(2, 12, 15, undefined, [12]);
    expect(await screen.findByText('考试运行页')).toBeTruthy();
  });

  it('多条遗留进行中选题全部列出，次按钮为「取消」且只关闭弹层', async () => {
    const user = userEvent.setup();
    await openSelectedWithActive(user, [
      selectedInProgress,
      { ...selectedInProgress, sessionId: 78, questionNos: [12], remainingSeconds: 300 },
    ]);
    await user.click(screen.getByRole('button', { name: '开始选题测试' }));
    expect(await screen.findByText('开始新的选题测试？')).toBeTruthy();
    expect(screen.getAllByText('第 12、26 题 · 剩余 10 分钟')).toHaveLength(2);
    expect(screen.getAllByText('第 12 题 · 剩余 5 分钟')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: '继续原测试' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByText('开始新的选题测试？')).toBeNull());
    expect(createExamSession).not.toHaveBeenCalled();
  });
});
