/**
 * ADR-005 G0.5 · scope 关联主体 + 花名册覆盖 scope 运行
 *
 * - migration 039：mn_scopes.entity_id → content_entities(id)
 * - runEngine：scope 运行（project/client/topic/library）展开到每场会议时，也按会议构建
 *   PersonRoster（仍受 MN_PERSON_ROSTER 控制，默认值不变），跑完后逐场 flushUnresolved。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'events';
import { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { PersonRoster } from '../../../src/modules/meeting-notes/runs/personRoster.js';
import * as registry from '../../../src/modules/meeting-notes/axes/registry.js';

// scope 运行的收尾会重生 wiki .md（写真实磁盘）。单测里一律替换成空实现。
vi.mock('../../../src/modules/meeting-notes/wiki/meetingAxesGenerator.js', () => ({
  MeetingAxesGenerator: class { async generate() { return { filesWritten: 0, durationMs: 0 }; } },
}));
vi.mock('../../../src/modules/meeting-notes/wiki/meetingScopeGenerator.js', () => ({
  MeetingScopeGenerator: class {
    async generate() { return { filesWritten: 0, durationMs: 0 }; }
    async generateForScope() { return { filesWritten: 0, durationMs: 0 }; }
  },
}));

const MIG = join(__dirname, '../../../src/modules/meeting-notes/migrations/039-scope-entity-link.sql');

describe('migration 039 · mn_scopes.entity_id', () => {
  it('幂等地新增可空外键列并建索引，附回滚注释', () => {
    const sql = readFileSync(MIG, 'utf8');
    expect(sql).toMatch(/ALTER TABLE mn_scopes\s+ADD COLUMN IF NOT EXISTS entity_id UUID\s+NULL\s+REFERENCES content_entities\(id\) ON DELETE SET NULL/i);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_mn_scopes_entity/i);
    expect(sql).toMatch(/回滚/);
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)\s+(?!IF)/i);
  });

  it('已登记到 ensureMeetingNotesSchema 的 FILES', () => {
    const src = readFileSync(join(__dirname, '../../../src/db/ensureMeetingNotesSchema.ts'), 'utf8');
    expect(src).toContain("'039-scope-entity-link.sql'");
  });
});

function makeEventBus() {
  const em = new EventEmitter();
  return {
    publish: vi.fn(async (e: string, p: any) => { em.emit(e, p); }),
    subscribe: vi.fn((e: string, h: (p: any) => Promise<void>) => { em.on(e, (p) => { h(p).catch(() => {}); }); }),
    unsubscribe: vi.fn((e: string) => { em.removeAllListeners(e); }),
  };
}

describe('runEngine · scope 运行也构建花名册', () => {
  const scopePayload = {
    runId: 'run-s1',
    scope: { kind: 'project' as const, id: 'scope-1' },
    axis: 'people' as const,
    subDims: [] as string[],
    preset: 'standard' as const,
    strategySpec: null,
    triggeredBy: 'manual' as const,
    parentRunId: null,
    meetingId: null,
    mode: undefined as any,
  };

  function makeDeps() {
    const query = vi.fn(async (sql: string) => {
      if (/UPDATE mn_runs/i.test(sql) && /RETURNING id/i.test(sql)) return { rows: [{ id: 'run-s1' }], rowCount: 1 };
      if (/SELECT workspace_id::text AS workspace_id FROM mn_runs/.test(sql)) return { rows: [{ workspace_id: 'ws' }] };
      if (/FROM mn_scope_members m/i.test(sql)) {
        return { rows: [{ id: 'm-a' }, { id: 'm-b' }], rowCount: 2 };
      }
      return { rows: [], rowCount: 0 };
    });
    const deps: any = {
      db: { query },
      llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue('') },
      embedding: { embed: vi.fn().mockResolvedValue([]), embedBatch: vi.fn() },
      experts: { invoke: vi.fn() },
      expertApplication: { resolveForMeetingKind: vi.fn(() => null), shouldSkipExpertAnalysis: vi.fn(() => false) },
      assetsAi: { parseMeeting: vi.fn() },
      eventBus: makeEventBus(),
      textSearch: { search: vi.fn(), index: vi.fn() },
    };
    return deps;
  }

  let buildSpy: ReturnType<typeof vi.spyOn>;
  let flushSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    buildSpy = vi.spyOn(PersonRoster, 'build');
    flushSpy = vi.spyOn(PersonRoster.prototype, 'flushUnresolved').mockResolvedValue(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('MN_PERSON_ROSTER=1：每场会议各建一份花名册并注入对应 args，跑完逐场 flush', async () => {
    vi.stubEnv('MN_PERSON_ROSTER', '1');
    const deps = makeDeps();
    const captured: any[] = [];
    vi.spyOn(registry, 'runAxisAll').mockImplementation(async (_d, _a, args) => {
      captured.push(args);
      return [];
    });
    const engine = new MeetingNotesEngine(deps);
    await (engine.runEngine as any).execute(scopePayload);

    expect(deps.db.query).toHaveBeenCalledWith(expect.stringContaining('m.workspace_id = $2'), ['scope-1', 'ws', 'project']);
    expect(buildSpy).toHaveBeenCalledWith(deps, 'm-a');
    expect(buildSpy).toHaveBeenCalledWith(deps, 'm-b');
    const byMeeting = new Map(captured.map((a) => [a.meetingId, a.personRoster]));
    expect(byMeeting.get('m-a')).toBeInstanceOf(PersonRoster);
    expect(byMeeting.get('m-b')).toBeInstanceOf(PersonRoster);
    expect(byMeeting.get('m-a')).not.toBe(byMeeting.get('m-b'));
    // 同一场会议跨多个 axis 只建一次
    expect(buildSpy.mock.calls.filter((c: any) => c[1] === 'm-a')).toHaveLength(1);
    const flushed = flushSpy.mock.calls.map((c: any) => c[1]).sort();
    expect(flushed).toEqual(['m-a', 'm-b']);
  });

  it('flag 未开启：不建花名册（默认值不变）', async () => {
    vi.stubEnv('MN_PERSON_ROSTER', '');
    const deps = makeDeps();
    const captured: any[] = [];
    vi.spyOn(registry, 'runAxisAll').mockImplementation(async (_d, _a, args) => {
      captured.push(args);
      return [];
    });
    const engine = new MeetingNotesEngine(deps);
    await (engine.runEngine as any).execute(scopePayload);
    expect(buildSpy).not.toHaveBeenCalled();
    expect(captured.length).toBeGreaterThan(0);
    for (const a of captured) expect(a.personRoster).toBeNull();
  });
});
