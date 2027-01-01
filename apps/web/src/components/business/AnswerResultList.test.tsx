// 学生答案里的手绘图在结果页必须能看清（默认题面小图样式会压成 50px 细条）。
// 注意：本组件还会渲染题面/解析等多处 Markdown —— 用例里只放一张图（在学生答案里），
// 也不展开「查看解析」，否则 getByRole('img') 会命中多个。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ExplanationStreamEvent } from '@/services/api';
import { AnswerResultList } from './AnswerResultList';

const { streamMock } = vi.hoisted(() => ({ streamMock: vi.fn() }));

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return { ...actual, streamTrainingExplanation: streamMock };
});

afterEach(() => {
  cleanup();
  streamMock.mockReset();
});

interface ScriptedStream {
  iterable: AsyncIterable<ExplanationStreamEvent>;
  push: (...events: ExplanationStreamEvent[]) => void;
  end: () => void;
}

function scriptedStream(signal?: AbortSignal): ScriptedStream {
  const queue: ExplanationStreamEvent[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const wakeUp = () => {
    wake?.();
    wake = null;
  };
  signal?.addEventListener('abort', wakeUp);
  return {
    iterable: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          if (ended) return;
          await new Promise<void>((resolve) => { wake = resolve; });
        }
      },
    },
    push(...events) {
      queue.push(...events);
      wakeUp();
    },
    end() {
      ended = true;
      wakeUp();
    },
  };
}

function captureStreams() {
  const streams: ScriptedStream[] = [];
  const signals: AbortSignal[] = [];
  streamMock.mockImplementation((_qid: number, _mode: string, signal?: AbortSignal) => {
    const s = scriptedStream(signal);
    streams.push(s);
    if (signal) signals.push(signal);
    return s.iterable;
  });
  return { streams, signals };
}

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

