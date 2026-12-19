import type { StageRelation } from '../../src/modules/content-library/index.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import type { deliveryScopes } from '../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { visibleActivityTurns } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import type { arrivalCatalog, EvidenceClock } from '../../scripts/knowledge/meeting-arrival.js';
import type { Proposal } from '../../scripts/knowledge/meeting-stack.js';
export type Pass = 'first' | 'back';
type Args = Parameters<typeof arrivalCatalog>;
export type Input = {
  memory?: boolean;
  ws: string;
  docs: Args[1];
  scopes: Args[2];
  registry: Args[3];
  agendas: Args[4];
  deny: Args[5];
  refs: Args[6];
  banned: Args[7];
  clock: EvidenceClock;
  base: { first: Proposal[]; back: Proposal[] };
  raw: ReadonlyMap<string, { text: string }>;
  runs: Parameters<typeof deliveryScopes>[2];
  facts: StageRelation[];
};
type Run = Input['runs'][number];
type Sentence = { turn: number; quote: string; priority: number; remembered: boolean };
export type Sample = { run: Run; text: string; when: string; sentences: Sentence[]; slot: number };
const segmenter = new Intl.Segmenter('zh', { granularity: 'sentence' });
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Only the selected run can point to a turn. No current directory, later
// aliases, summary, model name cache or meeting title is supplied to the reader.
function sample(text: string, facts: StageRelation[], history: Set<string>) {
  const turns = buildStage0({ content: text }).turns;
  const visible = visibleActivityTurns(text, turns);
  const out: Sentence[] = [];
  const byTurn = new Map<number, StageRelation[]>();
  for (const f of facts) {
    if (!f.quote || !Array.isArray(f.turns)) continue;
    for (const n of f.turns) {
      const source = turns[n - 1]?.text;
      if (!source?.includes(f.quote)) continue;
      const list = byTurn.get(n) ?? [];
      list.push(f);
      byTurn.set(n, list);
    }
  }
  for (const t of visible) {
    if (t.text.includes('<!--') || t.text.includes('-->')) continue;
    const local = byTurn.get(t.n) ?? [];
    for (const s of segmenter.segment(t.text)) {
      const quote = s.segment.trim();
      if (quote.length < 8 || quote.length > 140 || t.text.indexOf(quote) !== t.text.lastIndexOf(quote))
        continue;
      let priority = 0;
      for (const f of local) {
        if (!quote.includes(f.quote) && !f.quote.includes(quote)) continue;
        const named = f.subject.length >= 2 && quote.includes(f.subject);
        priority = Math.max(priority, named ? 2 : 1);
      }
      const remembered = history.size > 0 && [...history].some((n) => quote.includes(n));
      out.push({ turn: t.n, quote, priority, remembered });
    }
  }
  // Reserve space for raw speech missed by Stage. The model receives only
  // whole numbered sentences, ordered by their source, never these scores.
  const picked: Sentence[] = [];
  out.sort((a, b) => Number(b.remembered) - Number(a.remembered) || b.priority - a.priority);
  const unique = new Set<string>();
  let budget = 320;
  for (const [p, cap] of [
    [3, 4],
    [2, 4],
    [1, 4],
    [0, 6],
    [3, 6],
    [2, 6],
    [1, 6],
  ]) {
    for (const s of out) {
      if (picked.length >= cap) break;
      if ((s.remembered ? 3 : s.priority) !== p || s.quote.length > budget || unique.has(s.quote)) continue;
      unique.add(s.quote);
      picked.push(s);
      budget -= s.quote.length;
    }
  }
  return picked.sort((a, b) => a.turn - b.turn || text.indexOf(a.quote) - text.indexOf(b.quote));
}

