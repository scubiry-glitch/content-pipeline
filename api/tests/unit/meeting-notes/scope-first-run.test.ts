import { expect, it, vi } from 'vitest';
import { readFirstRun } from '../../../scripts/knowledge/meeting-first-run.js';

it('uses the first successful meeting event, not ingestion, last rerun or candidate reservation', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readFirstRun(db, 'w', []);
  expect(db.query).not.toHaveBeenCalled();
  await readFirstRun(db, 'w', ['m']);
  const [sql, params] = db.query.mock.calls[0];
  expect(params).toEqual(['w', ['m']]);
  for (const part of [
    'r.workspace_id=$1',
    "r.module='mn'",
    "r.state='succeeded'",
    "r.scope_kind='meeting'",
    'r.scope_id::text=a.id',
    'a.workspace_id=$1',
    'a.id=ANY($2::text[])',
    'a.is_hidden IS NOT TRUE',
    'a.is_deleted IS NOT TRUE',
    "a.confidentiality IN ('public','internal')",
    "a.metadata->>'archived' IS DISTINCT FROM 'true'",
    'r.finished_at>=a.created_at',
    'ORDER BY a.id,r.finished_at,r.id',
  ])
    expect(sql).toContain(part);
  expect(sql).not.toMatch(/scope_members|scope_extractions/);
});
import {
  obligations,
  type ObligationInput,
} from '../../../src/modules/meeting-notes/scope/obligationLedger.js';
import { obligationStudy, readChanges } from '../../../scripts/knowledge/meeting-first-run.js';
const node = {
  key: 'k',
  kind: 'mn.commitment',
  actor: 'p',
  originalAction: true,
  quote: '潮汐委托灯厂交付样品',
  sourceText: '交付样品',
};
const older = { workspace: 'w', id: 'a', when: '01', title: '', text: node.quote, goals: [], nodes: [node] };
const later = { ...older, id: 'b', when: '03', text: '防水灯这批要退回', nodes: [] };
const link = {
  workspace: 'w',
  key: 'k',
  origin: 'a',
  meeting: 'b',
  quote: later.text,
  at: '05',
  kind: 'progresses' as const,
  id: 'edge',
};
const project = {
  workspace: 'w',
  id: 'x',
  name: '潮汐',
  status: 'active',
  kind: 'project' as const,
  createdAt: '02',
};
function demo(): ObligationInput {
  return {
    workspace: 'w',
    docs: [older, later],
    catalog: [project, { ...project, id: 'y', name: '长风' }],
    deny: new Set(),
    days: new Map([
      ['a', '2025-01-01'],
      ['b', '2025-01-02'],
    ]),
    runs: new Map([
      ['a', '02'],
      ['b', '05'],
    ]),
    written: new Map([['k', '02']]),
    changes: [link],
  };
}
it('anchors one request to an obligation, never a person or entire meeting', () => {
  const input = demo();
  input.changes.push({ ...link, id: 'edge2' });
  const r = obligations(input, true);
  expect(r.cards).toHaveLength(1);
  expect(r.cards[0]).toMatchObject({ origin: 'a', key: 'k', targets: ['b'], quote: node.quote, actor: 'p' });
  expect(r.actions).toBe(1);
  expect(r.owners).toBe(1);
});
it('drops changed, not-yet-visible or missing evidence from first, never dropping meetings', () => {
  for (const patch of [
    { runs: new Map([['a', '02']]) },
    { written: new Map([['k', '06']]) },
    { changes: [{ ...link, at: '06' }] },
    { docs: [{ ...older, when: '06' }, later] },
  ]) {
    const input = { ...demo(), ...patch };
    expect(obligations(input, true).cards).toEqual([]);
    expect(obligations(input, false).cards).toHaveLength(1);
    expect(obligationStudy({ ...input, refs: [] }).total).toBe(2);
  }
});
it('requires two independent originals, forward business time, matching endpoints and workspace', () => {
  for (const patch of [
    { docs: [{ ...older, family: 'b' }, later] },
    { docs: [{ ...older, workspace: 'z' }, later] },
    { docs: [older, { ...later, text: '<!--' + later.text + '-->' }] },
    {
      days: new Map([
        ['a', '2025-01-02'],
        ['b', '2025-01-01'],
      ]),
    },
    { docs: [{ ...older, text: 'missing' }, later] },
  ])
    expect(obligations({ ...demo(), ...patch }, false).cards).toEqual([]);
  for (const patch of [{ workspace: 'z' }, { origin: 'b' }, { key: 'missing' }, { quote: 'unsupported' }])
    expect(obligations({ ...demo(), changes: [{ ...link, ...patch }] }, false).cards).toEqual([]);
});
it('does not propagate a canceled or contradictory change; withdrawal removes the link', () => {
  for (const changes of [
    [],
    [{ ...link, kind: 'cancels' as const }],
    [link, { ...link, kind: 'completes' as const, id: 'e2' }],
  ])
    expect(obligations({ ...demo(), changes }, false).cards).toEqual([]);
});
it('keeps unresolvable and denied candidates out of both arms', () => {
  for (const k of ['a:x', 'b:x']) {
    const r = obligationStudy({
      ...demo(),
      deny: new Set([k]),
      refs: [{ meetingId: 'a', kind: 'project', scopeId: 'x' }],
    });
    expect(r.back.named.covered).toBe(0);
    expect(r.back.sourceReference.covered).toBe(0);
  }
  const r = obligationStudy({ ...demo(), catalog: [{ ...project, createdAt: '06' }], refs: [] });
  expect(r.first.named.covered).toBe(0);
  expect(r.back.named.unknown).toBe(1);
});
it('answers the source question only in an isolated diagnostic, shows disagreement at the other end', () => {
  const input = demo();
  input.docs = [{ ...older, text: '交付一批灯具', nodes: [{ ...node, quote: '交付一批灯具' }] }, later];
  const r = obligationStudy({
    ...input,
    refs: [
      { meetingId: 'a', kind: 'project', scopeId: 'x' },
      { meetingId: 'b', kind: 'project', scopeId: 'y' },
    ],
  });
  expect(r.first.named.covered).toBe(0);
  expect(r.first.sourceReference.project.conflict).toBe(1);
  expect(r.first.requests).toBe(1);
});
it('limits lifecycle input to valid local active links and checks modification times', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readChanges(db, 'w', ['a', 'b']);
  const sql = db.query.mock.calls.map((c) => c[0]).join(' ');
  for (const token of [
    'r.workspace_id=$1',
    'c.workspace_id=$1',
    "c.source='staged'",
    'r.src_id=r.meeting_id',
    "r.dst_type='mn.commitment'",
    "r.src_type='mn.meeting'",
    "r.status='active'",
    "r.layer='L2'",
    'r.updated_at',
    'c.updated_at',
    'c.retracted_at IS NULL',
  ])
    expect(sql).toContain(token);
});

