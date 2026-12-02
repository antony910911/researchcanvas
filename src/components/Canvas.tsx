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
  useReactFlow,
  type Connection,
  type Edge as FlowEdge,
  type Node,
  type NodeProps,
  type NodeChange,
} from '@xyflow/react';
import { useLiveQuery } from 'dexie-react-hooks';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { db } from '../db/db';
import { addEdge, createQuestion, deleteEdges, deleteQuestion, updateQuestion } from '../db/repo';
import { PURPOSES, purposeDef } from '../domain/purposes';
import type { Answer, Question } from '../domain/types';
import { BOARD_COLORS, BOARD_PATTERNS, isDark, nextNoteColor, NOTE_COLORS, setLook, useLook } from '../look/look';
import { importSummary } from './ImportCheckView';

interface QData extends Record<string, unknown> {
  q: Question;
  answer?: Answer;
  tilt: boolean;
}
type QNode = Node<QData, 'question'>;

export const DEFAULT_NOTE = NOTE_COLORS[0].color;
const CARD_W = 230;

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

const QuestionNode = memo(function QuestionNode({ id, data, selected, dragging }: NodeProps<QNode>) {
  const { q, answer, tilt } = data;
  const { deleteElements } = useReactFlow();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(q.text);
  const verified = answer?.evidence.filter((e) => e.verification === 'verified_quote').length ?? 0;
  const pending = answer?.claims.some((c) => c.status !== 'ok');
  const color = q.color ?? DEFAULT_NOTE;

  const startEdit = () => {
    setDraft(q.text);
    setEditing(true);
  };
  const save = () => {
    setEditing(false);
    if (draft !== q.text) updateQuestion(q.id, { text: draft });
  };

  return (
    <>
      <NodeResizer
        isVisible={selected && !dragging}
        minWidth={170}
        minHeight={110}
        onResizeEnd={(_, p) => updateQuestion(q.id, { x: p.x, y: p.y, w: Math.round(p.width), h: Math.round(p.height) })}
      />
      <NodeToolbar isVisible={selected && !dragging} position={Position.Top} offset={14}>
        <div className="note-toolbar">
          <NoteSwatches value={q.color} onChange={(c) => updateQuestion(q.id, { color: c })} size={22} />
          <span className="sep" />
          <button className="btn ghost small" onClick={startEdit} title="編輯文字（或雙擊便利貼）">✎ 編輯</button>
          <button className="btn ghost small danger" onClick={() => deleteElements({ nodes: [{ id }] })} title="刪除">🗑</button>
        </div>
      </NodeToolbar>
      <div
        className={'qnode' + (selected ? ' selected' : '') + (isDark(color) ? ' ink-light' : '')}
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
              <span className="badge">{verified} 段證據</span>
              {pending ? <span className="badge warn">證據待確認</span> : <span className="badge ok">引文已比對</span>}
              {answer.isMock && <span className="badge mock">MOCK</span>}
            </>
          ) : (
            !q.importCheck && <span className="badge">尚未檢索</span>
          )}
          {q.reviewStatus === 'verified' && <span className="badge solid">人工已審</span>}
        </div>
      </div>
    </>
  );
});

const nodeTypes = { question: QuestionNode };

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

