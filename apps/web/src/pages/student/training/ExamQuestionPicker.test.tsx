import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ExamQuestionPicker } from './ExamQuestionPicker';
import type { ExamQuestion } from '@/services/api';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const QUESTIONS: ExamQuestion[] = [
  {
    questionId: 1, questionNo: 12, subNo: 0, text: '如图 ![图](a.png) 所示，求 angle。 $a^2$', type: 'proof',
    options: null, materialText: null, materialUrl: null, hasAnswer: true,
  },
  {
    questionId: 2, questionNo: 12, subNo: 1, text: '（1）求证 AB=CD', type: 'proof',
    options: null, materialText: null, materialUrl: null, hasAnswer: true,
  },
  {
    questionId: 3, questionNo: 13, subNo: 0,
    text: '无答案题 $x=1$\n\n<table><tr><td>表格单元格</td></tr></table>\n\n<svg data-testid="question-inline-svg" width="12" height="12"><circle cx="6" cy="6" r="5" /></svg>',
    type: 'choice',
    options: [{ label: 'A', text: '$x=1$' }], materialText: null, materialUrl: null, hasAnswer: false,
  },
];

function Harness({ onToggleSpy }: { onToggleSpy?: (n: number) => void }) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  return (
    <ExamQuestionPicker
      questions={QUESTIONS}
      selectedNos={selected}
      onToggle={(n) => {
        onToggleSpy?.(n);
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(n)) next.delete(n); else next.add(n);
          return next;
        });
      }}
      onSelectAll={() => setSelected(new Set([12, 13]))}
      onClear={() => setSelected(new Set())}
    />
  );
}

