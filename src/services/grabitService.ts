// Research Canvas ⇄ Grabit
// - 匯入：從 Grabit（或電腦）拿 PDF → 讀出內文段落 → 有 DOI 就向 Crossref 查書目 → 加入文獻池。
// - 存出：把文獻池裡的文獻整理成一份 Markdown（書目、摘要、全文段落）存到 Grabit；有開放取用 PDF 時也請 Grabit 代為下載。
import { db } from '../db/db';
import { addToPool, upsertSourceResults } from '../db/repo';
import type { Chunk, ID, Paper } from '../domain/types';
import { uid } from '../domain/types';
import { parsePdf, type ParsedPdf } from '../import/pdf';
import { crossrefByDoi, crossrefToResult } from '../sources/crossref';
import { grabitDownload, grabitSave } from '../sources/grabit';
import { normTitle } from '../sources/normTitle';
import { sha256Hex } from '../sources/text';
import type { SourceResult } from '../sources/types';

export interface PdfImportReport {
  paperId: ID;
  title: string;
  paragraphs: number;
  /** created：新文獻；upgraded：原本只有摘要的文獻補上全文；existing：已經有全文，只加入文獻池 */
  outcome: 'created' | 'upgraded' | 'existing';
  doi: string | null;
  note: string;
}

function chunksFrom(parsed: ParsedPdf, startOrdinal: number, skipAbstract: boolean): Omit<Chunk, 'id' | 'paperId'>[] {
  return parsed.paragraphs
    .filter((p) => !(skipAbstract && p.section === 'abstract'))
    .map((p, i) => ({ section: p.section, ordinal: startOrdinal + i, text: p.text, page: p.page, xmlParagraphId: `pdf-p${p.page}-${i + 1}`, textHash: '' }));
}

/** 把一份 PDF 加入文獻池。fileName 只用來顯示；grabitFileId 有的話會記下來源 */
export async function importPdf(projectId: ID, data: ArrayBuffer, fileName: string, grabitFileId: number | null = null): Promise<PdfImportReport> {
  const parsed = await parsePdf(data);
  if (!parsed.paragraphs.length) {
    throw new Error(`「${fileName}」讀不到文字：可能是掃描成圖片的 PDF，需要先用其他工具做文字辨識（OCR）`);
  }
  const from = grabitFileId ? `Grabit 的「${fileName}」` : `PDF「${fileName}」`;

  // 有 DOI 就向 Crossref 查正式書目（作者、期刊、年份、摘要），查不到就用 PDF 裡的標題
  let meta: SourceResult | null = null;
  if (parsed.doi) {
    try {
      const w = await crossrefByDoi(parsed.doi);
      if (w) meta = crossrefToResult(w);
    } catch {
      /* Crossref 連不到時仍可匯入，只是書目較少 */
    }
  }
  const title = meta?.paper.title || parsed.title || fileName.replace(/\.pdf$/i, '');

  // 已經在資料庫裡（同 DOI 或同標題）：補上全文，不重複建立
  let existing: Paper | undefined;
  if (parsed.doi) existing = await db.papers.where('externalIds.doi').equals(parsed.doi).first();
  if (!existing) {
    const t = normTitle(title);
    if (t.length > 10) existing = await db.papers.filter((p) => !p.isMock && normTitle(p.title) === t).first();
  }

  if (existing) {
    let outcome: PdfImportReport['outcome'] = 'existing';
    let note = '這篇已經有全文，直接加入文獻池';
    if (existing.fullTextStatus !== 'full_text') {
      const old = await db.chunks.where('paperId').equals(existing.id).toArray();
      const hasAbstract = old.some((c) => c.section === 'abstract');
      const chunks: Chunk[] = [];
      for (const c of chunksFrom(parsed, old.length, hasAbstract)) chunks.push({ ...c, id: uid(), paperId: existing.id, textHash: await sha256Hex(c.text) });
      note = `已從${from}補上全文（${chunks.length} 段）`;
      await db.transaction('rw', db.papers, db.chunks, async () => {
        await db.chunks.bulkAdd(chunks);
        await db.papers.update(existing!.id, {
          fullTextStatus: 'full_text',
          fullTextNote: note,
          fullTextCheckedAt: Date.now(),
          grabitFileId: grabitFileId ?? existing!.grabitFileId ?? null,
          updatedAt: Date.now(),
        });
      });
      outcome = 'upgraded';
    } else if (grabitFileId && !existing.grabitFileId) {
      await db.papers.update(existing.id, { grabitFileId, updatedAt: Date.now() });
    }
    await addToPool(projectId, [existing.id]);
    return { paperId: existing.id, title: existing.title, paragraphs: parsed.paragraphs.length, outcome, doi: parsed.doi, note };
  }

  const abs = parsed.paragraphs.filter((p) => p.section === 'abstract').map((p) => p.text).join('\n\n');
  const note = `全文來自${from}（${parsed.pages} 頁，${parsed.paragraphs.length} 段）${meta ? '；書目來自 Crossref' : parsed.doi ? '；Crossref 查不到這個 DOI，書目取自 PDF' : '；PDF 裡找不到 DOI，書目取自 PDF'}`;
  const result: SourceResult = {
    score: 0,
    paper: {
      source: 'pdf',
      externalIds: { pmid: null, pmcid: null, doi: parsed.doi },
      title,
      authors: meta?.paper.authors ?? [],
      journal: meta?.paper.journal ?? '',
      year: meta?.paper.year ?? null,
      abstract: meta?.paper.abstract || abs,
      fullTextStatus: 'full_text',
      isMock: false,
      fullTextCheckedAt: Date.now(),
      fullTextNote: note,
      grabitFileId,
    },
    chunks: chunksFrom(parsed, 0, false),
  };
  const [paperId] = await upsertSourceResults([result]);
  await addToPool(projectId, [paperId]);
  return { paperId, title, paragraphs: parsed.paragraphs.length, outcome: 'created', doi: parsed.doi, note };
}

