import { expect, it } from 'vitest';
import { loadRoutingInputs } from '../../../src/modules/content-library/storylines/routingInputs.js';
import {
  planSubjectRoutes,
  routeLineInput,
} from '../../../src/modules/content-library/storylines/ruleRouting.js';
import { subjectIndex } from '../../../src/kernel/registry/identity.js';
import { ownerIds, uniqueOwners } from '../../../src/modules/content-library/storylines/subjectRouting.js';

const graph = [
  { id: 'a', name: '青禾集团', alias: '青禾' },
  { id: 'a', name: '青禾集团', alias: '旧青禾' },
  { id: 'b', name: '乙公司', alias: '乙方公司' },
  { id: 'b', name: '乙公司', alias: '共用名' },
  { id: 'a', name: '青禾集团', alias: '共用名' },
];
const rule = {
  external_id: 'alpha',
  topic_id: 'topic',
  label: '回款跟进',
  subject_id: 'a',
  subject: '青禾集团',
  data: {
    subjectsAny: ['青禾', '乙方公司', '渠道专项', '共用名'],
    matchAny: ['回款'],
    excludeAny: ['取消'],
    priority: 10,
    signal: 'high',
  },
};
const titles = ['旧青禾回款', '乙公司回款', '渠道专项回款', '共用名回款', '渠道专项取消回款', '乙方公司签约'];
async function snapshot(config = [rule], legacy = false) {
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      expect(params?.[0]).toBe('ws');
      if (sql.includes('FROM content_dashboard_config')) return { rows: config };
      if (sql.includes('kernel_registry_aliases')) return { rows: graph };
      if (sql.includes('FROM workspaces')) return { rows: [{ enabled: false, legacy_subjects: legacy }] };
      if (sql.includes('FROM v_question_ledger'))
        return { rows: titles.map((title, i) => ({ title, id: String(i), at: null })) };
      throw Error(sql);
    },
  };
  return loadRoutingInputs(db as never, 'ws', null, ['meeting_question']);
}

it('移除整条配置前后，候选的身份完全一致，未登记提示词和冲突称呼都不能产生身份', async () => {
  const { candidates, rules } = await snapshot();
  expect(candidates.map((n) => n.subjects)).toEqual((await snapshot([])).candidates.map((n) => n.subjects));
  expect(candidates.map((n) => n.subjects)).toEqual([['青禾集团'], ['乙公司'], [], [], [], ['乙公司']]);
  expect(candidates[3].identity?.conflicts).toBe(1);
  expect(rules[0].bindings?.map((b) => b.kind)).toEqual(['owner', 'related', 'hint', 'ambiguous']);
});

it('规则按已确认 ID 或本规则提示命中，保留排除与旧线键，事件仅记录实际命中路径', async () => {
  const { rules, candidates } = await snapshot();
  const plan = planSubjectRoutes(rules, candidates);
  const line = plan.changed[0].lines[0];
  expect(line.nodes.map((n) => n.id)).toEqual(['0', '1', '2']);
  expect(routeLineInput(line).extraMembers?.map((m) => m.event.routing)).toEqual([
    { version: 2, via: 'owner', subjectId: 'a', match: 'pattern' },
    { version: 2, via: 'related', subjectId: 'b', match: 'pattern' },
    { version: 2, via: 'hint', review: true, match: 'pattern' },
  ]);
  const prev = new Map(plan.changed.map((c) => [c.subjectId, c.hash]));
  expect(planSubjectRoutes(rules, [...candidates].reverse(), prev).skipped).toEqual(['a']);
  expect(
    planSubjectRoutes(rules, [{ ...candidates[0], subjects: ['伪造名称'] }]).changed[0].lines,
  ).toHaveLength(1);
  expect(
    planSubjectRoutes(rules, [{ ...candidates[2], projectConflict: true }]).changed[0].lines,
  ).toHaveLength(0);
});

