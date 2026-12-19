/**
 * ADR-005 G1.2 · staged 模式骨架：enqueue / recover / execute 分支 + runStagedMode（Stage 0）
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import * as stagedRunner from '../../../src/modules/meeting-notes/runs/staged/stagedRunner.js';
import { STAGE3_PROMPT_VERSION } from '../../../src/modules/meeting-notes/runs/staged/prompts/interpret.js';
import { PersonRoster } from '../../../src/modules/meeting-notes/runs/personRoster.js';
import * as stage5Mod from '../../../src/modules/meeting-notes/runs/staged/stage5.js';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
    db: { query: async (sql: string, params: any[] = []) => {
      const result = await query(sql, params);
      if (/UPDATE mn_runs AS r SET metadata|UPDATE assets SET metadata/.test(sql)) return { rows: [{ id: params[0] }] };
      return result;
    } },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue('') },
    embedding: { embed: vi.fn().mockResolvedValue([]), embedBatch: vi.fn() },
    experts: { invoke: vi.fn() },
    expertApplication: { resolveForMeetingKind: vi.fn(() => null), shouldSkipExpertAnalysis: vi.fn(() => false) },
    assetsAi: { parseMeeting: vi.fn() },
    eventBus: makeEventBus(),
    textSearch: { search: vi.fn(), index: vi.fn() },
  } as any;
}

afterEach(() => {
  vi.restoreAllMocks();
});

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
    // Stage 4：校验报告写入 mn_runs.metadata.qualityReport（顶层），staged.stage4 留摘要
    const qr = sqls.find((x) => /UPDATE mn_runs/i.test(x.sql) && /qualityReport/.test(x.sql))!;
    expect(qr).toBeDefined();
    expect(JSON.parse(qr.params[1])).toMatchObject({ version: 'stage4@v1', dropped: { nodes: 0 }, retry: { calls: 0 } });
    expect(metas.find((m) => m.stage4)!.stage4).toMatchObject({ droppedNodes: 0, retryCalls: 0 });
    expect(steps.some((s) => /Stage 4/.test(s))).toBe(true);
  });

  it('归属证据只写入对应运行，保留行动位置且不复制交付原文', async () => {
    const text = '红帆厂承诺周三提交第五批原型机';
    const query = vi.fn(async (sql: string, _params: any[] = []) => {
      if (sql.includes("'stageMandates'")) return { rows: [{ id: 'run-p' }] };
      if (/FROM assets/i.test(sql) && /content/i.test(sql) && !/content_entities/.test(sql))
        return { rows: [{ id: M, title: '例会', content: text, metadata: {}, workspace_id: 'ws-1' }] };
      return { rows: [] };
    });
    vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
    const deps = baseDeps(query);
    deps.llm.completeWithSystem = vi.fn().mockResolvedValueOnce(JSON.stringify({
      commitments: [{ localId: 'C1', text, anchorTurns: [1], quote: text,
        mandate: { deliverable: '第五批原型机', provider: '红帆厂', quote: text, turn: 1 } }],
    })).mockResolvedValue('{}');
    const result = await stagedRunner.runStagedMode(deps, { runId: 'run-p', meetingId: M, writeStep: async () => {} });
    const calls = query.mock.calls.filter(([sql]) => sql.includes("'stageMandates'"));
    expect(calls).toHaveLength(1);
    const params = calls[0][1] ?? [];
    expect(params.slice(0, 3)).toEqual(['ws-1', M, 'run-p']);
    expect(JSON.parse(params[3]).items).toHaveLength(1);
    expect(params[3]).not.toContain('红帆厂');
    expect(params[3]).not.toContain(result.persisted.ids.C01.id);
    expect(JSON.parse(params[4])).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
  });

  it('Stage 4 在落库前执行：没有有效证据的节点不落库', async () => {
    const sqls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM assets/i.test(sql) && !/content_entities/.test(sql)) {
        return { rows: [{ id: M, title: '周会', content: '张三：华东试点进展如何？\n李四：贝壳那边已经签了。', metadata: {}, workspace_id: 'ws-1' }] };
      }
      return { rows: [], rowCount: 0 };
    });
    vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
    const deps = baseDeps(query);
    deps.llm.completeWithSystem = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({
        commitments: [
          { localId: 'C1', text: '跟进贝壳合同', owner: { name: '李四', refId: null }, anchorTurns: [2], quote: '贝壳那边已经签了' },
          { localId: 'C2', text: '编造的承诺', owner: { name: '王五', refId: null }, anchorTurns: [9] },
        ],
      }))
      .mockResolvedValueOnce(JSON.stringify({ fixes: [] })); // 修复调用：找不到证据
    const out = await stagedRunner.runStagedMode(deps, { runId: 'run-2', meetingId: M, writeStep: async () => {} });
    // Stage 1 + Stage 4 修复各 1 次（Stage 3 解读层、Stage 5 叙述调用另计）
    const nonS3 = deps.llm.completeWithSystem.mock.calls.filter((c: any[]) => !/解读层分析器|会议叙述撰写器/.test(String(c[0])));
    expect(nonS3).toHaveLength(2);
    expect(out.stage4.report.dropped.nodes).toBe(1);
    const ins = sqls.filter((x) => /INSERT INTO mn_commitments/.test(x.sql));
    expect(ins).toHaveLength(1);
    expect(ins[0].params).not.toContain('编造的承诺');
  });

  it('Stage 1 有段模型调用失败（限流 / 超时）：run 失败、不落库，保留上次结果', async () => {
    const sqls: Array<{ sql: string; params: any[] }> = [];
    const content = `张三：${'甲'.repeat(15000)}\n李四：${'乙'.repeat(15000)}`;
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM assets/i.test(sql) && !/content_entities/.test(sql)) {
        return { rows: [{ id: M, title: '周会', content, metadata: {}, workspace_id: 'ws-1' }] };
      }
      return { rows: [], rowCount: 0 };
    });
    vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
    const deps = baseDeps(query);
    deps.llm.completeWithSystem = vi.fn(async (_sys: string, user: string) => {
      if (user.includes('乙乙乙')) throw new Error('request timeout');
      return JSON.stringify({ commitments: [{ localId: 'C1', text: '跟进', owner: { name: '张三', refId: null }, anchorTurns: [1] }] });
    });
    await expect(stagedRunner.runStagedMode(deps, { runId: 'run-x', meetingId: M, writeStep: async () => {} }))
      .rejects.toThrow(/段模型调用失败，本次不落库/);
    expect(sqls.some((x) => /INSERT INTO mn_(commitments|decisions|claims|agenda_items)/.test(x.sql))).toBe(false);
  });

  it('Stage 2：落库后召回历史候选并判定，L2 边写入 mn_relations；Stage 2 出错不让 run 失败', async () => {
    const sqls: Array<{ sql: string; params: any[] }> = [];
    let failPool = false, failVersion = false;
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM assets/i.test(sql) && !/content_entities/.test(sql) && /content IS NOT NULL/.test(sql)) {
        return { rows: [{ id: M, title: '周会', content: '张三：贝壳合同上周已经签完了。\n李四：好的。', metadata: {}, workspace_id: 'ws-1' }] };
      }
      if (/FROM v_mn_meeting\s+WHERE id/i.test(sql)) return { rows: [{ meeting_date: '2026-05-01T00:00:00Z', workspace_id: 'ws-1' }] };
      if (/FROM mn_commitments n/.test(sql)) {
        if (failPool) throw new Error('pool down');
        return { rows: [{ id: 'c-old', text: '张三负责签贝壳合同', meeting_id: 'm-old', meeting_date: '2026-04-01T00:00:00Z', person_id: 'u-z', extra: { state: 'on_track' } }] };
      }
      if (/SELECT DISTINCT fingerprint FROM versions/.test(sql)) {
        if (failVersion) throw new Error('private details');
        return { rows: [{ fingerprint: 'a'.repeat(64) }] };
      }
      if (/INSERT INTO mn_relations/.test(sql)) return { rows: [{ id: 'rel-1' }] };
      if (/INSERT INTO mn_commitments/.test(sql)) return { rows: [{ id: params[0] ?? 'c-new' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const fakeRoster = {
      match: (label: string) => (label === '张三' ? { personId: 'u-z', tier: 'exact', score: 1, normalized: label, candidates: [] } : { personId: null, tier: 'none', score: 0, normalized: label, candidates: [] }),
      listMembers: () => [{ id: 'u-z', canonicalName: '张三', aliases: [] }],
      attendees: () => ['u-z'],
      resolve: (n: string) => (n === '张三' ? 'u-z' : null),
      flushUnresolved: vi.fn(async () => 0),
    };
    vi.spyOn(PersonRoster, 'build').mockResolvedValue(fakeRoster as any);
    const deps = baseDeps(query);
    deps.llm.completeWithSystem = vi.fn(async (system: string) => {
      if (/跨会议对齐判定器/.test(system)) {
        return JSON.stringify({ relations: [{ rel: 'completes', src: 'M', dst: 'H01', anchorTurns: [1], quote: '贝壳合同上周已经签完了', confidence: 0.9 }] });
      }
      return JSON.stringify({ commitments: [{ localId: 'C1', text: '贝壳合同收尾', owner: { name: '张三', refId: 'P:01' }, anchorTurns: [1] }] });
    });
    const steps: string[] = [];
    const out = await stagedRunner.runStagedMode(deps, { runId: 'run-3', meetingId: M, writeStep: async (_s, _r, l) => { steps.push(l); } });
    expect(out.stage2?.stats).toMatchObject({ candidates: 1, calls: 1, edges: 1, active: 1 });
    const l2 = sqls.filter((x) => /INSERT INTO mn_relations/.test(x.sql) && x.params.includes('L2'));
    expect(l2).toHaveLength(1);
    expect(l2[0].params).toEqual(expect.arrayContaining(['mn.meeting', M, 'mn.commitment', 'c-old', 'completes', 'stage2@v3']));
    const metas = sqls.filter((x) => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql)).map((x) => JSON.parse(x.params[1]));
    const m2 = metas.find((m) => m.stage2)!.stage2;
    expect(m2).toMatchObject({ versions: ['a'.repeat(64)], logic: [], edges: 1, active: 1, recall: { pool: { commitment: 1 }, selected: { commitment: 1 } } });
    expect(metas.find((m) => m.stage15)!.stage15.ids).toBeUndefined();
    expect(steps.some((s) => /Stage 2 完成/.test(s))).toBe(true);

    failVersion = true;
    sqls.length = 0;
    await stagedRunner.runStagedMode(deps, { runId: 'run-missing', meetingId: M, writeStep: async () => {} });
    const failed = sqls.filter(x => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql))
      .map(x => JSON.parse(x.params[1])).find(m => m.stage2).stage2;
    expect(failed).toMatchObject({ versionCaptureFailed: true, active: 1 });
    expect(failed.versions).toBeUndefined();
    expect(JSON.stringify(failed)).not.toContain('private details');

    // 召回 / 判定出错：run 照常完成，错误写进 metadata
    failPool = true;
    sqls.length = 0;
    deps.llm.completeWithSystem = vi.fn(async () => { throw new Error('llm down'); });
    deps.llm.completeWithSystem.mockImplementationOnce(async () =>
      JSON.stringify({ commitments: [{ localId: 'C1', text: '贝壳合同收尾', owner: { name: '张三', refId: 'P:01' }, anchorTurns: [1] }] }));
    const out2 = await stagedRunner.runStagedMode(deps, { runId: 'run-4', meetingId: M, writeStep: async () => {} });
    expect(out2.stage2?.stats.calls ?? 0).toBe(0);
    const metas2 = sqls.filter((x) => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql)).map((x) => JSON.parse(x.params[1]));
    expect(JSON.stringify(metas2.find((m) => m.stage2))).toMatch(/pool down/);
  });

  it('MN_STAGED_STAGE2=0 关闭 Stage 2', async () => {
    const prev = process.env.MN_STAGED_STAGE2;
    process.env.MN_STAGED_STAGE2 = '0';
    try {
      const query = vi.fn(async (sql: string) => {
        if (/FROM assets/i.test(sql) && /content IS NOT NULL/.test(sql)) return { rows: [{ id: M, title: 't', content: '张三：好。', metadata: {}, workspace_id: 'ws-1' }] };
        return { rows: [], rowCount: 0 };
      });
      vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
      const deps = baseDeps(query);
      deps.llm.completeWithSystem = vi.fn().mockResolvedValue('{}');
      const out = await stagedRunner.runStagedMode(deps, { runId: 'r', meetingId: M, writeStep: async () => {} });
      expect(out.stage2).toBeNull();
      expect(query.mock.calls.some((c) => /v_mn_meeting/.test(String(c[0])))).toBe(false);
      // G3.2：写完边后发 relation.changed（本场会议）
      const ev = deps.eventBus.publish.mock.calls.find((c: any[]) => c[0] === 'mn.relation.changed');
      expect(ev?.[1]).toMatchObject({ workspaceId: 'ws-1', meetingIds: [M], cause: 'stage15' });
    } finally {
      if (prev === undefined) delete process.env.MN_STAGED_STAGE2;
      else process.env.MN_STAGED_STAGE2 = prev;
    }
  });

  it('G4.1 Stage 3：与 Stage 2 并行，4 路共享前缀、按分路注入人设和装饰器，统计写 metadata.staged.stage3；MN_STAGED_STAGE3=0 关闭', async () => {
    const sqls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM assets/i.test(sql) && /content IS NOT NULL/.test(sql)) {
        return { rows: [{ id: M, title: '周会', content: '张三：我们决定先做华东试点。\n李四：我不同意，渠道没准备好。\n张三：会上核对后，辰光工坊已交付灯光图纸，资料齐全。', metadata: {}, workspace_id: 'ws-1' }] };
      }
      if (/INSERT INTO content_facts/.test(sql)) return { rows: [{ id: params[0] }], rowCount: 1 };
      if (/INSERT INTO mn_tensions/.test(sql)) return { rows: [{ id: params[0] }], rowCount: 1 };
      if (/INSERT INTO mn_relations/.test(sql)) return { rows: [{ id: 'rel' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
    const prev2 = process.env.MN_STAGED_STAGE2;
    process.env.MN_STAGED_STAGE2 = '0';
    try {
      const deps = baseDeps(query);
      deps.llm.completeWithSystem = vi.fn(async (system: string, user: string) => {
        if (/解读层分析器/.test(system)) {
          if (user.includes('deliverable')) return JSON.stringify({ facts: [{
            subject: { name: '辰光工坊' }, predicate: '已交付', object: '灯光图纸',
            work: { provider: '辰光工坊', cue: '已交付', deliverable: '灯光图纸' }, quote: '辰光工坊已交付灯光图纸', anchorTurns: [3],
          }] });
          if (/本路任务：张力轴/.test(user)) {
            return JSON.stringify({ tensions: [{ localId: 'T1', topic: '华东试点', between: [], intensity: 0.5, anchorTurns: [2], quote: '我不同意', contests: ['D01'] }] });
          }
          return '{}';
        }
        return JSON.stringify({ decisions: [{ localId: 'D1', title: '先做华东试点', anchorTurns: [1], quote: '先做华东试点' }] });
      });
      const steps: string[] = [];
      const out = await stagedRunner.runStagedMode(deps, {
        runId: 'run-s3', meetingId: M, writeStep: async (_s, _r, l) => { steps.push(l); },
        strategySpec: 'failure_check|base', personaByAxis: { tension: '【专家】冲突调解者' },
      });
      const s3calls = deps.llm.completeWithSystem.mock.calls.filter((c: any[]) => /解读层分析器/.test(String(c[0])));
      expect(s3calls).toHaveLength(5);
      expect(out.stage3?.stats.evidenceRepair).toMatchObject({ attempted: true, accepted: 0 });
      const tensionCall = s3calls.find((c: any[]) => /本路任务：张力轴/.test(String(c[1])))!;
      expect(String(tensionCall[1])).toMatch(/冲突调解者/);
      expect(String(tensionCall[1])).toMatch(/failure_check — /);
      expect(s3calls.filter((c: any[]) => /冲突调解者/.test(String(c[1])))).toHaveLength(1);
      expect(out.stage3?.stats).toMatchObject({ groups: 4, failedGroups: 0, relations: 1 });
      const rel = sqls.filter((x) => /INSERT INTO mn_relations/.test(x.sql) && x.params.includes('contested_by'));
      expect(rel).toHaveLength(1);
      const metas = sqls.filter((x) => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql)).map((x) => JSON.parse(x.params[1]));
      expect(metas.find((m) => m.stage3)!.stage3).toMatchObject({ promptVersion: STAGE3_PROMPT_VERSION, groups: 4, relations: 1 });
      expect(metas.find((m) => m.stage3)!.stage3.factWorkCounts).toEqual({
        claims: 1, quoted: 1, grounded: 1, retained: 1,
      });
      const work = metas.find((m) => m.stage3)!.stage3.factWork;
      expect(work).toMatchObject([{ provider: [0, 4], hash: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
      expect(JSON.stringify(work)).not.toContain('辰光');
      expect(steps.some((s) => /Stage 3 完成：4\/4 路成功/.test(s))).toBe(true);
      const ev = deps.eventBus.publish.mock.calls.find((c: any[]) => c[0] === 'mn.relation.changed');
      expect(ev?.[1]).toMatchObject({ cause: 'stage3' });

      // 关闭开关
      process.env.MN_STAGED_STAGE3 = '0';
      deps.llm.completeWithSystem.mockClear();
      const out2 = await stagedRunner.runStagedMode(deps, { runId: 'run-s3b', meetingId: M, writeStep: async () => {} });
      expect(out2.stage3).toBeNull();
      expect(deps.llm.completeWithSystem.mock.calls.filter((c: any[]) => /解读层分析器/.test(String(c[0])))).toHaveLength(0);
    } finally {
      delete process.env.MN_STAGED_STAGE3;
      if (prev2 === undefined) delete process.env.MN_STAGED_STAGE2;
      else process.env.MN_STAGED_STAGE2 = prev2;
    }
  });

  it('G4.2 Stage 5：Stage 2 ∥ 3 之后渲染 analysis（by=staged）+ 叙述 1 次调用，传 wikiRoot 才写 wiki；出错不让 run 失败；MN_STAGED_STAGE5=0 关闭', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'staged-runner-s5-'));
    const sqls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM assets/i.test(sql) && /content IS NOT NULL/.test(sql)) {
        return { rows: [{ id: M, title: '周会', content: '张三：我们决定先做华东试点。\n李四：我不同意，渠道没准备好。', metadata: {}, workspace_id: 'ws-1' }] };
      }
      return { rows: [], rowCount: 0 };
    });
    vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
    const prev2 = process.env.MN_STAGED_STAGE2;
    process.env.MN_STAGED_STAGE2 = '0';
    try {
      const deps = baseDeps(query);
      deps.llm.completeWithSystem = vi.fn(async (system: string) => {
        if (/解读层分析器/.test(system)) return '{}';
        if (/会议叙述撰写器/.test(system)) return JSON.stringify({ tldr: '先做华东试点', decision: '会议决定先做华东试点。' });
        return JSON.stringify({ decisions: [{ localId: 'D1', title: '先做华东试点', anchorTurns: [1], quote: '先做华东试点' }] });
      });
      const steps: string[] = [];
      const out = await stagedRunner.runStagedMode(deps, { runId: 'run-s5', meetingId: M, writeStep: async (_s, _r, l) => { steps.push(l); }, wikiRoot: dir });
      expect(deps.llm.completeWithSystem.mock.calls.filter((c: any[]) => /会议叙述撰写器/.test(String(c[0])))).toHaveLength(1);
      const upd = sqls.find((x) => /UPDATE assets/.test(x.sql) && /'analysis'/.test(x.sql))!;
      expect(JSON.parse(upd.params[1])).toMatchObject({ summary: { tldr: '先做华东试点', decision: '会议决定先做华东试点。' }, _generated: { by: 'staged' } });
      expect(out.stage5?.stats).toMatchObject({ analysis: 'written', narrative: 'ok', sourceWritten: true });
      const metas = sqls.filter((x) => /UPDATE mn_runs/i.test(x.sql) && /staged/.test(x.sql)).map((x) => JSON.parse(x.params[1]));
      expect(metas.find((m) => m.stage5)!.stage5).toMatchObject({ promptVersion: 'stage5@v2', analysis: 'written', narrative: 'ok', llmCalls: 1 });
      expect(steps.some((s) => /Stage 5 完成/.test(s))).toBe(true);
      expect(await readdir(join(dir, 'sources', 'meeting'))).toHaveLength(1);
      // Stage 5 出错不让 run 失败
      vi.spyOn(stage5Mod, 'runStage5').mockRejectedValueOnce(new Error('render boom'));
      const out2 = await stagedRunner.runStagedMode(deps, { runId: 'run-s5b', meetingId: M, writeStep: async () => {} });
      expect(out2.stage5).toBeNull();
      // 关闭开关
      process.env.MN_STAGED_STAGE5 = '0';
      deps.llm.completeWithSystem.mockClear();
      const out3 = await stagedRunner.runStagedMode(deps, { runId: 'run-s5c', meetingId: M, writeStep: async () => {} });
      expect(out3.stage5).toBeNull();
      expect(deps.llm.completeWithSystem.mock.calls.filter((c: any[]) => /会议叙述撰写器/.test(String(c[0])))).toHaveLength(0);
    } finally {
      delete process.env.MN_STAGED_STAGE5;
      if (prev2 === undefined) delete process.env.MN_STAGED_STAGE2;
      else process.env.MN_STAGED_STAGE2 = prev2;
      await rm(dir, { recursive: true, force: true });
    }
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
    expect(spy.mock.calls[0][1]).toMatchObject({ runId: 'run-s', meetingId: M, strategySpec: null });
    expect(typeof (spy.mock.calls[0][1] as any).wikiRoot).toBe('string'); // G4.2：runEngine 按 workspace 解析 wiki 根
  });
});

it.each(['unrelated', 'failed', 'conflict', 'cleanup', 'knowledge'])(
  'Stage 3 仅在知识分路事实完整写入后保留参与快照 %s',
  async (failure) => {
    const quote = '辰光工坊确认了首批图纸。';
    let meta: any;
    const deps = baseDeps(async (sql: string, params: any[]) => {
      if (/FROM assets/i.test(sql) && /content IS NOT NULL/.test(sql))
        return { rows: [{ id: M, title: '周会', content: quote, metadata: {}, workspace_id: 'ws-1' }] };
      if (/DELETE FROM content_facts/.test(sql) && failure === 'cleanup') throw Error('cleanup failed');
      if (/INSERT INTO content_facts/.test(sql)) {
        if (failure === 'failed') throw Error('write failed');
        return { rows: [], rowCount: failure === 'conflict' ? 0 : 1 };
      }
      if (/UPDATE mn_runs/i.test(sql) && /staged/.test(sql))
        meta = JSON.parse(params[1]).stage3 ?? meta;
      return { rows: [], rowCount: 0 };
    });
    vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
    vi.stubEnv('MN_STAGED_STAGE2', '0');
    vi.stubEnv('MN_STAGED_STAGE5', '0');
    try {
      deps.llm.completeWithSystem = vi.fn(async (system: string, user: string) => {
        if (!system.includes('解读层分析器')) return '{}';
        if (failure === 'unrelated' && user.includes('本路任务：张力轴')) throw Error('other branch failed');
        if (!user.includes('deliverable')) return '{}';
        if (failure === 'knowledge') throw Error('knowledge failed');
        return JSON.stringify({ facts: [{
          subject: { name: '辰光工坊' }, predicate: '确认', object: '首批图纸',
          activity: { kind: 'client', cue: '确认', matter: '首批图纸' }, quote, anchorTurns: [1],
        }] });
      });
      await stagedRunner.runStagedMode(deps, { runId: 'stage3-proof', meetingId: M, writeStep: async () => {} });
      expect(meta).toBeDefined();
      if (failure === 'unrelated') {
        expect(meta.failedGroups).toBe(1);
        expect(meta.errors).toHaveLength(1);
        expect(meta.factWork).toMatchObject([{ role: 'participant' }]);
        expect(meta.factWorkCounts.retained).toBe(1);
        expect(meta.factSpans.rows).toHaveLength(1);
        expect(JSON.stringify(meta.factSpans)).not.toContain('图纸');
      } else {
        expect(meta.factWork).toBeUndefined();
        expect(meta.factSpans).toBeUndefined();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it('keeps the 12-item summary while recording only the extra commitment version from the same run', async () => {
  const owner = '山鹭工坊';
  const commitments = Array.from({ length: 13 }, (_, i) => {
    const text = owner + '负责交付第' + (i + 1) + '号展板';
    return { localId: 'C' + (i + 1), text, quote: text, owner: { name: owner }, anchorTurns: [i + 1] };
  });
  const content = commitments.map((c) => c.text).join('\n\n');
  let extra: { versions: string[]; published: string } | undefined;
  let all: string[] = [];
  const deps = baseDeps(async (sql: string, params: string[]) => {
    if (sql.includes("'stageMandates'")) {
      all = JSON.parse(params[4]);
      return { rows: [{ id: 'many' }] };
    }
    if (/FROM assets/i.test(sql) && /content IS NOT NULL/.test(sql))
      return { rows: [{ id: M, title: '制作展板', content, metadata: {}, workspace_id: 'ws-1' }] };
    if (/UPDATE mn_runs/i.test(sql) && /staged/.test(sql))
      extra = JSON.parse(params[1]).stage5?.overflow ?? extra;
    return { rows: [], rowCount: 0 };
  });
  vi.spyOn(PersonRoster, 'build').mockRejectedValue(new Error('no roster'));
  vi.stubEnv('MN_STAGED_STAGE2', '0');
  vi.stubEnv('MN_STAGED_STAGE5', '1');
  try {
    deps.llm.completeWithSystem = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ commitments }))
      .mockResolvedValue('{}');
    const out = await stagedRunner.runStagedMode(deps, {
      runId: 'many',
      meetingId: M,
      writeStep: async () => {},
    });
    expect(out.stage5?.analysis.summary.actionItems).toHaveLength(12);
    expect(all).toHaveLength(13);
    expect(extra?.versions).toHaveLength(1);
    expect(all).toContain(extra?.versions[0]);
    expect(JSON.stringify(extra)).not.toContain(owner);
  } finally {
    vi.unstubAllEnvs();
  }
});
