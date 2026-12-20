import {
  Body, Controller, Delete, Param, ParseIntPipe, Post, UseGuards,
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
