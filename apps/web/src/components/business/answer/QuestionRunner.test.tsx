// apps/web/src/components/business/answer/QuestionRunner.repro.test.tsx
// 复现测试：切题（上一题回退）后，之前已作答的答案应被回填，不丢失。
// 场景对应 bug 报告：专项训练/考试/错题练习时回到上一题看到作答空白。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useState } from 'react';

// vitest globals:false 下 @testing-library/react 不会自动注册 afterEach cleanup，
// 需手动清理，否则上一个用例的 DOM 泄漏到下一个用例导致选择器重复命中。
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// 上传挂起 → 由用例自己 resolve。必须可控：只有能 resolve，才能断言「上传完成后恢复可提交」，
// 否则「上传中禁用」与「残留文本禁用」两条判据互相掩盖（删掉 onUploadingChange 接线也照样绿）。
// vi.hoisted 保证它在 vi.mock 工厂（被提升到文件顶部）之前就存在。
const uploadControl = vi.hoisted(() => ({
  resolve: undefined as undefined | ((v: { fileId: number; url: string }) => void),
}));

// 必须 ...actual 透传原模块——@/analytics/tracker 也从 '@/services/api' 取命名导出，
// 整体替换会让那边的导入变 undefined。
vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    uploadFile: vi.fn(
      () =>
        new Promise<{ fileId: number; url: string }>((resolve) => {
          uploadControl.resolve = resolve;
        }),
    ),
  };
});

// jsdom 没有 URL.createObjectURL，真实压缩必然抛错（占位会立刻变「上传失败」，
// 上传中态一瞬间就结束，用例会假性通过）。让压缩直通，上传才能真的停在挂起的 uploadFile 上。
vi.mock('@/utils/image-compress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/image-compress')>();
  return { ...actual, compressImageFile: vi.fn(async (f: File) => f) };
});
import { QuestionRunner } from './QuestionRunner';
import { uploadFile } from '@/services/api';
import { clearDraft, getDraft, setDraft } from '../draft-store';
import type { Stroke } from '../draft-store';
import type { RunnerJudgeOutcome, RunnerQuestion } from './types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function makeQuestions(): RunnerQuestion[] {
  return [
    { n: '1', text: '第一题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
    { n: '2', text: '第二题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
    { n: '3', text: '第三题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
  ];
}

// 模拟真实训练页的包裹方式：带 onQuestionChange（父层 setState 追踪当前题，切题会触发
// 父层重渲染）+ hints + draftDisabled，确认这些 props 不会破坏作答回填。
// questions 必须 useMemo 稳定引用（真实页面也是 entries/session 不变就不重建）——
// 否则每次父层重渲染都生成新数组，触发 QuestionRunner 切题 effect 无限循环。
function Wrapper({ textAnswer = false }: { textAnswer?: boolean }) {
  const [, force] = useState(0);
  const questions = useMemo(() => {
    const qs = makeQuestions();
    if (textAnswer) {
      qs[0] = { n: '1', text: '第一题题干', type: 'short_answer' };
    }
    return qs;
  }, [textAnswer]);
  return (
    <QuestionRunner
      questions={questions}
      subjectId={1}
      draftKeyPrefix="repro"
      variant="embedded"
      draftDisabled
      enableHint
      hints={{}}
      onRequestHint={async () => 'hint'}
      headerActions={() => null}
      onQuestionChange={() => force((x) => x + 1)}
      onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
      onFinish={async () => {}}
    />
  );
}

async function renderRunner(opts?: { textAnswer?: boolean }) {
  const user = userEvent.setup();
  render(<Wrapper {...opts} />);
  return { user };
}

function optionRadio(needle: string): HTMLElement | undefined {
  return screen.getAllByRole('radio').find((r) => r.textContent?.includes(needle));
}

// 考试续考/刷新恢复：后端已答文本经 initialAnswers 在挂载时回填，直接点「上一题」也能看到
function renderWithInitialAnswers(initialAnswers: Record<string, string>) {
  const user = userEvent.setup();
  const questions = makeQuestions();
  render(
    <QuestionRunner
      questions={questions}
      subjectId={1}
      draftKeyPrefix="resume"
      variant="embedded"
      initialAnswers={initialAnswers}
      onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
      onFinish={async () => {}}
    />,
  );
  return { user };
}

describe('QuestionRunner 回看上一题保留作答（bug 复现）', () => {
  it('选择题：答第1题并提交后，点「上一题」应恢复已选选项', async () => {
    const { user } = await renderRunner();

    // 初始在第 1 题
    expect(screen.getByText('第一题题干')).toBeInTheDocument();

    // 点选选项 A
    await user.click(optionRadio('选项A') as HTMLElement);
    // 提交 -> 切到第 2 题
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('第二题题干')).toBeInTheDocument();

    // 点「上一题」回第 1 题
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一题题干')).toBeInTheDocument();

    // 第 1 题的作答应恢复为 A（radio aria-checked）
    expect(optionRadio('选项A')).toHaveAttribute('aria-checked', 'true');
    expect(optionRadio('选项B')).toHaveAttribute('aria-checked', 'false');
  });

  it('选择题：连续答两题后再回退，各题答案按题分别保留', async () => {
    const { user } = await renderRunner();

    // 第 1 题答 A 提交
    await user.click(optionRadio('选项A') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('第二题题干');

    // 第 2 题答 B 提交
    await user.click(optionRadio('选项B') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('第三题题干');

    // 回退到第 2 题：应恢复 B
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第二题题干')).toBeInTheDocument();
    expect(optionRadio('选项B')).toHaveAttribute('aria-checked', 'true');

    // 再回退到第 1 题：应恢复 A
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一题题干')).toBeInTheDocument();
    expect(optionRadio('选项A')).toHaveAttribute('aria-checked', 'true');
  });

  it('三道题答完前两题后回看，提交按钮在未改答案时只翻页返回未答题（不重判）', async () => {
    const { user } = await renderRunner();

    await user.click(optionRadio('选项A') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('第二题题干');

    await user.click(optionRadio('选项B') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('第三题题干');

    // 翻回第二题、再翻回第一题查看原作答。
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第二题题干')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一题题干')).toBeInTheDocument();

    // 已提交且答案未改：点提交按钮只翻页，不重复判题。
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(screen.getByText('第二题题干')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(screen.getByText('第三题题干')).toBeInTheDocument();
  });

  it('文本作答（LaTeX 输入框）：答完提交再回退，应恢复已填内容', async () => {
    const { user } = await renderRunner({ textAnswer: true });

    const input = () => screen.getByPlaceholderText(/在此用 LaTeX 作答/) as HTMLTextAreaElement;
    await user.type(input(), 'x^2+1');
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('第二题题干');
    // 切走后不应再渲染第 1 题输入框
    expect(screen.queryByPlaceholderText(/在此用 LaTeX 作答/)).toBeNull();

    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一题题干')).toBeInTheDocument();
    expect(input().value).toBe('x^2+1');
  });

  it('续考恢复：initialAnswers 在第 1 题直接回填已选 B，切走再回退仍保留', async () => {
    const { user } = renderWithInitialAnswers({ '1': 'B' });

    // 挂载即在第 1 题：B 应为 checked（后端已答文本回填）
    expect(screen.getByText('第一题题干')).toBeInTheDocument();
    expect(optionRadio('选项B')).toHaveAttribute('aria-checked', 'true');

    // 提交 -> 第 2 题
    await user.click(screen.getByRole('button', { name: '提交' }));
    await screen.findByText('第二题题干');

    // 回退到第 1 题：B 仍选中
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(optionRadio('选项B')).toHaveAttribute('aria-checked', 'true');
  });

  // ── 左输入区 → 右预览区的比例滚动跟随（2026-09-22 bug：两侧独立滚动完全脱节）──
  // jsdom 无布局：用实例属性覆写滚动几何（左 250/500 = 0.5 → 右 0.5 × 600 = 300）
  it('文本作答：输入区滚动后预览区按比例跟随', async () => {
    await renderRunner({ textAnswer: true });

    const ta = screen.getByPlaceholderText(/在此用 LaTeX 作答/) as HTMLTextAreaElement;
    const preview = screen.getByTestId('latex-preview-scroll');
    const mock = (el: HTMLElement, geo: { scrollTop: number; scrollHeight: number; clientHeight: number }) => {
      let top = geo.scrollTop;
      Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => { top = v; }, configurable: true });
      Object.defineProperty(el, 'scrollHeight', { get: () => geo.scrollHeight, configurable: true });
      Object.defineProperty(el, 'clientHeight', { get: () => geo.clientHeight, configurable: true });
      return { get scrollTop() { return top; } };
    };
    mock(ta, { scrollTop: 250, scrollHeight: 800, clientHeight: 300 });
    const pgeo = mock(preview, { scrollTop: 0, scrollHeight: 1000, clientHeight: 400 });

    fireEvent.scroll(ta);

    expect(pgeo.scrollTop).toBe(300);
  });
});


// 主观题同步提交 + 强制自评（self_assess 模式）：提交后判题即时返回 needsSelfAssessment，
// 进入自评视图（参考答案+解析+我做对了/我做错了），必须自评后才放行。
// 题目数组用模块级常量（真实页面 entries/session 不变即引用稳定，等价 useMemo）。
const SA_PROOF_QUESTIONS: RunnerQuestion[] = [
  { n: '1', text: '证明题题干', type: 'proof' },
  { n: '2', text: '第二题题干', type: 'proof' },
];

const SA_SHORT_QUESTIONS: RunnerQuestion[] = [
  { n: '1', text: '解答题题干', type: 'short_answer' },
];

describe('Cmd/Ctrl+Enter 提交快捷键', () => {
  function renderShortcut(initial = '') {
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' }));
    const questions: RunnerQuestion[] = [
      { n: '1', text: '第一题题干', type: 'short_answer' },
      { n: '2', text: '第二题题干', type: 'short_answer' },
    ];
    render(
      <QuestionRunner
        questions={questions}
        subjectId={1}
        draftKeyPrefix="shortcut"
        variant="embedded"
        draftDisabled
        onSubmit={onSubmit}
        onFinish={vi.fn()}
      />,
    );
    const ta = screen.getByPlaceholderText(/在此用 LaTeX 作答/) as HTMLTextAreaElement;
    if (initial) fireEvent.change(ta, { target: { value: initial } });
    return { onSubmit, ta };
  }

  it('Cmd+Enter / Ctrl+Enter 与点提交等效：提交当前题并切下一题', async () => {
    const { onSubmit, ta } = renderShortcut('x^2');
    fireEvent.keyDown(ta, { key: 'Enter', metaKey: true });
    expect(await screen.findByText('第二题题干')).toBeInTheDocument();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ n: '1' }), 'x^2');

    const nextTa = screen.getByPlaceholderText(/在此用 LaTeX 作答/) as HTMLTextAreaElement;
    fireEvent.change(nextTa, { target: { value: 'y' } });
    fireEvent.keyDown(nextTa, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
  });

  it('空答案或无修饰键的 Enter 不提交', () => {
    const { onSubmit, ta } = renderShortcut();
    fireEvent.keyDown(ta, { key: 'Enter', metaKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(ta, { target: { value: 'x' } });
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('主观题自评（self_assess 模式）', () => {
  it('提交后进入自评视图，点「我做对了」才放行下一题', async () => {
    const user = userEvent.setup();
    const onSelfAssess = vi.fn(async () => {});
    render(
      <QuestionRunner
        questions={SA_PROOF_QUESTIONS}
        subjectId={1}
        draftKeyPrefix="sa"
        variant="embedded"
        draftDisabled
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({
          isCorrect: null, method: 'self_assess', needsSelfAssessment: true,
          referenceAnswer: '参考证明过程', explanation: '解析内容',
        })}
        onSelfAssess={onSelfAssess}
        onFinish={() => {}}
      />,
    );
    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByTitle('提交'));
    // 自评视图出现：先看到自己写的作答，再对照参考答案 + 自评按钮，未自评前不放行下一题
    expect(await screen.findByText('参考证明过程')).toBeTruthy();
    expect(screen.getByText('你的作答')).toBeTruthy();
    expect(within(screen.getByTestId('self-assess-my-answer')).getByText('我的证明')).toBeTruthy();
    expect(screen.queryByText('第二题题干')).toBeNull();
    await user.click(screen.getByRole('button', { name: '我做对了' }));
    expect(onSelfAssess).toHaveBeenCalledWith(
      expect.objectContaining({ n: '1' }),
      'correct',
      expect.objectContaining({ studentAnswer: '我的证明' }),
    );
    expect(await screen.findByText('第二题题干')).toBeTruthy();
  });

  it('deferSelfAssess：判题返回的 analysis 写入结果记录', async () => {
    const onFinish = vi.fn();
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '证明题', type: 'short_answer' }]}
        subjectId={1}
        draftKeyPrefix="analysis-test"
        variant="embedded"
        deferSelfAssess
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({
          isCorrect: false, method: 'ai', errorType: 'logic', analysis: '第(2)问漏了全等条件',
        })}
        onFinish={onFinish}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '我的证明' } });
    fireEvent.click(screen.getByRole('button', { name: /提交/ }));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    const results = onFinish.mock.calls[0][0];
    expect(results['1']).toMatchObject({
      isCorrect: false, method: 'ai', errorType: 'logic', analysis: '第(2)问漏了全等条件',
    });
  });

  it('deferSelfAssess：needsSelfAssessment 仍立即下一题，记录待自评', async () => {
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '参考答案',
    }));
    const onFinish = vi.fn();
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '第一题', type: 'short_answer' }, { n: '2', text: '第二题', type: 'short_answer' }]}
        subjectId={1}
        draftKeyPrefix="test"
        variant="embedded"
        deferSelfAssess
        onSubmit={onSubmit}
        onFinish={onFinish}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '我的答案' } });
    fireEvent.click(screen.getByRole('button', { name: /提交/ }));
    expect(await screen.findByText('第二题')).toBeTruthy();
    expect(screen.queryByText('对照参考答案，自评这道题')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '我的答案2' } });
    fireEvent.click(screen.getByRole('button', { name: /提交/ }));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
    const results = onFinish.mock.calls[0][0];
    expect(results['1'].needsSelfAssess).toBe(true);
    expect(results['1'].method).toBe('self_assess');
  });

  it('未提供 onSelfAssess 也强制选择（自评不落库但不可跳过）', async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    render(
      <QuestionRunner
        questions={SA_SHORT_QUESTIONS}
        subjectId={1}
        draftKeyPrefix="sa2"
        variant="embedded"
        draftDisabled
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({
          isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: 'x=1',
        })}
        onFinish={onFinish}
      />,
    );
    await user.type(screen.getByRole('textbox'), '解答');
    await user.click(screen.getByTitle('提交'));
    // 进入自评视图；参考答案是裸 LaTeX（x=1）→ 自动补 $ 后走 KaTeX；
    // 不做选择时 onFinish 不触发
    expect(await screen.findByRole('button', { name: '我做错了' })).toBeTruthy();
    expect(document.querySelectorAll('.katex').length).toBeGreaterThan(0);
    expect(onFinish).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '我做错了' }));
    await waitFor(() => {
      expect(onFinish).toHaveBeenCalledWith(
        expect.objectContaining({ '1': expect.objectContaining({ isCorrect: false, method: 'self_assess' }) }),
      );
    });
  });
});

