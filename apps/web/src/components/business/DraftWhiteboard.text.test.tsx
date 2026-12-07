import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { DraftWhiteboard } from './DraftWhiteboard';
import { clearDraft, getDraftTexts, setDraftTexts } from './draft-store';

beforeEach(() => {
  clearDraft('q1');
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({
      clearRect() {}, setTransform() {}, beginPath() {}, arc() {}, fill() {},
      moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {},
      save() {}, restore() {}, fillRect() {}, fillText() {}, strokeRect() {},
      scale() {}, drawImage() {}, setLineDash() {},
      measureText: (s: string) => ({ width: s.length * 8 }),
    }),
  });
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => {}, configurable: true });
  Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
    configurable: true,
    value: () => 'data:image/jpeg;base64,TEXT',
  });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
    class { observe() {} disconnect() {} };
});

afterEach(() => { vi.restoreAllMocks(); cleanup(); });

function setup() {
  const { container } = render(<DraftWhiteboard questionId="q1" />);
  return { container, canvas: container.querySelector('canvas')! };
}

function pickTool(container: Element, titlePrefix: string) {
  fireEvent.click(container.querySelector(`button[title^="${titlePrefix}"]`)!);
}

function tapText(canvas: Element, x = 110, y = 110, pointerId = 2) {
  fireEvent.pointerDown(canvas, { pointerId, pointerType: 'mouse', button: 0, clientX: x, clientY: y });
  fireEvent.pointerUp(canvas, { pointerId, pointerType: 'mouse', clientX: x, clientY: y });
}

describe('草稿白板：文本工具', () => {
  it('点画布 → 输入 Markdown + Enter → 落库并渲染', () => {
    const { container, canvas } = setup();
    pickTool(container, '文本');
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 80, clientY: 60 });
    const ta = container.querySelector('textarea')!;
    fireEvent.change(ta, { target: { value: '**粗体** $x^2$' } });
    fireEvent.keyDown(ta, { key: 'Enter' });

    const texts = getDraftTexts('q1');
    expect(texts).toHaveLength(1);
    expect(texts[0].source).toContain('**粗体**');
    expect(container.querySelector('strong')?.textContent).toBe('粗体');
    expect(container.querySelector('.katex')).not.toBeNull();
  });

  it('空白内容 Enter 不创建；Esc 取消不创建', () => {
    const { container, canvas } = setup();
    pickTool(container, '文本');
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 80, clientY: 60 });
    fireEvent.keyDown(container.querySelector('textarea')!, { key: 'Enter' });
    expect(getDraftTexts('q1')).toHaveLength(0);

    fireEvent.pointerDown(canvas, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 80, clientY: 60 });
    fireEvent.keyDown(container.querySelector('textarea')!, { key: 'Escape' });
    expect(getDraftTexts('q1')).toHaveLength(0);
  });

  it('选中工具 350ms 内双击文本进入编辑；修改后 Enter 原地替换', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    tapText(canvas);
    tapText(canvas);

    const ta = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.value).toBe('原文');
    fireEvent.change(ta, { target: { value: '**新文**' } });
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(getDraftTexts('q1')).toHaveLength(1);
    expect(getDraftTexts('q1')[0].source).toBe('**新文**');
  });

  it('选中文本 Delete 删除；Ctrl+Z 撤销恢复', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    tapText(canvas);
    fireEvent.keyDown(document, { key: 'Delete' });
    expect(getDraftTexts('q1')).toHaveLength(0);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftTexts('q1')).toHaveLength(1);
  });

  it('拖动文本改变坐标，抬手后一步撤销回到原位', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: 'mouse', button: 0, clientX: 110, clientY: 110 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: 'mouse', buttons: 1, clientX: 150, clientY: 140 });
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'mouse', clientX: 150, clientY: 140 });
    expect(getDraftTexts('q1')[0].x).toBe(140);
    expect(getDraftTexts('q1')[0].y).toBe(130);

    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftTexts('q1')[0].x).toBe(100);
    expect(getDraftTexts('q1')[0].y).toBe(100);
  });

  it('清空按钮清空文本，撤销恢复', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container } = setup();
    fireEvent.click(container.querySelector('button[title="清空草稿"]')!);
    expect(getDraftTexts('q1')).toHaveLength(0);
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftTexts('q1')).toHaveLength(1);
  });

  it('橡皮划过文本时整段删除，一次手势撤销全部恢复', () => {
    setDraftTexts('q1', [
      { id: 't1', x: 100, y: 100, source: '第一段' },
      { id: 't2', x: 300, y: 200, source: '第二段' },
    ]);
    const { container, canvas } = setup();
    pickTool(container, '橡皮');

    fireEvent.pointerDown(canvas, { pointerId: 4, pointerType: 'mouse', button: 0, clientX: 110, clientY: 110 });
    fireEvent.pointerMove(canvas, { pointerId: 4, pointerType: 'mouse', buttons: 1, clientX: 310, clientY: 210 });
    expect(getDraftTexts('q1')).toHaveLength(0);

    fireEvent.pointerUp(canvas, { pointerId: 4, pointerType: 'mouse', clientX: 310, clientY: 210 });
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true });
    expect(getDraftTexts('q1')).toHaveLength(2);
  });
});

