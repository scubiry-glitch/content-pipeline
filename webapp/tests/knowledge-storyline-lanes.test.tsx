import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { LaneDimensionSwitch, StorylineLineLanes, buildLayout } from '../src/apps/knowledge/StorylineLineLanes';
import type { StorylineMemberItem } from '../src/apps/knowledge/storylinesModel';

// 服务端只返回项目 / 相关方两类分组，且顺序固定：项目在前，相关方按名称在后
const members: StorylineMemberItem[] = [
  {
    kind: 'meeting_question',
    id: 'q1',
    title: '问题一',
    at: '2026-01-05T00:00:00.000Z',
    scopeIds: ['s-b', 's-a'],
    scopeNames: ['保租房', '南京城市更新'],
    scopeKinds: ['project', 'client'],
  },
  {
    kind: 'document',
    id: 'd1',
    title: '文档一',
    at: '2026-02-05T00:00:00.000Z',
    scopeIds: ['s-b'],
    scopeNames: ['保租房'],
    scopeKinds: ['project'],
  },
  { kind: 'discussion', id: 'g1', title: '讨论一', at: '2026-03-05T00:00:00.000Z' },
  { kind: 'document', id: 'd2', title: '文档二', at: null },
  {
    kind: 'document',
    id: 'd3',
    title: '文档三',
    at: '2026-04-05T00:00:00.000Z',
    scopeIds: ['s-c'],
    scopeNames: ['阿里'],
    scopeKinds: ['client'],
  },
];

const extra = (n: number, name: string, kind: 'project' | 'client'): StorylineMemberItem[] =>
  Array.from({ length: n }, (_, i) => ({
    kind: 'document' as const,
    id: `x-${name}-${i}`,
    title: `补充${i}`,
    at: '2026-06-05T00:00:00.000Z',
    scopeNames: [name],
    scopeKinds: [kind],
  }));

const laneLabels = (list: readonly StorylineMemberItem[], laneBy: 'kind' | 'scope' = 'scope') =>
  buildLayout('测试线', list, laneBy).lanes.map((l) => l.label);

const texts = (node: any): string[] =>
  node
    .findAll((n: any) => typeof n.type === 'string' && n.type === 'text')
    .flatMap((n: any) => (Array.isArray(n.children) ? n.children : []))
    .filter((c: unknown): c is string => typeof c === 'string');

// 页面上所有能看到的文字（HTML 与 SVG 都算）
const leaves = (node: any): string[] =>
  (node.root ?? node)
    .findAll((n: any) => typeof n.type === 'string')
    .flatMap((n: any) => (Array.isArray(n.children) ? n.children : []))
    .filter((c: unknown): c is string => typeof c === 'string');

