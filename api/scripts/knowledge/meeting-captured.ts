import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { restoreMandates } from '../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import type { WorkInput } from '../../src/modules/meeting-notes/scope/stageWork.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
type Run = {
  workspace: string;
  meeting: string;
  at: string;
  first: boolean;
  last: boolean;
  snapshot: unknown;
};

// Never skip a run with no snapshot: a later success must not become first by accident.
export async function readCaptured(db: SuggestDb, ws: string, ids: string[]): Promise<Run[]> {
  if (!ws || !ids.length) return [];
  return (
    await db.query(
      `WITH runs AS (
 SELECT r.workspace_id::text AS workspace,a.id AS meeting,
 to_char(r.finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at,r.id)=1 AS first,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at DESC,r.id DESC)=1 AS last,
 r.metadata->'stageMandates' AS snapshot
 FROM mn_runs r JOIN assets a ON r.scope_id::text=a.id AND a.workspace_id=$1
 WHERE r.workspace_id=$1 AND r.module='mn' AND r.state='succeeded' AND r.scope_kind='meeting'
 AND a.id=ANY($2::text[]) AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
 AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND r.finished_at>=a.created_at)
 SELECT * FROM runs WHERE first OR last`,
      [ws, ids],
    )
  ).rows;
}

export function captureStudy(
  input: WorkInput & { records: Run[]; refs: Parameters<typeof freezeStack>[0]['refs'] },
) {
  const { workspace } = input;
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const catalog = input.catalog.filter((s) => s.workspace === workspace);
  const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
  function trial(first: boolean) {
    let runs = 0,
      snapshots = 0,
      grounded = 0;
    const rows: Proposal[] = [];
    for (const d of docs) {
      const records = input.records.filter(
        (r) =>
          r.workspace === workspace &&
          r.meeting === d.id &&
          (first ? r.first : r.last) &&
          d.when &&
          r.at >= d.when,
      );
      if (records.length !== 1) continue;
      const [record] = records;
      runs++;
      if (record.snapshot == null) continue;
      snapshots++;
      const items = restoreMandates(
        { workspace, meeting: d.id },
        buildStage0({ content: d.text }),
        record.snapshot,
        d.nodes,
      );
      if (items.length) grounded++;
      const projects = new Set(items.flatMap((m) => (m.project ? [norm(m.project)] : [])));
      function add(name: string, kind: 'project' | 'client') {
        const choices = catalog.filter(
          (s) =>
            s.kind === kind &&
            norm(s.name) === name &&
            (!first || (!!s.createdAt && s.createdAt < record.at)),
        );
        if (
          choices.length === 1 &&
          choices[0].status === 'active' &&
          !input.deny.has(d.id + ':' + choices[0].id)
        )
          rows.push({ meeting: d.id, scope: choices[0].id });
      }
      if (projects.size === 1) add([...projects][0], 'project');
      for (const item of items)
        for (const org of [item.provider, item.recipient]) if (org) add(norm(org), 'client');
    }
    // Directory visibility was checked at completion, not ingestion. Join labels only after selection.
    const { score, kept } = freezeStack({ ...input, roots: new Set() }, [{ name: 'stage', rows }], false);
    return { runs, snapshots, grounded, score: score(kept) };
  }
  return { total: docs.length, first: trial(true), back: trial(false) };
}
