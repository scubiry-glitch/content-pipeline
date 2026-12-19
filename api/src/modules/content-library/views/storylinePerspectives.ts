import { indexChoices } from '../storylines/anglePreferences.js';
import { visibleStorylineEvidence } from './storylineEvidence.js';
import { sourceKey } from '../storylines/aggregation.js';
import { editorialReady } from '../storylines/editorial.js';
import { resolveLine } from '../storylines/identity.js';
import { perspectives, type Track } from '../storylines/perspectives.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { KnowledgeProjection } from './projection.js';
import { storyCards } from './storylineDetail.js';

type Lens = 'index' | 'discovery' | 'leads';
type Query = {
  scopeId?: string;
  lens?: Lens;
  basis?: 'change' | 'recurring';
  first?: string;
  offset: number;
  limit: number;
};
const idOf = (f: { kind: string; id: string }) => f.kind + ':' + f.id;

export async function indexState(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
) {
  const cards = p.lines;
  const choices = await indexChoices(db, ws, scope);
  const confirmed = new Set<string>();
  if (cards.length && (await editorialReady(db))) {
    const { rows } = await db.query(
      `SELECT line_key FROM content_storyline_confirmed_goals
   WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid AND line_key=ANY($3::text[])`,
      [ws, scope, cards.map((c) => c.key)],
    );
    for (const row of rows) confirmed.add(row.line_key);
  }

  return new Map(
    cards.map((l) => {
      const reason = confirmed.has(l.key)
        ? '已确认目标'
        : !l.key.startsWith('auto:')
          ? '正式归属'
          : l.members.some((m) => p.nodeByKey.get(sourceKey(m))?.pinned)
            ? '已固定证据'
            : '自动发现';
      return [
        l.key,
        {
          indexed: choices.get(l.key) ?? reason !== '自动发现',
          reason: choices.has(l.key) ? '人工调整' : reason,
        },
      ];
    }),
  );
}
export async function trackEvidence(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
) {
  const cards = storyCards(p);
  const byKey = new Map(p.lines.map((l) => [l.key, l]));
  const facts = new Map<string, Track['facts'][number]>();
  const { points, edges, families } = await visibleStorylineEvidence(
    db,
    ws,
    scope,
    p,
    cards.length ? p.nodes : [],
  );
  const dates = new Map(p.nodes.map(n=>[n.id,n.at]));
  for (const f of points) {
    const family = families.get(f.meetingId);
    if (!family) continue;
    facts.set(idOf(f), {
      id: idOf(f),
      meetingId: f.meetingId,
      turn: f.anchors?.find((n) => n > 0 && Number.isSafeInteger(n)),
      family,
      kind: f.kind,
      agenda: f.agenda,
      at: dates.get(f.id) ?? undefined,
      projectName: f.projectName,
      state: f.state,
      project: f.project,
      text: f.text,
    });
  }
  const tracks = cards.map((card) => {
    const line = byKey.get(card.key)!;
    const nodes = line.members.map((m) => p.nodeByKey.get(sourceKey(m))!);
    return {
      key: card.key,
      label: card.label,
      lastAt: card.lastAt,
      archived: card.status === 'archived',

      facts: nodes.flatMap((n) => {
        const kind = n.kind === 'meeting_question' ? 'question' : n.signalType;
        return kind ? (facts.get(kind + ':' + n.id) ?? []) : [];
      }),
    };
  });
  return { cards, tracks, edges: edges.filter((e) => families.has(e.meetingId)), families };
}
export async function readPerspectives(
  db: StorylineQueryClient,
  ws: string,
  p: KnowledgeProjection,
  q: Query,
  now = new Date(),
) {
  const scope = q.scopeId ?? null;
  const states = await indexState(db, ws, scope, p);
  const { cards, tracks: raw, edges, families } = await trackEvidence(db, ws, scope, p);
  const byKey = new Map(p.lines.map((l) => [l.key, l]));
  const tracks = raw.map((t) => ({ ...t, indexed: states.get(t.key)?.indexed }));
  const views = perspectives(tracks, edges, now, families);
  const all = cards.map((card) => ({ ...card, perspective: views.get(card.key)! }));
  type Row = (typeof all)[number];
  const buckets: Record<Lens, Row[]> = { index: [], discovery: [], leads: [] };
  const rank = { active: 0, stalled: 1, completed: 2, history: 3 };
  for (const item of all) {
    const v = item.perspective;
    if (v.indexed) buckets.index.push(item);
    if (v.quality === 'change' || (v.quality === 'recurring' && v.phase !== 'history'))
      buckets.discovery.push(item);
    else if (!v.indexed) buckets.leads.push(item);
  }
  const ordered = (a: Row, b: Row) =>
    rank[a.perspective.phase] - rank[b.perspective.phase] ||
    (b.perspective.lastChange ?? '').localeCompare(a.perspective.lastChange ?? '') ||
    b.memberCount - a.memberCount ||
    a.key.localeCompare(b.key);
  buckets.index.sort(ordered);
  buckets.discovery.sort(
    (a, b) =>
      Number(b.perspective.quality === 'change') - Number(a.perspective.quality === 'change') ||
      ordered(a, b),
  );
  buckets.leads.sort(ordered);
  const counts = {
    index: buckets.index.length,
    discovery: buckets.discovery.length,
    leads: buckets.leads.length,
  };
  // 先按当前可见范围计数，再筛选、分页，两个分项互斥。
  const changes = buckets.discovery.filter((row) => row.perspective.quality === 'change').length;
  const basisCounts = { change: changes, recurring: counts.discovery - changes };
  const found = q.first ? resolveLine(ws, p.lines, q.first, p.aliases) : undefined;
  const selected = all.find((c) => c.key === found?.line?.key);
  const lens =
    q.lens ??
    (q.basis ? 'discovery' : undefined) ??
    (selected
      ? selected.perspective.indexed
        ? 'index'
        : buckets.discovery.includes(selected)
          ? 'discovery'
          : 'leads'
      : counts.index
        ? 'index'
        : counts.discovery
          ? 'discovery'
          : counts.leads
            ? 'leads'
            : 'index');
  const rows =
    lens === 'discovery' && q.basis
      ? buckets.discovery.filter((row) => row.perspective.quality === q.basis)
      : buckets[lens];
  const index = selected ? rows.indexOf(selected) : -1;
  if (index > 0) rows.unshift(...rows.splice(index, 1));
  const outside = index < 0 && q.offset === 0 ? selected : undefined;
  const items = rows.slice(q.offset, q.offset + q.limit);
  const refs = [...items, ...(outside ? [outside] : [])].flatMap((item) => byKey.get(item.key)!.members);
  return {
    data: {
      items,
      total: rows.length,
      limit: q.limit,
      offset: q.offset,
      lens,
      counts,
      basisCounts,
      outside,
      resolvedKey: found?.line?.key,
      choices: found?.choices?.map((key) => ({ key, label: byKey.get(key)?.label })),
    },
    meta: p.meta(refs),
  };
}
