// apps/web/src/pages/dev/AnswerLayoutPreviewPage.tsx
// 答题页「左右模式」视觉预览（dev-only，不进导航；仅用于确认交互与布局，不改动真实答题组件）。
// 访问：/dev/answer-layout-preview
import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  markdownRemarkPlugins,
  markdownRehypePlugins,
  markdownComponents,
  draggableQuestionMarkdownComponents,
  preprocessMarkdown,
  preprocessMaterialMarkdown,
  makeAnswerComponents,
} from '@/components/markdown';
import { ChoiceOptionList } from '@/components/business/answer/ChoiceOptionList';

interface PreviewSample {
  id: string;
  /** 样例选择区按钮文案 */
  label: string;
  /** 题头题型标签（与 QuestionRunner 同口径） */
  typeLabel: string;
  answerKind: 'text' | 'choice' | 'latex';
  /** 题干上方的材料（material_url 文章） */
  materialAbove?: string;
  /** 题干下方的材料（material_text 题中素材） */
  materialBelow?: string;
  stem: string;
  options?: Array<{ label: string; text: string }>;
  /** 示意行数（含材料；实际实现按渲染高度测量） */
  approxLines: number;
  source: string;
}

const SAMPLES: PreviewSample[] = [
  {
    id: 'politics-material',
    label: '道法 · 简答（长材料）',
    typeLabel: '简答',
    answerKind: 'text',
    approxLines: 11,
    source: '2025年北京市中考真题 · 第22题',
    materialAbove: [
      '2025年，某市开展“清朗网络空间”专项行动。调查显示，部分中学生每天使用短视频超过3小时，其中一些同学在评论区随意发布他人照片和隐私信息；还有同学在网络上遭遇诈骗后，因担心被家长责备而选择沉默。',
      '学校随后联合社区开展网络安全主题讲座，邀请法官走进课堂讲解未成年人网络保护相关法律，并向家长发出“文明上网、理性表达”的倡议。不少家长表示，要和学校一起帮助孩子养成健康的上网习惯。',
    ].join('\n\n'),
    stem: '结合材料，运用所学知识，说明青少年应如何理性参与网络生活。',
  },
  {
    id: 'chinese-reading',
    label: '语文 · 简答（阅读题干较长）',
    typeLabel: '简答',
    answerKind: 'text',
    approxLines: 9,
    source: '2025年北京市中考真题 · 第16题',
    materialAbove: [
      '故乡的槐树又开花了。一簇簇雪白的花穗垂在枝头，风一吹，细碎的花瓣就落在院里的青石板上。奶奶总爱搬一把竹椅坐在树下，眯着眼择菜，偶尔抬头喊我一声，声音轻得像怕惊动了树上的麻雀。',
      '后来我离家求学，很多年没有回去。去年冬天再踏进院子，竹椅还在，树却已被砍去一半。奶奶笑着说，树大了挡光，可她自己偷偷把一截槐木留在了柴房。那一刻我才明白，有些东西从不说出口，却一直被人小心收着。',
    ].join('\n\n'),
    stem: '请结合材料中的画线句，分析作者是如何通过细节描写表现对故乡和亲人的思念之情的。\n\n要求：结合具体语句，条理清晰，不少于80字。',
  },
  {
    id: 'english-choice',
    label: '英语 · 单选（长语境 + 选项）',
    typeLabel: '单选',
    answerKind: 'choice',
    approxLines: 8,
    source: '2025年北京市中考模拟 · 第29题',
    materialAbove:
      'Many students feel nervous before exams. Last month, a middle school in Beijing started a "quiet ten minutes" programme. Every morning before class, students sit quietly, take three deep breaths and write down one small goal for the day. Teachers say the programme helps students focus better in class and feel calmer when they face difficulties. Some parents were worried at first that it would waste time, but after one term they found their children were not only calmer but also more confident.',
    stem: 'What is the main purpose of the "quiet ten minutes" programme?',
    options: [
      { label: 'A', text: 'To give students more time to sleep before class.' },
      { label: 'B', text: 'To help students calm down and focus on their studies.' },
      { label: 'C', text: 'To ask parents to take part in school activities.' },
      { label: 'D', text: 'To encourage students to set goals for their exams.' },
    ],
  },
  {
    id: 'math-choice',
    label: '数学 · 单选（长题干 + 选项）',
    typeLabel: '单选',
    answerKind: 'choice',
    approxLines: 8,
    source: '2025年北京市海淀区一模 · 第8题',
    stem: [
      '新定义：若一个二次函数的图象经过点 $(m,0)$ 和 $(0,n)$，且满足 $mn=2$，则称该二次函数为“双点函数”．',
      '已知二次函数 $y=x^2+bx+c$ 是“双点函数”，其图象与 $y$ 轴交于点 $C$，与 $x$ 轴交于 $A$、$B$ 两点．下列结论中正确的是（　　）',
    ].join('\n\n'),
    options: [
      { label: 'A', text: '$b+c=1$' },
      { label: 'B', text: '$b\\cdot c=2$' },
      { label: 'C', text: '$b-c=-2$' },
      { label: 'D', text: '$b+c=-1$' },
    ],
  },
  {
    id: 'math-work',
    label: '数学 · 计算（长题干 + 公式作答）',
    typeLabel: '计算',
    answerKind: 'latex',
    approxLines: 10,
    source: '2025年北京市中考真题 · 第24题',
    stem: [
      '在平面直角坐标系 $xOy$ 中，抛物线 $y=ax^2+bx+c$ 经过点 $A(-1,0)$，$B(3,0)$，$C(0,3)$，顶点为 $D$．点 $P$ 是抛物线上的一个动点，其横坐标为 $m$（$0<m<3$），过点 $P$ 作 $x$ 轴的垂线，交直线 $BC$ 于点 $E$．',
      '（1）求抛物线的解析式及顶点 $D$ 的坐标；',
      '（2）当线段 $PE$ 的长度最大时，求点 $P$ 的坐标；',
      '（3）在（2）的条件下，连接 $DP$，求 $\triangle DPE$ 的面积．',
    ].join('\n\n'),
  },
  {
    id: 'chinese-short',
    label: '语文 · 简答（短题干，对照）',
    typeLabel: '简答',
    answerKind: 'text',
    approxLines: 4,
    source: '2025年北京市中考模拟 · 第6题',
    materialAbove: '他轻轻地合上了门，怕惊醒熟睡的孩子。',
    stem: '结合语境，说说句子中“轻轻”一词的表达效果。',
  },
];

