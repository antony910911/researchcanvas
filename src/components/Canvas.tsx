import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  NodeResizer,
  NodeToolbar,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useOnSelectionChange,
  useReactFlow,
  useStore,
  type Connection,
  type Edge as FlowEdge,
  type Node,
  type NodeProps,
  type NodeChange,
} from '@xyflow/react';
import { staleReasons } from '../evidence/staleness';
import { useLiveQuery } from 'dexie-react-hooks';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { db } from '../db/db';
import { addEdge, createQuestion, deleteEdges, deleteQuestion, updateProject, updateQuestion } from '../db/repo';
import { redo, undo, undoable, useHistory } from '../db/history';
import { isTopicNode, topicNodeId } from '../domain/topic';
import { getActiveProvider } from '../ai/registry';
import { answerMany, notesNeedingAnswer } from '../services/questionService';
import { useToast } from './ui';
import { PURPOSES, purposeDef } from '../domain/purposes';
import type { Answer, InsightCard, Project, Question } from '../domain/types';
import { BOARD_COLORS, BOARD_PATTERNS, isDark, nextNoteColor, NOTE_COLORS, setLook, useLook } from '../look/look';
import { importSummary } from './ImportCheckView';
import QuestionEngineDialog from './QuestionEngineDialog';
import AutoResearchDialog from './AutoResearchDialog';
import { EXPLORE, ORIGIN_LABEL } from './explore';
import SynthesizeDialog, { EVIDENCE_LEVEL, INSIGHT_KIND } from './SynthesizeDialog';
import { CARD_W as INSIGHT_W, deleteCard, updateCard } from '../services/synthesisService';

interface QData extends Record<string, unknown> {
  q: Question;
  answer?: Answer;
  tilt: boolean;
  poolVersion: number;
  poolChunkCount?: number;
}
interface TData extends Record<string, unknown> {
  project: Project;
  papers: number;
  answered: number;
  notes: number;
  onOpenTopic: () => void;
  onAskAI: () => void;
}
interface IData extends Record<string, unknown> {
  card: InsightCard;
  titles: Map<string, string>;
  onShowSource: (questionId: string) => void;
}
type QNode = Node<QData, 'question'>;
type TNode = Node<TData, 'topic'>;
type INode = Node<IData, 'insight'>;
type AnyNode = QNode | TNode | INode;

const KIND_COLOR = { knowledge: '#1f7a3d', conflict: '#b3362c', hypothesis: '#6a5bb5', gap: '#2b5fae' } as const;

/** 白板上的修改都經過這裡，才能復原／重做 */
const edit = (q: Question, label: string, patch: Partial<Question>, key?: string) =>
  undoable(q.projectId, label, () => updateQuestion(q.id, patch), key);

export const DEFAULT_NOTE = NOTE_COLORS[0].color;
const CARD_W = 230;
const TOPIC_W = 520;

/** 依 id 決定一個固定的小角度，像隨手貼上去 */
function tiltOf(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return ((Math.abs(h) % 7) - 3) * 0.6;
}

/** 顏色選擇列：調色盤＋自訂 */
export function NoteSwatches({ value, onChange, size }: { value?: string | null; onChange: (c: string) => void; size?: number }) {
  // null = 目前沒有選任何顏色（例如選了彩虹）
  const cur = value === null ? null : (value ?? DEFAULT_NOTE).toLowerCase();
  const style = size ? { width: size, height: size } : undefined;
  return (
    <div className="swatches">
      {NOTE_COLORS.map((c) => (
        <button key={c.id} className={'swatch' + (cur === c.color ? ' on' : '')} style={{ ...style, background: c.color }} title={c.label} aria-label={c.label} onClick={() => onChange(c.color)} />
      ))}
 <label className={'swatch swatch-custom' + (cur && !NOTE_COLORS.some((c) => c.color === cur) ? ' on' : '')} style={style} title="自訂顏色">
        <input type="color" value={cur ?? DEFAULT_NOTE} onChange={(e) => onChange(e.target.value)} aria-label="自訂顏色" />
      </label>
    </div>
  );
}

/** 只有一張被選取時才顯示工具列（多選時不要疊一堆工具列） */
const useSoleSelected = (selected: boolean) => useStore((st) => selected && st.nodes.filter((n) => n.selected).length === 1);

