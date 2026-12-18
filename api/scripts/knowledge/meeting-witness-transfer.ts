import type { StageEndpoint, StageRelation } from '../../src/modules/content-library/index.js';
import { activityLocator } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
import { feedbackFreeReport } from './meeting-feedback-free.js';

type Grade = Parameters<typeof freezeStack>[0];
type Run = { workspace: string; meeting: string; runId?: string; at: string; first: boolean; last: boolean };
export type Sample = Pick<Grade, 'workspace' | 'catalog'> & {
  docs: (Grade['docs'][number] & { text: string })[];
  triggers: ReadonlySet<string>;
  runs: Run[];
  facts: StageRelation[];
  endpoints: StageEndpoint[];
  base: Record<'first' | 'back', Proposal[]>;
};
type Link = { meeting: string; source: string; subject: boolean; object: boolean; paired: boolean };
type Witness = { source: string; available: string; quote: string; actor: string; objects: string[] };
const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

// Only retain contiguous words in the original quote. A generated object can
// nominate the words to check, but cannot supply evidence absent from speech.
function objects(value: string, quote: string, actor: string) {
  const result = new Set<string>();
  for (const clause of compact(value).split(/[\p{P}\p{S}]/u)) {
    const words = [...segmenter.segment(clause.slice(0, 160))]
      .filter((w) => w.isWordLike)
      .map((w) => w.segment);
    for (let start = 0; start < words.length; start++) {
      let key = '';
      for (const word of words.slice(start, start + 5)) {
        key += word;
        if (key.length > 24) break;
        if (key.length < 4 || !/[\p{L}]/u.test(key) || !quote.includes(key)) continue;
        if (actor && (key.includes(actor) || actor.includes(key))) continue;
        result.add(key);
      }
    }
  }
  return [...result].filter((k) => ![...result].some((t) => t !== k && t.includes(k)));
}

function witnesses(x: Sample, first: boolean) {
  const docs = new Map(x.docs.filter((d) => d.workspace === x.workspace).map((d) => [d.id, d]));
  const runs = new Map<string, Run | null>();
  for (const r of x.runs)
    if (r.workspace === x.workspace && (first ? r.first : r.last))
      runs.set(r.meeting, runs.has(r.meeting) ? null : r);
  const subjects = new Map<string, StageEndpoint | null>();
  for (const e of x.endpoints)
    if (e.workspaceId === x.workspace && e.side === 'subject' && e.entity)
      subjects.set(e.id, subjects.has(e.id) ? null : e);
  const locators = new Map<string, ReturnType<typeof activityLocator>>();
  const seeds: Witness[] = [];
  for (const f of x.facts) {
    const m = docs.get(f.meetingId),
      r = runs.get(f.meetingId);
    if (
      !m?.when ||
      !m.text ||
      !r?.runId ||
      !r.at ||
      f.workspaceId !== x.workspace ||
      f.runId !== r.runId ||
      !f.createdAt ||
      f.createdAt < m.when ||
      f.createdAt > r.at ||
      !f.quote ||
      !f.object ||
      !f.predicate ||
      !Array.isArray(f.turns)
    )
      continue;
    if (!locators.has(m.id)) locators.set(m.id, activityLocator(m.text));
    const anchored = locators.get(m.id)!(f.quote, f.turns);
    if (!anchored || veto.test(f.quote)) continue;
    const quote = compact(f.quote),
      e = subjects.get(f.id);
    const subject = compact(f.subject ?? '');
    const actor =
      e &&
      e.meetingId === m.id &&
      e.name === f.subject &&
      e.quote === f.quote &&
      e.createdAt === f.createdAt &&
      Array.isArray(e.turns) &&
      e.turns.includes(anchored.turn) &&
      eligibleSubject(subject, quote, quote)
        ? subject
        : '';
    for (const statement of f.quote.split(/[。！？!?；;\n]/).map(compact)) {
      const participant = actor && eligibleSubject(actor, statement, statement) ? actor : '';
      const terms = objects(f.object, statement, subject);
      if (participant || terms.length)
        seeds.push({ source: m.id, available: r.at, actor: participant, quote: statement, objects: terms });
    }
  }
  return { docs, seeds };
}

const family = (d: Grade['docs'][number]) => d.family || d.id;

// Match terms against the full target transcript, even with no target Stage
// assertions. Never compare a target to another version of its own meeting.
export function workPeers(x: Sample, first: boolean) {
  const { docs, seeds } = witnesses(x, first);
  const byPrefix = new Map<string, Set<Witness>>();
  for (const w of seeds)
    for (const key of [w.actor, ...w.objects]) {
      if (!key) continue;
      const prefix = key.slice(0, 2);
      if (!byPrefix.has(prefix)) byPrefix.set(prefix, new Set());
      byPrefix.get(prefix)!.add(w);
    }
  const links: Link[] = [];
  for (const q of docs.values()) {
    if (first && (!x.triggers.has(q.id) || !q.when)) continue;
    const found = new Map<string, Link>();
    const body = q.text.replace(/<!--[\s\S]*?(?:-->|$)/g, '。');
    for (const raw of body.split(/[。！？!?；;\n]/)) {
      const row = compact(raw);
      if (!row || veto.test(row)) continue;
      const candidates = new Set<Witness>();
      for (let i = 0; i < row.length - 1; i++) {
        const list = byPrefix.get(row.slice(i, i + 2));
        if (list) for (const w of list) candidates.add(w);
      }
      for (const w of candidates) {
        const prior = docs.get(w.source)!;
        if (family(prior) === family(q) || (first && (prior.when >= q.when || w.available >= q.when)))
          continue;
        const quote = w.quote;
        if (row.includes(quote) || quote.includes(row)) continue;
        const subject = !!w.actor && eligibleSubject(w.actor, row, row);
        const object = w.objects.some((key) => row.includes(key));
        if (!subject && !object) continue;
        const link = found.get(w.source) ?? {
          meeting: q.id,
          source: w.source,
          subject: false,
          object: false,
          paired: false,
        };
        link.subject ||= subject;
        link.object ||= object;
        link.paired ||= subject && object;
        found.set(w.source, link);
      }
    }
    links.push(...found.values());
  }
  return links.sort((a, b) => a.meeting.localeCompare(b.meeting) || a.source.localeCompare(b.source));
}

