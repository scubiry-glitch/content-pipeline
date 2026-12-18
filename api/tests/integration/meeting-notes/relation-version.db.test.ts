import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  captureRelationVersions,
  readRelationVersions,
} from '../../../src/modules/meeting-notes/runs/staged/relationVersion.js';

it('only reuses direct evidence unchanged since the owning run, even after progress updates', async () => {
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  const ws = randomUUID(),
    meeting = randomUUID(),
    prior = randomUUID(),
    run = randomUUID(),
    action = randomUUID();
  const schema = 'versions_' + randomUUID().replaceAll('-', '');
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query(`CREATE SCHEMA ${schema}; SET LOCAL search_path=${schema},pg_catalog;
 CREATE TABLE assets(id text primary key,workspace_id uuid,content text,metadata jsonb default '{}',
 is_hidden boolean,is_deleted boolean,confidentiality text default 'internal',created_at timestamptz default now());
 CREATE TABLE mn_runs(id uuid,workspace_id uuid,scope_id uuid,module text,state text,scope_kind text,
 metadata jsonb,finished_at timestamptz);
 CREATE TABLE mn_relations(id uuid default gen_random_uuid(),workspace_id uuid,meeting_id uuid,run_id uuid,
 layer text default 'L2',src_type text,src_id uuid,dst_type text,dst_id uuid,rel text,
 created_by text default 'llm',status text default 'active',created_at timestamptz default now(),
 evidence jsonb default '[{"quote":"灯已修好","turn":1}]',prompt_version text,attrs jsonb);
 CREATE TABLE mn_decisions(id uuid default gen_random_uuid(),workspace_id uuid,meeting_id uuid,title text,
 proposer_person_id uuid,proposer_raw_name text,anchor_turns int[],metadata jsonb,is_current boolean,
 superseded_by_id uuid,created_at timestamptz default now(),source text default 'staged',node_status text default 'active',
 retracted_at timestamptz,confidentiality text default 'internal');
 CREATE TABLE mn_open_questions(id uuid default gen_random_uuid(),workspace_id uuid,first_raised_meeting_id uuid,
 last_raised_meeting_id uuid,status text default 'open',times_raised int,owner_person_id uuid,owner_raw_name text,
 anchor_turns int[],metadata jsonb,text text,source text default 'staged',node_status text default 'active',
 created_at timestamptz default now(),updated_at timestamptz,retracted_at timestamptz,confidentiality text default 'internal');
 CREATE TABLE mn_commitments(id uuid,workspace_id uuid,meeting_id uuid,state text default 'on_track',
 raw_name text,person_id uuid,anchor_turns int[],evidence_refs jsonb,source text default 'staged',text text,
 progress real,updated_at timestamptz,created_at timestamptz default now(),node_status text default 'active',
 retracted_at timestamptz,confidentiality text default 'internal');`);
    await db.query(
      "INSERT INTO assets(id,workspace_id,content) VALUES ($1,$3,'灯已修好'),($2,$3,'需要修灯')",
      [meeting, prior, ws],
    );
    await db.query("INSERT INTO mn_runs VALUES ($1,$2,$3,'mn','running','meeting')", [run, ws, meeting]);
    await db.query(
      "INSERT INTO mn_commitments(id,workspace_id,meeting_id,raw_name,text,anchor_turns) VALUES ($1,$2,$3,'甲','修灯','{1}')",
      [action, ws, prior],
    );
    await db.query(
      `INSERT INTO mn_relations(workspace_id,meeting_id,run_id,src_type,src_id,dst_type,dst_id,rel)
 VALUES ($1,$2,$3,'mn.meeting',$2,'mn.commitment',$4,'progresses')`,
      [ws, meeting, run, action],
    );
    await db.query(
      "INSERT INTO mn_decisions(workspace_id,meeting_id,title) VALUES ($1,$2,'同意维修'),($1,$3,'接受验收')",
      [ws, prior, meeting],
    );
    await db.query(
      `INSERT INTO mn_relations(workspace_id,meeting_id,run_id,src_type,src_id,dst_type,dst_id,rel)
 SELECT $1,$2,$3,'mn.decision',a.id,'mn.decision',b.id,'based_on' FROM mn_decisions a,mn_decisions b WHERE a.meeting_id=$2 AND b.meeting_id=$4`,
      [ws, meeting, run, prior],
    );
    await db.query(
      `INSERT INTO mn_open_questions(workspace_id,first_raised_meeting_id,owner_raw_name,anchor_turns,metadata,text)
 VALUES ($1,$2,'甲','{1}','{"quote":"需要修灯"}','谁修灯')`,
      [ws, prior],
    );
    await db.query(
      `INSERT INTO mn_relations(workspace_id,meeting_id,run_id,src_type,src_id,dst_type,dst_id,rel)
 SELECT $1::uuid,$2::uuid,$3::uuid,'mn.meeting',$2,'mn.question',q.id,'re_raises' FROM mn_open_questions q
 UNION ALL SELECT $1,$2,$3,'mn.decision',d.id,'mn.question',q.id,'resolves'
 FROM mn_decisions d,mn_open_questions q WHERE d.meeting_id=$2`,
      [ws, meeting, run],
    );
    const versions = await captureRelationVersions(db, ws, meeting, run);
    expect(versions?.length).toBe(4);
    expect(await captureRelationVersions(db, ws, meeting, randomUUID())).toEqual([]);
    await db.query("UPDATE mn_runs SET state='succeeded',finished_at=now(),metadata=$1", [
      JSON.stringify({ staged: { stage2: { versions } } }),
    ]);
    expect(await captureRelationVersions(db, ws, meeting, run)).toEqual([]);
    expect(await readRelationVersions(db, ws, [meeting])).toEqual([]);
    expect(await readRelationVersions(db, randomUUID(), [meeting, prior])).toEqual([]);
    const matches = async () =>
      (await readRelationVersions(db, ws, [meeting, prior]))
        .filter((r) => r.matched)
        .map((r) => r.rel)
        .sort();
    await db.query(
      `UPDATE mn_open_questions SET status='resolved',times_raised=2,last_raised_meeting_id=$1,
 metadata=metadata||'{"raised_meeting_ids":["later"]}',updated_at=now()+interval '1 day'`,
      [meeting],
    );
    expect(await matches()).toEqual(['based_on', 'progresses', 're_raises', 'resolves']);
    for (const change of [
      "owner_raw_name='乙'",
      'owner_person_id=gen_random_uuid()',
      "text='谁换灯'",
      "anchor_turns='{2}'",
      "metadata='{}'",
      `metadata=metadata||'{"summaryConflict":true}'`,
      "source='manual'",
      'first_raised_meeting_id=last_raised_meeting_id',
      'retracted_at=now()',
      "node_status='inactive'",
      "confidentiality='secret'",
      'workspace_id=gen_random_uuid()',
    ]) {
      await db.query('SAVEPOINT question_change');
      await db.query('UPDATE mn_open_questions SET ' + change);
      expect(await matches()).toEqual(['based_on', 'progresses']);
      await db.query('ROLLBACK TO question_change');
    }
    await db.query("UPDATE mn_decisions SET title='其他决定' WHERE meeting_id=$1", [meeting]);
    expect(await matches()).toEqual(['progresses', 're_raises']);
    await db.query("UPDATE mn_decisions SET title='接受验收' WHERE meeting_id=$1", [meeting]);
    await db.query('UPDATE mn_open_questions SET retracted_at=now()');
    await db.query("UPDATE mn_commitments SET state='done',progress=1,updated_at=now()+interval '1 day'");
    expect(await matches()).toEqual(['based_on', 'progresses']);
    for (const change of [
      "raw_name='乙'",
      'person_id=gen_random_uuid()',
      "text='换灯'",
      "anchor_turns='{2}'",
      "evidence_refs='[]'",
      'retracted_at=now()',
      "confidentiality='secret'",
    ]) {
      await db.query('SAVEPOINT before_change');
      await db.query('UPDATE mn_commitments SET ' + change);
      expect(await matches()).toEqual(['based_on']);
      await db.query('ROLLBACK TO before_change');
    }
    for (const change of [
      "UPDATE assets SET content='其他'",
      'UPDATE assets SET is_hidden=true',
      'UPDATE assets SET metadata=\'{"meeting_date":"2030-02-01"}\'',
      "UPDATE mn_relations SET evidence='[]'",
      "UPDATE mn_relations SET status='retracted'",
      'UPDATE mn_relations SET run_id=gen_random_uuid()',
      "UPDATE mn_runs SET metadata='{}'",
      "UPDATE mn_runs SET state='failed'",
    ]) {
      await db.query('SAVEPOINT before_change');
      await db.query(change);
      expect(await matches()).toEqual([]);
      await db.query('ROLLBACK TO before_change');
    }
    await db.query("UPDATE mn_decisions SET title='延期'");
    expect(await matches()).toEqual(['progresses']);
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
