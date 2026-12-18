import { it, expect } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { parseStage3Output } from '../../../src/modules/meeting-notes/runs/staged/stage3.js';
import { snapshotFactWork } from '../../../src/modules/meeting-notes/runs/staged/stageFactWork.js';
import { deliveryScopes } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
import type { Proposal } from '../../../scripts/knowledge/meeting-stack.js';

const workspace = 'w',
  name = '青禾剧社';
const policy = {
  workspace,
  families: new Map<string, string>(),
  manualProjects: new Map<string, string>(),
  deny: new Set<string>(),
  reservations: [],
};
function event(
  id: string,
  matter = '巡演' + id + '期',
  quote = name + '确认了' + matter + '。',
  activity: unknown = { cue: '确认', matter },
) {
  const ctx = { workspace, meeting: id, runId: 'run' + id };
  const stage0 = buildStage0({ content: quote });
  const { output } = parseStage3Output(
    JSON.stringify({
      facts: [{ subject: { name }, predicate: '确认', object: matter, quote, anchorTurns: [1], activity }],
    }),
    ['knowledge'],
    { stage0, skeletonIds: {} },
  );
  const work = snapshotFactWork(ctx, stage0, output.facts);
  const run = {
    ...ctx,
    first: true,
    last: true,
    at: id + '2',
    snapshot: null,
    work,
    promptVersion: 'stage3@v10',
  };
  const doc = { workspace, id, text: quote, when: id + '0', nodes: [] };
  const fact = {
    workspaceId: workspace,
    meetingId: id,
    runId: ctx.runId,
    id: 'f' + id,
    subject: name,
    predicate: '确认',
    object: matter,
    quote,
    turns: [1],
    createdAt: id + '1',
  };
  const meeting = { ...doc, ingestedAt: doc.when, date: null, title: '例会', names: [] };
  return { run, doc, fact, meeting };
}
type Event = ReturnType<typeof event>;
function index(rows: Event[], first = true) {
  return deliveryScopes(
    workspace,
    rows.map((x) => x.doc),
    rows.map((x) => x.run),
    [],
    first,
    rows.map((x) => x.fact),
  );
}
function tags(
  rows: Event[],
  p: NonNullable<Parameters<typeof planTags>[7]> = policy,
  scopes: Parameters<typeof planTags>[2] = [],
) {
  return planTags(
    rows.map((x) => x.meeting),
    [],
    scopes,
    [],
    new Map(),
    undefined,
    index(rows),
    p,
  );
}
it('identifies recurring participation without inventing a delivery or project', () => {
  const a = event('1'),
    b = event('2');
  expect(a.run.work).toHaveLength(1);
  expect(JSON.stringify(a.run.work)).not.toContain(name);
  expect(index([a]).get('1')).toMatchObject({
    clients: [],
    projects: [],
    proofs: [],
    participants: [{ name, matter: '巡演1期' }],
  });
  expect(tags([a])).toEqual([]);
  expect(tags([a, b])).toMatchObject([{ kind: 'client', name, meetings: ['1', '2'], deliveryOrigin: true }]);
  expect(tags([a, b], { ...policy, families: new Map([['2', '1']]) })).toEqual([]);
  expect(tags([a, event('2', '巡演1期', name + '确认了巡演1期！')])).toEqual([]);
});
it('uses only available evidence on arrival, and later backfills the first meeting', () => {
  const rows = [event('1'), event('2')];
  const run = () => {
    const proposals = { first: [] as Proposal[], back: [] as Proposal[] };
    arrivalCatalog(
      workspace,
      rows.map((x) => x.meeting),
      [],
      [],
      new Map(),
      new Set(),
      [],
      () => false,
      { first: new Set(), back: new Set() },
      proposals,
      {
        firstDelivery: index(rows),
        backDelivery: index(rows, false),
        deliveryPolicy: policy,
        finished: new Map(rows.map((x) => [x.doc.id, x.run.at])),
        namesAt: new Map(),
        agendas: [],
      },
    );
    return proposals;
  };
  expect(run().first).toEqual([{ meeting: '2', kind: 'client', name }]);
  expect(
    run()
      .back.map((x) => x.meeting)
      .sort(),
  ).toEqual(['1', '2']);
  rows[0].run.at = '32';
  expect(run().first).toEqual([]);
  expect(run().back).toHaveLength(2);
});
it.each([
  'wrong workspace',
  'stale run',
  'edited',
  'late fact',
  'changed object',
  'version',
  'unpublished',
  'hash',
])('rejects %s', (issue) => {
  const a = event('1');
  expect(index([a]).size).toBe(1);
  if (issue === 'wrong workspace') a.fact.workspaceId = 'another';
  if (issue === 'stale run') a.fact.runId = 'newer';
  if (issue === 'edited') a.doc.text += '此前口头安排取消。';
  if (issue === 'late fact') a.fact.createdAt = '13';
  if (issue === 'changed object') a.fact.object = '器材';
  if (issue === 'version') a.run.promptVersion = 'stage3@v9';
  if (issue === 'unpublished') a.run.first = false;
  if (issue === 'hash') a.run.work[0].hash = '0'.repeat(64);
  expect(index([a]).size).toBe(0);
});
it.each([
  name + '未确认巡演1期。',
  name + '不参与，仅确认了巡演1期。',
  '例如' + name + '确认了巡演1期。',
  name + '确认了事项，别人确认巡演1期。',
  name + '确认了会议，另有巡演1期。',
  '<!--' + name + '确认了巡演1期。-->',
  '别人确认了巡演1期。',
])('rejects detached, hidden or negative evidence %s', (quote) =>
  expect(event('1', '巡演1期', quote).run.work).toEqual([]),
);
it('requires literal, disjoint anchors and a precise type', () => {
  for (const activity of [
    null,
    { cue: '确定', matter: '巡演1期' },
    { cue: '确认', matter: '确认了巡演1期' },
    { cue: '确认', matter: name },
    { cue: '确认', matter: '巡演1期', project: '灯光' },
  ])
    expect(event('1', undefined, undefined, activity).run.work).toEqual([]);
});
it('honors exclusions, locks on another kind and ambiguous identities', () => {
  const rows = [event('1'), event('2')];
  const s = { kind: 'client' as const, id: 'c', name, status: 'active' as const };
  expect(tags(rows, policy, [s])).toMatchObject([{ id: 'c', meetings: ['1', '2'] }]);
  expect(tags(rows, { ...policy, deny: new Set(['2:c']) }, [s])).toEqual([]);
  expect(tags(rows, policy, [s, { ...s, id: 'd' }])).toEqual([]);
  expect(tags(rows, policy, [{ ...s, kind: 'project' }])).toEqual([]);
});

