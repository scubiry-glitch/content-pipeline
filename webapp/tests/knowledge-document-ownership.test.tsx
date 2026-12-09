import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { DocumentOwnershipReview } from '../src/apps/knowledge/DocumentOwnershipReview';

afterEach(() => vi.unstubAllGlobals());

it('一次采用当前范围全部依据充分的建议，显示剩余文档和先例', async () => {
  const onApplied = vi.fn();
  const posts: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://local');
    expect(path.pathname).toBe('/api/v1/knowledge/documents/ownership-review');
    expect(path.searchParams.get('workspaceId')).toBe('sample');
    expect(path.searchParams.get('scopeId')).toBe('scope');
    if (init.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ data: { applied: 1, remaining: 1 } });
    }
    return Response.json({
      data: {
        editable: true,
        fingerprint: 'sample-fingerprint',
        items: [
          {
            id: 'one',
            title: '本期汇报',
            status: 'suggested',
            reason: '正文印证',
            lineKey: 'L',
            lineLabel: '专题汇报',
            examples: ['a', 'b'],
          },
          {
            id: 'two',
            title: '其他材料',
            status: 'clearance',
            reason: '密级冲突',
            lineKey: null,
            lineLabel: null,
            examples: [],
          },
        ],
      },
    });
  });
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => {
      root = create(
        <MemoryRouter>
          <DocumentOwnershipReview
            basePath="/kb"
            ctx={{ workspaceId: 'sample', scopeId: 'scope' }}
            revision={0}
            onApplied={onApplied}
          />
        </MemoryRouter>,
      );
    });
    const page = () => JSON.stringify(root.toJSON());
    expect(page()).toContain('需核实密级');
    expect(page()).toContain('/kb/nodes/a?kind=document');
    expect(posts).toHaveLength(0);
    await act(async () => {
      await root.root.findByType('button').props.onClick();
    });
    expect(posts).toEqual([{ fingerprint: 'sample-fingerprint' }]);
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(page()).toContain('已回读确认 1 份归属，剩余 1 份待复核');
  } finally {
    if (root) act(() => root.unmount());
  }
});
