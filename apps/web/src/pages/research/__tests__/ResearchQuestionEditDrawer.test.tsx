// apps/web/src/pages/research/__tests__/ResearchQuestionEditDrawer.test.tsx
// Task 10：五字段编辑抽屉的渲染/状态机回归钉子。
// 重点：五字段 token 隔离（传图只回写发起字段）、四个保存禁用条件、不回填常驻提示、
// 取消清理只删本次会话上传的 URL、软上限 6 张仍允许、`/uploads/` 预览透传。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ResearchQuestionEditDrawer from '../ResearchQuestionEditDrawer';
import { beginImageDrag } from '@/components/business/draft-image-drag';
import {
  ApiError,
  createResearchQuestion,
  deleteResearchImages,
  forkResearchPaperQuestion,
  getResearchTagOptions,
  updateResearchMaterial,
  updateResearchPaperQuestion,
  updateResearchQuestion,
  uploadResearchImage,
  type ResearchPaperQuestionUpdateResult,
  type ResearchQuestionDetail,
} from '@/services/api';
import { toast } from '@/components/base/Toast';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    createResearchQuestion: vi.fn(),
    updateResearchQuestion: vi.fn(),
    updateResearchPaperQuestion: vi.fn(),
    forkResearchPaperQuestion: vi.fn(),
    updateResearchMaterial: vi.fn(),
    uploadResearchImage: vi.fn(),
    deleteResearchImages: vi.fn(),
    getResearchTagOptions: vi.fn(),
  };
});
vi.mock('@/utils/image-compress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/image-compress')>();
  return { ...actual, compressImageFile: vi.fn(async (f: File) => f) };
});
vi.mock('@/components/base/Toast', () => ({ toast: vi.fn() }));
// 题干预览图 → 草稿的拖拽模块：只验「起拖有没有发生」，不真的造幽灵图/挂 window 监听
vi.mock('@/components/business/draft-image-drag', () => ({
  beginImageDrag: vi.fn(),
  wasJustDragged: vi.fn(() => false),
}));
// 内嵌 <svg> 栅格化在 jsdom 里没有真实图片解码：固定返回 PNG data URL，只验起拖链路
vi.mock('@/components/business/draft-svg-raster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/business/draft-svg-raster')>();
  return {
    ...actual,
    rasterizeSvgElement: vi.fn(async () => 'data:image/png;base64,RASTER-SVG'),
  };
});
// 白板依赖 canvas / ResizeObserver，jsdom 下用桩替代：只验证抽屉的展开/收起与 props 接线。
vi.mock('@/components/business/DraftWhiteboard', () => ({
  DraftWhiteboard: ({ questionId, persist }: { questionId: string; persist?: boolean }) => (
    <div data-testid="whiteboard-stub" data-question-id={questionId} data-persist={String(persist)} />
  ),
}));

const createMock = vi.mocked(createResearchQuestion);
const updateMock = vi.mocked(updateResearchPaperQuestion);
const legacyUpdateMock = vi.mocked(updateResearchQuestion);
const forkMock = vi.mocked(forkResearchPaperQuestion);
const materialMock = vi.mocked(updateResearchMaterial);
const uploadMock = vi.mocked(uploadResearchImage);
const deleteMock = vi.mocked(deleteResearchImages);
const tagOptionsMock = vi.mocked(getResearchTagOptions);
const toastMock = vi.mocked(toast);

const NEW_MATERIAL_URL = 'materials/chinese/newkey123456/content.md';

const FIXED_URL = '/uploads/research/a1b2.png';

function q(over: Partial<ResearchQuestionDetail> = {}): ResearchQuestionDetail {
  return {
    id: 42,
    questionNo: 3,
    type: 'choice',
    content: '题干原文',
    options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }],
    answer: 'B',
    explanation: '解析原文',
    approach: '思路原文',
    source: '某校',
    sourceYear: 2026,
    materialUrl: null,
    materialText: null,
    answerVerified: true,
    isActive: true,
    knowledgePoints: [],
    modelTags: [],
    ...over,
  };
}

function renderDrawer(
  question = q(), onClose = vi.fn(), onSaved = vi.fn(),
  sharedWith?: number[], onMaterialSaved = vi.fn(),
  extraProps: Partial<Parameters<typeof ResearchQuestionEditDrawer>[0]> = {},
) {
  return {
    onClose, onSaved, onMaterialSaved,
    ...render(
      <ResearchQuestionEditDrawer
        question={question}
        onClose={onClose}
        onSaved={onSaved}
        paperId={7}
        subjectId={1}
        subjectName="数学"
        sharedWith={sharedWith}
        onMaterialSaved={onMaterialSaved}
        {...extraProps}
      />,
    ),
  };
}

const field = (label: string) => screen.getByLabelText(label) as HTMLTextAreaElement;
const saveButton = () => screen.getByRole('button', { name: '保存' });
/** 确保「已对照原卷」处于勾选态（默认已勾选；若被取消则点回勾选）。 */
const checkSource = () => screen.getByLabelText('已对照原卷') as HTMLInputElement;
/** 把「已对照原卷」点到勾选态（默认已勾选则无需操作）。 */
const ensureChecked = () => {
  const box = checkSource();
  if (!box.checked) fireEvent.click(box);
};

/** 在指定字段的上传控件塞入文件（五个字段各自独立）。 */
function uploadInto(label: string, files: File[]) {
  const wrapper = field(label).closest('[data-field]') as HTMLElement;
  const input = within(wrapper).getByLabelText(`上传图片到${label}`) as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
}

function imageFile(name = 'x.png', type = 'image/png'): File {
  return new File(['bytes'], name, { type });
}

/** 抽屉本身和 ConfirmDialog 都带 role=dialog，且确认框嵌在抽屉内。
 *  两者 textContent 都含提示语，取最内层（aria-modal=true）的那个。 */
function confirmDialog() {
  const dialogs = screen.getAllByRole('dialog').filter((el) => el.textContent?.includes('丢弃未保存的修改？'));
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) throw new Error('未找到丢弃确认框');
  return dialog;
}

beforeEach(() => {
  uploadMock.mockReset().mockResolvedValue({ fileId: 1, url: FIXED_URL });
  tagOptionsMock.mockReset().mockResolvedValue({
    knowledgePoints: [
      { id: 1, name: '一次函数', parentKpId: null },
      { id: 2, name: '二次函数', parentKpId: null },
    ],
    modelTagCategories: [
      {
        category: 'geometry_synthesis',
        categoryName: '几何综合',
        modelDriven: true,
        models: [{ model: 'median_doubling', modelName: '倍长中线' }],
      },
      {
        category: 'application',
        categoryName: '实际应用',
        modelDriven: false,
        models: [{ model: 'function_modeling', modelName: '函数建模' }],
      },
    ],
  });
  materialMock.mockReset().mockResolvedValue({
    oldUrl: 'materials/chinese/oldkey123456/content.md',
    newUrl: NEW_MATERIAL_URL,
    note: 'doc_key old→new',
  });
  createMock.mockReset().mockResolvedValue({ questionId: 101, questionNo: 5 });
  updateMock.mockReset().mockResolvedValue({
    questionId: 42,
    cloned: false,
    question: { id: 42, answerVerified: true },
    changedFields: ['answer'],
    deletedImages: 0,
  });
  legacyUpdateMock.mockReset();
  forkMock.mockReset().mockResolvedValue({ questionId: 42, cloned: false });
  deleteMock.mockReset().mockResolvedValue({ deleted: 0, skipped: 0 });
  toastMock.mockClear();
  vi.mocked(beginImageDrag).mockClear();
});

// globals:false → @testing-library/react 不自动 cleanup，多用例必须自己清，否则 DOM 泄漏串命中。
afterEach(() => {
  cleanup();
});

