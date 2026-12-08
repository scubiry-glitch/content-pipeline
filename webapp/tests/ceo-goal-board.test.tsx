import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, it, expect, vi } from 'vitest';
import { GoalEvidencePanel as GoalBoardPanel } from '../src/apps/ceo/planning/GoalEvidencePanel';
let root: ReturnType<typeof create>;
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
it('规划台只读 App 2，维度、分页和来源链接带当前范围；切区丢弃晚到的结果', async () => {
  let release = () => {};
  const urls: URL[] = [];
  const render = (ws: string) => (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <GoalBoardPanel workspaceId={ws} scopeId="s" />
    </MemoryRouter>
  );
  vi.stubGlobal('fetch', async (input: string, opts: RequestInit) => {
    const u = new URL(input, 'http://local');
    expect(opts.method).toBe('GET');
    expect(u.pathname).toBe('/api/v1/knowledge/goal-board');
    expect(u.searchParams.get('scopeId')).toBe('s');
    urls.push(u);
    const ws = u.searchParams.get('workspaceId'),
      section = u.searchParams.get('section');
    if (u.searchParams.get('offset') === '25' && ws === 'w')
      await new Promise<void>((r) => {
        release = r;
      });
    const summary = { lines: 1, confirmed: 1, highTensions: 1, tensions: 2, pendingFacts: 27 };
    const goal = {
      key: 'route:issued',
      label: '合同验收',
      dimensions: ['战术'],
      subjects: ['海港'],
      goal: '确认回执' + ws,
      confirmed: true,
      status: 'active',
      members: 3,
      lastAt: null,
      highTensions: 1,
      pendingFacts: 1,
      riskAlerts: [],
    };
    const item = {
      text: '需复核尾款' + ws,
      status: '待核验',
      evidence: '合同附录',
      node: { kind: 'document', id: 'doc', title: '回执单' },
      lineKeys: [],
      dimensions: ['战术'],
    };
    return new Response(
      JSON.stringify({
        data: {
          summary,
          total: section === 'goals' ? 1 : 27,
          limit: 25,
          offset: Number(u.searchParams.get('offset')),
          goals: section === 'goals' ? [goal] : [],
          items: section === 'goals' ? [] : [item],
        },
        meta: { source: 'staged', display_state: 'ok', freshness: null, proposed_relation_count: 0 },
      }),
    );
  });
  await act(async () => {
    root = create(render('w'));
  });
  const screen = () => JSON.stringify(root.toJSON());
  expect(screen()).toContain('确认回执w');
  const by = (a: string) => root.root.findByProps({ 'aria-label': a });
  expect(
    root.root
      .findAllByType('a')
      .some((a) => a.props.href.includes('/knowledge/storylines/route%3Aissued?scopeId=s')),
  ).toBe(true);
  await act(async () => by('筛选目标维度').props.onChange({ target: { value: '战术' } }));
  expect(urls.at(-1)?.searchParams.get('dimension')).toBe('战术');
  await act(async () => by('待核查事实').props.onClick());
  expect(screen()).toContain('合同附录');
  expect(
    root.root
      .findAllByType('a')
      .some((a) => a.props.href.includes('/knowledge/nodes/doc?kind=document&scopeId=s')),
  ).toBe(true);
  await act(async () => by('下一页').props.onClick());
  await act(async () => root.update(render('next')));
  await act(async () => release());
  expect(screen()).not.toContain('需复核尾款w');
  expect(urls.at(-1)?.searchParams.get('workspaceId')).toBe('next');
});
