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
const links = [{ from: 'e50', to: 'e0', turn: 7, meetingId: 'm', rel: 'supersedes', at: '2026-01-06', cross: true }];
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
  act(() =>
    tree.root
      .findAllByType('button')
      .find((n) => n.children[0] === '局部')!
      .props.onClick(),
  );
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
  expect(phase()).toBe('all');
  expect(tree.root.findAll((n) => n.props['data-point'])).toHaveLength(2);
  expect(tree.root.findByProps({ 'aria-label': '未关联事件 391' }).props['aria-expanded']).toBe(false);
  act(() => tree.root.findByProps({ 'aria-label': '聚焦阶段 02' }).props.onClick());
  expect(phase()).toBe('e50');
  expect(tree.root.findAll((n) => n.props['data-point'])).toHaveLength(2);
  expect(tree.root.findByProps({ 'aria-label': '未关联事件 49' })).toBeTruthy();
  expect(tree.root.findByProps({ 'data-point': 'e0' }).props['data-external']).toBe(true);
  act(() =>
    tree.root
      .findAllByType('button')
      .find((n) => n.children[0] === '局部')!
      .props.onClick(),
  );
  act(() => tree.root.findByProps({ 'aria-label': '查看关系 事件 0' }).props.onClick());
  for (const mode of ['timeline', 'lanes', 'causal'] as const) {
    act(() => tree.update(show(mode)));
    expect(phase()).toBe('e0');
    if (mode !== 'causal')
      expect(tree.root.findByProps({ className: 'kb-spine-selection' }).findAllByType('button')[0].props.title).toBe(
        '事件 0',
      );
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
  expect(tree.root.findByProps({ 'data-point': 'e50' }).props['aria-pressed']).toBe(true);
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

it('全线和阶段全景保留全部事件、直接边、独立汇报、跨段入口和未关联项', async () => {
  const { buildPanorama } = await import('../src/apps/knowledge/evolutionPanorama');
  const model = {
    phases,
    links: [
      ...links,
      { ...links[0], from: undefined, to: 'e50', rel: 'completes' },
      { ...links[0], from: 'e51', to: 'e50', cross: false, rel: 'implements' },
    ],
  };
  const all = buildPanorama(members, model);
  expect(all.nodes.filter((n) => n.event)).toHaveLength(393);
  expect(new Set(all.nodes.map((n) => n.key)).size).toBe(394);
  expect(all.edges).toHaveLength(3);
  expect(all.edges.map((e) => [e.from.key, e.to.event?.key])).toEqual([
    ['e0', 'e50'],
    ['e50', undefined],
    ['e50', 'e51'],
  ]);
  const local = buildPanorama(members, model, phases[1]);
  expect(local.nodes.filter((n) => n.event && !n.external)).toHaveLength(50);
  expect(local.nodes.filter((n) => n.external).map((n) => n.key)).toEqual(['e0']);
  expect(local.edges).toHaveLength(3);
  expect(new Set(local.nodes.map((n) => n.key)).size).toBe(local.nodes.length);
  expect(local.isolated).toHaveLength(48);
});

it('从全线查看局部后返回原范围，纯未关联事件可逐条查阅', async () => {
  const { SpineViews } = await import('../src/apps/knowledge/SpineViews');
  const { buildPanorama } = await import('../src/apps/knowledge/evolutionPanorama');
  const model = { phases, links, focus: 'e50' };
  const tree = create(
    <MemoryRouter>
      <SpineViews
        mode="causal"
        detail={{ label: '示例', members }}
        stages={[]}
        edges={[]}
        richDetail={{ members, causality: { steps: [], evolution: model } } as never}
        onChange={vi.fn()}
      />
    </MemoryRouter>,
  );
  const hit = (name: string) =>
    act(() =>
      tree.root
        .findAllByType('button')
        .find((n) => n.children[0] === name)!
        .props.onClick(),
    );
  hit('查看局部');
  hit('全景');
  expect(tree.root.findByProps({ 'aria-label': '选择业务阶段' }).props.value).toBe('all');
  act(() => tree.unmount());
  const isolated = buildPanorama(members, {
    phases: [{ ...phases[0], ids: members.map((m) => m.key) }],
    links: [],
  });
  expect(isolated.isolated).toHaveLength(393);
  expect(isolated.edges).toHaveLength(0);
});

it('放大至卡片后按有据主链和上下支线阅读，保留汇报原话、其他独立关系及折叠事件', () => {
  const branch = (from: string | undefined, to: string, rel: string, turn: number) => ({
    ...links[0],
    from,
    to,
    rel,
    turn,
    cross: false,
  });
  const model = {
    phases,
    focus: 'e50',
    spine: ['e0', 'e50', 'e100'],
    links: [
      ...links,
      { ...links[0], from: 'e100', to: 'e50', rel: 'based_on', turn: 8 },
      branch('e51', 'e50', 'underpins', 9),
      branch('e52', 'e50', 'implements', 10),
      branch(undefined, 'e50', 'progresses', 11),
      branch('e58', 'e59', 'blocks', 12),
      branch('e54', 'e50', 'implements', 13),
    ],
  };
  const select = vi.fn();
  const show = (key: string) => (
    <MemoryRouter>
      <EvolutionMap
        members={members}
        evolution={model}
        selectedKey={'meeting_signal:' + key}
        scene="line"
        onSelect={select}
      />
    </MemoryRouter>
  );
  const tree = create(show('50'));
  const click = (name: string) => act(() => tree.root.findByProps({ 'aria-label': name }).props.onClick());
  expect(tree.root.findAllByProps({ className: 'ep-dot-map' })).toHaveLength(1);
  expect(tree.root.findAllByType('a').some((a) => a.props.href.includes('turn=11'))).toBe(true);
  click('放大');
  click('放大');
  const main = () => tree.root.findAll((n) => n.props['data-slot'] === 'main').map((n) => n.props['data-point']);
  expect(main()).toEqual(['e0', 'e50', 'e100']);
  expect(tree.root.findByProps({ 'data-point': 'e51' }).props['data-slot']).toBe('top');
  expect(tree.root.findByProps({ 'data-point': 'e52' }).props['data-slot']).toBe('bottom');
  expect(tree.root.findByProps({ className: 'ep-overview' }).findAllByType('circle')).toHaveLength(0);
  click('展开下方支线 2');
  expect(tree.root.findAllByType('a').some((a) => a.props.href.includes('turn=11'))).toBe(true);
  expect(main()).toEqual(['e0', 'e50', 'e100']);
  act(() => tree.root.findByProps({ 'data-point': 'e54' }).props.onClick());
  expect(select).toHaveBeenCalledWith('meeting_signal:54');
  expect(tree.root.findAllByType('a').some((a) => a.props.href.includes('turn=12'))).toBe(true);
  act(() => tree.update(show('392')));
  expect(tree.root.findByProps({ 'data-point': 'e392' }).props['aria-pressed']).toBe(true);
  expect(main()).toEqual(['e0', 'e50', 'e100']);
  act(() => tree.unmount());
});

it('缺证据不接续主链，环路、平行边和跨段引用不丢失也不重复展示', async () => {
  const { buildPanorama } = await import('../src/apps/knowledge/evolutionPanorama');
  const model = {
    phases,
    spine: ['e0', 'e50', 'e100', 'e150'],
    links: [
      ...links,
      { ...links[0], rel: 'based_on', turn: 9 },
      { ...links[0], from: 'e0', to: 'e50', turn: 10 },
      { ...links[0], from: 'e100', to: 'e50', turn: 0 },
      { ...links[0], from: 'e150', to: 'e100', turn: 11 },
      { ...links[0], from: 'e151', to: 'e150', turn: 12 },
    ],
  };
  const map = buildPanorama(members, model);
  expect(map.columns.map((c) => c.point.key)).toEqual(['e0', 'e50']);
  const shown = [
    ...map.columns.flatMap((c) => [...c.top, ...c.bottom, ...(c.next ? [c.next] : [])]),
    ...map.remaining.flat(),
  ];
  expect(shown).toHaveLength(5);
  expect(new Set(shown)).toEqual(new Set(map.edges));
  expect(map.remaining.map((g) => g.length).sort()).toEqual([2, 2]);
  const phase = buildPanorama(members, model, phases[2]);
  expect(phase.edges.map((e) => e.link.turn)).toEqual([11]);
  expect(phase.nodes.some((n) => n.key === 'e151')).toBe(false);
});

it('缩放增加可读支线，分歧放上方且保留原始方向，复位仍能定位隐藏事件', () => {
  const model = {
    phases,
    focus: 'e50',
    spine: ['e0', 'e50'],
    links: [
      ...links,
      { ...links[0], from: 'e50', to: 'e51', cross: false, rel: 'contested_by' },
      ...[52, 53, 54].map((i) => ({ ...links[0], from: 'e' + i, to: 'e50', turn: i, rel: 'implements', cross: false })),
    ],
  };
  const show = (id: string) => (
    <MemoryRouter>
      <EvolutionMap
        members={members}
        evolution={model}
        scene="line"
        selectedKey={'meeting_signal:' + id}
        onSelect={vi.fn()}
      />
    </MemoryRouter>
  );
  let tree: ReturnType<typeof create>;
  act(() => {
    tree = create(show('50'));
  });
  const click = (name: string) => act(() => tree.root.findByProps({ 'aria-label': name }).props.onClick());
  const bottom = () => tree.root.findAll((n) => n.props['data-slot'] === 'bottom').map((n) => n.props['data-point']);
  click('放大');
  click('放大');
  expect(tree.root.findByProps({ 'data-point': 'e51' }).props['data-slot']).toBe('top');
  expect(tree.root.findAllByType('a').some((n) => n.props['data-reverse'])).toBe(true);
  expect(bottom()).toEqual(['e52']);
  click('放大');
  expect(bottom()).toEqual(['e52', 'e53']);
  click('复位');
  expect(tree.root.findAllByProps({ className: 'ep-dot-map' })).toHaveLength(1);
  click('放大');
  click('放大');
  expect(bottom()).toEqual(['e52']);
  act(() => tree.update(show('54')));
  expect(bottom()).toEqual(['e54']);
  act(() => tree.unmount());
});

it('模拟 393 件事件、156 条关系和 181 件未关联，折叠不丢证据且搜索命中深层组', async () => {
  const { buildPanorama } = await import('../src/apps/knowledge/evolutionPanorama');
  const sample = { ...links[0], cross: false, rel: 'underpins' };
  const fixture = Array.from({ length: 156 }, (_, i) => ({
    ...sample,
    turn: i + 1,
    from: 'e' + (i < 56 ? i * 2 : i + 55),
    to: 'e' + (i < 56 ? i * 2 + 1 : i + 56),
  }));
  const model = { phases, links: fixture, focus: 'e0' };
  const map = buildPanorama(members, model);
  expect(map.isolated).toHaveLength(181);
  expect(map.remaining).toHaveLength(55);
  const tree = create(
    <MemoryRouter>
      <EvolutionMap
        members={members}
        evolution={model}
        scene="line"
        selectedKey="meeting_signal:99"
        onSelect={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(tree.root.findByProps({ 'data-point': 'e99' }).props['aria-pressed']).toBe(true);
  expect(tree.root.findAll((n) => n.props['data-point'])).toHaveLength(212);
  expect(tree.root.findAll((n) => n.props['data-edge'] !== undefined)).toHaveLength(156);
  act(() => tree.root.findByProps({ 'aria-label': '放大' }).props.onClick());
  act(() => tree.root.findByProps({ 'aria-label': '放大' }).props.onClick());
  expect(tree.root.findAll((n) => n.props['data-point']).length).toBeLessThan(10);
  const clickText = (text: string) =>
    act(() =>
      tree.root
        .findAllByType('button')
        .find((b) => b.children.join('').includes(text))!
        .props.onClick(),
    );
  clickText('展开其余');
  clickText('本组另');
  expect(tree.root.findAllByType('a').filter((n) => n.props.className === 'ep-across')).toHaveLength(156);
  clickText('未关联事件');
  expect(tree.root.findAll((n) => n.props['data-point'] === 'e212')).toHaveLength(1);
  act(() => tree.unmount());
});

it('全景只画有关联的点，点击事件进入卡片，回到全景保留缩放和所选事件', async () => {
  const { SpineViews } = await import('../src/apps/knowledge/SpineViews');
  const model = {
    phases,
    focus: 'e0',
    spine: ['e0', 'e50'],
    links: [
      ...links,
      { ...links[0], from: 'e51', to: 'e50', rel: 'implements', cross: false },
      { ...links[0], from: 'e60', to: 'e61', turn: 11 },
    ],
  };
  const tree = create(
    <MemoryRouter>
      <SpineViews
        mode="causal"
        detail={{ label: '验证', members }}
        stages={[]}
        edges={[]}
        richDetail={{ members, causality: { steps: [], evolution: model } } as never}
        onChange={vi.fn()}
      />
    </MemoryRouter>,
  );
  const hit = (label: string) => act(() => tree.root.findByProps({ 'aria-label': label }).props.onClick());
  const point = (key: string) => tree.root.findByProps({ 'data-point': key });
  expect(tree.root.findAll((n) => n.props['data-point'])).toHaveLength(5);
  expect(tree.root.findAllByProps({ 'data-main': true })).toHaveLength(1);
  expect(tree.root.findByProps({ 'aria-label': '跨会主链' }).findAllByType('button')).toHaveLength(2);
  hit('放大');
  expect(tree.root.findAll((n) => n.props['data-caption'])).not.toHaveLength(0);
  act(() => point('e50').props.onClick());
  expect(tree.root.findByProps({ 'aria-label': '查看原始证据' }).props['data-map-id']).toBe('e50');
  act(() =>
    tree.root
      .findAllByType('button')
      .find((b) => b.children[0] === '全景')!
      .props.onClick(),
  );
  expect(point('e50').props['aria-pressed']).toBe(true);
  expect(tree.root.findByProps({ 'aria-label': '复位' }).children.join('')).toBe('125%');
  expect(tree.root.findByProps({ 'aria-label': '选择业务阶段' }).props.value).toBe('all');
  hit('聚焦阶段 02');
  expect(point('e0').props['data-external']).toBe(true);
  expect(tree.root.findAll((n) => n.props['data-caption'])).not.toHaveLength(0);
  act(() => tree.unmount());
});

it('滑动后未等 scroll 事件派发就进入局部，返回仍还原横纵位置', () => {
  const viewport = { scrollTop: 0, scrollLeft: 0, querySelector: () => null };
  const show = (scene: 'line' | 'local') => (
    <MemoryRouter>
      <EvolutionMap members={members} evolution={{ phases, links, focus: 'e50' }} scene={scene} onSelect={vi.fn()} />
    </MemoryRouter>
  );
  const tree = create(show('line'), { createNodeMock: (el) => (el.props.className === 'ep-window' ? viewport : null) });
  viewport.scrollLeft = 237;
  viewport.scrollTop = 69;
  act(() => tree.update(show('local')));
  viewport.scrollTop = 0;
  viewport.scrollLeft = 0;
  act(() => tree.update(show('line')));
  expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([237, 69]);
  act(() => tree.unmount());
});

it('长链折行、互引和独立汇报均有唯一坐标，无关系阶段不画点', async () => {
  const { layoutDots } = await import('../src/apps/knowledge/evolutionDotLayout');
  const { buildPanorama } = await import('../src/apps/knowledge/evolutionPanorama');
  const model = {
    phases,
    links: [
      ...Array.from({ length: 39 }, (_, i) => ({ ...links[0], from: 'e' + (i + 1), to: 'e' + i })),
      { ...links[0], from: 'e41', to: 'e42' },
      { ...links[0], from: 'e42', to: 'e41' },
      { ...links[0], from: undefined, to: 'e42', rel: 'progresses' },
    ],
  };
  const map = buildPanorama(members, model);
  for (const zoom of [100, 125]) {
    const g = layoutDots(map, false, zoom, 320);
    expect(g.dots.size).toBe(43);
    expect(new Set([...g.dots.values()].map((n) => [n.x, n.y].join(','))).size).toBe(43);
    expect([...g.dots.values()].every((n) => n.x > 0 && n.y > 0 && n.x < g.width && n.y < g.height)).toBe(true);
    expect(map.edges.every((e) => g.dots.has(e.from) && g.dots.has(e.to))).toBe(true);
    expect(layoutDots(buildPanorama(members, model, phases[2]), true, zoom, 320).dots.size).toBe(0);
  }
});
