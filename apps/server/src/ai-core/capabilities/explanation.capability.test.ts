import { describe, it, expect, vi } from 'vitest';
import { ExplanationCapability, ExplanationStreamError } from './explanation.capability.js';
import { ModelClient } from '../infra/model-client/index.js';
import { getModelConfigRegistry, setModelConfigRegistry } from '../infra/model-config-registry.js';
import type { ChatResponse } from '../types.js';

describe('ExplanationCapability', () => {
  it('constructs without error', () => {
    const capability = new ExplanationCapability();
    expect(capability).toBeDefined();
  });

  it('loads error-analysis template and returns parsed content for error_analysis mode', async () => {
    let capturedMessages: { role: string; content: string }[] = [];
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }): Promise<ChatResponse> => {
        capturedMessages = req.messages;
        return {
          id: 'r1', model: 'qwen3.7-max',
          content: '错因分析完成：你把符号搞错了。',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
          latencyMs: 5,
        };
      },
    } as unknown as ModelClient;

    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    const result = await capability.explain({
      mode: 'error_analysis',
      studentId: 's1',
      subject: 'math',
      question: { content: '解方程 2x+3=7', answer: 'x=2' },
      wrongAnswer: 'x=3',
      knowledgePoint: { id: 'kp1', name: '一元一次方程' },
    });

    // error-analysis.md system prompt contains "错因分析"
    expect(capturedMessages[0].content).toContain('错因分析');
    expect(capturedMessages[0].content).not.toContain('重新讲解');
    expect(result.mode).toBe('error_analysis');
    expect(result.content).toBe('错因分析完成：你把符号搞错了。');
  });

  it('loads knowledge-retry template when mode is knowledge_retry', async () => {
    let capturedMessages: { role: string; content: string }[] = [];
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }): Promise<ChatResponse> => {
        capturedMessages = req.messages;
        return {
          id: 'r2', model: 'qwen3.7-max',
          content: '让我们换个角度重新理解这个知识点。',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
          latencyMs: 5,
        };
      },
    } as unknown as ModelClient;

    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    const result = await capability.explain({
      mode: 'knowledge_retry',
      studentId: 's1',
      subject: 'math',
      question: { content: '解方程 2x+3=7', answer: 'x=2' },
      wrongAnswer: 'x=3',
      knowledgePoint: { id: 'kp1', name: '一元一次方程' },
      errorHistory: [{ question: '解方程 2x+3=7', wrongAnswer: 'x=3', attempts: 2 }],
    });

    // knowledge-retry.md system prompt contains "重新讲解", NOT "错因分析"
    expect(capturedMessages[0].content).toContain('重新讲解');
    expect(capturedMessages[0].content).not.toContain('错因分析');
    expect(result.mode).toBe('knowledge_retry');
    // errorHistory is passed as an array and the {{#errorHistory}} section
    // iterates it, rendering each past attempt (not a JSON dump).
    expect(capturedMessages[1].content).toContain('题目：解方程 2x+3=7');
    expect(capturedMessages[1].content).toContain('错误答案：x=3');
    expect(capturedMessages[1].content).toContain('第2次尝试');
    expect(capturedMessages[1].content).not.toContain('[object Object]');
  });

  it('chinese_narrative 模板：只用题目/材料/参考答案生成记叙文解析，不含学生作答与评分', async () => {
    let capturedMessages: { role: string; content: string }[] = [];
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }): Promise<ChatResponse> => {
        capturedMessages = req.messages;
        return {
          id: 'r4', model: 'deepseek-flash',
          content: '**题型**：人物形象\n① 关键词 + 文本依据',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
          latencyMs: 5,
        };
      },
    } as unknown as ModelClient;
    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    await capability.explain({
      mode: 'solution',
      studentId: '',
      subject: 'chinese',
      explanationTemplate: 'chinese_narrative',
      question: {
        content: '分析文中父亲的人物形象。',
        answer: '父亲是一个严厉而又慈爱的人。',
        material: '那天下着大雨，父亲背着我走了十里路……',
        fullScore: 4,
      },
      wrongAnswer: '',
      knowledgePoint: { id: '', name: '' },
    });

    const system = capturedMessages[0].content;
    const user = capturedMessages[1].content;
    expect(system).toContain('标准解析');
    expect(system).toContain('题型公式库');
    expect(system).toContain('不得出现任何与学生个人有关的信息');
    expect(system).toContain('使用 Markdown');
    expect(user).toContain('【题目】');
    expect(user).toContain('分析文中父亲的人物形象。');
    expect(user).toContain('那天下着大雨');
    expect(user).toContain('父亲是一个严厉而又慈爱的人。');
    expect(user).toContain('4 分');
    expect(user).not.toContain('学生作答');
    expect(user).not.toContain('{{');
  });

  it('chinese_non_continuous 模板：渲染题目/分值/材料/参考答案，采用非连续性文本解析提示词', async () => {
    let capturedMessages: { role: string; content: string }[] = [];
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }): Promise<ChatResponse> => {
        capturedMessages = req.messages;
        return {
          id: 'r5', model: 'deepseek-flash',
          content: '【题型判断】跨材料信息筛选与概括',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
          latencyMs: 5,
        };
      },
    } as unknown as ModelClient;
    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    await capability.explain({
      mode: 'solution',
      studentId: '',
      subject: 'chinese',
      explanationTemplate: 'chinese_non_continuous',
      question: {
        content: '根据材料一和材料二，概括低碳生活的现状。',
        answer: '① 政策推动；② 公众意识提升。',
        material: '材料一……材料二……',
        fullScore: 4,
      },
      wrongAnswer: '',
      knowledgePoint: { id: '', name: '' },
    });
    const system = capturedMessages[0].content;
    const user = capturedMessages[1].content;
    expect(system).toContain('非连续性文本');
    expect(system).toContain('严禁假设或提及任何特定学生的作答情况');
    expect(system).toContain('题型公式库');
    expect(user).toContain('根据材料一和材料二，概括低碳生活的现状。');
    expect(user).toContain('4 分');
    expect(user).toContain('材料一……材料二……');
    expect(user).toContain('① 政策推动；② 公众意识提升。');
    expect(user).not.toContain('学生作答');
    expect(user).not.toContain('{{');
  });

  it('chinese_argumentative 模板：渲染题目/分值/材料/参考答案，采用议论文解析提示词', async () => {
    let capturedMessages: { role: string; content: string }[] = [];
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }): Promise<ChatResponse> => {
        capturedMessages = req.messages;
        return {
          id: 'r6', model: 'deepseek-flash',
          content: '【题型判断】论证方法及其作用',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
          latencyMs: 5,
        };
      },
    } as unknown as ModelClient;
    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    await capability.explain({
      mode: 'solution',
      studentId: '',
      subject: 'chinese',
      explanationTemplate: 'chinese_argumentative',
      question: {
        content: '第②段运用了哪种论证方法？有什么作用？',
        answer: '运用举例论证，具体有力地论证了……',
        material: '中心论点是……',
        fullScore: 3,
      },
      wrongAnswer: '',
      knowledgePoint: { id: '', name: '' },
    });
    const system = capturedMessages[0].content;
    const user = capturedMessages[1].content;
    expect(system).toContain('议论文');
    expect(system).toContain('严禁假设或提及任何特定学生的作答情况');
    expect(system).toContain('题型公式库');
    expect(user).toContain('第②段运用了哪种论证方法？有什么作用？');
    expect(user).toContain('3 分');
    expect(user).toContain('中心论点是……');
    expect(user).toContain('运用举例论证，具体有力地论证了……');
    expect(user).not.toContain('学生作答');
    expect(user).not.toContain('{{');
  });

  it('solution 模式：把选项和学科角色交给模型，并禁止顺着参考答案编理由', async () => {
    let capturedMessages: { role: string; content: string }[] = [];
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }): Promise<ChatResponse> => {
        capturedMessages = req.messages;
        return {
          id: 'r3', model: 'qwen3.8-max',
          content: '电阻的单位是欧姆。',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
          latencyMs: 5,
        };
      },
    } as unknown as ModelClient;

    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    await capability.explain({
      mode: 'solution',
      studentId: '',
      subject: 'math',
      subjectLabel: '物理',
      question: {
        content: '在国际单位制中，电阻的单位是',
        answer: 'C',
        options: [
          { label: 'A', text: '安培(A)' },
          { label: 'B', text: '伏特(V)' },
          { label: 'C', text: '欧姆(Ω)' },
          { label: 'D', text: '库仑(C)' },
        ],
      },
      wrongAnswer: '',
      knowledgePoint: { id: '', name: '' },
    });

    const system = capturedMessages[0].content;
    const user = capturedMessages[1].content;

    // 角色按真实学科，不是写死的数学老师
    expect(system).toContain('中学物理老师');
    // 冲突时以推导为准，不许反向编理由
    expect(system).toContain('以你的推导为准');
    expect(system).toContain('禁止');
    // v2.0：必须结合题图、选最优常规解法、几何题必须内嵌 SVG
    expect(system).toContain('题图');
    expect(system).toContain('最优常规解法');
    expect(system).toContain('内嵌 `<svg>` 示意图');
    // 四个选项逐个进提示词（此前一个都不给 → 模型只能顺着「参考答案：D」圆）
    expect(user).toContain('A. 安培(A)');
    expect(user).toContain('B. 伏特(V)');
    expect(user).toContain('C. 欧姆(Ω)');
    expect(user).toContain('D. 库仑(C)');
    expect(user).not.toContain('{{');
  });

  it('images 按 label 追加到最后一条 user 消息（text + image_url 部件）', async () => {
    let capturedMessages: any[] = [];
    const mockModelClient = {
      chat: async (req: { messages: any[] }): Promise<ChatResponse> => {
        capturedMessages = req.messages;
        return {
          id: 'r-img', model: 'qwen3.8-max', content: '题解',
          finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5, cost: 0 }, latencyMs: 5,
        };
      },
    } as unknown as ModelClient;
    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    await capability.explain({
      mode: 'solution', studentId: '', subject: 'math',
      question: { content: '如图，题', answer: 'B' },
      images: [{ label: '题图1', dataUrl: 'data:image/png;base64,AAA' }],
      wrongAnswer: '', knowledgePoint: { id: '', name: '' },
    });
    const last = capturedMessages[capturedMessages.length - 1];
    expect(Array.isArray(last.content)).toBe(true);
    expect(last.content[0]).toMatchObject({ type: 'text' });
    expect(last.content[0].text).toContain('如图，题');
    expect(last.content).toContainEqual({ type: 'text', text: '【题图1】' });
    expect(last.content).toContainEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } });
  });
});

