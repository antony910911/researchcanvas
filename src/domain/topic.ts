import type { ID } from './types';

/** 研究主題便利貼在白板上的節點 id（不是一般的問題便利貼，不能刪除） */
export const topicNodeId = (projectId: ID) => `topic:${projectId}`;
export const isTopicNode = (id: string) => id.startsWith('topic:');
