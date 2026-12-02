// 建立示範專案（全部為 MOCK 資料）
import { mockProvider } from '../ai/mockProvider';
import { addEdge, addToPool, createProject, createQuestion, updateProject } from '../db/repo';
import { topicNodeId } from '../domain/topic';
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
  const q1 = await createQuestion(p.id, '目前監測 VFA 的技術路線有哪些？', 300, 0, '#2b5fae');
  const q2 = await createQuestion(p.id, '如何建立 VFA 軟感測器？需要哪些輸入？', 80, 220, '#1f7a3d');
  const q3 = await createQuestion(p.id, 'VFA/鹼度比的警戒門檻是多少？', 520, 220, '#b0541c');
  const q4 = await createQuestion(p.id, '為什麼模型跨場域會失效？', 80, 440, '#a3322a');
  await updateProject(p.id, { topicX: 130, topicY: -230, topicW: 560 });
  await addEdge(p.id, topicNodeId(p.id), q1.id);
  await addEdge(p.id, q1.id, q2.id);
  await addEdge(p.id, q2.id, q4.id);
  await addEdge(p.id, q1.id, q3.id);
  return p;
}
