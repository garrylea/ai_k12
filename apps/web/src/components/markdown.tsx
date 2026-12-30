// apps/web/src/components/markdown.tsx
//
// 统一的 Markdown + LaTeX + 原生 HTML 渲染配置：所有 ReactMarkdown 使用点
// 都应从这里取 plugins / components，确保——
//   1. 图片显示：DB 题目存的是相对路径（questions/math/.../x.jpg），浏览器按
//      当前页 URL 解析会 404；必须经 resolveAsset 补 /assets/ 前缀走 Vite proxy
//      到后端 useStaticAssets（main.ts: tools/data-refinery/output/assets）。
//      破图自动隐藏（onError display:none）避免占位。
//   2. HTML 语法：数学教材的表格、特殊排版常用原生 <table> 等 HTML 描述而非
//      markdown 语法；rehype-raw 把 HAST 里的 raw 节点解析为真实元素。
//   3. 数学公式：remark-math + rehype-katex 渲染 $...$ / $$...$$。
//   4. GFM 表格/删除线：remark-gfm。
//   5. 块级 HTML 吞并修复：CommonMark 把「行首块级 HTML 标签」当 HTML 块一直吃到下一个
//      空行；LLM 题面常在 </table> 后直接接 markdown（无空行），后续内容会被吞进同一个
//      raw html 节点变成纯文本。remarkSplitHtmlBlocks 插件在 mdast 阶段切分修复（见下）。
//
// 改 ReactMarkdown 渲染相关 bug 时，先确认调用方用的是这里的导出，不要在各
// 页面再自定义一份 resolveAsset / plugins / img，否则又会漂移。
//
// 顺序：rehype-raw 必须在 rehype-katex 之前——先把 raw HTML 解析成 HAST 元素，
// 再让 katex 处理 math 节点（math 节点本身是 remark-math 在 mdast 阶段生成的，
// 已是合法节点不会被 raw 重解析，但若反过来 katex 渲染出的 HTML 会被 raw 当
// 文本再解析一次，破坏 KaTeX 输出）。
import { Children, isValidElement, useEffect, useRef, useState } from 'react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Options } from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import remarkParse from 'remark-parse';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import type { Content, Root } from 'mdast';
// KaTeX 字体通过 scripts/setup-katex-fonts.cjs 复制到 public/katex-fonts/，
// 并生成 src/styles/katex-fonts.css（修正 @font-face 路径为绝对路径 /katex-fonts/）。
// 先加载完整 CSS（含 .katex/.katex-html 等布局样式），再加载修正路径后的 @font-face
// 覆盖原 CSS 中的字体声明，解决 Vite dev 模式下 url(fonts/...) 解析失败导致的字体 404
// 和数学公式渲染错位（根号横线缺失）。
import 'katex/dist/katex.min.css';
import '@/styles/katex-fonts.css';
// 题干图 → 草稿的指针拖拽（draggableQuestionMarkdownComponents 的 img/svg 起拖时调用）
import { beginImageDrag, wasJustDragged } from './business/draft-image-drag';
import { isSvgSrc, rasterizeSvgElement, rasterizeSvgImageElement, svgToDataUrl } from './business/draft-svg-raster';
import { rehypeSanitizeDraftText } from './business/draft-text-sanitize';

// 静态资产前缀。优先取 env（生产部署可能改到 CDN），缺省 /assets/ 走 Vite proxy。
const ASSET_BASE = (import.meta.env.VITE_ASSET_BASE_URL as string) || '/assets/';

/**
 * 把 DB 里的相对图片路径补成可访问 URL。三类直接透传：
 * 1) `http(s)://` 已是绝对 URL；
 * 2) `data:` 内联；
 * 3) `/uploads/…` —— 用户上传走的是后端**另一个**静态根（`/uploads/`），
 *    自身已是绝对路径。若不特判就会被补成 `/assets/uploads/…`，
 *    而 `/assets/` 与 `/uploads/` 是两棵独立的目录树，两边都不命中 → 全链路 404。
 *    （同口径硬注释见 pages/parent-mobile/MobileChatLogsPage.tsx:66-69）
 * 其余（`questions/math/…/x.jpg` 等管线产物）才补 ASSET_BASE。
 */
export const resolveAsset = (p: string): string =>
  /^https?:\/\//.test(p) || p.startsWith('data:') || p.startsWith('/uploads/')
    ? p
    : `${ASSET_BASE}${p.replace(/^\/+/, '')}`;

// LLM 输出 JSON 时把换行双转义成 \\n，json.loads 后变成字面 \n（0x5C 0x6E，
// 反斜杠+n），react-markdown 不认字面 \n（CommonMark 反斜杠转义只对 ASCII
// 标点生效），原样显示成文本。这里把字面 \n 还原成真换行（0x0A）。避开 LaTeX
// 命令首字母（\ne \newline \nonumber \nabla \neg \nu 等）：\n 后跟字母的不动。
// MVP 前端兼容，管线层修复见 data-refinery 后续文档。
//
// 同时调 repairHtml 修 LLM 抽取题面时常见的 HTML 残缺（<tr<td> 缺 >）→ <tr><td>。
// 前端兜底：已有库数据无需重跑 data-refinery 管线即生效；管线层 extract.py 的
// repair_malformed_html 是治本（新入库数据已干净）。
const BROKEN_TAG_RE =
  /<([A-Za-z][A-Za-z0-9]*)(?=<\/?[A-Za-z][A-Za-z0-9]*(?:\s[^<>]*)?\/?>)/g;

/**
 * 修 HTML 残缺：`<tr<td>` 缺 `>` 的写法 → `<tr><td>`。
 *
 * **判据是结构，不是标签名**：只有当 `<name` 后面紧跟**一整只合法标签**
 * （`<t>` / `</t>` / `<t attr="…">`，必须有闭合的 `>`）时，才认定这个 `name`
 * 是漏了 `>` 的残缺标签。只凭「`<` 后跟字母」会误伤数学里的一切不等式链：
 * `0<AM<5`（`<5` 不是标签）、`$2<a<3$`（`<3` 不是标签）、`$m<n$`，
 * 被补成 `<AM>` / `<a>` 后 rehype-raw 解析出幽灵元素，后面的内容全被吞掉
 * （2026-11-03 数学真题 86419 第 8 题 ② 小问只剩 `0<5`）。
 *
 * 连续残缺（`<table<tr<td>`）靠反复替换收敛：第一轮修 `<tr`（后面是完整的
 * `<td>`），第二轮 `<table` 后面已是 `<tr>` 才够格。
 *
 * 详见 data-refinery extract.py repair_malformed_html（同口径）。
 */
export function repairHtml(text: string | undefined | null): string {
  if (!text || !text.includes('<')) return text ?? '';
  let out = text;
  // 链式残缺的深度 = 连续漏 `>` 的标签个数；8 轮足够，另有兜底上限防死循环。
  for (let i = 0; i < 8; i++) {
    const next = out.replace(BROKEN_TAG_RE, '<$1>');
    if (next === out) break;
    out = next;
  }
  return out;
}

