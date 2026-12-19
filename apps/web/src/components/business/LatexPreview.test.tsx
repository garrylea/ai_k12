// apps/web/src/components/business/LatexPreview.test.tsx
// 覆盖 autoWrapMath 的「裸文本自动补 $...$」判定：
// 1) 混用场景的回归——第一行裸 \triangle + 第二行 $x=1$ 时，前者必须仍然渲染（曾经因
//    整段 text.includes('$') 短路而退化成字面文本）；
// 2) 数学符号触发（+ - * / = 等）；
// 3) 不误伤的边界（Markdown 结构行 / 英文单词 / TeX 特殊字符 / 行内代码 / 未配对 $）。
// 另覆盖滚动跟随：scrollSync 通道（输入区写入比例 → 预览区按自身高度比例定位 scrollTop）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { LatexPreview, autoWrapMath, normalizeAnswerMath } from './LatexPreview';
import type { PreviewScrollSync } from './preview-scroll-sync';
import {
  ANSWER_IMG_CLASS,
  markdownRemarkPluginsWithBreaks,
  markdownRehypePlugins,
  markdownComponents,
  preprocessMarkdown,
} from '@/components/markdown';

afterEach(() => cleanup());

/** jsdom 无布局：用实例属性覆写滚动几何，返回可断言的 scrollTop 视图 */
function mockScrollGeometry(el: HTMLElement, geo: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
  let top = geo.scrollTop;
  Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => { top = v; }, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { get: () => geo.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { get: () => geo.clientHeight, configurable: true });
  return { get scrollTop() { return top; } };
}

/** 走与 LatexPreview 完全相同的渲染管线，拿到 HTML 断言（含 KaTeX 报错检测）。 */
const renderPreview = (s: string) =>
  renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={markdownRemarkPluginsWithBreaks}
      rehypePlugins={markdownRehypePlugins}
      components={markdownComponents}
    >
      {autoWrapMath(s)}
    </ReactMarkdown>,
  );

/** 学生作答/编辑框预览的真实链路：autoWrapMath → preprocessMarkdown → ReactMarkdown。 */
const renderAnswerBare = (s: string) =>
  renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={markdownRemarkPluginsWithBreaks}
      rehypePlugins={markdownRehypePlugins}
      components={markdownComponents}
    >
      {preprocessMarkdown(autoWrapMath(s))}
    </ReactMarkdown>,
  );

/** 练习记录/考试结果页「正确答案 / 思路 / 解析」的真实链路：normalizeAnswerMath → preprocessMarkdown。 */
const renderAnswerStored = (s: string) =>
  renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={markdownRemarkPluginsWithBreaks}
      rehypePlugins={markdownRehypePlugins}
      components={markdownComponents}
    >
      {preprocessMarkdown(normalizeAnswerMath(s))}
    </ReactMarkdown>,
  );

/** KaTeX 每个公式输出 `<span class="katex">` 外层 + `<span class="katex-html">` 内层，只数外层。 */
const katexCount = (html: string) => (html.match(/class="katex"/g) ?? []).length;