const QuestionNode = memo(function QuestionNode({ id, data, selected, dragging }: NodeProps<QNode>) {
  const { q, answer, tilt, poolVersion, poolChunkCount } = data;
  const { deleteElements } = useReactFlow();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(q.text);
  const verified = answer?.evidence.filter((e) => e.verification === 'verified_quote').length ?? 0;
  const pending = answer?.claims.some((c) => c.status !== 'ok');
  const paperCount = new Set(answer?.evidence.filter((e) => e.verification === 'verified_quote').map((e) => e.paperId)).size;
  const staleWhy = answer ? staleReasons(answer, q.text, poolVersion, poolChunkCount) : [];
  const color = q.color ?? DEFAULT_NOTE;
  const sole = useSoleSelected(!!selected);

  const startEdit = () => {
    setDraft(q.text);
    setEditing(true);
  };
  const save = () => {
    setEditing(false);
    if (draft !== q.text) edit(q, '修改文字', { text: draft });
  };

  return (
    <>
      <NodeResizer
        isVisible={selected && !dragging}
        minWidth={170}
        minHeight={110}
        onResizeEnd={(_, p) => edit(q, '調整大小', { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), h: Math.round(p.height) })}
      />
      <NodeToolbar isVisible={sole && !dragging} position={Position.Top} offset={14}>
        <div className="note-toolbar">
          <NoteSwatches value={q.color} onChange={(c) => edit(q, '換顏色', { color: c }, 'color:' + q.id)} size={22} />
          <span className="sep" />
          <button className="btn ghost small" onClick={startEdit} title="編輯文字（或雙擊便利貼）">✎ 編輯</button>
          <button className="btn ghost small danger" onClick={() => deleteElements({ nodes: [{ id }] })} title="刪除">🗑</button>
        </div>
      </NodeToolbar>
      <div
        className={'qnode' + (selected ? ' selected' : '') + (isDark(color) ? '' : ' ink-dark') + (q.explore === 'dropped' ? ' dropped' : '')}
        style={{ ['--note' as string]: color, ['--tilt' as string]: tilt ? `${tiltOf(q.id)}deg` : '0deg' }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          startEdit();
        }}
      >
        <Handle type="target" position={Position.Top} />
        <Handle type="source" position={Position.Bottom} />
        <Handle type="source" position={Position.Right} id="r" />
        <Handle type="target" position={Position.Left} id="l" />
        {editing ? (
          <textarea
            className="qedit nodrag nowheel"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') setEditing(false);
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
            }}
            placeholder="寫下一個問題…"
          />
        ) : (
          <div className="qtext">{q.text || <span style={{ opacity: 0.55 }}>（雙擊寫下問題）</span>}</div>
        )}
        {q.purposes.length > 0 && (
          <div className="qtags">
            {q.purposes.map((t) => (
              <span key={t.purpose} className={`ptag p-${t.purpose}` + (t.source === 'ai' ? ' ai' : '')} title={t.source === 'ai' ? 'AI 建議（虛線）' : '已確認'}>
                {purposeDef(t.purpose).label}
              </span>
            ))}
          </div>
        )}
        {q.importCheck && (() => {
          const s = importSummary(q.importCheck);
          const contradicted = q.importCheck.claims.filter((c) => c.verdict === 'contradicted').length;
          return (
            <div className="qfoot">
              <span className="badge">ChatGPT</span>
              <span className="badge">引用 {q.importCheck.refs.length}</span>
              {s.verified > 0 && <span className="badge ok">一致 {s.verified}</span>}
              {s.mismatch > 0 && <span className="badge warn">不符 {s.mismatch}</span>}
              {s.not_found > 0 && <span className="badge bad">可能虛構 {s.not_found}</span>}
              {contradicted > 0 && <span className="badge bad">原文相反 {contradicted}</span>}
            </div>
          );
        })()}
        <div className="qfoot">
          {answer ? (
            <>
              <span className="badge" title="答案引用的文獻篇數">📄 {paperCount} 篇</span>
              <span className="badge">{verified} 段證據</span>
              {staleWhy.length > 0 && <span className="badge warn" title={`${staleWhy.join('\n')}\n按「重新回答」更新`}>需要重新查核</span>}
              {pending ? <span className="badge warn">證據待確認</span> : <span className="badge ok">引文已比對</span>}
              {answer.isMock && <span className="badge mock">MOCK</span>}
            </>
          ) : (
            !q.importCheck && <span className="badge">尚未對應文獻</span>
          )}
          {q.reviewStatus === 'verified' && <span className="badge solid">人工已審</span>}
          {q.explore && q.explore !== 'open' && <span className={'badge explore ' + EXPLORE[q.explore].cls} title="探索狀態">{EXPLORE[q.explore].icon} {EXPLORE[q.explore].label}</span>}
          {q.origin && <span className="badge" title={`AI 提出的${ORIGIN_LABEL[q.origin.by]}：${q.origin.why}`}>🧭{q.origin.isMock ? ' MOCK' : ''}</span>}
        </div>
      </div>
    </>
  );
});

