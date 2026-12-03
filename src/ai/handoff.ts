// 轉交給 AI 助手：不直接呼叫模型，而是把提示交給使用者複製到自己的 ChatGPT／Claude／Gemini 網頁版，
// 再把回覆貼回來。貼回來的內容和其他模型一樣要通過格式驗證、證據閘門與來源檢查。
import { buildPrompt } from './prompts';
import type { AIProvider, AITask, StructuredRequest, StructuredResult } from './types';
import { parseModelJson } from './validate';

export const TASK_LABEL: Record<AITask, string> = {
  extract_keywords: '拆檢索關鍵字',
  classify_purpose: '歸納研究目的',
  answer_question: '在文獻池內回答問題',
  judge_support: '判斷原文是否支持主張',
  judge_claims: '檢查結論是否被原文支持',
  synthesize: '知識收斂',
  propose_questions: '提出研究問題',
  follow_up: '提出追問',
  review_question: '檢查問題',
};

export interface HandoffRequest {
  id: number;
  task: AITask;
  prompt: string;
  /** 為什麼轉交（例如 Gemini 額度用完）；直接選用轉交時沒有 */
  reason?: string;
  /** 驗證貼回來的文字，不合格時丟出錯誤（對話框會顯示並讓使用者重貼） */
  check: (text: string) => void;
  resolve: (r: { text: string; assistant: string }) => void;
  reject: (e: Error) => void;
}

type Listener = (queue: HandoffRequest[]) => void;
let listener: Listener | null = null;
let queue: HandoffRequest[] = [];
let seq = 0;

export const HANDOFF_CANCELLED = '已取消轉交給 AI 助手';

const emit = () => listener?.([...queue]);

/** 畫面上的轉交對話框登記自己；沒有對話框（例如測試）時轉交會直接失敗 */
export function registerHandoffHost(fn: Listener): () => void {
  listener = fn;
  emit();
  return () => {
    if (listener === fn) listener = null;
  };
}
export const hasHandoffHost = () => !!listener;

export function finishHandoff(id: number, r: { text: string; assistant: string } | Error) {
  const req = queue.find((x) => x.id === id);
  if (!req) return;
  queue = queue.filter((x) => x.id !== id);
  if (r instanceof Error) req.reject(r);
  else req.resolve(r);
  emit();
}

export function handoffPrompt(system: string, user: string): string {
  return `${system}\n\n---\n\n${user}\n\n（請只回傳一段 JSON，不要加任何說明文字。）`;
}

const ASSISTANT_KEY = 'rc.handoff.assistant';
export function lastAssistant(): string {
  try {
    return localStorage.getItem(ASSISTANT_KEY) ?? '';
  } catch {
    return '';
  }
}
export function rememberAssistant(name: string) {
  try {
    localStorage.setItem(ASSISTANT_KEY, name);
  } catch {
    /* ignore */
  }
}

/** 把一個 AI 任務轉交給使用者的 AI 助手，等他把回覆貼回來 */
export async function handoffGenerate<T>(req: StructuredRequest<T>, reason?: string): Promise<StructuredResult<T>> {
  if (!listener) throw new Error('轉交給 AI 助手需要在 App 畫面中操作');
  const p = buildPrompt(req.task, req.input);
  const { text, assistant } = await new Promise<{ text: string; assistant: string }>((resolve, reject) => {
    queue.push({ id: ++seq, task: req.task, prompt: handoffPrompt(p.system, p.user), reason, check: (t) => void req.validate(parseModelJson(t)), resolve, reject });
    emit();
  });
  return {
    data: req.validate(parseModelJson(text)),
    provider: 'handoff',
    model: assistant.trim() || '外部 AI 助手',
    isMock: false,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  };
}

export const handoffProvider: AIProvider = {
  id: 'handoff',
  label: '轉交給 AI 助手（ChatGPT／Claude 等）',
  isMock: false,
  implemented: true,
  async healthCheck() {
    return { ok: true, message: '不需要連線：每次要用 AI 時，會請你複製提示給自己的 AI 助手，再貼回結果' };
  },
  generateStructured: (req) => handoffGenerate(req),
  async embed() {
    throw new Error('轉交模式不支援語意向量（檢索只用關鍵字）');
  },
};
