// 自動研究模式：從選定的便利貼出發，自動「找答案 → 追問 → 加到白板」，碰到上限或停止條件就停
import { useLiveQuery } from 'dexie-react-hooks';
import { useRef, useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import { db } from '../db/db';
import { undoable } from '../db/history';
import { poolPaperIds } from '../db/repo';
import type { ID } from '../domain/types';
import { autoResearch, COST, DEFAULT_LIMITS, STOP_TEXT, type AutoLimits, type AutoReport, type AutoStep } from '../services/autoResearch';
import { Dialog, useToast } from './ui';

const KIND_ICON: Record<AutoStep['kind'], string> = { answered: '✓', insufficient: '!', followed: '➜', skipped: '·', error: '✕' };
const LIMITS_KEY = 'rc.autoLimits';
const loadLimits = (): AutoLimits => {
  try {
    return { ...DEFAULT_LIMITS, ...JSON.parse(localStorage.getItem(LIMITS_KEY) ?? '{}') };
  } catch {
    return DEFAULT_LIMITS;
  }
};

export default function AutoResearchDialog({ projectId, startIds, onClose }: { projectId: ID; startIds: ID[]; onClose: () => void }) {
  const toast = useToast();
  const provider = getActiveProvider();
  const [limits, setLimits] = useState<AutoLimits>(loadLimits);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [steps, setSteps] = useState<AutoStep[]>([]);
  const [calls, setCalls] = useState(0);
  const [report, setReport] = useState<AutoReport | null>(null);
  const signal = useRef({ cancelled: false });
  const starts = useLiveQuery(() => db.questions.bulkGet(startIds), [startIds.join()]);
  const pool = useLiveQuery(async () => {
    const p = await db.projects.get(projectId);
    return p ? (await poolPaperIds(projectId, p.currentPoolVersion)).length : 0;
  }, [projectId]);

  const set = (k: keyof AutoLimits, v: number) => {
    const next = { ...limits, [k]: v };
    setLimits(next);
    try {
      localStorage.setItem(LIMITS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const run = async () => {
    signal.current = { cancelled: false };
    setRunning(true);
    setSteps([]);
    setReport(null);
    try {
      const r = await undoable(projectId, '自動研究', () =>
        autoResearch(provider, projectId, startIds, limits, {
          signal: signal.current,
          onStatus: setStatus,
          onStep: (s, c) => {
            setSteps((x) => [...x, s]);
            setCalls(c);
          },
        }),
      );
      setReport(r);
      setCalls(r.aiCalls);
      toast(`自動研究結束：新增 ${r.newNoteIds.length} 張便利貼，用了 ${r.aiCalls} 次 AI`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setRunning(false);
      setStatus(null);
    }
  };

  const num = (k: keyof AutoLimits, label: string, opts: number[], hint: string) => (
    <label className="field" title={hint}><span>{label}</span>
      <select value={limits[k]} onChange={(e) => set(k, Number(e.target.value))} disabled={running}>
        {opts.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </label>
  );

  const roughMax = Math.min(limits.maxAICalls, (1 + limits.maxNewNotes) * (COST.answer + COST.followUp));

  return (
    <Dialog title="🤖 自動研究" onClose={running ? () => toast('請先按「停止」') : onClose}
      footer={
        <>
          {running
            ? <button className="btn danger" onClick={() => { signal.current.cancelled = true; setStatus('做完這一步就停…'); }}>停止</button>
            : <button className="btn ghost" onClick={onClose}>關閉</button>}
          {!running && <button className="btn primary" onClick={run} disabled={!startIds.length}>{report ? '再跑一次' : '開始'}{provider.isMock ? '（MOCK）' : ''}</button>}
        </>
      }>
      <div className="howto" style={{ marginBottom: 10 }}>
        從下面的便利貼出發，自動在<strong>文獻池</strong>裡找答案，再依答案提出追問、加到白板，一層一層往下追。
        <strong>不會自動搜尋或加入新文獻</strong>（文獻仍由你挑）；文獻池回答不了的問題會標成「證據不足」並停在那裡。
        AI 的答案一律標「待驗證」，要你看過原文才算確認。整次可以按白板上的 ↶ 一次復原。
      </div>
      <div className="small" style={{ marginBottom: 8 }}>
        起點：{starts?.filter(Boolean).map((q) => `「${q!.text}」`).join('、') || '—'}
        {pool === 0 && <span style={{ color: 'var(--bad)' }}>（文獻池是空的，先檢索並選入文獻）</span>}
      </div>
      <div className="grid2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        {num('maxDepth', '往下追幾層', [1, 2, 3, 4], '起點是第 0 層；第 1 層是起點的追問')}
        {num('branch', '每張最多幾個追問', [1, 2, 3], '越多越廣，越少越深')}
        {num('maxNewNotes', '最多新增幾張便利貼', [3, 6, 10, 15, 20], '到了就不再追問，但會把已加的回答完')}
        {num('maxAICalls', '最多用幾次 AI', [10, 20, 40, 60, 100], '快用完就停。Gemini 免費層每天的次數有限，先用小一點的數字試')}
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        估計：每張便利貼找答案約 1–{COST.answer} 次 AI、追問 1 次；這次最多約 {roughMax} 次。Gemini 免費層每分鐘次數有限，程式會自動等待，不用一直盯著。
      </div>

      {(running || steps.length > 0) && (
        <div className="auto-log" aria-live="polite">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong className="small">進度</strong>
            <span className="badge">已用 {calls} / {limits.maxAICalls} 次 AI</span>
          </div>
          {steps.map((s, i) => (
            <div key={i} className={'auto-step ' + s.kind} style={{ paddingLeft: s.depth * 14 }}>
              <span className="auto-icon">{KIND_ICON[s.kind]}</span>
              <span className="grow">{s.text}<span className="muted"> · {s.detail}</span></span>
            </div>
          ))}
          {status && <div className="small muted">⏳ {status}</div>}
        </div>
      )}
      {report && (
        <div className="howto" style={{ marginTop: 10 }}>
          <strong>停下來的原因：</strong>{STOP_TEXT[report.stop]}。新增 {report.newNoteIds.length} 張便利貼、用了 {report.aiCalls} 次 AI。
          接下來可以：在白板上看新的便利貼，把「待驗證」的答案回原文確認；不想追的標「不值得繼續」；證據不足的用「為這張補檢索」加文獻後再跑一次。
        </div>
      )}
    </Dialog>
  );
}
