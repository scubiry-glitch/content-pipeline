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
it('大图首屏只挂载阶段，按阶段展开、局部追溯、原文跳转和重置', () => {
  const open = vi.fn(),
    select = vi.fn();
  const tree = create(
    <MemoryRouter>
      <EvolutionMap members={members} evolution={{ phases, links }} onOpenNode={open} onSelect={select} />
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
  expect(nodes()).toHaveLength(8);
  hit('展开阶段 阶段 0');
  expect(nodes()).toHaveLength(9);
  hit('查看关系 事件 0');
  expect(select).toHaveBeenCalledWith('meeting_signal:0');
  expect(tree.root.findAllByType('a').some((a) => a.props.href.includes('turn=7'))).toBe(true);
  hit('查看原始证据');
  expect(open).toHaveBeenCalledWith('meeting_signal', '0');
  hit('返回上一层');
  expect(nodes()).toHaveLength(9);
  hit('展开其余 41 件');
  expect(nodes().length).toBeGreaterThan(9);
  hit('复位');
  expect(nodes()).toHaveLength(8);
  const search = tree.root.findByProps({ 'aria-label': '搜索事件' });
  act(() => search.props.onChange({ target: { value: '事件 392' } }));
  expect(nodes()).toHaveLength(1);
  expect(nodes()[0].props['data-map-id']).toBe('e392');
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
  click('展开阶段 阶段 0');
  click('查看关系 事件 1');
  act(() => tree.update(show('timeline')));
  expect(tree.root.findByProps({ className: 'kb-spine-dot' }).props['aria-pressed']).toBe(true);
  act(() => tree.update(show('causal')));
  click('查看原始证据');
  expect(open).toHaveBeenCalledWith('meeting_signal', '1');
  act(() => tree.unmount());
});
