import { expect, it } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { snapshotFactWork } from '../../../src/modules/meeting-notes/runs/staged/stageFactWork.js';
import {
  snapshotMandates,
  takeMandates,
} from '../../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import {
  alignDeliveries,
  type LocatedDelivery,
} from '../../../src/modules/meeting-notes/scope/deliveryAlignment.js';
import { deliveryScopes } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';

const workspace = 'w',
  project = '青山工程',
  provider = '沙燕工坊',
  recipient = '江南馆';
const policy = {
  workspace,
  families: new Map<string, string>(),
  deny: new Set<string>(),
  reservations: [],
  manualProjects: new Map<string, string>(),
};
function example(
  id: string,
  deliverable: string,
  options: {
    change?: boolean;
    factOnlyName?: boolean;
    otherTurn?: boolean;
    reversed?: boolean;
    otherPosition?: boolean;
  } = {},
) {
  const ctx = { workspace, meeting: id, runId: 'r' + id };
  const named = id !== '3';
  const action = '第' + id + '次制作' + deliverable;
  const delivery = provider + '向' + recipient + '交付' + deliverable;
  const prefix = (named ? project : '本批') + '第' + id + '期由';
  const first = options.otherPosition ? '河西馆另行接收' + deliverable + '，' : '';
  const quote = first + prefix + delivery + '。';
  const turn = options.otherTurn ? 6 : 2;
  const assignment = options.otherPosition
    ? first.slice(0, -1)
    : options.otherTurn
      ? '确认本次制作' + deliverable
      : options.factOnlyName
        ? delivery
        : quote;
  const accept = options.change ? '偏差小于五秒' : '偏差小于三秒';
  const context = {
    commissioner: { turn: 3, value: '风信社', quote: '风信社委托制作' + deliverable },
    objective: { turn: 4, value: '重现潮汐涨落', quote: deliverable + '用于重现潮汐涨落' },
    acceptance: { turn: 5, value: accept, quote: deliverable + '要求' + accept },
  };
  const text = [
    action,
    options.otherTurn ? assignment : quote,
    ...Object.values(context).map((c) => c.quote),
    ...(options.otherTurn ? [quote] : []),
  ].join('\n\n');
  const stage = buildStage0({ content: text });
  const mandate = {
    turn: 2,
    quote: assignment,
    deliverable,
    context,
    ...(!options.otherTurn && !options.otherPosition
      ? { provider, recipient, project: named && !options.factOnlyName ? project : undefined }
      : {}),
  };
  const sk = {
    decisions: [],
    commitments: [{ localId: 'C1', anchorTurns: [1], quote: action, mandate }],
  } as unknown as Parameters<typeof takeMandates>[1];
  const snapshot = snapshotMandates(ctx, stage, takeMandates(stage, sk), sk, {
    C1: { type: 'mn.commitment', id },
  });
  const fact = {
    subject: provider,
    predicate: '交付',
    object: recipient,
    quote,
    turns: [turn],
    workspaceId: workspace,
    meetingId: id,
    id: 'f' + id,
    runId: ctx.runId,
    createdAt: id + '0',
  };
  const work = snapshotFactWork(ctx, stage, [
    {
      subject: { name: provider, refId: null },
      predicate: '交付',
      object: recipient,
      anchorTurns: [turn],
      quote,
      confidence: 1,
      work: {
        provider: options.reversed ? recipient : provider,
        recipient: options.reversed ? provider : recipient,
        project: named ? project : undefined,
        deliverable,
        cue: '交付',
      },
    },
  ]);
  expect(work.length).toBe(1);
  expect(snapshot.items.length).toBe(1);
  const run = { ...ctx, at: id + '1', first: true, last: true, work, snapshot };
  const key = 'mn.commitment:' + id;
  const doc = {
    workspace,
    id,
    when: id,
    text,
    nodes: [{ key, kind: 'mn.commitment', quote: action, sourceText: action, originalAction: true }],
  };
  const anchor = { ...ctx, key, turns: [1], at: id + '0' };
  const meeting = { id, text, title: '周会', ingestedAt: id, date: null, names: [] };
  return { meeting, doc, anchor, run, fact };
}
type Row = ReturnType<typeof example>;
function replay(xs: Row[], first = true) {
  const index = deliveryScopes(
    workspace,
    xs.map((x) => x.doc),
    xs.map((x) => x.run),
    xs.map((x) => x.anchor),
    first,
    xs.map((x) => x.fact),
  );
  const tags = planTags(
    xs.map((x) => x.meeting),
    [],
    [],
    [],
    new Map(),
    undefined,
    index,
    policy,
  );
  return { index, projects: tags.filter((x) => x.kind === 'project').flatMap((x) => x.meetings) };
}
const trio = (change = false) => [
  example('1', '计时器'),
  example('2', '计时器'),
  example('3', '计时器', { change }),
];
it('cannot use the bare fact as a second route around an explicit conflicting acceptance condition', () => {
  for (const first of [true, false]) {
    expect(replay(trio(), first).projects).toEqual(['1', '2', '3']);
    expect(replay(trio(true), first).projects).toEqual(['1', '2']);
  }
});
it('joins the project and the mandate on the same original occurrence, retaining both provenance keys', () => {
  const a = example('1', '潮汐灯箱', { factOnlyName: true }),
    b = example('2', '海浪模型', { factOnlyName: true }),
    c = example('3', '计时器');
  const { projects, index } = replay([a, b, c]);
  expect(projects).toEqual(['1', '2', '3']);
  expect(index.get('1')?.proofs).toMatchObject([
    {
      key: 'mn.commitment:1',
      factKeys: ['stage.fact:f1'],
      project,
      context: { objective: { value: '重现潮汐涨落' } },
    },
  ]);
  expect(index.get('1')?.projects).toEqual([]);
  expect(replay([a, c]).projects).toEqual([]);
  expect(replay([a, b, example('3', '计时器', { change: true })]).projects).toEqual(['1', '2']);
});
it.each(['otherTurn', 'otherPosition'] as const)('does not combine the same item name at %s', (k) => {
  const xs = [
    example('1', '潮汐灯箱', { [k]: true }),
    example('2', '海浪模型', { [k]: true }),
    example('3', '计时器'),
  ];
  expect(replay(xs).projects).toEqual(['1', '2']);
});
it('rejects contradictory assignments on the same occurrence, including direct roles', () => {
  const item = example('1', '潮汐灯箱', { reversed: true });
  expect(replay([item]).index.size).toBe(0);
});
it.each(['late', 'otherRun', 'withdrawn', 'missingAction', 'hidden'] as const)(
  'drops the joint conclusion after %s evidence',
  (mode) => {
    const a = example('1', '潮汐灯箱', { factOnlyName: true }),
      b = example('2', '海浪模型', { factOnlyName: true }),
      c = example('3', '计时器');
    if (mode === 'otherRun') a.fact.runId = 'x';
    if (mode === 'late') a.fact.createdAt = '2';
    if (mode === 'withdrawn') a.fact.quote = '已经修改';
    if (mode === 'missingAction') a.doc.nodes = [];
    if (mode === 'hidden') a.doc.workspace = 'other';
    expect(replay([a, b, c]).projects).not.toContain('3');
  },
);
it('does not turn the loss of a conflicting action into permission to transfer the project', () => {
  const xs = trio(true);
  xs[2].doc.nodes = [];
  expect(replay(xs).projects).toEqual(['1', '2']);
});
it('never lets a second occurrence of the same item omit an incompatible condition in this meeting', () => {
  const xs = trio(true);
  xs[2] = example('3', '计时器', { otherTurn: true, change: true });
  expect(replay(xs).projects).toEqual(['1', '2']);
});

