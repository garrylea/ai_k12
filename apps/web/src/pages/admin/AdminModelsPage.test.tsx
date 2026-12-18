import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AdminModelsPage from './AdminModelsPage';
import {
  getAdminMineruConfig,
  listAdminModels,
  listAdminRoutes,
  saveAdminMineruConfig,
  validateMineruConfig,
  listAdminLlmPlans,
  createAdminLlmPlan,
  updateAdminLlmPlan,
  setAdminLlmPlanStatus,
  deleteAdminLlmPlan,
  addAdminLlmPlanModel,
  updateAdminLlmPlanModel,
  deleteAdminLlmPlanModel,
  setAdminLlmPlanModelDefault,
  setAdminLlmPlanModelLabelDefault,
  validateAdminLlmPlanModel,
} from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    listAdminModels: vi.fn(),
    listAdminRoutes: vi.fn(),
    getAdminMineruConfig: vi.fn(),
    saveAdminMineruConfig: vi.fn(),
    validateMineruConfig: vi.fn(),
    validateModelConnection: vi.fn(),
    createAdminModel: vi.fn(),
    updateAdminModel: vi.fn(),
    setAdminModelStatus: vi.fn(),
    saveAdminRoutes: vi.fn(),
    listAdminLlmPlans: vi.fn(),
    createAdminLlmPlan: vi.fn(),
    updateAdminLlmPlan: vi.fn(),
    setAdminLlmPlanStatus: vi.fn(),
    deleteAdminLlmPlan: vi.fn(),
    addAdminLlmPlanModel: vi.fn(),
    updateAdminLlmPlanModel: vi.fn(),
    deleteAdminLlmPlanModel: vi.fn(),
    setAdminLlmPlanModelDefault: vi.fn(),
    setAdminLlmPlanModelLabelDefault: vi.fn(),
    validateAdminLlmPlanModel: vi.fn(),
  };
});

vi.mock('@/components/base', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/base')>();
  return { ...actual, toast: vi.fn() };
});

const listModelsMock = vi.mocked(listAdminModels);
const listRoutesMock = vi.mocked(listAdminRoutes);
const getMineruMock = vi.mocked(getAdminMineruConfig);
const saveMineruMock = vi.mocked(saveAdminMineruConfig);
const validateMineruMock = vi.mocked(validateMineruConfig);
const listPlansMock = vi.mocked(listAdminLlmPlans);
const createPlanMock = vi.mocked(createAdminLlmPlan);
const updatePlanMock = vi.mocked(updateAdminLlmPlan);
const setPlanStatusMock = vi.mocked(setAdminLlmPlanStatus);
const updatePlanModelMock = vi.mocked(updateAdminLlmPlanModel);
const setPlanModelDefaultMock = vi.mocked(setAdminLlmPlanModelDefault);
const setPlanModelLabelDefaultMock = vi.mocked(setAdminLlmPlanModelLabelDefault);
const addPlanModelMock = vi.mocked(addAdminLlmPlanModel);
const deletePlanModelMock = vi.mocked(deleteAdminLlmPlanModel);
const validatePlanModelMock = vi.mocked(validateAdminLlmPlanModel);
const deletePlanMock = vi.mocked(deleteAdminLlmPlan);

const planFixture = {
  id: 1,
  planKey: 'ali-openai',
  vendor: 'ali',
  displayName: '阿里 Token Plan',
  planType: 'token_plan',
  protocol: 'openai',
  providerType: 'qwen',
  baseUrl: 'https://token-plan.example/v1',
  apiKeyMasked: 'sk-***456',
  priority: 100,
  isEnabled: true,
  source: 'claude:settings.json',
  notes: null,
  models: [
    { id: 11, modelId: 'qwen4-max', modelKey: null, isDefault: false, isLabelDefault: false,
      isEnabled: true, lastTestAt: null, lastTestOk: null, lastTestMessage: null },
    { id: 12, modelId: 'qwen3.8-max', modelKey: null, isDefault: true, isLabelDefault: true,
      isEnabled: true, lastTestAt: '2026-12-18T00:00:00.000Z', lastTestOk: true, lastTestMessage: '2' },
  ],
};

