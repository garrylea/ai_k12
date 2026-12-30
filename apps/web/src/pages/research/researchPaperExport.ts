import { resolveAsset } from '@/components/markdown';
import type { ResearchQuestionDetail } from '@/services/api';

export interface ResearchExportPaper {
  id: number;
  title: string;
}

export type ResearchExportQuestion = Pick<
  ResearchQuestionDetail,
  'id' | 'questionNo' | 'subNo' | 'content' | 'options' | 'materialUrl' | 'materialText'
>;

export interface ResearchPaperExportInput {
  paper: ResearchExportPaper;
  questions: ResearchExportQuestion[];
  selectedIds?: readonly number[];
}

export interface ResearchExportDeps {
  fetchImpl?: typeof fetch;
  download?: (filename: string, blob: Blob) => void;
}

const IMAGE_REF_RE =
  /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["']([^"']*)["'])?\s*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const HTML_SRC_RE = /(\bsrc\s*=\s*)(["'])([^"']+)\2/i;
const EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function questionLabel(q: Pick<ResearchExportQuestion, 'questionNo' | 'subNo'>): string {
  return q.subNo ? `${q.questionNo}(${q.subNo})` : String(q.questionNo);
}

function isLocalRef(ref: string): boolean {
  return !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref);
}

function mimeFromUrl(url: string): string {
  const clean = url.split(/[?#]/, 1)[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? (EXT_MIME[clean.slice(dot)] ?? '') : '';
}

function blobToDataUrl(blob: Blob, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(`data:${mime};base64,${comma >= 0 ? result.slice(comma + 1) : ''}`);
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function readMaterialDoc(
  url: string,
  label: string,
  fetchImpl: typeof fetch,
  cache: Map<string, Promise<string>>,
): Promise<string> {
  const resolved = resolveAsset(url);
  let pending = cache.get(resolved);
  if (!pending) {
    pending = (async () => {
      const res = await fetchImpl(resolved, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.trim()) throw new Error('材料内容为空');
      return text;
    })();
    cache.set(resolved, pending);
  }
  try {
    return await pending;
  } catch (err) {
    cache.delete(resolved);
    throw new Error(`第 ${label} 题公共材料读取失败：${errText(err)}（${url}）`, { cause: err });
  }
}

async function imageRefToDataUrl(
  ref: string,
  ctx: string,
  fetchImpl: typeof fetch,
  cache: Map<string, Promise<string>>,
): Promise<string> {
  const resolved = resolveAsset(ref);
  let pending = cache.get(resolved);
  if (!pending) {
    pending = (async () => {
      const res = await fetchImpl(resolved, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob || blob.size === 0) throw new Error('空文件');
      const mime = ((blob.type || mimeFromUrl(resolved)).split(';')[0] ?? '').trim().toLowerCase();
      if (!mime.startsWith('image/')) throw new Error(`不是图片（${mime || 'unknown'}）`);
      return blobToDataUrl(blob, mime);
    })();
    cache.set(resolved, pending);
  }
  try {
    return await pending;
  } catch (err) {
    cache.delete(resolved);
    throw new Error(`${ctx}图片加载失败：${resolved}（${errText(err)}）`, { cause: err });
  }
}

async function embedImages(
  text: string,
  ctx: string,
  fetchImpl: typeof fetch,
  cache: Map<string, Promise<string>>,
): Promise<string> {
  if (!text || !/!\[|<img\b/i.test(text)) return text;
  let out = '';
  let lastIndex = 0;
  for (const match of text.matchAll(IMAGE_REF_RE)) {
    const start = match.index ?? 0;
    const full = match[0];
    out += text.slice(lastIndex, start);
    const alt = match[1];
    const ref = (match[2] || match[3] || match[5] || '').trim();
    if (!ref || !isLocalRef(ref)) {
      out += full;
      lastIndex = start + full.length;
      continue;
    }
    const dataUrl = await imageRefToDataUrl(ref, ctx, fetchImpl, cache);
    if (alt !== undefined && (match[2] || match[3])) {
      const title = match[4] ? ` "${match[4]}"` : '';
      out += `![${alt}](${dataUrl}${title})`;
    } else {
      out += full.replace(
        HTML_SRC_RE,
        (_m, prefix: string, quote: string) => `${prefix}${quote}${dataUrl}${quote}`,
      );
    }
    lastIndex = start + full.length;
  }
  out += text.slice(lastIndex);
  return out;
}

async function buildQuestionBlock(
  q: ResearchExportQuestion,
  fetchImpl: typeof fetch,
  docCache: Map<string, Promise<string>>,
  imageCache: Map<string, Promise<string>>,
): Promise<string> {
  const label = questionLabel(q);
  const blocks: string[] = [`## 第 ${label} 题`];
  const materialUrl = q.materialUrl?.trim();
  if (materialUrl) {
    const doc = await readMaterialDoc(materialUrl, label, fetchImpl, docCache);
    blocks.push(await embedImages(doc, `第 ${label} 题公共材料`, fetchImpl, imageCache));
  }
  if (q.content.trim()) {
    blocks.push(await embedImages(q.content, `第 ${label} 题题干`, fetchImpl, imageCache));
  }
  const privateMaterial = q.materialText?.trim() ? q.materialText : '';
  if (privateMaterial) {
    blocks.push(await embedImages(privateMaterial, `第 ${label} 题私有材料`, fetchImpl, imageCache));
  }
  for (const option of q.options ?? []) {
    const text = await embedImages(option.text, `第 ${label} 题选项 ${option.label}`, fetchImpl, imageCache);
    blocks.push(`**${option.label}.** ${text}`);
  }
  return blocks.join('\n\n');
}

export function researchExportFilename(paper: ResearchExportPaper): string {
  const cleaned = (paper.title ?? '')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .trim()
    .replace(/\.+$/g, '')
    .slice(0, 80)
    .trim()
    .replace(/\.+$/g, '');
  return `${cleaned || `试卷-${paper.id}`}.md`;
}

export async function buildResearchPaperMarkdown(
  input: ResearchPaperExportInput,
  deps: ResearchExportDeps = {},
): Promise<string> {
  const selected = input.selectedIds ? new Set(input.selectedIds) : null;
  const questions = selected
    ? input.questions.filter((q) => selected.has(q.id))
    : input.questions;
  if (questions.length === 0) throw new Error('未选择可导出的题目');

  const fetchImpl = deps.fetchImpl ?? fetch;
  const docCache = new Map<string, Promise<string>>();
  const imageCache = new Map<string, Promise<string>>();
  const blocks: string[] = [`# ${input.paper.title}`];
  for (const q of questions) {
    blocks.push(await buildQuestionBlock(q, fetchImpl, docCache, imageCache));
  }
  return `${blocks.join('\n\n')}\n`;
}

function defaultDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function exportResearchPaperMarkdown(
  input: ResearchPaperExportInput,
  deps: ResearchExportDeps = {},
): Promise<{ filename: string; questionCount: number }> {
  const selected = input.selectedIds ? new Set(input.selectedIds) : null;
  const questionCount = selected
    ? input.questions.filter((q) => selected.has(q.id)).length
    : input.questions.length;
  const markdown = await buildResearchPaperMarkdown(input, deps);
  const filename = researchExportFilename(input.paper);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  if (deps.download) deps.download(filename, blob);
  else defaultDownload(filename, blob);
  return { filename, questionCount };
}
