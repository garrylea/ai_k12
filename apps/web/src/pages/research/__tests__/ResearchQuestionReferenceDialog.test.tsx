import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ResearchQuestionReferenceDialog from '../ResearchQuestionReferenceDialog';
import {
  getResearchPaper,
  listResearchPapers,
  referenceResearchQuestions,
  type ResearchPaperDetailResult,
  type ResearchPaperListResult,
  type ResearchQuestionDetail,
} from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    listResearchPapers: vi.fn(),
    getResearchPaper: vi.fn(),
    referenceResearchQuestions: vi.fn(),
  };
});
vi.mock('@/components/base/Toast', () => ({ toast: vi.fn() }));

const listMock = vi.mocked(listResearchPapers);
const detailMock = vi.mocked(getResearchPaper);
const referenceMock = vi.mocked(referenceResearchQuestions);

function q(over: Partial<ResearchQuestionDetail> = {}): ResearchQuestionDetail {
  return {
    id: 11,
    questionNo: 1,
    type: 'choice',
    content: '题目内容',
    options: null,
    answer: 'A',
    explanation: null,
    approach: null,
    source: null,
    sourceYear: null,
    materialUrl: null,
    materialText: null,
    answerVerified: true,
    isActive: true,
    knowledgePoints: [],
    modelTags: [],
    ...over,
  };
}

const PAPERS: ResearchPaperListResult = {
  items: [{
    id: 2,
    subjectId: 1,
    subjectName: '数学',
    title: '海淀期末卷',
    grade: '初二',
    gradeBand: 'junior',
    semester: 'first',
    year: 2026,
    district: '海淀',
    examType: '期末',
    sourceKey: '/p2',
    questionCount: 3,
    sessionCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  }],
  total: 1,
  page: 1,
  pageSize: 10,
};

const DETAIL: ResearchPaperDetailResult = {
  paper: PAPERS.items[0],
  questions: [
    q({ id: 11, questionNo: 1, content: '第一题' }),
    q({ id: 12, questionNo: 2, content: '第二题' }),
    q({ id: 13, questionNo: 3, content: '已停用题', isActive: false }),
  ],
};

beforeEach(() => {
  listMock.mockReset().mockResolvedValue(PAPERS);
  detailMock.mockReset().mockResolvedValue(DETAIL);
  referenceMock.mockReset().mockResolvedValue({
    added: [{ questionId: 11, questionNo: 4 }, { questionId: 12, questionNo: 5 }],
    skipped: [],
  });
});

afterEach(() => {
  cleanup();
});

function renderDialog() {
  const onClose = vi.fn();
  const onAdded = vi.fn();
  render(
    <ResearchQuestionReferenceDialog
      paperId={7}
      subjectId={1}
      existingQuestionIds={[12]}
      onClose={onClose}
      onAdded={onAdded}
    />,
  );
  return { onClose, onAdded };
}

