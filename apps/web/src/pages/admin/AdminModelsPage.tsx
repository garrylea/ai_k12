import { useEffect, useMemo, useState } from 'react';
import { Button, Modal, toast } from '@/components/base';
import {
  listAdminModels,
  listAdminRoutes,
  createAdminModel,
  updateAdminModel,
  setAdminModelStatus,
  saveAdminRoutes,
  validateModelConnection,
  getAdminMineruConfig,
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
  type AdminModelItem,
  type AdminRouteItem,
  type AdminMineruConfig,
  type AdminLlmPlanItem,
} from '@/services/api';

const PROVIDER_TYPES = ['kimi', 'qwen', 'deepseek', 'gemini', 'openai_compatible', 'local'];
const PLAN_TYPES = ['token_plan', 'coding_plan', 'agent_plan', 'payg', 'local', 'proxy'];
const LLM_PLAN_PROTOCOLS = ['openai', 'anthropic', 'custom'];
const LLM_PLAN_PROVIDER_TYPES = ['openai', 'qwen', 'kimi', 'deepseek', 'local', 'anthropic'];
const SUBJECTS = ['math', 'chinese', 'english', 'physics', 'chemistry', 'politics', '*'];

interface ModelFormState {
  modelKey: string;
  name: string;
  providerType: string;
  modelId: string;
  baseUrl: string;
  apiKey: string;
  contextWindow: string;
  maxOutputTokens: string;
}

const emptyModelForm: ModelFormState = {
  modelKey: '',
  name: '',
  providerType: 'kimi',
  modelId: '',
  baseUrl: '',
  apiKey: '',
  contextWindow: '',
  maxOutputTokens: '',
};

const fieldCls =
  'w-full px-3 py-2 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none';

interface LlmPlanFormState {
  planKey: string;
  displayName: string;
  vendor: string;
  planType: string;
  protocol: string;
  providerType: string;
  baseUrl: string;
  apiKey: string;
  priority: string;
  notes: string;
}

const emptyLlmPlanForm: LlmPlanFormState = {
  planKey: '',
  displayName: '',
  vendor: 'ali',
  planType: 'token_plan',
  protocol: 'openai',
  providerType: 'qwen',
  baseUrl: '',
  apiKey: '',
  priority: '100',
  notes: '',
};

interface MineruFormState {
  enabled: boolean;
  bin: string;
  token: string;
  timeoutMs: string;
  concurrency: string;
}

const emptyMineruForm: MineruFormState = {
  enabled: true,
  bin: 'mineru-open-api',
  token: '',
  timeoutMs: '90000',
  concurrency: '2',
};

function toMineruForm(cfg: AdminMineruConfig): MineruFormState {
  return {
    enabled: cfg.enabled,
    bin: cfg.bin,
    token: '',
    timeoutMs: String(cfg.timeoutMs),
    concurrency: String(cfg.concurrency),
  };
}

