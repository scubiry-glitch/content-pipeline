import { randomUUID as uid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';
import { registerActionEvidence } from '../../../src/modules/meeting-notes/routes/actionEvidence.js';
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: vi.fn(async () => {}) }));

it('G10 在真实表复核历史承诺，独立审计、限制范围与可见性，原状态和引文不变', async () => {
  const ws = uid(),
    other = uid(),
    mid = uid(),
    id = uid(),
    scope = uid(),
    actor = uid();
  const fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool,
    app = Fastify();
  let workspace = ws;
  try {
    await installReplaySchema(db);
    const audit = readFileSync('src/db/migrations/049-confidentiality-and-egress-audit.sql', 'utf8');
    await db.query(audit.slice(audit.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit')));
    await db.query(
      "INSERT INTO assets(id,workspace_id,type,content,metadata) VALUES($1,$2,'meeting_note',$3,'{}')",
      [mid, ws, '小李：再约一下？\n小齐：你赶快约一下。\n小林：好的，我来约。'],
    );
    await db.query(
      "INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,state,anchor_turns,evidence_refs) VALUES($1,$2,$3,'不发给模型的账本摘要','staged','on_track','{1,2}',$4)",
      [id, ws, mid, JSON.stringify([{ turn: 1, quote: '再约一下？' }])],
    );
    await db.query("INSERT INTO mn_scopes(id,workspace_id,kind) VALUES($1,$2,'project')", [scope, ws]);
    await db.query('INSERT INTO mn_scope_members(scope_id,meeting_id,workspace_id) VALUES($1,$2,$3)', [
      scope,
      mid,
      ws,
    ]);
    const before = async () =>
      (await db.query('SELECT * FROM mn_commitments WHERE workspace_id=$1 AND id=$2', [ws, id])).rows;
    const snapshot = await before();
    const completeWithSystem = vi.fn(async (_system: string, payload: string) => {
      expect(payload).not.toContain('账本摘要');
      const context = JSON.parse(payload).lines.length === 3;
      return JSON.stringify({
        state: context ? 'accepted' : 'assigned',
        source: { turn: 2, quote: '你赶快约一下' },
        ...(context ? { response: { turn: 3, quote: '我来约' } } : {}),
      });
    });
    app.addHook('onRequest', async (req) => {
      (req as any).auth = { via: 'session', user: { id: actor }, workspace: { id: workspace } };
    });
    registerActionEvidence(app, { db, llm: { completeWithSystem } });
    const path = '/commitments/' + id + '/evidence?scopeId=';
    const load = () => app.inject(path + scope);
    const preview = await load();
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.lines.map((l: any) => l.turn)).toEqual([1, 2, 3]);
    expect(completeWithSystem).not.toHaveBeenCalled();
    const post = () =>
      app.inject({
        url: path + scope,
        method: 'POST',
        payload: { confirmed: true, sourceVersion: preview.json().data.sourceVersion },
      });
    const result = await post();
    expect(result.json().data).toMatchObject({
      state: 'accepted',
      basis: { state: 'assigned' },
      context: { state: 'accepted' },
    });
    expect(await before()).toEqual(snapshot);
    const audits = await db.query(
      "SELECT DISTINCT payload_hash FROM kernel_egress_audit WHERE workspace_id=$1 AND actor_id=$2 AND decision='confirmed_allowed'",
      [ws, actor],
    );
    expect(audits.rows).toHaveLength(2);
    workspace = other;
    expect((await load()).statusCode).toBe(404);
    expect((await post()).statusCode).toBe(404);
    workspace = ws;
    expect((await app.inject(path + uid())).statusCode).toBe(404);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [ws, mid]);
    expect((await post()).statusCode).toBe(404);
    await db.query('UPDATE assets SET is_hidden=false WHERE workspace_id=$1 AND id=$2', [ws, mid]);
    await db.query("UPDATE mn_commitments SET confidentiality='secret' WHERE workspace_id=$1 AND id=$2", [
      ws,
      id,
    ]);
    expect((await load()).statusCode).toBe(404);
    await db.query(
      "UPDATE mn_commitments SET confidentiality='internal',retracted_at=now() WHERE workspace_id=$1 AND id=$2",
      [ws, id],
    );
    expect((await post()).statusCode).toBe(404);
    expect(completeWithSystem).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
    await fixture.close();
  }
});
