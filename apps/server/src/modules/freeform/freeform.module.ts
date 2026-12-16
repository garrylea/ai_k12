import { Module } from '@nestjs/common';
import { FreeformController } from './freeform.controller.js';
import { FreeformRecognizeService } from './freeform-recognize.service.js';
import { FreeformJudgeService } from './freeform-judge.service.js';
import { MineruModule } from './mineru.module.js';
import { FreeformSplitCapability } from '../../ai-core/capabilities/freeform-split.capability.js';
import { FreeformJudgeCapability } from '../../ai-core/capabilities/freeform-judge.capability.js';
import { FreeformTagCapability } from '../../ai-core/capabilities/freeform-tag.capability.js';
import { FreeformChatIngestService } from './freeform-chat-ingest.service.js';
import {
  UploadedFilesRepository,
  QuestionsRepository,
  MainErrorBooksRepository,
  AiDialoguesRepository,
  AiMessagesRepository,
} from '../../database/repositories/index.js';
import { KnowledgePointsRepository } from '../../database/repositories/knowledge-points.repo.js';
import { SubjectsRepository } from '../../database/repositories/subjects.repo.js';
import { StudentsRepository } from '../../database/repositories/students.repo.js';
import { SpecialPracticeSessionsRepository } from '../../database/repositories/special-practice-sessions.repo.js';
import { SpecialAnswerRecordsRepository } from '../../database/repositories/special-answer-records.repo.js';
import { ConversationsModule } from '../conversations/conversations.module.js';

/**
 * 自由输入做题模块（任务书 Task 7）。
 *
 * 依赖形状与 practice/training 一致：repos 通过 `@Inject('DATABASE_POOL')` 注入
 * 全局连接池；capabilities 无 `@Injectable()`、构造函数参数可选，直接作 provider
 * 零参实例化。MinerU 的配置与 runner 由 `MineruModule` 提供（admin 也要读写配置）。
 * `FreeformRecognizeService` / `FreeformJudgeService` 用**逐个具体类**的构造参数
 * （不用 deps 对象）——接口类型参数会变成 `Object` token 导致 Nest 启动失败（见 CLAUDE.md 的 DI 坑）。
 */
@Module({
  imports: [ConversationsModule, MineruModule],
  controllers: [FreeformController],
  providers: [
    FreeformSplitCapability,
    FreeformJudgeCapability,
    FreeformTagCapability,
    FreeformRecognizeService,
    FreeformJudgeService,
    FreeformChatIngestService,
    UploadedFilesRepository,
    QuestionsRepository,
    MainErrorBooksRepository,
    AiDialoguesRepository,
    AiMessagesRepository,
    KnowledgePointsRepository,
    SubjectsRepository,
    StudentsRepository,
    SpecialPracticeSessionsRepository,
    SpecialAnswerRecordsRepository,
  ],
  exports: [FreeformChatIngestService],
})
export class FreeformModule {}
