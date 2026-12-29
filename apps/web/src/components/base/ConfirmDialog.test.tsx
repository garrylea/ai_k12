import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConfirmDialog } from './ConfirmDialog';

afterEach(() => cleanup());

describe('ConfirmDialog 遮罩关闭', () => {
  it('按下与点击都在遮罩上才关闭', () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog open message="确认删除？" onConfirm={() => {}} onCancel={onCancel} />,
    );
    const overlay = screen.getByRole('dialog');
    fireEvent.mouseDown(overlay);
    fireEvent.click(overlay);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('在卡片内按下、松手落在遮罩上（click 派发到遮罩）不会误关', () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog open message="确认删除？" onConfirm={() => {}} onCancel={onCancel} />,
    );
    const overlay = screen.getByRole('dialog');
    fireEvent.mouseDown(screen.getByText('确认删除？'));
    fireEvent.click(overlay);
    expect(onCancel).not.toHaveBeenCalled();
  });
});
