import { reviewNeighbors, type Neighbor } from './meeting-neighborhood.js';
import type { freezeStack } from '../../scripts/knowledge/meeting-stack.js';
type Choice = { id: string; kind: 'project' | 'client'; novel: false };
type Picks = Map<string, Choice[]>;
type Scoring = ReturnType<typeof freezeStack>;
type Source = Neighbor & { source: string };
type SourceMap = Map<string, Source | null>;
const key = (p: string, c: string) => JSON.stringify([p, c]);

// Compare separately inferred labels with the joint distribution observed in
// the same earlier meetings. Absence of a pair is not a negative annotation.
export function pairAudit(deny: ReadonlySet<string>) {
  const groups = new Map<string, { project: SourceMap; client: SourceMap }>();
  function observe(meeting: string, kind: Choice['kind'], rows: Source[]) {
    if (!groups.has(meeting)) groups.set(meeting, { project: new Map(), client: new Map() });
    const bySource = groups.get(meeting)![kind];
    for (const row of rows) {
      if (!row.source || row.source === meeting) continue;
      const old = bySource.get(row.source);
      if (!old && old !== null) bySource.set(row.source, row);
      else if (old?.id !== row.id) bySource.set(row.source, null);
    }
  }
  function report(grade: Scoring['score'], guarded: Scoring['guarded'], expanded: Picks) {
    const joint: Picks = new Map(),
      near: Picks = new Map(),
      overlap: Picks = new Map();
    const repeated: Picks = new Map(),
      single: Picks = new Map(),
      unseen: Picks = new Map(),
      missing: Picks = new Map();
    const combined = new Map(guarded);
    for (const [meeting, { project, client }] of groups) {
      const options = new Map<string, Choice[]>(),
        counts = new Map<string, number>();
      const rows: Neighbor[] = [];
      for (const [source, p] of project) {
        const c = client.get(source);
        if (!p || !c) continue;
        const id = key(p.id, c.id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
        options.set(id, [
          { kind: 'project', id: p.id, novel: false },
          { kind: 'client', id: c.id, novel: false },
        ]);
        rows.push({ ...p, id });
      }
      const result = reviewNeighbors(rows);
      function admit(id?: string) {
        const pair = id ? options.get(id) : undefined;
        return pair?.some((t) => deny.has(meeting + ':' + t.id)) ? undefined : pair;
      }
      const confirmed = admit(result.distinct),
        plurality = admit(result.near);
      if (confirmed) joint.set(meeting, confirmed);
      if (plurality) near.set(meeting, plurality);
      const choices = expanded.get(meeting);
      if (!choices || guarded.has(meeting)) continue;
      const a = choices.find((t) => t.kind === 'project'),
        b = choices.find((t) => t.kind === 'client');
      if (a && b) {
        const count = counts.get(key(a.id, b.id)) ?? 0;
        const bucket = !rows.length ? missing : count > 1 ? repeated : count ? single : unseen;
        bucket.set(meeting, choices);
      }
      const supported = choices.filter((t) => confirmed?.some((p) => p.kind === t.kind && p.id === t.id));
      if (supported.length) {
        overlap.set(meeting, supported);
        combined.set(meeting, supported);
      }
    }
    return {
      joint: grade(joint),
      near: grade(near),
      repeated: grade(repeated),
      single: grade(single),
      unseen: grade(unseen),
      missing: grade(missing),
      overlap: grade(overlap),
      combined: grade(combined),
    };
  }
  return { observe, report };
}
