import { it, expect, vi } from 'vitest';
import {
  evolutionGraph,
  type EvolutionInput,
} from '../../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { captureRelationVersions } from '../../../src/modules/meeting-notes/runs/staged/relationVersion.js';
import {
  directHistory,
  questionHistory,
  relationHistory,
} from '../../../scripts/knowledge/meeting-relation-history.js';

const workspace = 'mine';
const docs = ['旧灯退回并更换零件', '维修雨灯后寄回展厅', '灯具已复验合格'].map((text, i) => ({
  workspace,
  text,
  when: String(i + 1),
  day: '2026-01-0' + (i + 1),
  id: 'm' + i,
}));
const nodes = docs.map((d) => ({ workspace, key: 'mn.decision:' + d.id, meeting: d.id, at: '5' }));
const edges = [1, 2].map((i) => ({
  workspace,
  id: 'e' + i,
  at: '5',
  meeting: docs[i].id,
  from: nodes[i].key,
  to: nodes[i - 1].key,
  rel: 'based_on',
  quote: docs[i].text,
  turns: [1],
}));
const input: EvolutionInput = {
  workspace,
  docs,
  nodes,
  edges,
  runs: new Map(docs.map((d) => [d.id, d.when])),
};
const versions = edges.map((e, i) => ({
  ...e,
  prior: 'm' + i,
  created: docs[i + 1].when,
  sourceCreated: docs[i + 1].when,
  targetCreated: docs[i].when,
  firstAt: docs[i + 1].when,
  sameRun: true,
  matched: true,
  stored: true,
  assigned: true,
}));
it('restores only a directly attested edge after derived changes without rewriting timestamps', () => {
  const report = relationHistory(input, versions);
  expect(report.back).toBe(2);
  expect(report.first).toBe(0);
  expect(report.recovered).toBe(2);
  expect(report.verified).toBe(2);
  expect(evolutionGraph(input, true)).toEqual([]);
  expect(JSON.stringify(report)).not.toMatch(/mine|灯|m0|e1/);
});
it.each([
  'workspace',
  'edge',
  'prior',
  'turn',
  'run',
  'late',
  'moved',
  'unknown',
  'changed',
  'duplicate',
  'withdrawn',
  'copy',
])('refuses a stale proof: %s', (mode) => {
  const x = structuredClone(input),
    rows = structuredClone(versions);
  const v = rows[0];
  if (mode === 'workspace') v.workspace = 'other';
  if (mode === 'edge') v.id = 'wrong';
  if (mode === 'prior') v.prior = 'm2';
  if (mode === 'turn') x.edges[0].turns = [8];
  if (mode === 'run') v.sameRun = false;
  if (mode === 'late') v.targetCreated = '5';
  if (mode === 'moved') v.firstAt = '3';
  if (mode === 'unknown') v.stored = false;
  if (mode === 'changed') v.matched = false;
  if (mode === 'duplicate') rows.push(v);
  if (mode === 'withdrawn') x.edges.shift();
  if (mode === 'copy') x.docs[0].family = 'm1';
  expect(relationHistory(x, rows).recovered).toBe(1);
});
it('never requires a new fingerprint for historically visible versions', () => {
  const x = {
    ...input,
    edges: edges.map((e) => ({ ...e, at: '1' })),
    nodes: nodes.map((n) => ({ ...n, at: '1' })),
  };
  expect(relationHistory(x, [])).toMatchObject({ first: 2, verified: 2, recovered: 0 });
});
it('does not substitute creation times for missing original evidence', () => {
  const report = relationHistory(
    input,
    versions.map((v) => ({ ...v, stored: false, matched: false })),
  );
  expect(report).toMatchObject({ verified: 0, first: 0, back: 2, created: 2, edgeCurrent: 0 });
});
it('binds capture to one workspace and one running analysis and persists unique digests only', async () => {
  const hash = 'a'.repeat(64);
  const query = vi
    .fn()
    .mockResolvedValue({ rows: [{ fingerprint: hash }, { fingerprint: hash }, { fingerprint: null }] });
  expect(await captureRelationVersions({ query }, workspace, 'm1', 'r')).toEqual([hash]);
  expect(query.mock.calls[0][1]).toEqual([workspace, ['m1'], 'r']);
  expect(await captureRelationVersions({ query }, '', 'm1', 'r')).toBeUndefined();
  expect(query).toHaveBeenCalledTimes(1);
});

it('verifies re-raised and resolved questions separately without treating them as inherited work', () => {
  const question = { ...nodes[0], key: 'mn.question:old', turns: [1], quote: docs[0].text };
  const evidence = edges.map((e, i) => ({
    ...e,
    rel: i ? 'resolves' : 're_raises',
    from: i ? e.from : 'mn.meeting:' + e.meeting,
    to: question.key,
  }));
  const x = { ...input, nodes: [...nodes, question], edges: evidence };
  const proof = versions.map((v, i) => ({ ...v, ...evidence[i], prior: question.meeting }));
  const inspect = (data = x, rows = proof, q = question) => questionHistory(data, rows, [q]);
  expect(inspect()).toMatchObject({
    re_raises: { back: 1, recovered: 1, verified: 1 },
    resolves: { back: 1, recovered: 1, verified: 1 },
  });
  const projects = new Map(docs.map((d, i) => [d.id, new Set([i === 1 ? 'different' : 'original'])]));
  const graded = questionHistory(x, proof, [question], projects);
  expect(graded.re_raises.project).toEqual({ shared: 0, different: 1, missing: 0, multiple: 0 });
  expect(graded.resolves.project.shared).toBe(1);
  projects.get('m0')!.add('ambiguous');
  expect(questionHistory(x, proof, [question], projects).resolves.project.multiple).toBe(1);
  expect(questionHistory(x, proof, [question, question]).re_raises.back).toBe(0);
  const timely = structuredClone(x);
  timely.nodes.forEach((n) => (n.at = '1'));
  timely.edges.forEach((e) => (e.at = '1'));
  expect(inspect(timely, []).re_raises).toMatchObject({ first: 0, verified: 0, back: 1 });
  expect(inspect(timely).re_raises).toMatchObject({ first: 1, verified: 1, recovered: 0 });
  expect(directHistory(x, proof)).toEqual({ first: [], back: [] });
  expect(inspect(x, []).resolves).toMatchObject({ back: 1, verified: 0 });
  expect(inspect(x, [...proof, proof[1]]).resolves.verified).toBe(0);
  expect(inspect(x, proof, { ...question, workspace: 'other' }).resolves.back).toBe(0);
  expect(inspect(x, proof, { ...question, quote: '这句话在原文里找不到' }).re_raises.back).toBe(0);
  const late = structuredClone(x);
  late.docs[0].when = late.docs[1].when;
  expect(inspect(late).re_raises.verified).toBe(0);
  const summary = structuredClone(x);
  summary.docs[2].text = [
    'Get达人',
    '📑 智能总结',
    docs[2].text,
    '原文',
    '🟢 说话人1 [00:00:03] 灯具还没检查',
  ].join('\n\n');
  summary.edges[1].turns = [3];
  expect(inspect(summary).resolves.back).toBe(0);
});