const SA_FILL_QUESTIONS: RunnerQuestion[] = [
  { n: '1', text: '化学填空题干', type: 'fill_blank' },
];

describe('内联自评闸门按学科开放（闸门③）', () => {
  it('化学填空返回 needsSelfAssessment 时进入自评视图', async () => {
    const user = userEvent.setup();
    const onSelfAssess = vi.fn(async () => {});
    render(
      <QuestionRunner
        questions={SA_FILL_QUESTIONS}
        subjectId={5}
        draftKeyPrefix="chem"
        variant="embedded"
        draftDisabled
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({
          isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: 'CO2',
        })}
        onSelfAssess={onSelfAssess}
        onFinish={() => {}}
      />,
    );
    await user.type(screen.getByRole('textbox'), 'CO2');
    await user.click(screen.getByTitle('提交'));
    // 「我的作答」与「参考答案」各一处 CO2：按容器取，避免全页重复文本
    const mine = await screen.findByTestId('self-assess-my-answer');
    expect(within(mine).getByText('CO2')).toBeTruthy();
    expect(screen.getByText('参考答案')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '我做对了' }));
    expect(onSelfAssess).toHaveBeenCalledTimes(1);
  });

  it('数学填空保持 fire-and-forget：不弹自评、直接记结果', async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '数学填空题干', type: 'fill_blank' }]}
        subjectId={1}
        draftKeyPrefix="math"
        variant="embedded"
        draftDisabled
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={onFinish}
      />,
    );
    await user.type(screen.getByRole('textbox'), '2/3');
    await user.click(screen.getByTitle('提交'));
    await waitFor(() => expect(onFinish).toHaveBeenCalled());
  });
});

