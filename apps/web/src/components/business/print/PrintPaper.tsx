import { forwardRef } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  markdownComponents,
  markdownRehypePlugins,
  markdownRemarkPlugins,
  markdownRemarkPluginsWithBreaks,
  preprocessMarkdown,
} from '@/components/markdown';
import { MaterialBlock } from '@/components/business/answer/MaterialBlock';
import { materialSlots } from '@/components/business/answer/materialPlacement';
import {
  formatPaperQuestionNo,
  formatQuestionSource,
} from '@/utils/questionSource';
import type { RunnerQuestion } from '@/components/business/answer/types';

export interface PrintMeta {
  subject?: string;
  title?: string;
  date?: string;
}

/** 参考答案：`questionId` 对应 RunnerQuestion 的 `n`（专项练习以题目 id 作 n）。 */
export interface PrintAnswer {
  questionId: number;
  answer: string;
  /** 解题思路；库里没有为 null。 */
  approach?: string | null;
  /** 详解；库里没有为 null。 */
  explanation?: string | null;
}

interface PrintPaperProps {
  questions: RunnerQuestion[];
  meta?: PrintMeta;
  /** 勾选「带答案」时传入；null/缺省不印答案页。 */
  answers?: PrintAnswer[] | null;
}

const CHOICE_TYPES = new Set(['choice', 'multi_choice', 'true_false']);

/**
 * Chromium 支持 @page margin box（Safari/Firefox 不支持）。支持时页眉改由 @page 每页重复，
 * 打印时隐藏正文里的 .print-head，避免第 1 页标题位置与其他页不一致。
 */
let marginBoxSupport: boolean | null = null;
function supportsPageMarginBox(): boolean {
  if (marginBoxSupport !== null) return marginBoxSupport;
  marginBoxSupport = false;
  try {
    const style = document.createElement('style');
    style.textContent = '@page { @top-left { content: "x"; } }';
    document.head.appendChild(style);
    const text = style.sheet?.cssRules[0]?.cssText ?? '';
    marginBoxSupport = text.includes('@top-left');
    style.remove();
  } catch {
    // 解析器不支持时保持 false，退回第 1 页正文标题
  }
  return marginBoxSupport;
}

/** 选择题只印选项；填空题留短空白；主观题留长空白；未知题型按中等留白。 */
function answerSpaceClass(type?: string): string | null {
  if (!type) return 'print-answer-blank--medium';
  if (CHOICE_TYPES.has(type)) return null;
  if (type === 'fill_blank') return 'print-answer-blank--short';
  if (
    type === 'short_answer' || type === 'proof' || type === 'calculation'
    || type === 'geometry_synthesis' || type === 'algebra_synthesis'
    || type === 'new_definition' || type === 'circle_synthesis'
  ) {
    return 'print-answer-blank--long';
  }
  return 'print-answer-blank--medium';
}

/** true_false 允许不带 options：作答页会补「对 / 错」，纸面保持一致。 */
function optionsOf(q: RunnerQuestion): Array<{ label: string; text: string }> {
  if (q.options && q.options.length > 0) return q.options;
  if (q.type === 'true_false') {
    return [
      { label: 'A', text: '对' },
      { label: 'B', text: '错' },
    ];
  }
  return [];
}

function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const IMAGE_TOKEN_RE = /!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>/gi;

function countImages(text?: string | null): number {
  return text ? (text.match(IMAGE_TOKEN_RE)?.length ?? 0) : 0;
}

/** 答案页标题：题序 + 来源卷子 + 卷内题号，便于把答案对回题目。 */
function answerLabel(q: RunnerQuestion, index: number): string {
  const source = formatQuestionSource(q.source);
  const paperNo = formatPaperQuestionNo(q.questionNo, q.subNo);
  const origin = [source, paperNo].filter(Boolean).join(' ');
  return origin ? `第${index + 1}题（来源：${origin}）` : `第${index + 1}题`;
}

/** 答案/思路/解析共用同一条 Markdown+LaTeX 管线。 */
function AnswerMarkdown({ text }: { text: string }) {
  return (
    <div className="md-prose">
      <ReactMarkdown
        remarkPlugins={markdownRemarkPlugins}
        rehypePlugins={markdownRehypePlugins}
        components={markdownComponents}
      >
        {preprocessMarkdown(text)}
      </ReactMarkdown>
    </div>
  );
}

