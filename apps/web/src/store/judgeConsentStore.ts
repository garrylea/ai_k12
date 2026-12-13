import { create } from 'zustand';
import { getJudgeMode, setJudgeConsent } from '@/services/api';

interface JudgeConsentState {
  subjectId: number | null;
  open: boolean;
  resolving: boolean;
  error: string | null;
  resolve: (() => void) | null;
  ensure: (subjectId: number) => Promise<void>;
  choose: (consent: 'allowed' | 'denied') => Promise<void>;
}

export const useJudgeConsentStore = create<JudgeConsentState>((set, get) => ({
  subjectId: null, open: false, resolving: false, error: null, resolve: null,

  /** 开始专项/考试前调用：需要同意时弹窗并等待选择；查询失败按自评放行。 */
  ensure: async (subjectId) => {
    try {
      const status = await getJudgeMode(subjectId);
      if (!status.needsConsent) return;
      set({ subjectId, open: true, error: null });
      await new Promise<void>((resolve) => set({ resolve }));
    } catch {
      // 失败安全：不弹窗、不阻塞；服务端按自评处理
    }
  },

  choose: async (consent) => {
    const { resolve } = get();
    set({ resolving: true, error: null });
    try {
      await setJudgeConsent(consent);
      set({ open: false, resolving: false, subjectId: null, resolve: null });
      resolve?.();
    } catch {
      set({ resolving: false, error: '保存失败，请重试' });
    }
  },
}));