import { describe, it, expect, vi, afterEach } from 'vitest';
import { AdminLlmPlansService } from './admin-llm-plans.service';

const plan = (over: any = {}) => ({
  id: 1, planKey: 'ali-openai', vendor: 'ali', displayName: '阿里 Token Plan',
  planType: 'token_plan', protocol: 'openai', providerType: 'qwen',
  baseUrl: 'https://token-plan.example/v1', apiKey: 'sk-secret-123456',
  priority: 100, isEnabled: true, source: 'claude:settings.json', notes: null,
  models: [{ id: 11, modelId: 'qwen4-max', modelKey: null, isDefault: false, isEnabled: true }],
  ...over,
});

const mkRepo = (over: any = {}) => ({
  listAll: vi.fn().mockResolvedValue([]),
  findByKey: vi.fn().mockResolvedValue(null),
  findModelById: vi.fn().mockResolvedValue(null),
  findModelByPlanAndModelId: vi.fn().mockResolvedValue(null),
  create: vi.fn(), update: vi.fn(), setEnabled: vi.fn(), remove: vi.fn(),
  addModel: vi.fn(), updateModel: vi.fn(), removeModel: vi.fn(),
  setDefault: vi.fn(), setLabelDefault: vi.fn(), updateModelTest: vi.fn().mockResolvedValue(undefined),
  ...over,
});

const svc = (repo: any) => new AdminLlmPlansService(repo);

afterEach(() => vi.unstubAllGlobals());

