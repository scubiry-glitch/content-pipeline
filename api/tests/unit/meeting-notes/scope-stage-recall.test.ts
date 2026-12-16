import { it, expect } from 'vitest';
import { DEFAULT_RECALL_OPTIONS } from '../../../src/modules/meeting-notes/runs/staged/stage2Recall.js';
import {
  stageRecallStudy,
  type StageRow,
  type RecallInput,
} from '../../../scripts/knowledge/meeting-stage-recall.js';
import { readStagePool } from '../../../scripts/knowledge/meeting-recall-input.js';
const row = (mid: string, patch: Partial<StageRow> = {}): StageRow => ({
  mid,
  workspace: 'w',
  id: 'node-' + mid,
  kind: 'commitment',
  at: '2',
  staged: true,
  open: true,
  text: 'private ' + mid,
  actor: 'owner',
  raw: null,
  entities: [],
  nodeScope: null,
  ...patch,
});
const doc = (id: string, when: string, day: string) => ({
  workspace: 'w',
  id,
  family: id,
  when,
  day,
  attendees: [],
  entities: [],
});
const docs = [doc('a', '1', '2025-01-01'), doc('b', '2', '2025-01-02'), doc('c', '5', '2025-01-03')];
const catalog = ['p', 'q'].map((id) => ({
  workspace: 'w',
  id,
  name: 'secret' + id,
  kind: 'project' as const,
  status: 'active',
  createdAt: '0',
}));
const refs = docs.map((d) => ({
  meetingId: d.id,
  scopeId: d.id === 'b' ? 'q' : 'p',
  kind: 'project',
  boundAt: '3',
}));
const edges = [{ workspace: 'w', meeting: 'c', prior: 'a', target: 'mn.commitment:node-a', at: '6' }];
const rows = [row('a', { text: '物流配套' }), row('b', { text: '技术选型' }), row('c', { text: '货款缓付' })];
const run = (patch: Partial<RecallInput> = {}, pool = rows, limit = 1) =>
  stageRecallStudy(
    { workspace: 'w', docs, catalog, refs, deny: new Set(), roots: new Set(), edges, ...patch },
    pool,
    { ...DEFAULT_RECALL_OPTIONS, perKind: limit },
  );
