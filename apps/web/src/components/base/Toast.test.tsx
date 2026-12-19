import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { ToastContainer, toast } from './Toast';

afterEach(() => cleanup());

describe('ToastContainer', () => {
  it('显示 toast 且容器层级 z-[1000] 高于截图悬浮层 z-[999]', async () => {
    const { container } = render(<ToastContainer />);
    toast('error', '复制失败');
    await waitFor(() => expect(screen.getByText('复制失败')).toBeTruthy());
    expect(container.firstElementChild?.className).toContain('z-[1000]');
    expect(container.firstElementChild?.className).not.toContain('z-[100]');
  });
});