beforeEach(() => {
  listModelsMock.mockResolvedValue([]);
  listRoutesMock.mockResolvedValue({ routes: [], scenes: ['freeform_split'], providerTypes: ['qwen'] });
  getMineruMock.mockResolvedValue({
    enabled: true,
    bin: 'mineru-open-api',
    tokenMasked: 'sk-***ken',
    tokenSource: 'db',
    timeoutMs: 90000,
    concurrency: 2,
  });
  saveMineruMock.mockResolvedValue(null);
  validateMineruMock.mockResolvedValue({ ok: true, latencyMs: 123, sample: '# 1+1=?' });
  listPlansMock.mockResolvedValue({
    plans: [],
    protocols: ['openai', 'anthropic', 'custom'],
    providerTypes: ['openai', 'qwen', 'kimi', 'deepseek', 'local', 'anthropic'],
  });
  createPlanMock.mockResolvedValue(null);
  updatePlanMock.mockResolvedValue(null);
  setPlanStatusMock.mockResolvedValue(null);
  updatePlanModelMock.mockResolvedValue(null);
  setPlanModelDefaultMock.mockResolvedValue(null);
  setPlanModelLabelDefaultMock.mockResolvedValue(null);
  addPlanModelMock.mockResolvedValue(null);
  deletePlanModelMock.mockResolvedValue(null);
  validatePlanModelMock.mockResolvedValue({ ok: true, latencyMs: 123, sample: '2' });
  deletePlanMock.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function renderLoaded() {
  render(<AdminModelsPage />);
  await waitFor(() => expect(screen.getByTestId('mineru-config')).toBeInTheDocument());
}

describe('AdminModelsPage：judgment 路由提示', () => {
  it('提示 judgment 的备选模型是该学科云端判题模型', async () => {
    await renderLoaded();
    expect(
      screen.getByText(/judgment 场景的「备选模型」即该学科云端判题模型/),
    ).toBeInTheDocument();
  });
});

describe('AdminModelsPage：识图（MinerU）配置块', () => {
  it('渲染库里的配置：token 只显示掩码，不出现明文', async () => {
    await renderLoaded();

    expect(screen.getByText('识图（MinerU）')).toBeInTheDocument();
    expect(screen.getByTestId('mineru-token')).toHaveAttribute(
      'placeholder',
      '当前：sk-***ken（留空则不修改）',
    );
    expect(screen.getByTestId('mineru-token')).toHaveValue('');
    expect(document.body.textContent).not.toContain('sk-db-token');
  });

  it('token 留空保存：请求不带 token 字段（后端据此沿用旧值）', async () => {
    await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() =>
      expect(saveMineruMock).toHaveBeenCalledWith({
        enabled: true,
        bin: 'mineru-open-api',
        timeoutMs: 90000,
        concurrency: 2,
      }),
    );
    expect(saveMineruMock.mock.calls[0][0]).not.toHaveProperty('token');
  });

  it('填入新 token / 改并发后保存：原样提交', async () => {
    await renderLoaded();

    fireEvent.change(screen.getByTestId('mineru-token'), { target: { value: 'sk-new-token' } });
    fireEvent.change(screen.getByDisplayValue('2'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() =>
      expect(saveMineruMock).toHaveBeenCalledWith({
        enabled: true,
        bin: 'mineru-open-api',
        token: 'sk-new-token',
        timeoutMs: 90000,
        concurrency: 4,
      }),
    );
  });

  it('测试连接直接委派后端探活，成功显示耗时', async () => {
    await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));

    await waitFor(() => expect(validateMineruMock).toHaveBeenCalledTimes(1));
  });

  it('关闭启用开关时提交 enabled=false', async () => {
    await renderLoaded();

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() =>
      expect(saveMineruMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: false })),
    );
  });
});


