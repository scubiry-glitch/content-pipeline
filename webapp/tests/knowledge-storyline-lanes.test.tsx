import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { LaneDimensionSwitch, StorylineLineLanes, buildLayout } from '../src/apps/knowledge/StorylineLineLanes';
import type { StorylineMemberItem } from '../src/apps/knowledge/storylinesModel';

const members: StorylineMemberItem[] = [
  {
    kind: 'meeting_question',
    id: 'q1',
    title: '问题一',
    at: '2026-01-05T00:00:00.000Z',
    scopeIds: ['s-b', 's-a'],
    scopeNames: ['保租房', '南京城市更新'],
  },
  { kind: 'document', id: 'd1', title: '文档一', at: '2026-02-05T00:00:00.000Z', scopeIds: ['s-b'], scopeNames: ['保租房'] },
  { kind: 'discussion', id: 'g1', title: '讨论一', at: '2026-03-05T00:00:00.000Z' },
  { kind: 'document', id: 'd2', title: '文档二', at: null },
];

const texts = (node: any): string[] =>
  node
    .findAll((n: any) => typeof n.type === 'string' && n.type === 'text')
    .flatMap((n: any) => (Array.isArray(n.children) ? n.children : []))
    .filter((c: unknown): c is string => typeof c === 'string');

describe('线泳道维度', () => {
  it('默认按证据类型分道，顺序与旧行为一致', () => {
    const layout = buildLayout('测试线', members);
    expect(layout.lanes.map((l) => l.label)).toEqual(['文档', '会议问题', '群讨论', '未标注日期']);
  });

  it('按主题 scope 分道：主主题取 scopeNames[0]，跨主题成员只出现一次', () => {
    const layout = buildLayout('测试线', members, 'scope');
    expect(layout.lanes.map((l) => l.label)).toEqual(['保租房', '未标注主题', '未标注日期']);
    const dated = layout.lanes.filter((l) => !l.undated);
    expect(dated.flatMap((l) => l.dots.map((d) => d.member.id)).sort()).toEqual(['d1', 'g1', 'q1']);
    expect(dated[0].dots.map((d) => d.member.id).sort()).toEqual(['d1', 'q1']);
  });

  it('主题道按成员数降序、同数按名称，未标注主题永远排最后', () => {
    const extra = (n: number): StorylineMemberItem[] =>
      Array.from({ length: n }, (_, i) => ({
        kind: 'document' as const,
        id: `x${i}`,
        title: `补充${i}`,
        at: '2026-06-05T00:00:00.000Z',
        scopeNames: ['南京城市更新'],
      }));
    // 3 > 2：数量优先
    expect(buildLayout('测试线', [...members, ...extra(3)], 'scope').lanes.map((l) => l.label)).toEqual([
      '南京城市更新',
      '保租房',
      '未标注主题',
      '未标注日期',
    ]);
    // 2 = 2：同数按名称
    expect(buildLayout('测试线', [...members, ...extra(2)], 'scope').lanes.map((l) => l.label)).toEqual([
      '保租房',
      '南京城市更新',
      '未标注主题',
      '未标注日期',
    ]);
  });

  it('未标注日期的成员在两种维度下都仍进独立泳道', () => {
    for (const laneBy of ['kind', 'scope'] as const) {
      const undated = buildLayout('测试线', members, laneBy).lanes.filter((l) => l.undated);
      expect(undated.map((l) => l.dots.map((d) => d.member.id))).toEqual([['d2']]);
    }
  });

  it('渲染：主题维度下泳道名与 aria-label 说明维度，点的颜色仍按证据类型', () => {
    let tree: any;
    act(() => {
      tree = create(<StorylineLineLanes label="测试线" members={members} laneBy="scope" />);
    });
    const all = texts(tree.root).join('|');
    expect(all).toContain('保租房');
    expect(all).toContain('未标注主题');
    expect(tree.root.findByProps({ role: 'img' }).props['aria-label']).toContain('主题');
    const fills = tree.root
      .findAll((n: any) => n.type === 'circle')
      .map((n: any) => n.props.fill);
    expect(fills).toContain('var(--kb-amber, #B87B22)');
    expect(fills).toContain('var(--kb-indigo, #395B8A)');
  });

  it('维度切换器：两个按钮，点击回调新维度并标记按下态', () => {
    const onChange = vi.fn();
    let tree: any;
    act(() => {
      tree = create(<LaneDimensionSwitch value="kind" onChange={onChange} />);
    });
    const buttons = tree.root.findAll((n: any) => n.type === 'button');
    expect(buttons.map((b: any) => b.props.children)).toEqual(['证据类型', '主题 scope']);
    expect(buttons[0].props['aria-pressed']).toBe(true);
    expect(buttons[1].props['aria-pressed']).toBe(false);
    act(() => buttons[1].props.onClick());
    expect(onChange).toHaveBeenCalledWith('scope');
  });
});
