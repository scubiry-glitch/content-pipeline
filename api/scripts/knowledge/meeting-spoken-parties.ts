import { workTerms } from '../../src/modules/meeting-notes/scope/workProfiles.js';
import type { Teams } from './meeting-team-control.js';
import { labelledSpeech } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import type { Stage0Turn } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  stagePartyDirectory,
  type PartyRegistry,
} from '../../src/modules/meeting-notes/scope/classificationIdentity.js';
import { tokenized } from '../../src/modules/meeting-notes/scope/projectAgenda.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Example = {
  id: string;
  when: string;
  at: string;
  subjects: { name: string; entity: string; quote: string }[];
};
type Sample = { example?: Example };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => norm(s).replace(/[\p{P}\p{S}\s]/gu, '');
const counts = () => ({
  meetings: 0,
  links: 0,
  confirmedSubject: 0,
  confirmedMissing: 0,
  missing: 0,
  stale: 0,
  hierarchy: 0,
  conflict: 0,
  hit: 0,
  different: 0,
  unknown: 0,
  veto: 0,
});
type Arm = 'mentioned' | 'single' | 'exchange' | 'self';
type Pick = {
  target: string;
  sources: string[];
  identity: ReturnType<ReturnType<typeof stagePartyDirectory>>;
  confirmed: boolean;
  arms: Arm[];
};

// Each source is an independent earliest upload, already filtered by workspace.
// Do not consult this meeting's Stage subjects to decide which names to test.
export function spokenParties(
  workspace: string,
  rows: Sample[],
  turns: ReadonlyMap<string, Stage0Turn[]>,
  catalog: Input['catalog'],
  registry: PartyRegistry,
  first: boolean,
) {
  const picks: Pick[] = [];
  const records = rows.flatMap((r) => r.example ?? []);
  const eligible = new Set(
    records.flatMap((s) =>
      s.subjects.filter(
        ({ name, quote }) =>
          eligibleSubject(name, quote, quote) && !veto.test(quote) && tokenized(quote).has(name),
      ),
    ),
  );
  for (const target of records) {
    const prior = records.filter(
      (s) => s.id !== target.id && (!first || (s.when < target.when && s.at < target.at)),
    );
    const witnesses = new Map<string, { entity: string; meeting: string; quote: string }[]>();
    for (const source of prior)
      for (const subject of source.subjects) {
        if (!eligible.has(subject)) continue;
        const { name, entity, quote } = subject;
        const items = witnesses.get(name) ?? [];
        items.push({ entity, meeting: source.id, quote: compact(quote) });
        witnesses.set(name, items);
      }
    const directory = stagePartyDirectory(workspace, catalog, registry, first ? target.when : undefined);
    const speech = (turns.get(target.id) ?? [])
      .flatMap(labelledSpeech)
      .filter((t) => !veto.test(t.text))
      .map((t) => ({ ...t, text: norm(t.text) }));
    for (const [name, sources] of witnesses) {
      const entity = sources[0].entity;
      if (sources.some((s) => s.entity !== entity)) continue;
      const seen = new Set<string>();
      const anchors = new Set<number>();
      const lines = speech.filter((t) => {
        if (!t.text.includes(name) || !tokenized(t.text).has(name)) return false;
        const key = compact(t.text);
        if (
          key.length < compact(name).length + 4 ||
          anchors.has(t.n) ||
          seen.has(key) ||
          sources.some((s) => s.quote.includes(key) || key.includes(s.quote))
        )
          return false;
        anchors.add(t.n);
        seen.add(key);
        return true;
      });
      if (!lines.length) continue;
      // Equal exposure: use the first three distinct named turns on both sides.
      const arms: Arm[] = ['mentioned'];
      if (lines.length >= 3) {
        const sample = lines.slice(0, 3);
        const speakers = new Set(sample.map((l) => l.speaker));
        arms.push(speakers.size > 1 ? 'exchange' : 'single');
        if (speakers.size > 1 && sample.some((l) => l.text.includes('我们' + name))) arms.push('self');
      }
      picks.push({
        target: target.id,
        sources: [...new Set(sources.map((s) => s.meeting))],
        identity: directory('client', name, entity, target.id),
        arms,
        confirmed: target.subjects.some((s) => s.entity === entity && s.name === name),
      });
    }
  }
  return (covered: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const result = { mentioned: counts(), single: counts(), exchange: counts(), self: counts() };
    const seen = new Set<string>();
    for (const p of picks) {
      if (covered.has(p.target)) continue;
      for (const arm of p.arms) {
        const count = result[arm],
          key = arm + ':' + p.target;
        if (!seen.has(key)) count.meetings++;
        seen.add(key);
        count.links++;
        if (p.confirmed) count.confirmedSubject++;
        const identity = p.identity;
        if (p.confirmed && identity.state === 'missing') count.confirmedMissing++;
        if (identity.state !== 'canonical' && identity.state !== 'alias') {
          count[identity.state]++;
          continue;
        }
        const denied = (m: string) => deny.has(m + ':' + identity.id);
        if (denied(p.target) || p.sources.every(denied)) {
          count.veto++;
          continue;
        }
        const actual = refs.filter(
          (r) => r.meetingId === p.target && r.kind === 'client' && !deny.has(p.target + ':' + r.scopeId),
        );
        count[
          !actual.length ? 'unknown' : actual.some((r) => r.scopeId === identity.id) ? 'hit' : 'different'
        ]++;
      }
    }
    return result;
  };
}

