import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Entry = BusinessMeeting & { workspace: string };
type Statement = { index: number; text: string };
type Action = { key: string; terms: string[] };
type Occurrence = {
  scope: string;
  kind: BusinessScope['kind'];
  blocked: boolean;
  lines: Statement[];
  actions: Action[];
  focused: boolean;
};
type Trace = { prior: string; key: string; statement: number };
type CaseLink = { scope: string; meeting: string; sources: Trace[] };
type Candidate = { scope: string; score: number; independent: number; direct: number };
export type Review = { ranked: Candidate[]; accepted?: CaseLink; veto: string[] };
const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
const negative = /不参与|不涉及|不属于|不归属|排除在外|不再合作|不再参与|无关|未入选/;
const context = /仅提及|举例|比如|例如|备选|参照|参考|借鉴|类比/;
const usable = (t: string) => !negative.test(t) && !context.test(t);

export function indexSubjectCases(
  ws: string,
  docs: Entry[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
) {
  const directory = (['client', 'project'] as const).flatMap(
    (k) => spokenDirectory(catalog, protectedNames, k).parties,
  );
  const names = new Set(
    [...protectedNames, ...catalog.flatMap((s) => [s.name, ...(s.aliases ?? [])])].map(norm),
  );
  const rows = docs
    .filter((d) => ws && d.workspace === ws && d.when && d.text.trim())
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id))
    .map((d) => {
      const title = norm(d.title);
      const original = buildStage0({ content: d.text.replace(/<!--[\s\S]*?-->/g, '') })
        .turns.flatMap((t) =>
          norm(t.text)
            .split(/[。!?;\n]/)
            .map(norm),
        )
        .filter((t) => t && t !== title);
      // Keep zero-based positions in the non-empty, non-title Stage 0 statements.
      const seen = new Set<string>();
      const lines = original
        .map((text, index) => ({ text, index }))
        .filter((t) => usable(t.text) && !seen.has(t.text) && seen.add(t.text));
      const body = lines.map((t) => t.text).join('。');
      const terms = (s: string) => workTerms(s, '_', body).filter((t) => !names.has(t) && !/^\d+$/.test(t));
      const goals = d.goals.map(norm);
      const execution = d.nodes.flatMap((n) => {
        if (!n.sourceText || !n.key || !['mn.decision', 'mn.commitment'].includes(n.kind)) return [];
        const text = norm(n.sourceText);
        return [{ text, key: n.key, terms: usable(text) ? terms(text) : [] }];
      });
      const focus = new Set([...goals.filter(usable).flatMap(terms), ...execution.flatMap((n) => n.terms)]);
      const withdrawn = [title, ...goals, ...original, ...execution.map((n) => n.text)].filter((t) =>
        negative.test(t),
      );
      const mentions: Occurrence[] = directory.map(({ s, locate }) => {
        const blocked = s.status !== 'active' || deny.has(d.id + ':' + s.id) || withdrawn.some(locate);
        const named = locate(body) ? lines.filter((t) => locate(t.text)) : [];
        // A mention can compete even if it is denied. A denied or retired link cannot teach.
        const actions =
          !blocked && named.length
            ? execution.flatMap((n) => {
                const match = locate(n.text);
                if (!match) return [];
                const work = n.terms.filter((t) => !match.name.includes(t) && !norm(s.name).includes(t));
                return work.length >= 2 ? [{ terms: work, key: n.key }] : [];
              })
            : [];
        return {
          scope: s.id,
          kind: s.kind,
          blocked,
          lines: named,
          actions,
          focused: !!locate(title) || goals.some(locate) || !!actions.length,
        };
      });
      const print = original.join('').replace(/\s/g, '');
      return { id: d.id, when: d.when, family: d.family || print, print, focus, mentions };
    })
    .filter((d) => d.print);
  return rows;
}

type Row = ReturnType<typeof indexSubjectCases>[number];
type Source = { doc: Row; action: Action };
type Witness = Trace & { terms: string[]; family: string; print: string };
function pair(witnesses: Witness[]) {
  // Find two disjoint witnesses. Two versions of a meeting must never corroborate one another.
  for (const a of witnesses)
    for (const b of witnesses) {
      if (a.family === b.family || a.print === b.print || a.statement === b.statement || a.key === b.key)
        continue;
      if (new Set([...a.terms, ...b.terms]).size < 3) continue;
      return [a, b].map(({ prior, key, statement }) => ({ prior, key, statement }));
    }
}

export function reviewSubjectCases(rows: ReturnType<typeof indexSubjectCases>, first: boolean) {
  const history = new Map<string, Source[]>();
  const add = (doc: Row) => {
    for (const m of doc.mentions) {
      if (!m.actions.length) continue;
      if (!history.has(m.scope)) history.set(m.scope, []);
      for (const action of m.actions) history.get(m.scope)!.push({ doc, action });
    }
  };
  if (!first) rows.forEach(add);
  let cursor = 0;
  const results = new Map<string, { project: Review; client: Review }>();
  for (const d of rows) {
    if (first) while (cursor < rows.length && rows[cursor].when < d.when) add(rows[cursor++]);
    function review(kind: BusinessScope['kind']): Review {
      const choices = d.mentions.filter((m) => m.kind === kind);
      const ranked: Candidate[] = [];
      let accepted: CaseLink | undefined;
      for (const m of choices) {
        if (m.blocked) continue;
        const witnesses: Witness[] = [];
        const votes = new Map<string, number>();
        const direct = new Set<string>();
        for (const { doc, action } of history.get(m.scope) ?? []) {
          if (doc.family === d.family || doc.print === d.print) continue;
          const shared = action.terms.filter((t) => d.focus.has(t));
          let local = 0;
          for (const line of m.lines) {
            const matches = action.terms.filter((t) => line.text.includes(t));
            if (matches.length < 2) continue;
            local = Math.max(local, matches.length);
            direct.add(doc.family);
            witnesses.push({
              prior: doc.id,
              print: doc.print,
              key: action.key,
              statement: line.index,
              terms: matches,
              family: doc.family,
            });
          }
          if (!local && shared.length < 2) continue;
          // Shared work without the name is useful for retrieval only.
          const weight = (shared.length + local) / Math.sqrt(action.terms.length);
          votes.set(doc.family, Math.max(votes.get(doc.family) ?? 0, weight));
        }
        if (!votes.size) continue;
        const score = [...votes.values()]
          .sort((a, b) => b - a)
          .slice(0, 3)
          .reduce((a, b) => a + b, 0);
        ranked.push({ scope: m.scope, score, independent: votes.size, direct: direct.size });
        if (kind !== 'client' || direct.size < 2 || m.lines.length < 2) continue;
        const rival = choices.some(
          (other) =>
            other !== m &&
            (other.lines.length * 2 > m.lines.length || (other.focused && other.lines.length >= 2)),
        );
        if (rival) continue;
        const sources = pair(witnesses);
        if (sources) accepted = { scope: m.scope, meeting: d.id, sources };
      }
      ranked.sort((a, b) => b.score - a.score || a.scope.localeCompare(b.scope));
      return { ranked, accepted, veto: choices.filter((m) => m.blocked).map((m) => m.scope) };
    }
    results.set(d.id, { client: review('client'), project: review('project') });
  }
  return results;
}