it('shows exactly which old evidence needs the current scope bonus and keeps it out of blind predictions', () => {
  const r = run().back;
  expect(r.proof.scopeOnly).toBe(1);
  expect(r.proof.shared).toBe(0);
  expect(r.blind.project.conflict).toBe(2);
  expect(r.blind.project.hit).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/private|secret|node-|owner/);
});
it('preserves correctly retrieved targets before the first directory entry and reports lost references', () => {
  const r = run({ catalog: catalog.map((s) => ({ ...s, createdAt: '9' })) }, rows, 2);
  expect(r.first.proof.shared).toBe(1);
  expect(r.first.cold).toMatchObject({ chosen: 1, hit: 1, before: 1, shared: 1 });
  expect(r.first.blind.covered).toBe(0);
  expect(r.back.blind.covered).toBeGreaterThan(0);
});
it('counts same-workspace source time, active status, window and pool exclusions separately', () => {
  for (const [patch, field] of [
    [{ at: '5' }, 'lateNode'],
    [{ open: false }, 'closed'],
    [{ workspace: 'x' }, 'missing'],
  ] as const) {
    const r = run({}, [{ ...rows[0], ...patch }, ...rows.slice(1)]);
    expect(r.first.proof[field]).toBe(1);
    if (field === 'lateNode') expect(r.back.proof.scopeOnly).toBe(1);
  }
  const old = docs.map((d, i) => (!i ? { ...d, day: '2022-01-01' } : d));
  expect(run({ docs: old }).first.proof.window).toBe(1);
});
it('masks the whole target family and ignores cross-workspace proof rows', () => {
  const copies = docs.map((d) => ({ ...d, family: 'copy' }));
  expect(run({ docs: copies }).back.blind.covered).toBe(0);
  expect(run({ edges: [{ ...edges[0], workspace: 'x' }] }).first.proof.total).toBe(0);
  expect(run({ docs: docs.map((d) => ({ ...d, workspace: 'other' })) }).first.blind.covered).toBe(0);
});
it('scope overlap alone does not make an otherwise ineligible node enter the pool of winners', () => {
  const r = run(
    {},
    rows.map((r) => ({ ...r, actor: null })),
  ).back;
  expect(r.proof.neither).toBe(1);
  expect(r.blind.covered).toBe(0);
});
it('never backdates late binding information and blocks vetoed winners without falling through', () => {
  expect(run({ refs: refs.map((t) => ({ ...t, boundAt: '5' })) }).first.blind.covered).toBe(0);
  expect(run({ deny: new Set(['c:q']) }, rows, 2).first.blind.covered).toBe(0);
});
it('coalesces repeated versions and duplicate edges, and checks the exact old node', () => {
  const r = run({ edges: [...edges, ...edges] }, rows, 2);
  expect(r.back.proof.total).toBe(1);
  const other = run({ edges: [{ ...edges[0], target: 'mn.decision:node-a' }] });
  expect(other.first.proof.missing).toBe(1);
});
it('filters imported future meetings, simultaneous arrivals and same-day candidates', () => {
  for (const patch of [{ when: '6' }, { when: '5' }, { day: '2025-01-03' }]) {
    const r = run({ docs: docs.map((d, i) => (i === 0 ? { ...d, ...patch } : d)) });
    expect(r.first.proof.time).toBe(1);
  }
});
it('retains a blind candidate even if a different current reference would change a boosted list', () => {
  const r = run().back,
    alt = run({ refs: refs.slice(0, -1) }).back;
  expect(r.blind.covered).toBe(alt.blind.covered);
  expect(alt.blind.project.unknown).toBe(1);
  expect(alt.proof.scopeOnly).toBe(0);
});
it('queries only visible scoped meetings and active, unretracted evidence', async () => {
  let queries = 0;
  const db = {
    query: async (sql: string, args?: unknown[]) => {
      queries++;
      expect(sql).toContain('n.workspace_id=$1');
      expect(sql).toContain('a.workspace_id=$1');
      expect(sql).toContain('r.workspace_id=$1');
      expect(sql).toContain('n.retracted_at IS NULL');
      expect(sql).toContain('a.is_hidden IS NOT TRUE');
      expect(args).toEqual(['w', ['a']]);
      return { rows: [] };
    },
  };
  expect(await readStagePool(db, '', [])).toEqual([]);
  expect(await readStagePool(db, 'w', ['a'])).toEqual([]);
  expect(queries).toBe(6);
});
it('isolates the prior-node cutoff from directory and binding times, with no backdating of labels', () => {
  const later = [
    { ...rows[0], at: '6' },
    { ...rows[1], at: '7' },
    { ...rows[2], at: '7' },
  ];
  const r = run({ refs: refs.map((x) => ({ ...x, boundAt: '6' })) }, later);
  expect(r.first.proof.lateNode).toBe(1);
  expect(r.atStage.proof.shared).toBe(1);
  expect(r.atStage.blind.covered).toBe(0);
  expect(r.ready.proof.scopeOnly).toBe(1);
  expect(r.ready.blind.covered).toBe(0);
});
it('retains the arrival cutoff if the new meeting lacks any persisted stage timestamps', () => {
  const r = run({}, [{ ...rows[0], at: '6' }, rows[1], { ...rows[2], at: '' }]);
  expect(r.atStage.proof.lateNode).toBe(1);
  expect(r.ready.proof.lateNode).toBe(0);
});
it('separates retrieval reasons and never counts the score bonus as supporting evidence', () => {
  const r = run().back;
  expect(r.signals.personOnly).toBe(2);
  expect(r.signals.textOnly).toBe(0);
  const close = run(
    {},
    rows.map((x) => ({ ...x, text: '专用事项名称' })),
  );
  expect(close.back.signals.mixed).toBeGreaterThan(0);
  expect(close.back.corroborated.covered).toBeGreaterThan(0);
});
it('distinguishes preselection caps from final shortlist losses, summing to the reference count', () => {
  const patch = {
    workspace: 'w',
    docs,
    catalog,
    refs,
    deny: new Set<string>(),
    roots: new Set<string>(),
    edges,
  };
  const r = stageRecallStudy(patch, rows, { ...DEFAULT_RECALL_OPTIONS, poolPerKind: 1 });
  expect(r.back.proof.capped).toBe(1);
  const { total, ...other } = r.back.proof;
  expect(Object.values(other).reduce((a, b) => a + b, 0)).toBe(total);
});
it('uses at most one vote from repeated versions and abstains on disputed families', () => {
  const versions = docs.map((d, i) => (i === 2 ? d : { ...d, family: 'same' }));
  const r = run({ docs: versions }, rows, 2);
  expect(r.back.blind.covered).toBe(0);
  const same = run({ docs: versions, refs: refs.map((t) => ({ ...t, scopeId: 'p' })) }, rows, 2);
  expect(same.back.blind.covered).toBe(1);
  expect(same.back.repeat.covered).toBe(0);
});
it('keeps the earliest known relationship timestamp if another copy is undated', () => {
  const r = run(
    {
      catalog: catalog.map((s) => ({ ...s, createdAt: '7' })),
      edges: [edges[0], { ...edges[0], at: undefined }, { ...edges[0], at: '8' }],
    },
    rows,
    2,
  );
  expect(r.first.cold.before).toBe(1);
});