describe('ExplanationCapability — 材料随题进 prompt（2026-11-02）', () => {  it('带 material 时题解 prompt 含材料，且位于题目之前', async () => {
    let user = '';
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }) => {
        user = req.messages.find((m) => m.role === 'user')!.content;
        return { id: 'r', model: 'm', content: '题解', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, cost: 0 }, latencyMs: 1 };
      },
    } as unknown as import('../infra/model-client/index.js').ModelClient;
    const cap = new ExplanationCapability({ modelClient: mockModelClient });
    await cap.explain({
      mode: 'solution', studentId: '', subject: 'physics',
      question: { content: '31. (1) 太阳能电池分为……', answer: 'D', material: '半导体材料的应用：自然界的物质……' },
      wrongAnswer: '', knowledgePoint: { id: '', name: '' },
    });
    expect(user).toContain('**阅读材料**');
    expect(user).toContain('半导体材料的应用');
    expect(user.indexOf('阅读材料')).toBeLessThan(user.indexOf('31.'));
    expect(user).not.toContain('{{');
  });

  it('不带 material 时不渲染材料区块', async () => {
    let user = '';
    const mockModelClient = {
      chat: async (req: { messages: { role: string; content: string }[] }) => {
        user = req.messages.find((m) => m.role === 'user')!.content;
        return { id: 'r', model: 'm', content: '题解', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, cost: 0 }, latencyMs: 1 };
      },
    } as unknown as import('../infra/model-client/index.js').ModelClient;
    const cap = new ExplanationCapability({ modelClient: mockModelClient });
    await cap.explain({
      mode: 'solution', studentId: '', subject: 'math',
      question: { content: '解方程 2x+3=7', answer: 'x=2' },
      wrongAnswer: '', knowledgePoint: { id: '', name: '' },
    });
    expect(user).not.toContain('阅读材料');
    expect(user).not.toContain('{{');
  });
});

