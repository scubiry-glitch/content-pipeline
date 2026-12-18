import { buildStage0 } from '../runs/staged/stage0.js';
import { classificationIdentity } from './classificationIdentity.js';
import type { DeliveryPolicy, DeliveryScope, GrowthTag } from './deliveryGrowth.js';
import { tokenized } from './projectAgenda.js';
import { veto } from './projectProof.js';
import { eligibleSubject } from './scopeDiscovery.js';
import { labelledSpeech, visibleActivityTurns } from './activityTurns.js';
import { generic, clientActivity, scopeEvidence } from './scopeEvidence.js';
import { meetingHeading, type MeetingClue } from './subjectGrowth.js';

type Source = {
  workspace: string;
  meeting: string;
  runId?: string;
  at: string;
  title?: string;
  summaryTitle?: boolean;
  first?: boolean;
  unchanged?: boolean;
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
  for (const turn of visibleActivityTurns(doc.text, buildStage0({ content: doc.text }).turns)) {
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

// A confirmed primary Scope name can be checked directly without a
// description. Use the actual words, not a speaker's inferred employer or
// an entity identifier from a different naming system.
function registeredDialogue(doc: MeetingClue, title: string, scope: Scope, policy: DeliveryPolicy) {
  const name = norm(scope.name),
    heading = norm(meetingHeading(title));
  if (
    name.length < 3 ||
    generic.test(name) ||
    !eligibleSubject(name, heading, heading) ||
    !tokenized(heading).has(name) ||
    !doc.ingestedAt ||
    scope.parentId
  )
    return false;
  const claims = policy.reservations.filter((r) => norm(r.name) === name);
  if (claims.length !== 1) return false;
  const [r] = claims;
  if (
    r.person ||
    r.alias ||
    r.future ||
    r.role !== 'client' ||
    r.owner !== scope.id ||
    !r.registeredAt ||
    r.registeredAt >= doc.ingestedAt
  )
    return false;
  const clean = (s: string) => norm(s).replace(/[\p{P}\p{S}\s\d]/gu, '');
  const people = policy.reservations
    .filter((r) => r.person && norm(r.name).includes(name))
    .map((r) => clean(r.name));
  if (people.some((p) => clean(heading).includes(p))) return false;
  const negative = (s: string) =>
    veto.test(s) || /竞品|仅作参考|不再合作|退出合作|取消合作|不合作|取消对接/.test(s);
  if (negative(heading)) return false;
  // A correction can occur in an unlabelled paragraph or beside a comment.
  const visible = norm(doc.text.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' '));
  if (visible.split(/[。!?;\n]/).some((p) => p.includes(name) && negative(p))) return false;
  const statements = new Set<string>(),
    speakers = new Set<string>(),
    turns = new Set<number>();
  let activity = false;
  const visibleTurns = visibleActivityTurns(doc.text, buildStage0({ content: doc.text }).turns);
  for (const t of visibleTurns.flatMap(labelledSpeech)) {
    for (const part of norm(t.text).split(/[。!?;\n]/)) {
      if (!part.includes(name)) continue;
      if (negative(part)) return false;
      if (
        !tokenized(part).has(name) ||
        (heading !== name && part.includes(heading)) ||
        people.some((p) => clean(part).includes(p))
      )
        continue;
      const context = clean(part.replaceAll(name, ''));
      if (context.length < 4 || statements.has(context)) continue;
      statements.add(context);
      turns.add(t.n);
      speakers.add(t.speaker);
      if (clientActivity.test(part.replaceAll(name, ' '))) activity = true;
    }
  }
  return activity && turns.size >= 3 && speakers.size >= 2;
}

// On first completion, only use the ingest heading and directory then available.
// On backfill, re-evaluate current visible evidence instead of copying an old tag.
export function completeOriginalClients(
  tags: GrowthTag[],
  meetings: MeetingClue[],
  scopes: Scope[],
  runs: Source[],
  policy: DeliveryPolicy,
  first = false,
): GrowthTag[] {
  if (!policy.workspace || policy.cutoff) return tags;
  const selected = new Map<string, Source | null>();
  for (const r of runs)
    if (r.workspace === policy.workspace && (first ? r.first : r.last))
      selected.set(r.meeting, selected.has(r.meeting) ? null : r);
  const occupied = new Set(tags.flatMap((t) => t.meetings));

  const extra = new Map<string, GrowthTag>();
  for (const m of meetings) {
    const r = selected.get(m.id);
    if (
      occupied.has(m.id) ||
      (!r?.summaryTitle && !r?.unchanged) ||
      !r.runId ||
      !r.title ||
      !m.ingestedAt ||
      !r.at ||
      r.at < m.ingestedAt
    )
      continue;
    const heading = norm(r.title),
      current = first ? heading : norm(m.title);
    if (!heading || veto.test(heading) || veto.test(current)) continue;
    const catalog = first ? scopes.filter((s) => s.createdAt && s.createdAt < m.ingestedAt!) : scopes;
    const resolve = classificationIdentity(catalog, policy);
    const options = catalog.filter(
      (s) => s.kind === 'client' && norm(s.name).length >= 2 && heading.includes(norm(s.name)),
    );
    if (options.length !== 1) continue;
    const [s] = options;
    if (
      s.status !== 'active' ||
      !validLeaf(s, catalog, m.id, resolve) ||
      !s.createdAt ||
      s.createdAt >= m.ingestedAt ||
      resolve('client', s.name, m.id)?.id !== s.id
    )
      continue;
    const name = norm(s.name),
      body = norm(m.text);
    if (
      catalog.some(
        (o) =>
          o.id !== s.id &&
          norm(o.name).length >= 2 &&
          ((o.kind === 'client' && current.includes(norm(o.name))) ||
            (s.parentId && o.kind === 'client' && o.parentId === s.parentId && body.includes(norm(o.name))) ||
            (norm(o.name).includes(name) && body.includes(norm(o.name)))),
      )
    )
      continue;
    const recovered = !first && r.summaryTitle && heading !== current && supported(m, r.title, s, catalog);
    if (!recovered && !registeredDialogue(m, r.title, s, policy)) continue;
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
  first = false,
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
            (first ? r.first : r.last) &&
            r.title &&
            candidates.has(r.meeting) &&
            names.some((n) => norm(r.title!).includes(n)),
        )
        .map((r) => r.meeting),
    ),
  ];
  if (!ids.length) return tags;
  const { rows } = await db.query(
    `SELECT id,CASE WHEN metadata->>'titleSource'='summary' THEN metadata->>'originalTitle' ELSE title END AS original,
 (metadata->>'titleSource' IS NULL AND metadata->>'originalTitle' IS NULL) AS unchanged,content FROM assets
 WHERE workspace_id=$1 AND id=ANY($2::text[]) AND (metadata->>'titleSource'='summary'
 OR (metadata->>'titleSource' IS NULL AND metadata->>'originalTitle' IS NULL))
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
    runs.map((r) => {
      const row = bodies.get(r.meeting);
      const checked = !!r.title && row?.original === r.title;
      return { ...r, summaryTitle: checked && !row.unchanged, unchanged: checked && !!row.unchanged };
    }),
    policy,
    first,
  );
}
