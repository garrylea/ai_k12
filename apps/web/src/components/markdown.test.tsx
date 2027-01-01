// 回归测试：块级 HTML（<table> 等）之后的 markdown + LaTeX 必须继续按 markdown 渲染。
// 背景：CommonMark 把「行首块级 HTML 标签」当 HTML 块一直吃到下一个空行。LLM 生成的
// 题面常在 </table> 后直接接 markdown 段落（无空行），导致后续内容全被吞进同一个 raw
// html 节点，rehype-raw 把它当普通文本输出（<p>/<strong>/KaTeX 全丢）。
//
// 用 react-dom/server 渲染真实的 ReactMarkdown + markdown.tsx 导出的 plugins/components，
// 对渲染出的 HTML 字符串做断言（不依赖浏览器）。
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { describe, expect, it } from 'vitest';
import {
  preprocessMarkdown,
  preprocessMaterialMarkdown,
  markdownRemarkPlugins,
  markdownRemarkPluginsWithBreaks,
  markdownRehypePlugins,
  markdownComponents,
  makeAnswerComponents,
  resolveAsset,
  ANSWER_IMG_CLASS,
} from './markdown';

function render(src: string, opts?: { breaks?: boolean }): string {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: opts?.breaks ? markdownRemarkPluginsWithBreaks : markdownRemarkPlugins,
        rehypePlugins: markdownRehypePlugins,
        components: markdownComponents,
      },
      preprocessMarkdown(src),
    ),
  );
}

// 用户报告的题面：第二个表格是原生 HTML，其后紧跟 markdown + LaTeX（无空行）。
const REPORTED_CONTENT = `某旅游城市的居民王先生利用自有房屋开设一家具有当地民俗文化特色的民宿, 改造完成后于 2025 年 3 月初开始营业. 截至 2026 年 2 月底, 共计经营时长为 12 个月, 民宿营业收入累计额如下表所示（注：原题为图象，此处补充关键数据点以支持计算）：
| 经营时长(月) | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 营业收入累计额(万元) | 0 | 15 | 38 | 60 | 85 | 110 | 135 | 160 | 185 | 210 | 235 | 260 | 285 |

民宿的利润等于营业收入减去支出费用。支出费用包含两部分，一部分是民宿的改造费，共计30万元，开业前已支付完毕；另一部分是除改造费之外的其它支出费用，这部分费用按月累计数据如下：
<table><tr><td>经营时长(月)</td><td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td><td>6</td><td>7</td><td>8</td><td>9</td><td>10</td><td>11</td><td>12</td></tr><tr><td>其它支出费用累计额(万元)</td><td>0</td><td>18</td><td>25</td><td>30</td><td>42</td><td>55</td><td>68</td><td>80</td><td>92</td><td>102</td><td>113</td><td>125</td><td>137</td></tr></table>
结合上述信息，回答下列问题：
(1) 王先生的民宿在 2025 年 3 月初到 2026 年 2 月底这 12 个月的经营中,
①第2个月的其它支出费用为\\_\\_\\_\\_万元；
②单月营业收入最高的是第\\_\\_\\_\\_个月(填整数)；
(2) ① 在上面的坐标系中画出其它支出费用累计额关于经营时长的图象;
②根据图象估计王先生的民宿自开始营业后第\\_\\_\\_\\_个月开始盈利(填整数)；
(3) “累计成本利润率 (记为 $M$ )”是指经营项目在一定时期内, 累计实现的盈利总额与同期累计发生的支出总额的比值.
$$
M = \\frac {\\mathrm{累计盈利总额}}{\\mathrm{累计支出总额}} \\times 1 0 0
$$
根据该城市的行业评价标准，当 $30\\% \\leqslant M < 50\\%$ 时，可评定为经营效果良好并能被当地文旅部门优先推介。若累计盈利总额和累计支出总额(含改造费)从开始营业时计算，则王先生的民宿首次被评定为经营效果良好是第 \\_\\_\\_\\_ 个月(填整数)。`;

