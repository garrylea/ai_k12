import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  makeAnswerComponents,
  markdownRemarkPluginsWithBreaks,
  markdownRehypePlugins,
  markdownComponents,
} from '@/components/markdown';
import type { PreviewScrollSync } from './preview-scroll-sync';

/** CJK 字符（含全角标点 / 全角符号）——普通正文不能留在数学模式里（整句中文会被当公式）；
 *  例外是紧跟在 `_` / `^` 后的汉字（`U_额`）：那是上下标本身，KaTeX 会用 cjk_fallback 正常渲染，
 *  见 mathCjkIndices。 */
const CJK_CHAR = /[一-鿿　-〿＀-￯]/;
/** 连续 CJK 段（带捕获组，split 后保留分隔段） */
const CJK_RUN = /([一-鿿　-〿＀-￯]+)/;
/** 数学触发语法：\命令、上下标、四则运算与关系符（+ - * / = < > 等）。命中则该段需用 $...$ 包裹 */
const LATEX_TRIGGER = /\\[a-zA-Z]|\^|_|[+\-*/=<>×÷±≤≥≠≈]/;
/** 3 个及以上连续字母视为英文单词——error-level / and/or / sin x 不当数学 */
const WORD_RUN = /[A-Za-z]{3,}/;
/** TeX 里语义特殊、包进 $ 会静默吞内容（% 注释）或报错（# &）的字符 */
const TEX_HAZARD = /[%#&]/;
/** 行内 Markdown 语法（代码 / 加粗 / 删除线 / 链接 / 图片）——命中则本段不包 $，避免把语法吞进公式 */
const MD_INLINE = /`|\*\*|__|~~|\]\(|\)\[|!\[|\[\^/;
/** 强调语法：整段被 * 或 _ 首尾包围（`*斜体*`）——是 Markdown 不是算式 */
const MD_EMPHASIS = /^(?:\*[^*]+\*|_[^_]+_)$/;
/** 行首 Markdown 结构记号（列表 / 引用 / 标题）：只剥掉记号，记号后的正文照常判定 */
const MD_PREFIX = /^(?:\s*(?:[-+*]|\d+[.)]|#{1,6}|>)\s+)+/;
/** HTML 标签（`<tr>` / `</td>` / `<br/>` / 打字中的 `<tr`）：交给 rehype-raw 渲染，不能包进 $…$ */
const HTML_TAG_START = /^<\/?[a-zA-Z!]/;
/** `\text{中文}` / `\mathrm{…}` 这类「公式里的文字」：整块原子化，内部 CJK 不能当切割边界，
 *  否则 `\text { ①当 }` 会被 CJK 拆成两半、各自补 $ 变成 unbalanced brace（4686 实测）。 */
const TEXT_MACRO_RE = /\\(?:text|mathrm|textbf|textit|operatorname)\s*\{[^{}]*\}/g;
/** CJK 汉字（不含全角标点）：用来判断「公式段里混入了正文」 */
const CJK_HAN = /[\u4e00-\u9fff]/;
/** 上下标的底数：`U_额` 的 U、`x^额` 的 x、`\vec{F}_额` 的 }、`(x)_额` 的 ) */
const MATH_BASE_CHAR = /[A-Za-z0-9})'\]]/;

/**
 * 找出「属于公式的汉字」的字符下标：`_` / `^` 后的单个汉字（TeX 只取一个 token）
 * 或花括号分组内的汉字（`U_{额定}`）。这些汉字不能被 CJK 边界切开——否则 `U_额`
 * 会被切成 `$U_$额`（不完整下标，KaTeX 报错），而且 `$U_额$` 也会被 dollarsMisaligned
 * 误判成「公式里混入正文」。
 * 无底数的 `_额` / `变量_额` 不算公式（避免把 Markdown 强调或普通文本误包成 $）。
 */
function mathCjkIndices(text: string): Set<number> {
  const indices = new Set<number>();
  for (let i = 0; i < text.length; i++) {
    const op = text[i];
    if (op !== '_' && op !== '^') continue;
    // 奇数个反斜杠 = 已转义的 \_，不是下标
    let bs = 0;
    for (let k = i - 1; k >= 0 && text[k] === '\\'; k--) bs++;
    if (bs % 2 === 1) continue;
    if (i === 0 || !MATH_BASE_CHAR.test(text[i - 1])) continue;
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (j >= text.length) continue;
    if (text[j] === '{') {
      let depth = 0;
      let k = j;
      for (; k < text.length; k++) {
        if (text[k] === '{') depth++;
        else if (text[k] === '}') {
          depth--;
          if (depth === 0) break;
        }
      }
      if (depth !== 0) continue; // 花括号未闭合（正在输入），不认作公式
      for (let m = j + 1; m < k; m++) {
        if (CJK_HAN.test(text[m])) indices.add(m);
      }
    } else if (CJK_HAN.test(text[j])) {
      indices.add(j);
    }
  }
  return indices;
}

/** 去掉公式上下标里的汉字，供「公式段混入正文」判定（剩下的汉字才算正文）。 */
function stripMathCjk(text: string): string {
  const indices = mathCjkIndices(text);
  if (indices.size === 0) return text;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (!indices.has(i)) out += text[i];
  }
  return out;
}
/** 行内 LaTeX 命令（用于识别「正文段里漏了 $」） */
const LATEX_CMD_RE = /\\[a-zA-Z]+/;
/** 双 $ 显示公式块（`$$…$$`，可跨行） */
const DISPLAY_MATH_RE = /\$\$[\s\S]*?\$\$/g;
/** 已显式标注的区域，原样保留、不参与自动补 $：$$…$$（可跨行）、围栏代码块、行内代码、
 *  Markdown 图片（答案里常见「公式中间插图」）、标准 LaTeX 定界 `\[…\]` / `\(…\)`、`$…$`
 *  （围栏必须排在行内代码之前，否则 ``` 会被当成一个空的 `…` 行内代码先吃掉）
 *  图片必须单独切出来：否则整段含 `](` 会被 shouldWrap 判成 Markdown 而整段不补 $，
 *  图片前后的 `\because` 之类就变成字面文本（2026-11-15 真实答案 4686 实测）。
 *  `\[…\]` / `\(…\)` 必须保护：它们是 preprocessMarkdown 会归一成 $ 系的显式定界符，
 *  若先被自动补 $ 包住就会变成 `$\[$` 之类的坏公式（2026-11-15 全量验证发现）。 */
const PROTECTED_RE = /(\$\$[\s\S]*?\$\$|```[\s\S]*?```|`[^`\n]*`|!\[[^\]\n]*\]\([^)\n]*\)|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\n]*\$)/g;

/** 单个裸文本段是否需要包成 $...$（core 为去掉两侧空白后的内容）。 */
function shouldWrap(core: string): boolean {
  if (!core) return false;
  if (core.includes('$')) return false; // 未配对的 $（学生打字中）：本段保持原样
  if (HTML_TAG_START.test(core)) return false;
  if (TEX_HAZARD.test(core)) return false;
  if (MD_INLINE.test(core) || MD_EMPHASIS.test(core)) return false;
  if (/\\[a-zA-Z]/.test(core)) return true; // LaTeX 命令优先（\frac 里的 frac 不算英文单词）
  if (WORD_RUN.test(core)) return false;
  // 占位符（\text{…} / 上下标汉字）不是正文里的字母数字，不能用来证明「这是数学段」
  if (!/[A-Za-z0-9\\]/.test(core.replace(/\uE000\d+\uE001/g, ''))) return false;
  return LATEX_TRIGGER.test(core);
}

/** 按 CJK 边界切段，需包 $ 的段整体包入（两侧空白留在 $ 外）。 */
function wrapSegments(text: string): string {
  return text
    .split(CJK_RUN)
    .map(part => {
      if (!part || CJK_CHAR.test(part)) return part; // CJK 段：纯文本
      const lead = part.match(/^\s*/)![0];
      const tail = part.match(/\s*$/)![0];
      const core = part.slice(lead.length, part.length - tail.length);
      return shouldWrap(core) ? `${lead}$${core}$${tail}` : part;
    })
    .join('');
}

/** 处理单行裸文本：剥掉行首结构记号后判定正文，保留 Markdown 结构。 */
function wrapBareLine(line: string): string {
  // `\text{中文}` 先换成占位符：内部 CJK 不能让 wrapSegments 当成切段边界
  const macros: string[] = [];
  const maskMacro = (m: string) => {
    macros.push(m);
    return `\uE000${macros.length - 1}\uE001`;
  };
  let masked = line.replace(TEXT_MACRO_RE, maskMacro);
  const restore = (s: string) =>
    s.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => macros[Number(i)]);

  // 上下标里的汉字（U_额 / U_{额定}）属于公式本身，同样不能当 CJK 切段边界
  const mathCjk = mathCjkIndices(masked);
  if (mathCjk.size > 0) {
    let out = '';
    for (let i = 0; i < masked.length; i++) {
      out += mathCjk.has(i) ? maskMacro(masked[i]) : masked[i];
    }
    masked = out;
  }

  // 表格行：按 | 拆成单元格分别判定，竖线原样保留
  //（整行一起判定会把 | 和单元格内容全包进一个公式，表格垮掉）
  if (/^\s*\|/.test(masked)) return restore(masked.split('|').map(wrapSegments).join('|'));
  // 列表 / 引用 / 标题行：只剥掉行首记号再判定正文
  //（不能整行跳过——`- x^2`、`## x^2` 里的公式也要能渲染；也不能整行包 $——会把列表符号当减号、标题失效）
  const prefix = masked.match(MD_PREFIX)?.[0] ?? '';
  return restore(prefix + wrapSegments(masked.slice(prefix.length)));
}

