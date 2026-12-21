import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import InterpretationConfigPage from '@/pages/student/training/chinese/InterpretationConfigPage';
import { fetchInterpretationPassages, startInterpretation } from '@/services/api';

// globals: false —— @testing-library/react 不会自动注册 cleanup，必须自己写
afterEach(() => cleanup());

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return { ...actual, fetchInterpretationPassages: vi.fn(), startInterpretation: vi.fn() };
});

const fetchMock = vi.mocked(fetchInterpretationPassages);
const startMock = vi.mocked(startInterpretation);

const PASSAGES = [
  { passageId: 1, workTitle: '岳阳楼记', grade: '九年级', semester: '上册' },
  { passageId: 2, workTitle: '醉翁亭记', grade: '九年级', semester: '下册' },
  { passageId: 3, workTitle: '小石潭记', grade: '八年级', semester: '下册' },
];

describe('InterpretationConfigPage', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    startMock.mockReset();
    fetchMock.mockResolvedValue({ passages: PASSAGES });
    startMock.mockResolvedValue({ passages: [] });
  });

  const renderPage = async () => {
    const router = createMemoryRouter([
      { path: '/', element: <InterpretationConfigPage /> },
      { path: '/student/training/chinese/interpretation/run', element: <div>run</div> },
    ], { initialEntries: ['/'] });
    let result!: ReturnType<typeof render>;
    await act(async () => { result = render(<RouterProvider router={router} />); });
    return result;
  };

  it('渲染全部 + 由数据推导的年级册次档、篇数档与开始按钮', async () => {
    await renderPage();
    for (const label of ['全部', '九上', '九下', '八下']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    for (const label of ['1 篇', '2 篇', '3 篇']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: /开始练习（随机 1 篇）/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '古诗文解释' })).toBeTruthy();
  });

  it('默认「全部」开练 → grade/semester 均传 null', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /开始练习（随机 1 篇）/ }));
    await waitFor(() => {
      expect(startMock).toHaveBeenCalledWith({
        grade: null, semester: null, passageIds: null, count: 1,
      });
    });
  });

  it('选「八下」后开练 → 传八年级 + 下册', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '八下' }));
    fireEvent.click(screen.getByRole('button', { name: /开始练习（随机 1 篇）/ }));
    await waitFor(() => {
      expect(startMock).toHaveBeenCalledWith({
        grade: '八年级', semester: '下册', passageIds: null, count: 1,
      });
    });
  });
});
