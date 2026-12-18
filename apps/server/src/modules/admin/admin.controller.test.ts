import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AdminController } from './admin.controller.js';
import type { AdminModelsService } from './admin-models.service.js';
import type { AdminLlmPlansService } from './admin-llm-plans.service.js';
import type { AdminAccountsService } from './admin-accounts.service.js';
import type { AdminMessagesService } from './admin-messages.service.js';
import type { AdminNotificationsService } from './admin-notifications.service.js';
import type { AdminChatService } from './admin-chat.service.js';
import type { AdminDashboardService } from './admin-dashboard.service.js';
import type { AdminAlertsService } from './admin-alerts.service.js';
import type { MineruConfigService } from '../freeform/mineru-config.service.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';

/**
 * Nest 的元数据常量值。`@nestjs/common` 没从包入口导出这些字符串
 * （内部在 `@nestjs/common/constants`），这里用字面量 + 用例钉住，防装饰器被误删。
 * 同款写法见 `points.controller.test.ts:21`。
 */
const GUARDS_METADATA = '__guards__';
const METHOD_METADATA = 'method';
const PATH_METADATA = 'path';

/** vitest mock 函数类型；用 `ReturnType` 取，省得手写泛型。 */
type MockFn = ReturnType<typeof vi.fn>;

/** 七个 service 全 mock，不连库；本文件只关心新增的两个预警端点。 */
function makeController(over: { preview?: MockFn; purge?: MockFn } = {}) {
  const alerts = {
    preview: vi.fn().mockResolvedValue({ retentionDays: 30, cutoff: 'x', total: 0, unread: 0 }),
    purge: vi.fn().mockResolvedValue({ retentionDays: 30, cutoff: 'x', deleted: 0 }),
    ...over,
  };
  const mineru = {
    view: vi.fn().mockResolvedValue({
      enabled: true,
      bin: 'mineru-open-api',
      tokenMasked: 'sk-***ken',
      tokenSource: 'db',
      timeoutMs: 90000,
      concurrency: 2,
    }),
    save: vi.fn().mockResolvedValue(undefined),
    validate: vi.fn().mockResolvedValue({ ok: true, latencyMs: 5, sample: '# 1+1=?' }),
  };
  const stub = () => vi.fn();
  const llmPlans = {
    list: vi.fn().mockResolvedValue({ plans: [], protocols: [], providerTypes: [] }),
    create: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    setEnabled: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    addModel: vi.fn().mockResolvedValue(undefined),
    updateModel: vi.fn().mockResolvedValue(undefined),
    removeModel: vi.fn().mockResolvedValue(undefined),
    setDefault: vi.fn().mockResolvedValue(undefined),
    setLabelDefault: vi.fn().mockResolvedValue(undefined),
    validateModel: vi.fn().mockResolvedValue({ ok: true, latencyMs: 1, sample: '2' }),
  };
  const controller = new AdminController(
    stub() as unknown as AdminModelsService,
    stub() as unknown as AdminAccountsService,
    stub() as unknown as AdminMessagesService,
    stub() as unknown as AdminNotificationsService,
    stub() as unknown as AdminChatService,
    stub() as unknown as AdminDashboardService,
    alerts as unknown as AdminAlertsService,
    mineru as unknown as MineruConfigService,
    llmPlans as unknown as AdminLlmPlansService,
  );
  return { controller, alerts, mineru, llmPlans };
}

describe('AdminController 预警端点：路由形状', () => {
  it('两个端点同挂 /alerts/expired，方法分别是 GET / DELETE', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminController.prototype.expiredAlerts)).toBe(
      'alerts/expired',
    );
    expect(Reflect.getMetadata(PATH_METADATA, AdminController.prototype.purgeExpiredAlerts)).toBe(
      'alerts/expired',
    );

    // ⚠️ 这条是「清理用 @Delete（200）而不是 @Post（201）」的钉子：
    // 本仓无端点用 @HttpCode 覆盖，所以方法装饰器就是状态码的唯一来源。
    expect(Reflect.getMetadata(METHOD_METADATA, AdminController.prototype.expiredAlerts)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(METHOD_METADATA, AdminController.prototype.purgeExpiredAlerts)).toBe(
      RequestMethod.DELETE,
    );
  });

  it('类上仍挂 JwtAuthGuard + RolesGuard（新增端点不得绕过鉴权）', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, AdminController) as unknown[];
    expect(guards).toEqual(expect.arrayContaining([JwtAuthGuard, RolesGuard]));
  });

  it('类上仍标 @Roles("admin")，且 Reflector 能读到（RolesGuard 据此放行）', () => {
    const roles = new Reflector().get<string[]>('roles', AdminController);
    expect(roles).toEqual(['admin']);
  });
});

describe('AdminController 预警端点：委派', () => {
  it('GET 委派给 preview()，原样返回（无入参、不做二次加工）', async () => {
    const payload = { retentionDays: 30, cutoff: '2026-08-21T10:00:00.000Z', total: 12, unread: 3 };
    const { controller, alerts } = makeController({ preview: vi.fn().mockResolvedValue(payload) });

    await expect(controller.expiredAlerts()).resolves.toBe(payload);
    expect(alerts.preview).toHaveBeenCalledTimes(1);
    // 预览不得顺手删
    expect(alerts.purge).not.toHaveBeenCalled();
  });

  it('DELETE 委派给 purge()，返回 deleted（不是 preview 的 total）', async () => {
    const payload = { retentionDays: 30, cutoff: '2026-08-21T10:00:00.000Z', deleted: 12 };
    const { controller, alerts } = makeController({ purge: vi.fn().mockResolvedValue(payload) });

    await expect(controller.purgeExpiredAlerts()).resolves.toBe(payload);
    expect(alerts.purge).toHaveBeenCalledTimes(1);
    expect(alerts.preview).not.toHaveBeenCalled();
  });
});

