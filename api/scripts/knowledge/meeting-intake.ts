import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { intakeTags } from '../../src/modules/meeting-notes/scope/intakeScope.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function readIntake(db: SuggestDb, ws: string, ids: string[], mode?: 'feedback-free') {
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
    ${mode === 'feedback-free' ? '' : `AND NOT EXISTS (SELECT 1 FROM mn_scope_members m WHERE m.workspace_id=$1 AND m.meeting_id=r.scope_id
      AND m.bound_at<=r.finished_at)`}) AS failed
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

// Post-hoc only. Keep every prediction frozen, then ask how many of the
// remaining meetings even have an existing historical answer to recover.
// Never let this diagnostic supply candidates or manufacture new groups.
function coverageGaps(
  frozen: Pick<ReturnType<typeof freezeStack>, 'docs' | 'active' | 'refs'> & {
    kept: ReadonlyMap<string, unknown>;
  },
  target: number,
  triggers?: ReadonlySet<string>,
  inspect?: (id: string, answers: Cohort['refs'], available: boolean) => void,
) {
  const { docs, kept, active, refs } = frozen;
  const result = {
    uncovered: docs.size - kept.size,
    noTrigger: 0,
    noReference: 0,
    notCreated: 0,
    projectOnly: 0,
    clientOnly: 0,
    both: 0,
    examples: { none: 0, few: 0, many: 0 },
    existingTotal: kept.size,
    shortfall: 0,
  };
  const family = (m: { id: string; family?: string }) => m.family ?? m.id;
  const examples = new Map<string, { family: string; at: string }[]>();
  for (const r of refs) {
    const source = docs.get(r.meetingId);
    const created = active.get(r.scopeId)?.createdAt;
    if (!source?.when || !created || !r.boundAt || r.boundAt < source.when || r.boundAt < created) continue;
    const rows = examples.get(r.scopeId) ?? [];
    rows.push({ family: family(source), at: r.boundAt });
    examples.set(r.scopeId, rows);
  }
  for (const d of docs.values()) {
    if (kept.has(d.id)) continue;
    if (triggers && !triggers.has(d.id)) {
      result.noTrigger++;
      continue;
    }
    const actual = refs.filter((r) => r.meetingId === d.id);
    if (!actual.length) {
      result.noReference++;
      continue;
    }
    const available = actual.filter((r) => {
      const created = active.get(r.scopeId)?.createdAt;
      return !triggers || (created && created < d.when);
    });
    if (!available.length) {
      inspect?.(d.id, actual, false);
      result.notCreated++;
      continue;
    }
    inspect?.(d.id, available, true);
    const kinds = new Set(available.map((r) => r.kind));
    result[kinds.size > 1 ? 'both' : kinds.has('project') ? 'projectOnly' : 'clientOnly']++;
    const n = Math.max(
      ...available.map(
        (r) =>
          new Set(
            (examples.get(r.scopeId) ?? [])
              .filter((x) => x.family !== family(d) && (!triggers || x.at < d.when))
              .map((x) => x.family),
          ).size,
      ),
    );
    result.examples[n === 0 ? 'none' : n <= 2 ? 'few' : 'many']++;
    result.existingTotal++;
  }
  result.shortfall = Math.max(0, target - result.existingTotal);
  return result;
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
    gaps: {
      first: coverageGaps(reconciled, target, new Set(triggered.map((d) => d.id))),
      back: coverageGaps(back, target),
    },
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

type Clock = { triggers: ReadonlySet<string>; titles: ReadonlyMap<string, string> };
type Directory = (Parameters<typeof freezeStack>[0]['catalog'][number] & { parentId?: string | null })[];
type RecordAt = { id: string; when: string; family?: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const channels = () => ({
  title: 0,
  spokenOnly: 0,
  unnamed: 0,
  quoted: 0,
  party: 0,
  crossParty: 0,
  repeat: 0,
  project: 0,
  client: 0,
  leaf: 0,
  described: 0,
});

// Snapshot the evidence before the reference loader runs. Only the scorer
// below can see which (possibly later) name to look up. Never emit a tag.
export function prepareOpportunity(
  workspace: string,
  targets: RecordAt[],
  catalog: Directory,
  intake: Clock,
  speech: ReadonlyMap<string, string>,
  rows: {
    meeting: string;
    example?: { quotes: string; at: string; subjects: { name: string; entity: string; quote: string }[] };
  }[],
  first: boolean,
  undated: number,
) {
  const active = new Map(
    catalog.filter((s) => s.workspace === workspace && s.status === 'active').map((s) => [s.id, { ...s }]),
  );
  const docs = new Map(targets.map((d) => [d.id, { ...d, workspace }]));
  const triggers = first ? new Set(intake.triggers) : undefined;
  const titles = new Map(targets.map((d) => [d.id, norm(intake.titles.get(d.id) ?? '')]));
  const facts = new Map(rows.map((r) => [r.meeting, r.example]));
  const children = catalog.filter((s) => s.workspace === workspace && s.parentId).map((s) => ({ ...s }));
  const distinct = (a: string, b: string) => {
    const clean = (q: string) => q.replace(/[\s\p{P}]/gu, '');
    const x = clean(a),
      y = clean(b);
    return !x.includes(y) && !y.includes(x);
  };
  const target = Math.ceil(((docs.size + undated) * 95) / 100);
  return (covered: ReadonlyMap<string, unknown>, refs: Cohort['refs']) => {
    const kept = new Map([...covered].filter(([id]) => docs.has(id)));
    const ready = channels(),
      later = channels();
    const count = (id: string, answers: Cohort['refs'], available: boolean) => {
      const data = available ? ready : later;
      const doc = docs.get(id)!;
      const names = answers.flatMap((r) => {
        const s = active.get(r.scopeId);
        if (!s || s.kind !== r.kind) return [];
        const n = norm(s.name);
        if (n.length < 2) return [];
        const title = titles.get(id)!.includes(n);
        if (!title && !speech.get(id)?.includes(n)) return [];
        return [{ s, n, title }];
      });
      data[names.some((x) => x.title) ? 'title' : names.length ? 'spokenOnly' : 'unnamed']++;
      const example = facts.get(id);
      if (example) {
        if (names.some((x) => example.quotes.includes(x.n))) data.quoted++;
        const parties = example.subjects.filter((p) =>
          names.some(({ n, s }) => s.kind === 'client' && n === p.name),
        );
        if (parties.length) data.party++;
        if (
          parties.some((p) =>
            targets.some((d) => {
              const peer = facts.get(d.id);
              if (!peer || (d.family ?? d.id) === (doc.family ?? id)) return false;
              if (first && (!d.when || d.when >= doc.when || peer.at >= example.at)) return false;
              return peer.subjects.some(
                (o) => o.name === p.name && o.entity === p.entity && distinct(o.quote, p.quote),
              );
            }),
          )
        )
          data.crossParty++;
      }
      if (names.some((x) => x.s.kind === 'project')) data.project++;
      if (names.some((x) => x.s.kind === 'client')) data.client++;
      if (
        names.some(
          (x) =>
            !children.some(
              (c) =>
                c.parentId === x.s.id && (!first || !available || (c.createdAt && c.createdAt < doc.when)),
            ),
        )
      )
        data.leaf++;
      if (names.some((x) => x.s.description?.trim())) data.described++;
      if (
        names.some(({ n }) =>
          targets.some(
            (d) =>
              d.id !== id &&
              (!first || (!!d.when && d.when < doc.when)) &&
              (speech.get(d.id)?.includes(n) || titles.get(d.id)?.includes(n)),
          ),
        )
      )
        data.repeat++;
    };
    const stats = coverageGaps({ docs, kept, active, refs }, target, triggers, count);
    return { ...stats, uncovered: stats.uncovered + undated, undated, target, ready, later };
  };
}