it('同名目录不按顺序覆盖，带身份的聚合不再回查名字', async () => {
  const { candidates } = await snapshot();
  const byName = uniqueOwners([
    { id: 'a', name: '同名' },
    { id: 'b', name: '同名' },
  ]);
  expect(byName.has('同名')).toBe(false);
  expect(ownerIds(candidates[0], new Map([['青禾集团', 'b']]))).toEqual(['a']);
  expect(ownerIds({ ...candidates[3], subjects: ['乙公司'] }, new Map([['乙公司', 'b']]))).toEqual([]);
});

it('按工作区隔离，已登记和推断有歧义时均不提升，同一身份重复出现只计一次', () => {
  const index = subjectIndex('ws', [
    { workspaceId: 'ws', id: 'a', name: '青禾集团', aliases: ['青禾', '青禾集团'], origin: 'registry' },
    { workspaceId: 'ws', id: 'subject:q', name: '青禾科技', aliases: ['青禾'], origin: 'inferred' },
    { workspaceId: 'other', id: 'z', name: '青禾集团', aliases: ['外部'], origin: 'registry' },
  ]);
  expect(index.scan([], '青禾集团、青禾集团、外部').refs.map((r) => r.id)).toEqual(['a']);
  expect(index.scan(['青禾'], '')).toMatchObject({ refs: [], conflicts: 1 });
  expect(index.scan([], '青禾科技').refs[0]).toMatchObject({ origin: 'inferred', resolution: 'candidate' });
});

it('四组对照固定同一批来源，对照旧识别和新识别，关规则不影响识别和已固定的历史', async () => {
  const { mergeStoryline } = await import('../../../src/modules/content-library/storylines/engine.js');
  const beta = {
    ...rule,
    external_id: 'beta',
    subject_id: 'b',
    subject: '乙公司',
    data: { ...rule.data, subjectsAny: ['乙公司'], priority: 5 },
  };
  const { rules, candidates } = await snapshot([rule, beta]);
  const { rules: oldRules, candidates: oldNodes } = await snapshot([rule, beta], true);
  expect(oldNodes[2].subjects).toEqual(['渠道专项']);
  expect(oldRules[0].bindings).toBeUndefined();
  const previous = mergeStoryline(null, routeLineInput({ route: oldRules[0], nodes: [oldNodes[0]] }));
  previous.members[0].pinned = true;
  // Independent fixture labels. No attribution reference for 渠道专项.
  const truth = ['alpha', 'alpha', null, '', '', ''];
  for (const [rs, nodes, count] of [
    [oldRules, oldNodes, 5],
    [rules, candidates, 3],
  ] as const) {
    const freeze = JSON.stringify(nodes);
    for (const disabled of [false, true]) {
      const lines = planSubjectRoutes(
        rs.filter((r) => !disabled || r.id !== 'alpha'),
        nodes,
      ).changed.flatMap((s) => s.lines);
      const assigned = lines.flatMap((l) => l.nodes.map((n) => [n.id, l.route.id])).sort();
      expect(nodes.filter((n) => n.subjects.length)).toHaveLength(count);
      expect(assigned).toEqual(
        disabled
          ? [['1', 'beta']]
          : [
              ['0', 'alpha'],
              ['1', 'alpha'],
              ['2', 'alpha'],
            ],
      );
      expect(assigned.filter(([i, r]) => truth[+i] !== null && truth[+i] !== r)).toHaveLength(
        disabled ? 1 : 0,
      );
      expect(assigned.filter(([i]) => truth[+i] === null)).toHaveLength(disabled ? 0 : 1);
      const line = lines.find((l) => l.route.id === 'alpha');
      const retained = line ? mergeStoryline(previous, routeLineInput(line)) : previous;
      expect(retained.members.find((m) => m.sourceId === '0')).toEqual(previous.members[0]);
      expect(retained.members.find((m) => m.sourceId === '0')?.event.routing).toBeUndefined();
      expect(JSON.stringify(nodes)).toBe(freeze);
    }
  }
});

