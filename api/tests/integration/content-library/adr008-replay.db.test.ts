import { readFileSync } from 'node:fs';
import { findReplayTargets } from '../../../src/modules/meeting-notes/runs/staged/stage2Replay.js';
import { readLedgerReferences } from '../../../src/modules/content-library/index.js';
import { createOutboxEventBus } from '../../../src/kernel/events/index.js';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { it, expect, vi, afterAll, beforeAll } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema, replayMeeting } from '../../helpers/storylineReplayDatabase.js';
import { registerMeetingGrowth } from '../../../src/modules/meeting-notes/storylineGrowth.js';
import { runReorgAll } from '../../../src/modules/content-library/storylines/reorgScheduler.js';
import { bootstrapStorylines } from '../../../src/modules/content-library/storylines/bootstrap.js';
import { withWorkspaceTx } from '../../../src/kernel/workspace/index.js';
import {
  refreshWorkspaceSuggestions,
  registerScopeSuggestOnRunCompleted,
} from '../../../src/modules/meeting-notes/scope/suggestTriggers.js';
import { ScopeService } from '../../../src/modules/meeting-notes/scope/scopeService.js';
import { readCeoGoalBoardAndAggregate } from '../../../src/modules/content-library/ceoBridge/goalBoard.js';
import { facts } from '../../helpers/storylineReplay.js';
import { upsertRelation } from '../../../src/modules/meeting-notes/relations/relationStore.js';
import { refreshDerived } from '../../../src/modules/meeting-notes/l3/derivedRefresher.js';

vi.mock('../../../src/db/repos/withWorkspace.js', async (original) => ({
  ...(await original<object>()),
  assertRowInWorkspace: async (table: string, _col: string, id: string, ws: string) =>
    table === 'assets' &&
    !!(await fixture.pool.query('SELECT 1 FROM assets WHERE id=$1 AND workspace_id=$2', [id, ws])).rowCount,
}));
const readingWs = randomUUID();
const planWs = randomUUID();
const angleStoryWs = randomUUID();
const anglesWs = randomUUID(), lenses = randomUUID();
const mixed = randomUUID();
const focusWs = randomUUID(), reasoning = randomUUID(), business = randomUUID(), semantic = randomUUID(), independent = randomUUID(),
  evolving = randomUUID(),
  branching = randomUUID(),
  shadow = randomUUID(),
  pilot = randomUUID(),
  conflict = randomUUID(),
  natural = randomUUID();
const mapWs = randomUUID();
const app = Fastify(),
  cold = randomUUID(),
  warm = randomUUID();
let selected = cold,
  fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
