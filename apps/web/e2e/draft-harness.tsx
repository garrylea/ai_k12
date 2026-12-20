/* eslint-disable react-refresh/only-export-components -- 浏览器测试夹具入口，不是热更新页面组件 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DraftWhiteboard } from '../src/components/business/DraftWhiteboard';
import { clearDraft, getDraftImages } from '../src/components/business/draft-store';
import { imageBounds } from '../src/components/business/draft-image-geometry';
import { rotateHandleFor } from '../src/components/business/draft-rotate-handle';
import '../src/styles/global.css';

const QUESTION_ID = 'e2e-draft';

function resetDraft() {
  clearDraft(QUESTION_ID);
}

function Harness() {
  const [version, setVersion] = useState(0);
  const reset = () => {
    resetDraft();
    setVersion((v) => v + 1);
  };
  return (
    <div data-theme="student-day" style={{ width: 1500, height: 1000, padding: 16 }}>
      <button id="reset" type="button" onClick={reset} style={{ marginBottom: 8 }}>
        reset
      </button>
      <div style={{ width: 1460, height: 920 }}>
        <DraftWhiteboard key={version} questionId={QUESTION_ID} scrollMode="scroll-y" />
      </div>
    </div>
  );
}

resetDraft();
declare global {
  interface Window {
    __draftImages: () => ReturnType<typeof getDraftImages>;
    __draftRotateHandle: () => { x: number; y: number } | null;
  }
}
window.__draftImages = () => getDraftImages(QUESTION_ID);
window.__draftRotateHandle = () => {
  const im = getDraftImages(QUESTION_ID)[0];
  const canvas = document.querySelector('canvas');
  if (!im || !canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const handle = rotateHandleFor(imageBounds(im), { w: canvas.clientWidth, h: 1e9 });
  return { x: rect.left + handle.x, y: rect.top + handle.y };
};

createRoot(document.getElementById('root')!).render(<Harness />);
