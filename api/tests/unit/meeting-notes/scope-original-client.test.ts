import { expect, it, vi } from 'vitest';
import { auditBusiness } from '../../../scripts/knowledge/meeting-business.js';
import {
  completeOriginalClients,
  readOriginalClients,
} from '../../../src/modules/meeting-notes/scope/originalClient.js';

type Args = Parameters<typeof completeOriginalClients>;
const title = '青禾集团 对接沟通';
const text = ['青禾集团 提供首批图纸。', '周五由 青禾集团 复核细节。', '请 青禾集团 安排交付计划。'].join(
  '\n\n',
);
const meeting = { id: 'm', ingestedAt: '20', title: '技术设计交流', text, names: [], date: null };
const client = {
  id: 's',
  kind: 'client' as const,
  name: '青禾集团',
  status: 'active',
  description: '供应方',
  createdAt: '10',
};
const source = {
  workspace: 'one',
  meeting: 'm',
  runId: 'run',
  at: '22',
  title,
  summaryTitle: true,
  last: true,
};
const policy = {
  workspace: 'one',
  manualProjects: new Map(),
  families: new Map(),
  deny: new Set<string>(),
  reservations: [],
};
function trial(
  args: Partial<{
    tags: Args[0];
    doc: Args[1][number];
    scopes: Args[2];
    runs: Args[3];
    policy: Args[4];
  }> = {},
) {
  return completeOriginalClients(
    args.tags ?? [],
    [args.doc ?? meeting],
    args.scopes ?? [client],
    args.runs ?? [source],
    args.policy ?? policy,
  );
}
it('recovers the same active participant from the original heading and separate transcript turns', () => {
  expect(trial()).toEqual([{ kind: 'client', id: 's', name: client.name, meetings: ['m'] }]);
});
it.each([
  { summaryTitle: false },
  { workspace: 'foreign' },
  { runId: '' },
  { at: '19' },
  { last: false },
  { title: '' },
  { title: '备选 青禾集团' },
])('requires an eligible source %j', (change) => {
  expect(trial({ runs: [{ ...source, ...change }] })).toEqual([]);
});
it('requires a fully named leaf and a valid unambiguous chain of related parties', () => {
  const root = { ...client, id: 'group', name: '上级单位' };
  const leaf = { ...client, parentId: root.id };
  const sibling = { ...leaf, id: 's2', name: '蓝河单位' };
  expect(trial({ scopes: [root, sibling, leaf] })).toEqual(trial());
  for (const scopes of [
    [leaf],
    [leaf, { ...root, status: 'archived' }],
    [leaf, { ...root, parentId: leaf.id }],
    [leaf, { ...root, kind: 'project' as const }],
    [leaf, root, { ...sibling, parentId: leaf.id }],
    [root, { ...leaf, classificationOrigin: true }],
    [root, { ...leaf, commissionKey: 'work' }],
    [root, { ...leaf, entityId: 'entity' }],
    [root, { ...leaf, ownerEntity: 'entity' }],
  ])
    expect(trial({ scopes })).toEqual([]);
  expect(
    trial({ scopes: [root, leaf, sibling], doc: { ...meeting, text: text + '\n\n蓝河单位确认预算。' } }),
  ).toEqual([]);
  expect(trial({ scopes: [root, leaf], policy: { ...policy, deny: new Set(['m:group']) } })).toEqual([]);
});
it('does not resolve conflicting copies, competing identities, or a longer company in the text', () => {
  expect(trial({ runs: [source, source] })).toEqual([]);
  expect(trial({ scopes: [client, { ...client, id: 'c2' }] })).toEqual([]);
  expect(
    trial({
      scopes: [client, { ...client, id: 'c2', name: '青禾集团北京公司' }],
      doc: { ...meeting, text: text + '\n青禾集团北京公司负责。' },
    }),
  ).toEqual([]);
  expect(
    trial({
      doc: { ...meeting, title: '与 乙方公司 核对' },
      scopes: [client, { ...client, id: 'c2', name: '乙方公司' }],
    }),
  ).toEqual([]);
});
it.each([{ status: 'archived' }, { deliveryOrigin: true }, { createdAt: '20' }, { createdAt: undefined }])(
  'refuses ineligible or late scopes %j',
  (change) => {
    expect(trial({ scopes: [{ ...client, ...change }] })).toEqual([]);
  },
);
it('needs distinct, unambiguous statements, not title echoes or an isolated reference', () => {
  for (const value of [
    '',
    title,
    text.split('\n')[0],
    text.replaceAll('\n', ''),
    text + '\n\n青禾集团 不参与本次工作。',
    '<!--' + text + '-->',
  ]) {
    expect(trial({ doc: { ...meeting, text: value } })).toEqual([]);
  }
});
it('honors identity exclusions and leaves prior assignments alone', () => {
  expect(trial({ policy: { ...policy, deny: new Set(['m:s']) } })).toEqual([]);
  expect(trial({ policy: { ...policy, reservations: [{ name: client.name, owner: null }] } })).toEqual([]);
  const tags: Args[0] = [{ kind: 'project', name: '工程', id: 'p', meetings: ['m'] }];
  expect(trial({ tags })).toEqual(tags);
  expect(trial({ tags: trial() })).toEqual(trial());
});
it('checks the same project directory when client evidence depends on a shared deliverable', () => {
  const project = { ...client, kind: 'project' as const, id: 'p', name: '北岸防洪' };
  const doc = { ...meeting, text: '青禾集团 负责 北岸防洪 的供货。\n\n请 青禾集团 核对 北岸防洪 验收清单。' };
  const partner = { ...client, description: '北岸防洪 供货' };
  expect(trial({ doc, scopes: [partner] })).toEqual([]);
  expect(trial({ doc, scopes: [partner, project] })).toHaveLength(1);
  expect(trial({ doc, scopes: [partner, { ...project, status: 'archived' }] })).toEqual([]);
});