type Feedback = Pick<Grade, 'refs' | 'deny'>;
export async function transferReport(x: Sample, load: () => Promise<Feedback>) {
  if (!x.workspace) throw Error('workspace required');
  const early = workPeers(x, true),
    late = workPeers(x, false);
  // Each link has already been selected without feedback. No inferred scope
  // becomes history for another meeting, even for retrospective backfill.
  const feedback = await load();
  const graded = {
    workspace: x.workspace,
    docs: x.docs,
    catalog: x.catalog,
    roots: new Set<string>(),
    ...feedback,
  };
  const { docs, active, refs } = freezeStack(graded, [], false);
  const lookup = new Map<string, typeof refs>();
  for (const r of refs) {
    if (r.kind !== 'project' || !docs.has(r.meetingId)) continue;
    const bucket = lookup.get(r.meetingId) ?? [];
    bucket.push(r);
    lookup.set(r.meetingId, bucket);
  }
  async function evaluate(links: Link[], pass: 'first' | 'back') {
    const first = pass === 'first';
    const frozen = freezeStack(
      { ...graded, deny: new Set<string>(), refs: [] },
      [{ name: 'base', rows: x.base[pass] }],
      first,
    );
    const baseOnly = { workspace: x.workspace, docs: x.docs, catalog: x.catalog };
    const simulate = async (rows: Proposal[]) => {
      const base = first ? { first: rows, back: [] } : { first: [], back: rows };
      return (await feedbackFreeReport({ ...baseOnly, base }, async () => feedback))[pass];
    };
    const baseline = await simulate(x.base[pass]);
    const gaps = [...docs.values()].filter((d) => !frozen.kept.has(d.id));
    const available = (id: string, when: string) =>
      !first || !!(active.get(id)?.createdAt && active.get(id)!.createdAt! < when);
    const choices = new Map<string, Map<string, Link[]>>();
    for (const l of links) {
      const q = docs.get(l.meeting)!;
      const known = lookup.get(l.source) ?? [];
      for (const r of known) {
        if (
          !available(r.scopeId, q.when) ||
          (first && (!r.boundAt || r.boundAt >= q.when || r.boundAt < docs.get(l.source)!.when))
        )
          continue;
        if (!choices.has(q.id)) choices.set(q.id, new Map());
        const selected = choices.get(q.id)!;
        const prev = selected.get(r.scopeId) ?? [];
        prev.push(l);
        selected.set(r.scopeId, prev);
      }
    }
    const reason = {
      noTrigger: 0,
      noReference: 0,
      lateDirectory: 0,
      noLink: 0,
      noPeerBinding: 0,
      wrongPeers: 0,
      competing: 0,
      unique: 0,
    };
    const linked = new Set(links.map((l) => l.meeting));
    for (const q of gaps) {
      const expected = lookup.get(q.id) ?? [];
      const options = choices.get(q.id);
      if (first && (!x.triggers.has(q.id) || !q.when)) reason.noTrigger++;
      else if (!expected.length) reason.noReference++;
      else if (!expected.some((r) => available(r.scopeId, q.when))) reason.lateDirectory++;
      else if (!linked.has(q.id)) reason.noLink++;
      else if (!options?.size) reason.noPeerBinding++;
      else if (!expected.some((r) => options.has(r.scopeId))) reason.wrongPeers++;
      else if (options.size > 1) reason.competing++;
      else reason.unique++;
    }
    async function branch(mode: 'subject' | 'object' | 'paired' | 'replicated') {
      const proposed: Proposal[] = [];
      const reached = new Set(
        links.filter((l) => l[mode === 'replicated' ? 'paired' : mode]).map((l) => l.meeting),
      );
      let conflict = 0;
      for (const q of gaps) {
        const eligible = [...(choices.get(q.id) ?? [])]
          .map(([id, rows]) => ({
            id,
            peers: new Set(
              rows
                .filter((l) => l[mode === 'replicated' ? 'paired' : mode])
                .map((l) => family(docs.get(l.source)!)),
            ),
          }))
          .filter((t) => t.peers.size);
        if (eligible.length > 1) conflict++;
        else if (eligible.length === 1 && (mode !== 'replicated' || eligible[0].peers.size >= 2))
          proposed.push({ meeting: q.id, scope: eligible[0].id });
      }
      const result = await simulate(proposed);
      return {
        linkedGaps: gaps.filter((q) => reached.has(q.id)).length,
        conflict,
        veto: result.rejected.project,
        gain: result.afterVeto,
        total: baseline.afterVeto.covered + result.afterVeto.covered,
      };
    }
    return {
      total: docs.size,
      baseline: baseline.afterVeto,
      gaps: gaps.length,
      reason,
      linked: linked.size,
      subject: await branch('subject'),
      object: await branch('object'),
      paired: await branch('paired'),
      replicated: await branch('replicated'),
      confirmedMisbindings: null,
    };
  }
  return { first: await evaluate(early, 'first'), back: await evaluate(late, 'back') };
}