describe('markdown 块级 HTML 后的内容渲染', () => {
  it('原生 HTML 表格之后的 markdown + LaTeX 正常渲染（用户报告的场景）', () => {
    const html = render(REPORTED_CONTENT);

    // 两张表格都渲染（GFM 表格 + 原生 HTML 表格）
    expect(html).toContain('<table');
    expect(html).toContain('其它支出费用累计额(万元)');

    // 【核心】HTML 表格后的正文必须按 markdown 段落渲染，而非裸文本
    expect(html).toContain('<p>结合上述信息，回答下列问题：');

    // 【核心】表格后的行内公式 $M$ 渲染为 KaTeX
    expect(html).toContain('class="katex"');

    // 【核心】表格后的 $$ 块级公式渲染为 KaTeX 块
    expect(html).toContain('class="katex-display"');

    // 【核心】表格后的 \_\_\_\_ 转义仍生效（还原为字面下划线）
    expect(html).toContain('____万元');
  });

  it('无 HTML 内容的普通 markdown 不受影响', () => {
    const html = render('第一段\n\n第二段 $x^2$ 与 **粗体**');
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('class="katex"');
    expect(html).toContain('<strong>粗体</strong>');
  });

  it('段落内联 HTML 不受影响', () => {
    const html = render('正文中有 <b>粗体</b> 和 $M$ 公式');
    expect(html).toContain('<b>粗体</b>');
    expect(html).toContain('class="katex"');
  });

  it('多行 HTML 块（div 内含文本）不被误切分', () => {
    const html = render('<div class="wrap">\n<p>content</p>\n</div>');
    // div 整体保留为 HTML，而非把内部文本切成 markdown
    expect(html).toContain('<div class="wrap">');
    expect(html).toContain('<p>content</p>');
  });

  it('HTML 块后接空行时正常渲染（原本就能工作的场景不回归）', () => {
    const html = render('<table><tr><td>a</td></tr></table>\n\n后文 $M$');
    expect(html).toContain('<p>后文');
    expect(html).toContain('class="katex"');
  });
});

describe('单个波浪号不被误判为删除线', () => {
  it('数量范围 2~3 ... 4~5 原样保留，标准 ~~...~~ 仍是删除线', () => {
    for (const breaks of [false, true]) {
      const html = render('温度 2~3 ℃ 到 4~5 ℃，公式 $a~b$，~~删除~~', { breaks });
      expect(html).toContain('2~3 ℃ 到 4~5 ℃');
      expect(html).not.toContain('3 ℃ 到 4</del>');
      expect(html).toContain('<del>删除</del>');
      expect(html).toContain('class="katex"');
    }
  });
});

describe('语文试卷标注（着重号 / 下划线）渲染', () => {
  it('span.cn-emphasis-dot 与 <u> 都按原生 HTML 保留，供 CSS 画字下点', () => {
    const html = render(
      '初夏<span class="cn-emphasis-dot">高</span><span class="cn-emphasis-dot">涨</span>，交织的<u>嘉年华</u>',
    );
    expect(html).toContain('<span class="cn-emphasis-dot">高</span>');
    expect(html).toContain('<span class="cn-emphasis-dot">涨</span>');
    expect(html).toContain('<u>嘉年华</u>');
  });
});


describe('图注（图片 + 紧跟的短说明）', () => {
  it('图片与短图注渲染成 figure/figcaption（居中、浅灰由 class 提供）', () => {
    const html = render('![](questions/physics/x/1/stem_01.jpg)\n图1');
    expect(html).toContain('<figure');
    expect(html).toContain('<figcaption');
    expect(html).toContain('图1');
  });

  it('图片下一行不超过 20 字的任意短文本作为图注，alt 不进图注', () => {
    const html = render('![不应显示]()\n图示。');
    const caption = /<figcaption[^>]*>(.*?)<\/figcaption>/.exec(html)?.[1];
    expect(caption).toBe('图示。');
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf('<figcaption'));
  });

  it('只有 alt、没有下一行文字时不生成图注', () => {
    const html = render('![不应显示](a.jpg)');
    expect(html).not.toContain('<figcaption');
  });

  it('图注最多 20 字，21 字仍按正文渲染', () => {
    const twenty = '一二三四五六七八九十一二三四五六七八九十';
    expect(render(`![](${'a.jpg'})\n${twenty}`)).toContain(`<figcaption`);

    const twentyOne = `${twenty}一`;
    const html = render(`![](${'a.jpg'})\n${twentyOne}`);
    expect(html).not.toContain('<figcaption');
    expect(html).toContain(twentyOne);
  });

  it('与图片同一行的文字不算图注', () => {
    const html = render('![](a.jpg)不属于图注');
    expect(html).not.toContain('<figcaption');
    expect(html).toContain('不属于图注');
  });

  it('正文段落里的「图 1」不会误判成图注', () => {
    const html = render('图 1 所示的电路中，开关 S 闭合后三盏灯并联的是');
    expect(html).not.toContain('<figure');
  });

  it('图注是行内公式（$R_1$）时也渲染成 figcaption，公式不落到图下另起段落', () => {
    const html = render('![](a.jpg)\n$R_1$');
    const caption = /<figcaption[^>]*>(.*?)<\/figcaption>/.exec(html)?.[1] ?? '';
    expect(caption).toContain('katex');
    expect(html.match(/class="katex"/g)?.length).toBe(1);
  });

  it('图注是「文字 + 行内公式」时整行都进 figcaption，不能被截成半截', () => {
    const html = render('![](a.jpg)\n图1 $R_1$');
    const caption = /<figcaption[^>]*>(.*?)<\/figcaption>/.exec(html)?.[1] ?? '';
    expect(caption).toContain('图1');
    expect(caption).toContain('katex');
    // 整段只应有一份公式，且必须留在图注里
    expect(html.match(/class="katex"/g)?.length).toBe(1);
    expect(html.slice(html.indexOf('</figure>'))).not.toContain('katex');
  });

  it('图注带加粗（**图1**）也识别为图注（行内 markdown 不丢）', () => {
    const html = render('![](a.jpg)\n**图1**');
    const caption = /<figcaption[^>]*>(.*?)<\/figcaption>/.exec(html)?.[1] ?? '';
    expect(caption).toContain('<strong>图1</strong>');
  });

  it('公式图注的可见文字超过 20 字仍按正文渲染', () => {
    const html = render('![](a.jpg)\n$R_{1}+R_{2}+R_{3}+R_{4}+R_{5}+R_{6}+R_{7}$');
    expect(html).not.toContain('<figcaption');
  });
});


