import { describe, it, expect } from 'vitest';
import { composeDiscussQuestionText } from './discussQuestionText';

describe('composeDiscussQuestionText', () => {
  it('拼接材料、题干与选项（选项图片 Markdown 保留给服务端解析）', () => {
    const text = composeDiscussQuestionText({
      material: '阅读材料',
      text: '题干 ![](questions/math/x/stem.png)',
      options: [
        { label: 'A', text: '![](questions/math/x/opt_a.png)' },
        { label: 'B', text: '2' },
      ],
    });
    expect(text).toBe('阅读材料\n\n题干 ![](questions/math/x/stem.png)\n\nA. ![](questions/math/x/opt_a.png)\nB. 2');
  });

  it('无材料/无选项时只返回题干', () => {
    expect(composeDiscussQuestionText({ text: '解方程', options: undefined, material: null })).toBe('解方程');
  });
});
