import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { projectWitnesses } from './projectAffinity.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Doc = BusinessMeeting & { workspace: string };
type Scope = BusinessScope & { workspace: string; createdAt?: string; updatedAt?: string };
type Anchors = Awaited<ReturnType<typeof readActionAnchors>>;
type Action = { turn: number; key: string; text: string; quote: string; actor?: string; objects: string[] };
type Work = { a: string; b: string; owners: string[] };
export type CharterChoice = {
  meeting: string;
  actions: number;
  pairs: number;
  profiles: number;
  spoken?: string;
  teamProfile?: string;
  distinctive?: string;
  filtered?: string;
  filteredTeam?: string;
  single?: string;
  declared?: string;
  learned?: string;
  crew?: string;
  checked?: string;
  competing: boolean;
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const veto = /不涉及|不属于|不包含|不包括|不再负责|不含|不归属|取消|仅提及|举例|例如|排除|无关|未入选/;
const unique = <T>(xs: T[]) => [...new Set(xs)];
const only = (ids: string[]) => (unique(ids).length === 1 ? ids[0] : undefined);

function actionsFor(d: Doc, anchors: Anchors) {
  const locate = sourceLocator(d.text);
  const rows: Action[] = [];
  for (const n of d.nodes) {
    if (
      !n.originalAction ||
      !n.quote ||
      !n.sourceText ||
      !n.key ||
      !['mn.commitment', 'mn.decision'].includes(n.kind)
    )
      continue;
    const quote = norm(n.quote),
      text = norm(n.sourceText);
    if (!text || veto.test(quote) || veto.test(text)) continue;
    const proof = locate(
      quote,
      anchors
        .filter((a) => a.workspace === d.workspace && a.meeting === d.id && a.key === n.key)
        .flatMap((a) => a.turns),
    );
    if (
      !proof ||
      rows.some((r) => r.key === n.key || r.turn === proof.turn || r.text === text || r.quote === quote)
    )
      continue;
    rows.push({
      quote,
      text,
      turn: proof.turn,
      key: n.key,
      actor: n.kind === 'mn.commitment' ? n.actor : undefined,
      objects: workTerms(text, '_', proof.context),
    });
  }
  return rows;
}

// A repeated verb shared by both actions cannot distinguish their objects.
// Neither a single action nor its summary can supply both sides.
function combinations(actions: Action[]) {
  const pairs = new Map<string, Work>();
  for (let i = 0; i < actions.length; i++)
    for (const y of actions.slice(i + 1)) {
      const x = actions[i];
      if (x.quote.includes(y.quote) || y.quote.includes(x.quote)) continue;
      for (const a of x.objects)
        for (const b of y.objects) {
          if (a.includes(b) || b.includes(a) || x.objects.includes(b) || y.objects.includes(a)) continue;
          const key = JSON.stringify([a, b].sort());
          const owners =
            x.actor && y.actor && x.actor !== y.actor
              ? a < b
                ? [x.actor, y.actor]
                : [y.actor, x.actor]
              : [];
          const prior = pairs.get(key);
          if (!prior) pairs.set(key, { a, b, owners });
          else if (prior.owners.some((who, i) => who !== owners[i])) prior.owners = [];
        }
    }
  return pairs;
}
function prepare(docs: Doc[], catalog: Scope[], anchors: Anchors, blocked: string[]) {
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const witness = projectWitnesses(catalog, blocked);
  return docs
    .map((d) => {
      const actions = actionsFor(d, anchors);
      const pairs = combinations(actions);
      return {
        d,
        actions,
        pairs,
        family: families.get(d.id) ?? d.id,
        identify: witness(
          d,
          actions.map((a) => a.text),
        ),
        terms: new Set(actions.flatMap((a) => a.objects)),
      };
    })
    .sort((a, b) => a.d.when.localeCompare(b.d.when) || a.d.id.localeCompare(b.d.id));
}
type Row = ReturnType<typeof prepare>[number];
function sameTeam(a: Work, b: Work) {
  return a.owners.length === 2 && b.owners.length === 2 && a.owners.every((t, i) => t === b.owners[i]);
}

function spokenTerms(row: Row, profiles: Set<string>[]) {
  const passages = norm(row.d.text.replace(/<!--[\s\S]*?-->/g, ''))
    .split(/[。！？\n]/)
    .filter((t) => t && !veto.test(t));
  return profiles.map((p) =>
    [...p].filter((t) =>
      passages.some((s) => s.includes(t) && (!/^[a-z0-9]+$/.test(t) || s.split(/[^a-z0-9]+/).includes(t))),
    ),
  );
}
function independentWords(words: string[]) {
  return words.some((a) => words.some((b) => !a.includes(b) && !b.includes(a)));
}
function owners(row: Row) {
  return new Set(row.actions.flatMap((a) => (a.actor ? [a.actor] : [])));
}

export function matchCharters(
  ws: string,
  input: Doc[],
  scopes: Scope[],
  anchors: Anchors,
  deny: ReadonlySet<string>,
  protectedNames: string[],
) {
  if (!ws) throw Error('charter workspace required');
  const catalog = scopes.filter((s) => s.workspace === ws && s.status === 'active' && s.kind === 'project');
  const profiles = catalog.map((s) => {
    const t = norm(s.description ?? '');
    return new Set(!t || veto.test(t) ? [] : workTerms(t, norm(s.name), t));
  });
  const rows = prepare(
    input.filter((d) => d.workspace === ws && d.when && d.text.trim()),
    catalog,
    anchors,
    protectedNames,
  );
  const evidence = new Map(rows.map((r) => [r, { people: owners(r), terms: spokenTerms(r, profiles) }]));
  function select(q: Row, first: boolean): CharterChoice {
    const indices = catalog.flatMap((s, i) => (!first || (s.createdAt && s.createdAt < q.d.when) ? [i] : []));
    // A later edit to a description also invalidates its use at arrival.
    const described = indices.filter(
      (i) => profiles[i].size && (!first || (!!catalog[i].updatedAt && catalog[i].updatedAt! < q.d.when)),
    );
    const row: CharterChoice = {
      meeting: q.d.id,
      actions: q.actions.length,
      pairs: q.pairs.size,
      profiles: described.length,
      competing: false,
    };
    const permitted = (name?: string) => (name && !deny.has(q.d.id + ':' + name) ? name : undefined);
    const names = new Set(indices.map((i) => norm(catalog[i].name)));
    const candidates = [...q.pairs].filter(([, pair]) => !names.has(pair.a) && !names.has(pair.b));
    row.single = permitted(
      only(described.filter((i) => [...q.terms].some((t) => profiles[i].has(t))).map((i) => catalog[i].id)),
    );
    const seen = new Set<string>();
    const independent = rows.filter((other) => {
      if (other.family === q.family || seen.has(other.family) || (first && other.d.when >= q.d.when))
        return false;
      seen.add(other.family);
      return true;
    });
    const current = evidence.get(q)!;
    const uncommon =
      independent.length < 10
        ? []
        : described.filter((i) => {
            const typical = independent.filter((other) =>
              independentWords(evidence.get(other)!.terms[i]),
            ).length;
            return (typical + 1) / (independent.length + 1) <= 0.2;
          });
    function fromSpeech(options: number[]) {
      const matches = options.filter((i) => independentWords(current.terms[i]));
      const spoken = permitted(only(matches.map((i) => catalog[i].id)));
      if (!spoken || current.people.size < 2) return { spoken };
      const i = matches[0];
      const team = independent.some((other) => {
        if (deny.has(other.d.id + ':' + spoken)) return false;
        const peer = evidence.get(other)!;
        if ([...current.people].filter((p) => peer.people.has(p)).length < 2) return false;
        return (
          independentWords(current.terms[i].filter((t) => peer.terms[i].includes(t))) &&
          !options.some((j) => j !== i && independentWords(peer.terms[j]))
        );
      });
      return { spoken, team: team ? spoken : undefined };
    }
    const full = fromSpeech(described);
    row.spoken = full.spoken;
    row.teamProfile = full.team;
    if (full.team && uncommon.some((i) => catalog[i].id === full.team)) row.distinctive = full.team;
    // Compare filtering broad profiles before and after checking for a tie.
    const limited = fromSpeech(uncommon);
    row.filtered = limited.spoken;
    row.filteredTeam = limited.team;
    if (!candidates.length) return row;
    const direct = described
      .filter((i) => candidates.some(([, p]) => profiles[i].has(p.a) && profiles[i].has(p.b)))
      .map((i) => catalog[i].id);
    row.declared = permitted(only(direct));
    const sources = independent.flatMap((other) => {
      const label = other.identify(indices);
      if (!label || deny.has(other.d.id + ':' + label)) return [];
      return [{ other, label }];
    });
    const learned: string[] = [],
      crew: string[] = [],
      contested = new Set<string>();
    for (const [key, pair] of candidates) {
      const support = sources.filter((s) => s.other.pairs.has(key));
      const labels = unique(support.map((s) => s.label));
      if (labels.length > 1) {
        labels.forEach((id) => contested.add(id));
        continue;
      }
      if (!labels.length) continue;
      const id = labels[0];
      if (support.length >= 2) learned.push(id);
      if (support.some((s) => sameTeam(pair, s.other.pairs.get(key)!))) crew.push(id);
    }
    row.learned = permitted(only(learned));
    row.crew = permitted(only(crew));
    const eligible = unique([...direct, ...learned, ...crew]);
    const candidate = only(eligible);
    row.competing = eligible.length > 1 || (!!candidate && contested.has(candidate));
    const named = q.identify(indices);
    if (
      candidate &&
      !row.competing &&
      (!named || candidate === named) &&
      [row.declared, row.learned, row.crew].filter((v) => v === candidate).length >= 2
    )
      row.checked = permitted(candidate);
    return row;
  }
  return { first: rows.map((q) => select(q, true)), back: rows.map((q) => select(q, false)) };
}