describe('AdminController 识图（MinerU）配置端点', () => {
  it('GET/PUT 挂 /mineru，validate 挂 /mineru/validate，method 正确', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminController.prototype.getMineruConfig)).toBe(
      'mineru',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, AdminController.prototype.getMineruConfig)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, AdminController.prototype.saveMineruConfig)).toBe(
      'mineru',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, AdminController.prototype.saveMineruConfig)).toBe(
      RequestMethod.PUT,
    );
    expect(Reflect.getMetadata(PATH_METADATA, AdminController.prototype.validateMineruConfig)).toBe(
      'mineru/validate',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, AdminController.prototype.validateMineruConfig)).toBe(
      RequestMethod.POST,
    );
  });

  it('GET 委派 view()，PUT 校验后委派 save()（token 可省略）', async () => {
    const { controller, mineru } = makeController();

    await expect(controller.getMineruConfig()).resolves.toMatchObject({ tokenMasked: 'sk-***ken' });
    expect(mineru.view).toHaveBeenCalledTimes(1);

    await controller.saveMineruConfig({
      enabled: true,
      bin: 'mineru-open-api',
      timeoutMs: 90000,
      concurrency: 2,
    });
    expect(mineru.save).toHaveBeenCalledWith({
      enabled: true,
      bin: 'mineru-open-api',
      timeoutMs: 90000,
      concurrency: 2,
    });
  });

  it('PUT 越界值被拒（不落库）', async () => {
    const { controller, mineru } = makeController();
    await expect(
      controller.saveMineruConfig({
        enabled: true,
        bin: 'mineru-open-api',
        timeoutMs: 1000,
        concurrency: 99,
      }),
    ).rejects.toBeTruthy();
    expect(mineru.save).not.toHaveBeenCalled();
  });

  it('POST validate 委派 validate()', async () => {
    const { controller, mineru } = makeController();
    await expect(controller.validateMineruConfig()).resolves.toMatchObject({ ok: true });
    expect(mineru.validate).toHaveBeenCalledTimes(1);
  });
});


const HTTP_CODE_METADATA = '__httpCode__';

describe('AdminController 打标模型套餐（llm-plans）端点', () => {
  const routes = [
    ['listLlmPlans', 'llm-plans', RequestMethod.GET],
    ['createLlmPlan', 'llm-plans', RequestMethod.POST],
    ['updateLlmPlan', 'llm-plans/:planKey', RequestMethod.PATCH],
    ['setLlmPlanStatus', 'llm-plans/:planKey/status', RequestMethod.PATCH],
    ['removeLlmPlan', 'llm-plans/:planKey', RequestMethod.DELETE],
    ['addLlmPlanModel', 'llm-plans/:planKey/models', RequestMethod.POST],
    ['updateLlmPlanModel', 'llm-plans/:planKey/models/:id', RequestMethod.PATCH],
    ['removeLlmPlanModel', 'llm-plans/:planKey/models/:id', RequestMethod.DELETE],
    ['setLlmPlanModelDefault', 'llm-plans/:planKey/models/:id/default', RequestMethod.POST],
    ['setLlmPlanModelLabelDefault', 'llm-plans/:planKey/models/:id/label-default', RequestMethod.POST],
    ['validateLlmPlanModel', 'llm-plans/:planKey/models/:id/validate', RequestMethod.POST],
  ] as const;

  it('路由路径与方法', () => {
    for (const [method, path, httpMethod] of routes) {
      const fn = (AdminController.prototype as unknown as Record<string, unknown>)[method];
      expect(Reflect.getMetadata(PATH_METADATA, fn as object)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, fn as object)).toBe(httpMethod);
    }
  });

  it('设为默认与可用性测试显式 @HttpCode(200)（不是 201）', () => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, AdminController.prototype.setLlmPlanModelDefault)).toBe(200);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, AdminController.prototype.setLlmPlanModelLabelDefault)).toBe(200);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, AdminController.prototype.validateLlmPlanModel)).toBe(200);
  });

  it('create 校验后委派，非法协议被 zod 拒（不落库）', async () => {
    const { controller, llmPlans } = makeController();
    const body = {
      planKey: 'my-plan', vendor: 'ali', displayName: 'My Plan', planType: 'token_plan',
      protocol: 'openai', providerType: 'qwen', baseUrl: 'https://x/v1', apiKey: 'sk-1',
    };
    await controller.createLlmPlan(body);
    expect(llmPlans.create).toHaveBeenCalledWith(body);

    await expect(controller.createLlmPlan({ ...body, protocol: 'bad' })).rejects.toBeTruthy();
    expect(llmPlans.create).toHaveBeenCalledTimes(1);
  });

  it('validate 委派 service 并返回结果；default/delete 委派', async () => {
    const { controller, llmPlans } = makeController();
    await expect(controller.validateLlmPlanModel('my-plan', 5)).resolves.toMatchObject({ ok: true });
    expect(llmPlans.validateModel).toHaveBeenCalledWith('my-plan', 5);
    await controller.setLlmPlanModelDefault('my-plan', 5);
    expect(llmPlans.setDefault).toHaveBeenCalledWith('my-plan', 5);
    await controller.setLlmPlanModelLabelDefault('my-plan', 5);
    expect(llmPlans.setLabelDefault).toHaveBeenCalledWith('my-plan', 5);
    await controller.removeLlmPlanModel('my-plan', 5);
    expect(llmPlans.removeModel).toHaveBeenCalledWith('my-plan', 5);
  });
});
