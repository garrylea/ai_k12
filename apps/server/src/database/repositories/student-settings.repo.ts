import { Inject, Injectable } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';

export type CloudJudgeConsent = 'unasked' | 'allowed' | 'denied';

@Injectable()
export class StudentSettingsRepository {
  constructor(@Inject('DATABASE_POOL') private readonly pool: Pick<Pool, 'execute'>) {}

  /** 缺行/未知值一律 unasked（失败安全：不弹窗、按自评）。 */
  async getCloudJudgeConsent(studentId: number): Promise<CloudJudgeConsent> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT cloud_judge_consent FROM student_settings WHERE student_id = ?',
      [studentId],
    );
    const value = (rows[0] as (RowDataPacket & { cloud_judge_consent?: string }) | undefined)
      ?.cloud_judge_consent;
    return value === 'allowed' || value === 'denied' ? value : 'unasked';
  }

  async setCloudJudgeConsent(
    studentId: number,
    consent: Exclude<CloudJudgeConsent, 'unasked'>,
  ): Promise<void> {
    await this.pool.execute(
      `INSERT INTO student_settings (student_id, cloud_judge_consent)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE cloud_judge_consent = VALUES(cloud_judge_consent)`,
      [studentId, consent],
    );
  }
}
