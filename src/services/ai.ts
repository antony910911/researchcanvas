import type { AIProvider, StructuredRequest, StructuredResult } from '../ai/types';
import { logModelRun } from '../db/repo';

/** 所有 AI 呼叫都經過這裡：統一寫入 modelRuns（不記錄正文），失敗時直接拋錯，不靜默切換服務 */
export async function runAI<T>(provider: AIProvider, projectId: string, req: StructuredRequest<T>): Promise<StructuredResult<T>> {
  try {
    const res = await provider.generateStructured(req);
    await logModelRun({
      projectId, provider: res.provider, model: res.model, task: req.task,
      inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: res.costUsd,
      ok: true, error: null, isMock: res.isMock,
    });
    return res;
  } catch (e) {
    await logModelRun({
      projectId, provider: provider.id, model: 'unknown', task: req.task,
      inputTokens: 0, outputTokens: 0, costUsd: 0, ok: false, error: String((e as Error).message ?? e), isMock: provider.isMock,
    });
    throw e;
  }
}
