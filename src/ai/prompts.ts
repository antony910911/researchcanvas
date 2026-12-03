// 各任務的提示詞。所有任務都要求只輸出 JSON，並由 validate.ts 驗證；證據引文再由證據閘門逐字比對。
import { PURPOSES } from '../domain/purposes';
import type { AITask, AnswerInput, ClassifyInput, ExtractKeywordsInput, FollowUpInput, JudgeInput, ProposeInput, ReviewInput, JudgeClaimsInput, SynthesizeInput } from './types';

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
    case 'synthesize': {
      const s = input as SynthesizeInput;
      const STATUS = { ok: '證據已比對', needs_check: '待查核', insufficient_evidence: '證據不足' } as const;
      const SUP = { supports: '原文支持', partial: '原文部分支持', contradicts: '原文相反', unrelated: '原文沒談到' } as const;
      const notes = s.notes
        .map((n) => {
          const claims = n.claims
            .map((c) => `  - 結論 ${c.index}［${STATUS[c.status]}${c.support ? '・' + SUP[c.support] : ''}${c.relation === 'refutes' ? '・反駁' : ''}］${c.text}${c.quotes.length ? `\n    原文：${c.quotes.map((q) => `「${q}」`).join(' ')}` : ''}`)
            .join('\n');
          return `【便利貼 ${n.index}】${n.question}${n.userNotes ? `\n  使用者筆記：${n.userNotes}` : ''}\n${claims || '  （還沒有答案）'}${n.gaps.length ? `\n  答案指出的缺口：${n.gaps.join('；')}` : ''}`;
        })
        .join('\n\n');
      return {
        system: COMMON,
        user: `你是研究顧問。使用者在白板上累積了很多研究問題與附出處的結論，請幫他「收斂」：整理出現在能確定什麼、哪裡互相矛盾、還不知道什麼，並提出值得驗證的假說。
研究主題：${s.topic || '未填'}

${notes}

產生四種卡片（全部用繁體中文）：
- "knowledge" 知識卡：綜合多張便利貼後「目前可以確定什麼」。只能根據列出的結論，不可加入結論沒寫的事實或數字；證據待查核或不足時要在內文說明。
- "conflict" 矛盾卡：哪些結論互相衝突或條件不同而結果不同。至少引用兩個結論，說明差異可能來自什麼（條件、方法、樣本）。
- "hypothesis" 假說卡：根據知識卡提出一個可以驗證的新觀點，內文說明要怎麼驗證。必須明白寫出這是假說。
- "gap" 未解問題卡：還沒有答案、證據不足、或答案指出的缺口。標題寫成一個問題。

規則：
1. 每張卡片：title 一句話（20 字內）；body 兩到四句。
2. sources 列出依據：note 是便利貼編號，claims 是該便利貼的結論編號。knowledge 與 conflict 一定要有結論；hypothesis 與 gap 至少要有便利貼。不可編造編號。
3. 重複的內容合併成一張，不要每張便利貼各寫一張。總共最多 12 張，以有用為主。
4. duplicates：問的是同一件事的便利貼編號（每組至少兩個），沒有就空陣列。

輸出格式：{"cards": [{"kind": "knowledge"|"conflict"|"hypothesis"|"gap", "title": "...", "body": "...", "sources": [{"note": 0, "claims": [0, 1]}]}], "duplicates": [[0, 3]]}`,
      };
    }
    case 'judge_claims': {
      const j = input as JudgeClaimsInput;
      const blocks = j.claims
        .map((c) => `【結論 ${c.index}】${c.text}\n${c.passages.map((p, i) => `  [原文 ${i + 1}] ${p.text}`).join('\n')}`)
        .join('\n\n');
      return {
        system: COMMON,
        user: `逐一判斷每個結論是否被「它自己引用的原文」支持。結論多為中文，原文多為英文。只能依據列出的原文，不可用你自己的知識補充。

${blocks}

判斷標準：
- "supports"：原文明確陳述了結論的內容；結論裡的數值、單位、實驗條件、因果方向都要與原文一致
- "partial"：原文只支持一部分，或數值、條件、範圍、因果、統計顯著性有出入（例如原文說無顯著差異，結論卻說有提升）
- "contradicts"：原文與結論相反
- "unrelated"：原文沒有談到結論的內容
- rationale：一到兩句繁體中文，具體指出一致或不一致的地方（例如數值不同、原文沒有做統計檢定）

每個結論都要回答，index 與上面的編號相同。
輸出格式：{"judgements": [{"index": 0, "verdict": "supports"|"partial"|"contradicts"|"unrelated", "rationale": "..."}]}`,
      };
    }
    case 'propose_questions': {
      const a = input as ProposeInput;
      const defs = PURPOSES.map((p) => `- ${p.id}（${p.label}）：${p.hint}。完成標準：${p.done}`).join('\n');
      const papers = a.papers.length
        ? a.papers.map((p, i) => `${i + 1}. ${p.title}${p.year ? `（${p.year}）` : ''}${p.snippet ? `：${p.snippet}` : ''}`).join('\n')
        : '（尚未檢索到文獻）';
      return {
        system: COMMON,
        user: `你是研究顧問。使用者剛進入一個研究題目，請幫他提出「第一輪研究問題」，讓他知道應該先弄清楚什麼。
研究主題：${a.topic}
研究目的：${a.aim || '未填'}

初步檢索到的文獻（只用來了解這個領域有哪些子題與用語，不可當作答案）：
${papers}

四種研究目的：
${defs}

規則：
1. 每種目的提出 3 到 4 個問題，共 12 到 16 個。用繁體中文，一個問題一句話，具體、可以拿文獻回答。
2. 問題只是問題：不要在問題裡放答案、數字或結論，也不要假設某個結果已經成立。
3. 專有名詞與縮寫照主題的用法（例如 VFA 是揮發性脂肪酸）。
4. why 用一句話說明這個問題為什麼重要，這是你的推論。
5. 不要和白板上已經有的問題重複：${a.existing.length ? a.existing.join('；') : '（目前沒有）'}

輸出格式：{"questions": [{"purpose": "map"|"method"|"number"|"gap", "text": "問題", "why": "一句理由"}]}`,
      };
    }
    case 'follow_up': {
      const f = input as FollowUpInput;
      const claims = f.claims.map((c) => `- [${c.kind}${c.status !== 'ok' ? '，' + c.status : ''}] ${c.text}`).join('\n') || '（沒有結論）';
      return {
        system: COMMON,
        user: `根據一個研究問題目前的答案，提出 2 到 3 個值得繼續追問的問題，讓研究從廣泛探索逐步收斂到可驗證的具體問題。
研究主題：${f.topic || '未填'}
原本的問題：${f.question}
目前答案的結論（括號內是結論類型與證據狀態）：
${claims}
答案指出的缺口：${f.gaps.join('；') || '（無）'}

規則：
1. 追問要從答案裡「還不清楚、證據不足、互相矛盾或值得深入」的地方出發，比原問題更具體。
2. 用繁體中文，一個問題一句話，不要在問題裡放答案。
3. purpose 選最符合的研究目的：map（建立地圖）、method（找方法）、number（找數字）、gap（找缺口）。
4. why 用一句話說明從答案的哪一點想到這個追問。
5. 不要和這些已有的問題重複：${f.existing.join('；') || '（無）'}
${f.avoid?.length ? `6. 使用者看過下面這些建議，想換一批：請從不同的角度提出新的追問，不要換句話說重複它們：${f.avoid.join('；')}\n` : ''}
輸出格式：{"questions": [{"purpose": "map"|"method"|"number"|"gap", "text": "追問", "why": "一句理由"}]}`,
      };
    }
    case 'review_question': {
      const r = input as ReviewInput;
      const claims = r.claims.map((c) => `- [${c.kind}${c.status !== 'ok' ? '，' + c.status : ''}] ${c.text}`).join('\n');
      const roles = r.roles.map((x) => `- ${x.id}（${x.label}）：${x.lens}`).join('\n');
      return {
        system: COMMON,
        user: `請分別扮演下面幾個審查角色，審查一個研究問題${claims ? '和它目前的答案' : ''}。
研究主題：${r.topic || '未填'}
研究目的：${r.aim || '未填'}
要審查的問題：${r.question}
${claims ? `目前答案的結論（括號內是結論類型與證據狀態）：\n${claims}\n答案指出的缺口：${r.gaps.join('；') || '（無）'}` : '（這個問題還沒有答案，只審問題本身問得好不好）'}

審查角色：
${roles}

規則：
1. 每個角色只從自己的角度給 1 到 3 點具體意見，一點一句話，不要重複其他角色說過的。
2. 意見是你的推論，不要捏造文獻、數據或引用；需要證據的地方就說「需要查證」。
3. 每個角色可以建議 1 個值得再問的問題（沒有就給 null）。問題用繁體中文、一句話、不要在問題裡放答案。purpose 選 map（建立地圖）、method（找方法）、number（找數字）、gap（找缺口）。
4. 建議的問題不要和這些已有的問題重複：${r.existing.join('；') || '（無）'}

輸出格式：{"reviews": [{"role": "角色 id", "comments": ["意見"], "question": {"purpose": "map"|"method"|"number"|"gap", "text": "問題", "why": "一句理由"} 或 null}]}`,
      };
    }
  }
}