/**
 * 把「裸 LaTeX / 裸数学式」按需补上 $...$，供 KaTeX 渲染。
 *
 * 规则：
 * 1. 已显式标注的区域（$$…$$、$…$、行内代码）原样保留——判定必须**逐段**做，
 *    不能整段看「有没有 $」：那样一处 $ 会让全篇都不再自动补，
 *    「第一行 \triangle、第二行 $x=1$」会退化成字面文本。
 * 2. 其余裸文本逐行（内联 $...$ 不跨行）、按 CJK 边界切段；CJK 段保持纯文本，
 *    非 CJK 段命中 LATEX_TRIGGER（\命令 / ^ / _ / + - * / = < > 等）则整体
 *    包入 $...$，两侧空白留在 $ 外。
 * 3. 先剥掉行首 Markdown 记号（列表 / 引用 / 标题）再判定正文，记号本身不参与，
 *    这样 `- x^2`、`## x^2` 既保住 Markdown 结构、公式也能渲染。
 * 4. 行内 Markdown（加粗 / 删除线 / 链接 / 图片）、HTML 标签、英文单词、TeX 特殊字符
 *    （% # &）一律不包，避免把 Markdown 语法 / HTML 标签吞进公式或让 KaTeX 报错。
 * 5. 自动补的 $ 若紧贴用户写的 $ 会连成 $$（remark-math 会把它当成一个公式，
 *    实测 $\triangle$$x=1$ 渲染报错），故在两段之间补一个空格。
 *
 * 例：\frac{a}{b} -> $\frac{a}{b}$；a+b=1 -> $a+b=1$；<tr> -> 不变（HTML）；
 *     \triangle 换行 $x=1$ -> $\triangle$ 换行 $x=1$；
 *     因为 x^2 所以 -> 因为 $x^2$ 所以；- x^2 -> - $x^2$；## x^2 -> ## $x^2$；
 *     | a-b | 1 | -> | $a-b$ | 1 |；x^2和y^2 -> $x^2$和$y^2$；
 *     and/or、error-level -> 不变（含英文单词）；a=50% -> 不变（TeX 特殊字符）
 */