// ── 富文本归一化（真实入库内容兜底）──
// 1) $$…$$ 公式：remark-math 只把「$$ 独占一行」识别为块级（display）公式；管线/LLM
//    产出的 `$$\begin{aligned}…\end{aligned}$$`（$$ 后紧跟内容）会被当行内 math 解析并
//    抛 KaTeX parse error。这里把每处 $$ 规整到独占一行，恢复 display。
// 2) 内嵌 <svg> 的围栏代码块：几何题解常写成 ```xml\n<svg…>…</svg>\n```，围栏会被渲染成
//    <pre><code>（转义文本）而非图形；这里解包「内容以 <svg 开头」的围栏，交给 rehype-raw
//    当真实 SVG 元素渲染。
// 归一化必须避开代码区（围栏块 / 行内 code），否则会破坏真正的代码示例。
const FENCED_CODE_RE = /(```[\s\S]*?```)/g;
const INLINE_CODE_RE = /(`[^`]*`)/g;
const SVG_FENCE_RE = /```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)```/g;

/** 解包「内容为 <svg>」的围栏代码块：去掉 ``` 外壳，保留原始 SVG。 */
const unwrapSvgFences = (s: string): string =>
  s.replace(SVG_FENCE_RE, (m, body: string) =>
    /^\s*<svg[\s>]/i.test(body) ? `\n${body.trim()}\n` : m,
  );

/**
 * 把 $$ 规整为独占一行（跳过行内 code），并保留原行的行首缩进。
 *
 * 函数 replacer 避免 `$$` 被当替换模式；缩进必须保留，否则列表项里的
 * `   $$AM = AC.$$` 会被顶到行首（第 0 列），CommonMark 认定列表结束、
 * 公式块与后续缩进文字脱离列表，导致下一行 `6. …` 不再是列表项而是字面文本
 * （2026-12-24 教研试卷 1877 标准答案：1–5 项正常、6. 单独露出裸数字）。
 */
const normalizeMathDelimiters = (s: string): string =>
  s
    .split(INLINE_CODE_RE)
    .map((seg, i) =>
      i % 2 === 1
        ? seg
        : seg
            .split('\n')
            .map((line) => {
              if (!line.includes('$$')) return line;
              const indent = line.match(/^[ \t]*/)?.[0] ?? '';
              return line.replace(/\$\$/g, () => `\n${indent}$$\n${indent}`);
            })
            .join('\n'),
    )
    .join('');

/**
 * 把 LaTeX 的 `\[ … \]` / `\( … \)` 归一为 remark-math 认得的 `$$ … $$` / `$ … $`。
 *
 * 背景（2026-11-01 用户报告）：LLM 生成的题目解析常写成标准 LaTeX 的 display math
 * `\[ \text{做功改变内能} \]`，而 **remark-math 只识别 `$` 系定界符**，`\[…\]` 会原样
 * 当普通文本输出（页面上就是字面 `[ \text{做功改变内能} ]`）。同一份解析在考试结果页与
 * 练习记录详情页都要渲染，所以在共享的 preprocessMarkdown 里统一归一，一处修、全局生效。
 *
 * 注意顺序：必须先归一 `\[…\]`（产出 `$$`）再由 normalizeMathDelimiters 规整为独占一行，
 * 否则 `$$` 后紧跟内容会被当行内 math 解析并抛 KaTeX parse error。
 * 代码块内不处理（由 mapOutsideFences 保证）。
 */
const normalizeLatexBrackets = (s: string): string =>
  s
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, body: string) => `\n$$\n${body}\n$$\n`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_m, body: string) => `$${body}$`);

/** 对围栏代码块之外的文本应用 fn（代码块原样保留）。 */
const mapOutsideFences = (s: string, fn: (t: string) => string): string =>
  s
    .split(FENCED_CODE_RE)
    .map((seg, i) => (i % 2 === 1 ? seg : fn(seg)))
    .join('');

// ── 填空横线转义 ──
// 中文题目的空位用连续下划线（___ / ____）表示。CommonMark 把成对的 ___X___
// 解析成「粗斜体」（emphasis > strong），下划线被当标记吃掉、页面只剩 X；落单的
// ___X（无收尾）才原样保留。这正是 2025 西城语文模拟二第 10 题的现象：
// ___②___/___③___ 显示成 ②/③，而 ___④ 幸存（该题做过人工校对，DB 原文完好，
// 不是校对吞的）。这里在预处理阶段把「连续 ≥2 个下划线」转义成 \_\_…，渲染时原样显示。
// 边界：单个 _ 不动（保留 LaTeX 下标 x_1 / Markdown 斜体）；已转义的 \_ 不二次转义；
// 行内代码与 $…$ 公式内部不动（那里的下划线是下标/代码字面语义）；**原生 HTML 元素
// 内部的文本也不动**——rehype-raw 不会把 HTML 里的文本再当 markdown 解析，转义出的
// \_ 永远不会被还原，反斜杠会原样漏到页面（2026-11-21 西城模拟二第 20 题
// `<td>见证着____2____</td>` 显示成 \_\_\_\_2\_\_\_\_）。HTML 内部文本本就不会被
// CommonMark 当强调标记吃掉，无需转义。
const BLANK_UNDERSCORE_RE = /_{2,}/g;
// 整串按「公式 / 行内代码 / HTML 标签」切成 token，逐个处理并跟踪 HTML 嵌套深度。
const SKIP_OR_HTML_TAG_RE =
  /(\$\$[\s\S]*?\$\$|\$[^$\n]*?\$|`[^`]*`|<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>)/g;
const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const escapeRuns = (text: string): string =>
  text.replace(BLANK_UNDERSCORE_RE, (run, offset: number, full: string) =>
    // 前一个字符是反斜杠说明已经被转义过（如已入库的 \_\_\_\_），不再动
    offset > 0 && full[offset - 1] === '\\' ? run : run.replace(/_/g, '\\_'),
  );

/** HTML 开/闭标签是否改变嵌套深度（自闭合与 void 元素不改变）。 */
function nextHtmlDepth(depth: number, tag: string): number {
  if (/^<\//.test(tag)) return Math.max(0, depth - 1);
  if (/\/\s*>$/.test(tag)) return depth;
  const name = /^<([A-Za-z][A-Za-z0-9-]*)/.exec(tag)?.[1]?.toLowerCase();
  return name && VOID_HTML_TAGS.has(name) ? depth : depth + 1;
}

const escapeBlankUnderscores = (s: string): string => {
  let out = '';
  let last = 0;
  let depth = 0;
  for (const m of s.matchAll(SKIP_OR_HTML_TAG_RE)) {
    const token = m[0];
    const start = m.index ?? 0;
    const text = s.slice(last, start);
    out += depth > 0 ? text : escapeRuns(text); // 仅转义 HTML 外的普通文本
    out += token; // 公式 / 行内代码 / HTML 标签一律原样
    if (/^<\/?[A-Za-z]/.test(token)) depth = nextHtmlDepth(depth, token);
    last = start + token.length;
  }
  const tail = s.slice(last);
  return out + (depth > 0 ? tail : escapeRuns(tail));
};

// ── Markdown 表格吞并修复（splitMarkdownTables）──
// GFM 表格没有显式结束标记：规范上要遇到空行（或另一个块级结构）才结束，否则后面紧接的
// 普通文本行会被当作表格新行（单格 td）吞进表格里。LLM 抽取的题面常在表格最后一行后
// 直接接正文（如「北京市这些便民举措」无空行），这里在表格最后一行与后续非表格行之间
// 补一个空行，让正文恢复为普通段落。只处理行首为 `|` 的表格行（与材料段落化口径一致）。
const MD_TABLE_LINE_RE = /^\s*\|/;
const MD_TABLE_SEP_RE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;

const splitMarkdownTables = (s: string): string => {
  if (!s.includes('|')) return s;
  const out: string[] = [];
  let inTable = false;
  for (const line of s.split('\n')) {
    if (!line.trim()) {
      inTable = false;
    } else if (inTable && !MD_TABLE_LINE_RE.test(line)) {
      out.push(''); // 表格结束：补空行隔开后续正文
      inTable = false;
    }
    out.push(line);
    if (MD_TABLE_LINE_RE.test(line) && MD_TABLE_SEP_RE.test(line)) inTable = true;
  }
  return out.join('\n');
};

export const preprocessMarkdown = (s: string | undefined | null): string => {
  if (!s) return '';
  const restored = repairHtml(s.replace(/\\n(?![a-zA-Z])/g, '\n'));
  return mapOutsideFences(unwrapSvgFences(restored), (t) =>
    splitMarkdownTables(
      escapeBlankUnderscores(normalizeMathDelimiters(normalizeLatexBrackets(t))),
    ),
  );
};

// ── 材料段落化 ──
// 题库/管线产出的 material_text 用**单个换行**分隔自然段（MinerU 一行一段；
// 764 份材料里 664 份只有单换行），而 CommonMark 把单个换行当软换行，渲染时
// 所有段落挤成一段（2026-11-07 用户报告第 20 题《只此眉山》）。这里在渲染前
// 把「段间换行」补成空行，但保留以下不能拆的情况：
//   - 行尾 ≥2 空格 / 反斜杠：Markdown 硬换行（古诗分行，见题 12《行路难》）；
//   - 图片行与紧随其后的图注：MarkdownParagraph 靠同一段的 children 认图注；
//   - 表格行之间、列表项之间；
//   - 围栏代码块与 $$ 公式块内部；
//   - 原生 HTML 块内部（完整块级闭合标签之后才允许断开）。
const HARD_BREAK_END_RE = /(?:\s{2,}|\\)$/;
const IMAGE_LINE_RE = /^\s*!\[/;
const HTML_LINE_RE = /^\s*</;
const TABLE_LINE_RE = /^\s*\|/;
const LIST_ITEM_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const FENCE_LINE_RE = /^\s*(?:```|~~~)/;
const MATH_FENCE_LINE_RE = /^\s*\$\$\s*$/;
/** 图注/资料来源等固定前缀（可长于 10 字，如「图1 不同材料含量…」）。 */
const CAPTION_PREFIX_RE =
  /^(?:图\s*[0-9一二三四五六七八九十]|图注|图片|表\s*[0-9一二三四五六七八九十]|资料来源|数据来源|注\s*[:：]|[甲乙丙丁]\s*$)/;
