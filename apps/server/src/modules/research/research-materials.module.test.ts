import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Test, type TestingModule } from '@nestjs/testing';
import { DatabaseModule } from '../../database/database.module.js';
import { ResearchModule } from './research.module.js';
import { ResearchMaterialsController } from './research-materials.controller.js';
import { ResearchMaterialsService } from './research-materials.service.js';

let moduleRef: TestingModule | undefined;

afterEach(async () => {
  await moduleRef?.close();
  moduleRef = undefined;
});

/**
 * 真实模块编译 + 显式 get：钉住 ResearchMaterialsService 的 DI 可解析。
 * 2026-12-10 实测：ContentAuditRepository 写成 import type 时运行时元数据是
 * Function，启动直接报 "Nest can't resolve dependencies"，单测不经过 DI 抓不到。
 */
describe('ResearchModule — 共享材料服务依赖可解析（bootstrap 守卫）', () => {
  it('ResearchMaterialsController / ResearchMaterialsService 均可从模块解析', async () => {
    const pool = {
      execute: vi.fn().mockResolvedValue([[], []]),
      query: vi.fn().mockResolvedValue([[], []]),
      getConnection: vi.fn(),
    };

    moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule, ResearchModule],
    })
      .overrideProvider('DATABASE_POOL').useValue(pool)
      .compile();

    expect(moduleRef.get(ResearchMaterialsController))
      .toBeInstanceOf(ResearchMaterialsController);
    expect(moduleRef.get(ResearchMaterialsService)).toBeInstanceOf(ResearchMaterialsService);
  });
});