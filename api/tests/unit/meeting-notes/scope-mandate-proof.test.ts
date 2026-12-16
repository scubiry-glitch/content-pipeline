import { mandateFixture } from '../../../scripts/knowledge/meeting-mandate-fixture.js';
import { expect, it, vi } from 'vitest';
import { readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { readAgendaClaims } from '../../../src/modules/meeting-notes/scope/commissionRoles.js';
import { mandateCases, type MandateInput } from '../../../src/modules/meeting-notes/scope/mandateProof.js';
import { mandateStudy } from '../../../scripts/knowledge/meeting-mandate-proof.js';

const action = '工坊负责周四交付红灯样品';
const proof = '红灯样品的验收单属于远帆工程';
const choice = { at: 'E1', project: '远帆工程' };
function sample(): MandateInput {
  const key = 'mn.commitment:private-node';
  const node = { key, kind: 'mn.commitment', originalAction: true, quote: action, sourceText: action };
  const d = {
    workspace: 'w',
    id: 'private',
    when: '1',
    title: '',
    goals: [],
    nodes: [node],
    text: action + '\n\n' + proof,
  };
  const anchor = {
    workspace: 'w',
    key,
    meeting: d.id,
    turns: [1],
    at: '2',
    agenda: 'private-agenda',
    agendaAt: '2',
  };
  const claim = {
    workspace: 'w',
    key,
    meeting: d.id,
    turns: [2],
    at: '3',
    agenda: anchor.agenda,
    id: 'private-fact',
    text: '',
    quote: proof,
  };
  return {
    workspace: 'w',
    docs: [d],
    anchors: [anchor],
    claims: [claim],
    runs: new Map([[d.id, '4']]),
    deny: new Set(),
    catalog: [
      { id: 's', kind: 'project', status: 'active', name: choice.project, workspace: 'w', createdAt: '1' },
    ],
  };
}
it('restores a project only with a binding to the exact action and a grounded quote', () => {
  const input = sample();
  const [c] = mandateCases(input, true);
  expect(c.resolve(choice, false)).toBeUndefined();
  expect(c.resolve(choice, true)).toMatchObject({
    meeting: 'private',
    scope: 's',
    key: input.anchors[0].key,
    source: 'private-fact',
  });
  expect(JSON.stringify(c.request(true))).not.toContain('private');
  expect(JSON.stringify(c.request(false))).not.toContain(proof);
  for (const wrong of [
    { ...choice, at: 'E2' },
    { ...choice, project: '别的工程' },
    { ...choice, extra: 1 },
    null,
    {},
  ])
    expect(c.resolve(wrong, true)).toBeUndefined();
});
it('rejects a document about another action or agenda, forged anchors and foreign evidence', () => {
  for (const patch of [
    { key: 'foreign' },
    { agenda: 'other' },
    { workspace: 'other' },
    { meeting: 'another' },
    { turns: [1] },
    { quote: '虚构远帆工程验收记录' },
  ]) {
    const x = sample();
    Object.assign(x.claims[0], patch);
    expect(mandateCases(x, false)[0].resolve(choice, true)).toBeUndefined();
  }
});
it('time gates action versions, agenda, claim, catalog and trigger independently', () => {
  for (const change of [
    (x: MandateInput) => (x.anchors[0].at = '5'),
    (x: MandateInput) => (x.anchors[0].agendaAt = '5'),
    (x: MandateInput) => (x.claims[0].at = '5'),
    (x: MandateInput) => (x.catalog[0].createdAt = '5'),
    (x: MandateInput) => (x.runs = new Map()),
  ]) {
    const x = sample();
    change(x);
    expect(mandateCases(x, true)[0]?.resolve(choice, true)).toBeUndefined();
    expect(mandateCases(x, false)[0]?.resolve(choice, true)).toBeTruthy();
  }
});
it('honors exclusions, same-name ambiguity and changed transcript positions', () => {
  for (const change of [
    (x: MandateInput) => (x.deny = new Set(['private:s'])),
    (x: MandateInput) => x.catalog.push({ ...x.catalog[0], id: 's2' }),
    (x: MandateInput) => (x.anchors[0].turns = [2]),
  ]) {
    const x = sample();
    change(x);
    expect(mandateCases(x, false)[0]?.resolve(choice, true)).toBeUndefined();
  }
});
it('reports only a retrieval control and checks frozen choices against withheld references', () => {
  const s = sample();
  const r = mandateStudy({ ...s, refs: [{ meetingId: 'private', kind: 'project', scopeId: 's' }] });
  expect(r.first.direct.covered).toBe(0);
  expect(r.first.restored.project.hit).toBe(1);
  expect(r.back.added.covered).toBe(1);
  expect(JSON.stringify(r)).not.toContain('private');
});
it('reads version timestamps and anchored claims with matching agenda membership', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readActionAnchors(db, 'w', ['a']);
  await readAgendaClaims(db, 'w', ['a'], true);
  const [a, b] = db.query.mock.calls.map((c) => c[0]);
  for (const s of ['d.updated_at', 'c.updated_at', 'g.created_at', '"agendaAt"']) expect(a).toContain(s);
  for (const s of [
    'k.updated_at',
    'k.anchor_turns',
    'g.id::text AS agenda',
    'g.workspace_id=$1',
    'g.meeting_id=k.meeting_id',
  ])
    expect(b).toContain(s);
});

