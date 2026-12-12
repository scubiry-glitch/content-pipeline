import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { RunsPage } from '../src/apps/knowledge/RunsPage';
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ user: { isSuperAdmin: false } }) }));
const session = vi.hoisted(() => ({ workspaceId: 'alpha', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => session }));
it('运行页切换工作区时清掉旧记录，并明确展示旧库状态', async () => {
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    urls.push(input);
    if (input.includes('/reorg/events')) return new Response(JSON.stringify({ events: [] }));
    const tracked = input.includes('workspaceId=alpha');
    return new Response(
      JSON.stringify({
        tracking: tracked,
        total: tracked ? 1 : 0,
        runs: tracked
          ? [
              {
                id: 'r',
                task: 'self_heal',
                status: 'failed',
                startedAt: '2026-12-07T00:00:00Z',
                finishedAt: '2026-12-07T00:00:01Z',
                counts: {},
              },
            ]
          : [],
        latest: [],
        daily: [],
        receipts: [],
      }),
    );
  });
  let root!: ReturnType<typeof create>;
  const view = () => (
    <MemoryRouter>
      <RunsPage />
    </MemoryRouter>
  );
  try {
    await act(async () => {
      root = create(view());
    });
    expect(JSON.stringify(root.toJSON())).toContain('2026-12-07');
    session.workspaceId = 'beta';
    await act(async () => {
      root.update(view());
    });
    expect(JSON.stringify(root.toJSON())).not.toContain('2026-12-07');
    expect(JSON.stringify(root.toJSON())).toContain('尚未启用运行记录');
    expect(urls.at(-1)).toContain('workspaceId=beta');
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});
it('文档页按范围读取，设为关键和移出故事线后刷新，详情保留来源类型', async () => {
  const { DocumentsPage, NodeDetailPage } = await import('../src/apps/knowledge/KnowledgeOpsPages');
  const { Route, Routes } = await import('react-router-dom');
  session.workspaceId = 'one';
  const node = {
    id: 'a',
    kind: 'document',
    title: '验收文档',
    signalTier: 'medium',
    pinned: false,
    lineKeys: ['line'],
    subjects: [],
    parties: [],
    facets: [],
  };
  const calls: { path: string; method: string; body: any }[] = [];
  vi.stubGlobal('fetch', async (input, init) => {
    const u = new URL(input, 'http://local'),
      body = init.body && JSON.parse(init.body);
    calls.push({ path: u.pathname, method: init.method, body });
    if (init.method === 'PATCH') {
      if (u.pathname.endsWith('/pin')) node.pinned = body.pinned;
      else node.lineKeys = body.included ? ['line'] : [];
      return new Response('{}');
    }
    const lines = node.lineKeys.map((key) => ({ key, label: '验收线', subjects: ['试点主体'] }));
    if (u.pathname.endsWith('/evidence')) {
      expect(u.searchParams.get('kind')).toBe('document');
      return new Response(
        JSON.stringify({
          data: {
            node,
            editable: true,
            lines,
            choices: [{ key: 'line', label: '验收线' }],
            points: [{ unit: 'paragraph', index: 1, text: '实际原文' }],
            summary: '',
            upstream: [],
            analysis: { fiveW2H: {}, consensus: [], divergence: [], tensions: [], claims: [] },
          },
        }),
      );
    }
    if (u.pathname.endsWith('/nodes/a')) {
      expect(u.searchParams.get('scopeId')).toBe('scope');
      // getNodeDetail 期待 { data: <单个 node> }
      return new Response(JSON.stringify({ data: node, meta: null }));
    }
    expect(u.searchParams.get('workspaceId')).toBe('one');
    expect(u.searchParams.get('scopeId')).toBe('scope');
    return new Response(JSON.stringify({ data: { items: [node], total: 1, editable: true, lines } }));
  });
  let root!: ReturnType<typeof create>;
  const click = async (label: string) =>
    act(async () => {
      await root.root
        .findAllByType('button')
        .find((b) => b.children.includes(label))!
        .props.onClick();
    });
  try {
    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/kb/documents?scopeId=scope']}>
          <Routes>
            {/* 文档列表 → 点标题按钮 navigate 详情（壳外 basePath 默认 /knowledge） */}
            <Route path="/kb/documents" element={<DocumentsPage />} />
            <Route path="/knowledge/nodes/:id" element={<NodeDetailPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(
      root.root.findAllByType('button').some((b) => b.children.includes('验收文档')),
    ).toBe(true);
    await click('设为关键');
    expect(node.pinned).toBe(true);
    await click('×');
    expect(node.lineKeys).toHaveLength(0);
    // 点击文档标题进入详情页（同 renderer 内的真实导航）
    await click('验收文档');
    expect(JSON.stringify(root.toJSON())).toContain('实际原文');
    expect(root.root.findAllByType('a').map(a => a.props.href)).toContain('/kb/documents?scopeId=scope');
    await click('确认纳入');
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
      { pinned: true },
      { id: 'a', kind: 'document', included: false },
      { id: 'a', kind: 'document', included: true },
    ]);
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});
it('概念页通过工作区入口新增议题、改名、挂载并撤回', async () => {
  const { ConceptsPage } = await import('../src/apps/knowledge/ConceptsPage');
  session.workspaceId = 'two';
  const entries = [{ id: 'axis', name: '交付', kind: 'axis', axis: 'projects', parentId: null }];
  let mounts: object[] = [];
  vi.stubGlobal('fetch', async (input, init) => {
    const u = new URL(input, 'http://local');
    expect(u.searchParams.get('workspaceId')).toBe('two');
    const body = init.body && JSON.parse(init.body);
    if (init.method === 'POST') {
      entries.push({ id: 'topic', name: body.name, kind: 'topic', axis: null as any, parentId: null });
      return new Response('{"id":"topic"}');
    }
    if (init.method === 'PATCH') {
      if (u.pathname.endsWith('/mounts')) mounts = body.active ? [{ topic_id: 'topic', node_id: 'axis' }] : [];
      else entries[1].name = body.name;
      return new Response('{}');
    }
    return new Response(JSON.stringify({ entries, mounts, rules: [] }));
  });
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => {
      root = create(
        <MemoryRouter>
          <ConceptsPage />
        </MemoryRouter>,
      );
    });
    const change = (i: number, v: string) =>
      act(() => root.root.findAllByType('input')[i].props.onChange({ target: { value: v } }));
    const submit = async (i: number) =>
      act(async () => {
        root.root.findAllByType('form')[i].props.onSubmit({ preventDefault() {} });
      });
    change(1, '验收议题');
    await submit(0);
    change(2, '交付议题');
    await submit(1);
    expect(entries[1].name).toBe('交付议题');
    for (const label of ['确认挂载', '移出挂载']) {
      await act(async () => {
        await root.root
          .findAllByType('button')
          .find((b) => b.children.includes(label))!
          .props.onClick();
      });
      expect(mounts.length).toBe(label === '确认挂载' ? 1 : 0);
    }
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});
it('入库页从四个本地接口取数，跨页时分别保留关键引用和失败记录的游标', async () => {
  const { IngestPage } = await import('../src/apps/knowledge/IngestPage');
  const calls: URL[] = [];
  vi.stubGlobal('fetch', async (input) => {
    const u = new URL(input, 'http://local');
    calls.push(u);
    const page = u.pathname.split('/').at(-1);
    const data =
      page === 'progress'
        ? {
            meeting: { ingested: 2 },
            document: { ingested: 4, archiveRecords: 5, cited: 2, factsDeferred: 2 },
            discussion: { ingested: 0, sourceConnected: false },
          }
        : page === 'daily'
          ? [{ day: '2026-12-01', meeting: 1, document: 2, discussion: 0 }]
          : page === 'pins' && !Number(u.searchParams.get('offset'))
            ? Array.from({ length: 26 }, (_, i) => ({ origin: '115', key: 'pin' + i, status: 'unresolved' }))
            : [];
    return new Response(JSON.stringify(data));
  });
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => {
      root = create(
        <MemoryRouter>
          <IngestPage />
        </MemoryRouter>,
      );
    });
    expect(calls.map((u) => u.pathname.split('/').at(-1)).sort()).toEqual([
      'daily',
      'failures',
      'pins',
      'progress',
    ]);
    expect(JSON.stringify(root.toJSON())).toContain('尚未连接');
    const next = root.root.findAllByType('button').filter((b) => b.children.includes('下一页'));
    expect(next[1].props.disabled).toBe(true);
    await act(async () => next[0].props.onClick());
    expect(calls.at(-1)?.pathname).toMatch(/\/pins$/);
    expect(calls.at(-1)?.searchParams.get('offset')).toBe('25');
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});