describe('考试阻塞提交', () => {
  const questions: RunnerQuestion[] = [
    { n: '1', text: '第一题题干', type: 'choice', options: [
      { label: 'A', text: '选项A' },
      { label: 'B', text: '选项B' },
    ] },
    { n: '2', text: '第二题题干', type: 'choice', options: [
      { label: 'A', text: '选项A' },
      { label: 'B', text: '选项B' },
    ] },
  ];

  it('考试提交失败时停留本题、保留答案并提示，重试成功后才进入下一题', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn()
      .mockRejectedValueOnce(new Error('网络不可用'))
      .mockResolvedValueOnce({ isCorrect: true, method: 'exact' });

    render(
      <QuestionRunner
        questions={questions}
        subjectId={4}
        draftKeyPrefix="exam-blocking"
        variant="embedded"
        draftDisabled
        showResultFeedback={false}
        blockingSubmit
        onSubmit={onSubmit}
        onFinish={() => {}}
      />,
    );

    await user.click(optionRadio('选项A') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('答案保存失败');
    expect(screen.getByText('第一题题干')).toBeInTheDocument();
    expect(screen.queryByText('第二题题干')).toBeNull();
    expect(optionRadio('选项A')).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('第二题题干')).toBeInTheDocument();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('只等待保存确认：请求未返回时保留当前题，不进入全屏“正在提交”', async () => {
    const user = userEvent.setup();
    const saved = deferred<RunnerJudgeOutcome>();
    render(
      <QuestionRunner
        questions={questions}
        subjectId={4}
        draftKeyPrefix="exam-save-only"
        variant="embedded"
        draftDisabled
        showResultFeedback={false}
        blockingSubmit
        onSubmit={vi.fn().mockReturnValue(saved.promise)}
        onFinish={() => {}}
      />,
    );

    await user.click(optionRadio('选项A') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(screen.getByText('第一题题干')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提交' })).toBeDisabled();
    expect(screen.queryByText('正在提交，请稍候…')).toBeNull();

    await act(async () => { saved.resolve({ isCorrect: true, method: 'exact' }); });
    expect(await screen.findByText('第二题题干')).toBeInTheDocument();
  });

  it('保存确认期间锁定文本输入，避免成功后切题吞掉追加快捷输入', async () => {
    const user = userEvent.setup();
    const saved = deferred<RunnerJudgeOutcome>();
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '填空第一题', type: 'fill_blank' }, { n: '2', text: '填空第二题', type: 'fill_blank' }]}
        subjectId={4}
        draftKeyPrefix="exam-save-lock"
        variant="embedded"
        draftDisabled
        showResultFeedback={false}
        blockingSubmit
        onSubmit={vi.fn().mockReturnValue(saved.promise)}
        onFinish={() => {}}
      />,
    );

    await user.type(screen.getAllByRole('textbox')[0], 'x=1');
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(screen.getAllByRole('textbox')[0]).toBeDisabled();

    await act(async () => { saved.resolve({ isCorrect: true, method: 'exact' }); });
    expect(await screen.findByText('填空第二题')).toBeInTheDocument();
  });

  it('保存确认期间锁定上一题导航，防止响应回来时从旧位置触发切题', async () => {
    const user = userEvent.setup();
    const saved = deferred<RunnerJudgeOutcome>();
    render(
      <QuestionRunner
        questions={questions}
        subjectId={4}
        draftKeyPrefix="exam-save-nav"
        variant="embedded"
        draftDisabled
        showResultFeedback={false}
        blockingSubmit
        startIndex={1}
        onSubmit={vi.fn().mockReturnValue(saved.promise)}
        onFinish={() => {}}
      />,
    );

    await user.click(optionRadio('选项A') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(screen.getByRole('button', { name: /上一题/ })).toBeDisabled();

    await act(async () => { saved.resolve({ isCorrect: true, method: 'exact' }); });
  });

  it('最后一题保存后进入交卷态，不再显示逐题“正在提交”', async () => {
    const user = userEvent.setup();
    render(
      <QuestionRunner
        questions={[questions[0]]}
        subjectId={4}
        draftKeyPrefix="exam-final-persist"
        variant="embedded"
        draftDisabled
        showResultFeedback={false}
        blockingSubmit
        onSubmit={vi.fn().mockResolvedValue({ isCorrect: true, method: 'exact' })}
        onFinish={() => {}}
      />,
    );

    await user.click(optionRadio('选项A') as HTMLElement);
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('正在交卷，请稍候…')).toBeInTheDocument();
    expect(screen.queryByText('正在提交，请稍候…')).toBeNull();
  });
});

describe('QuestionRunner 材料渲染（语文阅读/文段题）', () => {
  it('material_text 非空时题干下方渲染材料块（含图片走 resolveAsset），无 material 不渲染', () => {
    const withMaterial: RunnerQuestion[] = [{
      n: '1',
      text: '根据材料回答',
      type: 'choice',
      options: [{ label: 'A', text: '选项A' }],
      material: '## 材料一\n\n这是阅读材料\n\n![图1](chinese/paper/fig1.png)',
    }];
    const { unmount } = render(
      <QuestionRunner
        questions={withMaterial}
        subjectId={2}
        draftKeyPrefix="mat"
        variant="embedded"
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={async () => {}}
      />,
    );

    const block = screen.getByTestId('question-material-text');
    expect(block.textContent).toContain('这是阅读材料');
    expect(block.querySelector('img')?.getAttribute('src')).toContain('/assets/chinese/paper/fig1.png');
    // 材料块是 Markdown 正文容器：必须挂 md-prose，恢复被 Tailwind preflight
    // 重置掉的一/二级标题字号与字重（2026-11-07 用户报告「## 标题」像普通正文）。
    expect(block.className).toContain('md-prose');
    expect(block.querySelector('h2')?.textContent).toBe('材料一');
    unmount();

    render(
      <QuestionRunner
        questions={[{ n: '1', text: '纯题面', type: 'choice', options: [{ label: 'A', text: '选项A' }] }]}
        subjectId={1}
        draftKeyPrefix="mat2"
        variant="embedded"
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={async () => {}}
      />,
    );
    expect(screen.queryByTestId('question-material-text')).toBeNull();
    expect(screen.queryByTestId('question-material')).toBeNull();
  });

  it('材料里单个换行按自然段拆分（管线一行一段，不能挤成一段）', () => {
    render(
      <QuestionRunner
        questions={[{
          n: '20',
          text: '根据材料回答',
          type: 'choice',
          options: [{ label: 'A', text: '选项A' }],
          material: '## 只此眉山\n①高铁一路向西。\n②眉山越来越近。\n③次日一早。',
        }]}
        subjectId={2}
        draftKeyPrefix="mat-paragraphs"
        variant="embedded"
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={async () => {}}
      />,
    );
    const block = screen.getByTestId('question-material-text');
    expect([...block.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      '①高铁一路向西。',
      '②眉山越来越近。',
      '③次日一早。',
    ]);
  });

  it('题干里的单个换行保留为换行（与教研试卷详情同口径，不把题干和问题挤成一行）', () => {
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '阅读下面材料，完成题目。\n（1）请概括主要内容。', type: 'short_answer' }]}
        subjectId={2}
        draftKeyPrefix="stem-breaks"
        variant="embedded"
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={async () => {}}
      />,
    );
    const stem = screen.getByTestId('question-stem-content');
    expect(stem.querySelector('br')).not.toBeNull();
    expect(stem.textContent).toBe('阅读下面材料，完成题目。\n（1）请概括主要内容。');
  });

  it('文章在题干上方、题中素材在题干下方（用户 2026-11-21 固定规则）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => '## 醉翁亭记' }));
    render(
      <QuestionRunner
        questions={[{
          n: '14',
          text: '苏舜钦在沧浪亭中……',
          type: 'short_answer',
          materialUrl: 'materials/chinese/a/content.md',
          material: '联系《醉翁亭记》及下面材料……\n\n注：①罪废：因获罪被罢官',
        }]}
        subjectId={2}
        draftKeyPrefix="material-doc"
        variant="embedded"
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={async () => {}}
      />,
    );
    const doc = await screen.findByTestId('question-material');
    await waitFor(() => expect(doc.textContent).toContain('醉翁亭记'));
    expect(screen.getByTestId('question-material-text').textContent).toContain('注：①罪废');
    // DOM 顺序必须是：文章 → 题干 → 题中素材
    const stemText = screen.getByTestId('question-stem').textContent ?? '';
    expect(stemText.indexOf('醉翁亭记')).toBeLessThan(stemText.indexOf('苏舜钦在沧浪亭中'));
    expect(stemText.indexOf('苏舜钦在沧浪亭中')).toBeLessThan(stemText.indexOf('注：①罪废'));
  });
});

