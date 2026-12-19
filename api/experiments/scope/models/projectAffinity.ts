import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';

type Doc = BusinessMeeting & { workspace: string };
type Project = BusinessScope & { workspace: string; createdAt?: string };
type Anchors = Awaited<ReturnType<typeof readActionAnchors>>;
type Encoder = (xs: string[]) => Promise<number[][][]>;
const clean = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
const mean = (nums: number[]) => nums.reduce((a, b) => a + b, 0) / Math.max(1, nums.length);
function dot(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let v = 0;
  for (let i = 0; i < a.length; i++) v += a[i] * b[i];
  return Number.isFinite(v) ? v : 0;
}
function segments(text: string) {
  const turns = buildStage0({ content: text })
    .turns.map((t) => clean(t.text))
    .filter(Boolean);
  const all = Array.from([...new Set(turns)].join('\n'));
  const n = Math.min(4, Math.max(1, Math.floor(all.length / 110)));
  if (n === 1 && turns.length <= 4) return [...new Set(turns)];
  // Take one disjoint excerpt per quarter, without repeating the introduction.
  return [
    ...new Set(
      Array.from({ length: n }, (_, i) => {
        const lo = Math.floor((i * all.length) / n),
          hi = Math.floor(((i + 1) * all.length) / n);
        const start = lo + Math.max(0, Math.floor((hi - lo - 150) / 2));
        return all
          .slice(start, Math.min(hi, start + 150))
          .join('')
          .trim();
      }).filter(Boolean),
    ),
  ];
}
function work(d: Doc, anchors: Anchors) {
  const locate = sourceLocator(d.text);
  const seen = new Set<number>(),
    quotes = new Set<string>(),
    actions = new Set<string>();
  for (const n of d.nodes) {
    if (
      !n.originalAction ||
      !n.key ||
      !n.sourceText ||
      !n.quote ||
      !['mn.decision', 'mn.commitment'].includes(n.kind)
    )
      continue;
    const action = clean(n.sourceText),
      quote = clean(n.quote);
    if (!action || !quote || quotes.has(quote) || actions.has(action)) continue;
    const proof = locate(
      quote,
      anchors
        .filter((a) => a.workspace === d.workspace && a.meeting === d.id && a.key === n.key)
        .flatMap((a) => a.turns),
    );
    if (!proof || seen.has(proof.turn)) continue;
    seen.add(proof.turn);
    quotes.add(quote);
    actions.add(action);
  }
  return [...actions];
}
function winner(scores: number[]) {
  if (!scores.length) return -1;
  const max = Math.max(...scores);
  return scores.indexOf(max) === scores.lastIndexOf(max) ? scores.indexOf(max) : -1;
}
export type AffinityChoice = {
  meeting: string;
  raw?: string;
  ranked?: string;
  consensus?: string;
  accepted?: string;
  nearest?: string;
  witnessed?: string;
  anchored?: string;
  repeated?: string;
  checked?: string;
  stable: boolean;
  actions: number;
  passages: number;
  background: number;
  available: number;
  denied: boolean;
  top: string[];
};

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function terms(name: string) {
  const label = clean(name);
  return [
    ...new Set([label, ...Array.from(segmenter.segment(label), (x) => (x.isWordLike ? x.segment : ''))]),
  ].filter((t) => t.length >= 2 && /\p{L}/u.test(t));
}
function present(text: string, word: string) {
  if (!text.includes(word)) return false;
  return !/^[a-z0-9]+$/.test(word) || text.split(/[^a-z0-9]+/).includes(word);
}
// An abbreviated form can retrieve an example only with evidence distributed
// across the source. No current registry aliases or approval labels are used.
function witnesses(d: Doc, tasks: string[], termsByProject: string[][]) {
  const source = clean(d.text);
  const parts = Array.from({ length: 4 }, (_, k) =>
    source.slice((k * source.length) / 4, ((k + 1) * source.length) / 4),
  );
  const focus = clean([d.title, ...d.goals, ...tasks].join('。'));
  return termsByProject.map((words) =>
    words.filter(
      (w) =>
        present(focus, w) &&
        present(source, w) &&
        (w === words[0] || parts.filter((s) => present(s, w)).length >= 3),
    ),
  );
}

// A work example only teaches a name with one unambiguous project in the
// catalogue available to this query. Never resolve by the current aliases.
export function projectWitnesses(catalog: BusinessScope[], protectedNames: string[]) {
  const blocked = new Set(protectedNames.map(clean));
  const labels = catalog.map((p) => terms(p.name));
  return (d: Doc, tasks: string[]) => {
    const mentions = witnesses(d, tasks, labels);
    return (indices: number[]) => {
      const candidates = indices.filter((i) =>
        mentions[i].some(
          (word) => !blocked.has(word) && !indices.some((j) => j !== i && labels[j].includes(word)),
        ),
      );
      return candidates.length === 1 ? catalog[candidates[0]].id : undefined;
    };
  };
}

