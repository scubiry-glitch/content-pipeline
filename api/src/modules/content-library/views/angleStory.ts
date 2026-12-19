import { exchangeTarget } from '../../../config/meetingExchange.js';
import type { LLMAdapter } from '../types.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { KnowledgeProjection } from './projection.js';
import { loadTabs } from '../storylines/anglePreferences.js';
import { packetFor } from '../storylines/angleFeedback.js';
import { digest } from '../storylines/issues.js';
import { angleModel, summary } from './storylineAngles.js';
import { storyCards } from './storylineDetail.js';
import { storylinePage } from './storylinePage.js';
import { sourceKey } from '../storylines/aggregation.js';
import { readDecisions } from '../storylines/editorial.js';
import { bindings, virtualProjection, withIndexedAngles } from './angleProjection.js';
import { indexState } from './storylinePerspectives.js';

export async function angleStory(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  id: string,
  actor: string,
  provider?: LLMAdapter,
) {
  const state = await loadTabs(db, ws, scope, actor);
  const { angles, originals } = await angleModel(
    db,
    ws,
    scope,
    p,
    new Set([id]),
    provider,
    state.prefs.edits,
  );
  const raw = originals.get(id),
    angle = angles.find((a) => a.id === id && a.kind === 'business');
  if (!raw || !angle) return;
  const projection = virtualProjection(ws, p, angle);
  const line = projection.lines[0];
  if (!line.memberCount || line.memberCount !== angle.matches.length) return;
  return { state, raw, angle, projection, line };
}
export type AngleStory = NonNullable<Awaited<ReturnType<typeof angleStory>>>;
export async function controls(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  story: AngleStory,
  actor: string,
  admin: boolean,
) {
  const { state, raw, angle } = story;
  const links = admin ? await bindings(db, ws, scope) : undefined;
  const existing = links?.filter((b) => b.id === angle.id) ?? [];
  const directory = links?.length ? await withIndexedAngles(db, ws, scope, p, links) : p;
  const indexed = links ? await indexState(db, ws, scope, directory) : undefined;
  const blocked = links ? (await readDecisions(db, ws, scope)).filter((d) => !d.included) : [];
  const desired = story.line.members.map(sourceKey);
  const selected = new Set(angle.matches.map((m) => m.key));
  const targets = directory.lines
    .filter(
      (l) =>
        l.status !== 'archived' && indexed?.get(l.key)?.indexed && !existing.some((b) => b.key === l.key),
    )
    .map((l) => {
      const skip = new Set(l.members.map(sourceKey));
      for (const d of blocked) if (d.key === l.key) skip.add(sourceKey(d));
      return {
        key: l.key,
        label: l.label,
        related: selected.has(l.key),
        count: l.memberCount,
        added: desired.filter((k) => !skip.has(k)).length,
      };
    })
    .sort((a, b) => Number(b.related) - Number(a.related) || a.key.localeCompare(b.key));
  const revision = digest([
    actor,
    ws,
    scope,
    angle.id,
    raw.version,
    angle.version,
    state.revision,
    targets,
    existing.map((e) => e.key),
  ]);
  return {
    revision,
    targets,
    canIndex: !!links,
    created: existing.find((b) => b.create)?.key,
    edited: !!state.prefs.edits?.[angle.id],
    enabled: raw.matches.length <= 60 && !exchangeTarget(),
    facts: packetFor(raw, angle).map((f, i) => ({
      ...f,
      ...(raw.matches[i]?.citation ? { citation: raw.matches[i].citation } : {}),
    })),
  };
}
export async function storyPage(
  db: StorylineQueryClient,
  ws: string,
  p: KnowledgeProjection,
  id: string,
  q: { scopeId?: string; limit: number; offset: number; q?: string; first?: string },
  actor: string,
  admin: boolean,
  provider?: LLMAdapter,
) {
  const scope = q.scopeId ?? null;
  const story = await angleStory(db, ws, scope, p, id, actor, provider);
  if (!story) return;
  const { angle, projection, line } = story;
  const workbench = await controls(db, ws, scope, p, story, actor, admin);
  const card = { ...storyCards(projection)[0], angleMatches: angle.matches };
  const page = storylinePage([card], q);
  return {
    data: {
      ...page,
      angle: summary(angle),
      workbench,
      snapshot: workbench.revision,
      resolvedKey: q.first ? line.key : undefined,
    },
    meta: p.meta(line.members),
  };
}
