import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { composeAnalysisFromAxes } from '../../../src/modules/meeting-notes/runs/composeAnalysis.js';

it('仅展示本场首次提出、曾提到或由本场生成的风险', async () => {
  const db = await getClient();
  const [meeting, other, workspace, foreignWorkspace, run, topic] = Array.from({ length: 6 }, () => randomUUID());
  try {
    await db.query('BEGIN');
    await db.query('CREATE TEMP TABLE assets (id text, workspace_id uuid, metadata jsonb) ON COMMIT DROP');
    await db.query('CREATE TEMP TABLE mn_scope_members (scope_id uuid, meeting_id uuid) ON COMMIT DROP');
    await db.query('CREATE TEMP TABLE mn_runs (id uuid, scope_kind text, scope_id uuid, workspace_id uuid) ON COMMIT DROP');
    await db.query('CREATE TEMP TABLE mn_risks (id uuid, text text, scope_id uuid, workspace_id uuid, metadata jsonb, node_status text, heat_score int) ON COMMIT DROP');
    await db.query('INSERT INTO assets VALUES ($1, $2, $3)', [meeting, workspace, {}]);
    await db.query('INSERT INTO mn_scope_members VALUES ($1, $2), ($1, $3)', [topic, meeting, other]);
    await db.query("INSERT INTO mn_runs VALUES ($1, 'meeting', $2, $3)", [run, meeting, workspace]);
    const cases = [
      { text: 'first', metadata: { firstRaisedMeetingId: meeting } },
      { text: 'staged', metadata: { firstRaisedMeetingId: other, meetingIds: [other, meeting] } },
      { text: 'legacy', metadata: { mentioned_meeting_ids: [meeting] } },
      { text: 'producer', metadata: { runId: run } },
      { text: 'unscoped', metadata: {} },
      { text: 'shared topic only', metadata: { firstRaisedMeetingId: other }, scope: topic },
      { text: 'other workspace', metadata: { firstRaisedMeetingId: meeting }, workspace: foreignWorkspace },
      { text: 'withdrawn', metadata: { firstRaisedMeetingId: meeting }, status: 'retracted' },
    ];
    for (const [i, risk] of cases.entries()) {
      await db.query('INSERT INTO mn_risks VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        randomUUID(), risk.text, risk.scope ?? null, risk.workspace ?? workspace, risk.metadata, risk.status ?? 'active', i,
      ]);
    }
    const analysis = await composeAnalysisFromAxes(db, meeting);
    expect(analysis.summary.risks).toEqual(['producer', 'legacy', 'staged', 'first']);
    expect(analysis.consensus).toEqual([]);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});
