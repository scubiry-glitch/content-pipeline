import { L2_RULES } from '../../../src/modules/meeting-notes/runs/staged/prompts/align.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { quoteMatches } from '../../../src/modules/meeting-notes/runs/staged/stage4.js';
import { speechParts, visibleActivityTurns } from '../../../src/modules/meeting-notes/scope/activityTurns.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';

type Doc = { workspace: string; id: string; family?: string; day: string; when: string; text: string };
type Node = { workspace: string; meeting: string; key: string; at: string };
type Edge = {
  layer?: 'L1' | 'L2';
  workspace: string;
  meeting: string;
  id: string;
  from: string;
  to: string;
  rel: string;
  turns: number[];
  quote: string;
  reason?: string;
  at: string;
};
export type EvolutionInput = {
  workspace: string;
  docs: Doc[];
  nodes: Node[];
  edges: Edge[];
  runs: ReadonlyMap<string, string>;
};
export type EvolutionPath = {
  hops: number;
  via: boolean;
  meeting: string;
  prior: string;
  start: string;
  end: string;
  relations: string[];
  ids: string[];
};
const validDay = (s: string) =>
  !!s && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const kind = (key: string) => (key.startsWith('mn.') ? key.slice(3).split(':')[0] : '');

const bridges = new Map([
  ['contested_by', ['decision', 'tension']],
  ['rejected_at', ['counterfactual', 'decision']],
  ['implements', ['commitment', 'decision']],
  ['underpins', ['assumption', 'decision']],
  ['blocks', ['question', 'decision']],
  ['resolves', ['decision', 'question']],
]);
export function evolutionFamilies(docs: Doc[]) {
  return meetingFamilies(
    docs.map((d) => ({ ...d, text: d.text.replace(/<!--[\s\S]*?-->/g, ' ') })),
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
}

// Newer evidence points to earlier work. Never join two paths through a meeting ID or a person.
export function verifiedEvolution(input: EvolutionInput) {
  const { workspace } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const byId = new Map(docs.map((d) => [d.id, d]));
  if (byId.size !== docs.length) throw Error('duplicate meeting');
  const family = evolutionFamilies(docs);
  const nodes = new Map<string, Node>();
  for (const n of input.nodes) {
    if (n.workspace !== workspace || !byId.has(n.meeting)) continue;
    if (nodes.has(n.key)) throw Error('ambiguous node');
    nodes.set(n.key, n);
  }
  const turns = new Map<string, Map<number, string[]>>();
  const links = new Map<string, Edge[]>();
  const ordered: Edge[] = [];
  for (const e of input.edges) {
    const d = byId.get(e.meeting);
    if (!d || e.workspace !== workspace || !e.id) continue;
    const local = e.layer === 'L1';
    const from = kind(e.from),
      to = kind(e.to);
    if (local) {
      const pair = bridges.get(e.rel);
      if (!pair || pair[0] !== from || pair[1] !== to) continue;
    } else {
      if (!Object.hasOwn(L2_RULES, e.rel)) continue;
      const rule = L2_RULES[e.rel];
      if (!rule.src.includes(from) || !(rule.dst[0] === 'same' ? from === to : rule.dst.includes(to)))
        continue;
    }
    if (from === 'meeting' ? e.from !== 'mn.meeting:' + d.id : nodes.get(e.from)?.meeting !== d.id) continue;
    const old = byId.get(nodes.get(e.to)?.meeting ?? '');
    if (!old || !validDay(d.day) || !validDay(old.day)) continue;
    if (local ? old.id !== d.id : family.get(old.id) === family.get(d.id) || old.day >= d.day) continue;
    if (!e.quote || !e.turns?.length) continue;
    // Keep Stage numbering even when the transcript contains comments or
    // summary paragraphs. A quote must fit in one speaker's own words.
    if (!turns.has(d.id)) {
      const visible = visibleActivityTurns(d.text, buildStage0({ content: d.text }).turns);
      turns.set(d.id, new Map(visible.map((t) => [t.n, speechParts(t)])));
    }
    const body = turns.get(d.id)!;
    if (!Array.isArray(e.turns) || !e.turns.every((i) => body.has(i))) continue;
    const matches = [...new Set(e.turns)]
      .flatMap((i) => body.get(i)!)
      .filter((part) => quoteMatches(e.quote, [part]));
    if (matches.length !== 1) continue;
    if (!local) ordered.push(e);
    links.set(e.from, [...(links.get(e.from) ?? []), e]);
  }
  return { byId, family, nodes, links, ordered };
}

export function evolutionGraph(input: EvolutionInput, first: boolean) {
  const { byId, family, nodes, links, ordered } = verifiedEvolution(input);
  const paths: EvolutionPath[] = [];
  for (const edge of ordered) {
    const cutoff = input.runs.get(edge.meeting);
    const known = (t?: string) => !first || !!(cutoff && t && t <= cutoff);
    // Follow exact node identities. A shortest path per reached node suffices to explain a chain.
    const seen = new Set<string>();
    const queue = [{ e: edge, history: [] as Edge[], used: new Set([family.get(edge.meeting)!]) }];
    for (let i = 0; i < queue.length; i++) {
      const { e, history, used } = queue[i];
      const dst = nodes.get(e.to)!;
      const next = family.get(dst.meeting)!;
      const trail = [...history, e];
      const local = e.layer === 'L1';
      const via = trail.some((t) => t.layer === 'L1');
      const key = JSON.stringify([e.to, via, local, e.rel === 'reuses']);
      if (
        seen.has(key) ||
        (!local && used.has(next)) ||
        !known(e.at) ||
        !known(dst.at) ||
        !known(byId.get(e.meeting)?.when) ||
        !known(byId.get(dst.meeting)?.when) ||
        (kind(e.from) !== 'meeting' && !known(nodes.get(e.from)?.at))
      )
        continue;
      seen.add(key);
      paths.push({
        via,
        hops: trail.filter((t) => t.layer !== 'L1').length,
        meeting: edge.meeting,
        prior: dst.meeting,
        start: edge.from,
        end: e.to,
        relations: trail.map((t) => t.rel),
        ids: trail.map((t) => t.id),
      });
      if (e.rel === 'reuses') continue;
      for (const follow of links.get(e.to) ?? [])
        if (!local || follow.layer !== 'L1')
          queue.push({ e: follow, history: trail, used: new Set([...used, next]) });
    }
  }
  return paths;
}