/** 分格编号必须**单独一行**才算图注：正文段落也常以 ①…⑩ 开头（2026-11-07 实测）。 */
const PANEL_MARKER_RE = /^[①②③④⑤⑥⑦⑧⑨⑩]\s*$/;
/** 「材料二」「【材料三】」「## 材料…」是节标题，不能当图注并进图片段。 */
const MATERIAL_HEADING_RE = /^(?:#{1,6}\s|[【\[]?材\s*料\s*[一二三四五六七八九十])/;
/** 图片下一行不超过 20 字时作为图注。 */
const FIG_CAPTION_MAX_LENGTH = 20;

/**
 * 是否是「图片的注解」：图注、资料来源、分格标签（烧杯/实验1/①）等。
 * 判据：固定前缀，或短行且无句末标点（不是完整句子）。真实材料里图注常超过
 * 20 字（「图1 不同远红外材料含量的面料升温情况」），不能只按长度判断。
 */
function isCaptionLike(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  if (/^#{1,6}\s/.test(s)) return false;
  if (MATERIAL_HEADING_RE.test(s)) return false;
  if (PANEL_MARKER_RE.test(s)) return true;
  if (CAPTION_PREFIX_RE.test(s)) return true;
  return s.length <= 30 && !/[。！？；]/.test(s);
}

/** 图片后的第一行不超过 20 字时也视为图注；带圈编号后还有正文的是新段落。 */
function isShortCaptionLine(line: string): boolean {
  const s = line.trim();
  if (!s || MATERIAL_HEADING_RE.test(s)) return false;
  if (/^[①②③④⑤⑥⑦⑧⑨⑩]\S/.test(s)) return false;
  return s.length <= FIG_CAPTION_MAX_LENGTH;
}

function shouldSplitMaterialLine(prev: string, cur: string): boolean {
  if (!prev.trim() || !cur.trim()) return false;
  if (HARD_BREAK_END_RE.test(prev)) return false;
  const prevHtml = HTML_LINE_RE.test(prev);
  const curHtml = HTML_LINE_RE.test(cur);
  if (prevHtml || curHtml) {
    // HTML 块内部保持不动；完整块级闭合标签之后允许另起一段。
    return prevHtml && !curHtml && BLOCK_HTML_CLOSE_END_RE.test(prev);
  }
  const prevTable = TABLE_LINE_RE.test(prev);
  const curTable = TABLE_LINE_RE.test(cur);
  if (prevTable !== curTable) return true; // 表格与正文之间要空行
  if (prevTable && curTable) return false; // 表格行之间不拆
  if (LIST_ITEM_LINE_RE.test(prev) && LIST_ITEM_LINE_RE.test(cur)) return false; // 同一列表
  return true;
}

export const preprocessMaterialMarkdown = (s: string | undefined | null): string => {
  const prepared = preprocessMarkdown(s);
  // 「注：」「注释：」「【注】」整行是注释（多用于文言文实词/出处），单独包成灰字小段，
  // 免得和正文同字号混在一起。先包再分段：包出来的 HTML 行会被段落化逻辑当 HTML 块跳过。
  const withNotes = prepared
    .split('\n')
    .map((line) =>
      /^\s*(?:注|注释)\s*[:：]|^\s*[\[【]\s*注\s*释?\s*[\]】]/.test(line)
        ? `\n<p class="cn-material-note">${line.trim()}</p>\n`
        : line,
    )
    .join('\n');
  if (!withNotes.includes('\n')) return withNotes;
  const out: string[] = [];
  let inFence = false;
  let inMath = false;
  // 处于「图片的注解块」：图片行之后的连续图注/分格标签（可多行）不再补空行。
  let captionBlock = false;
  let captionSeen = false;
  for (const line of withNotes.split('\n')) {
    const fence = FENCE_LINE_RE.test(line);
    const mathFence = MATH_FENCE_LINE_RE.test(line);
    const insideBlock = inFence || inMath;
    const blank = !line.trim();
    const image = IMAGE_LINE_RE.test(line);

    if (insideBlock) {
      out.push(line);
    } else if (blank) {
      out.push(line);
      captionBlock = false;
      captionSeen = false;
    } else if (image) {
      out.push(line);
      captionBlock = true;
      captionSeen = false;
    } else if (
      captionBlock
      && !fence
      && !mathFence
      && (isCaptionLike(line) || (!captionSeen && isShortCaptionLine(line)))
    ) {
      out.push(line); // 多行图注（资料来源 → 图1）/ 分格标签（烧杯、胶头滴管）
      captionSeen = true;
    } else {
      const prev = out.length > 0 ? out[out.length - 1] : '';
      if (!fence && !mathFence && shouldSplitMaterialLine(prev, line)) out.push('');
      out.push(line);
      captionBlock = false;
      captionSeen = false;
    }
    if (fence) inFence = !inFence;
    if (mathFence) inMath = !inMath;
  }
  return out.join('\n');
};

// ── CommonMark HTML 块吞并修复（remarkSplitHtmlBlocks）──
// CommonMark 规则：行首为块级 HTML 标签（<table> 等）时会进入「HTML 块」解析，一直吃到
// 下一个空行。LLM 抽取/生成的题面常在 </table> 等闭合标签后直接接 markdown 段落（无空行），
// 导致其后的 markdown/LaTeX 全部被吞进同一个 raw html 节点，rehype-raw 只会把它当普通文本
// 输出（<p>、**加粗**、$..$ 全部失效）。
// 此插件在 mdast 阶段把这类 html 节点按「最后一个块级闭合标签行」切分：闭合标签之后的
// 非空且非 < 开头的内容视为新的 markdown 段落，用嵌套 remark 处理器（tailPlugins 与主管线
// 一致）重新解析后插回树中，恢复后续内容的正常渲染。
const BLOCK_HTML_CLOSE_END_RE =
  /<\/(?:table|div|p|ul|ol|li|h[1-6]|pre|blockquote|section|article|figure|details|summary|tbody|thead|tfoot|tr|td|th|caption|colgroup|dl|dt|dd|address|aside|center|fieldset|figcaption|footer|form|header|main|nav)(?:\s[^>]*)?>\s*$/;
const STANDALONE_HR_LINE_RE = /^[ \t]*<hr(?:\s[^>]*)?\/?>\s*$/;
const HTML_LINE_START_RE = /^\s*</;

function splitGreedyHtmlBlock(value: string): { html: string; md: string } | null {
  const lines = value.split('\n');
  // 最后一个「块级闭合标签行」下标；之后第一个非空、非 < 开头的行即为 markdown 起点。
  let lastClose = -1;
  for (let i = 0; i < lines.length; i++) {
    if (BLOCK_HTML_CLOSE_END_RE.test(lines[i]) || STANDALONE_HR_LINE_RE.test(lines[i])) {
      lastClose = i;
    }
  }
  if (lastClose === -1) return null; // 无块级闭合标签（纯行内 HTML），不切分
  let mdStart = -1;
  for (let i = lastClose + 1; i < lines.length; i++) {
    if (lines[i].trim() !== '') {
      mdStart = i;
      break;
    }
  }
  if (mdStart === -1) return null; // 纯 HTML 块，无需切分
  if (HTML_LINE_START_RE.test(lines[mdStart])) return null; // 后续仍是未闭合 HTML，不切分
  return { html: lines.slice(0, mdStart).join('\n'), md: lines.slice(mdStart).join('\n') };
}

/** remark 插件：切分被 CommonMark HTML 块吞并的 markdown 尾部（见上注释）。 */
function remarkSplitHtmlBlocks(tailPlugins: NonNullable<Options['remarkPlugins']>) {
  // 尾部重新解析用的嵌套处理器（与主管线同款插件，保证 $..$/表格等规则一致）
  const tailProcessor = unified().use(remarkParse).use(tailPlugins);
  return () => (tree: Root) => {
    visit(tree, 'html', (node, index, parent) => {
      if (parent == null || index == null) return;
      const parts = splitGreedyHtmlBlock(node.value);
      if (!parts) return;
      const tail = tailProcessor.parse(parts.md);
      // 原 html 节点截为纯 HTML 部分，尾部按 markdown 重新解析后插入其后
      parent.children.splice(index, 1, { ...node, value: parts.html }, ...(tail.children as Content[]));
    });
  };
}

// 单个 ~ 成对出现（如数量范围 `2~3 ℃ 到 4~5 ℃`）不能被 GFM 当成删除线；
// 只保留标准的 `~~...~~` 删除线语法。
const remarkGfmNoSingleTilde: NonNullable<Options['remarkPlugins']>[number] = [
  remarkGfm,
  { singleTilde: false },
];

/** 标准 remark 插件集：数学 + GFM（表格/删除线/任务列表）+ 块级 HTML 吞并修复。 */
export const markdownRemarkPlugins: NonNullable<Options['remarkPlugins']> = [
  remarkMath,
  remarkGfmNoSingleTilde,
  remarkSplitHtmlBlocks([remarkMath, remarkGfmNoSingleTilde]),
];

/** remark 插件集（带换行保留）：草稿预览 / 学生作答等需要尊重软换行的场景。 */
export const markdownRemarkPluginsWithBreaks: NonNullable<Options['remarkPlugins']> = [
  remarkMath,
  remarkGfmNoSingleTilde,
  remarkBreaks,
  remarkSplitHtmlBlocks([remarkMath, remarkGfmNoSingleTilde, remarkBreaks]),
];

/** 标准 rehype 插件集：原生 HTML 解析 + KaTeX 数学渲染。顺序见文件头注释。
 *
 * KaTeX 默认 output: 'htmlAndMathml'，同时输出 HTML 视觉层 + MathML 语义层。
 * Chrome 109+ 开始原生支持 MathML，其渲染可能与 KaTeX 的 CSS 定位冲突，
 * 导致根号横线错位（如 \sqrt{8} 显示为 /8）。强制 output: 'html' 只保留
 * CSS 视觉渲染，彻底规避 MathML 与 HTML 层的重叠/错位问题。
 */
// 原始几何示意图 <svg>（rehype-raw 从题解 HTML 解析而来）带 SVG 连字符属性
// （font-size / stroke-width …）。react-markdown 对 SVG 命名空间识别有限，连字符属性
// 直接透传会触发 React "Invalid DOM property `font-size`" 警告。统一转成 camelCase
// （React 对 SVG 属性两种写法都接受，camelCase 为惯用）。KaTeX 输出已是 camelCase，不受影响。
const SVG_ATTR_CAMEL: Record<string, string> = {
  'font-size': 'fontSize',
  'font-weight': 'fontWeight',
  'font-family': 'fontFamily',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'stroke-width': 'strokeWidth',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-dashoffset': 'strokeDashoffset',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'fill-opacity': 'fillOpacity',
  'stroke-opacity': 'strokeOpacity',
  'fill-rule': 'fillRule',
  'clip-rule': 'clipRule',
  'clip-path': 'clipPath',
  'marker-width': 'markerWidth',
  'marker-height': 'markerHeight',
  'marker-end': 'markerEnd',
  'marker-start': 'markerStart',
  'marker-mid': 'markerMid',
};

function rehypeSvgAttrNames() {
  return (tree: Root) => {
    visit(tree, 'element', (node) => {
      const props = (node as { properties?: Record<string, unknown> }).properties;
      if (!props) return;
      for (const [kebab, camel] of Object.entries(SVG_ATTR_CAMEL)) {
        if (kebab in props) {
          props[camel] = props[kebab];
          delete props[kebab];
        }
      }
    });
  };
}

/**
 * 给内嵌几何示意 <svg> 打标（md-svg-figure），供 CSS 限制在容器内等比缩放。
 * 题库里的插图 SVG 常带固定像素尺寸（如 width="800" height="450"），在教研明细表的
 * 窄题干列会横向溢出、跨过后面好几列。
 * 必须在 rehype-katex 之后按祖先 .katex 排除：KaTeX 公式内部也用 <svg> 画根号/分数线，
 * 给它们加 max-width/height:auto 会破坏公式尺寸计算（根号横线缺失、公式错位）。
 */
function rehypeTagSvgFigures() {
  return (tree: Root) => {
    const walk = (node: HastLike, insideKatex: boolean) => {
      const isKatex =
        insideKatex ||
        (node.type === 'element' &&
          Array.isArray(node.properties?.className) &&
          (node.properties.className as string[]).includes('katex'));
      for (const child of node.children ?? []) {
        if (child.type === 'element' && child.tagName === 'svg' && !isKatex) {
          const cls = child.properties?.className;
          const list = Array.isArray(cls)
            ? cls.map(String)
            : typeof cls === 'string'
              ? cls.split(/\s+/).filter(Boolean)
              : [];
          if (!list.includes('md-svg-figure')) list.push('md-svg-figure');
          child.properties = { ...child.properties, className: list };
        }
        walk(child, isKatex);
      }
    };
    walk(tree as unknown as HastLike, false);
  };
}

// ── 原生 HTML 里的 $…$ 公式 ────────────────────────────────────────────────
// remark-math 只处理 markdown 文本节点，**不解析 raw HTML 内部**。LLM/题库生成的
// 标准答案常把公式写进 HTML 表格单元格（如 `<td> $S/mm^{2}$ </td>`），rehype-raw
// 把表格解析成元素后，单元格里的 `$S/mm^{2}$` 就成了一串普通文本 → 页面上原样显示
// 美元符号（2026-11-02 用户报告：物理第 30 题实验数据记录表）。
//
// 修法：rehype-raw 之后、rehype-katex 之前，把文本节点里的 `$$…$$` / `$…$` 包成
// `<span class="math math-inline">` / `<div class="math math-display">`（正是
// remark-math 产出的形状），交给 rehype-katex 正常渲染。remark-math 已处理的公式
// 是 math 节点（文本里没有 `$`），不会被二次命中；`code`/`pre` 内跳过。
interface HastLike {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastLike[];
}

/** 前面已有定界符的 $…$（$$ 优先），行内公式要求紧贴内容、不跨行。 */
const MATH_IN_HTML_RE = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
const MATH_SKIP_TAGS = new Set(['code', 'pre', 'style', 'script', 'textarea']);

const mathElement = (tex: string, display: boolean): HastLike =>
  display
    ? { type: 'element', tagName: 'div', properties: { className: ['math', 'math-display'] }, children: [{ type: 'text', value: tex }] }
    : { type: 'element', tagName: 'span', properties: { className: ['math', 'math-inline'] }, children: [{ type: 'text', value: tex }] };

/** 把一段文本按公式切成 [文本, 公式, 文本…]；没有公式返回 null。 */
function splitMathText(value: string): HastLike[] | null {
  const out: HastLike[] = [];
  let last = 0;
  let matched = false;
  for (const m of value.matchAll(MATH_IN_HTML_RE)) {
    const [full, displayTex, inlineTex] = m;
    const display = displayTex !== undefined;
    const tex = display ? displayTex : inlineTex;
    // 行内公式不能以空白开头/结尾（$ 100 元 $、$100 到 $200 里的第二段都不算公式）。
    if (!display && (/^\s/.test(tex) || /\s$/.test(tex))) continue;
    const start = m.index ?? 0;
    if (start > last) out.push({ type: 'text', value: value.slice(last, start) });
    out.push(mathElement(tex, display));
    last = start + full.length;
    matched = true;
  }
  if (!matched) return null;
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
}

function rehypeMathInHtml() {
  return (tree: HastLike) => {
    const walk = (node: HastLike, insideSkip: boolean) => {
      if (!node.children) return;
      const skip = insideSkip || (node.type === 'element' && MATH_SKIP_TAGS.has(node.tagName ?? ''));
      const next: HastLike[] = [];
      for (const child of node.children) {
        if (child.type === 'text' && !skip && child.value) {
          const parts = splitMathText(child.value);
          if (parts) {
            next.push(...parts);
            continue;
          }
        }
        walk(child, skip);
        next.push(child);
      }
      node.children = next;
    };
    walk(tree, false);
  };
}

/** 取节点纯文本（数学节点内容都是 text 子节点）。 */
function hastText(node: HastLike): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(hastText).join('');
}

function hastClassList(node: HastLike): string[] {
  const cls = node.properties?.className;
  if (Array.isArray(cls)) return cls.map(String);
  if (typeof cls === 'string') return cls.split(/\s+/).filter(Boolean);
  return [];
}

/**
 * 在 rehype-katex 之前给每个公式节点包一层带 `data-tex` 的包装元素。
 *
 * rehype-katex 会把 math 节点整体替换成 KaTeX 渲染出的 HTML，原始 TeX 源码随之
 * 丢失，页面复制出来的公式只是排版字形。复制转 Markdown（markdown-copy.ts）
 * 依赖这里的 `data-tex` 还原 `$…$` / `$$…$$`。
 *
 * 用包装层而不是直接挂在 math 节点上：rehype-katex 替换时不会保留原节点属性。
 * 行内公式包 `<span>`，块级包 `<div>`，不改 className，避免影响布局与 KaTeX 选择器。
 */
function rehypeWrapMathSource() {
  return (tree: HastLike) => {
    const walk = (node: HastLike) => {
      const children = node.children;
      if (!children) return;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (child.type === 'element') {
          const classes = hastClassList(child);
          const display = classes.includes('math-display');
          const inline = classes.includes('math-inline');
          if (display || inline) {
            children[i] = {
              type: 'element',
              tagName: display ? 'div' : 'span',
              properties: { dataTex: hastText(child) },
              children: [child],
            };
            continue;
          }
        }
        walk(child);
      }
    };
    walk(tree as unknown as HastLike);
  };
}