it('checks the full body and rejects a disqualifying later statement outside the replay prefix', async () => {
  const db = {
    async query(sql: string, params?: unknown[]) {
      expect(sql).toContain('workspace_id=$1');
      expect(sql).toContain('is_deleted IS NOT TRUE');
      expect(sql).toContain('is_hidden IS NOT TRUE');
      expect(sql).toContain("metadata->>'titleSource'='summary'");
      expect(params).toEqual(['one', ['m']]);
      return {
        rows: [
          {
            id: 'm',
            original: title,
            content: text + '\n\n' + '前文'.repeat(9000) + '\n\n青禾集团 不参与本次项目。',
          },
        ],
      };
    },
  };
  expect(await readOriginalClients(db, [], [meeting], [client], [source], policy)).toEqual([]);
});
it('handles a withdrawn original, a stale heading and a full-body match independently', async () => {
  const lookup = (rows: unknown[]) =>
    readOriginalClients({ query: async () => ({ rows }) }, [], [meeting], [client], [source], policy);
  expect(await lookup([])).toEqual([]);
  expect(await lookup([{ id: 'm', original: '其他名称', content: text }])).toEqual([]);
  expect(await lookup([{ id: 'm', original: title, content: text }])).toEqual(trial());
});
it('compares both cohorts with one delayed feedback read and no change to the first pass', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('transaction_read_only')) return { rows: [{ safe: true }] };
    if (sql.includes('SELECT v.id::text AS id,v.title'))
      return {
        rows: [
          {
            id: 'm',
            ingested_at: '2026-12-18T00:00:00.000000Z',
            title: meeting.title,
            text,
            date: '2026-12-18',
            names: [],
          },
        ],
      };
    if (sql.includes("s.metadata->>'commissionKey'"))
      return { rows: [{ ...client, createdAt: '2026-12-01T00:00:00.000000Z', aliases: [] }] };
    if (sql.includes('WITH runs AS (') && sql.includes('AS "runId"'))
      return { rows: [{ ...source, at: '2026-12-18T02:00:00.000000Z', first: true, snapshot: null }] };
    if (sql.includes("metadata->>'titleSource'='summary'"))
      return { rows: [{ id: 'm', content: text, original: title }] };
    if (sql.includes('from mn_scope_suggestions where workspace_id='))
      return { rows: [{ meeting_id: 'm', scope_id: 's' }] };
    return { rows: [] };
  });
  const run = (mode: 'original-clients' | 'feedback-free') =>
    auditBusiness(
      { query } as any,
      'one',
      [],
      true,
      undefined,
      false,
      false,
      false,
      false,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      mode,
    );
  const r = await run('original-clients');
  const calls = query.mock.calls.map(([sql]) => sql);
  const feedback = calls.filter((s) => s.includes('from mn_scope_suggestions where workspace_id='));
  expect(feedback).toHaveLength(1);
  expect(calls.findIndex((s) => s.includes("metadata->>'titleSource'='summary'"))).toBeGreaterThan(-1);
  expect(calls.indexOf(feedback[0])).toBeGreaterThan(
    calls.findIndex((s) => s.includes("metadata->>'titleSource'='summary'")),
  );
  const base = { total: 1, back: { raw: { covered: 0 } } };
  const revised = {
    total: 1,
    back: { raw: { covered: 1 }, rejected: { client: 1 }, afterVeto: { covered: 0 } },
  };
  expect(r).toMatchObject({ current: base, revised, arrivals: base, revisedArrivals: revised });
  expect(JSON.stringify(r)).not.toContain(client.name);
  if (!('current' in r) || !('revised' in r) || !r.current || !r.revised)
    throw Error('missing replay comparison');
  expect(r.current.first).toEqual(r.revised.first);
  const automatic = await run('feedback-free');
  expect(automatic).toMatchObject(revised);
  expect(JSON.stringify(automatic)).not.toContain(client.name);
});

