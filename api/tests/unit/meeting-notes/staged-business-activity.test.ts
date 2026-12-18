import type { StageEndpoint } from '../../../src/modules/content-library/index.js';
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
  who = name,
  promptVersion = 'stage3@v10',
) {
  const ctx = { workspace, meeting: id, runId: 'run' + id, promptVersion };
  const stage0 = buildStage0({ content: quote });
  const { output } = parseStage3Output(
    JSON.stringify({
      facts: [
        { subject: { name: who }, predicate: '确认', object: matter, quote, anchorTurns: [1], activity },
      ],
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
  };
  const doc = { workspace, id, text: quote, when: id + '0', nodes: [] };
  const fact = {
    subjectEntityId: null as string | null,
    workspaceId: workspace,
    meetingId: id,
    runId: ctx.runId,
    id: 'f' + id,
    subject: who,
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
function endpoints(rows: Event[]): StageEndpoint[] {
  return rows.flatMap(({ fact: f }) =>
    f.subjectEntityId
      ? [
          {
            ...f,
            entity: f.subjectEntityId,
            name: f.subject,
            side: 'subject' as const,
            entityType: 'company' as const,
          },
        ]
      : [],
  );
}
function index(rows: Event[], first = true, subjects = endpoints(rows)) {
  return deliveryScopes(
    workspace,
    rows.map((x) => x.doc),
    rows.map((x) => x.run),
    [],
    first,
    rows.map((x) => x.fact),
    subjects,
  );
}
function tags(
  rows: Event[],
  p: NonNullable<Parameters<typeof planTags>[7]> = policy,
  scopes: Parameters<typeof planTags>[2] = [],
  subjects = endpoints(rows),
) {
  return planTags(
    rows.map((x) => x.meeting),
    [],
    scopes,
    [],
    new Map(),
    undefined,
    index(rows, true, subjects),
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
const project = '飞羽计划';
function milestone(id: string, matter = '第' + id + '期预算', who = project, version = 'stage3@v12') {
  return event(
    id,
    matter,
    who + '确认了' + matter + '。',
    { kind: 'project', cue: '确认', matter },
    who,
    version,
  );
}
it.each([
  { kind: 'client', expected: name, make: (id: string) => identified(id) },
  { kind: 'project', expected: project, make: (id: string) => milestone(id) },
  { kind: 'project', expected: project, make: (id: string) => id === '1' ? milestone(id) : approval(id).e },
])(
  'uses only available $kind evidence on arrival, and later backfills the first meeting',
  ({ kind, expected, make }) => {
    const rows = [make('1'), make('2')];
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
    expect(run().first).toEqual([{ meeting: '2', kind, name: expected }]);
    expect(
      run()
        .back.map((x) => x.meeting)
        .sort(),
    ).toEqual(['1', '2']);
    rows[0].run.at = '32';
    expect(run().first).toEqual([]);
    expect(run().back).toHaveLength(2);
  },
);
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
    expect(output.facts[0].work).toBeUndefined();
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

const identified = (id: string, entity = 'org') => {
  const row = event(id);
  row.fact.subjectEntityId = entity;
  return row;
};
const savedParty = {
  id: 'd',
  name,
  kind: 'client' as const,
  status: 'active',
  deliveryOrigin: true,
  ownerEntity: 'org',
};
it('pins a new activity group to its verified subject and reuses only the same unambiguous party', () => {
  const rows = [identified('1'), identified('2')];
  expect(tags(rows)).toMatchObject([{ kind: 'client', name, ownerEntity: 'org', meetings: ['1', '2'] }]);
  expect(tags(rows, policy, [savedParty])).toMatchObject([{ id: 'd', meetings: ['1', '2'] }]);
  expect(
    tags(rows, policy, [{ ...savedParty, deliveryOrigin: false, ownerEntity: undefined, entityId: 'org' }]),
  ).toMatchObject([{ id: 'd' }]);
  expect(tags(rows, policy, [{ ...savedParty, ownerEntity: 'other' }])).toEqual([]);
  expect(
    tags(rows, policy, [savedParty, { ...savedParty, id: 'branch', name: '分支', parentId: 'd' }]),
  ).toEqual([]);
  expect(tags(rows, { ...policy, deny: new Set(['2:d']) }, [savedParty])).toEqual([]);
  expect(tags(rows, { ...policy, cutoff: '21' })).toEqual([]);
  expect(tags(rows, { ...policy, families: new Map([['2', '1']]) })).toEqual([]);
  expect(tags([rows[0], event('2')])).toEqual([]);
  expect(tags([...rows, identified('3', 'other')])).toEqual([]);
  expect(tags([rows[0], identified('2', 'other')])).toEqual([]);
});
it('requires the exact local subject endpoint and never downgrades broken identities to name-only evidence', () => {
  const rows = [identified('1'), identified('2')],
    [a, b] = endpoints(rows);
  for (const patch of [
    { workspaceId: 'foreign' },
    { entity: 'other' },
    { meetingId: '2' },
    { turns: [2] },
    { quote: 'wrong' },
    { createdAt: '12' },
    { entityType: 'project' as const },
    { side: 'object' as const },
    { name: '其他' },
  ]) {
    expect(tags(rows, policy, [], [{ ...a, ...patch }, b])).toEqual([]);
  }
  expect(tags(rows, policy, [], [])).toEqual([]);
  expect(tags(rows, policy, [], [a, a, b])).toEqual([]);
});
it('uses a verified alias only on backfill with a unique matching entity and respects its exclusions', () => {
  const rows = [identified('1'), identified('2')];
  const renamed = { ...savedParty, name: '青禾艺术剧社' };
  const alias = { name, owner: renamed.id, role: 'client', alias: true };
  const p = { ...policy, reservations: [alias] };
  expect(tags(rows, p, [renamed])).toMatchObject([{ id: 'd', name: renamed.name, meetings: ['1', '2'] }]);
  expect(tags([...rows, identified('3', 'other')], p, [renamed])).toEqual([]);
  expect(tags(rows, { ...p, cutoff: '99' }, [renamed])).toEqual([]);
  expect(tags(rows, { ...p, deny: new Set(['1:d']) }, [renamed])).toEqual([]);
  expect(tags(rows, p, [{ ...renamed, ownerEntity: 'other' }])).toEqual([]);
  expect(tags(rows, p, [{ ...renamed, ownerEntity: undefined }])).toEqual([]);
  expect(tags(rows, { ...p, reservations: [{ ...alias, alias: false }] }, [renamed])).toEqual([]);
  expect(tags(rows, { ...p, reservations: [alias, { ...alias, owner: 'other' }] }, [renamed])).toEqual([]);
});

it('keeps project activity separate from delivery and institution roles, including historical versions', () => {
  const a = milestone('1'),
    b = milestone('2');
  expect(a.run.work).toMatchObject([{ role: 'projectActivity' }]);
  expect(
    event(
      '1',
      '一期预算',
      project + '确认了一期预算。',
      { cue: '确认', matter: '一期预算' },
      project,
      'stage3@v12',
    ).run.work,
  ).toEqual([]);
  expect(JSON.stringify(a.run.work)).not.toContain(project);
  expect(index([a]).get('1')).toMatchObject({
    proofs: [],
    clients: [],
    projects: [],
    participants: [{ kind: 'project', name: project }],
  });
  expect(tags([a])).toEqual([]);
  expect(tags([a, b])).toMatchObject([{ kind: 'project', name: project, meetings: ['1', '2'] }]);
  expect(milestone('1', '阶段交接', project, 'stage3@v11').run.work).toEqual([]);
  a.run.promptVersion = 'stage3@v11';
  expect(tags([a, b])).toEqual([]);
  expect(
    event(
      '2',
      '二期预算',
      project + '未确认二期预算。',
      { kind: 'project', cue: '确认', matter: '二期预算' },
      project,
      'stage3@v12',
    ).run.work,
  ).toEqual([]);
});
it('requires independent decisions with a single uncontested eligible project', () => {
  const a = milestone('1'),
    b = milestone('2');
  expect(tags([a, milestone('2', a.fact.object)])).toEqual([]);
  expect(tags([a, b], { ...policy, families: new Map([['2', '1']]) })).toEqual([]);
  expect(tags([a, b], { ...policy, manualProjects: new Map([['1', 'other']]) })).toEqual([]);
  expect(
    tags([a, b], { ...policy, deny: new Set(['1:d']) }, [
      { id: 'd', kind: 'project', name: project, status: 'active' },
    ]),
  ).toEqual([]);
  expect(
    tags([
      a,
      b,
      event(
        '3',
        '巡演计划',
        project + '确认了巡演计划。',
        { kind: 'client', cue: '确认', matter: '巡演计划' },
        project,
        'stage3@v12',
      ),
    ]),
  ).toEqual([]);
  expect(tags([milestone('1', '一期计划', '业务发展'), milestone('2', '二期预算', '业务发展')])).toEqual([]);
  const mixed = index([a, b]);
  mixed.get('1')!.participants!.push({
    ...mixed.get('1')!.participants![0],
    name: '松柏计划',
    quote: '松柏计划确认了第1期预算。',
    key: 'other',
  });
  expect(planTags([a.meeting, b.meeting], [], [], [], new Map(), undefined, mixed, policy)).toEqual([]);
});
it('checks the project subject endpoint before reusing a name', () => {
  const rows = [milestone('1'), milestone('2')];
  for (const r of rows) r.fact.subjectEntityId = 'p';
  const typed = endpoints(rows).map((e) => ({ ...e, entityType: 'project' as const }));
  expect(tags(rows, policy, [], typed)).toMatchObject([{ kind: 'project', ownerEntity: 'p' }]);
  expect(tags(rows)).toEqual([]);
  expect(tags(rows, policy, [], [])).toEqual([]);
  rows[1].fact.subjectEntityId = 'other';
  typed[1].entity = 'other';
  expect(tags(rows, policy, [], typed)).toEqual([]);
});

it('同一段落分人核对具名参与，保留原始段号，摘要和跨发言拼接不能作证', () => {
  const activity = { kind: 'client', cue: '确认', matter: '汇演档期' };
  const quote = name + '确认了汇演档期。';
  const body = [
    'Get达人', '📑 智能总结', quote, '原文',
    '🟢 说话人1 [00:00:01] 如果他们能到场再商量。\n🟣 说话人2 [00:00:02] ' + quote,
  ].join('\n\n');
  const row = event('1', activity.matter, quote, activity, name, 'stage3@v12');
  const stage0 = buildStage0({ content: body });
  const sign = (turn: number) => snapshotFactWork(row.run, stage0, [{
    subject: { name, refId: null }, predicate: '确认', object: activity.matter,
    quote, confidence: 1, anchorTurns: [turn], activity: { ...activity, kind: 'client' },
  }]);
  expect(sign(3)).toEqual([]);
  const originally = stage0.turns[4].speechSpans!;
  expect(originally).toHaveLength(2);
  const work = sign(5);
  expect(work).toHaveLength(1);
  row.run.work = work;
  row.doc.text = body;
  row.fact.turns = [5];
  expect(index([row]).get('1')?.participants).toMatchObject([{ name, matter: activity.matter }]);
  const start = stage0.turns[4].text.indexOf(quote);
  stage0.turns[4].speechSpans = [
    { from: start, to: start + name.length, speaker: 'p1' },
    { from: start + name.length, to: start + quote.length, speaker: 'p2' },
  ];
  expect(sign(5)).toEqual([]);
});

it('知识分路的参与和交付示例都能逐条解析、签名并按版本还原', async () => {
  const { buildStage3BranchTask, STAGE3_PROMPT_VERSION } = await import(
    '../../../src/modules/meeting-notes/runs/staged/prompts/interpret.js'
  );
  const task = buildStage3BranchTask({ branches: ['knowledge'] });
  const samples = task.split('\n').filter((line) => line.startsWith('{"subject":')).map((line) => JSON.parse(line));
  expect(samples).toHaveLength(4);
  expect(samples.map((s) => s.activity?.kind ?? 'work')).toEqual(['client', 'project', 'project', 'work']);
  const { restoreFactWork } = await import('../../../src/modules/meeting-notes/runs/staged/stageFactWork.js');
  for (const s of samples) {
    expect([s.activity, s.work].filter(Boolean)).toHaveLength(1);
    const stage0 = buildStage0({ content: s.quote });
    const ctx = { workspace, meeting: 'a', runId: 'r', promptVersion: STAGE3_PROMPT_VERSION };
    const { output } = parseStage3Output(JSON.stringify({ facts: [s] }), ['knowledge'], { stage0, skeletonIds: {} });
    const proof = snapshotFactWork(ctx, stage0, output.facts);
    expect(proof).toHaveLength(1);
    const row = { ...s, workspaceId: workspace, meetingId: 'a', runId: 'r', id: 'f',
      subject: s.subject.name, turns: s.anchorTurns, createdAt: '2' };
    expect(restoreFactWork(ctx, stage0, proof, [row], '1', '3')).toHaveLength(1);
    expect(restoreFactWork({ ...ctx, promptVersion: 'stage3@v12' }, stage0, proof, [row], '1', '3')).toEqual([]);
  }
  const next = milestone('2', '二期验收', project, STAGE3_PROMPT_VERSION);
  expect(tags([milestone('1'), next])).toMatchObject([{ kind: 'project', name: project, meetings: ['1', '2'] }]);
});

function approval(id: string, quote = name + '批准了' + project + '的第' + id + '期预算。', linked = false) {
  const matter = '第' + id + '期预算';
  const e = event(id, matter, quote, {}, name, 'stage3@v14');
  const stage0 = buildStage0({
    content: quote,
    entities: linked ? [{ id: 'p', name: project, type: 'project' }] : [],
  });
  const object = linked ? { name: project, refId: 'E:01' } : project + '的' + matter;
  const activity = { kind: 'project', cue: '批准', matter, targetProject: project };
  const fact = { subject: { name }, object, predicate: '批准', anchorTurns: [1], quote, activity };
  const { output } = parseStage3Output(JSON.stringify({ facts: [fact] }), ['knowledge'], {
    stage0,
    skeletonIds: {},
  });
  e.run.work = snapshotFactWork(e.run, stage0, output.facts);
  Object.assign(e.fact, {
    predicate: '批准',
    object: linked ? project : object,
    objectEntityId: linked ? 'p' : null,
  });
  return { e, stage0, facts: output.facts };
}

it('keeps the original decision maker but only tags the corroborated project', () => {
  const { e, stage0, facts } = approval('2');
  expect(e.run.work).toHaveLength(1);
  expect(facts[0].subject.name).toBe(name);
  expect(JSON.stringify(e.run.work)).not.toMatch(/剧社|飞羽|预算/);
  expect(index([e]).get('2')).toMatchObject({
    participants: [{ kind: 'project', name: project }],
    proofs: [],
  });
  expect(tags([e])).toEqual([]);
  expect(tags([approval('1').e, e])).toEqual([]);
  const pair = [milestone('1'), e];
  expect(tags(pair)).toMatchObject([{ kind: 'project', name: project, meetings: ['1', '2'] }]);
  expect(tags(pair, { ...policy, families: new Map([['2', '1']]) })).toEqual([]);
  expect(tags(pair, { ...policy, manualProjects: new Map([['2', 'wrong']]) })).toEqual([]);
  expect(snapshotFactWork({ ...e.run, promptVersion: 'stage3@v13' }, stage0, facts)).toEqual([]);
  e.fact.object = '其他计划的第二期预算';
  expect(index([e]).size).toBe(0);
});

it('requires a unique same-clause project, organization, matter and action', () => {
  for (const quote of [
    '青禾剧社批准了建设方案，飞羽计划的第1期预算。',
    '青禾剧社未批准飞羽计划的第1期预算。',
    '青禾剧社批准了飞羽计划的第1期预算和飞羽计划追加经费。',
    '青禾剧社批准了第1期预算。',
  ])
    expect(approval('1', quote).e.run.work).toEqual([]);
  const { e, stage0, facts } = approval('1');
  for (const patch of [
    { predicate: '了解' },
    { object: '第1期预算' },
    { subject: { name: project, refId: null } },
  ])
    expect(snapshotFactWork(e.run, stage0, [{ ...facts[0], ...patch }])).toEqual([]);
});

it('binds the project object to its original ID and verifies the current local endpoint', () => {
  const samples = ['1', '2'].map((id) => approval(id, undefined, true));
  const rows = samples.map((s) => s.e);
  const ends: StageEndpoint[] = rows.map(({ fact }) => ({
    ...fact,
    entity: 'p',
    name: project,
    side: 'object',
    entityType: 'project',
  }));
  expect(tags(rows, policy, [], ends)).toMatchObject([
    { kind: 'project', name: project, meetings: ['1', '2'] },
  ]);
  expect(tags(rows, policy, [], [])).toEqual([]);
  for (const patch of [
    { side: 'subject' as const },
    { entityType: 'company' as const },
    { workspaceId: 'other' },
  ])
    expect(tags(rows, policy, [], [{ ...ends[0], ...patch }, ends[1]])).toEqual([]);
  const { e, stage0, facts } = samples[0];
  stage0.entities[0].type = 'company';
  expect(snapshotFactWork(e.run, stage0, facts)).toEqual([]);
  Object.assign(e.fact, { objectEntityId: null });
  expect(index([e]).size).toBe(0);
});

it('requires the referenced approving institution to remain valid and separate from the project', () => {
  const { e, facts } = approval('2');
  const original = buildStage0({ content: e.doc.text, entities: [{ id: 'org', name, type: 'company' }] });
  facts[0].subject.refId = 'E:01';
  e.fact.subjectEntityId = 'org';
  e.run.work = snapshotFactWork(e.run, original, facts);
  const rows = [milestone('1'), e];
  expect(tags(rows)).toMatchObject([{ kind: 'project', name: project }]);
  expect(tags(rows, policy, [], [])).toEqual([]);
  expect(tags(rows, policy, [], [{ ...endpoints(rows)[0], entityType: 'project' }])).toEqual([]);
});

it('does not treat mention, comparison or future approval as an effective decision', () => {
  const { e, facts } = approval('1');
  for (const cue of ['提及', '讨论', '拟批准', '借鉴', '申请批准', '否决']) {
    const quote = e.fact.quote.replace('批准', cue);
    const changed = { ...facts[0], quote, predicate: cue, activity: { ...facts[0].activity!, cue } };
    expect(snapshotFactWork(e.run, buildStage0({ content: quote }), [changed])).toEqual([]);
  }
});

it('keeps ordinary facts but never accepts a malformed project or issuer reference as an unlinked decision', () => {
  const { e, facts, stage0 } = approval('1');
  for (const patch of [{ object: { name: project, refId: 'bad' } }, { subject: { name, refId: 123 } }]) {
    const { output } = parseStage3Output(
      JSON.stringify({ facts: [{ ...facts[0], ...patch }] }),
      ['knowledge'],
      { stage0, skeletonIds: {} },
    );
    expect(output.facts).toHaveLength(1);
    expect(snapshotFactWork(e.run, stage0, output.facts)).toEqual([]);
  }
});
