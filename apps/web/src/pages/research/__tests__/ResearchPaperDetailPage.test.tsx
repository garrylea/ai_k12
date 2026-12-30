import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ResearchPaperDetailPage from '../ResearchPaperDetailPage';
import {
  ApiError,
  deleteResearchPaperQuestion,
  getResearchPaper,
  renameResearchPaper,
  type ResearchPaperDetailResult,
  type ResearchQuestionDetail,
} from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getResearchPaper: vi.fn(),
    renameResearchPaper: vi.fn(),
    deleteResearchPaperQuestion: vi.fn(),
  };
});

/**
 * Task 10 抽屉的契约测试替身：详情页只需把点击的那道题（含五字段原值）传给
 * <ResearchQuestionEditDrawer question onClose onSaved />，不关心抽屉内部实现。
 */
vi.mock('@/pages/research/ResearchQuestionEditDrawer', () => ({
  default: ({
    question,
    createQuestionNo,
    onClose,
    onSaved,
    paperId,
    subjectName,
    sharedWith,
    onMaterialSaved,
    shared,
    materialCohortSharedIds,
    onQuestionForked,
    onStale,
  }: {
    question: ResearchQuestionDetail | null;
    createQuestionNo?: number;
    onClose: () => void;
    onSaved: () => void;
    paperId: number;
    subjectName: string;
    sharedWith?: number[];
    onMaterialSaved?: (newUrl: string) => void;
    shared?: boolean;
    materialCohortSharedIds?: number[];
    onQuestionForked?: (newQuestionId: number) => void;
    onStale?: () => void;
  }) => {
    if (question === null) {
      return (
        <div role="dialog" data-testid="drawer-create-stub">
          <span data-testid="drawer-create-paper-id">{paperId}</span>
          <span data-testid="drawer-create-no">{createQuestionNo}</span>
          <span data-testid="drawer-create-subject">{subjectName}</span>
          <button onClick={onClose}>关闭新增抽屉</button>
          <button onClick={onSaved}>创建完成</button>
        </div>
      );
    }
    return (
      <div role="dialog" data-testid="drawer-stub">
        <span data-testid="drawer-paper-id">{paperId}</span>
        <span data-testid="drawer-subject">{subjectName}</span>
        <span data-testid="drawer-shared-with">{JSON.stringify(sharedWith ?? null)}</span>
        <span data-testid="drawer-shared">{String(shared === true)}</span>
        <span data-testid="drawer-cohort">{JSON.stringify(materialCohortSharedIds ?? [])}</span>
        <span data-testid="drawer-question-id">{question.id}</span>
        <span data-testid="drawer-material-url">{question.materialUrl ?? ''}</span>
        <button onClick={() => onMaterialSaved?.('materials/chinese/newkey123456/content.md')}>
          材料已保存
        </button>
        <button onClick={() => onQuestionForked?.(999)}>fork当前题</button>
        <button onClick={() => onStale?.()}>题目已过期</button>
        <span data-testid="drawer-content">{question.content}</span>
        <span data-testid="drawer-options">{JSON.stringify(question.options)}</span>
        <span data-testid="drawer-answer">{question.answer}</span>
        <span data-testid="drawer-explanation">{question.explanation ?? ''}</span>
        <span data-testid="drawer-approach">{question.approach ?? ''}</span>
        <button onClick={onClose}>关闭抽屉</button>
        <button onClick={onSaved}>保存完成</button>
      </div>
    );
  },
}));

vi.mock('@/pages/research/ResearchQuestionReferenceDialog', () => ({
  default: ({
    paperId, subjectId, existingQuestionIds, onClose, onAdded,
  }: {
    paperId: number;
    subjectId: number;
    existingQuestionIds: number[];
    onClose: () => void;
    onAdded: () => void;
  }) => (
    <div role="dialog" data-testid="reference-stub">
      <span data-testid="reference-paper-id">{paperId}</span>
      <span data-testid="reference-subject-id">{subjectId}</span>
      <span data-testid="reference-existing">{JSON.stringify(existingQuestionIds)}</span>
      <button onClick={onClose}>关闭引用</button>
      <button onClick={onAdded}>引用完成</button>
    </div>
  ),
}));

