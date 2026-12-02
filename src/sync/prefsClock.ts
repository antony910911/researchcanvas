// 設定（API 金鑰、模型、文獻資料庫、Grabit）的最後修改時間。設定改了就記一下，同步時用來判斷哪邊較新。
// 這個檔案不能 import 各設定模組（避免循環引用），各設定模組改值時呼叫 touchPrefs()。
import { nextMt, notifyLocalChange } from '../db/db';

const MT = 'rc.prefs.mt';
let applying = false;

export function prefsMt(): number {
  try {
    return Number(localStorage.getItem(MT) ?? 0) || 0;
  } catch {
    return 0;
  }
}

export function setPrefsMt(mt: number) {
  try {
    localStorage.setItem(MT, String(mt));
  } catch {
    /* ignore */
  }
}

/** 使用者改了設定：記下時間並排程同步（套用雲端設定時不算） */
export function touchPrefs() {
  if (applying) return;
  setPrefsMt(nextMt());
  notifyLocalChange();
}

/** 套用雲端設定時呼叫，期間的修改不會被記成本機修改 */
export function applyingPrefs<T>(fn: () => T): T {
  applying = true;
  try {
    return fn();
  } finally {
    applying = false;
  }
}
