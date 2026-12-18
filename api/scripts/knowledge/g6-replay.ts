// Read-only consistency check. No model calls, meeting identifiers or content in output.
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { readBusinessRelations } from '../../src/modules/meeting-notes/l3/businessRelations.js';
import { readStorylineLedger } from '../../src/modules/meeting-notes/l3/storylineLedger.js';
import {
  reportedItems,
  ledgerHistory,
  scopeCommitments,
  responsibility,
} from '../../src/modules/meeting-notes/l3/continuity.js';
import { visibleAsset } from '../../src/modules/meeting-notes/scope/visibility.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  selectCandidates,
  buildRecallAnchor,
  DEFAULT_RECALL_OPTIONS as budget,
  type RecallCandidate,
} from '../../src/modules/meeting-notes/runs/staged/stage2Recall.js';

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

    const { rows } = await client.query(
      `SELECT m.id, m.meeting_date AS dt,a.created_at AS ingested,
 EXISTS (SELECT FROM mn_relations r WHERE r.workspace_id=$1 AND r.status='active' AND r.src_type='mn.meeting'
 AND r.src_id::text=m.id AND r.dst_type='mn.commitment' AND r.rel IN ('progresses','cancels','completes')) AS report
 FROM v_mn_meeting m JOIN assets a ON a.id=m.id AND a.workspace_id=$1 AND ${visibleAsset('a')}
 WHERE m.workspace_id=$1 ORDER BY a.created_at,m.id`,
      [ws],
    );
    const facts = (
      await client.query(
        `SELECT id,meeting_id::text AS mid,text,state,created_at FROM mn_commitments
 WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[]) AND node_status='active' AND retracted_at IS NULL
 AND confidentiality IN ('public','internal') ORDER BY id`,
        [ws, rows.map((x) => x.id)],
      )
    ).rows;
    const meetings = new Map(rows.map((x) => [x.id, x]));
    const scoped = await scopeCommitments(client, ws, project, {});
    const totals = responsibility(scoped);
    const story = (await readStorylineLedger(client, ws, null)).filter((x) => x.kind === 'commitment');
    const storyReports = new Set(
      (await readBusinessRelations(client, ws, null, story))
        .filter(
          (x) => !x.from && x.status === 'active' && ['progresses', 'cancels', 'completes'].includes(x.rel),
        )
        .map((x) => x.meetingId + '|' + x.to),
    );
    let matchedOnBoard = 0;
    const ledger = new Map(story.map((x) => [x.id, x.state]));
    const common = facts.filter((x) => ledger.has(x.id));
    const stateMismatch = common.filter((x) => x.state !== ledger.get(x.id)).length;
    const projectView = (await readStorylineLedger(client, ws, project)).filter(
      (x) => x.kind === 'commitment',
    );
    const inProject = new Set(projectView.map((x) => x.id));
    if (
      totals.unowned + totals.items.reduce((sum, p) => sum + p.total, 0) !== scoped.length ||
      new Set(scoped.map((x) => x.id)).size !== scoped.length
    )
      throw Error('counts');
    let pairs = 0,
      reverse = 0,
      pure = 0,
      eligible = 0,
      recalled = 0,
      covered = 0;
    for (const m of rows.filter((x) => x.report)) {
      const reports = (await reportedItems(client, ws, m.id, null)).filter(
        (x) => x.kind === 'commitment' && x.status === 'active',
      );
      const targets = new Set(reports.map((x) => x.id));
      if (!targets.size) continue;
      covered++;
      if (!facts.some((x) => x.mid === m.id)) pure++;
      const source = await client.query(
        `SELECT a.content FROM assets a WHERE workspace_id=$1 AND id=$2 AND ${visibleAsset('a')}`,
        [ws, m.id],
      );
      const anchor = buildRecallAnchor({
        meetingId: m.id,
        workspaceId: ws,
        meetingDate: m.dt.toISOString(),
        scopeIds: [],
        resolved: {
          skeleton: {
            decisions: [],
            commitments: [],
            assumptions: [],
            openQuestions: [],
            risks: [],
            claims: [],
          },
        } as never,
        stage0: buildStage0({ content: source.rows[0].content ?? '' }),
      });
      // Ablation: only the local utterance signal, no existing edges, status, people or project labels.
      const pool: RecallCandidate[] = facts
        .filter(
          (x) =>
            x.created_at < m.ingested &&
            meetings.get(x.mid)?.ingested < m.ingested &&
            meetings.get(x.mid)?.dt &&
            meetings.get(x.mid)?.dt < m.dt &&
            m.dt - meetings.get(x.mid)?.dt <= budget.windowDays * 86400000,
        )
        .map((x) => ({
          kind: 'commitment' as const,
          nodeType: 'mn.commitment',
          id: x.id,
          text: x.text,
          meetingId: x.mid,
          meetingDate: meetings.get(x.mid).dt.toISOString(),
          personIds: [],
          rawNames: [],
          entityIds: [],
          scopeIds: [],
          extra: {},
        }))
        .sort((a, b) => b.meetingDate.localeCompare(a.meetingDate))
        .slice(0, budget.poolPerKind);
      const picks = selectCandidates(anchor, pool, budget);
      for (const id of targets) {
        pairs++;
        if (storyReports.has(m.id + '|commitment:' + id)) matchedOnBoard++;
        const history = await ledgerHistory(client, ws, 'commitment', id, { limit: 100 });
        if (history?.events.some((e) => e.meetingId === m.id && e.status === 'active')) reverse++;
        if (pool.some((x) => x.id === id)) {
          eligible++;
          if (picks.some((x) => x.id === id)) recalled++;
        }
      }
    }
    return {
      meetings: rows.length,
      commitments: facts.length,
      story: story.length,
      common: common.length,
      stateMismatch,
      projectItems: scoped.length,
      storyProject: projectView.length,
      sharedProject: scoped.filter((x) => inProject.has(x.id)).length,
      unowned: totals.unowned,
      visibleReportMeetings: covered,
      withoutNewCommitments: pure,
      pairs,
      reverse,
      boardPairs: storyReports.size,
      matchedOnBoard,
      eligible,
      recalled,
    };
  } finally {
    await client.query('ROLLBACK');
  }
}
async function main() {
  const args = process.argv.slice(2);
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
    console.log(JSON.stringify({ history: await history(client, project) }));
  } finally {
    await client.end();
  }
}
main().catch((e) => {
  console.error('G6 replay failed', /^[A-Z0-9]{5}$/.test(e.code) ? e.code : 'scope or consistency');
  process.exitCode = 1;
});
