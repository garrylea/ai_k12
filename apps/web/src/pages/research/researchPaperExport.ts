import { resolveAsset } from '@/components/markdown';
import type { ResearchQuestionDetail } from '@/services/api';

export interface ResearchExportPaper {
  id: number;
  title: string;
  subjectId?: number | null;
  subjectName?: string | null;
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

export interface ResearchExportImage {
  filename: string;
  blob: Blob;
}

export interface ResearchExportPackage {
  markdown: string;
  images: ResearchExportImage[];
}

export interface ResearchExportDeps {
  fetchImpl?: typeof fetch;
  download?: (filename: string, blob: Blob) => void;
}

interface ImageRegistry {
  promiseByUrl: Map<string, Promise<string>>;
  usedNames: Set<string>;
  images: ResearchExportImage[];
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
const MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
};

/** 物理/化学/道法的材料（公共与私有）都在题干上方；语文/英语仅公共材料在题干上方。 */
const MATERIAL_ABOVE_SUBJECT_IDS = new Set([4, 5, 9]);
const MATERIAL_ABOVE_SUBJECT_NAMES = new Set(['物理', '化学', '道法', '道德与法治']);

export function isMaterialAboveStem(
  paper: Pick<ResearchExportPaper, 'subjectId' | 'subjectName'>,
): boolean {
  if (typeof paper.subjectId === 'number' && MATERIAL_ABOVE_SUBJECT_IDS.has(paper.subjectId)) {
    return true;
  }
  const name = paper.subjectName?.trim() ?? '';
  return MATERIAL_ABOVE_SUBJECT_NAMES.has(name);
}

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

function basenameFromUrl(url: string): string {
  const clean = url.split(/[?#]/, 1)[0];
  const slash = clean.lastIndexOf('/');
  const raw = slash >= 0 ? clean.slice(slash + 1) : clean;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function imageFilenameCandidate(url: string, mime: string): string {
  const base = basenameFromUrl(url);
  const dot = base.lastIndexOf('.');
  const rawExt = dot > 0 ? base.slice(dot).toLowerCase() : '';
  const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt)
    ? rawExt
    : (MIME_EXT[mime] ?? '.img');
  const rawStem = dot > 0 ? base.slice(0, dot) : base;
  const stem = rawStem
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 80) || 'image';
  return `${stem}${ext}`;
}

function allocateImageFilename(registry: ImageRegistry, url: string, mime: string): string {
  const base = imageFilenameCandidate(url, mime);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  let candidate = base;
  let seq = 2;
  while (registry.usedNames.has(candidate)) {
    candidate = `${stem}-${seq}${ext}`;
    seq += 1;
  }
  registry.usedNames.add(candidate);
  return candidate;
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

async function imageRefToFile(
  ref: string,
  ctx: string,
  fetchImpl: typeof fetch,
  registry: ImageRegistry,
): Promise<string> {
  const resolved = resolveAsset(ref);
  let pending = registry.promiseByUrl.get(resolved);
  if (!pending) {
    pending = (async () => {
      const res = await fetchImpl(resolved, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob || blob.size === 0) throw new Error('空文件');
      const mime = ((blob.type || mimeFromUrl(resolved)).split(';')[0] ?? '').trim().toLowerCase();
      if (!mime.startsWith('image/')) throw new Error(`不是图片（${mime || 'unknown'}）`);
      const filename = allocateImageFilename(registry, resolved, mime);
      registry.images.push({ filename, blob });
      return filename;
    })();
    registry.promiseByUrl.set(resolved, pending);
  }
  try {
    return await pending;
  } catch (err) {
    registry.promiseByUrl.delete(resolved);
    throw new Error(`${ctx}图片加载失败：${resolved}（${errText(err)}）`, { cause: err });
  }
}

async function localizeImages(
  text: string,
  ctx: string,
  fetchImpl: typeof fetch,
  registry: ImageRegistry,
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
    const filename = await imageRefToFile(ref, ctx, fetchImpl, registry);
    if (alt !== undefined && (match[2] || match[3])) {
      const title = match[4] ? ` "${match[4]}"` : '';
      out += `![${alt}](${filename}${title})`;
    } else {
      out += full.replace(
        HTML_SRC_RE,
        (_m, prefix: string, quote: string) => `${prefix}${quote}${filename}${quote}`,
      );
    }
    lastIndex = start + full.length;
  }
  out += text.slice(lastIndex);
  return out;
}

async function buildQuestionBlock(
  q: ResearchExportQuestion,
  materialAbove: boolean,
  fetchImpl: typeof fetch,
  docCache: Map<string, Promise<string>>,
  registry: ImageRegistry,
): Promise<string> {
  const label = questionLabel(q);
  const blocks: string[] = [`## 第 ${label} 题`];
  const materialUrl = q.materialUrl?.trim();
  if (materialUrl) {
    const doc = await readMaterialDoc(materialUrl, label, fetchImpl, docCache);
    const localized = await localizeImages(doc, `第 ${label} 题公共材料`, fetchImpl, registry);
    blocks.push(localized);
  }
  const privateMaterial = q.materialText?.trim() ? q.materialText : '';
  if (privateMaterial && materialAbove) {
    blocks.push(await localizeImages(privateMaterial, `第 ${label} 题私有材料`, fetchImpl, registry));
  }
  if (q.content.trim()) {
    blocks.push(await localizeImages(q.content, `第 ${label} 题题干`, fetchImpl, registry));
  }
  if (privateMaterial && !materialAbove) {
    blocks.push(await localizeImages(privateMaterial, `第 ${label} 题私有材料`, fetchImpl, registry));
  }
  for (const option of q.options ?? []) {
    const text = await localizeImages(
      option.text,
      `第 ${label} 题选项 ${option.label}`,
      fetchImpl,
      registry,
    );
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

export async function buildResearchPaperPackage(
  input: ResearchPaperExportInput,
  deps: ResearchExportDeps = {},
): Promise<ResearchExportPackage> {
  const selected = input.selectedIds ? new Set(input.selectedIds) : null;
  const questions = selected
    ? input.questions.filter((q) => selected.has(q.id))
    : input.questions;
  if (questions.length === 0) throw new Error('未选择可导出的题目');

  const fetchImpl = deps.fetchImpl ?? fetch;
  const docCache = new Map<string, Promise<string>>();
  const registry: ImageRegistry = {
    promiseByUrl: new Map(),
    usedNames: new Set([researchExportFilename(input.paper)]),
    images: [],
  };
  const materialAbove = isMaterialAboveStem(input.paper);
  const blocks: string[] = [`# ${input.paper.title}`];
  for (const q of questions) {
    blocks.push(await buildQuestionBlock(q, materialAbove, fetchImpl, docCache, registry));
  }
  return { markdown: `${blocks.join('\n\n')}\n`, images: registry.images };
}

export async function buildResearchPaperMarkdown(
  input: ResearchPaperExportInput,
  deps: ResearchExportDeps = {},
): Promise<string> {
  return (await buildResearchPaperPackage(input, deps)).markdown;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c = CRC32_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
    reader.readAsArrayBuffer(blob);
  });
}

function buildZip(files: Array<{ path: string; data: Uint8Array }>): Blob {
  const encoder = new TextEncoder();
  const now = new Date();
  const time = ((now.getHours() & 0x1f) << 11)
    | ((now.getMinutes() & 0x3f) << 5)
    | ((now.getSeconds() >> 1) & 0x1f);
  const date = (((now.getFullYear() - 1980) & 0x7f) << 9)
    | (((now.getMonth() + 1) & 0x0f) << 5)
    | (now.getDate() & 0x1f);

  const chunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.path);
    const crc = crc32(file.data);
    const size = file.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, time, true);
    localView.setUint16(12, date, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, size, true);
    localView.setUint32(22, size, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, file.data);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, time, true);
    centralView.setUint16(14, date, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, size, true);
    centralView.setUint32(24, size, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralChunks.push(central);

    offset += local.length + file.data.length;
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const chunk of centralChunks) {
    chunks.push(chunk);
    centralSize += chunk.length;
  }

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, files.length, true);
  eocdView.setUint16(10, files.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, centralOffset, true);
  eocdView.setUint16(20, 0, true);
  chunks.push(eocd);

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const zip = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    zip.set(chunk, pos);
    pos += chunk.length;
  }
  return new Blob([zip], { type: 'application/zip' });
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
  const pkg = await buildResearchPaperPackage(input, deps);
  const mdFilename = researchExportFilename(input.paper);
  const folderName = mdFilename.replace(/\.md$/, '');
  const encoder = new TextEncoder();
  const zipFiles: Array<{ path: string; data: Uint8Array }> = [
    { path: `${folderName}/${mdFilename}`, data: encoder.encode(pkg.markdown) },
  ];
  for (const image of pkg.images) {
    zipFiles.push({
      path: `${folderName}/${image.filename}`,
      data: await blobToBytes(image.blob),
    });
  }
  const zipFilename = `${folderName}.zip`;
  const zipBlob = buildZip(zipFiles);
  if (deps.download) deps.download(zipFilename, zipBlob);
  else defaultDownload(zipFilename, zipBlob);
  return { filename: zipFilename, questionCount };
}