describe('QuestionRunner 题面高度比例（非理科 2/3 / 理科 1/3）', () => {
  function renderQ(subjectId: number, q: RunnerQuestion) {
    return render(
      <QuestionRunner
        questions={[q]}
        subjectId={subjectId}
        draftKeyPrefix={`stem-ratio-${subjectId}`}
        variant="embedded"
        draftDisabled
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={async () => {}}
      />,
    );
  }
  const textQ: RunnerQuestion = { n: '1', text: '长文段题干', type: 'short_answer' };
  const choiceQ: RunnerQuestion = { n: '1', text: '选择题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }] };

  it('语文/英语（非理科）：题干上限 66.67%，作答区无理科保底', () => {
    for (const id of [2, 3]) {
      const { unmount } = renderQ(id, textQ);
      expect(screen.getByTestId('question-stem').className).toContain('max-h-[66.67%]');
      expect(screen.getByTestId('question-stem').className).not.toContain('max-h-[33%]');
      expect(screen.getByTestId('question-answer').className).not.toContain('min-h-[140px]');
      unmount();
    }
  });

  it('数学/物理/化学（理科）：题干上限 1/3，作答区保留 140px 保底', () => {
    for (const id of [1, 4, 5]) {
      const { unmount } = renderQ(id, textQ);
      expect(screen.getByTestId('question-stem').className).toContain('max-h-[33%]');
      expect(screen.getByTestId('question-answer').className).toContain('min-h-[140px]');
      unmount();
    }
  });

  it('选择题：语文仍是 66.67%，理科维持 60%（选项区可压缩）', () => {
    const { unmount } = renderQ(2, choiceQ);
    expect(screen.getByTestId('question-stem').className).toContain('max-h-[66.67%]');
    unmount();

    renderQ(1, choiceQ);
    expect(screen.getByTestId('question-stem').className).toContain('max-h-[60%]');
    expect(screen.getByTestId('question-answer').className).not.toContain('min-h-[140px]');
  });

  it('阅读材料：非理科去掉 38vh 独立上限（交给题干区统一滚动），理科保留', () => {
    const withMaterial: RunnerQuestion = { ...choiceQ, material: '## 材料一\n\n这是阅读材料' };

    const { unmount } = renderQ(2, withMaterial);
    const chineseMaterial = screen.getByTestId('question-material-text');
    expect(chineseMaterial.className).not.toContain('max-h-[38vh]');
    expect(chineseMaterial.className).not.toContain('overflow-y-auto');
    unmount();

    renderQ(1, withMaterial);
    expect(screen.getByTestId('question-material-text').className).toContain('max-h-[38vh]');
  });
});

describe('QuestionRunner 题干高度拖拽（文本作答题）', () => {
  beforeEach(() => {
    // jsdom 未实现指针捕获
    Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => {}, configurable: true });
    Object.defineProperty(Element.prototype, 'releasePointerCapture', { value: () => {}, configurable: true });
  });

  function renderQ(subjectId: number, q: RunnerQuestion) {
    render(
      <QuestionRunner
        questions={[q]}
        subjectId={subjectId}
        draftKeyPrefix={`stem-drag-${subjectId}`}
        variant="embedded"
        draftDisabled
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={async () => {}}
      />,
    );
  }

  function setRects(stem: HTMLElement, answer: HTMLElement, stemH: number, answerH: number) {
    const rect = (height: number) => () => ({
      width: 600, height, top: 0, left: 0, right: 600, bottom: height, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
    stem.getBoundingClientRect = rect(stemH);
    answer.getBoundingClientRect = rect(answerH);
  }

  function dragY(separator: Element, fromY: number, toY: number) {
    fireEvent.pointerDown(separator, { pointerId: 1, pointerType: 'mouse', button: 0, clientY: fromY });
    fireEvent.pointerMove(separator, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientY: toY });
    fireEvent.pointerUp(separator, { pointerId: 1, pointerType: 'mouse', clientY: toY });
  }

  it('所有文本作答题显示分隔条；选择题不显示', () => {
    for (const type of ['short_answer', 'fill_blank', 'proof', 'calculation']) {
      const { unmount } = render(
        <QuestionRunner
          questions={[{ n: '1', text: '题干', type }]}
          subjectId={1}
          draftKeyPrefix={`stem-drag-${type}`}
          variant="embedded"
          draftDisabled
          onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
          onFinish={async () => {}}
        />,
      );
      expect(screen.getByRole('separator', { name: /调整题干高度/ })).toBeTruthy();
      unmount();
    }
    renderQ(1, { n: '1', text: '选择题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }] });
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('上下拖拽实时改题干高度，并夹紧在最小题干与作答区保底之间', () => {
    renderQ(2, { n: '1', text: '长文段题干', type: 'short_answer' });
    const stem = screen.getByTestId('question-stem');
    const answer = screen.getByTestId('question-answer');
    const separator = screen.getByRole('separator', { name: /调整题干高度/ });
    setRects(stem, answer, 200, 400);

    fireEvent.pointerDown(separator, { pointerId: 1, pointerType: 'mouse', button: 0, clientY: 300 });
    fireEvent.pointerMove(separator, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientY: 400 });
    expect(stem.style.height).toBe('300px');
    expect(stem.className).not.toContain('max-h-[66.67%]');

    // 非理科作答区保底 80：上限 = 200 + 400 - 80 = 520
    fireEvent.pointerMove(separator, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientY: 1300 });
    expect(stem.style.height).toBe('520px');

    fireEvent.pointerMove(separator, { pointerId: 1, pointerType: 'mouse', buttons: 1, clientY: -800 });
    expect(stem.style.height).toBe('72px');
    fireEvent.pointerUp(separator, { pointerId: 1, pointerType: 'mouse', clientY: -800 });
  });

  it('理科作答区 140px 保底同样限制题干最大高度', () => {
    renderQ(1, { n: '1', text: '解答题题干', type: 'short_answer' });
    const stem = screen.getByTestId('question-stem');
    const answer = screen.getByTestId('question-answer');
    const separator = screen.getByRole('separator', { name: /调整题干高度/ });
    setRects(stem, answer, 200, 300);

    // 上限 = 200 + 300 - 140 = 360
    dragY(separator, 300, 900);
    expect(stem.style.height).toBe('360px');
  });

  it('双击分隔条恢复学科默认比例', () => {
    renderQ(2, { n: '1', text: '长文段题干', type: 'short_answer' });
    const stem = screen.getByTestId('question-stem');
    const answer = screen.getByTestId('question-answer');
    const separator = screen.getByRole('separator', { name: /调整题干高度/ });
    setRects(stem, answer, 200, 400);

    dragY(separator, 300, 400);
    expect(stem.style.height).toBe('300px');

    fireEvent.doubleClick(separator);
    expect(stem.style.height).toBe('');
    expect(stem.className).toContain('max-h-[66.67%]');
  });
});

describe('QuestionRunner 材料位置（materialPosition）', () => {
  it('before：材料渲染在题干上方；默认在题干下方', () => {
    const before: RunnerQuestion[] = [{
      n: '26(1)', text: '(1) 结合材料', type: 'short_answer',
      material: '活动一材料', materialPosition: 'before',
    }];
    const { unmount } = render(
      <QuestionRunner questions={before} subjectId={5} draftKeyPrefix="before"
        variant="embedded" onSubmit={async () => ({ isCorrect: null, method: 'self_assess' })}
        onFinish={async () => {}} />,
    );
    const stemText = screen.getByTestId('question-stem').textContent ?? '';
    expect(stemText.indexOf('活动一材料')).toBeLessThan(stemText.indexOf('(1) 结合材料'));
    unmount();

    const after: RunnerQuestion[] = [{
      n: '1', text: '题面', type: 'short_answer', material: '题中素材',
    }];
    render(
      <QuestionRunner questions={after} subjectId={2} draftKeyPrefix="after"
        variant="embedded" onSubmit={async () => ({ isCorrect: null, method: 'self_assess' })}
        onFinish={async () => {}} />,
    );
    const stemText2 = screen.getByTestId('question-stem').textContent ?? '';
    expect(stemText2.indexOf('题面')).toBeLessThan(stemText2.indexOf('题中素材'));
  });
});

describe('QuestionRunner 文本作答形态（2026-10-28：理科两栏 / 文字学科单栏）', () => {
  const textQ: RunnerQuestion[] = [{ n: '1', text: '请谈谈你的理解', type: 'short_answer' }];

  function renderText(
    subjectId: number,
    answerInput?: 'latex' | 'plain',
    onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: null, method: 'self_assess', needsSelfAssessment: true })),
  ) {
    render(
      <QuestionRunner
        questions={textQ}
        subjectId={subjectId}
        answerInput={answerInput}
        draftKeyPrefix="input-mode"
        variant="embedded"
        draftDisabled
        onSubmit={onSubmit}
        onFinish={async () => {}}
      />,
    );
    return { onSubmit };
  }

  it('语文（subjectId=2）：整宽纯文本，不渲染「预览/草稿」右栏与 LaTeX 输入提示', () => {
    renderText(2);
    expect(screen.getByLabelText('作答区')).toBeTruthy();
    expect(screen.getByPlaceholderText('请在此作答')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '预览' })).toBeNull();
    expect(screen.queryByRole('button', { name: '草稿' })).toBeNull();
    expect(screen.queryByPlaceholderText(/LaTeX/)).toBeNull();
  });

  it('英语（subjectId=3）同样走单栏纯文本', () => {
    renderText(3);
    expect(screen.getByLabelText('作答区')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '预览' })).toBeNull();
  });

  it('数学/物理/化学仍保留左输入 + 右预览两栏', () => {
    for (const id of [1, 4, 5]) {
      const { unmount } = render(
        <QuestionRunner
          questions={textQ}
          subjectId={id}
          draftKeyPrefix={`input-mode-${id}`}
          variant="embedded"
          draftDisabled
          onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
          onFinish={async () => {}}
        />,
      );
      // draftDisabled 下右栏是纯预览（无 tab 按钮），用 LaTeX 输入提示区分两栏形态
      expect(screen.getByPlaceholderText(/LaTeX/)).toBeTruthy();
      expect(screen.queryByLabelText('作答区')).toBeNull();
      unmount();
    }
  });

  it('显式 answerInput="latex" 可覆盖学科默认（参数优先）', () => {
    renderText(2, 'latex');
    expect(screen.getByPlaceholderText(/LaTeX/)).toBeTruthy();
    expect(screen.queryByLabelText('作答区')).toBeNull();
  });

  it('纯文本作答会原样提交给 onSubmit', async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderText(2);
    await user.type(screen.getByLabelText('作答区'), '写出了自己的理解');
    // 单人题：提交按钮在底部（aria-label=提交）
    await user.click(screen.getByRole('button', { name: '提交' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ n: '1' }),
      '写出了自己的理解',
    ));
  });
});


