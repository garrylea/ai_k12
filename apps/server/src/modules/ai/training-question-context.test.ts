import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildTrainingQuestionContext,
  composeTrainingQuestionText,
} from './training-question-context.js';

describe('training question context', () => {
  let assetsDir: string;
  let uploadDir: string;
  const pngA = Buffer.from('png-a');
  const pngB = Buffer.from('png-b');

  beforeEach(() => {
    assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-assets-'));
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-uploads-'));
  });
  afterEach(() => {
    fs.rmSync(assetsDir, { recursive: true, force: true });
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  function put(root: string, rel: string, buf: Buffer): void {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
  }

  it('题干 3 张 + 选项 4 张图片按顺序全部转成 image_url 数据并替换为【图N】', () => {
    put(assetsDir, 'questions/math/x/1/stem_01.png', pngA);
    put(assetsDir, 'questions/math/x/1/stem_02.png', pngB);
    put(assetsDir, 'questions/math/x/1/stem_03.png', pngA);
    for (const k of ['a', 'b', 'c', 'd']) {
      put(assetsDir, `questions/math/x/1/opt_${k}.png`, pngA);
    }
    const composed = composeTrainingQuestionText(
      '如图\n![](questions/math/x/1/stem_01.png)\n![](questions/math/x/1/stem_02.png)\n![](questions/math/x/1/stem_03.png)',
      ['A', 'B', 'C', 'D'].map((label, i) => ({
        label,
        text: `![](questions/math/x/1/opt_${['a', 'b', 'c', 'd'][i]}.png)`,
      })),
      null,
    );
    const ctx = buildTrainingQuestionContext(composed, { assetsDir, uploadDir });

    expect(ctx.images).toHaveLength(7);
    expect(ctx.images.map((i) => i.label)).toEqual(['图1', '图2', '图3', '图4', '图5', '图6', '图7']);
    expect(ctx.images[0].dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(ctx.text).not.toContain('![](');
    for (let n = 1; n <= 7; n++) expect(ctx.text).toContain(`【图${n}】`);
    expect(ctx.text).toContain('A. 【图4】');
    expect(ctx.text).toContain('D. 【图7】');
  });

  it('压缩定位：/uploads 走 UPLOAD_DIR；HTML <img> 与 Markdown 都支持', () => {
    put(uploadDir, 'a.png', pngA);
    put(assetsDir, 'questions/x.png', pngB);
    const ctx = buildTrainingQuestionContext(
      '图A ![](/uploads/a.png) 图B <img width="80" src="questions/x.png">',
      { assetsDir, uploadDir },
    );
    expect(ctx.images).toHaveLength(2);
    expect(ctx.text).toBe('图A 【图1】 图B 【图2】');
  });

  it('越界路径 / 外链 / 缺失文件跳过且不抛错、不占编号', () => {
    put(assetsDir, 'questions/ok.png', pngA);
    put(assetsDir, 'secret.png', pngB);
    const ctx = buildTrainingQuestionContext(
      [
        '![](https://evil.example/x.png)',
        '![](data:image/png;base64,AAAA)',
        '![](../secret.png)',
        '![](questions/missing.png)',
        '![](questions/ok.png)',
      ].join('\n'),
      { assetsDir, uploadDir },
    );
    expect(ctx.images).toHaveLength(1);
    expect(ctx.images[0].label).toBe('图1');
    expect(ctx.text).toContain('【图1】');
    expect(ctx.text).not.toContain('secret');
    expect(ctx.text).not.toContain('evil');
  });

  it('选项字符串形态与 image_url 兜底都能拼进题面', () => {
    const text = composeTrainingQuestionText(
      '题干',
      ['A. 2x', 'B、3y', { label: 'C', text: '', image_url: 'questions/c.png' }],
      '阅读材料',
    );
    expect(text).toContain('阅读材料');
    expect(text).toContain('A. 2x');
    expect(text).toContain('B. 3y');
    expect(text).toContain('C. ![](questions/c.png)');
  });
});