// Measure how unusually well each project explains this meeting relative to
// other projects AND the project's usual similarity to independent meetings.
// Membership, review decisions, aliases and the target family never train the background.
export async function projectAffinity(
  ws: string,
  docs: Doc[],
  catalog: Project[],
  anchors: Anchors,
  deny: ReadonlySet<string>,
  encode: Encoder,
  protectedNames: string[] = [],
) {
  if (!ws) throw Error('affinity workspace required');
  const visible = docs.filter((d) => d.workspace === ws && d.when && d.text.trim());
  const families = meetingFamilies(
    visible,
    new Map(visible.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const texts: string[] = [];
  const put = (s: string) => (s ? texts.push(s) - 1 : -1);
  const projects = catalog
    .filter((s) => s.workspace === ws && s.kind === 'project' && s.status === 'active' && s.name.trim())
    .map((s) => ({
      ...s,
      short: put(clean(s.name)),
      full: put(clean([s.name, s.description].filter(Boolean).join('。'))),
    }));
  const witness = projectWitnesses(projects, protectedNames);
  const input = visible.map((d) => {
    const tasks = work(d, anchors);
    return {
      d,
      identify: witness(d, tasks),
      family: families.get(d.id),
      passages: segments(d.text).map(put),
      focus: put(clean(d.goals.join('。')).slice(0, 200)),
      action: put(
        tasks
          .slice(0, 6)
          .map((t) => t.slice(0, 35))
          .join('。'),
      ),
      actions: tasks.length,
    };
  });
  const vectors = texts.length ? await encode(texts) : [];
  if (vectors.length !== texts.length) throw Error('affinity vector count');
  const size = vectors[0]?.[0]?.length;
  if (
    vectors.some(([v]) => !size || v?.length !== size || !v.every(Number.isFinite) || !v.some((x) => x !== 0))
  )
    throw Error('invalid affinity vector');
  const vec = (i: number) => vectors[i]?.[0] ?? [];
  function phase(first: boolean) {
    // Descriptions have no revision history. Never use them before backfill.
    const prepared = input
      .map((m) => {
        const features = projects.map((s) => {
          const score = (i: number) => dot(vec(first ? s.short : s.full), vec(i));
          const passages = m.passages.map(score);
          return { body: mean(passages), passages, focus: score(m.focus), action: score(m.action) };
        });
        return { ...m, features };
      })
      .sort((a, b) => a.d.when.localeCompare(b.d.when) || a.d.id.localeCompare(b.d.id));
    return prepared.map((q): AffinityChoice => {
      const seen = new Set<string>();
      const prior = prepared.filter((p) => {
        if (
          p.family === q.family ||
          !p.family ||
          seen.has(p.family) ||
          (first && p.d.when >= q.d.when) ||
          !p.passages.length
        )
          return false;
        seen.add(p.family);
        return true;
      });
      const indices = projects.flatMap((s, i) =>
        !first || (s.createdAt && s.createdAt < q.d.when) ? [i] : [],
      );
      const ids = indices.map((i) => projects[i].id);
      const result: AffinityChoice = {
        meeting: q.d.id,
        background: prior.length,
        available: ids.length,
        actions: q.actions,
        passages: q.passages.length,
        stable: false,
        denied: false,
        top: [],
      };
      if (ids.length < 2 || !q.passages.length) return result;
      const scores = (m: typeof q) => indices.map((i) => m.features[i].body);
      const raw = scores(q);
      result.raw = ids[winner(raw)];
      const background = prior.map(scores);
      const center = indices.map((_, i) => mean(background.map((b) => b[i])));
      const adjust = (values: number[]) => values.map((v, i) => v - center[i]);
      const body = adjust(raw);
      const best = winner(body);
      result.top = ids
        .map((id, i) => ({ id, score: body[i] }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((x) => x.id);
      if (best === -1 || !prior.length) return result;
      const id = ids[best];
      result.ranked = id;
      result.denied = deny.has(q.d.id + ':' + id);
      const votes = q.passages.filter(
        (_, k) => winner(adjust(indices.map((i) => q.features[i].passages[k]))) === best,
      );
      const view = (v: 'action' | 'focus') => winner(adjust(indices.map((i) => q.features[i][v])));
      result.stable = votes.length > q.passages.length / 2 && votes.length >= 2;
      // Pick exemplars separately from the meeting's project ranking.
      // Only the strongest independent family can cast the first vote.
      if (q.actions >= 2 && q.focus >= 0) {
        const identify = (p: typeof q) => p.identify(indices);
        const sources = prior
          .flatMap((p) => {
            if (p.focus < 0 || p.actions < 2) return [];
            const project = identify(p);
            if (!project || deny.has(p.d.id + ':' + project)) return [];
            const score = Math.min(dot(vec(q.focus), vec(p.focus)), dot(vec(q.action), vec(p.action)));
            return score > 0 ? [{ project, score }] : [];
          })
          .sort((a, b) => b.score - a.score);
        const [one, two, three] = sources;
        if (one && one.score !== two?.score && !deny.has(q.d.id + ':' + one.project)) {
          result.nearest = one.project;
          if (one.project === id) {
            result.witnessed = id;
            if (identify(q) === id) result.anchored = id;
            if (two?.project === id && two.score !== three?.score) result.repeated = id;
          }
        }
      }
      if (
        !result.stable ||
        q.focus < 0 ||
        view('focus') !== best ||
        q.action < 0 ||
        view('action') !== best ||
        q.actions < 2 ||
        result.denied
      )
        return result;
      result.consensus = id;
      const gap = (row: number[]) => row[best] - mean(row);
      const high = background.filter((b) => gap(b) >= gap(raw)).length;
      if (prior.length >= 10 && (high + 1) / (prior.length + 1) <= 0.1) result.accepted = id;
      if (result.accepted && result.witnessed === id) result.checked = id;
      return result;
    });
  }
  return { first: phase(true), back: phase(false) };
}