describe('ResearchQuestionEditDrawer 保存禁用四个条件', () => {
  it('默认已勾选「已对照原卷」；显式取消勾选则保存禁用', async () => {
    const user = userEvent.setup();
    renderDrawer();

    // 默认已勾选：有变更即可保存
    expect(checkSource().checked).toBe(true);
    await user.type(field('标准答案'), 'C');
    expect(saveButton()).toBeEnabled();
    // 显式取消勾选 → 禁用
    await user.click(checkSource());
    expect(saveButton()).toBeDisabled();
    await user.click(checkSource());
    expect(saveButton()).toBeEnabled();
  });
  it('条件一：无任何字段变更，即便勾了「已对照原卷」仍禁用', () => {
    renderDrawer();
    ensureChecked();
    expect(saveButton()).toBeDisabled();
  });

  it('条件三：有上传在 flight 时禁用；上传完成后恢复可用', async () => {
    let finishUpload!: (value: { fileId: number; url: string }) => void;
    uploadMock.mockImplementation(() => new Promise((resolve) => { finishUpload = resolve; }));
    renderDrawer();
    ensureChecked();
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    expect(saveButton()).toBeEnabled();

    uploadInto('解析', [imageFile()]);
    expect(saveButton()).toBeDisabled();
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));

    await act(async () => { finishUpload({ fileId: 7, url: FIXED_URL }); });
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });

  it('条件四：saving 中禁用；成功后 onSaved 一次，body 只含变更字段 + note', async () => {
    let finishSave!: (value: ResearchPaperQuestionUpdateResult) => void;
    updateMock.mockImplementation(() => new Promise((resolve) => { finishSave = resolve; }));
    const { onSaved } = renderDrawer();
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.change(screen.getByPlaceholderText('备注（写审计）'), { target: { value: '对照原卷' } });
    ensureChecked();

    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock).toHaveBeenCalledWith(7, 42, {
      answer: 'A',
      confirmedSource: true,
      note: '对照原卷',
    });
    expect(saveButton()).toBeDisabled();
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () => {
      finishSave({
        questionId: 42, cloned: false,
        question: { id: 42, answerVerified: true }, changedFields: ['answer'], deletedImages: 0,
      });
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

describe('ResearchQuestionEditDrawer 状态机', () => {
  it('保存失败 → error + toast，抽屉仍在、可重试，不触发 onSaved', async () => {
    updateMock.mockRejectedValueOnce(new Error('服务异常'));
    const { onSaved } = renderDrawer();
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    ensureChecked();

    fireEvent.click(saveButton());
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('error', '服务异常'));
    expect(screen.getByRole('dialog')).toHaveAttribute('data-status', 'error');
    expect(onSaved).not.toHaveBeenCalled();
    expect(saveButton()).toBeEnabled(); // 可重试

    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(2));
  });

  it('选项 JSON 非法 → 停在可编辑态并提示，不调 PATCH', () => {
    renderDrawer();
    fireEvent.change(field('选项'), { target: { value: 'not json' } });
    ensureChecked();
    fireEvent.click(saveButton());
    expect(toastMock).toHaveBeenCalledWith('error', expect.stringContaining('选项'));
    expect(updateMock).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-status', 'editing');
  });
});

