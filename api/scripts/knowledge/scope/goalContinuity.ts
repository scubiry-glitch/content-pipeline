import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Entry = BusinessMeeting & { workspace: string };
type Link = {
  meeting: string;
  scope: string;
  prior: string;
  from: string;
  to: string;
  support: string[];
  sameActor: boolean;
  reason: 'objective' | 'action' | 'decision';
};
type Party = ReturnType<typeof spokenDirectory>['parties'][number];
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (s: string) => norm(s).replace(/\s+/g, '');
const veto = /不参与|不涉及|不属于|不归属|排除在外|不再合作|无关|未入选/;
const context = /仅提及|举例|比如|例如|备选|参照|参考|借鉴|类比/;
const allowed = (t: string) => !veto.test(t) && !context.test(t);
function prepare(d: Entry, hidden: ReadonlySet<string>, directory: Party[]) {
  const title = norm(d.title);
  const lines = norm(d.text.replace(/<!--[\s\S]*?-->/g, ''))
    .split(/[。!?;\n]/)
    .map((t) => t.trim())
    .filter((t) => t && t !== title);
  const statements = [...new Set(lines.filter(allowed))];
  const body = statements.join('。');
  const goal = d.goals.map(norm);
  const terms = (text: string) =>
    workTerms(text, '_', body).filter((t) => !hidden.has(t) && !/^[0-9]+$/.test(t));
  const nodes = d.nodes.flatMap((n) => {
    if (!n.key || !n.sourceText || !['mn.decision', 'mn.commitment'].includes(n.kind)) return [];
    const value = norm(n.sourceText);
    return [{ ...n, value, terms: allowed(value) ? terms(value) : [] }];
  });
  const goals = new Set(goal.filter(allowed).flatMap(terms));
  const actions = new Set(nodes.flatMap((n) => n.terms));
  const excluded = [...lines, ...goal, title, ...nodes.map((n) => n.value)].filter((t) => veto.test(t));
  const candidates = directory.flatMap(({ s, locate }) => {
    if (!locate(body)) return [];
    const mentions = statements.filter((t) => locate(t));
    const heading = allowed(title) && !!locate(title);
    const focus = goal.some((t) => allowed(t) && locate(t));
    const named = nodes.filter((n) => n.terms.length && locate(n.value));
    const score =
      Number(heading) * 2 + Number(focus) + Math.log2(1 + named.length) + Math.log2(1 + mentions.length);
    return [{ s, score, heading, focus, named, mentions, blocked: excluded.some((t) => locate(t)) }];
  });
  const leads = ['client', 'project'].flatMap((kind) => {
    const [best, next] = candidates.filter((t) => t.s.kind === kind).sort((a, b) => b.score - a.score);
    if (
      !best ||
      best.blocked ||
      best.s.status !== 'active' ||
      best.mentions.length < 2 ||
      (next && best.score - next.score < 1) ||
      (!best.heading && !best.focus && !best.named.length)
    )
      return [];
    if (kind === 'project' && next && (next.heading || next.focus || next.named.length)) return [];
    return [best];
  });
  const original = compact(body);
  return {
    id: d.id,
    when: d.when,
    family: d.family || original,
    original,
    title,
    nodes,
    goals,
    actions,
    leads,
  };
}
type Doc = ReturnType<typeof prepare>;
type Lead = Doc['leads'][number];

