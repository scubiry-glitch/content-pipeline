import type { Client } from 'pg';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { transcriptMentions } from './meeting-project-recall.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

type Grade = Parameters<typeof freezeStack>[0];
type Source = Grade['refs'][number] & {
  workspace: string;
  source: 'accept' | 'replace' | 'upload' | 'other';
  previous: string | null;
};

// Reason strings alone do not attest to review. Check the corresponding
// decision, including the operator. Never export the free-form reason.
export async function readSources(db: Pick<Client, 'query'>, ws: string, ids: string[]): Promise<Source[]> {
  if (!ws) throw Error('missing workspace');
  return (
    await db.query<Source>(
      `SELECT m.workspace_id AS workspace,m.meeting_id AS "meetingId",m.scope_id AS "scopeId",s.kind,
 CASE WHEN q.state='rejected' THEN 'replace'
 WHEN q.state='accepted' THEN 'accept'
 WHEN m.reason='bound-at-upload' AND m.bound_by IS NOT NULL THEN 'upload'
 ELSE 'other' END AS source,
 CASE WHEN q.state='rejected' THEN q.scope_id END AS previous
 FROM mn_scope_members m
 JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=m.scope_id
 LEFT JOIN mn_scope_suggestions q ON q.workspace_id=$1 AND q.meeting_id=m.meeting_id
 AND q.scope_kind=s.kind AND q.decided_by=m.bound_by AND q.decided_at IS NOT NULL
 AND ((m.reason='suggestion-accepted' AND q.scope_id=m.scope_id AND q.state='accepted')
 OR (m.reason='suggestion-replaced:'||q.id::text AND q.scope_id<>m.scope_id AND q.state='rejected'))
 WHERE m.workspace_id=$1 AND m.meeting_id=ANY($2::uuid[]) AND s.status='active'
 AND s.kind IN ('project','client') AND m.reason IS DISTINCT FROM 'adr008:classification:v1'`,
      [ws, ids],
    )
  ).rows;
}

type Input = Omit<Grade, 'docs' | 'roots'> & {
  docs: (Grade['docs'][number] & { text: string })[];
  sources: Source[];
  base: Record<'first' | 'back', Proposal[]>;
};

// Retrospective sensitivity analysis. Existing vetoes and historical inputs
// remain fixed. Even a verified decision was exposed to a recommendation.
export function sourceAudit(x: Input) {
  const grade = { ...x, roots: new Set<string>() };
  const freeze = (pass: 'first' | 'back') =>
    freezeStack(grade, [{ name: pass, rows: x.base[pass] }], pass === 'first');
  const first = freeze('first'),
    back = freeze('back');
  const { docs, active } = first;
  const key = (r: Grade['refs'][number]) => [r.meetingId, r.kind, r.scopeId].join(':');
  const trace = new Map(x.sources.filter((t) => t.workspace === x.workspace).map((t) => [key(t), t]));
  const refs = first.refs
    .filter((r) => docs.has(r.meetingId))
    .map((r) => {
      const t = trace.get(key(r));
      return { ...r, source: t?.source ?? 'other', previous: t?.previous ?? null };
    });
  const reviewed = refs.filter((r) => r.source === 'accept' || r.source === 'replace');
  const score = (pass: typeof first) => ({
    all: pass.score(pass.kept),
    reviewed: freezeStack({ ...grade, refs: reviewed }, [], false).score(pass.kept),
  });
  const mentions = transcriptMentions(x);
  const speech = new Map(
    x.docs
      .filter((d) => d.workspace === x.workspace)
      .map((d) => [
        d.id,
        buildStage0({ content: d.text.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ') }).turns.map((t) =>
          t.text.normalize('NFKC').toLowerCase(),
        ),
      ]),
  );
  const summary = (kind: 'project' | 'client') => {
    const rows = refs.filter((r) => r.kind === kind);
    const count = (links: typeof rows) => ({
      links: links.length,
      meetings: new Set(links.map((r) => r.meetingId)).size,
    });
    const by = (source: Source['source']) => count(rows.filter((r) => r.source === source));
    const pairs = { both: 0, previousOnly: 0, currentOnly: 0, neither: 0, available: 0, unpaired: 0 };
    const seen = new Map<string, string[]>();
    for (const r of rows) {
      const id = r.meetingId,
        current = active.get(r.scopeId)!;
      const names = [current.name, ...(current.aliases ?? [])].filter((name) => mentions(id, { name }));
      if (names.length) seen.set(id, [...(seen.get(id) ?? []), ...names]);
      if (r.source !== 'replace') continue;
      // The rejected alternative is deliberately retained only in this comparison.
      const old = r.previous ? active.get(r.previous) : undefined;
      if (!old || old.kind !== kind || old.id === current.id) {
        pairs.unpaired++;
        continue;
      }
      const when = docs.get(id)!.when;
      if (when && old.createdAt && old.createdAt < when && current.createdAt && current.createdAt < when)
        pairs.available++;
      const before = mentions(id, old),
        after = names.length > 0;
      pairs[before ? (after ? 'both' : 'previousOnly') : after ? 'currentOnly' : 'neither']++;
    }
    const short = [...seen].filter(([, names]) =>
      names.every((n) => Array.from(n.normalize('NFKC').trim()).length === 2),
    );
    const shortIds = new Set(short.map(([id]) => id));
    const spoken = short.filter(([id, names]) =>
      speech
        .get(id)
        ?.some((turn) => names.some((n) => turn.includes(n.normalize('NFKC').trim().toLowerCase()))),
    );
    const shortReview = rows.filter(
      (r) =>
        shortIds.has(r.meetingId) &&
        (r.source === 'accept' || r.source === 'replace') &&
        mentions(r.meetingId, active.get(r.scopeId)!),
    );
    return {
      all: count(rows),
      accept: by('accept'),
      replace: by('replace'),
      upload: by('upload'),
      other: by('other'),
      pairs,
      visible: seen.size,
      shortOnly: short.length,
      shortSpoken: spoken.length,
      shortReviewed: count(shortReview),
    };
  };
  return {
    total: docs.size,
    first: score(first),
    back: score(back),
    project: summary('project'),
    client: summary('client'),
  };
}
