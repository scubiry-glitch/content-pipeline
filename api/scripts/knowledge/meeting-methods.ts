import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';

type Feedback = { meetingId: string; scopeId: string; kind: string; confirmed?: boolean; boundAt: string };
type Entry = BusinessMeeting & { workspace: string };
type Encoder = (texts: string[]) => Promise<number[][][]>;
const norm = (t: string) => t.normalize('NFKC').trim().toLowerCase();
function cosine(x: number[], y: number[]) {
  if (!x.length || x.length !== y.length) return 0;
  return x.reduce((acc, v, i) => acc + v * y[i], 0);
}
const modes = ['directory', 'related', 'learned', 'fused', 'consensus'] as const;
type Mode = (typeof modes)[number];

// A retrieval experiment. The ranked list is never passed into automatic grouping.
// Evaluation references enter scoring only after the cohort has been isolated.
export async function compareMethods(
  ws: string,
  input: Entry[],
  catalog: BusinessScope[],
  refs: Feedback[],
  deny: ReadonlySet<string>,
  holdout: string[],
  encode: Encoder,
  protectedNames: string[] = [],
  excluded: string[] = holdout,
) {
  const docs = input.filter((d) => ws && d.workspace === ws).sort((a, b) => a.id.localeCompare(b.id));
  const family = (d: Entry) => d.family || d.id;
  const mask = new Set([...excluded, ...holdout]);
  const held = new Set(docs.filter((d) => mask.has(d.id)).map(family));
  const labels = (['project', 'client'] as const)
    .flatMap((k) => spokenDirectory(catalog, protectedNames, k).parties)
    .filter((t) => t.s.status === 'active');
  const material = docs.map((d) => {
    const actions = d.nodes.flatMap((n) =>
      n.sourceText && ['mn.commitment', 'mn.decision'].includes(n.kind) ? [norm(n.sourceText)] : [],
    );
    const objective = d.goals.map(norm);
    const body = norm(d.text);
    const sentences = [
      ...new Set(
        body
          .split(/[。!?;\n]/)
          .map(norm)
          .filter((s) => s.length >= 6),
      ),
    ];
    const named = new Map(
      labels.flatMap(({ s, locate }) => {
        const title = !!locate(norm(d.title)),
          focus = objective.some(locate),
          task = actions.some(locate);
        const seen = !!locate(body);
        if (!title && !focus && !seen && !task) return [];
        const explicit =
          seen &&
          (task || focus) &&
          ![...actions, ...objective].some((t) => locate(t) && /不参与|无关|不涉及|仅提及|举例|备选/.test(t));
        const matches = seen ? sentences.filter((line) => locate(line)) : [];
        const canonical = matches.filter((line) => line.includes(norm(s.name))).length;
        const prominence = Math.log2(1 + matches.length) + Math.log2(1 + canonical) / 2;
        return [
          [
            s.id,
            {
              explicit,
              prominence,
              weight: Number(title) * 3 + Number(focus) * 2 + Number(task) * 2 + Number(seen),
            },
          ] as const,
        ];
      }),
    );
    const text = [...objective.map((t) => t.slice(0, 80)), ...actions.slice(0, 5).map((t) => t.slice(0, 50))]
      .filter(Boolean)
      .join('。');
    return { d, named, print: body.replace(/\s/g, ''), text: text || body.slice(0, 240) };
  });
  const vectors = await encode([
    ...material.map((t) => t.text),
    ...labels.map(({ s }) => [s.name, ...(s.aliases ?? []), s.description ?? ''].join(' ')),
  ]);
  if (vectors.length !== material.length + labels.length) throw Error('method input mismatch');
  const histories = material.map(
    ({ d }) =>
      new Set(
        refs
          .filter(
            (r) =>
              r.meetingId === d.id &&
              r.confirmed &&
              r.boundAt &&
              !held.has(family(d)) &&
              !deny.has(d.id + ':' + r.scopeId),
          )
          .map((r) => r.scopeId),
      ),
  );
  const rank = (backfill: boolean) =>
    material.map(({ d, named, print }, i) => {
      const query = vectors[i][0] ?? [];
      const prior = material
        .flatMap((p, j) => {
          if (
            !p.print ||
            !p.d.when ||
            (!backfill && p.d.when >= d.when) ||
            family(p.d) === family(d) ||
            p.print === print
          )
            return [];
          const score = cosine(query, vectors[j][0] ?? []);
          return [
            {
              ...p,
              score,
              labels: new Set(
                (backfill ? [] : [...histories[j]]).filter((s) =>
                  refs.some(
                    (r) =>
                      r.scopeId === s &&
                      r.meetingId === p.d.id &&
                      r.confirmed &&
                      r.boundAt &&
                      r.boundAt < d.when,
                  ),
                ),
              ),
            },
          ];
        })
        .sort((a, b) => b.score - a.score);
      const available = labels.flatMap(({ s }, j) => {
        if (!d.when || !print || !query.length || deny.has(d.id + ':' + s.id)) return [];
        const semantic = cosine(query, vectors[material.length + j][0] ?? []);
        const local = named.get(s.id);
        const direct = semantic + 0.04 * (local?.weight ?? 0);
        const eligible = prior.filter((p) => !deny.has(p.d.id + ':' + s.id));
        const nearest = eligible.find((p) => p.named.get(s.id)?.explicit);
        const verified = eligible.find((p) => p.labels.has(s.id));
        // Each path contributes at most its nearest distinct source. No vote for duplicates.
        const related = direct + Math.max(0, (nearest?.score ?? 0) - 0.6);
        const learned = related + Math.max(0, (verified?.score ?? 0) - 0.6);
        const represented = new Set<string>();
        const independent = eligible.filter(
          (p) => !represented.has(family(p.d)) && represented.add(family(p.d)),
        );
        const frequency = independent.filter((p) => p.named.has(s.id)).length;
        const idf = Math.log((independent.length + 2) / (frequency + 1));
        const focus = (local?.prominence ?? 0) * Math.sqrt(idf);
        // Fuse ranks rather than adding incommensurable cosine and mention scores.
        // In the history view, compare the best matching independent examples
        // to the background similarity for this query.
        const background = independent[Math.floor(independent.length / 2)]?.score ?? 0;
        const neighbors = independent
          .filter((p) => p.labels.has(s.id) || p.named.get(s.id)?.explicit)
          .slice(0, 2);
        const contextual = neighbors.reduce((sum, p) => sum + Math.max(0, p.score - background), 0);
        return [
          {
            s,
            directory: direct,
            related,
            learned,
            contextual,
            focus,
            fused: 0,
            consensus: 0,
            history: (verified?.score ?? 0) > 0.6,
          },
        ];
      });
      for (const t of available) {
        const rivals = available.filter((o) => o.s.kind === t.s.kind);
        let wins = 0;
        for (const key of ['directory', 'focus', 'contextual'] as const) {
          if (t[key] <= 0) continue;
          const rank = 1 + rivals.filter((o) => o[key] > t[key]).length;
          const ties = rivals.filter((o) => o[key] === t[key]).length;
          if (rank === 1 && ties === 1) wins++;
          t.fused += 1 / (rank + (ties - 1) / 2);
        }
        if (wins >= 2) t.consensus = t.fused;
      }
      return { d, available };
    });
  const queries = rank(false);
  function evaluate(mode: Mode, sample: typeof queries) {
    const top1 = new Set<string>(),
      top3 = new Set<string>(),
      known = new Set<string>();
    function score(kind: BusinessScope['kind']) {
      const stats = { total: 0, offered: 0, hit: 0, top3: 0, different: 0, noReference: 0, fromHistory: 0 };
      for (const { d, available } of sample) {
        const actual = refs
          .filter((r) => r.meetingId === d.id && r.kind === kind && !deny.has(d.id + ':' + r.scopeId))
          .map((r) => r.scopeId);
        if (actual.length) {
          stats.total++;
          known.add(d.id);
        }
        const sorted = available
          .filter((t) => t.s.kind === kind)
          .sort((a, b) => b[mode] - a[mode] || a.s.id.localeCompare(b.s.id));
        const first = sorted[0];
        if (!first || first[mode] <= 0) continue;
        stats.offered++;
        if ((mode === 'learned' || mode === 'fused') && first.history) stats.fromHistory++;
        if (!actual.length) {
          stats.noReference++;
          continue;
        }
        if (first[mode] !== sorted[1]?.[mode] && actual.includes(first.s.id)) {
          stats.hit++;
          top1.add(d.id);
        } else stats.different++;
        if (
          sorted
            .slice(0, 3)
            .some((t) => t[mode] > 0 && actual.includes(t.s.id) && t[mode] !== sorted[3]?.[mode])
        ) {
          stats.top3++;
          top3.add(d.id);
        }
      }
      return stats;
    }
    const project = score('project'),
      client = score('client');
    return {
      project,
      client,
      records: sample.length,
      known: known.size,
      anyFirst: top1.size,
      anyThree: top3.size,
    };
  }
  const evaluateAll = (sample: typeof queries) => ({
    directory: evaluate(modes[0], sample),
    related: evaluate(modes[1], sample),
    learned: evaluate(modes[2], sample),
    fused: evaluate(modes[3], sample),
    consensus: evaluate(modes[4], sample),
  });
  const cold = rank(true);
  return {
    all: evaluateAll(queries),
    backfill: evaluateAll(cold),
    backfillHoldout: evaluateAll(cold.filter((t) => holdout.includes(t.d.id))),
    holdout: evaluateAll(queries.filter((t) => holdout.includes(t.d.id))),
  };
}
