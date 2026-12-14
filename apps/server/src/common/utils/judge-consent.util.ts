import { BadRequestException } from '@nestjs/common';

/** 云端判题同意：会话级，随请求携带（2026-12-14 由按学生存储改为按请求/会话）。 */
export type JudgeConsent = 'allowed' | 'denied';

/** 请求体校验：缺省/null 视为未选择；只接受 allowed | denied，其它一律 400。 */
export function parseJudgeConsent(raw: unknown): JudgeConsent | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === 'allowed' || raw === 'denied') return raw;
  throw new BadRequestException('judgeConsent 仅允许 allowed | denied');
}

/** 宽松归一（读库场景）：脏值/缺省一律 undefined，不抛错。 */
export function asJudgeConsent(raw: unknown): JudgeConsent | undefined {
  return raw === 'allowed' || raw === 'denied' ? raw : undefined;
}