import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { workspaceTestDatabase } from '../helpers/workspaceTestDatabase.js';
import { reviewQuestions } from '../../src/scripts/meetings/question-dedupe/review.js';

it('requires fresh workspace review, protects links and human edits, and restores only its own batch', async () => {
  const ws = randomUUID(), other = randomUUID(), meeting = randomUUID();
  const db = await workspaceTestDatabase([ws, other]);
  const c = await db.pool.connect();
  try {
    await c.query(`CREATE TABLE mn_open_questions (
      workspace_id uuid, first_raised_meeting_id uuid, last_raised_meeting_id uuid, id uuid PRIMARY KEY,
      text text DEFAULT 'Example', metadata jsonb DEFAULT '{}', node_status text DEFAULT 'active',
      source text DEFAULT 'llm_extracted', status text DEFAULT 'open', created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(), retracted_at timestamptz, times_raised int DEFAULT 1, due_at date);
      CREATE TABLE mn_relations(workspace_id uuid,src_id uuid,dst_id uuid);
      CREATE TABLE content_storyline_members(workspace_id uuid,source_id text);`);
    const ids = Array.from({length:7}, () => randomUUID()).sort();
    await c.query('INSERT INTO mn_open_questions(workspace_id,first_raised_meeting_id,id) SELECT $1,$2,unnest($3::uuid[])',[ws,meeting,ids]);
    await c.query('INSERT INTO mn_relations VALUES($1,$2,NULL)',[ws,ids[2]]);
    await c.query('INSERT INTO content_storyline_members VALUES($1,$2)',[ws,ids[3]]);
    await c.query("UPDATE mn_open_questions SET source='human_edit' WHERE id=$1",[ids[4]]);
    await c.query('UPDATE mn_open_questions SET workspace_id=$1 WHERE id=$2',[other,ids[5]]);
    await c.query('UPDATE mn_open_questions SET due_at=current_date WHERE id=$1',[ids[6]]);
    const plan = await reviewQuestions(c,ws,meeting);
    expect(plan.pairs).toEqual([{keep:ids[0], retract:ids[1]}]);
    await c.query('UPDATE mn_open_questions SET updated_at=clock_timestamp() WHERE id=$1',[ids[0]]);
    await expect(reviewQuestions(c,ws,meeting,{apply:plan.digest})).rejects.toThrow(/过期/);
    const fresh = await reviewQuestions(c,ws,meeting);
    await reviewQuestions(c,ws,meeting,{apply:fresh.digest});
    expect((await c.query("SELECT id FROM mn_open_questions WHERE node_status='retracted'")).rows).toEqual([{id:ids[1]}]);
    const undo = await reviewQuestions(c,ws,meeting,{undo:fresh.digest});
    await reviewQuestions(c,ws,meeting,{undo:fresh.digest, apply:undo.digest});
    expect((await c.query("SELECT id FROM mn_open_questions WHERE node_status='active'")).rowCount).toBe(7);
  } finally { c.release(); await db.close(); }
});
