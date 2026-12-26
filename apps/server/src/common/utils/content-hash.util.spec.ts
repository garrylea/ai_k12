import { describe, it, expect } from 'vitest';
import {
  normalizeForHash,
  computeContentHash,
  computeQuestionContentHash,
  stripMarkdownImages,
  computeFreeformContentHash,
} from './content-hash.util.js';

describe('content-hash', () => {
  it('strips whitespace', () => {
    expect(computeContentHash('1 + 1 = ?')).toBe(computeContentHash('1+1=?'));
  });
  it('preserves CJK punctuation (NFKC alignment with refinery)', () => {
    expect(normalizeForHash('求x的值。')).toBe('求x的值。');
  });
  it('converts fullwidth digits to halfwidth', () => {
    expect(computeContentHash('１２３')).toBe(computeContentHash('123'));
  });
  it('folds case', () => {
    expect(computeContentHash('ABC')).toBe(computeContentHash('abc'));
  });
  it('different content produces different hash', () => {
    expect(computeContentHash('1+1=?')).not.toBe(computeContentHash('2+2=?'));
  });
  it('normalizeForHash returns string', () => {
    expect(typeof normalizeForHash('test')).toBe('string');
  });
});

describe('content-hash freeform（先剥 Markdown 图片再哈希）', () => {
  it('去 Markdown 图片后同题干 hash 相同', () => {
    const a = computeFreeformContentHash('已知 ![图](https://x/a.jpg) 求 x');
    const b = computeFreeformContentHash('已知 ![图](https://x/b.jpg) 求 x');
    expect(a).toBe(b);
  });
  it('纯文字与原 hash 一致', () => {
    expect(computeFreeformContentHash('x+1=2')).toBe(computeContentHash('x+1=2'));
  });
  it('stripMarkdownImages 同时去掉图片与 <!-- page N --> 页码标记', () => {
    expect(stripMarkdownImages('![图](/uploads/a.png)\n<!-- page 3 -->\n求 x')).toBe('求 x');
  });
  it('stripMarkdownImages 去掉任意 HTML 注释（不限于 page 标记）', () => {
    expect(stripMarkdownImages('求 x <!-- 内部备注：勿删 -->')).toBe('求 x');
  });
  it('纯图片内容（仅图片 URL 不同）hash 不同，不塌缩成 sha256("")', () => {
    const a = computeFreeformContentHash('![图](https://x/a.jpg)');
    const b = computeFreeformContentHash('![图](https://x/b.jpg)');
    expect(a).not.toBe(b);
    expect(a).not.toBe(computeContentHash(''));
  });
});

describe('computeQuestionContentHash 对齐 db_loader.py::content_hash', () => {
  // 期望值由只读调用 Python 生成（勿手写/勿改管线文件）：
  //   cd tools/data-refinery && PYTHONPATH=src python3 -c \
  //     "from db_loader import content_hash; print(content_hash('1 + 1 = ?', None, None, None))"
  const OPTS = [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }];
  const LONG_MAT = '春天来了，万物复苏，小草从地下探出头来，柳树抽出嫩绿的枝条，燕子从南方飞回来，在屋檐下筑起新巢，孩子们在田野里奔跑，农民伯伯开始播种，到处是一片生机勃勃的景象。';

  it('无选项无材料', () => {
    expect(computeQuestionContentHash('1 + 1 = ?', null, null, null))
      .toBe('b9ab5b7f58369cf5558c951a9e13db37fd75fbab7c6b276f42b0abfaef5b96ab');
  });

  it('带选项：数组与 DB JSON 字符串同 hash', () => {
    expect(computeQuestionContentHash('下列说法正确的是', OPTS, null, null))
      .toBe('cb750d7215ade78cd5774c982c527c3c5082fa7b859bad60499044f27d48cf35');
    expect(computeQuestionContentHash('下列说法正确的是', JSON.stringify(OPTS), null, null))
      .toBe('cb750d7215ade78cd5774c982c527c3c5082fa7b859bad60499044f27d48cf35');
  });

  it('带 material_text + material_url', () => {
    expect(computeQuestionContentHash(
      '阅读下文，回答问题', null, '春天来了，万物复苏。',
      'materials/chinese/abc123def456/content.md',
    )).toBe('e7d98686a0677f015fe1b0e97a3ee560f4ca98b19bf76b5d929998f49be54866');
  });

  it('长材料按码点取头 20 + 中点 10 + 尾 20', () => {
    expect(computeQuestionContentHash('阅读下文，回答问题', null, LONG_MAT, null))
      .toBe('e313dd8d3ce1a28462ffee552fd7e2cee867371c5c9cf82c86c0c994c8309d36');
  });

  it('全角与空白归一后与半角同 hash', () => {
    expect(computeQuestionContentHash('（1） x² = 4', null, null, null))
      .toBe(computeQuestionContentHash('(1)x2=4', null, null, null));
    expect(computeQuestionContentHash('（1） x² = 4', null, null, null))
      .toBe('2e78b314927a17e7c32b03ecb35f215b40e86b87ab6950736dcaed5685909e5e');
  });

  it('相同题干不同选项 / 不同材料 → hash 不同', () => {
    const base = computeQuestionContentHash('下列说法正确的是', OPTS, null, null);
    expect(base).not.toBe(computeQuestionContentHash(
      '下列说法正确的是', [{ label: 'A', text: '甲' }, { label: 'B', text: '丙' }], null, null,
    ));
    expect(base).not.toBe(computeQuestionContentHash('下列说法正确的是', null, null, null));
    const withMat = computeQuestionContentHash('阅读下文', null, '材料一', null);
    expect(withMat).not.toBe(computeQuestionContentHash('阅读下文', null, '材料二', null));
    expect(withMat).not.toBe(computeQuestionContentHash('阅读下文', null, '材料一', 'materials/chinese/aaa/content.md'));
  });
});

describe('content-hash NFKC alignment', () => {
  it('全角括号/数字/上标 NFKC 归一', () => {
    expect(normalizeForHash('（1）x²=4')).toBe(normalizeForHash('(1)x2=4'));
  });
  it('与 refinery normalize_content 同口径（不删标点）', () => {
    expect(normalizeForHash('A,B')).toBe('a,b');
  });
  it('等价哈希', () => {
    expect(computeContentHash('（1）x²=4')).toBe(computeContentHash('(1)x2=4'));
  });
});