describe('autoWrapMath 补 $ 判定', () => {
  it('裸 LaTeX 命令照旧自动包 $', () => {
    expect(autoWrapMath('\\triangle')).toBe('$\\triangle$');
    expect(autoWrapMath('\\frac{a}{b}')).toBe('$\\frac{a}{b}$');
  });

  it('已显式写的 $...$ 原样保留', () => {
    expect(autoWrapMath('$x=1$')).toBe('$x=1$');
    expect(autoWrapMath('$$x=1$$')).toBe('$$x=1$$');
  });

  it('含 + - * / = 的裸数学式自动包 $', () => {
    expect(autoWrapMath('a+b=1')).toBe('$a+b=1$');
    expect(autoWrapMath('x-1')).toBe('$x-1$');
    expect(autoWrapMath('1/2')).toBe('$1/2$');
    expect(autoWrapMath('2*3=6')).toBe('$2*3=6$');
    expect(autoWrapMath('x>0')).toBe('$x>0$');
  });

  it('CJK 段留在数学模式外，非 CJK 段各自包 $', () => {
    expect(autoWrapMath('因为 x^2 所以')).toBe('因为 $x^2$ 所以');
    expect(autoWrapMath('因为a+b=1所以')).toBe('因为$a+b=1$所以');
  });

  it('行内代码 / 围栏代码块 / $$ 块原样保留，不参与自动补 $', () => {
    expect(autoWrapMath('`a+b=1`')).toBe('`a+b=1`');
    expect(autoWrapMath('```\na+b=1\n```')).toBe('```\na+b=1\n```');
    expect(autoWrapMath('$$\\begin{cases}a & x>0\\end{cases}$$')).toBe('$$\\begin{cases}a & x>0\\end{cases}$$');
  });

  it('normalizeAnswerMath：修 TAB 损坏的 \\text、修 $ 错位、补裸 LaTeX', () => {
    // 1) 导入时 \text 被转义成 TAB+"ext"（4686/4688 库内实况）
    expect(normalizeAnswerMath('$' + '\t' + 'ext { 当 } x > 0$')).toBe('$\\text { 当 } x > 0$');
    // 2) 配对正常、汉字只在 \text{} 内：一个字都不动
    const ok = '$1\\text{ 丝} \\approx 0.000\\,002\\,31\\text{ m}$';
    expect(normalizeAnswerMath(ok)).toBe(ok);
    // 3) $ 错位（公式段混进正文）：拆掉单 $ 后重新补，避免 \angle 变字面
    expect(normalizeAnswerMath('证明 $AB=AC 因为 \\angle B$ 相等')).toBe('证明 $AB=AC$ 因为 $\\angle B$ 相等');
    // 4) 一条 $ 都没有的裸 LaTeX
    expect(normalizeAnswerMath('OE=\\sqrt{41}')).toBe('$OE=\\sqrt{41}$');
  });

  it('normalizeAnswerMath：$…$ 里的上下标汉字不算「公式混入正文」，不改写', () => {
    expect(normalizeAnswerMath('$U_额$')).toBe('$U_额$');
    expect(normalizeAnswerMath('$U_{额定}$')).toBe('$U_{额定}$');
    expect(normalizeAnswerMath('$I_额=U_额/R_额$')).toBe('$I_额=U_额/R_额$');
    expect(normalizeAnswerMath('$U_额$和$I_额$')).toBe('$U_额$和$I_额$');
    expect(normalizeAnswerMath('$U_{\\text{额}}$')).toBe('$U_{\\text{额}}$');
  });

  it('normalizeAnswerMath：公式段里仍有正文汉字（不是上下标）时照旧拆 $ 重补', () => {
    expect(normalizeAnswerMath('$U_额 和 x=1$')).toBe('$U_额$ 和 $x=1$');
    expect(normalizeAnswerMath('证明 $AB=AC 因为 \\angle B$ 相等')).toBe(
      '证明 $AB=AC$ 因为 $\\angle B$ 相等',
    );
  });

  it('normalizeAnswerMath：裸写的汉字上下标补 $ 后完整', () => {
    expect(normalizeAnswerMath('U_额')).toBe('$U_额$');
    expect(normalizeAnswerMath('U_{额定}=3')).toBe('$U_{额定}=3$');
  });

  it('标准 LaTeX 定界 \\[…\\] / \\(…\\) 原样保留（preprocessMarkdown 会统一转成 $ 系）', () => {
    // 2026-11-15：题库的答案/解析常用 \[…\]，若被自动补 $ 包住会变成 `$\[$` 坏公式
    expect(autoWrapMath('\\[\n2x^{2} - x - 3 = 0\n\\]')).toBe('\\[\n2x^{2} - x - 3 = 0\n\\]');
    expect(autoWrapMath('向左平移 \\(2\\) 个单位')).toBe('向左平移 \\(2\\) 个单位');
    // 定界符外的裸公式照常补 $
    expect(autoWrapMath('\\[x=1\\] 且 a+b=1')).toBe('\\[x=1\\] 且 $a+b=1$');
  });

  // ── 本次修复的核心理由：判定逐段做，一处 $ 不再让全篇失效 ──
  it('裸 \\triangle 与下一行的 $x=1$ 共存时，前者仍自动包 $', () => {
    expect(autoWrapMath('\\triangle\n$x=1$')).toBe('$\\triangle$\n$x=1$');
  });

  it('自动补的 $ 紧贴用户写的 $ 时补空格隔开，避免连成 $$', () => {
    // 实测 $\triangle$$x=1$ 会被 remark-math 当成单个公式、KaTeX 渲染报错
    expect(autoWrapMath('\\triangle$x=1$')).toBe('$\\triangle$ $x=1$');
    expect(autoWrapMath('$x=1$a+b=1')).toBe('$x=1$ $a+b=1$');
  });

  it('未配对的 $（打字中）所在段保持原样，其它行照常处理', () => {
    expect(autoWrapMath('\\triangle $\na+b=1')).toBe('\\triangle $\n$a+b=1$');
  });

  // ── 不误伤的边界 ──
  it('Markdown 结构记号不当数学（列表 / 有序列表 / 标题）', () => {
    expect(autoWrapMath('- 第一问')).toBe('- 第一问');
    expect(autoWrapMath('1. 第一问')).toBe('1. 第一问');
    expect(autoWrapMath('# 标题')).toBe('# 标题');
    expect(autoWrapMath('---')).toBe('---');
  });

  it('Markdown 结构行里的公式仍要渲染：只剥掉记号，正文照常判定', () => {
    expect(autoWrapMath('- x^2')).toBe('- $x^2$');
    expect(autoWrapMath('1. x^2')).toBe('1. $x^2$');
    expect(autoWrapMath('## x^2')).toBe('## $x^2$');
    expect(autoWrapMath('> x^2')).toBe('> $x^2$');
    expect(autoWrapMath('- a+b=1')).toBe('- $a+b=1$');
  });

  it('表格行按单元格判定，竖线保留', () => {
    expect(autoWrapMath('| a-b | 1 |')).toBe('| $a-b$ | 1 |');
    expect(autoWrapMath('|---|---|')).toBe('|---|---|');
  });

  it('行内 Markdown（删除线 / 链接 / 图片 / 强调）不包，语法不被吞进公式', () => {
    expect(autoWrapMath('~~a-b~~')).toBe('~~a-b~~');
    expect(autoWrapMath('[点我](a-b)')).toBe('[点我](a-b)');
    expect(autoWrapMath('![图](a-b.png)')).toBe('![图](a-b.png)');
    expect(autoWrapMath('*x^2*')).toBe('*x^2*');
  });

  it('HTML 标签不包（< > 是数学触发符，但标签要交给 rehype-raw）', () => {
    expect(autoWrapMath('<tr>')).toBe('<tr>');
    expect(autoWrapMath('</td>')).toBe('</td>');
    expect(autoWrapMath('<br/>')).toBe('<br/>');
    expect(autoWrapMath('<td>1</td>')).toBe('<td>1</td>');
  });

  it('段中的 < > 仍按数学判定（只有段首的尖括号才算标签）', () => {
    expect(autoWrapMath('a<b')).toBe('$a<b$');
    expect(autoWrapMath('x>0')).toBe('$x>0$');
    expect(autoWrapMath('a<=b')).toBe('$a<=b$');
  });

  it('含英文单词的段不当数学', () => {
    expect(autoWrapMath('error-level')).toBe('error-level');
    expect(autoWrapMath('and/or')).toBe('and/or');
    expect(autoWrapMath('sin x')).toBe('sin x');
  });

  it('TeX 特殊字符段不包（% 会被当注释吞掉、# & 会报错）', () => {
    expect(autoWrapMath('a=50%')).toBe('a=50%');
    expect(autoWrapMath('a&b=1')).toBe('a&b=1');
  });

  it('Markdown 加粗不处理，单独的符号段不当公式', () => {
    expect(autoWrapMath('**答案**')).toBe('**答案**');
    expect(autoWrapMath('*')).toBe('*');
    expect(autoWrapMath('/')).toBe('/');
  });

  // ── 汉字上下标（U_额 是额定电压，物理题库常见）──
  it('_ / ^ 后的汉字属于公式：整段包 $，不被 CJK 边界切开', () => {
    expect(autoWrapMath('U_额')).toBe('$U_额$');
    expect(autoWrapMath('I_额')).toBe('$I_额$');
    expect(autoWrapMath('U^额')).toBe('$U^额$');
    expect(autoWrapMath('U_额^2')).toBe('$U_额^2$');
    expect(autoWrapMath('I_额=U_额/R_额')).toBe('$I_额=U_额/R_额$');
    expect(autoWrapMath('\\vec{F}_额')).toBe('$\\vec{F}_额$');
  });

  it('上下标花括号分组里的汉字同样属于公式', () => {
    expect(autoWrapMath('U_{额}')).toBe('$U_{额}$');
    expect(autoWrapMath('U_{额定}')).toBe('$U_{额定}$');
    expect(autoWrapMath('U_{额+1}')).toBe('$U_{额+1}$');
  });

  it('公式之外的 CJK 仍是切段边界（连词 / 逗号 / 句号 / 句首句尾）', () => {
    expect(autoWrapMath('U_额和I_额')).toBe('$U_额$和$I_额$');
    expect(autoWrapMath('当U_额>0时')).toBe('当$U_额>0$时');
    expect(autoWrapMath('U_额，I_额')).toBe('$U_额$，$I_额$');
    expect(autoWrapMath('U_额。')).toBe('$U_额$。');
    expect(autoWrapMath('U_额 和 I_额')).toBe('$U_额$ 和 $I_额$');
    expect(autoWrapMath('U_额+1 且 I_额>0')).toBe('$U_额+1$ 且 $I_额>0$');
    expect(autoWrapMath('因为U_额=3所以')).toBe('因为$U_额=3$所以');
  });

  it('Markdown 结构行里的汉字上下标同样生效（表格 / 列表 / 标题）', () => {
    expect(autoWrapMath('| U_额 | 3 |')).toBe('| $U_额$ | 3 |');
    expect(autoWrapMath('- U_额')).toBe('- $U_额$');
    expect(autoWrapMath('## U_额')).toBe('## $U_额$');
  });

  it('无底数的 _额 / 中文后的 变量_额 / 无 ASCII 底数的括号不被误包成公式', () => {
    expect(autoWrapMath('_额')).toBe('_额');
    expect(autoWrapMath('_额_')).toBe('_额_');
    expect(autoWrapMath('变量_额')).toBe('变量_额');
    expect(autoWrapMath('(甲)_额')).toBe('(甲)_额'); // 括号不是公式底数，占位符也不能冒充字母数字
  });

  it('与既有 CJK 切段 / \\text 保护 / 显式 $…$ 互不影响', () => {
    expect(autoWrapMath('因为 x^2 所以')).toBe('因为 $x^2$ 所以');
    expect(autoWrapMath('因为a+b=1所以')).toBe('因为$a+b=1$所以');
    expect(autoWrapMath('x^2和y^2')).toBe('$x^2$和$y^2$');
    expect(autoWrapMath('U_{\\text{额}}')).toBe('$U_{\\text{额}}$');
    expect(autoWrapMath('$U_额$')).toBe('$U_额$');
  });
});

