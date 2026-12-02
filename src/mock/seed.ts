// 建立示範專案（全部為 MOCK 資料）
import { mockProvider } from '../ai/mockProvider';
import { addEdge, addToPool, createProject, createQuestion } from '../db/repo';
import type { Project } from '../domain/types';
import { runSearch, suggestQuery } from '../services/searchService';
import { mockSource } from '../sources';

export const DEMO_TOPIC = '如何用 AI 推估厭氧醱酵的揮發性脂肪酸（VFA）並監測穩定性？';

export async function createDemoProject(): Promise<Project> {
  const p = await createProject('[MOCK 示範] 厭氧醱酵智慧化', DEMO_TOPIC);
  const kw = await suggestQuery(mockProvider, p.id, DEMO_TOPIC);
  const filters = { yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' };
  const { paperIds } = await runSearch(mockSource, p.id, DEMO_TOPIC, kw.data, filters);
  await addToPool(p.id, paperIds);
  const q1 = await createQuestion(p.id, '目前監測 VFA 的技術路線有哪些？', 260, 0, '#fff1a8');
  const q2 = await createQuestion(p.id, '如何建立 VFA 軟感測器？需要哪些輸入？', 80, 220, '#cfe5ff');
  const q3 = await createQuestion(p.id, 'VFA/鹼度比的警戒門檻是多少？', 440, 220, '#ffd3e2');
  const q4 = await createQuestion(p.id, '為什麼模型跨場域會失效？', 80, 440, '#c8f1dc');
  await addEdge(p.id, q1.id, q2.id);
  await addEdge(p.id, q2.id, q4.id);
  await addEdge(p.id, q1.id, q3.id);
  return p;
}