vi.mock('@/pages/research/ResearchPaperExportDialog', () => ({
  default: ({
    paper,
    questions,
    onClose,
  }: {
    paper: { id: number; title: string; subjectId?: number; subjectName?: string };
    questions: ResearchQuestionDetail[];
    onClose: () => void;
  }) => (
    <div role="dialog" data-testid="export-dialog-stub">
      <span data-testid="export-dialog-paper">{`${paper.id}:${paper.title}`}</span>
      <span data-testid="export-dialog-subject">{`${paper.subjectId}:${paper.subjectName}`}</span>
      <span data-testid="export-dialog-count">{questions.length}</span>
      <button onClick={onClose}>关闭导出对话框</button>
    </div>
  ),
}));

const detailMock = vi.mocked(getResearchPaper);
const renameMock = vi.mocked(renameResearchPaper);
const deleteQuestionMock = vi.mocked(deleteResearchPaperQuestion);

function question(over: Partial<ResearchQuestionDetail> = {}): ResearchQuestionDetail {
  return {
    id: 9,
    questionNo: 1,
    type: 'choice',
    content: `题干正文${'很长的内容'.repeat(30)}`,
    options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }],
    answer: 'B',
    explanation: '乙正确',
    approach: '排除法',
    source: '汇文中学',
    sourceYear: 2026,
    materialUrl: null,
    materialText: null,
    answerVerified: true,
    isActive: true,
    knowledgePoints: [],
    modelTags: [],
    ...over,
  };
}

function detail(over: Partial<ResearchPaperDetailResult> = {}): ResearchPaperDetailResult {
  return {
    paper: {
      id: 7,
      subjectId: 1,
      subjectName: '数学',
      title: '真题卷 A',
      grade: '初一',
      gradeBand: 'junior',
      semester: '上',
      year: 2026,
      district: '海淀',
      examType: '月考',
      sourceKey: '/a',
      questionCount: 1,
      sessionCount: 0,
      createdAt: '2026-11-01T00:00:00.000Z',
    },
    questions: [question()],
    ...over,
  };
}

function renderDetail(path = '/research/papers/7') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/research/papers/:id" element={<ResearchPaperDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  detailMock.mockReset().mockResolvedValue(detail());
  renameMock.mockReset().mockResolvedValue({ id: 7, title: '新卷名' });
  deleteQuestionMock.mockReset().mockResolvedValue({
    paperId: 7, questionId: 9, deletedQuestion: true, retainedReason: null, deletedImages: 0,
  });
});

afterEach(() => {
  cleanup();
});

