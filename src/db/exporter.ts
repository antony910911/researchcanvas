import { purposeDef } from '../domain/purposes';
import type { Answer, ChatImport, Chunk, Edge, ID, InsightCard, ModelRun, Paper, PoolEntry, Project, Question, SearchRun } from '../domain/types';
import { db } from './db';

export const EXPORT_FORMAT = 'research-canvas-export';
export const EXPORT_VERSION = 1;

export interface ExportBundle {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  project: Project;
  searchRuns: SearchRun[];
  poolEntries: PoolEntry[];
  papers: Paper[];
  chunks: Chunk[];
  questions: Question[];
  answers: Answer[];
  edges: Edge[];
  modelRuns: ModelRun[];
  imports?: ChatImport[];
  /** 知識收斂卡片（舊版匯出檔沒有） */
  cards?: InsightCard[];
}

/** 去掉同步用的內部欄位 _mt */
function clean<T>(rows: T[]): T[] {
  return rows.map((r) => {
    const { _mt, ...rest } = r as T & { _mt?: number };
    void _mt;
    return rest as T;
  });
}

export async function exportProject(projectId: ID): Promise<ExportBundle> {
  const project = clean([await db.projects.get(projectId)].filter((p): p is Project => !!p))[0];
  if (!project) throw new Error('找不到專案');
  const poolEntries = await db.poolEntries.where('projectId').equals(projectId).toArray();
  const searchRuns = await db.searchRuns.where('projectId').equals(projectId).toArray();
  const paperIds = [...new Set([...poolEntries.map((e) => e.paperId), ...searchRuns.flatMap((r) => r.resultPaperIds)])];
  const papers = (await db.papers.bulkGet(paperIds)).filter((p): p is Paper => !!p);
  const chunks = await db.chunks.where('paperId').anyOf(paperIds).toArray();
  const questions = await db.questions.where('projectId').equals(projectId).toArray();
  const answers = await db.answers.where('questionId').anyOf(questions.map((q) => q.id)).toArray();
  const edges = await db.edges.where('projectId').equals(projectId).toArray();
  const modelRuns = await db.modelRuns.where('projectId').equals(projectId).toArray();
  const imports = await db.imports.where('projectId').equals(projectId).toArray();
  const cards = await db.cards.where('projectId').equals(projectId).toArray();
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    project,
    searchRuns: clean(searchRuns),
    poolEntries: clean(poolEntries),
    papers: clean(papers),
    chunks: clean(chunks),
    questions: clean(questions),
    answers: clean(answers),
    edges: clean(edges),
    modelRuns: clean(modelRuns),
    imports: clean(imports),
    cards: clean(cards),
  };
}

export async function importProject(raw: unknown): Promise<Project> {
  const b = raw as ExportBundle;
  if (!b || b.format !== EXPORT_FORMAT) throw new Error('不是 Research Canvas 匯出檔');
  if (b.version > EXPORT_VERSION) throw new Error(`匯出檔版本 ${b.version} 比本程式新，請先更新`);
  await db.transaction('rw', [db.projects, db.searchRuns, db.poolEntries, db.papers, db.chunks, db.questions, db.answers, db.edges, db.modelRuns, db.imports, db.cards], async () => {
    await db.projects.put(b.project);
    await db.searchRuns.bulkPut(b.searchRuns);
    await db.poolEntries.bulkPut(b.poolEntries);
    await db.papers.bulkPut(b.papers);
    await db.chunks.bulkPut(b.chunks);
    await db.questions.bulkPut(b.questions);
    await db.answers.bulkPut(b.answers);
    await db.edges.bulkPut(b.edges);
    await db.modelRuns.bulkPut(b.modelRuns);
    if (b.imports) await db.imports.bulkPut(b.imports);
    if (b.cards) await db.cards.bulkPut(b.cards);
  });
  return b.project;
}

const KIND_LABEL = { fact: '事實', author_interpretation: '作者解釋', ai_inference: 'AI 推論' } as const;
const VERDICT_LABEL = {
  pending: '尚未核實', passage_full_text: '全文中找到相關段落', passage_abstract: '僅摘要核實',
  no_passage: '原文未見相關段落', contradicted: '原文與主張相反（AI 判斷）', refs_not_found: '引用文獻找不到', no_citation: 'ChatGPT 未提供出處',
} as const;
const JUDGE_LABEL = { supports: '支持', partial: '部分支持', contradicts: '相反', unrelated: '無關' } as const;
const REF_LABEL = {
  pending: '尚未核實', verified: '已找到・書目一致', mismatch: '已找到・書目不一致',
  not_found: '找不到・可能虛構', unverifiable: '資訊不足', error: '查詢失敗',
} as const;
const STATUS_LABEL = { ok: '證據已比對', insufficient_evidence: '證據不足', needs_check: '待查核' } as const;

