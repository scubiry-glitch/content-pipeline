import { gather, sourceAngles } from './angleProjection.js';
import { refine, type AngleEdit } from '../storylines/angleFeedback.js';
import { scoreAngle } from '../storylines/angleScores.js';
import { exchangeTarget } from '../../../config/meetingExchange.js';
import { prepareReview, applyReview } from '../storylines/angleReview.js';
import { lastingAngles } from '../storylines/lastingAngles.js';
import { readContentModelJobOutput } from '../model/jobs.js';
import type { LLMAdapter } from '../types.js';
import { createHash } from 'node:crypto';
import { buildAngles, type Angle } from '../storylines/angles.js';
import type { loadTabs } from '../storylines/anglePreferences.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { resolveLine } from '../storylines/identity.js';
import type { KnowledgeProjection } from './projection.js';
import { trackEvidence } from './storylinePerspectives.js';
import { storylinePage } from './storylinePage.js';

export async function reviewEnabled(db: StorylineQueryClient, ws: string) {
  if (exchangeTarget()) return false;
  const { rows } = await db.query(
    "SELECT settings->'contentLibraryModelJobs'->'summary' AS policy FROM workspaces WHERE id=$1",
    [ws],
  );
  const policy = rows[0]?.policy;
  return policy?.enabled === true && Number.isSafeInteger(policy.dailyLimit) && policy.dailyLimit > 0;
}
export async function angleModel(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  requested: Set<string>,
  provider?: LLMAdapter,
  edits?: Record<string, AngleEdit>,
) {
  const { tracks, edges, families, cards } = await trackEvidence(db, ws, scope, p);
  const groups = [
    ...p.subjects.map((s) => ({
      kind: 'subject' as const,
      id: s.id,
      label: s.name,
      keys: p.lines.filter((l) => l.subjectIds.includes(s.id)).map((l) => l.key),
    })),
    ...p.topics.map((s) => ({
      kind: 'topic' as const,
      id: s.id,
      label: s.label,
      keys: p.lines.filter((l) => l.topicId === s.id).map((l) => l.key),
    })),
  ];
  const angles = buildAngles(ws, scope, tracks, edges, families, groups, requested);
  const business = lastingAngles(ws, scope, tracks, requested);
  const originals = new Map(business.map((a) => [a.id, a]));
  const scored = (items: Angle[]) =>
    items.flatMap((item) => {
      const edit = edits?.[item.id];
      const a = edit ? refine(originals.get(item.id)!, edit) : item;
      return a.matches.length ? [{ ...a, scores: scoreAngle(a, edges, a.asOf ?? 0) }] : [];
    });
  const review = prepareReview(ws, scope, business);
  const cached = review && (await readContentModelJobOutput(db, review.input, provider));
  if (review && cached !== undefined) {
    try {
      const selected = applyReview(review, cached);
      const chosen = new Set(selected.map((a) => a.id));
      const rest = business
        .filter((a) => !chosen.has(a.id))
        .map((a) => ({ ...a, setAside: a.recommended, recommended: false }));
      return {
        originals,
        angles: [...scored([...selected, ...rest]), ...angles],
        cards,
        review,
        evidence: { tracks, edges, families },
        reviewed: true,
      };
    } catch {
      // A malformed or outdated review cannot hide current evidence.
    }
  }
  return {
    originals,
    angles: [...scored(business), ...angles],
    cards,
    review,
    reviewed: false,
    evidence: { tracks, edges, families },
  };
}
export function summary({
  matches,
  asOf,
  contrastPair,
  ...a
}: Angle & { scores?: ReturnType<typeof scoreAngle> }) {
  const seen = new Set<string>();
  const examples = matches.filter((m) => !seen.has(m.key) && seen.add(m.key)).slice(0, 2);
  if (a.kind === 'business' && examples[0]) {
    const other = matches.find((m) => m.key !== examples[0].key && m.session !== examples[0].session);
    if (other) examples[1] = other;
  }
  return { ...a, facts: matches.length, examples };
}
export async function angleCatalog(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  state: Awaited<ReturnType<typeof loadTabs>>,
  current?: string,
  provider?: LLMAdapter,
) {
  const { prefs, revision } = state;
  const keys = new Set(prefs.pins.map((x) => x.id));
  const requested = new Set(keys);
  if (current) requested.add(current);
  for (const k of [...requested])
    for (const id of sourceAngles(prefs.bundles?.[k]?.sources ?? [])) requested.add(id);
  const { originals, angles, review, reviewed } = await angleModel(
    db,
    ws,
    scope,
    p,
    requested,
    provider,
    prefs.edits,
  );
  const byId = new Map(angles.map((a) => [a.id, a]));
  for (const id of requested) {
    const def = prefs.bundles?.[id];
    if (!def) continue;
    const members = gather(p, originals, def.sources);
    if (members.length)
      byId.set(id, {
        id,
        kind: 'business',
        title: def.title,
        version: id,
        matches: [],
        count: def.sources.length,
        recommended: false,
      });
  }
  const pins = prefs.pins.map((pin) => {
    const a = byId.get(pin.id);
    return a
      ? { id: pin.id, title: pin.name ?? a.title, count: a.count }
      : { id: pin.id, title: '视角不可用', unavailable: true };
  });
  const enabled = !!review && !reviewed && (await reviewEnabled(db, ws));
  const suggestions = angles.filter(
    (a) =>
      (a.recommended || a.historical || a.setAside) &&
      !keys.has(a.id) &&
      !prefs.ignored.some((i) => i.id === a.id && i.version === a.version),
  );
  const groups = angles
    .filter((a) => (a.kind === 'subject' || a.kind === 'topic') && a.count > 0)
    .map(({ id, title, count }) => ({ id, title, count }));
  const selected = current ? byId.get(current) : undefined;
  return {
    data: {
      revision,
      pins,
      groups,
      suggestions: suggestions.filter((a) => a.kind === 'business' && a.recommended).map(summary),
      setAside: suggestions.filter((a) => a.setAside).map(summary),
      history: suggestions.filter((a) => a.historical).map(summary),
      clues: suggestions.filter((a) => !!a.anchor).map((a) => summary({ ...a, recommended: false })),
      reviewed,
      reviewDisabled: !!review && !reviewed && !enabled,
      review:
        enabled && review
          ? { revision: review.input.revision, packet: JSON.parse(review.input.prompt) as unknown[] }
          : undefined,
      current: selected ? summary(selected) : undefined,
    },
    meta: p.meta(p.nodes),
  };
}
export async function anglePage(
  db: StorylineQueryClient,
  ws: string,
  p: KnowledgeProjection,
  id: string,
  q: { scopeId?: string; source?: string; q?: string; first?: string; offset: number; limit: number },
  provider?: LLMAdapter,
) {
  const { angles, cards } = await angleModel(db, ws, q.scopeId ?? null, p, new Set([id]), provider);
  const a = angles.find((x) => x.id === id);
  if (!a) return undefined;
  const found = q.first ? resolveLine(ws, p.lines, q.first, p.aliases) : undefined;
  const byKey = new Map(cards.map((c) => [c.key, c]));
  const matches = new Map<string, Angle['matches']>();
  for (const m of a.matches) {
    const rows = matches.get(m.key) ?? [];
    rows.push(m);
    matches.set(m.key, rows);
  }
  const rows = [...matches].map(([key, angleMatches]) => ({ ...byKey.get(key)!, angleMatches }));
  const page = storylinePage(rows, { ...q, first: found?.line?.key });
  const selected = found?.line ? byKey.get(found.line.key) : undefined;
  const outside =
    q.offset === 0 && selected && !page.items.some((i) => i.key === selected.key) ? selected : undefined;
  const snapshot = createHash('sha256')
    .update(
      JSON.stringify([
        a.version,
        rows.map((r) => [r.key, r.label, r.topicLabel, r.subjectNames, r.memberCount, r.lastAt]),
      ]),
    )
    .digest('hex');
  return {
    data: { ...page, angle: summary(a), snapshot, outside, resolvedKey: selected?.key },
    meta: p.meta(p.nodes),
  };
}
