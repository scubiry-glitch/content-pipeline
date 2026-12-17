import { it, expect, vi } from 'vitest';
import { readProjectFacts } from '../../../src/modules/meeting-notes/scope/projectFacts.js';
import { anchoredParties } from '../../../src/modules/meeting-notes/scope/anchoredParties.js';
import type {
  BusinessScope,
  BusinessMeeting,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
import type { SubjectClaim } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
const org: BusinessScope = { id: 's', name: '曙光科技', kind: 'client', status: 'active' };
const peer = { ...org, id: 'r', name: '西山集团' };
const quote = '周三给曙光科技交付仓库冷柜';
function meeting(id = 'a', when = '01', name = '曙光科技'): BusinessMeeting {
  const raw = quote.replace('曙光科技', name);
  return {
    id,
    when,
    family: id,
    title: '工作安排',
    text: id + raw + '。',
    goals: [name + '冷柜验收'],
    nodes: [
      { kind: 'mn.commitment', key: 'c' + id, text: '向' + name + '交付仓库冷柜', actor: 'p', quote: raw },
    ],
    links: new Set(),
  };
}
const a = meeting(),
  b = meeting('b', '02');
const claim: SubjectClaim = {
  workspaceId: 'w',
  kind: 'client',
  name: org.name,
  meetingId: 'a',
  sourceId: 'fact',
  entityId: 'entity',
};
function plan(
  docs = [a],
  opts: {
    catalog?: BusinessScope[];
    claims?: SubjectClaim[];
    deny?: string[];
    reserved?: string[];
    protectedNames?: string[];
    first?: boolean;
  } = {},
) {
  return anchoredParties(
    'w',
    docs,
    opts.catalog ?? [org],
    new Set(opts.deny),
    opts.claims ?? [],
    opts.reserved ?? [],
    opts.protectedNames ?? [],
    opts.first ?? true,
  );
}
it('reads original staged quotes only and checks for summary conflicts', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('mn_relations')) return { rows: [] };
    expect(sql).toContain("metadata->>'quote'");
    expect(sql).toContain('evidence_refs');
    expect(sql).toContain('summaryConflict');
    expect(sql).toContain('summary_conflict');
    expect(sql).toContain('workspace_id=$1');
    return {
      rows: ['staged', 'manual_import'].map((source, i) => ({
        source,
        id: 'a',
        node: String(i),
        body: '行动',
        kind: 'mn.commitment',
        quote,
      })),
    };
  });
  const nodes = (await readProjectFacts({ query }, 'w', ['a'])).get('a')!.nodes;
  expect(nodes.map((n) => n.quote)).toEqual([quote, undefined]);
});
it('links the named party to the quoted action, preserving responsible person and source without copying text', () => {
  const { links } = plan();
  expect(links).toMatchObject([{ meeting: 'a', scope: 's', nodes: ['ca'], evidence: ['a'], actor: 'p' }]);
  expect(JSON.stringify(links)).not.toContain(quote);
});
it('does not infer a role from an unrelated quote, comparator, name alone or unsupported work', () => {
  for (const target of [
    { ...a, text: '别的会议' },
    { ...a, nodes: [{ ...a.nodes[0], quote: undefined }] },
    { ...a, nodes: [{ ...a.nodes[0], text: '向曙光科技提供印刷品' }] },
    { ...a, text: '例如' + quote, nodes: [{ ...a.nodes[0], quote: '例如' + quote }] },
    {
      ...a,
      text: '曙光科技仅供参考。交付仓库冷柜',
      nodes: [{ ...a.nodes[0], quote: '曙光科技仅供参考。交付仓库冷柜' }],
    },
    { ...a, text: '参考曙光科技的仓库冷柜', nodes: [{ ...a.nodes[0], quote: '参考曙光科技的仓库冷柜' }] },
  ])
    expect(plan([target]).links).toEqual([]);
});
it('blocks excluded parties, namesakes, inactive groups, project names and nested abbreviations', () => {
  for (const catalog of [
    [{ ...org, status: 'archived' }],
    [org, { ...peer, aliases: [org.name] }],
    [{ ...org, kind: 'project' as const }],
    [{ ...org, name: '曙光' }, org].map((t, i) => ({
      ...t,
      id: String(i),
      kind: i === 1 ? ('project' as const) : ('client' as const),
    })),
  ])
    expect(plan([a], { catalog }).links).toEqual([]);
  expect(plan([a], { deny: ['a:s'] }).links).toEqual([]);
  expect(plan([a], { protectedNames: [org.name] }).links).toEqual([]);
});
it('requires independent prior evidence to recover an omitted name in the commitment', () => {
  const target = { ...b, nodes: [{ ...b.nodes[0], text: '交付仓库冷柜' }] };
  expect(plan([target]).links).toEqual([]);
  expect(plan([a, target]).links.find((t) => t.meeting === 'b')).toMatchObject({ evidence: ['a', 'b'] });
  for (const other of [
    { ...a, when: '02' },
    { ...a, when: '03' },
    { ...a, family: 'b' },
    { ...a, text: target.text },
  ])
    expect(plan([other, target]).links.some((t) => t.meeting === 'b')).toBe(false);
  expect(plan([a, target], { deny: ['a:s'] }).links).toEqual([]);
});
it('builds groups only from an independent pair with visible type evidence and no catalog collisions', () => {
  const opts = { catalog: [], claims: [claim] };
  expect(plan([a], opts).groups).toEqual([]);
  expect(plan([b, a], opts).groups).toMatchObject([
    { meeting: 'b', kind: 'client', sourceId: 'fact', evidence: ['a', 'b'] },
  ]);
  expect(plan([b, a], { ...opts, first: false }).groups).toHaveLength(2);
  for (const claims of [
    [{ ...claim, workspaceId: 'z' }],
    [{ ...claim, meetingId: 'x' }],
    [claim, { ...claim, entityId: 'other' }],
    [claim, { ...claim, kind: 'project' as const }],
  ])
    expect(plan([a, b], { catalog: [], claims }).groups).toEqual([]);
  expect(plan([a, b], { ...opts, reserved: [org.name] }).groups).toEqual([]);
});
it('does not use an identity learned in the future and refuses an explicit identity clash', () => {
  const c = meeting('c', '03');
  const claims = [{ ...claim, meetingId: 'c' }];
  expect(plan([a, b, c], { catalog: [], claims }).groups.map((t) => t.meeting)).toEqual(['c']);
  expect(plan([a, b], { claims: [claim], catalog: [{ ...org, entityId: 'different' }] }).links).toEqual([]);
});
it('keeps evidence specific to the role in each action, including opposing parties', () => {
  const other = meeting('b', '02', peer.name);
  const combined = {
    ...a,
    text: a.text + other.text,
    nodes: [...a.nodes, ...other.nodes],
    goals: [...a.goals, ...other.goals],
  };
  const result = plan([combined], { catalog: [org, peer] });
  expect(result.links).toHaveLength(2);
  expect(result.links.map((l) => l.nodes[0]).sort()).toEqual(['ca', 'cb']);
});
it('keeps comparisons local but respects explicit meeting-wide withdrawal even if the quote omits it', () => {
  expect(plan([{ ...a, text: '参考曙光科技的旧样品。' + a.text }]).links).toHaveLength(1);
  for (const text of [a.text + '不再合作，曙光科技不参与。', '无需' + quote, '本次只举例，' + quote])
    expect(plan([{ ...a, text }]).links).toEqual([]);
});
it('requires another grounded action when the organization is absent from the goal', () => {
  const base = { ...a, goals: [] };
  expect(plan([base]).links).toEqual([]);
  const other = {
    ...a.nodes[0],
    kind: 'mn.decision',
    text: '决定向曙光科技交付签收清单',
    key: 'second',
    quote: '请给曙光科技交付签收清单',
  };
  expect(plan([{ ...base, text: a.text + other.quote, nodes: [...base.nodes, other] }]).links).toHaveLength(
    1,
  );
  expect(plan([{ ...base, nodes: [...a.nodes, { ...a.nodes[0], key: 'dup' }] }]).links).toEqual([]);
});
it('does not infer the intended party from the work of a competing institution on the same action', () => {
  const action = { ...a.nodes[0], text: '西山集团负责仓库冷柜安装' };
  expect(
    plan([{ ...a, nodes: [action] }, b], { catalog: [org, peer], first: false }).links.some(
      (t) => t.meeting === 'a',
    ),
  ).toBe(false);
});
it('distinguishes a decision about a company from an assignment linked to that decision', () => {
  const d = { ...a.nodes[0], key: 'd', kind: 'mn.decision', actor: undefined };
  const base = { ...a, nodes: [d] };
  expect(plan([base]).links).toEqual([]);
  const task = {
    ...a.nodes[0],
    text: '周三交付仓库冷柜',
    key: 'c',
    quote: '周三交付仓库冷柜',
    decision: 'd',
  };
  const target = { ...base, nodes: [d, task], text: base.text + task.quote };
  expect(plan([target]).links).toMatchObject([{ nodes: ['d', 'c'], actor: 'p' }]);
  for (const replaced of [
    { ...task, actor: undefined },
    { ...task, decision: 'other' },
    { ...task, quote: '另一个物品' },
    { ...task, text: '提交审计报表' },
  ])
    expect(plan([{ ...target, nodes: [d, replaced] }]).links).toEqual([]);
});
it('recovers a unique party when two different source statements confirm a focused execution without an exact Stage quote', () => {
  const m = {
    ...a,
    text: '曙光科技等待仓库冷柜交付。周三给曙光科技交付仓库冷柜。',
    nodes: [{ ...a.nodes[0], quote: undefined, originalAction: true }],
  };
  expect(plan([m]).links).toMatchObject([{ scope: 's', meeting: 'a', nodes: ['ca'] }]);
  for (const sample of [
    { ...m, text: quote },
    { ...m, text: quote + '。' + quote },
    { ...m, goals: [] },
    { ...m, text: '例如向曙光科技交付仓库冷柜。参考曙光科技仓库冷柜。' },
    {
      ...m,
      goals: [...m.goals, '与西山集团交付'],
      nodes: [...m.nodes, { ...m.nodes[0], key: 'c2', text: '西山集团参与交付' }],
    },
  ])
    expect(plan([sample], { catalog: [org, peer] }).links).toEqual([]);
  expect(plan([m], { deny: ['a:s'] }).links).toEqual([]);
});
it('matches new evidence by meeting and scope after the merger copies choices', async () => {
  const { mergeWork, addedEvidence } = await import('../../../scripts/knowledge/meeting-work.js');
  const links = [
    { meeting: 'a', scope: 's', nodes: ['old'] },
    { meeting: 'b', scope: 's', nodes: ['new'] },
  ];
  const merged = mergeWork(links.slice(0, 1), links, [org]);
  expect(addedEvidence(links, merged.slice(1))).toEqual([links[1]]);
});
