import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildResearchPaperMarkdown,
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

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

describe('buildResearchPaperMarkdown 输出结构', () => {
  it('按公共材料→题干→私有材料→选项输出，题号含 subNo，公共材料每题重复', async () => {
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
      { paper: { id: 7, title: '真题卷' }, questions },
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

describe('buildResearchPaperMarkdown 图片内嵌', () => {
  it('四个来源的本地图片都内嵌为 data URL，data/http 外链保持不变', async () => {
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

    const md = await buildResearchPaperMarkdown(
      { paper: { id: 1, title: '卷' }, questions },
      { fetchImpl: fetchMock as unknown as typeof fetch },
    );

    expect(md).toContain('![材料图](data:image/jpeg;base64,bQ==)');
    expect(md).toContain('![题图](data:image/png;base64,cw==)');
    expect(md).toContain('![](data:image/png;base64,cw==)');
    expect(md).toContain('![私图](data:image/png;base64,cw==)');
    expect(md).toContain('<img src="data:image/jpeg;base64,cA==" alt="上传图">');
    expect(md).toContain('**A.** 选项 ![](data:image/png;base64,bw==)');
    expect(md).toContain('![内联](data:image/png;base64,AAAA)');
    expect(md).toContain('![外链](https://example.com/a.png)');
    const stemCalls = fetchMock.mock.calls.filter(([u]) => String(u) === '/assets/questions/math/1/stem.png');
    expect(stemCalls).toHaveLength(1);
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

  it('按 selectedIds 过滤、按卷内顺序输出并调用注入的 download', async () => {
    const download = vi.fn();
    const res = await exportResearchPaperMarkdown(
      {
        paper: { id: 7, title: '期中卷' },
        questions: [
          q({ id: 1, questionNo: 1, content: '第一题' }),
          q({ id: 2, questionNo: 2, content: '第二题' }),
        ],
        selectedIds: [2],
      },
      { download },
    );

    expect(res).toEqual({ filename: '期中卷.md', questionCount: 1 });
    expect(download).toHaveBeenCalledTimes(1);
    const [name, blob] = download.mock.calls[0] as [string, Blob];
    expect(name).toBe('期中卷.md');
    expect(blob.type).toBe('text/markdown;charset=utf-8');
    const md = await buildResearchPaperMarkdown({
      paper: { id: 7, title: '期中卷' },
      questions: [q({ id: 2, questionNo: 2, content: '第二题' })],
    });
    expect(md).toContain('第二题');
    expect(md).not.toContain('第一题');
  });

  it('未注入 download 时用临时 a 标签触发下载并回收 URL', async () => {
    const create = vi.fn(() => 'blob:md');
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
      expect(revoke).toHaveBeenCalledWith('blob:md');
    } finally {
      click.mockRestore();
    }
  });
});
