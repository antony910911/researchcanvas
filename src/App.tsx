import { ReactFlowProvider } from '@xyflow/react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getActiveProvider } from './ai/registry';
import Canvas from './components/Canvas';
import EvidencePanel from './components/EvidencePanel';
import Overview from './components/Overview';
import PanelResizer, { readPanelWidth } from './components/PanelResizer';
import PoolPanel from './components/PoolPanel';
import SettingsDialog from './components/SettingsDialog';
import TopicDialog from './components/TopicDialog';
import ImportDialog from './components/ImportDialog';
import ProjectsDialog from './components/ProjectsDialog';
import { download, ToastProvider, useToast } from './components/ui';
import HandoffHost from './components/HandoffHost';
import { PaperViewerProvider } from './components/PaperViewer';
import { fetchFullTextForPool } from './services/fulltextService';
import { db } from './db/db';
import { exportProject, importProject, toMarkdown } from './db/exporter';
import { undoable } from './db/history';
import { createDemoProject } from './mock/seed';
import { classifyAll } from './services/questionService';
import { startAutoSync, useSyncState, type SyncState } from './sync/auto';
import { consumeSyncLink } from './sync/link';

const hhmm = (t: number | null) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
function syncLabel(s: SyncState): { text: string; cls: string; title: string } | null {
  switch (s.kind) {
    case 'off': return { text: '☁ 只存在這台', cls: 'warn', title: '資料只存在這台裝置的瀏覽器。按這裡開啟跨裝置同步' };
    case 'syncing': return { text: '☁ 同步中…', cls: '', title: '正在與雲端同步' };
    case 'pending': return { text: '☁ 待同步', cls: '', title: '有本機修改，幾秒後自動上傳' };
    case 'idle': return { text: `☁ 已同步 ${hhmm(s.at)}`, cls: 'ok', title: '資料已與雲端同步' };
    case 'offline': return { text: '☁ 離線', cls: 'warn', title: '目前離線；修改會先存在本機，連線後自動同步' };
    case 'error': return { text: '☁ 同步失敗', cls: 'bad', title: s.message };
  }
}

const PROJECT_KEY = 'rc.project';
const readKey = () => {
  try { return localStorage.getItem(PROJECT_KEY); } catch { return null; }
};
const isNarrow = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches;

