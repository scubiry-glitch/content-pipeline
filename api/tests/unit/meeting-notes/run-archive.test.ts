/**
 * unit: runEngine · run 软归档（P5）
 *
 * 失败 run 会一直污染 runs 列表。给 mn_runs.metadata 加 archived 标记：
 *   - list() 默认排除 archived=true 的 run
 *   - includeArchived=true 时不过滤
 *   - setArchived(id, bool) 写标记（幂等 JSONB 合并，仿会议归档 metadata.archived 模式）
 * 不删任何行。
 */
import { describe, it, expect, vi } from 'vitest';
import { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';

function makeDeps() {
  const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
  const deps: any = {
    db: { query },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue('') },
    embedding: { embed: vi.fn(), embedBatch: vi.fn() },
    experts: { invoke: vi.fn() },
    expertApplication: {
      resolveForMeetingKind: vi.fn(() => null),
      shouldSkipExpertAnalysis: vi.fn(() => false),
    },
    assetsAi: { parseMeeting: vi.fn().mockResolvedValue({ assetId: 'm1' }) },
    eventBus: {
      publish: vi.fn(async () => {}),
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    },
    textSearch: { search: vi.fn(), index: vi.fn() },
  };
  return { deps, query };
}

const RUN = {
  id: '0b1e2c3d-0000-4000-8000-000000000001', scope_kind: 'meeting', scope_id: null, axis: 'all',
  sub_dims: null, preset: null, strategy_spec: null, state: 'failed', triggered_by: 'manual',
  parent_run_id: null, started_at: null, finished_at: null, cost_tokens: null, cost_ms: null,
  progress_pct: null, error_message: 'Stage 1 全部 1 段失败', created_at: new Date(), module: 'meeting-notes',
  stage: null, depends_on: null, trigger_meeting_id: null, metadata: {},
};

describe('runEngine run 软归档（P5）', () => {
  it('list() 默认排除 archived=true 的 run', async () => {
    const { deps, query } = makeDeps();
    query.mockResolvedValue({ rows: [RUN], rowCount: 1 });
    const engine = new MeetingNotesEngine(deps);
    await engine.runEngine.list({});
    const sql = query.mock.calls.at(-1)![0] as string;
    expect(sql).toContain(`(metadata->>'archived')::boolean IS NOT TRUE`);
  });

  it('list({ includeArchived: true }) 不过滤 archived', async () => {
    const { deps, query } = makeDeps();
    query.mockResolvedValue({ rows: [RUN], rowCount: 1 });
    const engine = new MeetingNotesEngine(deps);
    await engine.runEngine.list({ includeArchived: true });
    const sql = query.mock.calls.at(-1)![0] as string;
    expect(sql).not.toContain(`(metadata->>'archived')::boolean IS NOT TRUE`);
  });

  it('setArchived(id, true) 写 metadata.archived + archived_at', async () => {
    const { deps, query } = makeDeps();
    query.mockResolvedValue({ rows: [1] });
    const engine = new MeetingNotesEngine(deps);
    const ok = await engine.runEngine.setArchived('0b1e2c3d-0000-4000-8000-000000000001', true);
    expect(ok).toBe(true);
    const [sql, params] = query.mock.calls.at(-1)!;
    expect(sql.replace(/\s+/g, ' ')).toContain(`metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('archived'`);
    expect(sql).toContain(`'archived_at'`);
    expect(sql).toContain(`WHERE id = $1::uuid`);
    expect(params[0]).toBe('0b1e2c3d-0000-4000-8000-000000000001');
    expect(params[1]).toBe(true);
  });

  it('setArchived(id, false) 清理标记（unarchive）', async () => {
    const { deps, query } = makeDeps();
    query.mockResolvedValue({ rows: [1] });
    const engine = new MeetingNotesEngine(deps);
    await engine.runEngine.setArchived('0b1e2c3d-0000-4000-8000-000000000001', false);
    const [sql, params] = query.mock.calls.at(-1)!;
    expect(sql).toContain(`'archived'`);
    expect(params[1]).toBe(false);
  });

  it('listRuns 路由透传 includeArchived（router 契约）', async () => {
    const { deps, query } = makeDeps();
    query.mockResolvedValue({ rows: [RUN], rowCount: 1 });
    const engine = new MeetingNotesEngine(deps);
    const spy = vi.spyOn(engine.runEngine, 'list');
    await engine.listRuns({ includeArchived: true });
    expect(spy).toHaveBeenCalledWith({ includeArchived: true });
  });
});
