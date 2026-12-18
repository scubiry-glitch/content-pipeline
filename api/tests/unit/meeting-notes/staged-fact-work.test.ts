import { it, expect } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { parseStage3Output } from '../../../src/modules/meeting-notes/runs/staged/stage3.js';
import { snapshotFactWork } from '../../../src/modules/meeting-notes/runs/staged/stageFactWork.js';
import { deliveryScopes, readDeliveries } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
import type { Proposal } from '../../../scripts/knowledge/meeting-stack.js';

const workspace = 'w';
const policy = {
  workspace,
  families: new Map<string, string>(),
  reservations: [],
  deny: new Set<string>(),
  manualProjects: new Map<string, string>(),
};
function event(id: string, role = 'provider', subject = '辰光工坊', predicate = '交付', object = '灯光图纸') {
  const quote = subject + predicate + object + '第' + id + '版';
  const identity = { workspace, meeting: id, runId: 'run' + id };
  const stage0 = buildStage0({ content: quote });
  const { output } = parseStage3Output(
    JSON.stringify({
      facts: [
        {
          subject: { name: subject, refId: null },
          predicate,
          object,
          quote,
          anchorTurns: [1],
          work: { role, cue: predicate, deliverable: object },
          confidence: 1,
        },
      ],
    }),
    ['knowledge'],
    { stage0, skeletonIds: {} },
  );
  expect(output.facts).toHaveLength(1);
  const work = snapshotFactWork(identity, stage0, output.facts);
  const run = { ...identity, work, first: true, last: true, snapshot: null, at: id + '1' };
  const fact = {
    workspaceId: workspace,
    meetingId: id,
    runId: identity.runId,
    createdAt: id + '0',
    id: 'fact' + id,
    subject,
    predicate,
    object,
    quote,
    turns: [1],
  };
  const doc = { workspace, id, when: id, text: quote, nodes: [] };
  const meeting = { ...doc, ingestedAt: id, date: null, title: '工作例会', names: [] };
  return { run, fact, doc, meeting, output, identity, stage0 };
}
function replay(events: ReturnType<typeof event>[], first = true) {
  return deliveryScopes(
    workspace,
    events.map((t) => t.doc),
    events.map((t) => t.run),
    [],
    first,
    events.map((t) => t.fact),
  );
}
const tags = (rows: ReturnType<typeof event>[]) =>
  planTags(
    rows.map((t) => t.meeting),
    [],
    [],
    [],
    new Map(),
    undefined,
    replay(rows),
    policy,
  );
