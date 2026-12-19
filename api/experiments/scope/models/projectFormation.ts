import { createHash } from 'node:crypto';
import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import type { BusinessMeeting } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Doc = BusinessMeeting & { workspace: string };
type Anchors = Awaited<ReturnType<typeof readActionAnchors>>;
type Encoder = (xs: string[]) => Promise<number[][][]>;
type Judge = (xs: unknown[], mode: 'form-project' | 'name-project') => Promise<string[]>;
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const denied = /不参与|不涉及|已经取消|终止合作|举例|仅提及|例如|备选|不属于|无关/;
type Action = { key: string; quote: string; text: string; turn: number; actor?: string; words: string[] };
type Work = {
  id: string;
  family: string;
  when: string;
  focus: string;
  actions: Action[];
  terms: Set<string>;
  subjects: Set<string>;
  goal: number;
  work: number;
};
export type Formation = {
  workspace: string;
  meeting: string;
  prior: string;
  nodes: string[];
  family: string;
  sourceFamily: string;
  when: string;
  sourceTime: string;
  concordant: boolean;
  common: number;
  sharedOwner: boolean;
  agreed: boolean;
  name?: string;
};
function documents(ws: string, docs: Doc[], anchors: Anchors) {
  const visible = docs.filter((d) => d.workspace === ws && d.when && d.text.trim());
  const families = meetingFamilies(
    visible,
    new Map(visible.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const byMeeting = new Map<string, Map<string, number[]>>();
  for (const a of anchors) {
    if (a.workspace !== ws || !Array.isArray(a.turns)) continue;
    const keys = byMeeting.get(a.meeting) ?? new Map<string, number[]>();
    keys.set(a.key, [...(keys.get(a.key) ?? []), ...a.turns]);
    byMeeting.set(a.meeting, keys);
  }
  const input: string[] = [];
  const rows: Work[] = [];
  for (const d of visible) {
    const locate = sourceLocator(d.text);
    const focus = [d.title, ...d.goals]
      .map(norm)
      .filter((t) => t && !denied.test(t))
      .join('。')
      .slice(0, 220);
    if (!focus) continue;
    const acts: Action[] = [];
    for (const n of d.nodes) {
      if (
        !n.key ||
        !n.originalAction ||
        !n.sourceText ||
        !n.quote ||
        !['mn.decision', 'mn.commitment'].includes(n.kind)
      )
        continue;
      const text = norm(n.sourceText),
        quote = norm(n.quote);
      if (!text || text.length > 320 || quote.length > 300 || denied.test(text) || denied.test(quote))
        continue;
      const proof = locate(quote, byMeeting.get(d.id)?.get(n.key) ?? []);
      if (!proof || acts.some((a) => a.turn === proof.turn || a.quote === quote || a.text === text)) continue;
      acts.push({
        key: n.key,
        turn: proof.turn,
        text,
        quote,
        actor: n.kind === 'mn.commitment' ? n.actor : undefined,
        words: workTerms(text, '_', proof.context),
      });
    }
    if (acts.length < 2) continue;
    // Quote-level evidence is kept attached to each action. The title and
    // the objective can retrieve peers but cannot by themselves form a project.
    const actions = acts.sort((a, b) => b.words.length - a.words.length || a.turn - b.turn).slice(0, 6);
    const terms = new Set(actions.flatMap((a) => a.words));
    const subjects = new Set(actions.flatMap((a) => (a.actor ? [a.actor] : [])));
    const goal = input.push(focus) - 1;
    const work = input.push(actions.map((a) => a.text.slice(0, 65)).join('。')) - 1;
    rows.push({
      id: d.id,
      when: d.when,
      family: families.get(d.id)!,
      focus,
      actions,
      terms,
      subjects,
      goal,
      work,
    });
  }
  return { rows: rows.sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id)), input };
}
function dot(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let v = 0;
  for (let i = 0; i < a.length; i++) v += a[i] * b[i];
  return Number.isFinite(v) ? v : 0;
}
function peer(q: Work, p: Work, v: number[][]) {
  const goal = dot(v[q.goal], v[p.goal]),
    work = dot(v[q.work], v[p.work]);
  const words = [...q.terms].filter((w) => p.terms.has(w));
  const common = words.filter((w) => !words.some((x) => w !== x && x.includes(w))).length;
  const sharedOwner = [...q.subjects].some((s) => p.subjects.has(s));
  const overlap = common / Math.sqrt(Math.max(1, q.terms.size * p.terms.size));
  // Reward the weaker semantic view. A common owner never suffices alone.
  const score = (goal + work + Math.min(goal, work) + overlap) / 4;
  return { p, goal, work, common, sharedOwner, score };
}
function select(workspace: string, q: Work, all: ReturnType<typeof peer>[], first: boolean) {
  const seen = new Set<string>();
  const candidates = all.filter((x) => {
    if ((first && x.p.when >= q.when) || seen.has(x.p.family)) return false;
    seen.add(x.p.family);
    return true;
  });
  const [best, second] = candidates;
  if (!best || best.score === second?.score || Math.min(best.goal, best.work) < 0.5) return;
  const concordant = candidates.slice(1).every((x) => best.goal > x.goal && best.work > x.work);
  if (!concordant && !best.common && !best.sharedOwner) return;
  const { p, common, sharedOwner } = best;
  const out: Formation = {
    workspace,
    meeting: q.id,
    prior: p.id,
    family: q.family,
    sourceFamily: p.family,
    when: q.when,
    sourceTime: p.when,
    nodes: [...q.actions, ...p.actions].map((a) => a.key),
    concordant,
    common,
    sharedOwner,
    agreed: false,
  };
  return { q, p, out };
}
const brief = (r: Work) => ({
  目标: r.focus,
  行动: r.actions.map((a) => [a.text.slice(0, 60), a.quote.slice(0, 64)]),
});
function attested(name: string, r: Work) {
  return r.focus.includes(name) && r.actions.some((a) => a.quote.includes(name) && a.text.includes(name));
}