it('ignores words in a multi-turn hidden block even with a valid signed turn', () => {
  const e = event('1');
  const text = '<!--\n\n' + e.doc.text + '\n\n-->';
  const stage = buildStage0({ content: text });
  const pos = stage.turns.find((t) => t.text === e.doc.text)?.n;
  expect(pos).toBeDefined();
  e.doc.text = text;
  e.fact.turns = [pos!];
  e.run.work = snapshotFactWork(e.run, stage, [
    {
      subject: { name, refId: null },
      predicate: '确认',
      object: e.fact.object,
      confidence: 1,
      anchorTurns: [pos!],
      quote: e.fact.quote,
      activity: { cue: '确认', matter: e.fact.object },
    },
  ]);
  expect(index([e]).size).toBe(0);
});
it('does not mix a participant with a provider or use a personal-name reservation', () => {
  const a = event('1'),
    b = event('2');
  const data = index([a, b]);
  expect(data.get('2')!.participants).toHaveLength(1);
  const old = data.get('2')!.participants![0];
  data.set('2', {
    clients: [],
    projects: [],
    proofs: [{ ...old, provider: name, deliverable: old.matter, action: old.quote }],
  });
  expect(planTags([a.meeting, b.meeting], [], [], [], new Map(), undefined, data, policy)).toEqual([]);
  expect(tags([a, b], { ...policy, reservations: [{ name, owner: null, person: true }] })).toEqual([]);
});
it('does not invent another role when a delivery is present or malformed', () => {
  const e = event('1'),
    stage0 = buildStage0({ content: e.doc.text });
  for (const work of [{ role: 'provider', cue: '确认', deliverable: e.fact.object }, { role: 'unknown' }]) {
    const { output } = parseStage3Output(
      JSON.stringify({
        facts: [
          {
            ...e.fact,
            subject: { name },
            anchorTurns: [1],
            activity: { cue: '确认', matter: e.fact.object },
            work,
          },
        ],
      }),
      ['knowledge'],
      { stage0, skeletonIds: {} },
    );
    expect(output.facts[0].activity).toBeUndefined();
  }
});

it('rejects a Stage person even when the speaker is not in the roster', () => {
  const e = event('1'),
    stage0 = buildStage0({ content: e.doc.text });
  const { output } = parseStage3Output(
    JSON.stringify({
      facts: [
        {
          ...e.fact,
          subject: { name, refId: 'P:01' },
          anchorTurns: [1],
          activity: { cue: '确认', matter: e.fact.object },
        },
      ],
    }),
    ['knowledge'],
    { stage0, skeletonIds: {} },
  );
  expect(snapshotFactWork(e.run, stage0, output.facts)).toEqual([]);
});
it('does not choose a branch or override an explicit entity from name alone', () => {
  const rows = [event('1'), event('2')];
  const scope = { kind: 'client' as const, id: 'c', name, status: 'active' as const };
  for (const target of [
    { ...scope, parentId: 'parent' },
    { ...scope, entityId: 'entity' },
  ])
    expect(tags(rows, policy, [target])).toEqual([]);
});

it('keeps an anchored clause as participation through both arrival and backfill', () => {
  const rows = ['1', '2'].map((id) => {
    const e = event(id);
    const quote = e.fact.quote.slice(0, -1);
    const text = '会议期间，' + quote + '，流程已记录。';
    const stage0 = buildStage0({ content: text });
    const { output } = parseStage3Output(
      JSON.stringify({
        facts: [
          {
            subject: { name },
            predicate: '确认',
            object: e.fact.object,
            quote,
            anchorTurns: [1],
            activity: { cue: '确认', matter: e.fact.object },
          },
        ],
      }),
      ['knowledge'],
      { stage0, skeletonIds: {} },
    );
    e.run.promptVersion = 'stage3@v11';
    e.run.work = snapshotFactWork(e.run, stage0, output.facts);
    e.doc.text = e.meeting.text = text;
    e.fact.quote = quote;
    return e;
  });
  for (const first of [true, false]) {
    expect(index(rows, first).get('1')).toMatchObject({ proofs: [], participants: [{ name }] });
  }
  expect(tags(rows)).toMatchObject([{ kind: 'client', name, meetings: ['1', '2'] }]);
});