export function autoWrapMath(text: string): string {
  const segments = text
    .split(PROTECTED_RE)
    .map((seg, i) => (i % 2 === 1 ? seg : seg.split('\n').map(wrapBareLine).join('\n')));
  return segments.reduce((acc, seg) =>
    acc.endsWith('$') && seg.startsWith('$') ? `${acc} ${seg}` : acc + seg,
  );
}

/**
 * 题库答案/解析的数学渲染入口（学生作答仍用 autoWrapMath）。
 *
 * 与 autoWrapMath 的差别：
 * 1. 修导入损坏：`\text` 被转义成 TAB+"ext"（4686/4688 等）；
 * 2. **定界符错位的文本先拆掉所有单 `$`**：入库时 `$` 位置错开一位，公式段里混着正文、
 *    正文段里混着 `\because`，再怎么配对都渲染不出来（4686 实测 53 处 LaTeX 变字面）。
 *    判定只看结构（正文段有 `\命令` / 公式段有汉字且不在 `\text{}` 内），
 *    正常的 `$…$` 文本（4980/5021/4688）不会被误伤；
 * 3. 之后统一交给 autoWrapMath 重新补 `$`（图片、`\[…\]`、`\text{}` 都已原子化保护）。
 */
export function normalizeAnswerMath(text: string | null | undefined): string {
  if (!text) return '';
  const repaired = text.replace(/\text\b/g, '\\text');
  // 结构正常（有 $ 且配对没错位）就一个字都不动：remark-math 自己能解析，
  // 再补 $ 会在相邻公式之间插 $，把本来好的公式打成 katex-error（4416 实测）。
  if (!repaired.includes('$')) return autoWrapMath(repaired);
  return dollarsMisaligned(repaired)
    ? autoWrapMath(stripSingleDollars(repaired))
    : repaired;
}