vi.mock('../../../src/middleware/auth.js', async (original) => ({
  ...(await original<object>()),
  authenticate: async (req: any) => {
    req.auth = { user: { id: req.headers['x-test-actor'] ?? 'replay' }, workspace: { id: selected, role: req.headers['x-test-role'] ?? 'owner' } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (original) => ({
  ...(await original<object>()),
  withWorkspaceTx: async (ws: string, fn: Function) => {
    const db = await fixture.pool.connect();
    try {
      await db.query('BEGIN');
      if (!new Set<string>([readingWs, planWs, angleStoryWs, anglesWs, mapWs, lenses, mixed, focusWs, cold, warm, natural, conflict, pilot, shadow, independent, evolving, branching, semantic, business, reasoning]).has(ws))
        throw Error('Unexpected workspace');
      await db.query(`SET LOCAL app.workspace_id='${ws}'`);
      const result = await fn(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  },
}));
beforeAll(async () => {
  fixture = await routingTestDatabase([readingWs, planWs, angleStoryWs, anglesWs, mapWs, lenses, mixed, focusWs, cold, warm, natural, conflict, pilot, shadow, independent, evolving, branching, semantic, business, reasoning]);
  await installReplaySchema(fixture.pool);
  const audit = readFileSync('src/db/migrations/049-confidentiality-and-egress-audit.sql', 'utf8');
  await fixture.pool.query(audit.slice(audit.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit')));

  await fixture.pool.query(`CREATE TABLE mn_runs(id uuid default gen_random_uuid(),workspace_id uuid,scope_id uuid,scope_kind text default 'meeting',trigger_meeting_id uuid,module text,state text,metadata jsonb,created_at timestamptz default now(),started_at timestamptz,finished_at timestamptz);
  ALTER TABLE mn_people ADD aliases text[], ADD metadata jsonb;
  ALTER TABLE mn_agenda_items ADD workspace_id uuid, ADD title text,ADD id uuid,ADD created_at timestamptz,ADD quote text,ADD anchor_turns int[];
  CREATE TABLE mn_meeting_same_as(workspace_id uuid,meeting_id uuid,canonical_meeting_id uuid);
  CREATE TABLE content_entities(id uuid PRIMARY KEY,entity_type text,canonical_name text,aliases text[]);
  CREATE TABLE content_facts(id uuid PRIMARY KEY,asset_id text,subject text,predicate text,object text,context jsonb,confidence real,is_current boolean,created_at timestamptz DEFAULT now(),superseded_by uuid);`);
  await fixture.pool.query(`UPDATE workspaces SET settings='{"storylineAutomation":{"backfill":true,"intake":true}}' WHERE id NOT IN ($1,$2,$3,$4,$5,$6,$7,$8)`,[shadow,independent,evolving,branching,semantic,business,reasoning,focusWs]);
  const { createRouter } = await import('../../../src/modules/meeting-notes/router.js');
  await app.register((await import('../../../src/modules/content-library/routes/knowledge.js')).knowledgeRoutes, {
    prefix: '/api/v1/content-library',
  });
  await app.register(createRouter({ deps: { db: fixture.pool } } as any), { prefix: '/api/v1/meeting-notes' });
  await app.register((await import('../../../src/modules/content-library/routes/views.js')).knowledgeViewRoutes, {
    prefix: '/api/v1/knowledge',
  });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
function consumer(growthOnly = false) {
  const bus = createOutboxEventBus({ consumerPrefix: 'adr008', pool: fixture.pool });
  const pending: Promise<void>[] = [];
  const listener = { subscribe: (event: string, fn: (payload: any) => Promise<void>) =>
    bus.subscribe(event, (payload) => {
      const task = fn(payload);
      pending.push(task);
      return task;
    }) };
  const getRun = async (id: string) => ({ scope: { kind: 'meeting', id } });
  const deps = {tx: withWorkspaceTx, logError: (err:unknown) => {throw err;}};
  registerMeetingGrowth(listener, fixture.pool, getRun, deps);
  if (!growthOnly) registerScopeSuggestOnRunCompleted(listener, fixture.pool, getRun, deps);
  return async (id: string) => {
    pending.length = 0;
    await bus.publish('mn.run.completed', { runId: id, results: [] });
    expect(pending.length).toBe(growthOnly ? 1 : 2);
    await Promise.all(pending);
  };
}
async function nightly(id:string) {
  await runReorgAll({
    query: async () => ({ rows: [{id}] }), withWorkspace:withWorkspaceTx,
    run: async () => ({}), logError: (err) => { throw err; },
  });
}
function meeting(title: string, date: string, text: string, risk = false, kind = 'question', alert?: string) {
  return replayMeeting(app, selected, title, date, text, risk, kind, alert);
}
async function board(query = '') {
  const r = await app.inject('/api/v1/knowledge/storylines/board?limit=200' + query);
  expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
  return r.json().data;
}
async function patch(key: string, action: string, payload: object) {
  const r = await app.inject({
    method: 'PATCH',
    url: '/api/v1/knowledge/storylines/' + encodeURIComponent(key) + '/' + action + '?workspaceId=' + selected,
    payload,
  });
  expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
}
const allSources = (l: any): any[] => l.issues.flatMap((i: any) => i.facts.flatMap((f: any) => f.sources));
const p95 = (times: number[]) => Math.round(times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]);
it.each(['cold', 'warm'])(
  '%s · 百场按日期增量生长、重复投递与撤回',
  async (mode) => {
    selected = mode === 'cold' ? cold : warm;
    const ws = selected;
    const service = new ScopeService({ db: fixture.pool } as any);
    const tx = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[1]) => withWorkspaceTx(ws, fn);
    await tx((db) => bootstrapStorylines(db, ws, true));
    const send = consumer();
    if (mode === 'warm') {
      for (let i = 0; i < 3; i++) {
        const m = await meeting('既有项目 合作方：松泉社', '2025-12-0' + (1 + i), '议题：车辆调度');
        await send(m.id);
        if (i === 2) {
          const line = (await board()).items[0];
          await patch(line.key, 'goal', { text: '人工确认的历史目标', revision: 0 });
          await patch(line.key, 'members', { id: m.question, kind: 'meeting_question', included: false });
          const bound = await service.listScopesForMeeting(m.id);
          await service.unbindMeeting(bound.find((s) => s.kind === 'client')!.id, m.id);
        }
      }
    }
    if (mode === 'warm') {
      const journal = async () =>
        tx(
          async (db) =>
            (
              await db.query(
                'SELECT count(*)::int AS n FROM cl_storyline_growth_events WHERE workspace_id=$1 AND scope_id IS NULL',
                [ws],
              )
            ).rows[0].n,
        );
      const count = await journal();
      expect(count).toBeGreaterThan(0);
      await board();
      expect(await journal()).toBe(count);
      await nightly(ws);
      await refreshWorkspaceSuggestions(ws, { source: 'nightly' }, { tx: withWorkspaceTx });
      const refreshed = await journal();
      await nightly(ws);
      await refreshWorkspaceSuggestions(ws, { source: 'nightly' }, { tx: withWorkspaceTx });
      expect(await journal()).toBe(refreshed);
    }
    const initial = await board();
    if (mode === 'warm') expect(initial.items[0].meetingCount).toBe(2);
    const count = initial.total;
    expect(count).toBe(mode === 'cold' ? 0 : 1);
    const times: number[] = [],
      reads: number[] = [],
      discovery: number[] = [];
    const keys = new Map<number, string>(),
      expected = new Map<string, number>();
    const meetings: { id: string; question: string; names: string[] }[] = [];
    const start = new Map<number, number>();
    const subjects: number[] = [],
      projects: number[] = [];
    let partnerStart = 0;
    let last = initial;
    for (let i = 0; i < 100; i++) {
      const j = i < 40 ? Math.floor(i / 2) : i % 20;
      const round = i < 40 ? i % 2 : Math.floor(i / 20);
      const date = new Date(Date.UTC(2026, 0, i + 1 + (i >= 80 ? 130 : 0))).toISOString();
      const project = '星港' + (j + 1) + '项目';
      const title =
        j === 19
          ? '周例会'
          : project +
            ' ' +
            (i === 0 ? '青屿集团（简称青屿）作为意向方' : '青屿转为执行方') +
            (round >= 2 ? '。合作方：远山集团' : '') +
            '。仅提及：样板项目';
      const text =
        '议题：' +
        (j === 19 ? '海岛配送' : round % 2 ? '交付时间' : '交货日期') +
        (round === 4 ? '。重新启动，调整批次' : '');
      const clock = performance.now();
      if (!round) start.set(j, clock);
      if (i === 40) partnerStart = clock;
      const m = await meeting(title, date, text, i === 0);
      meetings.push({ ...m, names: j === 19 ? [] : [project, '青屿集团', ...(round >= 2 ? ['远山集团'] : [])] });
      expected.set(m.question, j);
      await send(m.id);
      const read = performance.now();
      last = await board();
      reads.push(performance.now() - read);
      times.push(performance.now() - clock);
      if (!i) expect(last.unassigned.some((x: any) => x.kind === 'risk' && x.meetingId === m.id)).toBe(true);
      const hits = last.items.filter((l: any) => allSources(l).some((s) => s.id === m.question));
      expect(hits.length, 'meeting ' + i).toBe(round ? 1 : 0);
      if (i === 1 || i === 41) {
        const who = i === 1 ? '青屿集团' : '远山集团';
        expect(last.profiles.find((p: any) => p.name === who).history).toHaveLength(2);
        const both = await Promise.all([m, meetings[i - 1]].map((x) => service.listScopesForMeeting(x.id)));
        expect(both.every((tags) => tags.some((t) => t.name === who))).toBe(true);
        subjects.push(performance.now() - (i === 1 ? start.get(0)! : partnerStart));
      }
      if (round === 1 && j !== 19) {
        const pair = await Promise.all([m, meetings[i - 1]].map((x) => service.listScopesForMeeting(x.id)));
        expect(pair.every((tags) => tags.some((t) => t.name === project))).toBe(true);
        projects.push(performance.now() - start.get(j)!);
      }
      if (round === 1) {
        keys.set(j, hits[0].lineId);
        discovery.push(performance.now() - start.get(j)!);
      }
      if (round) {
        expect(hits[0].lineId).toBe(keys.get(j));
        expect(hits[0].meetingCount).toBe(round + 1);
        expect(hits[0].issues).toHaveLength(1);
        expect(hits[0].attention).toHaveLength(round === 4 ? 2 : 1);
        expect(allSources(hits[0]).every((s) => expected.get(s.id) === j)).toBe(true);
      }
    }
    expect(new Set(keys.values()).size).toBe(20);
    expect(last.total).toBe(count + 20);
    const line = last.items.find((item: any) => item.lineId === keys.get(0));
    for (const ref of [line.key, line.lineId]) {
      const one = await app.inject('/api/v1/knowledge/storylines/' + encodeURIComponent(ref) + '/execution');
      expect(one.statusCode).toBe(200);
      expect(one.headers['cache-control']).toBe('no-store');
      expect(one.json().data).toEqual({ line });
    }
    expect((await app.inject('/api/v1/knowledge/storylines/missing/execution')).statusCode).toBe(404);
    expect(last.totals.assigned - initial.totals.assigned).toBe(100);
    const profiles = last.profiles.filter((s: any) => s.name !== '松泉社');
    expect(profiles.map((s: any) => s.name).sort()).toEqual(['远山集团', '青屿集团'].sort());
    const primary = profiles.find((s: any) => s.name === '青屿集团');
    expect(primary.history).toHaveLength(95);
    expect(profiles.find((s: any) => s.name === '远山集团').history).toHaveLength(57);
    expect(primary.history[0]).toMatchObject({ meetingId: meetings[0].id, role: '意向方' });
    expect(primary.history[1]).toMatchObject({ meetingId: meetings[1].id, role: '执行方' });
    expect(primary.history.every((h: any) => h.date)).toBe(true);
    const bindings = await Promise.all(meetings.map((m) => service.listScopesForMeeting(m.id)));
    bindings.forEach((tags, i) =>
      expect(tags.map((t) => t.name).sort(), String(i)).toEqual(meetings[i].names.sort()),
    );
    const second = bindings[2].find((t) => t.kind === 'project')!;
    const another = await board('&scopeId=' + second.id);
    const alias = another.profiles.find((p: any) => p.id === primary.id);
    expect(alias?.history).toHaveLength(5);
    expect(alias.history.every((h: any) => h.projects.includes(second.name))).toBe(true);
    const project = bindings[0].find((t) => t.kind === 'project')!;
    const scoped = await board('&scopeId=' + project.id);
    expect(scoped.total).toBe(1);
    expect(scoped.items[0].label).toContain(project.name);
    expect(scoped.items[0].lineId).toBe(keys.get(0));
    expect(
      (await app.inject('/api/v1/knowledge/storylines/board?workspaceId=' + (ws === cold ? warm : cold)))
        .statusCode,
    ).toBe(403);
    const restart = consumer();
    for (const m of meetings.slice().reverse()) {
      await restart(m.id);
      await restart(m.id);
    }
    const replayed = await board();
    expect(replayed.version).toBe(last.version);
    expect(replayed.profiles).toEqual(last.profiles);
    expect(
      await Promise.all(
        meetings.map(async (m) => (await service.listScopesForMeeting(m.id)).map((s) => s.id).sort()),
      ),
    ).toEqual(bindings.map((tags) => tags.map((s) => s.id).sort()));
    const ledger = await tx((db) => readCeoGoalBoardAndAggregate(db, ws));
    if (mode === 'warm')
      expect(ledger.goalBoard.find((g) => g.lineKey === initial.items[0].key)).toMatchObject({
        goal: '人工确认的历史目标',
        goalConfirmed: true,
      });
    const ref = ledger.goalBoard.find((g) => g.lineKey === scoped.items[0].key)?.reference;
    expect(ref?.version).toBe(scoped.items[0].version);
    expect(ref?.ledgerIds).toContain('question:' + meetings[0].question);
    const links = await tx((db) => readLedgerReferences(db, ws, null, ref!.ledgerIds));
    expect(links).toContainEqual(expect.objectContaining({
      lineId: ref?.lineId, version: ref?.version, ledger: 'question:' + meetings[0].question,
    }));
    const backlog = await fixture.pool.query(
      "SELECT count(*)::int n FROM mn_scope_suggestions WHERE workspace_id=$1 AND state='pending'",
      [ws],
    );
    console.info(
      'METRICS',
      mode,
      JSON.stringify({
        read: p95(reads),
        visible: p95(times),
        discovery: p95(discovery),
        subjects: p95(subjects),
        projects: p95(projects),
        pending: backlog.rows[0].n,
        issues: last.items
          .slice()
          .filter((l: any) => [...keys.values()].includes(l.lineId))
          .flatMap((l: any) => l.issues).length,
      }),
    );
    const target = meetings[2];
    const archive = async (action: string) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v1/meeting-notes/meetings/' + target.id + '/' + action,
      });
      expect(r.statusCode, r.body).toBe(200);
      await consumer()(target.id);
    };
    const journalHistory = () =>
      tx(async (db) =>
        (
          await db.query(
            'SELECT reason FROM cl_storyline_growth_events WHERE workspace_id=$1 AND meeting_id=$2 ORDER BY event_id',
            [ws, target.id],
          )
        ).rows.map((r) => r.reason),
      );
    await archive('archive');
    expect((await journalHistory()).at(-1)).toEqual('withdrawn');
    expect(JSON.stringify(await board())).not.toContain(target.question);
    const idx = await app.inject('/api/v1/knowledge/storylines?limit=200');
    expect(
      idx.json().data.items.find((l: any) => l.key === last.items.find((x: any) => x.lineId === keys.get(1)).key)
        .memberCount,
    ).toBe(4);
    expect(await service.listScopesForMeeting(target.id)).toHaveLength(0);
    await archive('unarchive');
    expect((await journalHistory()).at(-1)).toEqual('restored');
    expect((await board()).version).toBe(last.version);
    const pause = async (paused: boolean) => {
      const r = await app.inject({
        method: 'PATCH',
        url: '/api/v1/content-library/storylines/automation?workspaceId=' + ws,
        payload: { paused },
      });
      expect(r.statusCode, r.body).toBe(200);
    };
    const beforePause = await journalHistory();
    await pause(true);
    await nightly(ws);
      await refreshWorkspaceSuggestions(ws, { source: 'nightly' }, { tx: withWorkspaceTx });
    expect(await journalHistory()).toEqual(beforePause);
    expect((await board()).total).toBe(0);
    await pause(false);
    expect((await board()).version).toBe(last.version);
    const after = await tx((db) => readCeoGoalBoardAndAggregate(db, ws));
    expect(after.goalBoard).toEqual(ledger.goalBoard);
    // 纠错回放单独计分，人工移动不能被下一次自动分类覆盖。
    const human = randomUUID();
    await tx((db) => new ScopeService({ db } as any).bindMeeting(project.id, target.id, { boundBy: human }));
    await consumer()(target.id);
    expect(
      (await service.listScopesForMeeting(target.id)).filter((s) => s.kind === 'project').map((s) => s.id),
    ).toEqual([project.id]);
    const moved = (await board('&scopeId=' + project.id)).items[0];
    expect(allSources(moved).some((s) => s.id === target.question)).toBe(true);
    const key = scoped.items[0].key;
    const decision = { kind: 'meeting_question', id: target.question };
    await patch(key, 'members', { ...decision, included: false });
    await consumer()(target.id);
    expect(
      allSources((await board()).items.find((l: any) => l.key === key)).some((s) => s.id === target.question),
    ).toBe(false);
    await patch(key, 'members', { ...decision, included: true });
    expect(
      allSources((await board()).items.find((l: any) => l.key === key)).some((s) => s.id === target.question),
    ).toBe(true);
  },
  120000,
);

it.each(['combined','growth-only'] as const)('%s 冻结八场原始文本：同义接续、条件性反对和正式替代', async (mode) => {
  selected = mode === 'combined' ? natural : evolving;
  await withWorkspaceTx(selected, (db) => bootstrapStorylines(db, selected, true, undefined, mode));
  const send = consumer(mode==='growth-only'),
    ids = new Map<string, string>();
  let key = '',
    last;
  for (const f of facts.filter((f) => f.kind !== 'risk')) {
    const alert = facts.find((r) => r.meeting === f.meeting && r.kind === 'risk');
    const project = f.meeting === 4 ? '北湾项目' : f.meeting === 7 ? '研讨会' : '星港项目';
    const m = await meeting(project + ' ' + f.text, '2026-01-0' + f.meeting, f.text, !!alert, f.kind, alert?.text);
    ids.set(f.id, m.question);
    if (f.meeting === 8)
      await withWorkspaceTx(selected, async (db) => {
        const dstId = ids.get('d1')!;
        await upsertRelation(db, {
          workspaceId: selected,
          srcType: 'mn.decision',
          srcId: m.question,
          dstType: 'mn.decision',
          dstId,
          rel: 'supersedes',
          layer: 'L2',
          meetingId: m.id,
          createdBy: 'rule',
          status: 'active',
        });
        await refreshDerived(db, [{ type: 'mn.decision', id: dstId }]);
      });
    await send(m.id);
    last = await board('&since=2026-01-01T00:00:00Z');
    if (f.meeting === 2) key = last.items[0]?.lineId;
    if (f.meeting >= 2) {
      expect(
        last.items.map((l: any) => l.lineId),
        '第' + f.meeting + '场',
      ).toEqual([key]);
      expect(last.items[0].current.map((d: any) => d.id)).toEqual([ids.get(f.meeting === 8 ? 'd8' : 'd1')]);
    }
  }
  const line = last.items[0];
  expect(
    allSources(line)
      .map((s) => s.id)
      .sort(),
  ).toEqual(['d1', 'q2', 'c3', 'q5', 'q6', 'd8'].map((k) => ids.get(k)).sort());
  expect(line.changes.find((c: any) => c.id === ids.get('d8')).type).toBe('replaced');
  expect(line.attention.find((a: any) => a.id === ids.get('c3')).reasons).toContain('unowned');
  expect(last.unassigned.map((s: any) => s.kind).sort()).toEqual(['decision', 'question', 'risk']);
  const meetings = await board('&meetingOnly=true&since=2026-01-01T00:00:00Z');
  expect(meetings.version).toBe(last.version);
  expect(meetings.items).toEqual(last.items);
  expect(meetings.availability).toMatchObject({growth:'enabled',subjects:'enabled',signals:'enabled'});
  expect((await board('&offset=1')).totals).toEqual(last.totals);
  expect((await app.inject('/api/v1/knowledge/storylines/board?meetingOnly=true&source=document')).statusCode).toBe(400);
  expect(last.totals).toMatchObject({ sources: 9, assigned: 6, actions: 1 });
});

it('相同问题不能越过尚未打标的项目边界，冲突项目不得凑数', async () => {
  selected = conflict;
  await withWorkspaceTx(selected, (db) => bootstrapStorylines(db, selected, true));
  const send = consumer();
  for (const title of ['晴空项目', '碧海项目', '晴空项目 项目：碧海项目']) {
    const m = await meeting(title, '2026-07-01', '议题：订舱费率');
    await send(m.id);
    expect(await new ScopeService({ db: fixture.pool } as any).listScopesForMeeting(m.id)).toHaveLength(0);
  }
  const b = await board();
  expect(b.items.some((l: any) => l.label.includes('订舱费率'))).toBe(false);
  expect(b.unassigned.filter((s: any) => s.text.includes('订舱费率'))).toHaveLength(3);
  expect(b.unassigned.filter((s: any) => s.reviewReason === 'project-conflict')).toHaveLength(1);
  const next = await meeting('晴空项目', '2026-07-02', '议题：订舱费率');
  await send(next.id);
  const line = (await board()).items[0];
  expect(line.meetingCount).toBe(2);
  const member = { id: next.question, kind: 'meeting_question' };
  await patch(line.key, 'members', { ...member, included: false });
  expect((await board()).items[0]?.meetingCount).toBe(1);
  await patch(line.key, 'members', { ...member, included: true });
  expect((await board()).items[0].lineId).toBe(line.lineId);
  // 问题本身和来源会议各自有项目时，不能退回到标题推断的项目。
  const other = randomUUID();
  await withWorkspaceTx(selected, async (db) => {
    await db.query(
      "INSERT INTO mn_scopes(id,workspace_id,kind,name,slug) VALUES($1,$2,'project','远山项目','other-conflict')",
      [other, selected],
    );
    await db.query('UPDATE mn_open_questions SET scope_id=$1 WHERE workspace_id=$2 AND id=$3', [
      other,
      selected,
      next.question,
    ]);
    const { loadRoutingInputs } = await import('../../../src/modules/content-library/storylines/routingInputs.js');
    const inputs = await loadRoutingInputs(db, selected, null, ['meeting_question']);
    const item = inputs.candidates.find((n) => n.id === next.question);
    expect(item?.projectConflict).toBe(true);
    expect(item?.project).toBeUndefined();
    const signal = randomUUID();
    await db.query(
      "INSERT INTO mn_decisions(id,workspace_id,meeting_id,scope_id,title) VALUES($1,$2,$3,$4,'订舱费率核算')",
      [signal, selected, next.id, other],
    );
    const signals = await loadRoutingInputs(db, selected, null, ['meeting_signal']);
    expect(signals.candidates.find((n) => n.id === signal)?.projectConflict).toBe(true);
  });
});

it('试点工作区仅已绑定的项目可归线及添加相关方，事件和夜间任务不写其它会议', async () => {
  selected = pilot;
  const project = randomUUID();
  await fixture.pool.query(
    "INSERT INTO mn_scopes(id,workspace_id,kind,name,slug) VALUES($1,$2,'project','试点项目','pilot')",
    [project, pilot],
  );
  const init = async (id: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/content-library/storylines/bootstrap',
      payload: { apply: true, pilotScopeId: id },
    });
  expect((await init(randomUUID())).statusCode).toBe(404);
  expect((await init(project)).statusCode).toBe(200);
  expect((await app.inject({method:'POST',url:'/api/v1/content-library/storylines/bootstrap',
    payload:{apply:true,mode:'growth-only'}})).statusCode).toBe(409);
  const send = consumer();
  const inside = [],
    outside = [];
  for (let i = 0; i < 4; i++) {
    const m = await meeting(
      i < 2 ? '试点项目 合作方：松柏社' : '其他项目 合作方：雪山社',
      '2026-11-0' + (i + 1),
      '议题：海岛运输',
    );
    if (i < 2) {
      inside.push(m.id);
      await withWorkspaceTx(pilot, (db) =>
        new ScopeService({ db } as any).bindMeeting(project, m.id, { boundBy: randomUUID() }),
      );
    } else outside.push(m.id);
    await send(m.id);
  }
  await nightly(pilot);
  await refreshWorkspaceSuggestions(pilot, { source: 'nightly' }, { tx: withWorkspaceTx });
  const service = new ScopeService({ db: fixture.pool } as any);
  for (const id of inside)
    expect((await service.listScopesForMeeting(id)).map((s) => s.name).sort()).toEqual(
      ['松柏社', '试点项目'].sort(),
    );
  const tracked = await withWorkspaceTx(
    pilot,
    async (db) =>
      (
        await db.query(
          'SELECT DISTINCT meeting_id,scope_id FROM cl_storyline_growth_events WHERE workspace_id=$1',
          [pilot],
        )
      ).rows,
  );
  expect(tracked.map((r) => r.meeting_id).sort()).toEqual([...inside].sort());
  expect(tracked.every((r) => r.scope_id === project)).toBe(true);
  for (const id of outside) expect(await service.listScopesForMeeting(id)).toHaveLength(0);
  for (const table of ['mn_scope_suggestions', 'mn_scope_tag_events']) {
    expect(
      (
        await fixture.pool.query(
          'SELECT 1 FROM ' + table + ' WHERE workspace_id=$1 AND meeting_id=ANY($2::uuid[])',
          [pilot, outside],
        )
      ).rowCount,
    ).toBe(0);
  }
  expect((await fixture.pool.query('SELECT name FROM mn_scopes WHERE workspace_id=$1', [pilot])).rowCount).toBe(2);
  expect((await board('&scopeId=' + project)).items[0].meetingCount).toBe(2);
  expect((await board()).items).toHaveLength(0);
});

it('未绑定会议可只读识别跨会主体与项目，重复文档不增证据也不写试点', async () => {
  const { shadowDay } = await import('../../../scripts/knowledge/meeting-shadow.js');
  selected = shadow;
  const project = randomUUID();
  const db = await fixture.pool.connect();
  try {
    await db.query(
      "INSERT INTO mn_scopes(id,workspace_id,kind,name,slug) VALUES($1,$2,'project','青山项目','shadow')",
      [project, shadow],
    );
    const prior = await meeting('青山项目 合作方：远航社', '2026-12-11', '议题：海岛运输');
    const today = await meeting('青山项目 合作方：远航社', '2026-12-16', '议题：海岛运输');
    await db.query(
      "UPDATE assets SET created_at=CASE WHEN id=$2 THEN '2026-12-11'::timestamptz ELSE '2026-12-16'::timestamptz END, content=title||CASE WHEN id=$2 THEN '第一次' ELSE '第二次' END WHERE workspace_id=$1",
      [shadow, prior.id],
    );
    await db.query(
      "INSERT INTO mn_scope_suggestions(workspace_id,meeting_id,scope_id,scope_kind,rank,score,source) VALUES($1,$2,$3,'project',1,1,'meeting')",
      [shadow, today.id, project],
    );
    await db.query("INSERT INTO mn_runs(workspace_id,scope_id,module,state) VALUES($1,$2,'mn','running')", [
      shadow,
      today.id,
    ]);
    expect((await shadowDay(db, shadow, project, '2026-12-16'))[0]).toMatchObject({
      analysis: 'running',
      project: 'await-analysis',
      crossDayLines: null,
    });
    await db.query("UPDATE mn_runs SET state='succeeded' WHERE workspace_id=$1", [shadow]);
    const before = await shadowDay(db, shadow, project, '2026-12-16');
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({
      boundToPilot: false,
      project: 'agree',
      subjects: 1,
      crossDayLines: 1,
      onePrior: 1,
      supported: 1,
      supportedSignals: 1,
      duplicateDocuments: 0,
    });
    await db.query(
      "INSERT INTO assets(workspace_id,id,source_kind,content) SELECT workspace_id,$3,'document',content FROM assets WHERE workspace_id=$1 AND id=$2",
      [shadow, today.id, randomUUID()],
    );
    const after = await shadowDay(db, shadow, project, '2026-12-16');
    expect(after).toEqual([{ ...before[0], duplicateDocuments: 1 }]);
    expect(JSON.stringify(after)).not.toMatch(/青山|远航|海岛/);
    await db.query("UPDATE mn_scope_suggestions SET state='rejected',decided_at=now() WHERE workspace_id=$1", [
      shadow,
    ]);
    expect((await shadowDay(db, shadow, project, '2026-12-16'))[0]).toMatchObject({
      project: 'excluded',
      supported: 0,
      supportedSignals: 0,
      needsReview: 1,
    });
    const { replayHistory } = await import('../../../scripts/knowledge/meeting-history.js');
    const replay = await replayHistory(db, shadow);
    expect(replay).toMatchObject({
      days: 2,
      dated: 2,
      lines: 1,
      assigned: 2,
      continued: 0,
      projects: { excluded: 1, unverified: 1 },
    });
    expect(await replayHistory(db, shadow, 'arrival')).toMatchObject({
      order: 'arrival',
      batches: 2,
      assigned: 2,
      lost: 0,
      moved: 0,
    });
    expect(JSON.stringify(replay)).not.toMatch(/青山|远航|海岛/);
    expect((await db.query('SELECT 1 FROM mn_scope_members WHERE workspace_id=$1', [shadow])).rowCount).toBe(0);
  } finally {
    db.release();
  }
});

it('G1 · 无 Scope、无建议消费者的百场独立生长，补偿、重投和人工纠正', async () => {
  selected = independent;
  const ws = selected;
  const init = async (apply:boolean) => app.inject({
    method: 'POST', url:'/api/v1/content-library/storylines/bootstrap',
    payload: {apply,mode:'growth-only'},
  });
  expect((await init(false)).json().applied).toBe(false);
  expect((await init(true)).json().applied).toBe(true);
  expect((await init(true)).json().changes).toEqual([]);
  const state = async () => (await fixture.pool.query(
    'SELECT settings FROM workspaces WHERE id=$1',[ws])).rows[0].settings;
  expect((await state()).storylineAutomation).toEqual({initializedSignals:true,subjects:true,growth:true});
  const count = async (table:string) => Number((await fixture.pool.query(
    'SELECT count(*) n FROM '+table+' WHERE workspace_id=$1',[ws])).rows[0].n);
  const journal = () => count('cl_storyline_growth_events');
  const send = consumer(true);
  const expected = new Map<string,number>();
  const lines = new Map<number,string>();
  const ids:string[] = [];
  let previous = 0;
  for (let i=0;i<100;i++) {
    const topic = i % 20;
    const date = new Date(Date.UTC(2025,0,i+1+(i>=80?130:0))).toISOString();
    const m=await meeting('周会',date,'议题：海岛配送线路'+(topic+1)+'号');
    ids.push(m.id);
    expected.set(m.question,topic);
    if (i===20) {
      expect(await journal()).toBe(previous);
      await nightly(ws);
    } else await send(m.id);
    const n=await journal();
    expect(n).toBeGreaterThan(previous);
    previous=n;
    const b=await board('&meetingOnly=true');
    expect(b.total).toBe(Math.min(20,Math.max(0,i-19)));
    for (const l of b.items) {
      const sources=allSources(l);
      const group=expected.get(sources[0].id)!;
      expect(group).toBeDefined();
      expect(sources.every(s=>expected.get(s.id)===group)).toBe(true);
      if (!lines.has(group)) lines.set(group,l.lineId);
      expect(l.lineId).toBe(lines.get(group));
      expect(l.meetingCount).toBe(Math.floor((i-group)/20)+1);
    }
  }
  const last=await board();
  expect(lines.size).toBe(20);
  expect(last.totals).toMatchObject({sources:100,assigned:100});
  expect(last.items.every((l:any)=>l.issues.length===1 && l.attention.length===1)).toBe(true);
  const restart=consumer(true);
  for(const id of ids.slice(-3).reverse()) await restart(id);
  await nightly(ws);
  expect(await journal()).toBe(previous);
  expect((await board('&meetingOnly=true')).version).toBe(last.version);
  const line=last.items[0];
  const member={id:allSources(line)[0].id,kind:'meeting_question'};
  await patch(line.key,'members',{...member,included:false});
  await restart(ids[0]);
  expect((await board()).totals.assigned).toBe(99);
  await patch(line.key,'members',{...member,included:true});
  expect((await board()).version).toBe(last.version);
  for(const name of ['mn_scopes','mn_scope_members','mn_scope_suggestions','mn_scope_tag_events'])
    expect(await count(name),name).toBe(0);
},90000);

it('G1 · 不同措辞沿已生效跨会决策分支和汇合，撤销与隐藏后不得沿旧路径误连',async()=>{
  selected=branching;
  const ws=selected;
  await withWorkspaceTx(ws,db=>bootstrapStorylines(db,ws,true,undefined,'growth-only'));
  await fixture.pool.query(`UPDATE workspaces SET settings=jsonb_set(settings,'{storylineAutomation,suggestions}','false') WHERE id=$1`,[ws]);
  const send=consumer();
  const ds:Awaited<ReturnType<typeof meeting>>[]=[];
  for(const [i,title] of ['启用东库','更换探头','调整保险','联动验收'].entries()){
    ds.push(await meeting('例会','2026-01-0'+(i+1),title,false,'decision'));
  }
  const edge=async(i:number,j:number,status:'active'|'proposed'|'retracted')=>
    withWorkspaceTx(ws,db=>upsertRelation(db,{
      workspaceId:ws,srcType:'mn.decision',srcId:ds[i].question,dstType:'mn.decision',dstId:ds[j].question,
      meetingId:ds[i].id,layer:'L2',rel:'based_on',status,createdBy:'rule',
    }));
  await edge(1,0,'proposed');
  await send(ds[1].id);
  expect((await board()).total).toBe(0);
  await edge(1,0,'active');
  await send(ds[1].id);
  const start=(await board()).items[0];
  expect(start.meetingCount).toBe(2);
  await edge(2,0,'active');
  await edge(3,1,'active');
  await edge(3,2,'active');
  await send(ds[3].id);
  const grown=await board('&meetingOnly=true');
  expect(grown.total).toBe(1);
  expect(grown.items[0]).toMatchObject({meetingCount:4,lineId:start.lineId});
  expect(grown.items[0].decisionLinks).toHaveLength(4);
  expect(grown.items[0].brief.events.filter((e:any)=>e.rel==='based_on')).toHaveLength(4);
  expect((await board()).version).toBe(grown.version);
  await fixture.pool.query("UPDATE mn_decisions SET confidentiality='secret' WHERE workspace_id=$1 AND id=$2",[ws,ds[0].question]);
  const restricted=await board();
  expect(JSON.stringify(restricted)).not.toContain('启用东库');
  expect(restricted.items).toHaveLength(0);
  await fixture.pool.query("UPDATE mn_decisions SET confidentiality='internal' WHERE workspace_id=$1 AND id=$2",[ws,ds[0].question]);
  await edge(3,2,'retracted');
  await nightly(ws);
  const changed=(await board()).items[0];
  expect(changed.decisionLinks).toHaveLength(3);
  expect(changed.version).not.toBe(grown.items[0].version);
  await fixture.pool.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2',[ws,ds[1].id]);
  await nightly(ws);
  const after=await board();
  expect(JSON.stringify(after)).not.toContain(ds[1].question);
  expect(after.items[0].meetingCount).toBe(2);
  expect(after.unassigned.some((n:any)=>n.id===ds[3].question)).toBe(true);
  expect((await fixture.pool.query('SELECT 1 FROM mn_scope_suggestions WHERE workspace_id=$1',[ws])).rowCount).toBe(0);
});

it('G2 · 双入口只组合可见且生效的同义问题，撤回及保密后重读不使用旧组合', async () => {
  selected = semantic;
  await withWorkspaceTx(selected, db => bootstrapStorylines(db, selected, true, undefined, 'growth-only'));
  const a = await meeting('例会', '2026-01-01', '车队还要等几周才能提货？');
  const b = await meeting('复盘', '2026-02-01', '厂商何时放行货物？');
  const link = (status: 'proposed' | 'active' | 'retracted') =>
    withWorkspaceTx(selected, db => upsertRelation(db, {
      workspaceId: selected, srcType: 'mn.question', srcId: b.question, dstType: 'mn.question',
      dstId: a.question, meetingId: b.id, layer: 'L2', rel: 'same_as', status, createdBy: 'rule',
    }));
  await link('proposed');
  const before = await board();
  expect(before.reviewIssues).toEqual([]);
  await link('active');
  const grouped = await board();
  expect(grouped.totals).toMatchObject({ assigned: 0, sources: 2 });
  expect(grouped.version).not.toBe(before.version);
  expect(grouped.reviewIssues).toEqual([expect.objectContaining({ meetingCount: 2, basis: ['relation'] })]);
  expect((await board('&meetingOnly=true')).reviewIssues).toEqual(grouped.reviewIssues);
  await link('retracted');
  expect((await board()).reviewIssues).toEqual([]);
  await link('active');
  await fixture.pool.query("UPDATE mn_open_questions SET confidentiality='secret' WHERE workspace_id=$1 AND id=$2", [selected, a.question]);
  const restricted = await board();
  expect(restricted.reviewIssues).toEqual([]);
  expect(JSON.stringify(restricted)).not.toContain(a.question);
});

it('G3/G4 · 独立汇报会议提供履约证据，审批、撤回、隐藏后双入口同步', async () => {
  selected = business;
  await withWorkspaceTx(selected, (db) => bootstrapStorylines(db, selected, true, undefined, 'growth-only'));
  const a = await meeting('会商', '2026-01-01', '交付联调报告', false, 'commitment');
  const b = await meeting('交付', '2026-02-01', '谁来接收？');
  const change = (status: 'proposed' | 'active' | 'retracted') =>
    withWorkspaceTx(selected, async (db) => {
      await upsertRelation(db, {
        workspaceId: selected,
        srcType: 'mn.meeting',
        srcId: b.id,
        dstType: 'mn.commitment',
        dstId: a.question,
        rel: 'completes',
        layer: 'L2',
        meetingId: b.id,
        createdBy: 'human',
        evidence: [{ turn: 8 }],
        status,
      });
      await refreshDerived(db, [{ type: 'mn.commitment', id: a.question }]);
    });
  const key = 'commitment:' + a.question;
  await change('proposed');
  const before = await board();
  expect(before.unassignedBrief.events[0]).toMatchObject({ status: 'proposed', to: key });
  expect(before.unassignedBrief.next).toContain(key);
  await change('active');
  const after = await board();
  expect(after.totals).toEqual(before.totals);
  expect(after.unassignedBrief.next).not.toContain(key);
  expect(after.unassignedBrief.events[0]).toMatchObject({
    status: 'active',
    to: key,
    turn: 8,
    meetingId: b.id,
  });
  expect((await board('&meetingOnly=true')).unassignedBrief).toEqual(after.unassignedBrief);
  expect((await board('&source=meeting_question')).unassignedBrief.events).toEqual([]);
  await change('retracted');
  expect((await board()).unassignedBrief.next).toContain(key);
  expect((await board()).unassignedBrief.events).toEqual([]);
  await change('active');
  await fixture.pool.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [
    selected,
    b.id,
  ]);
  const hidden = await board();
  expect(hidden.unassignedBrief.events).toEqual([]);
  expect(JSON.stringify(hidden)).not.toContain(b.id);
});

it('G3 · 最新 Stage 快照须双端原话复核，过期冲突和跨工作区关系均不展示', async () => {
  const { captureLogic } = await import('../../../src/modules/meeting-notes/runs/staged/stageLogic.js');
  const { buildStage0 } = await import('../../../src/modules/meeting-notes/runs/staged/stage0.js');
  selected = reasoning;
  await withWorkspaceTx(selected, (db) => bootstrapStorylines(db, selected, true, undefined, 'growth-only'));
  const old = '采用整体验收',
    next = '分批验收',
    quote = '采用整体验收导致分批验收无法进行';
  const a = await meeting('会商', '2026-01-01T12:00:00Z', old, false, 'decision');
  const b = await meeting('复盘', '2026-02-01T12:00:00Z', next, false, 'decision');
  const key = (node: typeof a) => 'mn.decision:' + node.question;
  const body = (id: string, text: string) =>
    fixture.pool.query('UPDATE assets SET content=$3 WHERE workspace_id=$1 AND id=$2', [selected, id, text]);
  await body(a.id, old);
  await body(b.id, quote);
  const logic = captureLogic(
    {
      workspace: selected,
      meeting: b.id,
      day: '2026-02-01',
      turns: buildStage0({ content: quote }).turns.map((t) => t.text),
      current: [{ label: 'D1', key: key(b), text: next, turns: [1] }],
      history: [
        { label: 'H1', key: key(a), text: old, meeting: a.id, workspace: selected, day: '2026-01-01' },
      ],
    },
    [{ src: 'D1', dst: 'H1', turn: 1, quote, kind: 'conflicts_with', old, next, cue: '无法进行' }],
  );
  expect(logic).toHaveLength(1);
  const stage = (claims: unknown) =>
    fixture.pool.query(
      "INSERT INTO mn_runs(workspace_id,scope_id,module,state,metadata,finished_at) VALUES($1,$2,'mn','succeeded',$3,clock_timestamp())",
      [selected, b.id, { staged: { stage2: { promptVersion: 'stage2@v2', errors: [], logic: claims } } }],
    );
  await stage(logic);
  const events = async () => {
    const result = await board();
    return [...result.items.flatMap((l: any) => l.brief.events), ...result.unassignedBrief.events];
  };
  expect(await events()).toContainEqual(
    expect.objectContaining({ rel: 'conflicts_with', status: 'clue', turn: 1 }),
  );
  await body(a.id, '早期讨论');
  expect(await events()).toEqual([]);
  await body(a.id, old);
  const connect = (ws: string, rel: string) =>
    withWorkspaceTx(ws, (db) =>
      upsertRelation(db, {
        workspaceId: ws,
        srcType: 'mn.decision',
        srcId: b.question,
        dstType: 'mn.decision',
        dstId: a.question,
        rel,
        layer: 'L2',
        meetingId: b.id,
        createdBy: 'human',
      }),
    );
  await connect(cold, 'reaffirms');
  expect((await events()).some((e) => e.rel === 'reaffirms')).toBe(false);
  await stage([]);
  expect(await events()).toEqual([]);
  await stage(logic);
  await connect(selected, 'supersedes');
  await withWorkspaceTx(selected, (db) => refreshDerived(db, [{ type: 'mn.decision', id: a.question }]));
  const after = await events();
  expect(after.some((e) => e.rel === 'conflicts_with')).toBe(false);
  expect(after.some((e) => e.rel === 'supersedes')).toBe(true);
});

it('G7 · 空配置从会议识别主线，双入口同源，停用、范围隔离与隐藏不绕过，读取不写回', async () => {
  selected = focusWs;
  const scope = randomUUID();
  const pool = fixture.pool;
  const read = async (extra = '') =>
    app.inject('/api/v1/knowledge/storylines/focus?workspaceId=' + selected + extra);
  const rows = [];
  for (let i = 1; i <= 3; i++) {
    rows.push(
      await meeting(
        '虚构验收第' + i + '次',
        '2026-01-0' + i,
        '议题：北桥试车验收',
        false,
        i === 3 ? 'decision' : 'question',
      ),
    );
  }
  await pool.query(
    "INSERT INTO mn_scopes(id,workspace_id,kind,name,slug) VALUES ($1,$2,'project','试车试点',$3)",
    [scope, selected, randomUUID()],
  );
  await pool.query(
    'INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) SELECT $1,$2,unnest($3::uuid[])',
    [selected, scope, rows.map((r) => r.id)],
  );
  const before = async () =>
    (
      await pool.query(
        'SELECT settings,(SELECT count(*) FROM cl_storyline_growth_events WHERE workspace_id=$1) AS logs,(SELECT count(*) FROM mn_scope_members WHERE workspace_id=$1) AS bindings FROM workspaces WHERE id=$1',
        [selected],
      )
    ).rows;
  const state = await before();
  // An old delivery arrives after two reports. No people or entity overlap.
  await pool.query(`UPDATE assets SET content=title||'。车轴强度复验报告已经签收' WHERE workspace_id=$1`, [
    selected,
  ]);
  await pool.query(
    `INSERT INTO mn_runs(workspace_id,scope_id,module,state,metadata,finished_at)
 SELECT $1,unnest($2::uuid[]),'mn','succeeded','{"mode":"staged","staged":{"stage2":{"errors":[]}}}',now()`,
    [selected, rows.slice(1).map((m) => m.id)],
  );
  const find = () =>
    findReplayTargets(pool as never, {
      workspaceId: selected,
      meetingId: rows[0].id,
      meetingDate: '2026-01-01T00:00:00Z',
      personIds: [],
      rawNames: [],
      entityIds: [],
      deliveries: ['车轴强度复验报告'],
      limit: 1,
    });
  expect(await find()).toMatchObject({ targets: [{ meetingId: rows[1].id }], truncated: true });
  const r = await read();
  expect(r.statusCode, r.body.slice(0, 150)).toBe(200);
  const group = await read('&scopeId=' + scope);
  expect(group.statusCode).toBe(200);
  expect(group.json().data.items[0]).toMatchObject({ meetings: 3 });
  expect(r.json().data.items.map((x: { label: string }) => x.label)).toEqual(
    group.json().data.items.map((x: { label: string }) => x.label),
  );
  expect((await read()).json().data).toEqual(r.json().data);
  expect((await read('&scopeId=' + randomUUID())).statusCode).toBe(404);
  expect(await before()).toEqual(state);
  await pool.query(
    "UPDATE workspaces SET settings=jsonb_build_object('storylineAutomation',jsonb_build_object('paused',true)) WHERE id=$1",
    [selected],
  );
  expect((await read()).json().data.items).toEqual([]);
  await pool.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [selected]);
  await pool.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=ANY($2::text[])', [
    selected,
    rows.slice(1).map((x) => x.id),
  ]);
  expect((await read()).json().data.items).toEqual([]);
  expect((await find()).targets).toEqual([]);
});