describe('ResearchQuestionEditDrawer 静态提示与预览', () => {
  const NOTICE = '本次修正仅影响之后的判题，不会修改已有作答记录、错题本、积分与掌握度。';

  it('常驻显示不回填提示，且不可关闭', () => {
    renderDrawer();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByText(/仅影响之后的判题/)).toBeInTheDocument();
    expect(document.querySelector('.static-notice')).toHaveTextContent(NOTICE);
  });

  it('编辑/上传后提示仍在', async () => {
    renderDrawer();
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    uploadInto('解析', [imageFile()]);
    await waitFor(() => expect(field('解析').value).toContain(FIXED_URL));
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it('预览走统一 markdown 管线：/uploads/ 路径原样透传，不补 /assets/', () => {
    renderDrawer(q({ explanation: '读图 ![示意](/uploads/research/old.png) 后作答' }));
    const img = within(screen.getByTestId('preview-explanation')).getByRole('img');
    expect(img).toHaveAttribute('src', '/uploads/research/old.png');
  });

  it('题干预览里的图能拖进右侧草稿（超阈值交给草稿拖拽模块）', () => {
    renderDrawer(q({ content: '看图 ![图](/uploads/research/stem.png) 作答' }));
    const img = within(screen.getByTestId('preview-content')).getByRole('img');

    fireEvent.pointerDown(img, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(img, { pointerId: 1, pointerType: 'mouse', clientX: 40, clientY: 10 });

    expect(beginImageDrag).toHaveBeenCalledWith({
      src: '/uploads/research/stem.png', pointerId: 1, clientX: 40, clientY: 10,
    });
  });

  it('题干预览里的内嵌 <svg> 能拖进右侧草稿（先栅格化成 PNG）', async () => {
    renderDrawer(q({
      content: '如图 <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg> 作答',
    }));
    const svg = screen.getByTestId('preview-content').querySelector('svg')!;

    fireEvent.pointerDown(svg, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(svg, { pointerId: 1, pointerType: 'mouse', clientX: 40, clientY: 10 });

    await waitFor(() => expect(beginImageDrag).toHaveBeenCalledWith({
      src: 'data:image/png;base64,RASTER-SVG', pointerId: 1, clientX: 40, clientY: 10,
    }));
  });

  it('解析里的图也能拖进草稿（教研对照解析图标注）', () => {
    renderDrawer(q({ explanation: '读图 ![示意](/uploads/research/a.png) 后作答' }));
    const img = within(screen.getByTestId('preview-explanation')).getByRole('img');

    fireEvent.pointerDown(img, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(img, { pointerId: 1, pointerType: 'mouse', clientX: 40, clientY: 10 });

    expect(beginImageDrag).toHaveBeenCalledWith({
      src: '/uploads/research/a.png', pointerId: 1, clientX: 40, clientY: 10,
    });
  });

  it('解析里的内嵌 <svg> 也能拖进草稿（栅格化为 PNG）', async () => {
    renderDrawer(q({
      explanation: '读图 <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg> 后作答',
    }));
    const svg = screen.getByTestId('preview-explanation').querySelector('svg')!;

    fireEvent.pointerDown(svg, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(svg, { pointerId: 1, pointerType: 'mouse', clientX: 40, clientY: 10 });

    await waitFor(() => expect(beginImageDrag).toHaveBeenCalledWith({
      src: 'data:image/png;base64,RASTER-SVG', pointerId: 1, clientX: 40, clientY: 10,
    }));
  });

  it('预览与学生端同一套管线：软换行保留，LaTeX / 原生 HTML / SVG 都渲染', () => {
    renderDrawer(q({
      explanation: '第一行\n第二行 $x^2$ <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
    }));
    const preview = screen.getByTestId('preview-explanation');

    expect(preview.querySelector('br')).not.toBeNull();      // remarkBreaks：单换行 = 换行
    expect(preview.querySelector('.katex')).not.toBeNull();  // $x^2$
    expect(preview.querySelector('svg')).not.toBeNull();     // 原生 SVG
  });
});

describe('ResearchQuestionEditDrawer 五字段 token 隔离', () => {
  it('在解析字段上传 → url 只出现在解析末尾，答案字段不变', async () => {
    renderDrawer();
    const answerBefore = field('标准答案').value;

    uploadInto('解析', [imageFile()]);
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(field('解析').value).toContain(FIXED_URL));

    expect(field('解析').value).toMatch(/!\[图1\]\(\/uploads\/research\/a1b2\.png\)$/);
    expect(field('标准答案').value).toBe(answerBefore);
    expect(field('题干').value).toBe('题干原文');
    expect(field('思路').value).toBe('思路原文');
  });

  it('答案字段上传不会污染解析字段；两字段可各自独立上传', async () => {
    uploadMock
      .mockResolvedValueOnce({ fileId: 1, url: '/uploads/research/answer.png' })
      .mockResolvedValueOnce({ fileId: 2, url: '/uploads/research/explain.png' });
    renderDrawer();

    uploadInto('标准答案', [imageFile('a.png')]);
    await waitFor(() => expect(field('标准答案').value).toContain('/uploads/research/answer.png'));
    expect(field('解析').value).toBe('解析原文');

    uploadInto('解析', [imageFile('b.png')]);
    await waitFor(() => expect(field('解析').value).toContain('/uploads/research/explain.png'));
    expect(field('标准答案').value).toContain('/uploads/research/answer.png');
  });

  it('切题时 abort 在途上传并重置为新题原值（占位清理）', async () => {
    const signals: AbortSignal[] = [];
    uploadMock.mockImplementation((_file, signal) => new Promise((_resolve, reject) => {
      signals.push(signal as AbortSignal);
      (signal as AbortSignal).addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const { rerender } = render(<ResearchQuestionEditDrawer question={q()} onClose={vi.fn()} onSaved={vi.fn()} paperId={7} subjectId={1} subjectName="数学" />);

    uploadInto('解析', [imageFile()]);
    await waitFor(() => expect(signals).toHaveLength(1));

    rerender(<ResearchQuestionEditDrawer question={q({ id: 43, explanation: '新题解析' })} onClose={vi.fn()} onSaved={vi.fn()} paperId={7} subjectId={1} subjectName="数学" />);
    await waitFor(() => expect(signals[0].aborted).toBe(true));
    expect(field('解析').value).toBe('新题解析');
    expect(field('解析').value).not.toContain('__UPLOAD_');
  });
});

describe('ResearchQuestionEditDrawer 取消清理', () => {
  it('dirty 时取消先弹确认框，确认前不删图、不关闭', async () => {
    const onClose = vi.fn();
    renderDrawer(q(), onClose);
    uploadInto('解析', [imageFile()]);
    await waitFor(() => expect(field('解析').value).toContain(FIXED_URL));
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    const dialog = confirmDialog();
    expect(within(dialog).getByText('丢弃未保存的修改？')).toBeInTheDocument();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('确认丢弃 → deleteResearchImages(仅会话 URL) + onClose', async () => {
    const onClose = vi.fn();
    renderDrawer(q(), onClose);
    uploadInto('解析', [imageFile()]);
    await waitFor(() => expect(field('解析').value).toContain(FIXED_URL));
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    const dialog = confirmDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith([FIXED_URL]));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('确认框点「取消」→ 不删图、不关闭、继续编辑', () => {
    const onClose = vi.fn();
    renderDrawer(q(), onClose);
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    const dialog = confirmDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    expect(deleteMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(field('标准答案').value).toBe('A');
  });

  it('无变更且无会话上传 → 直接关闭，不弹确认框、不调删除', () => {
    const onClose = vi.fn();
    renderDrawer(q(), onClose);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(deleteMock).not.toHaveBeenCalled();
  });
});

describe('ResearchQuestionEditDrawer 图片校验与软上限', () => {
  it('超过 6 张仍全部上传，只 toast「图片较多，建议精简」', async () => {
    uploadMock.mockImplementation(async () => ({
      fileId: 1,
      url: `${FIXED_URL}?n=${uploadMock.mock.calls.length}`,
    }));
    renderDrawer();
    const files = Array.from({ length: 7 }, (_, i) => imageFile(`p${i}.png`));

    uploadInto('解析', files);
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(7));
    expect(toastMock).toHaveBeenCalledWith('error', '图片较多，建议精简');
    expect((field('解析').value.match(/!\[图\d+\]\(/g) ?? [])).toHaveLength(7);
  });

  it('非 image/* 文件被忽略，不发起上传', () => {
    renderDrawer();
    uploadInto('解析', [imageFile('note.txt', 'text/plain')]);
    expect(uploadMock).not.toHaveBeenCalled();
    expect(field('解析').value).toBe('解析原文');
  });
});

describe('ResearchQuestionEditDrawer review 回归', () => {
  it('无选项题(options=null)只改 answer：保存成功且 PATCH 完全不带 options（不捏造假选项）', async () => {
    const { onSaved } = renderDrawer(q({ options: null, answer: '无答案' }));
    expect(field('选项').value).toBe(''); // null 渲染为空，不是字面 "null"

    fireEvent.change(field('标准答案'), { target: { value: 'B' } });
    ensureChecked();
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    const [paperId, id, body] = updateMock.mock.calls[0];
    expect(paperId).toBe(7);
    expect(id).toBe(42);
    expect(body).toEqual({ answer: 'B', confirmedSource: true });
    expect(Object.prototype.hasOwnProperty.call(body, 'options')).toBe(false);
    expect(toastMock).not.toHaveBeenCalled();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('原有选项的题把选项清空 → PATCH 显式 options:null（保持无选项题语义）', async () => {
    renderDrawer(q());
    fireEvent.change(field('选项'), { target: { value: '' } });
    ensureChecked();
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock).toHaveBeenCalledWith(7, 42, { options: null, confirmedSource: true });
  });

  it('无选项题补上合法选项 → PATCH 带解析后的数组', async () => {
    renderDrawer(q({ options: null }));
    fireEvent.change(field('选项'), { target: { value: '[{"label":"A","text":"甲"}]' } });
    ensureChecked();
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock).toHaveBeenCalledWith(7, 42, {
      options: [{ label: 'A', text: '甲' }], confirmedSource: true,
    });
  });

  it('切题后再编辑：新题其它字段不被旧题草稿覆盖（draftsRef 不得在 updater 里回写）', async () => {
    let finishUpload!: (value: { fileId: number; url: string }) => void;
    uploadMock.mockImplementation(() => new Promise((resolve) => { finishUpload = resolve; }));
    const { rerender } = render(
      <ResearchQuestionEditDrawer
        question={q({ id: 1, content: '旧题题干', answer: '旧答案', explanation: '旧解析', approach: '旧思路' })}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        paperId={7}
        subjectId={1}
        subjectName="数学"
      />,
    );
    // 旧题有在途上传：切题时占位清理的 updater 会真正干活，是 ref 被回写的最危险路径
    uploadInto('解析', [imageFile()]);
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));

    rerender(
      <ResearchQuestionEditDrawer
        question={q({ id: 2, content: '新题题干', answer: '新答案', explanation: '新解析', approach: '新思路' })}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        paperId={7}
        subjectId={1}
        subjectName="数学"
      />,
    );
    await waitFor(() => expect(field('解析').value).toBe('新解析'));
    await act(async () => { finishUpload({ fileId: 9, url: '/uploads/research/late.png' }); });

    fireEvent.change(field('思路'), { target: { value: '新思路-改' } });

    expect(field('思路').value).toBe('新思路-改');
    expect(field('题干').value).toBe('新题题干');
    expect(field('标准答案').value).toBe('新答案');
    expect(field('解析').value).toBe('新解析');
    expect(field('选项').value).toBe(JSON.stringify(q().options, null, 2));
  });

  it('选项为 JSON 文本域：无上传控件，拖拽图片也不会写进 JSON', () => {
    renderDrawer();
    const optionsWrapper = field('选项').closest('[data-field]') as HTMLElement;
    expect(within(optionsWrapper).queryByLabelText('上传图片到选项')).not.toBeInTheDocument();
    expect(within(optionsWrapper).queryByRole('button', { name: '上传图片' })).not.toBeInTheDocument();

    // markdown 字段仍保留上传控件（以 MARKDOWN_FIELDS 为准）
    const analysisWrapper = field('解析').closest('[data-field]') as HTMLElement;
    expect(within(analysisWrapper).getByRole('button', { name: '上传图片' })).toBeInTheDocument();

    fireEvent.drop(field('选项'), { dataTransfer: { files: [imageFile()], types: ['Files'] } });
    expect(uploadMock).not.toHaveBeenCalled();
    expect(field('选项').value).toBe(JSON.stringify(q().options, null, 2));
  });

  it('上传失败占位在预览中标红', async () => {
    uploadMock.mockRejectedValueOnce(new Error('网络错误'));
    renderDrawer();
    uploadInto('解析', [imageFile()]);
    await waitFor(() => expect(field('解析').value).toContain('上传失败'));

    const mark = screen.getByTestId('preview-explanation').querySelector('.research-upload-failure');
    expect(mark).not.toBeNull();
    expect(mark).toHaveTextContent('上传失败');
    expect(mark).toHaveStyle({ color: 'var(--error)' });
  });
});

// Task 1：右上角关闭按钮从文字改为 X 图标（仍走 requestCancel 的 dirty 确认）。
// 复用本文件既有的 renderDrawer / mocks / afterEach，不另起一套，避免 mock 冲突。
describe('ResearchQuestionEditDrawer 关闭按钮', () => {
  it('右上角是带 aria-label 的 X 图标按钮，不是文字按钮', () => {
    renderDrawer();
    const btn = screen.getByRole('button', { name: '关闭抽屉' });
    expect(btn.querySelector('svg')).not.toBeNull();
    expect(btn.textContent).toBe('');
  });

  it('干净态点 X → 关闭', () => {
    const { onClose } = renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '关闭抽屉' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('dirty 态点 X → 弹丢弃确认框，不直接关闭', () => {
    const { onClose } = renderDrawer();
    fireEvent.change(screen.getByRole('textbox', { name: '题干' }), {
      target: { value: '改过的题干' },
    });
    fireEvent.click(screen.getByRole('button', { name: '关闭抽屉' }));
    expect(screen.getByText('丢弃未保存的修改？')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// Task 2：左缘拖拽调宽。jsdom 无 PointerEvent 实现、getBoundingClientRect 恒 0，
// 这两个桩只在本 describe 内生效（beforeEach 装、afterEach restore），不污染上面 27 个用例。
describe('ResearchQuestionEditDrawer 拖拽调宽', () => {
  const MOCK_RECT = {
    width: 512, height: 800, x: 0, y: 0, top: 0, left: 0,
    right: 512, bottom: 800, toJSON: () => ({}),
  } as DOMRect;

  // defineProperty 装的桩 restoreAllMocks() 不会撤销；存原始 descriptor 手动还原，
  // 避免泄漏到本 describe 之后追加的用例（原属性若继承自原型则删掉自身属性还原继承）。
  let originalSetPointerCapture: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalSetPointerCapture = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'setPointerCapture');
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(MOCK_RECT);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalSetPointerCapture) {
      Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', originalSetPointerCapture);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
    }
  });

  /** 草稿默认展开时左缘拖拽条让位给栏间分割条：先收起草稿再测抽屉宽度。 */
  function collapseDraft() {
    fireEvent.click(screen.getByRole('button', { name: '收起草稿' }));
  }

  function dragSeparator(fromX: number, toX: number) {
    const sep = screen.getByRole('separator', { name: '调整抽屉宽度' });
    fireEvent.pointerDown(sep, { clientX: fromX, pointerId: 1, button: 0, pointerType: 'mouse' });
    fireEvent.pointerMove(sep, { clientX: toX, pointerId: 1 });
    fireEvent.pointerUp(sep, { clientX: toX, pointerId: 1 });
  }

  it('左缘有竖向拖拽条', () => {
    renderDrawer();
    collapseDraft();
    const sep = screen.getByRole('separator', { name: '调整抽屉宽度' });
    expect(sep).toHaveAttribute('aria-orientation', 'vertical');
  });

  it('向左拖变宽、向右拖变窄，并夹紧到 360..92vw', () => {
    renderDrawer();
    collapseDraft();
    dragSeparator(500, 400); // 512 + (500-400) = 612
    expect(screen.getByRole('dialog', { name: /编辑题目/ }).style.width).toBe('612px');
    dragSeparator(500, 900); // 512 + (500-900) = -388 → 夹紧到下限 360
    expect(screen.getByRole('dialog', { name: /编辑题目/ }).style.width).toBe('360px');
  });

  it('会话记忆：拖拽后卸载再挂载仍保留宽度', () => {
    const first = renderDrawer();
    collapseDraft();
    dragSeparator(500, 420); // 512 + 80 = 592
    expect(screen.getByRole('dialog', { name: /编辑题目/ }).style.width).toBe('592px');
    first.unmount();
    renderDrawer();
    collapseDraft();
    // 模块级 lastWidthPx 在单文件内共享，重挂载读回上次宽度
    expect(screen.getByRole('dialog', { name: /编辑题目/ }).style.width).toBe('592px');
  });
});

describe('ResearchQuestionEditDrawer 选项卡片点选', () => {
  it('选择题渲染选项卡片，正文走 markdown', () => {
    renderDrawer(q({ options: [
      { label: 'A', text: '**甲**选项' },
      { label: 'B', text: '乙选项' },
    ] }));
    const cards = screen.getByTestId('choice-options');
    expect(within(cards).getByRole('button', { name: '将A设为正确答案' })).toBeInTheDocument();
    expect(within(cards).getByRole('button', { name: '将B设为正确答案' })).toBeInTheDocument();
    expect(within(cards).getByText('甲').tagName).toBe('STRONG');
  });

  it('点 A → 标准答案为 A，A 卡片 aria-pressed=true', () => {
    renderDrawer(q({ answer: '' }));
    fireEvent.click(screen.getByRole('button', { name: '将A设为正确答案' }));
    expect(field('标准答案').value).toBe('A');
    expect(screen.getByRole('button', { name: '将A设为正确答案' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('再点 A → 取消选中，答案清空', () => {
    renderDrawer(q({ answer: '' }));
    const a = screen.getByRole('button', { name: '将A设为正确答案' });
    fireEvent.click(a);
    fireEvent.click(a);
    expect(field('标准答案').value).toBe('');
    expect(a).toHaveAttribute('aria-pressed', 'false');
  });

  it('多选题点 A、C → AC；再点 A → C', () => {
    renderDrawer(q({
      type: 'multi_choice',
      options: [
        { label: 'A', text: '甲' }, { label: 'B', text: '乙' }, { label: 'C', text: '丙' },
      ],
      answer: '',
    }));
    fireEvent.click(screen.getByRole('button', { name: '将A设为正确答案' }));
    fireEvent.click(screen.getByRole('button', { name: '将C设为正确答案' }));
    expect(field('标准答案').value).toBe('AC');
    fireEvent.click(screen.getByRole('button', { name: '将A设为正确答案' }));
    expect(field('标准答案').value).toBe('C');
  });

  it('改选项 JSON → 卡片即时新增 D', () => {
    renderDrawer();
    fireEvent.change(field('选项'), {
      target: { value: JSON.stringify([
        { label: 'A', text: '甲' }, { label: 'B', text: '乙' }, { label: 'D', text: '丁' },
      ]) },
    });
    expect(screen.getByRole('button', { name: '将D设为正确答案' })).toBeInTheDocument();
  });

  it('非选项题（fill_blank + options=null）→ 无卡片', () => {
    renderDrawer(q({ type: 'fill_blank', options: null }));
    expect(screen.queryByTestId('choice-options')).not.toBeInTheDocument();
  });

  it('选项 JSON 非法 → 无卡片且不抛错', () => {
    renderDrawer();
    fireEvent.change(field('选项'), { target: { value: '{ 不是合法 JSON' } });
    expect(screen.queryByTestId('choice-options')).not.toBeInTheDocument();
  });
});

describe('ResearchQuestionEditDrawer 草稿白板', () => {
  it('默认展开草稿：白板按题 ID 隔离、persist=false', () => {
    renderDrawer(q({ id: 42 }));

    const stub = screen.getByTestId('whiteboard-stub');
    expect(stub).toBeInTheDocument();
    expect(stub).toHaveAttribute('data-question-id', 'research-42');
    expect(stub).toHaveAttribute('data-persist', 'false');
  });

  it('默认展开草稿 → 抽屉加宽、出现可拖拽分割条；编辑字段仍在左栏', () => {
    renderDrawer();

    const aside = screen.getByRole('dialog', { name: /编辑题目/ }) as HTMLElement;
    expect(aside.className).toContain('w-[min(96vw,96rem)]');
    expect(screen.getByRole('separator', { name: '调整草稿宽度' })).toBeInTheDocument();
    // 草稿栏默认占约 2/3 总宽
    expect(screen.getByTestId('research-draft-whiteboard').style.width).toBe(`${200 / 3}%`);
    // 左栏编辑字段仍可编辑（草稿与编辑并存，不是替换）
    expect(field('题干')).toBeInTheDocument();
  });

  it('非理科（语文）默认收起草稿：不挂白板，可手动展开', () => {
    render(
      <ResearchQuestionEditDrawer
        question={q()}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        paperId={7}
        subjectId={1}
        subjectName="语文"
      />,
    );
    expect(screen.queryByTestId('whiteboard-stub')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开草稿' }));
    expect(screen.getByTestId('whiteboard-stub')).toBeInTheDocument();
  });

  it('点「收起草稿」→ 白板卸载；再点「展开草稿」→ 重新挂载（关闭即清空）', () => {
    renderDrawer();
    expect(screen.getByTestId('whiteboard-stub')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '收起草稿' }));
    expect(screen.queryByTestId('research-draft-whiteboard')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开草稿' }));
    expect(screen.getByTestId('whiteboard-stub')).toBeInTheDocument();
  });
});

// 2026-12-10：图片要落在光标处。此前追加到字段末尾，教研补图时得再手动剪切粘贴。
describe('ResearchQuestionEditDrawer 图片按光标插入', () => {
  it('粘贴图片落光标处，不追加到字段末尾', async () => {
    renderDrawer(q({ explanation: '甲乙丙' }));
    const el = field('解析');
    el.setSelectionRange(1, 1); // 光标在「甲」后

    fireEvent.paste(el, {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile() }],
      },
    });

    await waitFor(() => expect(el.value).toContain(FIXED_URL));
    expect(el.value).toBe(`甲\n![图1](${FIXED_URL})\n乙丙`);
  });

  it('上传按钮同样按当前光标插入', async () => {
    renderDrawer(q({ explanation: '甲乙丙' }));
    const el = field('解析');
    el.setSelectionRange(2, 2); // 光标在「乙」后
    fireEvent.focus(el); // 模拟教研先点进字段（上传按钮会夺走焦点，靠这次焦点记下光标）

    uploadInto('解析', [imageFile()]);

    await waitFor(() => expect(el.value).toContain(FIXED_URL));
    expect(el.value).toBe(`甲乙\n![图1](${FIXED_URL})\n丙`);
  });

  it('光标在末尾时行为与原来一致（追加到末尾）', async () => {
    const { onSaved } = renderDrawer(q({ explanation: '解析原文' }));
    const el = field('解析');
    el.setSelectionRange(el.value.length, el.value.length);

    uploadInto('解析', [imageFile()]);

    await waitFor(() => expect(el.value).toBe(`解析原文\n![图1](${FIXED_URL})`));
    expect(onSaved).not.toHaveBeenCalled();
  });
});

// 2026-12-10：管线把 short_answer 误识别成 true_false 时，只能在库里改；现在抽屉可改题型。
describe('ResearchQuestionEditDrawer 题型可改', () => {
  it('下拉显示当前题型；改题型本身算变更并随保存提交', async () => {
    renderDrawer(q({ type: 'true_false', options: null, answer: '正确' }));
    const select = screen.getByLabelText('题型') as HTMLSelectElement;
    expect(select.value).toBe('true_false');
    expect(saveButton()).toBeDisabled();

    fireEvent.change(select, { target: { value: 'short_answer' } });
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      type: 'short_answer', confirmedSource: true,
    }));
  });

  it('题型下拉包含数学四类综合题（几综/代综/新定义/圆综）且可保存', async () => {
    renderDrawer(q({ type: 'short_answer', options: null }));
    const select = screen.getByLabelText('题型') as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => [o.value, o.textContent]);
    expect(options).toEqual(expect.arrayContaining([
      ['geometry_synthesis', '几综'],
      ['algebra_synthesis', '代综'],
      ['new_definition', '新定义'],
      ['circle_synthesis', '圆综'],
    ]));

    fireEvent.change(select, { target: { value: 'geometry_synthesis' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      type: 'geometry_synthesis', confirmedSource: true,
    }));
  });

  it('改题型即时切换选项卡片（判断/选择/多选 ↔ 简答）', () => {
    renderDrawer(q({ type: 'true_false' }));
    expect(screen.getByTestId('choice-options')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('题型'), { target: { value: 'short_answer' } });
    expect(screen.queryByTestId('choice-options')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('题型'), { target: { value: 'multi_choice' } });
    expect(screen.getByTestId('choice-options')).toBeInTheDocument();
  });

  it('卡住的是白名单外的旧题型时，下拉仍显示原值而不是空白', () => {
    renderDrawer(q({ type: 'essay' }));
    const select = screen.getByLabelText('题型') as HTMLSelectElement;
    expect(select.value).toBe('essay');
  });

  it('切题时题型草稿重置为新题题型', () => {
    const { rerender } = render(
      <ResearchQuestionEditDrawer question={q({ id: 1, type: 'true_false' })} onClose={vi.fn()} onSaved={vi.fn()} paperId={7} subjectId={1} subjectName="数学" />,
    );
    fireEvent.change(screen.getByLabelText('题型'), { target: { value: 'short_answer' } });

    rerender(
      <ResearchQuestionEditDrawer question={q({ id: 2, type: 'fill_blank' })} onClose={vi.fn()} onSaved={vi.fn()} paperId={7} subjectId={1} subjectName="数学" />,
    );
    expect((screen.getByLabelText('题型') as HTMLSelectElement).value).toBe('fill_blank');
  });
});

// ---- 共享资料（正式版：双击编辑、点区块外确认修改、保存走管线 CLI 真实落盘）----
// useMaterialDoc 有模块级 URL 缓存：各用例用不同 URL，避免相互串数据。
const MATERIAL_MD = '## 黄河的味道\n\n(1)站在壶口瀑布前,正文段落一。\n';
const EDITED_MD = '## 黄河的味道\n\n(1)修订后的正文。\n';

function stubMaterialFetch() {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    text: async () => MATERIAL_MD,
  })) as unknown as typeof fetch);
}

/** 双击预览进入编辑态，返回源码 textarea。调用前需等材料加载完成。 */
async function enterEdit(): Promise<HTMLTextAreaElement> {
  await waitFor(() => expect(screen.getByText('黄河的味道')).toBeInTheDocument());
  fireEvent.doubleClick(screen.getByTestId('material-preview'));
  return screen.getByLabelText('共享资料源码') as HTMLTextAreaElement;
}

describe('共享资料编辑（正式保存）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('有 materialUrl 时渲染共享资料预览：正文来自外置文档拉取', async () => {
    stubMaterialFetch();
    renderDrawer(q({ materialUrl: 'materials/chinese/mat-a/content.md' }));
    expect(screen.getByText('共享资料')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('黄河的味道')).toBeInTheDocument());
    expect(screen.getByText('(1)站在壶口瀑布前,正文段落一。')).toBeInTheDocument();
  });

  it('无 materialUrl（数学题等）不渲染共享资料区块', () => {
    renderDrawer(q());
    expect(screen.queryByText('共享资料')).not.toBeInTheDocument();
  });

  it('共享资料旁有帮助按钮：点开显示波浪线/加点字/下划线/加粗写法，再点收起', async () => {
    stubMaterialFetch();
    renderDrawer(q({ materialUrl: 'materials/chinese/mat-g/content.md' }));
    expect(screen.queryByTestId('material-help')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '材料标记帮助' }));
    const help = screen.getByTestId('material-help');
    expect(help).toHaveTextContent('波浪线');
    expect(help).toHaveTextContent(
      '<span style="text-decoration: underline wavy; text-underline-offset: 4px;">水稻种植史</span>',
    );
    expect(help).toHaveTextContent('加点字');
    expect(help).toHaveTextContent('<span class="cn-emphasis-dot">');
    expect(help).toHaveTextContent('下划线');
    expect(help).toHaveTextContent('<u>嘉年华</u>');
    expect(help).toHaveTextContent('加粗字');
    expect(help).toHaveTextContent('**加粗文字**');

    fireEvent.click(screen.getByRole('button', { name: '材料标记帮助' }));
    expect(screen.queryByTestId('material-help')).not.toBeInTheDocument();
  });

  it('双击预览进入编辑态：textarea 是文档原文，并提示共享题号', async () => {
    stubMaterialFetch();
    renderDrawer(q({ materialUrl: 'materials/chinese/mat-b/content.md' }), vi.fn(), vi.fn(), [21, 22, 23]);
    const ta = await enterEdit();
    expect(ta.value).toBe(MATERIAL_MD);
    expect(
      screen.getByText('与第 21、22、23 题共享，保存将同时影响 4 题'),
    ).toBeInTheDocument();
  });

  it('内容未变时点区块外：静默退出编辑，不弹确认、不调接口', async () => {
    stubMaterialFetch();
    renderDrawer(q({ materialUrl: 'materials/chinese/mat-c/content.md' }));
    await enterEdit();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByLabelText('共享资料源码')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认' })).not.toBeInTheDocument();
    expect(materialMock).not.toHaveBeenCalled();
  });

  it('改动后点区块外弹确认：确认→调接口、成功 Toast、回传新 URL 并退出编辑', async () => {
    stubMaterialFetch();
    const { onMaterialSaved } = renderDrawer(
      q({ materialUrl: 'materials/chinese/mat-d/content.md' }),
      vi.fn(), vi.fn(), [21, 22, 23],
    );
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);

    // 确认弹窗带影响面说明
    expect(
      screen.getByText(/第 21、22、23 题与本题共用该资料，将一并更新/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(materialMock).toHaveBeenCalledWith({
      url: 'materials/chinese/mat-d/content.md',
      content: EDITED_MD,
      paperId: 7,
      confirmedSource: true,
      note: undefined,
    }));
    await waitFor(() => expect(onMaterialSaved).toHaveBeenCalledWith(NEW_MATERIAL_URL));
    expect(toastMock).toHaveBeenCalledWith(
      'success', '共享资料已保存，共用该资料的题目已同步');
    await waitFor(() =>
      expect(screen.queryByLabelText('共享资料源码')).not.toBeInTheDocument());
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('确认弹窗点取消：丢弃草稿回预览，不调接口', async () => {
    stubMaterialFetch();
    renderDrawer(q({ materialUrl: 'materials/chinese/mat-e/content.md' }));
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);
    // 抽屉本身和 ConfirmDialog 都带 role=dialog，且确认框嵌在抽屉内：取最内层
    const dialogs = screen.getAllByRole('dialog')
      .filter((el) => el.textContent?.includes('保存共享资料的修改'));
    const dialog = dialogs[dialogs.length - 1];
    expect(dialog).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(materialMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('共享资料源码')).not.toBeInTheDocument();
  });

  it('接口失败：错误 Toast，留在编辑态草稿不丢', async () => {
    stubMaterialFetch();
    materialMock.mockRejectedValueOnce(new Error('材料写入失败（CLI 退出 2）'));
    renderDrawer(q({ materialUrl: 'materials/chinese/mat-f/content.md' }));
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(
      'error', '材料写入失败（CLI 退出 2）'));
    const stillEditing = screen.getByLabelText('共享资料源码') as HTMLTextAreaElement;
    expect(stillEditing.value).toBe(EDITED_MD);
  });
});