describe('图注：题面区换了 img 包装组件也要生效', () => {
  it('自定义 img（形状同 QuestionRunner）仍能识别为图片', () => {
    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          remarkPlugins: markdownRemarkPlugins,
          rehypePlugins: markdownRehypePlugins,
          components: {
            ...markdownComponents,
            img: (props: { src?: string; alt?: string }) => createElement('img', { ...props, 'data-wrapped': '1' }),
          },
        },
        preprocessMarkdown('![](questions/physics/x/1/stem_01.jpg)\n图2'),
      ),
    );
    expect(html).toContain('<figure');
    expect(html).toContain('data-wrapped');
    expect(html).toContain('图2');
  });
});


describe('图注：三幅并排图各自的小标（甲乙丙）', () => {
  it('每张图后面的甲/乙/丙都收进它自己的 figure，正文前后仍按段落渲染', () => {
    const html = render(
      '小明做了三次实验。\n![](a.jpg)\n甲\n![](b.jpg)\n乙\n图22\n![](c.jpg)\n丙\n物体下落的距离远大于厚度。',
    );

    expect((html.match(/<figure/g) ?? []).length).toBe(3);
    const caps = [...html.matchAll(/<figcaption[^>]*>(.*?)<\/figcaption>/g)].map((m) => m[1]);
    expect(caps).toEqual(['甲', '乙', '丙']);
    expect(html).toContain('小明做了三次实验。');
    expect(html).toContain('物体下落的距离远大于厚度。');
    // 图注必须排在图片之后（视觉上在图下方），不能跑到图前面
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf('<figcaption'));
  });

  it('普通段落里的「甲」「乙」不会被当成图注', () => {
    const html = render('甲、乙两球质量相同，乙球先落地。');
    expect(html).not.toContain('<figure');
  });
});


describe('图注：图号 + 分格小标合成「图5乙」', () => {
  it('「图5 / 乙」两行合成一个 figcaption，不再剩孤立的乙', () => {
    const html = render(
      '![](a.jpg)\n甲\n![](b.jpg)\n图5\n乙\n![](c.jpg)\n丙',
    );
    const caps = [...html.matchAll(/<figcaption[^>]*>(.*?)<\/figcaption>/g)].map((m) => m[1]);
    expect(caps).toEqual(['甲', '图5乙', '丙']);
    expect(html).not.toMatch(/>\s*乙\s*<p/);   // 乙 不能单独留在正文段落里
  });

  it('图号后面不是甲乙丙丁（如「图22」后接正文）时不合并', () => {
    const html = render('![](a.jpg)\n乙\n图22\n![](b.jpg)\n丙');
    const caps = [...html.matchAll(/<figcaption[^>]*>(.*?)<\/figcaption>/g)].map((m) => m[1]);
    expect(caps).toEqual(['乙', '丙']);
  });
});


  it('行尾两空格造成硬换行（<br>）时，「图11」和「乙」也要合成', () => {
    // 人大附题15：md 里 图11 后面跟两个空格（硬换行），乙 被拆到下一个 item
    const html = render('![](a.jpg)\n甲\n![](b.jpg)\n图11  \n乙');
    const caps = [...html.matchAll(/<figcaption[^>]*>(.*?)<\/figcaption>/g)].map((m) => m[1]);
    expect(caps).toEqual(['甲', '图11乙']);
  });