it('replays six fixed Pi synthetic batches including three mixed-condition runs', () => {
  const f = mandateFixture();
  const responses = [
    { Q1: {}, Q2: {}, Q3: {}, Q4: {}, Q5: {}, Q6: {} },
    {
      Q1: { at: 'E1', project: '青栈计划' },
      Q2: { at: 'E1', project: '南斗展陈' },
      Q3: { at: 'E1', project: '画桥一期' },
      Q4: { at: 'E1', project: '桐舟建库' },
      Q5: { at: 'E1', project: '听风工程' },
      Q6: { at: 'E1', project: '春汐巡展' },
    },
    { Q1: {}, Q2: {}, Q3: {}, Q4: {}, Q5: {}, Q6: {} },
    {
      Q1: {},
      Q2: {},
      Q3: { at: 'E1', project: '画桥一期' },
      Q4: {},
      Q5: { at: 'E1', project: '听风工程' },
      Q6: {},
    },
    {
      Q1: {},
      Q2: { at: 'E1', project: '南斗展陈' },
      Q3: {},
      Q4: {},
      Q5: {},
      Q6: { at: 'E1', project: '春汐巡展' },
    },
    {
      Q1: { at: 'E1', project: '青栈计划' },
      Q2: {},
      Q3: {},
      Q4: { at: 'E1', project: '桐舟建库' },
      Q5: {},
      Q6: {},
    },
  ];
  expect(f.prompts).toHaveLength(6);
  expect(f.prompts.join('')).not.toContain('private');
  for (const [i, r] of responses.entries()) {
    const correct = [0, 6, 0, 2, 2, 2][i];
    expect(f.score(i, r)).toEqual({ correct, wrong: 0, invalid: 0, abstained: 6 - correct });
  }
  expect(() => f.score(1, { Q1: {} })).toThrow('misaligned');
});
it('does not let one Stage quote provide a second independent source', () => {
  const s = sample();
  s.claims[0].turns = [1];
  s.claims[0].quote = action;
  expect(mandateCases(s, false)[0].request(true).evidence).toEqual([]);
});
it('records an eligible same-organization alternative only when separate actions point at distinct projects', () => {
  const s = sample();
  const a = '工坊负责远帆工程一号灯组';
  const b = '工坊负责逐浪工程二号灯组';
  const d = s.docs[0],
    k = 'mn.commitment:other';
  d.text = action + '\n\n' + a + '\n\n' + b;
  s.claims[0].quote = a;
  s.catalog.push(
    { ...s.catalog[0], id: 'other', name: '逐浪工程' },
    { ...s.catalog[0], id: 'org', kind: 'client', name: '工坊' },
  );
  const run = () => mandateStudy({ ...s, refs: [] }).back;
  expect(run().samePartyAlternatives).toBe(0);
  d.nodes.push({ ...d.nodes[0], key: k, quote: b });
  s.anchors.push({ ...s.anchors[0], key: k, turns: [3], agenda: 'other' });
  expect(run().samePartyAlternatives).toBe(1);
  expect(run().restored.covered).toBe(0);
  expect(run().lost.covered).toBe(1);
});
