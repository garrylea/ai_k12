import { useState } from 'react';
import { Button, toast } from '@/components/base';
import { recommendFeaturedSet } from '@/services/api';

/**
 * 把一组题推荐给教研员做精选题单（2026-11-28）。
 * idle → sending → done：发送中/已完成都禁用，杜绝重复提交。
 * onClick 内部 stopPropagation —— 本按钮会嵌在可勾选的错题行里，不能触发行选择。
 */
export default function RecommendFeaturedSetButton({
  questionIds,
  disabledReason,
  iconOnly = false,
}: {
  questionIds: number[];
  disabledReason?: string;
  iconOnly?: boolean;
}) {
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');

  async function submit() {
    if (state !== 'idle' || disabledReason) return;
    setState('sending');
    try {
      await recommendFeaturedSet(questionIds);
      setState('done');
      toast('success', '已推荐给教研员');
    } catch (err) {
      setState('idle');
      toast('error', err instanceof Error ? err.message : '推荐失败');
    }
  }

  if (iconOnly) {
    const label =
      disabledReason ??
      (state === 'done' ? '已推荐' : state === 'sending' ? '正在推荐' : '推荐这套题');
    const title =
      disabledReason ??
      (state === 'done'
        ? '已推荐给教研员'
        : state === 'sending'
          ? '正在推荐给教研员'
          : '推荐给教研员');

    return (
      <button
        type="button"
        aria-label={label}
        title={title}
        onClick={(e) => {
          e.stopPropagation();
          void submit();
        }}
        disabled={Boolean(disabledReason) || state !== 'idle'}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--learn-text-tertiary)] transition-colors hover:bg-[var(--brand-100)] hover:text-[var(--brand-500)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-500)]/30 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <svg
          className={state === 'sending' ? 'h-4 w-4 animate-pulse' : 'h-4 w-4'}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <path d="m8.6 10.5 6.8-4" />
          <path d="m8.6 13.5 6.8 4" />
        </svg>
      </button>
    );
  }

  if (disabledReason) {
    return <Button type="button" disabled>{disabledReason}</Button>;
  }

  return (
    <Button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void submit();
      }}
      disabled={state !== 'idle'}
    >
      {state === 'done' ? '已推荐' : '推荐这套题'}
    </Button>
  );
}