describe('ExplanationCapability — 主备回退（2026-12-16）', () => {
  it('主模型调用失败时回退到路由 fallback（qwen4-max → deepseek-flash）', async () => {
    const calledModels: Array<{ provider: string; modelKey?: string; modelId: string }> = [];
    const mockModelClient = {
      chat: async (req: { model: { provider: string; modelKey?: string; modelId: string } }): Promise<ChatResponse> => {
        calledModels.push(req.model);
        if (calledModels.length === 1) throw new Error('local down');
        return {
          id: 'r-fb', model: req.model.modelId,
          content: '回退模型生成的解析',
          finishReason: 'stop',
          usage: { inputTokens: 10, outputTokens: 5, cost: 0 },
          latencyMs: 5,
        };
      },
    } as unknown as ModelClient;

    const capability = new ExplanationCapability({ modelClient: mockModelClient });
    const result = await capability.explain({
      mode: 'solution',
      studentId: '',
      subject: 'math',
      question: { content: '解方程 2x+3=7', answer: 'x=2' },
      wrongAnswer: '',
      knowledgePoint: { id: '', name: '' },
    });

    expect(calledModels).toHaveLength(2);
    expect(calledModels[0].provider).toBe('qwen');
    expect(calledModels[0].modelKey).toBe('qwen4-max');
    expect(calledModels[1].modelId).toBe('deepseek-flash');
    expect(result.content).toBe('回退模型生成的解析');
  });
});

