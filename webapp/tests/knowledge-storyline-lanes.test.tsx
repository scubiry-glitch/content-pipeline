import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { LaneDimensionSwitch, StorylineLineLanes, buildLayout, dotFillOf, ownerCounts, dotShapeOf, dotsNear } from '../src/apps/knowledge/StorylineLineLanes';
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

/** HTML 部分（悬停卡、详情面板）的全部文字，按渲染顺序 */
const allText = (node: any): string[] => {
  const out: string[] = [];
  const walk = (n: any) => {
    for (const c of n.children ?? []) typeof c === 'string' ? out.push(c) : walk(c);
  };
  walk(node);
  return out;
};

describe('线泳道维度', () => {
  it('默认按证据作用分道：材料 → 群讨论 → 问题；没有日期的成员不占泳道', () => {
    expect(laneLabels(members, 'kind')).toEqual(['材料', '群讨论', '会议问题']);
    expect(buildLayout('测试线', members, 'kind').undated.map((m) => m.id)).toEqual(['d2']);
  });

  it('会议信号并成「认识」「行动」两道，排在问题之后；按分组分道时用成员自带的分组', () => {
    const signals: StorylineMemberItem[] = [
      { kind: 'meeting_signal', signalType: 'decision', id: 'sig-2', title: '决议一', at: '2026-05-06T00:00:00.000Z' },
      { kind: 'meeting_signal', signalType: 'commitment', id: 'sig-1', title: '承诺一', at: '2026-05-05T00:00:00.000Z', scopeIds: ['s-b'], scopeNames: ['保租房'], scopeKinds: ['project'] },
    ];
    expect(laneLabels(signals, 'kind')).toEqual(['行动']);
    const withInsight: StorylineMemberItem[] = [
      ...signals,
      { kind: 'meeting_signal', signalType: 'assumption', id: 'sig-3', title: '假设一', at: '2026-05-07T00:00:00.000Z' },
      { kind: 'meeting_signal', signalType: 'judgment', id: 'sig-4', title: '判断一', at: '2026-05-08T00:00:00.000Z' },
      ...members,
    ];
    expect(laneLabels(withInsight, 'kind')).toEqual(['材料', '群讨论', '会议问题', '认识', '行动']);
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
      ['材料', [['a1', 'a2'], ['a4']]],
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
    // 问题默认画成空心（类型色描边），文档是实心
    const fills = tree.root
      .findAll((n: any) => n.type === 'circle')
      .flatMap((n: any) => [n.props.fill, n.props.stroke]);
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

  it('交互：悬停圆点即时显示事件卡（类型 · 日期 · 标题 · 分组）', () => {
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={members} laneBy="kind" />);
    });
    const hit = tree.root.find((n: any) => n.props['data-member'] === 'meeting_question:q1');
    act(() => hit.props.onMouseEnter());
    const card = tree.root.findByProps({ role: 'tooltip' });
    const text = allText(card).join('');
    expect(text).toContain('问题一');
    expect(text).toContain('2026-01-05');
    expect(text).toContain('项目：保租房');
  });

  it('交互：悬停叠放着多个成员的点，事件卡把该点的成员都列出来；移开后卡片消失', () => {
    const stacked: StorylineMemberItem[] = [
      { kind: 'document', id: 'a', title: '文档甲', at: '2026-05-01T00:00:00.000Z' },
      { kind: 'document', id: 'b', title: '文档乙', at: '2026-05-01T00:00:00.000Z' },
    ];
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={stacked} />);
    });
    const hit = tree.root.find((n: any) => n.props['data-member'] === 'document:a');
    act(() => hit.props.onMouseEnter());
    const text = allText(tree.root.findByProps({ role: 'tooltip' })).join('|');
    expect(text).toContain('文档甲');
    expect(text).toContain('文档乙');
    act(() => hit.props.onBlur());
    expect(tree.root.findAll((n: any) => n.props.role === 'tooltip')).toHaveLength(0);
  });

  it('交互：点击圆点在图下展开面板，同日重叠的点一并列出，详情按钮回调 onOpenNode', () => {
    const sameDay: StorylineMemberItem[] = [
      { kind: 'meeting_question', id: 'a', title: '甲问题', at: '2026-05-01T00:00:00.000Z' },
      { kind: 'meeting_question', id: 'b', title: '乙问题', at: '2026-05-01T00:00:00.000Z' },
      { kind: 'meeting_question', id: 'c', title: '丙问题', at: '2026-09-01T00:00:00.000Z' },
    ];
    const onOpenNode = vi.fn();
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={sameDay} onOpenNode={onOpenNode} />);
    });
    expect(tree.root.findAll((n: any) => n.props.role === 'region')).toHaveLength(0);
    const hit = tree.root.find((n: any) => n.props['data-member'] === 'meeting_question:a');
    act(() => hit.props.onClick());
    const panel = tree.root.findByProps({ role: 'region' });
    const text = allText(panel).join('|');
    expect(text).toContain('甲问题');
    expect(text).toContain('乙问题');
    expect(text).not.toContain('丙问题');
    expect(text).toContain('2 条');
    const detailButtons = panel.findAll((n: any) => n.type === 'button' && n.props.children === '详情 →');
    act(() => detailButtons[1].props.onClick());
    expect(onOpenNode).toHaveBeenCalledWith('meeting_question', 'b');
    act(() => panel.findByProps({ 'aria-label': '关闭' }).props.onClick());
    expect(tree.root.findAll((n: any) => n.props.role === 'region')).toHaveLength(0);
  });

  it('交互：点击泳道名列出该道全部成员（按日期排），键盘回车同样可用', () => {
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={members} laneBy="kind" />);
    });
    const laneLabel = tree.root.find((n: any) => n.props['data-lane'] === 'material');
    act(() => laneLabel.props.onKeyDown({ key: 'Enter', preventDefault: () => {} }));
    const text = allText(tree.root.findByProps({ role: 'region' })).join('|');
    expect(text).toContain('全部 2 条');
    expect(text.indexOf('文档一')).toBeLessThan(text.indexOf('文档三'));
    // 没传 onOpenNode 时不出现跳转按钮
    expect(tree.root.findAll((n: any) => n.type === 'button' && n.props.children === '详情 →')).toHaveLength(0);
  });

  it('问题按分类细分；点数不足 3 的分类和未分类的问题并成「问题 · 其他」，全都很小时合成「会议问题」', () => {
    const q = (id: string, category: string | null, day: number): StorylineMemberItem => ({
      kind: 'meeting_question',
      id,
      title: id,
      at: `2026-02-${String(day).padStart(2, '0')}T00:00:00.000Z`,
      questionCategory: category,
    });
    const strategic = [q('s1', 'strategic', 1), q('s2', 'strategic', 2), q('s3', 'strategic', 3)];
    const operational = [q('o1', 'operational', 4), q('o2', 'operational', 5), q('o3', 'operational', 6)];
    // 两个大分类各自成道
    expect(laneLabels([...strategic, ...operational], 'kind')).toEqual(['问题 · 战略', '问题 · 运营']);
    // 只有一种分类时保留它的名字
    expect(laneLabels(strategic, 'kind')).toEqual(['问题 · 战略']);
    // 两个小分类 + 未分类的问题并进「问题 · 其他」，排在具名分类之后
    const mixed = [...strategic, q('g1', 'governance', 7), q('a1', 'analytical', 8), q('n1', null, 9)];
    const layout = buildLayout('测试线', mixed, 'kind');
    expect(layout.lanes.map((l) => [l.label, l.count])).toEqual([
      ['问题 · 战略', 3],
      ['问题 · 其他', 3],
    ]);
    expect(layout.lanes[1].title).toContain('治理');
    expect(layout.lanes[1].title).toContain('未分类');
    // 只有一个小分类、没有未分类时不合并（合了只是换个名字）
    expect(laneLabels([...strategic, q('g1', 'governance', 7)], 'kind')).toEqual(['问题 · 战略', '问题 · 治理']);
    // 各分类都不足 3 个点：合成一道「会议问题」
    expect(laneLabels([q('s1', 'strategic', 1), q('g1', 'governance', 2)], 'kind')).toEqual(['会议问题']);
  });

  it('圆点样式：问题未决空心、已解决实心、反复出现加外圈；叠放时取最没收口的状态；信号子类型用形状区分', () => {
    const q = (id: string, status: string | null): StorylineMemberItem => ({ kind: 'meeting_question', id, questionStatus: status });
    expect(dotFillOf([q('a', 'open')])).toBe('hollow');
    expect(dotFillOf([q('a', 'assigned')])).toBe('hollow');
    expect(dotFillOf([q('a', 'resolved')])).toBe('solid');
    expect(dotFillOf([q('a', 'chronic')])).toBe('chronic');
    expect(dotFillOf([q('a', 'resolved'), q('b', 'open')])).toBe('hollow');
    expect(dotFillOf([{ kind: 'document', id: 'd' }])).toBe('solid');
    const sig = (signalType: string): StorylineMemberItem => ({ kind: 'meeting_signal', id: signalType, signalType });
    expect(dotShapeOf(sig('decision'))).toBe('square');
    expect(dotShapeOf(sig('commitment'))).toBe('diamond');
    expect(dotShapeOf(sig('judgment'))).toBe('circle');
    expect(dotShapeOf({ kind: 'document', id: 'd' })).toBe('circle');

    const lineMembers: StorylineMemberItem[] = [
      { ...q('q1', 'resolved'), title: '已解决的问题', at: '2026-01-02T00:00:00.000Z', questionCategory: 'strategic' },
      { ...q('q2', 'chronic'), title: '老问题', at: '2026-01-09T00:00:00.000Z' },
      { ...sig('decision'), title: '拍板', at: '2026-01-05T00:00:00.000Z' },
    ];
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={lineMembers} />);
    });
    const marks = tree.root.findAll((n: any) => n.props['data-shape'] && typeof n.type === 'string');
    expect(marks.map((n: any) => [n.props['data-shape'], n.props['data-fill']]).sort()).toEqual([
      ['circle', 'chronic'],
      ['circle', 'solid'],
      ['square', 'solid'],
    ]);
    const legend = allText(tree.root.findByProps({ 'aria-label': '图例' })).join('|');
    expect(legend).toContain('决议');
    expect(legend).toContain('问题已解决');
    expect(legend).toContain('问题反复出现');
    expect(legend).not.toContain('问题未决');
    // 悬停卡里问题带上分类和状态
    const hit = tree.root.find((n: any) => n.props['data-member'] === 'meeting_question:q1');
    act(() => hit.props.onMouseEnter());
    expect(allText(tree.root.findByProps({ role: 'tooltip' })).join('')).toContain('战略 · 已解决');
  });

  it('dotsNear：只收同一泳道里 x 相距不超过阈值的点', () => {
    const m = (id: string) => ({ kind: 'document', id } as StorylineMemberItem);
    const lane = { dots: [{ member: m('a'), x: 100, r: 5, undated: false }, { member: m('b'), x: 106, r: 5, undated: false }, { member: m('c'), x: 130, r: 5, undated: false }] };
    expect(dotsNear(lane, 100).map((x) => x.id)).toEqual(['a', 'b']);
    expect(dotsNear(lane, 130).map((x) => x.id)).toEqual(['c']);
  });

  it('维度切换器：三个按钮（证据类型 / 项目 / 相关方 / 责任人），点击回调新维度并标记按下态', () => {
    const onChange = vi.fn();
    let tree: any;
    act(() => {
      tree = create(<LaneDimensionSwitch value="kind" onChange={onChange} />);
    });
    const buttons = tree.root.findAll((n: any) => n.type === 'button');
    expect(buttons.map((b: any) => b.props.children)).toEqual(['证据类型', '项目 / 相关方', '责任人']);
    expect(buttons[0].props['aria-pressed']).toBe(true);
    expect(buttons[1].props['aria-pressed']).toBe(false);
    expect(buttons[2].props['aria-pressed']).toBe(false);
    act(() => buttons[1].props.onClick());
    expect(onChange).toHaveBeenCalledWith('scope');
    act(() => buttons[2].props.onClick());
    expect(onChange).toHaveBeenCalledWith('owner');
  });
});

