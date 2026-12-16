import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamTrainingExplanation } from './api';

/**
 * 训练题按需流式解析（Task 5）前端 API 契约。
 * 钉住：POST 路径与 body、SSE 分片解析（含跨 chunk 的半帧）、signal 透传、
 * 以及 SSE 头之前的 JSON 错误（409 等）必须带 status 抛出、不能吞。
 */
afterEach(() => {
  vi.restoreAllMocks();
});

function sseResponse(chunks: string[]): Response {
  return {
    ok: true,
    body: new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
        c.close();
      },
    }),
  } as unknown as Response;
}

function errorResponse(status: number, body: unknown): Response {
  return {
    ok: false,
    status,
    body: null,
    json: async () => body,
  } as unknown as Response;
}

describe('streamTrainingExplanation', () => {
  it('依次产出 meta/content/done 事件（含跨分片的半帧）', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        'data: {"type":"meta","mode":"local","modelKey":"qwen3"}\n\n',
        'data: {"type":"content","del',
        'ta":"解"}\n\n',
        'data: {"type":"done","questionId":7,"explanation":"解题步骤","approach":null}\n\n',
      ]),
    );

    const events = [];
    for await (const e of streamTrainingExplanation(7, 'local')) events.push(e);

    expect(events).toEqual([
      { type: 'meta', mode: 'local', modelKey: 'qwen3' },
      { type: 'content', delta: '解' },
      { type: 'done', questionId: 7, explanation: '解题步骤', approach: null },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/training/questions/7/explanation/stream',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ mode: 'local' }),
      }),
    );
  });

  it('SSE 头之前的 409 JSON 错误抛出服务器 message 且带 status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      errorResponse(409, { code: 1001, message: '该题解析正在生成中，请稍后再试' }),
    );

    const err = await (async () => {
      try {
        for await (const _e of streamTrainingExplanation(7, 'cloud')) {
          // consume
        }
        return null;
      } catch (e) {
        return e as Error & { status?: number };
      }
    })();

    expect(err).toBeInstanceOf(Error);
    expect(err?.message).toBe('该题解析正在生成中，请稍后再试');
    expect(err?.status).toBe(409);
  });

  it('把 signal 传入 fetch init', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse([]));
    const controller = new AbortController();

    for await (const _e of streamTrainingExplanation(7, 'cloud', controller.signal)) {
      // consume
    }

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBe(controller.signal);
    expect(JSON.parse(String(init.body))).toEqual({ mode: 'cloud' });
  });

  it('未知/畸形 JSON 行被跳过，不中断后续事件', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        'data: not-json\n\n',
        'data: {"type":"content","delta":"成"}\n\n',
      ]),
    );

    const events = [];
    for await (const e of streamTrainingExplanation(7, 'local')) events.push(e);
    expect(events).toEqual([{ type: 'content', delta: '成' }]);
  });
});