it('G8 · 新线先出现，配置首条正式路由后仍在，跨会决定续入原线，两端与事件记录同源', async () => {
  selected = mixed;
  const { pool } = fixture;
  const send = consumer(true);
  const list = async (path = '') => {
    const r = await app.inject('/api/v1/knowledge/storylines' + path + '?workspaceId=' + mixed);
    expect(r.statusCode, r.body.slice(0, 100)).toBe(200);
    return r.json().data.items;
  };
  const journal = async () =>
    (
      await pool.query(
        'SELECT meeting_id,assignments FROM cl_storyline_growth_events WHERE workspace_id=$1 ORDER BY event_id',
        [mixed],
      )
    ).rows;
  await pool.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [mixed]);
  const a = await meeting('调研', '2026-01-01', '议题：海岛应急供水');
  const b = await meeting('复盘', '2026-01-02', '议题：海岛应急供水');
  const copy = await pool.query(
    'UPDATE assets SET content=$3 WHERE workspace_id=$1 AND id=ANY($2::text[])',
    [mixed, [a.id, b.id], '同一场调研的两份记录'],
  );
  expect(copy.rowCount).toBe(2);
  expect(await list()).toEqual([]);
  await pool.query('UPDATE assets SET content=$3 WHERE workspace_id=$1 AND id=$2', [
    mixed, b.id, '独立的复盘会议',
  ]);
  const c = await meeting('验收', '2026-01-03', '议题：海岛应急供水', false, 'decision');
  const catalog = async () => (await app.inject('/api/v1/knowledge/storylines?catalog=main')).json().data;
  const initial = await list();
  expect((await catalog()).items[0].key).toEqual(initial[0].key);
  expect(initial).toHaveLength(1);
  expect(initial[0].key).toMatch(/^auto:/);
  expect(await journal()).toHaveLength(0);
  const { pauseAutomation } = await import('../../../src/modules/content-library/storylines/bootstrap.js');
  await withWorkspaceTx(mixed, (db) => pauseAutomation(db, mixed, true));
  await send(c.id);
  await nightly(mixed);
  expect(await journal()).toHaveLength(0);
  await withWorkspaceTx(mixed, (db) => pauseAutomation(db, mixed, false));
  expect((await list())[0].key).toEqual(initial[0].key);
  await send(c.id);
  expect(await journal()).toHaveLength(3);
  await withWorkspaceTx(mixed, async (db) => {
    const { createEntry } = await import('../../../src/kernel/registry/index.js');
    const subject = await createEntry(db, mixed, {
      kind: 'entity',
      role: 'subject',
      name: '海港集团',
      state: 'confirmed',
    });
    const topic = await createEntry(db, mixed, {
      kind: 'topic',
      role: 'issue',
      name: '试车管理',
      state: 'confirmed',
    });
    await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [
      mixed,
      'fleet',
      {
        subjectsAny: ['海港集团'],
        matchAny: ['北桥试车'],
        priority: 10,
        signal: 'high',
        conceptGroup: '运输',
      },
      topic.id,
      subject.id,
    ]);
    await db.query(
      `UPDATE workspaces SET settings='{"contentLibraryQuality":{"storylineSignals":true}}' WHERE id=$1`,
      [mixed],
    );
  });
  const d = await meeting('海港集团', '2026-01-04', '北桥试车提前', false, 'decision');
  const e = await meeting('后续确认', '2026-01-05', '保险改为分期结算', false, 'decision');
  const link = (status: 'active' | 'retracted') =>
    withWorkspaceTx(mixed, (db) =>
      upsertRelation(db, {
        workspaceId: mixed,
        srcType: 'mn.decision',
        srcId: e.question,
        dstType: 'mn.decision',
        dstId: d.question,
        meetingId: e.id,
        layer: 'L2',
        rel: 'based_on',
        status,
        createdBy: 'rule',
        evidence: [{ turn: 1 }],
      }),
    );
  await link('active');
  await send(e.id);
  const lines = await list();
  expect(lines).toHaveLength(2);
  expect(lines).toContainEqual(expect.objectContaining({ key: initial[0].key, memberCount: 3 }));
  const route = lines.find((x: any) => x.key.startsWith('route:'));
  expect(route).toMatchObject({ conceptGroup: '运输', memberCount: 2 });
  const focus = await list('/focus');
  expect(focus.map((x: any) => x.id).sort()).toEqual(lines.map((x: any) => x.lineId).sort());
  const history = await journal();
  expect(history.filter((x) => x.meeting_id === e.id).at(-1)?.assignments[0][1]).toBe(route.key);
  await send(e.id);
  await nightly(mixed);
  expect(await journal()).toEqual(history);
  await link('retracted');
  await send(e.id);
  expect((await list()).find((x: any) => x.key === route.key).memberCount).toBe(1);
  expect((await journal()).filter((x) => x.meeting_id === e.id).at(-1)?.assignments[0][1]).toBeNull();
  await pool.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=ANY($2::text[])', [
    mixed,
    [a.id, b.id],
  ]);
  expect((await list()).map((x: any) => x.key)).toEqual([route.key]);
  await pool.query(
    `UPDATE workspaces SET settings=settings||'{"storylineAutomation":{"growth":false}}'::jsonb WHERE id=$1`,
    [mixed],
  );
  const frozen = await journal();
  await send(e.id);
  await nightly(mixed);
  expect(await journal()).toEqual(frozen);
  expect(await list('/focus')).toEqual([]);
  expect((await list()).map((x: any) => x.key)).toEqual([route.key]);
});