describe('resolveAsset 路径前缀', () => {
  // 后端有两个独立静态根：/assets/（data-refinery 产物）与 /uploads/（用户上传）。
  // /uploads/… 本身就是可直接访问的绝对路径，若再补 /assets/ 会变成
  // /assets/uploads/…，两个静态根都不命中 → 全链路 404（作答贴图就是这个路径）。
  it('/uploads/ 开头的路径原样返回，不补 /assets/', () => {
    expect(resolveAsset('/uploads/a/b.png')).toBe('/uploads/a/b.png');
  });

  it('其它相对路径仍补前缀（只放行 /uploads/，不是「所有以 / 开头都算绝对」）', () => {
    // ASSET_BASE 未导出：用「带前导斜杠」与「不带」两条同一路径的结果相等来证明
    // 它仍然走了补前缀分支。
    expect(resolveAsset('/assets/cover.png')).toBe(resolveAsset('assets/cover.png'));
    expect(resolveAsset('/assets/cover.png')).not.toBe('/assets/cover.png');
  });

  it('http(s) 绝对 URL 原样返回', () => {
    expect(resolveAsset('https://x/y.png')).toBe('https://x/y.png');
  });
});

describe('作答内容的大图 Markdown 配置', () => {
  it('makeAnswerComponents：图片使用作答大图样式而非题面 50px 小图', () => {
    const html = renderToStaticMarkup(
      createElement(ReactMarkdown, { components: makeAnswerComponents() }, '![图1](/uploads/a/b.png)'),
    );
    expect(html).toContain('max-h-[40vh]');
    expect(html).not.toContain('h-[50px]');
  });

  it('makeAnswerComponents：可覆盖样式串', () => {
    const html = renderToStaticMarkup(
      createElement(ReactMarkdown, { components: makeAnswerComponents('max-h-[10vh]') }, '![图1](/uploads/a.png)'),
    );
    expect(html).toContain('max-h-[10vh]');
    expect(html).not.toContain(ANSWER_IMG_CLASS);
  });
});

/**
 * LaTeX 方括号定界符归一（2026-11-01 用户报告）。
 *
 * 背景：LLM 生成的题目解析写的是标准 LaTeX display math `\[ \text{做功改变内能} \]`，
 * 而 remark-math 只认 `$` 系定界符 → 页面上原样显示字面 `[ \text{做功改变内能} ]`。
 * 考试结果页与练习记录详情页共用 preprocessMarkdown，故在共享层归一。
 */
