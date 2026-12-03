import type { ExploreStatus } from '../domain/types';

/** 探索狀態：不強迫每個問題都要有答案 */
export const EXPLORE: Record<ExploreStatus, { label: string; icon: string; cls: string; desc: string }> = {
  open: { label: '尚未探索', icon: '○', cls: '', desc: '還沒開始找答案' },
  confirmed: { label: '已確認', icon: '✓', cls: 'ok', desc: '證據夠了，答案可以用' },
  insufficient: { label: '證據不足', icon: '!', cls: 'bad', desc: '找過了，但文獻不夠回答' },
  to_verify: { label: '待驗證', icon: '?', cls: 'warn', desc: '有初步答案或假說，需要實驗或更多文獻驗證' },
  dropped: { label: '不值得繼續', icon: '–', cls: '', desc: '先停在這裡，不再往下追' },
};
export const EXPLORE_ORDER: ExploreStatus[] = ['open', 'confirmed', 'insufficient', 'to_verify', 'dropped'];

/** AI 提出的便利貼是怎麼來的 */
export const ORIGIN_LABEL = { ai_first_round: '第一輪問題', ai_follow_up: '追問', ai_review: '審查建議', ai_auto: '自動研究的追問', ai_synthesis: '知識收斂的未解問題' } as const;
