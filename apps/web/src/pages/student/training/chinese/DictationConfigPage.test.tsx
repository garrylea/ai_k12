import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import DictationConfigPage from '@/pages/student/training/chinese/DictationConfigPage';
import { fetchDictationPassageContents, fetchDictationPassages, startDictation } from '@/services/api';

// globals: false —— @testing-library/react 不会自动注册 cleanup，必须自己写
afterEach(() => cleanup());

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    fetchDictationPassages: vi.fn(),
    fetchDictationPassageContents: vi.fn(),
    startDictation: vi.fn(),
  };
});

const fetchMock = vi.mocked(fetchDictationPassages);
const contentMock = vi.mocked(fetchDictationPassageContents);
const startMock = vi.mocked(startDictation);

const PASSAGES = [
  { passageId: 1, workTitle: '行路难', grade: '九年级', semester: '上册' },
  { passageId: 2, workTitle: '酬乐天扬州初逢席上见赠', grade: '九年级', semester: '下册' },
  { passageId: 3, workTitle: '望洞庭', grade: '八年级', semester: '上册' },
];

describe('DictationConfigPage', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    contentMock.mockReset();
    startMock.mockReset();
    fetchMock.mockResolvedValue({ passages: PASSAGES });
    contentMock.mockResolvedValue({
      passages: [{
        passageId: 1, workTitle: '行路难', author: '李白', dynasty: '唐',
        body: '金樽清酒斗十千，玉盘珍羞直万钱。',
      }],
    });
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

  it('默认展开默写卡；点原文卡后对应卡片独立展开，两卡内容互不混显', async () => {
    await renderPage();
    const dictationCard = screen.getByRole('button', { name: /^默写/ });
    const originCard = screen.getByRole('button', { name: /^原文/ });
    expect(dictationCard.getAttribute('aria-expanded')).toBe('true');
    expect(originCard.getAttribute('aria-expanded')).toBe('false');

    // 默认只有默写卡内容，没有原文卡内容
    expect(screen.getByRole('button', { name: /开始默写（随机 5 篇）/ })).toBeTruthy();
    expect(screen.getByText('指定篇目（不选则随机抽）')).toBeTruthy();
    expect(screen.queryByText('指定篇目（不选则显示全部）')).toBeNull();
    expect(contentMock).not.toHaveBeenCalled();

    fireEvent.click(originCard);
    await waitFor(() => expect(contentMock).toHaveBeenCalledWith([1, 2, 3]));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '《行路难》' })).toBeTruthy();
    });
    expect(originCard.getAttribute('aria-expanded')).toBe('true');
    expect(dictationCard.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('指定篇目（不选则显示全部）')).toBeTruthy();
    expect(screen.queryByText('指定篇目（不选则随机抽）')).toBeNull();
    expect(screen.queryByRole('heading', { name: '练几篇' })).toBeNull();
    expect(screen.queryByRole('button', { name: /开始默写/ })).toBeNull();

    // 切回默写卡：原文卡内容消失
    fireEvent.click(dictationCard);
    expect(screen.getByRole('button', { name: /开始默写（随机 5 篇）/ })).toBeTruthy();
    expect(screen.getByText('指定篇目（不选则随机抽）')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '《行路难》' })).toBeNull();
    expect(screen.queryByText('指定篇目（不选则显示全部）')).toBeNull();
  });

  it('原文卡选中篇目后点确认收起选诗区，已选摘要显示在范围之上，点修改可重新展开', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /^原文/ }));
    await waitFor(() => expect(contentMock).toHaveBeenCalledWith([1, 2, 3]));

    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    await waitFor(() => expect(contentMock).toHaveBeenLastCalledWith([1]));

    const summary = screen.getByText(/已选：/);
    const rangeHeading = screen.getByRole('heading', { name: '选择范围' });
    expect(summary.compareDocumentPosition(rangeHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(summary.textContent).toContain('《行路难》');

    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    expect(screen.queryByRole('heading', { name: '选择范围' })).toBeNull();
    expect(screen.queryByRole('button', { name: /指定篇目/ })).toBeNull();
    expect(screen.getByRole('button', { name: '修改' })).toBeTruthy();
    expect(screen.getByText(/已选：/).textContent).toContain('《行路难》');
    expect(screen.getByRole('heading', { name: '《行路难》' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByRole('heading', { name: '选择范围' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /指定篇目/ })).toBeTruthy();
  });

  it('两卡共用选诗：在默写卡勾选篇目后切到原文卡显示该篇全文/作者/朝代', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /指定篇目/ }));
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(contentMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: '《行路难》' })).toBeNull();
    expect(screen.getByRole('button', { name: /开始默写（指定 1 篇）/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^原文/ }));
    await waitFor(() => expect(contentMock).toHaveBeenCalledWith([1]));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '《行路难》' })).toBeTruthy();
    });
    expect(screen.getByText('唐 · 李白')).toBeTruthy();
    expect(screen.getByText('金樽清酒斗十千，玉盘珍羞直万钱。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /开始默写/ })).toBeNull();
  });
});