describe('preprocessMarkdown：\\[…\\] / \\(…\\) 归一为 $ 系定界符', () => {
  it('\\[…\\] 渲染成 KaTeX 块级公式，不再显示字面方括号', () => {
    const html = render('因此，锯条温度升高主要是因为：\n\n\\[\n\\text{做功改变内能}\n\\]\n\n而不是吸收热量。');
    // data-tex 是给「复制转 Markdown」保留的公式源码，不属于页面可见文字
    const visible = html.replace(/ data-tex="[^"]*"/g, '');
    expect(visible).not.toContain('\\text{做功改变内能}');
    expect(visible).not.toContain('[ \\text');
    expect(html).toContain('katex');
  });

  it('\\(…\\) 渲染成行内公式', () => {
    const html = render('当 \\(x=1\\) 时成立');
    expect(html).not.toContain('\\(x=1\\)');
    expect(html).toContain('katex');
  });

  it('\\[\\boxed{B}\\] 这类带花括号的写法也能渲染', () => {
    const html = render('正确答案是：\n\n\\[\n\\boxed{B}\n\\]');
    expect(html.replace(/ data-tex="[^"]*"/g, '')).not.toContain('\\boxed{B}');
    expect(html).toContain('katex');
  });

  it('围栏代码块内的 \\[…\\] 原样保留（不误伤代码示例）', () => {
    const html = render('```\n\\[ x \\]\n```');
    expect(html).toContain('\\[');
  });
});

/**
 * 原生 HTML 内的 $…$ 公式（2026-11-02 用户报告）。
 * 物理第 30 题标准答案把 `$S/mm^{2}$` 写在 `<td>` 里，remark-math 不解析 raw HTML
 * 内部 → 页面原样显示美元符号。修复：rehype-raw 之后把文本节点里的 $…$ 包成
 * math 元素，再交给 rehype-katex。
 */
describe('preprocessMarkdown/rehype：原生 HTML 内的公式', () => {
  it('表格单元格里的行内公式渲染成 KaTeX，不再显示字面美元符', () => {
    const html = render(
      '<table><tr><td> $S/mm^{2}$ </td><td></td></tr><tr><td>I/A</td><td></td></tr></table>',
    );
    expect(html).not.toContain('$S/mm');
    expect(html).toContain('katex');
  });

  it('HTML 里的块级公式 $$…$$ 走 display 模式', () => {
    const html = render('<div>$$a^{2}+b^{2}=c^{2}$$</div>');
    expect(html).not.toContain('$$a^{2}');
    expect(html).toContain('katex-display');
  });

  it('code / pre 内的 $…$ 原样保留（不误伤代码示例）', () => {
    const html = render('<pre><code>$x$</code></pre>');
    expect(html).toContain('$x$');
  });

  it('货币写法不会被误判为公式', () => {
    const html = render('<p>售价 $100 到 $200 元</p>');
    expect(html).not.toContain('katex');
    expect(html).toContain('$100');
  });
});

// 2026-11-03 用户报告：数学真题 86419 第 8 题 ② 小问「AM的取值范围是0<AM<5」
// 页面上只剩「0<5」。根因不是关键字/保留字，而是 repairHtml 的旧启发式
// （`<字母序列` 后跟 `<` 就当残缺标签补 `>`）把不等式链 `<AM<` 改成了 `<AM><`，
// rehype-raw 于是解析出一个幽灵元素 `<am>`，后面的内容全被吞进该元素。
// 修法：判据改成**结构**——只有 `<name` 后面紧跟一整只合法标签（有闭合 `>`）才补 `>`。
describe('repairHtml：只修真正缺 > 的标签，不吞不等式链', () => {
  it('0<AM<5 原样保留，渲染成字面文本（不再产生 <am> 幽灵元素）', () => {
    const html = render('②AM的取值范围是0<AM<5；');
    expect(html).toContain('0&lt;AM&lt;5');
    expect(html).not.toContain('<am');
  });

  it('变量名与 HTML 标签同名也不受影响（<5 / <3 / <n 都不是标签）', () => {
    for (const src of [
      '$2<a<3$',
      '$0^{\\circ}<a<90^{\\circ}$',
      '0<p<1',
      'a<b<c',
      '0<div<5',
      '0<tr<5',
      '$m<n$',
      '<table><tr><td>0<x<5</td></tr></table>',
    ]) {
      expect(preprocessMarkdown(src)).toBe(src);
    }
    expect(render('$0^{\\circ}<a<90^{\\circ}$')).not.toContain('<a>');
  });

  it('残缺 <tr<td> 仍会被修成 <tr><td>（原能力不回归）', () => {
    const fixed = preprocessMarkdown('<table<tr<td>20</td></tr></table>');
    expect(fixed).toContain('<table><tr><td>20</td></tr>');
    expect(render('<table<tr<td>20</td></tr></table>')).toContain('<table');
  });

  it('连续残缺（<table<tbody<tr<td>）也能收敛', () => {
    expect(preprocessMarkdown('<table<tbody<tr<td>1</td></tr></tbody></table>')).toContain(
      '<table><tbody><tr><td>1</td></tr>',
    );
  });
});

/**
 * 填空横线（连续下划线）不能被 Markdown 当强调标记吃掉。
 * 2026-11-21 用户报告：2025 西城语文模拟二第 10 题的 ___②___/___③___ 在页面上
 * 只剩 ②/③，而落单的 ___④ 保留。DB 原文完好（做过人工校对，不是 TTY 吞的），
 * 根因是 CommonMark 把成对的 ___X___ 解析成粗斜体（emphasis > strong），下划线
 * 被当语法标记消耗。修在统一入口 preprocessMarkdown，一处改全局生效。
 */
describe('原生 HTML 表格的跨行/跨列属性', () => {
  it('rowspan / colspan 透传到 td，不丢失合并单元格', () => {
    const html = render(
      '<table><tr><td rowspan="2">选手</td><td colspan="5">积分(单位:分)</td></tr><tr><td></td><td>环节1</td><td>环节2</td><td>环节3</td><td>环节4</td><td>环节5</td></tr><tr><td>A</td><td>16</td><td>17</td><td>17</td><td>19</td><td>19</td></tr></table>',
    );
    expect(html).toMatch(/rowspan="2"/i);
    expect(html).toMatch(/colspan="5"/i);
  });

  it('th 的 rowspan / colspan 也透传', () => {
    const html = render(
      '<table><tr><th rowspan="2">选手</th><th colspan="2">积分</th></tr></table>',
    );
    expect(html).toMatch(/rowspan="2"/i);
    expect(html).toMatch(/colspan="2"/i);
  });
});

describe('preprocessMarkdown：填空横线（连续下划线）原样显示', () => {
  const REPORTED_Q10 =
    '诗词中的女性形象充满了柔情与坚韧。《诗经》中提到“ ① ”是君子理想的伴侣；' +
    '巾帼英雄木兰浴血奋战后，不图名利，“___②___，送儿还故乡”；才女李清照在《渔家傲》中用' +
    '“九万里风鹏正举。风休住，___③___”表达对理想境界的向往；鉴湖女侠秋瑾的诗句' +
    '“身不得，男儿列，心却比，___④ ,表现出豪迈的气概。';

  it('真实题面：___②___ / ___③___ 的下划线不再被吃，且不产生强调标签', () => {
    const html = render(REPORTED_Q10);
    expect(html).toContain('___②___');
    expect(html).toContain('___③___');
    expect(html).toContain('___④');
    expect(html).not.toContain('<em');
    expect(html).not.toContain('<strong');
  });

  it('落单的 ___④ 仍原样显示（原本就不会被解析，不回归）', () => {
    expect(render('心却比，___④ ,表现出豪迈的气概。')).toContain('___④');
  });

  it('已转义的 \\_\\_\\_\\_ 不被二次转义（原填空横线能力不回归）', () => {
    expect(preprocessMarkdown('第\\_\\_\\_\\_个月')).toBe('第\\_\\_\\_\\_个月');
    expect(render('第\\_\\_\\_\\_个月')).toContain('____个月');
  });

  it('单个下划线不动：LaTeX 下标与 Markdown 斜体仍正常', () => {
    expect(preprocessMarkdown('$H _ { 2 } O _ { 2 }$')).toBe('$H _ { 2 } O _ { 2 }$');
    expect(preprocessMarkdown('$x_{1}$')).toBe('$x_{1}$');
    expect(render('公式 $x_{1}$ 与斜体 _x_')).toContain('<em>x</em>');
  });

  it('行内代码与公式内的连续下划线不动（避免破坏下标/代码字面语义）', () => {
    const src = '代码 `a__b` 与公式 $x_{a__b}$';
    expect(preprocessMarkdown(src)).toBe(src);
  });

  it('普通中文填空 ____ 原样渲染', () => {
    expect(render('酒精具有挥发性和____性。')).toContain('____性');
  });

  // 2026-11-21 回归：西城模拟二第 20 题的空位写在原生 HTML 表格的 <td> 里
  // （`<td>见证着____2____</td>`）。转义成 \_\_\_\_ 后 rehype-raw 不会把 HTML
  // 元素内部的文本再当 markdown 解析，反斜杠原样 leaking 到页面。HTML 元素内部
  // 的文本本就不会被 CommonMark 当强调标记吃掉，不能转义。
  const REPORTED_Q20_CELL =
    '<table><tr><td>今</td><td>钟鼓楼作为现代都市中传统文化的留存,见证着____2____</td></tr></table>';

  it('原生 HTML 表格单元格里的 ____ 不被转义（不改 preprocessor 输出）', () => {
    expect(preprocessMarkdown(REPORTED_Q20_CELL)).toContain('见证着____2____');
    expect(preprocessMarkdown(REPORTED_Q20_CELL)).not.toContain('\\_');
  });

  it('原生 HTML 表格单元格里的 ____ 渲染后不露反斜杠', () => {
    const html = render(REPORTED_Q20_CELL);
    expect(html).toContain('____2____');
    expect(html).not.toContain('\\_');
    expect(html).not.toContain('<em');
    expect(html).not.toContain('<strong');
  });

  it('HTML 之外的填空仍照常转义，HTML 内部不转义（混合场景）', () => {
    const src = '第____空\n<table><tr><td>____2____</td></tr></table>\n末____空';
    const out = preprocessMarkdown(src);
    expect(out).toContain('第\\_\\_\\_\\_空');
    expect(out).toContain('末\\_\\_\\_\\_空');
    expect(out).toContain('<td>____2____</td>');
    const html = render(src);
    expect(html).toContain('第____空');
    expect(html).toContain('____2____');
    expect(html).toContain('末____空');
    expect(html).not.toContain('\\_');
  });

  it('HTML 内部的公式下划线保持 LaTeX 语义，不被误改', () => {
    const src = '<table><tr><td>$x_{1}$</td></tr></table>';
    expect(preprocessMarkdown(src)).toBe(src);
    expect(render(src)).toContain('katex');
  });
});

describe('材料段落化（preprocessMaterialMarkdown）', () => {
  it('单个换行是自然段分界：补空行，让每段各自成 <p>', () => {
    const out = preprocessMaterialMarkdown('①第一段。\n②第二段。\n③第三段。');
    expect(out).toBe('①第一段。\n\n②第二段。\n\n③第三段。');

    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        { remarkPlugins: markdownRemarkPlugins, rehypePlugins: markdownRehypePlugins, components: markdownComponents },
        out,
      ),
    );
    expect((html.match(/<p>/g) ?? []).length).toBe(3);
  });

  it('行尾两个空格的硬换行不拆（古诗分行仍是一段）', () => {
    const out = preprocessMaterialMarkdown('李白\n金樽清酒斗十千，  \n玉盘珍羞直万钱。  \n长风破浪会有时。');
    // 作者行单独成段
    expect(out).toContain('李白\n\n金樽清酒斗十千，');
    // 诗句之间（行尾两空格）保持硬换行，不补空行
    expect(out).toContain('金樽清酒斗十千，  \n玉盘珍羞直万钱。  \n长风破浪会有时。');
  });

  it('图片行、连续图片与图注不拆开（保留图注分组）', () => {
    const out = preprocessMaterialMarkdown('正文。\n![](a.jpg)\n![](b.jpg)\n图20\n下一段。');
    expect(out).toContain('![](a.jpg)\n![](b.jpg)\n图20');
    expect(out).toContain('图20\n\n下一段。');
  });

  it('图片后的长图注 / 分格标签 / 多行来源仍与图同段', () => {
    const longCaption = preprocessMaterialMarkdown(
      '![](a.jpg)\n图1 不同远红外材料含量的面料升温情况\n正文。',
    );
    expect(longCaption).toContain('![](a.jpg)\n图1 不同远红外材料含量的面料升温情况');
    expect(longCaption).toContain('面料升温情况\n\n正文。');

    const panels = preprocessMaterialMarkdown('![](a.jpg)\n烧杯\n胶头滴管\n![](b.jpg)');
    expect(panels).toContain('![](a.jpg)\n烧杯\n胶头滴管\n![](b.jpg)');

    const source = preprocessMaterialMarkdown('![](a.jpg)\n资料来源：IDC\n图1');
    expect(source).toContain('![](a.jpg)\n资料来源：IDC\n图1');
  });

  it('图片后不超过 20 字的一行始终留在图注段，包括句末标点', () => {
    const out = preprocessMaterialMarkdown('![](a.jpg)\n图示。\n下一段。');
    expect(out).toContain('![](a.jpg)\n图示。');

    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        { remarkPlugins: markdownRemarkPlugins, rehypePlugins: markdownRehypePlugins, components: markdownComponents },
        out,
      ),
    );
    expect(html).toContain('<figcaption');
    expect(html).toContain('图示。');
  });

  it('图片后的 ①②③ 段落不能被当成图注（真实语文材料以 ④… 开段）', () => {
    const out = preprocessMaterialMarkdown('③第三段。\n![](a.jpg)\n④第四段。\n⑤第五段。');
    expect(out).toContain('![](a.jpg)\n\n④第四段。');
    expect(out).toContain('④第四段。\n\n⑤第五段。');
  });

  it('图片后的节标题 / 完整说明段落仍另起一段', () => {
    const section = preprocessMaterialMarkdown('![](a.jpg)\n材料二\n正文。');
    expect(section).toContain('![](a.jpg)\n\n材料二');

    const paragraph = preprocessMaterialMarkdown(
      '![](a.jpg)\n这是一段完整的说明文字，用来验证超过二十字的正文仍然另起一段。',
    );
    expect(paragraph).toContain('![](a.jpg)\n\n这是一段完整的说明文字');
  });

  it('真实物理材料（6047）：多图 + 图20 + 后续图仍同段，图注进 figcaption', () => {
    const src = '小明在用伏安法测量电阻。\n![](a.jpg)\n![](b.jpg)\n图20\n![](c.jpg)';
    const out = preprocessMaterialMarkdown(src);
    expect(out).toContain('![](a.jpg)\n![](b.jpg)\n图20\n![](c.jpg)');

    const html = renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        { remarkPlugins: markdownRemarkPlugins, rehypePlugins: markdownRehypePlugins, components: markdownComponents },
        out,
      ),
    );
    expect(html).toContain('<figcaption');
    expect(html).toContain('图20');
    expect(html.indexOf('<figcaption')).toBeLessThan(html.indexOf('图20'));
  });

  it('表格行内部不拆，表格与正文之间拆', () => {
    const out = preprocessMaterialMarkdown('| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n说明。');
    expect(out).toContain('| 甲 | 乙 |\n|---|---|\n| 1 | 2 |');
    expect(out).toContain('| 1 | 2 |\n\n说明。');
  });

  it('围栏代码与 $$ 公式块内部不拆', () => {
    const code = preprocessMaterialMarkdown('说明。\n```\nline1\nline2\n```\n后记。');
    expect(code).toContain('```\nline1\nline2\n```');
    expect(code).toContain('```\n\n后记。');

    const src = '前言。\n$$\nM = 1\n$$\n后记。';
    // preprocessMarkdown 已把 $$ 规整到独占行；段落化不能再往公式块内部插空行
    expect(preprocessMaterialMarkdown(src)).toBe(preprocessMarkdown(src));
  });

  it('已有空行不重复添加', () => {
    expect(preprocessMaterialMarkdown('甲。\n\n乙。')).toBe('甲。\n\n乙。');
  });

  it('注：行输出 cn-material-note', () => {
    const html = render(
      preprocessMaterialMarkdown('正文。\n注：①罪废：因获罪被罢官'),
    );
    expect(html).toContain('cn-material-note');
  });

  it.each(['[注释]①晋侯：晋文公', '[注] 阻风：舟行因风受阻', '【注释】①治抚：治理抚州'])(
    '方括号/注释体例也输出 cn-material-note: %s',
    (note) => {
      const html = render(preprocessMaterialMarkdown(`正文。\n${note}`));
      expect(html).toContain('cn-material-note');
    },
  );
});