describe('题面图注', () => {
  it('图片后紧跟的短说明渲染为 figcaption（不是正文段落）', () => {
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '如图 1 所示\n![](questions/physics/x/1/stem_01.jpg)\n图1', type: 'choice',
                      options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }] }]}
        subjectId={4}
        draftKeyPrefix="cap"
        variant="embedded"
        draftDisabled
        onSubmit={async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' })}
        onFinish={() => {}}
      />,
    );
    const cap = screen.getByText('图1');
    expect(cap.tagName).toBe('FIGCAPTION');
  });
});


describe('多选题（multi_choice）', () => {
  it('可以同时选中多项，提交时答案按字母序拼成 "AC"', async () => {
    const user = userEvent.setup();
    const submitted: string[] = [];
    render(
      <QuestionRunner
        questions={[{
          n: '16', text: '多选：下列说法正确的是', type: 'multi_choice',
          options: [
            { label: 'A', text: '说法甲' },
            { label: 'B', text: '说法乙' },
            { label: 'C', text: '说法丙' },
            { label: 'D', text: '说法丁' },
          ],
        }]}
        subjectId={4}
        draftKeyPrefix="multi"
        variant="embedded"
        onSubmit={async (_q, answer) => { submitted.push(answer); return { isCorrect: true, method: 'exact' }; }}
        onFinish={async () => {}}
      />,
    );

    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(4);
    await user.click(boxes[0]);
    await user.click(boxes[2]);

    expect(boxes[0]).toHaveAttribute('aria-checked', 'true');
    expect(boxes[2]).toHaveAttribute('aria-checked', 'true');
    expect(boxes[1]).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(submitted).toEqual(['AC']);
  });
});


describe('题号后面的题型标签', () => {
  const base = {
    subjectId: 4, draftKeyPrefix: 'type-label', variant: 'embedded' as const,
    onSubmit: async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' }),
    onFinish: async () => {},
  };

  it('多选题标「多选」', () => {
    render(<QuestionRunner {...base} questions={[{ n: '16', text: '题干', type: 'multi_choice',
      options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }] }]} />);
    expect(screen.getByTestId('question-type')).toHaveTextContent('（多选）');
  });

  it('单选题标「单选」', () => {
    render(<QuestionRunner {...base} questions={[{ n: '1', text: '题干', type: 'choice',
      options: [{ label: 'A', text: '甲' }] }]} />);
    expect(screen.getByTestId('question-type')).toHaveTextContent('（单选）');
  });

  it('简答题标「简答」', () => {
    render(<QuestionRunner {...base} questions={[{ n: '22', text: '题干', type: 'short_answer' }]} />);
    expect(screen.getByTestId('question-type')).toHaveTextContent('（简答）');
  });

  it('数学四类综合题标对应中文名', () => {
    const cases: Array<[string, string]> = [
      ['geometry_synthesis', '（几综）'],
      ['algebra_synthesis', '（代综）'],
      ['new_definition', '（新定义）'],
      ['circle_synthesis', '（圆综）'],
    ];
    for (const [type, expected] of cases) {
      const { unmount } = render(
        <QuestionRunner {...base} questions={[{ n: '27', text: '题干', type }]} />,
      );
      expect(screen.getByTestId('question-type')).toHaveTextContent(expected);
      unmount();
    }
  });
});

// 往作答框里贴一张 png：jsdom 无剪贴板，只能手工挂 clipboardData
function pasteImage(ta: HTMLTextAreaElement) {
  const evt = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData?: unknown };
  Object.defineProperty(evt, 'clipboardData', {
    value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => new File(['x'], 'a.png', { type: 'image/png' }) }] },
  });
  fireEvent(ta, evt);
}

const submitBtn = () => screen.getByRole('button', { name: '提交' }) as HTMLButtonElement;

// 作答图相关用例的公共 props（两个 describe 共用：上传中禁提交 / 迟到结果归属）
const imageRunnerProps = {
  subjectId: 1,
  draftKeyPrefix: 'img',
  variant: 'embedded' as const,
  draftDisabled: true,
  hints: {},
  onRequestHint: async () => 'hint',
  headerActions: () => null,
  onQuestionChange: () => {},
  onSubmit: async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: null, method: 'self_assess' }),
  onFinish: async () => {},
};

describe('作答图上传中禁提交（防占位文本落库）', () => {

  // 每个用例都从「上传未发起」开始：不清掉上个用例遗留的 resolve 的话，
  // 用例里 resolve 的是上一个 render 的 promise，断言会假性通过。
  beforeEach(() => {
    uploadControl.resolve = undefined;
    vi.mocked(uploadFile).mockClear();
  });

  it('作答图上传中：提交按钮禁用，上传完成恢复（防占位文本落库）', async () => {
    const questions = [{ n: '1', text: '电路图题', type: 'short_answer' }];
    render(
      <QuestionRunner
        questions={questions}
        answerInput="latex"
        {...imageRunnerProps}
      />,
    );
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;

    pasteImage(ta);

    // 先证明真的进了上传流程（占位已插入 + 上传真的发起）——否则下面的「禁用」可以被
    // hasPendingUpload 的文本兜底单独解释掉，测不出 onUploadingChange 有没有接线。
    await waitFor(() => expect(ta.value).toContain('上传中…'));
    expect(vi.mocked(uploadFile)).toHaveBeenCalledTimes(1);
    expect(submitBtn().disabled).toBe(true);
    // 上传态专属文案：文本兜底态写的是「有图片未上传完成…」，两者不会撞
    expect(submitBtn().title).toBe('图片上传中');

    await act(async () => {
      uploadControl.resolve!({ fileId: 1, url: '/uploads/a/b.png' });
    });

    // 占位被真实图片替换 → 上传态结束，恢复可提交（这条才证明「恢复」）
    await waitFor(() => expect(ta.value).toContain('![图1]'));
    expect(submitBtn().disabled).toBe(false);
    expect(submitBtn().title).toBe('提交');
  });

  it('答案里残留「上传中…」标记时也禁用提交（切题时在飞上传的兜底，见 hasPendingUpload）', async () => {
    // 用 initialAnswers 直接注入残留文本：模拟"上传途中切走、回来时编辑器已换题"的状态
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '电路图题', type: 'short_answer' }]}
        answerInput="latex"
        initialAnswers={{ '1': '2. ［图1 上传中…］' }}
        {...imageRunnerProps}
      />,
    );
    await waitFor(() => expect(submitBtn().disabled).toBe(true));
    // 没有在飞上传，禁用只能来自文本兜底 —— 文案须是兜底那条，不能是上传态那条
    expect(submitBtn().title).toBe('有图片未上传完成，请删除标记后重试');
  });

  it('上传途中切回选择题：上传态必须归零，不能把提交永久锁死', async () => {
    // 选择题与解答题共存：切到选择题时 LatexEditor 会被卸载，它不会再把 uploading=false 回传，
    // 所以父层必须自己在切题时归零（否则 answerUploading 永远 true、整页再也提交不了）。
    const questions: RunnerQuestion[] = [
      { n: '1', text: '选择题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
      { n: '2', text: '解答题题干', type: 'short_answer' },
    ];
    const user = userEvent.setup();
    render(
      <QuestionRunner
        questions={questions}
        answerInput="latex"
        startIndex={1}
        {...imageRunnerProps}
      />,
    );
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;
    pasteImage(ta);
    await waitFor(() => expect(ta.value).toContain('上传中…'));
    expect(submitBtn().disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: /上一题/ }));
    // 回到选择题后先选一项：把「空答案」这条禁用原因排除掉，剩下的只能是残留上传态
    await user.click(screen.getByRole('radio', { name: /选项A/ }));

    expect(submitBtn().disabled).toBe(false);
    expect(submitBtn().title).toBe('提交');
  });
});