describe('线泳道 · 责任人维度', () => {
  // 服务端只给具名责任人（说话人占位已剔除）；文档没有责任人字段
  const owned: StorylineMemberItem[] = [
    { kind: 'meeting_question', id: 'o1', title: '问题甲', at: '2026-01-05T00:00:00.000Z', ownerName: '赵一濛' },
    { kind: 'meeting_question', id: 'o2', title: '问题乙', at: '2026-02-05T00:00:00.000Z', ownerName: '赵一濛' },
    { kind: 'meeting_question', id: 'o3', title: '问题丙', at: '2026-03-05T00:00:00.000Z', ownerName: '王五' },
    { kind: 'document', id: 'o4', title: '文档丁', at: '2026-04-05T00:00:00.000Z' },
    { kind: 'meeting_question', id: 'o5', title: '问题戊', at: null, ownerName: '王五' },
  ];
  const many = (owner: string, n: number): StorylineMemberItem[] =>
    Array.from({ length: n }, (_, i) => ({
      kind: 'meeting_question' as const,
      id: `m-${owner}-${i}`,
      title: `问题${i}`,
      at: '2026-05-05T00:00:00.000Z',
      ownerName: owner,
    }));

  it('按责任人分道：有责任人的有日期成员各归其道，按成员数降序；没有责任人的不占泳道，只在汇总里计数', () => {
    const layout = buildLayout('测试线', owned, 'owner');
    expect(layout.lanes.map((l) => [l.key, l.label, l.count])).toEqual([
      ['owner:赵一濛', '赵一濛', 2],
      ['owner:王五', '王五', 1],
    ]);
    expect(layout.ungrouped.map((m) => m.id)).toEqual(['o4']);
    expect(layout.undated.map((m) => m.id)).toEqual(['o5']);
  });

  it('责任人维度：按条数取前 5 名各占一道，其余合成「其他责任人」排在最后；只多一个人时不合并', () => {
    const top = [...many('赵一濛', 6), ...many('小萌', 4), ...many('齐哥', 3), ...many('大可', 2), ...many('泉辛', 2)];
    // 6 个人：只比前 5 名多一个，直接各占一道（即使只有 1 条）
    expect(buildLayout('测试线', [...top, ...many('王五', 1)], 'owner').lanes.map((l) => l.label)).toEqual([
      '赵一濛', '小萌', '齐哥', '大可', '泉辛', '王五',
    ]);
    // 7 个人：前 5 名各占一道，其余合并；同数按名称排
    const layout = buildLayout('测试线', [...top, ...many('王五', 1), ...many('孙六', 1)], 'owner');
    expect(layout.lanes.map((l) => [l.label, l.count])).toEqual([
      ['赵一濛', 6], ['小萌', 4], ['齐哥', 3], ['大可', 2], ['泉辛', 2], ['其他责任人', 2],
    ]);
    expect(layout.lanes[5].mergedFrom).toEqual(['孙六', '王五']);
  });

  it('点人高亮：列出有日期成员的责任人（按条数降序）；点名字后只有他的点保持不透明，再点取消', () => {
    expect(ownerCounts(owned)).toEqual([
      { name: '赵一濛', count: 2 },
      { name: '王五', count: 1 },
    ]);
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={owned} laneBy="kind" />);
    });
    const chip = () => tree.root.find((n: any) => n.type === 'button' && n.props['data-owner'] === '王五');
    expect(tree.root.findAll((n: any) => n.props['data-focus'])).toHaveLength(0);
    act(() => chip().props.onClick());
    expect(chip().props['aria-pressed']).toBe(true);
    const focus = tree.root.findAll((n: any) => n.type === 'g' && n.props['data-focus']);
    expect(focus.filter((g: any) => g.props['data-focus'] === 'on')).toHaveLength(1);
    expect(focus.filter((g: any) => g.props['data-focus'] === 'off').every((g: any) => g.props.opacity < 1)).toBe(true);
    act(() => chip().props.onClick());
    expect(tree.root.findAll((n: any) => n.props['data-focus'])).toHaveLength(0);
  });

  it('点人高亮：人多时先列 8 位，其余收进「更多 N 人」', () => {
    const crowd = Array.from({ length: 11 }, (_, i) => many(`人${String(i).padStart(2, '0')}`, 1)).flat();
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={crowd} />);
    });
    const chips = () => tree.root.findAll((n: any) => n.type === 'button' && n.props['data-owner']);
    expect(chips()).toHaveLength(8);
    const more = tree.root.find((n: any) => n.type === 'button' && allText(n).join('').includes('更多'));
    expect(allText(more).join('')).toContain('3');
    act(() => more.props.onClick());
    expect(chips()).toHaveLength(11);
  });

  it('渲染：标题行计数「未标注责任人」；tooltip、悬停卡、详情面板都标出责任人', () => {
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={owned} laneBy="owner" />);
    });
    const all = leaves(tree).join('|');
    expect(all).toContain('未标注责任人 1');
    expect(all).toContain('未标注日期 1');
    expect(all).not.toContain('未标注分组');
    expect(tree.root.findByProps({ role: 'img' }).props['aria-label']).toContain('责任人');
    const titles = tree.root.findAll((n: any) => n.type === 'title').map((n: any) => n.children.join(''));
    expect(titles).toContain('问题甲 · 2026-01-05 · 责任人：赵一濛');
    const hit = tree.root.find((n: any) => n.props['data-member'] === 'meeting_question:o1');
    act(() => hit.props.onMouseEnter());
    expect(allText(tree.root.findByProps({ role: 'tooltip' })).join('|')).toContain('责任人：赵一濛');
    act(() => hit.props.onBlur());
    act(() => hit.props.onClick());
    expect(allText(tree.root.findByProps({ role: 'region' })).join('|')).toContain('责任人：赵一濛');
  });

  it('渲染：责任人维度下有日期的成员都没有责任人时，给出提示而不是空图', () => {
    const onlyDocs: StorylineMemberItem[] = [{ kind: 'document', id: 'a1', title: '甲', at: '2026-03-02T00:00:00.000Z' }];
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={onlyDocs} laneBy="owner" />);
    });
    expect(leaves(tree).join('|')).toContain('都没有责任人');
    expect(tree.root.findAll((n: any) => n.type === 'svg')).toHaveLength(0);
  });
});
