import React from 'react';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { ResearchProductsPage } from '../src/apps/knowledge/ResearchProductsPage';

const ctx = vi.hoisted(() => ({
  ws: { id: '98', role: 'owner' },
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ currentWorkspace: ctx.ws }) }));
vi.mock('../src/apps/knowledge/KnowledgeNavBar', () => ({ KnowledgeNavBar: () => null }));
vi.mock('../src/api/client', () => ({
  default: { get: ctx.get, post: ctx.post, put: ctx.put },
  BASE_URL: '/api/v1',
}));

it('switching workspaces clears selected issues and rejects stale responses from the prior workspace', async ({ onTestFinished }) => {
  vi.stubGlobal('window', { location: { search: '' } });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  let pending: ((v: any) => void) | undefined;
  const config = {
    enabled: true,
    owner: '编辑',
    scope: '本区业务',
    rules: '来源绑定',
    timezone: 'Asia/Shanghai',
    scheduledAt: null,
    cutoff: '07:00',
    channels: [],
    approverRoles: ['owner'],
    delivery: { mode: 'shadow', account: null, chat: null },
  };
  ctx.get.mockImplementation(async (path: string) => {
    const ws = ctx.ws.id;
    if (path.endsWith('/products'))
      return {
        products: [{ product: ws === '98' ? 'learning' : 'credit-daily', revision: 1, config }],
        templates: {},
      };
    if (path.endsWith('/runs'))
      return [
        { id: ws, issue_date: '2026-12-08', product: 'learning', kind: 'topics', state: 'ready', version: 1 },
      ];
    return new Promise((resolve) => {
      pending = resolve;
    });
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<ResearchProductsPage />);
  });
  const row = tree.root.findAllByType('button').find((b) => b.props['aria-pressed'] === false)!;
  await act(async () => {
    row.props.onClick();
  });
  ctx.ws = { id: '99', role: 'member' };
  await act(async () => {
    tree.update(<ResearchProductsPage />);
  });
  await act(async () =>
    pending?.({
      id: '98',
      result: {},
      input: { config, topic: { title: '98 私有论点' } },
      artifacts: [],
      receipts: [],
    }),
  );
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain('消费金融日报');
  expect(text).not.toContain('98 私有论点');
  expect(text).not.toContain('产品设置');
  await act(async () => tree.unmount());
});