// 迟到的上传结果必须写回「发起时的题号」（spec §4.1 第 9 步）。
// 修复前 updateAnswer 用的是 currentNRef（此刻已是新题），旧图 URL / 旧题整段文本会落进新题。
describe('作答图上传结果按发起题号写回（切题后迟到的上传）', () => {
  beforeEach(() => {
    uploadControl.resolve = undefined;
    vi.mocked(uploadFile).mockClear();
  });

  it('切到选择题后迟到 resolve：新题不被污染（仍禁用），结果写回原题', async () => {
    const questions: RunnerQuestion[] = [
      { n: '0', text: '选择题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
      { n: '1', text: '解答题题干', type: 'short_answer' },
    ];
    const user = userEvent.setup();
    render(<QuestionRunner questions={questions} answerInput="latex" startIndex={1} {...imageRunnerProps} />);

    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.type(ta, '2.');
    pasteImage(ta);
    await waitFor(() => expect(ta.value).toContain('上传中…'));

    // 切到选择题：编辑器卸载（valueRef 冻结在旧题文本上，这正是污染源）
    await user.click(screen.getByRole('button', { name: /上一题/ }));
    expect(screen.queryByRole('textbox')).toBeNull();

    await act(async () => {
      uploadControl.resolve!({ fileId: 1, url: '/uploads/a/b.png' });
    });

    // ① 新题没作答：修复前旧题整段文本会落进来，按钮变成可点/标题变「提交」
    expect(submitBtn().disabled).toBe(true);
    expect(submitBtn().title).toBe('请先作答');

    // ② 结果确实写回了原题（而不是丢失）：答完选择题回到 q1 能看到真 URL
    await user.click(screen.getByRole('radio', { name: /选项A/ }));
    await user.click(submitBtn());
    expect(await screen.findByText('解答题题干')).toBeTruthy();
    const back = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(back.value).toContain('![图1](/uploads/a/b.png)');
    expect(back.value).not.toContain('上传中');
  });

  it('LaTeX→LaTeX 切题（实例不卸载）：迟到 resolve 仍写回原题，占位被结算而非丢弃', async () => {
    const questions: RunnerQuestion[] = [
      { n: '0', text: '第一题题干', type: 'short_answer' },
      { n: '1', text: '第二题题干', type: 'short_answer' },
    ];
    const user = userEvent.setup();
    render(<QuestionRunner questions={questions} answerInput="latex" startIndex={1} {...imageRunnerProps} />);

    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;
    pasteImage(ta);
    await waitFor(() => expect(ta.value).toContain('上传中…'));

    await user.click(screen.getByRole('button', { name: /上一题/ }));
    const q0 = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.type(q0, '第一题答案');

    await act(async () => {
      uploadControl.resolve!({ fileId: 1, url: '/uploads/a/b.png' });
    });

    // 迟到结果不能落到当前这道 LaTeX 题上（实例复用 / 未复用都必须守住）
    expect(q0.value).toBe('第一题答案');
    expect(q0.value).not.toContain('![');

    // 答掉 q0 前进到 q1：占位已被真实 URL 替换，不是被丢弃后残留的上传中标记
    await user.click(submitBtn());
    expect(await screen.findByText('第二题题干')).toBeTruthy();
    const back = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(back.value).toContain('![图1](/uploads/a/b.png)');
    expect(back.value).not.toContain('上传中');
  });

  it('回到原题并继续输入后才 resolve：按占位补丁写回，不吞掉学生新输入', async () => {
    // 复现路径：q1 贴图（上传在飞）→ 切到 q0 → 答完提交回到 q1（占位已回填）→ 继续打字 → resolve。
    // 修复前迟到回调把「发起上传时的整段文本快照」emit 回父层，「继续写」被静默吞掉。
    const questions: RunnerQuestion[] = [
      { n: '0', text: '选择题题干', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
      { n: '1', text: '解答题题干', type: 'short_answer' },
    ];
    const user = userEvent.setup();
    render(<QuestionRunner questions={questions} answerInput="latex" startIndex={1} {...imageRunnerProps} />);

    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.type(ta, '2.');
    pasteImage(ta);
    await waitFor(() => expect(ta.value).toContain('上传中…'));

    // 切到 q0 把 q1 的编辑器卸载（旧实例的 valueRef 从此冻在贴图时那一刻的文本上）
    await user.click(screen.getByRole('button', { name: /上一题/ }));
    await user.click(screen.getByRole('radio', { name: /选项A/ }));
    await user.click(submitBtn());
    expect(await screen.findByText('解答题题干')).toBeTruthy();

    // 回到 q1：占位由切题回填重新出现在输入框里，学生继续往后写
    const back = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(back.value).toContain('上传中…');
    await user.type(back, '继续写');

    await act(async () => {
      uploadControl.resolve!({ fileId: 1, url: '/uploads/a/b.png' });
    });

    await waitFor(() => expect(back.value).toContain('![图1](/uploads/a/b.png)'));
    // 图片补丁必须落在占位处，学生之后打的字一个字都不能少
    expect(back.value).toContain('继续写');
    expect(back.value).not.toContain('上传中');
  });

  it('答案里残留「上传失败」标记时同样禁用提交（失败文本不能当答案交上去）', async () => {
    render(
      <QuestionRunner
        questions={[{ n: '1', text: '电路图题', type: 'short_answer' }]}
        answerInput="latex"
        initialAnswers={{ '1': '2. ［图1 上传失败］' }}
        {...imageRunnerProps}
      />,
    );
    await waitFor(() => expect(submitBtn().disabled).toBe(true));
    // 与「上传中」区分文案：学生该做的是删标记后重新粘贴，不是等
    expect(submitBtn().title).toBe('有图片上传失败，请删除标记后重新粘贴');
  });
});

describe('QuestionRunner 来源行的题号', () => {
  it('小问显示「试卷第 26 题(1)」，两条小问不显示成同一个题号', () => {
    const q: RunnerQuestion[] = [
      { n: '26(1)', text: '(1) 甲', type: 'short_answer', source: '35中道法', questionNo: 26, subNo: 1 },
      { n: '26(2)', text: '(2) 乙', type: 'short_answer', source: '35中道法', questionNo: 26, subNo: 2 },
    ];
    const { unmount } = render(
      <QuestionRunner questions={q} subjectId={9} draftKeyPrefix="sub-src"
        variant="embedded" onSubmit={async () => ({ isCorrect: null, method: 'self_assess' })}
        onFinish={async () => {}} />,
    );
    expect(screen.getByText(/试卷第 26 题\(1\)/)).toBeTruthy();
    unmount();

    render(
      <QuestionRunner questions={[q[1]]} subjectId={9} draftKeyPrefix="sub-src2"
        variant="embedded" onSubmit={async () => ({ isCorrect: null, method: 'self_assess' })}
        onFinish={async () => {}} />,
    );
    expect(screen.getByText(/试卷第 26 题\(2\)/)).toBeTruthy();
  });
});

// P1（2026-11-26）：自评题默认错之后，回退改答案再交会让后端结算冲突。
// 前端两道闸：① 入口拦「已作答的自评题」；② 409 兜底停留当前题、不 advance。
describe('P1：回退已作答自评题拦截与 409 兜底', () => {
  const SA_TWO: RunnerQuestion[] = [
    { n: '1', text: '第一道自评题', type: 'proof' },
    { n: '2', text: '第二道自评题', type: 'proof' },
  ];
  const CHOICE_TWO: RunnerQuestion[] = [
    { n: '1', text: '第一道选择题', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
    { n: '2', text: '第二道选择题', type: 'choice', options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }] },
  ];
  const BLOCK_MSG = '本题已作答，如需重做请重新进入练习';

  it('回看已自评题可用提交按钮返回（未改答案只翻页，不触发重复提交拦截）', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '参考答案',
    }));
    render(
      <QuestionRunner
        questions={SA_TWO}
        subjectId={1}
        draftKeyPrefix="p1-next"
        variant="embedded"
        draftDisabled
        onSubmit={onSubmit}
        onFinish={() => {}}
      />,
    );

    await user.type(screen.getByRole('textbox'), '第一题答案');
    await user.click(screen.getByRole('button', { name: '提交' }));
    await user.click(await screen.findByRole('button', { name: '我做对了' }));
    expect(await screen.findByText('第二道自评题')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    const callsBefore = onSubmit.mock.calls.length;

    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(screen.getByText('第二道自评题')).toBeTruthy();
    expect(onSubmit).toHaveBeenCalledTimes(callsBefore);
  });

  it('回退到已作答自评题改答案再提交：不调用 onSubmit，停留当前题并显示提示', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '参考答案',
    }));
    render(
      <QuestionRunner
        questions={SA_TWO}
        subjectId={1}
        draftKeyPrefix="p1-back"
        variant="embedded"
        draftDisabled
        onSubmit={onSubmit}
        onFinish={() => {}}
      />,
    );

    // 第一题提交 → 自评「我做对了」写入 resultsRef → 前进到第二题
    await user.type(screen.getByRole('textbox'), '第一题答案');
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByRole('button', { name: '我做对了' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '我做对了' }));
    expect(await screen.findByText('第二道自评题')).toBeTruthy();

    // 回退到第一题（resultsRef 已有该题结果），答案已回填 → 改动后再提交必须被拦下
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('第一题答案');
    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '改后的答案');
    const callsBefore = onSubmit.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(onSubmit).toHaveBeenCalledTimes(callsBefore);
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    expect(screen.getByTestId('submit-blocked')).toHaveTextContent(BLOCK_MSG);
  });

  it('deferSelfAssess：回看已答主观题改答案再提交，同样被守卫拦下且保留原记录', async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({
      isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '参考答案',
    }));
    render(
      <QuestionRunner
        questions={SA_TWO}
        subjectId={1}
        draftKeyPrefix="p1-defer-back"
        variant="embedded"
        draftDisabled
        deferSelfAssess
        onSubmit={onSubmit}
        onFinish={onFinish}
      />,
    );

    // 第一题提交 → 延迟自评：直接进入第二题，不出现内联自评
    await user.type(screen.getByRole('textbox'), '第一题答案');
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('第二道自评题')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '我做对了' })).toBeNull();

    // 回看第一题、改答案再交：必须在入口拦下（否则 409 会把原待自评记录覆盖成 failed）
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '改后的答案');
    const callsBefore = onSubmit.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(onSubmit).toHaveBeenCalledTimes(callsBefore);
    expect(screen.getByTestId('submit-blocked')).toHaveTextContent(BLOCK_MSG);

    // 答完第二题收尾：先把改过的答案还原（自评题不能再提交），未改后提交按钮只翻页
    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '第一题答案');
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('第二道自评题')).toBeTruthy();
    await user.type(screen.getByRole('textbox'), '第二题答案');
    await user.click(screen.getByRole('button', { name: '提交' }));
    await waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));

    const records = onFinish.mock.calls[0][0] as Record<string, { studentAnswer: string; needsSelfAssess?: boolean; failed?: boolean }>;
    expect(records['1']).toMatchObject({
      studentAnswer: '第一题答案', needsSelfAssess: true,
    });
    expect(records['1'].failed).toBeFalsy();
  });

  it('deferSelfAssess：客观题回看改答案再提交不被拦（重交不触发自评结算）', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => ({
      isCorrect: true, method: 'exact',
    }));
    render(
      <QuestionRunner
        questions={CHOICE_TWO}
        subjectId={1}
        draftKeyPrefix="p1-defer-choice"
        variant="embedded"
        draftDisabled
        deferSelfAssess
        onSubmit={onSubmit}
        onFinish={() => {}}
      />,
    );

    // 第一题选 A 提交 → 进入第二题
    await user.click(screen.getAllByRole('radio')[0]);
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('第二道选择题')).toBeTruthy();

    // 回看第一题、改选 B 再提交：客观题重交必须放行
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一道选择题')).toBeTruthy();
    await user.click(screen.getAllByRole('radio')[1]);
    await user.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('submit-blocked')).toBeNull();
  });

  it('deferSelfAssess：自评题判题在途时回退重交被拦，原请求不重复', async () => {
    const user = userEvent.setup();
    // 第一题判题永不返回：prior 尚未写入，只能靠 submittedRef 的在途标记兜底
    const pending = deferred<RunnerJudgeOutcome>();
    const onSubmit = vi.fn(() => pending.promise);
    render(
      <QuestionRunner
        questions={SA_TWO}
        subjectId={1}
        draftKeyPrefix="p1-defer-inflight"
        variant="embedded"
        draftDisabled
        deferSelfAssess
        onSubmit={onSubmit}
        onFinish={() => {}}
      />,
    );

    await user.type(screen.getByRole('textbox'), '第一题答案');
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('第二道自评题')).toBeTruthy();

    // 判题结果还没回来就回退改答案再交：必须被拦，不能再发一次请求
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '改后的答案');
    const callsBefore = onSubmit.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(onSubmit).toHaveBeenCalledTimes(callsBefore);
    expect(screen.getByTestId('submit-blocked')).toHaveTextContent(BLOCK_MSG);
  });

  it('judge 返回 409：停留当前题、不 advance、显示提示', async () => {
    const user = userEvent.setup();
    const onFinish = vi.fn();
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => {
      const err = new Error('该题已有不同作答或已确认') as Error & { status: number };
      err.status = 409;
      throw err;
    });
    render(
      <QuestionRunner
        questions={SA_TWO}
        subjectId={1}
        draftKeyPrefix="p1-409"
        variant="embedded"
        draftDisabled
        onSubmit={onSubmit}
        onFinish={onFinish}
      />,
    );

    await user.type(screen.getByRole('textbox'), '我的证明');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('submit-blocked')).toHaveTextContent(BLOCK_MSG));
    // 仍在当前题、没切下一题、没触发收尾（网络/5xx 才走原 failed+advance 逻辑）
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    expect(screen.queryByText('第二道自评题')).toBeNull();
    expect(onFinish).not.toHaveBeenCalled();
  });
});