export type SubjectAnchor = {
  name: string;
  entity: string;
  kind: 'client' | 'project';
  turn: number;
  quote: string;
  object: string;
};
type Encounter = Example & {
  anchors: SubjectAnchor[];
  unlinked: Set<string>;
  unsupported: boolean;
  quotes: string;
};
const outcomes = () => ({
  meetings: 0,
  links: 0,
  prior: 0,
  priorWork: 0,
  later: 0,
  laterWork: 0,
  missing: 0,
  conflict: 0,
  hierarchy: 0,
  stale: 0,
  resolvable: 0,
  laterRegistered: 0,
  hit: 0,
  different: 0,
  unknown: 0,
  veto: 0,
  unmatched: 0,
});
const arms = () => ({
  literal: outcomes(),
  contextual: outcomes(),
  action: outcomes(),
  namedAction: outcomes(),
});
const distinct = (a: string, b: string) => {
  const x = compact(a),
    y = compact(b);
  return !x.includes(y) && !y.includes(x);
};

// Propose a name from this run alone, even if there has never been a Scope.
// Later occurrences are outcomes, never features. The action check requires
// a distinct turn, but cannot establish who the speaker represents.
function encounters(d: Encounter, turns: Stage0Turn[], actions: Teams['first']) {
  const people = actions.get(d.id) ?? [];
  const groups = new Map<string, SubjectAnchor[]>();
  for (const a of d.anchors) {
    const group = groups.get(a.name) ?? [];
    group.push(a);
    groups.set(a.name, group);
  }
  return [...groups].flatMap(([name, group]) => {
    const { entity, kind } = group[0];
    if (group.some((a) => a.entity !== entity || a.kind !== kind)) return [];
    const mentions = turns.filter((t) => {
      const text = norm(t.text);
      return text.includes(name) && tokenized(text).has(name);
    });
    if (!mentions.length || mentions.some((t) => veto.test(norm(t.text)))) return [];
    const claims = group.flatMap(({ quote, turn, object }) => {
      if (veto.test(quote)) return [];
      const literal = quote.includes(name) && tokenized(quote).has(name);
      if (!literal && !mentions.some((t) => t.n !== turn && distinct(t.text, quote))) return [];
      if (!eligibleSubject(name, literal ? quote : norm(mentions[0].text), quote)) return [];
      const terms = workTerms(object, name, quote);
      const echoes = people.filter(
        (p) =>
          p.at === d.at &&
          p.turn !== turn &&
          distinct(p.quote, quote) &&
          !veto.test(p.quote) &&
          terms.some((w) => p.quote.includes(w) && p.statement.includes(w)),
      );
      return [
        {
          literal,
          quote,
          terms,
          action: !!echoes.length,
          namedAction: echoes.some((p) => p.quote.includes(name) && p.statement.includes(name)),
        },
      ];
    });
    if (!claims.length) return [];
    const modes: (keyof ReturnType<typeof arms>)[] = [
      claims.some((a) => a.literal) ? 'literal' : 'contextual',
    ];
    if (claims.some((a) => a.action)) modes.push('action');
    if (claims.some((a) => a.namedAction)) modes.push('namedAction');
    return [{ meeting: d.id, when: d.when, at: d.at, entity, kind, name, claims, modes }];
  });
}