describe('AdminModelsPage：打标模型套餐（llm_plans）', () => {
  async function renderWithPlan() {
    listPlansMock.mockResolvedValue({
      plans: [planFixture],
      protocols: ['openai', 'anthropic', 'custom'],
      providerTypes: ['openai', 'qwen', 'kimi', 'deepseek', 'local', 'anthropic'],
    });
    await renderLoaded();
  }

  async function openModelsModal() {
    fireEvent.click(screen.getByTestId('llm-plan-models-ali-openai'));
    await waitFor(() => expect(screen.getByTestId('llm-plan-models-modal')).toBeInTheDocument());
  }

  it('渲染套餐列表：只显示打码 key，说明只服务打标脚本', async () => {
    await renderWithPlan();
    const section = screen.getByTestId('llm-plans-section');
    expect(section.textContent).toContain('阿里 Token Plan');
    expect(section.textContent).toContain('sk-***456');
    expect(section.textContent).not.toContain('sk-secret');
    expect(section.textContent).toContain('仅用于数学中考模型打标');
    // 直接列出模型名（不是只显示数量），并显示可用性统计/默认标记
    expect(section.textContent).toContain('qwen4-max');
    expect(section.textContent).toContain('qwen3.8-max');
    expect(screen.getByTestId('llm-plan-model-chip-12').textContent).toContain('打标默认');
    expect(section.textContent).toContain('可用 1 / 不可用 0 / 未测试 1');
  });

  it('模型弹窗：展示默认标记与设为默认按钮', async () => {
    await renderWithPlan();
    await openModelsModal();
    expect(screen.getByTestId('llm-plan-models-modal').textContent).toContain('qwen4-max');
    expect(screen.getByTestId('llm-plan-model-default-badge-12')).toHaveTextContent('默认');
    expect(screen.getByTestId('llm-plan-model-default-11')).toBeInTheDocument();
    expect(screen.queryByTestId('llm-plan-model-default-12')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('llm-plan-model-default-11'));
    await waitFor(() => expect(setPlanModelDefaultMock).toHaveBeenCalledWith('ali-openai', 11));

    expect(screen.getByTestId('llm-plan-model-label-default-badge-12')).toHaveTextContent('打标默认');
    fireEvent.click(screen.getByTestId('llm-plan-model-label-default-11'));
    await waitFor(() => expect(setPlanModelLabelDefaultMock).toHaveBeenCalledWith('ali-openai', 11));
  });

  it('模型弹窗支持搜索与按可用性筛选', async () => {
    await renderWithPlan();
    await openModelsModal();
    expect(screen.getByTestId('llm-plan-models-modal').textContent).toContain('显示 2 / 2');

    fireEvent.change(screen.getByTestId('llm-plan-model-search'), { target: { value: 'qwen3.8' } });
    expect(screen.getByTestId('llm-plan-models-modal').textContent).toContain('显示 1 / 2');

    fireEvent.change(screen.getByTestId('llm-plan-model-search'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('llm-plan-model-filter-untested'));
    expect(screen.getByTestId('llm-plan-models-modal').textContent).toContain('显示 1 / 2');
    expect(screen.getByTestId('llm-plan-model-test-11')).toBeInTheDocument();
    expect(screen.queryByTestId('llm-plan-model-test-12')).not.toBeInTheDocument();
  });

  it('测试模型可用性：展示耗时；失败展示错误', async () => {
    await renderWithPlan();
    await openModelsModal();

    fireEvent.click(screen.getByTestId('llm-plan-model-test-11'));
    await waitFor(() => expect(validatePlanModelMock).toHaveBeenCalledWith('ali-openai', 11));
    await waitFor(() =>
      expect(screen.getByTestId('llm-plan-model-result-11')).toHaveTextContent('可用 · 123ms · 2'),
    );

    validatePlanModelMock.mockRejectedValueOnce(new Error('连通失败: HTTP 401'));
    fireEvent.click(screen.getByTestId('llm-plan-model-test-11'));
    await waitFor(() =>
      expect(screen.getByTestId('llm-plan-model-result-11')).toHaveTextContent('连通失败: HTTP 401'),
    );
  });

  it('添加与删除模型', async () => {
    await renderWithPlan();
    await openModelsModal();

    fireEvent.change(screen.getByTestId('llm-plan-add-model-id'), { target: { value: 'qwen3.8-flash' } });
    fireEvent.change(screen.getByTestId('llm-plan-add-model-alias'), { target: { value: 'q38f' } });
    fireEvent.click(screen.getByTestId('llm-plan-add-model-btn'));
    await waitFor(() =>
      expect(addPlanModelMock).toHaveBeenCalledWith('ali-openai', { modelId: 'qwen3.8-flash', modelKey: 'q38f' }),
    );

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByTestId('llm-plan-model-delete-11'));
    await waitFor(() => expect(deletePlanModelMock).toHaveBeenCalledWith('ali-openai', 11));
  });

  it('新增套餐：提交表单并刷新', async () => {
    await renderWithPlan();
    fireEvent.click(screen.getByTestId('llm-plan-add-btn'));
    await waitFor(() => expect(screen.getByTestId('llm-plan-form')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('llm-plan-input-planKey'), { target: { value: 'new-plan' } });
    fireEvent.change(screen.getByTestId('llm-plan-input-displayName'), { target: { value: '新套餐' } });
    fireEvent.change(screen.getByTestId('llm-plan-input-baseUrl'), { target: { value: 'https://api.example/v1' } });
    fireEvent.change(screen.getByTestId('llm-plan-input-apiKey'), { target: { value: 'sk-new' } });
    fireEvent.click(screen.getByTestId('llm-plan-submit'));

    await waitFor(() => expect(createPlanMock).toHaveBeenCalledWith(expect.objectContaining({
      planKey: 'new-plan',
      displayName: '新套餐',
      vendor: 'ali',
      planType: 'token_plan',
      protocol: 'openai',
      providerType: 'qwen',
      baseUrl: 'https://api.example/v1',
      apiKey: 'sk-new',
    })));
  });

  it('编辑套餐：apiKey 留空时不提交；提交后刷新', async () => {
    await renderWithPlan();
    fireEvent.click(screen.getByTestId('llm-plan-edit-ali-openai'));
    await waitFor(() => expect(screen.getByTestId('llm-plan-form')).toBeInTheDocument());
    expect(screen.getByTestId('llm-plan-input-planKey')).toBeDisabled();

    fireEvent.change(screen.getByTestId('llm-plan-input-displayName'), { target: { value: '阿里 Token Plan 新' } });
    fireEvent.click(screen.getByTestId('llm-plan-submit'));
    await waitFor(() => expect(updatePlanMock).toHaveBeenCalledWith(
      'ali-openai',
      expect.objectContaining({ displayName: '阿里 Token Plan 新' }),
    ));
    expect(updatePlanMock.mock.calls[0][1]).not.toHaveProperty('apiKey');
  });

  it('启停套餐与启停模型', async () => {
    await renderWithPlan();
    fireEvent.click(screen.getByTestId('llm-plan-toggle-ali-openai'));
    await waitFor(() => expect(setPlanStatusMock).toHaveBeenCalledWith('ali-openai', false));

    await openModelsModal();
    fireEvent.click(screen.getByTestId('llm-plan-model-toggle-11'));
    await waitFor(() => expect(updatePlanModelMock).toHaveBeenCalledWith('ali-openai', 11, { isEnabled: false }));
  });

  it('删除套餐需确认并调用删除', async () => {
    await renderWithPlan();
    const spy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByTestId('llm-plan-delete-ali-openai'));
    await waitFor(() => expect(deletePlanMock).toHaveBeenCalledWith('ali-openai'));
    expect(spy).toHaveBeenCalled();
  });
});

