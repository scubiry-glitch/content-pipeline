import { it, expect } from 'vitest';
import {
  captureLogic,
  restoreLogic,
  type LogicContext,
} from '../../../src/modules/meeting-notes/runs/staged/stageLogic.js';
import {
  responsibilityAt,
  type ResponsibilityChange,
} from '../../../src/modules/meeting-notes/scope/responsibilityTimeline.js';
import { responsibilityStudy } from '../../../scripts/knowledge/meeting-responsibility-timeline.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import type { LogicInput } from '../../../src/modules/meeting-notes/scope/logicReplay.js';
import type { DeliveryIndex } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
const workspace = 'w',
  key = 'mn.commitment:1',
  to = 'mn.commitment:2';
const quote = '东港社把海堤测绘移交给南岛社，2026-02-05生效。';
const context: LogicContext = {
  workspace,
  meeting: 'h',
  day: '2026-02-07',
  turns: [quote],
  current: [{ label: 'C1', key: to, text: '南岛社接手海堤测绘', turns: [1] }],
  history: [
    { workspace, meeting: 's', day: '2026-02-01', label: 'H1', key, text: '东港社负责海堤测绘和堤坝巡检' },
  ],
};
const transfer = {
  src: 'C1',
  dst: 'H1',
  quote,
  turn: 1,
  kind: 'handover_from',
  old: '东港社',
  next: '南岛社',
  cue: '移交给',
  item: '海堤测绘',
  effective: '2026-02-05',
};
it('restores only grounded transfer terms, storing no original text or date', () => {
  const rows = captureLogic(context, [transfer]);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toMatch(/东港社|海堤|2026-/);
  expect(restoreLogic(context, rows)).toEqual([transfer]);
  expect(restoreLogic({ ...context, turns: [quote + '取消'] }, rows)).toEqual([]);
});
it.each([
  { effective: '2026-02-06' },
  { effective: undefined },
  { item: '东港社' },
  { item: '巡检' },
  { kind: 'branch_of' },
  { cue: '海堤测绘移交给' },
])('rejects unsupported scope %o', (patch) => {
  expect(captureLogic(context, [{ ...transfer, ...patch }])).toEqual([]);
});
it('does not promote an old undated handover to a dated one', () => {
  const { item, effective, ...old } = transfer;
  expect(restoreLogic(context, captureLogic(context, [old]))).toEqual([old]);
});

const dated: ResponsibilityChange = {
  workspace,
  from: key,
  to,
  recorded: '2026-02-08T12:00:00Z',
  effective: '2026-02-05',
  item: '海堤测绘',
  meeting: 'h',
  kind: 'handover_from',
};
const query = {
  workspace,
  key,
  item: '海堤测绘',
  day: '2026-02-06',
  cutoff: '2026-02-06T09:00:00Z',
  meeting: 'report',
};
it('answers effective-time and knowledge-time questions independently', () => {
  expect(responsibilityAt(query, [dated])).toMatchObject({ key, via: [] });
  expect(responsibilityAt({ ...query, cutoff: undefined }, [dated])).toEqual({ key: to, via: ['h'] });
  expect(responsibilityAt({ ...query, cutoff: undefined, day: '2026-02-04' }, [dated])?.key).toBe(key);
  expect(responsibilityAt({ ...query, cutoff: undefined, item: '堤坝巡检' }, [dated])?.key).toBe(key);
  expect(responsibilityAt({ ...query, cutoff: undefined, item: undefined }, [dated])).toBeUndefined();
});
it('swaps only the transferred item with no implicit movement of unrelated orders', () => {
  const check = (item: string, change: ResponsibilityChange) =>
    responsibilityAt({ ...query, item, cutoff: undefined }, [change])?.key;
  const items = ['海堤测绘', '堤坝巡检', '防洪值班'];
  expect(items.map((s) => check(s, dated))).toEqual([to, key, key]);
  expect(items.map((s) => check(s, { ...dated, item: '堤坝巡检' }))).toEqual([key, to, key]);
});
it('rejects missing dates, competing successors, closures, stale reports and cycles', () => {
  const check = (...changes: ResponsibilityChange[]) =>
    responsibilityAt({ ...query, cutoff: undefined }, changes);
  for (const bad of [
    { effective: undefined },
    { recorded: '' },
    { effective: '2026-02-30' },
    { to: key },
    { to: undefined },
    { item: undefined },
  ])
    expect(check({ ...dated, ...bad })).toBeUndefined();
  expect(check(dated, { ...dated, to: 'mn.commitment:3' })).toBeUndefined();
  expect(check(dated, { ...dated, from: to, to: key, effective: '2026-02-06' })).toBeUndefined();
  for (const kind of ['cancels', 'completes'] as const) expect(check({ ...dated, kind })).toBeUndefined();
  expect(check({ ...dated, kind: 'completes', meeting: 'report', effective: query.day })?.key).toBe(key);
  expect(check({ ...dated, kind: 'cancels', meeting: 'report', effective: query.day })).toBeUndefined();
  expect(check({ ...dated, workspace: 'other' })?.key).toBe(key);
});
it('follows only chronological transitions and stops if an assignee was already cancelled', () => {
  const next = { ...dated, meeting: 'x', effective: query.day, from: to, to: 'mn.commitment:3' };
  expect(responsibilityAt({ ...query, cutoff: undefined }, [next, dated, dated])).toEqual({
    key: next.to,
    via: ['h', 'x'],
  });
  expect(
    responsibilityAt({ ...query, cutoff: undefined }, [
      dated,
      { ...next, kind: 'cancels', effective: '2026-02-02' },
    ]),
  ).toBeUndefined();
});

