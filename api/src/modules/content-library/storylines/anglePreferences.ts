import type { Bundle, Subscription } from './indexPlan.js';
import type { AngleEdit } from './angleFeedback.js';
import { z } from 'zod';
import type { StorylineQueryClient } from './repository.js';
export const angleId = z.string().regex(/^[0-9a-f]{64}$/);
export const tabAction = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['pin', 'close', 'left', 'right']), id: angleId }).strict(),
  z.object({ action: z.literal('rename'), id: angleId, name: z.string().trim().min(1).max(48) }).strict(),
  z.object({ action: z.literal('ignore'), id: angleId, version: angleId }).strict(),
]);
type Tabs = {
  bundles?: Record<string, Bundle>;
  edits?: Record<string, AngleEdit>;
  pins: { id: string; name?: string }[];
  ignored: { id: string; version: string }[];
};
export function changeTabs(prev: Tabs, action: z.infer<typeof tabAction>): Tabs {
  const pins = [...prev.pins],
    i = pins.findIndex((p) => p.id === action.id);
  const ignored = prev.ignored.filter((x) => x.id !== action.id);
  if (action.action === 'ignore' && i < 0) ignored.unshift({ id: action.id, version: action.version });
  if (action.action === 'pin' && i < 0) pins.push({ id: action.id });
  if (i >= 0) {
    if (action.action === 'close') pins.splice(i, 1);
    if (action.action === 'rename') pins[i] = { ...pins[i], name: action.name };
    const j = i + (action.action === 'left' ? -1 : action.action === 'right' ? 1 : 0);
    if (j >= 0 && j < pins.length) [pins[i], pins[j]] = [pins[j], pins[i]];
  }
  return { ...prev, pins, ignored: ignored.slice(0, 100) };
}
export async function loadTabs(db: StorylineQueryClient, ws: string, scope: string | null, actor: string) {
  const { rows } = await db.query(
    `SELECT prefs, revision FROM content_storyline_tabs
    WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid AND actor=$3`,
    [ws, scope, actor],
  );
  const prefs: Tabs = rows[0]?.prefs ?? { pins: [], ignored: [] };
  return { prefs, revision: Number(rows[0]?.revision ?? 0) };
}
export async function saveTabs(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  actor: string,
  prefs: Tabs,
  revision: number,
) {
  const { rows } = await db.query(
    `INSERT INTO content_storyline_tabs AS current_tabs(workspace_id,scope_id,actor,prefs,revision)
    VALUES($1,$2,$3,$4,1) ON CONFLICT(workspace_id,scope_id,actor) DO UPDATE
    SET prefs=excluded.prefs,revision=current_tabs.revision+1 WHERE current_tabs.revision=$5 RETURNING revision`,
    [ws, scope, actor, JSON.stringify(prefs), revision],
  );
  return rows[0]?.revision as number | undefined;
}
export async function indexChoices(db: StorylineQueryClient, ws: string, scope: string | null) {
  const map = new Map<string, boolean>();
  if (
    !(await db.query("SELECT to_regclass('content_storyline_index_choices') IS NOT NULL AS installed"))
      .rows[0]?.installed
  )
    return map;
  const { rows } = await db.query(
    `SELECT line_key,indexed FROM content_storyline_index_choices
    WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid`,
    [ws, scope],
  );
  for (const r of rows) map.set(r.line_key, r.indexed);
  return map;
}
export async function saveIndex(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  key: string,
  indexed: boolean,
  actor: string,
) {
  await db.query(
    `INSERT INTO content_storyline_index_choices(workspace_id,scope_id,line_key,indexed,actor)
     VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,scope_id,line_key) DO UPDATE
     SET indexed=excluded.indexed,actor=excluded.actor,updated_at=now()`,
    [ws, scope, key, indexed, actor],
  );
}

export async function subscribeIndex(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  id: string,
  key: string,
  create: boolean,
  definition: Subscription,
  actor: string,
) {
  await db.query(
    `INSERT INTO content_storyline_angle_index(workspace_id,scope_id,angle_id,target_key,create_line,definition,actor)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [ws, scope, id, key, create, JSON.stringify(definition), actor],
  );
  if (create) await saveIndex(db, ws, scope, key, true, actor);
}
