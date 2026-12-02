// 答案是否需要重新查核：文獻池換版本、問題改過、或文獻補上了全文（段落變多）。
import type { Answer } from '../domain/types';

export function staleReasons(answer: Answer, questionText: string, poolVersion: number, poolChunkCount: number | undefined): string[] {
  const out: string[] = [];
  if (answer.poolVersion < poolVersion) out.push(`文獻池已更新（答案用的是 v${answer.poolVersion}，現在是 v${poolVersion}）`);
  if (answer.questionText !== undefined && answer.questionText.trim() !== questionText.trim()) out.push('問題改過了');
  if (answer.chunkCount !== undefined && poolChunkCount !== undefined && poolChunkCount > answer.chunkCount)
    out.push(`文獻補上了新的段落（例如全文）：回答時 ${answer.chunkCount} 段，現在 ${poolChunkCount} 段`);
  return out;
}
