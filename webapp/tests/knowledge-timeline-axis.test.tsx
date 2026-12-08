import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { TimelineAxis, type AxisData } from '../src/apps/knowledge/TimelineAxis';

const lanes = [
  {
    key: 'a',
    label: '投放进展',
    subjects: [{ id: 's', name: '团队甲' }],
    concepts: [{ id: 'c', name: '投放' }],
    tier: 'high',
  },
  { key: 'b', label: '开通', subjects: [{ id: 's', name: '团队甲' }], concepts: [], tier: 'mid' },
  { key: 'c', label: '待定', subjects: [{ id: 'other', name: '团队乙' }], concepts: [], tier: 'low' },
];
function event(id: string, at: string | null, lineKeys: string[]) {
  return { kind: 'document' as const, id, key: 'document/' + id, title: '来源' + id, at, lineKeys };
}
const data: AxisData = {
  lanes,
  events: [
    event('1', '2026-01-01', ['a']),
    event('2', '2026-01-02', ['a']),
    event('4', '2026-01-04', ['a', 'b']),
    event('free', '2026-01-05', []),
  ],
  undated: [event('missing', null, ['c'])],
  edges: [
    { from: 'document/1', to: 'document/2', kind: 'followed', basis: 'temporal', lagDays: 1, lineKey: 'a' },
  ],
  lineEdges: [{ from: 'a', to: 'b', type: '驱动', basis: 'cached', mechanism: '分批开通' }],
};
function show(input: AxisData) {
  return create(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <TimelineAxis data={input} ctx={{ workspaceId: 'w', scopeId: 'scope', source: 'document' }} />
    </MemoryRouter>,
  );
}
describe('时间轴泳道', () => {
  it('按实际时间间距定位，多线来源在各自泳道各画一次，可追到线详情', () => {
    const root = show(data);
    const marks = root.root.findAllByType('circle');
    const x = (id: string) => Number(marks.find((n) => n.props['data-event'] === 'document/' + id)?.props.cx);
    expect(x('4') - x('2')).toBeCloseTo(2 * (x('2') - x('1')));
    expect(marks.filter((n) => n.props['data-event'] === 'document/4')).toHaveLength(2);
    expect(
      root.root
        .findAllByType('a')
        .some((n) => n.props.href?.includes('/knowledge/storylines/a?scopeId=scope&source=document')),
    ).toBe(true);
    expect(root.root.findAllByType('path').filter((p) => p.props.markerEnd)).toHaveLength(2);
    const screen = JSON.stringify(root.toJSON());
    expect(screen).toContain('分批开通');
    expect(screen).toContain('来源missing');
    expect(screen).toContain('来源free');
    act(() => root.unmount());
  });
  it('筛选同时约束箭头和泳道，无日期或空结果不伪造时间位置', () => {
    const root = show(data);
    act(() => root.root.findByProps({ 'aria-label': '信号等级' }).props.onChange({ target: { value: 'mid' } }));
    expect(root.root.findAllByType('path').filter((p) => p.props.markerEnd)).toHaveLength(0);
    expect(root.root.findAllByType('circle')).toHaveLength(1);
    act(() => root.root.findByProps({ 'aria-label': '信号等级' }).props.onChange({ target: { value: 'low' } }));
    expect(root.root.findAllByType('circle')).toHaveLength(0);
    expect(JSON.stringify(root.toJSON())).toContain('来源missing');
    act(() => root.unmount());
    const empty = show({ lanes: [], events: [], undated: [], edges: [], lineEdges: [] });
    expect(JSON.stringify(empty.toJSON())).toContain('暂无时间轴数据');
    act(() => empty.unmount());
  });
});