export default function AdminModelsPage() {
  const [models, setModels] = useState<AdminModelItem[]>([]);
  const [routes, setRoutes] = useState<AdminRouteItem[]>([]);
  const [scenes, setScenes] = useState<string[]>([]);
  const [providerTypes, setProviderTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingModel, setEditingModel] = useState<AdminModelItem | null>(null);
  const [form, setForm] = useState<ModelFormState>(emptyModelForm);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const [newRule, setNewRule] = useState({ scene: '', subject: 'math', primaryModelKey: '', fallbackModelKey: '' });
  const [routesSaving, setRoutesSaving] = useState(false);

  const [mineru, setMineru] = useState<AdminMineruConfig | null>(null);
  const [mineruForm, setMineruForm] = useState<MineruFormState>(emptyMineruForm);
  const [mineruSaving, setMineruSaving] = useState(false);
  const [mineruValidating, setMineruValidating] = useState(false);

  const [llmPlans, setLlmPlans] = useState<AdminLlmPlanItem[]>([]);
  const [llmProtocols, setLlmProtocols] = useState<string[]>(LLM_PLAN_PROTOCOLS);
  const [llmProviderTypes, setLlmProviderTypes] = useState<string[]>(LLM_PLAN_PROVIDER_TYPES);
  const [planModalMode, setPlanModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingPlanKey, setEditingPlanKey] = useState<string | null>(null);
  const [planForm, setPlanForm] = useState<LlmPlanFormState>(emptyLlmPlanForm);
  const [planFormError, setPlanFormError] = useState('');
  const [planSaving, setPlanSaving] = useState(false);
  const [modelsPlanKey, setModelsPlanKey] = useState<string | null>(null);
  const [newModelId, setNewModelId] = useState('');
  const [newModelAlias, setNewModelAlias] = useState('');
  const [modelAdding, setModelAdding] = useState(false);
  const [testingModelId, setTestingModelId] = useState<number | null>(null);
  const [modelTestResults, setModelTestResults] = useState<Record<number, { ok: boolean; message: string }>>({});
  const [modelSearch, setModelSearch] = useState('');
  const [modelFilter, setModelFilter] = useState<'all' | 'ok' | 'bad' | 'untested'>('all');

  const loadModels = async () => {
    try {
      setModels(await listAdminModels());
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '刷新失败');
    }
  };

  const loadMineru = async () => {
    const cfg = await getAdminMineruConfig();
    setMineru(cfg);
    setMineruForm(toMineruForm(cfg));
  };

  const loadLlmPlans = async () => {
    try {
      const data = await listAdminLlmPlans();
      setLlmPlans(data.plans);
      setLlmProtocols(data.protocols.length > 0 ? data.protocols : LLM_PLAN_PROTOCOLS);
      setLlmProviderTypes(data.providerTypes.length > 0 ? data.providerTypes : LLM_PLAN_PROVIDER_TYPES);
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '套餐刷新失败');
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [modelList, routeData, mineruCfg, planData] = await Promise.all([
          listAdminModels(),
          listAdminRoutes(),
          getAdminMineruConfig(),
          listAdminLlmPlans(),
        ]);
        if (cancelled) return;
        setModels(modelList);
        setRoutes(routeData.routes);
        setScenes(routeData.scenes);
        setProviderTypes(routeData.providerTypes);
        setMineru(mineruCfg);
        setMineruForm(toMineruForm(mineruCfg));
        setLlmPlans(planData.plans);
        setLlmProtocols(planData.protocols.length > 0 ? planData.protocols : LLM_PLAN_PROTOCOLS);
        setLlmProviderTypes(planData.providerTypes.length > 0 ? planData.providerTypes : LLM_PLAN_PROVIDER_TYPES);
        setNewRule((r) => ({ ...r, scene: r.scene || routeData.scenes[0] || '' }));
      } catch (err: unknown) {
        toast('error', err instanceof Error ? err.message : '加载失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const enabledModels = useMemo(() => models.filter((m) => m.isEnabled), [models]);
  const providerOptions = providerTypes.length > 0 ? providerTypes : PROVIDER_TYPES;

  const isEnabledKey = (k: string) => enabledModels.some((m) => m.modelKey === k);

  // 路由里可能引用了已停用的模型：把这些 key 也列进下拉（disabled 标注），
  // 避免受控 select 的 value 无对应 option 时显示为空。
  const optionKeys = (currentKey: string | null) => {
    const keys = enabledModels.map((m) => m.modelKey);
    return currentKey && !keys.includes(currentKey) ? [currentKey, ...keys] : keys;
  };

  const modelsPlan = useMemo(
    () => llmPlans.find((p) => p.planKey === modelsPlanKey) ?? null,
    [llmPlans, modelsPlanKey],
  );

  const openModelsModal = (planKey: string) => {
    setModelsPlanKey(planKey);
    setModelSearch('');
    setModelFilter('all');
  };

  const modelCounts = useMemo(() => {
    const models = modelsPlan?.models ?? [];
    return {
      all: models.length,
      ok: models.filter((m) => m.lastTestOk === true).length,
      bad: models.filter((m) => m.lastTestOk === false).length,
      untested: models.filter((m) => m.lastTestOk === null).length,
    };
  }, [modelsPlan]);

  const filteredModels = useMemo(() => {
    const models = modelsPlan?.models ?? [];
    const keyword = modelSearch.trim().toLowerCase();
    return models.filter((m) => {
      if (modelFilter === 'ok' && m.lastTestOk !== true) return false;
      if (modelFilter === 'bad' && m.lastTestOk !== false) return false;
      if (modelFilter === 'untested' && m.lastTestOk !== null) return false;
      if (keyword) {
        const hay = `${m.modelId} ${m.modelKey ?? ''}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });
  }, [modelsPlan, modelSearch, modelFilter]);

  // --- 打标模型套餐（llm_plans）CRUD ---

  const openCreatePlan = () => {
    setEditingPlanKey(null);
    setPlanForm(emptyLlmPlanForm);
    setPlanFormError('');
    setPlanModalMode('create');
  };

  const openEditPlan = (p: AdminLlmPlanItem) => {
    setEditingPlanKey(p.planKey);
    setPlanForm({
      planKey: p.planKey,
      displayName: p.displayName,
      vendor: p.vendor,
      planType: p.planType,
      protocol: p.protocol,
      providerType: p.providerType,
      baseUrl: p.baseUrl,
      apiKey: '',
      priority: String(p.priority),
      notes: p.notes ?? '',
    });
    setPlanFormError('');
    setPlanModalMode('edit');
  };

  const handleTogglePlanStatus = async (p: AdminLlmPlanItem) => {
    try {
      await setAdminLlmPlanStatus(p.planKey, !p.isEnabled);
      toast('success', p.isEnabled ? '已停用套餐' : '已启用套餐');
      await loadLlmPlans();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleDeletePlan = async (p: AdminLlmPlanItem) => {
    if (!window.confirm(`确认删除套餐「${p.displayName}」及其 ${p.models.length} 个模型？`)) return;
    try {
      await deleteAdminLlmPlan(p.planKey);
      toast('success', '套餐已删除');
      if (modelsPlanKey === p.planKey) setModelsPlanKey(null);
      await loadLlmPlans();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleCreatePlan = async () => {
    setPlanFormError('');
    if (
      !planForm.planKey.trim() || !planForm.displayName.trim() || !planForm.vendor.trim() ||
      !planForm.planType || !planForm.protocol || !planForm.providerType ||
      !planForm.baseUrl.trim() || !planForm.apiKey
    ) {
      setPlanFormError('请完整填写必填项（planKey/名称/厂商/类型/协议/适配器/Base URL/apiKey）');
      return;
    }
    setPlanSaving(true);
    try {
      await createAdminLlmPlan({
        planKey: planForm.planKey.trim(),
        displayName: planForm.displayName.trim(),
        vendor: planForm.vendor.trim(),
        planType: planForm.planType,
        protocol: planForm.protocol,
        providerType: planForm.providerType,
        baseUrl: planForm.baseUrl.trim(),
        apiKey: planForm.apiKey,
        priority: Number(planForm.priority || '100'),
        notes: planForm.notes.trim() || null,
      });
      toast('success', `套餐 ${planForm.planKey.trim()} 已创建`);
      setPlanModalMode(null);
      await loadLlmPlans();
    } catch (err: unknown) {
      setPlanFormError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setPlanSaving(false);
    }
  };

  const handleUpdatePlan = async () => {
    setPlanFormError('');
    if (!editingPlanKey) return;
    if (
      !planForm.displayName.trim() || !planForm.vendor.trim() ||
      !planForm.planType || !planForm.protocol || !planForm.providerType ||
      !planForm.baseUrl.trim()
    ) {
      setPlanFormError('请完整填写必填项（名称/厂商/类型/协议/适配器/Base URL）');
      return;
    }
    setPlanSaving(true);
    try {
      await updateAdminLlmPlan(editingPlanKey, {
        displayName: planForm.displayName.trim(),
        vendor: planForm.vendor.trim(),
        planType: planForm.planType,
        protocol: planForm.protocol,
        providerType: planForm.providerType,
        baseUrl: planForm.baseUrl.trim(),
        ...(planForm.apiKey ? { apiKey: planForm.apiKey } : {}),
        priority: Number(planForm.priority || '100'),
        notes: planForm.notes.trim() || null,
      });
      toast('success', `套餐 ${editingPlanKey} 已更新`);
      setPlanModalMode(null);
      await loadLlmPlans();
    } catch (err: unknown) {
      setPlanFormError(err instanceof Error ? err.message : '更新失败');
    } finally {
      setPlanSaving(false);
    }
  };

  const handleAddPlanModel = async () => {
    if (!modelsPlanKey || !newModelId.trim()) return;
    setModelAdding(true);
    try {
      await addAdminLlmPlanModel(modelsPlanKey, {
        modelId: newModelId.trim(),
        ...(newModelAlias.trim() ? { modelKey: newModelAlias.trim() } : {}),
      });
      toast('success', `模型 ${newModelId.trim()} 已添加`);
      setNewModelId('');
      setNewModelAlias('');
      await loadLlmPlans();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '添加失败');
    } finally {
      setModelAdding(false);
    }
  };

  const handleTestPlanModel = async (planKey: string, modelId: number) => {
    setTestingModelId(modelId);
    try {
      const res = await validateAdminLlmPlanModel(planKey, modelId);
      const message = `可用 · ${res.latencyMs}ms${res.sample ? ` · ${res.sample}` : ''}`;
      setModelTestResults((prev) => ({ ...prev, [modelId]: { ok: true, message } }));
    } catch (err: unknown) {
      setModelTestResults((prev) => ({
        ...prev,
        [modelId]: { ok: false, message: err instanceof Error ? err.message : '测试失败' },
      }));
    } finally {
      setTestingModelId(null);
      await loadLlmPlans();
    }
  };

  const handleSetDefaultModel = async (planKey: string, modelId: number) => {
    try {
      await setAdminLlmPlanModelDefault(planKey, modelId);
      toast('success', '已设为默认渠道');
      await loadLlmPlans();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '设置失败');
    }
  };

  const handleSetLabelDefaultModel = async (planKey: string, modelId: number) => {
    try {
      await setAdminLlmPlanModelLabelDefault(planKey, modelId);
      toast('success', '已设为打标默认模型');
      await loadLlmPlans();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '设置失败');
    }
  };

  const handleTogglePlanModelStatus = async (planKey: string, modelId: number, isEnabled: boolean) => {
    try {
      await updateAdminLlmPlanModel(planKey, modelId, { isEnabled: !isEnabled });
      toast('success', isEnabled ? '模型已停用' : '模型已启用');
      await loadLlmPlans();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleDeletePlanModel = async (planKey: string, modelId: number, label: string) => {
    if (!window.confirm(`确认从该套餐移除模型「${label}」？`)) return;
    try {
      await deleteAdminLlmPlanModel(planKey, modelId);
      toast('success', '模型已移除');
      await loadLlmPlans();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '删除失败');
    }
  };

  // --- 模型池 CRUD ---

  const openCreate = () => {
    setEditingModel(null);
    setForm(emptyModelForm);
    setFormError('');
    setModalMode('create');
  };

  const openEdit = (m: AdminModelItem) => {
    setEditingModel(m);
    setForm({
      modelKey: m.modelKey,
      name: m.name,
      providerType: m.providerType,
      modelId: m.modelId,
      baseUrl: m.baseUrl,
      apiKey: '',
      contextWindow: m.contextWindow ? String(m.contextWindow) : '',
      maxOutputTokens: m.maxOutputTokens ? String(m.maxOutputTokens) : '',
    });
    setFormError('');
    setModalMode('edit');
  };

  const handleToggleStatus = async (m: AdminModelItem) => {
    try {
      await setAdminModelStatus(m.modelKey, !m.isEnabled);
      toast('success', m.isEnabled ? '已停用' : '已启用');
      await loadModels();
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleTest = async (m: AdminModelItem) => {
    try {
      const res = await validateModelConnection(m.modelKey);
      if (res.ok) {
        toast('success', `连通成功 · ${res.latencyMs}ms`);
      } else {
        toast('error', res.sample || '连接失败');
      }
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '连接失败');
    }
  };

  const handleCreateModel = async () => {
    setFormError('');
    if (
      !form.modelKey.trim() ||
      !form.name.trim() ||
      !form.providerType ||
      !form.modelId.trim() ||
      !form.baseUrl.trim() ||
      !form.apiKey
    ) {
      setFormError('请完整填写必填项（模型名/名称/类型/modelId/Base URL/apiKey）');
      return;
    }
    setSaving(true);
    try {
      await createAdminModel({
        modelKey: form.modelKey.trim(),
        name: form.name.trim(),
        providerType: form.providerType,
        modelId: form.modelId.trim(),
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey,
        ...(form.contextWindow ? { contextWindow: Number(form.contextWindow) } : {}),
        ...(form.maxOutputTokens ? { maxOutputTokens: Number(form.maxOutputTokens) } : {}),
      });
      toast('success', `模型 ${form.modelKey.trim()} 已创建`);
      setModalMode(null);
      await loadModels();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : '创建失败');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateModel = async () => {
    setFormError('');
    if (!editingModel) return;
    if (!form.name.trim() || !form.providerType || !form.modelId.trim() || !form.baseUrl.trim()) {
      setFormError('请完整填写必填项（名称/类型/modelId/Base URL）');
      return;
    }
    setSaving(true);
    try {
      await updateAdminModel(editingModel.modelKey, {
        name: form.name.trim(),
        providerType: form.providerType,
        modelId: form.modelId.trim(),
        baseUrl: form.baseUrl.trim(),
        // apiKey 留空则不修改（后端不更新该字段）
        ...(form.apiKey ? { apiKey: form.apiKey } : {}),
      });
      toast('success', `模型 ${editingModel.modelKey} 已更新`);
      setModalMode(null);
      await loadModels();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : '更新失败');
    } finally {
      setSaving(false);
    }
  };

  // --- 场景路由 ---

  const updateRoute = (index: number, patch: Partial<AdminRouteItem>) => {
    setRoutes((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const handleAddRule = () => {
    if (!newRule.scene || !newRule.subject || !newRule.primaryModelKey) {
      toast('error', '请选择场景、学科与主模型');
      return;
    }
    setRoutes((prev) => [
      ...prev,
      {
        scene: newRule.scene,
        subject: newRule.subject,
        primaryModelKey: newRule.primaryModelKey,
        fallbackModelKey: newRule.fallbackModelKey || null,
      },
    ]);
    setNewRule((r) => ({ ...r, primaryModelKey: '', fallbackModelKey: '' }));
  };

  const handleSaveRoutes = async () => {
    // 空主模型的占位行不提交（前端保证 primaryModelKey 必选）
    const clean = routes
      .filter((r) => r.primaryModelKey)
      .map((r) => ({ ...r, fallbackModelKey: r.fallbackModelKey || null }));
    setRoutesSaving(true);
    try {
      await saveAdminRoutes(clean);
      setRoutes(clean);
      toast('success', '路由已生效');
    } catch (err: unknown) {
      // 1004 整批拒时保留原 routes 不变（不 setRoutes）
      toast('error', err instanceof Error ? err.message : '保存失败');
    } finally {
      setRoutesSaving(false);
    }
  };

  // --- 识图（MinerU） ---

  const handleSaveMineru = async () => {
    const timeoutMs = Number(mineruForm.timeoutMs);
    const concurrency = Number(mineruForm.concurrency);
    if (!mineruForm.bin.trim()) {
      toast('error', '请填写 MinerU CLI 路径');
      return;
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 5000 || timeoutMs > 600000) {
      toast('error', '超时需为 5000–600000 之间的整数（毫秒）');
      return;
    }
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      toast('error', '并发需为 1–8 之间的整数');
      return;
    }
    setMineruSaving(true);
    try {
      await saveAdminMineruConfig({
        enabled: mineruForm.enabled,
        bin: mineruForm.bin.trim(),
        // token 留空 = 不修改
        ...(mineruForm.token ? { token: mineruForm.token } : {}),
        timeoutMs,
        concurrency,
      });
      toast('success', '识图配置已生效');
      // 刷新失败不该把「已保存」的成功提示顶成错误；下次进页面会重新拉。
      await loadMineru().catch(() => undefined);
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '保存失败');
    } finally {
      setMineruSaving(false);
    }
  };

  const handleValidateMineru = async () => {
    setMineruValidating(true);
    try {
      const res = await validateMineruConfig();
      if (res.ok) toast('success', `连通成功 · ${res.latencyMs}ms`);
      else toast('error', res.sample || '连接失败');
    } catch (err: unknown) {
      toast('error', err instanceof Error ? err.message : '连接失败');
    } finally {
      setMineruValidating(false);
    }
  };

  if (loading && models.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-black tracking-tight" style={{ color: 'var(--text-primary)' }}>模型配置</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>管理模型池、场景路由与识图配置，保存即生效。</p>
        </div>
        <div className="bg-white rounded-2xl border border-gray-200 p-8 text-sm" style={{ color: 'var(--text-secondary)' }}>
          加载中...
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-black tracking-tight" style={{ color: 'var(--text-primary)' }}>模型配置</h1>
        <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>管理模型池、场景路由与识图配置，保存即生效。</p>
      </div>

      {/* 上半：模型池 */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>模型池</h2>
          <Button variant="primary" size="sm" onClick={openCreate}>新增模型</Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--text-secondary)] border-b border-gray-100">
                <th className="px-5 py-3 font-semibold">模型名</th>
                <th className="px-5 py-3 font-semibold">名称</th>
                <th className="px-5 py-3 font-semibold">modelId</th>
                <th className="px-5 py-3 font-semibold">Base URL</th>
                <th className="px-5 py-3 font-semibold">apiKey</th>
                <th className="px-5 py-3 font-semibold">类型</th>
                <th className="px-5 py-3 font-semibold">状态</th>
                <th className="px-5 py-3 font-semibold text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.modelKey} className="border-b border-gray-50 last:border-0">
                  <td className="px-5 py-3 font-semibold" style={{ color: 'var(--text-primary)' }}>{m.modelKey}</td>
                  <td className="px-5 py-3">{m.name}</td>
                  <td className="px-5 py-3" style={{ color: 'var(--text-primary)' }}>{m.modelId}</td>
                  <td className="px-5 py-3 max-w-[200px] truncate">{m.baseUrl || '-'}</td>
                  <td className="px-5 py-3">{m.apiKeyMasked || '-'}</td>
                  <td className="px-5 py-3">{m.providerType}</td>
                  <td className="px-5 py-3">
                    <span
                      className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded"
                      style={{
                        color: m.isEnabled ? '#059669' : 'var(--text-secondary)',
                        backgroundColor: m.isEnabled ? 'rgba(5,150,105,0.08)' : 'rgba(0,0,0,0.04)',
                      }}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${m.isEnabled ? 'bg-[#059669]' : 'bg-[var(--text-secondary)]'}`}></span>
                      {m.isEnabled ? '启用' : '停用'}
                    </span>
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex gap-3 justify-end text-xs font-semibold whitespace-nowrap">
                      <button className="text-[var(--brand-500)] hover:underline" onClick={() => openEdit(m)}>编辑</button>
                      <button className="text-[var(--text-secondary)] hover:underline" onClick={() => handleToggleStatus(m)}>
                        {m.isEnabled ? '停用' : '启用'}
                      </button>
                      <button className="text-[var(--text-secondary)] hover:underline" onClick={() => handleTest(m)}>测试连接</button>
                    </div>
                  </td>
                </tr>
              ))}
              {models.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-sm text-[var(--text-secondary)]">暂无模型</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 打标模型套餐（llm_plans）：仅 label_model_tags.py 使用，不影响旧模型池/路由 */}
      <div data-testid="llm-plans-section" className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>打标模型套餐</h2>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              仅用于数学中考模型打标（label_model_tags.py）。点「管理模型」设打标默认模型并逐个测试可用性，或运行
              <code className="mx-1 px-1 py-0.5 rounded bg-gray-100 text-[11px]">label_model_tags.py --list-models</code>
              查看全部可选模型；上方模型池与下方场景路由仍使用旧表。
            </p>
          </div>
          <Button variant="primary" size="sm" data-testid="llm-plan-add-btn" onClick={openCreatePlan}>新增套餐</Button>
        </div>
        <div className="p-4 space-y-3">
          {llmPlans.map((p) => {
            const okCount = p.models.filter((m) => m.lastTestOk === true).length;
            const badCount = p.models.filter((m) => m.lastTestOk === false).length;
            const untestedCount = p.models.filter((m) => m.lastTestOk === null).length;
            return (
              <div key={p.planKey} className="rounded-xl border border-gray-200 px-4 py-3 hover:border-gray-300 transition-colors">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[15px] font-bold" style={{ color: 'var(--text-primary)' }}>{p.displayName}</span>
                      <span
                        className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded"
                        style={{
                          color: p.isEnabled ? '#059669' : 'var(--text-secondary)',
                          backgroundColor: p.isEnabled ? 'rgba(5,150,105,0.08)' : 'rgba(0,0,0,0.04)',
                        }}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${p.isEnabled ? 'bg-[#059669]' : 'bg-[var(--text-secondary)]'}`}></span>
                        {p.isEnabled ? '启用' : '停用'}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      <span className="font-mono">{p.planKey}</span>
                      <span>{p.vendor} / {p.planType}</span>
                      <span>协议 {p.protocol} · 适配器 {p.providerType}</span>
                      <span>Key {p.apiKeyMasked || '-'}</span>
                      <span>优先级 {p.priority}</span>
                      {p.source && <span>来源 {p.source}</span>}
                    </div>
                    <div className="mt-1 text-xs truncate" style={{ color: 'var(--text-secondary)' }} title={p.baseUrl}>{p.baseUrl}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 text-xs font-semibold">
                    <button
                      data-testid={`llm-plan-edit-${p.planKey}`}
                      className="px-2 py-1 rounded-md text-[var(--brand-500)] hover:bg-blue-50 transition-colors"
                      onClick={() => openEditPlan(p)}
                    >
                      编辑
                    </button>
                    <button
                      data-testid={`llm-plan-toggle-${p.planKey}`}
                      className="px-2 py-1 rounded-md hover:bg-gray-100 transition-colors"
                      style={{ color: 'var(--text-secondary)' }}
                      onClick={() => handleTogglePlanStatus(p)}
                    >
                      {p.isEnabled ? '停用' : '启用'}
                    </button>
                    <button
                      data-testid={`llm-plan-delete-${p.planKey}`}
                      className="px-2 py-1 rounded-md text-[var(--error)] hover:bg-red-50 transition-colors"
                      onClick={() => handleDeletePlan(p)}
                    >
                      删除
                    </button>
                  </div>
                </div>
                <div className="mt-3 pt-3 border-t border-gray-100">
                  {p.models.length === 0 ? (
                    <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>暂无模型</span>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <div className="flex items-center gap-1.5 flex-wrap text-xs" style={{ color: 'var(--text-secondary)' }}>
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>模型 {p.models.length} 个</span>
                          <span className="mx-0.5">·</span>
                          <span style={{ color: okCount > 0 ? '#059669' : undefined }}>可用 {okCount}</span>
                          <span> / </span>
                          <span style={{ color: badCount > 0 ? 'var(--error)' : undefined }}>不可用 {badCount}</span>
                          <span> / </span>
                          <span>未测试 {untestedCount}</span>
                        </div>
                        <button
                          data-testid={`llm-plan-models-${p.planKey}`}
                          className="text-xs font-semibold text-[var(--brand-500)] hover:underline shrink-0"
                          onClick={() => openModelsModal(p.planKey)}
                        >
                          管理模型
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-1">
                        {p.models.map((m) => {
                          const statusColor = m.lastTestOk === null
                            ? 'var(--text-secondary)'
                            : m.lastTestOk ? '#059669' : 'var(--error)';
                          const statusLabel = m.lastTestOk === null ? '未测试' : m.lastTestOk ? '可用' : '不可用';
                          const chipTone = m.lastTestOk === null
                            ? 'border-gray-200 bg-white'
                            : m.lastTestOk ? 'border-emerald-200 bg-emerald-50/60' : 'border-red-200 bg-red-50/60';
                          return (
                            <span
                              key={m.id}
                              data-testid={`llm-plan-model-chip-${m.id}`}
                              title={`${statusLabel}${m.lastTestMessage ? `：${m.lastTestMessage}` : ''}`}
                              className={`inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-md border ${chipTone}`}
                              style={{ color: 'var(--text-primary)' }}
                            >
                              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: statusColor }}></span>
                              <span className="font-mono text-[11px] break-all">{m.modelId}</span>
                              {m.isLabelDefault && (
                                <span className="rounded bg-blue-50 px-1 py-px text-[10px] font-semibold text-blue-600">打标默认</span>
                              )}
                              {m.isDefault && (
                                <span className="rounded bg-blue-50 px-1 py-px text-[10px] font-semibold text-blue-600">默认渠道</span>
                              )}
                              {m.lastTestOk === true && <span className="text-[10px] font-semibold text-emerald-600">可用</span>}
                              {m.lastTestOk === false && <span className="text-[10px] font-semibold text-red-600">不可用</span>}
                            </span>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })}
          {llmPlans.length === 0 && (
            <div className="px-5 py-10 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
              暂无套餐
            </div>
          )}
        </div>
      </div>

      {/* 下半：场景路由 */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>场景路由</h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
              judgment 场景的「备选模型」即该学科云端判题模型；主模型建议 local。
            </p>
          </div>
          <Button variant="secondary" size="sm" loading={routesSaving} onClick={handleSaveRoutes}>保存路由表</Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--text-secondary)] border-b border-gray-100">
                <th className="px-5 py-3 font-semibold">场景</th>
                <th className="px-5 py-3 font-semibold">学科</th>
                <th className="px-5 py-3 font-semibold">主模型</th>
                <th className="px-5 py-3 font-semibold">备选模型</th>
                <th className="px-5 py-3 font-semibold text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {routes.map((r, i) => (
                <tr key={`${r.scene}-${r.subject}-${i}`} className="border-b border-gray-50 last:border-0">
                  <td className="px-5 py-3" style={{ color: 'var(--text-primary)' }}>{r.scene}</td>
                  <td className="px-5 py-3" style={{ color: 'var(--text-primary)' }}>{r.subject}</td>
                  <td className="px-5 py-3">
                    <select
                      value={r.primaryModelKey}
                      onChange={(e) => updateRoute(i, { primaryModelKey: e.target.value })}
                      className="w-44 px-2 py-1.5 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none"
                    >
                      {optionKeys(r.primaryModelKey).map((k) => (
                        <option key={k} value={k} disabled={!isEnabledKey(k)}>
                          {k}{isEnabledKey(k) ? '' : '（已停用）'}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-5 py-3">
                    <select
                      value={r.fallbackModelKey ?? ''}
                      onChange={(e) => updateRoute(i, { fallbackModelKey: e.target.value || null })}
                      className="w-44 px-2 py-1.5 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none"
                    >
                      <option value="">无</option>
                      {optionKeys(r.fallbackModelKey).map((k) => (
                        <option key={k} value={k} disabled={!isEnabledKey(k)}>
                          {k}{isEnabledKey(k) ? '' : '（已停用）'}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button
                      className="text-xs font-semibold text-[var(--text-secondary)] hover:underline"
                      onClick={() => setRoutes((prev) => prev.filter((_, idx) => idx !== i))}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
              {routes.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-sm text-[var(--text-secondary)]">暂无路由规则</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* 新增规则 */}
        <div className="px-5 py-4 border-t border-gray-100 flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>场景</label>
            <select
              value={newRule.scene}
              onChange={(e) => setNewRule((r) => ({ ...r, scene: e.target.value }))}
              className="w-32 px-2 py-1.5 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none"
            >
              {!newRule.scene && <option value="" disabled>请选择场景</option>}
              {scenes.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>学科</label>
            <select
              value={newRule.subject}
              onChange={(e) => setNewRule((r) => ({ ...r, subject: e.target.value }))}
              className="w-32 px-2 py-1.5 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none"
            >
              {SUBJECTS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>主模型</label>
            <select
              value={newRule.primaryModelKey}
              onChange={(e) => setNewRule((r) => ({ ...r, primaryModelKey: e.target.value }))}
              className="w-40 px-2 py-1.5 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none"
            >
              <option value="" disabled>请选择主模型</option>
              {enabledModels.map((m) => <option key={m.modelKey} value={m.modelKey}>{m.modelKey}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>备选模型</label>
            <select
              value={newRule.fallbackModelKey}
              onChange={(e) => setNewRule((r) => ({ ...r, fallbackModelKey: e.target.value }))}
              className="w-40 px-2 py-1.5 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none"
            >
              <option value="">无</option>
              {enabledModels.map((m) => <option key={m.modelKey} value={m.modelKey}>{m.modelKey}</option>)}
            </select>
          </div>
          <Button variant="primary" size="sm" onClick={handleAddRule}>添加规则</Button>
        </div>
      </div>

      {/* 识图（MinerU）：做题入口拍照识题的外部服务配置 */}
      <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>识图（MinerU）</h2>
            <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
              做题入口拍照识题用；保存即生效，无需重启后端。「测试连接」使用已保存的配置。
            </p>
          </div>
          <div className="flex gap-2 shrink-0">
            <Button variant="secondary" size="sm" loading={mineruValidating} onClick={handleValidateMineru}>
              测试连接
            </Button>
            <Button variant="primary" size="sm" loading={mineruSaving} onClick={handleSaveMineru}>
              保存配置
            </Button>
          </div>
        </div>
        <div className="px-5 py-4 grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="mineru-config">
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>启用识图</label>
            <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--text-primary)' }}>
              <input
                type="checkbox"
                checked={mineruForm.enabled}
                onChange={(e) => setMineruForm({ ...mineruForm, enabled: e.target.checked })}
              />
              关闭后，学生上传图片会直接提示改用手动输入
            </label>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>MinerU Token</label>
            <input
              type="password"
              value={mineruForm.token}
              onChange={(e) => setMineruForm({ ...mineruForm, token: e.target.value })}
              placeholder={mineru?.tokenMasked ? `当前：${mineru.tokenMasked}（留空则不修改）` : '尚未配置，输入 sk- 开头的 Token'}
              maxLength={500}
              className={fieldCls}
              data-testid="mineru-token"
            />
            <p className="text-[11px] mt-1" style={{ color: 'var(--text-secondary)' }}>
              {mineru?.tokenSource === 'db'
                ? '已加密保存在数据库；留空则沿用当前 Token。'
                : mineru?.tokenSource === 'env'
                  ? '当前来自 .env（还未写库）；保存后以数据库为准。'
                  : '尚未配置：图片识题会直接提示手动输入。'}
            </p>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>CLI 路径</label>
            <input
              value={mineruForm.bin}
              onChange={(e) => setMineruForm({ ...mineruForm, bin: e.target.value })}
              placeholder="mineru-open-api"
              maxLength={255}
              className={fieldCls}
            />
            <p className="text-[11px] mt-1" style={{ color: 'var(--text-secondary)' }}>
              需已安装在本机且可直接执行；改错会导致识图失败。
            </p>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>超时（毫秒）</label>
              <input
                type="number"
                value={mineruForm.timeoutMs}
                onChange={(e) => setMineruForm({ ...mineruForm, timeoutMs: e.target.value })}
                min={5000}
                max={600000}
                step={1000}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>并发上限</label>
              <input
                type="number"
                value={mineruForm.concurrency}
                onChange={(e) => setMineruForm({ ...mineruForm, concurrency: e.target.value })}
                min={1}
                max={8}
                className={fieldCls}
              />
            </div>
          </div>
        </div>
      </div>

      {/* 新增 / 编辑模型 Modal */}
      <Modal
        open={modalMode !== null}
        onClose={() => {
          if (!saving) setModalMode(null);
        }}
        title={modalMode === 'edit' ? `编辑模型 ${editingModel?.modelKey ?? ''}` : '新增模型'}
        className="max-h-[88vh] overflow-y-auto"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>模型名（modelKey）</label>
              <input
                value={form.modelKey}
                onChange={(e) => setForm({ ...form, modelKey: e.target.value })}
                placeholder="如：kimi-latest"
                disabled={modalMode === 'edit'}
                maxLength={50}
                className={fieldCls}
              />
              {modalMode === 'edit' && (
                <p className="text-[11px] mt-1 text-[var(--text-secondary)]">模型名创建后不可修改</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>名称</label>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="如：Kimi 最新版"
                maxLength={100}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>类型（providerType）</label>
              <select
                value={form.providerType}
                onChange={(e) => setForm({ ...form, providerType: e.target.value })}
                className={fieldCls}
              >
                {providerOptions.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>modelId</label>
              <input
                value={form.modelId}
                onChange={(e) => setForm({ ...form, modelId: e.target.value })}
                placeholder="如：kimi-latest"
                maxLength={100}
                className={fieldCls}
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Base URL</label>
            <input
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
              placeholder="如：https://api.moonshot.cn/v1"
              maxLength={500}
              className={fieldCls}
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>apiKey</label>
            <input
              type="password"
              value={form.apiKey}
              onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
              placeholder={modalMode === 'edit' ? '留空则不修改' : '输入模型 API Key'}
              maxLength={500}
              className={fieldCls}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>上下文窗口（可选）</label>
              <input
                type="number"
                value={form.contextWindow}
                onChange={(e) => setForm({ ...form, contextWindow: e.target.value })}
                placeholder="如：128000"
                min={1}
                disabled={modalMode === 'edit'}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>最大输出（可选）</label>
              <input
                type="number"
                value={form.maxOutputTokens}
                onChange={(e) => setForm({ ...form, maxOutputTokens: e.target.value })}
                placeholder="如：8192"
                min={1}
                disabled={modalMode === 'edit'}
                className={fieldCls}
              />
            </div>
          </div>
          {formError && <p className="text-sm" style={{ color: 'var(--error)' }}>{formError}</p>}
          <div className="flex gap-3 justify-end pt-2 border-t border-gray-100">
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => setModalMode(null)}>取消</Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={modalMode === 'edit' ? handleUpdateModel : handleCreateModel}
            >
              {modalMode === 'edit' ? '保存修改' : '确认创建'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* 新增 / 编辑套餐 Modal */}
      <Modal
        open={planModalMode !== null}
        onClose={() => {
          if (!planSaving) setPlanModalMode(null);
        }}
        title={planModalMode === 'edit' ? `编辑套餐 ${editingPlanKey ?? ''}` : '新增套餐'}
        size="lg"
        className="max-h-[88vh] overflow-y-auto"
      >
        <div className="space-y-4" data-testid="llm-plan-form">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>套餐键（planKey）</label>
              <input
                data-testid="llm-plan-input-planKey"
                value={planForm.planKey}
                onChange={(e) => setPlanForm({ ...planForm, planKey: e.target.value })}
                placeholder="如：ali-token-plan"
                disabled={planModalMode === 'edit'}
                maxLength={64}
                className={fieldCls}
              />
              {planModalMode === 'edit' && (
                <p className="text-[11px] mt-1 text-[var(--text-secondary)]">套餐键创建后不可修改</p>
              )}
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>展示名</label>
              <input
                data-testid="llm-plan-input-displayName"
                value={planForm.displayName}
                onChange={(e) => setPlanForm({ ...planForm, displayName: e.target.value })}
                placeholder="如：阿里云百炼 Token Plan"
                maxLength={120}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>厂商（vendor）</label>
              <input
                data-testid="llm-plan-input-vendor"
                value={planForm.vendor}
                onChange={(e) => setPlanForm({ ...planForm, vendor: e.target.value })}
                placeholder="如：ali / volc / deepseek / kimi / local"
                maxLength={32}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>套餐类型</label>
              <select
                data-testid="llm-plan-input-planType"
                value={planForm.planType}
                onChange={(e) => setPlanForm({ ...planForm, planType: e.target.value })}
                className={fieldCls}
              >
                {(PLAN_TYPES.includes(planForm.planType) ? PLAN_TYPES : [planForm.planType, ...PLAN_TYPES]).map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>协议（protocol）</label>
              <select
                data-testid="llm-plan-input-protocol"
                value={planForm.protocol}
                onChange={(e) => setPlanForm({ ...planForm, protocol: e.target.value })}
                className={fieldCls}
              >
                {(llmProtocols.includes(planForm.protocol) ? llmProtocols : [planForm.protocol, ...llmProtocols]).map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>客户端适配器</label>
              <select
                data-testid="llm-plan-input-providerType"
                value={planForm.providerType}
                onChange={(e) => setPlanForm({ ...planForm, providerType: e.target.value })}
                className={fieldCls}
              >
                {(llmProviderTypes.includes(planForm.providerType) ? llmProviderTypes : [planForm.providerType, ...llmProviderTypes]).map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>Base URL</label>
            <input
              data-testid="llm-plan-input-baseUrl"
              value={planForm.baseUrl}
              onChange={(e) => setPlanForm({ ...planForm, baseUrl: e.target.value })}
              placeholder="如：https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
              maxLength={255}
              className={fieldCls}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>apiKey</label>
              <input
                data-testid="llm-plan-input-apiKey"
                type="password"
                value={planForm.apiKey}
                onChange={(e) => setPlanForm({ ...planForm, apiKey: e.target.value })}
                placeholder={planModalMode === 'edit' ? '留空则不修改' : '输入该渠道 API Key'}
                maxLength={400}
                className={fieldCls}
              />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>优先级</label>
              <input
                data-testid="llm-plan-input-priority"
                type="number"
                value={planForm.priority}
                onChange={(e) => setPlanForm({ ...planForm, priority: e.target.value })}
                min={0}
                max={9999}
                className={fieldCls}
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: 'var(--text-secondary)' }}>备注（可选）</label>
            <input
              data-testid="llm-plan-input-notes"
              value={planForm.notes}
              onChange={(e) => setPlanForm({ ...planForm, notes: e.target.value })}
              maxLength={255}
              className={fieldCls}
            />
          </div>
          {planFormError && <p className="text-sm" style={{ color: 'var(--error)' }}>{planFormError}</p>}
          <div className="flex gap-3 justify-end pt-2 border-t border-gray-100">
            <Button variant="ghost" size="sm" disabled={planSaving} onClick={() => setPlanModalMode(null)}>取消</Button>
            <Button
              data-testid="llm-plan-submit"
              variant="primary"
              size="sm"
              loading={planSaving}
              onClick={planModalMode === 'edit' ? handleUpdatePlan : handleCreatePlan}
            >
              {planModalMode === 'edit' ? '保存修改' : '确认创建'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* 套餐模型管理 Modal */}
      <Modal
        open={modelsPlan !== null}
        onClose={() => setModelsPlanKey(null)}
        title={modelsPlan ? `模型管理 · ${modelsPlan.displayName}` : '模型管理'}
        size="xl"
        className="max-h-[90vh] flex flex-col overflow-hidden"
      >
        {modelsPlan && (
          <div data-testid="llm-plan-models-modal" className="flex-1 min-h-0 flex flex-col gap-4">
            <div className="rounded-xl border border-gray-200 bg-gray-50/60 p-3">
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[220px]">
                  <label className="block text-xs font-bold mb-1" style={{ color: 'var(--text-secondary)' }}>modelId</label>
                  <input
                    data-testid="llm-plan-add-model-id"
                    value={newModelId}
                    onChange={(e) => setNewModelId(e.target.value)}
                    placeholder="如：qwen3.8-max"
                    maxLength={120}
                    className={fieldCls}
                  />
                </div>
                <div className="w-44">
                  <label className="block text-xs font-bold mb-1" style={{ color: 'var(--text-secondary)' }}>别名（可选）</label>
                  <input
                    data-testid="llm-plan-add-model-alias"
                    value={newModelAlias}
                    onChange={(e) => setNewModelAlias(e.target.value)}
                    placeholder="如：local"
                    maxLength={120}
                    className={fieldCls}
                  />
                </div>
                <Button
                  data-testid="llm-plan-add-model-btn"
                  variant="primary"
                  size="sm"
                  loading={modelAdding}
                  onClick={handleAddPlanModel}
                >
                  添加模型
                </Button>
              </div>
              <p className="text-xs mt-2 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                「设为打标默认」是 label_model_tags.py 不传 --model 时使用的模型；「设为默认渠道」用于多个套餐提供同名模型时指定优先渠道。测试结果会保存并显示在套餐列表与 --list-models。
              </p>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <input
                data-testid="llm-plan-model-search"
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                placeholder="搜索模型名 / 别名"
                className="w-60 px-3 py-1.5 text-sm border border-gray-200 rounded-md bg-white focus:border-[var(--brand-500)] outline-none"
              />
              <div className="flex items-center gap-1 rounded-lg border border-gray-200 p-0.5 text-xs">
                {([
                  ['all', `全部 ${modelCounts.all}`],
                  ['ok', `可用 ${modelCounts.ok}`],
                  ['bad', `不可用 ${modelCounts.bad}`],
                  ['untested', `未测试 ${modelCounts.untested}`],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    data-testid={`llm-plan-model-filter-${key}`}
                    onClick={() => setModelFilter(key)}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${modelFilter === key ? 'bg-[var(--brand-500)] text-white' : 'text-[var(--text-secondary)] hover:bg-gray-100'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="ml-auto text-xs" style={{ color: 'var(--text-secondary)' }}>
                显示 {filteredModels.length} / {modelsPlan.models.length}
              </span>
            </div>

            <div className="border border-gray-200 rounded-xl overflow-hidden flex-1 min-h-0">
              <div className="overflow-y-auto max-h-[55vh] divide-y divide-gray-100">
                {filteredModels.map((m) => {
                  const result = modelTestResults[m.id];
                  const testing = testingModelId === m.id;
                  const persisted = m.lastTestOk === null
                    ? null
                    : { ok: m.lastTestOk, message: m.lastTestOk ? `可用${m.lastTestMessage ? ` · ${m.lastTestMessage}` : ''}` : `不可用${m.lastTestMessage ? ` · ${m.lastTestMessage}` : ''}` };
                  const shown = testing ? { ok: true, message: '测试中...' } : (result ?? persisted);
                  return (
                    <div key={m.id} className="flex items-start justify-between gap-4 px-4 py-3 hover:bg-gray-50/60">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-sm font-semibold break-all" style={{ color: 'var(--text-primary)' }}>{m.modelId}</span>
                          {m.modelKey && (
                            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                              别名：{m.modelKey}
                            </span>
                          )}
                          {m.isDefault && (
                            <span
                              data-testid={`llm-plan-model-default-badge-${m.id}`}
                              className="inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded bg-blue-50 text-blue-600"
                            >
                              默认渠道
                            </span>
                          )}
                          {m.isLabelDefault && (
                            <span
                              data-testid={`llm-plan-model-label-default-badge-${m.id}`}
                              className="inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded bg-blue-50 text-blue-600"
                            >
                              打标默认
                            </span>
                          )}
                          <span
                            className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded"
                            style={{
                              color: m.isEnabled ? '#059669' : 'var(--text-secondary)',
                              backgroundColor: m.isEnabled ? 'rgba(5,150,105,0.08)' : 'rgba(0,0,0,0.04)',
                            }}
                          >
                            {m.isEnabled ? '启用' : '停用'}
                          </span>
                        </div>
                        {shown ? (
                          <div
                            data-testid={`llm-plan-model-result-${m.id}`}
                            className="text-xs mt-1.5 break-all"
                            style={{ color: testing ? '#059669' : shown.ok ? '#059669' : 'var(--error)' }}
                          >
                            {shown.message}
                          </div>
                        ) : (
                          <div data-testid={`llm-plan-model-result-${m.id}`} className="text-xs mt-1.5" style={{ color: 'var(--text-secondary)' }}>
                            未测试
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap justify-end gap-x-3 gap-y-1 text-xs font-semibold max-w-[320px] shrink-0">
                        <button
                          data-testid={`llm-plan-model-test-${m.id}`}
                          className="text-[var(--brand-500)] hover:underline"
                          disabled={testing}
                          onClick={() => handleTestPlanModel(modelsPlan.planKey, m.id)}
                        >
                          {testing ? '测试中' : '测试可用性'}
                        </button>
                        {!m.isLabelDefault && (
                          <button
                            data-testid={`llm-plan-model-label-default-${m.id}`}
                            className="text-[var(--text-secondary)] hover:underline"
                            onClick={() => handleSetLabelDefaultModel(modelsPlan.planKey, m.id)}
                          >
                            设为打标默认
                          </button>
                        )}
                        {!m.isDefault && (
                          <button
                            data-testid={`llm-plan-model-default-${m.id}`}
                            className="text-[var(--text-secondary)] hover:underline"
                            onClick={() => handleSetDefaultModel(modelsPlan.planKey, m.id)}
                          >
                            设为默认渠道
                          </button>
                        )}
                        <button
                          data-testid={`llm-plan-model-toggle-${m.id}`}
                          className="text-[var(--text-secondary)] hover:underline"
                          onClick={() => handleTogglePlanModelStatus(modelsPlan.planKey, m.id, m.isEnabled)}
                        >
                          {m.isEnabled ? '停用' : '启用'}
                        </button>
                        <button
                          data-testid={`llm-plan-model-delete-${m.id}`}
                          className="text-[var(--error)] hover:underline"
                          onClick={() => handleDeletePlanModel(modelsPlan.planKey, m.id, m.modelId)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}
                {filteredModels.length === 0 && (
                  <div className="px-4 py-10 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
                    {modelsPlan.models.length === 0 ? '暂无模型' : '没有匹配的模型'}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
