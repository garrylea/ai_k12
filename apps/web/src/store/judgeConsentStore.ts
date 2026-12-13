import { create } from 'zustand';
import { getJudgeMode, setJudgeConsent } from '@/services/api';
import type { JudgeConsentChoice } from '@/services/api';

interface JudgeConsentState {
  open: boolean;
  resolving: boolean;
  error: string | null;
  resolve: (() => void) | null;
  ensure: (subjectId: number) => Promise<void>;
  choose: (consent: JudgeConsentChoice) => Promise<void>;
  /** 写入失败后的逃生口：不持久化同意，本轮按自评继续。 */
  skip: () => void;
}

/**
 * 共享 in-flight promise：防重入（双击开始按钮 / StrictMode 双跑）。
 *
 * 必须在 `ensure` 第一次调用时**同步**赋值 —— 不能等 `getJudgeMode` 返回才赋值：
 * 否则并发调用会各自发一次请求、并互相覆盖 `resolve`，先来的那个 await 永远不 settle。
 */
let pending: Promise<void> | null = null;

export const useJudgeConsentStore = create<JudgeConsentState>((set, get) => ({
  open: false,
  resolving: false,
  error: null,
  resolve: null,

  /** 开始专项/考试前调用：需要同意时弹窗并等待选择；查询失败按自评放行。 */
  ensure: (subjectId) => {
    if (pending) return pending;
    pending = (async () => {
      try {
        const status = await getJudgeMode(subjectId);
        if (!status.needsConsent) return;
        set({ open: true, error: null });
        await new Promise<void>((resolve) => set({ resolve }));
      } catch {
        // 失败安全：不弹窗、不阻塞；服务端按自评处理
      } finally {
        pending = null;
      }
    })();
    return pending;
  },

  choose: async (consent) => {
    const { resolve } = get();
    set({ resolving: true, error: null });
    try {
      await setJudgeConsent(consent);
      set({ open: false, resolving: false, resolve: null });
      resolve?.();
    } catch {
      set({ resolving: false, error: '保存失败，请重试' });
    }
  },

  skip: () => {
    const { resolve } = get();
    set({ open: false, resolving: false, error: null, resolve: null });
    resolve?.();
  },
}));
