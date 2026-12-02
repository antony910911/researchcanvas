import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  Handle,
  MiniMap,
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
import { memo, useCallback, useEffect, useRef } from 'react';
import { db } from '../db/db';
import { addEdge, createQuestion, deleteEdges, deleteQuestion, updateQuestion } from '../db/repo';
import { PURPOSES, purposeDef } from '../domain/purposes';
import type { Answer, Question } from '../domain/types';
import { importSummary } from './ImportCheckView';

interface QData extends Record<string, unknown> {
  q: Question;
  answer?: Answer;
}
type QNode = Node<QData, 'question'>;

const QuestionNode = memo(function QuestionNode({ data, selected }: NodeProps<QNode>) {
  const { q, answer } = data;
  const verified = answer?.evidence.filter((e) => e.verification === 'verified_quote').length ?? 0;
  const pending = answer?.claims.some((c) => c.status !== 'ok');
  return (
    <div className={'qnode' + (selected ? ' selected' : '')}>
      <Handle type="target" position={Position.Top} />
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" position={Position.Right} id="r" />
      <Handle type="target" position={Position.Left} id="l" />
      <div className="qtext">{q.text || <span className="muted">（空白問題）</span>}</div>
      {q.purposes.length > 0 && (
        <div className="qtags">
          {q.purposes.map((t) => (
            <span key={t.purpose} className={'ptag' + (t.source === 'ai' ? ' ai' : '')} title={t.source === 'ai' ? 'AI 建議（虛線）' : '已確認'}>
              {purposeDef(t.purpose).label}
            </span>
          ))}
        </div>
      )}
      {q.importCheck && (() => {
        const s = importSummary(q.importCheck);
        return (
          <div className="qfoot">
            <span className="badge">ChatGPT</span>
            <span className="badge">引用 {q.importCheck.refs.length}</span>
            {s.verified > 0 && <span className="badge ok">一致 {s.verified}</span>}
            {s.mismatch > 0 && <span className="badge warn">不符 {s.mismatch}</span>}
            {s.not_found > 0 && <span className="badge bad">可能虛構 {s.not_found}</span>}
            {(() => {
              const n = q.importCheck.claims.filter((c) => c.verdict === 'contradicted').length;
              return n > 0 && <span className="badge bad">原文相反 {n}</span>;
            })()}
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
  );
});

const nodeTypes = { question: QuestionNode };

const CARD_W = 220;

export default function Canvas({ projectId, selected, onSelect }: { projectId: string; selected: string | null; onSelect: (id: string | null) => void }) {
  const { screenToFlowPosition, fitView, setCenter, getViewport } = useReactFlow();
  const wrapRef = useRef<HTMLDivElement>(null);

  const questions = useLiveQuery(() => db.questions.where('projectId').equals(projectId).toArray(), [projectId]);
  const edges = useLiveQuery(() => db.edges.where('projectId').equals(projectId).toArray(), [projectId]);
  const answers = useLiveQuery(async () => {
    const ids = (questions ?? []).map((q) => q.latestAnswerId).filter((x): x is string => !!x);
    const list = await db.answers.bulkGet(ids);
    return new Map(list.filter((a): a is Answer => !!a).map((a) => [a.id, a]));
  }, [questions]);

  const [nodes, setNodes, onNodesChangeBase] = useNodesState<QNode>([]);

  // 資料庫 → 畫布節點（保留拖拉中的本地位置）
  useEffect(() => {
    if (!questions) return;
    setNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]));
      return questions.map((q) => {
        const p = prevMap.get(q.id);
        return {
          id: q.id,
          type: 'question' as const,
          position: p?.dragging ? p.position : { x: q.x, y: q.y },
          data: { q, answer: q.latestAnswerId ? answers?.get(q.latestAnswerId) : undefined },
          selected: q.id === selected,
          width: p?.width,
          height: p?.height,
          measured: p?.measured,
        };
      });
    });
  }, [questions, answers, selected, setNodes]);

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
    const q = await createQuestion(projectId, '', x - CARD_W / 2, y - 40);
    onSelect(q.id);
  }, [projectId, onSelect]);

  const addCenter = () => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const p = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    // 稍微錯開，避免完全重疊
    const jitter = ((questions?.length ?? 0) % 5) * 24;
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
      await updateQuestion(q.id, { x: col * (CARD_W + 80), y: row * 170 });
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
      <div className="canvas-tools">
        <button className="btn primary" onClick={addCenter}>＋ 新增問題</button>
        <button className="btn" onClick={arrangeByPurpose} title="依研究目的排成四欄">依目的排列</button>
        <button className="btn" onClick={() => fitView({ padding: 0.2, duration: 300 })}>全覽</button>
      </div>
      <ReactFlow<QNode>
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_, node, dragged) => {
          for (const n of dragged.length ? dragged : [node]) updateQuestion(n.id, { x: n.position.x, y: n.position.y });
        }}
        onEdgesChange={(changes) => onEdgesChangeBase(changes.filter((c) => c.type !== 'remove'))}
        onBeforeDelete={async ({ nodes: ns }) => ns.length === 0 || window.confirm(`刪除 ${ns.length} 張便利貼及其答案、關聯？`)}
        onNodesDelete={(ns) => {
          ns.forEach((n) => deleteQuestion(n.id));
          onSelect(null);
        }}
        onEdgesDelete={(es) => deleteEdges(es.map((e) => e.id))}
        onConnect={onConnect}
        onPaneClick={() => onSelect(null)}
        connectionMode={ConnectionMode.Loose}
        zoomOnDoubleClick={false}
        minZoom={0.15}
        maxZoom={2.5}
        fitView
        fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
        deleteKeyCode={['Backspace', 'Delete']}
        multiSelectionKeyCode={['Meta', 'Shift', 'Control']}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="#cfcec9" />
        <Controls showInteractive={false} position="bottom-right" />
        <MiniMap pannable zoomable position="top-right" nodeColor="#e6e2d3" maskColor="rgba(244,244,242,.7)" style={{ width: 140, height: 90, background: "#fafaf8" }} />
      </ReactFlow>
      {questions && questions.length === 0 && <div className="canvas-hint">雙擊空白處或按「＋ 新增問題」建立便利貼；拖拉圓點建立關聯</div>}
    </div>
  );
}
