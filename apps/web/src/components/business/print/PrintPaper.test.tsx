import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { PrintPaper } from './PrintPaper';
import type { RunnerQuestion } from '@/components/business/answer/types';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const q = (over: Partial<RunnerQuestion>): RunnerQuestion => ({ n: '1', text: '题面', ...over });

describe('PrintPaper', () => {
  it('题号按顺序连续 1..N，忽略 n 字段', () => {
    render(
      <PrintPaper
        meta={{ subject: '数学', date: '2026-11-18' }}
        questions={[q({ n: '101' }), q({ n: '205' }), q({ n: '309' })]}
      />,
    );
    const nos = [...document.querySelectorAll('.print-q-no')].map((el) => el.textContent);
    expect(nos).toEqual(['1.', '2.', '3.']);
    expect(screen.getByText('数学专项 · 3 题')).toBeTruthy();
    expect(screen.getByText('2026-11-18')).toBeTruthy();
  });

  it('打印时每页重复页眉：内联 @page 写入标题与日期', () => {
    render(<PrintPaper meta={{ subject: '数学', date: '2026-11-18' }} questions={[q({})]} />);
    const css = document.querySelector('.print-sheet style')?.textContent ?? '';
    expect(css).toContain('@page');
    expect(css).toContain('@top-left');
    expect(css).toContain('"数学专项 · 1 题"');
    expect(css).toContain('"2026-11-18"');
  });

  it('相邻同材料只印一次，不相邻同材料各印一次', () => {
    render(
      <PrintPaper
        questions={[
          q({ n: '1', material: '共享文段' }),
          q({ n: '2', material: '共享文段' }),
          q({ n: '3' }),
          q({ n: '4', material: '共享文段' }),
        ]}
      />,
    );
    expect(screen.getAllByTestId('print-material-text')).toHaveLength(2);
  });

  it('materialPosition=before 的题中素材印在题干上方', () => {
    render(<PrintPaper questions={[q({ n: '1', material: '道法材料', materialPosition: 'before' })]} />);
    const above = screen.getByTestId('print-material-above');
    const body = document.querySelector('.print-q-body') as HTMLElement;
    expect(above.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('同 materialUrl 的连续题只印一次', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => '## 文章' }));
    render(<PrintPaper questions={[
      { n: '1', text: '题1', materialUrl: 'materials/chinese/a/content.md' },
      { n: '2', text: '题2', materialUrl: 'materials/chinese/a/content.md' },
    ]} />);
    expect(screen.getAllByTestId('print-material')).toHaveLength(1);
  });

  it('同文章 + 题中素材：文章只印一次，14 题的题中素材仍印', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => '## 醉翁亭记' }));
    render(<PrintPaper questions={[
      { n: '12', text: '题12', materialUrl: 'materials/chinese/k6/content.md' },
      { n: '13', text: '题13', materialUrl: 'materials/chinese/k6/content.md' },
      { n: '14', text: '题14', materialUrl: 'materials/chinese/k6/content.md',
        material: '《沧浪亭记》\n\n注：①罪废' },
    ]} />);
    const docBlocks = screen.getAllByTestId('print-material');
    const textBlocks = screen.getAllByTestId('print-material-text');
    expect(docBlocks).toHaveLength(1);
    expect(textBlocks).toHaveLength(1);
    await waitFor(() => expect(docBlocks[0].textContent).toContain('醉翁亭记'));
    expect(textBlocks[0].textContent).toContain('沧浪亭记');
    expect(textBlocks[0].textContent).toContain('注：①罪废');
    // 文章 → 题干 → 题中素材
    const sheetText = screen.getByTestId('print-sheet').textContent ?? '';
    expect(sheetText.indexOf('醉翁亭记')).toBeLessThan(sheetText.indexOf('题14'));
    expect(sheetText.indexOf('题14')).toBeLessThan(sheetText.indexOf('沧浪亭记'));
  });

  it('选择题打印选项且不留作答空白；填空题短空白、主观题长空白', () => {
    render(
      <PrintPaper
        questions={[
          q({
            n: '1',
            type: 'choice',
            options: [
              { label: 'A', text: '选项甲' },
              { label: 'B', text: '选项乙' },
            ],
          }),
          q({ n: '2', type: 'fill_blank' }),
          q({ n: '3', type: 'short_answer' }),
          q({ n: '4', type: 'geometry_synthesis' }),
        ]}
      />,
    );
    expect(screen.getByText('选项甲')).toBeTruthy();
    expect(screen.getByText('选项乙')).toBeTruthy();
    const blanks = screen.getAllByTestId('answer-space');
    expect(blanks).toHaveLength(3);
    expect(blanks[0].className).toContain('print-answer-blank--short');
    expect(blanks[1].className).toContain('print-answer-blank--long');
    expect(blanks[2].className).toContain('print-answer-blank--long');
  });

  it('true_false 不带选项时补「对 / 错」', () => {
    render(<PrintPaper questions={[q({ type: 'true_false' })]} />);
    expect(screen.getByText('对')).toBeTruthy();
    expect(screen.getByText('错')).toBeTruthy();
  });

  it('题干/材料多图题标记 print-q--multi-image，单图题不标记', () => {
    render(
      <PrintPaper
        questions={[
          q({ n: '1', text: '多图\n\n![](a.jpg)\n\n![](b.jpg)' }),
          q({ n: '2', material: '![](c.jpg)\n\n![](d.jpg)' }),
          q({ n: '3', text: '单图\n\n![](e.jpg)' }),
        ]}
      />,
    );
    const sections = screen.getAllByTestId('print-question');
    expect(sections[0].className).toContain('print-q--multi-image');
    expect(sections[0].querySelectorAll('figure')).toHaveLength(2);
    expect(sections[1].className).toContain('print-q--multi-image');
    expect(sections[2].className).not.toContain('print-q--multi-image');
    expect(sections[2].querySelectorAll('figure')).toHaveLength(1);
  });

  it('多个选项含图片时选项组标记 print-options--images', () => {
    render(
      <PrintPaper
        questions={[
          q({
            n: '1',
            options: [
              { label: 'A', text: '![](a.jpg)' },
              { label: 'B', text: '![](b.jpg)' },
              { label: 'C', text: '![](c.jpg)' },
              { label: 'D', text: '![](d.jpg)' },
            ],
          }),
          q({ n: '2', options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }] }),
        ]}
      />,
    );
    const lists = document.querySelectorAll('.print-options');
    expect(lists[0].className).toContain('print-options--images');
    expect(lists[1].className).not.toContain('print-options--images');
  });

  it('每道题后标注来源卷子（小字浅灰）+ 卷内题号，无来源则不渲染', () => {
    render(
      <PrintPaper
        questions={[
          q({ n: '1', source: '北京市西城区九年级模拟测试试卷', questionNo: 12 }),
          q({ n: '2' }),
          q({ n: '3', source: 'auxiliary' }),
        ]}
      />,
    );
    const sources = screen.getAllByTestId('print-source');
    expect(sources).toHaveLength(2);
    // 与作答页口径一致：来源：卷名 · 试卷第 N 题（无题号时只印卷名）
    expect(sources[0].textContent).toBe('来源：北京市西城区九年级模拟测试试卷 · 试卷第 12 题');
    // 机器串换成可读标签（与作答页口径一致）
    expect(sources[1].textContent).toBe('来源：专项补充题');
    expect(sources[0].className).toContain('print-q-source');
  });

  it('题干里的单个换行保留为换行（与教研试卷详情同口径）', () => {
    render(<PrintPaper questions={[q({ n: '1', text: '阅读下面材料，完成题目。\n（1）请概括主要内容。' })]} />);
    const stem = document.querySelector('.print-q-main p');
    expect(stem?.querySelector('br')).not.toBeNull();
    expect(stem?.textContent).toBe('阅读下面材料，完成题目。\n（1）请概括主要内容。');
  });

  it('不渲染答案与解析', () => {
    render(<PrintPaper questions={[q({ n: '1', text: '题面文字' })]} />);
    expect(screen.queryByText(/参考答案/)).toBeNull();
    expect(screen.queryByText(/解析/)).toBeNull();
  });

  it('传入 answers 时另起答案区：标出题序+来源，并印答案/思路/解析', () => {
    render(
      <PrintPaper
        questions={[
          q({ n: '101', source: '北京市西城区九年级模拟测试试卷', questionNo: 12 }),
          q({ n: '205' }),
          q({ n: '309' }),
        ]}
        answers={[
          { questionId: 101, answer: 'C', approach: '先算判别式', explanation: '令 Δ=0' },
          { questionId: 205, answer: 'x=2' },
          { questionId: 309, answer: '' },
        ]}
      />,
    );
    const section = screen.getByTestId('print-answers');
    expect(section.textContent).toContain('参考答案');
    expect(section.textContent).toContain('第1题（来源：北京市西城区九年级模拟测试试卷 试卷第 12 题）');
    expect(section.textContent).toContain('第2题');
    // 答案 + 思路 + 解析三段都在
    expect(section.textContent).toContain('答案');
    expect(section.textContent).toContain('先算判别式');
    expect(section.textContent).toContain('思路');
    expect(section.textContent).toContain('令 Δ=0');
    expect(section.textContent).toContain('解析');
    // 只有答案时明确标出没有思路/解析
    expect(section.textContent).toContain('（暂无思路与解析）');
    expect(section.textContent).toContain('（暂无答案）');
    expect(screen.getAllByTestId('print-answer')).toHaveLength(3);
  });
});
