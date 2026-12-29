import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import ResearchPapersPage from '../ResearchPapersPage';
import {
  ApiError,
  createResearchPaper,
  deleteResearchPaper,
  getResearchPaperDeletePreview,
  listResearchPapers,
  type ResearchPaperDeletePreview,
  type ResearchPaperItem,
} from '@/services/api';
import { toast } from '@/components/base';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    createResearchPaper: vi.fn(),
    listResearchPapers: vi.fn(),
    getResearchPaperDeletePreview: vi.fn(),
    deleteResearchPaper: vi.fn(),
  };
});

vi.mock('@/components/base', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/base')>();
  return { ...actual, toast: vi.fn() };
});

const createMock = vi.mocked(createResearchPaper);
const listMock = vi.mocked(listResearchPapers);
const previewMock = vi.mocked(getResearchPaperDeletePreview);
const deleteMock = vi.mocked(deleteResearchPaper);
const toastMock = vi.mocked(toast);

function paper(over: Partial<ResearchPaperItem> = {}): ResearchPaperItem {
  return {
    id: 1,
    subjectId: 1,
    subjectName: '数学',
    title: '汇文中学月考',
    grade: '初一',
    gradeBand: 'junior',
    semester: '上',
    year: 2026,
    district: '海淀',
    examType: '月考',
    sourceKey: '/hw-1',
    questionCount: 12,
    sessionCount: 5,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...over,
  };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{location.pathname}</div>;
}

