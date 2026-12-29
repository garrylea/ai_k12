import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, type JwtUser } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.js';
import { CurrentUser } from '../../common/decorators/current-user.js';
import { isPaperPracticeSubject } from '../../common/subject-config.js';
import { PaperPracticeService } from './paper-practice.service.js';
import type {
  PaperPracticeStartDto,
  PaperPracticeUpdateBatchSizeDto,
  PaperPracticeBatchCompleteDto,
} from './dto/paper-practice.dto.js';

function assertSubject(subjectId: number): void {
  if (!isPaperPracticeSubject(subjectId)) {
    throw new BadRequestException('分段练习仅支持数学、物理、道法和语文');
  }
}

function assertBatchSize(batchSize: unknown): asserts batchSize is 1 | 2 | 3 {
  if (batchSize !== 1 && batchSize !== 2 && batchSize !== 3) {
    throw new BadRequestException('batchSize 仅允许 1 / 2 / 3');
  }
}

@Controller('api/training/paper-practice')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('student')
export class PaperPracticeController {
  constructor(private readonly service: PaperPracticeService) {}

  @Get('status')
  async statuses(
    @Query('subjectId', ParseIntPipe) subjectId: number,
    @CurrentUser() user: JwtUser,
  ) {
    assertSubject(subjectId);
    return this.service.statuses(user.sub, subjectId);
  }

  @Post('start')
  async start(@Body() dto: PaperPracticeStartDto, @CurrentUser() user: JwtUser) {
    if (!Number.isInteger(dto.paperId) || dto.paperId < 1) {
      throw new BadRequestException('paperId 须为正整数');
    }
    assertBatchSize(dto.batchSize);
    return this.service.start(user.sub, dto);
  }

  @Get('sessions/:id')
  async getSession(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.getSession(user.sub, id);
  }

  @Patch('sessions/:id')
  async updateBatchSize(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PaperPracticeUpdateBatchSizeDto,
    @CurrentUser() user: JwtUser,
  ) {
    assertBatchSize(dto.batchSize);
    return this.service.updateBatchSize(user.sub, id, dto.batchSize);
  }

  @Post('sessions/:id/complete')
  @HttpCode(200)
  async complete(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.complete(user.sub, id);
  }

  @Post('sessions/:id/groups/start')
  @HttpCode(200)
  async startGroup(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { durationMinutes?: number },
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.startGroup(user.sub, id, {
      durationMinutes: dto?.durationMinutes,
    });
  }

  @Post('sessions/:id/groups/complete')
  @HttpCode(200)
  async recordGroup(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PaperPracticeBatchCompleteDto,
    @CurrentUser() user: JwtUser,
  ) {
    if (
      !Array.isArray(dto.questionIds)
      || dto.questionIds.some((questionId) => !Number.isInteger(questionId) || questionId < 1)
    ) {
      throw new BadRequestException('questionIds 须为正整数数组');
    }
    return this.service.recordCompletedBatch(user.sub, id, dto.questionIds);
  }
}
