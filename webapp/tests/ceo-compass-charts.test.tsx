import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { Astrolabe } from '../src/apps/ceo/rooms/Compass/Astrolabe';
import { StrategicEchoSankey } from '../src/apps/ceo/rooms/Compass/StrategicEchoSankey';

afterEach(() => vi.unstubAllGlobals());

it('星盘保留方向、指针与所有星点，密集扇区翻页后仍能读到完整名称', () => {
  const nodes = Array.from({ length: 25 }, (_, i) => ({
    id: String(i), name: '战略方向的完整长名称' + i, kind: 'main' as const,
  }));
  const root = create(<Astrolabe nodes={nodes} />);
  const markers = () => root.root.findAllByProps({ className: 'astro-marker' });
  expect(markers()).toHaveLength(18);
  expect(root.root.findByProps({ className: 'astro-needle' })).toBeTruthy();
  const coordinates = root.root.findAllByProps({ className: 'astro-star main' }).map(g => g.props.transform.match(/[\d.]+/g).map(Number));
  for (let i = 0; i < coordinates.length; i++) {
    for (const other of coordinates.slice(i + 1)) expect(Math.hypot(coordinates[i][0] - other[0], coordinates[i][1] - other[1])).toBeGreaterThan(28);
  }
  act(() => root.root.findAllByType('button').find(b => b.children.includes('下一页'))!.props.onClick());
  expect(markers()).toHaveLength(7);
  act(() => root.root.findAllByProps({ className: 'astro-star main' })[6].props.onClick());
  expect(root.root.findByProps({ 'aria-live': 'polite' }).children.join('')).toContain(nodes[24].name);
  root.unmount();
});

it('桑基图保留跨战略线的三列流带，分页与结果筛选保留全部回响和来源', async () => {
  const lines = ['a', 'b', 'c'].map(id => ({ id, name: id, kind: 'main', status: 'active' }));
  const echoes = Array.from({length: 17}, (_, i) => ({ id: 'e' + i, line_id: lines[i % 3].id,
    hypothesis_text: '假设' + i, fact_text: i === 16 ? null : '对应事实' + i,
    fate: i === 16 ? 'pending' : 'confirm', source_meeting_id: 'm' + i }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    new Response(JSON.stringify({ items: url.includes('/echos?') ? echoes : lines }))));
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(<MemoryRouter><StrategicEchoSankey /></MemoryRouter>); });
  const chart = () => root.root.findByProps({ className: 'sankey-chart' });
  const button = (s: string) => root.root.findAllByType('button').find(b => b.children.includes(s))!;
  const seen = new Set<string>();
  for (let p = 0; p < 3; p++) {
    const nodes = chart().findAllByType('button');
    for (const node of nodes) if (node.props.title.startsWith('假设')) seen.add(node.props.title);
    if (p === 0) expect(nodes.filter(n => n.props.className.includes(' main'))).toHaveLength(3);
    if (p < 2) act(() => button('下一页').props.onClick());
  }
  expect(seen.size).toBe(17);
  act(() => root.root.findByProps({className:'sankey-legend'}).findByProps({className:'pending'}).props.onClick());
  expect(chart().findAllByType('path')).toHaveLength(1);
  expect(root.root.findByType('a').props.href).toBe('/meeting/m16/a');
  root.unmount();
});
