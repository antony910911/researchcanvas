import type { Purpose, Section } from './types';

export interface PurposeDef {
  id: Purpose;
  label: string;
  hint: string;
  read: string;
  done: string;
  /** 二次檢索時的章節加權 */
  sectionWeights: Partial<Record<Section, number>>;
}

// 依使用者筆記「2.2 四種目的」與規格書目的對照表
export const PURPOSES: PurposeDef[] = [
  {
    id: 'map',
    label: '建立地圖',
    hint: '我剛進這個題目',
    read: '回顧文章與高被引論文，只看摘要與圖',
    done: '能畫出技術分支、成熟度及主要路線',
    sectionWeights: { abstract: 1.6, introduction: 1.3, discussion: 1.1 },
  },
  {
    id: 'method',
    label: '找方法',
    hint: '我要做某件事',
    read: '做過同一件事的論文，直接看材料與方法、補充資料',
    done: '操作條件、步驟與限制足以判斷可否重現',
    sectionWeights: { methods: 1.8, supplementary: 1.5 },
  },
  {
    id: 'number',
    label: '找數字',
    hint: '我要一個可以拿來算的參數',
    read: '圖表與表格，找到後回到正文確認單位與條件',
    done: '數值、單位、基準、條件及出處齊全',
    sectionWeights: { results: 1.8, methods: 1.2 },
  },
  {
    id: 'gap',
    label: '找缺口',
    hint: '我要想新題目',
    read: '討論與限制，專看作者自己說做不到什麼',
    done: '研究缺口、相反證據、待驗證假說的問題清單',
    sectionWeights: { limitations: 1.9, discussion: 1.5 },
  },
];

export const purposeDef = (p: Purpose): PurposeDef => PURPOSES.find((d) => d.id === p)!;