it.each([
  ['provider', '辰光工坊', '交付', 'client'],
  ['recipient', '北湖展厅', '接收', 'client'],
  ['project', '星火计划', '完成', 'project'],
])('grounds %s in two meetings without a delivery decision', (role, name, verb, kind) => {
  const rows = ['1', '2'].map((id) => event(id, role, name, verb));
  expect(JSON.stringify(rows[0].run.work)).not.toContain(name);
  expect(replay(rows).get('1')).toMatchObject({ clients: [], projects: [], proofs: [{ [role]: name }] });
  expect(tags(rows.slice(0, 1))).toEqual([]);
  expect(tags(rows)).toMatchObject([{ kind, name, meetings: ['1', '2'], deliveryOrigin: true }]);
});
it('does not assign an existing scope from one isolated fact, opposing roles or a copy', () => {
  const a = event('1'),
    b = event('2', 'recipient', '辰光工坊', '接收');
  expect(
    planTags(
      [a.meeting, b.meeting],
      [],
      [{ kind: 'client', status: 'active', name: '辰光工坊', id: 's' }],
      [],
      new Map(),
      undefined,
      replay([a, b]),
      policy,
    ),
  ).toEqual([]);
  expect(tags([a, b])).toEqual([]);
  expect(tags([a, event('1')])).toEqual([]);
});
it.each(['workspace', 'run', 'updated', 'source', 'missing', 'late', 'predicate', 'object', 'changedRole'])(
  'drops %s evidence without reviving the other run',
  (issue) => {
    const e = event('1');
    if (issue === 'workspace') e.fact.workspaceId = 'other';
    if (issue === 'run') e.fact.runId = 'other';
    if (issue === 'updated') e.fact.createdAt = '12';
    if (issue === 'source') e.doc.text += '，前面的安排取消。';
    if (issue === 'missing') e.run.work = [];
    if (issue === 'late') e.run.first = false;
    if (issue === 'predicate') e.fact.predicate = '收到';
    if (issue === 'object') e.fact.object = '另一批';
    if (issue === 'changedRole') e.run.work[0].role = 'recipient';
    expect(replay([e]).size).toBe(0);
    if (issue === 'late') expect(replay([e], false).size).toBe(1);
  },
);
it('keeps an ordinary fact but rejects invented role or nonverbatim, overlapping, negative evidence', () => {
  for (const e of [
    event('1', 'person'),
    event('1', 'provider', '例如辰光工坊'),
    event('1', 'provider', '辰光工坊', '交付', '辰光工坊'),
  ])
    expect(replay([e]).size).toBe(0);
  const e = event('1');
  e.output.facts[0].work!.cue = '承办';
  expect(snapshotFactWork(e.identity, e.stage0, e.output.facts)).toEqual([]);
});
it('preserves the meaning of a summarized triple while grounding the work in its own spans', () => {
  const e = event('1');
  const f = e.output.facts[0];
  f.predicate = e.fact.predicate = '已完成交付';
  f.object = e.fact.object = '展台照明设计图';
  e.run.work = snapshotFactWork(e.identity, e.stage0, [f]);
  expect(replay([e]).get('1')?.proofs?.[0].deliverable).toBe('灯光图纸');
  expect(JSON.stringify(e.run.work)).not.toMatch(/图纸|设计图|交付/);
  e.run.work[0].item[0]++;
  expect(replay([e]).size).toBe(0);
});
it('rejects clipped affirmative fragments in a conditional or cancelled sentence', () => {
  const e = event('1');
  const stage = buildStage0({ content: '如果' + e.fact.quote + '，我们才会验收。' });
  expect(snapshotFactWork(e.identity, stage, e.output.facts)).toEqual([]);
});
it('reads active Stage facts via the public contract only for the selected successful run', async () => {
  const e = event('1');
  const queries: string[] = [];
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      queries.push(sql);
      if (sql.includes('FROM mn_runs')) {
        expect(sql).toContain('ANY($3::text[])');
        expect(params).toEqual([
          'w',
          ['1'],
          ['stage3@v8', 'stage3@v9', 'stage3@v10', 'stage3@v11', 'stage3@v12', 'stage3@v13', 'stage3@v14'],
        ]);
      } else expect(params).toEqual(['w', ['1']]);
      expect(sql).toContain('a.workspace_id=$1');
      expect(sql).toContain('a.is_deleted IS NOT TRUE');
      if (sql.includes('FROM mn_runs'))
        return {
          rows: [
            { ...e.run, first: false },
            { ...e.run, runId: 'early', last: false, work: null },
          ],
        };
      if (sql.includes('FROM content_facts')) {
        expect(sql).toContain('f.is_current IS TRUE');
        expect(sql).toContain("f.context->>'runId'");
        return { rows: [e.fact] };
      }
      if (sql.includes('SELECT a.id,a.content')) return { rows: [{ id: '1', content: e.doc.text }] };
      throw Error('unexpected query');
    },
  };
  expect((await readDeliveries(db, 'w', [e.meeting], true)).size).toBe(0);
  expect(queries).toHaveLength(1);
  expect((await readDeliveries(db, 'w', [e.meeting])).get('1')?.proofs).toHaveLength(1);
});
it('replays the first chronologically eligible discovery and backfills the earlier meeting without labels', () => {
  const events = [event('1'), event('2')];
  const rows = { first: [] as Proposal[], back: [] as Proposal[] };
  const clock = {
    finished: new Map(events.map((e) => [e.doc.id, e.run.at])),
    namesAt: new Map(),
    agendas: [],
    firstDelivery: replay(events),
    backDelivery: replay(events, false),
    deliveryPolicy: policy,
  };
  arrivalCatalog(
    workspace,
    events.map((e) => e.meeting),
    [],
    [],
    new Map(),
    new Set(),
    [],
    () => false,
    { first: new Set(), back: new Set() },
    rows,
    clock,
  );
  expect(rows.first).toEqual([{ meeting: '2', kind: 'client', name: '辰光工坊' }]);
  expect(rows.back.map((r) => r.meeting)).toEqual(['1', '2']);
});

