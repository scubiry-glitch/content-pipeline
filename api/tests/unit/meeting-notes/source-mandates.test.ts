import { it, expect, vi } from 'vitest';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { readProjectFacts } from '../../../src/modules/meeting-notes/scope/projectFacts.js';
import { sourceMandates } from '../../../src/modules/meeting-notes/scope/sourceMandates.js';
const org: BusinessScope = { id: 'org', name: '云帆实业', kind: 'client', status: 'active' };
const other = { ...org, name: '雪峰公司', id: 'other' };
const project = { ...org, id: 'p', kind: 'project' as const, name: '海岛工程' };
const node = (key: string, kind: string, text: string) => ({ key, kind, text, sourceText: text });
const decision = node('d', 'mn.decision', '与云帆实业共同验收北区仓库冷柜');
const question = node('q', 'mn.question', '云帆实业的北区仓库冷柜如何验收');
function meeting(id = 'a', when = '01', name = org.name) {
  const replace = (s: string) => s.replaceAll(org.name, name);
  return {
    workspace: 'w',
    id,
    when,
    title: replace('云帆实业仓库整改'),
    goals: [],
    links: new Set<string>(),
    family: id,
    text: replace(id + '今天同云帆实业讨论北区仓库冷柜验收。云帆实业周三将提供仓库冷柜验收单。'),
    nodes: [decision, question].map((t) => node(t.key + id, t.kind, replace(t.text))),
  };
}
type Input = BusinessMeeting & { workspace: string };
const a = meeting(),
  b = meeting('b', '02');
