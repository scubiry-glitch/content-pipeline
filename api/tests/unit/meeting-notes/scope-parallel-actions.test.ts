import { it, expect, vi } from 'vitest';
import {
  parallelActions,
  type ActionSample,
} from '../../../src/modules/meeting-notes/scope/parallelActions.js';
import {
  actionVectors,
  parallelStudy,
  readAlignmentRuns,
} from '../../../scripts/knowledge/meeting-parallel-actions.js';
const workspace = 'w';
const docs = ['0', '1', '2'].map((id, i) => ({
  workspace,
  id,
  when: String(i + 1),
  day: '2025-05-0' + (i + 1),
  text: '不同原始文本' + i,
  title: '',
  goals: [],
  nodes: [],
}));
const batch = { workspace, docs, runs: new Map(docs.map((d) => [d.id, d.when])) };
function act(meeting: string, turn: number, vector: number[], decision = true): ActionSample {
  return {
    workspace,
    meeting,
    turn,
    vector,
    key: (decision ? 'mn.decision:' : 'mn.commitment:') + meeting + '-' + turn,
    at: docs[Number(meeting)].when,
    quote: meeting + '号记录的第' + turn + '项行动',
  };
}
const a = act('0', 1, [1, 0, 0]),
  b = act('0', 2, [0, 1, 0], false),
  c = act('1', 1, [0, 0, 1]);
const x = act('2', 1, [1, 0, 0], false),
  y = act('2', 2, [0, 1, 0]);
const actions = [a, b, c, x, y];
function latest(items = actions) {
  return parallelActions(batch, items).first.find((r) => r.meeting === '2');
}
it('finds two distinct actions pointing to one source even when one changes from decision to delivery', () => {
  const result = latest();
  expect(result?.source).toBe('0');
  expect(result?.pairs.map((p) => [p.current, p.previous])).toEqual([
    [x.key, a.key],
    [y.key, b.key],
  ]);
  expect(result?.competing).toBe(false);
  expect(latest([...actions].reverse())).toEqual(result);
});
it('prevents duplicated turns, quotes, and reuse of the same source action from creating support', () => {
  for (const list of [
    [a, { ...b, turn: 1 }, x, y],
    [a, b, x, { ...y, quote: x.quote }],
    [a, x, { ...y, vector: [1, 0, 0] }],
    [a, b, x, { ...y, turn: 1 }],
  ]) {
    expect(latest(list)?.pairs.length ?? 0).toBeLessThan(2);
  }
});
it('uses a strict cutoff for both ends and can look forward only for historical backfill', () => {
  const trial = parallelActions(batch, actions);
  expect(trial.first.some((r) => r.meeting === '0')).toBe(false);
  expect(trial.back.find((r) => r.meeting === '0')?.pairs).toHaveLength(2);
  for (const item of [a, y]) {
    const changed = actions.map((t) => (t === item ? { ...t, at: '4' } : t));
    expect(latest(changed)?.pairs).toHaveLength(1);
  }
  expect(parallelActions({ ...batch, runs: new Map() }, actions).first).toEqual([]);
});
it('blocks other tenants and copies, abstains on equal alternatives, and separates competing work', () => {
  expect(latest([a, b, x, { ...y, workspace: 'other' }])?.pairs).toHaveLength(1);
  for (const patch of [
    { workspace: 'other' },
    { family: '2' },
    { text: docs[2].text },
    { day: docs[2].day },
    { when: '3' },
  ]) {
    expect(
      parallelActions({ ...batch, docs: [{ ...docs[0], ...patch }, docs[2]] }, [a, b, x, y]).first,
    ).toEqual([]);
  }
  expect(latest([a, x, { ...c, vector: a.vector }])).toBeUndefined();
  expect(latest([a, x, c, act('2', 2, [0, 0, 1])])?.competing).toBe(true);
});
it('fails closed for invalid or ambiguous vectors', () => {
  for (const vector of [[1], [NaN, 0, 1], [0, 0, 0]]) expect(() => latest([{ ...a, vector }, x])).toThrow();
  expect(() => latest([a, a, x])).toThrow();
});