export const markdownRehypePlugins: NonNullable<Options['rehypePlugins']> = [
  rehypeRaw,
  rehypeMathInHtml,
  rehypeWrapMathSource,
  [rehypeKatex, { output: 'html' }],
  rehypeSvgAttrNames,
  rehypeTagSvgFigures,
];

/** 草稿文本专用 rehype 管线：raw → 清洗 → 公式 → KaTeX → SVG 属性名。
 *  与题面管线的唯一差别是 rehypeRaw 后多一步 sanitize（草稿输入来自剪贴板，不可信）。 */
export const draftMarkdownRehypePlugins: NonNullable<Options['rehypePlugins']> = [
  rehypeRaw,
  rehypeSanitizeDraftText,
  rehypeMathInHtml,
  rehypeWrapMathSource,
  [rehypeKatex, { output: 'html' }],
  rehypeSvgAttrNames,
  rehypeTagSvgFigures,
];

export interface MarkdownImgProps {
  src?: string;
  alt?: string;
  /** 自定义 className（不同上下文图片尺寸差异大：题面 inline 小图、卡片正文大图、聊天气泡中图）。
   *  启用 bucketHeight 时 className 不要带固定高——高度由分桶算法给（见下）。 */
  className?: string;
  /** 题面图按宽高比分桶固定高度（仅题面图启用）：
   *  ratio = naturalWidth / naturalHeight；> 5 → 60px（超宽矩形）；
   *  其它 → 120px。
   *  onLoad 后按自然尺寸落桶；默认 120px（常见桶）避免首屏过高。宽按比例自适应（max-w-full 兜底）。 */
  bucketHeight?: boolean;
  /** 点图放大（默认开）。选项按钮里也生效，点图不会顺带选中该选项。 */
  zoomable?: boolean;
  /** 可作为「拖进草稿」的图源（题干/材料启用）：移动 >10px 起拖，<=10px 仍是点击放大 */
  dragToDraft?: boolean;
}