it('distinguishes later rewrites from missing changes and absent first runs', () => {
  const s = demo();
  s.changes = [{ ...link, created: '04', at: '07' }];
  const result = obligationStudy({ ...s, refs: [] });
  expect(result.first.targets).toBe(0);
  expect(result.timing).toEqual({ hasRun: 1, changeCreated: 1, changeRetained: 0, bothRetained: 0 });
  s.changes = [{ ...link, created: '04' }];
  s.written = new Map([['k', '06']]);
  expect(obligationStudy({ ...s, refs: [] }).timing.changeRetained).toBe(1);
  expect(obligationStudy({ ...s, refs: [] }).timing.bothRetained).toBe(0);
});
it('isolates terminal states at each reporting cutoff, even if the file order is reversed', () => {
  const s = demo();
  s.docs.push({ ...later, id: 'c', text: '后天防水灯继续退货', when: '04' });
  s.days = new Map([...s.days, ['c', '2025-01-03']]);
  s.runs = new Map([...s.runs, ['c', '06']]);
  s.changes = [
    { ...link, meeting: 'c', id: 'next', at: '06', quote: '后天防水灯继续退货' },
    { ...link, kind: 'completes', at: '07' },
  ];
  expect(obligations(s, true).cards[0].targets).toEqual(['c']);
  expect(obligations(s, false).cards[0].targets).toEqual(['b']);
});
it('does not let matching text on a different commitment supply the project', () => {
  const s = demo();
  s.docs = [
    {
      ...older,
      text: '潮汐委托灯厂交付样品。另一批灯具另行验收。',
      nodes: [
        { ...node, key: 'k2' },
        { ...node, quote: '另一批灯具另行验收' },
      ],
    },
    later,
  ];
  expect(obligationStudy({ ...s, refs: [] }).back.named.covered).toBe(0);
});

it('freezes obligation evidence before any directory or evaluation labels are supplied', () => {
  const s = demo();
  const bare = obligations({ ...s, catalog: [] }, true);
  expect(obligations(s, true)).toEqual(bare);
  expect(bare.cards[0]).not.toHaveProperty('names');
});