describe('AnswerResultList 题干换行', () => {
  it('题干里的单个换行保留为换行（与教研试卷详情同口径，不把题干和问题挤成一行）', () => {
    const { container } = render(
      <AnswerResultList
        questions={[{ n: '1', text: '阅读下面材料，完成题目。\n（1）请概括主要内容。' }]}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
      />,
    );
    const stem = [...container.querySelectorAll('p')].find((p) =>
      p.textContent?.includes('阅读下面材料'),
    );
    expect(stem?.querySelector('br')).not.toBeNull();
    expect(stem?.textContent).toBe('阅读下面材料，完成题目。\n（1）请概括主要内容。');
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
  it('客观错题无思路且无解析：不显示解析生成中，也不显示查看解析', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialExplanations={{}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull();
    expect(screen.queryByText('解析生成中…')).toBeNull();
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

  it('主观题无解析：不显示查看解析，也不显示查看参考答案按钮，直接展示参考答案并保留自评入口', () => {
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
    expect(screen.queryByRole('button', { name: '查看参考答案' })).toBeNull();
    expect(screen.getByTestId('result-reference-answer-1')).toHaveTextContent('参考答案');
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

  it('模型判错（简答/证明）直接在卡片展示「出错原因」，答对不展示', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '证明题' }]}
        answers={{ '1': {
          isCorrect: false, method: 'ai', studentAnswer: '我的证明',
          referenceAnswer: '参考证明', analysis: '第(2)问只写结论，未证明 $\\triangle ADB \\cong \\triangle APC$',
        } }}
        onClose={() => {}}
      />,
    );
    const analysis = screen.getByTestId('result-analysis-1');
    expect(analysis).toHaveTextContent('出错原因');
    expect(analysis).toHaveTextContent('未证明');
    expect(analysis.querySelector('.katex')).not.toBeNull();
    cleanup();

    render(
      <AnswerResultList
        questions={[{ n: '1', text: '证明题' }]}
        answers={{ '1': {
          isCorrect: true, method: 'ai', studentAnswer: '我的证明', referenceAnswer: '参考证明', analysis: '依据正确',
        } }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('result-analysis-1')).toBeNull();
  });

  it('道法简答题判错：按采分点逐点展示答对/缺少/错误（优先于纯文本分析），判对不展示', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '道法简答题' }]}
        answers={{ '1': {
          isCorrect: false, method: 'ai', studentAnswer: '只写了党的领导',
          referenceAnswer: '参考答案',
          analysis: '答对：①坚持党的领导；缺少：②创新驱动发展；错误：③绿色发展。',
          hitPoints: ['①坚持党的领导'], missingPoints: ['②创新驱动发展'], wrongPoints: ['③绿色发展'],
        } }}
        onClose={() => {}}
      />,
    );
    const block = screen.getByTestId('result-analysis-1');
    expect(block).toHaveTextContent('采分点核对');
    expect(block).toHaveTextContent('答对：①坚持党的领导');
    expect(block).toHaveTextContent('缺少：②创新驱动发展');
    expect(block).toHaveTextContent('错误：③绿色发展');
    expect(block).not.toHaveTextContent('出错原因');
    cleanup();

    render(
      <AnswerResultList
        questions={[{ n: '1', text: '道法简答题' }]}
        answers={{ '1': {
          isCorrect: true, method: 'ai', studentAnswer: '完整作答', referenceAnswer: '参考答案',
          hitPoints: ['①'], missingPoints: [], wrongPoints: [],
        } }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('result-analysis-1')).toBeNull();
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
    // 解析容器必须挂 md-prose：Tailwind preflight 清掉 h1–h6 字号字重，
    // 不挂的话 `## 第一问` 会和普通段落长得一样（2026-12-31 用户报告）。
    const explanationHeading = within(explanation).getByText('详解');
    expect(explanationHeading.tagName).toBe('H2');
    expect(explanationHeading.closest('.md-prose')).not.toBeNull();
    expect(within(approach).getByRole('heading', { name: '思路' }).tagName).toBe('H2');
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

  it('超时未作答（not_answered）显示未作答、可看正确答案与查看解析', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '超时没做的题' }]}
        answers={{
          '1': {
            isCorrect: false,
            method: 'not_answered',
            studentAnswer: '',
            referenceAnswer: 'C',
          },
        }}
        initialExplanations={{ '1': '题库解析' }}
        explanationQuestionIdByN={{ '1': 101 }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('result-status-1')).toHaveAttribute('data-status', 'no_answer');
    expect(screen.getByText(/未作答\s*1/)).toBeTruthy();
    expect(screen.getByTestId('result-correct-answer-1')).toHaveTextContent('C');
    expect(screen.getByRole('button', { name: '查看解析' })).toBeTruthy();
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

  it('模型判题（method=ai）答错：同样显示正确答案', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '阅读填空' }]}
        answers={{ '1': { isCorrect: false, method: 'ai', studentAnswer: 'aa', referenceAnswer: '①文化术语 ②数字赋能' } }}
        onClose={() => {}}
      />,
    );
    const box = screen.getByTestId('result-correct-answer-1');
    expect(box.textContent).toContain('正确答案：');
    expect(box.textContent).toContain('①文化术语 ②数字赋能');
  });

  it('正确答案按 Markdown + LaTeX + HTML + SVG 渲染', () => {
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '阅读填空' }]}
        answers={{
          '1': {
            isCorrect: false,
            method: 'ai',
            studentAnswer: 'x',
            referenceAnswer:
              '**结论** $x=1$\n\n<table><tbody><tr><td>甲</td></tr></tbody></table>\n\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
          },
        }}
        onClose={() => {}}
      />,
    );
    const box = screen.getByTestId('result-correct-answer-1');
    expect(box.textContent).toContain('正确答案：');
    expect(box.querySelector('strong')?.textContent).toBe('结论');
    expect(box.querySelector('.katex')).toBeTruthy();
    expect(box.querySelector('table td')?.textContent).toBe('甲');
    expect(box.querySelector('svg circle')).toBeTruthy();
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