function mockStreamClient(handlers: Array<() => AsyncIterable<any>>) {
  let i = 0;
  const seenModels: any[] = [];
  const client = {
    streamChat: (req: any) => {
      seenModels.push(req.model);
      const handler = handlers[Math.min(i++, handlers.length - 1)];
      return handler();
    },
    chat: vi.fn(),
  };
  return { client: client as unknown as ModelClient, seenModels };
}

const baseReq = {
  mode: 'solution' as const, studentId: '', subject: 'math' as const,
  question: { content: '解方程 2x+3=7', answer: 'x=2' },
  wrongAnswer: '', knowledgePoint: { id: '', name: '' },
};

describe('ExplanationCapability — 流式与模型覆盖', () => {
  it('显式 modelKey=local 时即使 explanation 路由是云端也用 local', async () => {
    const seenModels: any[] = [];
    const chat = vi.fn(async (req: any) => {
      seenModels.push(req.model);
      return {
        id: 'r', model: req.model.modelId, content: '题解', finishReason: 'stop',
        usage: { inputTokens: 1, outputTokens: 1, cost: 0 }, latencyMs: 1,
      };
    });
    const client = { chat, streamChat: vi.fn() } as unknown as ModelClient;
    const cap = new ExplanationCapability({ modelClient: client });
    const res = await cap.explain(baseReq, { modelKey: 'local' });
    expect(res.content).toBe('题解');
    expect(chat).toHaveBeenCalledTimes(1);
    expect(seenModels[0].modelKey).toBe('local');
    expect(seenModels[0].provider).toBe('local');
  });

  it('streamByMode 本地：先发 meta，再 reasoning/content，最后 finish', async () => {
    const { client, seenModels } = mockStreamClient([async function* () {
      yield { reasoningContent: '先移项' };
      yield { content: 'x=2' };
    }]);
    const cap = new ExplanationCapability({ modelClient: client });
    const events = [];
    for await (const ev of cap.streamByMode(baseReq, { mode: 'local' })) events.push(ev);
    expect(events[0]).toEqual({ type: 'meta', mode: 'local', modelKey: 'local' });
    expect(events.some((e) => e.type === 'reasoning' && e.delta === '先移项')).toBe(true);
    expect(events.some((e) => e.type === 'content' && e.delta === 'x=2')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'finish', content: 'x=2', finishReason: undefined });
    expect(seenModels[0].modelKey).toBe('local');
  });

  it('streamByMode 本地：下发 LLAMA_CPP_NO_THINKING_BODY 关 thinking（防 reasoning 吃满 max_tokens 正文为空）', async () => {
    const seenReqs: any[] = [];
    const client = {
      streamChat: (req: any) => {
        seenReqs.push(req);
        return (async function* () { yield { content: '题解' }; })();
      },
      chat: vi.fn(),
    } as unknown as ModelClient;
    const cap = new ExplanationCapability({ modelClient: client });
    for await (const _ev of cap.streamByMode(baseReq, { mode: 'local' })) { /* drain */ }
    expect(seenReqs[0].extraBody).toEqual({ chat_template_kwargs: { enable_thinking: false } });
  });

  it('streamByMode 云端 math：主失败且未输出时回退 deepseek-flash', async () => {
    const { client, seenModels } = mockStreamClient([
      async function* () { throw new Error('qwen down'); },
      async function* () { yield { content: '备选题解' }; },
    ]);
    const cap = new ExplanationCapability({ modelClient: client });
    const events = [];
    for await (const ev of cap.streamByMode(baseReq, { mode: 'cloud' })) events.push(ev);
    expect(seenModels.map((m) => m.modelKey)).toEqual(['qwen4-max', 'deepseek-flash']);
    expect(events.filter((e) => e.type === 'meta').map((e) => e.modelKey)).toEqual(['qwen4-max', 'deepseek-flash']);
    expect(events.at(-1)?.type).toBe('finish');
  });

  it('streamByMode 云端 chinese：主 deepseek-flash 失败无 fallback -> cloud_unavailable', async () => {
    const { client, seenModels } = mockStreamClient([
      async function* () { throw new Error('down'); },
    ]);
    const cap = new ExplanationCapability({ modelClient: client });
    const events = [];
    await expect((async () => {
      for await (const ev of cap.streamByMode({ ...baseReq, subject: 'chinese' }, { mode: 'cloud' })) events.push(ev);
    })()).rejects.toMatchObject({ code: 'cloud_unavailable' });
    expect(seenModels.map((m) => m.modelKey)).toEqual(['deepseek-flash']);
  });

  it('已输出 reasoning 后失败 -> generation_interrupted，不切模型', async () => {
    const { client, seenModels } = mockStreamClient([async function* () {
      yield { reasoningContent: '想了半步' };
      throw new Error('boom');
    }]);
    const cap = new ExplanationCapability({ modelClient: client });
    await expect((async () => {
      for await (const _ev of cap.streamByMode(baseReq, { mode: 'cloud' })) { /* drain */ }
    })()).rejects.toMatchObject({ code: 'generation_interrupted' });
    expect(seenModels.map((m) => m.modelKey)).toEqual(['qwen4-max']);
  });

  it('本地失败且未输出 -> local_unavailable，不切云端', async () => {
    const { client, seenModels } = mockStreamClient([async function* () { throw new Error('local down'); }]);
    const cap = new ExplanationCapability({ modelClient: client });
    await expect((async () => {
      for await (const _ev of cap.streamByMode(baseReq, { mode: 'local' })) { /* drain */ }
    })()).rejects.toMatchObject({ code: 'local_unavailable' });
    expect(seenModels).toHaveLength(1);
    expect(seenModels[0].modelKey).toBe('local');
  });

  it('本地模型缺失/停用（registry 无 local）-> local_unavailable，不是 generation_interrupted', async () => {
    const original = getModelConfigRegistry();
    try {
      setModelConfigRegistry({
        getSnapshot: () => ({
          models: {},
          routes: { explanation: [{ subject: 'math', primary: 'qwen3.8-max', fallback: 'deepseek-flash' }] },
          default: { primary: 'qwen3.8-max', fallback: 'deepseek-flash' },
        }),
      } as any);
      const { client } = mockStreamClient([async function* () { yield { content: '不应被调用' }; }]);
      const cap = new ExplanationCapability({ modelClient: client });
      await expect((async () => {
        for await (const _ev of cap.streamByMode(baseReq, { mode: 'local' })) { /* drain */ }
      })()).rejects.toMatchObject({ code: 'local_unavailable', message: '本地模型不可用' });
    } finally {
      setModelConfigRegistry(original as any);
    }
  });

  it('云端模型缺失/停用（registry 无主备模型）-> cloud_unavailable + 指定文案', async () => {
    const original = getModelConfigRegistry();
    try {
      setModelConfigRegistry({
        getSnapshot: () => ({
          models: {},
          routes: { explanation: [{ subject: 'math', primary: 'qwen3.8-max', fallback: 'deepseek-flash' }] },
          default: { primary: 'qwen3.8-max', fallback: 'deepseek-flash' },
        }),
      } as any);
      const { client } = mockStreamClient([async function* () { yield { content: '不应被调用' }; }]);
      const cap = new ExplanationCapability({ modelClient: client });
      await expect((async () => {
        for await (const _ev of cap.streamByMode(baseReq, { mode: 'cloud' })) { /* drain */ }
      })()).rejects.toMatchObject({
        code: 'cloud_unavailable',
        message: '目前云端模型不可用，请联系运营人员！',
      });
    } finally {
      setModelConfigRegistry(original as any);
    }
  });

  it('显式 explain(..., { modelKey }) 失败不回退路由 fallback（只尝试一次）', async () => {
    const chat = vi.fn(async () => { throw new Error('local down'); });
    const client = { chat, streamChat: vi.fn() } as unknown as ModelClient;
    const cap = new ExplanationCapability({ modelClient: client });
    await expect(cap.explain(baseReq, { modelKey: 'local' })).rejects.toThrow('local down');
    expect(chat).toHaveBeenCalledTimes(1);
    expect((chat.mock.calls[0] as any)[0].model.modelKey).toBe('local');
  });
});
