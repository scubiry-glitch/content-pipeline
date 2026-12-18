import { shadowSummary } from '../../../src/modules/meeting-notes/memory/shadow.js';
import { randomUUID as uid } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';
import { registerBusinessMemory } from '../../../src/modules/meeting-notes/routes/businessMemory.js';
import type { DatabaseAdapter } from '../../../src/modules/meeting-notes/types.js';
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: vi.fn(async () => {}) }));

it('G12 仅对相同本场证据的旧任务进行确认后比较，变更后拒绝旧版，不写账本', async () => {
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
  const workspace = ws;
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
    const otherId = uid();
    const otherText = '公园改造预算的翻译工作';

    await db.query('UPDATE assets SET content=$1,metadata=$2 WHERE id=$3', [
      '小齐：' + otherText + '。',
      JSON.stringify({ meeting_date: '2026-10-25' }),
      c,
    ]);
    await db.query(
      "INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,state,anchor_turns,evidence_refs) VALUES($1,$2,$3,$4,'staged','on_track','{1}',$5)",
      [otherId, ws, c, otherText, JSON.stringify([{ turn: 1, quote: otherText }])],
    );
    const completeWithSystem = vi.fn(async (_s: string, body: string) => {
      const p = JSON.parse(body);
      expect(p.options).toHaveLength(2);
      for (const key of [ws, a, b, c, id, otherId]) expect(body).not.toContain(key);
      const target = p.options.findIndex((o: any) => o.source.includes('提交公园改造预算')) + 1;
      return JSON.stringify({
        target,
        origin: '提交公园改造预算',
        current: '公园改造预算已送审',
        change: 'progresses',
        scope: null,
        next: '凭空编造下周五验收',
      });
    });
    app.addHook('onRequest', async (req) => {
      (req as any).auth = { via: 'session', user: { id: actor }, workspace: { id: workspace } };
    });
    registerBusinessMemory(app, { db: adapter, llm: { completeWithSystem } });
    const url = '/meetings/' + b + '/business-memory';
    const get = async () => (await app.inject(url)).json().data;
    const view = await get();
    expect(view.comparison.packet.options).toHaveLength(2);
    expect(await shadowSummary(adapter, ws, b, [id])).toMatchObject({
      comparisonSize: 2,
      overlap: 1,
      additional: 1,
    });
    expect(completeWithSystem).not.toHaveBeenCalled();
    const post = (confirmed = true) =>
      app.inject({
        method: 'POST',
        url,
        payload: { sourceVersion: view.sourceVersion, compare: true, confirmed },
      });
    expect((await post(false)).statusCode).toBe(400);
    expect((await post()).json().data).toMatchObject({
      change: 'progresses',
      commitmentId: id,
      origin: { turn: 1 },
      report: { turn: 1 },
      next: null,
    });
    expect(
      (await db.query('SELECT * FROM kernel_egress_audit WHERE workspace_id=$1', [ws])).rows,
    ).toHaveLength(1);
    await db.query('UPDATE assets SET is_hidden=true WHERE id=$1', [c]);
    expect((await post()).statusCode).toBe(409);
    expect((await get()).comparison).toBeNull();
    expect(completeWithSystem).toHaveBeenCalledTimes(1);
    expect((await db.query('SELECT * FROM mn_relations')).rows).toHaveLength(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});
