import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ExplanationStreamService,
  ExplanationStreamError,
  MAX_STARTS_PER_WINDOW,
  RATE_WINDOW_MS,
  LONG_ANSWER_MIN_LEN,
} from './explanation-stream.service';

const baseQ: any = {
  id: 99,
  subject_id: 1,
  type: 'choice',
  content: '题',
  answer: 'B',
  explanation: null,
  approach: '',
  options: null,
  material_text: null,
  material_url: null,
};

function makeDeps(overrides: { repo?: any; capability?: any; materialDoc?: any } = {}) {
  const repo = {
    findById: vi.fn().mockResolvedValue(baseQ),
    findSubjectCode: vi.fn().mockResolvedValue('chinese'),
    findPassageGenre: vi.fn().mockResolvedValue(null),
    updateExplanation: vi.fn().mockResolvedValue(undefined),
    ...overrides.repo,
  };
  const capability = {
    streamByMode: vi.fn(),
    ...overrides.capability,
  };
  const materialDoc = overrides.materialDoc;
  const service = new ExplanationStreamService(repo as never, capability as never, materialDoc as never);
  return { service, repo, capability };
}

function streamOf(events: any[]) {
  return async function* () {
    for (const e of events) yield e;
  };
}

async function collect(gen: AsyncGenerator<any>) {
  const out: any[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ExplanationStreamService.prepare', () => {
  it('1. 无参考答案 -> 400（该题暂无参考答案）', async () => {
    const { service } = makeDeps({
      repo: { findById: vi.fn().mockResolvedValue({ ...baseQ, answer: '   ' }) },
    });
    await expect(
      service.prepare({ questionId: 99, studentId: 7, mode: 'local' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 1001, message: '该题暂无参考答案' },
    });
  });

  it('2. 已有 explanation -> done，不调 capability、不占 inFlight/频控', async () => {
    const { service, capability, repo } = makeDeps({
      repo: {
        findById: vi.fn().mockImplementation(async (id: number) =>
          id === 99
            ? { ...baseQ, explanation: ' 已有解析 ', approach: ' 思路 ' }
            : { ...baseQ, id }),
      },
    });
    const prepared = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(prepared).toEqual({
      kind: 'done',
      payload: { questionId: 99, explanation: '已有解析', approach: '思路' },
    });
    expect(capability.streamByMode).not.toHaveBeenCalled();
    expect(repo.updateExplanation).not.toHaveBeenCalled();

    // 同学生还能立刻进入另一题的流：说明没占 activeByStudent / 频控窗口
    const next = await service.prepare({ questionId: 100, studentId: 7, mode: 'cloud' });
    expect(next.kind).toBe('stream');
  });

  it('3. 长答案（>=100）-> 直接写库返回 done，不调 capability、不占并发/频控', async () => {
    const longAnswer = 'x'.repeat(LONG_ANSWER_MIN_LEN);
    const { service, capability, repo } = makeDeps({
      repo: {
        findById: vi.fn().mockImplementation(async (id: number) =>
          id === 99 ? { ...baseQ, answer: longAnswer } : { ...baseQ, id }),
      },
    });
    const prepared = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(prepared.kind).toBe('done');
    expect(repo.updateExplanation).toHaveBeenCalledWith(99, longAnswer);
    expect(capability.streamByMode).not.toHaveBeenCalled();

    // 免费路径不占学生并发/频控
    const next = await service.prepare({ questionId: 100, studentId: 7, mode: 'local' });
    expect(next.kind).toBe('stream');
  });

  it('4. 同题并发第二个 prepare -> 409；release 后可再 prepare（释放幂等）', async () => {
    const { service } = makeDeps();
    const first = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(first.kind).toBe('stream');

    await expect(
      service.prepare({ questionId: 99, studentId: 8, mode: 'cloud' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 1001, message: '该题解析正在生成中，请稍后再试' },
    });

    (first as any).release();
    (first as any).release(); // 幂等

    const again = await service.prepare({ questionId: 99, studentId: 8, mode: 'cloud' });
    expect(again.kind).toBe('stream');
  });

  it('5. 同学生已有在途流再 prepare 另一题 -> 409；release 后可', async () => {
    const { service } = makeDeps();
    const first = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(first.kind).toBe('stream');

    await expect(
      service.prepare({ questionId: 100, studentId: 7, mode: 'local' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 1001, message: '请先停止当前解析生成' },
    });

    (first as any).release();
    const next = await service.prepare({ questionId: 100, studentId: 7, mode: 'local' });
    expect(next.kind).toBe('stream');
  });

  it('6. 每学生 10 次/10 分钟频控：第 11 次 429；被 409/429 拒绝的不占窗口，窗口过后恢复', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T00:00:00Z'));
    const { service, capability } = makeDeps();

    const start = async (id: number) => {
      const p = await service.prepare({ questionId: id, studentId: 7, mode: 'local' });
      expect(p.kind).toBe('stream');
      if (p.kind === 'stream') p.release();
    };

    // 先跑 5 次计入窗口
    for (let i = 1; i <= 5; i++) await start(i);

    // 保持 1 条在途（第 6 次），期间 5 次「每学生 busy」409 不计入窗口
    const held = await service.prepare({ questionId: 50, studentId: 7, mode: 'local' });
    expect(held.kind).toBe('stream');
    for (let i = 6; i <= 10; i++) {
      await expect(
        service.prepare({ questionId: i, studentId: 7, mode: 'local' }),
      ).rejects.toMatchObject({ status: 409, response: { message: '请先停止当前解析生成' } });
    }
    (held as any).release();

    // 再补 4 次共 10 次额度（若被拒绝的 409 计数了，这里会提前 429）
    for (let i = 6; i <= 9; i++) await start(i);

    const now = Date.now();
    expect(now).toBe(new Date('2026-12-16T00:00:00Z').getTime());

    await expect(
      service.prepare({ questionId: 11, studentId: 7, mode: 'cloud' }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 1001, message: '生成过于频繁，请稍后再试' },
    });

    // 窗口走完（10 分钟 + 1ms）后恢复
    vi.advanceTimersByTime(RATE_WINDOW_MS + 1);
    const after = await service.prepare({ questionId: 11, studentId: 7, mode: 'cloud' });
    expect(after.kind).toBe('stream');
    expect(MAX_STARTS_PER_WINDOW).toBe(10);
    expect(capability.streamByMode).not.toHaveBeenCalled();
  });
});

