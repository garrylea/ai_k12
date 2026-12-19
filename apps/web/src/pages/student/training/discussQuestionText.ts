import type { RunnerQuestion } from '@/components/business/answer/types';

/**
 * 训练轨「让 AI 讲一讲」传给服务端的完整题面：材料 + 题干 + 选项。
 *
 * 只传题干（q.text）时，选项文字与选项里的 Markdown 图片引用都不会进 prompt；
 * 图片本身由服务端按 Markdown 路径读盘转成多模态 image_url 一并送给模型。
 * 选项里的图片在当前数据里都写在 text 的 Markdown 引用中（image_url 字段与之一致）。
 */
export function composeDiscussQuestionText(
  q: Pick<RunnerQuestion, 'text' | 'options' | 'material'>,
): string {
  const parts: string[] = [];
  if (q.material && q.material.trim()) parts.push(q.material.trim());
  parts.push(q.text);
  if (q.options && q.options.length > 0) {
    parts.push(q.options.map((o) => `${o.label}. ${o.text}`).join('\n'));
  }
  return parts.join('\n\n');
}
