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
/** 题干/答案/解析/思路里的图片总上限（与 training-question-context 的题面图上限一致）。 */
export const MAX_QUESTION_IMAGES = 12;

const UPLOADED_IMAGE_RE = /!\[[^\]]*\]\((\/uploads\/[^)\s]+)\)/g;
// 题面 Markdown 图片与 HTML <img src>，按出现顺序返回。
const QUESTION_IMAGE_REF_RE =
  /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
};

/** 题干/答案/解析/思路里的本地图片引用（相对资产路径或 /uploads/...），保持原文顺序。 */
export function extractQuestionImageRefs(text: string | null | undefined): string[] {
  if (!text) return [];
  const refs: string[] = [];
  for (const m of text.matchAll(QUESTION_IMAGE_REF_RE)) {
    const ref = (m[1] || m[2] || m[3] || '').trim();
    if (ref) refs.push(ref);
  }
  return refs;
}

function defaultAssetsDir(): string {
  return path.resolve(
    process.env.ASSETS_DIR
      ?? path.resolve(import.meta.dirname, '../../../../../tools/data-refinery/output/assets'),
  );
}
function defaultUploadDir(): string {
  return path.resolve(process.env.UPLOAD_DIR ?? './uploads');
}

/**
 * 读取题干/答案/解析/思路里引用的本地图片为 data URL。
 * 只读本地资产（/uploads/ 走 UPLOAD_DIR，其余相对路径走 ASSETS_DIR）；http(s)/data/file/越界一律跳过。
 */
export function readQuestionImageDataUrl(
  ref: string,
  opts: { assetsDir?: string; uploadDir?: string; maxBytes?: number } = {},
): string | null {
  let clean = (ref ?? '').trim().replace(/^<|>$/g, '');
  if (!clean || /^(?:https?:)?\/\//i.test(clean) || /^data:/i.test(clean) || /^file:/i.test(clean)) return null;
  clean = clean.split(/[?#]/, 1)[0];
  try { clean = decodeURIComponent(clean); } catch { /* keep raw */ }

  const uploadDir = path.resolve(opts.uploadDir ?? defaultUploadDir());
  const assetsDir = path.resolve(opts.assetsDir ?? defaultAssetsDir());
  let base: string;
  let rel: string;
  if (clean.startsWith('/uploads/')) {
    base = uploadDir;
    rel = clean.slice('/uploads/'.length);
  } else {
    base = assetsDir;
    rel = clean.replace(/^\/+/, '');
    if (rel.startsWith('assets/')) rel = rel.slice('assets/'.length);
  }
  const abs = path.resolve(base, rel);
  if (!abs.startsWith(base + path.sep)) return null;
  const mime = MIME_BY_EXT[path.extname(abs).toLowerCase()];
  if (!mime) return null;
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size <= 0 || st.size > (opts.maxBytes ?? MAX_ANSWER_IMAGE_BYTES)) return null;
    return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
  } catch {
    return null;
  }
}

/** 题干/答案/解析/思路里的本地图 → data URL，按字段分别标 `题图N` / `答案图N` / `解析图N` / `思路图N`。
 *  坏图/越界/超限跳过，绝不阻断主链路。 */
export function resolveQuestionImages(
  fields: Array<{ text: string | null | undefined; prefix: string }>,
  opts: { assetsDir?: string; uploadDir?: string; maxBytes?: number; maxImages?: number } = {},
): Array<{ label: string; dataUrl: string }> {
  const limit = opts.maxImages ?? MAX_QUESTION_IMAGES;
  const images: Array<{ label: string; dataUrl: string }> = [];
  for (const { text, prefix } of fields) {
    let n = 0;
    for (const ref of extractQuestionImageRefs(text)) {
      if (images.length >= limit) return images;
      const dataUrl = readQuestionImageDataUrl(ref, opts);
      if (!dataUrl) continue;
      n += 1;
      images.push({ label: `${prefix}${n}`, dataUrl });
    }
  }
  return images;
}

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
