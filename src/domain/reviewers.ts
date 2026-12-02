// 問題引擎第二步：六種 AI 審查角色。同一個模型，換不同的審查角度（提示詞），一次呼叫就能讓多個角色一起審。
export type ReviewerId = 'domain_expert' | 'experimentalist' | 'data_analyst' | 'critic' | 'industry' | 'grant_reviewer';

export interface Reviewer {
  id: ReviewerId;
  label: string;
  icon: string;
  /** 給 AI 的審查角度 */
  lens: string;
}

export const REVIEWERS: Reviewer[] = [
  { id: 'domain_expert', label: '領域專家', icon: '🎓', lens: '這個問題在領域裡是否問對了：機制是否合理、用詞與定義是否精確、是否漏掉重要的既有知識或關鍵變數' },
  { id: 'experimentalist', label: '實驗研究員', icon: '🧪', lens: '能不能用實驗回答：需要的反應器或設備、操作條件、對照組、量測項目與頻率，實驗上是否可行' },
  { id: 'data_analyst', label: '數據分析師', icon: '📊', lens: '數據面：需要哪些變數與資料量、資料從哪裡來、要用什麼統計或模型、可能的偏差與過度擬合' },
  { id: 'critic', label: '批判性審查員', icon: '🔍', lens: '挑毛病：隱含的假設、證據強度是否足夠、可能的反例或相反證據、是否過度推論' },
  { id: 'industry', label: '產業分析師', icon: '🏭', lens: '實際應用：在實場（例如污水廠、沼氣廠）用不用得上、成本、規模化、維護與法規限制' },
  { id: 'grant_reviewer', label: '計畫審查委員', icon: '📝', lens: '當成研究計畫來審：新穎性、重要性、可行性、預期成果能不能具體衡量' },
];

export const REVIEWER_BY_ID = Object.fromEntries(REVIEWERS.map((r) => [r.id, r])) as Record<ReviewerId, Reviewer>;
export const REVIEWER_IDS = REVIEWERS.map((r) => r.id);
