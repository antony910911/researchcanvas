import 'fake-indexeddb/auto';
import './setup-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { addToPool, createProject, poolPaperIds, upsertSourceResults } from '../src/db/repo';
import { findDoi, itemsToLines, linesToParagraphs, type PdfLine } from '../src/import/pdf';
import { setGrabitSettings } from '../src/sources/grabit';

// Node 沒有 localStorage：給一個記憶體版本
if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.localStorage?.setItem !== 'function') {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
}

// parsePdf 需要 pdf.js 與瀏覽器；這裡換成固定結果，只測匯入流程（pdf.js 本身在瀏覽器端用真的 PDF 驗證）
const parsed = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('../src/import/pdf', async (orig) => ({ ...(await orig<typeof import('../src/import/pdf')>()), parsePdf: async () => parsed.value }));

const { importPdf, importFromGrabit, paperMarkdown, saveToGrabit } = await import('../src/services/grabitService');

const realFetch = globalThis.fetch;
const L = (page: number, text: string, gap: number | null = 12, size = 10): PdfLine => ({ page, text, gap, size });

describe('PDF 文字 → 段落', () => {
  it('找 DOI 並去掉結尾標點', () => {
    expect(findDoi('Available online. https://doi.org/10.1016/j.biortech.2023.129001.')).toBe('10.1016/j.biortech.2023.129001');
    expect(findDoi('no doi here')).toBeNull();
  });

  it('依章節分段、合併斷字、略過頁首頁尾與參考文獻', () => {
    const lines: PdfLine[] = [];
    for (let p = 1; p <= 4; p++) lines.push(L(p, `Bioresource Technology ${p} (2024) 1-10`, null));
    lines.push(
      L(1, 'Abstract', 20),
      L(1, 'Volatile fatty acids are key indicators of anaerobic diges-'),
      L(1, 'tion stability and were predicted with soft sensors.'),
      L(1, '1. Introduction', 30),
      L(1, 'Anaerobic digestion converts organic matter into biogas under'),
      L(1, 'controlled conditions in many full-scale plants.'),
      L(2, 'Online VFA measurement remains costly and slow for operators.', null),
      L(2, '2. Materials and methods', 30),
      L(2, 'A 5 L reactor was operated at 37 °C for 120 days with food waste.'),
      L(3, 'Results and discussion', 30),
      L(3, 'The model reached R2 = 0.91 for VFA prediction on the test set.'),
      L(3, 'References', 30),
      L(3, 'Smith J. (2020) A very long reference entry that should be skipped entirely.'),
      L(4, '12', null),
    );
    const out = linesToParagraphs(lines, 4);
    expect(out.map((p) => p.section)).toEqual(['abstract', 'introduction', 'introduction', 'methods', 'results']);
    expect(out[0].text).toContain('anaerobic digestion stability');
    // 換頁但上一段沒有在句號結束 → 同一段
    expect(out[1].text).toBe('Anaerobic digestion converts organic matter into biogas under controlled conditions in many full-scale plants.');
    expect(out[2].page).toBe(2);
    expect(out.some((p) => /Smith J/.test(p.text))).toBe(false);
    expect(out.some((p) => /Bioresource Technology/.test(p.text))).toBe(false);
  });

  it('pdf.js 的文字項目組成一行一行', () => {
    const it = (str: string, y: number, eol = false) => ({ str, transform: [10, 0, 0, 10, 50, y], height: 10, hasEOL: eol });
    const lines = itemsToLines(1, [it('Hello ', 700), it('world', 700, true), it('next line', 686, true)]);
    expect(lines.map((l) => l.text)).toEqual(['Hello world', 'next line']);
    expect(lines[1].gap).toBe(14);
  });
});

