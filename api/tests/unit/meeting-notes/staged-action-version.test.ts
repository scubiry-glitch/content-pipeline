import { expect, it } from 'vitest';
import {
  snapshotActions,
  matchesAction,
} from '../../../src/modules/meeting-notes/runs/staged/actionVersion.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  snapshotMandates,
  takeMandates,
} from '../../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import { deliveryScopes } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';

const workspace = 'w',
  meeting = 'm',
  runId = 'run',
  identity = { workspace, meeting, runId };
const action = '晨雀厂本周交付一号灯箱',
  quote = '山海工程验收一号灯箱最终版本';
const text = action + '\n\n' + quote;
const ids = { C1: { type: 'mn.commitment', id: 'node' }, D1: { type: 'mn.decision', id: 'decision' } };
const skeleton = () =>
  ({
    decisions: [{ localId: 'D1', title: '本周验收', quote, anchorTurns: [2], proposer: null }],
    commitments: [
      {
        localId: 'C1',
        quote: action,
        text: action,
        anchorTurns: [1],
        owner: { personId: 'p', name: '小林' },
        mandate: { deliverable: '一号灯箱', project: '山海工程', turn: 2, quote },
      },
    ],
  }) as unknown as Parameters<typeof snapshotActions>[1];
const actionVersions = snapshotActions(identity, skeleton(), ids);
const run = { ...identity, actionVersions, first: true, last: true, at: '2' };
const key = 'mn.commitment:node';
const row = {
  workspace,
  meeting,
  key,
  statement: action,
  quote: action,
  turns: [1],
  actor: 'p',
  rawName: '小林',
  created: '1',
};
it('scopes evidence versions by actor, text, anchor, node, run and workspace', () => {
  expect(actionVersions).toHaveLength(2);
  expect(actionVersions.every((h) => /^[a-f0-9]{64}$/.test(h))).toBe(true);
  expect(matchesAction(run, row)).toBe(true);
  expect(
    matchesAction(run, {
      ...row,
      key: 'mn.decision:decision',
      actor: null,
      rawName: null,
      statement: '本周验收',
      quote,
      turns: [2],
    }),
  ).toBe(true);
  for (const patch of [
    { actor: null },
    { actor: 'other' },
    { rawName: '小朱' },
    { statement: '改过的任务' },
    { quote },
    { key: 'mn.commitment:next' },
    { turns: [1, 2] },
    { workspace: 'x' },
    { meeting: 'x' },
    { created: '3' },
  ])
    expect(matchesAction(run, { ...row, ...patch })).toBe(false);
  for (const patch of [
    { workspace: 'x' },
    { meeting: 'x' },
    { runId: 'other' },
    { actionVersions: [] },
    { actionVersions: [{}] },
  ])
    expect(matchesAction({ ...run, ...patch }, row)).toBe(false);
});
it('preserves provenance across status updates only while every original field is unchanged', () => {
  const stage = buildStage0({ content: text });
  const sk = skeleton() as unknown as Parameters<typeof takeMandates>[1];
  const snapshot = snapshotMandates(identity, stage, takeMandates(stage, sk), sk, ids);
  const node = {
    key,
    kind: 'mn.commitment',
    originalAction: true,
    sourceText: action,
    quote: action,
    actor: 'p',
    text: action,
  };
  const doc = { id: meeting, workspace, when: '1', text, nodes: [node] };
  for (const first of [true, false]) {
    const check = (patch = {}, anchor = {}, versions: unknown = actionVersions) =>
      deliveryScopes(
        workspace,
        [{ ...doc, nodes: [{ ...node, ...patch }] }],
        [{ ...run, snapshot, actionVersions: versions }],
        [{ ...row, at: '4', ...anchor }],
        first,
      );
    expect(check().get(meeting)?.projects).toEqual(['山海工程']);
    for (const patch of [
      { actor: 'x' },
      { sourceText: '新交付' },
      { originalAction: false },
      { quote: '新引句' },
    ])
      expect(check(patch).size).toBe(0);
    expect(check({}, { turns: [1, 2] }).size).toBe(0);
    expect(check({}, {}, []).size).toBe(0);
    expect(check({}, { created: '3' }).size).toBe(0);
  }
});
it('retains original question evidence across resolution, never borrowing a commitment version', () => {
  const question = {
    localId: 'Q1',
    text: action,
    quote: action,
    anchorTurns: [1],
    category: 'operational' as const,
    owner: null,
  };
  const sk = { ...skeleton(), openQuestions: [question] };
  const nodes = { ...ids, Q1: { type: 'mn.question', id: 'node' } };
  const versions = snapshotActions(identity, sk, nodes);
  const q = { ...row, key: 'mn.question:node', actor: null, rawName: null };
  expect(versions).toHaveLength(3);
  expect(versions).toEqual(expect.arrayContaining(actionVersions));
  expect(matchesAction({ ...run, actionVersions: versions }, q)).toBe(true);
  expect(matchesAction(run, q)).toBe(false);
  expect(matchesAction({ ...run, actionVersions: versions }, { ...q, statement: '更改后的问题' })).toBe(
    false,
  );
  expect(snapshotActions(identity, sk, { ...ids, Q1: ids.C1 })).toEqual(actionVersions);
  expect(
    snapshotActions(
      identity,
      { ...sk, openQuestions: [{ ...question, summaryConflict: { quote, note: '冲突' } }] },
      nodes,
    ),
  ).toEqual(actionVersions);
});