describe('AnswerResultList 判题失败自评', () => {
  it('判题失败题显示自评按钮；点击后回调 onSelfAssess 并消除失败态', async () => {
    const onSelfAssess = vi.fn().mockResolvedValue(undefined);
    render(
      <AnswerResultList
        questions={[{ n: '1', text: '题面' }]}
        answers={{ '1': { isCorrect: false, method: 'ai', studentAnswer: 'B', failed: true } }}
        onClose={() => {}}
        onSelfAssess={onSelfAssess}
      />,
    );
    expect(screen.getByText('AI 判定失败，请自评；不选按错题处理')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我做对了' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我做错了' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '我做对了' }));
    await waitFor(() => expect(onSelfAssess).toHaveBeenCalledWith('1', 'correct'));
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

describe('AnswerResultList 按需生成解析', () => {
  const q = [{ n: '1', text: '题面' }];
  const prop = { explanationQuestionIdByN: { '1': 101 } };

  it('可见性：传 prop 后无内容/失败/主观/答对/未作答都显示查看解析，unscored 不显示；不传 prop 保持旧口径', () => {
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'ai', studentAnswer: 'x', failed: true } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    expect(screen.getByRole('button', { name: '查看解析' })).toBeInTheDocument();
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'self_assess', studentAnswer: '作答' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    expect(screen.getByRole('button', { name: '查看解析' })).toBeInTheDocument();
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    expect(screen.getByRole('button', { name: '查看解析' })).toBeInTheDocument();
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'no_standard_answer', studentAnswer: 'x', unscored: true } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull();
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'no_standard_answer', studentAnswer: 'x', unscored: true } }}
        initialExplanations={{ '1': '已有解析' }}
        onClose={() => {}}
        {...prop}
      />,
    );
    expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull();
    expect(screen.queryByText('已有解析')).toBeNull();
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'unanswered', studentAnswer: '', referenceAnswer: 'C' } }}
        initialExplanations={{ '1': '未作答也能看解析' }}
        onClose={() => {}}
        {...prop}
      />,
    );
    expect(screen.getByRole('button', { name: '查看解析' })).toBeInTheDocument();
    expect(screen.getByTestId('result-correct-answer-1')).toHaveTextContent('C');
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'unanswered', studentAnswer: '' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    expect(screen.getByRole('button', { name: '查看解析' })).toBeInTheDocument();
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull();
  });

  it('未作答（含超时 not_answered）也能点查看解析展开思路与详解', async () => {
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'not_answered', studentAnswer: '', referenceAnswer: 'C' } }}
        initialApproaches={{ '1': '先找等量关系' }}
        initialExplanations={{ '1': '详细过程' }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    expect(screen.getByTestId('result-correct-answer-1')).toHaveTextContent('C');
    expect(screen.getByTestId('result-approach-1')).toHaveTextContent('先找等量关系');
    expect(screen.getByTestId('result-explanation-1')).toHaveTextContent('详细过程');
  });

  it('题库解析晚到：先点「查看解析」进入模型选择，解析到达后自动展开已有内容并收起选择', async () => {
    const { rerender } = render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    expect(screen.getByRole('button', { name: '本地模型' })).toBeInTheDocument();

    rerender(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        initialExplanations={{ '1': '题库已有解析' }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: '本地模型' })).toBeNull());
    expect(screen.getByText('题库已有解析')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '收起解析' })).toBeInTheDocument();
  });

  it('已有内容展开：不传 prop 与传 prop 都能查看并展开已有解析', async () => {
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialExplanations={{ '1': '已有' }}
        onClose={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    expect(screen.getByText('已有')).toBeInTheDocument();
    cleanup();

    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialExplanations={{ '1': '已有' }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    expect(screen.getByText('已有')).toBeInTheDocument();
  });

  it('只有思路：展开后有「生成详解」，点击出现本地/云端模型选项', async () => {
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: false, method: 'exact', studentAnswer: 'B' } }}
        initialApproaches={{ '1': '思路' }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '生成详解' }));
    expect(screen.getByRole('button', { name: '本地模型' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '云端模型' })).toBeInTheDocument();
  });

  it('选模型流式生成：显示思考过程与正文，完成后展开区直接显示解析', async () => {
    const { streams, signals } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    expect(streamMock).toHaveBeenCalledWith(101, 'local', expect.any(AbortSignal));
    expect(signals[0].aborted).toBe(false);

    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'reasoning', delta: '先移项' },
        { type: 'content', delta: 'x=2' },
      );
    });
    expect(await screen.findByText('思考过程（实时）')).toBeInTheDocument();
    expect(screen.getByText('先移项')).toBeInTheDocument();
    expect(screen.getByText('x=2')).toBeInTheDocument();

    await act(async () => {
      streams[0].push({ type: 'done', questionId: 101, explanation: '最终解析 x=2', approach: null });
      streams[0].end();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: '停止' })).toBeNull());
    expect(screen.getByTestId('result-explanation-1')).toHaveTextContent('x=2');

    await userEvent.click(screen.getByRole('button', { name: '收起解析' }));
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    expect(screen.getByTestId('result-explanation-1')).toHaveTextContent('x=2');
  });

  it('完成后保留思考过程：默认折叠，点标题可展开查看', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'reasoning', delta: '先移项再化简' },
        { type: 'content', delta: 'x=2' },
      );
    });
    expect(await screen.findByText('思考过程（实时）')).toBeInTheDocument();

    await act(async () => {
      streams[0].push({ type: 'done', questionId: 101, explanation: '最终解析 x=2', approach: null });
      streams[0].end();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: '停止' })).toBeNull());
    expect(screen.getByTestId('result-explanation-1')).toHaveTextContent('x=2');

    // 思考链没有被最终结果替换掉：保留折叠标题，默认收起
    const toggle = screen.getByRole('button', { name: '思考过程' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('result-gen-reasoning-body')).toBeNull();
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('result-gen-reasoning-body')).toHaveTextContent('先移项再化简');
  });

  it('停止：abort 信号并保留部分内容，显示已停止未保存与重新生成', async () => {
    const { streams, signals } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'reasoning', delta: '先移项' },
        { type: 'content', delta: '部分内容' },
      );
    });
    expect(await screen.findByText('部分内容')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(signals[0].aborted).toBe(true);
    expect(await screen.findByText('已停止，未保存')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新生成' })).toBeInTheDocument();
    expect(screen.getByText('部分内容')).toBeInTheDocument();
    expect(screen.queryByText('最终解析')).toBeNull();
  });

  it('流正常结束但无终止事件：进入错误态并保留部分内容，可重试', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'content', delta: '半截内容' },
      );
      streams[0].end();
    });
    expect(await screen.findByText('生成中断，请重试')).toBeInTheDocument();
    expect(screen.getByText('半截内容')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull();
    expect(streamMock).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(screen.getByRole('button', { name: '本地模型' })).toBeInTheDocument();
  });

  it('流式生成中隐藏「生成详解」，避免重入串流', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        initialApproaches={{ '1': '思路' }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '生成详解' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'content', delta: '生成中' },
      );
    });
    expect(await screen.findByText('生成中')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '生成详解' })).toBeNull();
    await act(async () => {
      streams[0].push({ type: 'done', questionId: 101, explanation: '详解', approach: '思路' });
      streams[0].end();
    });
  });

  it('本地不可用：提示改用云端，点击后以 cloud 模式再次请求', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'error', code: 'local_unavailable', message: '本地模型不可用' },
      );
    });
    expect(await screen.findByText('本地模型不可用，是否使用云端模型？')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '使用云端模型' }));
    expect(streamMock).toHaveBeenCalledTimes(2);
    expect(streamMock).toHaveBeenNthCalledWith(2, 101, 'cloud', expect.any(AbortSignal));
    await act(async () => {
      streams[1].push({ type: 'done', questionId: 101, explanation: '云端解析', approach: null });
      streams[1].end();
    });
  });

  it('云端不可用：显示服务端文案且不自动重试', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '云端模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'cloud', modelKey: 'cloud' },
        { type: 'error', code: 'cloud_unavailable', message: '目前云端模型不可用，请联系运营人员！' },
      );
    });
    const msg = await screen.findByText('目前云端模型不可用，请联系运营人员！');
    expect(msg.className).toContain('text-[var(--text-secondary)]');
    await act(async () => { await Promise.resolve(); });
    expect(streamMock).toHaveBeenCalledTimes(1);
  });

  it('离开页面：卸载时 abort 进行中的流', async () => {
    const { streams, signals } = captureStreams();
    const { unmount } = render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'content', delta: '生成中' },
      );
    });
    expect(await screen.findByText('生成中')).toBeInTheDocument();
    expect(signals[0].aborted).toBe(false);

    unmount();
    expect(signals[0].aborted).toBe(true);
    await act(async () => { await Promise.resolve(); });
  });

  it('空思考容忍：没有 reasoning 时不渲染思考区标题与空白块', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'content', delta: '解答正文' },
      );
    });
    expect(await screen.findByText('解答正文')).toBeInTheDocument();
    expect(screen.queryByText('思考过程（实时）')).toBeNull();
    await act(async () => {
      streams[0].push({ type: 'done', questionId: 101, explanation: '解答正文', approach: null });
      streams[0].end();
    });
  });

  it('思考过程可折叠：流式期间显示正文，点击标题收起/展开', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'reasoning', delta: '第一段思考' },
      );
    });
    expect(await screen.findByTestId('result-gen-reasoning-body')).toHaveTextContent('第一段思考');

    const toggle = screen.getByRole('button', { name: '思考过程（实时）' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('result-gen-reasoning-body')).toBeNull();
    await userEvent.click(toggle);
    expect(screen.getByTestId('result-gen-reasoning-body')).toHaveTextContent('第一段思考');

    await act(async () => {
      streams[0].push({ type: 'done', questionId: 101, explanation: '最终解析', approach: null });
      streams[0].end();
    });
  });

  it('思考过程流式增长时自动滚动到底部', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'reasoning', delta: '第一段' },
      );
    });
    const body = await screen.findByTestId('result-gen-reasoning-body');
    Object.defineProperty(body, 'scrollHeight', { value: 420, configurable: true });
    await act(async () => {
      streams[0].push({ type: 'reasoning', delta: '第二段' });
    });
    await waitFor(() => expect(body.scrollTop).toBe(420));

    await act(async () => {
      streams[0].push({ type: 'done', questionId: 101, explanation: '最终解析', approach: null });
      streams[0].end();
    });
  });

  it('流式生成中隐藏主「查看解析」按钮，避免死点击', async () => {
    const { streams } = captureStreams();
    render(
      <AnswerResultList
        questions={q}
        answers={{ '1': { isCorrect: true, method: 'exact', studentAnswer: 'A' } }}
        onClose={() => {}}
        {...prop}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '查看解析' }));
    await userEvent.click(screen.getByRole('button', { name: '本地模型' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '查看解析' })).toBeNull());
    expect(screen.queryByRole('button', { name: '收起解析' })).toBeNull();
    expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument();

    await act(async () => {
      streams[0].push(
        { type: 'meta', mode: 'local', modelKey: 'qwen' },
        { type: 'done', questionId: 101, explanation: '最终解析', approach: null },
      );
      streams[0].end();
    });
  });
});
