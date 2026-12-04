import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  MarkdownImg, markdownComponents, markdownRemarkPluginsWithBreaks,
  draftMarkdownRehypePlugins, preprocessMarkdown,
} from '../markdown';
import type { DraftText } from './draft-store';
import { DEFAULT_TEXT_WIDTH } from './draft-text';

const draftTextComponents = {
  ...markdownComponents,
  // node 是 react-markdown 注入的 HAST 节点，不是合法 DOM 属性；解构丢弃，避免透传触发警告
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  img: ({ node: _node, ...rest }: { node?: unknown; src?: string; alt?: string }) => (
    <MarkdownImg {...rest} zoomable={false} />
  ),
};

/** 只依赖 source：拖动文本时父级频繁重渲染，memo 让 Markdown/KaTeX 不跟着重解析 */
const TextBody = memo(function TextBody({ source }: { source: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={markdownRemarkPluginsWithBreaks}
      rehypePlugins={draftMarkdownRehypePlugins}
      components={draftTextComponents}
    >
      {preprocessMarkdown(source)}
    </ReactMarkdown>
  );
});

export function DraftTextLayer({
  texts, hiddenId, onEl,
}: {
  texts: DraftText[];
  hiddenId: string | null;
  onEl: (id: string, el: HTMLDivElement | null) => void;
}) {
  return (
    <div className="absolute inset-0" style={{ pointerEvents: 'none' }}>
      {texts.map((t) => (
        <div
          key={t.id}
          data-draft-text-id={t.id}
          ref={(el) => onEl(t.id, el)}
          className="absolute md-prose"
          style={{
            left: t.x,
            top: t.y,
            width: 'max-content',
            maxWidth: DEFAULT_TEXT_WIDTH,
            color: 'var(--text-primary)',
            fontSize: 14,
            lineHeight: 1.6,
            wordBreak: 'break-word',
            pointerEvents: 'none',
            userSelect: 'none',
            visibility: hiddenId === t.id ? 'hidden' : undefined,
          }}
        >
          <TextBody source={t.source} />
        </div>
      ))}
    </div>
  );
}
