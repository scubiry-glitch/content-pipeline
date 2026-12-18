import {
  activityLocator,
  visibleActivityTurns,
} from '../../../src/modules/meeting-notes/scope/activityTurns.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { it, expect } from 'vitest';
import { companyEvidence } from '../../../src/modules/meeting-notes/scope/companyEvidence.js';
import {
  deliveryGrowth,
  type DeliveryPolicy,
  type DeliveryScope,
} from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
const policy: DeliveryPolicy = {
  workspace: 'w',
  reservations: [],
  manualProjects: new Map(),
  deny: new Set(),
  families: new Map(),
};
function fixture(name = '青帆', extra: string[] = []) {
  const docs = ['甲板', '机舱', '舷窗', ...extra].map((item, i) => {
    const quote = name + '已经确认了' + item + '的维修合同。';
    return {
      id: String(i + 1),
      title: '设备讨论',
      ingestedAt: String(i + 1) + '0',
      names: [] as { kind: 'client'; name: string }[],
      date: null,
      text: '<!-- 提示 -->\n\n' + quote + '\n\n' + name + '明天复核' + item + '的预算。',
    };
  });
  const runs = docs.map((m) => ({
    workspace: 'w',
    meeting: m.id,
    at: m.id + '3',
    title: m.title,
    runId: 'r' + m.id,
  }));
  const facts = docs.map((m, i) => ({
    id: 'f' + m.id,
    workspaceId: 'w',
    meetingId: m.id,
    subject: name,
    predicate: '确认',
    object: '合同' + m.id,
    quote: m.text.split('\n\n')[1],
    turns: [2],
    createdAt: m.id + '2',
    runId: runs[i].runId,
  }));
  const ends = facts.map((f) => ({
    ...f,
    entity: 'org',
    name,
    entityType: 'company' as const,
    side: 'subject' as const,
  }));
  function index() {
    const rows = companyEvidence('w', docs, runs, facts, ends);
    return new Map(
      docs.map((m) => [m.id, { projects: [], clients: [], company: rows.filter((c) => c.meeting === m.id) }]),
    );
  }
  function grow(p = policy, scopes: DeliveryScope[] = []) {
    return deliveryGrowth(docs, scopes, index(), p, [], new Map());
  }
  return { name, docs, runs, facts, ends, index, grow };
}
const target = {
  kind: 'client' as const,
  id: 's',
  name: '青帆',
  status: 'active',
  deliveryOrigin: true,
  ownerEntity: 'org',
};
it.each(['青帆', '星港制造'])(
  'discovers %s from three independent named sources without headings or projects',
  (name) => {
    const x = fixture(name);
    expect(x.grow()).toMatchObject([
      { name, ownerEntity: 'org', kind: 'client', deliveryOrigin: true, meetings: ['1', '2', '3'] },
    ]);
    x.docs.reverse();
    x.runs.reverse();
    x.ends.reverse();
    expect(x.grow()).toMatchObject([{ meetings: ['1', '2', '3'] }]);
    expect(x.grow(policy, [{ ...target, name }])).toMatchObject([{ id: 's', meetings: ['1', '2', '3'] }]);
    x.facts.pop();
    expect(x.grow(policy, [{ ...target, name }])).toEqual([]);
  },
);
it('freezes the first two meetings without later evidence, then confirms and backfills all three', () => {
  const x = fixture(),
    index = x.index();
  const coverage = { first: new Set<string>(), back: new Set<string>() };
  arrivalCatalog('w', x.docs, [], [], new Map(), new Set(), [], () => false, coverage, undefined, {
    finished: new Map(x.runs.map((r) => [r.meeting, r.at])),
    namesAt: new Map(),
    agendas: [],
    firstDelivery: index,
    backDelivery: index,
    deliveryPolicy: policy,
  });
  expect([...coverage.first]).toEqual(['3']);
  expect([...coverage.back]).toEqual(['1', '2', '3']);
  expect(x.grow({ ...policy, cutoff: '32' })).toEqual([]);
  expect(x.grow({ ...policy, cutoff: '33' })).toHaveLength(1);
});
it.each([
  'two',
  'same family',
  'same body',
  'reused claim',
  'reused supporting line',
  'one turn',
  'stale anchor',
  'hidden',
  'veto',
  'foreign',
  'wrong run',
  'late',
  'conflict',
  'branch',
  'excluded',
  'renamed',
  'person',
  'ancestor',
  'ambiguous',
  'other identity',
] as const)('rejects %s', (mode) => {
  const x = fixture();
  const m = x.docs[2],
    f = x.facts[2],
    e = x.ends[2];
  let p = policy;
  let scopes: DeliveryScope[] = [];
  if (mode === 'two') x.docs.pop();
  if (mode === 'same family') p = { ...p, families: new Map([['3', '2']]) };
  if (mode === 'same body') m.text = x.docs[1].text;
  if (mode === 'reused claim') {
    m.text = m.text.replace(f.quote, x.facts[1].quote);
    e.quote = f.quote = x.facts[1].quote;
  }
  if (mode === 'reused supporting line') m.text = m.text.replace('复核舷窗', '复核机舱');
  if (mode === 'one turn') m.text = m.text.replace('。\n\n', '。');
  if (mode === 'stale anchor') f.turns = e.turns = [1];
  if (mode === 'hidden')
    m.text = m.text.split('\n\n').slice(0, 2).join('\n\n') + '\n\n<!-- 青帆明天复核舷窗的预算。 -->';
  if (mode === 'veto') m.text += '\n\n青帆不参与本次业务。';
  if (mode === 'foreign') e.workspaceId = 'other';
  if (mode === 'wrong run') f.runId = 'old';
  if (mode === 'late') f.createdAt = '34';
  if (mode === 'conflict') e.entity = 'other';
  if (mode === 'branch') scopes = [{ ...target, id: 'co', name: '青帆分公司', ownerEntity: 'other' }];
  if (mode === 'excluded') {
    scopes = [target];
    p = { ...p, deny: new Set(['3:s']) };
  }
  if (mode === 'renamed') {
    scopes = [{ ...target, name: '新机构' }];
    p = { ...p, reservations: [{ name: '青帆', owner: 's' }] };
  }
  if (mode === 'person') p = { ...p, reservations: [{ name: '青帆', person: true, owner: null }] };
  if (mode === 'ancestor')
    scopes = [target, { ...target, id: 'co', name: '东港', parentId: 's', ownerEntity: 'other' }];
  if (mode === 'ambiguous') scopes = [{ ...target, deliveryOrigin: false, ownerEntity: undefined }];
  if (mode === 'other identity') scopes = [{ ...target, ownerEntity: 'other' }];
  expect(x.grow(p, scopes)).toEqual([]);
});

