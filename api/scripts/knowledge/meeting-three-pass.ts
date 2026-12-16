import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';

type Doc = BusinessMeeting & { workspace: string };
type Ref = { meetingId: string; scopeId: string; kind: string };
type Encode = (texts: string[]) => Promise<number[][][]>;
const norm = (t: string) => t.normalize('NFKC').toLowerCase().trim();

export function intersect(passes: string[][], wider = passes, deep = passes) {
  if (passes.length !== 3) throw Error('expected three views');
  const lists = passes.map((pass) => [...new Set(pass)].slice(0, 3));
  const pool = [...new Set(lists.flat())];
  const tops = lists.flatMap((l) => l.slice(0, 1));
  const majority = pool.filter((s) => tops.filter((t) => t === s).length >= 2);
  const unanimous = majority.filter((s) => tops.length === 3 && tops.every((t) => t === s));
  const split = unanimous.length ? [] : majority;
  const shared = pool.filter((s) => lists.every((l) => l.includes(s)));
  const commonOnly = !majority.length && shared.length === 1 ? shared : [];
  return {
    objective: lists[0].slice(0, 1),
    execution: lists[1].slice(0, 1),
    raw: lists[2].slice(0, 1),
    supportedRaw: lists[2].slice(0, 1).filter((id) => lists[0].includes(id) || lists[1].includes(id)),
    doubleRaw: lists[2].slice(0, 1).filter((id) => lists[0].includes(id) && lists[1].includes(id)),
    overruled: majority.filter((id) => lists[2].length && lists[2][0] !== id),
    displaced: lists[2].slice(0, 1).filter((id) => majority.length && majority[0] !== id),
    unanimous,
    split,
    majority,
    commonOnly,
    combined: [...majority, ...commonOnly],
    pool,
    five: [...new Set(wider.flatMap((t) => t.slice(0, 5)))],
    eight: [...new Set(deep.flatMap((t) => t.slice(0, 8)))],
  };
}
type Vote = ReturnType<typeof intersect>;
type Rule = keyof Vote;

function views(d: Doc) {
  const heading = norm(d.title);
  const target = [heading, ...d.goals.map(norm)].filter(Boolean);
  const actions = d.nodes.flatMap((n) =>
    n.key && n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind) ? [norm(n.sourceText)] : [],
  );
  const utterances = buildStage0({ content: d.text.replace(/<!--[\s\S]*?-->/g, '') }).turns.flatMap((t) =>
    norm(t.text)
      .split(/[。!?;\n]/)
      .map(norm)
      .filter((s) => s && s !== heading),
  );
  return [target, actions, utterances].map((lines) => [...new Set(lines)].filter(Boolean));
}

// Each pass sees only one stream and the same directory. The encoder batches
// independent inputs, never concatenates different views or prior choices.
export async function comparePasses(
  ws: string,
  input: Doc[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  refs: Ref[],
  holdout: string[],
  encode: Encode,
) {
  const docs = input.filter((d) => ws && d.workspace === ws);
  const labels = (['project', 'client'] as const)
    .flatMap((k) => spokenDirectory(catalog, protectedNames, k).parties)
    .filter((t) => t.s.status === 'active');
  const contents = docs.map(views);
  const texts = [
    ...labels.map(({ s }) => [s.name, ...(s.aliases ?? []), s.description ?? ''].join(' ')),
    ...contents.flatMap((rows) => rows.map((sentences) => sentences.join('。'))),
  ];
  const vectors = await encode(texts);
  if (texts.length !== vectors.length) throw Error('three-pass input mismatch');
  const decisions = docs.map((d, i) => {
    function rank(kind: BusinessScope['kind']) {
      const rankings = contents[i].map((lines, v) => {
        const parts = vectors[labels.length + 3 * i + v];
        if (!lines.length || !parts.length) return [];
        const sorted = labels
          .flatMap(({ s, locate }, j) => {
            if (s.kind !== kind || deny.has(d.id + ':' + s.id)) return [];
            const label = vectors[j][0];
            if (!label?.length || parts.some((p) => p.length !== label.length)) return [];
            const matches = lines.filter((t) => locate(t));
            if (matches.some((t) => /不参与|不涉及|不属于|不归属|仅提及|无关|举例|备选/.test(t))) return [];
            const similarity =
              parts.reduce((sum, p) => sum + p.reduce((x, y, k) => x + y * label[k], 0), 0) / parts.length;
            const score = similarity + 0.1 * Math.log2(1 + matches.length);
            return score > 0 && Number.isFinite(score) ? [{ id: s.id, score }] : [];
          })
          .sort((a, b) => b.score - a.score);
        if (sorted[0]?.score === sorted[1]?.score) return [];
        return sorted;
      });
      // Preserve ties at each distinct cutoff. Deep recall never feeds back into voting.
      const top = (n: number) =>
        rankings.map((rows) =>
          rows
            .slice(0, n)
            .filter((t) => t.score !== rows[n]?.score)
            .map((t) => t.id),
        );
      return intersect(top(3), top(5), top(8));
    }
    return { d, project: rank('project'), client: rank('client') };
  });
  function audit(sample: typeof decisions) {
    const scores = (rule: Rule) => {
      const selected = new Set<string>(),
        hit = new Set<string>(),
        conflict = new Set<string>(),
        known = new Set<string>(),
        families = new Set<string>();
      function compare(kind: BusinessScope['kind']) {
        const counts = { candidates: 0, offered: 0, hit: 0, different: 0, unknown: 0, total: 0 };
        for (const entry of sample) {
          const d = entry.d;
          const actual = refs.filter(
            (r) => r.kind === kind && r.meetingId === d.id && !deny.has(d.id + ':' + r.scopeId),
          );
          if (actual.length) {
            counts.total++;
            known.add(d.id);
          }
          const proposed = entry[kind][rule];
          if (!proposed.length) continue;
          selected.add(d.id);
          families.add(d.family || d.id);
          counts.offered++;
          counts.candidates += proposed.length;
          if (!actual.length) counts.unknown++;
          else if (actual.some((t) => proposed.includes(t.scopeId))) {
            counts.hit++;
            hit.add(d.id);
          } else {
            counts.different++;
            conflict.add(d.id);
          }
        }
        return counts;
      }
      const project = compare('project'),
        client = compare('client');
      return {
        project,
        client,
        total: sample.length,
        known: known.size,
        offered: selected.size,
        families: families.size,
        hit: hit.size,
        conflicting: conflict.size,
        cleanHits: [...hit].filter((id) => !conflict.has(id)).length,
        unknown: [...selected].filter((id) => !known.has(id)).length,
      };
    };
    return Object.fromEntries(
      (Object.keys(intersect([[], [], []])) as Rule[]).map((rule) => [rule, scores(rule)]),
    ) as Record<Rule, ReturnType<typeof scores>>;
  }
  return { all: audit(decisions), holdout: audit(decisions.filter((t) => holdout.includes(t.d.id))) };
}
