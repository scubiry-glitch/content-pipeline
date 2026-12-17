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

it('按用户日历划分承诺，明细逐页与首页预览、总数一致，过滤其他工作区、撤回项及不活跃项', async () => {
  const db = await getClient();
  const app = Fastify();
  const other = randomUUID();
  const zone = 'Australia/Sydney';
  try {
    // 同一事务内 now() 不变，可精确覆盖零点、周一、14 天和 7 天四个边界。
    await db.query('BEGIN');
    await db.query(`CREATE TEMP TABLE mn_people(id uuid, workspace_id uuid, canonical_name text);
      CREATE TEMP TABLE assets(id text,workspace_id uuid,metadata jsonb,is_hidden boolean,is_deleted boolean,confidentiality text default 'internal');
      CREATE TEMP VIEW v_mn_meeting AS SELECT id,workspace_id FROM assets;
      CREATE TEMP TABLE mn_commitments (
        retracted_at timestamptz, confidentiality text default 'internal',
        id uuid DEFAULT gen_random_uuid(), workspace_id uuid, meeting_id uuid DEFAULT gen_random_uuid(),
        person_id uuid, raw_name text, text text, due_at timestamptz, state text,
        node_status text, updated_at timestamptz DEFAULT now());
      CREATE TEMP TABLE mn_open_questions (
        id uuid DEFAULT gen_random_uuid(), workspace_id uuid, text text, created_at timestamptz, status text,
        first_raised_meeting_id uuid, last_raised_meeting_id uuid, owner_person_id uuid, owner_raw_name text,
        node_status text, updated_at timestamptz DEFAULT now());
      CREATE TEMP TABLE mn_judgments (
        id uuid DEFAULT gen_random_uuid(), workspace_id uuid, text text, created_at timestamptz,
        abstracted_from_meeting_id uuid, node_status text, updated_at timestamptz DEFAULT now())`);
    const person = randomUUID();
    await db.query('INSERT INTO mn_people VALUES ($1,$2,\'测试负责人\')', [person, workspace]);
    await db.query(`WITH calendar AS (
        SELECT date_trunc('day',now() AT TIME ZONE $3::text) AT TIME ZONE $3::text AS start,
          (date_trunc('week',now() AT TIME ZONE $3::text) + interval '1 week') AT TIME ZONE $3::text AS end_at
      )
      INSERT INTO mn_commitments(workspace_id,person_id,text,due_at,state,node_status)
      SELECT $1::uuid, $4::uuid, '本周 ' || n, start, 'on_track', 'active' FROM calendar,generate_series(1,4) n
      UNION ALL SELECT $1::uuid, $4::uuid, '逾期', start - interval '1 second', 'slipped', 'active' FROM calendar
      UNION ALL SELECT $1::uuid, $4::uuid, '下周', end_at, 'at_risk', 'active' FROM calendar
      UNION ALL SELECT $2::uuid, $4::uuid, '隔离', start, 'on_track', 'active' FROM calendar
      UNION ALL SELECT $1::uuid, $4::uuid, '完成', start, 'done', 'active' FROM calendar
      UNION ALL SELECT $1::uuid, $4::uuid, '撤回', start, 'on_track', 'withdrawn' FROM calendar`, [workspace, other, zone, person]);
    await db.query('INSERT INTO assets(id,workspace_id) SELECT meeting_id::text,workspace_id FROM mn_commitments');
    await db.query("INSERT INTO mn_commitments(workspace_id,text,due_at,state,node_status) VALUES($1,'不可见',now(),'on_track','active')",[workspace]);
    const source = randomUUID();
    await db.query(`INSERT INTO mn_open_questions(workspace_id,text,created_at,status,node_status,first_raised_meeting_id) VALUES
      ($1,'超期',now()-interval '15 days','assigned','active',$3),
      ($1,'已解决',now()-interval '16 days','resolved','active',NULL),
      ($1,'刚好十四天',now()-interval '14 days','open','active',NULL),
      ($2,'隔离',now()-interval '20 days','open','active',NULL)`, [workspace, other, source]);
    await db.query(`INSERT INTO mn_judgments(workspace_id,text,created_at,node_status) VALUES
      ($1,'刚好七天',now()-interval '7 days','active'), ($1,'最新',now(),'active'),
      ($1,'旧判断',now()-interval '8 days','active'), ($2,'隔离',now(),'active')`, [workspace, other]);

    registerTodayRoutes(app, { engine: { deps: { db } } as unknown as MeetingNotesEngine });
    const stats = (await app.inject('/today/stats?timeZone=' + zone)).json();
    expect(stats).toMatchObject({
      commitments: { total: 6, overdue: 1, dueThisWeek: 4 }, openQuestions: { total: 2, longUnresolved: 1 },
      newJudgments: { total: 2 },
    });
    async function page(bucket: string, offset = 0) {
      const response = await app.inject('/today/follow-ups?' + new URLSearchParams({
        bucket, timeZone: zone, limit: '2', offset: String(offset),
      }));
      expect(response.statusCode).toBe(200);
      return response.json();
    }
    const due = await page('due');
    const rest = await page('due', 2);
    expect(due.total).toBe(4);
    const items = [...due.items, ...rest.items];
    expect(items.slice(0, 3)).toEqual(stats.previews.due);
    expect(new Set(items.map(item => item.text))).toEqual(new Set(['本周 1', '本周 2', '本周 3', '本周 4']));
    expect(items[0].owner).toBe('测试负责人');
    expect(await page('due', 4)).toMatchObject({ items: [], total: 4 });
    expect(await page('overdue')).toMatchObject({ items: [{ text: '逾期' }], total: 1 });
    expect(await page('unresolved')).toMatchObject({ items: [{ text: '超期', meetingId: source }], total: 1 });
    expect(await page('judgments')).toMatchObject({ items: [{ text: '最新' }, { text: '刚好七天' }], total: 2 });
  } finally {
    await app.close();
    await db.query('ROLLBACK');
    db.release();
  }
});
