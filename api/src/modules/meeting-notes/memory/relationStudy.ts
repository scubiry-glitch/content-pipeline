// Offline review only. Labels refer to a fixed packet, never to a database identifier.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { trialPrompt, type Packet } from './understanding.js';
import { extractPrompt, judgePrompt, type Judgment } from './relationJudgment.js';
import { selectPrompt, comparePrompt } from './selectedFacts.js';
const packet = z.object({
  current: z.array(z.string().min(1)).min(1),
  options: z
    .array(
      z.object({ source: z.string().min(4), detail: z.string(), project: z.string().nullable() }).strict(),
    )
    .min(1)
    .max(8),
});
export function blindCase(input: Packet) {
  const data = packet.parse(input);
  const key = createHash('sha256')
    .update(JSON.stringify([trialPrompt, extractPrompt, judgePrompt, selectPrompt, comparePrompt, data]))
    .digest('hex');
  return { key, ...data };
}
type Sheet = ReturnType<typeof blindCase>;
const entry = z
  .object({
    line: z.number().int().positive(),
    current: z.string().trim().min(4),
    origin: z.string().trim(),
    target: z.number().int().positive().nullable(),
    outside: z.boolean().optional(),
    change: z.enum([
      'continues',
      'changed',
      'completes',
      'progresses',
      'blocked',
      'cancels',
      'branch',
      'topic',
      'unrelated',
      'uncertain',
    ]),
  })
  .strict();
type Label = z.infer<typeof entry>;
type Refs = Map<string, Label[]>;
const review = z.object({ key: z.string(), rows: z.array(entry).min(1) }).strict();
function unique(s: string | undefined, q: string) {
  return !!s && s.includes(q) && s.indexOf(q) === s.lastIndexOf(q);
}
function grounded(s: Sheet, v: Label) {
  if (!unique(s.current[v.line - 1], v.current)) return false;
  if (v.target === null) return !v.origin;
  return (
    v.origin.length >= 4 &&
    unique(s.options[v.target - 1]?.source, v.origin) &&
    s.options.filter((o) => o.source.includes(v.origin)).length === 1
  );
}
function overlaps(s: Sheet, u: Label, v: Label) {
  if (u.line !== v.line) return false;
  const t = s.current[u.line - 1];
  const a = t.indexOf(u.current),
    b = t.indexOf(v.current);
  return (
    Math.max(0, Math.min(a + u.current.length, b + v.current.length) - Math.max(a, b)) >=
    Math.min(u.current.length, v.current.length) * 0.5
  );
}
function checked(sheets: Sheet[]) {
  const lookup = new Map(sheets.map((s) => [s.key, blindCase(s)]));
  if (lookup.size !== sheets.length || sheets.some((s) => lookup.get(s.key)?.key !== s.key))
    throw Error('Question set changed');
  return lookup;
}
export function pairedReview(sheets: Sheet[], one: unknown[], two: unknown[]) {
  const lookup = checked(sheets);
  function parse(rows: unknown[]) {
    const out: Refs = new Map();
    for (const row of rows) {
      const r = review.parse(row),
        s = lookup.get(r.key);
      if (!s || out.has(s.key)) throw Error('Unknown or duplicate review');
      for (const [i, v] of r.rows.entries()) {
        const unlinked = ['branch', 'topic', 'unrelated', 'uncertain'].includes(v.change);
        if (
          !grounded(s, v) ||
          (!!v.target && !!v.outside) ||
          unlinked === !!(v.target || v.outside) ||
          r.rows.slice(0, i).some((other) => overlaps(s, v, other))
        )
          throw Error('Invalid review');
      }
      out.set(s.key, r.rows);
    }
    return out;
  }
  const a = parse(one),
    b = parse(two),
    agreed: Refs = new Map();
  let missing = 0,
    disputed = 0,
    uncertain = 0;
  for (const s of sheets) {
    const x = a.get(s.key),
      y = b.get(s.key);
    if (!x || !y) {
      missing++;
      continue;
    }
    if (x.some((v) => v.change === 'uncertain') || y.some((v) => v.change === 'uncertain')) {
      uncertain++;
      continue;
    }
    const left = new Set(y);
    for (const u of x) {
      const v = [...left].find(
        (v) =>
          u.change === v.change &&
          u.target === v.target &&
          !!u.outside === !!v.outside &&
          overlaps(s, u, v) &&
          (!u.target || u.origin.includes(v.origin) || v.origin.includes(u.origin)),
      );
      if (v) left.delete(v);
    }
    if (left.size || x.length !== y.length) {
      disputed++;
      continue;
    }
    agreed.set(s.key, x);
  }
  return { agreed, missing, disputed, uncertain };
}
const output = entry
  .omit({ outside: true })
  .extend({
    fact: z.number().int().positive(),
    identity: z.enum(['same', 'branch', 'topic', 'unrelated', 'uncertain']),
    counter: z.string(),
    limit: z.enum(['none', 'partial', 'conflict']).optional(),
  });
