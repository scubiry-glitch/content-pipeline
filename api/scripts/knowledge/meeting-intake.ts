import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { intakeTags } from '../../src/modules/meeting-notes/scope/intakeScope.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function readIntake(db: SuggestDb, ws: string, ids: string[]) {
  const sources = new Map<string, 'channel' | 'share' | 'failed'>();
  const initialTitles = new Map<string, string>(),
    receipts = new Map<string, string>();
  if (!ws || !ids.length) return { initialTitles, receipts, sources };
  const { rows } = await db.query(
    `SELECT a.id,coalesce(a.metadata->>'originalTitle',CASE WHEN a.metadata->>'titleSource' IS DISTINCT FROM 'summary' THEN a.title END,'') AS title,
  i.id IS NOT NULL AS imported,
  EXISTS (SELECT 1 FROM auth_audit_log l WHERE l.event='meeting.imported'
    AND l.metadata->>'targetWorkspaceId'=$1::text AND l.metadata->>'newMeetingId'=a.id
    AND l.metadata->>'shareId'=a.metadata#>>'{imported_from,shareId}') AS shared,
  EXISTS (SELECT 1 FROM mn_runs r WHERE r.workspace_id=$1 AND r.scope_id::text=a.id
    AND r.module='mn' AND r.scope_kind='meeting' AND r.state='failed'
    AND r.started_at>=a.created_at AND r.finished_at>=r.started_at
    AND NOT EXISTS (SELECT 1 FROM mn_runs p WHERE p.workspace_id=$1 AND p.scope_id=r.scope_id
      AND p.module='mn' AND p.scope_kind='meeting' AND p.state='succeeded')
    AND NOT EXISTS (SELECT 1 FROM mn_scope_members m WHERE m.workspace_id=$1 AND m.meeting_id=r.scope_id
      AND m.bound_at<=r.finished_at)) AS failed
 FROM assets a LEFT JOIN meeting_note_sources s ON s.workspace_id=$1 AND s.id::text=a.source_id::text
 LEFT JOIN meeting_note_imports i ON i.id::text=a.metadata->>'import_job_id' AND i.source_id=s.id AND a.id=ANY(i.asset_ids::text[])
 WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.confidentiality IN ('public','internal')`,
    [ws, ids],
  );
  for (const row of rows) {
    initialTitles.set(row.id, row.title);
    const source = row.imported ? 'channel' : row.shared ? 'share' : row.failed ? 'failed' : undefined;
    if (source) {
      receipts.set(row.id, row.title);
      sources.set(row.id, source);
    }
  }
  return { initialTitles, receipts, sources };
}

type Cohort = {
  workspace: string;
  input: (Parameters<typeof intakeTags>[0] & { family?: string })[];
  catalog: Parameters<typeof intakeTags>[1];
  receipts: ReadonlyMap<string, string>;
  sources?: ReadonlyMap<string, 'channel' | 'share' | 'failed'>;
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
// Without a successful run, retain only a raw decision from a verified intake or failure event.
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
    sources: c.sources
      ? Object.fromEntries(
          ['channel', 'share', 'failed'].map((k) => [
            k,
            [...c.sources!.values()].filter((v) => v === k).length,
          ]),
        )
      : undefined,
    ingress: intake.score(intake.kept),
    first: reconciled.score(reconciled.frozen[0].gain),
    missingRun: {
      total: missing.length,
      imported: missing.filter((d) => c.receipts.has(d.id) && c.sources?.get(d.id) !== 'failed').length,
      failed: missing.filter((d) => c.sources?.get(d.id) === 'failed').length,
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
