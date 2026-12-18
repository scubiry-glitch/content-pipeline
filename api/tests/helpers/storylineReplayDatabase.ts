import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { withWorkspaceTx } from '../../src/kernel/workspace/index.js';
import {
  persistStagedSkeleton,
  type ResolvedSkeleton,
} from '../../src/modules/meeting-notes/runs/staged/stage15.js';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';

// 仅供 routingTestDatabase 的空 schema。复用生产 L3 视图与分类约束。
export async function installReplaySchema(db: Pool) {
  const migration = (file: string) =>
    readFileSync('src/modules/meeting-notes/migrations/' + file + '.sql', 'utf8');
  await db.query(`ALTER TABLE assets ADD COLUMN content text, ADD COLUMN type text, ADD COLUMN content_type text,
    ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN updated_at timestamptz DEFAULT now(),
    ALTER COLUMN confidentiality SET DEFAULT 'internal';
    ALTER TABLE v_mn_meeting RENAME TO fixture_meeting;
    ALTER TABLE v_question_ledger RENAME TO fixture_question;
    CREATE VIEW v_mn_meeting AS SELECT id, workspace_id,title,(metadata->>'meeting_date')::timestamptz meeting_date FROM assets
      WHERE type='meeting_note' AND is_deleted IS NOT TRUE;
    CREATE TABLE mn_scope_extractions(workspace_id uuid,meeting_id uuid,names jsonb,fingerprint text);
    CREATE TABLE mn_scopes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),kind text,workspace_id uuid,name text,description text,created_at timestamptz DEFAULT now(),parent_scope_id uuid,entity_id uuid,slug text UNIQUE,metadata jsonb,status text DEFAULT 'active',dirty_at timestamptz,dirty_reason text);
    CREATE TABLE mn_scope_members(scope_id uuid,meeting_id uuid,workspace_id uuid NOT NULL DEFAULT current_setting('app.workspace_id')::uuid,reason text,bound_by uuid,bound_at timestamptz default now(),primary key(scope_id,meeting_id));
    CREATE TABLE mn_people(id uuid,workspace_id uuid,canonical_name text);
    CREATE TABLE mn_meeting_participants(meeting_id text,confirmed_person_id uuid);
    CREATE TABLE mn_agenda_items(meeting_id uuid,source text);
    CREATE TABLE mn_stances(LIKE mn_agenda_items);
    CREATE TABLE mn_claims(LIKE mn_agenda_items);
    CREATE TABLE fixture_node(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid DEFAULT current_setting('app.workspace_id')::uuid,
      meeting_id uuid,text text,scope_id uuid,source text,confidentiality text default 'internal',anchor_turns int[],node_status text default 'active',metadata jsonb,retracted_at timestamptz,
      created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    CREATE TABLE mn_decisions(LIKE fixture_node INCLUDING ALL,title text,proposer_person_id uuid,proposer_raw_name text,based_on_ids uuid[],confidence float,is_current boolean,rationale text,superseded_by_id uuid);
    CREATE TABLE mn_commitments(LIKE fixture_node INCLUDING ALL,person_id uuid,raw_name text,due_at timestamptz,state text,progress int,evidence_refs jsonb,source_turn int);
    CREATE TABLE mn_open_questions(LIKE fixture_node INCLUDING ALL,category text,status text,times_raised int,first_raised_meeting_id uuid,last_raised_meeting_id uuid,owner_person_id uuid,owner_raw_name text,due_at timestamptz);
    CREATE TABLE mn_assumptions(LIKE fixture_node INCLUDING ALL,evidence_grade text,verification_state text,underpins_decision_ids uuid[],confidence float,verifier_person_id uuid,due_at timestamptz);
    CREATE TABLE mn_risks(LIKE fixture_node INCLUDING ALL,severity text,heat_score int,trend text,action_taken boolean,mention_count int);
    CREATE TABLE mn_counterfactuals(LIKE fixture_node INCLUDING ALL,rejected_path text,tracking_note text);
    CREATE TABLE mn_judgments(LIKE fixture_node INCLUDING ALL,abstracted_from_meeting_id uuid);
    CREATE TABLE mn_tensions(LIKE fixture_node INCLUDING ALL,topic text,summary text);`);
  for (const file of [
    '040-relations',
    '064-commitment-origin',
    '064-commitment-origin',
    '027-scope-one-per-kind',
    '049-scope-client-multi-bind',
    '050-scope-suggestions',
    '061-scope-automation',
    '061-scope-automation',
  ])
    await db.query(migration(file));
  await db.query(migration('037-ceo-read-contract').match(/CREATE OR REPLACE FUNCTION mn_try_timestamptz[\s\S]*?\$\$;/)![0]);
  await db.query(migration('046-l3-views-view-meta').split('-- 6. v_judgment_reuse')[0]);
  for (const file of [
    '026-storyline-editorial',
    '027-storyline-goals',
    '033-storyline-reorg',
    '034-storyline-signals',
    '044-storyline-growth-journal',
    '044-storyline-growth-journal', // 验证重复执行
  ])
    await db.query(readFileSync('src/modules/content-library/migrations/' + file + '.sql', 'utf8'));
}

export async function replayMeeting(
  app: FastifyInstance,
  selected: string,
  title: string,
  date: string,
  question: string,
  risk = false,
  kind = 'question',
  alert = '运输道路封闭',
) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/meeting-notes/meetings',
    payload: { title, metadata: { meeting_date: date } },
  });
  expect(response.statusCode, response.body).toBe(201);
  const id = response.json().id;
  const skeleton = {
    decisions: kind === 'decision' ? [{ localId: 'D:1', proposer: null, title: question, anchorTurns: [1] }] : [],
    commitments: kind === 'commitment' ? [{ localId: 'C:1', owner: null, text: question, anchorTurns: [1] }] : [],
    assumptions: [],
    openQuestions:
      kind === 'question'
        ? [{ text: question, localId: 'Q:1', owner: null, category: 'operational', anchorTurns: [1] }]
        : [],
    risks: risk ? [{ text: alert, severity: 'high', anchorTurns: [2], about: [], localId: 'R:1' }] : [],
    claims: [],
    stances: [],
    agendaItems: [],
    relations: [],
  } as ResolvedSkeleton;
  const stored = await withWorkspaceTx(selected, (db) =>
    persistStagedSkeleton(
      { db },
      {
        meetingId: id,
        workspaceId: selected,
        runId: null,
        promptVersion: 's1-replay',
        resolved: {
          skeleton,
          unresolvedPeople: [],
          entityRefs: {},
          stats: { peopleResolved: 0, peopleUnresolved: 0, entitiesResolved: 0, entitiesUnresolved: 0 },
        },
      },
    ),
  );
  return { id, question: Object.values(stored.ids)[0].id };
}
