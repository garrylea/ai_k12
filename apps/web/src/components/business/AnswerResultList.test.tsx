// 学生答案里的手绘图在结果页必须能看清（默认题面小图样式会压成 50px 细条）。
// 注意：本组件还会渲染题面/解析等多处 Markdown —— 用例里只放一张图（在学生答案里），
// 也不展开「查看解析」，否则 getByRole('img') 会命中多个。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnswerResultList } from './AnswerResultList';

afterEach(() => cleanup());

describe('AnswerResultList 学生答案图片', () => {
  it('学生答案含图片：结果页按作答大图样式渲染', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '电路图题' }]}
        answers={{ '1': { isCorrect: false, method: 'self_assess', studentAnswer: '2. ![图1](/uploads/a/b.png)' } }}
        onClose={() => {}}
      />,
    );
    const img = screen.getByRole('img');
    expect(img.getAttribute('src')).toBe('/uploads/a/b.png');
    expect(img.className).toContain('max-h-[40vh]');
    expect(img.className).not.toContain('h-[50px]');
  });

  it('题面图片仍按题面小图样式渲染（只改学生答案这一处）', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '![题面图](/uploads/t/t.png)' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
      />,
    );
    const img = screen.getByRole('img');
    expect(img.className).toContain('h-[50px]');
    expect(img.className).not.toContain('max-h-[40vh]');
  });
});

describe('AnswerResultList 材料排版', () => {
  it('材料块挂 md-prose，Markdown 标题按标题渲染、单换行分成自然段', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题一', material: '## 发言稿三\n①第一段。\n②第二段。' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
      />,
    );
    const block = screen.getByTestId('result-material-text');
    expect(block.className).toContain('md-prose');
    expect(block.querySelector('h2')?.textContent).toBe('发言稿三');
    // 管线材料一行一段：单换行必须拆成两个 <p>，不能挤成一段
    const paragraphs = [...block.querySelectorAll('p')];
    expect(paragraphs.map((p) => p.textContent)).toEqual(['①第一段。', '②第二段。']);
  });
});

describe('AnswerResultList 题号', () => {
  it('传 noLabel 时在状态图标左侧显示题号', () => {
    render(
      <AnswerResultList
        questions={[
          { n: '101', noLabel: '1', text: '题一' },
          { n: '202', noLabel: '2', text: '题二' },
        ]}
        answers={{
          '101': { isCorrect: true, method: 'exact', studentAnswer: 'A' },
          '202': { isCorrect: false, method: 'exact', studentAnswer: 'B' },
        }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('result-qno-101')).toHaveTextContent('1');
    expect(screen.getByTestId('result-qno-202')).toHaveTextContent('2');
    expect(screen.getByText('题二')).toBeInTheDocument();
  });

  it('不传 noLabel 时不渲染题号（题面已自带编号的旧入口）', () => {
    render(
      <AnswerResultList
        questions={[{ n: '2', text: '题二' }]}
        answers={{ '2': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('result-qno-2')).toBeNull();
    expect(screen.getByText('题二')).toBeInTheDocument();
  });
});

describe('AnswerResultList 解析入口', () => {
  it('客观错题无思路且无解析：显示解析生成中，不显示查看解析', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialExplanations={{}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull();
    expect(screen.getByText('解析生成中…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '刷新解析' })).toBeNull();
  });

  it('客观错题有解析：显示查看解析', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialExplanations={{ '1': '完整解析' }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: '查看解析' })).toBeTruthy();
  });

  it('主观题无解析：不显示查看解析，但保留自评入口', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '证明题' }]}
        answers={{ '1': {
          isCorrect: true, method: 'self_assess', studentAnswer: '作答', needsSelfAssess: true,
        } }}
        initialExplanations={{}}
        referenceAnswers={{ '1': '参考答案' }}
        onClose={() => {}}
        onSelfAssess={async () => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull();
    expect(screen.getByRole('button', { name: '查看参考答案' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我做对了' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我做错了' })).toBeInTheDocument();
    // 主观题由学生手判，不存在「解析生成中」：未自评时不显示，已自评更不显示。
    expect(screen.queryByText('解析生成中…')).toBeNull();
  });

  it('主观题已自评做对：不显示解析生成中', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '简答题' }]}
        answers={{ '1': {
          isCorrect: true, method: 'self_assess', studentAnswer: '作答', selfAssessment: 'correct',
        } }}
        initialExplanations={{}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByText('解析生成中…')).toBeNull();
  });

  it('主观题已自评做错：不显示解析生成中（解析有就展开，没有就不显示）', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '简答题' }]}
        answers={{ '1': {
          isCorrect: false, method: 'self_assess', studentAnswer: '作答', selfAssessment: 'incorrect',
        } }}
        initialExplanations={{}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByText('解析生成中…')).toBeNull();
  });

  it('主观题有解析：显示查看解析并可展开', async () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '证明题' }]}
        answers={{ '1': { isCorrect: true, method: 'self_assess', studentAnswer: '作答' } }}
        initialExplanations={{ '1': '完整解析' }}
        referenceAnswers={{ '1': '参考答案' }}
        onClose={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    expect(screen.getByText('完整解析')).toBeInTheDocument();
  });

  it('展开解析时先显示思路、再显示详解，两段都按 Markdown 渲染', async () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialExplanations={{ '1': '## 详解\n\n先代入，再 **检验**。' }}
        initialApproaches={{ '1': '## 思路\n\n先找 **等量关系**。' }}
        onClose={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    const approach = screen.getByTestId('result-approach-1');
    const explanation = screen.getByTestId('result-explanation-1');

    expect(within(approach).getByText('等量关系').tagName).toBe('STRONG');
    expect(within(explanation).getByText('检验').tagName).toBe('STRONG');
    expect(approach.compareDocumentPosition(explanation) & 4).toBe(4);
  });

  it('只有思路时也能查看解析，且不渲染空的解析段', async () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialApproaches={{ '1': '先找 **等量关系**。' }}
        onClose={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    expect(screen.getByTestId('result-approach-1')).toHaveTextContent('先找 等量关系。');
    expect(screen.queryByTestId('result-explanation-1')).toBeNull();
    expect(screen.queryByText('解析生成中…')).toBeNull();
  });
});

