import { obligations, type ObligationInput } from '../../src/modules/meeting-notes/scope/obligationLedger.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack } from './meeting-stack.js';

export async function readFirstRun(db: SuggestDb, ws: string, ids: string[]) {
  if (!ws || !ids.length) return new Map<string, string>();
  const { rows } = await db.query(
    `SELECT DISTINCT ON (a.id) a.id,
 to_char(r.finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_runs r JOIN assets a ON r.scope_id::text=a.id AND a.workspace_id=$1
 WHERE r.workspace_id=$1 AND r.module='mn' AND r.state='succeeded' AND r.scope_kind='meeting'
 AND a.id=ANY($2::text[]) AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
 AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND r.finished_at>=a.created_at ORDER BY a.id,r.finished_at,r.id`,
    [ws, ids],
  );
  return new Map<string, string>(rows.map((r) => [r.id, r.at]));
}

// Only consume IDs from the authorized visible cohort. A rerun can reuse a node ID.
export async function readChanges(db: SuggestDb, ws: string, ids: string[]) {
  const written = new Map<string, string>();
  const changes: ObligationInput['changes'] = [];
  if (!ws || !ids.length) return { written, changes };
  const { rows } = await db.query(
    `SELECT 'mn.commitment:'||c.id::text AS key,c.meeting_id::text AS origin,
 to_char(greatest(c.updated_at,c.created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS written,
 r.id::text AS id,r.meeting_id::text AS meeting,r.rel AS kind,r.evidence->0->>'quote' AS quote,
 to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
 to_char(greatest(r.created_at,r.updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_commitments c JOIN assets a ON a.workspace_id=$1 AND a.id=c.meeting_id::text
 LEFT JOIN mn_relations r ON r.workspace_id=$1 AND r.dst_id=c.id AND r.dst_type='mn.commitment'
 AND r.meeting_id::text=ANY($2::text[]) AND r.src_type='mn.meeting' AND r.src_id=r.meeting_id
 AND r.status='active' AND r.layer='L2' AND r.rel IN ('progresses','completes','cancels')
 WHERE c.workspace_id=$1 AND c.meeting_id::text=ANY($2::text[]) AND c.source='staged'
 AND c.retracted_at IS NULL AND c.node_status='active' AND c.confidentiality IN ('public','internal')
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY c.id,r.id`,
    [ws, ids],
  );
  for (const { key, written: at, ...r } of rows) {
    written.set(key, at);
    if (r.id) changes.push({ ...r, key, workspace: ws, quote: r.quote ?? '' });
  }
  return { written, changes };
}

type Trial = ObligationInput & { refs: Parameters<typeof freezeStack>[0]['refs'] };
export function obligationStudy(input: Trial) {
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const initial = obligations(input, true),
    back = obligations(input, false);
  const { score, refs, active } = freezeStack({ ...input, roots: new Set<string>() }, [], false);
  const references = (id: string) => [
    ...new Set(refs.filter((r) => r.kind === 'project' && r.meetingId === id).map((r) => r.scopeId)),
  ];
  const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const named = (quote: string) =>
    [...active.values()]
      .filter(
        (s) =>
          s.kind === 'project' && compact(s.name).length >= 2 && compact(quote).includes(compact(s.name)),
      )
      .map((s) => s.id);
  function report(r: typeof initial, first: boolean) {
    const targets = new Set(r.cards.flatMap((c) => c.targets));
    // The reference arm asks a counterfactual question only after all evidence is frozen.
    // It is deliberately kept out of the production classifier and never counts as coverage.
    function probe(useSourceReference: boolean) {
      const picks: Parameters<typeof score>[0] = new Map();
      for (const target of targets) {
        const at = input.runs.get(target);
        const choices = new Set<string>();
        for (const card of r.cards.filter((c) => c.targets.includes(target))) {
          for (const id of useSourceReference ? references(card.origin) : named(card.quote)) {
            const project = active.get(id);
            if (
              project?.kind !== 'project' ||
              (first && (!at || !project.createdAt || project.createdAt >= at))
            )
              continue;
            choices.add(id);
          }
        }
        if (choices.size !== 1) continue;
        const [id] = choices;
        if (
          input.deny.has(target + ':' + id) ||
          r.cards.some((c) => c.targets.includes(target) && input.deny.has(c.origin + ':' + id))
        )
          continue;
        picks.set(target, [{ kind: 'project', id, novel: false }]);
      }
      return score(picks);
    }
    return {
      actions: r.actions,
      owners: r.owners,
      requests: r.cards.length,
      targets: targets.size,
      endpoints: new Set([...targets, ...r.cards.map((c) => c.origin)]).size,
      named: probe(false),
      sourceReference: probe(true),
    };
  }
  // Audit the surviving links only. An old creation time never establishes historical contents.
  const timing = { hasRun: 0, changeCreated: 0, changeRetained: 0, bothRetained: 0 };
  for (const card of back.cards)
    for (const e of card.evidence) {
      const at = input.runs.get(e.meeting);
      if (!at) continue;
      timing.hasRun++;
      if (!e.created || e.created > at) continue;
      timing.changeCreated++;
      if (!e.at || e.at > at) continue;
      timing.changeRetained++;
      const write = input.written.get(card.key);
      if (write && write <= at) timing.bothRetained++;
    }
  return {
    timing,
    total: docs.length,
    completed: docs.filter((d) => input.runs.has(d.id)).length,
    originalChanges: input.changes.filter((c) => c.workspace === input.workspace).length,
    first: report(initial, true),
    back: report(back, false),
  };
}
