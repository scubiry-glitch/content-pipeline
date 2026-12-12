import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { registerTodayRoutes } from '../../../src/modules/meeting-notes/routes/today.js';

const workspace = randomUUID();
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (request: { auth?: object }) => {
    request.auth = { via: 'session', workspace: { id: workspace } };
  },
}));

it('最近完成的五场只包含可见会议。超过五十次补跑和被归档的最新运行不会挤掉其他会议', async () => {
  const db = await getClient();
  const app = Fastify();
  const other = randomUUID();
  const ids = Array.from({ length: 10 }, () => randomUUID());
  try {
    await db.query('BEGIN');
    await db.query(`CREATE TEMP TABLE assets (
        id varchar(50) PRIMARY KEY, workspace_id uuid NOT NULL, title text, metadata jsonb,
        type text, is_deleted boolean DEFAULT false
      );
      CREATE TEMP TABLE mn_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, scope_id uuid,
        scope_kind text DEFAULT 'meeting', module text DEFAULT 'mn', state text DEFAULT 'succeeded',
        metadata jsonb DEFAULT '{}', finished_at timestamptz
      )`);
    await db.query(`INSERT INTO assets(id,workspace_id,title,type,metadata,is_deleted)
      SELECT id, CASE n WHEN 10 THEN $3::uuid ELSE $2::uuid END,
             CASE WHEN n <= 2 THEN '  ' ELSE '例会 ' || n END,
             CASE WHEN n IN (1, 9) THEN 'file' ELSE 'meeting_note' END,
             CASE n WHEN 1 THEN '{"meeting_kind":"weekly","title":"项目例会"}'::jsonb
                    WHEN 8 THEN '{"archived":true}'::jsonb ELSE '{}'::jsonb END,
             n = 7
        FROM unnest($1::text[]) WITH ORDINALITY AS a(id, n)`, [ids, workspace, other]);
    await db.query(`INSERT INTO mn_runs(scope_id,workspace_id,finished_at)
      SELECT id, $2, '2026-12-01 12:00Z'::timestamptz - n * interval '1 hour'
        FROM unnest($1::uuid[]) WITH ORDINALITY AS a(id, n)`, [ids, workspace]);
    await db.query(`INSERT INTO mn_runs(scope_id,workspace_id,finished_at)
      SELECT $1, $2, '2026-12-02 12:00Z'::timestamptz - n * interval '1 minute'
        FROM generate_series(0, 59) n`, [ids[4], workspace]);
    await db.query(`INSERT INTO mn_runs(scope_id,workspace_id,finished_at,scope_kind,module,state,metadata)
      VALUES ($4,$2,now(),'meeting','mn','succeeded','{"archived":true}'),
             ($1,$2,now(),'meeting','mn','succeeded','{"archived":true}'),
             ($1,$2,now(),'meeting','mn','failed','{}'), ($1,$2,now(),'meeting','ceo','succeeded','{}'),
             ($1,$2,now(),'project','mn','succeeded','{}'), ($1,$2,NULL,'meeting','mn','succeeded','{}'),
             ($1,$3,now(),'meeting','mn','succeeded','{}')`, [ids[5], workspace, other, ids[0]]);
    await db.query(`INSERT INTO mn_runs(scope_id,workspace_id,finished_at)
      SELECT id, $2, now() FROM unnest($1::uuid[]) id`, [ids.slice(6), workspace]);
    registerTodayRoutes(app, { engine: { deps: { db } } as unknown as MeetingNotesEngine });
    const result = await app.inject('/today/recent');
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      items: [
        { id: ids[4], finishedAt: '2026-12-02T12:00:00.000Z' },
        { id: ids[0], title: '项目例会' }, { id: ids[1], title: null },
        { id: ids[2] }, { id: ids[3] },
      ],
      meta: { display_state: 'ok', freshness: '2026-12-02T12:00:00.000Z' },
    });
  } finally {
    await app.close();
    await db.query('ROLLBACK');
    db.release();
  }
});
