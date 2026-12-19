import { prioritize, assess } from './planQuality.js';
import type { LLMAdapter } from '../types.js';
import { sourceKey } from '../storylines/aggregation.js';
import { digest } from '../storylines/issues.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { loadTabs, saveTabs, saveIndex, subscribeIndex, changeTabs } from '../storylines/anglePreferences.js';
import {
  checkPlan,
  type PlanSource,
  type Bundle,
  type PlanItem,
  type Operation,
} from '../storylines/indexPlan.js';
import { loadBaseProjection } from './projection.js';
import { angleModel } from './storylineAngles.js';
import { bindings, gather, sourceAngles, projectMembers, withIndexedAngles } from './angleProjection.js';
import { remember } from './bundle.js';
import { indexState } from './storylinePerspectives.js';
import { storyCards } from './storylineDetail.js';
import { readDecisions } from '../storylines/editorial.js';

export type PlanContext = { ws: string; scope: string | null; actor: string; admin: boolean };
export async function planCatalog(db: StorylineQueryClient, ctx: PlanContext, provider?: LLMAdapter) {
  const { ws, scope, actor, admin } = ctx;
  const p = await loadBaseProjection(db, ws, scope);
  const state = await loadTabs(db, ws, scope, actor);
  const links = await bindings(db, ws, scope);
  const decisions = await readDecisions(db, ws, scope);
  const blocked = (key: string) => decisions.filter((d) => !d.included && d.key === key).map(sourceKey);
  const requested = new Set([
    ...state.prefs.pins.flatMap((x) => [x.id, ...sourceAngles(state.prefs.bundles?.[x.id]?.sources ?? [])]),
    ...(links ?? []).flatMap((l) => (l.definition.sources ? sourceAngles(l.definition.sources) : [l.id])),
  ]);
  const {
    angles,
    originals,
    evidence: trackData,
  } = await angleModel(db, ws, scope, p, requested, provider, state.prefs.edits);
  const directory = await withIndexedAngles(db, ws, scope, p, links, originals);
  const indexes = await indexState(db, ws, scope, directory);
  const entries: { info: PlanItem; sources: PlanSource[]; keys: string[] }[] = [];
  function add(info: Omit<PlanItem, 'count' | 'id' | 'example' | 'last'>, sources: PlanSource[]) {
    const members = gather(p, originals, sources);
    if (!members.length) return;
    const keys = members.map(sourceKey).sort();
    const ordered = keys
      .map((k) => p.nodeByKey.get(k)!)
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
    const n = ordered[0],
      first = ordered.at(-1)!;
    entries.push({
      info: {
        ...info,
        id: entries.length + 1,
        count: keys.length,
        last: n.at?.slice(0, 10),
        example: n.title.slice(0, 80),
        earlier:
          first.title !== n.title
            ? [first.at?.slice(0, 10), first.title.slice(0, 60)].filter(Boolean).join(' ')
            : undefined,
      },
      sources,
      keys,
    });
  }
  for (const a of angles.filter((a) => a.kind === 'business').sort((a, b) => a.id.localeCompare(b.id))) {
    if (!a.recommended && !a.historical && !a.setAside && !state.prefs.pins.some((x) => x.id === a.id))
      continue;
    if (state.prefs.ignored.some((i) => i.id === a.id && i.version === a.version)) continue;
    const keep = new Set(a.matches.map((m) => m.from));
    const excluded = [
      ...new Set([
        ...(state.prefs.edits?.[a.id]?.excluded ?? []),
        ...originals.get(a.id)!.matches.flatMap((m) => (m.from && !keep.has(m.from) ? [m.from] : [])),
      ]),
    ].sort();
    add({ kind: 'angle', key: a.id, title: a.title, indexed: false }, [
      { kind: 'angle', key: a.id, excluded },
    ]);
  }
  for (const pin of state.prefs.pins) {
    const def = state.prefs.bundles?.[pin.id];
    if (def) add({ kind: 'angle', key: pin.id, title: pin.name ?? def.title, indexed: false }, def.sources);
  }
  for (const card of storyCards(directory).sort((a, b) => a.key.localeCompare(b.key))) {
    if (card.status === 'archived') continue;
    const key = card.key;
    const sources: PlanSource[] = p.lines.some((l) => l.key === key) ? [{ kind: 'line', key }] : [];
    for (const l of links ?? []) {
      if (l.key !== key) continue;
      const inherited: PlanSource[] = l.definition.sources ?? [
        { kind: 'angle', key: l.id, excluded: l.definition.excluded },
      ];
      for (const ref of inherited)
        sources.push({ ...ref, blocked: [...new Set([...(ref.blocked ?? []), ...blocked(key)])] });
    }
    add(
      {
        kind: 'line',
        key,
        title: card.label,
        indexed: !!indexes.get(key)?.indexed,
        subject: card.subjectNames[0],
        group: card.conceptGroup ?? undefined,
      },
      sources,
    );
  }
  // Count actual shared members, never assume that equal titles or meeting IDs imply a common fact.
  const owners = new Map<string, number[]>();
  for (const e of entries)
    if (e.info.indexed)
      for (const k of e.keys) {
        const ids = owners.get(k) ?? [];
        ids.push(e.info.id);
        owners.set(k, ids);
      }
  for (const e of entries) {
    const counts = new Map<number, number>();
    for (const k of e.keys)
      for (const id of owners.get(k) ?? []) if (id !== e.info.id) counts.set(id, (counts.get(id) ?? 0) + 1);
    if (counts.size)
      e.info.sharedWith = [...counts]
        .map(([id, count]) => ({ id, count }))
        .sort((a, b) => b.count - a.count || a.id - b.id)
        .slice(0, 5);
  }
  const projects = prioritize(entries, trackData);
  const evidence = p.nodes
    .map((n) => [sourceKey(n), n.title, n.at, n.meetingId])
    .sort((a, b) => a[0]!.localeCompare(b[0]!));
  const revision = digest([
    ws,
    scope,
    actor,
    admin,
    state.revision,
    entries,
    links,
    decisions,
    evidence,
    [...projects],
  ]);
  return {
    ctx,
    p,
    originals,
    projects,
    entries,
    items: entries.map((e) => e.info),
    revision,
    links,
    state,
    blocked,
    meta: p.meta(p.nodes),
  };
}
type Catalog = Awaited<ReturnType<typeof planCatalog>>;
export function previewPlan(c: Catalog, ops: Operation[], selected: number[] = []) {
  const { ctx, entries, items, revision, links, p, originals } = c;
  if (!checkPlan(items, ops, selected)) return;
  const { ws, scope, actor } = ctx;
  const basis = (e: Catalog['entries'][number]) => ({
    keys: e.keys,
    projects: c.projects.get(e.info.id) ?? [],
  });
  const indexed = entries.filter((e) => e.info.indexed).map(basis);
  const rows = [];
  const used = new Set<string>();
  const pins = new Set(c.state.prefs.pins.map((i) => i.id));
  for (const op of ops) {
    const inputs = op.sources.map((i) => entries[i - 1]);
    const title =
      'title' in op
        ? op.title
        : op.mode === 'merge'
          ? items[op.target - 1].title
          : inputs.map((x) => x.info.title).join('、');
    const sources = inputs
      .flatMap((i) => i.sources)
      .map((src) => (op.mode === 'split' ? { ...src, filters: [...(src.filters ?? []), op.terms] } : src));
    const normalized = sources.map((s) => ({
      kind: s.kind,
      key: s.key,
      excluded: s.excluded?.length ? s.excluded : undefined,
      blocked: s.blocked?.length ? s.blocked : undefined,
      filters: s.filters,
    }));
    const refs = [...new Map(normalized.map((s) => [digest(s), s])).entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    if (refs.length > 200) return;
    const definition: Bundle = {
      title,
      question: '',
      excluded: [],
      sources: refs.map(([, s]) => s),
      group: 'group' in op ? op.group : undefined,
    };
    const id = digest(['bundle-v1', ws, scope, definition.sources]);
    const target = op.mode === 'merge' ? entries[op.target - 1] : undefined;
    const key = target?.info.key ?? 'curated:' + id;
    const shared = ['create', 'split', 'merge'].includes(op.mode);
    if (shared && (!links || links.some((l) => l.key === key && l.id === id) || used.has(key))) return;
    if (shared) used.add(key);
    if (op.mode === 'pin') {
      if (pins.has(id)) return;
      pins.add(id);
    }
    const unique = new Set(inputs.flatMap((i) => i.keys));
    const blocked = new Set(target ? c.blocked(key) : []);
    const candidates = gather(p, originals, definition.sources);
    const retained = candidates.filter((m) => !blocked.has(sourceKey(m)));
    if (!retained.length || (op.mode === 'split' && retained.length >= unique.size)) return;
    const combined: Bundle = target
      ? {
          ...definition,
          sources: [
            ...target.sources,
            ...definition.sources.map((s) => ({
              ...s,
              blocked: [...new Set([...(s.blocked ?? []), ...blocked])],
            })),
          ],
        }
      : definition;
    const all = target ? gather(p, originals, combined.sources) : retained;
    const trial = digest(['preview', revision, op]);
    remember(ws, scope, actor, trial, combined);
    const card = storyCards(projectMembers(ws, p, trial, title, all))[0];
    const before = target?.keys.length ?? 0;
    rows.push({
      id,
      key,
      definition,
      card,
      total: all.length,
      before,
      added: all.length - before,
      warnings: assess(op.mode, inputs.map(basis), target && basis(target), all.length - before, indexed),
      duplicates:
        inputs.reduce((n, i) => n + i.keys.length, 0) - unique.size + retained.length - (all.length - before),
      blocked: candidates.length - retained.length,
      filtered: unique.size - candidates.length,
    });
  }
  const check = digest([revision, ops, rows.map((r) => [r.id, r.key, r.total])]);
  const data = { revision, operations: ops, check, rows: rows.map(({ id, key, definition, ...row }) => row) };
  return { data, rows };
}

export async function applyPlan(
  db: StorylineQueryClient,
  c: Catalog,
  ops: Operation[],
  plan: NonNullable<ReturnType<typeof previewPlan>>,
) {
  const { actor, scope, ws } = c.ctx;
  let prefs = c.state.prefs;
  const results = [];
  for (const [i, op] of ops.entries()) {
    const { id, key, definition } = plan.rows[i];
    if (op.mode === 'pin') {
      prefs = changeTabs(
        { ...prefs, bundles: { ...prefs.bundles, [id]: definition } },
        { id, action: 'pin' },
      );
      results.push({ id });
    } else if (op.mode === 'archive') {
      for (const src of op.sources) await saveIndex(db, ws, scope, c.items[src - 1].key, false, actor);
      results.push({ archived: op.sources.length });
    } else if (op.mode === 'keep') results.push({ kept: true });
    else {
      await subscribeIndex(db, ws, scope, id, key, op.mode !== 'merge', definition, actor);
      results.push({ key });
    }
  }
  if (prefs !== c.state.prefs && !(await saveTabs(db, ws, scope, actor, prefs, c.state.revision)))
    throw Object.assign(new Error('stale'), { code: '40001' });
  return results;
}
