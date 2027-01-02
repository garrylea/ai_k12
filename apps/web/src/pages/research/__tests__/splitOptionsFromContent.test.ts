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

  it('三项单选题（A–C）也能拆，缺内容不拆', () => {
    expect(splitOptionsFromContent('题干 A. 甲 B. 乙 C. 丙')).toEqual({
      stem: '题干',
      options: [
        { label: 'A', text: '甲' },
        { label: 'B', text: '乙' },
        { label: 'C', text: '丙' },
      ],
    });
    expect(splitOptionsFromContent('题干\nA. 甲\nB. 乙\nC. 丙')).toEqual({
      stem: '题干',
      options: [
        { label: 'A', text: '甲' },
        { label: 'B', text: '乙' },
        { label: 'C', text: '丙' },
      ],
    });
    expect(splitOptionsFromContent('题干\nA. 甲\nB. 乙\nC. 丙\nD.')).toBeNull();
    expect(splitOptionsFromContent('只有题干 A. 甲')).toBeNull();
  });

  it('题干带小问号 (1) 默认不拆；本条是小问记录（subNo=1）时允许拆', () => {
    const text = '（1）先看材料\nA. 甲\nB. 乙\nC. 丙\nD. 丁';
    expect(splitOptionsFromContent(text)).toBeNull();
    expect(splitOptionsFromContent(text, 1)).toEqual({
      stem: '（1）先看材料',
      options: [
        { label: 'A', text: '甲' },
        { label: 'B', text: '乙' },
        { label: 'C', text: '丙' },
        { label: 'D', text: '丁' },
      ],
    });
  });

  it('道法小问三项单选：`(1)` 开头 + 行内 A/B/C 能拆', () => {
    const text = '(1)“聚众心，大国担当凝聚共同价值”这则材料体现了中国式现代化是的现代化。'
      + '从下列选项中选择最恰当的一项。(填写选项前的字母即可，2分)\n'
      + 'A.人与自然和谐共生\n'
      + 'B.物质文明和精神文明相协调\n'
      + 'C.走和平发展道路';
    expect(splitOptionsFromContent(text, 1)).toEqual({
      stem: '(1)“聚众心，大国担当凝聚共同价值”这则材料体现了中国式现代化是的现代化。'
        + '从下列选项中选择最恰当的一项。(填写选项前的字母即可，2分)',
      options: [
        { label: 'A', text: '人与自然和谐共生' },
        { label: 'B', text: '物质文明和精神文明相协调' },
        { label: 'C', text: '走和平发展道路' },
      ],
    });
  });

  it('题干里靠前的不完整 A,B,C 不截胡后面的完整 A–D（括号式引用 + 裸字母选项）', () => {
    const text = '比较（A）甲（B）乙（C）丙三种方案。\nA. 方案一\nB. 方案二\nC. 方案三\nD. 方案四';
    expect(splitOptionsFromContent(text)).toEqual({
      stem: '比较（A）甲（B）乙（C）丙三种方案。',
      options: [
        { label: 'A', text: '方案一' },
        { label: 'B', text: '方案二' },
        { label: 'C', text: '方案三' },
        { label: 'D', text: '方案四' },
      ],
    });
  });

  it('题干里靠前的不完整 A,B,C 不截胡后面的完整 A–D（同套行内裸字母）', () => {
    const text = '文中提到 A. 甲 B. 乙 C. 丙 三个说法。\nA. ①②\nB. ①③\nC. ②④\nD. ③④';
    expect(splitOptionsFromContent(text)).toEqual({
      stem: '文中提到 A. 甲 B. 乙 C. 丙 三个说法。',
      options: [
        { label: 'A', text: '①②' },
        { label: 'B', text: '①③' },
        { label: 'C', text: '②④' },
        { label: 'D', text: '③④' },
      ],
    });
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