describe('匯入 PDF 到文獻池', () => {
  beforeEach(async () => {
    useDatabase(new ResearchDB('grabit-' + Math.random()));
    await db.open();
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  const sample = (doi: string | null) => ({
    pages: 3,
    title: 'Soft sensing of VFA in anaerobic digestion',
    doi,
    paragraphs: [
      { section: 'abstract', page: 1, text: 'We predict VFA from online signals using machine learning models.' },
      { section: 'results', page: 2, text: 'The model reached R2 = 0.91 for VFA prediction on the test set.' },
    ],
  });

  it('沒有 DOI：用 PDF 標題建立新文獻，段落帶頁碼，加入文獻池', async () => {
    parsed.value = sample(null);
    const p = await createProject('p');
    const r = await importPdf(p.id, new ArrayBuffer(8), 'vfa.pdf');
    expect(r.outcome).toBe('created');
    const paper = (await db.papers.get(r.paperId))!;
    expect(paper).toMatchObject({ source: 'pdf', fullTextStatus: 'full_text', title: 'Soft sensing of VFA in anaerobic digestion', isMock: false });
    expect(paper.abstract).toContain('We predict VFA');
    const chunks = await db.chunks.where('paperId').equals(r.paperId).sortBy('ordinal');
    expect(chunks.map((c) => [c.section, c.page])).toEqual([['abstract', 1], ['results', 2]]);
    expect(await poolPaperIds(p.id, 1)).toEqual([r.paperId]);
  });

  it('有 DOI：向 Crossref 查書目；原本只有摘要的同一篇會補上全文，不重複建立', async () => {
    const p = await createProject('p');
    const [old] = await upsertSourceResults([{
      score: 0,
      paper: { source: 'pubmed', externalIds: { pmid: '1', pmcid: null, doi: '10.1/vfa' }, title: 'Old', authors: ['Lee A'], journal: 'J', year: 2024, abstract: 'abs', fullTextStatus: 'abstract_only', isMock: false },
      chunks: [{ section: 'abstract', ordinal: 0, text: 'abs', page: null, xmlParagraphId: 'x', textHash: '' }],
    }]);
    await addToPool(p.id, [old]);
    parsed.value = sample('10.1/vfa');
    const r = await importPdf(p.id, new ArrayBuffer(8), 'vfa.pdf');
    expect(r).toMatchObject({ outcome: 'upgraded', paperId: old });
    const chunks = await db.chunks.where('paperId').equals(old).sortBy('ordinal');
    // 原本的摘要保留，PDF 的摘要不重複加入
    expect(chunks.map((c) => c.section)).toEqual(['abstract', 'results']);
    expect((await db.papers.get(old))!.fullTextStatus).toBe('full_text');
  });

  it('從 Grabit 下載後匯入，記下 Grabit 檔案 id', async () => {
    setGrabitSettings({ url: 'https://grabit.example.dev/', token: 'gbt_abc', folder: '' });
    parsed.value = sample(null);
    const calls: string[] = [];
    globalThis.fetch = (vi.fn(async (u: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${u}`);
      if (u.endsWith('/files/7/access')) {
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer gbt_abc');
        return new Response(JSON.stringify({ url: 'https://grabit.example.dev/ext/v1/dl/7?s=x', name: 'vfa.pdf' }));
      }
      return new Response(new Uint8Array([37, 80, 68, 70]));
    }) as unknown as typeof fetch);
    const p = await createProject('p');
    const r = await importFromGrabit(p.id, 7);
    expect(calls[0]).toBe('POST https://grabit.example.dev/ext/v1/files/7/access');
    expect((await db.papers.get(r.paperId))!.grabitFileId).toBe(7);
  });
});

describe('存到 Grabit', () => {
  beforeEach(async () => {
    useDatabase(new ResearchDB('grabit-save-' + Math.random()));
    await db.open();
    setGrabitSettings({ url: 'https://grabit.example.dev', token: 'gbt_abc', folder: '文獻' });
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  it('Markdown 有書目、摘要、原文段落與頁碼；有 PMCID 時請 Grabit 下載開放取用 PDF', async () => {
    const [id] = await upsertSourceResults([{
      score: 0,
      paper: { source: 'europepmc', externalIds: { pmid: '9', pmcid: 'PMC123', doi: '10.1/abc' }, title: 'VFA soft sensor', authors: ['Wang X', 'Lee A'], journal: 'Water Res', year: 2023, abstract: 'Short abstract.', fullTextStatus: 'full_text', isMock: false },
      chunks: [
        { section: 'abstract', ordinal: 0, text: 'Short abstract.', page: null, xmlParagraphId: 'a', textHash: '' },
        { section: 'methods', ordinal: 1, text: 'We used a 5 L reactor.', page: 3, xmlParagraphId: 'b', textHash: '' },
      ],
    }]);
    const paper = (await db.papers.get(id))!;
    const md = paperMarkdown(paper, await db.chunks.where('paperId').equals(id).toArray(), '沼氣');
    expect(md).toContain('# VFA soft sensor');
    expect(md).toContain('https://doi.org/10.1/abc');
    expect(md).toContain('### 方法');
    expect(md).toContain('We used a 5 L reactor.（第 3 頁）');

    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (vi.fn(async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ duplicate: false, status: 'done', file: { id: bodies.length } }), { status: 201 });
    }) as unknown as typeof fetch);
    const r = await saveToGrabit(id, '沼氣');
    expect(r).toMatchObject({ markdown: 'saved', pdf: 'saved' });
    expect(bodies[0]).toMatchObject({ name: 'Wang 2023 VFA soft sensor.md', key: 'doi:10.1/abc:md:full_text', folder: '文獻', tags: ['Research Canvas', '沼氣'] });
    expect(bodies[1]).toMatchObject({ name: 'Wang 2023 VFA soft sensor.pdf', url: 'https://europepmc.org/articles/PMC123?pdf=render', key: 'doi:10.1/abc:pdf' });
    expect((await db.papers.get(id))!.grabitSavedAt).toBeGreaterThan(0);
  });

  it('指定雲端空間時，存檔會帶 storage；列出空間；舊版 Grabit 沒有這個 API 時回 null', async () => {
    const { grabitSave, grabitStorages } = await import('../src/sources/grabit');
    setGrabitSettings({ url: 'https://grabit.example.dev', token: 'gbt_abc', folder: '', storage: 10 });
    const seen: { url: string; body?: unknown }[] = [];
    globalThis.fetch = (vi.fn(async (u: string, init?: RequestInit) => {
      seen.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u.endsWith('/storages')) return new Response(JSON.stringify({ storages: [{ id: 10, name: 'Dropbox', type: 'dropbox', type_label: 'Dropbox', is_default: false, ready: true }] }));
      return new Response(JSON.stringify({ duplicate: false, file: { id: 1 } }), { status: 201 });
    }) as unknown as typeof fetch);
    expect((await grabitStorages())![0].name).toBe('Dropbox');
    await grabitSave({ name: 'a.md', text: 'x' });
    expect(seen[1].body).toMatchObject({ storage: 10 });
    globalThis.fetch = (vi.fn(async () => new Response(JSON.stringify({ message: '沒有這個 API' }), { status: 404 })) as unknown as typeof fetch);
    expect(await grabitStorages()).toBeNull();
  });

  it('PDF 拿不到時仍存 Markdown，並說明原因', async () => {
    const [id] = await upsertSourceResults([{
      score: 0,
      paper: { source: 'pubmed', externalIds: { pmid: '9', pmcid: 'PMC9', doi: null }, title: 'T', authors: [], journal: '', year: null, abstract: '', fullTextStatus: 'abstract_only', isMock: false },
      chunks: [],
    }]);
    globalThis.fetch = (vi.fn(async (_u: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body));
      if (b.url) return new Response(JSON.stringify({ error: 'not_pdf', message: '對方網站回傳的不是 PDF' }), { status: 502 });
      return new Response(JSON.stringify({ duplicate: true, file: { id: 1 } }));
    }) as unknown as typeof fetch);
    const r = await saveToGrabit(id, 'p');
    expect(r).toMatchObject({ markdown: 'duplicate', pdf: 'failed' });
    expect(r.note).toContain('不是 PDF');
  });

  it('MOCK 文獻不存', async () => {
    const [id] = await upsertSourceResults([{
      score: 0,
      paper: { source: 'mock', externalIds: { pmid: null, pmcid: null, doi: null }, title: 'M', authors: [], journal: '', year: null, abstract: '', fullTextStatus: 'none', isMock: true },
      chunks: [],
    }]);
    await expect(saveToGrabit(id, 'p')).rejects.toThrow('MOCK');
  });
});