describe('autoWrapMath 渲染结果', () => {
  it('混用两行：都渲染成公式，且无 KaTeX 报错', () => {
    const html = renderPreview('\\triangle\n$x=1$');
    expect(katexCount(html)).toBe(2);
    expect(html).not.toContain('katex-error');
    expect(html).toContain('△'); // \triangle 真的渲染成了三角形
  });

  it('裸 a+b=1 与 $a+b=1$ 渲染结果一致', () => {
    const bare = renderPreview('a+b=1');
    const wrapped = renderPreview('$a+b=1$');
    expect(katexCount(bare)).toBe(1);
    expect(bare).toBe(wrapped);
    expect(bare).not.toContain('katex-error');
  });

  it('相邻 $ 补空格后仍是两个公式而非一个报错公式', () => {
    const html = renderPreview('\\triangle$x=1$');
    expect(katexCount(html)).toBe(2);
    expect(html).not.toContain('katex-error');
  });

  // ── Markdown 结构必须保住，同时结构里的公式也要渲染 ──
  it('标题里的公式：渲染成 h2 且含 KaTeX（旧实现会整行包 $ 变成 KaTeX 报错）', () => {
    const html = renderPreview('## x^2');
    expect(html).toContain('<h2>');
    expect(katexCount(html)).toBe(1);
    expect(html).not.toContain('katex-error');
  });

  it('列表 / 引用里的公式：结构保住且含 KaTeX', () => {
    const ul = renderPreview('- x^2');
    expect(ul).toContain('<ul>');
    expect(katexCount(ul)).toBe(1);
    const quote = renderPreview('> x^2');
    expect(quote).toContain('<blockquote>');
    expect(katexCount(quote)).toBe(1);
  });

  it('表格里的公式：仍是表格且含 KaTeX', () => {
    const html = renderPreview('| 项 | 值 |\n|---|---|\n| a-b | 1 |');
    expect(html).toContain('<table');
    expect(html).toContain('<td');
    expect(katexCount(html)).toBe(1);
  });

  it('行内 Markdown 不被破坏：链接 / 删除线 / 强调', () => {
    expect(renderPreview('[点我](a-b)')).toContain('<a href="a-b">');
    expect(renderPreview('~~a-b~~')).toContain('<del>');
    expect(renderPreview('*x^2*')).toContain('<em>');
  });

  it('HTML 元素正常渲染，不被包成公式', () => {
    // < > 是数学触发符，但段首的尖括号是 HTML 标签，必须留给 rehype-raw
    const row = renderPreview('<tr>');
    expect(katexCount(row)).toBe(0);
    expect(row).toContain('<tr');
    const table = renderPreview('<table><tr><td>a-b</td></tr></table>');
    expect(table).toContain('<table');
    expect(table).toContain('<td');
    expect(katexCount(table)).toBe(0);
  });
});

