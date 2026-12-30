import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ResearchPaperExportDialog from '../ResearchPaperExportDialog';
import { exportResearchPaperMarkdown } from '../researchPaperExport';
import type { ResearchQuestionDetail } from '@/services/api';

vi.mock('../researchPaperExport', () => ({
  exportResearchPaperMarkdown: vi.fn(),
}));

const exportMock = vi.mocked(exportResearchPaperMarkdown);

function q(over: Partial<ResearchQuestionDetail> = {}): ResearchQuestionDetail {
  return {
    id: 11,
    questionNo: 1,
    type: 'choice',
    content: '第一道题的题干内容',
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

const QUESTIONS = [
  q({ id: 11, questionNo: 1, content: '第一题' }),
  q({ id: 12, questionNo: 2, subNo: 1, content: '第二题' }),
  q({ id: 13, questionNo: 3, content: '第三题' }),
  q({ id: 14, questionNo: 4, content: '第四题' }),
];
const PAPER = { id: 7, title: '真题卷' };

function renderDialog(questions = QUESTIONS, onClose = vi.fn()) {
  const view = render(<ResearchPaperExportDialog paper={PAPER} questions={questions} onClose={onClose} />);
  return { onClose, container: view.container };
}

beforeEach(() => {
  exportMock.mockReset().mockResolvedValue({ filename: '真题卷.md', questionCount: 4 });
});

afterEach(() => {
  cleanup();
});

describe('ResearchPaperExportDialog 选题', () => {
  it('打开默认全选，取消与下载为圆形图标按钮，顶部不再出现关闭 X', () => {
    renderDialog();
    expect(screen.queryByRole('button', { name: '关闭' })).not.toBeInTheDocument();
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 4 / 共 4 题');
    expect((screen.getByTestId('export-select-all') as HTMLInputElement).checked).toBe(true);
    for (const question of QUESTIONS) {
      expect((screen.getByTestId(`export-question-${question.id}`) as HTMLInputElement).checked).toBe(true);
    }
    const cancel = screen.getByRole('button', { name: '取消' });
    expect(cancel.querySelector('svg')).not.toBeNull();
    expect(cancel).toHaveTextContent('');
    expect(cancel.className).toContain('rounded-full');
    const download = screen.getByRole('button', { name: '下载' });
    expect(download.querySelector('svg')).not.toBeNull();
    expect(download).toHaveTextContent('');
    expect(download.className).toContain('rounded-full');
    expect(download.className).not.toContain('rounded-lg');
    expect(screen.getByText('2(1)')).toBeInTheDocument();
  });

  it('部分勾选显示半选态；全不选时下载禁用；全选可切换', () => {
    renderDialog();
    fireEvent.click(screen.getByTestId('export-question-11'));
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 3 / 共 4 题');
    const all = screen.getByTestId('export-select-all') as HTMLInputElement;
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(true);

    fireEvent.click(all);
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 4 / 共 4 题');
    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);

    fireEvent.click(all);
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 0 / 共 4 题');
    expect(screen.getByTestId('export-download')).toBeDisabled();
  });

  it('部分勾选按卷内顺序传入 selectedIds（不按点击先后）', async () => {
    renderDialog();
    fireEvent.click(screen.getByTestId('export-question-12'));
    fireEvent.click(screen.getByTestId('export-question-14'));
    fireEvent.click(screen.getByTestId('export-question-11'));
    fireEvent.click(screen.getByTestId('export-question-13'));
    // 当前全不选；重新勾选顺序 13 → 11，Set 插入顺序为 13,11
    fireEvent.click(screen.getByTestId('export-question-13'));
    fireEvent.click(screen.getByTestId('export-question-11'));
    expect(screen.getByTestId('export-selected-count')).toHaveTextContent('已选 2 / 共 4 题');

    fireEvent.click(screen.getByRole('button', { name: '下载' }));
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1));
    expect(exportMock).toHaveBeenCalledWith({
      paper: PAPER,
      questions: QUESTIONS,
      selectedIds: [11, 13],
    });
  });
});

describe('ResearchPaperExportDialog 导出状态', () => {
  it('导出中禁用下载与取消，遮罩点击不关闭；成功后关闭', async () => {
    let resolveExport!: () => void;
    exportMock.mockReturnValueOnce(new Promise<{ filename: string; questionCount: number }>((resolve) => {
      resolveExport = () => resolve({ filename: '真题卷.md', questionCount: 4 });
    }));
    const { onClose, container } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '下载' }));
    await waitFor(() => expect(screen.getByTestId('export-progress')).toBeInTheDocument());
    expect(screen.getByTestId('export-download')).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
    const backdrop = container.querySelector('.fixed.inset-0')?.firstElementChild;
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { resolveExport(); });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('失败时在弹窗内显示错误原因且不关闭，点确认后关闭', async () => {
    exportMock.mockRejectedValueOnce(new Error('第 2 题题干图片加载失败：/assets/a.png（HTTP 404）'));
    const { onClose } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: '下载' }));
    const alert = await screen.findByTestId('export-error');
    expect(alert).toHaveTextContent('第 2 题题干图片加载失败：/assets/a.png（HTTP 404）');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '下载' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('export-error-confirm'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('非导出中取消关闭', () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
