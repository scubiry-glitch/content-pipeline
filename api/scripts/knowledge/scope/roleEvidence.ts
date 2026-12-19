import {
  prepareSources,
  projectProfileEvidence,
  type History,
  type LiveEvidence,
} from '../../../src/modules/meeting-notes/review/profileEvidence.js';
import { sourceActions, type WorkInput } from '../../../src/modules/meeting-notes/scope/stageWork.js';
import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';

type Binding = Omit<LiveEvidence, 'evidence'> & {
  workspace: string;
  at: string | null;
  status: string;
  personId: string;
  evidence?: LiveEvidence['evidence'];
};
export type Roster = {
  people: { workspace: string; id: string; at: string | null; history: History | null }[];
  bindings: Binding[];
};
export type RoleInput = WorkInput &
  Roster & {
    finished: ReadonlyMap<string, string>;
    anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  };
type Link = { meeting: string; scope: string; origin: string; key?: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Three counterfactuals for offline evaluation. Even an employer in a quote may be a
// reference or a rejected alternative. None of these links authorizes inheritance.
export function roleEvidence(input: RoleInput, first: boolean) {
  const { workspace } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const family = meetingFamilies(docs, new Map(docs.map((d) => [d.id, d.family ?? d.id])));
  const bindings = input.bindings.filter(
    (b) => b.workspace === workspace && byId.has(b.meetingId) && b.status === 'confirmed',
  );
  const sources = prepareSources(
    docs.map((d) => ({
      id: d.id,
      title: d.title,
      date: null,
      content: d.text,
      bindings: bindings.filter((b) => b.meetingId === d.id),
    })),
  );
  const catalog = input.catalog.filter((s) => s.workspace === workspace && s.kind === 'client');
  const rows = {
    presence: new Map<string, Link>(),
    assigned: new Map<string, Link>(),
    named: new Map<string, Link>(),
  };
  const blocked = { presence: new Set<string>(), assigned: new Set<string>(), named: new Set<string>() };
  const attended = new Set<string>(),
    affiliated = new Set<string>();
  const actions = new Map<string, ReturnType<typeof sourceActions>>();
  for (const d of docs) {
    const facts = sourceActions(d).filter((f) => f.kind === 'mn.commitment' && f.actor);
    if (!facts.length) continue;
    const locate = sourceLocator(d.text);
    const at = input.finished.get(d.id);
    actions.set(
      d.id,
      facts.filter((f) =>
        input.anchors.some(
          (a) =>
            a.workspace === workspace &&
            a.meeting === d.id &&
            a.key === f.key &&
            (!first || (at && a.at && a.at <= at)) &&
            locate(f.quote, a.turns),
        ),
      ),
    );
  }
  for (const person of input.people) {
    if (person.workspace !== workspace) continue;
    const entries = bindings.filter((b) => b.personId === person.id);
    const live = entries.filter((b): b is Binding & LiveEvidence => Array.isArray(b.evidence?.facts));
    const verified = (rows: typeof live) =>
      projectProfileEvidence(person.id, person.history, rows, sources, false).facts.filter(
        (f) => f.state === 'verified' && f.field === '单位',
      );
    const current = first ? undefined : verified(live);
    for (const b of entries) {
      const d = byId.get(b.meetingId)!;
      const at = input.finished.get(d.id);
      const timely = (time: string | null) => !first || !!(at && time && time <= at);
      if (first && (!d.when || !at || d.when > at || !timely(b.at))) continue;
      attended.add(d.id);
      if (!timely(person.at)) continue;
      const facts = current ?? verified(live.filter((row) => timely(row.at)));
      const prior = facts.flatMap((f) =>
        f.sources.flatMap((s) => {
          const origin = byId.get(s.meetingId);
          if (
            !origin ||
            !s.excerpts.some((e) => e.text.includes(f.value)) ||
            !entries.some((e) => e.meetingId === s.meetingId && timely(e.at))
          )
            return [];
          if (first && (!origin.when || origin.when > d.when)) return [];
          return [{ name: f.value, origin }];
        }),
      );
      if (new Set(prior.map((p) => norm(p.name))).size !== 1) continue;
      const distinct = prior.filter(
        (p) => family.get(d.id) !== family.get(p.origin.id) && (!first || p.origin.when < d.when),
      );
      if (!distinct.length) continue;
      affiliated.add(d.id);
      const name = norm(distinct[0].name);
      const matches = catalog.filter((s) => [s.name, ...(s.aliases ?? [])].some((n) => norm(n) === name));
      const s = matches[0];
      if (!name || matches.length !== 1 || s.status !== 'active' || norm(s.name) !== name) continue;
      if (first && (!s.createdAt || s.createdAt >= d.when)) continue;
      const origin = distinct.find((p) => !input.deny.has(p.origin.id + ':' + s.id))?.origin.id;
      const id = d.id + ':' + s.id;
      function record(arm: keyof typeof rows, key?: string) {
        if (!origin || input.deny.has(id)) {
          if (!rows[arm].has(id)) blocked[arm].add(id);
          return;
        }
        blocked[arm].delete(id);
        if (!rows[arm].has(id))
          rows[arm].set(id, { meeting: d.id, scope: s.id, origin, ...(key ? { key } : {}) });
      }
      record('presence');
      for (const f of actions.get(d.id) ?? []) {
        if (f.actor !== person.id) continue;
        record('assigned', f.key);
        if (norm(f.quote).includes(name)) record('named', f.key);
      }
    }
  }
  return {
    attended: attended.size,
    affiliated: affiliated.size,
    presence: [...rows.presence.values()],
    assigned: [...rows.assigned.values()],
    named: [...rows.named.values()],
    vetoed: { presence: blocked.presence.size, assigned: blocked.assigned.size, named: blocked.named.size },
  };
}
