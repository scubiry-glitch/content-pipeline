import { continuity } from './g5-continuity.js';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { trial } from './g5-trial.js';
import { measure, point } from './g5-replay.js';
import { loadRoutingInputs } from '../../src/modules/content-library/storylines/routingInputs.js';
import type { StorylineQueryClient } from '../../src/modules/content-library/storylines/repository.js';
import { readBusinessRelations, readStorylineLedger } from '../../src/modules/meeting-notes/index.js';

async function history(client: Client, project: string) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const guard = await client.query(
      `SELECT w.id FROM workspaces w JOIN mn_scopes s ON w.id=s.workspace_id
 WHERE s.id=$1 AND s.kind='project' AND s.status='active' AND current_setting('transaction_read_only')='on'
 AND w.settings->'storylineAutomation' IS NULL AND w.settings->'contentLibraryQuality' IS NULL`,
      [project],
    );
    if (guard.rows.length !== 1) throw Error('baseline');
    const ws = guard.rows[0].id;
    const db: StorylineQueryClient = {
      query: async (sql, args) => {
        const result = await client.query(sql, args);
        if (args?.[0] === ws && sql.includes('AS automation'))
          return {
            rows: result.rows.map((r) => ({
              ...r,
              signals: true,
              automation: {
                growth: true,
                subjects: true,
                scopes: false,
                suggestions: false,
                intake: false,
                backfill: false,
              },
            })),
          };
        return result;
      },
    };
    const { rows } = await db.query(
      `SELECT v.id, latest.n, EXISTS (
 SELECT FROM mn_scope_members b JOIN mn_scopes s ON s.id=b.scope_id AND s.workspace_id=$1
 WHERE b.workspace_id=$1 AND s.kind='project' AND s.status='active' AND b.meeting_id::text=v.id
 AND b.bound_at<=now() AND coalesce(v.meeting_date,a.created_at)<=now() AND a.created_at<=now()
 ) AS listed FROM v_mn_meeting v
 JOIN assets a ON a.id=v.id AND a.workspace_id=$1
 LEFT JOIN LATERAL (SELECT r.metadata#>>'{staged,stage1,mandateCount}' AS n FROM mn_runs r
 WHERE r.workspace_id=$1 AND r.module='mn' AND r.scope_kind='meeting' AND r.scope_id::text=v.id
 AND r.state='succeeded' AND r.finished_at>=a.created_at ORDER BY r.finished_at DESC,r.id DESC LIMIT 1) latest ON true
 WHERE v.workspace_id=$1 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
 AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 ORDER BY a.created_at,v.id`,
      [ws],
    );
    const ids = rows.map((r) => String(r.id));
    const inputs = await loadRoutingInputs(db, ws, null, ['meeting_question', 'meeting_signal'], undefined, {
      meetingIds: new Set(ids),
    });
    const nodes = inputs.candidates;
    if (!inputs.growth || nodes.some((n) => !n.meetingId || !ids.includes(n.meetingId))) throw Error('scope');
    const eligible = new Map(nodes.filter((n) => !n.projectConflict).map((n) => [point(n), n]));
    const facts = await readStorylineLedger(db, ws, null);
    const visible = facts.flatMap((f) => {
      const node = eligible.get(f.kind + ':' + f.id);
      return f.meetingId && node && node.meetingId === f.meetingId && !f.blockedLink
        ? [{ ...f, meetingId: f.meetingId, project: node.project }]
        : [];
    });
    const edges = await readBusinessRelations(db, ws, null, visible);
    const listed = new Set<string>(rows.filter((r) => r.listed).map((r) => String(r.id)));
    const a = measure(ws, nodes, ids, edges, listed);
    const b = measure(ws, [...nodes].reverse(), ids, [...edges].reverse(), listed);
    if (JSON.stringify(a) !== JSON.stringify(b)) throw Error('unstable');
    return {
      ...a,
      ledgerCommitments: facts.filter((f) => f.kind === 'commitment').length,
      reportOnly: edges.filter((e) => e.status === 'active' && e.cross && !e.from).length,
      mandateRecorded: rows.filter((r) => r.n != null).length,
      mandateNonempty: rows.filter((r) => Number(r.n) > 0).length,
    };
  } finally {
    await client.query('ROLLBACK');
  }
}
async function main() {
  const args = process.argv.slice(2);
  const sample = { ...trial(), continuity: continuity() };
  if (JSON.stringify(sample) !== JSON.stringify({ ...trial(true), continuity: continuity(true) }))
    throw Error('fixture');
  if (!args.length) {
    console.log(JSON.stringify({ sample }));
    return;
  }
  const [file, project] = args;
  if (args.length !== 2 || !file || !project) throw Error('parameters');
  const e = parse(readFileSync(file));
  if (!e.DB_HOST || !e.DB_PORT || !e.DB_NAME || !e.DB_USER || e.DB_PASSWORD === undefined)
    throw Error('config');
  const client = new Client({
    host: e.DB_HOST,
    port: +e.DB_PORT,
    user: e.DB_USER,
    password: e.DB_PASSWORD,
    database: e.DB_NAME,
    options: '-c default_transaction_read_only=on -c statement_timeout=7000 -c lock_timeout=1000',
    connectionTimeoutMillis: 4000,
  });
  try {
    await client.connect();
    console.log(JSON.stringify({ sample, history: await history(client, project) }));
  } finally {
    await client.end();
  }
}
main().catch((e) => {
  console.error('G5 replay failed', /^[A-Z0-9]{5}$/.test(e.code) ? e.code : 'scope or consistency');
  process.exitCode = 1;
});