export function toMarkdown(b: ExportBundle): string {
  const papers = new Map(b.papers.map((p) => [p.id, p]));
  const answers = new Map(b.answers.map((a) => [a.id, a]));
  const anyMock = b.papers.some((p) => p.isMock) || b.answers.some((a) => a.isMock) || !!b.cards?.some((c) => c.isMock);
  const L: string[] = [];
  L.push(`# ${b.project.name}`, '');
  if (b.project.topic) L.push(`主題：${b.project.topic}`, '');
  L.push(`匯出時間：${b.exportedAt}　文獻池版本：v${b.project.currentPoolVersion}`, '');
  if (anyMock) L.push('> ⚠️ 本匯出含 **MOCK 模擬資料**（虛構文獻或模擬 AI 輸出），不可作為研究依據。', '');

  for (const q of b.questions) {
    L.push(`## ${q.text || '（未命名問題）'}`, '');
    if (q.purposes.length)
      L.push(`目的：${q.purposes.map((t) => purposeDef(t.purpose).label + (t.source === 'ai' ? '（AI 建議）' : '')).join('、')}`, '');
    L.push(`審核狀態：${q.reviewStatus}`, '');
    const a = q.latestAnswerId ? answers.get(q.latestAnswerId) : undefined;
    if (a) {
      L.push(`### 回答（${a.isMock ? 'MOCK ' : ''}${a.provider}/${a.model}，池 v${a.poolVersion}）`, '');
      const evIndex = new Map(a.evidence.map((e, i) => [e.id, i + 1]));
      for (const c of a.claims) {
        const refs = c.evidenceIds.map((id) => `[E${evIndex.get(id)}]`).join('');
        L.push(`- **${KIND_LABEL[c.kind]}**｜${STATUS_LABEL[c.status]}｜${c.text} ${refs}`);
      }
      L.push('', '#### 證據', '');
      a.evidence.forEach((e, i) => {
        const p = papers.get(e.paperId);
        const id = [e.pmid && `PMID ${e.pmid}`, e.doi && `DOI ${e.doi}`].filter(Boolean).join('，');
        L.push(`- [E${i + 1}] ${e.verification === 'verified_quote' ? '✓ 原文比對通過' : '✗ 比對失敗'}｜${p?.title ?? '未知文獻'}（${e.section}${id ? '，' + id : ''}）`);
        L.push(`  > ${e.quote}`);
      });
      if (a.measurements.length) {
        L.push('', '#### 數值', '', '| 數值 | 單位 | 基準 | 條件 | 證據 |', '|---|---|---|---|---|');
        for (const m of a.measurements)
          L.push(`| ${m.value ?? '—'} | ${m.unit ?? '—'} | ${m.baseline ?? '—'} | ${m.conditions ?? '—'} | ${m.evidenceId ? `E${evIndex.get(m.evidenceId)}` : '無'} |`);
      }
      if (a.gaps.length) L.push('', '#### 缺口', '', ...a.gaps.map((g) => `- ${g}`));
      if (a.limitations.length) L.push('', '#### 限制', '', ...a.limitations.map((g) => `- ${g}`));
      L.push('');
    }
    if (q.importCheck) {
      const ic = q.importCheck;
      const refNo = new Map(ic.refs.map((r, i) => [r.id, i + 1]));
      L.push('### ChatGPT 回答核實（規則拆分）', '');
      for (const c of ic.claims) {
        L.push(`- **${VERDICT_LABEL[c.verdict]}**｜${c.text} ${c.refIds.map((id) => `[R${refNo.get(id)}]`).join('')}`);
        if (c.judgement?.error) L.push(`  - AI 判斷失敗：${c.judgement.error}`);
        else if (c.judgement) L.push(`  - AI 判斷（${c.judgement.model}，需人工確認）：${JUDGE_LABEL[c.judgement.verdict!]}｜${c.judgement.rationale}`);
        if (c.evidence) L.push(`  > ${c.evidence.quote}（${c.evidence.textScope === 'full_text' ? '全文' : '僅摘要'}）`);
      }
      L.push('', '#### 引用文獻', '');
      ic.refs.forEach((r, i) => {
        L.push(`- [R${i + 1}] **${REF_LABEL[r.status]}**｜${r.raw}`);
        r.diffs.forEach((d) => L.push(`  - ${d}`));
      });
      L.push('');
    }
    if (q.userNotes.trim()) L.push('### 我的理解', '', q.userNotes, '');
  }
  if (b.cards?.length) {
    const qText = new Map(b.questions.map((q) => [q.id, q.text]));
    const KIND = { knowledge: '知識', conflict: '矛盾', hypothesis: '假說', gap: '未解問題' } as const;
    const LEVEL = { ok: '有依據', partial: '部分待查核', none: '推論' } as const;
    L.push('## 知識收斂', '');
    for (const c of b.cards) {
      L.push(`### ${KIND[c.kind]}卡：${c.title}`, '', `${LEVEL[c.evidenceLevel]}｜${c.isMock ? 'MOCK ' : ''}${c.provider}/${c.model}`, '', c.body, '');
      for (const s of c.sources) L.push(`- 來源：${qText.get(s.questionId) || '（已刪除的便利貼）'}${s.claimIds.length ? `（${s.claimIds.length} 個結論）` : ''}`);
      L.push('');
    }
  }
  return L.join('\n');
}