describe('缩进的块级公式与有序列表', () => {
  // 2026-12-24 教研试卷 1877 标准答案：列表项内写 `   $$...$$`，
  // normalizeMathDelimiters 若把 $$ 顶到行首会打断列表，导致下一项 `6. …` 变成字面文本。
  it('列表项内的缩进 $$ 不打断有序列表，第 6 项仍是列表项', () => {
    const src = [
      '1. 因为 $N$ 是中点，所以：',
      '   $$CN = \\frac{1}{2}CM = AB.$$',
      '2. 因为 $AB \\perp BC$，所以平行。',
      '3. 可知是**矩形**。',
      '4. 从而有 $AN \\perp CM$。',
      '5. 因为 $N$ 是中点且 $AN \\perp CM$，故：',
      '   $$AM = AC.$$',
      '   由三线合一得 $\\angle MAN = \\angle CAN$。',
      '6. 因为 $\\angle BAN = 90^\\circ$，所以：',
      '   $$\\angle CAN = 90^\\circ - a.$$',
    ].join('\n');
    const html = render(src, { breaks: true });

    expect(html.match(/<ol/g)).toHaveLength(1);
    expect(html.match(/<li/g)).toHaveLength(6);
    expect(html).not.toContain('6. 因为');
    expect(html.match(/katex-display/g)).toHaveLength(3);
  });
});

