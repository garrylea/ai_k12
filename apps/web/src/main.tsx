import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/global.css';
import './styles/print.css';
import { installScreenshotKeyGuard } from './screenshot/keyGuard';
import { installMarkdownCopyHandler } from './components/markdown-copy';

installScreenshotKeyGuard();
installMarkdownCopyHandler();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
