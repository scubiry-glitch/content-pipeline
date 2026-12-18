import { describe, it, expect, vi } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { runStage1 } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import { readCaptured, captureStudy } from '../../../scripts/knowledge/meeting-captured.js';
import { deliveryScopes, readDeliveries } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import {
  snapshotMandates,
  restoreMandates,
  storeMandates,
} from '../../../src/modules/meeting-notes/runs/staged/stageMandates.js';
const action = '晨雀厂明天交付一号灯箱';
const quote = '山海工程的一号灯箱由晨雀厂供货，松河社验收';
const content = action + '\n\n' + quote;
const input = buildStage0({ content });
const mandate = {
  turn: 2,
  quote,
  deliverable: '一号灯箱',
  project: '山海工程',
  provider: '晨雀厂',
  recipient: '松河社',
};
const id = { type: 'mn.commitment', id: 'private-id' };
const key = id.type + ':' + id.id;
const identity = { workspace: 'w', meeting: 'm' };
const scope = {
  workspace: 'w',
  kind: 'project' as const,
  status: 'active',
  id: 'p',
  name: '山海工程',
  createdAt: '1',
};
const doc = {
  workspace: 'w',
  id: 'm',
  text: content,
  title: '',
  goals: [],
  when: '1',
  nodes: [{ kind: id.type, key, originalAction: true, quote: action, sourceText: action }],
};
async function stage(proof: unknown = mandate) {
  const completeWithSystem = vi.fn().mockResolvedValue(
    JSON.stringify({
      commitments: [{ localId: 'C1', text: action, quote: action, anchorTurns: [1], mandate: proof }],
    }),
  );
  const result = await runStage1(
    { llm: { completeWithSystem, complete: vi.fn() } as any },
    { title: '', stage0: input },
  );
  expect(completeWithSystem).toHaveBeenCalledTimes(1);
  expect(completeWithSystem.mock.calls[0][0]).toContain('mandate');
  return result;
}
async function freeze() {
  const r = await stage();
  return snapshotMandates(identity, input, r.mandates, r.skeleton, { C01: id });
}
it('uses a single Stage 1 call and only stores pointers, tied to a visible persisted action', async () => {
  const r = await stage();
  expect(r.promptVersion).toBe('stage1@v6');
  expect(r.skeleton.commitments[0]).not.toHaveProperty('mandate');
  const saved = await freeze();
  for (const s of [action, quote, '晨雀厂', 'private-id', '山海工程'])
    expect(JSON.stringify(saved)).not.toContain(s);
  expect(restoreMandates(identity, input, saved, doc.nodes)).toEqual([
    expect.objectContaining({ key, ...mandate }),
  ]);
});
it('drops only unsupported fields as a unit, never the underlying action', async () => {
  for (const value of [
    null,
    [],
    { ...mandate, project: '无关工程' },
    { ...mandate, turn: 1 },
    { ...mandate, deliverable: '供货' },
    { ...mandate, provider: '松河社' },
    { ...mandate, quote: '伪造证据' },
  ]) {
    const r = await stage(value);
    expect(r.skeleton.commitments).toHaveLength(1);
    expect(r.mandates).toEqual([]);
  }
});
it('discards summary conflicts, dropped nodes, mismatched types and modified anchors after Stage 4', async () => {
  const r = await stage();
  for (const patch of [
    { summaryConflict: { note: 'x', quote: 'y' } },
    { origin: 'summary' as const },
    { quote: '改写的灯箱' },
    { anchorTurns: [2] },
  ]) {
    const skeleton = { ...r.skeleton, commitments: [{ ...r.skeleton.commitments[0], ...patch }] };
    expect(snapshotMandates(identity, input, r.mandates, skeleton, { C01: id }).items).toEqual([]);
  }
  for (const ids of [{}, { C01: { ...id, type: 'mn.decision' } }] as Record<string, typeof id>[])
    expect(snapshotMandates(identity, input, r.mandates, r.skeleton, ids).items).toEqual([]);
});
it('refuses replay across workspace, source, changed transcript, hidden or retracted action and malformed spans', async () => {
  const saved = await freeze();
  for (const x of [
    { ...identity, workspace: 'x' },
    { ...identity, meeting: 'y' },
  ])
    expect(restoreMandates(x, input, saved, doc.nodes)).toEqual([]);
  for (const nodes of [
    [],
    [{ ...doc.nodes[0], originalAction: false }],
    [{ ...doc.nodes[0], quote: '替换' }],
  ])
    expect(restoreMandates(identity, input, saved, nodes)).toEqual([]);
  expect(restoreMandates(identity, buildStage0({ content: content + '改' }), saved, doc.nodes)).toEqual([]);
  expect(restoreMandates(identity, input, { ...saved, items: [{}] }, doc.nodes)).toEqual([]);
});
it('locks writes to one active scoped run and selects oldest/latest success before looking for snapshots', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  const saved = await freeze();
  await storeMandates(db, identity, 'run', saved);
  const [sql, params] = db.query.mock.calls[0];
  expect(params.slice(0, 3)).toEqual(['w', 'm', 'run']);
  for (const s of [
    'workspace_id=$1',
    'scope_id::text=$2',
    'id::text=$3',
    "state='running'",
    "scope_kind='meeting'",
    "module='mn'",
  ])
    expect(sql).toContain(s);
  await readCaptured(db, 'w', ['m']);
  const read = db.query.mock.calls[1][0];
  for (const s of [
    'r.workspace_id=$1',
    'a.workspace_id=$1',
    "r.state='succeeded'",
    'a.is_hidden IS NOT TRUE',
    'a.is_deleted IS NOT TRUE',
    "a.confidentiality IN ('public','internal')",
    "a.metadata->>'archived' IS DISTINCT FROM 'true'",
    'r.finished_at',
    'row_number()',
  ])
    expect(read).toContain(s);
  expect(read).not.toContain('mn_scope_members');
});
it('scores frozen first attribution separately from later corrections, with clients and denials', async () => {
  const first = await freeze();
  const latest = { ...first, items: [] };
  const batch = {
    workspace: 'w',
    docs: [doc],
    catalog: [scope, { ...scope, id: 'org', kind: 'client' as const, name: '晨雀厂' }],
    deny: new Set<string>(),
    refs: [{ meetingId: 'm', scopeId: 'p', kind: 'project' }],
    records: [
      { ...identity, at: '2', first: true, last: false, snapshot: first },
      { ...identity, at: '3', first: false, last: true, snapshot: latest },
    ],
  };
  const r = captureStudy(batch);
  expect(r.first.score.project.hit).toBe(1);
  expect(r.first.score.client.unknown).toBe(1);
  expect(r.back.score.covered).toBe(0);
  expect(captureStudy({ ...batch, deny: new Set(['m:p', 'm:org']) }).first.score.covered).toBe(0);
  expect(captureStudy({ ...batch, records: batch.records.slice(1) }).first.score.covered).toBe(0);
  expect(JSON.stringify(r)).not.toContain('晨雀厂');
});

