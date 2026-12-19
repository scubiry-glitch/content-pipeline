import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { discoveredGroupId, type SubjectClaim } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (v: string) => norm(v).replace(/\s+/g, '');
const withdrawal = /不参与|不属于|不涉及|无关|排除|取消合作|不再合作/;
const avoided =
  /仅提及|仅供|无需|不需要|不必|不向|参考|参照|对比|相比|举例|比如|例如|备选|未选|不参与|不属于|不涉及|无关|排除|取消合作|不再合作/;
const has = (s: string, n: string) =>
  s.includes(n) && (!/^[a-z0-9]+$/.test(n) || s.split(/[^a-z0-9]+/).includes(n));
const useful = (s: string) =>
  s.length >= 2 &&
  s.length <= 80 &&
  /\p{L}/u.test(s) &&
  !/^(项目|公司|集团|总部|单位|客户|银行|相关方|合作方|行业|市场|产品|部门|政府|平台|供应商|机构|企业|组织|团队|我们|对方|我方|本公司|甲方|乙方|其他)$/.test(
    s,
  );
type Proof = { clauses?: number[]; meeting: string; nodes: string[]; evidence: string[]; actor?: string };
type Link = Proof & { scope: string };
type Group = Proof & { name: string; kind: 'client'; id: string; sourceId: string };
type Action = {
  key: string;
  quote: string;
  text: string;
  actor?: string;
  decision: boolean;
  implements?: string;
};
function prepare(m: BusinessMeeting) {
  const body = compact(m.text);
  const raw = norm(m.text);
  const source = raw.replace(/[^\S\n]/g, '');
  const goals = [m.title, ...m.goals].map(norm);
  const actions = m.nodes.flatMap((n) => {
    if (!n.key || !n.quote || !['mn.commitment', 'mn.decision'].includes(n.kind)) return [];
    const quote = norm(n.quote),
      text = norm(n.text);
    if (
      compact(quote).length < 6 ||
      !body.includes(compact(quote)) ||
      avoided.test(quote) ||
      avoided.test(text)
    )
      return [];
    const exact = quote.replace(/[^\S\n]/g, '');
    const at = source.indexOf(exact);
    if (at < 0) return [];
    const prefix = source
      .slice(Math.max(0, at - 70), at)
      .split(/[。!?;\n]/)
      .pop()!;
    const suffix = source.slice(at + exact.length, at + exact.length + 70).split(/[。!?;\n]/)[0];
    if (avoided.test(prefix + exact + suffix)) return [];
    return [
      { key: n.key, quote, text, actor: n.actor, implements: n.decision, decision: n.kind === 'mn.decision' },
    ];
  });
  const excluded = [...goals, ...m.nodes.map((n) => norm(n.text)), ...norm(m.text).split(/[。!?;\n]/)].filter(
    (t) => withdrawal.test(t),
  );
  const clauses = raw.split(/[。!?;\n]/);
  const executions = m.nodes
    .filter((t) => t.key && t.originalAction && ['mn.decision', 'mn.commitment'].includes(t.kind))
    .map((t) => ({ ...t, text: norm(t.text) }));
  return {
    clauses,
    executions,
    id: m.id,
    when: m.when,
    body,
    family: m.family || body,
    goals,
    actions,
    excluded,
  };
}
type Doc = ReturnType<typeof prepare>;

