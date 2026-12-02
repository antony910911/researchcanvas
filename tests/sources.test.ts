import './setup-dom';
import { describe, expect, it } from 'vitest';
import { mergeResults } from '../src/sources';
import { buildEpmcQuery, parseJatsFullText, recordToResult, splitEpmcAbstract } from '../src/sources/europepmc';
import { buildPubmedTerm, parsePubmedXml } from '../src/sources/pubmed';
import { sectionFromTitle } from '../src/sources/sections';

const noFilters = { yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' };

// 結構仿照 efetch 回傳格式（內容為測試用）
const PUBMED_XML = `<?xml version="1.0"?>
<PubmedArticleSet><PubmedArticle>
<MedlineCitation><PMID Version="1">111</PMID><Article>
<Journal><JournalIssue><PubDate><Year>2020</Year></PubDate></JournalIssue><Title>Test Journal</Title></Journal>
<ArticleTitle>A test title.</ArticleTitle>
<ELocationID EIdType="doi">10.1/abc</ELocationID>
<Abstract><AbstractText Label="METHODS">We did things.</AbstractText><AbstractText Label="RESULTS">It worked at 37 °C.</AbstractText></Abstract>
<AuthorList><Author><LastName>Doe</LastName><Initials>J</Initials></Author><Author><CollectiveName>Study Group</CollectiveName></Author></AuthorList>
</Article></MedlineCitation>
<PubmedData><ArticleIdList><ArticleId IdType="pubmed">111</ArticleId><ArticleId IdType="doi">10.1/abc</ArticleId><ArticleId IdType="pmc">PMC999</ArticleId></ArticleIdList>
<ReferenceList><Reference><ArticleIdList><ArticleId IdType="pmc">PMC_WRONG</ArticleId><ArticleId IdType="doi">10.9/wrong</ArticleId></ArticleIdList></Reference></ReferenceList>
</PubmedData></PubmedArticle></PubmedArticleSet>`;

const JATS = `<?xml version="1.0"?>
<article><front><article-meta><abstract><p>This abstract paragraph is long enough to be kept as a chunk.</p></abstract></article-meta></front>
<body>
<sec><title>Introduction</title><p id="p1">Background paragraph that explains why the study matters for digestion.</p></sec>
<sec><title>Materials and methods</title>
  <sec><title>Reactor operation</title><p id="p2">The reactor was operated at 37 °C with an HRT of 20 days in all runs.</p></sec>
</sec>
<sec><title>Results and discussion</title><p id="p3">Methane yield reached 300 mL/g VS under the tested loading rate.</p>
  <table-wrap id="t1"><label>Table 1</label><caption><p>Operational parameters of the reactors.</p></caption></table-wrap>
  <sec><title>Limitations of this study</title><p id="p4">However, only one inoculum source was tested in this work, limiting generality.</p></sec>
</sec>
<sec><title>Conclusions</title><p>short</p></sec>
</body>
<back><sec><title>Acknowledgements</title><p>We thank the funding agency for supporting this research project.</p></sec></back>
</article>`;

describe('PubMed', () => {
  it('解析書目與結構化摘要，且不混入參考文獻的識別碼', () => {
    const [r] = parsePubmedXml(PUBMED_XML);
    expect(r.paper.externalIds).toEqual({ pmid: '111', pmcid: 'PMC999', doi: '10.1/abc' });
    expect(r.paper.title).toBe('A test title');
    expect(r.paper.year).toBe(2020);
    expect(r.paper.authors).toEqual(['Doe J', 'Study Group']);
    expect(r.paper.isMock).toBe(false);
    expect(r.paper.fullTextStatus).toBe('abstract_only');
    expect(r.chunks.map((c) => c.text)).toEqual(['METHODS: We did things.', 'RESULTS: It worked at 37 °C.']);
    expect(r.chunks.every((c) => c.section === 'abstract')).toBe(true);
  });
  it('檢索式加上篩選', () => {
    expect(buildPubmedTerm('a AND b', { ...noFilters, studyTypes: ['review'], exclude: 'rat, in vitro' })).toBe(
      '(a AND b) AND review[pt] NOT (rat OR "in vitro")',
    );
  });
});

describe('Europe PMC', () => {
  it('摘要依 h4 切段', () => {
    expect(splitEpmcAbstract('<h4>Background</h4>Why <i>this</i>.<h4>Results</h4>It &amp; that.')).toEqual([
      'Background: Why this .',
      'Results: It & that.',
    ]);
  });
  it('紀錄轉換', () => {
    const r = recordToResult({ id: '1', source: 'MED', pmid: '1', pmcid: 'PMC1', doi: '10.1/x', title: 'T.', authorString: 'A B, C D.', pubYear: '2021', abstractText: 'Plain.' }, 0);
    expect(r.paper.authors).toEqual(['A B', 'C D']);
    expect(r.paper.externalIds.pmcid).toBe('PMC1');
    expect(r.chunks).toHaveLength(1);
  });
  it('查詢語法', () => {
    expect(buildEpmcQuery('x', { ...noFilters, yearFrom: 2019 })).toBe('(x) AND (PUB_YEAR:[2019 TO 3000])');
  });
  it('JATS 全文切段與章節判斷', () => {
    const c = parseJatsFullText(JATS, 'PMC1', { includeAbstract: true });
    const by = (s: string) => c.filter((x) => x.text.includes(s))[0];
    expect(by('This abstract').section).toBe('abstract');
    expect(by('Background paragraph').section).toBe('introduction');
    expect(by('operated at 37').section).toBe('methods');
    expect(by('Methane yield').section).toBe('results');
    expect(by('only one inoculum').section).toBe('limitations');
    expect(by('Operational parameters').text).toMatch(/^\[Table 1 說明，數據需回原文核對\]/);
    expect(by('Methane yield').xmlParagraphId).toBe('PMC1#p3');
    expect(c.some((x) => x.text === 'short')).toBe(false);
    expect(parseJatsFullText(JATS, 'PMC1', { includeAbstract: false }).some((x) => x.section === 'abstract')).toBe(false);
  });
  it('章節標題對應', () => {
    expect(sectionFromTitle('Materials and Methods')).toBe('methods');
    expect(sectionFromTitle('Future perspectives')).toBe('limitations');
    expect(sectionFromTitle('Supplementary Information')).toBe('supplementary');
  });
});

describe('合併來源', () => {
  it('以 PMID 去重並保留 Europe PMC 紀錄、補齊識別碼', () => {
    const pm = parsePubmedXml(PUBMED_XML);
    const ep = [recordToResult({ id: '111', source: 'MED', pmid: '111', title: 'A test title', abstractText: '' }, 0)];
    const merged = mergeResults(pm, ep);
    expect(merged).toHaveLength(1);
    expect(merged[0].paper.source).toBe('europepmc');
    expect(merged[0].paper.externalIds.pmcid).toBe('PMC999');
    expect(merged[0].chunks).toHaveLength(2); // Europe PMC 無摘要時取 PubMed 的
  });
});

describe('合併來源（無共同識別碼）', () => {
  it('以標題去重', () => {
    const a = [recordToResult({ id: '1', source: 'MED', pmid: '5', title: 'Same Title: A Study.', abstractText: 'x' }, 0)];
    a[0].paper.source = 'pubmed';
    const b = [recordToResult({ id: 'PPR1', source: 'PPR', title: 'Same title - a study', abstractText: 'x' }, 0)];
    const m = mergeResults(a, b);
    expect(m).toHaveLength(1);
    expect(m[0].paper.externalIds.pmid).toBe('5');
  });
});

describe('OpenAlex', () => {
  it('倒排索引還原摘要、識別碼正規化', async () => {
    const { workToResult, invertedToText, buildOpenAlexFilter } = await import('../src/sources/openalex');
    expect(invertedToText({ world: [1], hello: [0], again: [2] })).toBe('hello world again');
    const r = workToResult(
      {
        id: 'https://openalex.org/W123',
        doi: 'https://doi.org/10.1016/J.X.2020.1',
        title: 'Soft sensor for <i>VFA</i>.',
        publication_year: 2020,
        ids: { pmid: 'https://pubmed.ncbi.nlm.nih.gov/555', pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/777' },
        authorships: [{ author: { display_name: 'A B' } }],
        primary_location: { source: { display_name: 'Water Research' } },
        abstract_inverted_index: { Digestion: [0], works: [1] },
      },
      0,
    );
    expect(r.paper.externalIds).toEqual({ pmid: '555', pmcid: 'PMC777', doi: '10.1016/j.x.2020.1' });
    expect(r.paper.title).toBe('Soft sensor for VFA');
    expect(r.paper.journal).toBe('Water Research');
    expect(r.chunks[0].text).toBe('Digestion works');
    const f = buildOpenAlexFilter({ booleanQuery: '"anaerobic digestion"[tiab] AND VFA[MeSH]', terms: [], filters: { ...noFilters, yearFrom: 2018, exclude: 'rat' } });
    expect(f).toBe('title_and_abstract.search:("anaerobic digestion" AND VFA) NOT (rat),publication_year:2018-');
  });
  it('三個來源合併：同一篇保留 Europe PMC，其次 PubMed', () => {
    const mk = (source: 'pubmed' | 'europepmc' | 'openalex', doi: string, pmid: string | null = null) => {
      const r = recordToResult({ id: 'x', source: 'MED', title: 'Paper ' + doi, abstractText: '' }, 0);
      r.paper.source = source;
      r.paper.externalIds = { pmid, pmcid: null, doi };
      return r;
    };
    const m = mergeResults([mk('pubmed', '10.1/a', '1')], [mk('europepmc', '10.1/b')], [mk('openalex', '10.1/a'), mk('openalex', '10.1/c')]);
    expect(m).toHaveLength(3);
    expect(m.find((x) => x.paper.externalIds.doi === '10.1/a')!.paper.source).toBe('pubmed');
  });
});
