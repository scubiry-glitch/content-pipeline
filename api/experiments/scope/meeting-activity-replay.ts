import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { parseStage3Output } from '../../src/modules/meeting-notes/runs/staged/stage3.js';
import { snapshotFactWork } from '../../src/modules/meeting-notes/runs/staged/stageFactWork.js';
import {
  deliveryScopes,
  type DeliveryIndex,
  type Participation,
} from '../../src/modules/meeting-notes/scope/deliveryScopes.js';

import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import { arrivalCatalog } from '../../scripts/knowledge/meeting-arrival.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

import {
  activityVisibility,
  prepare,
  type Sample,
  type Pass,
  type Input,
} from './meeting-activity-sources.js';
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
function recover(row: Sample, output: string) {
  const { run, text, when, sentences } = row;
  const { workspace, meeting, runId, at } = run;
  if (!runId || !output || output === '0') return { extracted: false, proofs: [] as Participation[] };
  const lines = output.trim().split(/\r?\n/);
  if (lines.length > 3) return { extracted: false, proofs: [] as Participation[] };
  const facts = lines.flatMap((line) => {
    const parts = line.split('|').map((s) => s.trim());
    const [number, name, cue, matter] = parts;
    const s = sentences[Number(number) - 1];
    if (!/^[1-6]$/.test(number) || !s || parts.length !== 4 || !name || !cue || !matter) return [];
    return [
      {
        subject: { name },
        predicate: cue,
        object: matter,
        activity: { cue, matter },
        quote: s.quote,
        anchorTurns: [s.turn],
      },
    ];
  });
  if (!facts.length) return { extracted: false, proofs: [] as Participation[] };
  // Synthetic facts exercise the normal parser, snapshot and restoration.
  // The timestamp is a counterfactual cutoff. Never write or return these facts.
  const stage0 = buildStage0({ content: text });
  const { output: parsed } = parseStage3Output(JSON.stringify({ facts }), ['knowledge'], {
    stage0,
    skeletonIds: {},
  });
  const work = snapshotFactWork({ workspace, meeting, runId }, stage0, parsed.facts);
  const relations = facts.map((f, i) => ({
    workspaceId: workspace,
    meetingId: meeting,
    runId,
    createdAt: at,
    id: 'simulation-' + meeting + '-' + i,
    subject: f.subject.name,
    predicate: f.predicate,
    object: f.object,
    quote: f.quote,
    turns: f.anchorTurns,
  }));
  const result = deliveryScopes(
    workspace,
    [{ workspace, id: meeting, when, text, nodes: [] }],
    [{ ...run, snapshot: null, work, promptVersion: 'stage3@v10', last: true }],
    [],
    false,
    relations,
  );
  return { extracted: true, proofs: result.get(meeting)?.participants ?? [] };
}

type Extract = (cases: string[][]) => Promise<string[]>;
type Review = (cases: { 对象: string; 原话: string }[]) => Promise<string[]>;