/** 模拟系统剪贴板：copy 写、paste 读；外部复制就改 clipboardText */
let clipboardText = '';

function dispatchCopy() {
  fireEvent.keyDown(document, { key: 'c', ctrlKey: true });
  const ev = new Event('copy', { bubbles: true, cancelable: true }) as Event & {
    clipboardData?: unknown;
  };
  Object.defineProperty(ev, 'clipboardData', {
    value: { setData: (_type: string, value: string) => { clipboardText = value; } },
  });
  document.dispatchEvent(ev);
}

function dispatchPaste(text: string | null = clipboardText, items: Array<{ kind: string; type?: string }> = []) {
  const ev = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
    clipboardData: { items: unknown[]; getData: (t: string) => string };
  };
  ev.clipboardData = {
    items: items.map((it) => ({ ...it, getAsFile: () => null })),
    getData: () => text ?? '',
  };
  clipboardText = text ?? '';
  document.dispatchEvent(ev);
}

describe('草稿白板：文本复制粘贴', () => {
  beforeEach(() => { clipboardText = ''; });

  it('选中文本 Ctrl+C / Ctrl+V：偏移 20px 生成副本，连续粘贴递增', () => {
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    tapText(canvas);
    dispatchCopy();
    expect(clipboardText).toBe('原文'); // 文本复制写的是源码本身，外部应用粘到的是正常文字
    dispatchPaste();
    expect(getDraftTexts('q1')).toHaveLength(2);
    expect(getDraftTexts('q1')[1]).toMatchObject({ x: 120, y: 120, source: '原文' });

    dispatchPaste();
    expect(getDraftTexts('q1')).toHaveLength(3);
    expect(getDraftTexts('q1')[2]).toMatchObject({ x: 140, y: 140 });
  });

  it('复制文本后截图：系统剪贴板里没有文字，粘贴走图片而不是旧文本', () => {
    const readAsDataURL = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(() => {});
    setDraftTexts('q1', [{ id: 't1', x: 100, y: 100, source: '原文' }]);
    const { container, canvas } = setup();
    pickTool(container, '选中');
    tapText(canvas);
    dispatchCopy();

    const shot = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    const ev = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData?: unknown };
    Object.defineProperty(ev, 'clipboardData', {
      value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => shot }], getData: () => '' },
    });
    document.dispatchEvent(ev);

    expect(getDraftTexts('q1')).toHaveLength(1);
    expect(readAsDataURL).toHaveBeenCalled();
  });

  it('系统剪贴板纯文本 Ctrl+V 生成文本元素', () => {
    const { container } = setup();
    pickTool(container, '选中');
    dispatchPaste('系统文本');
    expect(getDraftTexts('q1')).toHaveLength(1);
    expect(getDraftTexts('q1')[0].source).toBe('系统文本');
  });

  it('剪贴板含图片文件时不生成文本元素', () => {
    const { container } = setup();
    pickTool(container, '选中');
    dispatchPaste('', [{ kind: 'file', type: 'image/png' }]);
    expect(getDraftTexts('q1')).toHaveLength(0);
  });
});

describe('草稿白板：文本快照', () => {
  it('只有文本时也返回图片', async () => {
    setDraftTexts('q1', [{ id: 't1', x: 10, y: 10, source: '**文字**' }]);
    const snapshotRef = { current: null as (() => Promise<string | null>) | null };
    const { container } = render(<DraftWhiteboard questionId="q1" snapshotRef={snapshotRef} />);
    // jsdom 不做布局：给画板父容器一个真实尺寸，否则快照按 0×0 直接返回 null
    const board = container.querySelector('canvas')!.parentElement!;
    Object.defineProperty(board, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(board, 'clientHeight', { configurable: true, value: 300 });
    expect(container.querySelector('strong')?.textContent).toBe('文字');
    await expect(snapshotRef.current!()).resolves.toBe('data:image/jpeg;base64,TEXT');
  });
});