describe('CJK 上下标渲染结果（真实 preprocessMarkdown 链路）', () => {
  it('U_额 与 $U_额$ / 入库裸写 U_额 渲染结果完全一致，无 katex-error', () => {
    const bare = renderAnswerBare('U_额');
    const explicit = renderAnswerBare('$U_额$');
    const stored = renderAnswerStored('$U_额$');
    const storedBare = renderAnswerStored('U_额');
    expect(bare).toBe(explicit);
    expect(bare).toBe(stored);
    expect(bare).toBe(storedBare);
    expect(bare).not.toContain('katex-error');
    expect(katexCount(bare)).toBe(1);
    expect(bare).toContain('额');
  });

  it('常见物理写法（多变量 / 上下标分组 / 上标 / 宏底数）都渲染为公式且无报错', () => {
    for (const s of [
      'I_额=U_额/R_额',
      'U_{额定}',
      'U_{额+1}',
      'U_额^2',
      'U^额',
      '\\vec{F}_额',
      '因为U_额=3所以',
    ]) {
      const html = renderAnswerBare(s);
      expect(html, s).not.toContain('katex-error');
      expect(katexCount(html), s).toBe(1);
    }
  });

  it('公式外的中文仍按正文：U_额和I_额 渲染两个公式 + 汉字「和」', () => {
    const html = renderAnswerBare('U_额和I_额');
    expect(katexCount(html)).toBe(2);
    expect(html).not.toContain('katex-error');
    expect(html).toContain('和');
  });

  it('练习记录 / 结果页存储字段：$U_额$ 经 normalizeAnswerMath 后不被改坏', () => {
    for (const s of ['$U_额$', '$U_{额定}$', '$I_额=U_额/R_额$', '$U_额$和$I_额$']) {
      const html = renderAnswerStored(s);
      expect(html, s).not.toContain('katex-error');
    }
    expect(katexCount(renderAnswerStored('$U_额$'))).toBe(1);
    expect(katexCount(renderAnswerStored('$U_额$和$I_额$'))).toBe(2);
  });

  it('Markdown 结构不坏：表格 / 列表 / 标题里的 U_额 仍是结构 + KaTeX', () => {
    const table = renderAnswerBare('| 物理量 | 值 |\n|---|---|\n| U_额 | 3 |');
    expect(table).toContain('<table');
    expect(table).toContain('<td');
    expect(table).not.toContain('katex-error');
    expect(katexCount(table)).toBe(1);

    const list = renderAnswerBare('- U_额');
    expect(list).toContain('<ul>');
    expect(list).not.toContain('katex-error');
    expect(katexCount(list)).toBe(1);

    const heading = renderAnswerBare('## U_额');
    expect(heading).toContain('<h2>');
    expect(heading).not.toContain('katex-error');
    expect(katexCount(heading)).toBe(1);
  });

  it('不误伤 Markdown 强调 / 中文后下划线：不进 KaTeX，也不报错', () => {
    const italic = renderAnswerBare('_额_');
    expect(italic).toContain('<em>额</em>');
    expect(katexCount(italic)).toBe(0);

    for (const s of ['变量_额', '(甲)_额', '_额']) {
      const html = renderAnswerBare(s);
      expect(html, s).not.toContain('katex-error');
      expect(katexCount(html), s).toBe(0);
    }
  });

  it('既有公式行为回归：中文句里的公式 / \\text{} / 相邻公式补空格', () => {
    const prose = renderAnswerBare('因为 x^2 所以');
    expect(prose).not.toContain('katex-error');
    expect(katexCount(prose)).toBe(1);

    const text = renderAnswerStored('$U_{\\text{额}}$');
    expect(text).not.toContain('katex-error');
    expect(katexCount(text)).toBe(1);

    const adjacent = renderPreview('\\triangle$x=1$');
    expect(adjacent).not.toContain('katex-error');
    expect(katexCount(adjacent)).toBe(2);
  });
});