// 2026-12-10 事故回归：纯标记修改不换 doc_key → 原地重写同一 URL；
// useMaterialDoc 的模块缓存若不失效，保存后预览还是旧文，再次编辑从旧底稿起步，
// 保存即覆盖上次修改（《说"闲"道"忙"》19:06 的内容被 19:08 覆盖）。
describe('共享资料原地保存（URL 不变）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('保存后预览刷新为新正文，再次编辑从新正文起步', async () => {
    const URL = 'materials/chinese/mat-h/content.md';
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      text: async () => (calls++ === 0 ? 'v1原文' : 'v2正文'),
    })) as unknown as typeof fetch);
    materialMock.mockResolvedValueOnce({ oldUrl: URL, newUrl: URL, note: 'doc_key 不变' });

    renderDrawer(q({ materialUrl: URL }));
    await waitFor(() => expect(screen.getByText('v1原文')).toBeInTheDocument());

    fireEvent.doubleClick(screen.getByTestId('material-preview'));
    fireEvent.change(screen.getByLabelText('共享资料源码'), { target: { value: 'v2正文' } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(materialMock).toHaveBeenCalledTimes(1));
    // 缓存必须失效并重拉：预览显示保存后的新正文
    await waitFor(() => expect(screen.getByText('v2正文')).toBeInTheDocument());
    // 再次编辑的起点是新正文，不是缓存里的旧底稿
    fireEvent.doubleClick(screen.getByTestId('material-preview'));
    expect((screen.getByLabelText('共享资料源码') as HTMLTextAreaElement).value).toBe('v2正文');
  });
});

