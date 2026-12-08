import React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, it, vi, expect } from 'vitest';
import { TopicCandidatePanel } from '../src/apps/ceo/planning/TopicCandidatePanel';
let root: ReturnType<typeof create>;
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
it('规划台按范围展示证据、三轴建议，逐条提交人工决定并重读队列', async () => {
  const calls: { url: string; body?: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    const u = new URL(url, 'http://local');
    expect(u.searchParams.get('workspaceId')).toBe('w');
    calls.push({ url, body: opts.body && JSON.parse(String(opts.body)) });
    const decided = opts.method === 'PATCH';
    if (decided) expect(u.searchParams.get('scopeId')).toBe('s');
    return new Response(
      JSON.stringify(
        decided
          ? { changed: 1 }
          : {
              available: true,
              items:
                calls.length > 1
                  ? []
                  : [
                      {
                        scopeId: 's',
                        scopeName: '上海',
                        topicId: 't',
                        name: '交付',
                        axes: [{ axis: 'projects', name: '项目甲', state: 'proposed' }],
                        questions: [{ id: 'q', text: '交付是否延期', origin: 'rule' }],
                      },
                    ],
            },
      ),
    );
  });
  await act(async () => {
    root = create(<TopicCandidatePanel workspaceId="w" scopeId={null} />);
  });
  const screen = () => JSON.stringify(root.toJSON());
  expect(screen()).toContain('交付是否延期');
  expect(screen()).toContain('项目甲');
  expect(screen()).toContain('上海');
  await act(async () => root.root.findByProps({ 'aria-label': '确认归属：交付是否延期' }).props.onClick());
  expect(calls[1].body).toEqual({ questionIds: ['q'], state: 'confirmed' });
  expect(calls).toHaveLength(3);
  expect(screen()).toContain('暂无待确认议题');
});