it('G9 · 同一条线既可长期聚焦也能再次发现；保留未归档的新方向、撤回与直达', async () => {
  selected = lenses;
  await fixture.pool.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [lenses]);
  const read = async (query = '') => {
    const res = await app.inject('/api/v1/knowledge/storylines/perspectives?workspaceId=' + selected + query);
    expect(res.statusCode, res.body.slice(0, 120)).toBe(200);
    return res.json().data;
  };
  await meeting('备忘甲', '2026-01-01', '议题：北港仓储验证');
  await meeting('备忘乙', '2026-01-02', '议题：北港仓储验证');
  const leads = await read();
  expect(leads).toMatchObject({ lens: 'leads', counts: { index: 0, discovery: 0, leads: 1 } });
  const first = leads.items[0].key;
  await meeting('推进甲', '2026-01-03', '议题：东港航标复验。先完成初验', false, 'decision');
  await meeting('推进乙', '2026-01-04', '议题：东港航标复验。增加夜航测试', false, 'decision');
  const initial = await read();
  expect(initial).toMatchObject({ lens: 'discovery', counts: { index: 0, discovery: 1, leads: 1 } });
  expect(initial.items[0].perspective.quality).toBe('recurring');
  await withWorkspaceTx(lenses, async (db) => {
    const { createEntry } = await import('../../../src/kernel/registry/index.js');
    const subject = await createEntry(db, lenses, {
      kind: 'entity',
      role: 'subject',
      name: '海港集团',
      state: 'confirmed',
    });
    const topic = await createEntry(db, lenses, {
      kind: 'topic',
      role: 'issue',
      name: '试车管理',
      state: 'confirmed',
    });
    await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [
      lenses,
      'fleet',
      {
        subjectsAny: ['海港集团'],
        matchAny: ['北桥试车'],
        priority: 10,
        signal: 'high',
        conceptGroup: '运输',
      },
      topic.id,
      subject.id,
    ]);
  });
  const d = await meeting('海港集团', '2026-01-05', '北桥试车提前', false, 'decision');
  const e = await meeting('独立复核', '2026-01-06', '保险采用分期', false, 'decision');
  const link = (status: 'active' | 'retracted') =>
    withWorkspaceTx(lenses, (db) =>
      upsertRelation(db, {
        workspaceId: lenses,
        srcType: 'mn.decision',
        srcId: e.question,
        dstType: 'mn.decision',
        dstId: d.question,
        meetingId: e.id,
        layer: 'L2',
        rel: 'based_on',
        status,
        createdBy: 'rule',
        evidence: [{ turn: 1 }],
      }),
    );
  await link('active');
  await consumer(true)(e.id);
  const index = await read();
  expect(index).toMatchObject({ lens: 'index', counts: { index: 1, discovery: 2, leads: 1 } });
  const change = await read('&lens=discovery&limit=1');
  expect(change.basisCounts).toEqual({ change: 1, recurring: 1 });
  const reading = await read('&lens=reading');
  expect(reading.total).toBe(1);
  expect(reading.items[0].reading).toMatchObject({
    rel: 'based_on',
    before: { meetingId: d.id },
    after: { meetingId: e.id, turn: 1 },
  });
  expect(reading.counts).toEqual(index.counts);
  const review = (confirmed: boolean, revision: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/knowledge/storylines/reading-review?workspaceId=' + selected,
      payload: { confirmed, items: [{ key: reading.items[0].key, revision }] },
    });
  const cli = await import('../../../src/modules/meeting-notes/ask/askCli.js');
  const ask = vi.spyOn(cli, 'runAskCli').mockImplementation(async (opts) => {
    const packet = JSON.parse(opts.stdin!);
    expect(packet[0]).not.toHaveProperty('key');
    const { before, after } = packet[0];
    const response = JSON.stringify({
      items: [{ id: 1, before: before.text, after: after.text, verdict: 'unrelated', reason: '业务对象不同' }],
    });
    opts.onLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: response } },
      }),
    );
    return { code: 0, stderr: '', spawnError: null };
  });
  try {
    expect((await review(false, reading.items[0].reading.revision)).statusCode).toBe(400);
    expect((await review(true, '0'.repeat(64))).statusCode).toBe(409);
    expect(ask).not.toHaveBeenCalled();
    const response = await review(true, reading.items[0].reading.revision);
    expect(response.statusCode, response.body.slice(0, 110)).toBe(200);
    expect(response.json().data.items[0].verdict).toBe('unrelated');
    expect(ask).toHaveBeenCalledOnce();
  } finally {
    ask.mockRestore();
  }
  expect((await read('&lens=discovery&basis=change')).basisCounts).toEqual(change.basisCounts);
  expect((await read('&lens=discovery&basis=recurring')).items.map((x: any) => x.key)).toEqual([
    initial.items[0].key,
  ]);
  expect((await read('&lens=discovery&basis=change')).total).toBe(1);
  expect(change.items[0].lineId).toBe(index.items[0].lineId);
  expect(change.items[0].perspective.event).toMatchObject({ turn: 1, rel: 'based_on' });
  expect((await read('&lens=discovery&offset=1')).items[0].key).toBe(initial.items[0].key);
  expect((await read('&first=' + encodeURIComponent(first))).items[0].key).toBe(first);
  expect((await read('&lens=index&first=' + encodeURIComponent(first))).outside.key).toBe(first);
  await link('retracted');
  expect((await read('&lens=reading')).total).toBe(0);
  expect((await read()).counts).toEqual({ index: 1, discovery: 1, leads: 1 });
  expect((await read('&lens=discovery')).items.map((x: any) => x.key)).toEqual([initial.items[0].key]);
  await fixture.pool.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [
    lenses,
    d.id,
  ]);
  expect((await read()).counts.index).toBe(0);
  const key = initial.items[0].key;
  await patch(key, 'goal', { text: '追踪航标交付', revision: 0 });
  const promoted = await read('&lens=index');
  expect(promoted.items[0].key).toBe(key);
  expect(promoted.counts).toEqual({ index: 1, discovery: 1, leads: 1 });
  expect((await read('&lens=discovery')).items[0].lineId).toBe(promoted.items[0].lineId);
  expect(promoted.items[0].perspective.examples).toHaveLength(2);
  const unavailable = await app.inject('/api/v1/knowledge/storylines/perspectives?scopeId=' + randomUUID());
  expect(unavailable.statusCode).toBe(404);
  await fixture.pool.query(
    `UPDATE workspaces SET settings='{"storylineAutomation":{"growth":false}}' WHERE id=$1`,
    [lenses],
  );
  expect((await read('&lens=discovery')).items).toEqual([]);
});