// The role is participation in a particular action. The person responsible
// for the action does not automatically represent the named organization.
function groundedTerms(action: string, clause: string) {
  const terms = workTerms(action, ' ', clause);
  // Preserve a verbatim compound even if the Chinese tokenizer split its tail
  // into individual characters. Never span a removed organization name.
  const runs = new Set(terms);
  for (const term of terms) {
    for (let i = action.indexOf(term); i >= 0; i = action.indexOf(term, i + term.length)) {
      const phrase = action.slice(i, i + 4);
      if (phrase.length === 4 && /^\p{Script=Han}+$/u.test(phrase) && clause.includes(phrase))
        runs.add(phrase);
    }
  }
  return [...runs];
}
function witness(d: Doc, action: Action, name: string, labels: string[], aliases: Set<string>) {
  const strip = (text: string) => labels.reduce((s, n) => s.replaceAll(n, ' '), text);
  const hit = (text: string) =>
    has(
      labels.filter((n) => n !== name && n.includes(name)).reduce((s, n) => s.replaceAll(n, ' '), text),
      name,
    );
  if (!hit(action.quote) || d.excluded.some(hit)) return;
  const named = hit(action.text);
  if (labels.some((n) => !aliases.has(n) && !name.includes(n) && has(action.text, n))) return;
  const clauses = action.quote.split(/[。!?;\n]/).filter(hit);
  for (const clause of clauses) {
    if (labels.some((n) => !aliases.has(n) && !name.includes(n) && has(clause, n))) continue;
    const terms = groundedTerms(strip(action.text), strip(clause));
    if (!terms.length) continue;
    const goal = d.goals.some(hit);
    const object = d.goals.some((g) => terms.some((t) => has(strip(g), t)));
    const specific = terms.some((t) => t.length >= 3) || terms.length >= 2;
    const owned = action.decision || !!action.actor;
    if (!named && (!specific || !owned || !goal)) continue;
    const task =
      action.decision && named && specific
        ? d.actions.find(
            (t) =>
              !t.decision &&
              t.actor &&
              t.implements === action.key &&
              !labels.some(
                (n) => !aliases.has(n) && !name.includes(n) && (has(t.text, n) || has(t.quote, n)),
              ) &&
              terms.some((term) => has(t.text, term) && has(t.quote, term) && term.length >= 3),
          )
        : undefined;
    return {
      d,
      task,
      action,
      terms,
      named,
      focused: goal || object,
      strong: named && owned && (action.decision ? hit(d.goals[0]) || !!task : goal || (specific && object)),
    };
  }
}

// Recheck a focal party against distinct original sentences. This path
// cannot establish a new identity or serve as a cross-meeting witness.
function focusedParty(
  d: Doc,
  name: string,
  labels: string[],
  aliases: Set<string>,
  current: BusinessScope,
  owners: Map<string, Set<BusinessScope>>,
): Link | undefined {
  const longer = labels.filter((n) => n !== name && n.includes(name));
  const hit = (s: string) =>
    has(
      longer.reduce((v, n) => v.replaceAll(n, ' '), s),
      name,
    );
  if (!d.goals.some(hit) || d.excluded.some(hit)) return;
  const rivals = labels.filter(
    (n) =>
      !aliases.has(n) && !name.includes(n) && [...(owners.get(n) ?? [])].some((s) => s.kind === 'client'),
  );
  if (rivals.some((n) => d.goals.some((g) => has(g, n)) && d.executions.some((t) => has(t.text, n)))) return;
  const strip = (v: string) => labels.reduce((s, n) => s.replaceAll(n, ' '), v);
  const snippets = d.clauses.flatMap((s, i) => {
    if (!hit(s) || avoided.test(s)) return [];
    const at = s.indexOf(name);
    const phrase = s.slice(Math.max(0, at - 65), at + name.length + 65);
    if (rivals.some((n) => has(phrase, n))) return [];
    return [{ phrase: compact(phrase), i }];
  });
  if (snippets.length < 2) return;
  for (const t of d.executions) {
    if (!hit(t.text) || avoided.test(t.text) || rivals.some((n) => has(t.text, n))) continue;
    const action = strip(t.text);
    for (const s of snippets) {
      const terms = groundedTerms(action, strip(s.phrase));
      if (terms.length < 2 && !terms.some((v) => v.length >= 3)) continue;
      const other = snippets.find((p) => !s.phrase.includes(p.phrase) && !p.phrase.includes(s.phrase));
      if (!other) continue;
      return {
        meeting: d.id,
        scope: current.id,
        evidence: [d.id],
        nodes: [t.key],
        actor: t.actor,
        clauses: [s.i, other.i],
      };
    }
  }
}

