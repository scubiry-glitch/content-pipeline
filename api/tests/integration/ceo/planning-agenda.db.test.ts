import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { createV1Routes } from '../../../src/routes/v1/index.js';
import { getPlanningBundle } from '../../../src/modules/ceo/planning/service.js';
import { planningPeriod } from '../../../src/modules/ceo/planning/calendar.js';

const { session } = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../../src/services/auth/sessions.js', () => ({ SESSION_COOKIE_NAME: 'cp_session', resolveSession: session }));

describe('规划页面 HTTP + PostgreSQL', () => {
  it('归档不挤掉新依据，交办、跨周回看、办结与工作区隔离可经 API 重读', async () => {
    const db = await getClient();
    const app = Fastify();
    const workspace = randomUUID();
    const other = randomUUID();
    const meeting = randomUUID();
    const node = randomUUID();
    const now = new Date().toISOString();
    const { today, nextStart } = planningPeriod(now);
    const schema = 'planning_test_' + randomUUID().replaceAll('-', '');
    session.mockImplementation(async (token: string) => ({
      user: { id: 'planner', email: 'planner@example.test' }, workspaces: [],
      currentWorkspace: { id: token === 'second' ? other : workspace }, sessionId: 'test',
    }));
    const get = async (token = 'first') => {
      const res = await app.inject({ method: 'GET', url: '/ceo/planning', headers: { authorization: 'Bearer ' + token } });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const put = (key: string, body: Record<string, unknown>, token = 'first') => app.inject({
      method: 'PUT', url: '/ceo/planning/items/' + encodeURIComponent(key), payload: body,
      headers: { authorization: 'Bearer ' + token },
    });
    try {
      await db.query('BEGIN');
      await db.query(`CREATE SCHEMA "${schema}"`);
      await db.query(`SET LOCAL search_path TO "${schema}",public`);
      await db.query(`CREATE TABLE workspaces (id uuid PRIMARY KEY, is_shared boolean DEFAULT false);
        CREATE TABLE assets (id text, workspace_id uuid, type text, metadata jsonb,
          confidentiality text DEFAULT 'internal', created_at timestamptz DEFAULT now());
        CREATE TABLE ceo_war_room_sparks (id uuid PRIMARY KEY, workspace_id uuid, scope_id uuid, headline text);
        CREATE TABLE ceo_attention_alloc (workspace_id uuid, scope_id uuid, project_id uuid, kind text, week_start date, hours numeric);
        CREATE TABLE mn_scopes (id uuid, workspace_id uuid, name text);
        CREATE TABLE mn_commitments (id uuid, confidentiality text, workspace_id uuid, meeting_id uuid);
        CREATE TABLE mn_meeting_same_as (workspace_id uuid, meeting_id text, canonical_meeting_id text);
        CREATE TABLE mn_decisions (id uuid, confidentiality text);
        CREATE TABLE mn_assumptions (id uuid, confidentiality text);
        CREATE TABLE v_commitment_ledger (id uuid, workspace_id uuid, meeting_id uuid, scope_ids uuid[], text text,
          state text, due_at timestamptz, updated_at timestamptz DEFAULT now());
        CREATE TABLE v_decision_lineage (id uuid, workspace_id uuid, meeting_id uuid, scope_ids uuid[]);
        CREATE TABLE v_assumption_status (LIKE v_decision_lineage);
        CREATE TABLE mn_relations (id uuid, workspace_id uuid, dst_id uuid, dst_type text, status text, rel text,
          meeting_id uuid, meeting_date timestamptz, created_at timestamptz DEFAULT now());
        CREATE TABLE ceo_l4_dirty (LIKE public.ceo_l4_dirty INCLUDING ALL)`);
      await db.query(await readFile(new URL('../../../src/modules/ceo/migrations/012-planning-items.sql', import.meta.url), 'utf8'));
      await db.query('INSERT INTO workspaces (id) VALUES ($1),($2)', [workspace, other]);
      await db.query("SELECT set_config('app.workspace_id', $1, true)", [workspace]);
      await db.query(`INSERT INTO assets (id,workspace_id,type,metadata,confidentiality)
        VALUES ($1,$2,'meeting_note',jsonb_build_object('occurred_at',$3::text),'secret')`,
        [meeting, workspace, now]);
      // 近期重跑的 151 条旧记录，及一个只知道导入日期的归档文件。
      const oldMeeting = randomUUID();
      const undated = randomUUID();
      await db.query(`INSERT INTO assets (id,workspace_id,type,metadata) VALUES
        ($1,$3,'meeting_note','{"meeting_date":"2015-01-01"}'),($2,$3,'meeting_note','{}')`, [oldMeeting, undated, workspace]);
      await db.query(`INSERT INTO v_commitment_ledger (id,workspace_id,meeting_id,text,state)
        SELECT gen_random_uuid(),$1::uuid,$2::uuid,'旧事项','at_risk' FROM generate_series(1,151)
        UNION ALL SELECT gen_random_uuid(),$1::uuid,$3::uuid,'未知发生日','at_risk'`, [workspace,oldMeeting,undated]);
      await db.query(`INSERT INTO v_commitment_ledger (id,workspace_id,meeting_id,text,state,updated_at)
        VALUES ($1,$2,$3,'需要拍板的事项','at_risk','2020-01-01')`, [node, workspace, oldMeeting]);
      await db.query("INSERT INTO mn_commitments SELECT id, 'internal', workspace_id, meeting_id FROM v_commitment_ledger");
      // 旧解析器也会把归档时间记入关系的 meeting_date。
      await db.query(`INSERT INTO mn_relations (id,workspace_id,dst_id,dst_type,status,rel,meeting_id,meeting_date)
        SELECT gen_random_uuid(),v.workspace_id,v.id,'mn.commitment','active','progresses',v.meeting_id,
               date_trunc('milliseconds',a.created_at)
          FROM v_commitment_ledger v JOIN assets a ON a.id=v.meeting_id::text WHERE v.meeting_id=$1`, [undated]);
      await db.query(`INSERT INTO mn_relations (id,workspace_id,dst_id,dst_type,status,rel,meeting_id,meeting_date)
        VALUES (gen_random_uuid(),$1,$2,'mn.commitment','active','progresses',$3,$4)`, [workspace, node, meeting, now]);
      await app.register(createV1Routes({ dbQuery: (sql, params) => db.query(sql, params) }));
      const first = await get();
      expect(first.weeklyReview.commitmentScorecard.total).toBe(1);
      expect(first.dailyFocus).toHaveLength(1);
      const card = first.dailyFocus[0];
      expect(card.category).toBe('at_risk_commitment');
      expect(card.dependencies[0].meetingId).toBe(meeting);
      expect(card.confidentiality).toBe('secret');

      const delegate = { state: 'delegated', owner: '项目组', reviewOn: nextStart, nextStep: '准备两套方案', basisVersion: card.basisVersion };
      expect((await put(card.sourceKey, { state: 'delegated' })).statusCode).toBe(400);
      expect((await put(card.sourceKey, delegate)).statusCode).toBe(200);
      expect((await put(card.sourceKey, delegate)).statusCode).toBe(200);
      const saved = await get();
      expect(saved.dailyFocus).toHaveLength(0);
      expect(saved.agenda).toHaveLength(1);
      expect(saved.weeklyReview.nextWeekFocus[0]).toContain(nextStart);
      expect(saved.weeklyReview.markdown).toContain('准备两套方案');
      const next = await getPlanningBundle(db,workspace,{ nowIso: nextStart + 'T01:00:00Z' });
      expect(next.dailyFocus[0]?.category).toBe('follow_up');

      expect((await put(card.sourceKey, { state: 'done', revision: randomUUID() })).statusCode).toBe(409);
      expect((await put(card.sourceKey, { state: 'done', revision: saved.agenda[0].revision })).statusCode).toBe(200);
      const closed = await get();
      expect(closed.agenda[0]).toMatchObject({ state: 'done', owner: '项目组', nextStep: '准备两套方案' });
      expect(closed.weeklyReview.nextWeekFocus).toEqual([]);
      const followingWeek = await getPlanningBundle(db,workspace,{ nowIso: nextStart + 'T01:00:00Z' });
      expect(followingWeek.agenda).toEqual([]);
      expect(followingWeek.dailyFocus.some(item => item.sourceKey === card.sourceKey)).toBe(false);

      const manual = 'manual:' + randomUUID();
      expect((await put(manual, { state: 'planned', title: '本周自主目标' })).statusCode).toBe(200);
      const manualPlan = await get();
      expect(manualPlan.agenda.find((a: {sourceKey: string}) => a.sourceKey === manual).title).toBe('本周自主目标');
      const spark = randomUUID();
      await db.query("INSERT INTO ceo_war_room_sparks (id,workspace_id,headline) VALUES ($1,$2,'作战室建议')", [spark,workspace]);
      const sparkKey = 'spark:' + spark;
      expect((await put(sparkKey, { state: 'planned' })).statusCode).toBe(200);
      expect((await put(sparkKey, { state: 'planned' })).statusCode).toBe(200);
      expect((await get()).agenda.filter((item: {sourceKey: string}) => item.sourceKey === sparkKey)).toHaveLength(1);
      await db.query("SELECT set_config('app.workspace_id', $1, true)", [other]);
      expect((await get('second')).agenda).toEqual([]);
      expect((await put(sparkKey, {state:'planned'}, 'second')).statusCode).toBe(404);
      expect((await put(card.sourceKey, {state:'delegated',owner:'另一组',reviewOn:today}, 'second')).statusCode).toBe(404);
      await db.query("SELECT set_config('app.workspace_id', $1, true)", [workspace]);
      const minutes = randomUUID();
      const original = randomUUID();
      const copy = randomUUID();
      const separate = randomUUID();
      await db.query(`INSERT INTO assets (id,workspace_id,type,metadata)
        VALUES ($1,$2,'meeting_minutes',jsonb_build_object('occurred_at',$3::text))`, [minutes,workspace,now]);
      await db.query("INSERT INTO mn_meeting_same_as VALUES ($1,$2,$3)", [workspace,minutes,meeting]);
      await db.query(`INSERT INTO v_commitment_ledger (id,workspace_id,meeting_id,text,state,due_at) VALUES
        ($1,$4,$5,'团队12月10日前全员到贵阳访客户、业主和商家，走店做业','on_track',$7),
        ($2,$4,$6,'全团队12月10日前到贵阳，访客户/业主/商家、走店做业、体验城市生活','on_track',$7),
        ($3,$4,$6,'同日向财务提交本季预算','on_track',$7)`, [original,copy,separate,workspace,meeting,minutes,now]);
      await db.query(`INSERT INTO mn_commitments SELECT id,'internal',workspace_id,meeting_id FROM v_commitment_ledger
        WHERE id=ANY($1::uuid[])`, [[original,copy,separate]]);
      const deduped = await get();
      expect(deduped.dailyFocus).toHaveLength(2);
      expect(deduped.weeklyReview.commitmentScorecard.total).toBe(3);
      const delivery = deduped.dailyFocus.find((i: {sourceKey:string}) => i.sourceKey === 'mn.commitment:' + original);
      expect(delivery.dependsOnIds).toEqual([original,copy]);
      expect(delivery.confidentiality).toBe('secret');
      expect((await put(delivery.sourceKey,{state:'delegated',owner:'项目组',reviewOn:nextStart,basisVersion:delivery.basisVersion})).statusCode).toBe(200);
      expect((await get()).dailyFocus.map((i:{sourceKey:string})=>i.sourceKey)).toEqual(['mn.commitment:'+separate]);
    } finally {
      await db.query('ROLLBACK');
      db.release();
      await app.close();
    }
  });
});
