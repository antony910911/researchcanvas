// 外觀設定（字型、字級、白板背景、便利貼預設顏色）：存在這台裝置
import { useSyncExternalStore } from 'react';

export interface FontDef {
  id: string;
  label: string;
  stack: string;
  /** 需要從 Google Fonts 載入的字型（離線時會改用備援字型） */
  google?: string;
  note?: string;
}

const CJK_FALLBACK = "'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', 'Heiti TC', sans-serif";

export const FONTS: FontDef[] = [
  {
    id: 'jhenghei',
    label: '微軟正黑體',
    stack: `'Microsoft JhengHei', '微軟正黑體', 'Segoe UI', ${CJK_FALLBACK}`,
    note: 'Windows 內建；iPad／Mac 沒有這套字，會自動改用蘋方',
  },
  { id: 'system', label: '系統字型（蘋方／Segoe）', stack: `-apple-system, BlinkMacSystemFont, 'Segoe UI', ${CJK_FALLBACK}` },
  { id: 'huninn', label: '粉圓體（圓潤可愛）', stack: `'Huninn', ${CJK_FALLBACK}`, google: 'Huninn', note: '需要網路下載一次' },
  { id: 'noto', label: '思源黑體', stack: `'Noto Sans TC', ${CJK_FALLBACK}`, google: 'Noto+Sans+TC:wght@400;500;700', note: '需要網路下載一次' },
  { id: 'wenkai', label: '霞鶩文楷（手寫感）', stack: `'LXGW WenKai TC', ${CJK_FALLBACK}`, google: 'LXGW+WenKai+TC:wght@400;700', note: '需要網路下載一次' },
];

export interface Swatch {
  id: string;
  label: string;
  color: string;
}

/** 白板背景 */
export const BOARD_COLORS: Swatch[] = [
  { id: 'cream', label: '奶油', color: '#fbf6ee' },
  { id: 'sky', label: '天空', color: '#eaf4ff' },
  { id: 'mint', label: '薄荷', color: '#e8f8ef' },
  { id: 'sakura', label: '櫻花', color: '#fff0f4' },
  { id: 'lavender', label: '薰衣草', color: '#f2eeff' },
  { id: 'lemon', label: '檸檬', color: '#fffbe3' },
  { id: 'paper', label: '白紙', color: '#ffffff' },
  { id: 'chalk', label: '黑板', color: '#2f3b38' },
  { id: 'night', label: '夜空', color: '#272a3f' },
];

export const BOARD_PATTERNS = [
  { id: 'dots', label: '圓點' },
  { id: 'grid', label: '方格' },
  { id: 'lines', label: '橫線' },
  { id: 'none', label: '無' },
] as const;
export type BoardPattern = (typeof BOARD_PATTERNS)[number]['id'];

/** 便利貼顏色 */
export const NOTE_COLORS: Swatch[] = [
  { id: 'lemon', label: '檸檬黃', color: '#fff1a8' },
  { id: 'peach', label: '蜜桃', color: '#ffd8c7' },
  { id: 'sakura', label: '櫻花', color: '#ffd3e2' },
  { id: 'lavender', label: '薰衣草', color: '#e4dcff' },
  { id: 'sky', label: '天空', color: '#cfe5ff' },
  { id: 'mint', label: '薄荷', color: '#c8f1dc' },
  { id: 'lime', label: '萊姆', color: '#e5f4b4' },
  { id: 'cream', label: '奶油白', color: '#fffdf6' },
];

export interface Look {
  font: string;
  /** 字級倍率 */
  scale: number;
  boardColor: string;
  boardPattern: BoardPattern;
  /** 新便利貼的顏色；'rainbow' = 輪流使用調色盤 */
  noteColor: string;
  /** 便利貼微微傾斜，像真的貼在白板上 */
  tilt: boolean;
}

export const DEFAULT_LOOK: Look = {
  font: 'jhenghei',
  scale: 1,
  boardColor: '#fbf6ee',
  boardPattern: 'dots',
  noteColor: 'rainbow',
  tilt: true,
};

const KEY = 'rc.look';
let current: Look = load();
const listeners = new Set<() => void>();

function load(): Look {
  try {
    return { ...DEFAULT_LOOK, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULT_LOOK;
  }
}

export const getLook = () => current;

export function setLook(patch: Partial<Look>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* ignore */
  }
  applyLook();
  listeners.forEach((l) => l());
}

export function useLook(): Look {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
}

/** 相對亮度（WCAG），用來決定深色背景上的文字顏色 */
export function luminance(hex: string): number {
  const m = hex.replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return 1;
  const [r, g, b] = m.slice(1).map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const isDark = (hex: string) => luminance(hex) < 0.18;

/** 依 id 決定新便利貼顏色（彩虹模式輪流） */
let rainbow = 0;
export function nextNoteColor(): string {
  const c = current.noteColor;
  if (c !== 'rainbow') return c;
  return NOTE_COLORS[rainbow++ % (NOTE_COLORS.length - 1)].color;
}

const loadedFonts = new Set<string>();
function ensureGoogleFont(font: FontDef) {
  if (!font.google || loadedFonts.has(font.id) || typeof document === 'undefined') return;
  loadedFonts.add(font.id);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${font.google}&display=swap`;
  document.head.appendChild(link);
}

export function applyLook() {
  if (typeof document === 'undefined') return;
  const font = FONTS.find((f) => f.id === current.font) ?? FONTS[0];
  ensureGoogleFont(font);
  const root = document.documentElement.style;
  root.setProperty('--font', font.stack);
  root.setProperty('--fs', String(current.scale));
  root.setProperty('--board', current.boardColor);
  const dark = isDark(current.boardColor);
  root.setProperty('--board-ink', dark ? 'rgba(255,255,255,.22)' : 'rgba(80,60,40,.16)');
  root.setProperty('--board-hint', dark ? 'rgba(255,255,255,.75)' : 'var(--text-3)');
  document.documentElement.dataset.board = dark ? 'dark' : 'light';
}
