import { describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';
import { ExamsController } from './exams.controller';

describe('ExamsController 路由顺序', () => {
  it('sessions/in-progress 必须声明在 sessions/:id 之前，避免被 ParseIntPipe 捕获', () => {
    const names = Object.getOwnPropertyNames(ExamsController.prototype);
    const inProgressIdx = names.indexOf('inProgress');
    const sessionIdx = names.indexOf('getSession');
    expect(inProgressIdx).toBeGreaterThan(-1);
    expect(sessionIdx).toBeGreaterThan(-1);
    expect(inProgressIdx).toBeLessThan(sessionIdx);
    expect(Reflect.getMetadata(PATH_METADATA, ExamsController.prototype.inProgress)).toBe('sessions/in-progress');
  });
});
