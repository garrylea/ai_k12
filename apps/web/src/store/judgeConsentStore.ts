import { create } from 'zustand';
import { getJudgeMode } from '@/services/api';
import type { JudgeConsentChoice } from '@/services/api';

interface JudgeConsentState {
  open: boolean;
  /**
   * 本轮会话的选择。**不落库、不跨会话复用**：开始入口在 ensure 前 reset，
   * 作答页刷新后 store 为空会重新询问。
   */
  consent: JudgeConsentChoice | null;
  resolve: (() => void) | null;
  ensure: (subjectId: number) => Promise<void>;
  choose: (consent: JudgeConsentChoice) => void;
  /** 关闭弹窗并按「不允许」继续本轮（保留给宿主/测试的逃生口）。 */
  skip: () => void;
  /** 新一轮开始前清空选择（并由下一次 ensure 重新查询判题模式）。 */
  reset: () => void;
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
  consent: null,
  resolve: null,

  /** 开始专项/考试/作答页挂载时调用：需要同意时弹窗并等待选择；查询失败按自评放行。 */
  ensure: (subjectId) => {
    if (get().consent) return Promise.resolve();
    if (pending) return pending;
    pending = (async () => {
      try {
        const status = await getJudgeMode(subjectId);
        if (!status.needsConsent) return;
        set({ open: true });
        await new Promise<void>((resolve) => set({ resolve }));
        // 用户可能趁弹窗启动本地模型：选择后后台强制重探一次，不阻塞进入考试
        // （探测超时可达数百毫秒，等它会让点击「开始/放弃并开始新测试」后多顿一下）。
        void getJudgeMode(subjectId, { forceProbe: true }).catch(() => undefined);
      } catch {
        // 失败安全：不弹窗、不阻塞；服务端按自评处理
      } finally {
        pending = null;
      }
    })();
    return pending;
  },

  choose: (consent) => {
    const { resolve } = get();
    set({ consent, open: false, resolve: null });
    resolve?.();
  },

  skip: () => {
    const { resolve } = get();
    set({ consent: 'denied', open: false, resolve: null });
    resolve?.();
  },

  reset: () => set({ open: false, consent: null, resolve: null }),
}));