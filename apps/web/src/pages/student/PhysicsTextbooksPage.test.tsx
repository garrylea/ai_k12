import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PhysicsTextbooksPage from './PhysicsTextbooksPage';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    getMyPoints: vi.fn().mockResolvedValue({
      balance: 0,
      totalEarned: 0,
      todayEarned: 0,
      level: { code: 'pichai', name: '劈柴', index: 0, threshold: 0 },
      nextLevel: { code: 'zhutie', name: '铸铁', index: 1, threshold: 500 },
      pointsToNextLevel: 500,
      progressPercent: 0,
    }),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});

describe('PhysicsTextbooksPage', () => {
  it('列出八上/八下/九年级三本物理课本，点击打开对应 PDF', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);

    render(
      <MemoryRouter>
        <PhysicsTextbooksPage />
      </MemoryRouter>,
    );

    const books = screen.getAllByRole('button', { name: /打开/ });
    expect(books).toHaveLength(3);
    expect(books[0]).toHaveTextContent('八年级上册');
    expect(books[1]).toHaveTextContent('八年级下册');
    expect(books[2]).toHaveTextContent('九年级全一册');

    fireEvent.click(books[0]);
    expect(open).toHaveBeenCalledWith(
      encodeURI('/textbooks/physics/八上.pdf'),
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('不显示「开始学习」按钮', () => {
    render(
      <MemoryRouter>
        <PhysicsTextbooksPage />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('button', { name: '开始学习' })).not.toBeInTheDocument();
  });
});