/** 起拖阈值（CSS px）：小于它仍按点击处理（点图放大），避免轻触就拖走 */
const DRAFT_DRAG_THRESHOLD = 10;

/**
 * 拖进草稿的通用指针状态机（MarkdownImg 与内嵌 <svg> 共用）：
 * 按下记原点（pointerId 过滤副指针/手掌）→ 位移 >10px 起拖。
 * resolveSrc 返回 string 时同步起拖（普通图片行为不变）；返回 Promise 时（SVG 先栅格化 PNG）
 * 挂 pending 并跟踪期间的最新指针位置，就绪后在该位置起拖；期间抬手/取消则丢弃结果。
 */
function useDraftDragSource(
  resolveSrc: (el: Element, e: React.PointerEvent<Element>) => string | Promise<string>,
) {
  const stateRef = useRef<{
    origin: { x: number; y: number; pointerId: number } | null;
    pending: { pointerId: number; x: number; y: number; token: number } | null;
    token: number;
  }>({ origin: null, pending: null, token: 0 });

  const onPointerDown = (e: React.PointerEvent<Element>) => {
    if (!e.isPrimary) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    stateRef.current.origin = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<Element>) => {
    const st = stateRef.current;
    if (st.pending) {
      if (st.pending.pointerId === e.pointerId) {
        st.pending.x = e.clientX;
        st.pending.y = e.clientY;
      }
      return;
    }
    const origin = st.origin;
    if (!origin || origin.pointerId !== e.pointerId) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) <= DRAFT_DRAG_THRESHOLD) return;
    st.origin = null; // 一次按下只起一次拖
    const pointerId = e.pointerId;
    const result = resolveSrc(e.currentTarget, e);
    if (typeof result === 'string') {
      beginImageDrag({ src: result, pointerId, clientX: e.clientX, clientY: e.clientY });
      return;
    }
    const token = ++st.token;
    st.pending = { pointerId, x: e.clientX, y: e.clientY, token };
    result.then((src) => {
      const cur = stateRef.current;
      if (cur.pending?.token !== token) return; // 等栅格化期间已抬手/取消
      const p = cur.pending;
      cur.pending = null;
      beginImageDrag({ src, pointerId, clientX: p.x, clientY: p.y });
    }).catch(() => {
      const cur = stateRef.current;
      if (cur.pending?.token === token) cur.pending = null;
    });
  };

  const endDrag = (e: React.PointerEvent<Element>) => {
    const st = stateRef.current;
    if (st.pending && st.pending.pointerId === e.pointerId) {
      st.pending = null;
      st.token += 1;
    }
    const origin = st.origin;
    if (origin && origin.pointerId !== e.pointerId) return; // 副指针抬手不结束主指针的按下
    st.origin = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag };
}

