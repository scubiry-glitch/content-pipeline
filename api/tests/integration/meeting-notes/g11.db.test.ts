import { readBusinessRelations } from '../../../src/modules/meeting-notes/l3/businessRelations.js';
import { readPlanningLedger } from '../../../src/modules/meeting-notes/l3/planningLedger.js';
import { reportedItems } from '../../../src/modules/meeting-notes/l3/continuity.js';
import { randomUUID as uid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';
import { registerBusinessMemory } from '../../../src/modules/meeting-notes/routes/businessMemory.js';
import { replayBusinessMemory } from '../../../src/modules/meeting-notes/memory/replay.js';
import { shadowSummary } from '../../../src/modules/meeting-notes/memory/shadow.js';
import type { DatabaseAdapter } from '../../../src/modules/meeting-notes/types.js';
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: vi.fn(async () => {}) }));

it('跨三场会议按原话接续，影子只读，双审计与人工进展幂等，工作区、可见性和旧版隔离', async () => {
  const ws = uid(),
    other = uid(),
    actor = uid(),
    id = uid(),
    a = uid(),
    b = uid(),
    c = uid();
  const fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool,
    app = Fastify();
  let workspace = ws;
  try {
    await installReplaySchema(db);
    await db.query(readFileSync('src/modules/meeting-notes/migrations/047-meeting-same-as.sql', 'utf8'));
    await db.query(
      'ALTER TABLE mn_meeting_participants ADD COLUMN status text,ADD COLUMN confirmed_at timestamptz',
    );
    await db.query('CREATE TABLE IF NOT EXISTS workspace_members(workspace_id uuid,user_id uuid)');
    await db.query('INSERT INTO workspace_members VALUES($1,$2)', [ws, actor]);
    const audit = readFileSync('src/db/migrations/049-confidentiality-and-egress-audit.sql', 'utf8');
    await db.query(audit.slice(audit.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit')));
    const quote = '公园改造预算已送审，编号蓝鲸七号';
    for (const [i, mid] of [a, b, c].entries())
      await db.query(
        "INSERT INTO assets(id,workspace_id,type,content,metadata) VALUES($1,$2,'meeting_note',$3,$4)",
        [
          mid,
          ws,
          ['小马：周三提交公园改造预算。', '小李：' + quote + '。', '小周：编号蓝鲸七号已经通过复核。'][i],
          JSON.stringify({ meeting_date: '2026-11-0' + (i + 1) }),
        ],
      );
    await db.query(
      "INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,state,anchor_turns,evidence_refs) VALUES($1,$2,$3,'提交公园改造预算','staged','on_track','{1}',$4)",
      [id, ws, a, JSON.stringify([{ turn: 1, quote: '提交公园改造预算' }])],
    );
    const adapter: DatabaseAdapter = {
      query: db.query.bind(db),
      async withWorkspace(w, fn) {
        expect(w).toBe(workspace);
        const client = await db.connect();
        try {
          await client.query('BEGIN');
          const res = await fn(client);
          await client.query('COMMIT');
          return res;
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        } finally {
          client.release();
        }
      },
    };
    const completeWithSystem = vi.fn(async (_s: string, payload: string) => {
      for (const key of [a, b, c, id, ws]) expect(payload).not.toContain(key);
      return JSON.stringify({
        change: 'progresses',
        origin: { turn: 1, quote: '提交公园改造预算' },
        report: { turn: 1, quote },
      });
    });
    app.addHook('onRequest', async (req) => {
      (req as any).auth = { via: 'session', user: { id: actor }, workspace: { id: workspace } };
    });
    registerBusinessMemory(app, { db: adapter, llm: { completeWithSystem } });
    const path = (m: string) => '/meetings/' + m + '/business-memory';
    const get = async (m: string) => (await app.inject(path(m))).json().data;
    expect((await get(c)).items).toHaveLength(0);
    const view = await get(b);
    expect(view.items[0]).toMatchObject({ id, sourceId: a, closed: false, baseline: [] });
    expect(await shadowSummary(adapter, ws, b, [])).toMatchObject({
      candidates: 1,
      additional: 1,
      overlap: 0,
    });
    expect(completeWithSystem).not.toHaveBeenCalled();
    const base = { sourceVersion: view.sourceVersion, commitmentId: id, confirmed: true };
    const post = (extra = {}, suffix = '') =>
      app.inject({ method: 'POST', url: path(b) + suffix, payload: { ...base, ...extra } });
    expect((await post({ confirmed: false })).statusCode).toBe(400);
    vi.stubEnv('WORKER_EXCHANGE_TARGET', 'volcano-beijing');
    expect((await post()).statusCode).toBe(403);
    vi.unstubAllEnvs();
    expect((await post({ sourceVersion: '0'.repeat(64) })).statusCode).toBe(409);
    expect(completeWithSystem).not.toHaveBeenCalled();
    expect((await post()).json().data.change).toBe('progresses');
    expect(
      (await db.query('SELECT * FROM kernel_egress_audit WHERE workspace_id=$1', [ws])).rows,
    ).toHaveLength(2);
    expect((await db.query('SELECT * FROM mn_relations')).rows).toHaveLength(0);
    const progress = (q = quote) => post({ turn: 1, quote: q }, '/progress');
    expect((await progress('并不存在的引文')).statusCode).toBe(409);
    vi.stubEnv('MN_SCOPE_REVIEW_WRITES', 'false');
    expect((await progress()).statusCode).toBe(403);
    vi.unstubAllEnvs();
    const writes = await Promise.all([progress(), progress()]);
    expect(writes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await db.query('SELECT created_by,rel,status FROM mn_relations')).rows).toEqual([
      { created_by: 'human', rel: 'progresses', status: 'active' },
    ]);
    expect((await get(c)).items[0]).toMatchObject({ id, via: 'report', history: [{ meetingId: b, quote }] });
    expect((await replayBusinessMemory(adapter, ws)).chronological).toMatchObject({
      meetings: 3,
      refs: 1,
      hits: 1,
      fromReport: 1,
    });
    expect(await reportedItems(db, ws, b, null)).toMatchObject([
      { id, rel: 'progresses', turn: 1, status: 'active' },
    ]);
    expect((await post()).statusCode).toBe(409);
    expect(
      await readBusinessRelations(db, ws, null, [
        { kind: 'commitment', id, meetingId: a, text: '提交公园改造预算' },
      ]),
    ).toMatchObject([{ meetingId: b, rel: 'progresses', turn: 1 }]);
    await db.query('ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS is_shared boolean default false');
    const planning = await readPlanningLedger(db, {
      workspaceId: ws,
      scopeId: null,
      nowIso: '2026-11-06T00:00:00Z',
      recentStart: '2026-11-01',
      nextEnd: '2026-11-12',
      savedIds: [id],
    });
    expect(planning.commitments).toMatchObject([{ id, evidence_meeting_id: b }]);
    expect((await db.query('SELECT state FROM mn_commitments')).rows[0].state).toBe('on_track');
    workspace = other;
    expect((await app.inject(path(b))).statusCode).toBe(404);
    workspace = ws;
    expect((await app.inject(path(b) + '?scopeId=' + uid())).statusCode).toBe(404);
    await db.query('UPDATE assets SET is_hidden=true WHERE id=$1', [b]);
    expect((await get(c)).items).toHaveLength(0);
    expect((await post()).statusCode).toBe(404);
    expect(completeWithSystem).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
    await app.close();
    await fixture.close();
  }
});