describe('LatexPreview 组件：编辑框里的 U_额', () => {
  it('输入 U_额 预览渲染为 KaTeX 下标且无 katex-error', async () => {
    render(<LatexPreview value="U_额" />);
    await waitFor(() => {
      const el = screen.getByTestId('latex-preview-scroll');
      expect(el.querySelectorAll('.katex').length).toBe(1);
      expect(el.innerHTML).not.toContain('katex-error');
      expect(el.textContent).toContain('额');
    });
  });
});

describe('LatexPreview 滚动跟随（scrollSync 通道）', () => {
  it('挂载后注册 apply：按预览自身滚动高度比例定位 scrollTop', () => {
    const sync: { current: PreviewScrollSync } = { current: { ratio: 0.5 } };
    render(<LatexPreview value="x^2" scrollSync={sync} />);
    expect(sync.current.apply).toBeTypeOf('function');

    const el = screen.getByTestId('latex-preview-scroll');
    const geo = mockScrollGeometry(el, { scrollTop: 0, scrollHeight: 1000, clientHeight: 400 });

    sync.current.apply!();
    expect(geo.scrollTop).toBe(300); // 0.5 × (1000 - 400)
  });

  it('预览不可滚动时 apply 不动 scrollTop（max<=0 无跟随语义）', () => {
    const sync: { current: PreviewScrollSync } = { current: { ratio: 0.5 } };
    render(<LatexPreview value="x^2" scrollSync={sync} />);
    const el = screen.getByTestId('latex-preview-scroll');
    const geo = mockScrollGeometry(el, { scrollTop: 40, scrollHeight: 400, clientHeight: 400 });

    sync.current.apply!();
    expect(geo.scrollTop).toBe(40);
  });

  it('内容防抖重渲染后按最新比例重定位（渲染高度变了要重放）', async () => {
    const sync: { current: PreviewScrollSync } = { current: { ratio: 0.25 } };
    const view = render(<LatexPreview value="a" scrollSync={sync} />);
    const el = screen.getByTestId('latex-preview-scroll');
    const geo = mockScrollGeometry(el, { scrollTop: 0, scrollHeight: 1000, clientHeight: 400 });

    sync.current.ratio = 0.75;
    view.rerender(<LatexPreview value="b+c" scrollSync={sync} />);
    await waitFor(() => expect(geo.scrollTop).toBe(450)); // 0.75 × 600，防抖后重放
  });

  it('卸载时注销 apply（tab 切到草稿后输入区滚动不得打到旧节点）', () => {
    const sync: { current: PreviewScrollSync } = { current: { ratio: 0 } };
    const view = render(<LatexPreview value="x^2" scrollSync={sync} />);
    expect(sync.current.apply).toBeTypeOf('function');
    view.unmount();
    expect(sync.current.apply).toBeUndefined();
  });
});

