import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ResearchPapersController } from './research-papers.controller.js';
import type { ResearchPapersService } from './research-papers.service.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { ROLES_KEY } from '../../common/decorators/roles.js';

const GUARDS_METADATA = '__guards__';

function makeController() {
  const service = {
    list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 }),
    create: vi.fn().mockResolvedValue({ id: 9, title: '孩子专项卷' }),
    detail: vi.fn().mockResolvedValue({ paper: { id: 1 }, questions: [] }),
    preview: vi.fn().mockResolvedValue({ paperId: 1 }),
    remove: vi.fn().mockResolvedValue({ paperId: 1 }),
    rename: vi.fn().mockResolvedValue({ id: 1, title: '新卷名' }),
  };
  return { controller: new ResearchPapersController(service as unknown as ResearchPapersService), service };
}

describe('ResearchPapersController 路由形状', () => {
  it('类前缀 api/research/papers，且挂 JwtAuthGuard + RolesGuard + researcher 角色', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPapersController)).toBe('api/research/papers');
    const guards = Reflect.getMetadata(GUARDS_METADATA, ResearchPapersController) as unknown[];
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
    expect(new Reflector().get<string[]>(ROLES_KEY, ResearchPapersController)).toEqual(['researcher']);
  });

  it('三个方法的路由与方法', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPapersController.prototype.list)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPapersController.prototype.list)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPapersController.prototype.preview)).toBe(':id/delete-preview');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPapersController.prototype.preview)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPapersController.prototype.remove)).toBe(':id');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPapersController.prototype.remove)).toBe(RequestMethod.DELETE);
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPapersController.prototype.rename)).toBe(':id');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPapersController.prototype.rename)).toBe(RequestMethod.PATCH);
  });

  it('详情路由是 GET :id，且声明在 :id/delete-preview 之后（否则 preview 被当 id 解析）', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPapersController.prototype.detail)).toBe(':id');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPapersController.prototype.detail)).toBe(RequestMethod.GET);

    const methods = Object.getOwnPropertyNames(ResearchPapersController.prototype);
    expect(methods.indexOf('preview')).toBeLessThan(methods.indexOf('detail'));

    const { controller, service } = makeController();
    await controller.detail(42);
    expect(service.detail).toHaveBeenCalledWith(42);
  });

  it('创建试卷是 POST /，原始 body 与当前用户透传给 service', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, ResearchPapersController.prototype.create)).toBe('/');
    expect(Reflect.getMetadata(METHOD_METADATA, ResearchPapersController.prototype.create)).toBe(RequestMethod.POST);
    const { controller, service } = makeController();
    const user = { sub: 7, role: 'researcher' } as any;
    await controller.create({ title: '孩子专项卷', subjectId: 1, gradeBand: 'junior' }, user);
    expect(service.create).toHaveBeenCalledWith(
      { title: '孩子专项卷', subjectId: 1, gradeBand: 'junior' },
      user,
    );
  });

  it('改名是 PATCH :id，原始 body 与当前用户透传给 service', async () => {
    const { controller, service } = makeController();
    const user = { sub: 7, role: 'researcher' } as any;
    await controller.rename(42, { title: '新卷名' }, user);
    expect(service.rename).toHaveBeenCalledWith(42, { title: '新卷名' }, user);
  });
});

describe('ResearchPapersController.list 入参', () => {
  it('空 query → 默认 page=1 pageSize=20，空字符串不当作非法数字', async () => {
    const { controller, service } = makeController();
    await controller.list({ subjectId: '', year: '', gradeBand: '', keyword: '' });
    expect(service.list).toHaveBeenCalledWith({ subjectId: undefined, year: undefined, gradeBand: undefined, keyword: undefined, page: 1, pageSize: 20 });
  });

  it('非法 gradeBand / pageSize / subjectId → 400（不是 500）', async () => {
    const { controller } = makeController();
    expect(() => controller.list({ gradeBand: 'foo' })).toThrow(BadRequestException);
    expect(() => controller.list({ pageSize: '101' })).toThrow(BadRequestException);
    expect(() => controller.list({ pageSize: '0' })).toThrow(BadRequestException);
    expect(() => controller.list({ subjectId: 'abc' })).toThrow(BadRequestException);
  });

  it('合法参数原样透传（数字从字符串 coerce）', async () => {
    const { controller, service } = makeController();
    await controller.list({ subjectId: '9', year: '2026', gradeBand: 'junior', keyword: ' 汇文 ', page: '2', pageSize: '10' });
    expect(service.list).toHaveBeenCalledWith({ subjectId: 9, year: 2026, gradeBand: 'junior', keyword: '汇文', page: 2, pageSize: 10 });
  });
});
