import {beforeAll,afterAll,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {workspaceTestDatabase} from '../helpers/workspaceTestDatabase.js';

const ws=randomUUID(), other=randomUUID(), original=randomUUID(), copy=randomUUID();
let migrate:()=>Promise<void>;
let db:Awaited<ReturnType<typeof workspaceTestDatabase>>;
beforeAll(async()=>{
  db=await workspaceTestDatabase([ws,other]);
  await db.pool.query(`
    CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE false;
    CREATE TABLE mn_scopes(id uuid PRIMARY KEY);
    CREATE TABLE assets(id varchar(64) PRIMARY KEY, workspace_id uuid,title text,type text,metadata jsonb,created_at timestamptz,is_hidden boolean,is_deleted boolean);
    CREATE TABLE mn_meeting_same_as(workspace_id uuid,meeting_id text,canonical_meeting_id text,reason text);
    CREATE FUNCTION mn_try_timestamptz(text) RETURNS timestamptz LANGUAGE sql AS 'SELECT NULL::timestamptz';
    CREATE TABLE mn_open_questions(workspace_id uuid,first_raised_meeting_id uuid,last_raised_meeting_id uuid,node_status text);
    CREATE TABLE mn_judgments(workspace_id uuid,abstracted_from_meeting_id uuid);
    ${['commitments','decisions','relations','tensions','assumptions','consensus_tracks'].map(t=>'CREATE TABLE mn_'+t+'(workspace_id uuid,meeting_id uuid);').join('\n')}
  `);
  await db.pool.query(await readFile('src/db/migrations/050-kernel-registry.sql','utf8'));
  const files=['modules/meeting-notes/migrations/051-scope-candidates','modules/content-library/migrations/047-party-links','modules/meeting-notes/migrations/061-meeting-merge-view'];
  migrate=async()=>{for(const file of files)await db.pool.query(await readFile('src/'+file+'.sql','utf8'))};
  await migrate();
});
afterAll(async()=>db?.close());
it('replays migrations without dropping downstream views and isolates same-as membership',async()=>{
  await db.pool.query('CREATE VIEW dependent AS SELECT id FROM v_mn_meeting');
  await migrate();
  await db.pool.query("INSERT INTO assets(id,workspace_id,type) VALUES($1,$3,'meeting_note'),($2,$3,'meeting_note')",[original,copy,ws]);
  await db.pool.query("INSERT INTO mn_meeting_same_as VALUES($1,$2,$3,'duplicate')",[ws,copy,original]);
  await db.pool.query('INSERT INTO mn_decisions VALUES($1,$2)',[other,copy]);
  expect((await db.pool.query('SELECT * FROM dependent')).rows).toEqual([{id:original}]);
  await db.pool.query('INSERT INTO mn_decisions VALUES($1,$2)',[ws,copy]);
  expect((await db.pool.query('SELECT * FROM dependent')).rowCount).toBe(2);
  await db.pool.query("INSERT INTO kernel_registry_entries(workspace_id,kind,name) VALUES($1,'scope','demo')",[ws]);
  expect((await db.pool.query("SELECT relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid='content_party_links'::regclass")).rows[0].ok).toBe(true);
});

it('returns only confirmed party identities for the requested workspace and documents',async()=>{
  const {documentParties}=await import('../../src/modules/content-library/views/documentParties.js');
  const client=await db.pool.connect();
  try {
    await client.query("CREATE TABLE content_document_facets(workspace_id uuid,asset_id text,kind text,value text)");
    await client.query("INSERT INTO content_document_facets VALUES($1,'doc','party','D'),($1,'doc','party','Other')",[ws]);
    const entry=randomUUID();
    await client.query("INSERT INTO kernel_registry_entries(id,workspace_id,kind,role,name,state) VALUES($1,$2,'entity','person','Demo','confirmed')",[entry,ws]);
    await client.query("INSERT INTO content_party_links(workspace_id,asset_id,value,entry_id,state) VALUES($1,'doc','D',$2,'confirmed'),($1,'doc','Other',$2,'candidate')",[ws,entry]);
    expect(await documentParties(client,other,['doc'])).toEqual(new Map());
    expect(await documentParties(client,ws,['else'])).toEqual(new Map());
    expect((await documentParties(client,ws,['doc'])).get('doc')).toEqual([{id:entry,name:'Demo',role:'person'}]);
    await client.query("UPDATE kernel_registry_entries SET role='org' WHERE id=$1",[entry]);
    expect((await documentParties(client,ws,['doc'])).get('doc')).toEqual([{id:entry,name:'Demo',role:'org'}]);
    await client.query("UPDATE kernel_registry_entries SET state='candidate' WHERE id=$1",[entry]);
    expect(await documentParties(client,ws,['doc'])).toEqual(new Map());
  } finally { client.release() }
});