describe('ExplanationStreamService.generate', () => {
  it('7. 事件转发 + 只写最终 content（不含 reasoning）+ finish 空内容报错不写库', async () => {
    const { service, capability, repo } = makeDeps();
    capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'reasoning', delta: '思考' },
      { type: 'content', delta: '第一' },
      { type: 'content', delta: '第二' },
      { type: 'finish', content: ' 第一第二 ', finishReason: 'stop' },
    ])());

    const prepared = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(prepared.kind).toBe('stream');
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    const ac = new AbortController();
    const events = await collect(service.generate(prepared, ac.signal));

    expect(events).toEqual([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'reasoning', delta: '思考' },
      { type: 'content', delta: '第一' },
      { type: 'content', delta: '第二' },
      { type: 'done', questionId: 99, explanation: '第一第二', approach: null },
    ]);
    expect(capability.streamByMode).toHaveBeenCalledTimes(1);
    expect(capability.streamByMode).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'solution',
        subject: 'chinese',
        subjectLabel: '语文',
        wrongAnswer: '',
        question: expect.objectContaining({ content: '题', answer: 'B' }),
      }),
      { mode: 'local', signal: ac.signal },
    );
    expect(repo.updateExplanation).toHaveBeenCalledTimes(1);
    expect(repo.updateExplanation).toHaveBeenCalledWith(99, '第一第二');
    expect(repo.updateExplanation.mock.calls[0][1]).not.toContain('思考');
    prepared.release();

    // finish.content 为空 -> generation_interrupted，不写库
    const empty = makeDeps();
    empty.capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'finish', content: '   ' },
    ])());
    const p2 = await empty.service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    if (p2.kind !== 'stream') throw new Error('unexpected');
    await expect(collect(empty.service.generate(p2))).rejects.toMatchObject({
      code: 'generation_interrupted',
      message: '生成结果为空，请重试',
    });
    expect(empty.repo.updateExplanation).not.toHaveBeenCalled();
  });

  it('8. abort（signal aborted / 上游抛 AbortError）-> 不写库，release 清理 inFlight', async () => {
    // a) signal 已 aborted
    const d1 = makeDeps();
    d1.capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'finish', content: '结果' },
    ])());
    const p1 = await d1.service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    if (p1.kind !== 'stream') throw new Error('unexpected');
    const ac = new AbortController();
    ac.abort();
    await expect(collect(d1.service.generate(p1, ac.signal))).rejects.toMatchObject({ name: 'AbortError' });
    expect(d1.repo.updateExplanation).not.toHaveBeenCalled();
    p1.release();
    const p1Again = await d1.service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(p1Again.kind).toBe('stream');
    if (p1Again.kind === 'stream') p1Again.release();

    // b) 上游流中途抛 AbortError
    const d2 = makeDeps();
    d2.capability.streamByMode.mockImplementation(async function* () {
      yield { type: 'meta', mode: 'local', modelKey: 'local' };
      yield { type: 'content', delta: '半截' };
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    const p2 = await d2.service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    if (p2.kind !== 'stream') throw new Error('unexpected');
    await expect(collect(d2.service.generate(p2))).rejects.toMatchObject({ name: 'AbortError' });
    expect(d2.repo.updateExplanation).not.toHaveBeenCalled();
    p2.release();
    const p2Again = await d2.service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(p2Again.kind).toBe('stream');
    if (p2Again.kind === 'stream') p2Again.release();
  });

  it('9. 并发写库：写前重读已有 explanation -> 不覆盖，done 返回已有内容', async () => {
    const { service, capability, repo } = makeDeps();
    repo.findById = vi.fn()
      .mockResolvedValueOnce(baseQ) // prepare
      .mockResolvedValueOnce({ ...baseQ, explanation: ' 别人先写好的 ', approach: ' 新思路 ' }); // 写前重读
    capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'content', delta: '新解析' },
      { type: 'finish', content: '新解析' },
    ])());

    const prepared = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    const events = await collect(service.generate(prepared));
    expect(events).toEqual([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'content', delta: '新解析' },
      { type: 'done', questionId: 99, explanation: '别人先写好的', approach: '新思路' },
    ]);
    expect(repo.updateExplanation).not.toHaveBeenCalled();
    prepared.release();
  });

  it('上游 ExplanationStreamError 原样透传（如 cloud_unavailable）', async () => {
    const { service, capability } = makeDeps();
    capability.streamByMode.mockImplementation(async function* () {
      yield { type: 'meta', mode: 'cloud', modelKey: 'qwen3.8-max' };
      throw new ExplanationStreamError('cloud_unavailable', '目前云端模型不可用，请联系运营人员！');
    });
    const prepared = await service.prepare({ questionId: 99, studentId: 7, mode: 'cloud' });
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    await expect(collect(service.generate(prepared))).rejects.toMatchObject({
      code: 'cloud_unavailable',
      message: '目前云端模型不可用，请联系运营人员！',
    });
    prepared.release();
  });

  it('写前重读 findById 期间 abort -> 不写库', async () => {
    const { service, capability, repo } = makeDeps();
    const ac = new AbortController();
    repo.findById = vi.fn()
      .mockResolvedValueOnce(baseQ) // prepare
      .mockImplementationOnce(async () => {
        ac.abort(); // 重读期间客户端停止
        return baseQ;
      });
    capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'content', delta: '新解析' },
      { type: 'finish', content: '新解析' },
    ])());

    const prepared = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    await expect(collect(service.generate(prepared, ac.signal))).rejects.toMatchObject({ name: 'AbortError' });
    expect(repo.updateExplanation).not.toHaveBeenCalled();
    prepared.release();
  });

  it('材料读取失败 -> 包装为 generation_interrupted，不裸抛、不写库', async () => {
    const { service, capability, repo } = makeDeps({
      repo: { findById: vi.fn().mockResolvedValue({ ...baseQ, material_url: 'materials/x.md' }) },
      materialDoc: { getText: vi.fn().mockRejectedValue(new Error('disk gone')) },
    });
    capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'finish', content: '不该走到这里' },
    ])());
    const prepared = await service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    await expect(collect(service.generate(prepared))).rejects.toMatchObject({
      code: 'generation_interrupted',
      message: '生成中断，请重试',
    });
    expect(capability.streamByMode).not.toHaveBeenCalled();
    expect(repo.updateExplanation).not.toHaveBeenCalled();
    prepared.release();
  });
});

