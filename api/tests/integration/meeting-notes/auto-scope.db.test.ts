import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { reconcileTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';

it('双跑迁移、范围回标、跨工作区隔离、人工排除和来源撤回', async () => {
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await db.connect();
  const w = randomUUID(),
    other = randomUUID(),
    a = randomUUID(),
    b = randomUUID();
  try {
    await db.query('BEGIN');
    const schema = 'adr008_' + randomUUID().replaceAll('-', '');
    await db.query('CREATE SCHEMA ' + schema + ';SET LOCAL search_path=' + schema + ',pg_catalog');
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [w]);
    await db.query(`CREATE TABLE workspaces(id uuid primary key);
 CREATE TABLE assets(id text primary key,workspace_id uuid,title text,content text,confidentiality text default 'internal',metadata jsonb default '{}',is_hidden boolean,is_deleted boolean,created_at timestamptz default now());
 CREATE VIEW v_mn_meeting AS SELECT id,workspace_id,title,now() AS meeting_date FROM assets;
 CREATE TABLE mn_scope_extractions(workspace_id uuid,meeting_id uuid,names jsonb);
 CREATE TABLE kernel_registry_entries(id uuid,workspace_id uuid,name text,state text,kind text,role text);
 CREATE TABLE kernel_registry_aliases(entry_id uuid,workspace_id uuid,alias text);
 CREATE TABLE mn_scopes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),kind text,workspace_id uuid,name text,description text,slug text UNIQUE,metadata jsonb,status text DEFAULT 'active',dirty_at timestamptz,dirty_reason text);
 CREATE TABLE mn_scope_members(scope_id uuid,meeting_id uuid,workspace_id uuid,reason text,bound_by uuid,bound_at timestamptz default now(),primary key(scope_id,meeting_id));`);
    await db.query('INSERT INTO workspaces VALUES ($1),($2)', [w, other]);
    const migrate = (f: string) =>
      db.query(readFileSync('src/modules/meeting-notes/migrations/' + f + '.sql', 'utf8'));
    for (const f of [
      '027-scope-one-per-kind',
      '049-scope-client-multi-bind',
      '050-scope-suggestions',
      '061-scope-automation',
      '061-scope-automation',
    ])
      await migrate(f);
    const insert = (id: string, ws: string) =>
      db.query(
        "INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'星港项目','合作方：青屿社、远山集团')",
        [id, ws],
      );
    await insert(a, w);
    await insert(randomUUID(), other);
    expect((await reconcileTags(db, w)).added).toBe(0);
    await insert(b, w);
    expect((await reconcileTags(db, w)).added).toBe(6);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    const project = (await db.query("SELECT id FROM mn_scopes WHERE workspace_id=$1 AND kind='project'", [w]))
      .rows[0].id;
    const outside = randomUUID();
    await insert(outside, w);
    const before = await db.query('SELECT * FROM mn_scope_members ORDER BY meeting_id,scope_id');
    expect((await reconcileTags(db, w, project)).changes).toBe(0);
    expect((await db.query('SELECT * FROM mn_scope_members ORDER BY meeting_id,scope_id')).rows).toEqual(
      before.rows,
    );
    expect((await db.query('SELECT * FROM mn_scope_tag_events WHERE meeting_id=$1', [outside])).rowCount).toBe(0);
    await db.query('UPDATE assets SET is_deleted=true WHERE id=$1', [outside]);
    await db.query(
      "DELETE FROM mn_scope_members WHERE meeting_id=$1 AND scope_id IN(SELECT id FROM mn_scopes WHERE name='青屿社')",
      [a],
    );
    expect((await reconcileTags(db, w)).added).toBe(0);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET is_deleted=true WHERE id=$1', [b]);
    await reconcileTags(db, w);
    expect((await db.query('SELECT * FROM mn_scope_members WHERE meeting_id=$1', [b])).rowCount).toBe(0);
    expect((await db.query('SELECT * FROM mn_scopes WHERE workspace_id=$1', [other])).rowCount).toBe(0);
    // 不同日期的独立历史标题支持接续，自动回标不能反过来为自己作证。
    await db.query(`CREATE OR REPLACE VIEW v_mn_meeting AS SELECT id,workspace_id,title,
      COALESCE((metadata->>'date')::timestamptz,now()) AS meeting_date FROM assets`);
    const delivery = randomUUID();
    await db.query(
      "INSERT INTO mn_scopes(id,workspace_id,kind,name,slug) VALUES($1,$2,'project','配送','delivery')",
      [delivery, w],
    );
    const samples = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [i, id] of samples.entries()) {
      await db.query(
        `INSERT INTO assets(id,workspace_id,title,metadata) VALUES($1,$2,$3,jsonb_build_object('date',$4::text))`,
        [
          id,
          w,
          ['海岛配送方案会', '海岛配送验收', '20261203_海岛配送周会.md', '20261204_海岛配送复盘.md'][i],
          '2026-12-0' + (i + 1),
        ],
      );
      if (i < 2)
        await db.query(
          'INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id,bound_by) VALUES($1,$2,$3,$4)',
          [w, delivery, id, randomUUID()],
        );
    }
    const autoCount = async () =>
      (
        await db.query(
          "SELECT 1 FROM mn_scope_members WHERE workspace_id=$1 AND scope_id=$2 AND reason='adr008:classification:v1'",
          [w, delivery],
        )
      ).rowCount;
    await reconcileTags(db, w, project);
    expect(await autoCount()).toBe(0);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(2);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, samples[0]]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    await db.query('CREATE TABLE mn_agenda_items(workspace_id uuid,meeting_id uuid,title text)');
    const focus = randomUUID();
    await db.query(
      "INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'周例会','配送需要对账。配送成本下降。')",
      [focus, w],
    );
    await db.query("INSERT INTO mn_agenda_items VALUES($1,$2,'配送 定价'),($3,$2,'配送 结算')", [w, focus, other]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    await db.query("INSERT INTO mn_agenda_items VALUES($1,$2,'配送 结算')", [w, focus]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(1);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query("UPDATE mn_agenda_items SET title='其他议题' WHERE workspace_id=$1 AND meeting_id=$2", [
      w,
      focus,
    ]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    await db.query("UPDATE mn_scopes SET description='海岛运费、船舶调度' WHERE workspace_id=$1 AND id=$2", [
      w,
      delivery,
    ]);
    await db.query(
      "UPDATE assets SET title='船舶调度周会',content='本周船舶调度增加一班。' WHERE workspace_id=$1 AND id=$2",
      [w, focus],
    );
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(1);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE mn_scopes SET description=NULL WHERE workspace_id=$1 AND id=$2', [w, delivery]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    // 两次人工归属支持后续会议。隐藏早期来源后，自动标记不能作为新样本反向维持自己。
    for (const [i, title] of ['港口扩建', '港口验收', '港口增班', '港口复盘'].entries()) {
      await db.query('UPDATE assets SET is_hidden=false,title=$3,content=$4 WHERE workspace_id=$1 AND id=$2', [
        w,
        samples[i],
        title,
        [
          '港口开始配送。今日配送到达港口。',
          '港口配送已验收。明天调整港口配送。',
          '增加港口配送。下周配送到港口。',
          '港口配送已完成。港口安排新配送。',
        ][i],
      ]);
    }
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(2);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, samples[0]]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