function located(): LocatedDelivery {
  const [proof] = replay([example('1', '灯箱')]).index.get('1')!.proofs!;
  return { ...proof, turn: 2, itemStart: 9 };
}

it('isolates a disagreement to one branch, preserving an independent delivery in the same meeting', () => {
  const a = located();
  const b = { ...a, turn: 7, key: 'mn.commitment:2', project: '蓝山工程' };
  const conflict = { ...a, context: undefined, key: 'stage.fact:2', project: '金山工程' };
  const result = alignDeliveries([a, b], [conflict], new Set());
  expect(result.projects).toEqual([b.project]);
  expect(result.proofs.map((p) => p.key)).toEqual([b.key]);
});

it('never invents a direction by pooling two partial role assignments', () => {
  const a = located();
  const source = { ...a, project: undefined, recipient: undefined };
  const target = { ...a, key: 'stage.fact:2', context: undefined, provider: undefined };
  const result = alignDeliveries([source], [target], new Set());
  expect(result.proofs).toEqual([]);
  expect(result.projects).toEqual([]);
  expect(result.clients).toContain(provider);
  expect(result.clients).not.toContain(recipient);
});

it('cannot infer a project from a bare fact when the mandate snapshot is unreadable', () => {
  const xs = trio(true);
  xs[2].run.snapshot.source = '0'.repeat(64);
  const result = replay(xs);
  expect(result.index.get('3')?.proofs).toMatchObject([{ explicitOnly: true }]);
  expect(result.projects).toEqual(['1', '2']);
});
