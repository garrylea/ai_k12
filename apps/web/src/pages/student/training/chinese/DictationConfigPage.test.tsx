import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import DictationConfigPage from '@/pages/student/training/chinese/DictationConfigPage';
import { fetchDictationPassages, startDictation } from '@/services/api';

// globals: false —— @testing-library/react 不会自动注册 cleanup，必须自己写
afterEach(() => cleanup());

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return { ...actual, fetchDictationPassages: vi.fn(), startDictation: vi.fn() };
});

const fetchMock = vi.mocked(fetchDictationPassages);
const startMock = vi.mocked(startDictation);

const PASSAGES = [
  { passageId: 1, workTitle: '行路难', grade: '九年级', semester: '上册' },
  { passageId: 2, workTitle: '酬乐天扬州初逢席上见赠', grade: '九年级', semester: '下册' },
  { passageId: 3, workTitle: '望洞庭', grade: '八年级', semester: '上册' },
];

describe('DictationConfigPage', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    startMock.mockReset();
    fetchMock.mockResolvedValue({ passages: PASSAGES });
    startMock.mockResolvedValue({
      questions: [{
        passageId: 1, prompt: '请默写《行路难》', workTitle: '行路难', semester: '上册',
      }],
    });
  });

  /** 篇目在 useEffect 里异步拉取 —— render 必须包在 act 里等它落地。 */
  const renderPage = async () => {
    const router = createMemoryRouter([
      { path: '/', element: <DictationConfigPage /> },
      { path: '/student/training/chinese/dictation/run', element: <div>run</div> },
    ], { initialEntries: ['/'] });
    let result!: ReturnType<typeof render>;
    await act(async () => { result = render(<RouterProvider router={router} />); });
    return result;
  };

  it('渲染全部 + 由数据推导的年级册次档、题量档与开始按钮', async () => {
    await renderPage();
    for (const label of ['全部', '八上', '九上', '九下']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    for (const label of ['3 篇', '5 篇', '8 篇', '10 篇']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: /开始默写（随机 5 篇）/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '古诗文默写' })).toBeTruthy();
  });

  it('默认「全部」开练 → grade/semester 均传 null', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /开始默写（随机 5 篇）/ }));
    await waitFor(() => {
      expect(startMock).toHaveBeenCalledWith({
        grade: null, semester: null, passageIds: null, count: 5,
      });
    });
  });

  it('选「九下」后开练 → 传九年级 + 下册', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '九下' }));
    fireEvent.click(screen.getByRole('button', { name: /开始默写（随机 5 篇）/ }));
    await waitFor(() => {
      expect(startMock).toHaveBeenCalledWith({
        grade: '九年级', semester: '下册', passageIds: null, count: 5,
      });
    });
  });

  it('展开「指定篇目」后每行显示年级册次标签', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /指定篇目/ }));
    // 范围按钮与清单标签各有一份，故用 getAllByText
    expect(screen.getAllByText('九上').length).toBeGreaterThan(1);
    expect(screen.getAllByText('八上').length).toBeGreaterThan(1);
  });
});
