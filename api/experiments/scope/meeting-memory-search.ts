import { createHash } from 'node:crypto';
import { businessMemory, type LocalEncoder } from './models/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { searchIndex } from './meeting-project-access.js';
import { recordFor } from './meeting-memory-trial.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

type RecordView = ReturnType<typeof recordFor>;
type View = { 日期: string; 依据: Record<number, string> };
export type Prompt = { 本场: View; 候选: Record<string, View> };
type Judge = (batch: Prompt[]) => Promise<string[]>;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const letters = 'ABCDEFGHIJKL';
const view = (record: RecordView, index = false): View => ({
  日期: record.day,
  依据: Object.fromEntries(
    record.lines.map((line, i) => [i + 1, index ? Array.from(line).slice(0, 32).join('') : line]),
  ),
});
const counts = () => ({ hit: 0, conflict: 0, unknown: 0, abstain: 0 });
const keys = ['plain', 'memory', 'delayed', 'both'] as const;

// The reader receives only excerpts and locally assigned letters. Each request
// uses a fresh alphabet. Never substitute an uncited runner-up after a veto.
export async function searchTrial(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  encode: LocalEncoder,
  triggered: ReadonlySet<string>,
  judge: Judge,
  targets?: ReadonlySet<string>,
) {
  const predict = await businessMemory(input, encode, triggered);
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const first = predict(true, true, true, 'pool');
  const back = new Map(predict(false, true, true, 'pool').map((r) => [r.meeting, r.project.assignments!]));
  const eligible = first.filter((r) => r.links.shortlist.length && (!targets || targets.has(r.meeting)));
  const cases = eligible
    .sort((a, b) => hash(a.meeting).localeCompare(hash(b.meeting)))
    .slice(0, 48)
    .map((r) => {
      const d = docs.get(r.meeting)!;
      const target = recordFor(input, d, true);
      const direct = r.links.shortlist;
      const trail = searchIndex(direct, r.links.pool);
      const ledger = new Map(
        [...direct, ...trail].map((id) => [id, recordFor(input, docs.get(id)!, true, d.when)]),
      );
      function ask(ids: string[], index = false) {
        const order = [...ids].sort((a, b) =>
          index
            ? ledger.get(a)!.day.localeCompare(ledger.get(b)!.day) || hash(a).localeCompare(hash(b))
            : hash(d.id + a).localeCompare(hash(d.id + b)),
        );
        const prompt: Prompt = {
          本场: view(target),
          候选: Object.fromEntries(order.map((id, i) => [letters[i], view(ledger.get(id)!, index)])),
        };
        return { order, prompt };
      }
      return {
        meeting: d.id,
        stage: target.stage,
        direct,
        trail,
        ask,
        initial: r.project.assignments!,
        later: back.get(d.id)!,
      };
    });
  type Request = ReturnType<(typeof cases)[number]['ask']>;
  async function decide(requests: Request[]) {
    const answers = requests.length ? await judge(requests.map((r) => r.prompt)) : [];
    if (answers.length !== requests.length) throw Error('incomplete memory search');
    return requests.map(({ order, prompt }, i) => {
      const answer = answers[i].trim();
      const m = /^([A-L])([1-9])([1-9])$/.exec(answer);
      const choice =
        m && prompt.本场.依据[+m[2]] && prompt.候选[m[1]]?.依据[+m[3]]
          ? order[letters.indexOf(m[1])]
          : undefined;
      return { choice, invalid: answer !== '0' && !choice };
    });
  }
  const batch = cases.flatMap((c) => [c.ask(c.direct), ...(c.trail.length ? [c.ask(c.trail, true)] : [])]);
  const answers = await decide(batch);
  let cursor = 0;
  const opened = cases.map((c) => {
    const plain = answers[cursor++];
    const lookup = c.trail.length ? answers[cursor++] : undefined;
    return { ...c, plain, lookup };
  });
  const follow = await decide(
    opened.flatMap((c) => (c.lookup?.choice ? [c.ask([...c.direct, c.lookup.choice])] : [])),
  );
  cursor = 0;
  const frozen = opened.map((c) => {
    const read = c.lookup?.choice ? follow[cursor++] : undefined;
    const memory = read ?? c.plain;
    const apply = (id: string | undefined, map: Map<string, string>) => (id ? map.get(id) : undefined);
    return {
      meeting: c.meeting,
      stage: c.stage,
      opened: !!read,
      outside: !!read?.choice && read.choice === c.lookup?.choice,
      invalid: [c.lookup, c.plain, read].filter((r) => r?.invalid).length,
      firstPossible: c.direct.map((id) => c.initial.get(id)),
      laterPossible: c.direct.map((id) => c.later.get(id)),
      searchPossible: c.trail.map((id) => c.later.get(id)),
      plain: apply(c.plain.choice, c.initial),
      memory: apply(memory.choice, c.initial),
      delayed: apply(c.plain.choice, c.later),
      both: apply(memory.choice, c.later),
    };
  });
  // References are for grading only. Freeze both source choices before computing any stratum.
  const x = { ...input, roots: new Set<string>() };
  const early = freezeStack(x, [{ name: 'existing', rows: base.first }], true);
  const late = freezeStack(x, [{ name: 'existing', rows: base.back }], false);
  const mentions = transcriptMentions(input);
  const scored = frozen.map((r) => {
    const ids = new Set(
      early.refs.filter((t) => t.kind === 'project' && t.meetingId === r.meeting).map((t) => t.scopeId),
    );
    const truth = ids.size === 1 ? [...ids][0] : undefined;
    return {
      ...r,
      truth,
      unnamed: !!truth && input.finished.has(r.meeting) && !mentions(r.meeting, early.active.get(truth)!),
    };
  });
  function score(rows: typeof scored) {
    const out = {
      total: rows.length,
      stage: 0,
      invalid: 0,
      opened: 0,
      outside: 0,
      firstPossible: 0,
      laterPossible: 0,
      extraPossible: 0,
      plain: counts(),
      memory: counts(),
      delayed: counts(),
      both: counts(),
      recovered: 0,
      lost: 0,
    };
    for (const r of rows) {
      if (r.stage) out.stage++;
      if (r.opened) out.opened++;
      if (r.outside) out.outside++;
      out.invalid += r.invalid;
      const t = r.truth;
      if (t && r.firstPossible.includes(t)) out.firstPossible++;
      if (t && r.laterPossible.includes(t)) out.laterPossible++;
      if (t && !r.laterPossible.includes(t) && r.searchPossible.includes(t)) out.extraPossible++;
      if (t && r.both === t && r.delayed !== t) out.recovered++;
      if (t && r.delayed === t && r.both !== t) out.lost++;
      for (const key of keys)
        out[key][!r[key] ? 'abstain' : !t ? 'unknown' : r[key] === t ? 'hit' : 'conflict']++;
    }
    return out;
  }
  return {
    total: docs.size,
    eligible: eligible.length,
    sample: cases.length,
    all: score(scored),
    unnamed: score(scored.filter((c) => c.unnamed)),
    firstBlank: score(scored.filter((c) => !early.kept.has(c.meeting))),
    backBlank: score(scored.filter((c) => !late.kept.has(c.meeting))),
    first: early.score(early.kept),
    back: late.score(late.kept),
  };
}