// 私有资料（material_text）：只属本题，保存走题目 PATCH，不触发共享资料的 worker。
// 私有资料（material_text）：与题干同口径的常驻文本框；没有材料时为空框，直接补录。
// 位置固定在题干/选项之后、答案之前。
describe('私有资料编辑', () => {
  const PRIVATE = '私有资料第一段\n\n私有资料第二段';

  it('始终渲染文本框：有值显示原文，无值是空框（没有额外入口按钮）', () => {
    const { unmount } = renderDrawer(q({ materialText: PRIVATE }));
    expect(field('私有资料').value).toBe(PRIVATE);
    unmount();

    renderDrawer(q());
    expect(field('私有资料').value).toBe('');
    expect(screen.queryByTestId('private-material-add')).not.toBeInTheDocument();
  });

  it('与共享资料可同时存在，顺序为 题干 → 选项 → 共享资料 → 私有资料 → 答案', async () => {
    stubMaterialFetch();
    renderDrawer(q({
      materialUrl: 'materials/chinese/mat-private/content.md',
      materialText: PRIVATE,
    }));
    await waitFor(() => expect(screen.getByText('黄河的味道')).toBeInTheDocument());

    const order = ['content', 'options', 'shared-material', 'materialText', 'answer']
      .map((key) => document.querySelector(`[data-field="${key}"]`));
    expect(order.every(Boolean)).toBe(true);
    for (let i = 1; i < order.length; i += 1) {
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('修改后点底部保存：随五字段一起 PATCH materialText', async () => {
    renderDrawer(q({ materialText: PRIVATE }));
    fireEvent.change(field('私有资料'), { target: { value: '修订后的私有资料' } });
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      materialText: '修订后的私有资料',
      confirmedSource: true,
    }));
    expect(materialMock).not.toHaveBeenCalled();
  });

  it('原本没有私有资料：空框直接输入后保存，materialText 从 null 补上', async () => {
    renderDrawer(q());
    fireEvent.change(field('私有资料'), { target: { value: '新补的私有资料' } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      materialText: '新补的私有资料',
      confirmedSource: true,
    }));
  });

  it('清空后保存 → materialText 传 null（后端写 SQL NULL）', async () => {
    renderDrawer(q({ materialText: PRIVATE }));
    fireEvent.change(field('私有资料'), { target: { value: '   ' } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42,
      expect.objectContaining({ materialText: null })));
  });

  it('未改动时保存按钮保持禁用（不会因空私有资料误判为 dirty）', () => {
    renderDrawer(q());
    expect(field('私有资料').value).toBe('');
    expect(saveButton()).toBeDisabled();
  });
});

