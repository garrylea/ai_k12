import { describe, expect, it, vi } from 'vitest';
import { StudentSettingsRepository } from './student-settings.repo.js';

function repoWith(rows: unknown[], affected = 1) {
  const execute = vi.fn()
    .mockResolvedValueOnce([rows, []])
    .mockResolvedValueOnce([{ affectedRows: affected }, []]);
  return { repo: new StudentSettingsRepository({ execute } as any), execute };
}

describe('StudentSettingsRepository.cloud_judge_consent', () => {
  it('缺行/未知值按 unasked', async () => {
    const { repo } = repoWith([]);
    expect(await repo.getCloudJudgeConsent(7)).toBe('unasked');
  });

  it('allowed/denied 原样返回', async () => {
    const allowed = repoWith([{ cloud_judge_consent: 'allowed' }]).repo;
    expect(await allowed.getCloudJudgeConsent(7)).toBe('allowed');
    const denied = repoWith([{ cloud_judge_consent: 'denied' }]).repo;
    expect(await denied.getCloudJudgeConsent(7)).toBe('denied');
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