function Workspace() {
  const toast = useToast();
  const projects = useLiveQuery(() => db.projects.orderBy('updatedAt').reverse().toArray(), []);
  const [projectId, setProjectId] = useState<string | null>(readKey());
  const project = useLiveQuery(() => (projectId ? db.projects.get(projectId) : undefined), [projectId]);
  const [selectedQ, setSelectedQ] = useState<string | null>(null);
  const [leftOpen, setLeftOpen] = useState(!isNarrow());
  const [rightOpen, setRightOpen] = useState(!isNarrow());
  const [leftW, setLeftW] = useState<number | null>(() => readPanelWidth('left'));
  const [rightW, setRightW] = useState<number | null>(() => readPanelWidth('right'));
  const [topicOpen, setTopicOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  /** 專案管理視窗：false＝關閉；'list'＝列表；其他字串＝打開並直接改這個專案的名稱 */
  const [projectsOpen, setProjectsOpen] = useState<false | 'list' | string>(false);
  const [busy, setBusy] = useState(false);
  const [ftProgress, setFtProgress] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const provider = getActiveProvider();
  const sync = syncLabel(useSyncState());
  // 其他裝置同步來的設定（例如 AI 金鑰）套用後，重新顯示目前使用的 AI
  const [, setPrefsTick] = useState(0);
  useEffect(() => {
    const on = () => setPrefsTick((n) => n + 1);
    window.addEventListener('rc:prefs-synced', on);
    return () => window.removeEventListener('rc:prefs-synced', on);
  }, []);

  useEffect(() => {
    if (consumeSyncLink()) toast('已開啟跨裝置同步，正在下載其他裝置的資料…');
    startAutoSync();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try { if (projectId) localStorage.setItem(PROJECT_KEY, projectId); } catch { /* ignore */ }
  }, [projectId]);

  // 專案被刪除或尚未選擇時，自動選第一個
  useEffect(() => {
    if (!projects) return;
    if (!projectId || !projects.some((p) => p.id === projectId)) setProjectId(projects[0]?.id ?? null);
  }, [projects, projectId]);

  useEffect(() => setSelectedQ(null), [projectId]);

  const openTopic = useCallback(() => setTopicOpen(true), []);

  const selectQuestion = (id: string | null) => {
    setSelectedQ(id);
    if (id && isNarrow()) setRightOpen(true);
  };

  const openProject = (id: string) => {
    setProjectId(id);
    setProjectsOpen(false);
    // 新專案還沒有主題時，直接打開「主題與檢索」
    db.projects.get(id).then((p) => p && !p.topic && setTopicOpen(true));
  };

  const demo = async () => {
    setBusy(true);
    try {
      const p = await createDemoProject();
      setProjectId(p.id);
      setProjectsOpen(false);
      toast('已建立 MOCK 示範專案（所有文獻與 AI 輸出皆為模擬）');
    } finally {
      setBusy(false);
    }
  };

  const classify = async () => {
    if (!project) return;
    setBusy(true);
    try {
      const n = await undoable(project.id, '歸納目的', () => classifyAll(provider, project.id));
      toast(`已歸納 ${n} 張便利貼的研究目的${provider.isMock ? '（MOCK 規則式）' : ''}；手動設定的標籤不會被覆寫`);
      setSelectedQ(null);
      setRightOpen(true);
    } catch (e) {
      toast(String((e as Error).message), true);
    } finally {
      setBusy(false);
    }
  };

  const doExport = async (kind: 'json' | 'md') => {
    if (!project) return;
    const b = await exportProject(project.id);
    const stamp = new Date().toISOString().slice(0, 10);
    const base = `${project.name.replace(/[\\/:*?"<>|]/g, '_')}-${stamp}`;
    if (kind === 'json') download(`${base}.json`, JSON.stringify(b, null, 2), 'application/json');
    else download(`${base}.md`, toMarkdown(b), 'text/markdown');
  };

  const doImport = async (file: File) => {
    try {
      const p = await importProject(JSON.parse(await file.text()));
      setProjectId(p.id);
      toast(`已匯入「${p.name}」`);
    } catch (e) {
      toast('匯入失敗：' + (e as Error).message, true);
    }
  };

  /** 為文獻池中尚未有全文的真實文獻取得 Europe PMC 開放全文 */
  const fetchFullTexts = async (onlyIds?: string[]) => {
    if (!project || ftProgress) return;
    try {
      const reports = await fetchFullTextForPool(project.id, project.currentPoolVersion, (d, t) => setFtProgress(t ? `取得全文 ${d}/${t}` : null), onlyIds);
      const got = reports.filter((r) => r.status === 'full_text').length;
      if (reports.length) toast(`全文：${got} 篇取得開放全文，${reports.length - got} 篇維持摘要（無開放全文）`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setFtProgress(null);
    }
  };

  const mainCls = ['main', leftOpen ? '' : 'left-closed', rightOpen ? '' : 'right-closed'].join(' ');

  return (
    <div className="app">
      {provider.isMock && (
        <div className="mock-banner">
          AI 為 MOCK 模式：關鍵字、回答與目的分類由規則模擬。到
          <button className="linklike" onClick={() => setSettingsOpen(true)}>設定</button>
          填入免費的 Gemini 金鑰或連接本機 Ollama 即可改用真實模型。文獻來源中 PubMed／Europe PMC 為真實資料，「MOCK 文獻庫」為虛構資料。
        </div>
      )}
      <div className="topbar">
        <button className="btn ghost" onClick={() => setLeftOpen((v) => !v)} aria-label="切換文獻池" title="文獻池">☰ 文獻池</button>
        <span className="brand">
          <span className="brand-logo" aria-hidden="true">
            <i style={{ background: 'var(--p-map)' }} /><i style={{ background: 'var(--p-method)' }} />
            <i style={{ background: 'var(--p-number)' }} /><i style={{ background: 'var(--p-gap)' }} />
          </span>
          <span className="brand-text">Research Canvas</span>
        </span>
        <button className="btn proj-switch" onClick={() => setProjectsOpen('list')} title="切換、新增、改名或整理專案">
          <span className="proj-switch-name">{project ? project.name : '選擇或新增專案'}</span>
          {project?.folder && <span className="proj-switch-folder">📁 {project.folder}</span>}
          <span aria-hidden="true">▾</span>
        </button>
        <div className="tb-scroll">
          <button className="btn" onClick={() => setTopicOpen(true)} disabled={!project} title="寫研究主題、搜尋 PubMed／Europe PMC，把文獻加入文獻池">🔍 主題與檢索</button>
          <button className="btn" onClick={() => setImportOpen(true)} disabled={!project} title="把 ChatGPT 對話拆成便利貼，並核實其中引用的文獻">💬 匯入 ChatGPT</button>
          <button className="btn" onClick={classify} disabled={!project || busy} title="縱觀整個白板，歸納每張便利貼的研究目的">🏷 歸納目的</button>
        </div>
        <span className="spacer" />
        <details className="menu" onClick={(e) => (e.target as HTMLElement).closest('button') && (e.currentTarget.open = false)}>
          <summary className="btn ghost" title="專案、匯出與匯入">☰ 選單</summary>
          <div className="menu-pop">
            <div className="menu-group only-narrow">
              <div className="menu-title">白板</div>
              <button className="btn ghost" onClick={() => setTopicOpen(true)} disabled={!project}>🔍 主題與檢索</button>
              <button className="btn ghost" onClick={() => setImportOpen(true)} disabled={!project}>💬 匯入 ChatGPT</button>
              <button className="btn ghost" onClick={classify} disabled={!project || busy}>🏷 歸納目的</button>
            </div>
            <div className="menu-group">
              <div className="menu-title">專案</div>
              <button className="btn ghost" onClick={() => setProjectsOpen('list')}>📂 所有專案…</button>
              <button className="btn ghost" onClick={() => project && setProjectsOpen(project.id)} disabled={!project}>✎ 重新命名／移到資料夾</button>
            </div>
            <div className="menu-group">
              <div className="menu-title">匯出</div>
              <button className="btn ghost" onClick={() => doExport('md')} disabled={!project}>📝 Markdown 報告</button>
              <button className="btn ghost" onClick={() => doExport('json')} disabled={!project}>💾 JSON 備份</button>
            </div>
            <div className="menu-group">
              <div className="menu-title">匯入</div>
              <button className="btn ghost" onClick={() => fileRef.current?.click()}>📥 從 JSON 匯入專案…</button>
            </div>
          </div>
        </details>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) doImport(f);
          e.target.value = '';
        }} />
        {sync && (
          <button className={'badge sync-badge ' + sync.cls} style={{ border: 0, cursor: 'pointer' }} title={sync.title} onClick={() => setSettingsOpen(true)}>
            {sync.text}
          </button>
        )}
        <button className="btn ghost" onClick={() => setSettingsOpen(true)} title="外觀、AI 模型、跨裝置同步與文獻資料庫設定">
          ⚙️ 設定<span className={'badge' + (provider.isMock ? ' mock' : '')} style={{ marginLeft: 6 }}>{provider.isMock ? 'AI: MOCK' : `AI: ${provider.id === 'gemini' ? 'Gemini' : provider.id === 'handoff' ? '轉交' : 'Ollama'}`}</span>
        </button>
        <button className="btn ghost" onClick={() => setRightOpen((v) => !v)} aria-label="切換證據面板">證據 ☰</button>
      </div>

      <div className={mainCls} style={{ ...(leftW ? { '--left-w': `${leftW}px` } : {}), ...(rightW ? { '--right-w': `${rightW}px` } : {}) } as React.CSSProperties}>
        <PanelResizer side="left" onChange={setLeftW} />
        <PanelResizer side="right" onChange={setRightW} />
        {leftOpen && isNarrow() && <div className="drawer-backdrop" onClick={() => setLeftOpen(false)} />}
        <aside className="panel left">
          {project ? (
            <PoolPanel project={project} onSelectNote={selectQuestion} onOpenTopic={() => setTopicOpen(true)} onFetchFullText={() => fetchFullTexts()} ftProgress={ftProgress} onOpenSettings={() => setSettingsOpen(true)} />
          ) : (
            <div className="section muted">尚未選擇專案</div>
          )}
        </aside>

        <div className="canvas-wrap">
          {project ? (
            <Canvas project={project} selected={selectedQ} onSelect={selectQuestion} onOpenTopic={openTopic} />
          ) : (
            <div className="empty-state">
              <div className="empty-card stack">
                <div className="empty-notes" aria-hidden="true"><i /><i /><i /><i /></div>
                <h2 style={{ margin: 0 }}>開始一個研究專案</h2>
                <p className="muted" style={{ margin: 0 }}>
                  以研究問題為單位：先建立文獻池，再在白板上用便利貼提問，每個答案都連回原文證據。
                </p>
                <div className="row">
                  <button className="btn primary" onClick={() => setProjectsOpen('list')}>建立新專案</button>
                  <button className="btn" onClick={demo} disabled={busy}>載入 MOCK 示範專案</button>
                </div>
              </div>
            </div>
          )}
        </div>

        {rightOpen && isNarrow() && <div className="drawer-backdrop" onClick={() => setRightOpen(false)} />}
        <aside className="panel right">
          {project && selectedQ ? (
            <EvidencePanel questionId={selectedQ} onClose={() => setSelectedQ(null)} />
          ) : project ? (
            <Overview projectId={project.id} onSelect={selectQuestion} onDemo={demo} />
          ) : null}
        </aside>
      </div>

      {topicOpen && project && (
        <TopicDialog project={project} onClose={() => setTopicOpen(false)} onAdded={(ids) => fetchFullTexts(ids)} />
      )}
      {projectsOpen && (
        <ProjectsDialog currentId={projectId} onOpen={openProject} onClose={() => setProjectsOpen(false)} onDemo={demo}
          focusRename={projectsOpen !== 'list' ? projectsOpen : null} />
      )}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      {importOpen && project && (
        <ImportDialog project={project} onClose={() => setImportOpen(false)} onDone={(id) => id && selectQuestion(id)} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <ReactFlowProvider>
        <PaperViewerProvider>
          <Workspace />
          <HandoffHost />
        </PaperViewerProvider>
      </ReactFlowProvider>
    </ToastProvider>
  );
}