const TopicNode = memo(function TopicNode({ data, selected }: NodeProps<TNode>) {
  const { project, papers, answered, notes, onOpenTopic, onAskAI } = data;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(project.topic);
  const save = () => {
    setEditing(false);
    if (draft !== project.topic) undoable(project.id, '修改研究主題', () => updateProject(project.id, { topic: draft }));
  };
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={320} minHeight={110}
        onResizeEnd={(_, p) => undoable(project.id, '調整主題大小', () => updateProject(project.id, { topicX: Math.round(p.x), topicY: Math.round(p.y), topicW: Math.round(p.width) }))} />
      <div className={'topic-node' + (selected ? ' selected' : '')} onDoubleClick={(e) => { e.stopPropagation(); setDraft(project.topic); setEditing(true); }}>
        <Handle type="source" position={Position.Bottom} />
        <div className="kicker">
          <span className="brand-logo" aria-hidden="true">
            <i style={{ background: 'var(--p-map)' }} /><i style={{ background: 'var(--p-method)' }} />
            <i style={{ background: 'var(--p-number)' }} /><i style={{ background: 'var(--p-gap)' }} />
          </span>
          研究主題 · {project.name}
        </div>
        {editing ? (
          <textarea className="qedit nodrag nowheel" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setEditing(false); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); }}
            placeholder="這個專案最一開始想回答的大問題…" />
        ) : (
          <div className="ttext">{project.topic || <span style={{ opacity: 0.5 }}>（雙擊寫下這個專案的研究主題）</span>}</div>
        )}
        <div className="tfoot">
          <span className="badge">文獻池 v{project.currentPoolVersion} · {papers} 篇</span>
          <span className="badge">{answered}/{notes} 張便利貼已對應文獻</span>
          <span style={{ flex: 1 }} />
          <button className="btn small nodrag" onClick={onAskAI} title="依主題與研究目的，請 AI 提出第一輪問題">🧭 AI 提問</button>
          <button className="btn small nodrag" onClick={onOpenTopic}>🔍 主題與檢索</button>
        </div>
      </div>
    </>
  );
});

/** 知識收斂產生的卡片：知識／矛盾／假說／未解問題，連回來源便利貼 */
const InsightNode = memo(function InsightNode({ id, data, selected, dragging }: NodeProps<INode>) {
  const { card, titles, onShowSource } = data;
  const { deleteElements } = useReactFlow();
  const [showSrc, setShowSrc] = useState(false);
  const sole = useSoleSelected(!!selected);
  const kind = INSIGHT_KIND[card.kind];
  const lvl = EVIDENCE_LEVEL[card.evidenceLevel];
  const claims = card.sources.reduce((n, s) => n + s.claimIds.length, 0);
  return (
    <>
      <NodeToolbar isVisible={sole && !dragging} position={Position.Top} offset={14}>
        <div className="note-toolbar">
          <button className={'btn ghost small' + (showSrc ? ' on' : '')} onClick={() => setShowSrc((v) => !v)} title="這張卡片依據的便利貼">← 來源 {card.sources.length}</button>
          <span className="sep" />
          <button className="btn ghost small danger" onClick={() => deleteElements({ nodes: [{ id }] })} title="刪除這張卡片（不影響便利貼）">🗑</button>
        </div>
      </NodeToolbar>
      <NodeToolbar isVisible={sole && showSrc && !dragging} position={Position.Bottom} offset={10}>
        <div className="isources">
          {card.sources.map((s) => (
            <button key={s.questionId} className="btn ghost small" onClick={() => onShowSource(s.questionId)} title="打開這張便利貼的答案與證據">
              ← {titles.get(s.questionId) || '（已刪除的便利貼）'}{s.claimIds.length ? `（${s.claimIds.length} 個結論）` : ''}
            </button>
          ))}
        </div>
      </NodeToolbar>
      <div className={`inode kind-${card.kind}` + (selected ? ' selected' : '')}>
        <Handle type="target" position={Position.Left} id="l" />
        <Handle type="target" position={Position.Top} />
        <Handle type="source" position={Position.Bottom} />
        <div className="ihead">{kind.icon} {kind.label}卡</div>
        <div className="ititle">{card.title}</div>
        <div className="ibody">{card.body}</div>
        <div className="ifoot">
          <span className={'badge ' + lvl.cls} title={lvl.title}>{lvl.label}</span>
          <span className="badge" title="依據的便利貼與答案結論">{card.sources.length} 張便利貼{claims ? ` · ${claims} 個結論` : ''}</span>
          {card.isMock && <span className="badge mock">MOCK</span>}
        </div>
      </div>
    </>
  );
});

