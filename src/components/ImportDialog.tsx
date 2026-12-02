import { useMemo, useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import type { Project } from '../domain/types';
import { type Conversation, parseExportFile, parsePastedText } from '../import/chatgpt';
import { importConversation, previewConversation, type ImportProgress } from '../services/importService';
import { Dialog, useToast } from './ui';

export default function ImportDialog({ project, onClose, onDone }: { project: Project; onClose: () => void; onDone: (firstQuestionId: string | null) => void }) {
  const toast = useToast();
  const [mode, setMode] = useState<'paste' | 'file'>('paste');
  const [text, setText] = useState('');
  const [fileConvs, setFileConvs] = useState<Conversation[] | null>(null);
  const [picked, setPicked] = useState(0);
  const [filter, setFilter] = useState('');
  const [progress, setProgress] = useState<ImportProgress | null>(null);

  const conv: Conversation | null = useMemo(() => {
    if (mode === 'paste') return text.trim() ? parsePastedText(text) : null;
    return fileConvs?.[picked] ?? null;
  }, [mode, text, fileConvs, picked]);
  const preview = useMemo(() => (conv ? previewConversation(conv) : null), [conv]);

  const loadFile = async (f: File) => {
    try {
      const raw = await f.text();
      const convs = parseExportFile(JSON.parse(raw));
      convs.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      setFileConvs(convs);
      setPicked(0);
    } catch (e) {
      toast('無法讀取：' + (e as Error).message, true);
    }
  };

  const run = async () => {
    if (!conv || !preview?.pairs) return;
    try {
      const raw = mode === 'paste' ? text : JSON.stringify(conv);
      const s = await importConversation(getActiveProvider(), project.id, conv, mode === 'paste' ? 'pasted_text' : 'export_json', raw, setProgress);
      const bad = s.refs.not_found + s.refs.mismatch;
      toast(`已建立 ${s.questions} 張便利貼；引用 ${s.refs.verified + s.refs.mismatch + s.refs.not_found + s.refs.unverifiable + s.refs.error} 筆：${s.refs.verified} 筆一致${bad ? `，${bad} 筆有問題` : ''}`);
      onDone(s.questionIds[0] ?? null);
      onClose();
    } catch (e) {
      toast('匯入失敗：' + (e as Error).message, true);
      setProgress(null);
    }
  };

  const shown = (fileConvs ?? []).map((c, i) => ({ c, i })).filter(({ c }) => !filter || c.title.toLowerCase().includes(filter.toLowerCase()));

  return (
    <Dialog
      title="匯入 ChatGPT 對話"
      onClose={progress ? () => {} : onClose}
      footer={
        progress ? (
          <span className="small" style={{ marginRight: 'auto' }}>{progress.stage}{progress.total > 1 ? ` ${progress.done}/${progress.total}` : ''}…</span>
        ) : (
          <>
            {preview && (
              <span className="small muted" style={{ marginRight: 'auto' }}>
                將建立 {preview.pairs} 張便利貼、{preview.claims} 個主張、{preview.refs} 筆引用
              </span>
            )}
            <button className="btn primary" disabled={!preview?.pairs} onClick={run}>建立便利貼並核實</button>
          </>
        )
      }
    >
      <div className="stack">
        <div className="small muted">
          每一輪「你的問題 → ChatGPT 回答」會變成一張便利貼。回答中的引用（DOI、PMID、書目）會逐筆到 PubMed、Europe PMC、Crossref 查證：
          找不到的標「可能虛構」，書目不符的列出差異；找到的文獻自動加入文獻池，並在原文（有開放全文用全文，否則用摘要）中找出對應段落。
          原始對話完整保存，不會被改寫。
        </div>
        <div className="row">
          <button className={'chip' + (mode === 'paste' ? ' on' : '')} onClick={() => setMode('paste')}>貼上對話文字</button>
          <button className={'chip' + (mode === 'file' ? ' on' : '')} onClick={() => setMode('file')}>上傳匯出檔</button>
        </div>

        {mode === 'paste' ? (
          <label className="field">
            <span>從 ChatGPT 複製整段對話貼上（保留「You said / ChatGPT said」等標記效果最好；沒有標記時整段視為一則回答）</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} style={{ minHeight: 220, fontSize: 13 }}
              placeholder={'You said:\nVFA 軟感測器常用哪些輸入？\nChatGPT said:\n常用 pH、鹼度與沼氣流量……\n\nReferences\n1. Kazemi P, et al. (2020). Data-driven fault detection … PMID: 32644966'} />
          </label>
        ) : (
          <div className="stack">
            <div className="small muted">ChatGPT → 設定 → 資料控制 → 匯出資料，下載後解壓縮，選擇其中的 <code>conversations.json</code>。檔案只在本機讀取，不會上傳。</div>
            <input type="file" accept="application/json,.json" onChange={(e) => e.target.files?.[0] && loadFile(e.target.files[0])} />
            {fileConvs && (
              <>
                <input type="text" placeholder={`搜尋對話標題（共 ${fileConvs.length} 段）`} value={filter} onChange={(e) => setFilter(e.target.value)} />
                <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {shown.slice(0, 200).map(({ c, i }) => (
                    <label key={i} className="row small" style={{ padding: '6px 8px', borderBottom: '1px solid var(--sunken)', cursor: 'pointer' }}>
                      <input type="radio" name="conv" checked={picked === i} onChange={() => setPicked(i)} />
                      <span style={{ flex: 1 }}>{c.title}</span>
                      <span className="muted">{c.turns.length} 則{c.createdAt ? ` · ${new Date(c.createdAt).toLocaleDateString()}` : ''}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {preview && preview.sampleRefs.length > 0 && (
          <div className="small">
            <div className="muted" style={{ marginBottom: 4 }}>偵測到的引用（前 {preview.sampleRefs.length} 筆）：</div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {preview.sampleRefs.map((r) => <li key={r.id}>{r.raw.length > 140 ? r.raw.slice(0, 140) + '…' : r.raw}</li>)}
            </ul>
          </div>
        )}
        {preview && preview.pairs > 0 && preview.refs === 0 && (
          <div className="small" style={{ color: 'var(--warn)' }}>這段對話沒有偵測到任何引用：便利貼仍會建立，但主張會標為「ChatGPT 未提供出處」。</div>
        )}
        <div className="small muted">主張拆分目前用規則（依句子），AI 仍為 Mock；中文主張與英文原文的比對只靠關鍵字字典，可能找不到段落。</div>
      </div>
    </Dialog>
  );
}
