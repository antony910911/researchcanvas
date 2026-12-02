// 各任務的提示詞。所有任務都要求只輸出 JSON，並由 validate.ts 驗證；證據引文再由證據閘門逐字比對。
import { PURPOSES } from '../domain/purposes';
import type { AITask, AnswerInput, ClassifyInput, ExtractKeywordsInput, JudgeInput } from './types';

export interface Prompt {
  system: string;
  user: string;
}

const COMMON = `你是嚴謹的學術研究助理。只輸出一個 JSON 物件，不要任何其他文字或 Markdown。
絕對不可以虛構文獻、數據、頁碼或引文。不知道就說不知道。`;

const passagesBlock = (ps: { chunkId: string; section: string; text: string }[]) =>
  ps.map((p, i) => `[段落 ${i + 1}] chunkId=${p.chunkId} 章節=${p.section}\n${p.text}`).join('\n\n');

export function buildPrompt(task: AITask, input: unknown): Prompt {
  switch (task) {
    case 'extract_keywords': {
      const { text } = input as ExtractKeywordsInput;
      return {
        system: COMMON,
        user: `把以下研究問題（可能是中文）轉成英文學術資料庫（PubMed / Europe PMC）檢索用的關鍵字。
問題：${text}

輸出格式：
{"concepts": [英文核心概念，2-6 個，最重要的在前],
 "synonyms": [英文同義詞或常見縮寫],
 "mesh": [適用的 MeSH 詞，沒有就空陣列],
 "booleanQuery": "PubMed 語法：每個概念與其同義詞用 OR 包成一組，組與組用 AND 連接，片語加雙引號；最多 3 組，避免過窄"}`,
      };
    }
    case 'classify_purpose': {
      const { question } = input as ClassifyInput;
      const defs = PURPOSES.map((p) => `- ${p.id}（${p.label}）：${p.hint}。${p.read}。完成標準：${p.done}`).join('\n');
      return {
        system: COMMON,
        user: `判斷這個研究問題屬於哪些閱讀目的（可多選，至少一個）：
${defs}

問題：${question}

輸出格式：{"purposes": ["map"|"method"|"number"|"gap", ...], "rationale": "一句繁體中文理由"}`,
      };
    }
    case 'answer_question': {
      const a = input as AnswerInput;
      return {
        system: COMMON,
        user: `只根據下列段落回答研究問題。段落來自使用者文獻池，是唯一可用的證據。
研究問題：${a.question}
研究目的：${a.purposes.join(', ') || '未指定'}

${passagesBlock(a.passages)}

規則：
1. evidence 的 quote 必須是從段落中「逐字複製」的連續文字（一到兩句，不可改寫、翻譯或刪節），chunkId 必須是上面列出的。
2. 每項 claim 用繁體中文寫，kind 依來源區分：
   - "fact"：原文直接陳述的觀察或數據（通常在 results / methods）
   - "author_interpretation"：作者在討論或限制中的詮釋、推測
   - "ai_inference"：你綜合多段落做出的推論，原文沒有直接說
3. 每項 fact 與 author_interpretation 至少要有一個 evidenceRefs（evidence 陣列的索引，從 0 開始）。
4. 段落不足以回答時，claims 只放一項 ai_inference 說明證據不足，evidence 可為空陣列。不可用段落以外的知識補充。
5. 數值放進 measurements：value 為數字，unit、baseline（比較基準）、conditions（實驗條件）原文沒寫就填 null，不可猜。
6. relation：支持問題的答案用 "supports"，相反結果用 "refutes"，背景資訊用 "context"。

輸出格式：
{"claims": [{"text": "...", "kind": "fact"|"author_interpretation"|"ai_inference", "relation": "supports"|"refutes"|"context", "evidenceRefs": [0]}],
 "evidence": [{"chunkId": "...", "quote": "逐字引文"}],
 "measurements": [{"value": 0.4, "unit": null, "baseline": null, "conditions": null, "evidenceRef": 0}],
 "limitations": ["證據的限制，繁體中文"],
 "gaps": ["研究缺口或相反證據，繁體中文"]}`,
      };
    }
    case 'judge_support': {
      const j = input as JudgeInput;
      return {
        system: COMMON,
        user: `判斷下列原文段落是否支持這個主張。主張可能是中文，段落多為英文。
主張：${j.claim}

${passagesBlock(j.passages)}

規則：
- "supports"：段落明確陳述了主張的內容（數值、條件需一致）
- "partial"：段落支持部分內容，但數值、條件、範圍或因果有出入
- "contradicts"：段落與主張相反
- "unrelated"：段落沒有談到主張的內容
- chunkId 與 quote：選最能說明判斷的段落，quote 從該段落「逐字複製」一到兩句；unrelated 時兩者皆為 null
- rationale：一到兩句繁體中文，具體指出一致或不一致之處

輸出格式：{"verdict": "supports"|"partial"|"contradicts"|"unrelated", "chunkId": "..."|null, "quote": "..."|null, "rationale": "..."}`,
      };
    }
  }
}
