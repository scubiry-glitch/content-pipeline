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

it('横向优先展示有证据的主链，备选与分歧在上下支线，翻页不替换主链', () => {
  const fixture = [
    { ...links[0], from: 'e52', to: 'e50', rel: 'rejected_at', cross: false },
    { ...links[0], from: 'e53', to: 'e50', rel: 'underpins', cross: false },
    { ...links[0], from: 'e50', to: 'e55', rel: 'contested_by', cross: false },
    { ...links[0], from: 'e51', to: 'e50', rel: 'implements', cross: false },
    ...links,
  ];
  const tree = create(
    <MemoryRouter>
      <EvolutionMap
        members={members}
        evolution={{ phases, links: fixture, focus: 'e50', spine: ['e0', 'e50'] }}
        onSelect={vi.fn()}
      />
    </MemoryRouter>,
  );
  const node = (slot: string) =>
    tree.root.findByProps({ 'data-position': slot }).findByType('button').props['data-map-id'];
  expect(node('left')).toBe('e0');
  expect(node('right')).toBe('e51');
  expect(node('bottom')).toBe('e55');
  const first = node('top');
  act(() => tree.root.findByProps({ 'aria-label': '下一条上方支线' }).props.onClick());
  expect(new Set([first, node('top')])).toEqual(new Set(['e52', 'e53']));
  expect(node('left')).toBe('e0');
  act(() => tree.unmount());
});

it('全部阶段按业务分节，跨段同名不合并，未标日期不算阶段，切视图保留所选事件', async () => {
  const { SpineViews } = await import('../src/apps/knowledge/SpineViews');
  const sample = [members[0], { ...members[50], title: members[0].title }, { ...members[100], at: null }];
  const parts = sample.map((m, i) => ({
    ...phases[i],
    name: '进展' + i,
    ids: [m.key],
    lead: m.key,
    start: m.at,
    end: m.at,
  }));
  const richDetail = {
    members: sample,
    causality: { steps: [], evolution: { phases: parts, links, focus: 'e0' } },
  };
  const show = (mode: 'timeline' | 'causal') => (
    <MemoryRouter>
      <SpineViews
        mode={mode}
        detail={{ label: '复验', members: sample }}
        stages={[]}
        edges={[]}
        richDetail={richDetail as never}
        onChange={vi.fn()}
      />
    </MemoryRouter>
  );
  const tree = create(show('timeline'));
  const select = () => tree.root.findByProps({ 'aria-label': '选择业务阶段' });
  expect(
    select()
      .findAllByType('option')
      .some((o) => o.props.value === 'all'),
  ).toBe(true);
  act(() => select().props.onChange({ target: { value: 'all' } }));
  expect(select().props.value).toBe('all');
  const dots = tree.root.findAllByProps({ className: 'kb-spine-dot' });
  expect(dots.length).toBeGreaterThanOrEqual(2);
  const stageRows = tree.root.findAll((n) => n.type === 'li' && n.props['data-stage'] !== undefined);
  expect(stageRows.map((n) => n.props['data-stage'])).toEqual([1, 2]);
  act(() => dots[1].props.onClick());
  expect(select().props.value).toBe('all');
  act(() => tree.update(show('causal')));
  expect(select().props.value).toBe('e50');
  expect(tree.root.findByProps({ className: 'em-event em-center' }).props['data-map-id']).toBe('e50');
  act(() => tree.update(show('timeline')));
  expect(select().props.value).toBe('all');
  act(() => select().props.onChange({ target: { value: 'e0' } }));
  expect(select().props.value).toBe('e0');
  act(() => tree.unmount());
});

it('时间线每阶段默认前五条，各自展开、收起，定位到折叠事件时只展开该段', async () => {
  const { SpineViews } = await import('../src/apps/knowledge/SpineViews');
  const sample = members.slice(0, 14);
  const parts = [0, 1].map((i) => ({
    ...phases[i],
    lead: 'e' + (i * 7 + 6),
    ids: sample.slice(i * 7, i * 7 + 7).map((n) => n.key),
  }));
  const richDetail = {
    members: sample,
    causality: { steps: [], evolution: { phases: parts, links: [], focus: 'e6' } },
  };
  const show = (mode: 'timeline' | 'causal') => (
    <MemoryRouter>
      <SpineViews
        mode={mode}
        detail={{ label: '复验', members: sample }}
        stages={[]}
        edges={[]}
        richDetail={richDetail as never}
        onChange={vi.fn()}
      />
    </MemoryRouter>
  );
  const tree = create(show('timeline'));
  const dots = () => tree.root.findAllByProps({ className: 'kb-spine-dot' });
  const switches = () => tree.root.findAllByProps({ className: 'em-stage-toggle' });
  expect(dots()).toHaveLength(5);
  act(() => tree.root.findByProps({ 'aria-label': '选择业务阶段' }).props.onChange({ target: { value: 'all' } }));
  expect(dots()).toHaveLength(10);
  expect(switches().map((n) => n.props['aria-expanded'])).toEqual([false, false]);
  act(() => switches()[0].props.onClick());
  expect(dots()).toHaveLength(12);
  expect(switches()[0].props['aria-expanded']).toBe(true);
  act(() => switches()[1].props.onClick());
  expect(dots()).toHaveLength(14);
  act(() => switches()[0].props.onClick());
  expect(dots()).toHaveLength(12);
  act(() => tree.update(show('causal')));
  act(() => tree.root.findByProps({ 'aria-label': '查找事件' }).props.onClick());
  act(() => tree.root.findByProps({ 'aria-label': '定位 事件 13' }).props.onClick());
  act(() => tree.update(show('timeline')));
  expect(switches().map((n) => n.props['aria-expanded'])).toEqual([false, true]);
  expect(dots().at(-1)?.props['aria-pressed']).toBe(true);
  act(() => switches()[1].props.onClick());
  expect(dots()).toHaveLength(10);
  act(() => tree.unmount());
});