/** 标题列用 <Link>，需要 Router 上下文；用 MemoryRouter 包住避免整页跳转。 */
function renderPage() {
  return render(
    <MemoryRouter>
      <ResearchPapersPage />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function preview(over: Partial<ResearchPaperDeletePreview> = {}): ResearchPaperDeletePreview {
  return {
    paperId: 1,
    title: '汇文中学月考',
    subjectName: '数学',
    questionCount: 3,
    sharedCount: 1,
    exclusiveCount: 2,
    deletableCount: 2,
    retainedCount: 1,
    sessionCount: 1,
    answerCount: 2,
    ...over,
  };
}

beforeEach(() => {
  createMock.mockReset().mockResolvedValue({ id: 99, title: '孩子数学专项卷' });
  listMock.mockReset().mockResolvedValue({ items: [paper()], total: 1, page: 1, pageSize: 20 });
  previewMock.mockReset().mockResolvedValue(preview());
  deleteMock.mockReset().mockResolvedValue({
    paperId: 1,
    deletedQuestions: 3,
    retainedQuestions: 0,
    deletedSessions: 1,
    deletedAnswers: 2,
    deletedImages: 0,
  });
  toastMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('ResearchPapersPage 筛选与四态', () => {
  it('默认全部学科、首屏 page=1/pageSize=20，且不附加学科筛选', async () => {
    listMock.mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 20 });

    renderPage();

    expect(await screen.findByTestId('papers-empty')).toBeInTheDocument();
    expect(screen.getByText('全部学科')).toBeInTheDocument();
    for (const name of ['数学', '语文', '英语', '物理', '化学', '道德与法治']) {
      expect(screen.getByRole('option', { name })).toBeInTheDocument();
    }
    expect(listMock).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
  });

  it('加载中 → Skeleton，不出错误卡/空态', () => {
    listMock.mockReturnValueOnce(new Promise(() => {}));

    renderPage();

    expect(screen.getByTestId('papers-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('papers-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('papers-empty')).not.toBeInTheDocument();
  });

  it('失败 → 错误卡 + toast("error")', async () => {
    listMock.mockRejectedValueOnce(new ApiError(5000, '服务异常'));

    renderPage();

    expect(await screen.findByTestId('papers-error')).toBeInTheDocument();
    expect(toastMock).toHaveBeenCalledWith('error', '服务异常');
    expect(screen.queryByTestId('papers-table')).not.toBeInTheDocument();
  });

  it('就绪 → 用真实行数据渲染表格，标题可进入详情页', async () => {
    listMock.mockResolvedValueOnce({
      items: [paper({ id: 7, title: '真题卷 A', subjectName: '语文', year: 2025, grade: '初三', questionCount: 20, sessionCount: 9 })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    renderPage();

    const table = await screen.findByTestId('papers-table');
    expect(within(table).getByText('真题卷 A')).toBeInTheDocument();
    expect(within(table).getByText('语文')).toBeInTheDocument();
    expect(within(table).getByText('2025')).toBeInTheDocument();
    expect(within(table).getByText('初三')).toBeInTheDocument();
    expect(within(table).getByText('20')).toBeInTheDocument();
    expect(within(table).getByText('9')).toBeInTheDocument();
    const titleLink = screen.getByRole('link', { name: '真题卷 A' });
    expect(titleLink).toHaveAttribute('href', '/research/papers/7');
    // 可点击态靠品牌色 + hover 底色 + 箭头，不再用下划线
    expect(titleLink.className).not.toContain('underline');
    expect(titleLink.className).toContain('text-[var(--brand-600)]');
    expect(titleLink.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  });

  it('标题下方不显示与操作无关的副标题（AGENTS.md §页面只显示有用内容）', async () => {
    listMock.mockResolvedValueOnce({
      items: [paper()],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    renderPage();
    await screen.findByTestId('papers-table');

    expect(screen.getByRole('heading', { name: '试卷管理' })).toBeInTheDocument();
    expect(screen.queryByText(/只删该卷独占的题/)).toBeNull();
    expect(screen.queryByText(/查看试卷内容并更正题目/)).toBeNull();
  });

  it('提交筛选 → 回到第 1 页并把学科/年份/关键词传给 API', async () => {
    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.change(screen.getByTestId('papers-filter-subject'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('papers-filter-year'), { target: { value: '2025' } });
    fireEvent.change(screen.getByTestId('papers-filter-keyword'), { target: { value: '汇文' } });
    fireEvent.click(screen.getByRole('button', { name: '查询' }));

    await waitFor(() => {
      expect(listMock).toHaveBeenLastCalledWith({ subjectId: 2, year: 2025, keyword: '汇文', page: 1, pageSize: 20 });
    });
  });
});

describe('ResearchPapersPage 创建试卷', () => {
  it('点「创建试卷」打开弹窗；缺必填字段提示错误且不发请求', async () => {
    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('papers-create'));
    const dialog = await screen.findByRole('dialog', { name: '创建试卷' });
    fireEvent.click(within(dialog).getByTestId('paper-create-submit'));
    expect(within(dialog).getByTestId('paper-create-error')).toHaveTextContent('请输入试卷名称');
    expect(createMock).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByTestId('paper-create-title'), {
      target: { value: '孩子数学专项卷' },
    });
    fireEvent.click(within(dialog).getByTestId('paper-create-submit'));
    expect(within(dialog).getByTestId('paper-create-error')).toHaveTextContent('请选择学科');
    expect(createMock).not.toHaveBeenCalled();
  });

  it('弹窗内按下、松手落在遮罩上（click 派发到遮罩）不会误关；点遮罩才关', async () => {
    renderPage();
    await screen.findByTestId('papers-table');
    fireEvent.click(screen.getByTestId('papers-create'));
    const dialog = await screen.findByRole('dialog', { name: '创建试卷' });

    fireEvent.mouseDown(within(dialog).getByTestId('paper-create-title'));
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog', { name: '创建试卷' })).toBeInTheDocument();

    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '创建试卷' })).not.toBeInTheDocument(),
    );
  });

  it('填表提交 → 调 createResearchPaper（省略空可选字段），成功后跳转试卷详情页', async () => {
    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('papers-create'));
    const dialog = await screen.findByRole('dialog', { name: '创建试卷' });
    fireEvent.change(within(dialog).getByTestId('paper-create-title'), {
      target: { value: '  孩子数学专项卷  ' },
    });
    fireEvent.change(within(dialog).getByTestId('paper-create-subject'), { target: { value: '1' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-grade-band'), { target: { value: 'junior' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-grade'), { target: { value: '初三' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-year'), { target: { value: '2026' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-semester'), { target: { value: 'first' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-exam-type'), { target: { value: '期末' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-district'), { target: { value: '海淀' } });
    fireEvent.click(within(dialog).getByTestId('paper-create-submit'));

    await waitFor(() => expect(createMock).toHaveBeenCalledWith({
      title: '孩子数学专项卷',
      subjectId: 1,
      gradeBand: 'junior',
      grade: '初三',
      semester: 'first',
      year: 2026,
      district: '海淀',
      examType: '期末',
    }));
    expect(toastMock).toHaveBeenCalledWith('success', expect.stringContaining('已创建'));
    await waitFor(() =>
      expect(screen.getByTestId('location-probe')).toHaveTextContent('/research/papers/99'));
  });

  it('只填必填字段 → 可选字段不下发；年份非法时拦截', async () => {
    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('papers-create'));
    const dialog = await screen.findByRole('dialog', { name: '创建试卷' });
    fireEvent.change(within(dialog).getByTestId('paper-create-title'), { target: { value: '卷' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-subject'), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-grade-band'), { target: { value: 'senior' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-year'), { target: { value: '1999' } });
    fireEvent.click(within(dialog).getByTestId('paper-create-submit'));
    expect(within(dialog).getByTestId('paper-create-error')).toHaveTextContent('2000–2100');
    expect(createMock).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByTestId('paper-create-year'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByTestId('paper-create-submit'));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith({
      title: '卷', subjectId: 2, gradeBand: 'senior',
    }));
  });

  it('年份默认当前年；年级/考试类型/区县带可选建议且仍可手填', async () => {
    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('papers-create'));
    const dialog = await screen.findByRole('dialog', { name: '创建试卷' });
    expect(within(dialog).getByTestId('paper-create-year')).toHaveValue(String(new Date().getFullYear()));

    const optionValues = (id: string) =>
      Array.from(dialog.querySelectorAll(`#${id} option`)).map((o) => (o as HTMLOptionElement).value);

    expect(optionValues('paper-create-grade-options')).toEqual(
      expect.arrayContaining(['一年级', '初一', '初三', '高一', '高三']),
    );
    fireEvent.change(within(dialog).getByTestId('paper-create-grade-band'), { target: { value: 'junior' } });
    expect(optionValues('paper-create-grade-options')).toEqual(['初一', '初二', '初三']);
    expect(optionValues('paper-create-exam-type-options')).toEqual(
      expect.arrayContaining(['月考', '期中', '期末', '模拟一', '模拟二', '中考', '高考']),
    );
    expect(optionValues('paper-create-district-options')).toEqual(
      expect.arrayContaining(['东城', '西城', '海淀', '朝阳']),
    );

    // 仍可手填建议列表之外的文本
    fireEvent.change(within(dialog).getByTestId('paper-create-grade'), { target: { value: '初三' } });
    expect(within(dialog).getByTestId('paper-create-grade')).toHaveValue('初三');
  });

  it('创建失败 → toast(error) 且弹窗保留', async () => {
    createMock.mockRejectedValueOnce(new ApiError(1001, '学科不存在'));
    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('papers-create'));
    const dialog = await screen.findByRole('dialog', { name: '创建试卷' });
    fireEvent.change(within(dialog).getByTestId('paper-create-title'), { target: { value: '卷' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-subject'), { target: { value: '1' } });
    fireEvent.change(within(dialog).getByTestId('paper-create-grade-band'), { target: { value: 'junior' } });
    fireEvent.click(within(dialog).getByTestId('paper-create-submit'));

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('error', '学科不存在'));
    expect(screen.getByRole('dialog', { name: '创建试卷' })).toBeInTheDocument();
  });
});

describe('ResearchPapersPage 删卷确认流程', () => {
  it('点删除 → 先拉预览并显示真实影响面数字，确认前不发删除', async () => {
    previewMock.mockResolvedValueOnce(preview({ questionCount: 3, sessionCount: 1, answerCount: 2 }));

    renderPage();
    await screen.findByTestId('papers-table');
    fireEvent.click(screen.getByTestId('paper-delete-1'));

    const dialog = await screen.findByRole('dialog');
    expect(previewMock).toHaveBeenCalledWith(1);
    expect(dialog).toHaveTextContent('题目 3 道');
    expect(dialog).toHaveTextContent('考试会话 1 场');
    expect(dialog).toHaveTextContent('作答 2 条');
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('确认 → 调 DELETE + toast("success") + 关框 + 重新拉列表', async () => {
    renderPage();
    await screen.findByTestId('papers-table');
    const loadsBefore = listMock.mock.calls.length;

    fireEvent.click(screen.getByTestId('paper-delete-1'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    expect(deleteMock).toHaveBeenCalledWith(1);
    expect(toastMock).toHaveBeenCalledWith('success', expect.stringContaining('已删除'));
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThan(loadsBefore));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('取消 → 关框且不发删除请求', async () => {
    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('paper-delete-1'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('删除失败 → toast("error")，确认框不关，可重试', async () => {
    deleteMock.mockRejectedValueOnce(new ApiError(5000, '数据库异常'));

    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('paper-delete-1'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认' }));

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('error', '数据库异常'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  /**
   * ConfirmDialog 的确认按钮没有 disabled，删除又是不可恢复操作 —— 用组件内
   * deletingRef 同步兜住连点。请求故意不 resolve，让三次点击都落在在途窗口内。
   */
  it('连点确认 → 只发一个 DELETE（deletingRef 防连点）', async () => {
    deleteMock.mockReturnValueOnce(new Promise(() => {}));

    renderPage();
    await screen.findByTestId('papers-table');

    fireEvent.click(screen.getByTestId('paper-delete-1'));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: '确认' });

    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deleteMock).toHaveBeenCalledTimes(1);
  });
});