const answerComponents = makeAnswerComponents();

const SAMPLE_LATEX_PREVIEW = [
  '解：',
  '（1）设抛物线的解析式为 $y=a(x+1)(x-3)$，将 $C(0,3)$ 代入，得 $a=-1$．',
  '所以抛物线的解析式为 $y=-x^2+2x+3$，顶点坐标为 $D(1,4)$．',
  '（2）直线 $BC$ 的解析式为 $y=-x+3$，则 $P(m,-m^2+2m+3)$，$E(m,-m+3)$，',
  '$PE=-m^2+3m$，当 $m=\\dfrac{3}{2}$ 时 $PE$ 最大，此时 $P\\left(\\dfrac{3}{2},\\dfrac{15}{4}\\right)$．',
].join('\n');

type LayoutMode = 'auto' | 'vertical' | 'horizontal';

function StemContent({ sample }: { sample: PreviewSample }) {
  return (
    <>
      {/* 材料在题干上方（material_url 文章） */}
      {sample.materialAbove && (
        <div className="md-prose mb-3 rounded-lg border border-[var(--learn-card-border)] bg-[var(--bg-base)] px-3 py-2.5 text-sm text-[var(--text-primary)] leading-[1.7]">
          <ReactMarkdown
            remarkPlugins={markdownRemarkPlugins}
            rehypePlugins={markdownRehypePlugins}
            components={markdownComponents}
          >
            {preprocessMaterialMarkdown(sample.materialAbove)}
          </ReactMarkdown>
        </div>
      )}
      <div className="flex gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-lg text-[var(--text-primary)] [&>*]:font-bold leading-[1.7]">
            <ReactMarkdown
              remarkPlugins={markdownRemarkPlugins}
              rehypePlugins={markdownRehypePlugins}
              components={draggableQuestionMarkdownComponents}
            >
              {preprocessMarkdown(sample.stem)}
            </ReactMarkdown>
          </div>
        </div>
        {/* 提示按钮（示意；真实组件里还有 headerActions / questionMetaActions） */}
        <div className="flex flex-col gap-2 shrink-0">
          <button
            type="button"
            className="w-[38px] h-[38px] rounded-xl border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] flex items-center justify-center text-[var(--warning)] shadow-sm"
            title="提示"
            aria-label="提示"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </button>
        </div>
      </div>
      {/* 材料在题干下方（material_text 题中素材） */}
      {sample.materialBelow && (
        <div className="md-prose mt-3 rounded-lg border border-[var(--learn-card-border)] bg-[var(--bg-base)] px-3 py-2.5 text-sm text-[var(--text-primary)] leading-[1.7]">
          <ReactMarkdown
            remarkPlugins={markdownRemarkPlugins}
            rehypePlugins={markdownRehypePlugins}
            components={markdownComponents}
          >
            {preprocessMaterialMarkdown(sample.materialBelow)}
          </ReactMarkdown>
        </div>
      )}
      <p className="mt-3 truncate text-xs text-[var(--text-tertiary)]">来源：{sample.source}</p>
    </>
  );
}

