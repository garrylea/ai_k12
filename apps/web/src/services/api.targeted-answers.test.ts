import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTargetedAnswers } from './api';

afterEach(() => vi.unstubAllGlobals());

describe('fetchTargetedAnswers 分片', () => {
  it('超过 50 题按 50 一批请求并按入参顺序合并', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { questionIds: number[] };
      return {
        json: async () => ({
          code: 0, message: 'ok',
          data: { answers: body.questionIds.map((id) => ({ questionId: id, answer: 'A' })) },
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const answers = await fetchTargetedAnswers(ids);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(answers.map((a) => a.questionId)).toEqual(ids);
  });
});