// A previously grounded surface form can prioritize a new sentence. It has
// no vote for identity, participation or project membership.
function rememberedSubjects(x: Input, pass: Pass, minLength: number) {
  const history: { id: string; family: string; at: string; when: string; names: string[] }[] = [];
  if (x.memory)
    for (const d of x.docs) {
      const runs = x.runs.filter(
        (r) => r.workspace === x.ws && r.meeting === d.id && (pass === 'first' ? r.first : r.last),
      );
      const [r] = runs,
        when = d.ingestedAt,
        text = x.raw.get(d.id)?.text;
      if (
        runs.length !== 1 ||
        !r.runId ||
        !r.at ||
        !when ||
        r.at < when ||
        !text ||
        (pass === 'first' && x.clock.finished.get(d.id) !== r.at)
      )
        continue;
      const turns = new Map(
        visibleActivityTurns(text, buildStage0({ content: text }).turns).map((t) => [t.n, t.text]),
      );
      const names = new Set<string>();
      for (const f of x.facts) {
        if (
          f.workspaceId !== x.ws ||
          f.meetingId !== d.id ||
          f.runId !== r.runId ||
          !f.createdAt ||
          f.createdAt < when ||
          f.createdAt > r.at ||
          !f.quote ||
          !f.subject ||
          f.subject.length < minLength ||
          !f.quote.includes(f.subject) ||
          !eligibleSubject(f.subject, norm(f.quote), f.quote) ||
          !Array.isArray(f.turns) ||
          !f.turns.some((n) => turns.get(n)?.includes(f.quote))
        )
          continue;
        names.add(f.subject);
      }
      if (names.size) history.push({ id: d.id, family: d.family ?? d.id, at: r.at, when, names: [...names] });
    }
  return (target: Args[1][number], at: string, text: string) => {
    const available = new Set<string>();
    for (const peer of history) {
      if (
        peer.id === target.id ||
        peer.family === (target.family ?? target.id) ||
        (pass === 'first' && (!target.ingestedAt || peer.when >= target.ingestedAt || peer.at > at))
      )
        continue;
      for (const name of peer.names) if (text.includes(name)) available.add(name);
    }
    return available;
  };
}
export function prepare(x: Input, minLength: 2 | 3 = 3) {
  const { ws, clock, docs } = x;
  if (!ws || clock.deliveryPolicy?.workspace !== ws) throw Error('missing matching activity policy');
  const previous = {
    first: rememberedSubjects(x, 'first', minLength),
    back: rememberedSubjects(x, 'back', minLength),
  };
  const prompts: string[][] = [];
  const samples: Record<Pass, Sample[]> = { first: [], back: [] };
  for (const d of docs) {
    const text = x.raw.get(d.id)?.text,
      when = d.ingestedAt;
    if (!text || !when) continue;
    const seen = new Map<string, number>();
    for (const pass of ['first', 'back'] as const) {
      const runs = x.runs.filter(
        (r) => r.workspace === ws && r.meeting === d.id && (pass === 'first' ? r.first : r.last),
      );
      if (runs.length !== 1) continue;
      const [run] = runs;
      if (!run.runId || !run.at || run.at < when || (pass === 'first' && clock.finished.get(d.id) !== run.at))
        continue;
      const sentences = sample(
        text,
        x.facts.filter(
          (f) =>
            f.workspaceId === ws &&
            f.meetingId === d.id &&
            f.runId === run.runId &&
            f.createdAt >= when &&
            f.createdAt <= run.at,
        ),
        previous[pass](d, run.at, text),
      );
      if (!sentences.length) continue;
      const lines = sentences.map((s) => s.quote);
      const key = JSON.stringify(lines);
      if (!seen.has(key)) seen.set(key, prompts.push(lines) - 1);
      samples[pass].push({ run, text, when, sentences, slot: seen.get(key)! });
    }
  }
  return { samples, prompts };
}

