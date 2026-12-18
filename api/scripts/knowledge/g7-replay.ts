// Read-only consistency check. No external calls, meeting identifiers or content in output.
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';

import { getScopeTopicBriefs } from '../../src/modules/meeting-notes/l3/topicBriefService.js';
import { loadKnowledgeProjection } from '../../src/modules/content-library/views/projection.js';
import { readFocus } from '../../src/modules/content-library/views/storylineFocus.js';
import { storylineIssueModel } from '../../src/config/storylineIssues.js';
import { encodeIssues } from '../../src/modules/content-library/storylines/issueEncoder.js';
import { reportedItems } from '../../src/modules/meeting-notes/l3/continuity.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  selectCandidates,
  buildRecallAnchor,
  DEFAULT_RECALL_OPTIONS as budget,
  type RecallCandidate,
} from '../../src/modules/meeting-notes/runs/staged/stage2Recall.js';
import { visibleAsset } from '../../src/modules/meeting-notes/scope/visibility.js';

// Compare utterance retrieval with all reference edges, state, owner and project hidden.
async function recognition(client: Client, ws: string) {
  const rows = (
    await client.query(
      `SELECT m.id,m.meeting_date AS dt,a.created_at AS ingested,
 EXISTS (SELECT FROM mn_relations r WHERE r.workspace_id=$1 AND r.status='active' AND r.src_type='mn.meeting'
 AND r.src_id::text=m.id AND r.dst_type='mn.commitment' AND r.rel IN ('progresses','cancels','completes')) AS report
 FROM v_mn_meeting m JOIN assets a ON a.id=m.id AND a.workspace_id=$1 AND ${visibleAsset('a')}
 WHERE m.workspace_id=$1 AND m.meeting_date IS NOT NULL ORDER BY a.created_at,m.id`,
      [ws],
    )
  ).rows;
  const facts = (
    await client.query(
      `SELECT id,meeting_id::text AS mid,text,created_at FROM mn_commitments
 WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[]) AND node_status='active' AND retracted_at IS NULL
 AND confidentiality IN ('public','internal') ORDER BY id`,
      [ws, rows.map((x) => x.id)],
    )
  ).rows;
  const meetings = new Map(rows.map((x) => [x.id, x]));
  const metrics = ['arrival', 'calendar'].map((mode) => ({
    mode,
    pairs: 0,
    lateMeeting: 0,
    lateExtraction: 0,
    outsideWindow: 0,
    outsideBudget: 0,
    eligible: 0,
    baseline: 0,
    matched: 0,
    referenceVisible: 0,
    containsEvidence: 0,
    semanticPool: 0,
    semantic: 0,
    union: 0,
  }));
  for (const m of rows.filter((x) => x.report)) {
    const gold = (await reportedItems(client, ws, m.id, null)).filter(
      (x) => x.kind === 'commitment' && x.status === 'active',
    );
    if (!gold.length) continue;
    const source = await client.query(
      `SELECT a.content FROM assets a WHERE workspace_id=$1 AND id=$2 AND ${visibleAsset('a')}`,
      [ws, m.id],
    );
    const stage0 = buildStage0({ content: source.rows[0].content ?? '' });
    const texts = stage0.turns.map((t) => t.text.trim()).filter((t) => t.length >= 6);
    const parts =
      texts.length > 150
        ? Array.from({ length: 150 }, (_, i) => texts[Math.floor((i * texts.length) / 150)])
        : texts;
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
      stage0,
    });
    for (const x of metrics) {
      const strict = x.mode === 'arrival';
      const pool: RecallCandidate[] = facts
        .filter((f) => !strict || (f.created_at < m.ingested && meetings.get(f.mid).ingested < m.ingested))
        .filter(
          (f) =>
            meetings.get(f.mid).dt < m.dt && m.dt - meetings.get(f.mid).dt <= budget.windowDays * 86400000,
        )
        .map((f) => ({
          kind: 'commitment' as const,
          nodeType: 'mn.commitment',
          id: f.id,
          text: f.text,
          meetingId: f.mid,
          meetingDate: meetings.get(f.mid).dt.toISOString(),
          personIds: [],
          rawNames: [],
          entityIds: [],
          scopeIds: [],
          extra: {},
        }))
        .sort((a, b) => b.meetingDate.localeCompare(a.meetingDate))
        .slice(0, budget.poolPerKind);
      const base = selectCandidates({ ...anchor, passages: undefined }, pool, budget);
      const picked = selectCandidates(anchor, pool, budget);
      const vectors = await encodeIssues(ws, storylineIssueModel(), [...pool.map((c) => c.text), ...parts]);
      const units = parts.flatMap((t) => (vectors.vectors.has(t) ? [vectors.vectors.get(t)!] : []));
      const semantic = units.length
        ? pool
            .map((c) => {
              const v = vectors.vectors.get(c.text)!;
              return { id: c.id, s: Math.max(...units.map((u) => v.reduce((a, n, i) => a + n * u[i], 0))) };
            })
            .sort((a, b) => b.s - a.s)
            .slice(0, budget.perKind)
        : [];
      const hybrid = new Set([
        ...picked
          .slice()
          .sort((a, b) => b.score - a.score)
          .slice(0, 4)
          .map((c) => c.id),
        ...semantic.map((c) => c.id),
      ]);
      const mixed = [...hybrid].slice(0, budget.perKind);
      for (const id of new Set(gold.map((g) => g.id))) {
        x.pairs++;
        const f = facts.find((f) => f.id === id),
          first = meetings.get(f.mid);
        if (strict && first.ingested >= m.ingested) {
          x.lateMeeting++;
          continue;
        }
        if (strict && f.created_at >= m.ingested) {
          x.lateExtraction++;
          continue;
        }
        if (m.dt - first.dt > budget.windowDays * 86400000) {
          x.outsideWindow++;
          continue;
        }
        if (!pool.some((p) => p.id === id)) {
          x.outsideBudget++;
          continue;
        }
        x.eligible++;
        if (semantic.length) {
          x.semanticPool++;
          if (semantic.some((c) => c.id === id)) x.semantic++;
          if (mixed.includes(id)) x.union++;
        }
        if (base.some((p) => p.id === id)) x.baseline++;
        if (picked.some((p) => p.id === id)) x.matched++;
        const refs = gold.filter((g) => g.id === id && g.turn && stage0.turns[g.turn - 1]);
        if (refs.length) x.referenceVisible++;
        if (refs.some((g) => picked.find((p) => p.id === id)?.evidenceTurns?.includes(g.turn!)))
          x.containsEvidence++;
      }
    }
  }
  return metrics;
}
async function history(client: Client, scope: string) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const {
      rows: [g],
    } = await client.query(
      `SELECT w.id,s.kind,
 w.settings->'storylineAutomation' IS NOT NULL AS configured,w.settings#>'{contentLibraryQuality,storylineSignals}' IS NOT NULL AS signals,
 (SELECT count(*)::int FROM content_dashboard_config d WHERE d.workspace_id=w.id AND d.kind='route') AS rules,
 (SELECT count(distinct a.id)::int FROM mn_scope_members b JOIN assets a ON a.workspace_id=w.id AND b.meeting_id::text=a.id
 WHERE b.workspace_id=w.id AND b.scope_id=s.id AND ${visibleAsset('a')}) AS meetings
 FROM mn_scopes s JOIN workspaces w ON w.id=s.workspace_id WHERE s.id=$1 AND s.status='active' AND current_setting('transaction_read_only')='on'`,
      [scope],
    );
    if (!g) throw Error('scope');
    const { id: ws, ...config } = g;
    let next = Promise.resolve();
    const db = {
      query: (sql: string, params?: unknown[]) => {
        const task = next.then(() => client.query(sql, params));
        next = task.then(
          () => {},
          () => {},
        );
        return task;
      },
    };
    const topics = await getScopeTopicBriefs(db as never, ws, scope);
    const counts = {
      total: topics?.topics.length,
      main: topics?.topics.filter((t) => !t.minor).length,
      kind: topics?.meta.display_state,
    };
    const index = (await loadKnowledgeProjection(db, ws, null)).lines.length;
    const output = [];
    for (const scoped of [false, true])
      for (const preview of [false, true]) {
        const scopeId = scoped ? scope : null;
        const start = Date.now();
        const p = await loadKnowledgeProjection(db, ws, scopeId, undefined, true, preview);
        const f = (await readFocus(db, ws, p, scopeId ?? undefined)).data;
        if (preview) {
          const fresh = await loadKnowledgeProjection(db, ws, scopeId, undefined, true, true);
          const again = (await readFocus(db, ws, fresh, scopeId ?? undefined)).data;
          if (
            JSON.stringify(f) !== JSON.stringify(again) ||
            new Set(f.items.map((t) => t.id)).size !== f.total ||
            f.items.some(
              (t) =>
                !t.label.trim() ||
                !t.facts.length ||
                t.meetings < 2 ||
                t.events.some((e) => !e.turn || !t.facts.some((x) => x.kind + ':' + x.id === e.to)),
            )
          )
            throw Error('unstable');
        }
        const freq = f.items.reduce((v: Record<string, number>, l) => {
          v[l.meetings] = (v[l.meetings] ?? 0) + 1;
          return v;
        }, {});
        output.push({
          scoped,
          preview,
          growth: p.growth,
          lines: p.lines.length,
          total: f.total,
          primary: f.items.filter((t) => t.primary).length,
          relations: f.items.filter((t) => t.basis === 'relation').length,
          primaryLabels: new Set(f.items.filter((t) => t.primary).map((t) => t.label)).size,
          events: f.items.flatMap((t) => t.events).length,
          distinctEvents: new Set(f.items.flatMap((t) => t.events.map((e) => JSON.stringify(e)))).size,
          allMeetings: new Set(f.items.flatMap((t) => [...t.facts, ...t.events].map((x) => x.meetingId)))
            .size,
          evidence: new Set(f.items.flatMap((t) => t.facts.map((x) => x.kind + x.id))).size,
          meetings: new Set(f.items.flatMap((t) => t.facts.map((x) => x.meetingId))).size,
          freq,
          time: Date.now() - start,
        });
      }
    return { config, index, counts, output, recognition: await recognition(client, ws) };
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
  console.error('G7 replay failed', /^[A-Z0-9]{5}$/.test(e.code) ? e.code : 'scope or consistency');
  process.exitCode = 1;
});
