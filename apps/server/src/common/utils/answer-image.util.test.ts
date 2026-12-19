import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { extractUploadedImageUrls, readUploadedImageDataUrl } from './answer-image.util';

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