describe('ResearchQuestionEditDrawer 知识点与中考模型', () => {
  it('回显当前知识点与模型标签，未改动时保存禁用', async () => {
    renderDrawer(q({
      knowledgePoints: [{ id: 1, name: '一次函数' }],
      modelTags: [{
        category: 'geometry_synthesis', categoryName: '几何综合',
        model: 'median_doubling', modelName: '倍长中线', source: 'llm', confidence: 0.95,
      }],
    }));

    const kp = await screen.findByLabelText('知识点 一次函数') as HTMLInputElement;
    expect(kp.checked).toBe(true);
    expect((screen.getByLabelText('知识点 二次函数') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('几何综合 倍长中线') as HTMLInputElement).checked).toBe(true);
    expect(saveButton()).toBeDisabled();
  });

  it('勾选知识点 + 模型后保存：body 带 knowledgePointIds 与 modelTags', async () => {
    renderDrawer(q({ knowledgePoints: [{ id: 1, name: '一次函数' }] }));
    const second = await screen.findByLabelText('知识点 二次函数') as HTMLInputElement;
    fireEvent.click(second);
    const model = screen.getByLabelText('几何综合 倍长中线') as HTMLInputElement;
    fireEvent.click(model);
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      knowledgePointIds: [1, 2],
      modelTags: [{ category: 'geometry_synthesis', model: 'median_doubling' }],
      confirmedSource: true,
    }));
  });

  it('取消全部模型标签后保存：传 modelTags: []（人工清空并锁定）', async () => {
    renderDrawer(q({
      knowledgePoints: [{ id: 1, name: '一次函数' }],
      modelTags: [{
        category: 'geometry_synthesis', categoryName: '几何综合',
        model: 'median_doubling', modelName: '倍长中线', source: 'llm', confidence: 0.95,
      }],
    }));
    const model = await screen.findByLabelText('几何综合 倍长中线') as HTMLInputElement;
    fireEvent.click(model);
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      modelTags: [],
      confirmedSource: true,
    }));
  });

  it('非数学不渲染中考模型区（后端返回空模型大类）', async () => {
    tagOptionsMock.mockResolvedValueOnce({
      knowledgePoints: [{ id: 1, name: '一次函数', parentKpId: null }],
      modelTagCategories: [],
    });
    renderDrawer(q());
    await screen.findByLabelText('知识点 一次函数');
    expect(screen.queryByText('中考模型')).toBeNull();
  });
});

