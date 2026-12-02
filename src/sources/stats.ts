/** 最近一次搜尋時，各資料庫回報的「符合條件的總篇數」（不是實際取回的篇數） */
export const searchTotals: { pubmed: number | null; europepmc: number | null; openalex: number | null; epo: number | null } = { pubmed: null, europepmc: null, openalex: null, epo: null };

export function resetSearchTotals() {
  searchTotals.pubmed = null;
  searchTotals.europepmc = null;
  searchTotals.openalex = null;
  searchTotals.epo = null;
}