const discussion = [
  '说话人 1 00:00:00\n今天请青禾集团 协调舞台图纸。',
  '说话人 2 00:00:30\n青禾集团 确认之后我们安排运输。',
  '说话人 1 00:01:30\n明天青禾集团 会签收设备。',
].join('\n');
const registered = { name: client.name, owner: client.id, role: 'client', registeredAt: '12' };
function dialogue(
  changes: {
    text?: string;
    reservation?: Partial<typeof registered> & { alias?: boolean };
    extra?: Args[2];
    src?: Partial<Args[3][number]>;
    deny?: string[];
    current?: string;
  } = {},
  first = true,
) {
  return completeOriginalClients(
    [],
    [{ ...meeting, text: changes.text ?? discussion, title: changes.current ?? meeting.title }],
    [{ ...client, description: null }, ...(changes.extra ?? [])],
    [{ ...source, first: true, ...changes.src }],
    { ...policy, deny: new Set(changes.deny), reservations: [{ ...registered, ...changes.reservation }] },
    first,
  );
}

it('uses the confirmed directory name and independent speakers without a scope description or entity alias', () => {
  expect(dialogue()).toEqual(trial());
  expect(dialogue({}, false)).toEqual(trial());
  expect(dialogue({ src: { first: false } })).toEqual([]);
  expect(dialogue({ src: { last: false } }, false)).toEqual([]);
  expect(dialogue({ current: '备选 青禾集团' })).toEqual(trial());
  expect(dialogue({ current: '备选 青禾集团' }, false)).toEqual([]);
  expect(dialogue({ deny: ['m:s'] })).toEqual([]);
  expect(dialogue({ extra: [{ ...client, id: 'p', parentId: client.id, name: '青禾演出部' }] })).toEqual([]);
});
it('only accepts a dated and unique primary registration predating intake', () => {
  for (const reservation of [
    { registeredAt: '20' },
    { registeredAt: '' },
    { owner: 'other' },
    { role: 'project' },
    { alias: true },
  ])
    expect(dialogue({ reservation })).toEqual([]);
  const rival = { ...client, id: 'c2', name: '青禾集团西区' };
  expect(dialogue({ extra: [rival], text: discussion + '\n青禾集团西区 承接。' })).toEqual([]);
});
it('rejects a single voice, repeated text, hidden statements, title echoes and later withdrawals', () => {
  for (const s of [
    discussion.replace('说话人 2', '说话人 1'),
    discussion.replace('青禾集团 确认之后我们安排运输。', '明天青禾集团 会签收设备。'),
    discussion.replace('青禾集团 确认之后我们安排运输。', '<!--青禾集团 确认之后我们安排运输。-->'),
    discussion.replace('青禾集团 确认之后我们安排运输。', title),
    discussion.replace('协调', '协，调'),
    discussion + '\n\n青禾集团 不合作，取消对接。',
    discussion + '\n\n青禾集团 不参与本次工作。<!--备注-->',
    discussion + '\n\n' + '前文'.repeat(9000) + '。青禾集团 不参与本次活动。',
  ])
    expect(dialogue({ text: s })).toEqual([]);
});

