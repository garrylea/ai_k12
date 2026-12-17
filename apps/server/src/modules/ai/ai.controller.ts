import { Body, Controller, Get, Post, UseGuards, HttpException, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AIService } from './ai.service.js';
import { HandwritingService } from './handwriting.service.js';
import { JwtAuthGuard, type JwtUser } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.js';
import { CurrentUser } from '../../common/decorators/current-user.js';
import type { TutorDto } from './dto/tutor.dto.js';

@Controller('api/ai')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('student')
export class AIController {
  constructor(private readonly aiService: AIService, private readonly handwritingService: HandwritingService) {}

  @Get('tutor/model-options')
  async tutorModelOptions() {
    return this.aiService.tutorModelOptions();
  }

  @Post('tutor')
  async tutor(@Body() dto: TutorDto, @CurrentUser() user: JwtUser) {
    return this.aiService.tutor(dto, user.sub);
  }

  // Streaming tutor over SSE. Uses @Res() (manual response) so the global
  // ResponseInterceptor does not wrap the stream. POST (not EventSource/GET)
  // because the body carries message + dialogueId + attachments.
  @Post('tutor/stream')
  async tutorStream(
    @Body() dto: TutorDto,
    @CurrentUser() user: JwtUser,
    @Res() res: Response,
  ) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // disable proxy buffering (nginx)
    res.flushHeaders?.();

    // Abort the upstream LLM fetch when the client disconnects (stop button /
    // navigation away). The capability's catch block then best-effort persists
    // the partial user+assistant messages so the next question keeps context.
    const abort = new AbortController();
    let finished = false;
    res.on('close', () => { if (!finished) abort.abort(); });

    try {
      for await (const event of this.aiService.tutorStream(dto, user.sub, abort.signal)) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    } catch (err) {
      // Pre-stream error (validation / ownership / attachment / mapped LLM
      // error) - surface as a structured error SSE event so the frontend can
      // render an error bubble with an optional retry button. retryable is
      // true only when explicitly set true (network/timeout/server errors);
      // validation/ownership/quota errors default to non-retryable.
      const payload = err instanceof HttpException
        ? (err.getResponse() as Record<string, unknown>)
        : { code: 5000, message: 'AI 服务异常', retryable: true };
      res.write(`data: ${JSON.stringify({
        type: 'error',
        code: (payload?.code as number) ?? 5000,
        message: (payload?.message as string) ?? 'AI 服务异常',
        retryable: payload?.retryable === true,
      })}\n\n`);
    } finally {
      finished = true;
      res.end();
    }
  }

  // 手写识别转写（语文专项手写输入，spec 2026-10-08）：图片 → 汉字文本。
  // 类级 @Roles('student') 继承；非流式；错误 400/502 由 service 抛、全局过滤器统一包装。
  @Post('handwriting/transcribe')
  transcribeHandwriting(@Body() dto: { image?: string }) {
    return this.handwritingService.transcribe(dto?.image as string);
  }
}
