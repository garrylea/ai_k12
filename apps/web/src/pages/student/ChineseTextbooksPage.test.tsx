import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ChineseTextbooksPage from './ChineseTextbooksPage';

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

describe('ChineseTextbooksPage', () => {
  it('列出 6 本统编版课本，点击打开对应 PDF', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);

    render(
      <MemoryRouter>
        <ChineseTextbooksPage />
      </MemoryRouter>,
    );

    const cards = screen.getAllByRole('button', { name: /打开/ });
    expect(cards).toHaveLength(6);

    fireEvent.click(cards[0]);
    expect(open).toHaveBeenCalledWith(
      '/textbooks/%E4%B8%83%E4%B8%8A.pdf',
      '_blank',
      'noopener,noreferrer',
    );
  });
});