describe('线泳道维度', () => {
  it('默认按证据类型分道，顺序与旧行为一致；没有日期的成员不占泳道', () => {
    expect(laneLabels(members, 'kind')).toEqual(['文档', '会议问题', '群讨论']);
    expect(buildLayout('测试线', members, 'kind').undated.map((m) => m.id)).toEqual(['d2']);
  });

  it('会议信号按子类型各占一道，排在三类之后；按分组分道时用成员自带的分组', () => {
    const signals: StorylineMemberItem[] = [
      { kind: 'meeting_signal', signalType: 'decision', id: 'sig-2', title: '决议一', at: '2026-05-06T00:00:00.000Z' },
      { kind: 'meeting_signal', signalType: 'commitment', id: 'sig-1', title: '承诺一', at: '2026-05-05T00:00:00.000Z', scopeIds: ['s-b'], scopeNames: ['保租房'], scopeKinds: ['project'] },
    ];
    expect(laneLabels(signals, 'kind')).toEqual(['决议', '承诺']);
    const layout = buildLayout('测试线', signals, 'scope');
    expect(layout.lanes.map((l) => l.label)).toEqual(['保租房']);
    expect(layout.lanes[0].dots.map((d) => d.member.id)).toEqual(['sig-1']);
    expect(layout.ungrouped.map((m) => m.id)).toEqual(['sig-2']);
  });

  it('按分组分道：主分组取 scopeNames[0]（项目优先），跨分组成员只出现一次，未分组的有日期成员不占泳道', () => {
    const layout = buildLayout('测试线', members, 'scope');
    expect(layout.lanes.map((l) => [l.label, l.groupKind])).toEqual([
      ['保租房', 'project'],
      ['阿里', 'client'],
    ]);
    expect(layout.ungrouped.map((m) => m.id)).toEqual(['g1']);
    expect(layout.lanes.flatMap((l) => l.dots.map((d) => d.member.id)).sort()).toEqual(['d1', 'd3', 'q1']);
    expect(layout.lanes[0].dots.map((d) => d.member.id).sort()).toEqual(['d1', 'q1']);
  });

  it('分组道先项目后相关方，同类按成员数降序、同数按名称', () => {
    // 相关方成员更多也排在项目之后：一场会议只挂一个项目，项目是主维度
    expect(laneLabels([...members, ...extra(3, '南京城市更新', 'client')])).toEqual(['保租房', '南京城市更新', '阿里']);
    // A 项目（1 个）排在 B 公司（2 个）之前；C 公司与阿里同为 1 个，按名称排序
    expect(laneLabels([...members, ...extra(1, 'A 项目', 'project'), ...extra(2, 'B 公司', 'client'), ...extra(1, 'C 公司', 'client')])).toEqual([
      '保租房',
      'A 项目',
      'B 公司',
      'C 公司',
      '阿里',
    ]);
  });

  it('没有分组、没有日期的成员不占泳道，只在汇总里计数（两种维度都一样）', () => {
    for (const laneBy of ['kind', 'scope'] as const) {
      const layout = buildLayout('测试线', members, laneBy);
      expect(layout.undated.map((m) => m.id)).toEqual(['d2']);
      expect(layout.lanes.some((l) => l.undated || l.label === '未标注日期')).toBe(false);
    }
    // 证据类型维度下分组不参与分道，没有「未分组」这一说
    expect(buildLayout('测试线', members, 'kind').ungrouped).toEqual([]);
    const scope = buildLayout('测试线', members, 'scope');
    expect(scope.ungrouped.map((m) => m.id)).toEqual(['g1']);
    expect(scope.lanes.map((l) => l.label)).toEqual(['保租房', '阿里']);
  });

  it('分组维度：点数不超过 3 的泳道合并成「其他分组」，排在具名泳道之后；泳道名旁显示成员数', () => {
    const layout = buildLayout('测试线', [...members, ...extra(5, '大项目', 'project')], 'scope');
    expect(layout.lanes.map((l) => [l.label, l.count])).toEqual([
      ['大项目', 5],
      ['其他分组', 3],
    ]);
    // 合并进来的点仍带着各自的分组，tooltip 里照常标明
    expect(layout.lanes[1].dots.flatMap((d) => d.members.map((m) => m.scopeNames?.[0])).sort()).toEqual(['保租房', '保租房', '阿里']);
  });

  it('分组维度：具名泳道都不超过 3 个点时不合并，否则一条具名泳道都不剩', () => {
    // 同类里成员多的在前：保租房 2 个、大项目 1 个
    expect(laneLabels([...members, ...extra(1, '大项目', 'project')])).toEqual(['保租房', '大项目', '阿里']);
  });

  it('同一天落在同一泳道的成员叠成一个点并记下条数，不同天的仍是各自的点', () => {
    const scoped = (m: Omit<StorylineMemberItem, 'scopeNames' | 'scopeKinds'>): StorylineMemberItem => ({
      ...m,
      scopeNames: ['保租房'],
      scopeKinds: ['project'],
    });
    const sameDay: StorylineMemberItem[] = [
      scoped({ kind: 'document', id: 'a1', title: '甲', at: '2026-03-02T00:00:00.000Z' }),
      scoped({ kind: 'document', id: 'a2', title: '乙', at: '2026-03-02T00:00:00.000Z' }),
      scoped({ kind: 'meeting_question', id: 'a3', title: '丙', at: '2026-03-02T08:00:00.000Z' }),
      scoped({ kind: 'document', id: 'a4', title: '丁', at: '2026-03-05T00:00:00.000Z' }),
    ];
    const [lane] = buildLayout('测试线', sameDay, 'scope').lanes;
    expect(lane.count).toBe(4);
    expect(lane.dots.map((d) => d.members.map((m) => m.id))).toEqual([
      ['a1', 'a2', 'a3'],
      ['a4'],
    ]);
    expect(lane.dots[0].member.id).toBe('a1');
    // 证据类型维度下同一道里只有同类型的成员
    const kindLanes = buildLayout('测试线', sameDay, 'kind').lanes;
    expect(kindLanes.map((l) => [l.label, l.dots.map((d) => d.members.map((m) => m.id))])).toEqual([
      ['文档', [['a1', 'a2'], ['a4']]],
      ['会议问题', [['a3']]],
    ]);
  });

  it('渲染：分组维度下泳道名带「项目 / 相关方」标记，aria-label 说明维度，点的颜色仍按证据类型', () => {
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={members} laneBy="scope" />);
    });
    const all = texts(tree.root).join('|');
    expect(all).toContain('保租房');
    expect(leaves(tree).join('|')).toContain('未标注分组 1');
    expect(all).not.toContain('未标注主题');
    const tspans = tree.root
      .findAll((n: any) => n.type === 'tspan')
      .flatMap((n: any) => n.children)
      .filter((c: unknown): c is string => typeof c === 'string');
    expect(tspans).toContain('项目');
    expect(tspans).toContain('相关方');
    expect(tree.root.findByProps({ role: 'img' }).props['aria-label']).toContain('项目 / 相关方');
    const fills = tree.root
      .findAll((n: any) => n.type === 'circle')
      .map((n: any) => n.props.fill);
    expect(fills).toContain('var(--kb-amber, #B87B22)');
    expect(fills).toContain('var(--kb-indigo, #395B8A)');
  });

  it('tooltip 逐个标明分组类型：项目：保租房、相关方：南京城市更新', () => {
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={members} laneBy="scope" />);
    });
    const titles = tree.root.findAll((n: any) => n.type === 'title').map((n: any) => n.children.join(''));
    expect(titles).toContain('问题一 · 2026-01-05 · 项目：保租房、相关方：南京城市更新');
    expect(titles).toContain('文档三 · 2026-04-05 · 相关方：阿里');
  });

  it('渲染：没有分组、没有日期的成员只在标题行计数，不再各占一行泳道', () => {
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={members} laneBy="scope" />);
    });
    const all = leaves(tree).join('|');
    expect(all).toContain('未标注分组 1');
    expect(all).toContain('未标注日期 1');
    const laneTexts = tree.root.findAll((n: any) => n.type === 'text').map((n: any) => n.children.join(''));
    expect(laneTexts.some((t: string) => t.startsWith('未标注'))).toBe(false);
  });

  it('渲染：分组维度下有日期的成员都没有分组时，给出提示而不是空图', () => {
    const onlyDocs: StorylineMemberItem[] = [{ kind: 'document', id: 'a1', title: '甲', at: '2026-03-02T00:00:00.000Z' }];
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={onlyDocs} laneBy="scope" />);
    });
    expect(leaves(tree).join('|')).toContain('都没有分组');
    expect(tree.root.findAll((n: any) => n.type === 'svg')).toHaveLength(0);
  });

  it('tooltip：叠在一起的点列出全部成员；折叠了重复或相似问法的成员在末尾注明', () => {
    const scoped = (m: Omit<StorylineMemberItem, 'scopeNames' | 'scopeKinds'>): StorylineMemberItem => ({
      ...m,
      scopeNames: ['保租房'],
      scopeKinds: ['project'],
    });
    const folded: StorylineMemberItem[] = [
      scoped({
        kind: 'document',
        id: 'a1',
        title: '甲',
        at: '2026-03-02T00:00:00.000Z',
        merged: { duplicates: 2, similar: 0, variants: [] },
      }),
      scoped({ kind: 'document', id: 'a2', title: '乙', at: '2026-03-02T00:00:00.000Z' }),
      scoped({
        kind: 'meeting_question',
        id: 'a3',
        title: '丙',
        at: '2026-03-05T00:00:00.000Z',
        merged: { duplicates: 0, similar: 2, variants: ['丙的另一种问法', '丙的第三种问法'] },
      }),
    ];
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={folded} laneBy="scope" />);
    });
    const titles = tree.root.findAll((n: any) => n.type === 'title').map((n: any) => n.children.join(''));
    expect(titles).toContain('甲 · 2026-03-02 · 项目：保租房 · 已折叠 2 条重复\n乙 · 2026-03-02 · 项目：保租房');
    expect(titles).toContain(
      '丙 · 2026-03-05 · 项目：保租房 · 另有 2 种相似问法\n· 丙的另一种问法\n· 丙的第三种问法',
    );
  });

  it('维度切换器：两个按钮，点击回调新维度并标记按下态', () => {
    const onChange = vi.fn();
    let tree: any;
    act(() => {
      tree = create(<LaneDimensionSwitch value="kind" onChange={onChange} />);
    });
    const buttons = tree.root.findAll((n: any) => n.type === 'button');
    expect(buttons.map((b: any) => b.props.children)).toEqual(['证据类型', '项目 / 相关方']);
    expect(buttons[0].props['aria-pressed']).toBe(true);
    expect(buttons[1].props['aria-pressed']).toBe(false);
    act(() => buttons[1].props.onClick());
    expect(onChange).toHaveBeenCalledWith('scope');
  });
});