// I1/I2（2026-11-26）：失败题必须可重试；请求成功前不得清空本地答案与草稿。
describe('失败保留作答与成功后清空', () => {
  const TWO: RunnerQuestion[] = [
    { n: '1', text: '第一道自评题', type: 'proof' },
    { n: '2', text: '第二道自评题', type: 'proof' },
  ];
  const BLOCK_MSG = '本题已作答，如需重做请重新进入练习';
  const strokes: Stroke[] = [{ points: [{ x: 1, y: 2, pressure: 0.5 }], size: 2 }];

  function renderTwo(prefix: string, onSubmit: (_q: RunnerQuestion, _a: string) => Promise<RunnerJudgeOutcome>) {
    const user = userEvent.setup();
    render(
      <QuestionRunner
        questions={TWO}
        subjectId={1}
        draftKeyPrefix={prefix}
        variant="embedded"
        draftDisabled
        answerInput="plain"
        onSubmit={onSubmit}
        onFinish={() => {}}
      />,
    );
    return { user };
  }

  afterEach(() => {
    for (const key of ['retry-5xx', 'no-clear-409', 'pending', 'no-clear-5xx']) clearDraft(`${key}-1`);
  });

  it('judge 5xx 写 failed:true 后回退再提交：onSubmit 被调用，不被已作答拦截', async () => {
    let calls = 0;
    const onSubmit = vi.fn(async (): Promise<RunnerJudgeOutcome> => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('服务暂不可用') as Error & { status: number };
        err.status = 503;
        throw err;
      }
      return {
        isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '参考答案',
      };
    });
    const { user } = renderTwo('retry-5xx', onSubmit);

    await user.type(screen.getByRole('textbox'), '我的解答');
    await user.click(screen.getByRole('button', { name: '提交' }));
    // 5xx：写 failed:true 并前进到第二题
    expect(await screen.findByText('第二道自评题')).toBeTruthy();
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // 回退到失败题：答案应保留，再次提交必须真的发请求（不再被 resultsRef 非空拦住）
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('我的解答');
    await user.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: '我做对了' })).toBeTruthy();
    expect(screen.queryByTestId('submit-blocked')).toBeNull();
  });

  it('judge 409：停留本题、保留答案与草稿（失败分支不清空）', async () => {
    setDraft('no-clear-409-1', strokes);
    const onSubmit = async (): Promise<RunnerJudgeOutcome> => {
      const err = new Error('该题已有不同作答或已确认') as Error & { status: number };
      err.status = 409;
      throw err;
    };
    const { user } = renderTwo('no-clear-409', onSubmit);

    await user.type(screen.getByRole('textbox'), '我的解答');
    await user.click(screen.getByRole('button', { name: '提交' }));

    expect(await screen.findByTestId('submit-blocked')).toHaveTextContent(BLOCK_MSG);
    // 409 兜底：留在本题，输入框里的答案还在（旧代码在请求前就 setAnswer('') 了）
    expect(screen.getByText('第一道自评题')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('我的解答');
    expect(getDraft('no-clear-409-1')).toEqual(strokes);
  });

  it('judge 5xx：草稿不被提前删除，回退后答案仍在', async () => {
    setDraft('no-clear-5xx-1', strokes);
    const onSubmit = async (): Promise<RunnerJudgeOutcome> => {
      const err = new Error('服务暂不可用') as Error & { status: number };
      err.status = 503;
      throw err;
    };
    const { user } = renderTwo('no-clear-5xx', onSubmit);

    await user.type(screen.getByRole('textbox'), '我的解答');
    await user.click(screen.getByRole('button', { name: '提交' }));
    expect(await screen.findByText('第二道自评题')).toBeTruthy();
    expect(getDraft('no-clear-5xx-1')).toEqual(strokes);

    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('我的解答');
  });

  it('请求未返回前不清草稿；只有成功后才清空，且 answerByNRef 回退语义不变', async () => {
    setDraft('pending-1', strokes);
    let resolveJudge: undefined | ((v: RunnerJudgeOutcome) => void);
    const onSubmit = vi.fn(() => new Promise<RunnerJudgeOutcome>((resolve) => {
      resolveJudge = resolve;
    }));
    const { user } = renderTwo('pending', onSubmit);

    await user.type(screen.getByRole('textbox'), '我的解答');
    await user.click(screen.getByRole('button', { name: '提交' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));

    // 请求还悬着：草稿绝不能已经被删掉（旧代码在 await 之前就 clearDraft 了）
    expect(getDraft('pending-1')).toEqual(strokes);

    await act(async () => {
      resolveJudge!({
        isCorrect: null, method: 'self_assess', needsSelfAssessment: true, referenceAnswer: '参考答案',
      });
    });
    expect(await screen.findByRole('button', { name: '我做对了' })).toBeTruthy();
    // 成功响应返回后才清空草稿
    expect(getDraft('pending-1')).toHaveLength(0);

    // 自评放行 → 第二题 → 回退：answerByNRef 未被破坏，仍能恢复本题作答
    await user.click(screen.getByRole('button', { name: '我做对了' }));
    expect(await screen.findByText('第二道自评题')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '上一题' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('我的解答');
  });
});

describe('判题等待态回调 onJudgingChange', () => {
  it('末题提交后通知父层进入等待态，卸载时复位', async () => {
    const pending = deferred<RunnerJudgeOutcome>();
    const onJudgingChange = vi.fn();
    const { unmount } = render(
      <QuestionRunner
        questions={[{ n: '1', text: '唯一一题', type: 'fill_blank' }]}
        subjectId={1}
        draftKeyPrefix="judging-cb"
        variant="embedded"
        draftDisabled
        onSubmit={() => pending.promise}
        onFinish={() => {}}
        onJudgingChange={onJudgingChange}
      />,
    );
    expect(onJudgingChange).toHaveBeenLastCalledWith(false);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '答案' } });
    fireEvent.click(screen.getByRole('button', { name: '提交' }));
    await waitFor(() => expect(onJudgingChange).toHaveBeenLastCalledWith(true));
    expect(screen.getByText('判题中，请稍候…')).toBeInTheDocument();

    unmount();
    expect(onJudgingChange).toHaveBeenLastCalledWith(false);
  });
});