describe('ResearchPaperDetailPage 加载与表格', () => {
  it('按路由 id 调 getResearchPaper(Number(id))，渲染八列表格', async () => {
    renderDetail('/research/papers/7');

    expect(detailMock).toHaveBeenCalledWith(7);
    const table = await screen.findByTestId('detail-table');
    for (const header of ['题号', '题型', '题干', '答案', '解析', '思路', '来源', '操作']) {
      expect(within(table).getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    const row = within(table).getByRole('row', { name: /1.*choice.*B/ });
    expect(within(row).getByText('choice')).toBeInTheDocument();
    expect(within(row).getByText('B')).toBeInTheDocument();
    // 解析/思路显示正文，教研改完能在列表里看到变化（不再只显示「有/无」）
    expect(within(row).getByText('乙正确')).toBeInTheDocument();
    expect(within(row).getByText('排除法')).toBeInTheDocument();
    expect(within(row).getByText('汇文中学 2026')).toBeInTheDocument();
    // 题干走完整富文本渲染，不再截断成摘要
    expect(within(row).getByText(question().content)).toBeInTheDocument();
  });

  it('题干用 markdown + latex + html + svg 富文本渲染，不显示原始标记', async () => {
    const rich = [
      '**加粗题干**',
      '行内公式 $x^2$',
      '<table><tr><td>原生单元格</td></tr></table>',
      '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
    ].join('\n\n');
    detailMock.mockResolvedValueOnce(detail({ questions: [question({ content: rich })] }));

    renderDetail();
    const table = await screen.findByTestId('detail-table');
    const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;
    const stemCell = row.cells[2]; // 题号 / 题型 / 题干

    expect(stemCell.querySelector('strong')?.textContent).toBe('加粗题干');
    expect(stemCell.querySelector('.katex')).not.toBeNull();
    expect(stemCell.querySelector('table')?.textContent).toContain('原生单元格');
    expect(stemCell.querySelector('svg')).not.toBeNull();
  });

  it('答案走 markdown + latex + html + svg 富文本渲染，不显示原始标记', async () => {
    const answer = [
      '**结论**：$x=2$',
      '<table><tr><td>答案单元格</td></tr></table>',
      '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
    ].join('\n\n');
    detailMock.mockResolvedValueOnce(detail({ questions: [question({ answer })] }));

    renderDetail();
    const table = await screen.findByTestId('detail-table');
    const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;
    const answerCell = row.cells[3]; // 题号 / 题型 / 题干 / 答案

    expect(answerCell.querySelector('strong')?.textContent).toBe('结论');
    expect(answerCell.querySelector('.katex')).not.toBeNull();
    expect(answerCell.querySelector('svg')).not.toBeNull();
    expect(answerCell.textContent).not.toContain('$x=2$');
    expect(answerCell.textContent).not.toContain('<svg');
  });

  it('题干/答案/解析/思路都挂 md-prose，恢复被 Tailwind preflight 清掉的列表序号与标题层级', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [question()] }));
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;

    for (const idx of [2, 3, 4, 5]) {
      expect(row.cells[idx].querySelector('.md-prose')).not.toBeNull();
    }
  });

  it('来源列单行截断，悬停浮层展示完整来源', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [question({ source: '北京市海淀区教师进修学校', sourceYear: 2026 })] }));
    // jsdom 不做布局：手动造「内容宽 > 可视宽」，否则不会弹浮层
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(300);
    const clientSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80);

    try {
      renderDetail();
      const table = await screen.findByTestId('detail-table');
      const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;
      const sourceCell = row.cells[6]; // 题号 / 题型 / 题干 / 答案 / 解析 / 思路 / 来源
      const sourceText = within(sourceCell).getByTestId('source-preview-text');

      expect(sourceText.className).toContain('truncate');
      expect(sourceText).toHaveTextContent('北京市海淀区教师进修学校 2026');

      fireEvent.mouseEnter(sourceText);
      const preview = await screen.findByTestId('markdown-hover-preview');
      expect(preview).toHaveTextContent('来源');
      expect(preview).toHaveTextContent('北京市海淀区教师进修学校 2026');
    } finally {
      scrollSpy.mockRestore();
      clientSpy.mockRestore();
    }
  });

  it('来源未被截断时悬停不弹浮层（信息已完整可见）', async () => {
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;
    const sourceText = within(row.cells[6]).getByTestId('source-preview-text');

    fireEvent.mouseEnter(sourceText);
    expect(screen.queryByTestId('markdown-hover-preview')).not.toBeInTheDocument();
  });

  it('解析被裁掉时末尾补「……」，悬停浮层展示完整富文本', async () => {
    const explanation = '第一段解析正文\n\n**加粗结论** $x=2$';
    detailMock.mockResolvedValueOnce(detail({ questions: [question({ explanation })] }));

    // jsdom 不做布局：手动把「内容高 > 可视高」造出来
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    const clientSpy = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(96);
    try {
      renderDetail();
      const table = await screen.findByTestId('detail-table');
      const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;
      const cell = row.cells[4]; // 解析

      expect(cell).toHaveTextContent('……');
      expect(screen.queryByTestId('markdown-hover-preview')).not.toBeInTheDocument();

      fireEvent.mouseOver(within(cell).getByTestId('markdown-preview-cell'));

      const preview = await screen.findByTestId('markdown-hover-preview');
      expect(preview).toHaveTextContent('第一段解析正文');
      expect(preview.querySelector('strong')?.textContent).toBe('加粗结论');
      expect(preview.querySelector('.katex')).not.toBeNull();
    } finally {
      scrollSpy.mockRestore();
      clientSpy.mockRestore();
    }
  });

  it('浮层内部滚动不收起，表格滚动才收起', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [question({ explanation: '很长的解析正文' })] }));

    const scrollSpy = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    const clientSpy = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(96);
    try {
      renderDetail();
      const table = await screen.findByTestId('detail-table');
      const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;
      const cell = row.cells[4];

      fireEvent.mouseOver(within(cell).getByTestId('markdown-preview-cell'));
      const preview = await screen.findByTestId('markdown-hover-preview');

      // 浮层自己可滚（长解析），滚它不能把浮层关掉
      fireEvent.scroll(preview);
      expect(screen.getByTestId('markdown-hover-preview')).toBeInTheDocument();

      // 表格横向滚动时浮层会跟丢，收起
      fireEvent.scroll(within(cell).getByTestId('markdown-preview-body'));
      expect(screen.queryByTestId('markdown-hover-preview')).not.toBeInTheDocument();
    } finally {
      scrollSpy.mockRestore();
      clientSpy.mockRestore();
    }
  });

  it('解析/思路为空 → 对应列显示「—」', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [question({ id: 10, explanation: null, approach: null })],
    }));

    renderDetail();

    const table = await screen.findByTestId('detail-table');
    const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;
    expect(row.cells[4]).toHaveTextContent('—'); // 解析
    expect(row.cells[5]).toHaveTextContent('—'); // 思路
  });

  it('解析/思路跟题干同一套富文本渲染（不显示原始标记）', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [question({
        explanation: '**结论**：$x=2$',
        approach: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
      })],
    }));

    renderDetail();
    const table = await screen.findByTestId('detail-table');
    const row = within(table).getAllByRole('row')[1] as HTMLTableRowElement;

    expect(row.cells[4].querySelector('strong')?.textContent).toBe('结论');
    expect(row.cells[4].querySelector('.katex')).not.toBeNull();
    expect(row.cells[5].querySelector('svg')).not.toBeNull();
  });

  it('加载中 → Skeleton，不出表格/错误/空态', () => {
    detailMock.mockReturnValueOnce(new Promise(() => {}));

    renderDetail();

    expect(screen.getByTestId('detail-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('detail-table')).not.toBeInTheDocument();
    expect(screen.queryByTestId('detail-error')).not.toBeInTheDocument();
  });

  it('失败 → 错误分支', async () => {
    detailMock.mockRejectedValueOnce(new ApiError(5000, '服务异常'));

    renderDetail();

    expect(await screen.findByTestId('detail-error')).toBeInTheDocument();
    expect(screen.getByText('试卷详情加载失败，请稍后重试')).toBeInTheDocument();
  });

  it('无题目 → 空态分支', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [] }));

    renderDetail();

    expect(await screen.findByTestId('detail-empty')).toBeInTheDocument();
    expect(screen.getByText('该试卷暂无题目')).toBeInTheDocument();
  });

  it('路由 id 非法 → 不发请求并落到错误分支', () => {
    renderDetail('/research/papers/abc');

    expect(screen.getByTestId('detail-error')).toBeInTheDocument();
    expect(detailMock).not.toHaveBeenCalled();
  });
});