/**
 * 默认 img：补 /assets/ 前缀（resolveAsset）+ 破图隐藏（onError）。
 * 默认 className 偏 inline 小尺寸（题面/题块/列表项常用）；卡片正文等需要大图的
 * 场景通过 className 覆盖（如 CourseDetailPage 用 max-h-[60vh]）。
 * 题面图通过 bucketHeight 启用按宽高比分桶固定高度（见 prop 注释）。
 */
export function MarkdownImg({ src, alt, className, bucketHeight, zoomable = true, dragToDraft }: MarkdownImgProps) {
  // 分桶高度状态：bucketHeight=true 时生效，null 表示不参与 className 拼装。
  // 必须无条件调 useState（hooks 规则）——bucketHeight 在调用点是常量，不会切换。
  const [bucketClass, setBucketClass] = useState<string | null>(bucketHeight ? 'h-[120px]' : null);
  const [zoom, setZoom] = useState(false);
  // 背景关闭只认「按下就在背景上」：从图片上按下、拖到背景松手时浏览器会把 click
  // 派发到共同祖先（遮罩），用 onClick 无差别关闭会被拖拽误关。
  const zoomBackdropDownRef = useRef(false);
  const finalClass = (bucketHeight
    ? `${className ?? ''} ${bucketClass ?? ''}`.trim()
    : (className ?? 'block mx-auto my-2 max-w-full h-[50px] object-contain rounded-lg'))
    + (zoomable ? ' cursor-zoom-in' : '');
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoom(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);

  // 拖进草稿（指针事件，鼠标/触屏/手写笔同一套；iPad Safari 不支持 HTML5 拖拽）：
  // 位移超过阈值才开始拖，否则保持「点图放大」。touch-action:pan-y 保留纵向滚动。
  // src 是 SVG 图时先栅格化成 PNG（草稿只放位图）；跨域污染等失败退回原地址。
  const drag = useDraftDragSource((el) => {
    const resolved = resolveAsset(src ?? '');
    if (!isSvgSrc(resolved)) return resolved;
    return rasterizeSvgImageElement(el as HTMLImageElement).catch(() => resolved);
  });
  const zoomOverlay = zoom && createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="放大图片"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4"
      onMouseDown={(e) => { zoomBackdropDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        if (e.target === e.currentTarget && zoomBackdropDownRef.current) setZoom(false);
        zoomBackdropDownRef.current = false;
      }}
    >
      <img
        src={resolveAsset(src ?? '')}
        alt={alt ?? ''}
        className="max-h-[90vh] max-w-[92vw] object-contain"
        onClick={(e) => e.stopPropagation()}
      />
    </div>,
    document.body,
  );
  return (
    <>
    <img
      src={src ? resolveAsset(src) : ''}
      alt={alt ?? ''}
      className={finalClass}
      onLoad={
        bucketHeight
          ? (e) => {
              const img = e.currentTarget;
              const w = img.naturalWidth;
              const h = img.naturalHeight;
              if (!w || !h) return;
              const ratio = w / h;
              setBucketClass(ratio > 5 ? 'h-[60px]' : 'h-[120px]');
            }
          : undefined
      }
      onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
      // 拖源（仅题干/材料图）：按下记原点，位移过阈值交给拖拽模块；draggable=false 关掉浏览器原生图片拖拽
      onPointerDown={dragToDraft ? drag.onPointerDown : undefined}
      onPointerMove={dragToDraft ? drag.onPointerMove : undefined}
      onPointerUp={dragToDraft ? drag.onPointerUp : undefined}
      onPointerCancel={dragToDraft ? drag.onPointerCancel : undefined}
      draggable={dragToDraft ? false : undefined}
      style={dragToDraft ? { touchAction: 'pan-y', WebkitTouchCallout: 'none', userSelect: 'none' } : undefined}
      // 点图放大：stopPropagation 避免在「选项按钮」里点图被当成选中选项。
      // 刚拖完的 click（松手就落在图上）不再打开放大浮层，否则拖动结束立刻弹大图。
      onClick={zoomable ? (e) => { e.stopPropagation(); if (wasJustDragged()) return; setZoom(true); } : undefined}
      title={zoomable ? '点击放大' : undefined}
    />
    {zoomOverlay}
    </>
  );
}

/**
 * 内嵌 `<svg>` 拖进草稿：起拖时栅格化成 PNG（与图片共用同一套草稿贴图链路）。
 * 栅格化失败（极少见的 canvas 不可用）退回序列化 SVG data URL 兜底。
 */
