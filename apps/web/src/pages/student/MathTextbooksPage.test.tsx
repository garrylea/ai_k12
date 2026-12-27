import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import MathTextbooksPage from './MathTextbooksPage';
import { fetchSubjects } from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    fetchSubjects: vi.fn(),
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

const fetchSubjectsMock = vi.mocked(fetchSubjects);

function LocationProbe({ testId }: { testId: string }) {
  const location = useLocation();
  const subjectId = (location.state as { subjectId?: number } | null)?.subjectId;
  return (
    <div data-testid={testId}>
      {location.pathname}|{String(subjectId)}
    </div>
  );
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/student/math-textbooks']}>
      <Routes>
        <Route path="/student/math-textbooks" element={<MathTextbooksPage />} />
        <Route path="/student/star-map" element={<LocationProbe testId="star-map-probe" />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fetchSubjectsMock.mockReset();
  fetchSubjectsMock.mockResolvedValue([
    { id: 2, name: '数学', code: 'math', gradeBands: ['junior'] },
    { id: 1, name: '语文', code: 'chinese', gradeBands: ['junior'] },
  ]);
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

describe('MathTextbooksPage', () => {
  it('列出九上/九下两本数学课本，点击打开对应 PDF', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);

    renderPage();

    const books = screen.getAllByRole('button', { name: /打开/ });
    expect(books).toHaveLength(2);
    expect(books[0]).toHaveTextContent('九年级上册');
    expect(books[1]).toHaveTextContent('九年级下册');

    fireEvent.click(books[0]);
    expect(open).toHaveBeenCalledWith(
      encodeURI('/textbooks/math/数学九年级上册.pdf'),
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('「开始学习」带上数学 subjectId 进入星图', async () => {
    renderPage();

    const start = screen.getByRole('button', { name: '开始学习' });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);

    expect(await screen.findByTestId('star-map-probe')).toHaveTextContent(
      '/student/star-map|2',
    );
  });
});
