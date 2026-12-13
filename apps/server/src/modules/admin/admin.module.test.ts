import { describe, expect, it, vi } from 'vitest';
import { createAdminRegistryProxy } from './admin.module.js';
import { getModelConfigRegistry, setModelConfigRegistry } from '../../ai-core/infra/model-config-registry.js';

describe('createAdminRegistryProxy', () => {
  it('reload 委托给当前全局注册表', async () => {
    const original = getModelConfigRegistry();
    const reload = vi.fn().mockResolvedValue(undefined);
    setModelConfigRegistry({ reload } as any);
    try {
      await createAdminRegistryProxy().reload();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      setModelConfigRegistry(original as any);
    }
  });

  it('全局未初始化时 reload 不抛错', async () => {
    const original = getModelConfigRegistry();
    setModelConfigRegistry(undefined as any);
    try {
      await expect(createAdminRegistryProxy().reload()).resolves.toBeUndefined();
    } finally {
      setModelConfigRegistry(original as any);
    }
  });
});