export function prepareContinuity(
  workspace: string,
  rows: { example?: Encounter }[],
  turns: ReadonlyMap<string, Stage0Turn[]>,
  catalog: Input['catalog'],
  registry: PartyRegistry | undefined,
  first: boolean,
  teams?: Teams,
) {
  const actions: Teams['first'] = (first ? teams?.first : teams?.back) ?? new Map();
  const candidates = rows.flatMap(({ example: d }) =>
    d ? encounters(d, turns.get(d.id) ?? [], actions) : [],
  );
  const directory = catalog.filter((s) => s.workspace === workspace);
  const audit = rows.flatMap(({ example: d }) => {
    if (!d?.quotes) return [];
    const labels = directory.filter(
      (s) =>
        s.status === 'active' &&
        d.unlinked.has(norm(s.name)) &&
        (!first || (s.createdAt && s.createdAt < d.when)),
    );
    return [
      {
        meeting: d.id,
        linked: !!d.anchors.length,
        unsupported: d.unsupported,
        unlinked: !!d.unlinked.size,
        unlinkedProject: labels.some((s) => s.kind === 'project'),
        unlinkedClient: labels.some((s) => s.kind === 'client'),
        projectEndpoint: d.anchors.some((a) => a.kind === 'project'),
        clientEndpoint: d.anchors.some((a) => a.kind === 'client'),
        proposed: candidates.some((c) => c.meeting === d.id),
        supported: candidates.some((c) => c.meeting === d.id && c.modes.includes('action')),
      },
    ];
  });
  const plans = candidates.map((c) => {
    const resolve = stagePartyDirectory(workspace, directory, registry, first ? c.when : undefined);
    const identity = resolve(c.kind, c.name, c.entity, c.meeting);
    // Only a unique active primary name can corroborate a discovery after
    // the fact. This name comparison never overrides a hierarchy or identity veto.
    const names = directory.filter(
      (s) => norm(s.name) === c.name || s.aliases?.some((a) => norm(a) === c.name),
    );
    const current =
      names.length === 1 &&
      names[0].kind === c.kind &&
      names[0].status === 'active' &&
      norm(names[0].name) === c.name
        ? { ...names[0] }
        : undefined;
    const comparable = candidates.flatMap((s) => {
      if (s.meeting === c.meeting || s.name !== c.name || s.entity !== c.entity || s.kind !== c.kind)
        return [];
      const before = !first || s.at < c.when;
      if (!before && s.when <= c.at) return [];
      const pairs = c.claims.flatMap((a) =>
        s.claims.filter((b) => distinct(a.quote, b.quote)).map((b) => ({ a, b })),
      );
      if (!pairs.length) return [];
      return [{ before, work: pairs.some(({ a, b }) => a.terms.some((w) => b.terms.includes(w))) }];
    });
    return { ...c, identity, current, comparable };
  });
  return (covered: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const subjects = {
      located: 0,
      linked: 0,
      unsupported: 0,
      unlinked: 0,
      unlinkedProject: 0,
      unlinkedClient: 0,
      projectEndpoint: 0,
      clientEndpoint: 0,
      proposed: 0,
      supported: 0,
    };
    for (const { meeting, ...flags } of audit) {
      if (covered.has(meeting)) continue;
      subjects.located++;
      for (const k of Object.keys(flags) as (keyof typeof flags)[]) if (flags[k]) subjects[k]++;
    }
    const summary = { subjects, project: arms(), client: arms() };
    const seen = new Set<string>();
    for (const p of plans) {
      if (covered.has(p.meeting)) continue;
      for (const mode of p.modes) {
        const out = summary[p.kind][mode];
        const key = JSON.stringify([p.kind, mode, p.meeting]);
        if (!seen.has(key)) out.meetings++;
        seen.add(key);
        out.links++;
        const { state } = p.identity;
        if (state === 'canonical' || state === 'alias') out.resolvable++;
        else out[state]++;
        if (p.comparable.some((s) => s.before)) out.prior++;
        if (p.comparable.some((s) => s.before && s.work)) out.priorWork++;
        if (p.comparable.some((s) => !s.before)) out.later++;
        if (p.comparable.some((s) => !s.before && s.work)) out.laterWork++;
        const s = p.current;
        if (!s) {
          out.unmatched++;
          continue;
        }
        if (first && s.createdAt && s.createdAt > p.at) out.laterRegistered++;
        const actual = refs.filter((r) => r.meetingId === p.meeting && r.kind === p.kind);
        out[
          deny.has(p.meeting + ':' + s.id)
            ? 'veto'
            : !actual.length
              ? 'unknown'
              : actual.some((r) => r.scopeId === s.id)
                ? 'hit'
                : 'different'
        ]++;
      }
    }
    return summary;
  };
}