it('keeps the original project and role proof tied to a live action, even beyond the preview', async () => {
  const record = { ...identity, at: '2', first: true, last: true, snapshot: await freeze() };
  const anchors = [{ ...identity, key, turns: [1], at: '2' }];
  const pick = (at: string, ws = 'w', text = content) =>
    deliveryScopes(ws, [{ ...doc, text }], [record], [{ ...anchors[0], at }], true);
  const scopes = [scope, { ...scope, id: 'org', name: '晨雀厂', kind: 'client' as const }];
  const m = { id: 'm', title: '例会', text: '截断预览', names: [], date: null };
  const tags = (proof: ReturnType<typeof pick>, title = m.title) =>
    planTags([{ ...m, title }], [], scopes, [], new Map(), undefined, proof)
      .map((t) => t.id)
      .sort();
  expect(tags(pick('2'))).toEqual(['org', 'p']);
  expect(tags(pick('3'))).toEqual([]);
  expect(tags(pick('2', 'x'))).toEqual([]);
  expect(tags(pick('2', 'w', content + '更正'))).toEqual([]);
  expect(tags(pick('2'), '其他项目周会')).toEqual(['org']);
  expect(tags(deliveryScopes('w', [doc], [record], [], false))).toEqual([]);
  expect(tags(deliveryScopes('w', [doc], [record], [{ ...anchors[0], turns: [2] }], false))).toEqual([]);
  expect(tags(deliveryScopes('w', [doc], [{ ...record, last: false }], anchors, false))).toEqual([]);
});
it('keeps unregistered or duplicate Stage names out of uncorroborated auto-creation', async () => {
  const record = { ...identity, at: '2', first: true, last: true, snapshot: await freeze() };
  const proof = deliveryScopes('w', [doc], [record], [{ ...identity, key, turns: [1], at: '2' }], false);
  const docs = [{ id: 'm', title: '例会', text: '内容', names: [], date: null }];
  expect(planTags(docs, [], [scope, { ...scope, id: 'other' }], [], new Map(), undefined, proof)).toEqual([]);
  expect(planTags(docs, [], [], [], new Map(), undefined, proof)).toEqual([]);
});

it('does not load full transcripts and action records for empty or outdated delivery snapshots', async () => {
  const db = {
    query: vi.fn().mockResolvedValueOnce({
      rows: [
        { ...identity, first: true, last: false, snapshot: await freeze() },
        { ...identity, first: false, last: true, snapshot: { items: [] } },
      ],
    }),
  };
  const m = { id: 'm', title: '', date: null, text: '', names: [] };
  expect((await readDeliveries(db, 'w', [m])).size).toBe(0);
  expect(db.query).toHaveBeenCalledTimes(1);
});

it('does not relocate a captured action to the same quotation on another turn', async () => {
  const text = content + '\n\n' + action;
  const stage0 = buildStage0({ content: text });
  const sk = {
    decisions: [],
    commitments: [{ localId: 'C1', quote: action, anchorTurns: [1], mandate }],
  } as unknown as Parameters<typeof snapshotMandates>[3];
  const { takeMandates } = await import('../../../src/modules/meeting-notes/runs/staged/stageMandates.js');
  const snapshot = snapshotMandates(identity, stage0, takeMandates(stage0, sk), sk, { C1: id });
  const run = { ...identity, first: true, last: true, at: '2', snapshot };
  const pick = (turn: number) =>
    deliveryScopes('w', [{ ...doc, text }], [run], [{ ...identity, key, turns: [turn], at: '2' }], false);
  expect(pick(1).size).toBe(1);
  expect(pick(3).size).toBe(0);
});