describe('ResearchPaperDetailPage 小问题号', () => {
  it('同题号小问显示 26(1)/26(2)', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [
      question({ id: 1, questionNo: 26, subNo: 1 }),
      question({ id: 2, questionNo: 26, subNo: 2 }),
    ]}));
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    expect(within(table).getByText('26(1)')).toBeInTheDocument();
    expect(within(table).getByText('26(2)')).toBeInTheDocument();
  });
});

describe('ResearchPaperDetailPage 编辑入口契约', () => {
  it('点「编辑」→ 把该题完整五字段交给 Task 10 抽屉', async () => {
    const q = question({ id: 9, questionNo: 2, content: '第二题题干' });
    detailMock.mockResolvedValueOnce(detail({ questions: [q] }));

    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByRole('button', { name: '编辑' }));

    const drawer = await screen.findByTestId('drawer-stub');
    expect(screen.getByTestId('drawer-content')).toHaveTextContent('第二题题干');
    expect(screen.getByTestId('drawer-options')).toHaveTextContent('"label":"A"');
    expect(screen.getByTestId('drawer-answer')).toHaveTextContent('B');
    expect(screen.getByTestId('drawer-explanation')).toHaveTextContent('乙正确');
    expect(screen.getByTestId('drawer-approach')).toHaveTextContent('排除法');
    expect(within(drawer).getByRole('button', { name: '关闭抽屉' })).toBeInTheDocument();
  });

  it('把 sharedWith 交给抽屉：同 materialUrl 的其它题号（去重、不含本题号）', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [
        question({ id: 91, questionNo: 20, materialUrl: 'materials/chinese/m1/content.md' }),
        question({ id: 92, questionNo: 21, materialUrl: 'materials/chinese/m1/content.md' }),
        question({ id: 93, questionNo: 22, materialUrl: 'materials/chinese/m2/content.md' }),
        question({ id: 94, questionNo: 23, materialUrl: null }),
      ],
    }));

    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByTestId('question-edit-91'));

    await screen.findByTestId('drawer-stub');
    expect(screen.getByTestId('drawer-shared-with')).toHaveTextContent('[21]');
    // 学科随试卷下发：抽屉据此决定草稿默认开合（非理科默认收起）
    expect(screen.getByTestId('drawer-subject')).toHaveTextContent('数学');
  });

  it('材料保存回调：抽屉内 materialUrl 切到新文档并重拉详情', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [question({ id: 91, questionNo: 20, materialUrl: 'materials/chinese/old/content.md' })],
    }));

    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByTestId('question-edit-91'));
    expect(await screen.findByTestId('drawer-material-url'))
      .toHaveTextContent('materials/chinese/old/content.md');
    expect(screen.getByTestId('drawer-paper-id')).toHaveTextContent('7');
    expect(detailMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '材料已保存' }));

    await waitFor(() =>
      expect(screen.getByTestId('drawer-material-url'))
        .toHaveTextContent('materials/chinese/newkey123456/content.md'));
    await waitFor(() => expect(detailMock).toHaveBeenCalledTimes(2));
  });

  it('关闭抽屉 → 抽屉消失', async () => {
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }));

    fireEvent.click(screen.getByRole('button', { name: '关闭抽屉' }));

    await waitFor(() => expect(screen.queryByTestId('drawer-stub')).not.toBeInTheDocument());
  });

  it('shared 传给抽屉：被其它试卷关联的题为 true，本卷独占为 false', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [
        question({ id: 91, questionNo: 20, shared: true }),
        question({ id: 92, questionNo: 21, shared: false }),
      ],
    }));
    renderDetail();
    const table = await screen.findByTestId('detail-table');

    fireEvent.click(within(table).getByTestId('question-edit-91'));
    await screen.findByTestId('drawer-stub');
    expect(screen.getByTestId('drawer-shared')).toHaveTextContent('true');
    fireEvent.click(screen.getByRole('button', { name: '关闭抽屉' }));

    fireEvent.click(within(table).getByTestId('question-edit-92'));
    await screen.findByTestId('drawer-stub');
    expect(screen.getByTestId('drawer-shared')).toHaveTextContent('false');
  });

  it('onQuestionForked：编辑对象 id 更新为副本并重拉详情', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [question({ id: 91, questionNo: 20, shared: true })],
    }));
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByTestId('question-edit-91'));
    await screen.findByTestId('drawer-stub');
    expect(detailMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'fork当前题' }));

    await waitFor(() => expect(detailMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('drawer-question-id')).toHaveTextContent('999');
    expect(screen.getByTestId('drawer-shared')).toHaveTextContent('false');
  });

  it('onStale：关闭抽屉并重拉详情', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [question({ id: 91, questionNo: 20, shared: true })],
    }));
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByTestId('question-edit-91'));
    await screen.findByTestId('drawer-stub');
    expect(detailMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '题目已过期' }));

    await waitFor(() => expect(screen.queryByTestId('drawer-stub')).not.toBeInTheDocument());
    expect(detailMock).toHaveBeenCalledTimes(2);
  });

  it('materialCohortSharedIds：同 materialUrl 且 shared=true 的其它题入列，独占兄弟与当前题不入列', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [
        question({ id: 91, questionNo: 20, materialUrl: 'materials/chinese/m1/content.md', shared: true }),
        question({ id: 92, questionNo: 21, materialUrl: 'materials/chinese/m1/content.md', shared: true }),
        question({ id: 93, questionNo: 22, materialUrl: 'materials/chinese/m1/content.md', shared: false }),
        question({ id: 94, questionNo: 23, materialUrl: 'materials/chinese/m2/content.md', shared: true }),
        question({ id: 95, questionNo: 24, materialUrl: null, shared: true }),
      ],
    }));
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByTestId('question-edit-91'));
    await screen.findByTestId('drawer-stub');
    expect(screen.getByTestId('drawer-cohort')).toHaveTextContent('[92]');

    fireEvent.click(screen.getByRole('button', { name: '关闭抽屉' }));
    fireEvent.click(within(table).getByTestId('question-edit-95'));
    await screen.findByTestId('drawer-stub');
    expect(screen.getByTestId('drawer-cohort')).toHaveTextContent('[]');
  });

  it('保存完成 → 关闭抽屉并重新拉取详情', async () => {
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }));
    expect(detailMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '保存完成' }));

    await waitFor(() => expect(detailMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('drawer-stub')).not.toBeInTheDocument();
  });

  it('保存后重新拉到的解析/思路直接出现在列表里', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [question({ explanation: null, approach: null })] }));
    detailMock.mockResolvedValueOnce(detail({
      questions: [question({ explanation: '新补的解析', approach: '新补的思路' })],
    }));

    renderDetail();
    const table = await screen.findByTestId('detail-table');
    const row = () => within(table).getAllByRole('row')[1] as HTMLTableRowElement;
    expect(row().cells[4]).toHaveTextContent('—');

    fireEvent.click(within(table).getByRole('button', { name: '编辑' }));
    fireEvent.click(screen.getByRole('button', { name: '保存完成' }));

    await waitFor(() => expect(row().cells[4]).toHaveTextContent('新补的解析'));
    expect(row().cells[5]).toHaveTextContent('新补的思路');
  });
});

