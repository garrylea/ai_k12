import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ResearchPaperQuestionsController } from './research-paper-questions.controller.js';
import type { ResearchPaperQuestionsService } from './research-paper-questions.service.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { ROLES_KEY } from '../../common/decorators/roles.js';

const GUARDS_METADATA = '__guards__';

function makeController() {
  const service = {
    create: vi.fn().mockResolvedValue({ questionId: 1, questionNo: 2 }),
    reference: vi.fn().mockResolvedValue({ added: [], skipped: [] }),
    remove: vi.fn().mockResolvedValue({ paperId: 7, questionId: 1 }),
    update: vi.fn().mockResolvedValue({ questionId: 1, cloned: true }),
    fork: vi.fn().mockResolvedValue({ questionId: 1, cloned: true }),
  };
  return {
    controller: new ResearchPaperQuestionsController(service as unknown as ResearchPaperQuestionsService),
    service,
  };
}

describe('ResearchPaperQuestionsController 路由形状', () => {
  it('类前缀 / 守卫 / researcher 角色', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPaperQuestionsController))
      .toBe('api/research/papers/:paperId/questions');
    expect(Reflect.getMetadata(GUARDS_METADATA, ResearchPaperQuestionsController))
      .toEqual([JwtAuthGuard, RolesGuard]);
    expect(new Reflector().get<string[]>(ROLES_KEY, ResearchPaperQuestionsController)).toEqual(['researcher']);
  });

  it('三个方法的路由与方法', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPaperQuestionsController.prototype.create)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPaperQuestionsController.prototype.create))
      .toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPaperQuestionsController.prototype.reference))
      .toBe('reference');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPaperQuestionsController.prototype.reference))
      .toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPaperQuestionsController.prototype.remove))
      .toBe(':questionId');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPaperQuestionsController.prototype.remove))
      .toBe(RequestMethod.DELETE);
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPaperQuestionsController.prototype.update))
      .toBe(':questionId');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPaperQuestionsController.prototype.update))
      .toBe(RequestMethod.PUT);
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPaperQuestionsController.prototype.fork))
      .toBe(':questionId/fork');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPaperQuestionsController.prototype.fork))
      .toBe(RequestMethod.POST);
  });

  it('参数与当前用户透传 service', async () => {
    const { controller, service } = makeController();
    const user = { sub: 7, role: 'researcher' } as any;
    await controller.create(7, { questionNo: 2 }, user);
    expect(service.create).toHaveBeenCalledWith(7, { questionNo: 2 }, user);
    await controller.reference(7, { questionIds: [3] }, user);
    expect(service.reference).toHaveBeenCalledWith(7, { questionIds: [3] }, user);
    await controller.remove(7, 9, user);
    expect(service.remove).toHaveBeenCalledWith(7, 9, user);
    await controller.update(7, 9, { content: '新题干' }, user);
    expect(service.update).toHaveBeenCalledWith(7, 9, { content: '新题干' }, user);
    await controller.fork(7, 9, user);
    expect(service.fork).toHaveBeenCalledWith(7, 9, user);
  });
});
