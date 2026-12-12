/** 语文「按板块」6 个最终板块码（chip 顺序即此顺序）。reading/writing 是中间类别，不入白名单。 */
export const SECTION_BLOCKS = [
  'basic', 'classical', 'famous_works', 'non_continuous', 'narrative', 'argumentative',
] as const;

export type SectionBlock = (typeof SECTION_BLOCKS)[number];

/** override 中表示「禁止进按板块池」的哨兵（构建器复核题写入此值）。 */
export const SECTION_REVIEW_SENTINEL = '__review__';

export const SECTION_BLOCK_LABELS: Record<SectionBlock, string> = {
  basic: '基础知识', classical: '古诗文', famous_works: '名著阅读',
  non_continuous: '非连续文本', narrative: '记叙文', argumentative: '议论文',
};

export function isSectionBlock(value: unknown): value is SectionBlock {
  return typeof value === 'string' && (SECTION_BLOCKS as readonly string[]).includes(value);
}