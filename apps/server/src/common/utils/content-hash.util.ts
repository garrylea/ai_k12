import { createHash } from 'node:crypto';

/** 对齐 tools/data-refinery/src/db_loader.py::normalize_content：
 *  NFKC 全半角归一 + 去所有空白 + 转小写（不删标点）。
 *  Node 的 String.prototype.normalize('NFKC') 等价于 Python unicodedata.normalize('NFKC', s)，
 *  对同一字符串产出相同码点序列，跨语言哈希一致。 */
export function normalizeForHash(content: string): string {
  return content
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function computeContentHash(content: string): string {
  return createHash('sha256').update(normalizeForHash(content)).digest('hex');
}

/** 对齐 tools/data-refinery/src/db_loader.py::options_signature：
 *  取 [{label,text}] → [String(label??'').trim(), normalizeForHash(String(text??''))]，
 *  按 (label, text) 排序后按 Python json.dumps(ensure_ascii=False) 的默认分隔符序列化。 */
function optionsSignatureForHash(options: unknown): string {
  if (!options) return '';
  let data: unknown = options;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data) as unknown;
    } catch {
      return normalizeForHash(String(options));
    }
  }
  if (!Array.isArray(data)) return '';
  const items: Array<[string, string]> = [];
  for (const opt of data) {
    if (opt === null || typeof opt !== 'object') continue;
    const o = opt as { label?: unknown; text?: unknown };
    items.push([String(o.label ?? '').trim(), normalizeForHash(String(o.text ?? ''))]);
  }
  items.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
  });
  return `[${items.map(([label, text]) => `[${JSON.stringify(label)}, ${JSON.stringify(text)}]`).join(', ')}]`;
}

const MAT_HEAD = 20;
const MAT_MID = 10;
const MAT_TAIL = 20;

/** 对齐 db_loader.py::material_fingerprint：归一后取前 20 + 中点 10 + 后 20 码点。 */
function materialFingerprintForHash(material: string): string {
  const s = normalizeForHash(material);
  if (!s) return '';
  const cps = Array.from(s);
  if (cps.length <= MAT_HEAD + MAT_MID + MAT_TAIL) return s;
  const mid = Math.floor(cps.length / 2);
  return cps.slice(0, MAT_HEAD).join('')
    + cps.slice(mid - MAT_MID / 2, mid + MAT_MID / 2).join('')
    + cps.slice(-MAT_TAIL).join('');
}

/** 对齐 tools/data-refinery/src/db_loader.py::content_hash（题干 + 选项签名 + 材料指纹）。
 *  用于教研写时复制克隆题重算 questions.content_hash，避免留下 NULL 的「隐形行」。 */
export function computeQuestionContentHash(
  content: string | null | undefined,
  options: unknown,
  materialText: string | null | undefined,
  materialUrl: string | null | undefined,
): string {
  let base = normalizeForHash(content ?? '');
  const sig = optionsSignatureForHash(options);
  if (sig) base = `${base}\x1f${sig}`;
  const mat = materialFingerprintForHash(`${materialUrl ?? ''}\n${materialText ?? ''}`);
  if (mat) base = `${base}\x1fmat:${mat}`;
  return createHash('sha256').update(base).digest('hex');
}

/** 剥掉 Markdown 图片与 HTML 注释（含 <!-- page N --> 页码标记；spec §4.2）。
 *  AI 生成的 freeform 题带图时，同一道题换图片 URL 也应命中同一条记录。 */
export function stripMarkdownImages(content: string): string {
  return content
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export function computeFreeformContentHash(content: string): string {
  const stripped = stripMarkdownImages(content);
  // 纯图片题（正文只有图片）剥完是空串：回退用原文，否则所有纯图题会撞同一个
  // sha256('') 而被去重成同一道题。
  return computeContentHash(stripped || content);
}

// 更宽松的归一化：在 normalizeForHash 基础上再去掉标点/符号。用于「同一道题
// 只是文字或格式微调」的兜底匹配（同一道题连标点都可能不完全一致）。
export const PREFIX_STRIP = /[\s,，.。!！?？;；:：、·'"“”‘’`()（）\[\]【】{}<>《》「」『』〈〉…～~〜\-—_/\\|]/g;

export function normalizeForPrefix(content: string): string {
  return content.normalize('NFKC').toLowerCase().replace(PREFIX_STRIP, '');
}

/** 题目前缀指纹：归一化后的前 N 个字（默认 20），作为 hash 未命中时的兜底键。 */
export function contentPrefix(content: string, len = 20): string {
  return normalizeForPrefix(content).slice(0, len);
}
