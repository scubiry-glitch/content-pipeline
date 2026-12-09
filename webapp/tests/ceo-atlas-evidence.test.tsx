import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AtlasDecisionEchoes, AtlasTensions } from '../src/apps/ceo/rooms/Compass/ProjectAtlas/EvidencePanels';

afterEach(() => vi.unstubAllGlobals());
const json = (value: unknown) => new Response(JSON.stringify(value));

it('回声显示原判断、后续事实及可追溯来源，未绑定会议时保留判断', async () => {
  const echo = { id: '1', lineName: '结算', hypothesis: '首月可结算', fact: '已完成首笔', fate: 'confirm', updatedAt: '2026-12-01', meetingId: 'm1' };
  vi.stubGlobal('fetch', vi.fn(async () => json({ items: [echo, { ...echo, id: '2', fate: 'pending', fact: null, meetingId: null }] })));
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(<MemoryRouter><AtlasDecisionEchoes /></MemoryRouter>); });
  expect(root.root.findAllByType('dd').map(e => e.children.join(''))).toEqual(['首月可结算', '已完成首笔', '首月可结算', '尚未记录后续事实。']);
  expect(root.root.findAllByType('a').map(a => a.props.href)).toEqual(['/meeting/m1/a']);
  act(() => root.unmount());
});

it('张力格子打开对应项目与参与人的来源，取消选择恢复工作区记录', async () => {
  const cell = { projectId: 'p', projectName: '项目甲', personId: 'a', personName: '甲', count: 3 };
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/tensions')) return json({ cells: [cell] });
    const selected = url.endsWith('?projectId=p&personId=a');
    const id = selected ? 'filtered' : 'latest';
    return json({ total: selected ? 3 : 9, items: [{ id, meetingId: id, meetingTitle: '复盘', meetingDate: '2026-12-01', topic: '排期分歧' }] });
  });
  vi.stubGlobal('fetch', fetcher);
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(<MemoryRouter><AtlasTensions /></MemoryRouter>); });
  const link = () => root.root.findByType('a').props.href;
  const button = () => root.root.findByProps({ 'aria-label': '项目甲 · 甲 · 3 条分歧' });
  expect(link()).toBe('/meeting/latest/a?dim=tension');
  await act(async () => { button().props.onClick(); });
  expect(button().props['aria-pressed']).toBe(true);
  expect(link()).toBe('/meeting/filtered/a?dim=tension');
  await act(async () => { button().props.onClick(); });
  expect(link()).toBe('/meeting/latest/a?dim=tension');
  act(() => root.unmount());
});

it('单个请求失败可重试，空工作区只显示真实空态', async () => {
  let fail = true;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/echoes') && fail) return new Response(null, { status: 503 });
    return json(url.endsWith('/tensions') ? { cells: [] } : { items: [], total: 0 });
  }));
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(<MemoryRouter><AtlasDecisionEchoes /><AtlasTensions /></MemoryRouter>); });
  expect(JSON.stringify(root.toJSON())).toContain('读取失败');
  expect(JSON.stringify(root.toJSON())).toContain('当前工作区还没有会议分歧记录');
  fail = false;
  await act(async () => { root.root.findByType('button').props.onClick(); });
  expect(JSON.stringify(root.toJSON())).toContain('当前工作区还没有决策回声');
  expect(root.root.findAllByType('a')).toHaveLength(0);
  act(() => root.unmount());
});