function rasterizeSvgForDraft(svg: SVGSVGElement): Promise<string> {
  const fallback = svgToDataUrl(svg)?.dataUrl ?? null;
  return rasterizeSvgElement(svg).catch(() => {
    if (fallback) return fallback;
    throw new Error('svg rasterize failed');
  });
}

export interface MarkdownSvgProps extends ComponentPropsWithoutRef<'svg'> {
  /** react-markdown 注入的 HAST 节点，不能透传到 DOM */
  node?: unknown;
}

/**
 * 题干/材料里内嵌的 `<svg>`（rehype-raw 解析出的真实元素）：可拖进草稿，落草稿时统一是 PNG 位图。
 * 仅 `draggableQuestionMarkdownComponents` 覆盖 svg；默认 `markdownComponents` 不覆盖（KaTeX 保护）。
 * KaTeX 公式内部也用 `<svg>` 画根号等：事件里用 closest('.katex') 跳过，不参与拖拽。
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function MarkdownSvg({ node: _node, children, style, ...rest }: MarkdownSvgProps) {
  const drag = useDraftDragSource((el) => rasterizeSvgForDraft(el as SVGSVGElement));
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.currentTarget as Element).closest('.katex')) return;
    // 嵌套 <svg> 只让最内层处理，避免外层冒泡再起一次拖
    if ((e.target as Element | null)?.closest?.('svg') !== e.currentTarget) return;
    drag.onPointerDown(e);
  };
  return (
    <svg
      {...rest}
      style={{ ...style, touchAction: style?.touchAction ?? 'pan-y' }}
      onPointerDown={onPointerDown}
      onPointerMove={drag.onPointerMove}
      onPointerUp={drag.onPointerUp}
      onPointerCancel={drag.onPointerCancel}
    >
      {children}
    </svg>
  );
}

/**
 * 图注：紧跟在图片后面、下一行不超过 20 字的短说明。
 *
 * 图注只认图片后的下一行文字；`![alt](url)` 的 alt 是图片替代文本，不作为图注。
 * 图片后与图同行的文字、空行后的文字，以及超过 20 字的文字都仍按正文处理。
 * 图注行可以含行内 markdown/LaTeX（`$R_1$`、`**图1**`、反引号等），这些会被解析成
 * React 元素而不是字符串，必须整行收集成节点后再渲染（2026-12-13 修复）。
 */
/** 纯图号（「图5」），后面可能还跟一个分格小标「乙」，要合成「图5乙」。 */
const FIG_NO_ONLY_RE = /^图\s*[0-9一二三四五六七八九十]+(?:[-－—]\s*[0-9]+)?$/;
const PANEL_LETTER_RE = /^[甲乙丙丁]$/;

/** 节点里的可见文字：长度判据用（KaTeX 的 output 是 'html'，只取到一层文字）。 */
function reactNodeText(c: ReactNode): string {
  if (typeof c === 'string') return c;
  if (typeof c === 'number') return String(c);
  if (Array.isArray(c)) return c.map(reactNodeText).join('');
  if (isValidElement(c)) return reactNodeText((c.props as { children?: ReactNode }).children);
  return '';
}

/** 只去图注首尾空白，保留「图1 $R_1$」中间的空格。 */
function trimCaptionNodes(nodes: ReactNode[]): ReactNode[] {
  const out = [...nodes];
  for (let n = 0; n < out.length; n += 1) {
    if (typeof out[n] !== 'string') continue;
    out[n] = (out[n] as string).trimStart();
    break;
  }
  for (let n = out.length - 1; n >= 0; n -= 1) {
    if (typeof out[n] !== 'string') continue;
    out[n] = (out[n] as string).trimEnd();
    break;
  }
  return out;
}

type ParaBlock =
  | { kind: 'text'; nodes: ReactNode[] }
  | { kind: 'figure'; images: ReactNode[]; caption: ReactNode[] | null };

export function MarkdownParagraph({ children, className }: { children?: ReactNode; className?: string }) {
  const items = Children.toArray(children);
  // 按 **src 属性**认图，而不是按组件身份：题面区把 img 换成了 MarkdownImg 的包装
  // 组件（QuestionRunner 的 questionMarkdownComponents），`c.type === MarkdownImg`
  // 在那里永远不成立（2026-11-01 实测图注没生效）。
  const isImg = (c: ReactNode) =>
    isValidElement(c) && typeof (c.props as { src?: unknown }).src === 'string';
  const isBlank = (c: ReactNode) => typeof c === 'string' && c.trim() === '';
  const isBreak = (c: ReactNode) => isValidElement(c) && c.type === 'br';

  // 一段里可能有多组「图 + 小标」（三幅并排图的甲乙丙），必须逐个收，不能只看段尾。
  const blocks: ParaBlock[] = [];
  let buf: ReactNode[] = [];
  const flushText = () => {
    if (buf.some((c) => !isBlank(c))) blocks.push({ kind: 'text', nodes: buf });
    buf = [];
  };

  let i = 0;
  while (i < items.length) {
    if (!isImg(items[i])) {
      buf.push(items[i]);
      i += 1;
      continue;
    }
    // 连续的多张图（中间只有空白/换行）算同一幅
    const images: ReactNode[] = [items[i]];
    let captionOnNextLine = false;
    let j = i + 1;
    while (j < items.length) {
      if (isBreak(items[j])) {
        captionOnNextLine = true;
        j += 1;
        continue;
      }
      if (isBlank(items[j])) {
        if (typeof items[j] === 'string' && (items[j] as string).includes('\n')) {
          captionOnNextLine = true;
        }
        j += 1;
        continue;
      }
      if (isImg(items[j])) {
        images.push(items[j]);
        captionOnNextLine = false;
        j += 1;
        continue;
      }
      break;
    }
    // 紧跟其后的短说明（可能和前后的软换行粘在同一个文本节点里：
    // `乙\n图22` 是「乙」这行 + 下一行的图号，只能取第一行当图注）。
    // 图注行可能由多个 children 组成（`图1 $R_1$` = 文本 + KaTeX 元素），
    // 逐项收到行尾为止，不能只看第一个节点是不是字符串。
    let k = j;
    while (k < items.length && (isBlank(items[k]) || isBreak(items[k]))) k += 1;
    let captionNodes: ReactNode[] = [];
    let nextI = k;
    let rest = '';
    while (nextI < items.length) {
      const item = items[nextI];
      if (isBreak(item)) {           // 硬换行：图注行到此为止
        nextI += 1;
        break;
      }
      if (typeof item !== 'string') { // 行内元素（公式/加粗/代码/链接…）
        captionNodes.push(item);
        nextI += 1;
        continue;
      }
      if (captionNodes.length === 0) {
        // 首个文本节点：软换行会让它以 "\n" 开头（`!\[](...)\n图1` → "\n 图1"），
        // 先跳过空行取第一行有效文本；该节点里还有后续行时，余下仍归段落。
        const lines = (item as string).split('\n');
        let li = 0;
        while (li < lines.length && !lines[li].trim()) li += 1;
        if (li > 0) captionOnNextLine = true;
        if (li >= lines.length) {
          nextI += 1;
          continue;
        }
        captionNodes.push(lines[li]);
        nextI += 1;
        if (li + 1 < lines.length) {
          rest = lines.slice(li + 1).join('\n');
          break;
        }
        continue;
      }
      // 图注行中途的文本：出现换行说明图注行结束，余下内容仍归段落
      const nl = (item as string).indexOf('\n');
      if (nl < 0) {
        captionNodes.push(item);
        nextI += 1;
        continue;
      }
      const head = (item as string).slice(0, nl);
      if (head) captionNodes.push(head);
      rest = (item as string).slice(nl + 1);
      nextI += 1;
      break;
    }
    captionNodes = trimCaptionNodes(captionNodes);
    let captionText = captionNodes.map(reactNodeText).join('');

    // 原卷把「图5」和分格小标「乙」上下叠着排（人大附题7：中间那幅图下面是 图5 / 乙
    // 两行），拆开渲染会剩一个孤零零的「乙」飘在两张图之间 —— 合成「图5乙」。
    // 两种情况都要收：① 同一个文本节点里 `图5\n乙`（软换行）；
    // ② 行尾两个空格造成硬换行（`图11  \n乙`），「乙」被拆到后面的 item（<br> 之后）。
    if (FIG_NO_ONLY_RE.test(captionText)) {
      const restLines = rest.split('\n');
      let ri = 0;
      while (ri < restLines.length && !restLines[ri].trim()) ri += 1;
      if (ri < restLines.length && PANEL_LETTER_RE.test(restLines[ri].trim())) {
        captionNodes.push(restLines[ri].trim());
        captionText += restLines[ri].trim();
        rest = restLines.slice(ri + 1).join('\n');
      } else if (!rest.trim()) {
        let ni = nextI;
        while (ni < items.length && (isBlank(items[ni]) || isBreak(items[ni]))) ni += 1;
        if (ni < items.length && typeof items[ni] === 'string') {
          const nextLines = (items[ni] as string).split('\n');
          let nli = 0;
          while (nli < nextLines.length && !nextLines[nli].trim()) nli += 1;
          const nextLine = (nextLines[nli] ?? '').trim();
          if (PANEL_LETTER_RE.test(nextLine)) {
            captionNodes.push(nextLine);
            captionText += nextLine;
            rest = nextLines.slice(nli + 1).join('\n');
            nextI = ni + 1;
          }
        }
      }
    }
    const hasCaption = captionOnNextLine
      && captionText.length > 0
      && captionText.length <= FIG_CAPTION_MAX_LENGTH;
    flushText();
    blocks.push({ kind: 'figure', images, caption: hasCaption ? captionNodes : null });
    if (hasCaption) {
      if (rest.trim()) buf.push(rest);   // 图注后面的正文还归原段落
      i = nextI;
    } else {
      i = j;
    }
  }
  flushText();

  if (!blocks.some((b) => b.kind === 'figure')) {
    return <p className={className}>{children}</p>;
  }
  return (
    <div className="md-figure-group">
      {blocks.map((b, idx) =>
        b.kind === 'figure' ? (
          <figure key={idx} className="my-2 flex flex-col items-center">
            {b.images}
            {b.caption && (
              <figcaption className="mt-1 text-center text-xs text-[var(--text-tertiary)]">
                {b.caption}
              </figcaption>
            )}
          </figure>
        ) : (
          <p key={idx} className={className}>{b.nodes}</p>
        ),
      )}
    </div>
  );
}