// Count each visible family once. A future meeting must not make a term look
// common (or rare) at the time of the original decision.
function vocabulary() {
  const families = new Set<string>();
  const counts = new Map<string, Set<string>>();
  return {
    include(d: Doc) {
      families.add(d.family);
      for (const word of [...d.goals, ...d.actions]) {
        if (!counts.has(word)) counts.set(word, new Set());
        counts.get(word)!.add(d.family);
      }
    },
    specific(word: string) {
      return (counts.get(word)?.size ?? 0) <= Math.max(2, families.size / 10);
    },
  };
}
function evidence(
  d: Doc,
  prior: Doc,
  target: Lead,
  source: Lead,
  specific: (s: string) => boolean,
): Link | undefined {
  const shared = [...d.goals].filter((t) => prior.actions.has(t) && specific(t));
  if (shared.length < 2) return;
  const near = (l: Lead, term: string) => l.mentions.some((s) => s.includes(term));
  const pairs = d.nodes
    .flatMap((a) =>
      prior.nodes.flatMap((b) => {
        const common = a.terms.filter((t) => b.terms.includes(t) && specific(t));
        const core = common.filter((t) => shared.includes(t));
        if (!core.length) return [];
        const actor = !!a.actor && a.actor === b.actor;
        const named = target.named.includes(a) && source.named.includes(b);
        const grounded = core.some((t) => near(target, t) && near(source, t));
        if (!named && !grounded) return [];
        const decision =
          actor &&
          a.decision &&
          b.decision &&
          d.nodes.some(
            (n) =>
              n.kind === 'mn.decision' && n.key === a.decision && n.terms.some((t) => shared.includes(t)),
          ) &&
          prior.nodes.some(
            (n) =>
              n.kind === 'mn.decision' && n.key === b.decision && n.terms.some((t) => shared.includes(t)),
          );
        const reason = decision
          ? ('decision' as const)
          : common.length >= 2 && grounded
            ? ('action' as const)
            : shared.length >= 4
              ? ('objective' as const)
              : undefined;
        if (!reason) return [];
        const score =
          Number(!!decision) * 4 + Number(named) + Number(grounded) + Number(actor) + common.length;
        return [{ a, b, actor, reason, score }];
      }),
    )
    .sort((x, y) => y.score - x.score || x.a.key.localeCompare(y.a.key) || x.b.key.localeCompare(y.b.key));
  const pair = pairs[0];
  if (!pair) return;
  const support = prior.nodes.filter((n) => n.terms.some((t) => shared.includes(t))).map((n) => n.key);
  return {
    meeting: d.id,
    prior: prior.id,
    scope: target.s.id,
    from: pair.a.key,
    to: pair.b.key,
    support,
    sameActor: pair.actor,
    reason: pair.reason,
  };
}

// Only verified roster identities and actual node statements enter this step.
// No training bindings, inferred links or held-out labels are accepted here.
export function goalContinuity(
  ws: string,
  docs: Entry[],
  scopes: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  ranks: ReadonlyMap<string, string>,
  first: boolean,
): Link[] {
  const clients = spokenDirectory(scopes, protectedNames);
  const projects = spokenDirectory(scopes, protectedNames, 'project');
  const directory = [...clients.parties, ...projects.parties];
  const hidden = new Set([...protectedNames.map(norm), ...clients.labels.map((l) => l.n)]);
  const rows = docs
    .filter((d) => ws && d.workspace === ws && d.when && d.text.trim())
    .map((d) => prepare(d, hidden, directory))
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const corpus = vocabulary();
  if (!first) rows.forEach(corpus.include);
  const links: Link[] = [];
  let cursor = 0;
  for (const d of rows) {
    if (first) while (cursor < rows.length && rows[cursor].when < d.when) corpus.include(rows[cursor++]);
    for (const leader of d.leads) {
      const { id, kind, name } = leader.s;
      if (deny.has(d.id + ':' + id)) continue;
      if (kind === 'project' && (!leader.heading || !d.title.includes(norm(name)) || ranks.get(d.id) !== id))
        continue;
      const possible = rows.flatMap((p) => {
        if (
          p.family === d.family ||
          d.original === p.original ||
          (first && p.when >= d.when) ||
          deny.has(p.id + ':' + id)
        )
          return [];
        const source = p.leads.find((l) => l.s.id === id);
        if (!source || (kind === 'project' && ranks.get(p.id) !== id)) return [];
        return evidence(d, p, leader, source, corpus.specific) ?? [];
      });
      if (possible.length)
        links.push(
          possible.sort(
            (a, b) =>
              Number(b.sameActor) - Number(a.sameActor) ||
              b.support.length - a.support.length ||
              a.prior.localeCompare(b.prior),
          )[0],
        );
    }
  }
  return links;
}
