import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db/db';
import { createProject, deleteProject, updateProject } from '../db/repo';
import type { Project } from '../domain/types';
import { Dialog, useToast } from './ui';

const NO_FOLDER = '未分類';

interface Stats {
  papers: number;
  notes: number;
}

/** 專案管理：依資料夾列出所有專案，可開啟、改名、移到資料夾、刪除、新增 */
export default function ProjectsDialog({ currentId, onOpen, onClose, onDemo, focusRename }: {
  currentId: string | null;
  onOpen: (id: string) => void;
  onClose: () => void;
  onDemo: () => void;
  /** 打開時直接進入改名的專案 */
  focusRename?: string | null;
}) {
  const toast = useToast();
  const projects = useLiveQuery(() => db.projects.orderBy('updatedAt').reverse().toArray(), []);
  const stats = useLiveQuery(async () => {
    const m = new Map<string, Stats>();
    for (const p of projects ?? []) {
      const [papers, notes] = await Promise.all([
        db.poolEntries.where('[projectId+poolVersion]').equals([p.id, p.currentPoolVersion]).count(),
        db.questions.where('projectId').equals(p.id).count(),
      ]);
      m.set(p.id, { papers, notes });
    }
    return m;
  }, [projects]);
  const [editing, setEditing] = useState<string | null>(focusRename ?? null);
  const [newName, setNewName] = useState('');
  const [newFolder, setNewFolder] = useState('');

  const folders = [...new Set((projects ?? []).map((p) => p.folder?.trim()).filter((f): f is string => !!f))].sort();
  const groups = [...folders, NO_FOLDER]
    .map((f) => ({ folder: f, list: (projects ?? []).filter((p) => (p.folder?.trim() || NO_FOLDER) === f) }))
    .filter((g) => g.list.length);

  const create = async () => {
    const name = newName.trim();
    if (!name) return toast('請先輸入專案名稱', true);
    const p = await createProject(name);
    if (newFolder.trim()) await updateProject(p.id, { folder: newFolder.trim() });
    setNewName('');
    onOpen(p.id);
  };

  const remove = async (p: Project) => {
    if (!window.confirm(`確定刪除專案「${p.name}」？便利貼、答案和文獻池都會一起刪除，無法復原（建議先匯出 JSON）。`)) return;
    await deleteProject(p.id);
    toast(`已刪除「${p.name}」`);
  };

  return (
    <Dialog title="所有專案" onClose={onClose}>
      <datalist id="rc-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>

      <div className="proj-new">
        <div className="lbl">新增專案</div>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <input type="text" placeholder="專案名稱，例如：厭氧消化 VFA 軟感測" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
          <input type="text" list="rc-folders" placeholder="資料夾（選填）" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} style={{ maxWidth: 170 }} />
          <button className="btn primary" onClick={create}>建立</button>
        </div>
      </div>

      {projects?.length === 0 && (
        <div className="muted small" style={{ marginTop: 14 }}>
          還沒有專案。也可以先 <button className="linklike" onClick={onDemo}>載入 MOCK 示範專案</button> 看看效果。
        </div>
      )}

      {groups.map((g) => (
        <section key={g.folder} className="proj-group">
          <h4>📁 {g.folder} <span className="muted">· {g.list.length}</span></h4>
          {g.list.map((p) => {
            const s = stats?.get(p.id);
            const isEditing = editing === p.id;
            return (
              <div key={p.id} className={'proj-row' + (p.id === currentId ? ' current' : '')}>
                {isEditing ? (
                  <EditRow project={p} onDone={() => setEditing(null)} />
                ) : (
                  <>
                    <button className="proj-main" onClick={() => onOpen(p.id)} title="開啟這個專案">
                      <span className="proj-name">{p.name}{p.id === currentId && <span className="badge" style={{ marginLeft: 8 }}>目前</span>}</span>
                      {p.topic && <span className="proj-topic">{p.topic}</span>}
                      <span className="proj-meta">
                        {s ? `${s.notes} 張便利貼 · 文獻池 v${p.currentPoolVersion} ${s.papers} 篇 · ` : ''}
                        更新於 {new Date(p.updatedAt).toLocaleDateString()}
                      </span>
                    </button>
                    <div className="proj-actions">
                      <button className="btn ghost small" onClick={() => setEditing(p.id)} title="改名或移到資料夾">✎ 改名／資料夾</button>
                      <button className="btn ghost small danger" onClick={() => remove(p)} title="刪除專案">🗑</button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </section>
      ))}

      {!!projects?.length && (
        <div className="small muted" style={{ marginTop: 14 }}>
          資料夾只是分類用：在「改名／資料夾」輸入同一個資料夾名稱，專案就會放在一起。
          <button className="linklike" onClick={onDemo}>另建一個 MOCK 示範專案</button>
        </div>
      )}
    </Dialog>
  );
}

function EditRow({ project, onDone }: { project: Project; onDone: () => void }) {
  const [name, setName] = useState(project.name);
  const [folder, setFolder] = useState(project.folder ?? '');
  const save = async () => {
    if (!name.trim()) return;
    await updateProject(project.id, { name: name.trim(), folder: folder.trim() || undefined });
    onDone();
  };
  return (
    <div className="row" style={{ flex: 1, flexWrap: 'nowrap' }}>
      <input type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="專案名稱"
        onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { e.stopPropagation(); onDone(); } }} />
      <input type="text" list="rc-folders" value={folder} placeholder="資料夾（選填）" onChange={(e) => setFolder(e.target.value)} style={{ maxWidth: 170 }} aria-label="資料夾"
        onKeyDown={(e) => e.key === 'Enter' && save()} />
      <button className="btn primary small" onClick={save}>儲存</button>
      <button className="btn ghost small" onClick={onDone}>取消</button>
    </div>
  );
}