describe('QuestionRunner 自动左右模式（题干 + 材料超 7 行，卡片够宽）', () => {
  class MockResizeObserver {
    static instances: MockResizeObserver[] = [];
    cb: ResizeObserverCallback;
    targets: Element[] = [];
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
      MockResizeObserver.instances.push(this);
    }
    observe(el: Element) { this.targets.push(el); }
    unobserve(el: Element) { this.targets = this.targets.filter((t) => t !== el); }
    disconnect() { this.targets = []; }
  }

  beforeEach(() => {
    MockResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
  });

  function setRect(el: Element, width: number, height: number) {
    (el as HTMLElement).getBoundingClientRect = () => ({
      width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect;
  }

  function triggerResizeObservers() {
    act(() => {
      for (const o of [...MockResizeObserver.instances]) o.cb([], o as unknown as ResizeObserver);
    });
  }

  const baseProps = {
    variant: 'embedded' as const,
    draftKeyPrefix: 'split-preview',
    onSubmit: async (): Promise<RunnerJudgeOutcome> => ({ isCorrect: true, method: 'exact' }),
    onFinish: async () => {},
  };

  function renderWithGeometry(q: RunnerQuestion, opts?: { subjectId?: number; draftDisabled?: boolean; contentHeight?: number; cardWidth?: number }) {
    render(
      <QuestionRunner
        {...baseProps}
        questions={[q]}
        subjectId={opts?.subjectId ?? 2}
        draftDisabled={opts?.draftDisabled ?? true}
      />,
    );
    setRect(screen.getByTestId('question-card'), opts?.cardWidth ?? 900, 600);
    // 理科不渲染测量容器（与原实现 DOM 一致），此时跳过内容测量
    const stemContent = screen.queryByTestId('question-stem-content');
    if (stemContent) setRect(stemContent, 832, opts?.contentHeight ?? 300);
    triggerResizeObservers();
  }

  it('题干 + 材料超过 7 行：切成左右布局，题面与作答区左右并排，隐藏上下分隔条', () => {
    renderWithGeometry({ n: '1', text: '长材料题', type: 'short_answer' });
    const split = screen.getByTestId('question-split');
    expect(split.className).toContain('flex-row');
    expect(screen.getByTestId('question-stem').parentElement).toBe(split);
    expect(screen.getByTestId('question-answer').parentElement).toBe(split);
    expect(screen.getByTestId('question-stem').className).not.toContain('max-h-');
    expect(screen.queryByRole('separator', { name: /调整题干高度/ })).toBeNull();
    const textarea = screen.getByLabelText('作答区') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '我的作答' } });
    expect(textarea.value).toBe('我的作答');
  });

  it('题干 + 材料 7 行以内：保持上下布局不变', () => {
    renderWithGeometry({ n: '1', text: '短题干', type: 'short_answer' }, { contentHeight: 120 });
    expect(screen.queryByTestId('question-split')).toBeNull();
    expect(screen.getByTestId('question-stem').className).toContain('max-h-[66.67%]');
    expect(screen.getByRole('separator', { name: /调整题干高度/ })).toBeTruthy();
  });

  it('初始 7 行以内、后续内容变高（材料异步加载/图片加载）后自动切到左右模式', () => {
    renderWithGeometry({ n: '1', text: '等待材料的题', type: 'short_answer' }, { contentHeight: 120 });
    expect(screen.queryByTestId('question-split')).toBeNull();
    setRect(screen.getByTestId('question-stem-content'), 832, 300);
    triggerResizeObservers();
    expect(screen.getByTestId('question-split')).toBeTruthy();
  });

  it('选择题超 7 行：右侧显示点选选项区，点选仍可作答', () => {
    renderWithGeometry({
      n: '1', text: '长选择题', type: 'choice',
      options: [{ label: 'A', text: '选项A' }, { label: 'B', text: '选项B' }],
    });
    expect(screen.getByTestId('question-split')).toBeTruthy();
    const answer = screen.getByTestId('question-answer');
    expect(answer.textContent).toContain('选项A');
    const radios = screen.getAllByRole('radio');
    fireEvent.click(radios[1]);
    expect(radios[1].getAttribute('aria-checked')).toBe('true');
  });

  it('卡片过窄（草稿面板展开挤窄/窄屏）：即使超 7 行也退回上下布局', () => {
    renderWithGeometry({ n: '1', text: '长材料题', type: 'short_answer' }, { cardWidth: 500 });
    expect(screen.queryByTestId('question-split')).toBeNull();
    expect(screen.getByLabelText('作答区')).toBeTruthy();
  });

  it('草稿面板开合（卡片宽度变化）：窄时退回上下保持可用，恢复宽度后自动回到左右', () => {
    renderWithGeometry({ n: '1', text: '长材料题', type: 'short_answer' });
    expect(screen.getByTestId('question-split')).toBeTruthy();

    const card = screen.getByTestId('question-card');
    setRect(card, 500, 600);
    triggerResizeObservers();
    expect(screen.queryByTestId('question-split')).toBeNull();
    expect(screen.getByLabelText('作答区')).toBeTruthy();

    setRect(card, 900, 600);
    triggerResizeObservers();
    expect(screen.getByTestId('question-split')).toBeTruthy();
  });

  it('理科（数学）超 7 行：保持原上下布局 + 左输入 / 右预览草稿双栏，不切左右', () => {
    renderWithGeometry({ n: '1', text: '长计算题', type: 'calculation' }, { subjectId: 1, draftDisabled: false });
    expect(screen.queryByTestId('question-split')).toBeNull();
    expect(screen.queryByTestId('split-latex-answer')).toBeNull();
    expect(screen.getByRole('separator', { name: /调整题干高度/ })).toBeTruthy();
    // 原有「输入 + 预览/草稿」双栏仍在：预览 pane 与 LaTeX 输入框同屏
    expect(screen.getByTestId('latex-preview-scroll')).toBeTruthy();
    expect(screen.getByPlaceholderText(/LaTeX 作答/)).toBeTruthy();
  });

  it('理科（物理，训练轨 draftDisabled）超 7 行：同样保持上下布局与右预览', () => {
    renderWithGeometry({ n: '1', text: '长物理题', type: 'calculation' }, { subjectId: 4, draftDisabled: true });
    expect(screen.queryByTestId('question-split')).toBeNull();
    expect(screen.queryByTestId('split-latex-answer')).toBeNull();
    expect(screen.getByTestId('latex-preview-scroll')).toBeTruthy();
  });
});

describe('QuestionRunner 倒计时自动补交（flushAnswerRef）', () => {
  it('空答案不提交；未提交的当前作答按「提交」同路径保存；已提交且未改动不重复提交', async () => {
    const questions = makeQuestions();
    const flushRef: { current: (() => Promise<void>) | null } = { current: null };
    const onSubmit = vi.fn(async (_q: RunnerQuestion, _answer: string): Promise<RunnerJudgeOutcome> => ({
      isCorrect: true,
      method: 'exact',
    }));
    render(
      <QuestionRunner
        questions={questions}
        subjectId={1}
        draftKeyPrefix="flush-test"
        variant="embedded"
        draftDisabled
        blockingSubmit
        onSubmit={onSubmit}
        onFinish={() => {}}
        flushAnswerRef={flushRef}
      />,
    );

    await act(async () => {
      await flushRef.current?.();
    });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(optionRadio('选项B')!);
    await act(async () => {
      await flushRef.current?.();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][1]).toBe('B');

    // 提交后切到第 2 题；回看第 1 题（已提交且未改动）再 flush 不应重复提交
    fireEvent.click(screen.getByRole('button', { name: '上一题' }));
    await act(async () => {
      await flushRef.current?.();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
