import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { workspaceTestDatabase } from '../../helpers/workspaceTestDatabase.js';
import { withOkrPilotMirror } from '../../helpers/okrPilotMirror.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';
import { createSession } from '../../../src/services/auth/sessions.js';
import { closePool, getClient } from '../../../src/db/connection.js';

// Real session resolution, with session and membership records held only in postgres.
let identity: Awaited<ReturnType<typeof workspaceTestDatabase>>;
vi.mock('../../../src/db/connection.js', async orig => ({
  ...await orig<object>(), query: (sql: string, values: unknown[]) => identity.pool.query(sql, values),
}));

it.runIf(process.env.OKR_PILOT_AUTHOR === '1')('author 单 KR 镜像和跨区隔离', async () => {
  const app = Fastify();
  try {
    const db = await getClient();
    let home: string, bank: string;
    try {
      await db.query('BEGIN READ ONLY');
      expect((await db.query('SELECT current_database() AS name')).rows[0].name).toBe('author');
      const ws = await db.query("SELECT slug,id FROM workspaces WHERE slug IN ('default','99wiki')");
      home = ws.rows.find(w => w.slug === 'default').id;
      bank = ws.rows.find(w => w.slug === '99wiki').id;
    } finally { await db.query('ROLLBACK'); db.release(); }

    identity = await workspaceTestDatabase([home, bank]);
    await identity.pool.query(`ALTER TABLE workspaces ADD COLUMN name text, ADD COLUMN slug text;
      CREATE TABLE users(id uuid PRIMARY KEY, email text, name text, status text, is_super_admin bool, must_change_password bool);
      CREATE TABLE workspace_members(workspace_id uuid,user_id uuid,role text,joined_at timestamptz DEFAULT now());
      CREATE TABLE auth_sessions(id uuid DEFAULT gen_random_uuid(),user_id uuid,token_hash text UNIQUE,
        user_agent text,ip text,current_workspace_id uuid,expires_at timestamptz,revoked_at timestamptz,last_seen_at timestamptz)`);
    async function viewer(ws: string, slug: string) {
      const user = randomUUID();
      await identity.pool.query('UPDATE workspaces SET name=$2,slug=$2 WHERE id=$1',[ws,slug]);
      await identity.pool.query("INSERT INTO users VALUES($1,'viewer@example.invalid','pilot','active',false,false)", [user]);
      await identity.pool.query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",[ws,user]);
      return (await createSession({userId:user,currentWorkspaceId:ws,ttlDays:1})).token;
    }
    const beike = await viewer(home, 'default'), jiangsu = await viewer(bank, '99wiki');
    const path = '/api/v1/knowledge/okr-coverage/BK-O2/BK-O2-KR1?workspaceId=' + home;
    app.addHook('onRequest', async (req, reply) => {
      if (req.method !== 'GET' || req.raw.url !== path) return reply.code(404).send();
    });
    await app.register(knowledgeViewRoutes, {prefix:'/api/v1/knowledge'});
    const origin = await app.listen({host:'127.0.0.1',port:0});
    const read = (token: string) => app.inject({method:'GET',url:path,headers:{authorization:'Bearer ' + token}});
    expect((await read(beike)).json()).toEqual({data:{id:'BK-O2-KR1',status:'missing',linkCount:0}});
    expect((await read(jiangsu)).statusCode).toBe(403);
    await withOkrPilotMirror(origin,home,async mirror => {
      const page = await mirror(beike);
      expect(page.code).toBe(200);
      expect(page.body).toContain('0 条链接');
      expect(page.cache).toContain('no-store');
      expect(await mirror(jiangsu)).toMatchObject({code:403,body:''});
      expect(await mirror()).toMatchObject({code:401,body:''});
      expect(await mirror(beike,'POST')).toMatchObject({code:405,body:''});
    });
  } finally {
    await app.close();
    await identity?.close();
    await closePool();
  }
}, 90000);
