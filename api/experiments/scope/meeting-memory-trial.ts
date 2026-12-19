import { createHash } from 'node:crypto';
import { businessMemory, type LocalEncoder } from './models/businessMemory.js';
import { stageQuery } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';

type Doc = LanguageInput['docs'][number];
type Judge = (xs: unknown[], mode: 'memory-note' | 'memory-link') => Promise<string[]>;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const letters = 'ABC';

// Keep both arms on identical underlying material. Only the representation
// of the candidate changes. Unavailable Stage evidence falls back to visible text.
export function recordFor(x: LanguageInput, d: Doc, first: boolean, before?: string) {
  if (d.workspace !== x.workspace) throw Error('foreign meeting');
  const runs = x.runs.filter(
    (r) => r.workspace === x.workspace && r.meeting === d.id && (first ? r.first : r.last),
  );
  const r = runs[0];
  const text = d.text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const valid =
    runs.length === 1 &&
    r.runId &&
    r.at >= d.when &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(r.at) &&
    Number.isFinite(Date.parse(r.at)) &&
    (!first || r.at === x.finished.get(d.id)) &&
    (!before || r.at < before);
  const q = valid ? stageQuery(x, d, first) : undefined;
  const excerpt = (line: string, offset = 0) =>
    line
      .slice(offset, offset + 90)
      .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '')
      .trim();
  const candidates = [q?.decision, q?.commitment, q?.combined].flatMap((part) => part?.split('\n') ?? []);
  const lines = [
    ...new Set(
      candidates.map((s) => excerpt(s.replace(/\s+/g, ' '))).filter((s) => s.length >= 6 && text.includes(s)),
    ),
  ].slice(0, 3);
  const stage = !!lines.length;
  if (!stage) {
    // Fixed excerpts selected without reference to a target or its project.
    const width = Math.max(0, text.length - 90);
    for (const i of text.length <= 270 ? [0, 90, 180] : [0, Math.floor(width / 2), width]) {
      const line = excerpt(text, i);
      if (line && !lines.includes(line)) lines.push(line);
    }
  }
  return { day: d.day, stage, lines };
}
export function checkedChoice(answer: string, target: number, sizes: number[]) {
  const m = /^([ABC])([1-9])([1-9])$/.exec(answer.trim());
  if (!m) return;
  const i = letters.indexOf(m[1]);
  if (+m[2] <= target && +m[3] <= sizes[i]) return i;
}
type RecordView = ReturnType<typeof recordFor>;
function view(e: RecordView, lines = e.lines) {
  return { 日期: e.day, 依据: Object.fromEntries(lines.map((s, i) => [i + 1, s])) };
}
export async function memoryTrial(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  encode: LocalEncoder,
  triggered: ReadonlySet<string>,
  judge: Judge,
) {
  const predict = await businessMemory(input, encode, triggered);
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const notes = new Map<string, RecordView>();
  const compare = (a: string, b: string) => hash(a).localeCompare(hash(b));
  function prepare(first: boolean) {
    const rows = predict(first, true, true, true).filter((r) => r.links.shortlist.length);
    const selected = rows.sort((a, b) => compare(a.meeting, b.meeting)).slice(0, 24);
    const cases = selected.map(({ meeting, links, project }) => {
      const d = docs.get(meeting)!;
      const target = recordFor(input, d, first);
      // Hide semantic rank, and never supply ownership or meeting ids to the model.
      const sources = [...links.shortlist]
        .sort((a, b) => compare(meeting + a, meeting + b))
        .map((id) => {
          const record = recordFor(input, docs.get(id)!, first, first ? d.when : undefined);
          const key = hash(JSON.stringify([id, record]));
          notes.set(key, record);
          return { id, record, key };
        });
      return { meeting, target, sources, nearest: links.nearest, assignments: project.assignments! };
    });
    return { first, eligible: rows.length, cases };
  }
  const sets = [prepare(true), prepare(false)];
  const records = [...notes.values()];
  const summaries = records.length
    ? await judge(
        records.map((e) => view(e)),
        'memory-note',
      )
    : [];
  if (summaries.length !== notes.size) throw Error('incomplete notes');
  const memo = new Map([...notes.keys()].map((k, i) => [k, summaries[i].trim()]));
  const pairs = sets.flatMap((set) =>
    set.cases.flatMap((c) =>
      [false, true].map((checked) => {
        const candidates = c.sources.map((s) => {
          const note = memo.get(s.key);
          return checked ? view(s.record) : view(s.record, note && note !== '0' ? [note] : []);
        });
        const prompt = {
          本场: view(c.target),
          候选: Object.fromEntries(candidates.map((v, i) => [letters[i], v])),
        };
        return { prompt, sizes: candidates.map((v) => Object.keys(v.依据).length) };
      }),
    ),
  );
  const answers = pairs.length
    ? await judge(
        pairs.map((p) => p.prompt),
        'memory-link',
      )
    : [];
  if (answers.length !== pairs.length) throw Error('incomplete choices');
  let cursor = 0;
  const mentions = transcriptMentions(input);
  function grade({ first, cases, eligible }: ReturnType<typeof prepare>) {
    const x = { ...input, roots: new Set<string>() };
    const baseline = { name: 'existing', rows: first ? base.first : base.back };
    const start = freezeStack(x, [baseline], first);
    function single(id: string) {
      const ids = new Set(
        start.refs.filter((r) => r.kind === 'project' && r.meetingId === id).map((r) => r.scopeId),
      );
      if (ids.size === 1) return [...ids][0];
    }
    const frozen = cases.map((c) => {
      const invalid = { nearest: false, notes: false, checked: false };
      const choice = (key: 'notes' | 'checked') => {
        const i = cursor++;
        const n = checkedChoice(answers[i], c.target.lines.length, pairs[i].sizes);
        invalid[key] = n === undefined && answers[i].trim() !== '0';
        return n === undefined ? undefined : c.sources[n].id;
      };
      const guess = { nearest: c.nearest, notes: choice('notes'), checked: choice('checked') };
      const truth = single(c.meeting);
      const unnamed =
        !!truth &&
        (!first || input.finished.has(c.meeting)) &&
        !mentions(c.meeting, start.active.get(truth)!);
      return { ...c, truth, unnamed, guess, invalid };
    });
    const count = (rows: typeof frozen, key: 'nearest' | 'notes' | 'checked') => {
      const stats = { same: 0, different: 0, unknown: 0, abstain: 0 };
      for (const r of rows) {
        const id = r.guess[key];
        if (!id) {
          stats.abstain++;
          continue;
        }
        const source = single(id);
        if (!source || !r.truth) stats.unknown++;
        else if (source === r.truth) stats.same++;
        else stats.different++;
      }
      return stats;
    };
    const unseen = frozen.filter((r) => r.unnamed);
    function arm(key: 'nearest' | 'notes' | 'checked') {
      const rows = frozen.flatMap((r) => {
        const id = r.guess[key];
        const scope = id && r.assignments.get(id);
        return scope ? [{ meeting: r.meeting, scope }] : [];
      });
      const trial = freezeStack(x, [baseline, { name: key, rows }], first);
      const gain = trial.score(trial.frozen[1].gain);
      return {
        invalid: frozen.filter((r) => r.invalid[key]).length,
        links: count(frozen, key),
        unnamed: count(unseen, key),
        proposed: rows.length,
        gain: gain.project,
        covered: trial.kept.size,
      };
    }
    const possible = frozen.filter((r) => r.truth && r.sources.some((s) => single(s.id) === r.truth));
    return {
      eligible,
      sample: cases.length,
      stage: cases.filter((r) => r.target.stage).length,
      unnamed: unseen.length,
      withMatch: possible.length,
      unnamedWithMatch: possible.filter((r) => r.unnamed).length,
      assignable: possible.filter((r) => r.sources.some((s) => r.assignments.get(s.id) === r.truth)).length,
      baseline: start.kept.size,
      nearest: arm('nearest'),
      notes: arm('notes'),
      checked: arm('checked'),
    };
  }
  return { total: docs.size, records: records.length, first: grade(sets[0]), back: grade(sets[1]) };
}
