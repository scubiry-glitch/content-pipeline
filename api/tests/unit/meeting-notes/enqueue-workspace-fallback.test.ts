/**
 * 单元：runEngine.enqueue 的工作区兜底
 *
 * 背景：API-key / 脚本等无会话上下文的入队入口不传 workspaceId，run 曾静默落
 * mn_runs.workspace_id 的 DB DEFAULT（Default 工作区）。当会议资产在非共享工作区时，
 * persistQualityGate 要求 run 与资产同工作区（或资产工作区 is_shared），UPDATE 命中
 * 0 行 → staged 跑完 stage0–5 后抛「staged：本次会议运行的质检回执未写入」，整场判 failed。
 *
 * 修法（只改入队，不动质检门禁）：
 *   - meeting scope 且未显式传 workspaceId → 按资产 workspace_id 兜底；查不到资产回落 DEFAULT；
 *   - 非 meeting scope / 显式传值 / 查不到资产 → 行为不变（显式值 / 无该列的 DEFAULT INSERT）；
 *   - scope+axis 去重命中历史 queued run 且工作区不一致 → 复用前顺手 UPDATE 到有效工作区；
 *     running 的不动。
 */
import { describe, it, expect, vi } from 'vitest';
import { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';

const ASSET_WS = '95672cbf-88bb-4593-a787-264b898c762f';
const DEFAULT_WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const MEETING_ID = '6e16dfa1-1111-4ccc-8ddd-000000000001';
const ENQUEUE = { scope: { kind: 'meeting', id: MEETING_ID }, axis: 'all', triggeredBy: 'manual' } as const;

function makeDeps() {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const deps: any = {
    db: { query },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue('') },
    embedding: { embed: vi.fn(), embedBatch: vi.fn() },
    experts: { invoke: vi.fn() },
    expertApplication: { resolveForMeetingKind: vi.fn(() => null), shouldSkipExpertAnalysis: vi.fn(() => false) },
    assetsAi: { parseMeeting: vi.fn().mockResolvedValue({ assetId: MEETING_ID }) },
    eventBus: { publish: vi.fn(async () => {}), subscribe: vi.fn(), unsubscribe: vi.fn() },
    textSearch: { search: vi.fn(), index: vi.fn() },
  };
  return { deps, query };
}

/** 带显式 workspace_id 列的 INSERT 分支含 'metadata, workspace_id'；DEFAULT 分支没有 */
const isExplicitWsInsert = (sql: string) => sql.includes('metadata, workspace_id');
const insertCalls = (query: any) => query.mock.calls.filter((c: any[]) => String(c[0]).includes('INSERT INTO mn_runs'));
const assetWsLookups = (query: any) =>
  query.mock.calls.filter((c: any[]) => String(c[0]).includes('SELECT workspace_id::text AS workspace_id FROM assets'));
const wsRepairUpdates = (query: any) =>
  query.mock.calls.filter((c: any[]) => String(c[0]).includes('UPDATE mn_runs SET workspace_id'));