it('uses a short, complete clause in a longer sentence only with the new contract and independent support', () => {
  const rows = ['1', '2'].map((id) => {
    const e = event(id);
    const run = { ...e.run, promptVersion: 'stage3@v11' };
    const text =
      '本次工作包括' + '现场布置及技术核验、'.repeat(9) + '设备清点，' + e.fact.quote + '，资料已经归档。';
    const stage = buildStage0({ content: text });
    expect(snapshotFactWork(e.identity, stage, e.output.facts)).toEqual([]);
    run.work = snapshotFactWork(run, stage, e.output.facts);
    expect(run.work).toHaveLength(1);
    expect(JSON.stringify(run.work)).not.toContain(e.fact.quote);
    return { ...e, run, doc: { ...e.doc, text }, meeting: { ...e.meeting, text } };
  });
  expect(replay(rows).get('1')?.proofs?.[0]).toMatchObject({
    provider: '辰光工坊',
    quote: rows[0].fact.quote,
  });
  expect(tags(rows.slice(0, 1))).toEqual([]);
  expect(tags(rows)).toMatchObject([{ kind: 'client', meetings: ['1', '2'] }]);
  rows[0].run.promptVersion = 'stage3@v10';
  expect(replay(rows).has('1')).toBe(false);
  rows[0].run.promptVersion = 'stage3@v11';
  rows[0].doc.text = rows[0].doc.text.replace('设备清点', '人员清点');
  expect(replay(rows).has('1')).toBe(false);
});

it('rejects ambiguity, hidden, hypothetical, quoted and revoked work without clipping context', () => {
  const e = event('1');
  const q = e.fact.quote;
  const ctx = { ...e.identity, promptVersion: 'stage3@v11' };
  for (const content of [
    '如果审批通过，' + q + '。',
    '消息称，' + q + '，尚未确认。',
    '上次是' + q + '，需要归档。',
    '此前说过，' + q + '，后来取消了。',
    '会上举例，' + q + '。',
    q + '，' + q + '。',
    '<!--开始，' + q + '，结束-->',
    '背景'.repeat(155) + '，' + q + '。',
  ])
    expect(snapshotFactWork(ctx, buildStage0({ content }), e.output.facts)).toEqual([]);
  const content = '<!--\n\n会上，' + q + '。\n\n-->';
  const stage = buildStage0({ content });
  const turn = stage.turns.find((t) => t.text.includes(q))!.n;
  e.output.facts[0].anchorTurns = [turn];
  const run = { ...e.run, ...ctx, work: snapshotFactWork(ctx, stage, e.output.facts) };
  expect(
    replay([{ ...e, run, fact: { ...e.fact, turns: [turn] }, doc: { ...e.doc, text: content } }]).size,
  ).toBe(0);
});

it.each([
  ['project', 'project'],
  ['provider', 'company'],
  ['recipient', 'organization'],
])('checks the Stage identity before accepting a %s delivery or activity', (role, type) => {
  const e = event(
    '1',
    role,
    '辰光工坊',
    role === 'project' ? '完成' : role === 'recipient' ? '接收' : '交付',
  );
  const { subject: name, predicate: cue, object: deliverable } = e.fact;
  const stage = buildStage0({ content: e.fact.quote, entities: [{ id: 'one', name, type }] });
  const [ref] = stage.entities;
  const ctx = { ...e.identity, promptVersion: 'stage3@v13' };
  const base = e.output.facts[0];
  const claims = [
    base,
    { ...base, work: { [role]: name, cue, deliverable } },
    {
      ...base,
      work: undefined,
      activity: {
        kind: type === 'project' ? ('project' as const) : ('client' as const),
        cue,
        matter: deliverable,
      },
    },
  ];
  for (const f of claims) {
    const check = (refId: string | null = ref.ref) =>
      snapshotFactWork(ctx, stage, [{ ...f, subject: { name, refId } }]).length;
    expect(check()).toBe(1);
    expect(check(null)).toBe(1);
    expect(check('P:01')).toBe(0);
    expect(check('E:99')).toBe(0);
    ref.type = type === 'project' ? 'company' : 'project';
    expect(check()).toBe(0);
    ref.type = type;
    ref.name = '另一主体';
    expect(check()).toBe(0);
    ref.aliases = [name];
    expect(check()).toBe(1);
    stage.refMap.entities[ref.ref] = 'another';
    expect(check()).toBe(0);
    stage.refMap.entities[ref.ref] = ref.id;
    ref.name = name;
    ref.aliases = [];
  }
});
