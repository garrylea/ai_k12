import { describe, expect, it } from 'vitest';
import { splitOptionsFromContent } from '../splitOptionsFromContent';

describe('splitOptionsFromContent', () => {
  it('拆出多行 A. 选项并只保留题干', () => {
    const full = '下列说法正确的是（ ）\nA. 选项甲\nB. 选项乙\nC. 选项丙\nD. 选项丁';
    expect(splitOptionsFromContent(full)).toEqual({
      stem: '下列说法正确的是（ ）',
      options: [
        { label: 'A', text: '选项甲' },
        { label: 'B', text: '选项乙' },
        { label: 'C', text: '选项丙' },
        { label: 'D', text: '选项丁' },
      ],
    });
  });

  it('支持同一行的 A. B. C. D. 以及中文顿号/括号式标记', () => {
    expect(splitOptionsFromContent('题干 A. 甲 B. 乙 C. 丙 D. 丁')).toEqual({
      stem: '题干',
      options: [
        { label: 'A', text: '甲' },
        { label: 'B', text: '乙' },
        { label: 'C', text: '丙' },
        { label: 'D', text: '丁' },
      ],
    });
    expect(splitOptionsFromContent('题干\n（A）甲\n（B）乙\n（C）丙\n（D）丁')).toEqual({
      stem: '题干',
      options: [
        { label: 'A', text: '甲' },
        { label: 'B', text: '乙' },
        { label: 'C', text: '丙' },
        { label: 'D', text: '丁' },
      ],
    });
  });

  it('支持选项字母独占一行的竖排格式', () => {
    expect(splitOptionsFromContent('题干\nA\n甲\nB\n乙\nC\n丙\nD\n丁')).toEqual({
      stem: '题干',
      options: [
        { label: 'A', text: '甲' },
        { label: 'B', text: '乙' },
        { label: 'C', text: '丙' },
        { label: 'D', text: '丁' },
      ],
    });
  });

  it('不完整的 A–C 不拆、缺内容不拆、有小问号不拆', () => {
    expect(splitOptionsFromContent('题干 A. 甲 B. 乙 C. 丙')).toBeNull();
    expect(splitOptionsFromContent('题干\nA. 甲\nB. 乙\nC. 丙\nD.')).toBeNull();
    expect(splitOptionsFromContent('（1）先看材料\nA. 甲\nB. 乙\nC. 丙\nD. 丁')).toBeNull();
    expect(splitOptionsFromContent('只有题干 A. 甲')).toBeNull();
  });

  it('题干含小问号但不在选项前一段时也不误拆', () => {
    expect(splitOptionsFromContent('阅读（1）\nA. 甲\nB. 乙\nC. 丙\nD. 丁')).toEqual({
      stem: '阅读（1）',
      options: [
        { label: 'A', text: '甲' },
        { label: 'B', text: '乙' },
        { label: 'C', text: '丙' },
        { label: 'D', text: '丁' },
      ],
    });
  });
});