describe('LatexPreview 作答图片', () => {
  it('传 imgClassName 时图片用大图样式，不是题面 50px', () => {
    render(<LatexPreview value="![图1](/uploads/a/b.png)" imgClassName={ANSWER_IMG_CLASS} />);
    const img = screen.getByRole('img');
    expect(img.className).toContain('max-h-[40vh]');
    expect(img.className).not.toContain('h-[50px]');
  });

  it('不传 imgClassName 时沿用默认（题干预览不受影响）', () => {
    render(<LatexPreview value="![图1](/uploads/a/b.png)" />);
    expect(screen.getByRole('img').className).toContain('h-[50px]');
  });

  // 作答图上传后写的是 `/uploads/…`（后端独立静态根）。它必须原样进 src——
  // 一旦被 resolveAsset 补成 /assets/uploads/…，两个静态根都不命中，图上不出来。
  it('/uploads/ 相对路径原样透传：src 不得被补成 /assets/uploads/…（否则 404）', () => {
    render(<LatexPreview value="![第2问](/uploads/a/b.png)" imgClassName={ANSWER_IMG_CLASS} />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('/uploads/a/b.png');
  });

  // 已知限制：react-markdown 默认 urlTransform 只放行 http(s)/irc/mailto/xmpp，
  // data: 在进组件前就被清成空串（node_modules/react-markdown/lib/index.js:124、:438）。
  // 本期口径「不支持内联 base64」，这条用例守着这个现状：将来若要放开 urlTransform，
  // 必须显式改掉它，而不是悄悄变行为。
  it('已知限制：data: 内联图不被渲染（react-markdown 默认 urlTransform 清空）', () => {
    render(<LatexPreview value="![第2问](data:image/png;base64,iVBORw0KGgo=)" imgClassName={ANSWER_IMG_CLASS} />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('');
  });

  it('图片 load 后重放滚动同步（防抖重放发生时图还没加载完）', () => {
    const sync: { current: PreviewScrollSync } = { current: { ratio: 0.5 } };
    render(<LatexPreview value="![图1](/uploads/a/b.png)" imgClassName={ANSWER_IMG_CLASS} scrollSync={sync} />);
    // 挂载时组件已把自己的 apply 注册进来，直接 spy 会被覆盖、也数不清是哪次调用；
    // 这里包一层，只看「load 之后」有没有重放。
    const spy = vi.fn(sync.current.apply);
    sync.current.apply = spy;
    fireEvent.load(screen.getByRole('img'));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