describe('AnswerResultList 每题状态图标', () => {
  it('主观题待自评：显示待定图标，不是错题图标', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '简答题' }]}
        answers={{ '1': {
          isCorrect: false, method: 'self_assess', studentAnswer: '作答', needsSelfAssess: true,
        } }}
        onClose={() => {}}
        onSelfAssess={async () => {}}
      />,
    );
    const icon = screen.getByTestId('result-status-1');
    expect(icon).toHaveAttribute('data-status', 'pending');
    expect(icon.querySelector('svg[data-icon="status-pending"]')).not.toBeNull();
    expect(icon.querySelector('svg[data-icon="status-wrong"]')).toBeNull();
    expect(screen.getByText('待自评 1')).toBeTruthy();
  });

  it('主观题自评做对：状态改成对勾', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '简答题' }]}
        answers={{ '1': {
          isCorrect: true, method: 'self_assess', studentAnswer: '作答', selfAssessment: 'correct',
        } }}
        onClose={() => {}}
      />,
    );
    const icon = screen.getByTestId('result-status-1');
    expect(icon).toHaveAttribute('data-status', 'correct');
    expect(icon.querySelector('svg[data-icon="status-correct"]')).not.toBeNull();
  });

  it('主观题自评做错：状态改成叉号', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '简答题' }]}
        answers={{ '1': {
          isCorrect: false, method: 'self_assess', studentAnswer: '作答', selfAssessment: 'incorrect',
        } }}
        onClose={() => {}}
      />,
    );
    const icon = screen.getByTestId('result-status-1');
    expect(icon).toHaveAttribute('data-status', 'wrong');
    expect(icon.querySelector('svg[data-icon="status-wrong"]')).not.toBeNull();
  });

  it('客观题对/错仍按判定结果显示', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题一' }, { n: '2', text: '题二' }]}
        answers={{
          '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' },
          '2': { isCorrect: false, method: 'exact', studentAnswer: 'B' },
        }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('result-status-1')).toHaveAttribute('data-status', 'correct');
    expect(screen.getByTestId('result-status-2')).toHaveAttribute('data-status', 'wrong');
  });
});

describe('AnswerResultList 无参考答案（method=no_standard_answer）', () => {
  it('unscored 项显示「无参考答案 · 不计分」，无自评按钮，且不计入对/错/主观计数', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '客观题' }, { n: '2', text: '无答案题' }]}
        answers={{
          '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' },
          '2': { isCorrect: false, method: 'no_standard_answer', studentAnswer: '写了点东西', unscored: true },
        }}
        onClose={() => {}}
        onSelfAssess={async () => {}}
      />,
    );
    expect(screen.getByText('无参考答案 · 不计分')).toBeTruthy();
    // 顶部统计单列无参考答案题数
    expect(screen.getByText('无参考答案 1 题')).toBeTruthy();
    // 不计分：不渲染自评按钮，也不出「查看解析」的对错分支
    expect(screen.queryAllByRole('button', { name: /自评|做对|做错/ })).toHaveLength(0);
    // 计数：题面 2 道，只算 1 道答对，无错题/待自评
    expect(screen.getByText(/对\s*1/)).toBeTruthy();
    expect(screen.getByText(/错\s*0/)).toBeTruthy();
    expect(screen.queryByText(/待自评\s*\d/)).toBeNull();
  });

  it('普通记录（不传 unscored）计数保持原样', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题一' }, { n: '2', text: '题二' }]}
        answers={{
          '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' },
          '2': { isCorrect: false, method: 'exact', studentAnswer: 'B' },
        }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByText(/无参考答案/)).toBeNull();
    expect(screen.getByText(/对\s*1/)).toBeTruthy();
    expect(screen.getByText(/错\s*1/)).toBeTruthy();
  });
});

