import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles.css';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { applySourceSettings } from './sources/settings';

registerSW({ immediate: true });
applySourceSettings();

// 要求瀏覽器持久保存 IndexedDB（避免 Safari 自動清除）
navigator.storage?.persist?.().catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
