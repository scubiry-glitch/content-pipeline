/**
 * integration: MeetingNotesEngine · 生命周期 / 事件订阅
 *
 * 验证 Engine 构造时：
 *   - 4 个内部服务被创建 (scopes / versionStore / crossLinks / longitudinal)
 *   - 订阅 'mn.run.completed' 事件 → 触发 crossLinks.recomputeForScope 与 longitudinal
 *
 * 不触碰真 DB；模拟所有 adapters，用 EventEmitter 作 eventBus。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { PersonRoster } from '../../../src/modules/meeting-notes/runs/personRoster.js';
import * as registry from '../../../src/modules/meeting-notes/axes/registry.js';

// RunEngine resolves the wiki slug outside deps.db. Keep unit tests off the developer database.
vi.mock('../../../src/lib/wikiRoot.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/lib/wikiRoot.js')>(),
  resolveWorkspaceSlug: () => new Promise(resolve => setImmediate(() => resolve('default'))),
}));

function makeEventBus() {
  const em = new EventEmitter();
  return {
    publish: vi.fn(async (e: string, p: any) => { em.emit(e, p); }),
    subscribe: vi.fn((e: string, h: (p: any) => Promise<void>) => {
      em.on(e, (p) => { h(p).catch(() => {}); });
    }),
    unsubscribe: vi.fn((e: string) => { em.removeAllListeners(e); }),
    _em: em,
  };
}

function makeDeps() {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const eventBus = makeEventBus();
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
    eventBus,
    textSearch: { search: vi.fn(), index: vi.fn() },
  };
  return { deps, query, eventBus };
}

describe('MeetingNotesEngine construction', () => {
  it('wires all inner services', () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    expect(engine.scopes).toBeDefined();
    expect(engine.runEngine).toBeDefined();
    expect(engine.versionStore).toBeDefined();
    expect(engine.crossLinks).toBeDefined();
    expect(engine.longitudinal).toBeDefined();
  });

  it('subscribes to mn.run.completed on construction', () => {
    const { deps, eventBus } = makeDeps();
    new MeetingNotesEngine(deps);
    expect(eventBus.subscribe).toHaveBeenCalledWith('mn.run.completed', expect.any(Function));
    expect(eventBus.subscribe).toHaveBeenCalledWith('mn.scope.feedback', expect.any(Function));
  });

  it('health returns ok with version tag', async () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    const h = await engine.health();
    expect(h.ok).toBe(true);
    expect(h.version).toMatch(/\d+\.\d+\.\d+/);
  });
});

describe('MeetingNotesEngine.enqueueRun + state', () => {
  it('creates run row with queued state', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO mn_runs')) return { rows: [{ id: 'run-xyz' }] };
      if (sql.includes('SELECT metadata')) return { rows: [{ kind: null }] };
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.enqueueRun({
      scope: { kind: 'meeting', id: 'm1' },
      axis: 'people',
      subDims: ['commitments'],
      preset: 'standard',
    });
    expect(r.ok).toBe(true);
    expect(r.runId).toBe('run-xyz');
    const inserts = query.mock.calls.filter((c: any) => c[0].includes('INSERT INTO mn_runs'));
    expect(inserts.length).toBe(1);
  });

  it('getMeetingDetail returns view A sections', async () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    const detail = await engine.getMeetingDetail('m1', 'A');
    expect(detail.view).toBe('A');
    expect(Array.isArray(detail.sections)).toBe(true);
    expect(detail.sections.length).toBeGreaterThan(0);
  });

  it('view A: storedAnalysis with empty newCognition falls back to axes knowledge data', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM assets WHERE id = $1 LIMIT 1')) {
        return {
          rows: [{
            title: 'T', occurred_at: null, reviewed_meeting_date: null, documented_date: null,
            participants_raw: null, attendance_header: null, meeting_kind: null,
            analysis_raw: JSON.stringify({ summary: {}, newCognition: [] }),
            tension_reviews: null, created_at: new Date('2026-12-01T00:00:00Z'),
          }],
        };
      }
      if (sql.includes('FROM mn_judgments')) {
        return { rows: [{ id: 'j1', text: '判断X', author_person_id: 'p1', generality_score: 0.8 }] };
      }
      if (sql.includes('FROM mn_counterfactuals')) {
        return { rows: [{ id: 'cf1', rejected_path: '路径X', rejected_by_person_id: 'p1' }] };
      }
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const detail = await engine.getMeetingDetail('m1', 'A');
    const nc = detail.sections.find((s: any) => s.id === 'new-cognition');
    expect(nc).toBeDefined();
    expect(nc.body.length).toBe(2);
  });

  it('view A: participants without ids are enriched with person ids by canonical name', async () => {
    const participantsRaw = JSON.stringify([{ name: '陶琦' }, { name: '赵一濛' }, { id: 'p-fixed', name: '已有id' }]);
    const analysisRaw = JSON.stringify({ summary: {}, newCognition: [{ who: 'p1', before: 'a', trigger: 'b', after: 'c' }] });
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM assets WHERE id = $1 LIMIT 1')) {
        return {
          rows: [{
            title: 'T', occurred_at: null, reviewed_meeting_date: null, documented_date: null,
            participants_raw: participantsRaw,
            attendance_header: null, meeting_kind: null,
            analysis_raw: analysisRaw,
            tension_reviews: null, created_at: new Date('2026-12-01T00:00:00Z'),
          }],
        };
      }
      if (sql.includes('FROM mn_people p')) {
        return { rows: [{ id: 'p-tao', name: '陶琦' }, { id: 'p-zhao', name: '赵一濛' }] };
      }
      return { rows: [] };
    });
    const engine = new MeetingNotesEngine(deps);
    const detail = await engine.getMeetingDetail('m1', 'A');
    const byName = new Map(detail.participants.map((p: any) => [p.name, p.id]));
    expect(byName.get('陶琦')).toBe('p-tao');
    expect(byName.get('赵一濛')).toBe('p-zhao');
    expect(byName.get('已有id')).toBe('p-fixed');
  });

  it('respects an undated source in all views and shows a subsequently documented date', async () => {
    const { deps, query } = makeDeps();
    const row = {
      created_at: '2026-12-07', occurred_at: null as string | null,
      reviewed_meeting_date: 'unknown' as string | null, documented_date: null as string | null,
    };
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes('AS reviewed_meeting_date') ? [row] : [] }));
    const engine = new MeetingNotesEngine(deps);
    for (const view of ['A', 'B', 'C'] as const) {
      expect((await engine.getMeetingDetail('m1', view)).date).toBeNull();
    }
    row.documented_date = '2026-09-03';
    expect((await engine.getMeetingDetail('m1', 'A')).date).toBe('2026-09-03');
    row.occurred_at = '2026-09-04';
    expect((await engine.getMeetingDetail('m1', 'B')).date).toBe('2026-09-04');
    row.reviewed_meeting_date = row.occurred_at = row.documented_date = null;
    expect((await engine.getMeetingDetail('m1', 'C')).date).toBe('2026-12-07');
  });

  it('retains meeting-local transcript labels across detail views', async () => {
    const { deps, query } = makeDeps();
    query.mockImplementation(async (sql: string) => ({
      rows: sql.includes('AS participants_raw')
        ? [{ participants_raw: [{ id: 'local:1', name: '项目代表', rawLabel: '073' }, '主持人'] }]
        : [],
    }));
    const engine = new MeetingNotesEngine(deps);
    for (const view of ['A', 'B', 'C'] as const) {
      const detail = await engine.getMeetingDetail('m1', view);
      expect(detail.participants).toEqual([
        expect.objectContaining({ id: 'local:1', name: '项目代表', rawLabel: '073' }),
        { name: '主持人' },
      ]);
    }
  });

  it('shows the source attendance note on each private view while preserving the individual roster', async () => {
    const { deps, query } = makeDeps();
    const text = '名单待补，设备项目组汇报，管理层点评。';
    const row = { participants_raw: '[]', attendance_header: '# 项目纪要\r\n\r\n> 参会：' + text };
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes('AS participants_raw') ? [row] : [] }));
    const engine = new MeetingNotesEngine(deps);
    for (const view of ['A', 'B', 'C'] as const) {
      const detail = await engine.getMeetingDetail('m1', view, { includeAttendanceNote: true });
      expect(detail).toMatchObject({ participants: [], attendanceNote: { line: 3, text } });
    }
    expect(await engine.getMeetingDetail('m1', 'A')).not.toHaveProperty('attendanceNote');
    row.participants_raw = '["小林"]';
    expect(await engine.getMeetingDetail('m1', 'A', { includeAttendanceNote: true })).not.toHaveProperty('attendanceNote');
    row.participants_raw = '[]';
    row.attendance_header = '## 附录\n参会：' + text;
    expect(await engine.getMeetingDetail('m1', 'A', { includeAttendanceNote: true })).not.toHaveProperty('attendanceNote');
  });

  it('recovers a stringified decision from the current meeting decisions on the detail page', async () => {
    const { deps, query } = makeDeps();
    const stored = { summary: { decision: '[object Object]', tldr: '按周跟踪试点' } };
    const decisions = [
      { title: '原案', is_current: false },
      { title: '过渡方案', superseded_by_id: 'next' },
      { title: '先做两笔试点', is_current: true },
      { title: '[object Object]' },
      { title: '先做两笔试点', is_current: true },
    ];
    query.mockImplementation(async (sql: string) => ({ rows:
      sql.includes('AS analysis_raw') ? [{ analysis_raw: stored }] :
      sql.includes('FROM mn_decisions WHERE') ? decisions : [],
    }));
    const engine = new MeetingNotesEngine(deps);
    const decision = async () => (await engine.getMeetingDetail('m1', 'A')).sections[0].body.decision;
    expect(await decision()).toBe('先做两笔试点');
    expect(stored.summary.decision).toBe('[object Object]');
    decisions.length = 0;
    expect(await decision()).toBe('');
    stored.summary.decision = '讨论如何显示 [object Object]';
    expect(await decision()).toBe(stored.summary.decision);
  });

  it('getMeetingDetail B returns three-column panels', async () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    const detail = await engine.getMeetingDetail('m1', 'B');
    expect(detail.view).toBe('B');
    expect(detail.left).toBeDefined();
    expect(detail.center).toBeDefined();
    expect(detail.right).toBeDefined();
  });

  it('getMeetingDetail C returns node-centric view', async () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    const detail = await engine.getMeetingDetail('m1', 'C');
    expect(detail.view).toBe('C');
    expect(Array.isArray(detail.nodes)).toBe(true);
  });
});

describe('computeAxis dispatch', () => {
  it('axis=all runs all four axes via registry', async () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.computeAxis({ meetingId: 'm1', axis: 'all' });
    expect(r.ok).toBe(true);
    // 16 computers × 1 run = up to 16 results (some may 0-created but still return ComputeResult)
    expect(r.results.length).toBeGreaterThanOrEqual(16);
  });

  it('axis=people limits to its 6 sub-dims', async () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.computeAxis({ meetingId: 'm1', axis: 'people' });
    expect(r.results.length).toBe(6);
    const subDims = r.results.map((x: any) => x.subDim);
    expect(subDims).toEqual(
      expect.arrayContaining(['commitments', 'role_trajectory', 'speech_quality', 'silence_signal', 'affect_curve', 'intra_meeting']),
    );
  });

  it('unknown axis returns reason', async () => {
    const { deps } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    const r = await engine.computeAxis({ meetingId: 'm1', axis: 'bogus' as any });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('unknown-axis');
  });
});

describe('runEngine execute · PersonRoster flag 门控', () => {
  // 最小 payload 让 execute() 走进 multi-axis 分支
  const minPayload = {
    runId: 'run-r1',
    scope: { kind: 'meeting' as const, id: 'meet-1' },
    axis: 'people' as const,
    subDims: [] as string[],
    preset: 'standard' as const,
    strategySpec: null,
    triggeredBy: 'manual' as const,
    parentRunId: null,
    meetingId: 'meet-1',
    mode: undefined as any,  // → multi-axis 默认分支
  };

  function makeDepsForExecute() {
    // DB mock：
    //   UPDATE mn_runs SET state='running'... RETURNING id  → rows=[{id:'run-r1'}]（通过 claim 检查）
    //   PersonRoster.build 内部的 SELECT FROM mn_people... → rows=[]（空花名册，合法）
    //   所有其它 SQL → rows=[]
    const query = vi.fn(async (sql: string) => {
      if (/UPDATE mn_runs/i.test(sql) && /RETURNING id/i.test(sql)) {
        return { rows: [{ id: 'run-r1' }], rowCount: 1 };
      }
      if (/SELECT workspace_id::text AS workspace_id FROM mn_runs/.test(sql)) return { rows: [{ workspace_id: 'ws' }] };
      if (/SELECT id FROM assets WHERE id = .1 AND workspace_id/.test(sql)) return { rows: [{ id: 'meet-1' }] };
      return { rows: [], rowCount: 0 };
    });
    const eventBus = makeEventBus();
    const deps: any = {
      db: { query },
      llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue('') },
      embedding: { embed: vi.fn().mockResolvedValue([]), embedBatch: vi.fn() },
      experts: { invoke: vi.fn() },
      expertApplication: {
        resolveForMeetingKind: vi.fn(() => null),
        shouldSkipExpertAnalysis: vi.fn(() => false),
      },
      assetsAi: { parseMeeting: vi.fn().mockResolvedValue({ assetId: 'meet-1' }) },
      eventBus,
      textSearch: { search: vi.fn(), index: vi.fn() },
    };
    return { deps, query };
  }

  let buildSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // spy PersonRoster.build so we can track calls and return a controlled instance
    buildSpy = vi.spyOn(PersonRoster, 'build');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('MN_PERSON_ROSTER=1 时 execute 调用 PersonRoster.build 并把 personRoster 注入 runAxisAll args', async () => {
    vi.stubEnv('MN_PERSON_ROSTER', '1');

    const { deps } = makeDepsForExecute();

    // Capture all ComputeArgs objects passed to runAxisAll so we can assert personRoster injection.
    // vi.spyOn works here because TypeScript compiles to CommonJS and the compiled runEngine.ts
    // resolves `runAxisAll` from the module exports object at call-time, not via a closed-over
    // local variable — so replacing the export property intercepts every call.
    const capturedArgs: any[] = [];
    const runAxisAllSpy = vi.spyOn(registry, 'runAxisAll').mockImplementation(
      async (_deps, _axis, args, _subDims) => {
        capturedArgs.push(args);
        return [];
      },
    );

    const engine = new MeetingNotesEngine(deps);

    // 直接调用私有 execute()
    await (engine.runEngine as any).execute(minPayload);

    // runAxisAll 必须被调用（multi-axis 路径）
    expect(runAxisAllSpy).toHaveBeenCalled();

    // PersonRoster.build 必须被调用（表明 roster 被构建）
    expect(buildSpy).toHaveBeenCalledWith(deps, 'meet-1');

    // 每次 runAxisAll 调用时，args.personRoster 必须是 PersonRoster 实例（非 null）
    // 这是核心断言：删除 runEngine.ts args literal 中的 `personRoster,` 会让此处失败
    expect(capturedArgs.length).toBeGreaterThan(0);
    for (const args of capturedArgs) {
      expect(args.personRoster).toBeInstanceOf(PersonRoster);
    }

    runAxisAllSpy.mockRestore();
  });

  it('MN_PERSON_ROSTER 未设置时 execute 不调用 PersonRoster.build，runAxisAll args.personRoster 为 null', async () => {
    vi.stubEnv('MN_PERSON_ROSTER', '0');

    const { deps } = makeDepsForExecute();

    const capturedArgs: any[] = [];
    const runAxisAllSpy = vi.spyOn(registry, 'runAxisAll').mockImplementation(
      async (_deps, _axis, args, _subDims) => {
        capturedArgs.push(args);
        return [];
      },
    );

    const engine = new MeetingNotesEngine(deps);

    await (engine.runEngine as any).execute(minPayload);

    // flag 关闭时不应构建花名册
    expect(buildSpy).not.toHaveBeenCalled();

    // flag 关闭时 personRoster 必须为 null（非 PersonRoster 实例）
    for (const args of capturedArgs) {
      expect(args.personRoster).toBeNull();
    }

    runAxisAllSpy.mockRestore();
  });
});

it('HTTP replica never starts queue recovery or the periodic reaper', async () => {
  vi.stubEnv('PIPELINE_HTTP_ONLY', 'true');
  vi.stubEnv('MN_API_ONLY', 'true');
  vi.useFakeTimers();
  try {
    const { deps, query } = makeDeps();
    new MeetingNotesEngine(deps);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(query).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

it('leaves recovery to the Mini coordinator and does not claim work without a live exchange', async () => {
  vi.stubEnv('WORKER_EXCHANGE_TARGET', 'laptop-worker');
  vi.stubEnv('MN_WORKER_ONLY', 'true');
  vi.stubEnv('MN_API_ONLY', 'false');
  vi.useFakeTimers();
  try {
    const { deps, query } = makeDeps();
    const engine = new MeetingNotesEngine(deps);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(query).not.toHaveBeenCalled();
    expect(await engine.runEngine.recoverQueuedRuns()).toEqual({ recovered: 0 });
    expect(query).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});