const nodeTypes = { question: QuestionNode, topic: TopicNode, insight: InsightNode };
const isNote = (n: { id: string; type?: string }) => n.type === 'question' && !isTopicNode(n.id);

const PATTERN: Record<string, { variant: BackgroundVariant; gap: number | [number, number]; size: number } | null> = {
  dots: { variant: BackgroundVariant.Dots, gap: 24, size: 2 },
  grid: { variant: BackgroundVariant.Lines, gap: 32, size: 1 },
  lines: { variant: BackgroundVariant.Lines, gap: [100000, 32], size: 1 },
  none: null,
};

function BoardMenu({ onClose }: { onClose: () => void }) {
  const look = useLook();
  return (
    <div className="board-pop" onMouseDown={(e) => e.stopPropagation()}>
      <div className="lbl">白板顏色</div>
      <div className="swatches">
        {BOARD_COLORS.map((c) => (
          <button key={c.id} className={'swatch' + (look.boardColor === c.color ? ' on' : '')} style={{ background: c.color }} title={c.label} aria-label={c.label} onClick={() => setLook({ boardColor: c.color })} />
        ))}
        <label className={'swatch swatch-custom' + (BOARD_COLORS.some((c) => c.color === look.boardColor) ? '' : ' on')} title="自訂顏色">
          <input type="color" value={look.boardColor} onChange={(e) => setLook({ boardColor: e.target.value })} aria-label="自訂白板顏色" />
        </label>
      </div>
      <div className="lbl">底紋</div>
      <div className="row" style={{ gap: 6 }}>
        {BOARD_PATTERNS.map((p) => (
          <button key={p.id} className={'chip' + (look.boardPattern === p.id ? ' on' : '')} onClick={() => setLook({ boardPattern: p.id })}>{p.label}</button>
        ))}
      </div>
      <div className="lbl">新便利貼的顏色</div>
      <div className="swatches">
        <button className={'swatch rainbow' + (look.noteColor === 'rainbow' ? ' on' : '')} title="彩虹（輪流）" aria-label="彩虹輪流" onClick={() => setLook({ noteColor: 'rainbow' })} />
        <NoteSwatches value={look.noteColor === 'rainbow' ? null : look.noteColor} onChange={(c) => setLook({ noteColor: c })} />
      </div>
      <label className="row small" style={{ marginTop: 10, gap: 6 }}>
        <input type="checkbox" checked={look.tilt} onChange={(e) => setLook({ tilt: e.target.checked })} />
        便利貼微微傾斜（像真的貼在白板上）
      </label>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
        <button className="btn small" onClick={onClose}>完成</button>
      </div>
    </div>
  );
}

const isTyping = (el: EventTarget | null) => {
  const t = el as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
};

