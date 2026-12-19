import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { projectEvidence, supportsExecution } from '../../../src/modules/meeting-notes/scope/projectContinuation.js';

type Entry = BusinessMeeting & { workspace: string };
type Encoder = (texts: string[]) => Promise<number[][][]>;
type Pair = { prior: string; from: string; to: string };
type Choice = { meeting: string; scope: string; unnamed: boolean; evidence: Pair[] };

function similarity(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return Number.isFinite(total) ? total : 0;
}

// Encodes only the two execution streams, never the project directory,
// history labels or predictions. The local encoder returns unit vectors.
export async function indexExecution(ws: string, input: Entry[], encode: Encoder) {
  const docs = input
    .filter((m) => ws && m.workspace === ws && m.when && m.text.trim())
    .sort((a, b) => a.id.localeCompare(b.id));
  const texts: string[] = [];
  const slots = docs.map((m) =>
    ['mn.decision', 'mn.commitment'].map((kind) => {
      const stream = m.nodes
        .filter((n) => n.key && n.kind === kind)
        .map((n) => n.text.trim().slice(0, 60))
        .filter(Boolean)
        .join('。')
        .slice(0, 240);
      return stream ? texts.push(stream) - 1 : -1;
    }),
  );
  const vectors = texts.length ? await encode(texts) : [];
  const streams = new Map(docs.map((m, i) => [m.id, slots[i].map((slot) => vectors[slot]?.[0] ?? [])]));
  return { docs, streams };
}

export function retrieveProjects(
  index: Awaited<ReturnType<typeof indexExecution>>,
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  ranks: ReadonlyMap<string, string>,
  first: boolean,
) {
  const { rows, projects, anchors } = projectEvidence(index.docs, catalog, deny);
  type Doc = (typeof rows)[number];
  type Project = (typeof projects)[number];
  const near = new Map<string, string[]>();
  const choices: Choice[] = [];
  const competes = (d: Doc, s: Project) =>
    projects.some(
      (q) =>
        q !== s &&
        (q.mentions(d.title) || d.goals.some(q.mentions) || d.actions.some((a) => q.mentions(a.value))),
    );
  const paired = (m: Doc, p: Doc, s: Project) => {
    const named = s.mentions(m.body);
    for (const from of m.actions)
      for (const to of p.actions) {
        if (named && !s.mentions(from.value)) continue;
        if (from.kind !== to.kind || !s.mentions(to.value) || !supportsExecution(m, p, from, to)) continue;
        return { prior: p.id, from: from.key, to: to.key };
      }
  };
  for (const m of rows) {
    const [decision, promise] = index.streams.get(m.id)!;
    const seen = new Set<string>();
    const closest = rows
      .flatMap((p) => {
        if (p.family === m.family || p.text === m.text || (first && p.when >= m.when)) return [];
        const [d, c] = index.streams.get(p.id)!;
        const one = similarity(decision, d),
          two = similarity(promise, c);
        return one + two > 0 ? [{ p, score: (one + two) / 2, weak: Math.min(one, two) }] : [];
      })
      .sort((a, b) => b.score - a.score || a.p.id.localeCompare(b.p.id))
      .filter(({ p }) => !seen.has(p.family) && seen.add(p.family))
      .slice(0, 5);
    near.set(
      m.id,
      closest.map((t) => t.p.id),
    );
    const witnesses = new Map<Project, Pair[]>();
    for (const { p, weak } of closest) {
      const s = anchors.get(p.id);
      if (!s || weak < 0.65 || competes(p, s)) continue;
      const pair = paired(m, p, s);
      if (!pair) continue;
      // Keep competitors before rank filtering, even when they would not win.
      if (!witnesses.has(s)) witnesses.set(s, []);
      if (!s.mentions(m.body) && (!s.mentions(p.title) || ranks.get(p.id) !== s.s.id)) continue;
      witnesses.get(s)!.push(pair);
    }
    if (witnesses.size !== 1) continue;
    const [[project, evidence]] = [...witnesses];
    const scope = project.s.id,
      unnamed = !project.mentions(m.body);
    if (
      evidence.length < (unnamed ? 2 : 1) ||
      ranks.get(m.id) !== scope ||
      deny.has(m.id + ':' + scope) ||
      competes(m, project) ||
      projects.some((q) => q !== project && q.mentions(m.body)) ||
      m.excluded.some(project.mentions)
    )
      continue;
    choices.push({ meeting: m.id, scope, unnamed, evidence });
  }
  return { near, choices };
}
