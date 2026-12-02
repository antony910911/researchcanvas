import 'fake-indexeddb/auto';
import './setup-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockProvider } from '../src/ai/mockProvider';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { createProject } from '../src/db/repo';
import { pairTurns, parseExportFile, parsePastedText } from '../src/import/chatgpt';
import { extractReferences, inlineMarkers } from '../src/import/citations';
import { splitAnswer, splitSentences } from '../src/import/claims';
import { compareRef, titleSimilarity } from '../src/import/verify';
import { importConversation } from '../src/services/importService';
import { recordToResult } from '../src/sources/europepmc';
import { setHostInterval } from '../src/sources/http';

const EXPORT = [
  {
    title: 'VFA 討論',
    create_time: 1700000000,
    current_node: 'c',
    mapping: {
      root: { id: 'root', parent: null, children: ['s'], message: null },
      s: { id: 's', parent: 'root', children: ['a'], message: { author: { role: 'system' }, content: { content_type: 'text', parts: [''] } } },
      a: { id: 'a', parent: 's', children: ['b', 'x'], message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['VFA 軟感測器用什麼輸入？'] } } },
      x: { id: 'x', parent: 'a', children: [], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['被放棄的分支'] } } },
      b: { id: 'b', parent: 'a', children: ['c'], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['常用 pH 與鹼度。'] } } },
      c: { id: 'c', parent: 'b', children: [], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['補充說明。'] } } },
    },
  },
];

describe('解析 ChatGPT 對話', () => {
  it('匯出檔：沿 current_node 取目前分支，略過 system，合併連續助理訊息', () => {
    const [c] = parseExportFile(EXPORT);
    expect(c.title).toBe('VFA 討論');
    expect(c.turns).toEqual([
      { role: 'user', text: 'VFA 軟感測器用什麼輸入？' },
      { role: 'assistant', text: '常用 pH 與鹼度。\n\n補充說明。' },
    ]);
  });
  it('不是匯出檔時明確報錯', () => {
    expect(() => parseExportFile({ foo: 1 })).toThrow(/conversations\.json/);
  });
  it('貼上文字：You said / ChatGPT said 格式', () => {
    const c = parsePastedText('You said:\n問題一\nChatGPT said:\n回答一\n第二行\nYou said:\n問題二\nChatGPT said:\n回答二');
    expect(pairTurns(c)).toEqual([
      { question: '問題一', answer: '回答一\n第二行' },
      { question: '問題二', answer: '回答二' },
    ]);
  });
  it('貼上文字：沒有角色標記時整段視為回答', () => {
    expect(pairTurns(parsePastedText('只有一段回答。'))).toEqual([{ question: '', answer: '只有一段回答。' }]);
  });
});

const ANSWER = `VFA 軟感測器常用 pH、鹼度與沼氣流量作為輸入 [1]。
支持向量機被用來產生 VFA 殘差並偵測故障（Kazemi et al., 2020）。
另一項研究以 CatBoost 預測沼氣產量 doi:10.1016/j.jenvman.2024.120000。

### References
1. Kazemi P, Giralt J, Bengoa C, Steyer JP. (2020). Data-driven fault detection methods for detecting small-magnitude faults in anaerobic digestion process. Water Sci Technol. PMID: 32644966
2. Smith J et al. (2019). "A completely made up paper about digester neural networks and volatile acids". Fake Journal.`;

describe('抽出引用與主張', () => {
  it('參考文獻列表：識別碼、標題、年份、第一作者、編號', () => {
    const { refs } = extractReferences(ANSWER);
    const k = refs.find((r) => r.pmid === '32644966')!;
    expect(k.title).toBe('Data-driven fault detection methods for detecting small-magnitude faults in anaerobic digestion process');
    expect(k.year).toBe(2020);
    expect(k.firstAuthor).toBe('Kazemi');
    expect(k.number).toBe(1);
    const s = refs.find((r) => r.firstAuthor === 'Smith')!;
    expect(s.title).toBe('A completely made up paper about digester neural networks and volatile acids');
    expect(refs.find((r) => r.doi === '10.1016/j.jenvman.2024.120000')).toBeTruthy();
  });
  it('一般句子不會被誤認為文獻', () => {
    expect(extractReferences('2020 年以後，越來越多研究使用機器學習監測厭氧消化的穩定性。').refs).toHaveLength(0);
  });
  it('文中引用標記', () => {
    expect(inlineMarkers('as shown [2, 4-5] (Smith et al., 2019)')).toEqual({ authorYears: [{ author: 'Smith', year: 2019 }], numbers: [2, 4, 5] });
  });
  it('句子切分不切小數點與 et al.', () => {
    expect(splitSentences('Ratio above 0.4 failed. Smith et al. showed this. 第二句。第三句')).toEqual([
      'Ratio above 0.4 failed.', 'Smith et al. showed this.', '第二句。', '第三句',
    ]);
  });
  it('主張連到引用：[n]、作者年份、DOI；參考文獻行不當主張', () => {
    const { claims, refs } = splitAnswer(ANSWER);
    expect(claims).toHaveLength(3);
    const byId = (id: string) => refs.find((r) => r.id === id)!;
    expect(claims[0].refIds.map((id) => byId(id).pmid)).toEqual(['32644966']);
    expect(claims[1].refIds.map((id) => byId(id).pmid)).toEqual(['32644966']);
    expect(claims[2].refIds.map((id) => byId(id).doi)).toEqual(['10.1016/j.jenvman.2024.120000']);
  });
  it('只有作者年份、沒有書目時建立「無法核實」的引用，不補造書目', () => {
    const { claims, refs } = splitAnswer('研究指出 VFA 累積是早期警訊（Lee et al., 2018）。');
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ firstAuthor: 'Lee', year: 2018 });
    expect(refs[0].title).toBeUndefined();
    expect(claims[0].refIds).toEqual([refs[0].id]);
  });
});

