import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildResearchPaperMarkdown,
  buildResearchPaperPackage,
  exportResearchPaperMarkdown,
  researchExportFilename,
} from '../researchPaperExport';
import type { ResearchQuestionDetail } from '@/services/api';

function q(over: Partial<ResearchQuestionDetail> = {}): ResearchQuestionDetail {
  return {
    id: 1,
    questionNo: 1,
    type: 'choice',
    content: '题干',
    options: null,
    answer: 'A',
    explanation: null,
    approach: null,
    source: null,
    sourceYear: null,
    materialUrl: null,
    materialText: null,
    answerVerified: true,
    isActive: true,
    knowledgePoints: [],
    modelTags: [],
    ...over,
  };
}

function textRes(body: string, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as unknown as Response;
}

function imgRes(type = 'image/png', bytes = 'x'): Response {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob([bytes], { type }),
  } as unknown as Response;
}

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
    reader.readAsArrayBuffer(blob);
  });
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

async function readStoredZip(blob: Blob): Promise<Array<{ path: string; data: Uint8Array }>> {
  const bytes = await blobBytes(blob);
  const decoder = new TextDecoder();
  const eocdOffset = bytes.length - 22;
  expect(readU32(bytes, eocdOffset)).toBe(0x06054b50);
  const total = readU16(bytes, eocdOffset + 10);
  const centralOffset = readU32(bytes, eocdOffset + 16);
  const entries: Array<{ path: string; data: Uint8Array }> = [];
  let cursor = centralOffset;
  for (let i = 0; i < total; i += 1) {
    expect(readU32(bytes, cursor)).toBe(0x02014b50);
    const size = readU32(bytes, cursor + 20);
    const nameLength = readU16(bytes, cursor + 28);
    const extraLength = readU16(bytes, cursor + 30);
    const commentLength = readU16(bytes, cursor + 32);
    const localOffset = readU32(bytes, cursor + 42);
    const path = decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    expect(readU32(bytes, localOffset)).toBe(0x04034b50);
    const localNameLength = readU16(bytes, localOffset + 26);
    const localExtraLength = readU16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.push({ path, data: bytes.slice(dataStart, dataStart + size) });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

describe('buildResearchPaperMarkdown 输出结构与材料顺序', () => {
  it('语文/英语：公共材料→题干→私有材料→选项，题号含 subNo，公共材料每题重复', async () => {
    const fetchMock = vi.fn(async () => textRes('共享阅读材料正文'));
    const questions = [
      q({
        id: 1, questionNo: 12, subNo: 1,
        materialUrl: 'materials/chinese/demo/content.md',
        materialText: '私有材料甲', content: '题干甲',
        options: [{ label: 'A', text: '选项甲' }],
      }),
      q({
        id: 2, questionNo: 12, subNo: 2,
        materialUrl: 'materials/chinese/demo/content.md',
        materialText: '私有材料乙', content: '题干乙',
        options: [{ label: 'A', text: '选项乙' }],
      }),
    ];

    const md = await buildResearchPaperMarkdown(
      { paper: { id: 7, title: '真题卷', subjectId: 2, subjectName: '语文' }, questions },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(md).toContain(
      '# 真题卷\n\n## 第 12(1) 题\n\n共享阅读材料正文\n\n题干甲\n\n私有材料甲\n\n**A.** 选项甲\n\n## 第 12(2) 题',
    );
    expect(md.match(/共享阅读材料正文/g)).toHaveLength(2);
    expect(md.indexOf('共享阅读材料正文')).toBeLessThan(md.indexOf('题干甲'));
    expect(md.indexOf('题干甲')).toBeLessThan(md.indexOf('私有材料甲'));
    expect(md.indexOf('私有材料甲')).toBeLessThan(md.indexOf('**A.** 选项甲'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('英语按学科名也保持公共材料在题干上、私有材料在题干下', async () => {
    const fetchMock = vi.fn(async () => textRes('英语公共材料'));
    const md = await buildResearchPaperMarkdown(
      {
        paper: { id: 8, title: '英语卷', subjectName: '英语' },
        questions: [q({
          materialUrl: 'materials/english/demo/content.md',
          materialText: '英语私有材料',
          content: '英语题干',
        })],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );
    expect(md).toContain(
      '## 第 1 题\n\n英语公共材料\n\n英语题干\n\n英语私有材料',
    );
  });

  it.each([
    [4, '物理'],
    [5, '化学'],
    [9, '道法'],
  ])('学科 %s（%s）：公共材料与私有材料都在题干上方', async (subjectId, subjectName) => {
    const fetchMock = vi.fn(async () => textRes('科学公共材料'));
    const md = await buildResearchPaperMarkdown(
      {
        paper: { id: 9, title: '材料卷', subjectId, subjectName },
        questions: [q({
          materialUrl: 'materials/science/demo/content.md',
          materialText: '科学私有材料',
          content: '科学题干',
          options: [{ label: 'A', text: '科学选项' }],
        })],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );
    expect(md).toContain(
      '## 第 1 题\n\n科学公共材料\n\n科学私有材料\n\n科学题干\n\n**A.** 科学选项',
    );
  });

  it('无材料无选项时只输出标题与题干', async () => {
    const md = await buildResearchPaperMarkdown({
      paper: { id: 1, title: '小卷' },
      questions: [q({ id: 3, questionNo: 5, content: '只有题干' })],
    });
    expect(md).toBe('# 小卷\n\n## 第 5 题\n\n只有题干\n');
  });

  it('LaTeX/HTML/SVG 原样保留，不输出答案、解析、思路', async () => {
    const raw = [
      '**加粗** $x^2$',
      '<table><tr><td>单元</td></tr></table>',
      '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
    ].join('\n');
    const md = await buildResearchPaperMarkdown({
      paper: { id: 1, title: '卷' },
      questions: [q({
        content: raw,
        answer: '秘密答案',
        explanation: '秘密解析',
        approach: '秘密思路',
      })],
    });
    expect(md).toContain(raw);
    expect(md).not.toContain('秘密答案');
    expect(md).not.toContain('秘密解析');
    expect(md).not.toContain('秘密思路');
  });
});

describe('本地配图作为独立文件导出', () => {
  it('四个来源的本地图片都改写为同目录相对文件名并登记图片文件，data/http 外链保持不变', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/assets/materials/chinese/demo/content.md') {
        return textRes('公共 ![材料图](materials/chinese/demo/fig_01.jpg)');
      }
      if (url === '/assets/materials/chinese/demo/fig_01.jpg') return imgRes('image/jpeg', 'm');
      if (url === '/assets/questions/math/1/stem.png') return imgRes('image/png', 's');
      if (url === '/uploads/research/private.jpg') return imgRes('image/jpeg', 'p');
      if (url === '/assets/questions/math/1/opt.png') return imgRes('image/png', 'o');
      throw new Error(`unexpected fetch: ${url}`);
    });
    const questions = [q({
      materialUrl: 'materials/chinese/demo/content.md',
      materialText: '私有 ![私图](<questions/math/1/stem.png>)',
      content: [
        '题干 ![题图](questions/math/1/stem.png)',
        '<img src="/uploads/research/private.jpg" alt="上传图">',
        '![](questions/math/1/stem.png)',
        '![内联](data:image/png;base64,AAAA)',
        '![外链](https://example.com/a.png)',
      ].join('\n'),
      options: [{ label: 'A', text: '选项 ![](questions/math/1/opt.png)' }],
    })];

    const pkg = await buildResearchPaperPackage(
      { paper: { id: 1, title: '卷' }, questions },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(pkg.markdown).toContain('![材料图](fig_01.jpg)');
    expect(pkg.markdown).toContain('![题图](stem.png)');
    expect(pkg.markdown).toContain('![](stem.png)');
    expect(pkg.markdown).toContain('![私图](stem.png)');
    expect(pkg.markdown).toContain('<img src="private.jpg" alt="上传图">');
    expect(pkg.markdown).toContain('**A.** 选项 ![](opt.png)');
    expect(pkg.markdown).toContain('![内联](data:image/png;base64,AAAA)');
    expect(pkg.markdown).toContain('![外链](https://example.com/a.png)');
    expect(pkg.markdown).not.toContain('base64,cw==');
    expect(pkg.images.map((img) => img.filename)).toEqual([
      'fig_01.jpg',
      'stem.png',
      'private.jpg',
      'opt.png',
    ]);
    const stemCalls = fetchMock.mock.calls.filter(([u]) => String(u) === '/assets/questions/math/1/stem.png');
    expect(stemCalls).toHaveLength(1);
  });

  it('不同路径的同名图片分配不冲突的文件名', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/assets/questions/a/fig.png') return imgRes('image/png', 'a');
      if (url === '/assets/questions/b/fig.png') return imgRes('image/png', 'b');
      throw new Error(`unexpected fetch: ${url}`);
    });
    const pkg = await buildResearchPaperPackage(
      {
        paper: { id: 1, title: '卷' },
        questions: [q({
          content: '![甲](questions/a/fig.png) ![乙](questions/b/fig.png)',
        })],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );
    expect(pkg.markdown).toContain('![甲](fig.png) ![乙](fig-2.png)');
    expect(pkg.images.map((img) => img.filename)).toEqual(['fig.png', 'fig-2.png']);
  });

  it('公共材料读取失败 → reject，错误信息带题号与材料地址', async () => {
    const fetchMock = vi.fn(async () => textRes('', 404));
    await expect(buildResearchPaperMarkdown(
      {
        paper: { id: 1, title: '卷' },
        questions: [q({ id: 9, questionNo: 12, materialUrl: 'materials/chinese/bad/content.md' })],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    )).rejects.toThrow('第 12 题公共材料读取失败：HTTP 404（materials/chinese/bad/content.md）');
  });

  it('本地图片读取失败 → reject，错误信息带题号与解析后地址', async () => {
    const fetchMock = vi.fn(async () => textRes('', 404));
    await expect(buildResearchPaperMarkdown(
      {
        paper: { id: 1, title: '卷' },
        questions: [q({ id: 9, questionNo: 6, content: '看图 ![图](questions/math/1/missing.png)' })],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    )).rejects.toThrow('第 6 题题干图片加载失败：/assets/questions/math/1/missing.png（HTTP 404）');
  });
});

describe('文件名与导出下载', () => {
  it('清洗非法字符、超长截断、空标题回退', () => {
    expect(researchExportFilename({ id: 7, title: '期中/卷:*?' })).toBe('期中_卷___.md');
    expect(researchExportFilename({ id: 7, title: '   ' })).toBe('试卷-7.md');
    expect(researchExportFilename({ id: 7, title: 'a'.repeat(100) })).toBe(`${'a'.repeat(80)}.md`);
  });

  it('按 selectedIds 过滤、按卷内顺序输出，并下载包含 md 与配图的 zip 目录包', async () => {
    const download = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/assets/questions/math/2/fig.png') return imgRes('image/png', 'img-bytes');
      throw new Error(`unexpected fetch: ${url}`);
    });
    const res = await exportResearchPaperMarkdown(
      {
        paper: { id: 7, title: '期中卷' },
        questions: [
          q({ id: 1, questionNo: 1, content: '第一题' }),
          q({
            id: 2,
            questionNo: 2,
            content: '第二题 ![图](questions/math/2/fig.png)',
          }),
        ],
        selectedIds: [2],
      },
      {
        download,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(res).toEqual({ filename: '期中卷.zip', questionCount: 1 });
    expect(download).toHaveBeenCalledTimes(1);
    const [name, blob] = download.mock.calls[0] as [string, Blob];
    expect(name).toBe('期中卷.zip');
    expect(blob.type).toBe('application/zip');
    const entries = await readStoredZip(blob);
    expect(entries.map((e) => e.path)).toEqual(['期中卷/期中卷.md', '期中卷/fig.png']);
    const md = new TextDecoder().decode(entries[0].data);
    expect(md).toContain('第二题 ![图](fig.png)');
    expect(md).not.toContain('第一题');
    expect(new TextDecoder().decode(entries[1].data)).toBe('img-bytes');
  });

  it('未注入 download 时用临时 a 标签触发下载并回收 URL', async () => {
    const create = vi.fn(() => 'blob:zip');
    const revoke = vi.fn();
    URL.createObjectURL = create as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revoke as unknown as typeof URL.revokeObjectURL;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      await exportResearchPaperMarkdown({
        paper: { id: 7, title: '卷' },
        questions: [q()],
      });
      expect(create).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith('blob:zip');
    } finally {
      click.mockRestore();
    }
  });
});