it('大图按当前工作区自动归纳，新增与隐藏事件后更新，旧详情接口仍返回时序边', async () => {
  selected = mapWs;
  await fixture.pool.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [mapWs]);
  const add = (i: number) => meeting('推进' + i, '2026-02-' + String(i).padStart(2,'0'),
    '议题：东港航标复验。推进批次' + i, false, 'decision');
  for (let i = 1; i <= 3; i++) await add(i);
  const line = (await board()).items[0];
  const url = '/api/v1/knowledge/storylines/' + encodeURIComponent(line.key) + '/detail';
  const read = async () => {
    const res = await app.inject(url + '?evolution=true');
    expect(res.statusCode, res.body.slice(0,120)).toBe(200);
    const { data, meta } = res.json();
    expect(meta).toBeDefined();
    expect(data.causality.edges).toHaveLength(0);
    const ids = data.causality.evolution.phases.flatMap((p: any) => p.ids);
    expect(ids.sort()).toEqual(data.members.map((m:any) => m.key).sort());
    return ids;
  };
  expect(await read()).toHaveLength(3);
  for (let i = 4; i <= 14; i++) await add(i);
  const original = await read();
  expect(original).toHaveLength(14);
  const next = await add(15);
  expect(await read()).toHaveLength(15);
  await fixture.pool.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [mapWs,next.id]);
  expect(await read()).toEqual(original);
  expect((await app.inject(url)).json().data.causality.edges.length).toBeGreaterThan(0);
  expect((await app.inject(url+'?evolution=true&workspaceId='+cold)).statusCode).toBe(403);
});

