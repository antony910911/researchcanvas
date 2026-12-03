// 轉交給 AI 助手的對話框：複製提示 → 貼到自己的 AI 助手 → 把回覆貼回來，驗證通過才繼續。
import { useEffect, useRef, useState } from 'react';
import { finishHandoff, HANDOFF_CANCELLED, lastAssistant, registerHandoffHost, rememberAssistant, TASK_LABEL, type HandoffRequest } from '../ai/handoff';
import { Dialog } from './ui';

export default function HandoffHost() {
  const [queue, setQueue] = useState<HandoffRequest[]>([]);
  useEffect(() => registerHandoffHost(setQueue), []);
  const req = queue[0];
  if (!req) return null;
  return <HandoffDialog key={req.id} req={req} waiting={queue.length - 1} />;
}

function HandoffDialog({ req, waiting }: { req: HandoffRequest; waiting: number }) {
  const [reply, setReply] = useState('');
  const [assistant, setAssistant] = useState(lastAssistant());
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(req.prompt);
      setCopied(true);
    } catch {
      // 不允許存取剪貼簿時：展開提示並全選，讓使用者自己複製
      setShowPrompt(true);
      setTimeout(() => promptRef.current?.select(), 50);
    }
  };
  const submit = () => {
    try {
      req.check(reply);
    } catch (e) {
      setError(`格式不對：${(e as Error).message}。請確認貼上的是 AI 回覆的完整 JSON，或請它「只回傳 JSON」後再貼一次。`);
      return;
    }
    rememberAssistant(assistant.trim());
    finishHandoff(req.id, { text: reply, assistant: assistant.trim() });
  };
  const cancel = () => finishHandoff(req.id, new Error(HANDOFF_CANCELLED));

  return (
    <Dialog
      title={`🤝 轉交給 AI 助手：${TASK_LABEL[req.task]}`}
      onClose={cancel}
      footer={
        <>
          {waiting > 0 && <span className="small muted" style={{ marginRight: 'auto' }}>之後還有 {waiting} 步</span>}
          <button className="btn" onClick={cancel}>取消這一步</button>
          <button className="btn primary" onClick={submit} disabled={!reply.trim()}>檢查並繼續</button>
        </>
      }
    >
      <div className="stack">
        {req.reason && <div className="howto" style={{ color: 'var(--warn)' }}>{req.reason}</div>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <strong>1.</strong>
          <button className="btn primary" onClick={copy}>{copied ? '✓ 已複製提示' : '複製提示'}</button>
          <span className="small muted">約 {req.prompt.length.toLocaleString()} 字</span>
          <button className="btn ghost small" onClick={() => setShowPrompt((v) => !v)}>{showPrompt ? '收起提示' : '看提示內容'}</button>
        </div>
        {showPrompt && <textarea ref={promptRef} readOnly rows={8} value={req.prompt} style={{ fontSize: 12 }} />}
        <div><strong>2.</strong> 貼到你的 AI 助手（ChatGPT、Claude、Gemini 網頁版等），開一個新對話比較不會混到之前的內容。</div>
        <div><strong>3.</strong> 把它的回覆整段複製，貼在這裡：</div>
        <textarea rows={8} value={reply} onChange={(e) => { setReply(e.target.value); setError(null); }} placeholder='{"…": …}' style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }} />
        {error && <div className="small" style={{ color: 'var(--bad)' }}>{error}</div>}
        <label className="field"><span>用的是哪個 AI（選填，會記在結果上方便日後追溯）</span>
          <input type="text" value={assistant} onChange={(e) => setAssistant(e.target.value)} placeholder="例如 ChatGPT 5、Claude" />
        </label>
        <div className="small muted">
          貼回來的內容跟其他模型一樣要通過檢查：引文必須逐字存在於原文、來源編號必須真的存在，不合格的會標成待查核或略過。
        </div>
      </div>
    </Dialog>
  );
}
