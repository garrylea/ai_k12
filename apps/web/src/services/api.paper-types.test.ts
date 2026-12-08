import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getPaperTypeCounts, getPaperTypePapers, startPaperTypePractice,
} from './api';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(data: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    json: () => Promise.resolve({ code: 0, message: 'ok', data }),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('按题型专项 API', () => {
  it('options', async () => {
    const f = stubFetch({ papers: [] });
    await getPaperTypePapers(9);
    expect(f.mock.calls[0][0]).toBe('/api/training/paper-types/options?subjectId=9');
  });

  it('counts：paperIds 逗号拼接并编码', async () => {
    const f = stubFetch({ counts: {}, total: 0 });
    await getPaperTypeCounts(9, [433, 862]);
    expect(f.mock.calls[0][0]).toBe('/api/training/paper-types/counts?subjectId=9&paperIds=433%2C862');
  });

  it('start：POST body 带 subjectId/paperIds/types', async () => {
    const f = stubFetch({ questions: [], sessionId: null });
    await startPaperTypePractice({ subjectId: 9, paperIds: [433], types: ['true_false'] });
    expect(f.mock.calls[0][0]).toBe('/api/training/paper-types/start');
    expect(f.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({
      subjectId: 9, paperIds: [433], types: ['true_false'],
    });
  });
});
