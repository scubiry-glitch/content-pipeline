import type { MeetingSubjectFact } from '../../content-library/index.js';
import type { BusinessNode } from './projectFacts.js';

export type BusinessMeeting = {
  id: string;
  when: string;
  family?: string;
  title: string;
  text: string;
  goals: string[];
  decisionSummary?: string;
  subjectFacts?: MeetingSubjectFact[];
  affected?: string[];
  nodes: BusinessNode[];
  links: Set<string>;
  targets?: Set<string>;
};
export type BusinessScope = {
  commissionKey?: string;
  id: string;
  kind: 'project' | 'client';
  status: string;
  entityId?: string | null;
  description?: string | null;
  name: string;
  aliases?: string[];
};
type Binding = { meetingId: string; scopeId: string; boundAt?: string };
type Choice = {
  meeting: string;
  scope: string;
  reason: 'execution' | 'continuation' | 'history' | 'subject';
  factIds?: string[];
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const veto = /仅提及|只举例|例如|备选|不参与|不属于|不涉及|无关|不归属|排除在外/;
const stop = new Set([
  '项目',
  '公司',
  '集团',
  '产品',
  '业务',
  '问题',
  '计划',
  '需要',
  '完成',
  '进行',
  '工作',
  '会议',
  '讨论',
  '确定',
  '推进',
  '方案',
  '后续',
  '相关',
  '负责',
  '确认',
  '安排',
  '平台',
  '合作',
  '管理',
]);
const terms = (text: string) =>
  new Set(
    [...segmenter.segment(norm(text))]
      .filter((w) => w.isWordLike && w.segment.length > 1 && !stop.has(w.segment))
      .map((w) => w.segment),
  );
function prepare(m: BusinessMeeting) {
  const actions = m.nodes.filter((n) => n.kind === 'mn.commitment' && n.actor);
  const decisions = new Set(actions.map((n) => n.decision).filter(Boolean));
  const roles = new Set(actions.map((n) => n.actor!));
  const goals = m.goals.map(norm);
  const nodes = m.nodes
    .filter((n) => n.kind === 'mn.decision' || n.kind === 'mn.commitment')
    .map((n) => ({
      key: n.key,
      kind: n.kind,
      text: norm(n.text),
      owner: n.kind === 'mn.commitment' ? !!n.actor : decisions.has(n.key),
    }));
  const text = norm(m.text);
  const title = norm(m.title);
  const compact = text.replace(/\s+/g, '');
  const subjectFacts = m.subjectFacts?.filter((f) => {
    if (
      f.meetingId !== m.id ||
      !f.id ||
      !f.subject?.trim() ||
      !f.object?.trim() ||
      !f.predicate?.trim() ||
      !Number.isFinite(f.confidence) ||
      f.confidence < 0.65 ||
      !f.quote
    )
      return false;
    const quote = norm(f.quote).replace(/\s+/g, '');
    const supported = [f.subject, f.object].some((label) => {
      const key = norm(label).replace(/\s+/g, '');
      return key.length >= 2 && quote.includes(key);
    });
    return supported && quote.length >= 6 && compact.includes(quote) && !veto.test(quote);
  });
  const avoid = [title, ...text.split(/[。!?;\n]/), ...goals, ...nodes.map((n) => n.text)].filter((t) =>
    veto.test(t),
  );
  return {
    ...m,
    title,
    text,
    subjectFacts,
    roles,
    goals,
    actions: nodes,
    avoid,
    objectives: terms(goals.join(' ')),
    responsibilities: actions.map((n) => ({ actor: n.actor, words: terms(n.text), key: n.key })),
    terms: terms([...goals, ...nodes.map((n) => n.text)].join(' ')),
    fingerprint: m.family ?? text.replace(/\s+/g, ''),
  };
}
type Prepared = ReturnType<typeof prepare>;
function evidence(m: Prepared, name: string) {
  if (m.avoid.some((t) => t.includes(name))) return;
  const contains = (s: string) => {
    if (!s.includes(name)) return false;
    if (!/^[a-z0-9]+$/.test(name)) return true;
    return s.split(/[^a-z0-9]+/).includes(name);
  };
  const mentioned = contains(m.text);
  const actions = m.actions.filter((a) => contains(a.text));
  const actionsIds = new Set(actions.map((a) => a.key));
  const owners = m.nodes.filter(
    (n) =>
      n.kind === 'mn.commitment' &&
      n.actor &&
      (actionsIds.has(n.key) || (!!n.decision && actionsIds.has(n.decision))),
  );
  const chain = m.nodes.some(
    (n) => n.kind === 'mn.commitment' && n.decision && actionsIds.has(n.decision) && actionsIds.has(n.key),
  );
  const goal = m.goals.some((g) => contains(g));
  const title = contains(m.title);
  const affiliation = owners.some((n) => n.organization && norm(n.organization) === name);
  // Local execution can be established by the organization itself. It cannot establish a person's identity.
  const localAction = actions.some(
    (a) =>
      a.kind === 'mn.commitment' && [...terms(a.text.replaceAll(name, ' '))].some((t) => m.objectives.has(t)),
  );
  const owned = actions.some((n) => n.owner);
  // Goals, title and nodes are different views of one source. Require a grounded operational fact.
  const direct = mentioned && actions.length > 0 && (chain || (owned && (goal || title)) || (title && goal));
  const distinct = new Set(actions.map((a) => a.text));
  return {
    name,
    anchored: mentioned && title && actions.length > 0,
    direct,
    mentioned,
    owners,
    owned,
    title,
    goal,
    participant:
      mentioned &&
      ((localAction && goal) ||
        (owned &&
          (distinct.size >= 2 ||
            affiliation ||
            goal ||
            title ||
            m.affected?.some((label) => norm(label) === name)))),
    competing: actions.length > 0 && (title || goal || owned),
  };
}
function related(m: Prepared, p: Prepared) {
  const shared = [...m.terms].filter((t) => p.terms.has(t)).length;
  const actor = [...m.roles].some((id) => p.roles.has(id));
  const edge = m.links.has(p.id);
  if (shared < 2 || (!actor && !edge)) return;
  return { edge, actor, score: shared / Math.sqrt(m.terms.size * p.terms.size) };
}
function sameMandate(m: Prepared, p: Prepared, owners: BusinessNode[]) {
  const shared = (a: Set<string>, b: Set<string>) => [...a].filter((t) => b.has(t)).length;
  if (shared(m.objectives, p.objectives) < 2) return false;
  return p.responsibilities.some(
    (old) =>
      owners.some((n) => n.key === old.key) &&
      m.responsibilities.some((now) => {
        if (old.actor !== now.actor) return false;
        const common = shared(old.words, now.words);
        return common >= 2 && common * 2 >= Math.min(old.words.size, now.words.size);
      }),
  );
}
// Pure replay. Direct evidence may travel one hop. Never feed propagated or automatic tags back.
export function businessPlan(
  meetings: BusinessMeeting[],
  scopes: BusinessScope[],
  history: Binding[],
  excluded: ReadonlySet<string>,
  recall?: ReadonlyMap<string, { scopeId: string; action: string } | undefined>,
) {
  const docs = meetings.map(prepare);
  const owners = new Map<string, Set<string>>();
  const names = new Map(
    scopes.map((s) => [
      s.id,
      [...new Set([s.name, ...(s.aliases ?? [])].map(norm))].filter((n) => n.length >= 2 && !stop.has(n)),
    ]),
  );
  for (const [id, ns] of names)
    for (const n of ns) {
      if (!owners.has(n)) owners.set(n, new Set());
      owners.get(n)!.add(id);
    }
  const active = scopes.filter((s) => s.status === 'active');
  const direct = new Map<string, Set<string>>();
  type Signal = NonNullable<ReturnType<typeof evidence>> & { factIds: string[] };
  const seen = new Map<string, Map<string, Signal>>();
  const allowed = (m: Prepared, s: string) => !excluded.has(m.id + ':' + s);
  for (const m of docs) {
    const row = new Map<string, Signal>();
    seen.set(m.id, row);
    const ids = new Set<string>();
    for (const s of active) {
      if (!allowed(m, s.id)) continue;
      const signals = names
        .get(s.id)!
        .filter((n) => owners.get(n)?.size === 1)
        .map((n) => evidence(m, n));
      if (signals.some((x) => !x)) continue;
      const hit =
        signals.find((x) => x?.direct) ??
        signals.find((x) => x?.competing) ??
        signals.find((x) => x?.mentioned) ??
        signals[0];
      if (!hit) continue;
      // Compare identities across all confirmed aliases, without changing which actor is used for continuity.
      const facts = m.subjectFacts?.filter((f) => signals.some((x) => x?.name === norm(f.subject))) ?? [];
      const identities = new Set([s.entityId, ...facts.map((f) => f.subjectEntityId)].filter(Boolean));
      const factIds =
        identities.size > 1
          ? []
          : facts
              .filter((f) => signals.some((x) => x?.anchored && x.name === norm(f.subject)))
              .map((f) => f.id);
      row.set(s.id, { ...hit, factIds });
      if (s.kind === 'client') {
        if (hit.direct || hit.participant) ids.add(s.id);
      } else if (!recall) {
        if (hit.direct) ids.add(s.id);
      } else {
        const guess = recall.get(m.id);
        if (
          guess?.scopeId === s.id &&
          hit.mentioned &&
          ((guess.action === 'bind' && hit.owned) || (hit.direct && hit.title && hit.goal))
        )
          ids.add(s.id);
      }
    }
    const competing = active.filter((s) => s.kind === 'project' && row.get(s.id)?.competing);
    if (competing.length > 1) for (const s of competing) ids.delete(s.id);
    direct.set(m.id, ids);
  }
  const result: Choice[] = [];
  for (const m of docs) {
    const votes = new Map<string, Set<string>>();
    const choices = new Map<string, Choice['reason']>();
    const row = seen.get(m.id)!;
    for (const id of direct.get(m.id)!) choices.set(id, 'execution');
    for (const p of docs) {
      if (
        !m.when ||
        !p.when ||
        p.when >= m.when ||
        !p.fingerprint ||
        p.fingerprint === m.fingerprint ||
        p.id === m.id
      )
        continue;
      const match = related(m, p);
      if (!match) continue;
      const prior = history.filter(
        (b) => b.meetingId === p.id && b.boundAt && b.boundAt < m.when && allowed(p, b.scopeId),
      );
      const source = new Set([...direct.get(p.id)!, ...prior.map((b) => b.scopeId)]);
      const conflict =
        [...source].filter((id) => active.some((s) => s.kind === 'project' && s.id === id)).length > 1;
      for (const id of source) {
        if (!row.has(id) || choices.has(id)) continue;
        if (conflict && active.some((s) => s.id === id && s.kind === 'project')) continue;
        const owners = seen.get(p.id)?.get(id)?.owners ?? [];
        const responsible = owners.some(
          (n) =>
            m.roles.has(n.actor!) &&
            (!match.edge ||
              !m.targets ||
              m.targets.has(n.key) ||
              (!!n.decision && m.targets.has(n.decision))),
        );
        if (owners.length && !responsible) continue;
        if (responsible && match.edge && match.score >= 0.18) choices.set(id, 'continuation');
        else if (
          (row.get(id)?.mentioned &&
            match.score >= 0.2 &&
            (match.edge || responsible || prior.some((b) => b.scopeId === id))) ||
          (responsible && prior.some((b) => b.scopeId === id) && sameMandate(m, p, owners))
        ) {
          if (!votes.has(id)) votes.set(id, new Set());
          votes.get(id)!.add(p.fingerprint);
        }
      }
    }
    for (const [id, sources] of votes) if (sources.size >= 2 && !choices.has(id)) choices.set(id, 'history');
    // Subject facts describe this meeting only. Never use them as a prior label or a propagation seed.
    for (const [id, hit] of row) {
      if (
        hit?.factIds.length &&
        !choices.has(id) &&
        (active.some((s) => s.id === id && s.kind === 'client') || recall?.get(m.id)?.scopeId === id)
      )
        choices.set(id, 'subject');
    }
    const contenders = active.filter(
      (s) => s.kind === 'project' && (row.get(s.id)?.competing || choices.has(s.id)),
    );
    for (const [scope, reason] of choices) {
      const candidate = active.find((s) => s.id === scope);
      if (
        candidate &&
        (candidate.kind === 'client' ||
          (contenders.length === 1 && (!recall || recall.get(m.id)?.scopeId === scope)))
      )
        result.push({
          meeting: m.id,
          scope,
          reason,
          ...(reason === 'subject' ? { factIds: row.get(scope)!.factIds } : {}),
        });
    }
  }
  return result;
}
