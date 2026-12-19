import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 学生作答文本里内嵌的图片（LatexEditor 粘贴/拖入后写成 `![图N](/uploads/...)`）。
 * 判题模型需要直接看到图片内容（手绘图 / 手写解答过程截图），不能只给 URL。
 *
 * 约束与 freeform 判题链路一致：
 * - 只认 `/uploads/...` 的 Markdown 图片，最多 6 张；
 * - 图片必须属于当前学生（由调用方查 uploaded_files 校验归属）；
 * - 非图片、>5MB、读取失败、路径越出 UPLOAD_DIR 均跳过（不因一张坏图阻断判题）。
 */
export const MAX_ANSWER_IMAGES = 6;
export const MAX_ANSWER_IMAGE_BYTES = 5 * 1024 * 1024;

const UPLOADED_IMAGE_RE = /!\[[^\]]*\]\((\/uploads\/[^)\s]+)\)/g;

export interface AnswerImageRow {
  url: string;
  mime_type: string;
  size_bytes: number;
}

export function extractUploadedImageUrls(answer: string, limit = MAX_ANSWER_IMAGES): string[] {
  return [...(answer ?? '').matchAll(UPLOADED_IMAGE_RE)].map((m) => m[1]).slice(0, limit);
}

/** 读文件统一出口：非图片 / 超限 / 路径越界 / 读取失败返回 null。 */
export function readUploadedImageDataUrl(
  row: AnswerImageRow,
  uploadDir = process.env.UPLOAD_DIR ?? './uploads',
  maxBytes = MAX_ANSWER_IMAGE_BYTES,
): string | null {
  if (!row.mime_type.startsWith('image/')) return null;
  if (row.size_bytes > maxBytes) return null;
  const base = path.resolve(uploadDir);
  const abs = path.resolve(base, row.url.replace(/^\/uploads\//, ''));
  if (!abs.startsWith(base + path.sep)) return null;
  try {
    const buf = fs.readFileSync(abs);
    return `data:${row.mime_type};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}
