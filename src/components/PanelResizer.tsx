// 拖曳調整文獻池／證據面板的寬度；寬度記在這台裝置，雙擊把手恢復預設
import { useRef, useState } from 'react';

export const PANEL_MIN = 240;
const KEY = (side: 'left' | 'right') => `rc.panelW.${side}`;

export function readPanelWidth(side: 'left' | 'right'): number | null {
  try {
    const v = Number(localStorage.getItem(KEY(side)));
    return Number.isFinite(v) && v >= PANEL_MIN ? v : null;
  } catch {
    return null;
  }
}

/** 寬度上限：至少留 360px 給白板 */
export const clampPanel = (w: number, mainWidth: number, other: number) => Math.round(Math.max(PANEL_MIN, Math.min(w, mainWidth - other - 360, 1000)));

export default function PanelResizer({ side, onChange }: { side: 'left' | 'right'; onChange: (w: number | null) => void }) {
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const down = (e: React.PointerEvent) => {
    const main = ref.current?.parentElement;
    if (!main) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    document.body.classList.add('resizing');
    const rect = main.getBoundingClientRect();
    const otherVar = getComputedStyle(main).getPropertyValue(side === 'left' ? '--right' : '--left');
    const other = parseFloat(otherVar) || 0;
    let last: number | null = null;
    const move = (ev: PointerEvent) => {
      const raw = side === 'left' ? ev.clientX - rect.left : rect.right - ev.clientX;
      last = clampPanel(raw, rect.width, other);
      onChange(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragging(false);
      document.body.classList.remove('resizing');
      try {
        if (last) localStorage.setItem(KEY(side), String(last));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const reset = () => {
    try {
      localStorage.removeItem(KEY(side));
    } catch {
      /* ignore */
    }
    onChange(null);
  };

  return (
    <div ref={ref} className={`resizer ${side}` + (dragging ? ' dragging' : '')} onPointerDown={down} onDoubleClick={reset}
      role="separator" aria-orientation="vertical" aria-label={side === 'left' ? '調整文獻池寬度' : '調整證據面板寬度'}
      title="拖曳調整寬度；雙擊恢復預設" />
  );
}
