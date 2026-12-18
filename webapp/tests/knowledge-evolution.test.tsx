import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { EvolutionMap } from '../src/apps/knowledge/EvolutionMap';
import type { StoryNode } from '../src/apps/knowledge/storiesApi';

const members: StoryNode[] = Array.from({ length: 393 }, (_, i) => ({
  key: 'e' + i,
  id: String(i),
  kind: 'meeting_signal',
  title: '事件 ' + i,
  at: new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 10))).toISOString(),
  pinned: false,
  signalTier: null,
  signalType: 'decision',
}));
const phases = Array.from({ length: 8 }, (_, i) => {
  const ids = members.slice(i * 50, i * 50 + 50).map((m) => m.key);
  return {
    ids,
    lead: ids[0],
    highlights: ids.slice(0, 9),
    name: '阶段 ' + i,
    start: members[i * 50].at,
    end: members[i * 50].at,
    decisions: ids.length,
    commitments: 0,
    risks: 0,
    turns: [],
    model: false,
  };
});
const links = [
  { from: 'e50', to: 'e0', turn: 7, meetingId: 'm', rel: 'supersedes', at: '2026-01-06', cross: true },
];
it('首屏直接显示转折及上下游，关系可溯源，搜索覆盖全部事件', () => {
  const open = vi.fn(),
    select = vi.fn();
  const tree = create(
    <MemoryRouter>
      <EvolutionMap
        members={members}
        evolution={{
          phases,
          focus: 'e50',
          links: [
            ...links,
            { ...links[0], from: 'e51', to: 'e50', rel: 'implements', cross: false },
            { ...links[0], from: undefined, to: 'e50', rel: 'progresses', turn: 8 },
          ],
        }}
        onOpenNode={open}
        onSelect={select}
      />
    </MemoryRouter>,
  );
  const buttons = () => tree.root.findAllByType('button');
  const hit = (name: string) =>
    act(() =>
      buttons()
        .find((b) => b.props['aria-label'] === name)!
        .props.onClick(),
    );
  const nodes = () => tree.root.findAll((n) => n.type === 'button' && !!n.props['data-map-id']);
  expect(nodes().map((n) => n.props['data-map-id'])).toEqual(['e0', 'e50', 'e51']);
  expect(tree.root.findAllByType('a').some((a) => a.props.href.includes('turn=8'))).toBe(true);
  hit('查看原始证据');
  expect(open).toHaveBeenCalledWith('meeting_signal', '50');
  hit('查看关系 事件 0');
  expect(select).toHaveBeenCalledWith('meeting_signal:0');
  expect(tree.root.findAllByType('a').some((a) => a.props.href.includes('turn=7'))).toBe(true);
  hit('查找事件');
  const search = tree.root.findByProps({ 'aria-label': '搜索事件' });
  act(() => search.props.onChange({ target: { value: '事件 392' } }));
  hit('定位 事件 392');
  expect(select).toHaveBeenCalledWith('meeting_signal:392');
  act(() => tree.unmount());
});

it('切回因果图后仍打开折叠前选中的原始事件', async () => {
  const { SpineViews } = await import('../src/apps/knowledge/SpineViews');
  const open = vi.fn();
  const richDetail = { members, causality: { steps: [], evolution: { phases, links } } };
  const displayed = [
    { ...members[0], merged: { duplicates: 0, similar: 1, variants: [], foldedKeys: ['meeting_signal:1'] } },
  ];
  const show = (mode: 'causal' | 'timeline') => (
    <MemoryRouter>
      <SpineViews
        mode={mode}
        detail={{ label: '复验', members }}
        stages={[]}
        edges={[]}
        displayMembers={displayed}
        richDetail={richDetail as never}
        onOpenNode={open}
        onChange={vi.fn()}
      />
    </MemoryRouter>
  );
  const tree = create(show('causal'));
  const click = (name: string) => act(() => tree.root.findByProps({ 'aria-label': name }).props.onClick());
  click('查找事件');
  click('定位 事件 1');
  act(() => tree.update(show('timeline')));
  expect(tree.root.findByProps({ 'aria-label': '选择业务阶段' }).props.value).toBe('e0');
  expect(tree.root.findByProps({ className: 'kb-spine-dot' }).props['aria-pressed']).toBe(true);
  act(() => tree.update(show('causal')));
  click('查看原始证据');
  expect(open).toHaveBeenCalledWith('meeting_signal', '1');
  act(() => tree.unmount());
});

it('跨阶段后，三种视图保留同一阶段和原始事件，时间组不再变成编号阶段', async () => {
  const { SpineViews } = await import('../src/apps/knowledge/SpineViews');
  const richDetail = { members, causality: { steps: [], evolution: { phases, links, focus: 'e50' } } };
  const show = (mode: 'causal' | 'timeline' | 'lanes') => (
    <MemoryRouter>
      <SpineViews
        mode={mode}
        detail={{ label: '示例', members }}
        stages={[]}
        edges={[]}
        richDetail={richDetail as never}
        onChange={vi.fn()}
      />
    </MemoryRouter>
  );
  const tree = create(show('causal'));
  const phase = () => tree.root.findByProps({ 'aria-label': '选择业务阶段' }).props.value;
  expect(phase()).toBe('e50');
  act(() => tree.root.findByProps({ 'aria-label': '查看关系 事件 0' }).props.onClick());
  for (const mode of ['timeline', 'lanes', 'causal'] as const) {
    act(() => tree.update(show(mode)));
    expect(phase()).toBe('e0');
    if (mode !== 'causal')
      expect(
        tree.root.findByProps({ className: 'kb-spine-selection' }).findAllByType('button')[0].props.title,
      ).toBe('事件 0');
  }
  act(() => tree.unmount());
});
