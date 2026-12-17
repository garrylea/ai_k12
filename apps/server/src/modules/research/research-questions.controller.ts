import {
  Body, Controller, Get, Param, ParseIntPipe, Patch, Query, UseGuards,
} from '@nestjs/common';
import { ResearchQuestionsService } from './research-questions.service.js';
import { JwtAuthGuard, type JwtUser } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.js';
import { CurrentUser } from '../../common/decorators/current-user.js';

/** 题目可编辑字段更正（题型 + 五字段 + 标签）：仅 researcher 可访问，confirmedSource 由 zod 闸门强制。 */
@Controller('api/research/questions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('researcher')
export class ResearchQuestionsController {
  constructor(private readonly service: ResearchQuestionsService) {}

  /** 编辑抽屉下拉选项：本学科知识点 + 数学模型大类/模型（非数学模型数组为空）。 */
  @Get('tag-options')
  tagOptions(@Query('subjectId', ParseIntPipe) subjectId: number) {
    return this.service.tagOptions(subjectId);
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() u: JwtUser) {
    // 边界只解析一次：校验归 service.update 内的 parseBody，控制器透传原始 body。
    return this.service.update(id, body, u);
  }
}
