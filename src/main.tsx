import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles.css';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { applySourceSettings } from './sources/settings';
import { applyLook } from './look/look';

// 有新版本時自動更新（autoUpdate 會在新版裝好後重新載入頁面）。
// 開著不關的分頁也要定期檢查，否則要關掉重開才拿得到新版。
registerSW({
  immediate: true,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    setInterval(check, 30 * 60 * 1000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
  },
});
applySourceSettings();
applyLook();

// 要求瀏覽器持久保存 IndexedDB（避免 Safari 自動清除）
navigator.storage?.persist?.().catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