// Current references are inspected only after both readers have picked their
// sentences. Literal visibility is a diagnostic, never a positive assignment.
export function activityVisibility(x: Input, selected?: Record<Pass, Sample[]>) {
  const plain = prepare({ ...x, memory: false }).samples;
  const memory = selected ?? prepare({ ...x, memory: true }).samples;
  // Sensitivity check only. This arm never supplies the model or classifier.
  const shorter = prepare({ ...x, memory: true }, 2).samples;
  const docs = x.docs.map((d) => ({
    workspace: x.ws,
    id: d.id,
    when: d.ingestedAt,
    text: x.raw.get(d.id)?.text ?? '',
  }));
  const contains = (sentences?: Sample[]) => {
    const excerpts = new Map(
      sentences?.map((r) => [r.run.meeting, r.sentences.map((s) => s.quote).join('。')]),
    );
    return transcriptMentions({
      workspace: x.ws,
      docs: sentences ? docs.map((d) => ({ ...d, text: excerpts.get(d.id) ?? '' })) : docs,
    });
  };
  const full = contains();
  const pass = (p: Pass) => {
    const a = contains(plain[p]),
      b = contains(memory[p]),
      short = contains(shorter[p]);
    const families = new Map(x.docs.map((d) => [d.id, d.family ?? d.id]));
    const available = new Map(plain[p].map((s) => [s.run.meeting, s]));
    // One identical surface form must occur on both sides. No reference
    // on the peer is required. Nothing here certifies that either use was active.
    const paired = (id: string, expected: Input['scopes'], has: typeof full) => {
      const target = available.get(id);
      if (!target) return false;
      return expected.some((s) =>
        [s.name, ...(s.aliases ?? [])].some(
          (name) =>
            norm(name).length >= 2 &&
            has(id, { name }) &&
            plain[p].some(
              (peer) =>
                families.get(peer.run.meeting) !== families.get(id) &&
                (p === 'back' || (peer.when < target.when && peer.run.at <= target.run.at)) &&
                !x.deny.has(peer.run.meeting + ':' + s.id) &&
                has(peer.run.meeting, { name }),
            ),
        ),
      );
    };
    const compare = (kind: string) => {
      const sum = {
        referenced: 0,
        inTranscript: 0,
        names: { shortOnly: 0, aliasOnly: 0, childOnly: 0, notYetAvailable: 0 },
        shortMemory: 0,
        plain: 0,
        memory: 0,
        gained: 0,
        lost: 0,
        paired: { full: 0, plain: 0, memory: 0 },
      };
      for (const d of docs) {
        const expected = x.scopes.filter(
          (s) =>
            s.status === 'active' &&
            s.kind === kind &&
            !x.deny.has(d.id + ':' + s.id) &&
            x.refs.some((r) => r.meetingId === d.id && r.kind === kind && r.scopeId === s.id),
        );
        if (!expected.length) continue;
        sum.referenced++;
        const matched = expected.filter((s) => full(d.id, s));
        if (matched.length) {
          sum.inTranscript++;
          const labels = matched.flatMap((s) =>
            [s.name, ...(s.aliases ?? [])].filter((name) => full(d.id, { name })),
          );
          if (labels.every((name) => Array.from(norm(name)).length === 2)) sum.names.shortOnly++;
          if (matched.every((s) => !full(d.id, { name: s.name }))) sum.names.aliasOnly++;
          if (matched.every((s) => 'parentId' in s && s.parentId)) sum.names.childOnly++;
          if (d.when && matched.every((s) => s.createdAt && s.createdAt >= d.when!))
            sum.names.notYetAvailable++;
        }
        if (expected.some((s) => short(d.id, s))) sum.shortMemory++;
        const left = expected.some((s) => a(d.id, s)),
          right = expected.some((s) => b(d.id, s));
        if (paired(d.id, expected, full)) sum.paired.full++;
        if (left && paired(d.id, expected, a)) sum.paired.plain++;
        if (right && paired(d.id, expected, b)) sum.paired.memory++;
        if (left) sum.plain++;
        if (right) sum.memory++;
        if (left && !right) sum.lost++;
        if (!left && right) sum.gained++;
      }
      return sum;
    };
    return { client: compare('client'), project: compare('project') };
  };
  return { total: docs.length, first: pass('first'), back: pass('back') };
}
