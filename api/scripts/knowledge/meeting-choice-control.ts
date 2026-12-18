import { kernel } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import type { freezeStack } from './meeting-stack.js';
import type { Teams } from './meeting-team-control.js';

type Grade = Parameters<typeof freezeStack>[0];
type Source = Awaited<ReturnType<typeof import('./meeting-reference-sources.js').readSources>>[number];
type Row = {
  meeting: string;
  example?: { at: string; when: string; quotes: string; speech: string };
};
type Entry = { index: number; ids: Set<string> };
const tally = () => ({ replacement: 0, previous: 0, tie: 0, unavailable: 0 });
const counts = () => ({ hit: 0, different: 0, unknown: 0, veto: 0 });
const result = () => ({
  pairs: 0,
  observed: tally(),
  zeroFilled: tally(),
  availability: tally(),
  speech: tally(),
  sameRole: tally(),
  directory: counts(),
  withRole: counts(),
});
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function compare(counter: ReturnType<typeof tally>, [a, b]: number[]) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) counter.unavailable++;
  else if (Math.abs(a - b) < 1e-12) counter.tie++;
  else counter[a > b ? 'replacement' : 'previous']++;
}

// Rows have already been reduced to the earliest upload of each family.
// Build both views before reading any bindings. Only the selected run's
// located speech is available, never its title or an inferred entity name.
export function prepareChoiceControl(
  workspace: string,
  rows: Row[],
  catalog: Grade['catalog'],
  first: boolean,
  teams?: Teams,
  reservations: string[] = [],
) {
  const local = catalog.filter((s) => s.workspace === workspace);
  const active = new Map(local.filter((s) => s.status === 'active').map((s) => [s.id, s]));
  const team = first ? teams?.first : teams?.back;
  const clean = rows.map(({ example }) => {
    if (!example) return { speech: '', facts: '' };
    const labels = first
      ? local.filter((s) => s.createdAt && s.createdAt < example.when).map((s) => s.name)
      : [...local.flatMap((s) => [s.name, ...(s.aliases ?? [])]), ...reservations];
    const keys = [...new Set(labels.map(norm).filter((n) => n.length >= 2))].sort(
      (a, b) => b.length - a.length,
    );
    const mask = (text: string) => {
      let value = norm(text);
      for (const name of keys) if (value.includes(name)) value = value.replaceAll(name, ' ');
      return value;
    };
    return {
      speech: mask(example.speech),
      facts: [...new Set(example.quotes.split('\n').map(mask))].join('\n'),
    };
  });
  const facts = kernel(clean.map((d) => d.facts));
  const speech = kernel(clean.map((d) => d.speech));
  const shared = (a: string, b: string) =>
    team
      ?.get(a)
      ?.some((p) =>
        team
          .get(b)
          ?.some(
            (q) =>
              p.actor === q.actor &&
              p.role === q.role &&
              !p.quote.includes(q.quote) &&
              !q.quote.includes(p.quote),
          ),
      );

  return (
    covered: ReadonlyMap<string, unknown>,
    refs: Grade['refs'],
    deny: Grade['deny'],
    sources: Source[],
  ) => {
    const report = { project: result(), client: result() };
    const links = rows.map((r) =>
      refs.filter(
        (v) =>
          v.meetingId === r.meeting &&
          active.get(v.scopeId)?.kind === v.kind &&
          !deny.has(r.meeting + ':' + v.scopeId),
      ),
    );
    for (const [i, { meeting, example: target }] of rows.entries()) {
      const available = (id: string) => {
        const s = active.get(id);
        return !!target && !!s && (!first || (!!s.createdAt && s.createdAt < target.when));
      };
      const pool: Entry[] = [];
      for (const [j, r] of rows.entries()) {
        const d = r.example;
        if (j === i || !target || !d || (first && (d.when >= target.when || d.at >= target.when))) continue;
        const ids = new Set(
          links[j]
            .filter(
              (v) =>
                available(v.scopeId) &&
                (!first || (v.boundAt && v.boundAt >= d.when && v.boundAt < target.when)),
            )
            .map((v) => v.scopeId),
        );
        if (ids.size) pool.push({ index: j, ids });
      }
      const seen = (e: Entry) => facts.populated(e.index);
      const role = (e: Entry) => shared(meeting, rows[e.index].meeting);
      const similarity = (e: Entry) => facts.row(i)[e.index];
      const byId = new Map<string, Entry[]>();
      for (const e of pool)
        for (const id of e.ids) {
          if (!byId.has(id)) byId.set(id, []);
          byId.get(id)!.push(e);
        }
      // Full-directory selection is blind to the target's correction and veto.
      // A veto removes the winner, without promoting a runner-up.
      if (!covered.has(meeting) && facts.populated(i)) {
        for (const kind of ['client', 'project'] as const) {
          for (const mode of ['directory', 'withRole'] as const) {
            const ranked = [...byId]
              .flatMap(([id, items]) => {
                if (active.get(id)?.kind !== kind) return [];
                const peers = items.filter((e) => seen(e) && (mode === 'directory' || role(e)));
                return peers.length ? [{ id, score: mean(peers.map(similarity)) }] : [];
              })
              .sort((a, b) => b.score - a.score);
            const [best, runner] = ranked;
            if (!runner || best.score <= 0 || best.score - runner.score < 1e-12) continue;
            const actual = links[i].filter((v) => v.kind === kind);
            report[kind][mode][
              deny.has(meeting + ':' + best.id)
                ? 'veto'
                : !actual.length
                  ? 'unknown'
                  : actual.some((v) => v.scopeId === best.id)
                    ? 'hit'
                    : 'different'
            ]++;
          }
        }
      }
      // Retrospective binary control only. Shared examples cannot distinguish
      // the alternatives. Compare missingness and evidence on the same pool.
      for (const s of sources) {
        const old = s.previous;
        if (
          s.workspace !== workspace ||
          s.meetingId !== meeting ||
          s.source !== 'replace' ||
          !old ||
          s.scopeId === old ||
          active.get(old)?.kind !== s.kind ||
          !deny.has(meeting + ':' + old) ||
          !links[i].some((v) => v.scopeId === s.scopeId && v.kind === s.kind)
        )
          continue;
        if (s.kind !== 'project' && s.kind !== 'client') continue;
        const out = report[s.kind];
        out.pairs++;
        const sides = [s.scopeId, old].map((id) =>
          (byId.get(id) ?? []).filter((e) => !e.ids.has(old) || !e.ids.has(s.scopeId)),
        );
        compare(
          out.speech,
          sides.map((p) =>
            speech.populated(i)
              ? mean(p.filter((e) => speech.populated(e.index)).map((e) => speech.row(i)[e.index]))
              : NaN,
          ),
        );
        const matched = facts.populated(i) && sides.every((p) => p.some(seen));
        compare(
          out.observed,
          sides.map((p) => (matched ? mean(p.filter(seen).map(similarity)) : NaN)),
        );
        compare(
          out.zeroFilled,
          sides.map((p) => (matched ? mean(p.map(similarity)) : NaN)),
        );
        compare(
          out.availability,
          sides.map((p) => (matched ? p.filter(seen).length / p.length : NaN)),
        );
        compare(
          out.sameRole,
          sides.map((p) => (matched ? mean(p.filter((e) => seen(e) && role(e)).map(similarity)) : NaN)),
        );
      }
    }
    return report;
  };
}
