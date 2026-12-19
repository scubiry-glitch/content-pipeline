import { it, expect } from 'vitest';
import { storylineSections, storylineView } from '../src/apps/knowledge/storylineNavigation';
import { angleHref } from '../src/apps/knowledge/angleApi';
it('切换视角保留范围，清理旧线，回目录不残留视角', () => {
  const p = new URLSearchParams('scopeId=s&line=old&tab=execution&angle=x&q=q');
  expect(angleHref('a', 's')).toBe('/kb/storylines?scopeId=s&angle=a');
  expect(storylineView(p)).toBe('angle');
  expect(storylineSections(p)[0].to).toBe('/kb/storylines?scopeId=s');
});

import { act, create } from 'react-test-renderer';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { GraphSuggestions, AngleTabs } from '../src/apps/knowledge/AngleTabs';
import { RouteImpact } from '../src/apps/knowledge/RouteImpact';
import { knowledgeRequest } from '../src/apps/knowledge/knowledgeApi';
import { storiesApi } from '../src/apps/knowledge/storiesApi';
vi.mock('../src/apps/knowledge/knowledgeApi', () => ({ knowledgeRequest: vi.fn(), knowledgeHeaders: () => ({ Authorization: 'Bearer demo' }) }));
vi.mock('../src/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ currentWorkspace: { id: 'w' }, user: { id: 'u' } }),
}));
const mock = vi.mocked(knowledgeRequest);
const id = 'c'.repeat(64);
const rec = {
  id,
  title: '跨会引用 · 试点验收',
  count: 2,
  version: 'd'.repeat(64),
  anchor: { meetingId: 'a', turn: 4 },
  examples: [
    { key: 'train', label: '培训', citation: { meetingId: 'b', turn: 3 } },
    { key: 'open', label: '开业', citation: { meetingId: 'c', turn: 2 } },
  ],
};
it('图谱试读时不写入，固定仅写本人的查询引用，进入同范围的故事线页签', async () => {
  let saved = false;
  mock.mockReset().mockImplementation(async (path, method, _signal, body) => {
    if (method === 'PATCH') {
      expect(body).toEqual({ revision: 0, action: { action: 'pin', id } });
      saved = true;
      return { data: { revision: 1 } };
    }
    return {
      data: {
        pins: saved ? [rec] : [],
        revision: saved ? 1 : 0,
        current: saved ? rec : undefined,
        suggestions: saved ? [] : [rec],
        groups: [],
      },
    };
  });
  let tree!: ReturnType<typeof create>;
  function Here() {
    return <span>{useLocation().search}</span>;
  }
  await act(async () => {
    tree = create(
      <MemoryRouter initialEntries={['/kb/graph?scopeId=s']}>
        <Routes>
          <Route
            path="/kb/graph"
            element={<GraphSuggestions open ctx={{ workspaceId: 'w', scopeId: 's' }} />}
          />
          <Route
            path="/kb/storylines"
            element={
              <>
                <AngleTabs />
                <Here />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );
  });
  expect(saved).toBe(false);
  expect(tree.root.findAllByType('a').map((a) => a.props.href)).toContain('/kb/graph?scopeId=s&angle=' + id);
  expect(tree.root.findAllByType('a').filter((a) => a.props.href.includes('turn='))).toHaveLength(3);
  await act(async () => {
    await tree.root
      .findAllByType('button')
      .find((b) => b.children[0] === '固定到故事线')!
      .props.onClick();
  });
  expect(saved).toBe(true);
  expect(tree.root.findByProps({ 'aria-current': 'page' }).props.title).toBe(rec.title);
  expect(tree.root.findAllByType('span').some((n) => n.children[0] === '?scopeId=s&angle=' + id)).toBe(true);
  expect(mock.mock.calls.every(([p]) => p.includes('workspaceId=w&scopeId=s'))).toBe(true);
  act(() => tree.unmount());
});
it('搜索、指定来源和翻页不会退出视角，详情深链仍可单列', async () => {
  mock.mockReset().mockResolvedValue({ data: {} });
  const c = new AbortController();
  await storiesApi.index(
    { workspaceId: 'w', scopeId: 's', angle: id, source: 'meeting_signal' },
    '验收',
    'line',
    30,
    c.signal,
  );
  const url = new URL(mock.mock.calls[0][0], 'http://local');
  expect(url.pathname).toEqual('/knowledge/storylines/angles/' + id);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    scopeId: 's',
    source: 'meeting_signal',
    q: '验收',
    first: 'line',
    offset: '30', aggregate:'1',
  });
  expect(mock.mock.calls[0][2]).toBe(c.signal);
});
it('规则预览只发 GET 请求，区分来源变更、索引与引用', async () => {
  mock.mockReset().mockImplementation(async (path) => ({
    data: {
      stats: [{ id: 'a', label: '回款', matched: 2, selected: 1, overlap: 1 }],
      total: 0,
      samples: [],
      impact: path.includes('rule=a')
        ? {
            before: 4,
            after: 3,
            same: 1,
            partial: 0,
            moved: 1,
            lost: 1,
            gained: 0,
            indexLost: 1,
            indexAdded: 0,
            krIds: ['KR1'],
            affected: [{ key: 'a', label: '回款', current: true, indexChange: '退出' }],
          }
        : undefined,
    },
  }));
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <RouteImpact workspaceId="w" scopeId="s" />
      </MemoryRouter>,
    );
  });
  await act(async () => {
    tree.root.findByType('button').props.onClick();
  });
  expect(JSON.stringify(tree.toJSON())).toContain('KR1');
  expect(mock.mock.calls.every(([p, m]) => m === 'GET' && p.includes('scopeId=s'))).toBe(true);
  act(() => tree.unmount());
});