/** 正文段混进 `\命令`，或公式段混进汉字（`\text{…}` 内除外）→ 认为 `$` 定界错位。 */
function dollarsMisaligned(text: string): boolean {
  const parts = text.replace(DISPLAY_MATH_RE, '@@@').split('$');
  if (parts.length < 3) return false;
  return parts.some((part, i) =>
    i % 2 === 1
      ? CJK_HAN.test(stripMathCjk(part).replace(TEXT_MACRO_RE, ''))
      : LATEX_CMD_RE.test(part),
  );
}

/** 去掉全部单 `$`（保留 `$$…$$` 块）：错位后无法再配对，靠 autoWrapMath 重新补。 */
function stripSingleDollars(text: string): string {
  const displays: string[] = [];
  const masked = text.replace(DISPLAY_MATH_RE, (m) => {
    displays.push(m);
    return `\uE100${displays.length - 1}\uE101`;
  });
  return masked
    .replace(/\$/g, '')
    .replace(/\uE100(\d+)\uE101/g, (_m, i: string) => displays[Number(i)]);
}

export function LatexPreview({
  value,
  scrollSync,
  imgClassName,
}: {
  value: string;
  scrollSync?: { current: PreviewScrollSync };
  /** 作答预览传 ANSWER_IMG_CLASS（大图）；不传沿用题面默认小图样式 */
  imgClassName?: string;
}) {
  const [debounced, setDebounced] = useState(value);
  const containerRef = useRef<HTMLDivElement>(null);
  // 组件表必须稳定：每次渲染新建 img 函数会让 React 卸载重挂 <img>，等于重新下载
  const components = useMemo(
    () => (imgClassName ? makeAnswerComponents(imgClassName) : markdownComponents),
    [imgClassName],
  );
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), 150);
    return () => clearTimeout(t);
  }, [value]);

  // 按输入区滚动比例定位预览容器（比例映射，见 PreviewScrollSync 注释）
  const applyRatio = useCallback(() => {
    const sync = scrollSync?.current;
    const el = containerRef.current;
    if (!sync || !el) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max > 0) el.scrollTop = sync.ratio * max;
  }, [scrollSync]);

  // 注册重放函数（输入区每次滚动调用）；卸载注销，防止打到已卸载节点
  useEffect(() => {
    if (!scrollSync) return;
    const sync = scrollSync.current; // 捕获局部：cleanup 里读 ref.current 会触发 exhaustive-deps
    sync.apply = applyRatio;
    return () => {
      if (sync.apply === applyRatio) sync.apply = undefined;
    };
  }, [scrollSync, applyRatio]);

  // 内容（防抖）变化后重放：渲染高度变了，按最新比例重新定位。
  // 图片解码完成后高度才最终确定，而防抖重放时图还没加载完——必须再等一次 load，
  // 否则学生看到的是"插了图，右侧跳到别处"。
  useEffect(() => {
    const sync = scrollSync?.current;
    const el = containerRef.current;
    if (!sync || !el) return;
    sync.apply?.();
    const pending = Array.from(el.querySelectorAll('img')).filter((img) => !img.complete);
    if (pending.length === 0) return;
    const onLoad = () => sync.apply?.();
    for (const img of pending) img.addEventListener('load', onLoad);
    return () => {
      for (const img of pending) img.removeEventListener('load', onLoad);
    };
  }, [debounced, scrollSync, components]);

  const wrapped = autoWrapMath(debounced);

  return (
    <div
      ref={containerRef}
      data-testid="latex-preview-scroll"
      className="h-full overflow-auto p-4 text-[var(--text-primary)]"
    >
      {wrapped.trim() ? (
        // learn-prose：项目自有的 Markdown 排版类（global.css §Learn Prose，标题/列表/引用/图片）。
        // 不要写 `prose`——项目没装 @tailwindcss/typography，那个类是死的，会让标题看起来跟正文一样。
        <div className="learn-prose">
          <ReactMarkdown remarkPlugins={markdownRemarkPluginsWithBreaks} rehypePlugins={markdownRehypePlugins} components={components}>
            {wrapped}
          </ReactMarkdown>
        </div>
      ) : (
        <p className="text-[var(--text-secondary)] text-sm">预览区（输入后实时渲染）</p>
      )}
    </div>
  );
}