describe('ExplanationStreamService 语文记叙文专属解析', () => {
  it('长答案不短路；走 chinese_narrative 模板；输出为通用解析写回题级缓存', async () => {
    const longAnswer = '参考答案'.repeat(30);
    const narrativeQ = {
      ...baseQ,
      subject_id: 2,
      answer: longAnswer,
      material_url: 'materials/narrative.md',
      material_text: '题内材料',
      full_score: 4,
    };
    const d = makeDeps({
      repo: {
        findById: vi.fn().mockResolvedValue(narrativeQ),
        findPassageGenre: vi.fn().mockResolvedValue('narrative'),
        updateExplanation: vi.fn().mockResolvedValue(undefined),
      },
    });
    const prepared = await d.service.prepare({ questionId: 99, studentId: 7, mode: 'cloud' });
    expect(prepared.kind).toBe('stream');
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    expect(prepared.explanationTemplate).toBe('chinese_narrative');
    expect(d.repo.updateExplanation).not.toHaveBeenCalled();

    // 通用题级解析：同题并发仍按题目防并发
    await expect(
      d.service.prepare({ questionId: 99, studentId: 8, mode: 'local' }),
    ).rejects.toMatchObject({ status: 409 });

    d.capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'cloud', modelKey: 'deepseek-flash' },
      { type: 'content', delta: '**题型**：人物形象' },
      { type: 'finish', content: '**题型**：人物形象\n① 关键词 + 原文分析' },
    ])());
    const events = await collect(d.service.generate(prepared));
    expect(events.at(-1)).toEqual({
      type: 'done',
      questionId: 99,
      explanation: '**题型**：人物形象\n① 关键词 + 原文分析',
      approach: null,
    });
    expect(d.capability.streamByMode).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'solution',
        subject: 'chinese',
        wrongAnswer: '',
        explanationTemplate: 'chinese_narrative',
        question: expect.objectContaining({
          content: '题',
          answer: longAnswer,
          material: '题内材料',
          fullScore: 4,
        }),
      }),
      { mode: 'cloud', signal: undefined },
    );
    expect(d.repo.updateExplanation).toHaveBeenCalledWith(99, `**题型**：人物形象\n① 关键词 + 原文分析`);
    prepared.release();
  });

  it('非连续性文本：走 chinese_non_continuous 模板，长答案不短路，写回题级缓存', async () => {
    const longAnswer = '参考答案'.repeat(30);
    const nonContinuousQ = {
      ...baseQ,
      subject_id: 2,
      answer: longAnswer,
      material_url: 'materials/non-continuous.md',
      material_text: '材料一……材料二……',
      full_score: 6,
    };
    const d = makeDeps({
      repo: {
        findById: vi.fn().mockResolvedValue(nonContinuousQ),
        findPassageGenre: vi.fn().mockResolvedValue('non_continuous'),
        updateExplanation: vi.fn().mockResolvedValue(undefined),
      },
    });
    const prepared = await d.service.prepare({ questionId: 99, studentId: 7, mode: 'local' });
    expect(prepared.kind).toBe('stream');
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    expect(prepared.explanationTemplate).toBe('chinese_non_continuous');
    expect(d.repo.updateExplanation).not.toHaveBeenCalled();

    d.capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'local', modelKey: 'local' },
      { type: 'content', delta: '【题型判断】' },
      { type: 'finish', content: '【题型判断】跨材料信息筛选与概括\n① 材料一……' },
    ])());
    const events = await collect(d.service.generate(prepared));
    expect(events.at(-1)).toEqual({
      type: 'done',
      questionId: 99,
      explanation: '【题型判断】跨材料信息筛选与概括\n① 材料一……',
      approach: null,
    });
    expect(d.capability.streamByMode).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'solution',
        subject: 'chinese',
        wrongAnswer: '',
        explanationTemplate: 'chinese_non_continuous',
        question: expect.objectContaining({
          content: '题',
          answer: longAnswer,
          material: '材料一……材料二……',
          fullScore: 6,
        }),
      }),
      { mode: 'local', signal: undefined },
    );
    expect(d.repo.updateExplanation).toHaveBeenCalledWith(99, '【题型判断】跨材料信息筛选与概括\n① 材料一……');
    prepared.release();
  });

  it('议论文：走 chinese_argumentative 模板，长答案不短路，写回题级缓存', async () => {
    const longAnswer = '参考答案'.repeat(30);
    const argumentativeQ = {
      ...baseQ,
      subject_id: 2,
      answer: longAnswer,
      material_url: 'materials/argumentative.md',
      material_text: '中心论点……',
    };
    const d = makeDeps({
      repo: {
        findById: vi.fn().mockResolvedValue(argumentativeQ),
        findPassageGenre: vi.fn().mockResolvedValue('argumentative'),
        updateExplanation: vi.fn().mockResolvedValue(undefined),
      },
    });
    const prepared = await d.service.prepare({ questionId: 99, studentId: 7, mode: 'cloud' });
    expect(prepared.kind).toBe('stream');
    if (prepared.kind !== 'stream') throw new Error('unexpected');
    expect(prepared.explanationTemplate).toBe('chinese_argumentative');
    expect(d.repo.updateExplanation).not.toHaveBeenCalled();

    d.capability.streamByMode.mockImplementation(() => streamOf([
      { type: 'meta', mode: 'cloud', modelKey: 'deepseek-flash' },
      { type: 'finish', content: '【题型判断】论证方法及其作用\n① 举例论证……' },
    ])());
    const events = await collect(d.service.generate(prepared));
    expect(events.at(-1)).toEqual({
      type: 'done',
      questionId: 99,
      explanation: '【题型判断】论证方法及其作用\n① 举例论证……',
      approach: null,
    });
    expect(d.capability.streamByMode).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'chinese',
        explanationTemplate: 'chinese_argumentative',
        question: expect.objectContaining({ answer: longAnswer, material: '中心论点……' }),
      }),
      { mode: 'cloud', signal: undefined },
    );
    expect(d.repo.updateExplanation).toHaveBeenCalledWith(99, '【题型判断】论证方法及其作用\n① 举例论证……');
    prepared.release();
  });
});
