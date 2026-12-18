import { buildStage0 } from '../runs/staged/stage0.js';
import { classificationIdentity } from './classificationIdentity.js';
import type { DeliveryPolicy, DeliveryScope, GrowthTag } from './deliveryGrowth.js';
import { tokenized } from './projectAgenda.js';
import { veto } from './projectProof.js';
import { eligibleSubject } from './scopeDiscovery.js';
import { generic, scopeEvidence } from './scopeEvidence.js';
import { meetingHeading, type MeetingClue } from './subjectGrowth.js';

type Source = {
  workspace: string;
  meeting: string;
  runId?: string;
  at: string;
  title?: string;
  summaryTitle?: boolean;
  last: boolean;
};
type Scope = DeliveryScope & { createdAt?: string; description?: string | null };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

function supported(doc: MeetingClue, original: string, scope: Scope, catalog: Scope[]) {
  const name = norm(scope.name);
  const heading = norm(meetingHeading(original));
  if (
    !heading ||
    generic.test(name) ||
    !eligibleSubject(name, heading, heading) ||
    !tokenized(heading).has(name)
  )
    return false;
  const text = doc.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  // Apply the same client checks as at ingestion. Never let a later extraction
  // provide the missing heading, and never treat repeated statements as votes.
  if (!scopeEvidence({ ...doc, title: original, names: [], text }, [], catalog).clients.has(scope.name))
    return false;
  const witnesses = new Set<string>();
  const turns = new Set<number>();
  for (const turn of buildStage0({ content: text }).turns) {
    for (const part of norm(turn.text).split(/[。!?;\n]/)) {
      if (!part.includes(name)) continue;
      if (veto.test(part)) return false;
      if ((heading !== name && part.includes(heading)) || !tokenized(part).has(name)) continue;
      const context = part.replaceAll(name, '').replace(/[\p{P}\p{S}\s\d]/gu, '');
      if (context.length < 4 || witnesses.has(context)) continue;
      witnesses.add(context);
      turns.add(turn.n);
    }
  }
  return turns.size >= 2;
}

// A heading may identify an existing leaf by its own name. Do not infer
// a branch from its parent or bypass an exclusion higher in the tree.
function validLeaf(
  leaf: Scope,
  scopes: Scope[],
  meeting: string,
  resolve: ReturnType<typeof classificationIdentity>,
) {
  if (
    leaf.classificationOrigin ||
    leaf.deliveryOrigin ||
    leaf.ownerEntity ||
    leaf.entityId ||
    leaf.commissionKey
  )
    return false;
  if (scopes.some((s) => s.parentId === leaf.id)) return false;
  const seen = new Set([leaf.id]);
  let id = leaf.parentId;
  while (id) {
    const parent = scopes.find((s) => s.id === id);
    if (
      !parent ||
      seen.has(id) ||
      parent.kind !== 'client' ||
      parent.status !== 'active' ||
      resolve('client', parent.name, meeting)?.id !== id
    )
      return false;
    seen.add(id);
    id = parent.parentId;
  }
  return true;
}

// Backfill only. A generated display title can hide the original participant.
// Re-evaluate from current, visible evidence instead of copying a previous tag.
export function completeOriginalClients(
  tags: GrowthTag[],
  meetings: MeetingClue[],
  scopes: Scope[],
  runs: Source[],
  policy: DeliveryPolicy,
): GrowthTag[] {
  if (!policy.workspace || policy.cutoff) return tags;
  const last = new Map<string, Source | null>();
  for (const r of runs)
    if (r.workspace === policy.workspace && r.last) last.set(r.meeting, last.has(r.meeting) ? null : r);
  const occupied = new Set(tags.flatMap((t) => t.meetings));
  const resolve = classificationIdentity(scopes, policy);
  const extra = new Map<string, GrowthTag>();
  for (const m of meetings) {
    const r = last.get(m.id);
    if (
      occupied.has(m.id) ||
      !r?.summaryTitle ||
      !r.runId ||
      !r.title ||
      !m.ingestedAt ||
      !r.at ||
      r.at < m.ingestedAt
    )
      continue;
    const heading = norm(r.title),
      current = norm(m.title);
    if (!heading || heading === current || veto.test(heading) || veto.test(current)) continue;
    const options = scopes.filter(
      (s) => s.kind === 'client' && norm(s.name).length >= 2 && heading.includes(norm(s.name)),
    );
    if (options.length !== 1) continue;
    const [s] = options;
    if (
      s.status !== 'active' ||
      !validLeaf(s, scopes, m.id, resolve) ||
      !s.createdAt ||
      s.createdAt >= m.ingestedAt ||
      resolve('client', s.name, m.id)?.id !== s.id
    )
      continue;
    const name = norm(s.name),
      body = norm(m.text);
    if (
      scopes.some(
        (o) =>
          o.id !== s.id &&
          norm(o.name).length >= 2 &&
          ((o.kind === 'client' && current.includes(norm(o.name))) ||
            (s.parentId && o.kind === 'client' && o.parentId === s.parentId && body.includes(norm(o.name))) ||
            (norm(o.name).includes(name) && body.includes(norm(o.name)))),
      )
    )
      continue;
    if (!supported(m, r.title, s, scopes)) continue;
    const tag = extra.get(s.id) ?? { kind: 'client', name: s.name, id: s.id, meetings: [] as string[] };
    tag.meetings.push(m.id);
    extra.set(s.id, tag);
    occupied.add(m.id);
  }
  return [...tags, ...extra.values()];
}

// The short meeting body used by growth may omit corrections later in the transcript.
export async function readOriginalClients(
  db: import('./suggestRepository.js').SuggestDb,
  tags: GrowthTag[],
  meetings: MeetingClue[],
  scopes: Scope[],
  runs: Source[],
  policy: DeliveryPolicy,
) {
  if (!policy.workspace || policy.cutoff) return tags;
  const occupied = new Set(tags.flatMap((t) => t.meetings));
  const candidates = new Set(meetings.filter((m) => !occupied.has(m.id)).map((m) => m.id));
  const names = scopes
    .filter((s) => s.kind === 'client' && s.status === 'active' && norm(s.name).length >= 2)
    .map((s) => norm(s.name));
  const ids = [
    ...new Set(
      runs
        .filter(
          (r) =>
            r.workspace === policy.workspace &&
            r.last &&
            r.title &&
            candidates.has(r.meeting) &&
            names.some((n) => norm(r.title!).includes(n)),
        )
        .map((r) => r.meeting),
    ),
  ];
  if (!ids.length) return tags;
  const { rows } = await db.query(
    `SELECT id,metadata->>'originalTitle' AS original,content FROM assets
 WHERE workspace_id=$1 AND id=ANY($2::text[]) AND metadata->>'titleSource'='summary'
 AND is_deleted IS NOT TRUE AND is_hidden IS NOT TRUE AND metadata->>'archived' IS DISTINCT FROM 'true'
 AND confidentiality IN ('public','internal')`,
    [policy.workspace, ids],
  );
  const bodies = new Map(rows.map((r) => [r.id, r]));
  const visible = meetings.flatMap((m) => {
    const row = bodies.get(m.id);
    return typeof row?.content === 'string' ? [{ ...m, text: row.content }] : [];
  });
  return completeOriginalClients(
    tags,
    visible,
    scopes,
    runs.map((r) => ({ ...r, summaryTitle: !!r.title && bodies.get(r.meeting)?.original === r.title })),
    policy,
  );
}