const isolated = [{ meeting: '0', scope: 'p' }];
const data = {
  ...batch,
  base: { first: isolated, back: isolated },
  isolated,
  nodes: [],
  edges: [],
  deny: new Set<string>(),
  catalog: [
    { id: 'p', name: '示例计划', kind: 'project' as const, workspace, createdAt: '0', status: 'active' },
  ],
  refs: [
    { meetingId: '0', scopeId: 'p', kind: 'project' },
    { meetingId: '2', scopeId: 'p', kind: 'project' },
  ],
  records: [],
};
it('freezes direct single-meeting predictions and reports novel gains separately from label agreement', () => {
  const reported = parallelStudy(data, actions);
  expect(reported.first.two).toMatchObject({
    targets: 1,
    novel: 1,
    agreement: { hit: 1 },
    gain: { covered: 1, project: { hit: 1 } },
  });
  const hidden = parallelStudy({ ...data, refs: [] }, actions);
  expect(hidden.first.two.gain.project.unknown).toBe(1);
  expect(ask({ ...data, isolated: [] })).toBe(0);
  expect(ask({ ...data, deny: new Set(['2:p']) })).toBe(0);
  function ask(input: typeof data) {
    return parallelStudy(input, actions).first.two.gain.covered;
  }
  expect(JSON.stringify(reported)).not.toContain('项行动');
});
it('separates missing snapshots, stage failures and missing relations from unavailable historical versions', () => {
  const records = [
    { workspace, meeting: '0', first: true, last: false, at: '1', outcome: 'active', candidates: 5 },
    { workspace, meeting: '1', first: true, last: true, at: '2', outcome: 'failed', candidates: 2 },
    { workspace, meeting: '0', first: false, last: true, at: '4', outcome: 'empty', candidates: 0 },
  ];
  const r = parallelStudy({ ...data, records }, actions);
  expect(r.first.outcomes).toMatchObject({ active: 1, failed: 1, missingRun: 1 });
  expect(r.back.outcomes).toMatchObject({ empty: 1, failed: 1, missingRun: 1 });
  expect(r.first.gaps.outcomes).toMatchObject({ failed: 1, missingRun: 1 });
  expect(r.first.gaps).toMatchObject({ total: 2, multipleActions: 1 });
});
it('reads only aggregate outcome classes, includes runs without stage metadata and checks both tenants', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readAlignmentRuns(db, '', []);
  expect(db.query).not.toHaveBeenCalled();
  await readAlignmentRuns(db, 'w', ['0']);
  const [sql, params] = db.query.mock.calls[0];
  expect(params).toEqual(['w', ['0']]);
  for (const part of [
    'r.workspace_id=$1',
    'a.workspace_id=$1',
    'a.is_hidden IS NOT TRUE',
    'a.is_deleted IS NOT TRUE',
    'a.confidentiality',
    '{staged,stage2}',
    'r.finished_at>=a.created_at',
    'first OR last',
  ])
    expect(sql).toContain(part);
  expect(sql).not.toMatch(/mn_scope_members|a.content/);
});

it('compares changed sources on the same target, keeping references out of retrieval', () => {
  const z = act('2', 3, [0, 0, 1]);
  const refs = [...data.refs, { meetingId: '1', scopeId: 'q', kind: 'project' }];
  const trial = { ...data, refs, catalog: [...data.catalog, { ...data.catalog[0], id: 'q' }] };
  const inputs = [a, b, c, { ...x, vector: [1, 0, 0.2] }, { ...y, vector: [0, 1, 0.2] }, z];
  const result = parallelStudy(trial, inputs).first;
  expect(result.two.paired).toMatchObject({ compared: 1, changed: 1, improved: 1, regressed: 0 });
  expect(result.nearest.agreement.conflict).toBe(1);
  expect(result.two.agreement.hit).toBe(1);
  expect(result.withPerson.targets).toBe(0);
  expect(
    parallelStudy(
      trial,
      inputs.map((t) => ({ ...t, actor: 'actor' })),
    ).first.withPerson.targets,
  ).toBe(1);
});
it('never turns explicit judgment reuse into project support, including reverse backfill', () => {
  const trial = {
    ...data,
    nodes: [{ key: 'mn.judgment:s', workspace, meeting: '0', at: '1' }],
    edges: [
      {
        workspace,
        meeting: '2',
        from: 'mn.meeting:2',
        to: 'mn.judgment:s',
        at: '3',
        rel: 'reuses',
        id: 'x',
        quote: docs[2].text,
        turns: [1],
      },
    ],
  };
  const r = parallelStudy(trial, actions);
  expect(r.first.two.gain.covered).toBe(0);
  expect(r.back.two.targets).toBe(0);
});
it('sends only anchored local actions into the offline encoder and rejects incomplete output', async () => {
  const node = {
    key: 'mn.decision:f',
    kind: 'mn.decision',
    quote: docs[0].text,
    originalAction: true,
    sourceText: '试点',
  };
  const doc = { ...docs[0], nodes: [node] };
  const anchor = { workspace, meeting: doc.id, key: node.key, turns: [1], at: '1' };
  const encode = vi.fn().mockResolvedValue([[[1, 0]]]);
  const vectors = await actionVectors(workspace, [doc, { ...doc, workspace: 'z' }], [anchor], encode);
  expect(vectors).toHaveLength(1);
  expect(encode).toHaveBeenCalledWith(['试点。' + docs[0].text]);
  for (const change of [{ workspace: 'z' }, { at: '' }, { turns: [3] }])
    expect(await actionVectors(workspace, [doc], [{ ...anchor, ...change }], encode)).toEqual([]);
  await expect(actionVectors(workspace, [doc], [anchor], async () => [])).rejects.toThrow();
});
