import type { KnowledgeProjection } from './projection.js';
import type { Bundle } from '../storylines/indexPlan.js';
import { digest } from '../storylines/issues.js';
import { lastingAngles } from '../storylines/lastingAngles.js';
import { gather, sourceAngles, projectMembers } from './angleProjection.js';
import { trackEvidence } from './storylinePerspectives.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { loadTabs } from '../storylines/anglePreferences.js';
import { storyCards } from './storylineDetail.js';
import { storylinePage } from './storylinePage.js';

const trials = new Map<string, { until: number; definition: Bundle }>();
export function remember(ws: string, scope: string | null, actor: string, id: string, definition: Bundle) {
  const k = digest([ws, scope, actor, id]);
  for (const [key, v] of trials) if (v.until < Date.now()) trials.delete(key);
  if (trials.size >= 512) trials.delete(trials.keys().next().value!);
  trials.set(k, { until: Date.now() + 900000, definition });
}
export async function bundleProjection(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  id: string,
  actor: string,
) {
  const trial = trials.get(digest([ws, scope, actor, id]));
  const def =
    trial && trial.until > Date.now()
      ? trial.definition
      : (await loadTabs(db, ws, scope, actor)).prefs.bundles?.[id];
  if (!def) return;
  const ids = new Set(sourceAngles(def.sources));
  const raw = ids.size ? lastingAngles(ws, scope, (await trackEvidence(db, ws, scope, p)).tracks, ids) : [];
  const members = gather(p, new Map(raw.map((a) => [a.id, a])), def.sources);
  if (!members.length) return;
  return projectMembers(ws, p, id, def.title, members);
}
export async function bundlePage(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  id: string,
  actor: string,
  q: { limit: number; offset: number; first?: string; q?: string },
) {
  const v = await bundleProjection(db, ws, scope, p, id, actor);
  if (!v) return;
  const card = storyCards(v)[0],
    snapshot = digest([id, card.label, v.lines[0].members]);
  return {
    data: {
      ...storylinePage([card], q),
      snapshot,
      angle: {
        id,
        kind: 'bundle',
        title: card.label,
        version: snapshot,
        count: 1,
        examples: [],
        facts: card.memberCount,
      },
      resolvedKey: q.first ? card.key : undefined,
    },
    meta: p.meta(v.lines[0].members),
  };
}