export default function Canvas({ project, selected, onSelect, onOpenTopic }: {
  project: Project; selected: string | null; onSelect: (id: string | null) => void; onOpenTopic: () => void;
}) {
  const projectId = project.id;
  const { screenToFlowPosition, fitView, setCenter, getViewport } = useReactFlow();
  const toast = useToast();
  const wrapRef = useRef<HTMLDivElement>(null);
  const look = useLook();
  const [menu, setMenu] = useState(false);
  const [qeOpen, setQeOpen] = useState(false);
  const [autoStart, setAutoStart] = useState<string[] | null>(null);
  const [batch, setBatch] = useState<string | null>(null);
  const [boxMode, setBoxMode] = useState(false);
  const [multi, setMulti] = useState<string[]>([]);
  const [synth, setSynth] = useState<{ ids: string[]; scope: 'selection' | 'board' } | null>(null);
  const batchSignal = useRef<{ cancelled: boolean } | null>(null);
  const hist = useHistory(projectId);
  const topicId = topicNodeId(projectId);

  const questions = useLiveQuery(() => db.questions.where('projectId').equals(projectId).toArray(), [projectId]);
  const edges = useLiveQuery(() => db.edges.where('projectId').equals(projectId).toArray(), [projectId]);
  const cards = useLiveQuery(() => db.cards.where('projectId').equals(projectId).toArray(), [projectId]);
  const poolCount = useLiveQuery(
    () => db.poolEntries.where('[projectId+poolVersion]').equals([projectId, project.currentPoolVersion]).count(),
    [projectId, project.currentPoolVersion],
  );
  // 文獻池裡的段落數：補上全文後變多，舊答案就標成需要重新查核
  const poolChunkCount = useLiveQuery(async () => {
    const ids = (await db.poolEntries.where('[projectId+poolVersion]').equals([projectId, project.currentPoolVersion]).toArray()).map((e) => e.paperId);
    return ids.length ? db.chunks.where('paperId').anyOf(ids).count() : 0;
  }, [projectId, project.currentPoolVersion]);
  const answers = useLiveQuery(async () => {
    const ids = (questions ?? []).map((q) => q.latestAnswerId).filter((x): x is string => !!x);
    const list = await db.answers.bulkGet(ids);
    return new Map(list.filter((a): a is Answer => !!a).map((a) => [a.id, a]));
  }, [questions]);

  /** 主題便利貼的位置：拖過就用存下來的位置，否則放在所有便利貼正上方 */
  const topicPos = (() => {
    if (project.topicX !== undefined && project.topicY !== undefined) return { x: project.topicX, y: project.topicY };
    const qs = questions ?? [];
    if (!qs.length) return { x: -TOPIC_W / 2, y: -260 };
    const minX = Math.min(...qs.map((q) => q.x));
    const maxX = Math.max(...qs.map((q) => q.x + (q.w ?? CARD_W)));
    const minY = Math.min(...qs.map((q) => q.y));
    return { x: Math.round((minX + maxX) / 2 - TOPIC_W / 2), y: minY - 250 };
  })();

  const [nodes, setNodes, onNodesChangeBase] = useNodesState<AnyNode>([]);

  // 資料庫 → 畫布節點（保留拖拉、縮放中的本地狀態）
  // 選取狀態：外部的 selected 改變時才重設，其他時候保留（框選的多張不會被洗掉）
  const lastSelected = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!questions) return;
    const answered = questions.filter((q) => q.latestAnswerId).length;
    const selChanged = lastSelected.current !== selected;
    lastSelected.current = selected;
    const titles = new Map(questions.map((q) => [q.id, q.text]));
    setNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]));
      const sel = (id: string, isQuestion: boolean) =>
        !selChanged ? !!prevMap.get(id)?.selected : selected ? id === selected : isQuestion ? false : !!prevMap.get(id)?.selected;
      const tp = prevMap.get(topicId);
      const tBusy = tp?.dragging || tp?.resizing;
      const topic: TNode = {
        id: topicId,
        type: 'topic',
        position: tBusy ? tp!.position : topicPos,
        data: { project, papers: poolCount ?? 0, answered, notes: questions.length, onOpenTopic, onAskAI: () => setQeOpen(true) },
        selected: sel(topicId, false),
        deletable: false,
        width: tBusy ? tp!.width : project.topicW ?? TOPIC_W,
        measured: tp?.measured,
      };
      return [
        topic,
        ...questions.map((q): QNode => {
          const p = prevMap.get(q.id);
          const busy = p?.dragging || p?.resizing;
          return {
            id: q.id,
            type: 'question' as const,
            position: busy ? p!.position : { x: q.x, y: q.y },
            data: { q, answer: q.latestAnswerId ? answers?.get(q.latestAnswerId) : undefined, tilt: look.tilt, poolVersion: project.currentPoolVersion, poolChunkCount },
            selected: sel(q.id, true),
            width: busy ? p!.width : q.w ?? CARD_W,
            height: busy ? p!.height : q.h,
            measured: p?.measured,
          };
        }),
        ...(cards ?? []).map((c): INode => {
          const p = prevMap.get(c.id);
          return {
            id: c.id,
            type: 'insight' as const,
            position: p?.dragging ? p.position : { x: c.x, y: c.y },
            data: { card: c, titles, onShowSource: onSelect },
            selected: sel(c.id, false),
            width: c.w ?? INSIGHT_W,
            measured: p?.measured,
          };
        }),
      ];
    });
  }, [questions, answers, cards, selected, setNodes, look.tilt, project, poolCount, poolChunkCount, onOpenTopic]); // eslint-disable-line react-hooks/exhaustive-deps

  const [flowEdges, setFlowEdges, onEdgesChangeBase] = useEdgesState<FlowEdge>([]);
  useEffect(() => {
    if (!edges) return;
    setFlowEdges((prev) => {
      const sel = new Set(prev.filter((e) => e.selected).map((e) => e.id));
      return edges.map((e) => ({ id: e.id, source: e.source, target: e.target, label: e.label || undefined, selected: sel.has(e.id), className: isTopicNode(e.source) ? 'from-topic' : undefined }));
    });
  }, [edges, setFlowEdges]);

  const onNodesChange = useCallback(
    (changes: NodeChange<AnyNode>[]) => onNodesChangeBase(changes.filter((c) => c.type !== 'remove')),
    [onNodesChangeBase],
  );

  // 只選一張便利貼時打開它的答案；選了多張（Shift 點選或框選）就記下來給知識收斂用
  useOnSelectionChange({
    onChange: useCallback(({ nodes: ns }: { nodes: Node[] }) => {
      const notes = ns.filter(isNote).map((n) => n.id);
      setMulti(notes);
      if (ns.length === 1 && notes.length === 1) onSelect(notes[0]);
      else if (ns.length === 1 && isTopicNode(ns[0].id)) onSelect(null);
    }, [onSelect]),
  });

  const openSynthesis = () => {
    if (multi.length >= 2) return setSynth({ ids: multi, scope: 'selection' });
    setSynth({ ids: (questions ?? []).filter((q) => q.text.trim()).map((q) => q.id), scope: 'board' });
  };

  const onConnect = useCallback((c: Connection) => {
    if (c.source && c.target && !isTopicNode(c.target)) undoable(projectId, '建立關聯', () => addEdge(projectId, c.source, c.target));
    else if (c.source && c.target && isTopicNode(c.target)) undoable(projectId, '建立關聯', () => addEdge(projectId, c.target, c.source));
  }, [projectId]);

  const addAt = useCallback(async (x: number, y: number) => {
    const q = await undoable(projectId, '新增便利貼', () => createQuestion(projectId, '', x - CARD_W / 2, y - 50, nextNoteColor()));
    onSelect(q.id);
  }, [projectId, onSelect]);

  const addCenter = () => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const p = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    // 稍微錯開，避免完全重疊
    const jitter = ((questions?.length ?? 0) % 5) * 26;
    addAt(p.x + jitter, p.y + jitter);
  };

  /** 依研究目的整理成四欄（未分類放最右），主題放在正上方 */
  const arrangeByPurpose = async () => {
    if (!questions) return;
    const cols = [...PURPOSES.map((p) => p.id), 'none'] as const;
    await undoable(projectId, '依目的排列', async () => {
      const counters = new Map<string, number>();
      for (const q of questions) {
        const key = q.purposes[0]?.purpose ?? 'none';
        const col = cols.indexOf(key);
        const row = counters.get(key) ?? 0;
        counters.set(key, row + 1);
        await updateQuestion(q.id, { x: col * (CARD_W + 90), y: row * 190 });
      }
      const width = cols.length * (CARD_W + 90) - 90;
      await updateProject(projectId, { topicX: Math.round(width / 2 - (project.topicW ?? TOPIC_W) / 2), topicY: -250 });
    });
    setTimeout(() => fitView({ padding: 0.2, duration: 300 }), 50);
  };

  const doUndo = useCallback(async () => {
    const label = await undo(projectId);
    if (label) toast(`已復原：${label}`);
  }, [projectId, toast]);
  const doRedo = useCallback(async () => {
    const label = await redo(projectId);
    if (label) toast(`已重做：${label}`);
  }, [projectId, toast]);

  // ⌘Z／Ctrl+Z 復原，⌘⇧Z／Ctrl+Y 重做（正在打字時交給輸入框自己處理）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || isTyping(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); doRedo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doUndo, doRedo]);

  /** 讓還沒對應文獻（或文獻池已更新）的便利貼，逐張在文獻池中檢索並回答 */
  const answerAll = async () => {
    if (batch) {
      if (batchSignal.current) batchSignal.current.cancelled = true;
      return;
    }
    const { todo, total } = await notesNeedingAnswer(projectId);
    if (!total) return toast('白板上還沒有寫了問題的便利貼', true);
    if (!poolCount) return toast('文獻池是空的：先按主題便利貼上的「主題與檢索」加入文獻', true);
    let ids = todo;
    if (!ids.length) {
      if (!window.confirm(`${total} 張便利貼都已用目前的文獻池回答過。要全部重新檢索一次嗎？（舊答案會保留成舊版本）`)) return;
      ids = (questions ?? []).filter((q) => q.text.trim()).map((q) => q.id);
    }
    const provider = getActiveProvider();
    const signal = { cancelled: false };
    batchSignal.current = signal;
    try {
      const r = await answerMany(provider, ids, (d, t) => setBatch(`對應文獻 ${Math.min(d + 1, t)}/${t}…`), signal);
      const tail = r.failed.length ? `，${r.failed.length} 張失敗（${r.failed[0].error}）` : '';
      toast(`${signal.cancelled ? '已停止。' : ''}${r.ok} 張便利貼已在文獻池找到答案與出處${tail}${provider.isMock ? '（MOCK）' : ''}`, r.failed.length > 0);
    } finally {
      setBatch(null);
      batchSignal.current = null;
    }
  };

  // 切換專案後，第一次載入時自動全覽
  const fittedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!questions || fittedFor.current === projectId) return;
    // 還沒有便利貼時只看主題；等便利貼出現（例如剛建立示範專案）再全覽一次
    if (questions.length) fittedFor.current = projectId;
    setTimeout(() => fitView({ padding: 0.25, maxZoom: 1 }), 120);
  }, [questions, projectId, fitView]);

  // 選取的便利貼不在畫面時，移到中心
  useEffect(() => {
    if (!selected || !questions) return;
    const q = questions.find((x) => x.id === selected);
    const el = wrapRef.current;
    if (!q || !el) return;
    const { x, y, zoom } = getViewport();
    const sx = q.x * zoom + x;
    const sy = q.y * zoom + y;
    if (sx < 0 || sy < 0 || sx > el.clientWidth - 100 || sy > el.clientHeight - 60) setCenter(q.x + CARD_W / 2, q.y + 50, { zoom, duration: 300 });
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const pattern = PATTERN[look.boardPattern];
  const nextColor = look.noteColor === 'rainbow' ? null : look.noteColor;
  const dark = isDark(look.boardColor);

  return (
    <div
      ref={wrapRef}
      style={{ position: 'absolute', inset: 0 }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).classList.contains('react-flow__pane')) return;
        const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
        addAt(p.x, p.y);
      }}
    >
      <ReactFlow<AnyNode>
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        colorMode={dark ? 'dark' : 'light'}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_, node, dragged) => {
          const moved = dragged.length ? dragged : [node];
          undoable(projectId, moved.length > 1 ? `移動 ${moved.length} 張便利貼` : '移動便利貼', async () => {
            for (const n of moved) {
              const pos = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
              if (isTopicNode(n.id)) await updateProject(projectId, { topicX: pos.x, topicY: pos.y });
              else if (n.type === 'insight') await updateCard(n.id, pos);
              else await updateQuestion(n.id, pos);
            }
          });
        }}
        onEdgesChange={(changes) => onEdgesChangeBase(changes.filter((c) => c.type !== 'remove'))}
        onBeforeDelete={async ({ nodes: ns }) => {
          const notes = ns.filter(isNote);
          // 刪除可以按「復原」救回來，所以只在一次刪很多張時確認
          return notes.length < 3 || window.confirm(`刪除 ${notes.length} 張便利貼及其答案、關聯？（可以按 ↶ 復原）`);
        }}
        onDelete={({ nodes: ns, edges: es }) => {
          const notes = ns.filter(isNote);
          const insights = ns.filter((n) => n.type === 'insight');
          if (!notes.length && !insights.length && !es.length) return;
          const label = notes.length ? `刪除 ${notes.length} 張便利貼` : insights.length ? `刪除 ${insights.length} 張知識卡` : '刪除關聯';
          undoable(projectId, label, async () => {
            for (const n of notes) await deleteQuestion(n.id);
            for (const n of insights) await deleteCard(n.id);
            if (es.length) await deleteEdges(es.map((e) => e.id));
          });
          if (notes.length) onSelect(null);
        }}
        onConnect={onConnect}
        onPaneClick={() => {
          onSelect(null);
          setMenu(false);
        }}
        connectionMode={ConnectionMode.Loose}
        defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: dark ? 'rgba(255,255,255,.6)' : 'rgba(30,34,42,.55)' } }}
        zoomOnDoubleClick={false}
        panOnScroll
        zoomOnPinch
        minZoom={0.15}
        maxZoom={2.5}
        fitView
        fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
        deleteKeyCode={['Backspace', 'Delete']}
        multiSelectionKeyCode={['Meta', 'Shift', 'Control']}
        selectionOnDrag={boxMode}
        panOnDrag={boxMode ? [1, 2] : true}
        proOptions={{ hideAttribution: true }}
      >
        {pattern && <Background variant={pattern.variant} gap={pattern.gap} size={pattern.size} color="var(--board-ink)" />}
        <Controls showInteractive={false} position="bottom-right" />
        <MiniMap pannable zoomable position="top-right" bgColor="var(--board)"
          nodeColor={(n) => (n.type === 'topic' ? '#f2f4f7' : n.type === 'insight' ? KIND_COLOR[(n.data as IData).card.kind] : (n.data as QData).q.color ?? DEFAULT_NOTE)}
          nodeBorderRadius={6} maskColor={dark ? 'rgba(0,0,0,.45)' : 'rgba(30,34,42,.08)'} style={{ width: 150, height: 96 }} />
      </ReactFlow>

      <div className="board-dock" role="toolbar" aria-label="白板工具">
        <button className="btn icon" onClick={doUndo} disabled={!hist.canUndo} title={hist.undoLabel ? `復原：${hist.undoLabel}（⌘Z／Ctrl+Z）` : '復原（⌘Z／Ctrl+Z）'} aria-label="復原">↶</button>
        <button className="btn icon" onClick={doRedo} disabled={!hist.canRedo} title={hist.redoLabel ? `重做：${hist.redoLabel}（⌘⇧Z／Ctrl+Y）` : '重做（⌘⇧Z／Ctrl+Y）'} aria-label="重做">↷</button>
        <span className="sep" />
        <button className="btn primary" onClick={addCenter} title="新增便利貼（也可以雙擊白板空白處）">
          <span className="dot" style={{ background: nextColor ?? 'conic-gradient(#2b5fae, #1f7a3d, #8f7d1c, #a3322a, #5b4f99, #2b5fae)' }} />
          新增便利貼
        </button>
        <button className={'btn' + (batch ? ' on' : '')} onClick={answerAll}
          title={batch ? '按一下停止' : '讓每張還沒對應文獻（或文獻池已更新）的便利貼，在文獻池中檢索並回答，答案每句都連回原文'}>
          {batch ?? '📚 對應文獻'}
        </button>
        <button className="btn" onClick={() => setQeOpen(true)} title="依主題與研究目的，請 AI 提出第一輪問題（建立地圖、找方法、找數字、找缺口）">🧭 AI 提問</button>
        <button className="btn" onClick={() => setAutoStart(selected && questions?.some((q) => q.id === selected) ? [selected] : (questions ?? []).filter((q) => q.text.trim() && (q.explore ?? 'open') === 'open').map((q) => q.id))}
          title="從選取的便利貼（沒選就從所有「尚未探索」的）出發，自動找答案、追問、一層層往下，碰到你設的上限就停">🤖 自動研究</button>
        <button className="btn" onClick={openSynthesis}
          title={multi.length >= 2 ? `把選取的 ${multi.length} 張便利貼整理成知識卡、矛盾卡、假說卡與未解問題` : '把整張白板的便利貼整理成知識卡、矛盾卡、假說卡與未解問題（想只整理一群：先框選）'}>
          🧩 知識收斂{multi.length >= 2 ? `（${multi.length}）` : ''}
        </button>
        <button className={'btn' + (boxMode ? ' on' : '')} onClick={() => setBoxMode((v) => !v)}
          title={boxMode ? '框選模式：拖拉選取多張便利貼（再按一次回到拖拉移動白板）' : '開啟框選：拖拉一個框選取多張便利貼（電腦也可以按住 Shift 拖拉）'}>⬚ 框選</button>
        <button className="btn" onClick={arrangeByPurpose} title="依研究目的排成四欄">依目的排列</button>
        <button className="btn" onClick={() => fitView({ padding: 0.2, duration: 300 })} title="看到所有便利貼">全覽</button>
        <button className={'btn' + (menu ? ' on' : '')} onClick={() => setMenu((v) => !v)} title="白板顏色、底紋、便利貼顏色">🎨 白板</button>
      </div>
      {menu && <BoardMenu onClose={() => setMenu(false)} />}
      {qeOpen && (
        <QuestionEngineDialog project={project} poolSize={poolCount ?? 0} onClose={() => setQeOpen(false)}
          onPlaced={() => setTimeout(() => fitView({ padding: 0.2, duration: 300 }), 120)} />
      )}
      {synth && (
        <SynthesizeDialog projectId={projectId} questionIds={synth.ids} scope={synth.scope} onClose={() => setSynth(null)}
          onPlaced={() => setTimeout(() => fitView({ padding: 0.2, duration: 300 }), 120)} />
      )}
      {autoStart && <AutoResearchDialog projectId={projectId} startIds={autoStart} onClose={() => setAutoStart(null)} />}
      {questions && questions.length === 0 && (
        <div className="canvas-hint">不知道從哪裡問起？按 <b>🧭 AI 提問</b> 讓 AI 依四種研究目的先提出第一輪問題；或雙擊白板任何地方自己新增一張</div>
      )}
    </div>
  );
}