export default function AnswerLayoutPreviewPage() {
  const [sampleId, setSampleId] = useState(SAMPLES[0].id);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('auto');
  const [answer, setAnswer] = useState('');
  const [choice, setChoice] = useState('');
  const [latexTab, setLatexTab] = useState<'write' | 'preview' | 'draft'>('write');

  const sample = SAMPLES.find((s) => s.id === sampleId) ?? SAMPLES[0];
  const isChoice = sample.answerKind === 'choice';
  const isLatex = sample.answerKind === 'latex';
  const autoHorizontal = sample.approxLines > 7 && !isLatex;
  const horizontal = layoutMode === 'horizontal' || (layoutMode === 'auto' && autoHorizontal);

  const switchSample = (id: string) => {
    setSampleId(id);
    setAnswer('');
    setChoice('');
    setLatexTab('write');
  };

  const answerPane = horizontal ? (
    isChoice ? (
      <div className="flex-1 min-h-0 overflow-auto">
        <ChoiceOptionList options={sample.options ?? []} value={choice} onChange={setChoice} />
      </div>
    ) : isLatex ? (
      /* 数学/物理/化学文本作答题：右侧原本是「输入 + 预览」双栏，放进右半区会太窄，
         拟改为右侧内「作答 / 预览」切换（待确认） */
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="shrink-0 flex items-center gap-1 px-3 pt-3">
          {([
            ['write', '作答'],
            ['preview', '预览'],
            ['draft', '草稿'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setLatexTab(key)}
              className={`h-8 px-3 rounded-lg text-sm border transition-colors ${
                latexTab === key
                  ? 'border-[var(--brand-500)] bg-[var(--brand-100)] text-[var(--brand-500)] font-medium'
                  : 'border-[var(--bg-subtle)] text-[var(--text-tertiary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {latexTab === 'write' ? (
          <textarea
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            aria-label="作答区"
            placeholder="在此输入解答过程"
            className="flex-1 w-full p-4 resize-none outline-none bg-transparent text-[var(--text-primary)] text-base leading-[1.8]"
          />
        ) : latexTab === 'preview' ? (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 text-sm text-[var(--text-primary)] leading-[1.7]">
            <ReactMarkdown
              remarkPlugins={markdownRemarkPlugins}
              rehypePlugins={markdownRehypePlugins}
              components={answerComponents}
            >
              {preprocessMarkdown(answer || SAMPLE_LATEX_PREVIEW)}
            </ReactMarkdown>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex items-center justify-center p-4 text-sm text-[var(--text-tertiary)]">
            草稿白板（与现有草稿一致）
          </div>
        )}
      </div>
    ) : (
      <div className="flex-1 min-w-0 flex flex-col">
        <textarea
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          aria-label="作答区"
          placeholder="请在此作答"
          className="flex-1 w-full p-4 resize-none outline-none bg-transparent text-[var(--text-primary)] text-base leading-[1.8]"
        />
      </div>
    )
  ) : isChoice ? (
    <div className="flex-1 min-h-0 overflow-auto">
      <ChoiceOptionList options={sample.options ?? []} value={choice} onChange={setChoice} />
    </div>
  ) : isLatex ? (
    <>
      <div className="w-1/2 min-w-0 border-r border-[var(--bg-subtle)] flex flex-col">
        <textarea
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          aria-label="作答区"
          placeholder="在此输入解答过程"
          className="flex-1 w-full p-4 resize-none outline-none bg-transparent text-[var(--text-primary)] text-base leading-[1.8]"
        />
      </div>
      <div className="w-1/2 min-w-0 flex flex-col">
        <div className="px-3 pt-3 text-xs text-[var(--text-tertiary)]">预览</div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4 text-sm text-[var(--text-primary)] leading-[1.7]">
          <ReactMarkdown
            remarkPlugins={markdownRemarkPlugins}
            rehypePlugins={markdownRehypePlugins}
            components={answerComponents}
          >
            {preprocessMarkdown(answer || SAMPLE_LATEX_PREVIEW)}
          </ReactMarkdown>
        </div>
      </div>
    </>
  ) : (
    <div className="flex-1 min-w-0 flex flex-col">
      <textarea
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        aria-label="作答区"
        placeholder="请在此作答"
        className="flex-1 w-full p-4 resize-none outline-none bg-transparent text-[var(--text-primary)] text-base leading-[1.8]"
      />
    </div>
  );

  return (
    <div className="min-h-screen bg-[var(--bg-base)] px-6 py-8 text-[var(--text-primary)]" data-theme="student-day">
      <div className="mx-auto flex max-w-5xl flex-col gap-5">
        <div>
          <h1 className="text-xl font-black">答题页左右布局预览</h1>
          <p className="mt-1 text-sm text-[var(--text-tertiary)]">界面确认页（仅预览，不影响现有答题页）</p>
        </div>

        {/* 样例选择 */}
        <div className="flex flex-wrap gap-2">
          {SAMPLES.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => switchSample(s.id)}
              className={`h-9 px-3 rounded-lg text-sm border transition-colors ${
                s.id === sampleId
                  ? 'border-[var(--brand-500)] bg-[var(--brand-100)] text-[var(--brand-500)] font-medium'
                  : 'border-[var(--bg-subtle)] bg-[var(--learn-card-bg)] text-[var(--text-secondary)] hover:border-[var(--brand-500)]/40'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* 布局切换 + 当前判定 */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg border border-[var(--bg-subtle)] bg-[var(--learn-card-bg)]">
            {([
              ['auto', '自动（按 7 行阈值）'],
              ['vertical', '上下（现状）'],
              ['horizontal', '左右（新）'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setLayoutMode(key)}
                className={`h-8 px-3 rounded-md text-sm transition-colors ${
                  layoutMode === key
                    ? 'bg-[var(--brand-500)] text-white font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-base)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <span data-testid="layout-verdict" className="text-sm text-[var(--text-secondary)]">
            题干 + 材料约 {sample.approxLines} 行 ·{' '}
            {isLatex ? '理科保持上下 + 输入/预览' : autoHorizontal ? '超过 7 行 → 左右模式' : '7 行以内 → 保持上下'}
            {layoutMode !== 'auto' && '（当前为手动预览模式）'}
          </span>
        </div>

        {/* 答题卡预览（宽度与真实答题卡一致：--learn-card-max-w = 896px） */}
        <div
          className="mx-auto w-full"
          style={{ maxWidth: 'var(--learn-card-max-w)' }}
        >
          <div className="flex items-center justify-between gap-3 pb-3">
            <h1 className="font-bold" style={{ fontSize: 'var(--fs-learn-h1)', lineHeight: '1.75rem', color: 'var(--learn-heading-1)' }}>
              第 1/8 题
              <span className="ml-2 align-middle text-sm font-medium text-[var(--text-tertiary)]">
                （{sample.typeLabel}）
              </span>
            </h1>
          </div>

          <div
            className="h-[600px] flex flex-col rounded-xl overflow-hidden border border-[var(--learn-card-border)] shadow-sm"
            style={{ backgroundColor: 'var(--learn-card-bg)' }}
          >
            {horizontal ? (
              /* 左右模式：左题面（含材料）独立滚动，右作答/选项独立滚动 */
              <div className="flex-1 min-h-0 flex flex-row">
                <div
                  data-testid="preview-stem"
                  className="w-1/2 min-w-0 overflow-y-auto p-4 border-r border-[var(--bg-subtle)]"
                >
                  <StemContent sample={sample} />
                </div>
                <div data-testid="preview-answer" className="w-1/2 min-w-0 flex flex-col overflow-hidden">
                  {answerPane}
                </div>
              </div>
            ) : (
              /* 上下模式：与现有渲染一致 */
              <div className="flex-1 min-h-0 flex flex-col">
                <div
                  data-testid="preview-stem"
                  className={`shrink-0 overflow-y-auto p-4 border-b border-[var(--bg-subtle)] ${
                    isChoice ? 'max-h-[60%]' : isLatex ? 'max-h-[33%]' : 'max-h-[66.67%]'
                  }`}
                >
                  <StemContent sample={sample} />
                </div>
                {!isChoice && (
                  <div className="shrink-0 h-[10px] flex items-center justify-center">
                    <span className="w-10 h-[3px] rounded-full bg-[var(--text-tertiary)] opacity-30" />
                  </div>
                )}
                <div
                  data-testid="preview-answer"
                  className={isChoice || !isLatex ? 'flex-1 min-h-0 flex' : 'flex-[2] min-h-[140px] flex'}
                >
                  {answerPane}
                </div>
              </div>
            )}

            {/* 底部操作栏（横跨整卡，位置与现有组件一致） */}
            <div className="shrink-0 flex items-center justify-between p-3 border-t border-[var(--bg-subtle)]">
              <button
                type="button"
                disabled
                className="flex items-center gap-1 h-10 px-4 rounded-lg border border-[var(--bg-subtle)] text-[var(--text-tertiary)] text-sm opacity-40"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                <span>上一题</span>
              </button>
              <button
                type="button"
                className="w-12 h-12 rounded-full bg-[var(--brand-500)] text-white flex items-center justify-center hover:bg-[var(--brand-600)] transition-all shadow-md"
                title="提交"
                aria-label="提交"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* 规则说明 */}
        <div className="mx-auto w-full text-sm leading-relaxed text-[var(--text-secondary)]" style={{ maxWidth: 'var(--learn-card-max-w)' }}>
          <p className="mb-2 text-xs font-semibold text-[var(--text-tertiary)]">布局规则</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>左右模式仅用于语文 / 英语 / 道法（非理科）：题干 + 材料实际渲染超过 7 行 → 左右模式；7 行以内保持上下布局。</li>
            <li>理科（数学 / 物理 / 化学）保持原来的上下布局 + 「输入 / 预览（草稿）」双栏，不切左右。</li>
            <li>左右模式：左栏固定显示材料、题干、提示按钮与来源；右栏固定显示答题区（选择题为点选区）。两栏各占一半、各自独立滚动。</li>
            <li>底部「上一题 / 提交」栏横跨整张卡片，位置不变。</li>
            <li>仅宽屏启用（卡片宽度足够时），窄屏自动退回上下布局。</li>
            <li>草稿面板：页面级草稿面板展开时卡片会被挤窄——宽度仍足够（≥640px）时保持左右布局、两栏各自滚动；过窄时自动退回上下布局，题面与作答区始终完整可用。</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
