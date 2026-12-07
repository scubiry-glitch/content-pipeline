// runs/persistClaudeFacts.ts — 把 Claude CLI 输出的 facts SPO 写到 content_facts 表
//
// claudeCliFullPipeline.ts 让 Claude 输出 facts: [{ subject, predicate, object, confidence, context: { quote } }]，
// 这里把每条转成 content_facts 行 INSERT。重跑同一 meeting 时按 (asset_id, context.source='claude_cli')
// 复合键 DELETE 旧行后再批量 INSERT，不影响其他来源（手工录入 / 其他 LLM 抽取等）。
//
// content_facts 跟 wiki 的关系：wikiGenerator.generate() 直接 SELECT * FROM content_facts WHERE asset_id IN (...)
// 把 SPO 渲染成 obsidian 风格的 entities/<subject>.md 和 sources/<asset_id>.md。所以这里写完之后
// 用户在 /content-library/wiki 点 generate 就能看到这场会议的 facts 进入 wiki。

import { AsyncLocalStorage } from 'node:async_hooks';
import type { MeetingNotesDeps } from '../../types.js';
import { ingestFacts } from '../../../content-library/index.js';

// SOURCE_TAG 默认 'claude_cli'；通过 AsyncLocalStorage 让 api-oneshot 调用方覆盖成 'API Oneshot'
const sourceStorage = new AsyncLocalStorage<string>();
function SOURCE_TAG(): string {
  return sourceStorage.getStore() ?? 'claude_cli';
}
/** 调用方包一层即可让本次 facts 落库改用别的 source 标签 */
export function withFactsSource<T>(sourceTag: string, fn: () => Promise<T>): Promise<T> {
  return sourceStorage.run(sourceTag, fn);
}

export interface ClaudeFact {
  /** 三元组主语; runtime 校验空字符串后跳过 */
  subject?: string;
  predicate?: string;
  object?: string;
  confidence?: number;
  /** Phase H · 必填 (claude prompt 已强制); 不合法时回退 'E99.OTHER' */
  taxonomy_code?: string;
  context?: { quote?: string; [k: string]: unknown };
  [k: string]: unknown;
}

/**
 * 把 facts 写入 content_facts（经 App 2 公开接口 ingestFacts，ADR-006 P0.7）。
 * 每条带 context.source='claude_cli'（或覆盖标签）标记，重跑只清这批不动别的。
 */
export async function persistClaudeFacts(
  deps: MeetingNotesDeps,
  meetingId: string,
  facts: ClaudeFact[],
  workspaceId?: string | null,
): Promise<{ inserted: number; deleted: number }> {
  const result = await ingestFacts(
    deps.db,
    workspaceId ?? null,
    (facts ?? []).map((f) => ({
      subject: f?.subject,
      predicate: f?.predicate,
      object: f?.object,
      confidence: f?.confidence,
      taxonomyCode: f?.taxonomy_code ?? null,
      quote: typeof f?.context?.quote === 'string' ? f.context.quote : null,
    })),
    {
      assetId: meetingId,
      sourceTag: SOURCE_TAG(),
      replaceSourceTags: ['claude_cli', 'API Oneshot'],
      validateTaxonomy: true,
      baseContext: { meetingId },
    },
  );

  for (const err of result.errors) {
    console.warn('[persistClaudeFacts] ingest error:', err);
  }
  if (result.inserted > 0 || result.deleted > 0) {
    console.log(`[persistClaudeFacts] meeting ${meetingId}: cleaned ${result.deleted}, inserted ${result.inserted}`);
  }
  return { inserted: result.inserted, deleted: result.deleted };
}
