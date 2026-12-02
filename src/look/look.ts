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

/** 白板背景（預設深色，像 Mothership） */
export const BOARD_COLORS: Swatch[] = [
  { id: 'ink', label: '深夜', color: '#16181c' },
  { id: 'graphite', label: '石墨', color: '#24272d' },
  { id: 'navy', label: '深藍', color: '#131c2e' },
  { id: 'forest', label: '墨綠', color: '#132219' },
  { id: 'plum', label: '深紫', color: '#1e1a2b' },
  { id: 'chalk', label: '黑板', color: '#2f3b38' },
  { id: 'mist', label: '淺灰', color: '#e7e9ed' },
  { id: 'paper', label: '白紙', color: '#f7f7f4' },
];

export const BOARD_PATTERNS = [
  { id: 'dots', label: '圓點' },
  { id: 'grid', label: '方格' },
  { id: 'lines', label: '橫線' },
  { id: 'none', label: '無' },
] as const;
export type BoardPattern = (typeof BOARD_PATTERNS)[number]['id'];

/** 便利貼顏色：飽和色塊，白字 */
export const NOTE_COLORS: Swatch[] = [
  { id: 'blue', label: '藍', color: '#2b5fae' },
  { id: 'green', label: '綠', color: '#1f7a3d' },
  { id: 'mustard', label: '芥末', color: '#8f7d1c' },
  { id: 'red', label: '紅', color: '#a3322a' },
  { id: 'orange', label: '橘', color: '#b0541c' },
  { id: 'purple', label: '紫', color: '#5b4f99' },
  { id: 'teal', label: '藍綠', color: '#22667a' },
  { id: 'berry', label: '莓', color: '#8e2f5c' },
  { id: 'slate', label: '石板', color: '#3a3e47' },
  { id: 'paper', label: '白', color: '#eef0f3' },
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
  /** 設定格式版本 */
  v?: number;
}

export const DEFAULT_LOOK: Look = {
  font: 'jhenghei',
  scale: 1,
  boardColor: '#16181c',
  boardPattern: 'dots',
  noteColor: 'rainbow',
  tilt: false,
};

// v2：改成深色飽和風格，舊的淺色白板設定不沿用（字型、字級保留）
const KEY = 'rc.look';
const OLD_KEYS = ['boardColor', 'noteColor', 'tilt'];
let current: Look = load();
const listeners = new Set<() => void>();

function load(): Look {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (saved.v !== 2) for (const k of OLD_KEYS) delete saved[k];
    return { ...DEFAULT_LOOK, ...saved, v: 2 };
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
  // 白色不放進輪流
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
  root.setProperty('--board-ink', dark ? 'rgba(255,255,255,.14)' : 'rgba(30,34,42,.16)');
  root.setProperty('--board-hint', dark ? 'rgba(255,255,255,.72)' : '#4b515c');
  document.documentElement.dataset.board = dark ? 'dark' : 'light';
}