export async function importFromGrabit(projectId: ID, fileId: number): Promise<PdfImportReport> {
  const { name, data } = await grabitDownload(fileId);
  return importPdf(projectId, data, name, fileId);
}

// ---------- 存到 Grabit ----------

const SECTION_LABEL: Record<string, string> = {
  abstract: '摘要', introduction: '前言', methods: '方法', results: '結果', discussion: '討論',
  limitations: '限制與未來工作', supplementary: '補充資料', other: '其他',
};

/** 檔名：第一作者姓 年份 標題前段（去掉不能當檔名的字元） */
export function paperFileBase(p: Paper): string {
  const first = (p.authors[0] ?? '').split(/[\s,]+/)[0] ?? '';
  const t = p.title.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70).trim();
  return [first, p.year ?? '', t].filter(Boolean).join(' ').trim() || 'paper';
}

export function paperMarkdown(p: Paper, chunks: Chunk[], projectName: string): string {
  const ids = p.externalIds;
  const fields = [
    p.authors.length ? `- 作者：${p.authors.join(', ')}` : '',
    p.journal ? `- 期刊：${p.journal}` : '',
    p.year ? `- 年份：${p.year}` : '',
    ids.doi ? `- DOI：https://doi.org/${ids.doi}` : '',
    ids.pmid ? `- PMID：https://pubmed.ncbi.nlm.nih.gov/${ids.pmid}/` : '',
    ids.pmcid ? `- PMCID：${ids.pmcid}` : '',
    `- 全文狀態：${p.fullTextStatus === 'full_text' ? '有全文' : p.fullTextStatus === 'abstract_only' ? '只有摘要' : '沒有全文'}`,
    `- 來自 Research Canvas 專案「${projectName}」，匯出於 ${new Date().toLocaleString()}`,
  ].filter(Boolean);
  const lines = [`# ${p.title}`, '', ...fields, '', '## 摘要', '', p.abstract || '（無摘要）'];
  const body = chunks.filter((c) => c.section !== 'abstract').sort((a, b) => a.ordinal - b.ordinal);
  if (body.length) {
    lines.push('', '## 全文段落', '', '> 以下是 Research Canvas 取得的原文段落（未改寫），方便日後搜尋與引用。');
    let sec = '';
    for (const c of body) {
      if (c.section !== sec) {
        sec = c.section;
        lines.push('', `### ${SECTION_LABEL[sec] ?? sec}`);
      }
      lines.push('', c.page ? `${c.text}（第 ${c.page} 頁）` : c.text);
    }
  }
  return lines.join('\n') + '\n';
}

export interface GrabitSaveReport {
  paperId: ID;
  title: string;
  markdown: 'saved' | 'duplicate';
  pdf: 'saved' | 'duplicate' | 'none' | 'failed';
  note: string;
}

/** 把一篇文獻存到 Grabit：一定會存 Markdown；有 PMCID 時另外請 Grabit 下載 Europe PMC 的開放取用 PDF */
export async function saveToGrabit(paperId: ID, projectName: string): Promise<GrabitSaveReport> {
  const p = await db.papers.get(paperId);
  if (!p) throw new Error('找不到文獻');
  if (p.isMock) throw new Error('MOCK 文獻是虛構的，不存到 Grabit');
  const chunks = await db.chunks.where('paperId').equals(p.id).toArray();
  const ids = p.externalIds;
  const key = ids.doi ? `doi:${ids.doi}` : ids.pmid ? `pmid:${ids.pmid}` : `rc:${p.id}`;
  const base = paperFileBase(p);
  const tags = ['Research Canvas', projectName].filter(Boolean);
  const md = await grabitSave({ name: `${base}.md`, text: paperMarkdown(p, chunks, projectName), tags, key: `${key}:md:${p.fullTextStatus}` });
  let pdf: GrabitSaveReport['pdf'] = 'none';
  let pdfNote = '';
  if (p.grabitFileId) {
    pdfNote = 'PDF 本來就在 Grabit';
  } else if (ids.pmcid) {
    try {
      const r = await grabitSave({ name: `${base}.pdf`, url: `https://europepmc.org/articles/${ids.pmcid}?pdf=render`, tags, key: `${key}:pdf` });
      pdf = r.duplicate ? 'duplicate' : 'saved';
    } catch (e) {
      pdf = 'failed';
      pdfNote = `PDF 沒有存：${(e as Error).message.replace(/^Grabit：/, '')}`;
    }
  }
  await db.papers.update(p.id, { grabitSavedAt: Date.now(), updatedAt: Date.now() });
  const note = [md.duplicate ? '筆記之前已存過' : '已存筆記', pdf === 'saved' ? '已存 PDF' : pdf === 'duplicate' ? 'PDF 之前已存過' : '', pdfNote].filter(Boolean).join('，');
  return { paperId, title: p.title, markdown: md.duplicate ? 'duplicate' : 'saved', pdf, note };
}
