import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { extractUploadedImageUrls, readUploadedImageDataUrl, extractQuestionImageRefs, readQuestionImageDataUrl, resolveQuestionImages } from './answer-image.util';

describe('extractUploadedImageUrls', () => {
  it('按出现顺序提取 /uploads 的 Markdown 图片，最多 6 张', () => {
    const text = Array.from({ length: 8 }, (_, i) => `![图${i + 1}](/uploads/auxiliary/a${i + 1}.jpg)`).join('\n');
    expect(extractUploadedImageUrls(text)).toEqual(
      Array.from({ length: 6 }, (_, i) => `/uploads/auxiliary/a${i + 1}.jpg`),
    );
  });

  it('忽略非 /uploads 链接与普通文本', () => {
    expect(extractUploadedImageUrls('答案 ![x](https://x.com/a.png) ![y](/assets/a.png) 文字')).toEqual([]);
  });
});

describe('readUploadedImageDataUrl', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-image-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('正常图片 → data URL', () => {
    fs.mkdirSync(path.join(dir, 'auxiliary'));
    fs.writeFileSync(path.join(dir, 'auxiliary', 'a.png'), Buffer.from('x'));
    const out = readUploadedImageDataUrl(
      { url: '/uploads/auxiliary/a.png', mime_type: 'image/png', size_bytes: 1 },
      dir,
    );
    expect(out).toBe(`data:image/png;base64,${Buffer.from('x').toString('base64')}`);
  });

  it('非图片 / 超过 5MB / 路径越界 → null', () => {
    expect(readUploadedImageDataUrl({ url: '/uploads/a.txt', mime_type: 'text/plain', size_bytes: 1 }, dir)).toBeNull();
    expect(readUploadedImageDataUrl({ url: '/uploads/a.png', mime_type: 'image/png', size_bytes: 5 * 1024 * 1024 + 1 }, dir)).toBeNull();
    expect(readUploadedImageDataUrl({ url: '/uploads/../secret.png', mime_type: 'image/png', size_bytes: 1 }, dir)).toBeNull();
  });
});

describe('extractQuestionImageRefs / readQuestionImageDataUrl', () => {
  let root: string;
  let dir: string;
  let assets: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'question-image-'));
    dir = path.join(root, 'uploads');
    assets = path.join(root, 'assets');
    fs.mkdirSync(path.join(dir, 'aux'), { recursive: true });
    fs.mkdirSync(path.join(assets, 'questions', 'math', 'm'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'aux', 'a.png'), Buffer.from('u'));
    fs.writeFileSync(path.join(assets, 'questions', 'math', 'm', 'b.jpg'), Buffer.from('s'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('按出现顺序提取 Markdown 图片与 <img src>', () => {
    const text = '如图 ![a](questions/math/m/b.jpg) <img src="/uploads/aux/a.png"> ![x](https://x.com/c.png)';
    expect(extractQuestionImageRefs(text)).toEqual(['questions/math/m/b.jpg', '/uploads/aux/a.png', 'https://x.com/c.png']);
  });

  it('支持 /uploads 与资产相对路径，越界/非图片跳过', () => {
    expect(readQuestionImageDataUrl('/uploads/aux/a.png', { uploadDir: dir, assetsDir: assets }))
      .toBe(`data:image/png;base64,${Buffer.from('u').toString('base64')}`);
    expect(readQuestionImageDataUrl('questions/math/m/b.jpg', { uploadDir: dir, assetsDir: assets }))
      .toBe(`data:image/jpeg;base64,${Buffer.from('s').toString('base64')}`);
    expect(readQuestionImageDataUrl('../secret.png', { uploadDir: dir, assetsDir: assets })).toBeNull();
    expect(readQuestionImageDataUrl('https://x.com/a.png', { uploadDir: dir, assetsDir: assets })).toBeNull();
  });

  it('resolveQuestionImages 按字段分组标号并保留顺序，坏图跳过', () => {
    const out = resolveQuestionImages([
      { text: '题 ![b](questions/math/m/b.jpg) ![bad](../secret.png)', prefix: '题图' },
      { text: '答 <img src="/uploads/aux/a.png">', prefix: '答案图' },
    ], { uploadDir: dir, assetsDir: assets });
    expect(out).toEqual([
      { label: '题图1', dataUrl: `data:image/jpeg;base64,${Buffer.from('s').toString('base64')}` },
      { label: '答案图1', dataUrl: `data:image/png;base64,${Buffer.from('u').toString('base64')}` },
    ]);
  });
});