export async function activityReplay(x: Input, extract: Extract, review: Review) {
  const { ws, clock, docs } = x;
  const { samples, prompts } = prepare(x);
  const predictions = prompts.length ? await extract(prompts) : [];
  if (predictions.length !== prompts.length) throw Error('activity batch size mismatch');
  const cases: Parameters<Review>[0] = [];
  const slots = new Map<string, number>();
  const collect = (pass: Pass) =>
    samples[pass].map((row) => {
      const { extracted, proofs } = recover(row, predictions[row.slot]);
      const items = proofs.map((p) => {
        const key = JSON.stringify([row.slot, p.name, p.quote]);
        if (!slots.has(key)) slots.set(key, cases.push({ 对象: p.name, 原话: p.quote }) - 1);
        return { p, i: slots.get(key)! };
      });
      return { extracted, items, row };
    });
  const recovered = { first: collect('first'), back: collect('back') };
  const verdict = cases.length ? await review(cases) : [];
  if (verdict.length !== cases.length) throw Error('review batch size mismatch');
  const accepted = (pass: Pass) =>
    recovered[pass].flatMap((r) => r.items.filter((a) => verdict[a.i] === 'Y').map((a) => a.p));
  const merge = (original: DeliveryIndex | undefined, additions: Participation[]) => {
    const index: DeliveryIndex = new Map(original);
    for (const a of additions) {
      const prior = index.get(a.meeting) ?? { projects: [], clients: [], proofs: [] };
      index.set(a.meeting, { ...prior, participants: [...(prior.participants ?? []), a] });
    }
    return index;
  };
  const selected = { first: accepted('first'), back: accepted('back') };
  const projected = { first: [] as Proposal[], back: [] as Proposal[] };
  arrivalCatalog(
    ws,
    docs,
    x.scopes,
    x.registry,
    x.agendas,
    x.deny,
    x.refs,
    x.banned,
    { first: new Set(), back: new Set() },
    projected,
    {
      ...clock,
      firstDelivery: merge(clock.firstDelivery, selected.first),
      backDelivery: merge(clock.backDelivery, selected.back),
    },
  );
  projected.first.push(...x.base.first.filter((p) => !clock.finished.has(p.meeting)));
  const grade = {
    workspace: ws,
    roots: new Set<string>(),
    deny: x.deny,
    refs: x.refs,
    docs: docs.map((d) => ({ workspace: ws, id: d.id, when: d.ingestedAt ?? '', family: d.family })),
    catalog: x.scopes.map((s) => ({ ...s, workspace: ws })),
  };
  const mentions = transcriptMentions({
    workspace: ws,
    docs: grade.docs.map((d) => ({ ...d, text: x.raw.get(d.id)?.text ?? '' })),
  });
  const score = (pass: Pass) => {
    const first = pass === 'first';
    const freeze = (rows: Proposal[]) => freezeStack(grade, [{ name: pass, rows }], first);
    const before = freeze(x.base[pass]),
      after = freeze(projected[pass]);
    const activity = selected[pass];
    const byId = new Map(docs.map((d) => [d.id, d]));
    const repeat = activity.filter((a) =>
      activity.some((b) => {
        const target = byId.get(a.meeting)!,
          prior = byId.get(b.meeting)!;
        return (
          (target.family ?? target.id) !== (prior.family ?? prior.id) &&
          (!first || (prior.ingestedAt! < target.ingestedAt! && b.at <= a.at)) &&
          norm(a.name) === norm(b.name) &&
          norm(a.matter) !== norm(b.matter)
        );
      }),
    );
    const unique = (xs: Participation[]) => new Set(xs.map((p) => p.meeting)).size;
    // Stratify only after predictions are frozen. A missing current label
    // cannot establish that the correct project went unnamed.
    const unnamed = new Set<string>();
    for (const d of docs) {
      if (!x.raw.get(d.id)?.text) continue;
      const refs = before.refs.filter((t) => t.meetingId === d.id && t.kind === 'project');
      if (refs.length && refs.every((t) => !mentions(d.id, before.active.get(t.scopeId)!))) unnamed.add(d.id);
    }
    const onlyUnnamed = <T>(rows: Map<string, T>) => new Map([...rows].filter(([id]) => unnamed.has(id)));
    return {
      unnamed: {
        total: unnamed.size,
        reviewed: unique(activity.filter((a) => unnamed.has(a.meeting))),
        baseline: before.score(onlyUnnamed(before.kept)),
        projected: after.score(onlyUnnamed(after.kept)),
      },
      memory: samples[pass].filter((s) => s.sentences.some((t) => t.remembered)).length,
      sampled: samples[pass].length,
      anchored: samples[pass].filter((s) => s.sentences.some((t) => t.priority)).length,
      extracted: recovered[pass].filter((r) => r.extracted).length,
      grounded: recovered[pass].filter((r) => r.items.length).length,
      reviewed: unique(activity),
      repeat: unique(repeat),
      baseline: before.score(before.kept),
      projected: after.score(after.kept),
      added: after.score(new Map([...after.kept].filter(([id]) => !before.kept.has(id)))),
      lost: before.score(new Map([...before.kept].filter(([id]) => !after.kept.has(id)))),
    };
  };
  return {
    total: docs.length,
    visibility: x.memory ? activityVisibility(x, samples) : undefined,
    requests: prompts.length,
    reviews: cases.length,
    first: score('first'),
    back: score('back'),
  };
}
