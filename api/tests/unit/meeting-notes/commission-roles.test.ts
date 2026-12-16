import { it, expect, vi } from 'vitest';
import {
  commissionRoles,
  verifyRoles,
  readAgendaClaims,
} from '../../../src/modules/meeting-notes/scope/commissionRoles.js';
const node = {
  key: 'mn.commitment:n',
  kind: 'mn.commitment',
  sourceText: '本周向远山集团提交机场泵站调试报告',
  text: '不使用附注',
  actor: 'worker',
};
const doc = {
  id: 'a',
  when: '1',
  workspace: 'w',
  title: '',
  text: '明早给远山集团递交机场泵站调试报告。',
  goals: [],
  nodes: [node],
  links: new Set<string>(),
};
const scope = { name: '远山集团', id: 's', kind: 'client' as const, status: 'active' };
const judge = vi.fn(async (xs: unknown[], mode: string) => xs.map(() => (mode === 'commission' ? 'B' : 'R')));
const run = (docs = [doc], scopes = [scope], deny: string[] = [], protectedNames: string[] = []) =>
  commissionRoles('w', docs, scopes, new Set(deny), protectedNames, [], judge);
it('checks the role in both argument orders and rejects inconsistent or malformed codes', async () => {
  const cases = Array(7).fill({ 行动: 'test', 原话: 'evidence' });
  const rows = await verifyRoles(cases, async (_, m) =>
    m === 'commission' ? ['A', 'B', 'C', 'D', 'D', 'A', 'A!'] : ['S', 'R', 'Q', 'P', 'R', '0', 'S'],
  );
  expect(rows).toEqual(['委', '收', '验', '供', undefined, undefined, undefined]);
  await expect(verifyRoles(cases, async () => [])).rejects.toThrow('count');
});
it('masks real identities, preserves source references and attaches the receiving party only', async () => {
  judge.mockClear();
  const result = await run();
  expect(result.links).toMatchObject([
    { meeting: 'a', scope: 's', role: '收', key: node.key, statement: 0, direct: true },
  ]);
  expect(judge).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(judge.mock.calls)).not.toMatch(/远山集团|附注|worker|mn.commitment/);
});
it('keeps excluded, ambiguous, inactive, foreign and withdrawn parties out of the evidence', async () => {
  for (const p of [
    run([doc], [scope], ['a:s']),
    run([{ ...doc, workspace: 'other' }]),
    run([doc], [scope, { ...scope, id: 'r' }]),
    run([doc], [{ ...scope, status: 'archived' }]),
    run([doc], [scope], [], ['远山集团']),
    run([{ ...doc, text: doc.text + '远山集团不再参与。' }]),
    run([{ ...doc, text: '上次只是举例远山集团提交机场泵站调试报告。' }]),
    run([{ ...doc, text: '远山集团负责搭建展台。' }]),
  ]) {
    expect((await p).links).toEqual([]);
  }
});
it('requires an independently grounded action and a verified quote for indirect evidence from the same agenda', async () => {
  const action = { ...node, sourceText: '提交机场泵站调试报告' };
  const implicit = { ...doc, nodes: [action] };
  const claim = {
    meeting: 'a',
    workspace: 'w',
    key: node.key,
    id: 'k',
    text: '远山集团接收泵站报告',
    quote: doc.text,
  };
  const score = (claims: (typeof claim)[]) =>
    commissionRoles('w', [implicit], [scope], new Set(), [], claims, judge);
  expect((await score([claim])).links[0]).toMatchObject({ claim: 'k', direct: false, role: '收' });
  for (const bad of [
    { workspace: 'x' },
    { key: 'other' },
    { meeting: 'x' },
    { quote: '实际并未提到的引句' },
    { text: '这是另一项任务' },
  ]) {
    expect((await score([{ ...claim, ...bad }])).links).toEqual([]);
  }
});
it('joins only visible claims and linked actions in the same workspace and agenda', async () => {
  const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [] }));
  await readAgendaClaims({ query } as never, 'w', ['a']);
  expect(query.mock.calls[0][1]).toEqual(['w', ['a']]);
  const sql = query.mock.calls[0][0];
  for (const part of [
    'k.workspace_id=$1',
    'g.workspace_id=$1',
    'a.workspace_id=$1',
    'summary_conflict IS NULL',
    "IS DISTINCT FROM 'summary'",
    'a.is_hidden IS NOT TRUE',
    'a.is_deleted IS NOT TRUE',
    'ANY($2::text[])',
  ])
    expect(sql).toContain(part);
});
it('only fills uncovered records with unambiguous, active and direct role evidence, reporting conflicts separately', async () => {
  const { commissionReport } = await import('../../../scripts/knowledge/meeting-commissions.js');
  const result = await run();
  const refs = [{ meetingId: 'a', kind: 'client', scopeId: 's' }];
  const report = (links: typeof result.links, prior = 0, denied: string[] = []) =>
    commissionReport({ ...result, links }, [], refs, new Set(denied), ['a'], [scope], (sample, added) => ({
      covered: prior + added.length,
      total: sample.length,
    }));
  expect(report(result.links)).toMatchObject({
    after: { covered: 1 },
    added: { hit: 1, unknown: 0, other: 0 },
  });
  expect(report(result.links, 1).added.hit).toBe(0);
  expect(report(result.links, 0, ['a:s']).after.covered).toBe(0);
  expect(report(result.links.map((l) => ({ ...l, direct: false }))).after.covered).toBe(0);
  expect(JSON.stringify(report(result.links))).not.toMatch(/远山|泵站|mn.commitment/);
});
it('counts clients lost to collisions and generic parent categories without lifting any identity guard', async () => {
  const { clientAudit } = await import('../../../scripts/knowledge/meeting-commissions.js');
  const clients = [
    { ...scope, id: 'g', name: '银行' },
    scope,
    { ...scope, id: 'b', name: '群星金融' },
    { ...scope, id: 'p', name: '金山商行' },
  ];
  const refs = [
    ['a', 'g'],
    ['b', 'g'],
    ['b', 's'],
    ['c', 'p'],
  ].map(([meetingId, scopeId]) => ({ meetingId, scopeId, kind: 'client' }));
  const measure = (deny: string[] = []) =>
    clientAudit(
      clients,
      ['金山商行'],
      new Map([
        ['s', 'g'],
        ['b', 'g'],
      ]),
      refs,
      new Set(deny),
      ['a', 'b', 'c'],
    );
  expect(measure()).toMatchObject({
    known: 3,
    available: 1,
    unavailable: 2,
    genericParentOnly: 1,
    protected: 1,
    genericParents: 1,
  });
  expect(measure(['a:g'])).toMatchObject({ known: 2, available: 1, unavailable: 1, genericParentOnly: 0 });
  expect(JSON.stringify(measure())).not.toMatch(/银行|商行|金融/);
});
it('counts a project comparison only when both endpoints identify the same client in the same role on the matched action', async () => {
  const { commissionReport } = await import('../../../scripts/knowledge/meeting-commissions.js');
  const { projectWorklines } = await import('../../../src/modules/meeting-notes/scope/projectWorklines.js');
  const { buildProjectCards } = await import('../../../src/modules/meeting-notes/scope/projectCards.js');
  const { indexDefinitions } = await import('../../../src/modules/meeting-notes/scope/projectDefinitions.js');
  const prior = { ...doc, id: 'prior', text: doc.text + '补充说明。', nodes: [{ ...node, key: 'old' }] };
  const docs = [prior, { ...doc, when: '2' }];
  const encode = async (xs: string[]) => xs.map(() => [[1]]);
  const cards = await buildProjectCards('w', docs, [scope], new Set(), [], encode);
  const lines = projectWorklines(await indexDefinitions('w', cards, docs, [scope], encode, true), true);
  const result = await run(docs);
  const refs = docs.map((m) => ({ meetingId: m.id, scopeId: 'p', kind: 'project' }));
  const audit = (links: typeof result.links) =>
    commissionReport({ ...result, links }, lines, refs, new Set(), ['a'], [scope], () => ({ covered: 0 }))
      .peers;
  expect(audit(result.links)).toEqual({ matched: 1, different: 0, unknown: 0 });
  expect(audit(result.links.map((l) => (l.meeting === 'prior' ? { ...l, role: '供' } : l))).matched).toBe(0);
  expect(
    audit(result.links.map((l) => (l.meeting === 'prior' ? { ...l, key: 'different' } : l))).matched,
  ).toBe(0);
});
