import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { intakeTags } from '../../src/modules/meeting-notes/scope/intakeScope.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function readIntake(db: SuggestDb, ws: string, ids: string[]) {
  const initialTitles = new Map<string, string>(),
    receipts = new Map<string, string>();
  if (!ws || !ids.length) return { initialTitles, receipts };
  const { rows } = await db.query(
    `SELECT a.id,coalesce(a.metadata->>'originalTitle',a.title,'') AS title,
  i.id IS NOT NULL AS imported
 FROM assets a LEFT JOIN meeting_note_sources s ON s.workspace_id=$1 AND s.id::text=a.source_id::text
 LEFT JOIN meeting_note_imports i ON i.id::text=a.metadata->>'import_job_id' AND i.source_id=s.id AND a.id=ANY(i.asset_ids::text[])
 WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.confidentiality IN ('public','internal')`,
    [ws, ids],
  );
  for (const row of rows) {
    initialTitles.set(row.id, row.title);
    if (row.imported) receipts.set(row.id, row.title);
  }
  return { initialTitles, receipts };
}

type Cohort = {
  workspace: string;
  input: (Parameters<typeof intakeTags>[0] & { family?: string })[];
  catalog: Parameters<typeof intakeTags>[1];
  receipts: ReadonlyMap<string, string>;
  finished: ReadonlyMap<string, string>;
  deny: ReadonlySet<string>;
  refs: Parameters<typeof freezeStack>[0]['refs'];
  base: Record<'first' | 'back', Proposal[]>;
};

export function ingressRows(c: Pick<Cohort, 'input' | 'receipts' | 'catalog'>) {
  return c.input.flatMap((d) => {
    const title = c.receipts.get(d.id);
    return title === undefined ? [] : intakeTags({ ...d, title }, c.catalog, []);
  });
}

// A successful analysis replaces intake, including a subsequent abstention.
// A missing run can retain only a decision reached at the import itself.
export function intakeStudy(c: Cohort) {
  const { workspace, refs, deny } = c;
  const docs = c.input.map((d) => ({ workspace, id: d.id, when: d.ingestedAt ?? '', family: d.family }));
  const catalog = c.catalog.map((s) => ({ ...s, workspace }));
  const grade = { workspace, refs, deny, docs, catalog, roots: new Set<string>() };
  const rows = ingressRows(c);
  const intake = freezeStack(grade, [{ name: 'ingress', rows }], true);
  const fallback = rows.filter((r) => !c.finished.has(r.meeting));
  const reconciled = freezeStack(
    grade,
    [
      { name: 'first', rows: c.base.first },
      { name: 'fallback', rows: fallback },
    ],
    true,
  );
  const back = freezeStack(grade, [{ name: 'back', rows: c.base.back }], false);
  const missing = c.input.filter((d) => !c.finished.has(d.id));
  // An optimistic bound on this replay, not on the product. Absence of a recoverable
  // receipt is not evidence that an import never happened. Treat unobserved triggers as missing.
  const target = Math.ceil((docs.length * 95) / 100);
  const noDirectory = new Set(
    docs
      .filter((d) => !catalog.some((s) => s.status === 'active' && s.createdAt && s.createdAt < d.when))
      .map((d) => d.id),
  );
  const triggered = docs.filter((d) => d.when && (c.receipts.has(d.id) || c.finished.has(d.id)));
  const reachable = triggered.filter(
    (d) =>
      !noDirectory.has(d.id) ||
      (c.finished.has(d.id) &&
        docs.some((p) => p.when && p.when < d.when && (p.family ?? p.id) !== (d.family ?? d.id))),
  );
  return {
    opportunity: {
      target,
      noDirectory: noDirectory.size,
      needDiscovery: Math.max(0, target - docs.length + noDirectory.size),
      triggered: triggered.length,
      reachable: reachable.length,
    },
    total: docs.length,
    receipts: c.receipts.size,
    ingress: intake.score(intake.kept),
    first: reconciled.score(reconciled.frozen[0].gain),
    missingRun: {
      total: missing.length,
      imported: missing.filter((d) => c.receipts.has(d.id)).length,
      added: reconciled.score(reconciled.frozen[1].gain),
    },
    reconsidered: [...intake.kept].filter(
      ([id, picks]) =>
        c.finished.has(id) && picks.some((p) => !reconciled.kept.get(id)?.some((r) => p.id === r.id)),
    ).length,
    reconciled: reconciled.score(reconciled.kept),
    back: back.score(back.kept),
  };
}