describe('ExamQuestionPicker', () => {
  it('同题号小问合并为一项、不显示题型、无答案组显示不计分', () => {
    render(<Harness />);
    expect(screen.getByTestId('question-group-12')).toBeTruthy();
    expect(screen.queryByTestId('question-group-12-1')).toBeNull();
    expect(screen.getByTestId('question-group-13')).toHaveTextContent('不计分');
    expect(screen.getByTestId('question-group-12')).not.toHaveTextContent('不计分');
    expect(screen.queryByText(/证明题|proof|选择题|choice|题型/)).toBeNull();
  });

  it('列表内题干预览用 Markdown/LaTeX/HTML/SVG/图片渲染，不显示题型', () => {
    render(<Harness />);
    const group12 = screen.getByTestId('question-group-12');
    expect(group12.querySelector('.katex')).toBeTruthy();
    expect(group12.querySelector('img')).toBeTruthy();
    const group13 = screen.getByTestId('question-group-13');
    expect(group13.querySelector('.katex')).toBeTruthy();
    expect(group13.querySelector('table')).toBeTruthy();
    expect(group13.querySelector('svg[data-testid="question-inline-svg"]')).toBeTruthy();
    expect(group13.textContent).not.toContain('$x=1$');
    expect(screen.queryByText(/证明题|proof|选择题|choice|题型/)).toBeNull();
  });

  it('鼠标点击整题（含题干预览）切换选中；点预览不再改选中，也不因点击打开浮层', () => {
    const spy: number[] = [];
    render(<Harness onToggleSpy={(n) => spy.push(n)} />);
    fireEvent.click(screen.getByRole('button', { name: '第12题' }));
    expect(spy).toEqual([12]);
    expect(screen.queryByTestId('question-full-popover')).toBeNull();

    const preview = screen.getByRole('button', { name: '查看第12题完整题干' });
    fireEvent.pointerDown(preview, { pointerType: 'mouse' });
    fireEvent.click(preview, { detail: 1 });
    expect(spy).toEqual([12, 12]);
    expect(screen.queryByTestId('question-full-popover')).toBeNull();
  });

  it('触摸/键盘点按预览区打开浮层且不改变选中；点选择区切换选中且不打开浮层', () => {
    const spy: number[] = [];
    render(<Harness onToggleSpy={(n) => spy.push(n)} />);
    const preview = screen.getByRole('button', { name: '查看第12题完整题干' });
    fireEvent.pointerDown(preview, { pointerType: 'touch' });
    fireEvent.click(preview, { detail: 1 });
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    expect(spy).toEqual([]);
    const pop = screen.getByTestId('question-full-popover');
    expect(pop).toHaveTextContent('（1）求证 AB=CD');
    expect(pop).toHaveTextContent('求 angle');
    expect(pop.querySelector('img')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '第13题' }));
    expect(spy).toEqual([13]);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
  });

  it('浮层展示选项并使用 Markdown/KaTeX 渲染', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '查看第13题完整题干' }));
    const pop = screen.getByTestId('question-full-popover');
    expect(pop).toHaveTextContent('A.');
    expect(pop).toHaveTextContent('无答案题');
    expect(pop.querySelector('.katex')).toBeTruthy();
    expect(pop.textContent).not.toContain('$x=1$');
  });

  it('滚动时临时浮层关闭、固定浮层保持并重新定位；浮层内滚动不关闭', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: '查看第12题完整题干' });
    fireEvent.mouseEnter(trigger);
    const pop = screen.getByTestId('question-full-popover');
    fireEvent.scroll(pop);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.scroll(window);
    expect(screen.queryByTestId('question-full-popover')).toBeNull();

    fireEvent.click(trigger); // pin
    expect(screen.getByTestId('question-full-popover').style.top).toBe('8px');
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      top: 100, bottom: 140, left: 20, right: 400, width: 380, height: 40, x: 20, y: 100,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.scroll(window);
    const pinnedPop = screen.getByTestId('question-full-popover');
    expect(pinnedPop.style.top).toBe('148px');
  });

  it('鼠标悬停打开、移入浮层保持；悬停中点击 pin 后移出不关闭，再点关闭', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: '查看第12题完整题干' });
    fireEvent.mouseEnter(trigger);
    const pop = screen.getByTestId('question-full-popover');
    fireEvent.mouseEnter(pop);
    fireEvent.mouseLeave(pop);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.click(trigger); // 悬停中点 = pin
    fireEvent.mouseLeave(pop);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.click(trigger); // 再点 = 关闭
    expect(screen.queryByTestId('question-full-popover')).toBeNull();
  });

  it('临时浮层移出后延迟关闭', () => {
    vi.useFakeTimers();
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: '查看第12题完整题干' });
    fireEvent.mouseEnter(trigger);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.mouseLeave(trigger);
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.queryByTestId('question-full-popover')).toBeNull();
  });

  it('触摸一次点按另一题预览按钮直接切换内容；显式关闭按钮与 Escape 可关闭', () => {
    render(<Harness />);
    const trigger12 = screen.getByRole('button', { name: '查看第12题完整题干' });
    fireEvent.pointerDown(trigger12, { pointerType: 'touch' });
    fireEvent.click(trigger12, { detail: 1 });
    const trigger13 = screen.getByRole('button', { name: '查看第13题完整题干' });
    fireEvent.pointerDown(trigger13, { pointerType: 'touch' });
    // pointerdown 不应把旧浮层关闭（避免点另一题时需要点两次）
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.click(trigger13, { detail: 1 });
    const pop = screen.getByTestId('question-full-popover');
    expect(pop).toHaveTextContent('无答案题');
    expect(pop).not.toHaveTextContent('求证 AB=CD');

    const closeBtn = screen.getByRole('button', { name: '关闭完整题干' });
    expect(closeBtn.className).toContain('h-11');
    expect(closeBtn.className).toContain('w-11');
    fireEvent.click(closeBtn);
    expect(screen.queryByTestId('question-full-popover')).toBeNull();

    fireEvent.click(trigger12, { detail: 0 });
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('question-full-popover')).toBeNull();
  });

  it('点浮层外区域关闭', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '查看第12题完整题干' }));
    expect(screen.getByTestId('question-full-popover')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('question-full-popover')).toBeNull();
  });

  it('组内共享材料去重后只渲染一次', () => {
    const shared: ExamQuestion[] = [
      {
        questionId: 10, questionNo: 20, subNo: 0, text: '阅读材料回答（1）', type: 'short',
        options: null, materialText: '共享材料正文 UNIQUE-MATERIAL', materialUrl: null,
        materialPosition: 'before', hasAnswer: true,
      },
      {
        questionId: 11, questionNo: 20, subNo: 1, text: '（2）回答', type: 'short',
        options: null, materialText: '共享材料正文 UNIQUE-MATERIAL', materialUrl: null,
        materialPosition: 'before', hasAnswer: true,
      },
    ];
    render(
      <ExamQuestionPicker
        questions={shared}
        selectedNos={new Set()}
        onToggle={() => {}}
        onSelectAll={() => {}}
        onClear={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '查看第20题完整题干' }));
    const pop = screen.getByTestId('question-full-popover');
    expect(pop.textContent?.split('UNIQUE-MATERIAL').length).toBe(2);
  });
});
