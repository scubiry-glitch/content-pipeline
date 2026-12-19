import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';

type Binding = { meetingId: string; scopeId: string; boundAt: string };
type Ranked = { scopeId: string; action: string };
type Result = {
  meeting: string;
  scope: string;
  reason: 'responsibility' | 'agenda' | 'resumed';
  sources: string[];
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stop = new Set([
  '项目',
  '业务',
  '公司',
  '工作',
  '会议',
  '产品',
  '计划',
  '讨论',
  '完成',
  '后续',
  '方案',
  '管理',
  '推进',
  '问题',
  '任务',
  '进行',
  '负责',
  '相关',
  '需要',
  '安排',
  '确认',
  '平台',
  '合作',
  '集团',
]);
const veto = /仅提及|只举例|例如|备选|不参与|不属于|不涉及|无关|不归属|排除在外/;
const words = (texts: string[]) =>
  new Set(
    [...segmenter.segment(norm(texts.join(' ')))]
      .filter((w) => w.isWordLike && w.segment.length >= 2 && !stop.has(w.segment))
      .map((w) => w.segment),
  );
const shared = (a: Set<string>, b: Set<string>) => [...a].filter((t) => b.has(t)).length;
const contains = (text: string, name: string) =>
  text.includes(name) && (!/^[a-z0-9]+$/.test(name) || text.split(/[^a-z0-9]+/).includes(name));
function prepare(catalog: BusinessScope[]) {
  const names = catalog.map((s) => ({
    s,
    names: [...new Set([s.name, ...(s.aliases ?? [])].map(norm))].filter(
      (n) => n.length >= 2 && !stop.has(n),
    ),
  }));
  return names
    .filter((r) => r.s.status === 'active')
    .map(({ s, names: labels }) => {
      const others = names.filter((r) => r.s.id !== s.id).flatMap((r) => r.names);
      const unique = labels.filter((name) => !others.includes(name));
      const keys = unique.map((name) => ({
        name,
        longer: others.filter((o) => o.includes(name)).sort((a, b) => b.length - a.length),
      }));
      const matches = (text: string) =>
        keys.some(
          ({ name, longer }) =>
            contains(text, name) &&
            contains(
              longer.reduce((v, x) => v.replaceAll(x, ' '), text),
              name,
            ),
        );
      return { s, unique, matches };
    });
}
function episode(
  m: BusinessMeeting,
  catalog: ReturnType<typeof prepare>,
  deny: ReadonlySet<string>,
  nested: Set<string>,
) {
  const text = norm(m.text),
    title = norm(m.title),
    goals = m.goals.map(norm);
  const nodes = m.nodes
    .filter((n) => ['mn.decision', 'mn.commitment'].includes(n.kind))
    .map((n) => ({ ...n, text: norm(n.text) }));
  const negative = [title, ...goals, ...nodes.map((n) => n.text), ...text.split(/[。!?;\n]/)].filter((t) =>
    veto.test(t),
  );
  const rows = catalog.flatMap(({ s, unique, matches }) => {
    if (!unique.length || deny.has(m.id + ':' + s.id)) return [];
    const named = matches(text);
    if (!named && unique.some((n) => contains(text, n))) nested.add(m.id + ':' + s.id);
    const heading = matches(title);
    const goal = goals.some(matches);
    const acts = nodes.filter((n) => matches(n.text));
    const decisions = acts.filter((n) => n.kind === 'mn.decision');
    const jobs = acts.filter((n) => n.kind === 'mn.commitment');
    const blocked = negative.some(matches) || nested.has(m.id + ':' + s.id);
    const joint = decisions.some((d) => jobs.some((j) => j.text !== d.text));
    return [
      {
        id: s.id,
        kind: s.kind,
        named,
        heading,
        goal,
        blocked,
        joint,
        exec: acts.length > 0,
        terms: words(acts.map((n) => unique.reduce((v, k) => v.replaceAll(k, ' '), n.text))),
      },
    ];
  });
  const projects = rows.filter((r) => r.kind === 'project' && (r.heading || (r.named && (r.goal || r.exec))));
  const focus =
    projects.length === 1 &&
    projects[0].named &&
    projects[0].heading &&
    !projects[0].blocked &&
    projects[0].exec
      ? projects[0]
      : undefined;
  return {
    m,
    rows,
    focus,
    projects,
    print: m.family ?? text.replace(/\s+/g, ''),
    goals: words(goals),
    work: words(nodes.map((t) => t.text)),
    jobs: nodes
      .filter((n) => n.kind === 'mn.commitment' && n.actor)
      .map((n) => ({ actor: n.actor, terms: words([n.text]) })),
  };
}
type Episode = ReturnType<typeof episode>;
// Each pair of witnesses must support the very same obligation in this meeting.
function matchingHistory(t: Episode, past: Episode[], index: Map<string, Binding[]>, project: string) {
  const families = new Map<string, { projects: Set<string>; matches: Map<number, string> }>();
  for (const p of past) {
    const bindings = index.get(p.m.id)?.filter((b) => b.boundAt < t.m.when);
    if (!bindings?.length) continue;
    const family = families.get(p.print) ?? {
      projects: new Set<string>(),
      matches: new Map<number, string>(),
    };
    families.set(p.print, family);
    for (const b of bindings) family.projects.add(b.scopeId);
    if (shared(t.goals, p.goals) < 2) continue;
    for (const [i, job] of t.jobs.entries()) {
      if (!p.jobs.some((prior) => prior.actor === job.actor && shared(prior.terms, job.terms) >= 2)) continue;
      if (bindings.some((b) => b.scopeId !== project) || p.projects.some((r) => r.id !== project)) return [];
      if (p.rows.some((x) => x.id === project && !x.blocked)) family.matches.set(i, p.m.id);
    }
  }
  const votes = t.jobs.map((_, i) =>
    [...families.values()]
      .flatMap((f) => (f.projects.size === 1 && f.matches.has(i) ? [f.matches.get(i)!] : []))
      .sort(),
  );
  return votes.find((group) => group.length >= 2) ?? [];
}
// One call per workspace. Only current, visible facts and the supplied pre-cutoff bindings can vote.
// Semantic recall gets directly witnessed project episodes, never a previous classification result.
export function taskContinuity(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  history: Binding[],
  deny: ReadonlySet<string>,
  recall: (id: string, seeds: Binding[]) => Ranked | undefined,
) {
  const nested = new Set<string>();
  const labels = prepare(catalog);
  const all = docs
    .map((m) => episode(m, labels, deny, nested))
    .sort((a, b) => a.m.when.localeCompare(b.m.when) || a.m.id.localeCompare(b.m.id));
  const choices: Result[] = [];
  const active = new Set(
    catalog.filter((t) => t.kind === 'project' && t.status === 'active').map((t) => t.id),
  );
  const index = new Map<string, Binding[]>();
  for (const b of history) {
    if (!active.has(b.scopeId) || !b.boundAt || deny.has(b.meetingId + ':' + b.scopeId)) continue;
    if (!index.has(b.meetingId)) index.set(b.meetingId, []);
    index.get(b.meetingId)!.push(b);
  }
  const seeds = all.flatMap(({ m, focus, print }) =>
    focus && print && m.when ? [{ meetingId: m.id, scopeId: focus.id, boundAt: m.when }] : [],
  );
  const ranks = new Map<string, string>();
  for (const t of all) {
    const { m } = t;
    if (!m.when || !t.print) continue;
    const past = all.filter(
      (p) => p.m.when && p.m.when < m.when && p.print && p.print !== t.print && p.m.id !== m.id,
    );
    const prior = new Set(past.map((p) => p.m.id));
    const prediction = recall(
      m.id,
      seeds.filter((b) => prior.has(b.meetingId)),
    );
    if (prediction) ranks.set(m.id, prediction.scopeId);
    for (const r of t.rows) {
      if (r.blocked) continue;
      if (r.kind === 'client') {
        if (!r.named || !r.heading || !r.exec) continue;
        const witness = past.find((p) =>
          p.rows.some(
            (x) =>
              x.id === r.id &&
              !x.blocked &&
              x.named &&
              x.exec &&
              (x.heading || x.goal || x.joint) &&
              shared(r.terms, x.terms) >= 1,
          ),
        );
        if (r.joint || witness)
          choices.push({
            meeting: m.id,
            scope: r.id,
            reason: 'responsibility',
            sources: witness ? [witness.m.id] : [m.id],
          });
        continue;
      }
      if (prediction?.scopeId !== r.id || t.projects.some((x) => x.id !== r.id)) continue;
      if (t.focus === r) {
        const corroboration = past.filter(
          (p) => p.focus?.id === r.id && shared(p.work, t.work) >= 2 && shared(p.goals, t.goals) >= 1,
        );
        const sources = [...new Map(corroboration.map((p) => [p.print, p.m.id])).values()];
        if (r.goal || sources.length >= 2)
          choices.push({ meeting: m.id, scope: r.id, reason: 'agenda', sources: r.goal ? [m.id] : sources });
        continue;
      }
      if (prediction.action !== 'bind' || !t.jobs.length) continue;
      const sources = matchingHistory(t, past, index, r.id);
      if (sources.length >= 2) choices.push({ meeting: m.id, scope: r.id, reason: 'resumed', sources });
    }
  }
  return { choices, nested, ranks };
}