it('仅推断的画像不能凭标题等同于已确认的主体，无权把它提升到规则归属', async () => {
  const { rules, candidates } = await snapshot();
  const { candidateResolver } = await import(
    '../../../src/modules/content-library/storylines/subjectRouting.js'
  );
  const scan = candidateResolver(
    'ws',
    [{ id: 'subject:test', name: '青禾集团', aliases: [], origin: 'inferred', workspaceId: 'ws' }],
    rules,
  );
  const node = { ...candidates[0], ...scan([], '青禾集团回款') };
  expect(planSubjectRoutes(rules, [node]).changed[0].lines).toHaveLength(0);
});

it('规则命中原因区分议题别名与主干，提示词不会绕开议题和保留规则', async () => {
  const { rules, candidates } = await snapshot();
  const primary = { ...rules[0], matchAny: [], continuous: true, aliases: ['回款时间'] };
  const base = { ...primary, id: 'base', backbone: true, backboneMatchAny: ['时间'] };
  const reserved = { ...primary, id: 'reserved', reserved: true };
  const routed = planSubjectRoutes(
    [primary, base, reserved],
    [{ ...candidates[2], title: '渠道专项回款时间' }],
  );
  expect(routed.changed[0].lines.map((l) => routeLineInput(l).extraMembers?.[0].event.routing)).toEqual([
    { version: 2, via: 'hint', review: true, match: 'topic' },
    { version: 2, via: 'hint', review: true, match: 'backbone' },
  ]);
});

it('重新命中同一历史成员不补写之前没有记录的理由，新成员保留当前版本', async () => {
  const { mergeStoryline } = await import('../../../src/modules/content-library/storylines/engine.js');
  const { rules, candidates } = await snapshot();
  const current = planSubjectRoutes(rules, candidates).changed[0].lines[0];
  const old = mergeStoryline(
    null,
    routeLineInput({ route: { ...rules[0], bindings: undefined }, nodes: [candidates[0]] }),
  );
  const merged = mergeStoryline(old, routeLineInput(current));
  expect(merged.members.find((m) => m.sourceId === '0')?.event.routing).toBeUndefined();
  expect(merged.members.find((m) => m.sourceId === '1')?.event.routing).toMatchObject({
    version: 2,
    via: 'related',
  });
});

it('项目通过明确的跨来源映射关联图谱，已改名的项目仍可查，同一范围内的无关人物不参与', async () => {
  const { candidateResolver } = await import(
    '../../../src/modules/content-library/storylines/subjectRouting.js'
  );
  const scan = candidateResolver(
    'ws',
    [
      {
        id: 'a',
        name: '甲项目',
        origin: 'registry',
        workspaceId: 'ws',
        aliases: [],
        sourceKeys: ['scope:project:old'],
      },
      {
        id: 'b',
        name: '张三',
        origin: 'registry',
        workspaceId: 'ws',
        aliases: [],
        sourceKeys: ['roster:person:old'],
      },
    ],
    [],
  );
  expect(scan([], '回款', 'old').identity.refs.map((r) => r.id)).toEqual(['a']);
  expect(scan([], '回款', 'unknown').identity.refs).toEqual([]);
  expect(scan([], '回款', 'pending:old').identity.refs).toEqual([]);
});

it('按工作区解析归线前成员的旧 ID，撤销合并后使用原 ID，不覆盖旧事件', async () => {
  const { loadRoutingRules } = await import(
    '../../../src/modules/content-library/storylines/routingInputs.js'
  );
  const read = (merged: boolean) =>
    loadRoutingRules(
      {
        query: async (sql) => ({
          rows: sql.includes('FROM content_dashboard_config')
            ? []
            : [{ name: '青禾集团', alias: '历史集团', origin: 'prior', id: merged ? 'a' : 'prior' }],
        }),
      },
      'ws',
    );
  expect((await read(true)).subjectOrigins.get('prior')).toBe('a');
  expect((await read(false)).subjectOrigins.get('prior')).toBe('prior');
});
