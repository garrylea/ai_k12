import { Module } from '@nestjs/common';
import { LlmModelsRepository } from '../../database/repositories/llm-models.repo.js';
import { LlmRoutesRepository } from '../../database/repositories/llm-routes.repo.js';
import { LlmPlansRepository } from '../../database/repositories/llm-plans.repo.js';
import { ParentMessagesRepository } from '../../database/repositories/parent-messages.repo.js';
import { AdminChatRepository } from '../../database/repositories/admin-chat.repo.js';
import { AdminNotificationsRepository } from '../../database/repositories/admin-notifications.repo.js';
import { AdminsRepository } from '../../database/repositories/admins.repo.js';
import { ModelConfigRegistry, getModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';
import { ModelClient } from '../../ai-core/infra/model-client/index.js';
import { CommonModule } from '../../common/common.module.js';
import { SafetyAlertsModule } from '../safety/safety-alerts.module.js';
import { MineruModule } from '../freeform/mineru.module.js';
import { AdminController } from './admin.controller.js';
import { AdminStaffController } from './admin-staff.controller.js';
import { AdminStaffService } from './admin-staff.service.js';
import { AdminModelsService } from './admin-models.service.js';
import { AdminLlmPlansService } from './admin-llm-plans.service.js';
import { AdminAccountsService } from './admin-accounts.service.js';
import { AdminMessagesService } from './admin-messages.service.js';
import { AdminNotificationsService } from './admin-notifications.service.js';
import { AdminChatService } from './admin-chat.service.js';
import { AdminDashboardService } from './admin-dashboard.service.js';
import { AdminAlertsService } from './admin-alerts.service.js';

/**
 * 管理端保存模型/路由后必须 reload **运行时**全局注册表。
 * ConfigModule.onModuleInit 才 setModelConfigRegistry，而 provider factory 在它之前求值，
 * 构造期捕获会拿到无 deps 的 YAML 实例、reload 成空操作。这里每次 reload 都委托给当前全局。
 */
export function createAdminRegistryProxy(): Pick<ModelConfigRegistry, 'reload'> {
  return { reload: () => getModelConfigRegistry()?.reload() ?? Promise.resolve() };
}

/** registry 复用 ConfigModule 设置的全局单例（带 repo、启动时已 reload），不另建实例。 */
@Module({
  // `SafetyAlertsModule` 只 import 不重复 provide：它的注释明确警告重复 provide
  // `SafetyAlertsRepository` 会分裂实例、破坏预警去重语义。这里只要它导出的仓储。
  imports: [CommonModule, SafetyAlertsModule, MineruModule],
  controllers: [AdminController, AdminStaffController],
  providers: [
    LlmModelsRepository,
    LlmRoutesRepository,
    LlmPlansRepository,
    ParentMessagesRepository,
    AdminChatRepository,
    AdminNotificationsRepository,
    AdminsRepository,
    { provide: ModelConfigRegistry, useFactory: () => createAdminRegistryProxy() },
    { provide: ModelClient, useFactory: () => new ModelClient() },
    AdminModelsService,
    AdminLlmPlansService,
    AdminStaffService,
    AdminAccountsService,
    AdminMessagesService,
    AdminNotificationsService,
    AdminChatService,
    AdminDashboardService,
    AdminAlertsService,
  ],
  exports: [AdminMessagesService, AdminNotificationsService, ParentMessagesRepository],
})
export class AdminModule {}
