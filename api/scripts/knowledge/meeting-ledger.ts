import { projectLedger, type ProjectSeed } from '../../src/modules/meeting-notes/scope/projectLedger.js';
import type { WorkInput } from '../../src/modules/meeting-notes/scope/stageWork.js';
import { freezeStack } from './meeting-stack.js';

type Input = WorkInput & Pick<Parameters<typeof freezeStack>[0], 'refs'> & { seeds: ProjectSeed[] };
type Encoder = (texts: string[]) => Promise<number[][][]>;
type Picks = ReturnType<typeof freezeStack>['kept'];
const norm = (t: string) => t.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const dot = (x: number[], y: number[]) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * y[i];
  return s;
};

// Forced-choice retrieval control only. Run both arms before joining any references.
// No accepted binding is exposed to either the directory builder or encoder.
export async function ledgerStudy(input: Input, encode: Encoder) {
  const packet = projectLedger(input, input.seeds);
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const texts = new Map<string, number>();
  const pos = (s: string) => {
    if (!texts.has(s)) texts.set(s, texts.size);
    return texts.get(s)!;
  };
  function prepare(first: boolean) {
    return docs.map((d) => {
      const p = packet(d.id, first);
      const query = p.request.current.map((f) => pos([f.claim, f.quote].filter(Boolean).join(' ')));
      const options = p.request.projects.map((card) => {
        const option = p.options.get(card.code)!;
        const name = pos(card.name);
        const history = card.history.map((f) => pos([f.claim, f.quote].filter(Boolean).join(' ')));
        return { id: option.id, label: card.name, name, history, stage: option.proof.some((t) => !!t.fact) };
      });
      return { id: d.id, body: norm(d.text.replace(/<!--[\s\S]*?-->/g, ' ')), query, options };
    });
  }
  const first = prepare(true),
    back = prepare(false);
  const vectors = texts.size ? await encode([...texts.keys()]) : [];
  const dims = new Set(vectors.flat().map((v) => v.length));
  if (vectors.length !== texts.size || dims.size > 1 || dims.has(0)) throw Error('invalid ledger vectors');
  function rank(rows: typeof first) {
    return rows.map((r) => {
      const query = r.query.flatMap((i) => vectors[i]);
      function best(candidates: number[]) {
        let score = -Infinity;
        for (const i of candidates)
          for (const v of vectors[i]) for (const q of query) score = Math.max(score, dot(q, v));
        return score;
      }
      const list = r.options
        .filter((x) => x.id)
        .map((o) => ({ ...o, plain: best([o.name]), extended: best([o.name, ...o.history]) }));
      function choose(mode: 'plain' | 'extended') {
        const sorted = list.filter((o) => Number.isFinite(o[mode])).sort((a, b) => b[mode] - a[mode]);
        return sorted[0]?.[mode] === sorted[1]?.[mode] ? undefined : sorted[0]?.id;
      }
      return { ...r, plain: choose('plain'), extended: choose('extended') };
    });
  }
  const arrivals = rank(first),
    replay = rank(back);
  const { score, refs, active } = freezeStack({ ...input, roots: new Set<string>() }, [], false);
  function assess(rows: typeof arrivals) {
    const names: Picks = new Map(),
      history: Picks = new Map(),
      implicitNames: Picks = new Map(),
      implicitHistory: Picks = new Map();
    const known = {
      reference: 0,
      available: 0,
      withHistory: 0,
      withStage: 0,
      implicit: 0,
      implicitHistory: 0,
      twoIndependent: 0,
    };
    const drafts = { offered: 0, emptyCatalog: 0, matchedName: 0, unknown: 0 };
    const changed = { gained: 0, lost: 0, both: 0, other: 0 };
    let empty = 0,
      withoutFacts = 0;
    for (const r of rows) {
      const truth = refs.filter((x) => x.meetingId === r.id && x.kind === 'project').map((t) => t.scopeId);
      const correct = r.options.filter((x) => x.id && truth.includes(x.id));
      const none = !r.options.some((x) => x.id);
      if (none) empty++;
      if (!r.query.length) withoutFacts++;
      const pending = r.options.filter((x) => !x.id);
      if (pending.length) {
        drafts.offered++;
        if (none) drafts.emptyCatalog++;
        if (!truth.length) drafts.unknown++;
        else if (pending.some((x) => truth.some((t) => norm(active.get(t)!.name) === norm(x.label))))
          drafts.matchedName++;
      }
      function record(to: Picks, id?: string) {
        if (id) to.set(r.id, [{ kind: 'project', id, novel: false }]);
      }
      record(names, r.plain);
      record(history, r.extended);
      if (!truth.length) continue;
      known.reference++;
      if (!correct.length) continue;
      known.available++;
      const hitA = !!r.plain && truth.includes(r.plain),
        hitB = !!r.extended && truth.includes(r.extended);
      changed[hitA ? (hitB ? 'both' : 'lost') : hitB ? 'gained' : 'other']++;
      const supported = correct.some((x) => x.history.length);
      if (supported) known.withHistory++;
      if (correct.some((x) => x.stage)) known.withStage++;
      if (correct.some((x) => x.history.length >= 2)) known.twoIndependent++;
      if (!correct.some((x) => r.body.includes(norm(x.label)))) {
        known.implicit++;
        if (supported) known.implicitHistory++;
        record(implicitNames, r.plain);
        record(implicitHistory, r.extended);
      }
    }
    return {
      empty,
      withoutFacts,
      known,
      drafts,
      changed,
      names: score(names),
      history: score(history),
      implicitNames: score(implicitNames),
      implicitHistory: score(implicitHistory),
    };
  }
  return { size: docs.length, first: assess(arrivals), back: assess(replay) };
}
