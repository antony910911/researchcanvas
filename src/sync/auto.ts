// 自動同步：開啟時、恢復連線時、回到前景時、本機修改後幾秒、以及每分鐘一次
import { useSyncExternalStore } from 'react';
import { setLocalChangeListener } from '../db/db';
import { lastSyncAt, syncNow } from './engine';
import { getSyncSettings } from './settings';

export type SyncState =
  | { kind: 'off' }
  | { kind: 'idle'; at: number | null; skipped?: string[] }
  | { kind: 'syncing' }
  | { kind: 'pending'; at: number | null }
  | { kind: 'offline'; at: number | null }
  | { kind: 'error'; message: string; at: number | null };

let state: SyncState = { kind: 'off' };
const listeners = new Set<() => void>();
const set = (s: SyncState) => {
  state = s;
  listeners.forEach((l) => l());
};
const lastAt = () => ('at' in state ? state.at : null);

export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
}

const enabled = () => {
  const s = getSyncSettings();
  return s.enabled && !!s.token;
};

export async function runSync(): Promise<void> {
  if (!enabled()) {
    set({ kind: 'off' });
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    set({ kind: 'offline', at: lastAt() });
    return;
  }
  set({ kind: 'syncing' });
  try {
    const r = await syncNow();
    set({ kind: 'idle', at: r.at, skipped: r.skipped.length ? r.skipped : undefined });
  } catch (e) {
    set({ kind: 'error', message: (e as Error).message, at: await lastSyncAt() });
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** 本機修改後 4 秒（合併連續修改）再同步 */
function schedule() {
  if (!enabled()) return;
  clearTimeout(timer);
  if (state.kind !== 'syncing') set({ kind: 'pending', at: lastAt() });
  timer = setTimeout(runSync, 4000);
}

let started = false;
export function startAutoSync() {
  if (started) return;
  started = true;
  setLocalChangeListener(schedule);
  lastSyncAt().then((at) => enabled() && set({ kind: 'idle', at }));
  runSync();
  window.addEventListener('online', runSync);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && runSync());
  setInterval(() => document.visibilityState === 'visible' && runSync(), 60_000);
}

/** 設定變更後呼叫 */
export function syncSettingsChanged() {
  if (enabled()) runSync();
  else set({ kind: 'off' });
}