describe('ResearchQuestionReferenceDialog', () => {
  it('关键词搜索带 subjectId + keyword，并展示试卷列表', async () => {
    renderDialog();
    await screen.findByTestId('reference-paper-2');
    expect(listMock).toHaveBeenCalledWith({ subjectId: 1, keyword: undefined, page: 1, pageSize: 10 });

    fireEvent.change(screen.getByTestId('reference-keyword-input'), { target: { value: '  海淀 ' } });
    fireEvent.click(screen.getByTestId('reference-search-submit'));
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith(
      { subjectId: 1, keyword: '海淀', page: 1, pageSize: 10 },
    ));
  });

  it('按学科与年份筛选试卷', async () => {
    renderDialog();
    await screen.findByTestId('reference-paper-2');
    expect(screen.getByTestId('reference-subject-filter')).toHaveValue('1');

    fireEvent.change(screen.getByTestId('reference-subject-filter'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('reference-year-input'), { target: { value: '2025' } });
    fireEvent.click(screen.getByTestId('reference-search-submit'));
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith(
      { subjectId: 2, year: 2025, page: 1, pageSize: 10 },
    ));

    fireEvent.change(screen.getByTestId('reference-subject-filter'), { target: { value: '' } });
    fireEvent.change(screen.getByTestId('reference-year-input'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('reference-search-submit'));
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith(
      { page: 1, pageSize: 10 },
    ));
  });

  it('选卷加载题目；已在本卷与已停用的题禁用', async () => {
    renderDialog();
    fireEvent.click(await screen.findByTestId('reference-paper-2'));

    expect(detailMock).toHaveBeenCalledWith(2);
    const q1 = await screen.findByLabelText('选择第 1 题') as HTMLInputElement;
    const q2 = screen.getByLabelText('选择第 2 题') as HTMLInputElement;
    const q3 = screen.getByLabelText('选择第 3 题') as HTMLInputElement;
    expect(q1.disabled).toBe(false);
    expect(q2.disabled).toBe(true); // 已在本卷
    expect(q3.disabled).toBe(true); // 已停用
    expect(screen.getByText('已在本卷')).toBeInTheDocument();
    expect(screen.getByText('已停用')).toBeInTheDocument();
  });

  it('勾选多题按勾选顺序提交 questionIds，成功后 toast 并 onAdded', async () => {
    const { onAdded } = renderDialog();
    fireEvent.click(await screen.findByTestId('reference-paper-2'));
    const q1 = await screen.findByLabelText('选择第 1 题');
    const q2 = screen.getByLabelText('选择第 2 题');
    expect(screen.getByTestId('reference-submit')).toBeDisabled();

    fireEvent.click(q2);
    fireEvent.click(q1);
    const submit = screen.getByTestId('reference-submit');
    expect(submit).toHaveTextContent('加入本卷（2）');
    fireEvent.click(submit);

    await waitFor(() => expect(referenceMock).toHaveBeenCalledWith(7, { questionIds: [12, 11] }));
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  it('没有试卷时显示空态', async () => {
    listMock.mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 10 });
    renderDialog();
    expect(await screen.findByText('没有找到试卷')).toBeInTheDocument();
  });

  it('在弹窗内按下、松手落在遮罩上（浏览器把 click 派发到遮罩）不会误关弹窗', async () => {
    const { onClose } = renderDialog();
    const overlay = await screen.findByRole('dialog');
    const inner = screen.getByTestId('reference-keyword-input');
    // 拖选文字跨出弹窗：mousedown 在内部，click 的 target 变成遮罩（共同祖先）
    fireEvent.mouseDown(inner);
    fireEvent.click(overlay);
    expect(onClose).not.toHaveBeenCalled();

    // 真正点击遮罩（按下与松开都在遮罩上）才关闭
    fireEvent.mouseDown(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ResearchQuestionReferenceDialog 完整题面悬停div', () => {
  it('题干被裁切时，鼠标放到某题上弹出该题完整内容（含图片与 SVG），换题即换内容', async () => {
    const rich11 = '第一题完整题干\n\n![示意图](/uploads/research/a.png)\n\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>';
    detailMock.mockResolvedValueOnce({
      ...DETAIL,
      questions: [
        q({ id: 11, questionNo: 1, content: rich11 }),
        q({ id: 12, questionNo: 2, content: '第二题完整题干' }),
      ],
    });
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(300);
    const clientSpy = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(96);
    try {
      renderDialog();
      fireEvent.click(await screen.findByTestId('reference-paper-2'));
      const card11 = await screen.findByTestId('reference-question-11');
      const card12 = screen.getByTestId('reference-question-12');

      fireEvent.mouseEnter(card11);
      const panel = await screen.findByTestId('reference-question-hover-panel');
      expect(panel).toHaveAttribute('data-question-id', '11');
      expect(panel).toHaveTextContent('第一题完整题干');
      expect(panel.querySelector('img')).not.toBeNull();
      expect(panel.querySelector('svg')).not.toBeNull();

      fireEvent.mouseEnter(card12);
      await waitFor(() => {
        const next = screen.getByTestId('reference-question-hover-panel');
        expect(next).toHaveAttribute('data-question-id', '12');
        expect(next).toHaveTextContent('第二题完整题干');
      });
    } finally {
      scrollSpy.mockRestore();
      clientSpy.mockRestore();
    }
  });

  it('题干未被裁切时悬停不弹浮层（信息已完整可见）', async () => {
    renderDialog();
    fireEvent.click(await screen.findByTestId('reference-paper-2'));
    const card11 = await screen.findByTestId('reference-question-11');
    fireEvent.mouseEnter(card11);
    expect(screen.queryByTestId('reference-question-hover-panel')).not.toBeInTheDocument();
  });
});