// Claims nominate names only. Both sides must independently attest the work
// in their own action and transcript. No member labels or predicted groups.
export function anchoredParties(
  ws: string,
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  claims: SubjectClaim[],
  reserved: string[],
  protectedNames: string[],
  first: boolean,
) {
  const links: Link[] = [],
    groups: Group[] = [];
  if (!ws) return { links, groups };
  const rows = docs
    .filter((m) => m.when && m.text.trim())
    .map(prepare)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const byId = new Map(rows.map((m) => [m.id, m]));
  const owners = new Map<string, Set<BusinessScope>>();
  for (const scope of catalog)
    for (const label of [scope.name, ...(scope.aliases ?? [])].map(norm).filter(useful)) {
      if (!owners.has(label)) owners.set(label, new Set());
      owners.get(label)!.add(scope);
    }
  const claimed = claims.flatMap((c) => {
    const doc = byId.get(c.meetingId),
      name = norm(c.name);
    if (!doc || c.workspaceId !== ws || !c.sourceId || !useful(name) || !doc.body.includes(compact(name)))
      return [];
    return [{ ...c, label: name, doc }];
  });
  const blocked = new Set(protectedNames.map(norm)),
    taken = new Set(reserved.map(norm));
  const seen = new Set<string>();
  for (const d of rows) {
    const visible = (v: Doc) => !first || v === d || v.when < d.when;
    const known = claimed.filter((t) => visible(t.doc));
    const labels = [...new Set([...owners.keys(), ...known.map((c) => c.label)])].sort(
      (a, b) => b.length - a.length || a.localeCompare(b),
    );
    for (const n of labels) {
      if (
        blocked.has(n) ||
        (!d.actions.some((a) => has(a.quote, n)) &&
          !(d.goals.some((g) => has(g, n)) && d.executions.some((t) => has(t.text, n))))
      )
        continue;
      const matches = [...(owners.get(n) ?? [])],
        current = matches[0];
      if (matches.length > 1 || (current && (current.kind !== 'client' || current.status !== 'active')))
        continue;
      const local = known.filter((t) => t.label === n);
      if (local.some((t) => t.kind !== 'client')) continue;
      const ids = new Set(local.flatMap((t) => (t.entityId ? [t.entityId] : [])));
      if (
        ids.size > 1 ||
        (current?.entityId && ids.size && !ids.has(current.entityId)) ||
        catalog.some((t) => t !== current && t.entityId && ids.has(t.entityId)) ||
        known.some(
          (t) =>
            t.entityId &&
            ids.has(t.entityId) &&
            t.label !== n &&
            (!current || !owners.get(t.label)?.has(current)),
        )
      )
        continue;
      if (
        !current &&
        (!local.length || taken.has(n) || [...owners.keys()].some((k) => k.includes(n) || n.includes(k)))
      )
        continue;
      const id = current?.id ?? discoveredGroupId(ws, 'client', n);
      const key = d.id + ':' + id;
      if (deny.has(key) || seen.has(key)) continue;
      const aliases = new Set(current ? [current.name, ...(current.aliases ?? [])].map(norm) : [n]);
      const actions = (p: Doc) => p.actions.flatMap((a) => witness(p, a, n, labels, aliases) ?? []);
      const own = actions(d);
      for (const target of own) {
        const second = own.find(
          (t) =>
            t.named &&
            t.action.key !== target.action.key &&
            t.action.text !== target.action.text &&
            !t.action.quote.includes(target.action.quote) &&
            !target.action.quote.includes(t.action.quote) &&
            t.action.decision !== target.action.decision,
        );
        const repeat = target.named && second && (target.action.actor || second.action.actor);
        const sameMeeting = current && (target.strong || repeat);
        const peer = sameMeeting
          ? undefined
          : rows
              .filter(
                (p) =>
                  p.family !== d.family &&
                  p.body !== d.body &&
                  visible(p) &&
                  !deny.has(p.id + ':' + id) &&
                  p.actions.some((a) => has(a.quote, n)),
              )
              .flatMap(actions)
              .find((other) => {
                if (!other.named || !(target.focused || other.focused)) return false;
                const common = target.terms.filter((t) => other.terms.includes(t));
                return (
                  common.some((t) => t.length >= 3) ||
                  common.length >= 2 ||
                  (common.length > 0 && other.strong && target.strong)
                );
              });
        if (!sameMeeting && !peer) continue;
        const proof = {
          meeting: d.id,
          actor: target.task?.actor ?? target.action.actor,
          nodes: [
            target.action.key,
            ...(target.task ? [target.task.key] : []),
            ...(peer ? [peer.action.key] : repeat && !target.strong ? [second!.action.key] : []),
          ],
          evidence: [d.id, ...(peer ? [peer.d.id] : [])].sort(),
        };
        if (current) links.push({ ...proof, scope: id });
        else groups.push({ ...proof, id, kind: 'client', name: local[0].name, sourceId: local[0].sourceId });
        seen.add(key);
        break;
      }
      if (current && !seen.has(key)) {
        const link = focusedParty(d, n, labels, aliases, current, owners);
        if (link) {
          links.push(link);
          seen.add(key);
        }
      }
    }
  }
  return { links, groups };
}
