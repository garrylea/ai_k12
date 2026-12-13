import { describe, expect, it, vi } from 'vitest';
import { StudentSettingsRepository } from './student-settings.repo.js';

function repoWith(rows: unknown[]) {
  const execute = vi.fn().mockResolvedValueOnce([rows, []]);
  return { repo: new StudentSettingsRepository({ execute } as any), execute };
}

describe('StudentSettingsRepository.cloud_judge_consent', () => {
  it('缺行/未知值按 unasked', async () => {
    const missing = repoWith([]);
    expect(await missing.repo.getCloudJudgeConsent(7)).toBe('unasked');
    expect(missing.execute).toHaveBeenCalledWith(
      expect.stringContaining('SELECT cloud_judge_consent'),
      [7],
    );

    const bogus = repoWith([{ cloud_judge_consent: 'bogus' }]);
    expect(await bogus.repo.getCloudJudgeConsent(7)).toBe('unasked');
  });

  it('allowed/denied 原样返回', async () => {
    const allowed = repoWith([{ cloud_judge_consent: 'allowed' }]);
    expect(await allowed.repo.getCloudJudgeConsent(7)).toBe('allowed');
    expect(allowed.execute).toHaveBeenCalledWith(
      expect.stringContaining('SELECT cloud_judge_consent'),
      [7],
    );

    const denied = repoWith([{ cloud_judge_consent: 'denied' }]);
    expect(await denied.repo.getCloudJudgeConsent(7)).toBe('denied');
  });

  it('写入用 upsert，缺行也能落库', async () => {
    const { repo, execute } = repoWith([]);
    await repo.setCloudJudgeConsent(7, 'denied');
    expect(execute).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO student_settings'),
      [7, 'denied'],
    );
  });
});