const run = (
  docs: Input[] = [a],
  catalog = [org],
  first = true,
  deny: string[] = [],
  ranks = new Map<string, string>(),
  protectedNames: string[] = [],
) => sourceMandates('w', docs, catalog, new Set(deny), protectedNames, ranks, first);
it('projects only the direct action, never a rationale or a scope ID, for current legacy rows', async () => {
  const query = vi.fn(async (sql: string, args: unknown[]) => {
    expect(args).toEqual(['w', ['a']]);
    expect(sql).toContain('workspace_id=$1');
    if (sql.includes('mn_relations')) return { rows: [] };
    expect(sql).toContain('superseded_by_id IS NULL');
    expect(sql).toContain('summaryConflict');
    expect(sql).toContain('summary_conflict');
    expect(sql).not.toContain('scope_id');
    expect(sql).toContain('AS statement');
    return {
      rows: [
        {
          id: 'a',
          kind: 'mn.decision',
          node: 'd',
          source: 'manual_import',
          body: '完成验收。示例',
          statement: '完成验收',
        },
        {
          id: 'a',
          kind: 'mn.question',
          node: 'q',
          source: 'llm_extracted',
          body: '谁负责',
          statement: '谁负责',
        },
        { id: 'a', kind: 'mn.commitment', node: 'c', source: 'staged', body: '旧稿', statement: null },
      ],
    };
  });
  const facts = await readProjectFacts({ query }, 'w', ['a']);
  expect(facts.get('a')!.nodes.map((t) => t.sourceText)).toEqual(['完成验收', '谁负责', undefined]);
});
it('recovers an organization from original business clauses, retaining references but no text', () => {
  const links = run();
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({
    meeting: 'a',
    scope: 'org',
    nodes: expect.arrayContaining(['da']),
    clauses: expect.arrayContaining([0]),
  });
  expect(JSON.stringify(links)).not.toContain('仓库');
});
it('does not turn a repeated open question into a decision or a second witness', () => {
  const only = { ...b, nodes: [b.nodes[1], { ...b.nodes[1], key: 'q2' }] };
  expect(run([only])).toEqual([]);
  expect(run([a, only]).find((t) => t.meeting === 'b')).toMatchObject({ prior: 'a', scope: 'org' });
  expect(run([a, only], [org], true, ['a:org'])).toEqual([]);
});
it('keeps arrival strictly causal and excludes other versions and foreign material', () => {
  const query = { ...a, nodes: [a.nodes[1]] };
  expect(run([query, b]).some((t) => t.meeting === 'a')).toBe(false);
  expect(run([query, b], [org], false).some((t) => t.meeting === 'a')).toBe(true);
  for (const doc of [
    { ...b, family: 'a' },
    { ...b, workspace: 'foreign' },
    { ...b, text: a.text },
  ])
    expect(run([query, doc], [org], false).some((t) => t.meeting === 'a')).toBe(false);
  expect(run([query, { ...b, when: '01' }]).some((t) => t.meeting === 'a')).toBe(false);
});
it('requires matching concrete work in the named source and excludes examples, copied headers and unrelated questions', () => {
  for (const text of [
    a.title,
    '云帆实业汇报。另一家公司负责北区仓库冷柜验收。云帆实业参会。',
    '举例' + a.text.split('。')[0] + '。仅供参考，云帆实业验收北区仓库冷柜。',
    a.text + '云帆实业不参与。',
  ])
    expect(run([{ ...a, text }])).toEqual([]);
  expect(run([{ ...a, nodes: a.nodes.map((t) => ({ ...t, sourceText: undefined })) }])).toEqual([]);
  const unrelated = meeting('u', '02');
  expect(
    run([
      a,
      {
        ...unrelated,
        text: '云帆实业进行消防设备维修。云帆实业提交消防设备维修结果。',
        nodes: [node('u', 'mn.question', '云帆实业的消防设备维修如何结算')],
      },
    ]).some((t) => t.meeting === 'u'),
  ).toBe(false);
});
it('vetoes collisions, disabled or protected names, nested names and explicit exclusions', () => {
  for (const catalog of [
    [{ ...org, status: 'archived' }],
    [org, { ...other, aliases: [org.name] }],
    [
      { ...org, name: '云帆' },
      { ...other, name: org.name, status: 'archived' },
    ],
  ])
    expect(run([a], catalog)).toEqual([]);
  expect(run([a], [org], true, ['a:org'])).toEqual([]);
  expect(run([a], [org], true, [], new Map(), [org.name])).toEqual([]);
});
it('requires a unique project goal, an action and the same semantic first choice', () => {
  const p = meeting('a', '01', project.name);
  expect(run([p], [project])).toEqual([]);
  const top = new Map([['a', 'p']]);
  expect(run([p], [project], true, [], top)).toMatchObject([{ scope: 'p' }]);
  expect(run([{ ...p, nodes: [p.nodes[1]] }], [project], true, [], top)).toEqual([]);
  expect(
    run([{ ...p, goals: ['雪峰公司周会'] }], [project, { ...other, kind: 'project' }], true, [], top),
  ).toEqual([]);
});
it('does not break a tie between independent competing work subjects with ID or catalog order', () => {
  const otherMeeting = meeting('x', '01', other.name);
  const mixed = {
    ...a,
    title: a.title + otherMeeting.title,
    text: a.text + otherMeeting.text,
    nodes: [...a.nodes, ...otherMeeting.nodes],
  };
  for (const catalog of [
    [org, other],
    [other, org],
  ])
    expect(run([mixed], catalog)).toEqual([]);
});
it('ties an unnamed task to the organization using a grounded question and the same work in the source', () => {
  const task = node('t', 'mn.commitment', '安排北区仓库冷柜验收');
  const input = { ...a, nodes: [task, a.nodes[1]] };
  expect(run([input])).toMatchObject([{ scope: org.id, nodes: expect.arrayContaining(['t', 'qa']) }]);
  for (const text of ['西山集团提交采购计划', '雪峰公司安排北区仓库冷柜验收'])
    expect(run([{ ...input, nodes: [node('x', 'mn.commitment', text), a.nodes[1]] }], [org, other])).toEqual(
      [],
    );
});
it('accepts a legacy decision narrative as focus only if the actual work has original evidence', () => {
  const input = {
    ...a,
    title: '复盘',
    nodes: [a.nodes[0]],
    decisionSummary: '已决定与云帆实业开展北区仓库冷柜验收',
  };
  expect(run([input])).toHaveLength(1);
  expect(run([{ ...input, nodes: [] }])).toEqual([]);
  expect(run([{ ...input, decisionSummary: '提到云帆实业的产品' }])).toEqual([]);
  expect(run([{ ...input, text: '与云帆实业见面。向云帆实业发送报表。' }])).toEqual([]);
});
it('checks every distinct question, not whichever node has the first key', () => {
  const earlier = node('0', 'mn.question', '云帆实业消防设备维修延期多久');
  const query = { ...b, text: b.text + '云帆实业消防设备维修时间变化。', nodes: [earlier, b.nodes[1]] };
  const link = run([query, a]).find((t) => t.meeting === 'b');
  expect(link).toMatchObject({ prior: 'a', nodes: ['qb'] });
});
it('does not use inferred actions as direct proof for the next meeting', () => {
  const source = { ...a, nodes: [node('t', 'mn.commitment', '落实北区仓库冷柜验收'), a.nodes[1]] };
  const target = { ...b, nodes: [b.nodes[1]] };
  expect(run([source, target]).map((t) => t.meeting)).toEqual(['a']);
});
it('does not transfer another organization’s assignment across a clause with both names', () => {
  const mixed = { ...a, text: '云帆实业参会，雪峰公司负责北区仓库冷柜验收。云帆实业仅派员旁听。' };
  expect(run([mixed], [org, other])).toEqual([]);
});
it('does not infer ownership from an agenda mention or short name when the full project is missing from the title', () => {
  const doc = meeting('a', '01', project.name);
  const rank = new Map([['a', 'p']]);
  for (const title of ['方案研讨', '海岛合作', '海岛工程咨询公司例会']) {
    const client = { ...other, name: '海岛工程咨询公司' };
    expect(
      run(
        [{ ...doc, title, goals: [project.name + '北区冷柜验收'] }],
        [{ ...project, aliases: ['海岛'] }, client],
        true,
        [],
        rank,
      ),
    ).toEqual([]);
  }
});
