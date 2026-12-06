/**
 * ADR-005 G1.2 · staged 模式骨架：enqueue / recover / execute 分支 + runStagedMode（Stage 0）
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import * as stagedRunner from '../../../src/modules/meeting-notes/runs/staged/stagedRunner.js';
import { PersonRoster } from '../../../src/modules/meeting-notes/runs/personRoster.js';

const M = '11111111-1111-1111-1111-111111111111';

function makeEventBus() {
  const em = new EventEmitter();
  return {
    publish: vi.fn(async (e: string, p: any) => { em.emit(e, p); }),
    subscribe: vi.fn((e: string, h: (p: any) => Promise<void>) => { em.on(e, (p) => { h(p).catch(() => {}); }); }),
    unsubscribe: vi.fn(),
  };
}

function baseDeps(query: any) {
  return {
    db: { query },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue('') },
    embedding: { embed: vi.fn().mockResolvedValue([]), embedBatch: vi.fn() },
    experts: { invoke: vi.fn() },
    expertApplication: { resolveForMeetingKind: vi.fn(() => null), shouldSkipExpertAnalysis: vi.fn(() => false) },
    assetsAi: { parseMeeting: vi.fn() },
    eventBus: makeEventBus(),
    textSearch: { search: vi.fn(), index: vi.fn() },
  } as any;
}

afterEach(() => vi.restoreAllMocks());

describe('runStagedMode · Stage 0', () => {
  it('加载转写 → 构建 Stage 0 → 把统计写进 mn_runs.metadata.staged.stage0', async () => {
    const sqls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM assets/i.test(sql) && /content/i.test(sql) && !/content_entities/.test(sql)) {
        return { rows: [{ id: M, title: '周会', content: '张三：华东试点进展如何？\n李四：贝壳那边已经签了。', metadata: {}, workspace_id: 'ws-1' }] };
      }
      if (/FROM content_entities/i.test(sql)) return { rows: [{ id: 'e-bk', canonical_name: '贝壳', entity_type: 'company', aliases: [] }] };
      return { rows: [], rowCount: 0 };
    });
    const fakeRoster = {
      match: (label: string) => (label === '张三' ? { personId: 'u-z', tier: 'exact', score: 1, normalized: label, candidates: [] } : { personId: null, tier: 'none', score: 0, normalized: label, candidates: [] }),
      listMembers: () => [{ id: 'u-z', canonicalName: '张三', aliases: [] }, { id: 'u-l', canonicalName: '李四', aliases: [] }],
      attendees: () => ['u-z'],
      resolve: (n: string) => (n === '张三' ? 'u-z' : null),
      flushUnresolved: vi.fn(async () => 1),
    };
    vi.spyOn(PersonRoster, 'build').mockResolvedValue(fakeRoster as any);
    const steps: string[] = [];
    const deps = baseDeps(query);
    deps.llm.completeWithSystem = vi.fn().mockResolvedValue(JSON.stringify({
      commitments: [{ localId: 'C1', text: '跟进贝壳合同', owner: { name: '王五', refId: null }, anchorTurns: [2] }],
    }));
    const out = await stagedRunner.runStagedMode(deps, {
      runId: 'run-1', meetingId: M, writeStep: async (_s, _r, label) => { steps.push(label); },
    });
    expect(out.stage0.stats).toMatchObject({ turnCount: 2, speakerCount: 2 });
    expect(out.stage0.people.map((p) => p.ref)).toEqual(['P:01', 'P:02']);
    expect(out.stage0.entities.map((e) => e.name)).toEqual(['贝壳']);
    const upd = sqls.find((x) => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql))!;
    expect(upd).toBeDefined();
    const meta = JSON.parse(upd.params[1]);
    expect(meta.stage0).toMatchObject({ turnCount: 2, speakerCount: 2, segmentCount: 1, people: 2, entities: 1 });
    expect(steps.some((s) => /Stage 0/.test(s))).toBe(true);
    // Stage 1 / 1.5：未解析负责人的承诺照常落库，未解析名由花名册 flush
    expect(out.stage1.stats).toMatchObject({ segments: 1, nodes: 1, failedSegments: 0 });
    const ins = sqls.find((x) => /INSERT INTO mn_commitments/.test(x.sql))!;
    expect(ins.params).toContain('王五');
    expect(fakeRoster.flushUnresolved).toHaveBeenCalledTimes(1);
    const metas = sqls.filter((x) => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql)).map((x) => JSON.parse(x.params[1]));
    const m15 = metas.find((m) => m.stage15)!.stage15;
    expect(m15).toMatchObject({ peopleUnresolved: 1, unresolvedPeople: ['王五'] });
    expect(steps.some((s) => /Stage 1\.5 完成/.test(s))).toBe(true);
  });

  it('会议没有内容时抛错（run 标 failed）', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    await expect(stagedRunner.runStagedMode(baseDeps(query), { runId: 'r', meetingId: M, writeStep: async () => {} }))
      .rejects.toThrow(/无内容|not found/);
  });
});

describe('runEngine · staged 分支', () => {
  it('enqueue mode=staged 时写入 metadata.mode=staged', async () => {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (/INSERT INTO mn_runs/i.test(sql)) return { rows: [{ id: 'run-new' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const engine = new MeetingNotesEngine(baseDeps(query));
    (engine.runEngine as any).queue.enqueue = vi.fn();
    await engine.enqueueRun({ scope: { kind: 'meeting', id: M }, axis: 'all', mode: 'staged' } as any);
    const ins = calls.find((c) => /INSERT INTO mn_runs/i.test(c.sql))!;
    const metaParam = ins.params.find((p) => typeof p === 'string' && p.includes('"mode"'));
    expect(JSON.parse(metaParam).mode).toBe('staged');
  });

  it('execute 在 mode=staged 时调用 runStagedMode，不走 multi-axis', async () => {
    const query = vi.fn(async (sql: string) => {
      if (/UPDATE mn_runs/i.test(sql) && /RETURNING id/i.test(sql)) return { rows: [{ id: 'run-s' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const spy = vi.spyOn(stagedRunner, 'runStagedMode').mockResolvedValue({} as any);
    const engine = new MeetingNotesEngine(baseDeps(query));
    await (engine.runEngine as any).execute({
      runId: 'run-s', scope: { kind: 'meeting', id: M }, axis: 'all', subDims: [], preset: 'standard',
      strategySpec: null, triggeredBy: 'manual', parentRunId: null, meetingId: M, mode: 'staged',
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toMatchObject({ runId: 'run-s', meetingId: M });
  });
});