function studyFixture() {
  const start = '东港社负责海堤测绘和堤坝巡检',
    report = '海堤测绘已经完成一半了';
  const times = ['2026-02-01T12:00:00Z', dated.recorded, query.cutoff];
  const docs = ['s', 'h', 'report'].map((id, i) => ({
    workspace,
    id,
    day: ['2026-02-01', context.day, query.day][i],
    when: times[i],
    text: [start, quote, report][i],
    nodes: [],
  }));
  const graph: LogicInput = {
    workspace,
    docs,
    nodes: [
      { key, meeting: 's', workspace, at: times[0], text: start, turns: [1] },
      { key: to, meeting: 'h', workspace, at: times[1], text: context.current[0].text, turns: [1] },
    ],
    records: [
      {
        workspace,
        meeting: 'h',
        at: times[1],
        first: true,
        last: true,
        logic: captureLogic(context, [transfer]),
      },
    ],
    edges: [
      {
        workspace,
        meeting: 'report',
        at: times[2],
        quote: report,
        turns: [1],
        id: 'r',
        rel: 'progresses',
        from: 'mn.meeting:report',
        to: key,
      },
    ],
  };
  const x: LanguageInput = {
    workspace,
    docs,
    anchors: [],
    finished: new Map(docs.map((d) => [d.id, d.when])),
    catalog: ['东港社', '南岛社', '围滩勘探'].map((name, i) => ({
      name,
      kind: i === 2 ? 'project' : 'client',
      workspace,
      id: 'p' + i,
      createdAt: '2026-01-01T12:00:00Z',
      status: 'active',
    })),
    refs: [{ meetingId: 'report', kind: 'client', scopeId: 'p1' }],
    deny: new Set(),
    runs: [],
    subjects: [],
  };
  const index: DeliveryIndex = new Map(
    ['s', 'h'].map((meeting, i) => [
      meeting,
      {
        clients: [],
        projects: [],
        proofs: [
          {
            workspace,
            meeting,
            at: times[i],
            key: i ? to : key,
            provider: x.catalog[i].name,
            action: docs[i].text,
            quote: docs[i].text,
            deliverable: '海堤测绘',
          },
        ],
      },
    ]),
  );
  const run = () =>
    responsibilityStudy(x, graph, { first: [], back: [] }, { firstDelivery: index, backDelivery: index });
  return { run, index, graph, x };
}
it('revises a late recorded assignment without leaking its result into first tagging', () => {
  const { run } = studyFixture();
  const { first, back } = run();
  expect(first.gain.client.conflict).toBe(1);
  expect(back.gain.client.hit).toBe(1);
  expect(back.transferred).toBe(1);
  expect(back.gain.project.hit).toBe(0);
  expect(JSON.stringify(run())).not.toMatch(/东港|海堤|mn.commitment|p1/);
});
it.each([
  'unverified',
  'cross',
  'retracted',
  'denied',
  'undated',
  'blocked',
  'unrelated',
  'hidden',
  'noVersion',
])('does not attribute %s work', (mode) => {
  const { run, index, graph, x } = studyFixture();
  if (mode === 'unverified') graph.edges[0].quote = '填造缺失的原文';
  if (mode === 'cross') index.get('h')!.proofs![0].workspace = 'else';
  if (mode === 'retracted') index.delete('h');
  if (mode === 'denied') x.deny = new Set(['report:p1']);
  if (mode === 'undated') {
    const { item, effective, ...old } = transfer;
    graph.records[0].logic = captureLogic(context, [old]);
  }
  if (mode === 'blocked') graph.edges.push({ ...graph.edges[0], id: 'cancel', rel: 'cancels' });
  if (mode === 'unrelated') index.get('h')!.proofs![0].deliverable = '打印票据';
  if (mode === 'hidden') graph.docs[2].text = '<!--海堤测绘已经完成一半了-->';
  if (mode === 'noVersion') index.get('h')!.proofs![0].explicitOnly = true;
  expect(run().back.gain.covered).toBe(0);
});

