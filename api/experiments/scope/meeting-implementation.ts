import { activityLocator } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { uniqueRuns, type Study } from '../../scripts/knowledge/meeting-action-control.js';

export type Implementation = {
  workspace: string;
  meeting: string;
  runId: string;
  key: string;
  decision: string;
  created: string;
  changed: string;
  evidence: unknown;
  verifiedBody?: boolean;
};
export async function readImplementations(
  db: SuggestDb,
  ws: string,
  ids: string[],
): Promise<Implementation[]> {
  if (!ws || !ids.length) return [];
  return (
    await db.query(
      `SELECT j.workspace_id::text AS workspace,j.scope_id::text AS meeting,j.id::text AS "runId",
     'mn.commitment:'||b.src_id::text AS key,'mn.decision:'||b.dst_id::text AS decision,b.evidence,
     to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
     to_char(b.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed,
     j.metadata#>>'{qualityGate,sourceHash}' IS NOT NULL AS "verifiedBody"
     FROM mn_runs j JOIN assets a ON a.workspace_id=$1 AND a.id=j.scope_id::text
     JOIN mn_relations b ON b.workspace_id=$1 AND b.meeting_id=j.scope_id AND b.run_id=j.id
     WHERE j.workspace_id=$1 AND j.scope_kind='meeting' AND j.module='mn' AND j.state='succeeded'
     AND a.id=ANY($2::text[]) AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
     AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
     AND (j.metadata#>>'{qualityGate,sourceHash}' IS NULL
        OR j.metadata#>>'{qualityGate,sourceHash}'=encode(sha256(convert_to(a.content,'UTF8')),'hex'))
     AND b.layer='L1' AND b.rel='implements' AND b.status='active' AND b.created_by='llm'
     AND b.src_type='mn.commitment' AND b.dst_type='mn.decision'
     AND b.created_at>=j.started_at AND b.updated_at BETWEEN b.created_at AND j.finished_at
     ORDER BY j.scope_id,b.id`,
      [ws, ids],
    )
  ).rows;
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
export type Witness = {
  turn: number;
  meeting: string;
  key: string;
  at: string;
  quote: string;
  verifiedBody: boolean;
};

// Restrict an old L1 quote to the same live task. Never copy the current actor,
// statement, label or completion into a historical action or rebuild its digest.
export function implementationQuotes(x: Study & { implementations?: Implementation[] }, first: boolean) {
  const runs = uniqueRuns(x, first);
  const result: Witness[] = [];
  for (const d of x.docs) {
    const r = runs.get(d.id);
    if (
      !x.workspace ||
      d.workspace !== x.workspace ||
      !d.when ||
      !d.text ||
      !r?.runId ||
      !r.at ||
      r.at < d.when ||
      r.actionVersions != null
    )
      continue;
    const edges = x.implementations?.filter(
      (e) => e.workspace === x.workspace && e.meeting === d.id && e.runId === r.runId,
    );
    if (!edges?.length) continue;
    const actions = x.actions.filter((a) => a.workspace === x.workspace && a.meeting === d.id);
    const locate = activityLocator(d.text);
    for (const e of edges) {
      if (
        !e.created ||
        !e.changed ||
        e.created < d.when ||
        e.changed < e.created ||
        e.changed > r.at ||
        !e.key.startsWith('mn.commitment:') ||
        !e.decision.startsWith('mn.decision:')
      )
        continue;
      const nodes = actions.filter((a) => a.key === e.key || a.key === e.decision);
      const task = nodes.find((a) => a.key === e.key);
      if (
        nodes.length !== 2 ||
        !nodes.some((a) => a.key === e.decision) ||
        !task?.quote ||
        !task.changed ||
        task.changed <= r.at ||
        nodes.some((a) => !a.created || a.created < d.when || a.created > e.created)
      )
        continue;
      const proof = e.evidence;
      if (
        !Array.isArray(proof) ||
        typeof proof[0]?.quote !== 'string' ||
        proof.some((t, i) => !Number.isInteger(t?.turn) || t.turn < 1 || (i > 0 && t.quote != null))
      )
        continue;
      const quote = norm(proof[0].quote);
      const hit = locate(
        quote,
        proof.map((t) => t.turn),
      );
      if (!hit || veto.test(hit.context) || edges.some((o) => o !== e && o.key === e.key)) continue;
      const matches = actions.filter((a) => {
        if (!a.key.startsWith('mn.commitment:') || !a.quote) return false;
        const other = norm(a.quote);
        return (
          (other.includes(quote) || quote.includes(other)) && locate(a.quote, a.turns)?.turn === hit.turn
        );
      });
      if (matches.length !== 1 || matches[0] !== task) continue;
      result.push({
        turn: hit.turn,
        meeting: d.id,
        key: e.key,
        at: r.at,
        quote,
        verifiedBody: e.verifiedBody === true,
      });
    }
  }
  return result;
}