describe('runEngine.enqueue · 按资产工作区兜底', () => {
  it('meeting scope 未传 workspaceId → INSERT 带资产工作区', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO mn_runs')) return { rows: [{ id: 'run-new' }] };
      if (sql.includes('SELECT workspace_id::text AS workspace_id FROM assets')) return { rows: [{ workspace_id: ASSET_WS }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun(ENQUEUE);
    expect(r.ok).toBe(true);
    const [ins] = insertCalls(query);
    expect(ins).toBeDefined();
    expect(isExplicitWsInsert(ins[0])).toBe(true);
    expect(ins[1]).toContain(ASSET_WS);
    expect(ins[1]).not.toContain(DEFAULT_WS);
  });

  it('显式 workspaceId 优先，且不再查资产工作区', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO mn_runs')) return { rows: [{ id: 'run-new' }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun({ ...ENQUEUE, workspaceId: ASSET_WS });
    expect(r.ok).toBe(true);
    const [ins] = insertCalls(query);
    expect(isExplicitWsInsert(ins[0])).toBe(true);
    expect(ins[1]).toContain(ASSET_WS);
    expect(assetWsLookups(query).length).toBe(0);
  });

  it('非 meeting scope 未传 workspaceId → 仍走无该列的 DEFAULT INSERT，不查资产', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO mn_runs')) return { rows: [{ id: 'run-new' }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun({ scope: { kind: 'library' }, axis: 'all', triggeredBy: 'manual' });
    expect(r.ok).toBe(true);
    const [ins] = insertCalls(query);
    expect(isExplicitWsInsert(ins[0])).toBe(false);
    expect(assetWsLookups(query).length).toBe(0);
    const dedupe = query.mock.calls.find(([sql]) => sql.includes("state IN ('queued','running')"));
    expect(dedupe?.[0]).toContain("FROM workspaces WHERE slug = 'default'");
    expect(dedupe?.[1]).toEqual(['library', null, 'all', null, true]);
  });

  it('meeting scope 资产查不到 → 回落 DEFAULT INSERT', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO mn_runs')) return { rows: [{ id: 'run-new' }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun(ENQUEUE);
    expect(r.ok).toBe(true);
    const [ins] = insertCalls(query);
    expect(isExplicitWsInsert(ins[0])).toBe(false);
    expect(assetWsLookups(query).length).toBe(1);
  });

  it('去重命中历史 queued run（Default 工作区）→ 复用并顺手修正工作区，不再 INSERT', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("state IN ('queued','running')")) return { rows: [{ id: 'run-old', state: 'queued', workspace_id: DEFAULT_WS }] };
      if (sql.includes('SELECT workspace_id::text AS workspace_id FROM assets')) return { rows: [{ workspace_id: ASSET_WS }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun(ENQUEUE);
    expect(r).toEqual({ ok: true, runId: 'run-old', reason: 'dedupe-existing' });
    expect(insertCalls(query).length).toBe(0);
    const [upd] = wsRepairUpdates(query);
    expect(upd).toBeDefined();
    expect(upd[1]).toEqual(['run-old', ASSET_WS]);
  });

  it('去重命中 running run（工作区不一致）→ 只复用，不改工作区', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("state IN ('queued','running')")) return { rows: [{ id: 'run-old', state: 'running', workspace_id: DEFAULT_WS }] };
      if (sql.includes('SELECT workspace_id::text AS workspace_id FROM assets')) return { rows: [{ workspace_id: ASSET_WS }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun(ENQUEUE);
    expect(r).toEqual({ ok: true, runId: 'run-old', reason: 'dedupe-existing' });
    expect(wsRepairUpdates(query).length).toBe(0);
    expect(insertCalls(query).length).toBe(0);
  });

  it('去重命中 queued run 且工作区已一致 → 复用，不发 UPDATE', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("state IN ('queued','running')")) return { rows: [{ id: 'run-old', state: 'queued', workspace_id: ASSET_WS }] };
      if (sql.includes('SELECT workspace_id::text AS workspace_id FROM assets')) return { rows: [{ workspace_id: ASSET_WS }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun(ENQUEUE);
    expect(r).toEqual({ ok: true, runId: 'run-old', reason: 'dedupe-existing' });
    expect(wsRepairUpdates(query).length).toBe(0);
  });

  it.each(['queued', 'running'])('全库重算不能复用或改写其他工作区的 %s 任务', async state => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string, args: unknown[]) => {
      if (sql.includes("state IN ('queued','running')")) {
        if (sql.includes('workspace_id = $4') && args[3] === ASSET_WS && args[4] === false) return { rows: [] };
        return { rows: [{ id: 'run-other', state, workspace_id: DEFAULT_WS }] };
      }
      if (sql.includes('INSERT INTO mn_runs')) return { rows: [{ id: 'run-new' }] };
      return { rows: [] };
    });
    const result = await new MeetingNotesEngine(deps).enqueueRun({
      scope: { kind: 'library' }, axis: 'people', workspaceId: ASSET_WS, triggeredBy: 'manual',
    });
    expect(result.runId).toBe('run-new');
    expect(wsRepairUpdates(query)).toHaveLength(0);
    expect(insertCalls(query)).toHaveLength(1);
  });

  it('全库同工作区、同轴的任务仍然复用', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => sql.includes("state IN ('queued','running')")
      ? { rows: [{ id: 'run-same', state: 'queued', workspace_id: ASSET_WS }] } : { rows: [] });
    const result = await new MeetingNotesEngine(deps).enqueueRun({
      scope: { kind: 'library' }, axis: 'people', workspaceId: ASSET_WS, triggeredBy: 'manual',
    });
    expect(result).toMatchObject({ runId: 'run-same', reason: 'dedupe-existing' });
    expect(insertCalls(query)).toHaveLength(0);
  });
});
