// Pipeline Adapter — 桥接 pipeline 已有服务到 Content Library 模块
// 嵌入式部署时使用

import { routerLlm } from '../model/provider.js';
import type {
  ContentLibraryDeps,
  DatabaseAdapter,
  EmbeddingAdapter,
} from '../types.js';
import { PostgresTextSearch } from './postgres-text-search.js';
import { createPool } from '../../../db/connection.js';
import { createOutboxEventBus, type OutboxPool } from '../../../kernel/events/index.js';

/** 内容库表为 vector(768)；主站 embedding 多为 1536，需对齐维度 */
function coerceVec768(v: number[]): number[] {
  if (v.length === 768) return v;
  if (v.length > 768) return v.slice(0, 768);
  const out = v.slice();
  while (out.length < 768) out.push(0);
  return out;
}

/**
 * 一键创建 pipeline 环境的全部依赖
 *
 * 用法:
 *   import { query } from '../../db/connection.js';
 *   import { generateEmbedding } from '../../services/llm.js';
 *   // 须先 initLLMRouter（与 server.ts 相同）
 *   const deps = createContentLibraryPipelineDeps(query, undefined, generateEmbedding);
 *   const engine = createContentLibraryEngine(deps);
 *
 * @param _legacyGenerate 已废弃；内容库 LLM 固定使用 initLLMRouter 注册的 LLMRouter（task: content_library）
 */
export function createContentLibraryPipelineDeps(
  queryFn: (sql: string, params?: any[]) => Promise<{ rows: any[] }>,
  _legacyGenerate?: (prompt: string, taskType?: string, options?: any) => Promise<{ content: string }>,
  embedFn?: (text: string) => Promise<number[]>,
  outboxPool?: OutboxPool | null,
  withWorkspace?: DatabaseAdapter['withWorkspace'],
): ContentLibraryDeps {
  void _legacyGenerate;
  const db: DatabaseAdapter = { query: queryFn, withWorkspace };

  async function embed(text: string): Promise<number[]> {
    if (!embedFn) throw new Error('Content library embedding is not configured');
    return coerceVec768(await embedFn(text));
  }
  const embedding: EmbeddingAdapter = {
    embed,
    embedBatch: texts => Promise.all(texts.map(embed)),
  };

  const resolvePool =
    outboxPool !== undefined
      ? outboxPool
      : () => (process.env.VITEST === 'true' || process.env.KERNEL_OUTBOX === '0' ? null : createPool());

  return {
    db,
    llm: routerLlm,
    embedding,
    textSearch: new PostgresTextSearch(db),
    eventBus: createOutboxEventBus({
      consumerPrefix: 'content-library',
      pool: resolvePool,
    }),
  };
}