// No directory, existing binding or inferred identity is accepted as input.
// Freeze neighbours separately at arrival and at the requested backfill cutoff.
export async function formProjects(ws: string, docs: Doc[], anchors: Anchors, encode: Encoder, judge: Judge) {
  if (!ws) throw Error('formation workspace required');
  const { rows, input } = documents(ws, docs, anchors);
  const vectors = input.length ? await encode(input) : [];
  if (vectors.length !== input.length) throw Error('formation vector count');
  const v = vectors.map((x) => x[0] ?? []);
  const groups = rows.map((q) => {
    const peers = rows
      .filter((p) => p.family !== q.family)
      .map((p) => peer(q, p, v))
      .sort((a, b) => b.score - a.score || a.p.when.localeCompare(b.p.when) || a.p.id.localeCompare(b.p.id));
    return { first: select(ws, q, peers, true), back: select(ws, q, peers, false) };
  });
  const links = groups.flatMap((g) => [g.first, g.back]).flatMap((x) => (x ? [x] : []));
  const pairs = new Map<string, typeof links>();
  for (const link of links) {
    const key = JSON.stringify([link.q.id, link.p.id].sort());
    const group = pairs.get(key) ?? [];
    group.push(link);
    pairs.set(key, group);
  }
  const uniquePairs = [...pairs.values()];
  const cases = uniquePairs.map(([{ q, p }]) =>
    [q, p].sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id)).map(brief),
  );
  const answers = cases.length ? await judge(cases, 'form-project') : [];
  if (answers.length !== cases.length) throw Error('formation review count');
  const approved = uniquePairs.flatMap((pair, i) => {
    if (answers[i] !== 'A') return [];
    for (const x of pair) x.out.agreed = true;
    return [i];
  });
  const names = approved.length
    ? await judge(
        approved.map((i) => cases[i]),
        'name-project',
      )
    : [];
  if (names.length !== approved.length) throw Error('formation name count');
  approved.forEach((i, j) => {
    const name = norm(names[j]);
    if (
      !/^[\p{L}\p{N}·-]{2,32}$/u.test(name) ||
      !workTerms(name, '_', name).length ||
      /^(项目|项目组|会议|业务|团队|公司|工程组|客户|负责人|内部项目|未命名)$/.test(name)
    )
      return;
    for (const { q, p, out } of uniquePairs[i]) if (attested(name, q) && attested(name, p)) out.name = name;
  });
  return {
    eligible: rows.length,
    pairs: uniquePairs.length,
    first: groups.flatMap((g) => (g.first ? [g.first.out] : [])),
    back: groups.flatMap((g) => (g.back ? [g.back.out] : [])),
  };
}
type Proposal = { id: string; seed: Formation; continuations: Formation[]; name?: string; namedAt?: string };
// The identity depends on the two founders, never a later choice of name.
// A continuation is evidence of growth, not a new authority for propagation.
export function growProjects(ws: string, links: Formation[]) {
  if (!ws) throw Error('formation workspace required');
  const founders = new Map<string, Proposal>();
  const used = new Set<string>();
  const ordered = links
    .filter(
      (l) =>
        l.workspace === ws &&
        l.agreed &&
        l.sourceTime &&
        l.sourceTime < l.when &&
        l.sourceFamily !== l.family,
    )
    .sort((a, b) => a.when.localeCompare(b.when) || a.meeting.localeCompare(b.meeting));
  for (const l of ordered) {
    if (used.has(l.family)) continue;
    const project = founders.get(l.sourceFamily);
    if (project) {
      const seed = project.seed;
      if (seed.when >= l.when || (seed.name && l.name && seed.name !== l.name)) continue;
      project.continuations.push(l);
      used.add(l.family);
      if (!project.name && l.name && seed.name === l.name) {
        project.name = l.name;
        project.namedAt = l.when;
      }
    } else if (!used.has(l.sourceFamily)) {
      const id = createHash('sha256')
        .update(JSON.stringify(['formation:v1', ws, l.prior, l.meeting]))
        .digest('hex');
      const proposal: Proposal = { id, seed: l, continuations: [] };
      founders.set(l.family, proposal);
      founders.set(l.sourceFamily, proposal);
      used.add(l.family);
      used.add(l.sourceFamily);
    }
  }
  return [...new Set(founders.values())];
}