export default function Canvas({ projectId, selected, onSelect }: { projectId: string; selected: string | null; onSelect: (id: string | null) => void }) {
  const { screenToFlowPosition, fitView, setCenter, getViewport } = useReactFlow();
  const wrapRef = useRef<HTMLDivElement>(null);
  const look = useLook();
  const [menu, setMenu] = useState(false);

  const questions = useLiveQuery(() => db.questions.where('projectId').equals(projectId).toArray(), [projectId]);
  const edges = useLiveQuery(() => db.edges.where('projectId').equals(projectId).toArray(), [projectId]);
  const answers = useLiveQuery(async () => {
    const ids = (questions ?? []).map((q) => q.latestAnswerId).filter((x): x is string => !!x);
    const list = await db.answers.bulkGet(ids);
    return new Map(list.filter((a): a is Answer => !!a).map((a) => [a.id, a]));
  }, [questions]);

  const [nodes, setNodes, onNodesChangeBase] = useNodesState<QNode>([]);

  // 資料庫 → 畫布節點（保留拖拉、縮放中的本地狀態）
  useEffect(() => {
    if (!questions) return;
    setNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]));
      return questions.map((q) => {
        const p = prevMap.get(q.id);
        const busy = p?.dragging || p?.resizing;
        return {
          id: q.id,
          type: 'question' as const,
          position: busy ? p!.position : { x: q.x, y: q.y },
          data: { q, answer: q.latestAnswerId ? answers?.get(q.latestAnswerId) : undefined, tilt: look.tilt },
          selected: q.id === selected,
          width: busy ? p!.width : q.w ?? CARD_W,
          height: busy ? p!.height : q.h,
          measured: p?.measured,
        };
      });
    });
  }, [questions, answers, selected, setNodes, look.tilt]);

  const [flowEdges, setFlowEdges, onEdgesChangeBase] = useEdgesState<FlowEdge>([]);
  useEffect(() => {
    if (!edges) return;
    setFlowEdges((prev) => {
      const sel = new Set(prev.filter((e) => e.selected).map((e) => e.id));
      return edges.map((e) => ({ id: e.id, source: e.source, target: e.target, label: e.label || undefined, selected: sel.has(e.id) }));
    });
  }, [edges, setFlowEdges]);

  const onNodesChange = useCallback(
    (changes: NodeChange<QNode>[]) => {
      onNodesChangeBase(changes.filter((c) => c.type !== 'remove'));
      for (const c of changes) {
        if (c.type === 'select' && c.selected) onSelect(c.id);
      }
    },
    [onNodesChangeBase, onSelect],
  );

  const onConnect = useCallback((c: Connection) => {
    if (c.source && c.target) addEdge(projectId, c.source, c.target);
  }, [projectId]);

  const addAt = useCallback(async (x: number, y: number) => {
    const q = await createQuestion(projectId, '', x - CARD_W / 2, y - 50, nextNoteColor());
    onSelect(q.id);
  }, [projectId, onSelect]);

  const addCenter = () => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const p = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    // 稍微錯開，避免完全重疊
    const jitter = ((questions?.length ?? 0) % 5) * 26;
    addAt(p.x + jitter, p.y + jitter);
  };

  /** 依研究目的整理成四欄（未分類放最右） */
  const arrangeByPurpose = async () => {
    if (!questions) return;
    const cols = [...PURPOSES.map((p) => p.id), 'none'] as const;
    const counters = new Map<string, number>();
    for (const q of questions) {
      const key = q.purposes[0]?.purpose ?? 'none';
      const col = cols.indexOf(key);
      const row = counters.get(key) ?? 0;
      counters.set(key, row + 1);
      await updateQuestion(q.id, { x: col * (CARD_W + 90), y: row * 190 });
    }
    setTimeout(() => fitView({ padding: 0.2, duration: 300 }), 50);
  };

  // 切換專案後，第一次載入便利貼時自動全覽
  const fittedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!questions?.length || fittedFor.current === projectId) return;
    fittedFor.current = projectId;
    setTimeout(() => fitView({ padding: 0.25, maxZoom: 1 }), 80);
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
      <ReactFlow<QNode>
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_, node, dragged) => {
          for (const n of dragged.length ? dragged : [node]) updateQuestion(n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) });
        }}
        onEdgesChange={(changes) => onEdgesChangeBase(changes.filter((c) => c.type !== 'remove'))}
        onBeforeDelete={async ({ nodes: ns }) => ns.length === 0 || window.confirm(`刪除 ${ns.length} 張便利貼及其答案、關聯？`)}
        onNodesDelete={(ns) => {
          ns.forEach((n) => deleteQuestion(n.id));
          onSelect(null);
        }}
        onEdgesDelete={(es) => deleteEdges(es.map((e) => e.id))}
        onConnect={onConnect}
        onPaneClick={() => {
          onSelect(null);
          setMenu(false);
        }}
        connectionMode={ConnectionMode.Loose}
        defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: '#b7a9d6' } }}
        zoomOnDoubleClick={false}
        panOnScroll
        zoomOnPinch
        minZoom={0.15}
        maxZoom={2.5}
        fitView
        fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
        deleteKeyCode={['Backspace', 'Delete']}
        multiSelectionKeyCode={['Meta', 'Shift', 'Control']}
        proOptions={{ hideAttribution: true }}
      >
        {pattern && <Background variant={pattern.variant} gap={pattern.gap} size={pattern.size} color="var(--board-ink)" />}
        <Controls showInteractive={false} position="bottom-right" />
        <MiniMap pannable zoomable position="top-right" bgColor="var(--board)" nodeColor={(n) => (n.data as QData).q.color ?? DEFAULT_NOTE} nodeBorderRadius={6} maskColor="rgba(46,42,53,.08)" style={{ width: 150, height: 96 }} />
      </ReactFlow>

      <div className="board-dock" role="toolbar" aria-label="白板工具">
        <button className="btn primary" onClick={addCenter} title="新增便利貼（也可以雙擊白板空白處）">
          <span className="dot" style={{ background: nextColor ?? 'conic-gradient(#fff1a8, #ffd3e2, #cfe5ff, #c8f1dc, #fff1a8)' }} />
          新增便利貼
        </button>
        <button className="btn" onClick={arrangeByPurpose} title="依研究目的排成四欄">依目的排列</button>
        <button className="btn" onClick={() => fitView({ padding: 0.2, duration: 300 })} title="看到所有便利貼">全覽</button>
        <button className={'btn' + (menu ? ' on' : '')} onClick={() => setMenu((v) => !v)} title="白板顏色、底紋、便利貼顏色">🎨 白板</button>
      </div>
      {menu && <BoardMenu onClose={() => setMenu(false)} />}
      {questions && questions.length === 0 && (
        <div className="canvas-hint">雙擊白板任何地方貼一張便利貼 ✨ 拖曳便利貼邊緣的圓點可以連線</div>
      )}
    </div>
  );
}