describe('書目比對', () => {
  it('標題相似度', () => {
    expect(titleSimilarity('Data-driven fault detection.', 'data driven fault detection')).toBe(1);
    expect(titleSimilarity('A study of cats', 'Neural nets for digesters')).toBeLessThan(0.5);
  });
  it('列出年份與作者差異', () => {
    const r = recordToResult({ id: '1', source: 'MED', pmid: '1', title: 'Real Title Of Paper', authorString: 'Kazemi P, Giralt J.', pubYear: '2020' }, 0);
    expect(compareRef({ id: 'x', raw: '', title: 'Real title of paper', year: 2019, firstAuthor: 'Smith' }, r)).toEqual([
      '年份不同：ChatGPT 寫 2019，資料庫為 2020',
      '第一作者不同：ChatGPT 寫 Smith，資料庫為 Kazemi P',
    ]);
  });
});

// ---------- 端到端（以假 fetch 模擬資料庫回應） ----------

const PUBMED_XML = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>32644966</PMID><Article>
<Journal><JournalIssue><PubDate><Year>2020</Year></PubDate></JournalIssue><Title>Water Sci Technol</Title></Journal>
<ArticleTitle>Data-driven fault detection methods for detecting small-magnitude faults in anaerobic digestion process.</ArticleTitle>
<Abstract><AbstractText>Since volatile fatty acids (VFA) accumulation is widely suggested as a process health indicator, a VFA soft-sensor was developed based on support vector machine (SVM) and used for generating the residuals.</AbstractText></Abstract>
<AuthorList><Author><LastName>Kazemi</LastName><Initials>P</Initials></Author></AuthorList></Article></MedlineCitation>
<PubmedData><ArticleIdList><ArticleId IdType="pubmed">32644966</ArticleId><ArticleId IdType="doi">10.2166/wst.2020.026</ArticleId></ArticleIdList></PubmedData></PubmedArticle></PubmedArticleSet>`;

beforeEach(async () => {
  useDatabase(new ResearchDB('imp-' + Math.random()));
  await db.open();
  for (const h of ['www.ebi.ac.uk', 'eutils.ncbi.nlm.nih.gov', 'api.crossref.org']) setHostInterval(h, 0);
});
afterEach(() => vi.unstubAllGlobals());

describe('匯入流程', () => {
  it('建立便利貼、核實文獻、標出可能虛構、在摘要中找到段落', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('efetch.fcgi')) return new Response(PUBMED_XML);
      if (url.includes('fullTextXML')) return new Response('', { status: 404 });
      if (url.includes('europepmc') && url.includes('search')) return new Response(JSON.stringify({ resultList: { result: [] } }));
      if (url.includes('api.crossref.org/works/')) return new Response('', { status: 404 });
      if (url.includes('api.crossref.org/works?')) return new Response(JSON.stringify({ message: { items: [{ DOI: '10.1/other', title: ['Totally different paper'] }] } }));
      return new Response('', { status: 500 });
    }));
    const p = await createProject('t');
    const conv = parsePastedText('You said:\nVFA 軟感測器用什麼輸入？\nChatGPT said:\n' + ANSWER);
    const summary = await importConversation(mockProvider, p.id, conv, 'pasted_text', 'raw');
    expect(summary.questions).toBe(1);
    expect(summary.refs).toMatchObject({ verified: 1, not_found: 2 });

    const q = (await db.questions.where('projectId').equals(p.id).first())!;
    expect(q.text).toBe('VFA 軟感測器用什麼輸入？');
    const check = q.importCheck!;
    const kazemi = check.refs.find((r) => r.pmid === '32644966')!;
    expect(kazemi.status).toBe('verified');
    expect(kazemi.paperId).toBeTruthy();
    expect(check.refs.find((r) => r.firstAuthor === 'Smith')!.status).toBe('not_found');
    expect(check.refs.find((r) => r.doi)!.status).toBe('not_found');
    expect(q.reviewStatus).toBe('needs_check');

    // 第二句：SVM 殘差 → 在摘要中找到段落，引文逐字存在
    const svm = check.claims.find((c) => c.text.includes('支持向量機'))!;
    expect(svm.scope).toBe('cited');
    expect(svm.verdict).toBe('passage_abstract');
    expect(svm.evidence!.textScope).toBe('abstract');
    const doiClaim = check.claims.find((c) => c.text.includes('CatBoost'))!;
    expect(doiClaim.verdict).toBe('refs_not_found');
    for (const c of check.claims) {
      if (c.evidence) {
        const chunk = await db.chunks.get(c.evidence.chunkId);
        expect(chunk!.text.slice(c.evidence.quoteStart, c.evidence.quoteEnd)).toBe(c.evidence.quote);
      }
    }
    // 找到的文獻進入文獻池；原始對話被保存
    expect(await db.poolEntries.where('projectId').equals(p.id).count()).toBe(1);
    expect((await db.imports.toArray())[0].rawText).toBe('raw');
  });
});
