import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PrintPreview } from './PrintPreview';
import { fetchTargetedAnswers } from '@/services/api';

vi.mock('@/services/api', () => ({ fetchTargetedAnswers: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  document.body.classList.remove('print-open');
});

const questions = [{ n: '1', text: '题面' }];

describe('PrintPreview', () => {
  it('open=false 不渲染', () => {
    render(<PrintPreview open={false} questions={questions} onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('打开后显示预览与按钮，Esc 触发 onClose', async () => {
    const onClose = vi.fn();
    render(<PrintPreview open questions={questions} onClose={onClose} />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: '导出 PDF' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '关闭' })).toBeTruthy();
    expect(document.body.classList.contains('print-open')).toBe(true);

    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点「导出 PDF」调 window.print', async () => {
    const spy = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(<PrintPreview open questions={questions} onClose={() => {}} />);

    await userEvent.click(screen.getByRole('button', { name: '导出 PDF' }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  });

  it('默认不显示「带答案」勾选（非专项页面的 n 不是题目 id）', () => {
    render(<PrintPreview open questions={questions} onClose={() => {}} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('canIncludeAnswers 时勾选才拉答案，拉回后渲染答案页', async () => {
    vi.mocked(fetchTargetedAnswers).mockResolvedValue([{ questionId: 1, answer: 'C' }]);
    render(<PrintPreview open questions={questions} canIncludeAnswers onClose={() => {}} />);

    expect(screen.queryByTestId('print-answers')).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: /带答案/ }));

    await waitFor(() => expect(fetchTargetedAnswers).toHaveBeenCalledWith([1]));
    await waitFor(() => expect(screen.getByTestId('print-answers')).toBeTruthy());
    expect(screen.getByTestId('print-answers').textContent).toContain('C');
  });
});
