import { useEffect, useState } from 'react';
import { getTutorModelOptions } from '@/services/api';

/**
 * 打开 AI 讲一讲 / 辅线答疑 / 做题答疑时探测本地模型是否可用
 * （GET /api/ai/tutor/model-options → 后端复用 LocalModelProbe，不调推理）。
 */
export function useTutorModelAvailability() {
  const [state, setState] = useState<{ loading: boolean; localAvailable: boolean }>({
    loading: true,
    localAvailable: false,
  });
  useEffect(() => {
    let cancelled = false;
    getTutorModelOptions()
      .then((opt) => {
        if (!cancelled) setState({ loading: false, localAvailable: !!opt?.localAvailable });
      })
      .catch(() => {
        if (!cancelled) setState({ loading: false, localAvailable: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}
