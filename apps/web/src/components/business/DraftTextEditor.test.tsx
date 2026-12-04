import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { DraftTextEditor } from './DraftTextEditor';

afterEach(() => cleanup());

function setup(initial = '') {
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  const { container } = render(
    <DraftTextEditor initial={initial} x={10} y={20} width={280} onCommit={onCommit} onCancel={onCancel} />,
  );
  const ta = container.querySelector('textarea')!;
  return { container, ta, onCommit, onCancel };
}

describe('DraftTextEditor', () => {
  it('Enter 提交当前值，Shift+Enter 不提交', () => {
    const { ta, onCommit } = setup();
    fireEvent.change(ta, { target: { value: '第一行\n第二行' } });
    fireEvent.keyDown(ta, { key: 'Enter', shiftKey: true });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('第一行\n第二行');
  });

  it('输入法组合中的 Enter 不提交', () => {
    const { ta, onCommit } = setup();
    fireEvent.keyDown(ta, { key: 'Enter', keyCode: 229, isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('Esc 取消；点击确认按钮提交', () => {
    const { container, ta, onCommit, onCancel } = setup('原值');
    fireEvent.keyDown(ta, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.change(ta, { target: { value: '新值' } });
    fireEvent.click(container.querySelector('button[title="确认文本"]')!);
    expect(onCommit).toHaveBeenCalledWith('新值');
  });
});
