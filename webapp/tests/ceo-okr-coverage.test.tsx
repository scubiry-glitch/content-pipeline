import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import { OkrLinksPanel as OkrCoveragePanel } from '../src/apps/ceo/planning/OkrLinksPanel';

it('规划台展示实际链接、缺线锚点和需补证据的 KR，跨区只显示新结果', async () => {
  let reply!: () => void;
  const mount = (ws: string) => (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <OkrCoveragePanel workspaceId={ws} scopeId="scope" />
    </MemoryRouter>
  );
  vi.stubGlobal('fetch', async (input: string, opts: RequestInit) => {
    const u = new URL(input, 'http://local');
    expect(opts.method).toBe('GET');
    expect(u.pathname).toBe('/api/v1/knowledge/okr-coverage');
    expect(u.searchParams.get('scopeId')).toBe('scope');
    const id = u.searchParams.get('workspaceId');
    if (id === 'slow')
      await new Promise<void>((r) => {
        reply = r;
      });
    const anchors = [
      {
        id: 'a',
        label: '议题甲',
        state: 'active',
        links: [
          { key: 'first', label: '主线', memberCount: 3, preferred: true },
          { key: 'second', label: '候选线', memberCount: 1, preferred: false },
        ],
      },
      { id: 'b', label: '议题乙', state: 'active', links: [] },
    ];
    return new Response(
      JSON.stringify({
        data: {
          summary: { total: 2, covered: 1, partial: 0, missing: 1 },
          objectives: [
            {
              id: 'o',
              title: '目标' + id,
              groupTitle: '团队',
              krs: [
                {
                  id: 'k',
                  title: '结果甲',
                  target: '交付',
                  status: 'covered',
                  activeAnchors: 2,
                  linkCount: 2,
                  strongLinks: 1,
                  anchors,
                },
                {
                  id: 'k2',
                  title: '结果乙',
                  status: 'missing',
                  activeAnchors: 1,
                  linkCount: 0,
                  strongLinks: 0,
                  anchors: [anchors[1]],
                },
              ],
            },
          ],
        },
        meta: { source: 'staged', display_state: 'ok', freshness: null, proposed_relation_count: 0 },
      }),
    );
  });
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => {
      root = create(mount('one'));
    });
    const screen = () => JSON.stringify(root.toJSON());
    expect(screen()).toContain('结果甲');
    expect(screen()).toContain('尚无故事线');
    expect(root.root.findAllByType('a')[0].props.href).toBe('/knowledge/storylines/first?scopeId=scope');
    await act(async () => root.root.findByType('input').props.onChange({ target: { checked: true } }));
    expect(screen()).not.toContain('结果甲');
    expect(screen()).toContain('结果乙');
    await act(async () => root.update(mount('slow')));
    await act(async () => root.update(mount('two')));
    await act(async () => reply());
    expect(screen()).toContain('目标two');
    expect(screen()).not.toContain('目标slow');
  } finally {
    if (root) act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
