import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceQcCardPage as QcCardPage } from '../src/apps/knowledge/WorkspaceQcCardPage';
const ctx = vi.hoisted(() => ({ workspaceId: 'a', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ctx }));
let root: ReturnType<typeof create>;
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
const ui = () => (
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <QcCardPage />
  </MemoryRouter>
);
const shown = () => JSON.stringify(root.toJSON());
it('展示七维参照、偏差、日快照与增删，迟到的上一工作区结果不会复现', async () => {
  const requests: { ws: string | null; method: string; body?: any }[] = [];
  const row = {
    id: 'g',
    kind: 'document',
    target_id: 'd',
    title: '甲区验收样本',
    expected_score: 4,
    expected_tier: 'high',
    rubric_notes: '可查原文',
    tags: ['content'],
  };
  const dim = {
    key: 'gold_content',
    label: '内容范例符合率',
    raw: { num: 0, den: 1 },
    value: 0,
    score: 0,
    status: 'warn',
  };
  let rows = [row],
    lag = false,
    finish = () => {};
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const u = new URL(url, 'http://local');
    const ws = u.searchParams.get('workspaceId');
    requests.push({ ws, method: options.method!, body: options.body && JSON.parse(String(options.body)) });
    const reply = (v: unknown) => new Response(JSON.stringify(v));
    if (u.pathname.endsWith('/daily')) return reply({ dimensions: [], days: [] });
    if (u.pathname.endsWith('/history')) {
      if (lag && ws === 'a')
        await new Promise<void>((r) => {
          finish = r;
        });
      const own = ws === 'a' ? rows : [];
      return reply({
        editable: true,
        history: {
          trend: 'regressing',
          deltaOverall: -5,
          windowDays: 2,
          series: [
            { day: '2026-12-07', overall: 85, delta: null },
            { day: '2026-12-08', overall: 80, delta: -5 },
          ],
        },
        rubric: [{ id: 'content', name: '内容', step: 'S3', positive: '多源支撑', negative: '堆砌标题' }],
        goldStandards: own,
        evaluation: {
          total: own.length,
          evaluated: own.length,
          matched: 0,
          driftCount: own.length,
          items: own.map((s) => ({ id: s.id, passed: false, actualScore: 2, actualTier: 'low' })),
        },
        calibration: [{ day: '2026-12-08', dimensions: [dim] }],
      });
    }
    if (options.method === 'DELETE') rows = [];
    if (options.method === 'POST') rows = [row];
    return reply({});
  });
  ctx.workspaceId = 'a';
  await act(async () => {
    root = create(ui());
  });
  expect(shown()).toContain('甲区验收样本');
  expect(shown()).toContain('多源支撑');
  expect(shown()).toContain('2026-12-08');
  expect(shown()).toContain('2026-12-07');
  const button = (label: string) => root.root.findByProps({ 'aria-label': label });
  await act(async () => {
    button('移除 甲区验收样本').props.onClick();
  });
  expect(requests.some((r) => r.method === 'DELETE' && r.ws === 'a')).toBe(true);
  expect(shown()).not.toContain('甲区验收样本');
  lag = true;
  for (const [label, value] of [
    ['目标 ID', 'd'],
    ['范例名称', '甲区验收样本'],
  ])
    await act(async () => button(label).props.onChange({ target: { value } }));
  await act(async () => button('保存范例').props.onClick());
  expect(requests.some((r) => r.method === 'POST' && r.ws === 'a' && r.body.tags.includes('content'))).toBe(
    true,
  );
  ctx.workspaceId = 'b';
  await act(async () => root.update(ui()));
  await act(async () => finish());
  expect(shown()).not.toContain('甲区验收样本');
  expect(requests.every((r) => r.ws === 'a' || r.ws === 'b')).toBe(true);
});