it('G11 · 同一决定的多线引用、个人页签隔离、停用预览、入退索引与后会回放', async () => {
  selected = anglesWs;
  const sql = readFileSync('src/modules/content-library/migrations/048-storyline-angles.sql', 'utf8');
  await fixture.pool.query(sql);
  await fixture.pool.query(sql);
  await fixture.pool.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [selected]);
  const base = '/api/v1/knowledge/storylines/';
  const get = async (path: string, actor = 'replay') => {
    const res = await app.inject({ method: 'GET', url: base + path, headers: { 'x-test-actor': actor } });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json().meta).toBeDefined();
    return res.json().data;
  };
  const patch = (path: string, payload: object, role = 'owner') =>
    app.inject({
      method: 'PATCH',
      url: base + path + '?workspaceId=' + selected,
      payload,
      headers: { 'x-test-role': role },
    });
  expect((await get('angles')).suggestions).toEqual([]);
  const { createEntry } = await import('../../../src/kernel/registry/index.js');
  await withWorkspaceTx(selected, async (db) => {
    const sub = await createEntry(db, selected, {
      kind: 'entity',
      role: 'subject',
      name: '试验港口',
      state: 'confirmed',
    });
    for (const label of ['批准开业', '培训验收', '仓储验收', '运输验收']) {
      const topic = await createEntry(db, selected, {
        kind: 'topic',
        role: 'issue',
        name: label,
        state: 'confirmed',
      });
      await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [
        selected,
        label,
        { subjectsAny: ['试验港口'], matchAny: [label], priority: 10, signal: 'high' },
        topic.id,
        sub.id,
      ]);
    }
  });
  const put = (label: string, day: number) =>
    meeting('试验港口', '2026-01-0' + day, '试验港口' + label + '正常推进', false, 'decision');
  const root = await put('批准开业', 1);
  const link = (m: typeof root, status: 'active' | 'retracted') =>
    withWorkspaceTx(selected, (db) =>
      upsertRelation(db, {
        workspaceId: selected,
        srcType: 'mn.decision',
        srcId: m.question,
        dstType: 'mn.decision',
        dstId: root.question,
        meetingId: m.id,
        layer: 'L2',
        rel: 'based_on',
        status,
        createdBy: 'rule',
        evidence: [{ turn: 1 }],
      }),
    );
  const a = await put('培训验收', 2),
    b = await put('仓储验收', 3);
  await link(a, 'active');
  await link(b, 'active');
  const catalog = await get('angles');
  expect(catalog.suggestions).toEqual([]);
  expect(catalog.clues).toHaveLength(1);
  const { id } = catalog.clues[0],
    path = 'angles/' + id;
  const before = await get('perspectives');
  const otherScope = randomUUID();
  await fixture.pool.query(
    "INSERT INTO mn_scopes(id,kind,name,workspace_id) VALUES ($1,'project','独立项目',$2)",
    [otherScope, selected],
  );
  expect((await app.inject(base + path + '?scopeId=' + otherScope)).statusCode).toBe(404);
  expect((await app.inject(base + path + '?workspaceId=' + lenses)).statusCode).toBe(403);
  expect((await app.inject(base + 'angles/' + 'f'.repeat(64))).statusCode).toBe(404);
  const action = { id, action: 'pin' };
  const saved = await patch('angles', { revision: 0, action });
  expect(saved.statusCode, saved.body).toBe(200);
  expect((await patch('angles', { revision: 0, action })).statusCode).toBe(409);
  expect((await get('angles', 'another')).pins).toEqual([]);
  expect((await get('angles?scopeId=' + otherScope)).pins).toEqual([]);
  expect((await get('angles?nav=1')).pins[0].id).toBe(id);
  expect((await get('angles')).pins).toMatchObject([{ id, count: 2 }]);
  expect((await get(path + '?q=' + encodeURIComponent('培训'))).total).toBe(1);
  expect((await get(path + '?limit=1&offset=1')).items).toHaveLength(1);
  expect((await get('route-impact?rule=' + encodeURIComponent('仓储验收'))).impact).toBeDefined();
  const priority = await get('route-impact?priority=25&rule=' + encodeURIComponent('仓储验收'));
  expect(priority.impact).toMatchObject({ priority: 25, lost: 0, moved: 0 });
  expect((await app.inject(base + 'route-impact?priority=25')).statusCode).toBe(400);
  expect(await get('perspectives')).toEqual(before);
  const key = before.items[0].key;
  expect((await patch('index-choice', { key, indexed: false }, 'member')).statusCode).toBe(403);
  expect((await patch('index-choice', { key, indexed: false })).statusCode).toBe(200);
  expect((await get('perspectives')).counts.index).toBe(before.counts.index - 1);
  expect((await patch('index-choice', { key, indexed: true })).statusCode).toBe(200);
  expect(await get('perspectives')).toEqual(before);
  const c = await put('运输验收', 4);
  await link(c, 'active');
  await link(c, 'active');
  expect((await get(path)).total).toBe(3);
  await link(c, 'retracted');
  await link(a, 'retracted');
  expect((await get(path)).total).toBe(1);
  await link(b, 'retracted');
  expect((await get(path)).total).toBe(0);
  await fixture.pool.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [
    selected,
    root.id,
  ]);
  expect((await app.inject(base + path)).statusCode).toBe(404);
  expect((await get('angles')).pins).toEqual([{ id, title: '视角不可用', unavailable: true }]);
  expect((await patch('angles', { revision: 1, action: { action: 'close', id } })).statusCode).toBe(200);
  expect((await get('angles')).pins).toEqual([]);
});

