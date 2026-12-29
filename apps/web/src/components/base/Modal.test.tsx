import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Modal } from './Modal';

afterEach(() => cleanup());

describe('Modal 遮罩关闭', () => {
  it('点击背景层关闭', () => {
    const onClose = vi.fn();
    const { container } = render(
      <Modal open onClose={onClose} title="标题"><p>内容</p></Modal>,
    );
    const backdrop = container.querySelector('[class~="bg-black/40"]')!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('从卡片内按下、松手落在背景上（click 派发到外层容器）不会误关', () => {
    const onClose = vi.fn();
    const { container } = render(
      <Modal open onClose={onClose} title="标题"><p>内容</p></Modal>,
    );
    const outer = container.querySelector('.fixed')!;
    fireEvent.mouseDown(screen.getByText('内容'));
    fireEvent.click(outer);
    expect(onClose).not.toHaveBeenCalled();
  });
});