/**
 * 默认 components：img + 表格带 border（题面/题块/解析里 HTML 表格与 GFM 表格
 * 都画出表格线，clear 可读）。其余元素用 react-markdown 默认。
 *
 * ⚠️ 不覆盖 <svg>：KaTeX 数学公式（\sqrt{}、分数线等）内部使用 SVG 绘制符号，
 * 若全局覆盖 svg 的 className（如加 h-auto/w-auto），会破坏 KaTeX 的 SVG 尺寸
 * 计算，导致根号横线缺失、公式错位。几何插图的自适应缩放由 rehypeTagSvgFigures
 * 按祖先 .katex 排除后打标 md-svg-figure，再由 CSS 限制在容器内。
 */
export const markdownComponents = {
  img: MarkdownImg,
  p: MarkdownParagraph,
  table: ({ children }: { children?: ReactNode }) => (
    <div className="my-2 overflow-x-auto">
      <table className="border-collapse w-full text-sm">{children}</table>
    </div>
  ),
  thead: ({ children }: { children?: ReactNode }) => <thead>{children}</thead>,
  tbody: ({ children }: { children?: ReactNode }) => <tbody>{children}</tbody>,
  tr: ({ children }: { children?: ReactNode }) => <tr>{children}</tr>,
  // 透传原生 HTML 属性：rowspan/colspan（React 转为 rowSpan/colSpan）、scope、align 等，
  // 否则表格合并单元格被丢掉（2026-12-16 教研页论文表格跨行/跨列失效）。node 是
  // react-markdown 注入的 HAST 节点，不能透传到 DOM。
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  th: ({ node: _node, children, ...rest }: ComponentPropsWithoutRef<'th'> & { node?: unknown }) => (
    <th {...rest} className="border border-[var(--bg-subtle)] px-2.5 py-1 text-left font-semibold bg-[var(--bg-base)] align-middle">
      {children}
    </th>
  ),
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  td: ({ node: _node, children, ...rest }: ComponentPropsWithoutRef<'td'> & { node?: unknown }) => (
    <td {...rest} className="border border-[var(--bg-subtle)] px-2.5 py-1 align-middle">
      {children}
    </td>
  ),
};

/**
 * 作答页材料/题面图的 components：与 QuestionRunner 同口径——img 走 MarkdownImg 的
 * 分桶高度，并启用 dragToDraft 允许图片拖进草稿。MaterialBlock 的 draggable 用它。
 * 内嵌 <svg> 也启用拖拽（MarkdownSvg：先栅格化成 PNG 再进草稿）。
 */
export const draggableQuestionMarkdownComponents = {
  ...markdownComponents,
  img: (props: { src?: string; alt?: string }) => (
    <MarkdownImg {...props} bucketHeight dragToDraft className="block mx-auto my-4 max-w-full object-contain rounded-lg" />
  ),
  svg: MarkdownSvg,
};

/**
 * 作答/结果页的大图样式：与题面小图（默认 `h-[50px]`）区分。
 * 物理电路图、化学装置图按题面规格会被压成一条细线，必须用这套。
 * 40vh 上限是为了让"文字 + 图 + 文字"能在同一屏里读，点开还能放大（zoomable）。
 */
export const ANSWER_IMG_CLASS =
  'block max-w-full max-h-[40vh] my-2 rounded-lg object-contain cursor-zoom-in';

/**
 * 学生作答内容专用的 components 工厂。
 * 必须是工厂/模块级常量、不能在 render 里现造箭头函数——`img` 的组件类型一旦每次渲染都变，
 * React 会把 `<img>` 卸载重挂，等于每次输入都重新下载图片。
 */
export function makeAnswerComponents(imgClassName: string = ANSWER_IMG_CLASS) {
  return {
    ...markdownComponents,
    // node 是 react-markdown 注入的 HAST 节点、不是合法 DOM 属性，必须解构丢弃，
    // 否则会随 rest 透传到 <img> 触发 React 报错。
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    img: ({ node: _node, ...rest }: MarkdownImgProps & { node?: unknown }) => (
      <MarkdownImg {...rest} className={imgClassName} />
    ),
  };
}