async function seedAngleStory() {
  const db = fixture.pool,
    ws = selected,
    scope = randomUUID();
  await db.query(readFileSync('src/modules/content-library/migrations/048-storyline-angles.sql', 'utf8'));
  await db.query(readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8'));
  await db.query(
    'CREATE TABLE IF NOT EXISTS mn_agenda_members(agenda_item_id uuid,node_type text,node_id uuid)',
  );
  await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [
    ws,
    { contentLibraryModelJobs: { summary: { enabled: true, dailyLimit: 3 } } },
  ]);
  await db.query("INSERT INTO mn_scopes(id,kind,name,workspace_id) VALUES ($1,'project','蓝湖扩建',$2)", [
    scope,
    ws,
  ]);
  const ids: string[] = [];
  const { createEntry } = await import('../../../src/kernel/registry/index.js');
  const sub = await createEntry(db, ws, {
    kind: 'entity',
    role: 'subject',
    name: '蓝湖扩建',
    state: 'confirmed',
  });
  for (const label of ['现场抽样', '尾款约定', '返修复核']) {
    const issue = await createEntry(db, ws, {
      kind: 'topic',
      role: 'issue',
      name: label,
      state: 'confirmed',
    });
    await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [
      ws,
      label,
      { subjectsAny: ['蓝湖扩建'], matchAny: [label], priority: 10, signal: 'high' },
      issue.id,
      sub.id,
    ]);
    const m = await meeting(
      '蓝湖扩建',
      '2026-11-0' + (ids.length + 1),
      '蓝湖扩建设备验收标准涉及' + label,
      false,
      'decision',
    );
    ids.push(m.id);
    await db.query('INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) VALUES ($1,$2,$3)', [
      ws,
      scope,
      m.id,
    ]);
    const agenda = randomUUID();
    await db.query(
      "INSERT INTO mn_agenda_items(workspace_id,meeting_id,id,title) VALUES ($1,$2,$3,'设备验收标准')",
      [ws, m.id, agenda],
    );
    await db.query("INSERT INTO mn_agenda_members VALUES ($1,'decision',$2)", [agenda, m.question]);
  }
  const base = '/api/v1/knowledge/storylines/angles';
  return { db, ws, scope, ids, base };
}
it('G12 · 项目下独立跨会议题，模型预览校验、缓存、固定与证据失效', async () => {
  selected = anglesWs;
  const { db, ws, scope, ids, base } = await seedAngleStory();
  const catalog = async () => {
    const r = await app.inject(base);
    expect(r.statusCode, r.body.slice(0, 180)).toBe(200);
    return r.json().data;
  };
  const connection = await import('../../../src/db/connection.js');
  const provider = await import('../../../src/modules/content-library/model/provider.js');
  const connect = vi.spyOn(connection, 'getClient').mockImplementation(() => db.connect());
  const route = vi.spyOn(provider, 'contentModelRouteIdentity').mockReturnValue(['local', 'fixture']);
  const ask = vi.spyOn(provider.routerLlm, 'completeWithSystem').mockResolvedValue(
    JSON.stringify({
      picks: [{ candidate: 1, keep: [1, 2, 3], title: '设备验收进展', question: '验收如何影响尾款？' }],
    }),
  );
  try {
    const first = await catalog();
    expect(first.suggestions).toMatchObject([{ meetings: 3, count: 3 }]);
    const id = first.suggestions[0].id;
    expect(first.suggestions[0].scores).toMatchObject({
      sessions: 3, lines: 3, quotes: 3, evidence: 66, current: 3, previous: 0, acceleration: null,
    });
    expect((await app.inject(base + '/' + id)).json().data.total).toBe(3);
    expect((await app.inject(base + '/' + id + '?scopeId=' + scope)).statusCode).toBe(404);
    const review = (revision: string, confirmed = true) =>
      app.inject({
        method: 'POST',
        url: base + '/review?workspaceId=' + ws,
        payload: { confirmed, revision },
      });
    expect((await review(first.review.revision, false)).statusCode).toBe(400);
    expect((await review('a'.repeat(64))).statusCode).toBe(409);
    await db.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [ws]);
    const offline = await catalog();
    expect(offline.review).toBeUndefined();
    expect(offline.reviewDisabled).toBe(true);
    expect((await review(first.review.revision)).json().data.status).toBe('disabled');
    await db.query('UPDATE workspaces SET settings=$2 WHERE id=$1', [
      ws,
      { contentLibraryModelJobs: { summary: { enabled: true, dailyLimit: 3 } } },
    ]);
    expect(ask).not.toHaveBeenCalled();
    const approved = await review(first.review.revision);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json().data.status).toBe('generated');
    expect((await catalog()).suggestions[0]).toMatchObject({
      id, title: '设备验收进展', scores: first.suggestions[0].scores,
    });
    expect(
      (await db.query('SELECT decision FROM kernel_egress_audit WHERE workspace_id=$1', [ws])).rows,
    ).toEqual([{ decision: 'confirmed_allowed' }]);
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0][1]).toBe(JSON.stringify(first.review.packet));
    const saved = await app.inject({
      method: 'PATCH',
      url: base + '?workspaceId=' + ws,
      payload: { revision: first.revision, action: { action: 'pin', id } },
    });
    expect(saved.statusCode).toBe(200);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [ws, ids[0]]);
    const reduced = await catalog();
    expect(reduced.pins).toMatchObject([{ id, count: 2 }]);
    const reducedPage = (await app.inject(base + '/' + id)).json().data;
    expect(reducedPage.angle.scores).toMatchObject({ sessions: 2, lines: 2, quotes: 2, evidence: 44 });
    expect(JSON.stringify(reduced)).not.toContain('设备验收进展');
    expect((await review(first.review.revision)).statusCode).toBe(409);
    expect(ask).toHaveBeenCalledOnce();
  } finally {
    connect.mockRestore();
    route.mockRestore();
    ask.mockRestore();
  }
});

it('G13 · 试读只聚合命中事实，个人修改可预览，固定与共享索引独立生长', async () => {
  selected = angleStoryWs;
  const { db, ws, scope, ids, base } = await seedAngleStory();
  const first = (await app.inject(base)).json().data.suggestions[0];
  const url = base + '/' + first.id;
  const read = async (actor = 'replay') => {
    const r = await app.inject({ url: url + '?aggregate=1', headers: { 'x-test-actor': actor } });
    expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
    return r.json().data;
  };
  const initial = await read();
  expect(initial.total).toBe(1);
  const sql = readFileSync('src/modules/content-library/migrations/049-angle-index.sql', 'utf8');
  await db.query(sql);
  await db.query(sql);
  const key = 'angle:' + first.id;
  const line = (k: string) => '/api/v1/knowledge/storylines/' + encodeURIComponent(k);
  const detail = async (k: string) => {
    const r = await app.inject(line(k) + '/detail?evolution=true');
    expect(r.statusCode, r.body.slice(0, 200)).toBe(200);
    return r.json().data;
  };
  expect(initial.items[0]).toMatchObject({ key, memberCount: 3, label: first.title });
  const d = await detail(key);
  expect(d.members).toHaveLength(3);
  expect(d.causality.evolution.phases.flatMap((p: any) => p.ids)).toHaveLength(3);
  expect((await app.inject(line(key) + '/execution')).json().data.line.current).toHaveLength(3);
  expect((await app.inject(line(key) + '/detail?scopeId=' + scope)).statusCode).toBe(404);
  const migration = await read();
  const { revision, targets } = migration.workbench;
  const post = (action: string, payload: object, role = 'owner') =>
    app.inject({
      method: 'POST',
      url: url + '/' + action + '?workspaceId=' + ws,
      headers: { 'x-test-role': role },
      payload,
    });
  const cli = await import('../../../src/modules/meeting-notes/ask/askCli.js');
  const ask = vi.spyOn(cli, 'runAskCli').mockImplementation(async (opts) => {
    const text = opts.system.includes('仅返回 JSON')
      ? JSON.stringify({
          title: '设备验收与返修',
          question: '返修怎样验收？',
          keep: [1, 2],
          reason: '排除首场抽样',
        })
      : '要保留哪一类验收？';
    opts.onLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      }),
    );
    return { code: 0, stderr: '', spawnError: null };
  });
  try {
    const question = '开始访谈';
    const body = { revision, question, history: [], confirmed: true };
    expect((await post('interview', { ...body, confirmed: false })).statusCode).toBe(400);
    expect((await post('interview', { ...body, revision: 'a'.repeat(64) })).statusCode).toBe(409);
    expect(ask).not.toHaveBeenCalled();
    const turn = await post('interview', body);
    expect(turn.statusCode, turn.body.slice(0, 200)).toBe(200);
    expect(turn.body).toContain('要保留哪一类验收？');
    expect(turn.body).toContain('event: done');
    const history = [
      { role: 'user', content: question },
      { role: 'assistant', content: '要保留哪一类验收？' },
    ];
    const answer = '去掉首场抽样，重点看返修';
    const next = await post('interview', { ...body, question: answer, history });
    expect(next.body).toContain('event: done');
    expect(ask.mock.calls[1][0].stdin).toContain('要保留哪一类验收？');
    const feedback = await post('feedback', {
      revision,
      history: [...history, { role: 'user', content: answer }],
      confirmed: true,
    });
    expect(feedback.statusCode, feedback.body.slice(0, 250)).toBe(200);
    expect(ask.mock.calls[2][0].stdin).toContain(answer);
    const { proposal } = feedback.json().data;
    expect(proposal.removed).toHaveLength(1);
    expect((await detail(key)).members).toHaveLength(3);
    const apply = { revision, proposal: proposal.digest };
    expect((await post('apply', { ...apply, proposal: 'b'.repeat(64) })).statusCode).toBe(409);
    expect((await post('apply', apply)).statusCode).toBe(200);
    expect((await post('apply', apply)).statusCode).toBe(409);
    expect(ask).toHaveBeenCalledTimes(3);
    expect((await read('other')).items[0].memberCount).toBe(3);
    expect((await detail(key)).members).toHaveLength(2);
    expect((await app.inject(line(key) + '/execution')).json().data.line.current).toHaveLength(2);
    const updated = await read();
    const publish = { revision: updated.workbench.revision, mode: 'create', title: '验收跟踪' };
    expect((await post('index', publish, 'member')).statusCode).toBe(403);
    const created = await post('index', publish);
    expect(created.statusCode, created.body.slice(0, 200)).toBe(200);
    const shared = created.json().data.key;
    expect((await detail(shared)).members).toHaveLength(2);
    const target = targets.find((t: any) => t.key === first.examples[0].key);
    const beforeMerge = (await read()).workbench;
    expect(beforeMerge.targets.find((t: any) => t.key === target.key)).toMatchObject({ count: 1, added: 1 });
    const merge = { mode: 'merge', target: target.key, revision: beforeMerge.revision };
    expect((await post('index', merge)).statusCode).toBe(200);
    expect((await detail(target.key)).members).toHaveLength(2);
    expect((await read()).items[0].memberCount).toBe(2);
    const catalog = (await app.inject(base)).json().data;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: base + '?workspaceId=' + ws,
          payload: { revision: catalog.revision, action: { action: 'pin', id: first.id } },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(base)).json().data.pins[0].title).toBe('设备验收与返修');
    const directory = await app.inject(
      '/api/v1/knowledge/storylines/perspectives?lens=index&first=' + encodeURIComponent(shared),
    );
    expect(directory.json().data.items[0].key).toBe(shared);
    expect(
      (await post('index', { ...publish, revision: (await read()).workbench.revision })).statusCode,
    ).toBe(409);
    const add = async (text: string, label: string) => {
      const m = await meeting('蓝湖扩建', '2026-11-12', text, false, 'decision');
      const agenda = randomUUID();
      await db.query('INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) VALUES ($1,$2,$3)', [
        ws,
        scope,
        m.id,
      ]);
      await db.query('INSERT INTO mn_agenda_items(workspace_id,meeting_id,id,title) VALUES ($1,$2,$3,$4)', [
        ws,
        m.id,
        agenda,
        label,
      ]);
      await db.query("INSERT INTO mn_agenda_members VALUES ($1,'decision',$2)", [agenda, m.question]);
      return m;
    };
    const unrelated = await add('蓝湖扩建尾款约定涉及招聘安排', '招聘安排');
    const incoming = await add('蓝湖扩建设备验收标准涉及尾款约定的新流程', '设备验收标准');
    for (const k of [key, shared, target.key]) {
      const current = await detail(k);
      expect(current.members).toHaveLength(3);
      expect(current.members.some((m: any) => m.id === incoming.question)).toBe(true);
      expect(current.members.some((m: any) => m.id === unrelated.question)).toBe(false);
    }
    expect((await app.inject(line(key) + '/execution')).json().data.line.current).toHaveLength(3);
    expect((await post('reset', { revision: updated.workbench.revision })).statusCode).toBe(409);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [ws, ids[2]]);
    expect((await detail(shared)).members).toHaveLength(2);
    expect((await detail(key)).members).toHaveLength(2);
    expect((await post('reset', { revision: (await read()).workbench.revision })).statusCode).toBe(200);
    expect((await detail(key)).members).toHaveLength(3);
    expect((await detail(shared)).members).toHaveLength(2);
    expect(
      (await db.query('SELECT decision FROM kernel_egress_audit WHERE workspace_id=$1', [ws])).rows,
    ).toEqual(Array(3).fill({ decision: 'confirmed_allowed' }));
  } finally {
    ask.mockRestore();
  }
});