it('replays the original conversation before reading feedback and applies a later veto only to the score', async () => {
  const at = '2026-12-12T03:00:00.000000Z';
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('transaction_read_only')) return { rows: [{ safe: true }] };
    if (sql.includes('SELECT v.id::text AS id,v.title'))
      return {
        rows: [
          {
            id: 'm',
            ingested_at: '2026-12-12T02:00:00.000000Z',
            title: meeting.title,
            text: discussion,
            date: '2026-12-12',
            names: [],
          },
        ],
      };
    if (sql.includes("s.metadata->>'commissionKey'"))
      return {
        rows: [{ ...client, description: null, createdAt: '2026-12-01T00:00:00.000000Z', aliases: [] }],
      };
    if (sql.includes('WITH entries AS ('))
      return { rows: [{ ...registered, registeredAt: '2026-12-02T00:00:00.000000Z' }] };
    if (sql.includes('SELECT DISTINCT ON (a.id) a.id,')) return { rows: [{ id: 'm', at }] };
    if (sql.includes('WITH runs AS (') && sql.includes('AS "runId"'))
      return { rows: [{ ...source, at, first: true, snapshot: null }] };
    if (sql.includes("metadata->>'titleSource'='summary'"))
      return { rows: [{ id: 'm', original: title, content: discussion }] };
    if (sql.includes('from mn_scope_suggestions where workspace_id='))
      return { rows: [{ meeting_id: 'm', scope_id: 's' }] };
    return { rows: [] };
  });
  const r = await auditBusiness(
    { query } as any,
    'one',
    [],
    true,
    undefined,
    false,
    false,
    false,
    false,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    'feedback-free',
  );
  const expected = { raw: { covered: 1 }, rejected: { client: 1 }, afterVeto: { covered: 0 } };
  expect(r).toMatchObject({ first: expected, back: expected });
});

it('uses the actual voice on each statement and requires three independent anchors in mixed recordings', () => {
  const lines = [
    '🟢 说话人1 [00:00:01] 今天请青禾集团 协调舞台图纸。',
    '🟣 说话人2 [00:00:02] 明天要下雨。',
    '🟣 说话人2 [00:00:03] 青禾集团 确认之后我们安排运输。',
    '🟢 说话人1 [00:00:04] 今天在会上讨论。',
    '🟢 说话人1 [00:00:05] 明天青禾集团 会签收设备。',
    '🟣 说话人2 [00:00:06] 软件测试也完成了。',
  ];
  const transcript = (rows: string[]) =>
    [
      'Get达人',
      '📑 智能总结',
      '青禾集团 启动合作。',
      '原文',
      rows.slice(0, 2).join('\n'),
      rows.slice(2, 4).join('\n'),
      rows.slice(4).join('\n'),
    ].join('\n\n');
  const text = transcript(lines);
  expect(dialogue({ text })).toEqual(trial());
  expect(dialogue({ text }, false)).toEqual(trial());
  expect(dialogue({ text: transcript([lines.join('\n')]) })).toEqual([]);
  expect(dialogue({ text: transcript(lines.slice(0, 4)) })).toEqual([]);
  expect(dialogue({ text: text.replace('说话人2 [00:00:03]', '说话人1 [00:00:03]') })).toEqual([]);
  expect(dialogue({ text: text.replace('协调舞台', '说明舞台') })).toEqual([]);
  expect(dialogue({ text: text.replace('青禾集团 确认', '青禾集团 不参与，确认') })).toEqual([]);
});
