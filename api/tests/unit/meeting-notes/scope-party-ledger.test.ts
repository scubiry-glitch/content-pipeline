import { partyFixture } from '../../../scripts/knowledge/meeting-party-fixture.js';
import { partyStudy } from '../../../scripts/knowledge/meeting-party.js';
import { it, expect } from 'vitest';
import { partyLedger, type PartyInput } from '../../../src/modules/meeting-notes/scope/partyLedger.js';
const role = (role = 'provider') => [{ at: 'F1', role }];
const yes = new Map([
  ['a', role()],
  ['b', role('recipient')],
]);
function sample(): PartyInput {
  const docs = ['a', 'b'].map((id, i) => ({
    workspace: 'w',
    id,
    when: i ? '4' : '2',
    title: '',
    goals: [],
    nodes: [],
    text: i ? '月谷公司本周接收另一批图纸' : '月谷公司承诺提交电路板',
  }));
  return {
    workspace: 'w',
    docs,
    catalog: [],
    deny: new Set(),
    subjects: docs.map((d) => ({
      workspaceId: 'w',
      meetingId: d.id,
      id: 'private-' + d.id,
      subject: '月谷公司',
      predicate: '相关',
      object: '事项',
      quote: d.text,
      confidence: 1,
      subjectEntityId: 'private-entity',
      entityType: 'company',
      createdAt: d.when,
    })),
  };
}
const client = {
  workspace: 'w',
  kind: 'client' as const,
  id: 'client',
  name: '月谷公司',
  status: 'active',
  createdAt: '1',
  entityId: 'private-entity',
};
it('keeps roles local to each fact while corroborating the organization independent of project', () => {
  const p = partyLedger(sample());
  expect(JSON.stringify(p.requests.get('a'))).not.toContain('private');
  const r = p.resolve(yes);
  expect(r.first).toMatchObject([
    { meeting: 'b', kind: 'client', role: 'recipient', evidence: ['private-b', 'private-a'] },
  ]);
  expect(r.back.map((x) => x.role)).toEqual(['provider', 'recipient']);
  expect(r.back[0].id).toBe(r.back[1].id);
});
it('does not treat a past role, invalid answer or unsupported mention as a second vote', () => {
  const p = partyLedger(sample());
  for (const bad of [
    [],
    role('mention'),
    [...role(), ...role()],
    [{ at: 'F2', role: 'provider' }],
    [{ ...role()[0], project: 'P1' }],
    null,
  ])
    expect(
      p.resolve(
        new Map<string, unknown>([
          ['a', bad],
          ['b', role()],
        ]),
      ).back,
    ).toEqual([]);
});
it('enforces time for historic and current facts and allows explicit synchronous simulation', () => {
  for (const time of [undefined, '4', '5']) {
    const s = sample();
    s.subjects[0].createdAt = time;
    const p = partyLedger(s);
    expect(p.resolve(yes).first).toEqual([]);
    expect(p.resolve(yes).back).toHaveLength(2);
    expect(p.resolve(yes, true).first).toHaveLength(1);
  }
  const s = sample();
  s.subjects[1].createdAt = '5';
  expect(partyLedger(s).resolve(yes).first).toEqual([]);
});
it('excludes copies, simultaneous evidence and same-name identity collisions', () => {
  const s = sample();
  s.docs[0].family = 'b';
  expect(partyLedger(s).resolve(yes).back).toEqual([]);
  delete s.docs[0].family;
  s.docs[1].when = '2';
  expect(partyLedger(s).resolve(yes, true).first).toEqual([]);
  s.subjects[1].subjectEntityId = 'other';
  expect(partyLedger(s).resolve(yes).back).toEqual([]);
});
it('uses only an explicit directory identity, respects rejections on both ends', () => {
  const s = sample();
  s.catalog = [client];
  expect(
    partyLedger(s)
      .resolve(yes)
      .first.map((x) => x.id),
  ).toEqual(['client', 'client']);
  s.catalog = [{ ...client, createdAt: '5' }];
  s.deny = new Set(['a:client']);
  const r = partyLedger(s).resolve(yes);
  expect(r.first).toEqual([]);
  expect(r.back.map((x) => x.meeting)).toEqual(['b']);
  s.catalog = [{ ...client, entityId: null }];
  expect(partyLedger(s).resolve(yes).back).toEqual([]);
  s.catalog = [{ ...client, status: 'merged' }];
  expect(partyLedger(s).resolve(yes).back).toEqual([]);
});
it('requires a grounded named organization in a visible workspace; no hidden comments', () => {
  for (const v of [
    { workspaceId: 'foreign' },
    { subjectEntityId: null },
    { entityType: 'project' as const },
    { quote: '月谷公司参加活动' },
    { subject: '其他公司' },
    { predicate: '' },
  ]) {
    const s = sample();
    Object.assign(s.subjects[0], v);
    expect(partyLedger(s).resolve(yes).back).toEqual([]);
  }
  const s = sample();
  s.docs[0].text = '<!--' + s.docs[0].text + '-->';
  expect(partyLedger(s).resolve(yes).back).toEqual([]);
});
it('replays the fixed synthetic Pi DeepSeek responses, including reversed roles and abstentions', () => {
  const f = partyFixture();
  const answers = {
    Q1: { project: { at: 'T1', pick: 'P1' }, roles: [{ at: 'F1', role: 'provider' }] },
    Q2: { project: { at: 'T1', pick: 'P2' }, roles: [{ at: 'F1', role: 'recipient' }] },
    Q3: {
      project: { at: 'T1', pick: 'P1' },
      roles: [
        { at: 'F1', role: 'provider' },
        { at: 'F2', role: 'recipient' },
      ],
    },
    Q4: {
      project: { at: 'T1', pick: 'P2' },
      roles: [
        { at: 'F1', role: 'recipient' },
        { at: 'F2', role: 'provider' },
      ],
    },
    Q5: {
      project: {},
      roles: [
        { at: 'F1', role: 'provider' },
        { at: 'F2', role: 'recipient' },
      ],
    },
    Q6: { project: {}, roles: [{ at: 'F1', role: 'recipient' }] },
    Q7: { project: {}, roles: [] },
    Q8: { project: {}, roles: [] },
    Q9: { project: {}, roles: [] },
    Q10: { project: {}, roles: [] },
  };
  const out = f.score(answers);
  expect(out.invalid).toBe(0);
  expect(out.pending).toBe(0);
  expect(out.first.map((x) => x.project)).toEqual(['p0', 'p1', 'p0', 'p1', ...Array(6).fill(undefined)]);
  expect(out.first.flatMap((x) => x.roles)).toEqual([]);
  expect(out.back.map((x) => x.roles)).toEqual([
    ['provider'],
    ['recipient'],
    ['provider', 'recipient'],
    ['recipient', 'provider'],
    ['provider', 'recipient'],
    ['recipient'],
    [],
    [],
    [],
    [],
  ]);
  expect(() => f.score({ ...answers, Q11: {} })).toThrow('misaligned');
  expect(f.prompts[0]).not.toContain('private');
});
it('grades only after selection and never counts an additional organization as another meeting or a project', () => {
  const s = sample();
  s.catalog = [{ ...client, kind: 'project', id: 'p' }];
  const rows = [{ meeting: 'a', scope: 'p' }];
  const run = partyStudy({
    ...s,
    base: { first: rows, back: rows },
    refs: [{ meetingId: 'a', kind: 'project', scopeId: 'p' }],
  });
  expect(run.first.base.project.hit).toBe(1);
  expect(run.first.observed).toMatchObject({
    possible: 1,
    added: { covered: 1, unknown: 1, project: { hit: 0 }, client: { novel: 1 } },
    combined: 2,
  });
  expect(run.back.observed).toMatchObject({ possible: 2, added: { covered: 1 }, combined: 2 });
});
it('keeps late arrivals, future names, and missing timestamps out of the first-pass score', () => {
  const s = sample();
  s.subjects[0].createdAt = undefined;
  const r = partyStudy({ ...s, base: { first: [], back: [] }, refs: [] });
  expect(r.first.observed.combined).toBe(0);
  expect(r.first.synchronous?.combined).toBe(1);
  expect(r.back.observed.combined).toBe(2);
});
it('counts the distinct meetings reachable even if every typed mention were sufficient', () => {
  const s = sample();
  s.subjects[1].quote = 'missing';
  s.subjects[0].createdAt = '5';
  const r = partyStudy({ ...s, base: { first: [], back: [] }, refs: [] });
  expect(r.grounded).toBe(1);
  expect(r.atArrival).toBe(0);
  expect(r.first.anyMention).toBe(2);
  expect(r.back.anyMention).toBe(2);
});