describe('ResearchQuestionEditDrawer 题干粘贴自动拆选项', () => {
  const FULL = '下列说法正确的是（ ）\nA. 选项甲\nB. 选项乙\nC. 选项丙\nD. 选项丁';
  const PARSED_OPTIONS = [
    { label: 'A', text: '选项甲' },
    { label: 'B', text: '选项乙' },
    { label: 'C', text: '选项丙' },
    { label: 'D', text: '选项丁' },
  ];

  function renderCreate() {
    return render(
      <ResearchQuestionEditDrawer
        question={null}
        createQuestionNo={5}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        paperId={7}
        subjectId={1}
        subjectName="数学"
      />,
    );
  }

  it('新增题选择题：题干粘贴整段 → 拆出题干与选项，卡片出现并可保存', async () => {
    renderCreate();
    const content = field('题干');
    fireEvent.paste(content, { clipboardData: { getData: () => FULL } });

    expect(field('题干').value).toBe('下列说法正确的是（ ）');
    expect(JSON.parse(field('选项').value)).toEqual(PARSED_OPTIONS);
    expect(screen.getByTestId('choice-options')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '将A设为正确答案' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '将B设为正确答案' }));
    const createButton = screen.getByRole('button', { name: '创建' });
    expect(createButton).toBeEnabled();
    fireEvent.click(createButton);
    await waitFor(() => expect(createMock).toHaveBeenCalledWith(7, expect.objectContaining({
      questionNo: 5,
      type: 'choice',
      content: '下列说法正确的是（ ）',
      options: PARSED_OPTIONS,
      answer: 'B',
    })));
  });

  it('手打进题干后失焦也会拆；A–B 等不完整序列保持原文不动', () => {
    renderCreate();
    const content = field('题干');
    fireEvent.change(content, { target: { value: FULL } });
    expect(field('选项').value).toBe('');
    fireEvent.blur(content);

    expect(field('题干').value).toBe('下列说法正确的是（ ）');
    expect(JSON.parse(field('选项').value)).toEqual(PARSED_OPTIONS);

    cleanup();
    renderCreate();
    fireEvent.change(field('题干'), { target: { value: '题干 A. 甲 B. 乙' } });
    fireEvent.blur(field('题干'));
    expect(field('题干').value).toBe('题干 A. 甲 B. 乙');
    expect(field('选项').value).toBe('');
  });

  it('小问记录（subNo=1）三项单选：失焦把题干里的 A–C 选项拆到选项字段', () => {
    const text = '(1)“聚众心”材料体现了中国式现代化。(2分)\n'
      + 'A.人与自然和谐共生\n'
      + 'B.物质文明和精神文明相协调\n'
      + 'C.走和平发展道路';
    renderDrawer(q({ type: 'choice', subNo: 1, options: null, content: text }));
    fireEvent.blur(field('题干'));
    expect(field('题干').value).toBe('(1)“聚众心”材料体现了中国式现代化。(2分)');
    expect(JSON.parse(field('选项').value)).toEqual([
      { label: 'A', text: '人与自然和谐共生' },
      { label: 'B', text: '物质文明和精神文明相协调' },
      { label: 'C', text: '走和平发展道路' },
    ]);
  });

  it('已有选项不覆盖；非选择题不拆', () => {
    const existing = [{ label: 'A', text: '旧甲' }, { label: 'B', text: '旧乙' }];
    renderDrawer(q({ options: existing }));
    fireEvent.paste(field('题干'), { clipboardData: { getData: () => FULL } });
    expect(JSON.parse(field('选项').value)).toEqual(existing);
    expect(field('题干').value).toBe('题干原文');

    cleanup();
    renderDrawer(q({ type: 'fill_blank', options: null, answer: '答案' }));
    fireEvent.change(field('题干'), { target: { value: FULL } });
    fireEvent.blur(field('题干'));
    expect(field('题干').value).toBe(FULL);
    expect(field('选项').value).toBe('');
  });
});