describe('AnswerResultList 导出入口', () => {
  it('主操作可用纯图标并保留可访问名', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        primaryLabel="继续下一组"
        primaryIcon={<svg data-testid="next-icon" aria-hidden="true" />}
        primaryIconOnly
      />,
    );

    const button = screen.getByRole('button', { name: '继续下一组' });
    expect(button).toHaveTextContent('');
    expect(button).toHaveAttribute('title', '继续下一组');
    expect(button.querySelector('[data-testid="next-icon"]')).not.toBeNull();
  });

  it('footerExtra 与导出、确认同处底部操作栏', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        onExport={() => {}}
        footerExtra={<button type="button">扩展操作</button>}
      />,
    );
    const footer = screen.getByTestId('answer-result-footer');
    expect(within(footer).getByRole('button', { name: '扩展操作' })).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: '导出 PDF' })).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: '确认' })).toBeInTheDocument();
  });

  it('传 onExport 时出现「导出 PDF」并可点击', async () => {
    const onExport = vi.fn();
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        onExport={onExport}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '导出 PDF' }));
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('不传 onExport 时不渲染「导出 PDF」', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: '导出 PDF' })).toBeNull();
  });
});

describe('AnswerResultList 客观题正确答案', () => {
  it('客观题答错：直接显示正确答案（不依赖解析）', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '下列说法正确的是' }]}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B', referenceAnswer: 'C' } }}
        onClose={() => {}}
      />,
    );
    const box = screen.getByTestId('result-correct-answer-1');
    expect(box.textContent).toContain('正确答案：');
    expect(box.textContent).toContain('C');
  });

  it('客观题答对：不重复显示正确答案', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '下列说法正确的是' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'C', referenceAnswer: 'C' } }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('result-correct-answer-1')).toBeNull();
  });

  it('判定失败 / 无参考答案：不显示正确答案', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题一' }, { n: '2', text: '题二' }]}
        answers={{
          '1': { isCorrect: false, method: 'ai', studentAnswer: 'x', failed: true, referenceAnswer: 'C' },
          '2': { isCorrect: false, method: 'unanswered', studentAnswer: '', unscored: true, referenceAnswer: 'D' },
        }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('result-correct-answer-1')).toBeNull();
    expect(screen.queryByTestId('result-correct-answer-2')).toBeNull();
  });
});

describe('AnswerResultList 结果页自评失败反馈', () => {
  it('onSelfAssess reject：错误只显示在失败的那一道题下，按钮恢复可重试', async () => {
    const onSelfAssess = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '简答题一' }, { n: '2', text: '简答题二' }]}
        answers={{
          '1': { isCorrect: false, method: 'self_assess', studentAnswer: '作答一', needsSelfAssess: true },
          '2': { isCorrect: false, method: 'self_assess', studentAnswer: '作答二', needsSelfAssess: true },
        }}
        referenceAnswers={{ '1': '参考答案一', '2': '参考答案二' }}
        onClose={() => {}}
        onSelfAssess={onSelfAssess}
      />,
    );

    const correctButtons = screen.getAllByRole('button', { name: '我做对了' });
    expect(correctButtons).toHaveLength(2);
    await userEvent.click(correctButtons[0]);

    // 只失败第一题：错误文案只有一条，不会扩散到第二题行
    expect(await screen.findByText('自评提交失败，请重试')).toBeInTheDocument();
    expect(screen.getAllByText('自评提交失败，请重试')).toHaveLength(1);
    // 失败后按钮恢复可用，学生可直接重试
    expect(correctButtons[0]).not.toBeDisabled();

    await userEvent.click(correctButtons[0]);
    await waitFor(() => expect(onSelfAssess).toHaveBeenCalledTimes(2));
    expect(onSelfAssess).toHaveBeenNthCalledWith(1, '1', 'correct');
    await waitFor(() => expect(screen.queryByText('自评提交失败，请重试')).toBeNull());
  });
});