it('requires an extracted and anchored independent bridge to a separate name-only group on every run', () => {
  const x = fixture('青帆', ['栈桥', '码头']);
  const fourth = x.docs[3];
  fourth.text = fourth.text.split('\n\n').slice(0, 2).join('\n\n');
  x.docs[4].text = '仅有普通会议材料。';
  const bare = {
    classificationOrigin: true,
    id: 'client-id',
    name: '青帆',
    kind: 'client' as const,
    status: 'active',
  };
  function members(existing = false) {
    const base = {
      kind: bare.kind,
      name: bare.name,
      id: existing ? bare.id : undefined,
      meetings: ['4', '5'],
    };
    const groups = deliveryGrowth(x.docs, existing ? [bare] : [], x.index(), policy, [base], new Map());
    expect(groups).toHaveLength(1);
    expect(groups[0].ownerEntity).toBeUndefined();
    return groups[0].meetings;
  }
  expect(members()).toEqual(['4', '5']);
  fourth.names.push({ kind: 'client', name: '青帆' });
  expect(members()).toEqual(['1', '2', '3', '4', '5']);
  expect(members(true)).toEqual(['1', '2', '3', '4', '5']);
  fourth.text = fourth.text.replace('青帆', '有人');
  expect(members(true)).toEqual(['4', '5']);
  expect(members()).toEqual(['4', '5']);
});

it('keeps a corroborating extracted member when that member later supplies a second statement', () => {
  const x = fixture('青帆', ['栈桥', '码头']);
  x.docs[3].names = [{ kind: 'client', name: x.name }];
  const scope = {
    classificationOrigin: true,
    id: 'q',
    name: x.name,
    kind: 'client' as const,
    status: 'active',
  };
  const base = { ...scope, meetings: ['4', '5'] };
  const manual = { ...scope, classificationOrigin: false };
  expect(deliveryGrowth(x.docs, [manual], x.index(), policy, [base], new Map())[0].meetings).toEqual([
    '4',
    '5',
  ]);
  const tags = deliveryGrowth(x.docs, [scope], x.index(), policy, [base], new Map());
  expect(tags[0].meetings).toEqual(['1', '2', '3', '4', '5']);
});
it('rejects a clipped example even when an identical quote appears in another turn', () => {
  const x = fixture(),
    d = x.docs[0],
    q = x.facts[0].quote;
  d.text = d.text.replace(q, '例如' + q) + '\n\n' + q;
  expect(x.grow()).toEqual([]);
});

const summary = '星港制造今天确认采购计划。';
const spoken = '星港制造今天签了设备清单。';
const second = '明天我来核对维修预算。';
function mixedTranscript() {
  return [
    'Get达人',
    '📑 智能总结',
    summary,
    '原文',
    '🟢 说话人1 [00:00:03] ' + spoken + '\n🟣 说话人2 [00:00:12] ' + second,
  ].join('\n\n');
}

it('keeps the original anchor and confines each quote and its context to one recorded voice', () => {
  const text = mixedTranscript();
  const stage = buildStage0({ content: text });
  const turns = visibleActivityTurns(text, stage.turns);
  expect(turns.map((t) => t.n)).toEqual([5]);
  expect(turns[0].text.trim()).toBe(spoken + '\n' + second);
  expect(stage.turns[4].text).toContain('说话人2');
  const locate = activityLocator(text);
  expect(locate(summary, [3])).toBeUndefined();
  expect(locate(spoken, [5])).toEqual({ turn: 5, context: spoken });
  expect(locate(second, [5])).toEqual({ turn: 5, context: second });
  expect(locate(spoken + second, [5])).toBeUndefined();
  expect(locate(stage.turns[4].text, [5])).toBeUndefined();
  expect(locate(spoken, [1])).toBeUndefined();
  expect(visibleActivityTurns(spoken, buildStage0({ content: spoken }).turns)).toHaveLength(1);
});

it('refuses an AI summary as either an original company quote or the independent second turn', () => {
  const x = fixture('星港制造');
  x.docs[2].text = mixedTranscript();
  const point = (quote: string, n: number) => {
    for (const row of [x.facts[2], x.ends[2]]) Object.assign(row, { quote, turns: [n] });
  };
  point(summary, 3);
  expect(x.grow()).toEqual([]);
  point(spoken, 5);
  expect(x.grow()).toEqual([]);
  x.docs[2].text += '\n\n🟢 说话人1 [00:00:28] 星港制造已经付了预付款。';
  expect(x.grow()).toMatchObject([{ meetings: ['1', '2', '3'] }]);
});