const ratio = (n: number, d: number) => (d ? n / d : null);
export function scoreRelations(sheets: Sheet[], refs: Refs, answers: Map<string, Judgment[] | null>) {
  const byKey = checked(sheets);
  if ([...refs.keys(), ...answers.keys()].some((k) => !byKey.has(k))) throw Error('Unpaired');
  const r = {
    labelled: 0,
    unlabelled: 0,
    positive: 0,
    outside: 0,
    detached: 0,
    correctDetached: 0,
    invalid: 0,
    abstained: 0,
    proposals: 0,
    selected: 0,
    paired: 0,
    exact: 0,
    complete: 0,
    falseComplete: 0,
    claims: 0,
    traced: 0,
  };
  for (const s of sheets) {
    const ref = refs.get(s.key);
    const data = answers.get(s.key);
    const parsed = z.array(output).max(8).safeParse(data);
    const rows = parsed.success ? parsed.data : [];
    let bad = !parsed.success;
    for (const [i, v] of rows.entries()) {
      const cite = grounded(s, v);
      if (v.target) {
        r.claims++;
        if (cite) r.traced++;
      }
      if (
        !cite ||
        !!v.target !== (v.identity === 'same') ||
        !!v.target === ['unrelated', 'uncertain', 'branch', 'topic'].includes(v.change) ||
        (v.counter && !v.current.includes(v.counter)) ||
        ((v.counter || v.limit === 'partial') && ['completes', 'cancels'].includes(v.change)) ||
        (v.limit === 'partial' && v.change !== 'progresses') ||
        (!v.target && v.change !== (v.identity === 'unrelated' ? 'unrelated' : 'uncertain')) ||
        (v.limit === 'conflict' && v.change !== 'uncertain') ||
        rows
          .slice(0, i)
          .some(
            (t) =>
              t.fact === v.fact ||
              overlaps(s, t, v) ||
              (t.target !== null && t.target === v.target && t.change !== v.change),
          )
      )
        bad = true;
    }
    if (bad) r.invalid++;
    const valid = bad ? [] : rows;
    if (!bad && !valid.some((v) => v.identity !== 'uncertain')) r.abstained++;
    r.proposals += valid.filter((v) => v.target).length;
    if (!ref) {
      r.unlabelled++;
      continue;
    }
    r.labelled++;
    r.positive += ref.filter((x) => x.target || x.outside).length;
    r.outside += ref.filter((x) => x.outside).length;
    r.detached += ref.filter((x) => !x.target && !x.outside).length;
    const available = new Set(ref);
    for (const v of valid) {
      const matches = [...available].filter((t) => !t.outside && v.target === t.target && overlaps(s, v, t));
      const match = matches.length === 1 ? matches[0] : undefined;
      if (match) available.delete(match);
      if (!v.target) {
        if (match && match.change === v.identity) r.correctDetached++;
        continue;
      }
      r.selected++;
      if (match) {
        r.paired++;
        if (match.change === v.change) r.exact++;
      }
      if (v.change === 'completes') {
        r.complete++;
        if (match?.change !== 'completes') r.falseComplete++;
      }
    }
  }
  return {
    ...r,
    precision: ratio(r.paired, r.selected),
    recall: ratio(r.paired, r.positive),
    falseCompleteRate: ratio(r.falseComplete, r.complete),
    traceability: ratio(r.traced, r.claims),
  };
}
// Reverse the candidate order only. Agreement is a stability check, not a truth label.
export function stablePairs(count: number, first: Judgment[] | null, reverse: Judgment[] | null) {
  if (!first || !reverse) return null;
  return first.filter(
    (x) =>
      x.target !== null &&
      x.identity === 'same' &&
      reverse.some(
        (y) =>
          y.target !== null &&
          y.identity === 'same' &&
          x.target === count + 1 - y.target &&
          x.line === y.line &&
          x.current === y.current &&
          x.origin === y.origin &&
          x.change === y.change,
      ),
  );
}
