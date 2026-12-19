import { visibleActivityTurns } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { restoreMandates } from '../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import type { WorkInput } from '../../src/modules/meeting-notes/scope/stageWork.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';
import { readCaptured } from '../../src/modules/meeting-notes/scope/deliveryScopes.js';
export { readCaptured };
type Run = Awaited<ReturnType<typeof readCaptured>>[number];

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
      grounded = 0,
      contextual = 0;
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
      const stage = buildStage0({ content: d.text });
      const items = restoreMandates(
        { workspace, meeting: d.id },
        stage,
        record.snapshot,
        d.nodes,
        new Set(visibleActivityTurns(d.text, stage.turns).map((t) => t.n)),
      );
      if (items.length) grounded++;
      if (items.some((m) => m.context)) contextual++;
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
        for (const org of [
          item.provider,
          item.recipient,
          item.context?.commissioner.value ?? item.commissioner,
        ])
          if (org) add(norm(org), 'client');
    }
    // Directory visibility was checked at completion, not ingestion. Join labels only after selection.
    const { score, kept } = freezeStack({ ...input, roots: new Set() }, [{ name: 'stage', rows }], false);
    return { runs, snapshots, grounded, contextual, score: score(kept) };
  }
  return { total: docs.length, first: trial(true), back: trial(false) };
}
