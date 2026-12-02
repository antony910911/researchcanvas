import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

interface Toast { text: string; error?: boolean }
const ToastCtx = createContext<(text: string, error?: boolean) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const show = useCallback((text: string, error = false) => {
    setToast({ text, error });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), error ? 6000 : 2800);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast && <div className={'toast' + (toast.error ? ' error' : '')} role="status">{toast.text}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function Dialog({ title, onClose, children, footer }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true">
        <header>
          <h2>{title}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="關閉">✕</button>
        </header>
        <div className="body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

export const MockBadge = ({ title = '模擬資料' }: { title?: string }) => (
  <span className="badge mock" title={title}>MOCK</span>
);

export function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const FOLD_KEY = 'rc.fold';
function readFolds(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}'); } catch { return {}; }
}

/**
 * 可收合的區塊：點標題展開／收起，記住這台裝置上次的狀態。
 * open／onOpenChange 可由外部控制（例如點 [E1] 時自動展開證據）。
 */
export function Fold({ id, title, extra, defaultOpen = false, open: openProp, onOpenChange, children }: {
  id: string; title: ReactNode; extra?: ReactNode; defaultOpen?: boolean;
  open?: boolean; onOpenChange?: (open: boolean) => void; children: ReactNode;
}) {
  const [own, setOwn] = useState(() => readFolds()[id] ?? defaultOpen);
  const open = openProp ?? own;
  const toggle = () => {
    const next = !open;
    setOwn(next);
    onOpenChange?.(next);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify({ ...readFolds(), [id]: next })); } catch { /* ignore */ }
  };
  return (
    <div className={'section fold' + (open ? ' open' : '')}>
      <h3 className="fold-head">
        <button className="fold-toggle" onClick={toggle} aria-expanded={open}>
          <span className="fold-caret" aria-hidden="true">▸</span>
          <span className="grow">{title}</span>
        </button>
        {extra}
      </h3>
      {open && <div className="fold-body">{children}</div>}
    </div>
  );
}
