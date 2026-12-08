/**
 * ADR-005 G3.3 · 每日规则任务（§4.4 L3 / §7.3 daily.tick / §8「定时」）
 *
 * - 标记类规则写 L3 规则边（src = dst = 节点，created_by='rule'，meeting_id 为空 → 幂等）：
 *     slipped（承诺：过期、之后 ≥N 场相关会议都没有进展边）、chronic（问题：提起 ≥3 次且未解决）、
 *     review_due（反事实：到了复查日期、之后没有 validates / invalidates 边）
 *   不再满足条件的规则边标 retracted；human / rejected 边不动
 * - endangered：议题 N 天没人提 → endangered，更久 → dead（只降级）
 * - 完整性检查：端点不存在 / 已 retracted 的边 → 非 human 的标 retracted，human 的只报告
 * - 有变化的边按 workspace 发 relation.changed → G3.2 传播（承诺 state=slipped、问题 status=chronic）
 * - scheduler：默认开启（MN_L3_DAILY_RULES=0 关闭），cron 可配
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  DAILY_MARKER_RULES,
  runDailyRules,
  dailyRulesEnabled,
  DEFAULT_DAILY_CRON,
} from '../../../src/modules/meeting-notes/l3/dailyRules.js';
import { DERIVED_RULES } from '../../../src/modules/meeting-notes/l3/derivedRefresher.js';
import { RELATION_CATALOG } from '../../../src/modules/meeting-notes/relations/relationStore.js';
import { RELATION_CHANGED_EVENT } from '../../../src/modules/meeting-notes/l3/propagation.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const WS2 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ['MN_L3_DAILY_RULES', 'MN_L3_SLIPPED_MIN_MEETINGS', 'MN_L3_SLIPPED_ALIGNED_ONLY', 'MN_L3_CHRONIC_MIN']) delete process.env[k];
});

describe('DAILY_MARKER_RULES', () => {
  it('三类标记规则：节点类型、rel 在 L3 目录里', () => {
    expect(DAILY_MARKER_RULES.slipped.nodeType).toBe('mn.commitment');
    expect(DAILY_MARKER_RULES.chronic.nodeType).toBe('mn.question');
    expect(DAILY_MARKER_RULES.review_due.nodeType).toBe('mn.counterfactual');
    for (const rel of Object.keys(DAILY_MARKER_RULES)) expect(RELATION_CATALOG[rel]?.layers).toContain('L3');
  });

  it('写规则边：src = dst = 节点、L3、rule；冲突时不碰 human / rejected；没变化不更新；不再满足的 retracted', () => {
    for (const [rel, r] of Object.entries(DAILY_MARKER_RULES)) {
      const sql = r.sql;
      expect(sql, rel).toMatch(/INSERT INTO mn_relations/);
      expect(sql, rel).toMatch(/'L3'/);
      expect(sql, rel).toMatch(/'rule'/);
      expect(sql, rel).toMatch(/ON CONFLICT/);
      expect(sql, rel).toMatch(/mn_relations\.created_by = 'rule'/);
      expect(sql, rel).toMatch(/IS DISTINCT FROM EXCLUDED\.attrs/);
      expect(sql, rel).toMatch(/status = 'retracted'/);
      expect(sql, rel).toMatch(/node_status = 'active'/);
    }
  });

  it('slipped：过期 + 之后 ≥N 场相关会议（同 scope，无 scope 时同 workspace）没有进展边；可只数已对齐的会议', () => {
    const s = DAILY_MARKER_RULES.slipped.sql;
    expect(s).toMatch(/due_at < \$1::timestamptz/);
    expect(s).toMatch(/mn_scope_members/);
    expect(s).toMatch(/'progresses','completes','cancels'/);
    expect(s).toMatch(/HAVING count\(DISTINCT m\.id\) >= \$2::int/);
    expect(s).toMatch(/\$3::boolean/);
    expect(s).toMatch(/stage2/);
  });

  it('chronic：times_raised ≥ 阈值且未解决；review_due：复查日期已过且之后没有 validates / invalidates', () => {
    expect(DAILY_MARKER_RULES.chronic.sql).toMatch(/times_raised >= \$1::int/);
    expect(DAILY_MARKER_RULES.chronic.sql).toMatch(/status <> 'resolved'/);
    expect(DAILY_MARKER_RULES.review_due.sql).toMatch(/next_validity_check_at <= \$1::timestamptz/);
    expect(DAILY_MARKER_RULES.review_due.sql).toMatch(/'validates','invalidates'/);
  });
});

describe('DERIVED_RULES · 标记写回缓存列', () => {
  it('承诺：active slipped 标记 → state=slipped；标记撤回后（staged 或曾有边）回到 on_track', () => {
    const s = DERIVED_RULES['mn.commitment'].sql;
    expect(DERIVED_RULES['mn.commitment'].rels).toContain('slipped');
    expect(s).toMatch(/rel = 'slipped'/);
    expect(s).toMatch(/THEN 'slipped'/);
  });
  it('问题：active chronic 标记 → status=chronic（已解决优先）', () => {
    const s = DERIVED_RULES['mn.question'].sql;
    expect(DERIVED_RULES['mn.question'].rels).toContain('chronic');
    expect(s).toMatch(/rel = 'chronic'/);
    expect(s).toMatch(/THEN 'chronic'/);
  });
  it('历史行（metadata 里还没有会议集合）首次被刷新时，把旧计数冻结为下限，计数不会变小（避免 chronic 来回翻）', () => {
    const q = DERIVED_RULES['mn.question'].sql;
    expect(q).toMatch(/jsonb_typeof\(q\.metadata->'raised_meeting_ids'\) = 'array' THEN NULL ELSE q\.times_raised/);
    expect(q).toMatch(/'raised_meeting_ids_legacy_count', tgt\.legacy/);
    const k = DERIVED_RULES['mn.risk'].sql;
    expect(k).toMatch(/jsonb_typeof\(k\.metadata->'mentioned_meeting_ids'\) = 'array' THEN NULL ELSE k\.mention_count/);
    expect(k).toMatch(/'mentioned_meeting_ids_legacy_count', tgt\.legacy/);
  });
});

function fakeDb(results: Record<string, any[]>) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    for (const [tag, rows] of Object.entries(results)) {
      if (sql.includes(`l3:daily:${tag}`)) {
        if (rows instanceof Error) throw rows;
        return { rows, rowCount: rows.length };
      }
    }
    return { rows: [], rowCount: 0 };
  });
  return { db: { query } as any, calls };
}

function bus() {
  return { publish: vi.fn(async () => {}), subscribe: vi.fn(), unsubscribe: vi.fn() };
}

describe('runDailyRules', () => {
  it('依次执行各规则，参数取自环境变量；汇总报告', async () => {
    process.env.MN_L3_SLIPPED_MIN_MEETINGS = '3';
    process.env.MN_L3_CHRONIC_MIN = '4';
    const { db, calls } = fakeDb({
      slipped: [{ kind: 'marked', id: 'e1', workspace_id: WS }],
      chronic: [{ kind: 'marked', id: 'e2', workspace_id: WS }, { kind: 'retracted', id: 'e3', workspace_id: WS2 }],
      review_due: [],
      endangered: [{ health_state: 'endangered', n: 2, scope_ids: ['s1'] }, { health_state: 'dead', n: 1, scope_ids: [] }],
      integrity: [{ kind: 'retracted', id: 'e4', workspace_id: WS }, { kind: 'human_dangling', id: 'e5', workspace_id: WS }],
    });
    const now = new Date('2026-12-07T03:30:00Z');
    const rep = await runDailyRules({ db, eventBus: bus() as any }, { now });
    const slip = calls.find((c) => c.sql.includes('l3:daily:slipped'))!;
    expect(slip.params).toEqual([now.toISOString(), 3, true]);
    const chr = calls.find((c) => c.sql.includes('l3:daily:chronic'))!;
    expect(chr.params).toEqual([4]);
    expect(calls.find((c) => c.sql.includes('l3:daily:review_due'))!.params).toEqual([now.toISOString()]);
    expect(rep.markers).toMatchObject({
      slipped: { marked: 1, retracted: 0 },
      chronic: { marked: 1, retracted: 1 },
      review_due: { marked: 0, retracted: 0 },
    });
    expect(rep.endangered).toMatchObject({ endangered: 2, dead: 1 });
    expect(rep.integrity).toMatchObject({ retracted: 1, humanDangling: 1 });
    expect(rep.errors).toEqual([]);
    // 议题降级的 scope 标 dirty
    const dirty = calls.find((c) => /UPDATE mn_scopes/.test(c.sql))!;
    expect(dirty.params[0]).toEqual(['s1']);
  });

  it('有变化的边按 workspace 发 relation.changed（cause=rule.daily）', async () => {
    const b = bus();
    const { db } = fakeDb({
      slipped: [{ kind: 'marked', id: 'e1', workspace_id: WS }],
      chronic: [{ kind: 'retracted', id: 'e3', workspace_id: WS2 }],
      integrity: [{ kind: 'retracted', id: 'e4', workspace_id: WS }, { kind: 'human_dangling', id: 'e5', workspace_id: WS }],
    });
    await runDailyRules({ db, eventBus: b as any });
    const evs = b.publish.mock.calls.filter((c: any[]) => c[0] === RELATION_CHANGED_EVENT).map((c: any[]) => c[1]);
    expect(evs).toHaveLength(2);
    expect(evs.find((e: any) => e.workspaceId === WS)).toMatchObject({ relationIds: ['e1', 'e4'], cause: 'rule.daily' });
    expect(evs.find((e: any) => e.workspaceId === WS2)).toMatchObject({ relationIds: ['e3'] });
  });

  it('MN_L3_SLIPPED_ALIGNED_ONLY=0 时所有会议都计数；单条规则出错不影响其它规则', async () => {
    process.env.MN_L3_SLIPPED_ALIGNED_ONLY = '0';
    const { db, calls } = fakeDb({ chronic: new Error('boom') as any });
    const rep = await runDailyRules({ db, eventBus: bus() as any });
    expect(calls.find((c) => c.sql.includes('l3:daily:slipped'))!.params[2]).toBe(false);
    expect(rep.errors.some((e) => /chronic.*boom/.test(e))).toBe(true);
    expect(calls.some((c) => c.sql.includes('l3:daily:integrity'))).toBe(true);
  });

  it('only 选项只跑指定规则', async () => {
    const { db, calls } = fakeDb({});
    await runDailyRules({ db }, { only: ['integrity'] });
    expect(calls.filter((c) => /l3:daily:/.test(c.sql)).map((c) => c.sql.match(/l3:daily:(\w+)/)![1])).toEqual(['integrity']);
  });

  it('endangered 只降级；完整性检查覆盖各节点类型并保留 human 边', async () => {
    const { db, calls } = fakeDb({});
    await runDailyRules({ db });
    const en = calls.find((c) => c.sql.includes('l3:daily:endangered'))!;
    expect(en.sql).toMatch(/UPDATE content_storylines/);
    expect(en.sql).toMatch(/health_state <> 'dead'/);
    expect(en.params.slice(1)).toEqual([30, 90]);
    const ig = calls.find((c) => c.sql.includes('l3:daily:integrity'))!;
    for (const t of ['mn_decisions', 'mn_commitments', 'mn_assumptions', 'mn_open_questions', 'mn_risks', 'mn_judgments',
      'mn_counterfactuals', 'assets', 'mn_people', 'content_entities']) {
      expect(ig.sql).toContain(t);
    }
    expect(ig.sql).toMatch(/created_by <> 'human'/);
    expect(ig.sql).toMatch(/dangling_endpoint/);
  });
});

describe('scheduler 开关', () => {
  it('默认开启；MN_L3_DAILY_RULES=0 关闭；默认 cron 合法', async () => {
    expect(dailyRulesEnabled()).toBe(true);
    process.env.MN_L3_DAILY_RULES = '0';
    expect(dailyRulesEnabled()).toBe(false);
    const cron = (await import('node-cron')).default;
    expect(cron.validate(DEFAULT_DAILY_CRON)).toBe(true);
  });

  it('startMeetingNotesScheduler 在 start 时挂上每日规则（关闭时不挂），runDailyRulesNow 可手动触发', async () => {
    const cron = (await import('node-cron')).default;
    const stop = vi.fn();
    const spy = vi.spyOn(cron, 'schedule').mockImplementation((() => ({ stop })) as any);
    const { startMeetingNotesScheduler } = await import('../../../src/modules/meeting-notes/scheduler.js');
    const { db, calls } = fakeDb({});
    const engine = { deps: { db, eventBus: bus() } } as any;
    const afterDailyRules = vi.fn(async () => {
      expect(calls.some(c => c.sql.includes('l3:daily:integrity'))).toBe(true);
    });
    const h = startMeetingNotesScheduler(engine, { libraryCron: null, afterDailyRules });
    await h.start();
    expect(spy.mock.calls.map((c) => c[0])).toContain(DEFAULT_DAILY_CRON);
    expect(spy.mock.calls.map((c) => c[0])).toContain('0 4 * * *'); // 会议每日整理
    await h.stop();
    expect(stop).toHaveBeenCalled();
    const rep = await h.runDailyRulesNow();
    expect(afterDailyRules).toHaveBeenCalledOnce();
    expect(rep.errors).toEqual([]);
    expect(calls.some((c) => c.sql.includes('l3:daily:integrity'))).toBe(true);

    spy.mockClear();
    process.env.MN_L3_DAILY_RULES = '0';
    const h2 = startMeetingNotesScheduler(engine, { libraryCron: null });
    process.env.MN_HYGIENE_DAILY = '0';
    await h2.start();
    expect(spy).not.toHaveBeenCalled();
    await h2.stop();
    delete process.env.MN_HYGIENE_DAILY;
  });
});
