// 匯入 PDF：從 Grabit 挑檔案，或從電腦選檔案。讀出內文段落後加入目前的文獻池。
import { useEffect, useRef, useState } from 'react';
import type { Project } from '../domain/types';
import { grabitFiles, grabitReady, isPdf, type GrabitFile } from '../sources/grabit';
import { importFromGrabit, importPdf, type PdfImportReport } from '../services/grabitService';
import { Dialog, useToast } from './ui';

const OUTCOME: Record<PdfImportReport['outcome'], string> = { created: '新增', upgraded: '補上全文', existing: '已有全文' };

export default function PdfImportDialog({ project, onClose, onOpenSettings }: { project: Project; onClose: () => void; onOpenSettings: () => void }) {
  const toast = useToast();
  const ready = grabitReady();
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<GrabitFile[] | null>(null);
  const [others, setOthers] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [reports, setReports] = useState<{ name: string; report?: PdfImportReport; error?: string }[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const search = async (offset = 0) => {
    setBusy('搜尋 Grabit…');
    try {
      const r = await grabitFiles(q, offset);
      const pdfs = r.files.filter(isPdf);
      setFiles((f) => (offset ? [...(f ?? []), ...pdfs] : pdfs));
      setOthers((n) => (offset ? n : 0) + r.files.length - pdfs.length);
      setNext(r.next_offset);
      if (!offset) setPicked(new Set());
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (ready) search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (jobs: { name: string; go: () => Promise<PdfImportReport> }[]) => {
    const out: typeof reports = [];
    for (const [i, j] of jobs.entries()) {
      setBusy(`讀取 PDF ${i + 1}/${jobs.length}：${j.name}`);
      try {
        out.push({ name: j.name, report: await j.go() });
      } catch (e) {
        out.push({ name: j.name, error: (e as Error).message });
      }
      setReports([...out]);
    }
    setBusy(null);
    const ok = out.filter((r) => r.report).length;
    toast(`已加入文獻池 ${ok} 篇${out.length > ok ? `，${out.length - ok} 篇失敗` : ''}`, ok === 0);
    setPicked(new Set());
  };

  const importPicked = () => {
    const list = (files ?? []).filter((f) => picked.has(f.id));
    run(list.map((f) => ({ name: f.name, go: () => importFromGrabit(project.id, f.id) })));
  };

  const importLocal = (list: FileList | null) => {
    const arr = [...(list ?? [])].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!arr.length) return toast('請選 PDF 檔', true);
    run(arr.map((f) => ({ name: f.name, go: async () => importPdf(project.id, await f.arrayBuffer(), f.name) })));
  };

  return (
    <Dialog title="匯入 PDF 到文獻池" onClose={busy ? () => {} : onClose}>
      <div className="small muted" style={{ marginBottom: 10 }}>
        讀出 PDF 裡的文字，依段落存成全文（標上頁碼），之後便利貼回答時可以引用。PDF 裡有 DOI 時會向 Crossref 查正式書目。
        掃描成圖片的 PDF 讀不到字。
      </div>

      <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>從 Grabit</h3>
      {!ready ? (
        <div className="howto">
          還沒連接 Grabit。到 Grabit 的「個人設定 → 外部連線金鑰」產生金鑰，再到 <button className="linklike" onClick={onOpenSettings}>設定 → Grabit</button> 貼上。
        </div>
      ) : (
        <>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input type="text" placeholder="檔名或內容關鍵字（空白列出最新的）" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
            <button className="btn" onClick={() => search()} disabled={!!busy}>搜尋</button>
          </div>
          {files && (
            <div className="grabit-list">
              {files.length === 0 && <div className="muted small">沒有找到 PDF{others ? `（另有 ${others} 個不是 PDF 的檔案）` : ''}</div>}
              {files.map((f) => (
                <label key={f.id} className="grabit-file">
                  <input type="checkbox" checked={picked.has(f.id)} disabled={!!busy}
                    onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(f.id); else n.delete(f.id); return n; })} />
                  <span className="grow">
                    <span className="name">{f.name}</span>
                    <span className="small muted">
                      {[f.source_name, f.folder_path, f.received_at?.slice(0, 10), f.size ? `${(f.size / 1048576).toFixed(1)} MB` : ''].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </label>
              ))}
              {next !== null && <button className="btn ghost small" onClick={() => search(next)} disabled={!!busy}>載入更多</button>}
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" onClick={importPicked} disabled={!!busy || picked.size === 0}>
              加入文獻池（{picked.size}）
            </button>
            {others > 0 && files && files.length > 0 && <span className="small muted">已略過 {others} 個不是 PDF 的檔案</span>}
          </div>
        </>
      )}

      <h3 style={{ fontSize: 13, margin: '18px 0 6px' }}>從這台電腦</h3>
      <input ref={fileInput} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => { importLocal(e.target.files); e.target.value = ''; }} />
      <button className="btn" onClick={() => fileInput.current?.click()} disabled={!!busy}>選擇 PDF 檔…</button>

      {busy && <div className="small" style={{ marginTop: 12 }}>⏳ {busy}</div>}
      {reports.length > 0 && (
        <div className="grabit-report">
          {reports.map((r, i) => (
            <div key={i} className="small">
              {r.report ? (
                <>
                  <span className="badge ok">{OUTCOME[r.report.outcome]}</span> {r.report.title}
                  <div className="muted">{r.report.note}</div>
                </>
              ) : (
                <>
                  <span className="badge bad">失敗</span> {r.name}
                  <div className="muted">{r.error}</div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
