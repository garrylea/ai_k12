import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TutoringQuestionContext } from '../../ai-core/types.js';

/**
 * 训练轨「让 AI 讲一讲」的题面上下文：把题面 Markdown 里的图片引用
 * （`![](questions/math/...)` / `<img src="...">`，可来自题干、选项、材料）按出现顺序
 * 读出并加载为 data URL，引用位置替换为【图1】…【图N】，与随消息附上的图片一一对应。
 *
 * 约束：
 * - 只读本地资产：`/uploads/...` 走 UPLOAD_DIR，其余相对路径走 ASSETS_DIR（与 /assets/ 静态根同源）；
 *   `http(s)://` / `data:` / 越界 `../` 一律跳过（防 SSRF / 任意文件读取）。
 * - 读取失败、非图片、超大图片只 warn 跳过，**绝不抛进请求路径**（讲一讲主链路不能被一张坏图 500）。
 * - 图片总数封顶 MAX_IMAGES，避免个别题面把一条消息撑到模型拒收。
 */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 12;

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

// 一次扫出 Markdown 图片与 HTML <img src>，保持两者在原文中的出现顺序。
const IMAGE_REF_RE =
  /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;

export interface QuestionContextOptions {
  assetsDir?: string;
  uploadDir?: string;
  maxImages?: number;
  maxImageBytes?: number;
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

function mimeFromExt(abs: string): string | null {
  return MIME_BY_EXT[path.extname(abs).toLowerCase()] ?? null;
}

function resolveLocalImage(
  rawRef: string,
  assetsDir: string,
  uploadDir: string,
): { abs: string; mime: string } | null {
  let ref = rawRef.trim().replace(/^<|>$/g, '');
  if (!ref || /^(?:https?:)?\/\//i.test(ref) || /^data:/i.test(ref) || /^file:/i.test(ref)) return null;
  // 去掉 query/hash
  ref = ref.split(/[?#]/, 1)[0];
  try {
    ref = decodeURIComponent(ref);
  } catch {
    // 保留原串（不是合法 URI 编码就按字面路径试）
  }

  let base: string;
  let rel: string;
  if (ref.startsWith('/uploads/')) {
    base = uploadDir;
    rel = ref.slice('/uploads/'.length);
  } else {
    base = assetsDir;
    rel = ref.replace(/^\/+/, '');
    if (rel.startsWith('assets/')) rel = rel.slice('assets/'.length);
  }
  const abs = path.resolve(base, rel);
  const baseResolved = path.resolve(base);
  if (!abs.startsWith(baseResolved + path.sep)) return null;
  const mime = mimeFromExt(abs);
  if (!mime) return null;
  return { abs, mime };
}

function loadImageDataUrl(
  ref: string,
  assetsDir: string,
  uploadDir: string,
  maxImageBytes: number,
): string | null {
  const resolved = resolveLocalImage(ref, assetsDir, uploadDir);
  if (!resolved) return null;
  try {
    const stat = fs.statSync(resolved.abs);
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxImageBytes) return null;
    const buf = fs.readFileSync(resolved.abs);
    return `data:${resolved.mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * 把题面 Markdown 中的图片引用替换为【图N】并加载对应图片。
 * 加载失败的引用不占编号（直接移除引用文本），保证【图N】与 images 严格一一对应。
 */
export function buildTrainingQuestionContext(
  rawText: string,
  opts: QuestionContextOptions = {},
): TutoringQuestionContext {
  const assetsDir = path.resolve(opts.assetsDir ?? defaultAssetsDir());
  const uploadDir = path.resolve(opts.uploadDir ?? defaultUploadDir());
  const maxImages = opts.maxImages ?? MAX_IMAGES;
  const maxImageBytes = opts.maxImageBytes ?? MAX_IMAGE_BYTES;

  const images: Array<{ label: string; dataUrl: string }> = [];
  let skipped = 0;
  const text = rawText.replace(
    IMAGE_REF_RE,
    (_full, angleUrl: string | undefined, mdUrl: string | undefined, htmlUrl: string | undefined) => {
      const ref = angleUrl || mdUrl || htmlUrl || '';
      if (images.length >= maxImages) {
        skipped += 1;
        return '';
      }
      const n = images.length + 1;
      const dataUrl = loadImageDataUrl(ref, assetsDir, uploadDir, maxImageBytes);
      if (!dataUrl) {
        skipped += 1;
        return '';
      }
      const label = `图${n}`;
      images.push({ label, dataUrl });
      return `【${label}】`;
    },
  );
  if (skipped > 0) {
    // 仅提示，不阻断；调用方不感知（题面仍可纯文本辅导）
    console.warn(`[training-question-context] skipped ${skipped} image(s) (unreadable/oversize/over-limit)`);
  }
  return { text: text.trim(), images };
}

function formatOption(opt: unknown, index: number): string {
  const fallbackLabel = String.fromCharCode(65 + index);
  if (typeof opt === 'string') {
    const m = opt.match(/^\(?([A-Za-z])[.、．)）]\s*(.*)$/);
    if (m) return `${m[1].toUpperCase()}. ${m[2] || m[1].toUpperCase()}`;
    return `${fallbackLabel}. ${opt}`;
  }
  if (opt && typeof opt === 'object') {
    const o = opt as Record<string, unknown>;
    const label = typeof o.label === 'string' && o.label ? o.label : fallbackLabel;
    const text = typeof o.text === 'string' && o.text
      ? o.text
      : (typeof o.image_url === 'string' ? `![](${o.image_url})` : '');
    return `${label}. ${text}`;
  }
  return `${fallbackLabel}. ${String(opt ?? '')}`;
}

/** 与前端 discussQuestionText.ts 同口径：材料 + 题干 + 选项（选项文本保留图片 Markdown）。 */
export function composeTrainingQuestionText(
  content: string,
  options?: unknown[] | null,
  material?: string | null,
): string {
  const parts: string[] = [];
  if (material && material.trim()) parts.push(material.trim());
  parts.push(content);
  if (options && options.length > 0) {
    parts.push(options.map((o, i) => formatOption(o, i)).join('\n'));
  }
  return parts.join('\n\n');
}