import { AngleEvidence } from '../src/apps/knowledge/AngleTabs';
it('长期视角只展示命中事实，旧决定折叠为线索，模型只在核对材料并确认后调用', async () => {
  const suggestion = {
    ...rec,
    anchor: undefined,
    kind: 'business',
    title: '设备验收',
    meetings: 2,
    facts: 4,
    examples: rec.examples.map((m) => ({ ...m, text: m.label + '交付验收' })),
  };
  const catalog = {
    revision: 1,
    pins: [],
    groups: [],
    suggestions: [suggestion],
    clues: [rec],
    review: {
      revision: rec.version,
      packet: [{ topic: '设备验收', facts: [{ id: 1, text: '设备验收材料', meeting: 1, line: 1 }] }],
    },
  };
  mock.mockReset().mockImplementation(async (_path, method) => ({
    data: method === 'POST' ? { status: 'generated' } : catalog,
  }));
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <GraphSuggestions open ctx={{ workspaceId: 'w', scopeId: 's' }} />
      </MemoryRouter>,
    );
  });
  const item = tree.root.findAllByType('article')[0];
  const trial = item.findAllByType('a').find(n => n.children[0] === '试读')!;
  expect(trial.props.href).toBe('/kb/graph?scopeId=s&angle=' + id + '&line=angle%3A' + id);
  expect(item.findAllByType('a')[0].props.href).toBe(trial.props.href);
  expect(JSON.stringify(tree.toJSON())).toContain('2 场独立会议');
  expect(JSON.stringify(tree.toJSON())).toContain('持续性待验证');
  expect(JSON.stringify(tree.toJSON())).toContain('关联线索');
  expect(mock.mock.calls.every((r) => r[1] === 'GET')).toBe(true);
  const send = () => tree.root.findAllByType('button').find((b) => b.children[0] === '确认发送并归纳')!;
  expect(send().props.disabled).toBe(true);
  await act(async () => {
    tree.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } });
  });
  await act(async () => {
    await send().props.onClick();
  });
  expect(mock).toHaveBeenCalledWith(
    '/knowledge/storylines/angles/review?workspaceId=w&scopeId=s',
    'POST',
    undefined,
    { confirmed: true, revision: rec.version },
  );
  act(() => tree.unmount());
});
it('试读展示具体证据和逐字稿入口，历史与线索不占跨会候选数', async () => {
  const focus = {
    ...rec,
    anchor: undefined,
    kind: 'business',
    title: '设备验收',
    meetings: 2,
    facts: 3,
    question: '尾款如何验收？',
  };
  const item = { ...rec.examples[0], text: '交付设备并验收' };
  mock.mockReset().mockResolvedValue({
    data: { suggestions: [], groups: [], clues: [rec], history: [focus], pins: [], revision: 1 },
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <GraphSuggestions open ctx={{ workspaceId: 'w' }} />
        <AngleEvidence angle={focus} card={{ angleMatches: [item] } as any} />
      </MemoryRouter>,
    );
  });
  const text = JSON.stringify(tree.toJSON());
  expect(text).toContain('0 个话题');
  expect(text).toContain('历史议题');
  expect(text).toContain('交付设备并验收');
  expect(text).toContain('尾款如何验收？');
  expect(tree.root.findAllByType('a').filter((a) => a.props.href.includes('turn=3'))).toHaveLength(1);
  act(() => tree.unmount());
});

