import {
  Body, Controller, Delete, Param, ParseIntPipe, Post, Put, UseGuards,
} from '@nestjs/common';
import { ResearchPaperQuestionsService } from './research-paper-questions.service.js';
import { JwtAuthGuard, type JwtUser } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.js';
import { CurrentUser } from '../../common/decorators/current-user.js';

/** 试卷内题目增删与跨卷引用：仅 researcher 可访问。 */
@Controller('api/research/papers/:paperId/questions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('researcher')
export class ResearchPaperQuestionsController {
  constructor(private readonly service: ResearchPaperQuestionsService) {}

  /** 在试卷中新建一道题并挂入本卷（201）。 */
  @Post()
  create(
    @Param('paperId', ParseIntPipe) paperId: number,
    @Body() body: unknown,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.create(paperId, body, user);
  }

  /** 引用其它试卷的题目加入本卷（201）。 */
  @Post('reference')
  reference(
    @Param('paperId', ParseIntPipe) paperId: number,
    @Body() body: unknown,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.reference(paperId, body, user);
  }

  /** 编辑本卷题目：共享题按 sharedEditMode 生成新题或更新原题，独占题原地更新。 */
  @Put(':questionId')
  update(
    @Param('paperId', ParseIntPipe) paperId: number,
    @Param('questionId', ParseIntPipe) questionId: number,
    @Body() body: unknown,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.update(paperId, questionId, body, user);
  }

  /** 单题、幂等的纯克隆（共享资料保存前置）：共享返回副本，非共享返回原 id/cloned=false。 */
  @Post(':questionId/fork')
  fork(
    @Param('paperId', ParseIntPipe) paperId: number,
    @Param('questionId', ParseIntPipe) questionId: number,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.fork(paperId, questionId, user);
  }

  /** 从本卷删除一道题（独占且无引用时物理删除题目）。 */
  @Delete(':questionId')
  remove(
    @Param('paperId', ParseIntPipe) paperId: number,
    @Param('questionId', ParseIntPipe) questionId: number,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.remove(paperId, questionId, user);
  }
}
