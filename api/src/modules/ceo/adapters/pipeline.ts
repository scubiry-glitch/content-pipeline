// CEO Module — pipeline adapter
// 注入 db + 三外部 engine 句柄 (meeting-notes / expert / content-library)
// 所有跨模块查询走 engine 接口，不直接 SQL 跨表

import { createPool } from '../../../db/connection.js';
import { createOutboxEventBus, type OutboxPool } from '../../../kernel/events/index.js';
import type {
  CeoEngineDeps,
  CeoEventBusAdapter,
  DatabaseAdapter,
  MeetingNotesEngineHandle,
  ExpertEngineHandle,
  ContentLibraryEngineHandle,
  CeoLLMAdapter,
} from '../types.js';

interface PipelineDepsInput {
  /** PostgreSQL query function (db/connection.ts query) */
  dbQuery: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
  meetingNotesEngine?: MeetingNotesEngineHandle;
  expertEngine?: ExpertEngineHandle;
  contentLibraryEngine?: ContentLibraryEngineHandle;
  /** g3/g4 LLM 任务用，可选；不传则 stub */
  llm?: CeoLLMAdapter;
  eventBus?: CeoEventBusAdapter;
  outboxPool?: OutboxPool | null;
}

export function createCeoPipelineDeps(input: PipelineDepsInput): CeoEngineDeps {
  const db: DatabaseAdapter = {
    query: (sql, params) => input.dbQuery(sql, params),
  };
  const resolvePool =
    input.outboxPool !== undefined
      ? input.outboxPool
      : () => (process.env.VITEST === 'true' || process.env.KERNEL_OUTBOX === '0' ? null : createPool());

  return {
    db,
    meetingNotes: input.meetingNotesEngine,
    expert: input.expertEngine,
    contentLibrary: input.contentLibraryEngine,
    llm: input.llm,
    eventBus:
      input.eventBus ??
      createOutboxEventBus({
        consumerPrefix: 'ceo',
        pool: resolvePool,
      }),
  };
}
