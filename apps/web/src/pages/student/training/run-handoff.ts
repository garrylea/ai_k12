/**
 * 两个会话页（数学专项 / 背单词）的 sessionStorage 交接体。
 *
 * 形状必须**两侧一起改**：配置页写入、run 页读回，中间不能留兼容旧格式的分支
 * （本题不要求兼容旧数组格式）。这里集中定义形状 + 解析，避免两侧各写一份类型后漂移。
 *
 * `sessionId` 允许为 `null`（计划一 Task 12：会话 INSERT 未包住、DB 故障时降级）——
 * run 页据此跳过 `complete`，学习照走、不发分、不报错。
 */
import type { TargetedPracticeQuestion, VocabularyQuestionItem } from '@/services/api';

/** 按题型专项的分组大小；`'all'` = 整条一次做完。 */
export type RunGroupSize = 1 | 3 | 5 | 'all';

/** 合法值原样返回，其余（含数字字符串）一律 null，调用方按缺失处理。 */
export function parseGroupSize(value: unknown): RunGroupSize | null {
  return value === 1 || value === 3 || value === 5 || value === 'all' ? value : null;
}

export interface TargetedRunHandoff {
  sessionId: number | null;
  questions: TargetedPracticeQuestion[];
  /** 结果页标题 / 发分反馈标题（练习记录详情页的重做、同类型入口会写）。 */
  title?: string;
  /** `redo` = 单题重做（不计时不发分）；`similar` = 同类型练习（等同普通专项）；
   *  `featured` = 精选题单（不发分，sessionUid 由服务端 open 端点生成）。缺省按 similar。 */
  mode?: 'similar' | 'redo' | 'featured';
  /** 本轮专项会话 uid：featured 必填且用服务端 open 生成的（不得自行生成）；
   *  其它模式由运行页生成后写回交接体，刷新续答沿用同一 uid。 */
  sessionUid?: string;
  /** 按题型专项的分组大小；缺省 = 旧行为（整条一次做完）。 */
  groupSize?: RunGroupSize;
}

export interface VocabularyRunHandoff {
  sessionId: number | null;
  questions: VocabularyQuestionItem[];
  /** 词单来自「我错过的词」：判题时回传，答对即移出错词池。 */
  fromWrongPool?: boolean;
}

/**
 * 解析移交体；`raw` 为空 / JSON 解析失败 / 形状不对一律返回 `null`，
 * 调用方按「空题单」处理（踢回配置页），与改动前行为一致。
 *
 * `title` / `mode` 是可选的：老入口（配置页、薄弱点图谱）不写，解析结果也不能凭空多出
 * 这两个键——只在原样出现且合法时返回。
 */
export function parseRunHandoff<T>(
  raw: string | null,
): {
  sessionId: number | null;
  questions: T[];
  title?: string;
  mode?: 'similar' | 'redo' | 'featured';
  sessionUid?: string;
  fromWrongPool?: boolean;
  groupSize?: RunGroupSize;
} | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
    const { sessionId, questions, title, mode, sessionUid, fromWrongPool, groupSize } = value as {
      sessionId?: unknown;
      questions?: unknown;
      title?: unknown;
      mode?: unknown;
      sessionUid?: unknown;
      fromWrongPool?: unknown;
      groupSize?: unknown;
    };
    // groupSize 非法只当缺失，不整体判失败（旧入口不写它）。
    const parsedGroupSize = parseGroupSize(groupSize);
    // sessionId 必须显式存在且为 number | null；缺字段视为形状不对
    if (sessionId !== null && typeof sessionId !== 'number') return null;
    if (!Array.isArray(questions)) return null;
    if (title !== undefined && typeof title !== 'string') return null;
    // 先校验 mode 白名单，再按 mode 决定 sessionUid 是否必填：mode 是形状的权威开关，
    // 不能让一个非法 mode 的交接体靠「恰好带了 uid」蒙混过关。
    if (mode !== undefined && mode !== 'similar' && mode !== 'redo' && mode !== 'featured') return null;
    // sessionUid 出现就必须是非空字符串；featured 缺它则整个交接体无效（运行器不得自备 uid）。
    if (sessionUid !== undefined && (typeof sessionUid !== 'string' || sessionUid.length === 0)) return null;
    if (mode === 'featured' && (typeof sessionUid !== 'string' || sessionUid.length === 0)) return null;
    if (fromWrongPool !== undefined && typeof fromWrongPool !== 'boolean') return null;
    return {
      sessionId,
      questions: questions as T[],
      ...(title !== undefined ? { title } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(sessionUid !== undefined ? { sessionUid } : {}),
      ...(fromWrongPool !== undefined ? { fromWrongPool } : {}),
      ...(parsedGroupSize != null ? { groupSize: parsedGroupSize } : {}),
    };
  } catch {
    return null;
  }
}