it('发现视角可按加速和反直觉独立排序，缺少依据排最后且切换排序不写偏好', async () => {
  const build = (title: string, contrast: number | null, acceleration: number | null) => ({
    ...rec,
    id: title,
    kind: 'business',
    title,
    scores: {
      contrast,
      acceleration,
      total: 50,
      persistence: 60,
      evidence: 80,
      previous: 1,
      current: 2,
      through: '2026-01-28',
    },
  });
  mock
    .mockReset()
    .mockResolvedValue({
      data: {
        suggestions: [build('未知', null, null), build('提速', 25, 20), build('逆转', 65, -10)],
        groups: [],
        pins: [],
        revision: 1,
      },
    });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <GraphSuggestions open ctx={{ workspaceId: 'w' }} />
      </MemoryRouter>,
    );
  });
  const order = () => tree.root.findAllByType('article').map((n) => n.findAllByType('a')[0].children[0]);
  const select = async (value: string) =>
    act(async () => {
      tree.root.findByProps({ 'aria-label': '视角排序' }).props.onChange({ target: { value } });
    });
  const first = () => tree.root.findAllByType('article')[0];
  const summary = () => first().findByProps({ className: 'kb-angle-score' }).findByType('summary');
  expect(summary().findAllByType('span').map(n => n.children.join('')).join('')).not.toContain('待判断');
  expect(JSON.stringify(tree.toJSON())).toContain('试读');
  await select('contrast');
  expect(summary().findAllByType('span').map(n => n.children.join('')).join('')).toContain('反直觉 65');
  expect(order()).toEqual(['逆转', '提速', '未知']);
  await select('acceleration');
  expect(order()).toEqual(['提速', '逆转', '未知']);
  await select('original');
  expect(order()).toEqual(['未知', '提速', '逆转']);
  expect(mock).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});