describe('ResearchQuestionEditDrawer 写时复制编辑与共享资料 fork', () => {
  it('shared=true 显示副本提示；shared 未传/false 或新建模式不显示', () => {
    renderDrawer(q(), vi.fn(), vi.fn(), undefined, vi.fn(), { shared: true });
    expect(screen.getByTestId('paper-question-clone-notice'))
      .toHaveTextContent('本题被其它试卷引用，保存时可选择生成新题或更新原题');
    cleanup();

    renderDrawer(q());
    expect(screen.queryByTestId('paper-question-clone-notice')).not.toBeInTheDocument();
    cleanup();

    render(
      <ResearchQuestionEditDrawer
        question={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        paperId={7}
        subjectId={1}
        subjectName="数学"
        shared
      />,
    );
    expect(screen.queryByTestId('paper-question-clone-notice')).not.toBeInTheDocument();
  });

  it('共享题保存先弹窗选择：生成新题传 sharedEditMode=clone，更新原题传 update_original', async () => {
    renderDrawer(q(), vi.fn(), vi.fn(), undefined, vi.fn(), { shared: true });
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.click(saveButton());

    expect(screen.getByTestId('shared-save-dialog')).toBeInTheDocument();
    expect(updateMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('shared-save-clone'));

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      answer: 'A', confirmedSource: true, sharedEditMode: 'clone',
    }));
    cleanup();

    updateMock.mockClear();
    renderDrawer(q(), vi.fn(), vi.fn(), undefined, vi.fn(), { shared: true });
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.click(saveButton());
    fireEvent.click(screen.getByTestId('shared-save-update'));

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      answer: 'A', confirmedSource: true, sharedEditMode: 'update_original',
    }));
  });

  it('共享题保存弹窗取消 → 不发请求、留在编辑态', () => {
    renderDrawer(q(), vi.fn(), vi.fn(), undefined, vi.fn(), { shared: true });
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.click(saveButton());
    fireEvent.click(within(screen.getByTestId('shared-save-dialog')).getByRole('button', { name: '取消' }));

    expect(screen.queryByTestId('shared-save-dialog')).not.toBeInTheDocument();
    expect(updateMock).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-status', 'editing');
  });

  it('编辑保存走 updateResearchPaperQuestion(paperId, questionId, body)，旧 PATCH 不被调用', async () => {
    renderDrawer();
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 42, {
      answer: 'A', confirmedSource: true,
    }));
    expect(legacyUpdateMock).not.toHaveBeenCalled();
  });

  it('保存命中 404 → toast + onStale，不进入 error 态', async () => {
    updateMock.mockRejectedValueOnce(new ApiError(1001, '题目不在本卷', false, 404));
    const onStale = vi.fn();
    renderDrawer(q(), vi.fn(), vi.fn(), undefined, vi.fn(), { onStale });
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalledWith('error', '题目不在本卷');
    expect(screen.getByRole('dialog')).not.toHaveAttribute('data-status', 'error');
  });

  it('保存命中 409/4202 → toast 后端文案、不调 onStale、保存按钮仍可重试', async () => {
    const msg = '本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试';
    updateMock.mockRejectedValueOnce(new ApiError(4202, msg, false, 409));
    const onStale = vi.fn();
    renderDrawer(q(), vi.fn(), vi.fn(), undefined, vi.fn(), { onStale });
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('error', msg));
    expect(onStale).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-status', 'error');
    expect(saveButton()).toBeEnabled();
  });

  it('共享题保存共享资料：先 fork 当前题（新 id 生效、提示消失），再调材料接口', async () => {
    stubMaterialFetch();
    const URL = 'materials/chinese/mat-fork/content.md';
    forkMock.mockResolvedValueOnce({ questionId: 888, cloned: true });
    const onQuestionForked = vi.fn();
    renderDrawer(
      q({ materialUrl: URL }), vi.fn(), vi.fn(), undefined, vi.fn(),
      { shared: true, onQuestionForked },
    );
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(materialMock).toHaveBeenCalledTimes(1));
    expect(forkMock).toHaveBeenCalledWith(7, 42);
    expect(onQuestionForked).toHaveBeenCalledWith(888);
    expect(forkMock.mock.invocationCallOrder[0])
      .toBeLessThan(materialMock.mock.invocationCallOrder[0]);
    await waitFor(() =>
      expect(screen.queryByTestId('paper-question-clone-notice')).not.toBeInTheDocument());

    // 后续保存题目用 fork 后的新 id
    fireEvent.change(field('标准答案'), { target: { value: 'A' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith(7, 888, {
      answer: 'A', confirmedSource: true,
    }));
  });

  it('cohort 按「当前题 → 兄弟题」顺序逐个 fork，全部成功后才调材料接口', async () => {
    stubMaterialFetch();
    const URL = 'materials/chinese/mat-cohort/content.md';
    forkMock.mockImplementation((_paperId: number, id: number) =>
      Promise.resolve({ questionId: id === 42 ? 900 : id, cloned: id === 42 }));
    renderDrawer(
      q({ materialUrl: URL }), vi.fn(), vi.fn(), [20, 21], vi.fn(),
      { shared: true, materialCohortSharedIds: [77, 78] },
    );
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(materialMock).toHaveBeenCalledTimes(1));
    expect(forkMock.mock.calls).toEqual([[7, 42], [7, 77], [7, 78]]);
    const lastForkOrder = forkMock.mock.invocationCallOrder[2];
    expect(lastForkOrder).toBeLessThan(materialMock.mock.invocationCallOrder[0]);
  });

  it('当前题不共享但兄弟题共享：仍先 fork 兄弟题再调材料接口', async () => {
    stubMaterialFetch();
    const URL = 'materials/chinese/mat-sibling/content.md';
    renderDrawer(
      q({ materialUrl: URL }), vi.fn(), vi.fn(), undefined, vi.fn(),
      { shared: false, materialCohortSharedIds: [77] },
    );
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(materialMock).toHaveBeenCalledTimes(1));
    expect(forkMock.mock.calls).toEqual([[7, 77]]);
    expect(forkMock.mock.invocationCallOrder[0])
      .toBeLessThan(materialMock.mock.invocationCallOrder[0]);
  });

  it('中途 fork 失败立即中止：不再 fork 后续、不调材料接口、留材料编辑态；404 触发 onStale，409 不触发', async () => {
    stubMaterialFetch();
    const URL = 'materials/chinese/mat-abort/content.md';
    for (const [error, expectStale] of [
      [new ApiError(1001, '题目不在本卷', false, 404), true],
      [new ApiError(4202, '本卷存在未交卷的考试', false, 409), false],
    ] as const) {
      forkMock.mockReset();
      forkMock.mockResolvedValueOnce({ questionId: 77, cloned: false });
      forkMock.mockRejectedValueOnce(error);
      materialMock.mockClear();
      toastMock.mockClear();
      const onStale = vi.fn();
      const { unmount } = renderDrawer(
        q({ materialUrl: URL }), vi.fn(), vi.fn(), undefined, vi.fn(),
        { shared: false, materialCohortSharedIds: [77, 78], onStale },
      );
      const ta = await enterEdit();
      fireEvent.change(ta, { target: { value: EDITED_MD } });
      fireEvent.mouseDown(document.body);
      fireEvent.click(screen.getByRole('button', { name: '确认' }));

      await waitFor(() => expect(toastMock).toHaveBeenCalledWith('error', error.message));
      expect(forkMock.mock.calls).toEqual([[7, 77], [7, 78]]);
      expect(materialMock).not.toHaveBeenCalled();
      expect((screen.getByLabelText('共享资料源码') as HTMLTextAreaElement).value).toBe(EDITED_MD);
      if (expectStale) expect(onStale).toHaveBeenCalledTimes(1);
      else expect(onStale).not.toHaveBeenCalled();
      unmount();
      cleanup();
      document.body.innerHTML = '';
    }
  });

  it('fork 返回 cloned=false 幂等：不改 activeQuestionId、不二次克隆', async () => {
    stubMaterialFetch();
    const URL = 'materials/chinese/mat-idem/content.md';
    forkMock.mockResolvedValue({ questionId: 42, cloned: false });
    const onQuestionForked = vi.fn();
    renderDrawer(
      q({ materialUrl: URL }), vi.fn(), vi.fn(), undefined, vi.fn(),
      { shared: true, onQuestionForked },
    );
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(materialMock).toHaveBeenCalledTimes(1));
    expect(onQuestionForked).not.toHaveBeenCalled();
    expect(forkMock).toHaveBeenCalledTimes(1);

    // isShared 已置 false：再次编辑保存共享资料不会再 fork
    const ta2 = await enterEdit();
    fireEvent.change(ta2, { target: { value: `${EDITED_MD}\n再改一次` } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(materialMock).toHaveBeenCalledTimes(2));
    expect(forkMock).toHaveBeenCalledTimes(1);
  });

  it('当前题独占且无共享兄弟：保存共享资料不 fork；材料接口 404 → onStale 且留编辑态', async () => {
    stubMaterialFetch();
    const URL = 'materials/chinese/mat-404/content.md';
    materialMock.mockRejectedValueOnce(new ApiError(1001, '题目不在本卷', false, 404));
    const onStale = vi.fn();
    renderDrawer(
      q({ materialUrl: URL }), vi.fn(), vi.fn(), undefined, vi.fn(), { onStale },
    );
    const ta = await enterEdit();
    fireEvent.change(ta, { target: { value: EDITED_MD } });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith('error', '题目不在本卷'));
    expect(forkMock).not.toHaveBeenCalled();
    expect(onStale).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('共享资料源码') as HTMLTextAreaElement).value).toBe(EDITED_MD);
  });
});