it('G14 · 混合来源去重，先试读再确认，动态页签与共享目录分别生长，AI 仅建议', async () => {
  selected = planWs;
  const { db, ws, scope, ids } = await seedAngleStory();
  await db.query(readFileSync('src/modules/content-library/migrations/049-angle-index.sql', 'utf8'));
  const url = '/api/v1/knowledge/storylines/index-plans';
  const read = async (actor = 'replay', role = 'owner') => {
    const r = await app.inject({ url, headers: { 'x-test-actor': actor, 'x-test-role': role } });
    expect(r.statusCode, r.body.slice(0, 150)).toBe(200);
    return r.json().data;
  };
  const post = async (action: string, payload: any, role = 'owner') =>
    app.inject({
      method: 'POST',
      url: url + '/' + action + '?workspaceId=' + ws,
      headers: { 'x-test-role': role },
      payload,
    });
  const listing = await read();
  const { revision, items } = listing;
  const angle = items.find((x: any) => x.kind === 'angle');
  const lines = items.filter((x: any) => x.kind === 'line' && x.indexed);
  expect(lines.length).toBeGreaterThanOrEqual(3);
  expect(angle.sharedWith).toContainEqual({ id: lines[0].id, count: 1 });
  const sources = [angle.id, lines[0].id];
  const edit = { mode: 'pin', sources, title: '现场交付' };
  const preview = async (operations: any[], rev = revision, role = 'owner') => {
    const res = await post('preview', { revision: rev, operations }, role);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    return res.json().data;
  };
  const trial = await preview([edit]);
  expect(trial.rows[0]).toMatchObject({ total: 3, duplicates: 1, card: { memberCount: 3 } });
  expect((await read()).revision).toBe(revision);
  const detail = async (key: string, actor = 'replay', sc = '') =>
    app.inject({
      url: '/api/v1/knowledge/storylines/' + encodeURIComponent(key) + '/detail' + sc,
      headers: { 'x-test-actor': actor },
    });
  const key = trial.rows[0].card.key;
  expect((await detail(key)).json().data.members).toHaveLength(3);
  expect((await detail(key, 'other')).statusCode).toBe(404);
  expect((await detail(key, 'replay', '?scopeId=' + scope)).statusCode).toBe(404);
  expect((await post('preview', { revision, operations: [{ ...edit, sources: [99999] }] })).statusCode).toBe(
    400,
  );
  const cli = await import('../../../src/modules/meeting-notes/ask/askCli.js');
  const ask = vi.spyOn(cli, 'runAskCli').mockImplementation(async (opts) => {
    const response = JSON.stringify({
      question: '是否要单列尾款？',
      operations: [{ ...edit, mode: 'create', group: '设备交付', reason: '同一业务的交付决定' }],
    });
    opts.onLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: response } },
      }),
    );
    return { code: 0, stderr: '', spawnError: null };
  });
  try {
    const body = { revision, selected: sources, feedback: '现场独立', previous: [] };
    expect((await post('suggest', body)).statusCode).toBe(400);
    expect(ask).not.toHaveBeenCalled();
    const ai = await post('suggest', { ...body, confirmed: true });
    expect(ai.statusCode, ai.body.slice(0, 180)).toBe(200);
    const proposal = ai.json().data;
    expect(proposal.rows[0].total).toBe(3);
    expect(ask.mock.calls[0][0].stdin).toContain('现场独立');
    const sent = JSON.parse(ask.mock.calls[0][0].stdin);
    expect(sent.details.find((i: any) => i.id === angle.id).sharedWith).toHaveLength(3);
    expect(sent.details.some((i: any) => i.key)).toBe(false);
    const follow = await post('suggest', {
      ...body,
      feedback: '只跟踪设备',
      previous: proposal.operations,
      confirmed: true,
    });
    expect(follow.statusCode).toBe(200);
    expect(ask.mock.calls[1][0].stdin).toContain('现场交付');
    // G15: selecting extra evidence is a local read. A second opinion never receives the first.
    expect(lines[0].lineId).toMatch(/^line:[a-f0-9]{64}$/);
    expect(ask.mock.calls[0][0].stdin).not.toContain(lines[0].lineId);
    const check = { revision, selected: sources, study: [angle.id] };
    expect((await post('study', { ...check, study: [9999] })).statusCode).toBe(400);
    const study = (await post('study', check)).json().data;
    expect(study.rows[0].evidence).toHaveLength(angle.count);
    expect(ask).toHaveBeenCalledTimes(2);
    expect((await post('suggest', { ...body, confirmed: true, study: [angle.id] })).statusCode).toBe(400);
    const independent = {
      ...body,
      confirmed: true,
      reference: proposal.operations,
      inputHash: proposal.inputHash,
    };
    expect((await post('suggest', { ...independent, strategy: 'branches' })).statusCode).toBe(409);
    expect(ask).toHaveBeenCalledTimes(2);
    const other = await post('suggest', independent);
    expect(other.json().data.comparison).toEqual(['same']);
    expect(ask.mock.calls[2][0].stdin).toEqual(ask.mock.calls[0][0].stdin);
    const studied = await post('suggest', {
      ...body,
      confirmed: true,
      study: [angle.id],
      studyCheck: study.check,
      strategy: 'branches',
    });
    expect(studied.statusCode).toBe(200);
    expect(JSON.parse(ask.mock.calls[3][0].stdin)).toMatchObject({ strategy: 'branches', study: study.rows });
    expect(
      (
        await db.query(
          "SELECT count(*) AS n FROM kernel_egress_audit WHERE workspace_id=$1 AND decision='confirmed_allowed'",
          [ws],
        )
      ).rows[0].n,
    ).toBe('4');
    expect((await read()).revision).toBe(revision);
    const apply = (p: any, role = 'owner') =>
      post(
        'apply',
        { revision: p.revision, operations: p.operations, check: p.check, confirmed: true },
        role,
      );
    expect((await apply(proposal, 'member')).statusCode).toBe(403);
    expect((await apply({ ...proposal, check: 'a'.repeat(64) })).statusCode).toBe(409);
    const plan = await preview([edit, ...proposal.operations]);
    const applied = await apply(plan);
    expect(applied.statusCode, applied.body.slice(0, 160)).toBe(200);
    expect((await apply(plan)).statusCode).toBe(409);
    const [pin, created] = applied.json().data.results;
    const base = '/api/v1/knowledge/storylines/angles';
    expect((await app.inject(base)).json().data.pins[0].title).toBe(edit.title);
    const pinned = () => app.inject(base + '/' + pin.id + '?aggregate=1');
    expect((await pinned()).json().data.items[0].memberCount).toBe(3);
    expect((await detail(created.key, 'other')).json().data.members).toHaveLength(3);
    const directory = (
      await app.inject(
        '/api/v1/knowledge/storylines/perspectives?lens=index&first=' + encodeURIComponent(created.key),
      )
    ).json().data;
    expect(directory.items[0]).toMatchObject({ key: created.key, conceptGroup: '设备交付' });
    const current = await read();
    expect(current.items.find((i: any) => i.key === pin.id)?.count).toBe(3);
    const splitOp = {
      mode: 'split',
      title: '尾款跟踪',
      group: '业务分支',
      sources: [current.items.find((i: any) => i.key === created.key).id],
      terms: ['尾款'],
    };
    const split = await preview([splitOp], current.revision);
    expect(split.rows[0]).toMatchObject({ total: 1, filtered: 2 });
    expect(
      (
        await post('preview', {
          revision: current.revision,
          operations: [{ ...splitOp, terms: ['没有相关证据'] }],
        })
      ).statusCode,
    ).toBe(400);
    const inputs = current.items.filter((i: any) => i.kind === 'line' && i.key !== created.key);
    const merge = await preview(
      [{ mode: 'merge', sources: inputs.slice(1, 3).map((i: any) => i.id), target: inputs[0].id }],
      current.revision,
    );
    expect(merge.rows[0].added).toBe(2);
    expect((await apply(merge)).statusCode).toBe(200);
    expect((await detail(inputs[0].key)).json().data.members).toHaveLength(3);
    expect((await apply(split)).statusCode).toBe(409);
    const afterMerge = await read();
    const branch = await preview(
      [{ ...splitOp, sources: [afterMerge.items.find((i: any) => i.key === created.key).id] }],
      afterMerge.revision,
    );
    const splitResult = await apply(branch);
    expect(splitResult.statusCode).toBe(200);
    expect((await detail(splitResult.json().data.results[0].key)).json().data.members).toHaveLength(1);
    const m = await meeting(
      '蓝湖扩建',
      '2026-11-14',
      '蓝湖扩建设备验收标准涉及现场抽样补充约定',
      false,
      'decision',
    );
    await db.query('INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) VALUES ($1,$2,$3)', [
      ws,
      scope,
      m.id,
    ]);
    const agenda = randomUUID();
    await db.query('INSERT INTO mn_agenda_items(workspace_id,meeting_id,id,title) VALUES ($1,$2,$3,$4)', [
      ws,
      m.id,
      agenda,
      '设备验收标准',
    ]);
    await db.query("INSERT INTO mn_agenda_members VALUES ($1,'decision',$2)", [agenda, m.question]);
    expect((await pinned()).json().data.items[0].memberCount).toBe(4);
    expect((await detail(created.key)).json().data.members).toHaveLength(4);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [ws, ids[0]]);
    expect((await pinned()).json().data.items[0].memberCount).toBe(3);
    expect((await detail(created.key)).json().data.members).toHaveLength(3);
    const fresh = await read();
    const id = fresh.items.find((i: any) => i.key === created.key).id;
    const retire = await preview([{ mode: 'archive', sources: [id] }], fresh.revision);
    expect((await apply(retire)).statusCode).toBe(200);
    expect((await read()).items.find((i: any) => i.key === created.key).indexed).toBe(false);
    expect((await detail(created.key)).json().data.members).toHaveLength(3);
  } finally {
    ask.mockRestore();
  }
});

it('G16 · 决定更替与汇报都能对读，证据隐藏即撤下，深链不改变分页', async () => {
  selected = readingWs;
  const db = fixture.pool;
  await db.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [selected]);
  const read = async (suffix = '') => {
    const res = await app.inject(
      '/api/v1/knowledge/storylines/perspectives?lens=reading&workspaceId=' + selected + suffix,
    );
    expect(res.statusCode, res.body.slice(0, 110)).toBe(200);
    return res.json().data;
  };
  const a = await meeting('方案初审', '2026-03-01', '议题：北岛供水管道。保留旧管线', false, 'decision');
  const b = await meeting('方案调整', '2026-03-02', '议题：北岛供水管道。采用新管线', false, 'decision');
  const c = await meeting('线路复测', '2026-03-03', '议题：北岛供水管道。安排试压', false, 'decision');
  const d = await meeting('工程验收', '2026-03-04', '议题：南港道路交付。提交报告', false, 'commitment');
  await meeting('工程复测', '2026-03-05', '议题：南港道路交付。准备附件', false, 'decision');
  const e = await meeting('进展汇报', '2026-03-06', '仅汇报进展');
  await db.query("UPDATE assets SET content='甲：报告复核已完成。' WHERE workspace_id=$1 AND id=$2", [
    selected,
    e.id,
  ]);
  await withWorkspaceTx(selected, async (tx) => {
    await upsertRelation(tx, {
      workspaceId: selected,
      srcType: 'mn.decision',
      srcId: b.question,
      dstType: 'mn.decision',
      dstId: a.question,
      meetingId: b.id,
      layer: 'L2',
      rel: 'supersedes',
      status: 'active',
      createdBy: 'human',
      evidence: [{ turn: 1 }],
    });
    await refreshDerived(tx, [{ type: 'mn.decision', id: a.question }]);
    await upsertRelation(tx, {
      workspaceId: selected,
      srcType: 'mn.meeting',
      srcId: e.id,
      dstType: 'mn.commitment',
      dstId: d.question,
      meetingId: e.id,
      layer: 'L2',
      rel: 'progresses',
      status: 'active',
      createdBy: 'human',
      evidence: [{ turn: 1 }],
    });
  });
  const send = consumer(true);
  await send(c.id);
  await send(d.id);
  const result = await read();
  expect(result.items.map((i: any) => i.reading.rel)).toEqual(['supersedes', 'progresses']);
  const [first, last] = result.items;
  expect(first.reading.before.meetingId).toBe(a.id);
  expect(last.reading.after.excerpt).toContain('报告复核已完成');
  expect(last.reading.after.text).toBe('');
  const page = await read('&limit=1&first=' + encodeURIComponent(last.key));
  expect(page.items[0].key).toBe(first.key);
  expect(page.outside.key).toBe(last.key);
  expect((await read('&limit=1&offset=1')).items[0].key).toBe(last.key);
  await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=ANY($2::text[])', [
    selected,
    [a.id, e.id],
  ]);
  const hidden = await read();
  expect(hidden.snapshot).not.toBe(result.snapshot);
  expect(JSON.stringify(hidden)).not.toContain('报告复核已完成');
  expect(hidden.items.some((i: any) => i.reading.rel)).toBe(false);
});