import { AngleActions } from '../src/apps/knowledge/AngleActions';
it('试读反馈须先预览并确认，AI 返回后显示差异，再次确认才应用', async () => {
  const refresh = vi.fn();
  const view = {
    enabled: true,
    revision: 'r',
    edited: false,
    canIndex: false,
    targets: [],
    facts: [
      { id: 1, text: '交付设备', selected: true },
      { id: 2, text: '办理培训', selected: true },
    ],
  };
  mock
    .mockReset()
    .mockResolvedValueOnce({
      data: {
        proposal: {
          title: '设备交付',
          question: '何时交付？',
          reason: '只留设备',
          removed: [2],
          added: [],
          digest: 'check',
        },
      },
    })
    .mockResolvedValueOnce({ data: { revision: 2 } });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <AngleActions view={view} angle={rec} ctx={{ workspaceId: 'w' }} refresh={refresh} />
      </MemoryRouter>,
    );
  });
  const button = (name: string) => tree.root.findAllByType('button').find((b) => b.children[0] === name)!;
  expect(button('开始访谈').props.disabled).toBe(true);
  const requests: any[] = [];
  const stream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    requests.push({ url: String(input), headers: init?.headers, ...JSON.parse(String(init?.body)) });
    return new Response('event: content\ndata: {"delta":"要保留培训吗？"}\n\nevent: done\ndata: {}\n\n');
  });
  expect(mock).not.toHaveBeenCalled();
  await act(async () =>
    tree.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }),
  );
  await act(async () => button('开始访谈').props.onClick());
  expect(requests[0].url).toContain('/angles/' + id + '/interview');
  expect(requests[0].confirmed).toBe(true);
  expect(requests[0].headers.Authorization).toBe('Bearer demo');
  expect(JSON.stringify(tree.toJSON())).toContain('要保留培训吗？');
  await act(async () => tree.root.findByType('textarea').props.onChange({ target: { value: '去掉培训' } }));
  await act(async () => button('发送').props.onClick());
  expect(requests[1].history.at(-1).content).toBe('要保留培训吗？');
  expect(mock).not.toHaveBeenCalled();
  await act(async () => button('生成修改预览').props.onClick());
  expect(JSON.stringify(mock.mock.calls[0][3])).toContain('去掉培训');
  stream.mockRestore();
  expect(mock).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  expect(JSON.stringify(tree.toJSON())).toContain('移出');
  expect(JSON.stringify(tree.toJSON())).toContain('只留设备');
  expect(JSON.stringify(tree.toJSON())).not.toContain('纳入索引');
  await act(async () => button('应用到我的视角').props.onClick());
  expect(mock.mock.calls[1][3]).toEqual({ revision: 'r', proposal: 'check' });
  expect(refresh).toHaveBeenCalledOnce();
  act(() => tree.unmount());
});

it('管理员归并前能核对去重增量，确认时提交目标和原快照', async () => {
  const view = {
    enabled: true,
    revision: 'r',
    edited: false,
    canIndex: true,
    targets: [{ key: 'line1', label: '交付', related: true, count: 6, added: 1 }],
    facts: [
      { id: 1, text: '交付设备', selected: true },
      { id: 2, text: '办理培训', selected: true },
    ],
  };
  mock.mockReset().mockResolvedValueOnce({ data: { key: 'line1' } });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <AngleActions view={view} angle={rec} ctx={{ workspaceId: 'w' }} refresh={vi.fn()} />
      </MemoryRouter>,
    );
  });
  const choose = (label: string, value: string) =>
    act(() => tree.root.findByProps({ 'aria-label': label }).props.onChange({ target: { value } }));
  choose('纳入方式', 'merge');
  const merge = () =>
    tree.root.findAllByType('button').find((b) => b.children[0] === '确认归并到所选故事线')!;
  expect(merge().props.disabled).toBe(true);
  choose('目标故事线', 'line1');
  expect(JSON.stringify(tree.toJSON())).toContain('预计新增 1 条');
  expect(mock).not.toHaveBeenCalled();
  await act(async () => merge().props.onClick());
  expect(mock).toHaveBeenCalledWith(expect.stringContaining('/index?'), 'POST', undefined, {
    mode: 'merge',
    target: 'line1',
    revision: 'r',
  });
  act(() => tree.unmount());
});

it('旧试读不会自动占用个人页签，加号去同范围图谱，管理弹窗只含已固定视角', async () => {
  mock.mockReset().mockResolvedValue({ data: {
    revision: 1, current: rec, pins: [{ ...rec, id: 'b'.repeat(64), title: '我的项目' }],
    suggestions: [rec], groups: [],
  } });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<MemoryRouter initialEntries={[angleHref(id, 's')]}><AngleTabs /></MemoryRouter>);
  });
  expect(tree.root.findAllByType('a').filter(n => n.props.className === 'kb-angle-tab').map(n => n.props.title))
    .toEqual(['我的项目']);
  expect(tree.root.findByType('dialog').findAllByProps({ className: 'kb-angle-list' })).toHaveLength(0);
  expect(tree.root.findAllByType('a').find(n => n.props['aria-label'] === '从图谱添加视角')?.props.href)
    .toBe('/kb/graph?scopeId=s&section=angles');
  act(() => tree.unmount());
});
