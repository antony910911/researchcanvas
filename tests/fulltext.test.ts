import 'fake-indexeddb/auto';
import './setup-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { upsertSourceResults } from '../src/db/repo';
import { fetchFullTextForPaper } from '../src/services/fulltextService';
import { recordToResult } from '../src/sources/europepmc';
import { setHostInterval } from '../src/sources/http';

const JATS = `<article><body><sec><title>Methods</title><p>The digester was run at 37 °C for sixty days with daily feeding.</p></sec></body></article>`;

beforeEach(async () => {
  useDatabase(new ResearchDB('ft-' + Math.random()));
  await db.open();
  setHostInterval('www.ebi.ac.uk', 0);
});
afterEach(() => vi.unstubAllGlobals());

const stub = (handler: (url: string) => Response) => vi.stubGlobal('fetch', vi.fn(async (url: string) => handler(url)));

async function seed(pmcid: string | null) {
  const [id] = await upsertSourceResults([
    recordToResult({ id: '1', source: 'MED', pmid: '1', pmcid: pmcid ?? undefined, title: 'T', abstractText: 'Original abstract sentence long enough.' }, 0),
  ]);
  return id;
}

describe('取得全文', () => {
  it('新增全文段落，保留原本的摘要段落（舊引用不失效）', async () => {
    const id = await seed('PMC1');
    const before = await db.chunks.where('paperId').equals(id).toArray();
    stub((url) => (url.includes('fullTextXML') ? new Response(JATS) : new Response('{}', { status: 500 })));
    const r = await fetchFullTextForPaper(id);
    expect(r.status).toBe('full_text');
    const after = await db.chunks.where('paperId').equals(id).toArray();
    expect(after).toHaveLength(before.length + 1);
    expect(after.find((c) => c.id === before[0].id)).toEqual(before[0]);
    expect(after.find((c) => c.section === 'methods')!.ordinal).toBe(before.length);
    expect((await db.papers.get(id))!.fullTextStatus).toBe('full_text');
  });

  it('沒有開放全文（404）時維持僅摘要並記錄原因', async () => {
    const id = await seed('PMC2');
    stub(() => new Response('not found', { status: 404 }));
    const r = await fetchFullTextForPaper(id);
    expect(r.status).toBe('abstract_only');
    const p = await db.papers.get(id);
    expect(p!.fullTextStatus).toBe('abstract_only');
    expect(p!.fullTextNote).toMatch(/開放全文/);
    expect(p!.fullTextCheckedAt).toBeTruthy();
  });

  it('沒有 PMCID 時先用 PMID 查 Europe PMC', async () => {
    const id = await seed(null);
    stub((url) =>
      url.includes('/search?')
        ? new Response(JSON.stringify({ resultList: { result: [{ id: '1', source: 'MED', pmid: '1', pmcid: 'PMC3', title: 'T' }] } }))
        : new Response(JATS),
    );
    const r = await fetchFullTextForPaper(id);
    expect(r.status).toBe('full_text');
    expect((await db.papers.get(id))!.externalIds.pmcid).toBe('PMC3');
  });
});