it('isolates the present roster from initial evidence and does not infer business from employment', () => {
  const { graph, x } = studyFixture();
  graph.records = [];
  x.docs[0].nodes.push({
    kind: 'mn.commitment',
    key,
    actor: 'person',
    originalAction: true,
    sourceText: x.docs[0].text,
    quote: x.docs[0].text,
    text: x.docs[0].text,
  });
  x.anchors = [{ workspace, meeting: 's', key, turns: [1], at: x.docs[0].when }];
  const roster = [{ workspace, meeting: 's', key, actor: 'person', organization: '东港社' }];
  const check = () => responsibilityStudy(x, graph, { first: [], back: [] }, { roster });
  expect(check().first.affiliation.all).toBe(0);
  expect(check().back.affiliation.gaps).toBe(1);
  expect(check().back.gain.covered).toBe(0);
  for (const change of [
    { actor: 'wrong' },
    { workspace: 'other' },
    { key: 'foreign' },
    { meeting: 'report' },
  ]) {
    const other = responsibilityStudy(
      x,
      graph,
      { first: [], back: [] },
      { roster: [{ ...roster[0], ...change }] },
    );
    expect(other.back.affiliation.gaps).toBe(0);
  }
});
it('preserves multiple dated work items on the same pair of parties', () => {
  const text = quote.replace('海堤测绘', '海堤测绘和堤坝巡检');
  const ctx = { ...context, turns: [text], current: [{ ...context.current[0], text }] };
  const claims = [transfer.item, '堤坝巡检'].map((item) => ({ ...transfer, quote: text, item }));
  expect(restoreLogic(ctx, captureLogic(ctx, claims))).toEqual(claims);
});
it('compares microseconds at the cutoff and rejects corrupt timestamps', () => {
  const before = { ...query, cutoff: '2026-02-08T12:00:00.000002Z' };
  expect(responsibilityAt(before, [{ ...dated, recorded: before.cutoff }])?.key).toBe(to);
  expect(responsibilityAt(before, [{ ...dated, recorded: '2026-02-08T12:00:00.000003Z' }])?.key).toBe(key);
  expect(responsibilityAt({ ...query, cutoff: '' }, [dated])).toBeUndefined();
});
it('does not inherit a prior project when only the delivery agent has changed', () => {
  const { index, run, x } = studyFixture();
  const action = index.get('s')!.proofs![0];
  action.project = x.catalog[2].name;
  action.quote += '，属于围滩勘探。';
  expect(run().first.gain.project.unknown).toBe(1);
  expect(run().back.gain.project.unknown).toBe(0);
});

it('does not use the generated task alone to confirm the old deliverable', () => {
  const { graph, run } = studyFixture();
  graph.docs[0].text = '东港社只承接其他未指定的事。';
  const result = run().back;
  expect(result.handover).toBe(1);
  expect(result.dated).toBe(0);
  expect(result.gain.covered).toBe(0);
});
it('separates confirmed assignments from contested catalog identities and dates', () => {
  const { run, x } = studyFixture();
  x.catalog[0].createdAt = query.cutoff;
  expect(run().first.gain.covered).toBe(0);
  x.catalog.push({ ...x.catalog[1], id: 'p3' });
  expect(run().back.gain.covered).toBe(0);
});
it('prevents an already covered meeting from gaining a second vote', () => {
  const { graph, x, index } = studyFixture();
  const rows = [{ meeting: 'report', scope: 'p2' }];
  const result = responsibilityStudy(
    x,
    graph,
    { first: rows, back: rows },
    { firstDelivery: index, backDelivery: index },
  );
  expect(result.back.identified).toEqual({ all: 1, gaps: 0 });
  expect(result.back.gain.covered).toBe(0);
});