export const PrintPaper = forwardRef<HTMLDivElement, PrintPaperProps>(function PrintPaper(
  { questions, meta, answers },
  ref,
) {
  const subject = meta?.subject ?? '';
  const title = meta?.title ?? `${subject}专项 · ${questions.length} 题`;
  const date = meta?.date ?? today();

  // 专项练习的 n 就是题目 id；按 n 对齐答案/思路/解析，缺题按空答案处理。
  const answerByN = new Map((answers ?? []).map((a) => [String(a.questionId), a]));

  let lastUrl: string | null = null;
  let lastText: string | null = null;

  return (
    <div
      ref={ref}
      className={`print-sheet${supportsPageMarginBox() ? ' print-sheet--running-head' : ''}`}
      data-testid="print-sheet"
    >
      {/* 打印时每页重复页眉（纸张上边距，不占正文）；支持 margin box 的浏览器会隐藏正文
          标题，让第 1 页与后续页的页眉位置一致。页脚页码在 print.css 的 @page 里。 */}
      <style>{`@page { @top-left { content: ${JSON.stringify(title)}; } @top-right { content: ${JSON.stringify(date)}; } }`}</style>
      <div className="print-head">
        <span>{title}</span>
        <span>{date}</span>
      </div>

      {questions.map((q, i) => {
        const url = q.materialUrl ?? null;
        const slots = materialSlots(q);
        const showDoc = url !== null && url !== lastUrl;
        // 相邻题材料去重：above/below 共用 lastText，避免同一段材料重复印
        const showAbove = slots.above !== null && slots.above !== lastText;
        const showBelow = slots.below !== null && slots.below !== lastText;
        lastUrl = url;
        lastText = slots.above ?? slots.below;
        const options = optionsOf(q);
        const blank = answerSpaceClass(q.type);
        const source = formatQuestionSource(q.source);
        const paperNo = formatPaperQuestionNo(q.questionNo, q.subNo);
        const multiImage = countImages(q.text) + countImages(q.material) >= 2;
        const imageOptions = options.filter((o) => countImages(o.text) > 0).length >= 2;

        return (
          <section
            className={`print-q${multiImage ? ' print-q--multi-image' : ''}`}
            data-testid="print-question"
            key={q.n}
          >
            {/* 材料位置固定规则：文章（material_url）在题干上方 */}
            {showDoc && (
              <div className="print-material md-prose" data-testid="print-material">
                <MaterialBlock url={url} text={null} variant="print" />
              </div>
            )}

            {/* 题内素材在题干上方（道法小问，materialPosition='before'） */}
            {showAbove && (
              <div className="print-material md-prose" data-testid="print-material-above">
                <MaterialBlock url={null} text={slots.above} variant="print" />
              </div>
            )}

            <div className="print-q-body">
              <span className="print-q-no">{i + 1}.</span>
              <div className="print-q-main md-prose">
                <ReactMarkdown
                  remarkPlugins={markdownRemarkPluginsWithBreaks}
                  rehypePlugins={markdownRehypePlugins}
                  components={markdownComponents}
                >
                  {preprocessMarkdown(q.text)}
                </ReactMarkdown>

                {options.length > 0 && (
                  <ul className={`print-options${imageOptions ? ' print-options--images' : ''}`}>
                    {options.map((o) => (
                      <li className="print-option" key={o.label}>
                        <span className="print-opt-label">{o.label}.</span>
                        <div className="print-opt-text md-prose">
                          <ReactMarkdown
                            remarkPlugins={markdownRemarkPlugins}
                            rehypePlugins={markdownRehypePlugins}
                            components={markdownComponents}
                          >
                            {preprocessMarkdown(o.text)}
                          </ReactMarkdown>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* 题中素材（material_text）在题干下方 */}
            {showBelow && (
              <div className="print-material md-prose" data-testid="print-material-text">
                <MaterialBlock url={null} text={slots.below} variant="print" />
              </div>
            )}

            {/* 题目来源（哪套卷子 + 卷内题号）：小字浅灰，紧跟题干之后、作答空白之前；
                与作答页（QuestionRunner）口径一致 */}
            {source && (
              <p className="print-q-source" data-testid="print-source">
                来源：{source}{paperNo ? ` · ${paperNo}` : ''}
              </p>
            )}

            {blank && (
              <div
                className={`print-answer-blank ${blank}`}
                data-testid="answer-space"
                aria-hidden="true"
              />
            )}
          </section>
        );
      })}

      {/* 参考答案：与题目分页（print.css 里 break-before: page），每题标出题序与来源 */}
      {answers && (
        <section className="print-answers" data-testid="print-answers">
          <h2 className="print-answers-title">参考答案</h2>
          {questions.map((q, i) => {
            const detail = answerByN.get(q.n);
            const answer = (detail?.answer ?? '').trim();
            const approach = detail?.approach?.trim() ?? '';
            const explanation = detail?.explanation?.trim() ?? '';
            return (
              <div className="print-answer" data-testid="print-answer" key={`answer-${q.n}`}>
                <p className="print-answer-label">{answerLabel(q, i)}</p>
                <div className="print-answer-field">
                  <p className="print-answer-field-label">答案</p>
                  {answer ? (
                    <AnswerMarkdown text={answer} />
                  ) : (
                    <p className="print-answer-empty">（暂无答案）</p>
                  )}
                </div>
                {approach && (
                  <div className="print-answer-field">
                    <p className="print-answer-field-label">思路</p>
                    <AnswerMarkdown text={approach} />
                  </div>
                )}
                {explanation && (
                  <div className="print-answer-field">
                    <p className="print-answer-field-label">解析</p>
                    <AnswerMarkdown text={explanation} />
                  </div>
                )}
                {answer && !approach && !explanation && (
                  <p className="print-answer-empty">（暂无思路与解析）</p>
                )}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
});