describe('AdminLlmPlansService', () => {
  it('列表打码 apiKey、不泄漏明文，并带枚举', async () => {
    const repo = mkRepo({ listAll: vi.fn().mockResolvedValue([plan()]) });
    const res = await svc(repo).list();
    expect(res.plans[0].apiKeyMasked).toBe('sk-***456');
    expect(JSON.stringify(res)).not.toContain('sk-secret-123456');
    expect(res.protocols).toEqual(['openai', 'anthropic', 'custom']);
    expect(res.providerTypes).toContain('qwen');
  });

  it('create：非法协议/适配器 -> 1001；重复 planKey -> 1004', async () => {
    const base = {
      planKey: 'p1', vendor: 'ali', displayName: 'P', planType: 'payg',
      protocol: 'openai', providerType: 'qwen', baseUrl: 'https://x/v1', apiKey: 'sk-1',
    };
    await expect(svc(mkRepo()).create({ ...base, protocol: 'bad' }))
      .rejects.toMatchObject({ response: { code: 1001 } });
    await expect(svc(mkRepo()).create({ ...base, providerType: 'bad' }))
      .rejects.toMatchObject({ response: { code: 1001 } });
    const repo = mkRepo({ findByKey: vi.fn().mockResolvedValue(plan()) });
    await expect(svc(repo).create(base)).rejects.toMatchObject({ response: { code: 1004 } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('update：apiKey 空串不改；不存在 -> 1002', async () => {
    const repo = mkRepo({ findByKey: vi.fn().mockResolvedValue(plan()) });
    await svc(repo).update('ali-openai', { displayName: '新名', apiKey: '' });
    expect(repo.update).toHaveBeenCalledWith('ali-openai', { displayName: '新名' });

    await expect(svc(mkRepo()).update('ghost', { displayName: 'x' }))
      .rejects.toMatchObject({ response: { code: 1002 } });
  });

  it('remove / setEnabled：不存在 -> 1002', async () => {
    const repo = mkRepo({ findByKey: vi.fn().mockResolvedValue(plan()) });
    await svc(repo).remove('ali-openai');
    expect(repo.remove).toHaveBeenCalledWith('ali-openai');
    await svc(repo).setEnabled('ali-openai', false);
    expect(repo.setEnabled).toHaveBeenCalledWith('ali-openai', false);
    await expect(svc(mkRepo()).remove('ghost')).rejects.toMatchObject({ response: { code: 1002 } });
  });

  it('addModel：同名重复 -> 1004；成功写入', async () => {
    const repo = mkRepo({
      findByKey: vi.fn().mockResolvedValue(plan()),
      findModelByPlanAndModelId: vi.fn().mockResolvedValue(plan().models[0]),
    });
    await expect(svc(repo).addModel('ali-openai', { modelId: 'qwen4-max' }))
      .rejects.toMatchObject({ response: { code: 1004 } });

    const repo2 = mkRepo({ findByKey: vi.fn().mockResolvedValue(plan()) });
    await svc(repo2).addModel('ali-openai', { modelId: 'qwen3.8-max', modelKey: 'q38' });
    expect(repo2.addModel).toHaveBeenCalledWith(1, 'qwen3.8-max', 'q38');
  });

  it('updateModel / removeModel / setDefault：不存在或跨套餐 -> 1002', async () => {
    const repo = mkRepo();
    await expect(svc(repo).updateModel('p', 9, { isEnabled: false }))
      .rejects.toMatchObject({ response: { code: 1002 } });
    await expect(svc(repo).removeModel('p', 9)).rejects.toMatchObject({ response: { code: 1002 } });
    await expect(svc(repo).setDefault('p', 9)).rejects.toMatchObject({ response: { code: 1002 } });

    const otherPlan = {
      id: 1, planKey: 'other-plan', vendor: '', displayName: '', planType: '', protocol: 'openai',
      providerType: '', baseUrl: '', apiKey: 'k', priority: 0, isEnabled: true,
      source: null, notes: null, models: [],
      model: { id: 11, modelId: 'm', modelKey: null, isDefault: false, isEnabled: true },
    };
    let repo2 = mkRepo({ findModelById: vi.fn().mockResolvedValue(otherPlan) });
    await expect(svc(repo2).removeModel('p', 11)).rejects.toMatchObject({ response: { code: 1002 } });
    repo2 = mkRepo({ findModelById: vi.fn().mockResolvedValue(otherPlan) });
    await expect(svc(repo2).setDefault('p', 11)).rejects.toMatchObject({ response: { code: 1002 } });
  });

  it('setDefault / updateModel 成功委派', async () => {
    const model = {
      id: 1, planKey: 'p', vendor: '', displayName: '', planType: '', protocol: 'openai',
      providerType: '', baseUrl: '', apiKey: 'k', priority: 0, isEnabled: true,
      source: null, notes: null, models: [],
      model: { id: 11, modelId: 'qwen4-max', modelKey: null, isDefault: false, isEnabled: true },
    };
    const repo = mkRepo({
      findModelById: vi.fn().mockResolvedValue(model),
      setDefault: vi.fn().mockResolvedValue(true),
      setLabelDefault: vi.fn().mockResolvedValue(true),
    });
    await svc(repo).updateModel('p', 11, { modelKey: 'q4' });
    expect(repo.updateModel).toHaveBeenCalledWith(11, { modelKey: 'q4' });
    await svc(repo).setDefault('p', 11);
    expect(repo.setDefault).toHaveBeenCalledWith(11);
    await svc(repo).setLabelDefault('p', 11);
    expect(repo.setLabelDefault).toHaveBeenCalledWith(11);
  });

  it('validateModel：OpenAI 协议探活成功并截取样例', async () => {
    const model = {
      id: 1, planKey: 'p', vendor: '', displayName: '', planType: '', protocol: 'openai',
      providerType: 'qwen', baseUrl: 'https://api.example/v1', apiKey: 'sk-test',
      priority: 0, isEnabled: true, source: null, notes: null, models: [],
      model: { id: 11, modelId: 'qwen4-max', modelKey: null, isDefault: false, isEnabled: true },
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '2' } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const repo = mkRepo({ findModelById: vi.fn().mockResolvedValue(model) });
    const res = await svc(repo).validateModel('p', 11);
    expect(res).toMatchObject({ ok: true, sample: '2' });
    expect(typeof res.latencyMs).toBe('number');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer sk-test');
    expect(JSON.parse(init.body).model).toBe('qwen4-max');
    expect(repo.updateModelTest).toHaveBeenCalledWith(11, true, '2');
  });

  it('validateModel：Anthropic 协议走 /v1/messages + Bearer', async () => {
    const model = {
      id: 1, planKey: 'p', vendor: '', displayName: '', planType: '', protocol: 'anthropic',
      providerType: 'anthropic', baseUrl: 'https://api.example/apps/anthropic', apiKey: 'sk-ant',
      priority: 0, isEnabled: true, source: null, notes: null, models: [],
      model: { id: 11, modelId: 'qwen4-max', modelKey: null, isDefault: false, isEnabled: true },
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      text: async () => JSON.stringify({ content: [{ type: 'text', text: '2' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = await svc(mkRepo({ findModelById: vi.fn().mockResolvedValue(model) })).validateModel('p', 11);
    expect(res).toMatchObject({ ok: true, sample: '2' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example/apps/anthropic/v1/messages');
    expect(init.headers.Authorization).toBe('Bearer sk-ant');
  });

  it('validateModel：上游失败 -> 502/1009，custom 协议 -> 400/1001', async () => {
    const model = {
      id: 1, planKey: 'p', vendor: '', displayName: '', planType: '', protocol: 'openai',
      providerType: 'openai', baseUrl: 'https://api.example/v1', apiKey: 'sk-bad',
      priority: 0, isEnabled: true, source: null, notes: null, models: [],
      model: { id: 11, modelId: 'm', modelKey: null, isDefault: false, isEnabled: true },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 401, text: async () => '{"error":"bad key"}',
    }));
    const failRepo = mkRepo({ findModelById: vi.fn().mockResolvedValue(model) });
    await expect(svc(failRepo).validateModel('p', 11))
      .rejects.toMatchObject({ response: { code: 1009 } });
    expect(failRepo.updateModelTest).toHaveBeenCalledWith(11, false, expect.stringContaining('HTTP 401'));

    const custom = { ...model, protocol: 'custom' };
    await expect(svc(mkRepo({ findModelById: vi.fn().mockResolvedValue(custom) })).validateModel('p', 11))
      .rejects.toMatchObject({ response: { code: 1001 } });
  });
});