describe('ResearchPaperDetailPage 修改试卷名称', () => {
  it('点「编辑名称」预填当前名；保存去空格后调 PATCH 并重拉详情', async () => {
    detailMock.mockResolvedValueOnce(detail());
    detailMock.mockResolvedValueOnce(detail({ paper: { ...detail().paper, title: '新卷名' } }));
    renderDetail();

    await screen.findByText('真题卷 A');
    fireEvent.click(screen.getByTestId('paper-title-edit'));
    const input = screen.getByLabelText('试卷名称') as HTMLInputElement;
    expect(input.value).toBe('真题卷 A');

    fireEvent.change(input, { target: { value: '  新卷名  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(renameMock).toHaveBeenCalledWith(7, '新卷名'));
    await waitFor(() => expect(screen.getByRole('heading', { name: '新卷名' })).toBeInTheDocument());
    expect(screen.queryByLabelText('试卷名称')).not.toBeInTheDocument();
  });

  it('名称为空或没改时保存禁用；取消不发请求', async () => {
    renderDetail();
    await screen.findByText('真题卷 A');
    fireEvent.click(screen.getByTestId('paper-title-edit'));
    const input = screen.getByLabelText('试卷名称');

    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.change(input, { target: { value: '真题卷 A' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByLabelText('试卷名称')).not.toBeInTheDocument();
    expect(renameMock).not.toHaveBeenCalled();
  });
});

describe('ResearchPaperDetailPage 新增 / 引用 / 删除题目', () => {
  it('顶部与列表右下角都有新增与引用文字按钮', async () => {
    renderDetail();
    await screen.findByTestId('detail-table');
    const table = screen.getByTestId('detail-table');
    const footer = within(table).getByTestId('detail-actions-bottom');

    for (const [testId, label, text, container] of [
      ['paper-add-question', '新增题目', '新增', null],
      ['paper-reference-questions', '引用其它试卷题目', '引用', null],
      ['paper-add-question-bottom', '新增题目', '新增', footer],
      ['paper-reference-questions-bottom', '引用其它试卷题目', '引用', footer],
    ] as const) {
      const btn = container ? within(container).getByTestId(testId) : screen.getByTestId(testId);
      expect(btn).toHaveAttribute('aria-label', label);
      expect(btn).toHaveAttribute('title', label);
      expect(btn).toHaveTextContent(text);
    }
  });

  it('列表右下角新增按钮可打开新增抽屉', async () => {
    renderDetail();
    await screen.findByTestId('detail-table');
    fireEvent.click(screen.getByTestId('paper-add-question-bottom'));
    expect(await screen.findByTestId('drawer-create-stub')).toBeInTheDocument();
  });

  it('列表右下角引用按钮可打开引用弹窗', async () => {
    renderDetail();
    await screen.findByTestId('detail-table');
    fireEvent.click(screen.getByTestId('paper-reference-questions-bottom'));
    expect(await screen.findByTestId('reference-stub')).toBeInTheDocument();
  });

  it('点新增题目 → 打开抽屉新增模式，默认题号=当前最大题号+1；创建完成重拉详情', async () => {
    detailMock.mockResolvedValueOnce(detail({
      questions: [
        question({ id: 1, questionNo: 2 }),
        question({ id: 2, questionNo: 7 }),
      ],
    }));
    renderDetail();
    await screen.findByTestId('detail-table');
    fireEvent.click(screen.getByTestId('paper-add-question'));

    const stub = await screen.findByTestId('drawer-create-stub');
    expect(within(stub).getByTestId('drawer-create-paper-id')).toHaveTextContent('7');
    expect(within(stub).getByTestId('drawer-create-no')).toHaveTextContent('8');
    expect(within(stub).getByTestId('drawer-create-subject')).toHaveTextContent('数学');
    expect(detailMock).toHaveBeenCalledTimes(1);

    fireEvent.click(within(stub).getByRole('button', { name: '创建完成' }));
    await waitFor(() => expect(detailMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('drawer-create-stub')).not.toBeInTheDocument();
  });

  it('空卷新增题目默认题号为 1', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [] }));
    renderDetail();
    await screen.findByTestId('detail-empty');
    fireEvent.click(screen.getByTestId('paper-add-question'));
    expect(await screen.findByTestId('drawer-create-no')).toHaveTextContent('1');
  });

  it('点删除 → 确认框说明后果；确认后调 API、toast 并重拉详情', async () => {
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByTestId('question-delete-9'));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('确定从本卷删除第 1 题？');
    expect(dialog).toHaveTextContent('仅属于本卷且无学生作答记录');

    fireEvent.click(within(dialog).getByLabelText('确认'));
    await waitFor(() => expect(deleteQuestionMock).toHaveBeenCalledWith(7, 9));
    await waitFor(() => expect(detailMock).toHaveBeenCalledTimes(2));
  });

  it('删除确认点取消 → 不调 API，关闭确认框', async () => {
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    fireEvent.click(within(table).getByTestId('question-delete-9'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('取消'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleteQuestionMock).not.toHaveBeenCalled();
  });

  it('点引用其它试卷题目 → 打开引用弹窗并传本卷已有题 id；加入后重拉详情', async () => {
    renderDetail();
    await screen.findByTestId('detail-table');
    fireEvent.click(screen.getByTestId('paper-reference-questions'));

    const stub = await screen.findByTestId('reference-stub');
    expect(within(stub).getByTestId('reference-paper-id')).toHaveTextContent('7');
    expect(within(stub).getByTestId('reference-subject-id')).toHaveTextContent('1');
    expect(within(stub).getByTestId('reference-existing')).toHaveTextContent('[9]');
    expect(detailMock).toHaveBeenCalledTimes(1);

    fireEvent.click(within(stub).getByRole('button', { name: '引用完成' }));
    await waitFor(() => expect(detailMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('reference-stub')).not.toBeInTheDocument();
  });
});

describe('ResearchPaperDetailPage Markdown 导出入口', () => {
  it('右上角是「导出」文字按钮，点击打开导出弹窗并可关闭', async () => {
    renderDetail();
    const button = await screen.findByTestId('paper-export');
    expect(button).toHaveAttribute('title', '导出 Markdown');
    expect(button).toHaveTextContent('导出');
    expect(button.querySelector('svg')).toBeNull();

    fireEvent.click(button);
    const dialog = await screen.findByTestId('export-dialog-stub');
    expect(within(dialog).getByTestId('export-dialog-paper')).toHaveTextContent('7:真题卷 A');
    expect(within(dialog).getByTestId('export-dialog-subject')).toHaveTextContent('1:数学');
    expect(within(dialog).getByTestId('export-dialog-count')).toHaveTextContent('1');

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭导出对话框' }));
    await waitFor(() => expect(screen.queryByTestId('export-dialog-stub')).not.toBeInTheDocument());
  });

  it('试卷无题目时导出按钮禁用', async () => {
    detailMock.mockResolvedValueOnce(detail({ questions: [] }));
    renderDetail();
    await screen.findByTestId('detail-empty');
    expect(screen.getByTestId('paper-export')).toBeDisabled();
  });

  it('表格仍保持 8 列，不因导出增加勾选列', async () => {
    renderDetail();
    const table = await screen.findByTestId('detail-table');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(8);
    expect(within(table).queryByTestId('export-select-all')).not.toBeInTheDocument();
  });
});
