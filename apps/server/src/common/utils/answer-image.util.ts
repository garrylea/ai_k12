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
export async function readQuestionImageDataUrl(
  ref: string,
  opts: { assetsDir?: string; uploadDir?: string; maxBytes?: number } = {},
): Promise<string | null> {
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
    const st = await fs.promises.stat(abs);
    if (!st.isFile() || st.size <= 0 || st.size > (opts.maxBytes ?? MAX_ANSWER_IMAGE_BYTES)) return null;
    const buf = await fs.promises.readFile(abs);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export interface ResolvedQuestionImages {
  images: Array<{ label: string; dataUrl: string }>;
  /** 与 fields 一一对应：图片引用已替换成【题图N】等同名标签，坏图/越界/超限引用直接移除。 */
  texts: string[];
  skipped: number;
}

/**
 * 题干/答案/解析/思路里的本地图 → data URL，按字段分别标 `题图N` / `答案图N` / `解析图N` / `思路图N`。
 * 同时把原文中的 Markdown 图片 / `<img src>` 引用替换为对应标签（坏图移除引用），避免模型同时看到
 * 两套指代、或因坏图跳号导致标签与图片错位。读盘走 fs.promises（不阻塞请求事件循环）。
 * 坏图/越界/超限跳过，绝不阻断主链路。
 */
export async function resolveQuestionImages(
  fields: Array<{ text: string | null | undefined; prefix: string }>,
  opts: { assetsDir?: string; uploadDir?: string; maxBytes?: number; maxImages?: number } = {},
): Promise<ResolvedQuestionImages> {
  const limit = opts.maxImages ?? MAX_QUESTION_IMAGES;
  const images: Array<{ label: string; dataUrl: string }> = [];
  const texts: string[] = [];
  let skipped = 0;
  for (const { text, prefix } of fields) {
    const raw = text ?? '';
    if (!raw) { texts.push(''); continue; }
    const regex = new RegExp(QUESTION_IMAGE_REF_RE.source, QUESTION_IMAGE_REF_RE.flags);
    let out = '';
    let lastIndex = 0;
    let n = 0;
    for (const m of raw.matchAll(regex)) {
      const start = m.index ?? 0;
      const full = m[0];
      out += raw.slice(lastIndex, start);
      lastIndex = start + full.length;
      const ref = (m[1] || m[2] || m[3] || '').trim();
      if (images.length >= limit || !ref) {
        skipped += 1;
        continue;
      }
      const dataUrl = await readQuestionImageDataUrl(ref, opts);
      if (!dataUrl) {
        skipped += 1;
        continue;
      }
      n += 1;
      const label = `${prefix}${n}`;
      images.push({ label, dataUrl });
      out += `【${label}】`;
    }
    out += raw.slice(lastIndex);
    texts.push(out);
  }
  return { images, texts, skipped };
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
export async function readUploadedImageDataUrl(
  row: AnswerImageRow,
  uploadDir = process.env.UPLOAD_DIR ?? './uploads',
  maxBytes = MAX_ANSWER_IMAGE_BYTES,
): Promise<string | null> {
  if (!row.mime_type.startsWith('image/')) return null;
  if (row.size_bytes > maxBytes) return null;
  const base = path.resolve(uploadDir);
  const abs = path.resolve(base, row.url.replace(/^\/uploads\//, ''));
  if (!abs.startsWith(base + path.sep)) return null;
  try {
    const buf = await fs.promises.readFile(abs);
    return `data:${row.mime_type};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}