describe('Markdown 表格后面的正文不被吞进表格', () => {
  // 用户报告：试卷 1959 第 2 题，表格最后一行后直接跟「北京市这些便民举措」，没有空行。
  // GFM 表格要遇到空行才结束，否则后续文本行会被当成新的表格行吞进去。
  const src = [
    '近年来，北京市推出了一系列便民举措。',
    '| 公交便民驿站 | 公交便民驿站 | 共享停车位 |',
    '| :--- | :--- | :--- |',
    '| 甲 | 乙 | 丙 |',
    '北京市这些便民举措',
    '①已经解决了当前我国社会主要矛盾',
  ].join('\n');

  it('表格后紧跟非表格行（无空行）时自动补空行，正文按段落渲染', () => {
    expect(preprocessMarkdown(src)).toContain('| 甲 | 乙 | 丙 |\n\n北京市这些便民举措');
    const html = render(src, { breaks: true });
    expect(html).toContain('<table');
    // 正文不在 <td> 里
    expect(html).not.toMatch(/<td[^>]*>[^<]*北京市这些便民举措/);
    expect(html.indexOf('北京市这些便民举措')).toBeGreaterThan(html.indexOf('</table>'));
  });

  it('已有空行不重复添加，表格行之间不拆', () => {
    const ok = '| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n\n正文。';
    expect(preprocessMarkdown(ok)).toBe(ok);
    const kept = preprocessMarkdown('| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |');
    expect(kept).toBe('| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |');
  });
});

// 拼音声调（用户 2027-01-01 报告）：`$m{\'}$` 的 `\'` 没有参数 → KaTeX parse error。
// 正确写法是让 `\'` 后跟要加声调的字母（`$m\'{o}$` / `$m\'o$` / `$m\acute{o}$`）。
describe('LaTeX 锐音符 \\\' 写拼音声调', () => {
  it.each(["$m\\'{o}$", "$m\\'o$", '$m\\acute{o}$'])('%s 正常渲染出带声调的 o，不报错', (formula) => {
    const html = render(`“模”在“模块”中是“版块、部分”的意思, 应读 ${formula} 。`);
    expect(html).not.toContain('katex-error');
    expect(html).toContain('class="katex"');
    // 确实套了重音（accent 容器 + 声调符号 ˊ），而不只是把字母原样排出来
    expect(html).toContain('class="mord accent"');
    expect(html).toContain('class="accent-body"');
    expect(html).toContain('ˊ');
  });

  it("$m{\\\\'}$（缺被重音的字母）按 KaTeX 规则是解析错误 → 降级成 katex-error", () => {
    const html = render("应读 $m{\\'}$ 。");
    expect(html).toContain('katex-error');
  });
});

