import { expect, it, vi } from 'vitest';
import { readAttendees, relationReport } from '../../../scripts/knowledge/meeting-relations.js';

const docs = ['a', 'b', 'c', 'target'].map((id, i) => ({
  id,
  workspace: 'w',
  family: id,
  when: i === 3 ? '5' : '2',
  text: 'private' + id + ' Acme runs this',
  nodes: [{ actor: 'responsible', kind: 'mn.commitment', originalAction: true, quote: 'runs this' }],
}));
const attendees = docs.map((d) => ({ workspace: 'w', meeting: d.id, person: 'private-person', at: '3' }));
const orgs = docs.map((d) => ({
  workspaceId: 'w',
  meetingId: d.id,
  entityType: 'company',
  subject: 'Acme',
  quote: 'Acme runs this',
  subjectEntityId: 'private-org',
}));
const refs = docs.map((d) => ({
  meetingId: d.id,
  kind: 'project',
  scopeId: 'p',
  boundAt: '3',
  confirmed: true,
}));
const catalog = ['p', 'q'].map((id) => ({
  workspace: 'w',
  kind: 'project' as const,
  name: 'private project ' + id,
  status: 'active',
  id,
  createdAt: '1',
}));
const input = { workspace: 'w', docs, refs, catalog, deny: new Set<string>(), roots: new Set<string>() };
const run = (
  patch: Partial<typeof input> = {},
  people = attendees,
  facts = orgs,
  first = true,
  base: { meeting: string; scope: string }[] = [],
) => relationReport({ ...input, ...patch }, people, facts, first, [{ name: 'base', rows: base }]);
it('measures participant, stage actor, organization and joint histories separately with no raw output', () => {
  const r = run();
  for (const k of ['attendees', 'actors', 'organizations', 'joint', 'combined', 'corroborated'] as const)
    expect(r[k].total.project.hit).toBe(1);
  expect(r.joint.unnamed.project.hit).toBe(1);
  expect(r.combined.added.verified).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/private|Acme|responsible/);
});
it('only uses prior independent families with visible feedback, not duplicate versions or future confirmations', () => {
  expect(run({ docs: docs.map((d) => ({ ...d, family: 'same' })) }).combined.total.covered).toBe(0);
  expect(run({ refs: refs.map((r) => ({ ...r, boundAt: '5' })) }).combined.total.covered).toBe(0);
  expect(
    run(
      {},
      attendees.map((a) => ({ ...a, at: '5' })),
    ).attendees.total.covered,
  ).toBe(0);
  expect(
    run(
      {},
      attendees.map((a) => ({ ...a, at: '5' })),
      orgs,
      false,
    ).attendees.total.covered,
  ).toBe(4);
  expect(run({ docs: docs.map((d) => ({ ...d, text: docs[0].text })) }).combined.total.covered).toBe(0);
});
it('excludes foreign people and facts, project mentions, ungrounded quotations and unverified actors', () => {
  for (const change of [
    { entityType: 'project' },
    { workspaceId: 'other' },
    { quote: 'Acme is absent' },
    { subject: 'X' },
  ]) {
    const r = run(
      { docs: docs.map((d) => ({ ...d, nodes: [] })) },
      attendees.map((t) => ({ ...t, workspace: 'other' })),
      orgs.map((t) => ({ ...t, ...change })),
    );
    expect(r.combined.total.covered).toBe(0);
  }
});
it('distinguishes errors, no reference, rejected scope, late catalog, and net new coverage', () => {
  const different = refs.map((r) => (r.meetingId === 'target' ? { ...r, scopeId: 'q' } : r));
  expect(run({ refs: different }).combined.total.risk).toBe(1);
  expect(run({ refs: refs.slice(0, 3) }).combined.total.unknown).toBe(1);
  expect(run({ deny: new Set(['target:p']) }).combined.total.covered).toBe(0);
  expect(run({ catalog: catalog.map((s) => ({ ...s, createdAt: '5' })) }).combined.total.covered).toBe(0);
  expect(run({}, attendees, orgs, true, [{ meeting: 'target', scope: 'q' }]).combined.added.covered).toBe(0);
});
it('requires co-occurrence in the same precedent and does not resolve an equal split', () => {
  const humans = attendees.filter((t) => t.meeting !== 'b' && t.meeting !== 'c');
  const r = run(
    {},
    humans,
    orgs.filter((t) => t.meetingId !== 'a'),
  );
  expect(r.joint.total.covered).toBe(0);
  expect(r.attendees.total.covered).toBe(1);
  expect(run({ refs: [refs[0], { ...refs[1], scopeId: 'q' }] }).combined.total.covered).toBe(0);
  expect(run({ refs: [refs[0], refs[3]] }).corroborated.total.covered).toBe(0);
});
it('compares the same independently held families against the most common project', () => {
  const changed = refs.map((r) =>
    r.meetingId === 'a' || r.meetingId === 'target' ? r : { ...r, scopeId: 'q' },
  );
  const matched = attendees.filter((p) => ['a', 'target'].includes(p.meeting));
  const r = run({ refs: changed }, matched);
  expect(r.attendees.control).toEqual({ both: 0, onlyRelation: 1, onlyPopular: 0, neither: 0 });
  expect(r.combined.control.onlyPopular).toBe(0);
  expect(run({ refs: changed.slice(0, 3) }, matched).attendees.control.onlyRelation).toBe(0);
});
it('stratifies by distinct confirmed identities without altering eligibility or the historical training set', () => {
  const r = run(
    {},
    [
      ...attendees,
      ...attendees,
      { ...attendees[3], person: 'second' },
      { ...attendees[1], person: 'foreign', workspace: 'other' },
    ],
    orgs,
    true,
    [{ meeting: 'target', scope: 'p' }],
  );
  expect(r.strata.map((t) => t.size)).toEqual([0, 3, 1]);
  expect(r.strata[2].stack.hit).toBe(1);
  expect(r.strata[2].attendees.hit).toBe(1);
  expect(r.strata[2].team.hit).toBe(0);
  expect(run({}, attendees.slice(0, 3)).strata[0].size).toBe(1);
});
it('simulates early identity resolution without advancing feedback dates or silently using the result in normal predictions', () => {
  const late = attendees.map((t) => ({ ...t, at: '6' }));
  const r = run({}, late, []);
  expect(r.strata[1].earlyPeople.hit).toBe(1);
  expect(r.strata[1].attendees.hit).toBe(0);
  expect(run({ refs: refs.map((r) => ({ ...r, boundAt: '5' })) }, late).strata[1].earlyPeople.hit).toBe(0);
  const team = run({}, [...late, ...late.map((t) => ({ ...t, person: 'second' }))], [], false);
  expect(team.strata[2].team.hit).toBe(4);
});
it('compares changes on the same independent targets when one participant crosses projects', () => {
  const empty = docs.map((d) => ({ ...d, nodes: [] }));
  const r = run({ docs: empty }, attendees, []);
  expect(r.strata[1].without.hit).toBe(0);
  expect(r.strata[1].combined.hit).toBe(1);
  expect(r.strata[1].effect).toMatchObject({ addedHit: 1, addedRisk: 0 });
});
it('restricts the participant join to visible assets and people in the selected workspace', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  await readAttendees({ query }, 'w', ['m']);
  await readAttendees({ query }, 'w', ['m'], true);
  const [sql, params] = query.mock.calls[0];
  const [checked, bindings] = query.mock.calls[1];
  expect(bindings).toEqual(params);
  expect(sql).not.toContain('identityEvidence');
  expect(checked).toContain('p.created_at<=b.confirmed_at');
  expect(checked).toContain('identityEvidence,sourceHash');
  expect(checked).toContain('identityEvidence,personId');
  expect(params).toEqual(['w', ['m']]);
  for (const token of [
    'a.workspace_id=$1',
    'p.workspace_id=$1',
    'a.is_hidden',
    'a.confidentiality',
    "b.status='confirmed'",
  ])
    expect(sql).toContain(token);
});