it('文档页支持勾选多篇待归属文档并批量指派到故事线', async () => {
  const { DocumentsPage } = await import('../src/apps/knowledge/KnowledgeOpsPages');
  const { MemoryRouter, Route, Routes } = await import('react-router-dom');
  session.workspaceId = 'one';
  const mk = (id: string) => ({
    id, kind: 'document', title: '待归属 ' + id, signalTier: 'medium', pinned: false,
    lineKeys: [], subjects: [], parties: [], facets: [],
  });
  const patches: { path: string; body: any }[] = [];
  vi.stubGlobal('fetch', async (input: any, init: any) => {
    const u = new URL(input, 'http://local');
    if (init?.method === 'PATCH') {
      patches.push({ path: u.pathname, body: JSON.parse(init.body) });
      return new Response('{}');
    }
    if (u.pathname.endsWith('/storylines')) {
      return new Response(JSON.stringify({ data: { items: [{ key: 'line-a', label: '目标线' }], total: 1 } }));
    }
    return new Response(JSON.stringify({ data: { items: [mk('d1'), mk('d2')], total: 2, editable: true, lines: [] } }));
  });
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/kb/documents?scopeId=scope']}>
          <Routes>
            <Route path="/kb/documents" element={<DocumentsPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    // 勾选两行的选择框
    const boxes = root.root.findAll(({ props, type }) => type === 'input' && props.type === 'checkbox' && props['aria-label']?.startsWith('选择文档'));
    expect(boxes).toHaveLength(2);
    await act(async () => boxes.forEach((b) => b.props.onChange()));
    // 选择目标线并提交
    const select = root.root.findByProps({ 'aria-label': '批量指派目标故事线' });
    await act(async () => select.props.onChange({ target: { value: 'line-a' } }));
    await act(async () => root.root.findByProps({ 'aria-label': '批量指派提交' }).props.onClick());
    expect(patches).toEqual([
      { path: '/api/v1/knowledge/storylines/line-a/members', body: { kind: 'document', id: 'd1', included: true } },
      { path: '/api/v1/knowledge/storylines/line-a/members', body: { kind: 'document', id: 'd2', included: true } },
    ]);
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});

it('运行状况汇总重试会重新查询失败的指标，异常历史响应不会使页面崩溃', async () => {
  const { RunsStatusPage } = await import('../src/apps/knowledge/KnowledgeOpsPages');
  const { knowledgeApi } = await import('../src/apps/knowledge/knowledgeApi');
  const qc = vi.spyOn(knowledgeApi, 'getQcDaily').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ days: [], dimensions: [] });
  vi.spyOn(knowledgeApi, 'getIngestFailures').mockResolvedValue([]);
  vi.spyOn(knowledgeApi, 'getPendingResplits').mockResolvedValue([]);
  vi.spyOn(knowledgeApi, 'getGraph').mockResolvedValue({ data: { reviewCount: 0 } } as any);
  vi.stubGlobal('fetch', async () => Response.json({ items: [] }));
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => { root = create(<MemoryRouter><RunsStatusPage /></MemoryRouter>); });
    expect(JSON.stringify(root.toJSON())).toContain('每日质检暂时不可用');
    await act(async () => { root.root.findAllByType('button').find(b => b.children.includes('重试'))!.props.onClick(); });
    expect(qc).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(root.toJSON())).not.toContain('每日质检暂时不可用');
  } finally {
    act(() => root?.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
