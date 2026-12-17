import type { StageEndpoint, StageRelation } from '../../src/modules/content-library/index.js';
import { evolutionFamilies } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { dialoguePairs, type DialogueInput } from './meeting-dialogue-paths.js';
type Data = DialogueInput & { endpoints: StageEndpoint[]; facts: StageRelation[] };
const compact = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const identity = (e: StageEndpoint) => JSON.stringify([e.entity, e.name, e.entityType]);

// Cold start. Discover names from two independent meeting analyses before
// consulting any Scope. Entity types are from the current registry, not a
// historical snapshot. The output contains only counts, never proposed tags.
export function dialogueSubjects(input: Data) {
  const { workspace } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === workspace);
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const families = evolutionFamilies(docs);
  const local = input.endpoints.filter(
    (e) =>
      e.workspaceId === workspace &&
      e.entity &&
      e.id &&
      ['company', 'organization'].includes(e.entityType) &&
      e.name?.length >= 2,
  );
  const facts = new Map(input.facts.filter((f) => f.workspaceId === workspace).map((f) => [f.id, f]));
  function pass(first: boolean) {
    const evidence = docs.flatMap((d) => {
      const records = input.records.filter(
        (r) => r.workspace === workspace && r.meeting === d.id && (first ? r.first : r.last),
      );
      if (records.length !== 1 || !d.when || !records[0].at || records[0].at < d.when) return [];
      const { analysis, at } = records[0];
      const generated = (analysis as { _generated?: { runId?: unknown } } | null)?._generated;
      if (typeof generated?.runId !== 'string' || !generated.runId) return [];
      const pairs = dialoguePairs(analysis);
      const text = d.text.replace(/<!--[\s\S]*?-->/g, ' ');
      return local.flatMap((e) => {
        if (e.meetingId !== d.id || !text.includes(e.name)) return [];
        const f = facts.get(e.id);
        if (
          !f ||
          f.meetingId !== d.id ||
          f.runId !== generated.runId ||
          f[e.side] !== e.name ||
          !f.createdAt ||
          f.createdAt < d.when ||
          f.createdAt > at ||
          !f.quote ||
          f.quote !== e.quote
        )
          return [];
        const matched = pairs.filter((p) => p.left.includes(e.name) || p.right.includes(e.name));
        if (!matched.length) return [];
        return [
          {
            d,
            at,
            key: identity(e),
            name: e.name,
            quote: compact(e.quote),
            grounded: e.quote.includes(e.name) && text.includes(e.quote),
            kinds: new Set(matched.map((p) => p.kind)),
          },
        ];
      });
    });
    type Row = (typeof evidence)[number];
    const peers = (a: Row) =>
      evidence.filter(
        (b) =>
          a.key === b.key && families.get(a.d.id) !== families.get(b.d.id) && (!first || b.at < a.d.when),
      );
    const shared = evidence.filter((a) => peers(a).length);
    const distinct = shared.filter(
      (a) => a.grounded && peers(a).some((b) => b.grounded && a.quote !== b.quote),
    );
    const multiple = shared.filter((a) => a.kinds.size >= 2);
    // Freeze first. Later titles, aliases, feedback and target references do
    // not participate in selecting either meeting or in resolving an ambiguity.
    function grade(rows: Row[]) {
      const picks = new Map(rows.map((r) => [JSON.stringify([r.d.id, r.key]), r]));
      const hits = new Map<string, number>();
      const stats = {
        meetings: new Set(rows.map((r) => r.d.id)).size,
        choices: picks.size,
        late: 0,
        lateHit: 0,
        hit: 0,
        conflict: 0,
        unknown: 0,
        unresolved: 0,
        excluded: 0,
      };
      const catalog = input.catalog.filter(
        (s) => s.workspace === workspace && s.kind === 'client' && s.status === 'active',
      );
      for (const { d, name } of picks.values()) {
        const matches = catalog.filter((s) => s.name === name);
        if (matches.length !== 1) {
          stats.unresolved++;
          continue;
        }
        const s = matches[0];
        const late = first && (!s.createdAt || s.createdAt >= d.when);
        if (late) stats.late++;
        if (input.deny.has(d.id + ':' + s.id)) {
          stats.excluded++;
          continue;
        }
        const expected = input.refs.filter(
          (r) =>
            r.kind === 'client' &&
            r.meetingId === d.id &&
            catalog.some((c) => c.id === r.scopeId) &&
            !input.deny.has(d.id + ':' + r.scopeId),
        );
        if (!expected.length) stats.unknown++;
        else if (expected.some((r) => r.scopeId === s.id)) {
          hits.set(s.id, (hits.get(s.id) ?? 0) + 1);
          stats.hit++;
          if (late) stats.lateHit++;
        } else stats.conflict++;
      }
      return { ...stats, hitScopes: hits.size, topHits: Math.max(0, ...hits.values()) };
    }
    return {
      single: grade(evidence),
      shared: grade(shared),
      distinct: grade(distinct),
      multiple: grade(multiple),
    };
  }
  return { first: pass(true), back: pass(false) };
}
