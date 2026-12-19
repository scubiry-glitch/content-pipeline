import React from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StorylineDeepLinkRedirect, StorylineWorkspace } from '../src/apps/knowledge/StorylineWorkspace';
import { GraphTreePage } from '../src/apps/knowledge/GraphTreePage';
import { KnowledgeShell } from '../src/apps/knowledge/KnowledgeShell';
import { KbNodeEvidenceSection } from '../src/apps/knowledge/KbNodeEvidencePanel';

vi.mock('../src/components/WorkspacePill', () => ({ WorkspacePill: () => null }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ({ workspaceId }) }));
vi.mock('../src/apps/knowledge/CausalSpine', () => ({
  CausalSpine: ({ detail }: { detail: { label: string } }) => <div>脉络 · {detail.label}</div>,
}));

let root: ReturnType<typeof create>;
let url: URL;
let back: () => void;
let narrow = false;
let workspaceId = 'w';
let calls: URL[];
let executionFixture: object | null | undefined;
const cards = [
  { key: 'a', label: '北区开业', subjectNames: ['北区'], topicLabel: '门店', memberCount: 12 },
  { key: 'b', label: '产品评审', subjectNames: ['工作室'], topicLabel: '设计', memberCount: 5 },
].map((row) => ({ ...row, status: 'active', signal: { tier: 'high', score5: 4 }, content: { qualified: true } }));
const member = { id: 'node 1', kind: 'meeting_signal', title: '测试会议决议', at: '2026-01-01' };

function Location() {
  const location = useLocation(), navigate = useNavigate();
  url = new URL(location.pathname + location.search, 'http://local');
  back = () => navigate(-1);
  return null;
}

async function render(path: string) {
  await act(async () => {
    root = create(
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Location />
        <Routes>
          <Route path="/kb" element={<KnowledgeShell />}>
            <Route index element={<p>知识库</p>} />
            <Route path="graph" element={<GraphTreePage />} />
            <Route path="storylines" element={<StorylineWorkspace />} />
            <Route path="storylines/:id" element={<StorylineDeepLinkRedirect />} />
          </Route>
          <Route path="/ceo/external/library/execution" element={<p>账本</p>} />
        </Routes>
      </MemoryRouter>,
    );
  });
}
function input() {
  return root.root.findByProps({ 'aria-label': '全局搜索知识故事线' });
}
async function search(q: string) {
  await act(async () => input().props.onChange({ target: { value: q } }));
  await act(async () => input().parent!.props.onSubmit({ preventDefault() {} }));
}
const button = (label: string) => root.root.findByProps({ 'aria-label': label });
const area = (label: string) => root.root.findAll((n) => n.props['aria-label'] === label).length;
const links = () => root.root.findAllByType('a').map((a) => new URL(a.props.href, 'http://local'));
const entries = () => root.root.findAllByProps({ className: 'kb-tree-row' });
const result = () => JSON.stringify(root.toJSON());

beforeEach(() => {
  narrow = false;
  workspaceId = 'w';
  calls = [];
  executionFixture = undefined;
  vi.stubGlobal('window', {
    scrollY: 376, scrollTo: vi.fn(),
    matchMedia: () => ({ matches: narrow, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {},
  });
  vi.stubGlobal('fetch', async (input: string) => {
    const request = new URL(input, 'http://local');
    calls.push(request);
    if (request.pathname.includes('/storylines/angles/')) {
      return Response.json({ data: {
        angle: { id: 'c'.repeat(64), kind: 'business', title: '验收安排', examples: [] },
        items: cards.map(c => ({ ...c, angleMatches: [{ text: c.label + '需要验收', key: c.key }] })),
        total: cards.length,
      } });
    }
    if (request.pathname.endsWith('/evidence')) {
      return Response.json({ data: {
        node: { lineKeys: [] }, summary: '', points: [], lines: [], choices: [],
        upstream: [{ id: 'm 1', label: '来源会议' }],
        analysis: { fiveW2H: {}, consensus: [], divergence: [], tensions: [], claims: [] },
      } });
    }
    if (request.pathname.endsWith('/storylines') || request.pathname.endsWith('/storylines/perspectives')) {
      const q = request.searchParams.get('q') ?? '';
      const items = cards.filter(c => [c.label, c.topicLabel, ...c.subjectNames].some(value => value.includes(q)));
      const first = request.searchParams.get('first');
      return Response.json({ data: {
        items, total: items.length, resolvedKey: first === 'legacy' ? 'a' : undefined,
        choices: first === 'split' ? cards.map(({ key, label }) => ({ key, label })) : undefined,
      } });
    }
    const card = cards.find((c) => request.pathname.includes('/storylines/' + c.key));
    if (request.pathname.endsWith('/execution') && executionFixture !== undefined)
      return Response.json({ data: { line: executionFixture } });
    if (request.pathname.endsWith('/execution')) return Response.json({ data: { line: {
      ...card, lineId: 'id-' + card?.key, current: [{id:'d', kind:'decision', text:'本条执行'}],
      attention: [], changes: [], issues: [], meetingCount: 2, sourceCount: 1,
    } } });
    return Response.json({ data: { ...card, members: [member], origins: [], goal: { text: '产品交付' }, analysis: [] } });
  });
});
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
});

it('顶栏搜索能匹配议题与主体，站内切换、清除和后退同步结果与输入框', async () => {
  await render('/kb');
  await search('设计');
  expect(url.searchParams.get('line')).toBe('b');
  expect(entries()).toHaveLength(1);
  expect(result()).not.toContain('北区开业');
  await search('北区');
  expect(url.searchParams.get('line')).toBe('a');
  await act(async () => back());
  expect(input().props.value).toBe('设计');
  expect(result()).toContain('产品评审');
  await search('无匹配词');
  expect(url.searchParams.has('line')).toBe(false);
  expect(result()).toContain('没有匹配的故事线');
  expect(result()).not.toContain('产品评审');
  await act(async () => button('清除故事线搜索').props.onClick());
  expect(entries()).toHaveLength(2);
  expect(input().props.value).toBe('');
});

it('旧故事线深链保留筛选和项目，证据与管理链接可原路返回', async () => {
  await render('/kb/storylines/b?scopeId=scope&source=meeting_signal&q=设计&tab=members');
  expect(url.pathname).toBe('/kb/storylines');
  expect(url.searchParams.get('q')).toBe('设计');
  expect(url.searchParams.get('source')).toBe('meeting_signal');
  expect(url.searchParams.get('line')).toBe('b');
  expect(url.searchParams.get('tab')).toBe('evidence');
  for (const path of ['/storylines', '/storylines/b/detail']) {
    const request = calls.find((c) => c.pathname.endsWith(path));
    expect(request?.searchParams.get('scopeId')).toBe('scope');
    expect(request?.searchParams.get('source')).toBe('meeting_signal');
  }
  const node = links().find((u) => u.pathname === '/kb/nodes/node%201');
  const manage = links().find((u) => u.pathname === '/kb/storylines/full/b');
  expect(node?.searchParams.get('kind')).toBe('meeting_signal');
  for (const link of [node, manage]) {
    expect(link?.searchParams.get('scopeId')).toBe('scope');
    expect(link?.searchParams.get('returnTo')).toBe(url.pathname + url.search);
  }
  await search('北区');
  expect(url.searchParams.get('scopeId')).toBe('scope');
  expect(url.searchParams.get('line')).toBe('a');
});

it('窄屏初始只展示索引，选中后只看详情，回索引保留搜索和范围', async () => {
  narrow = true;
  await render('/kb/storylines?q=工作室&scopeId=scope');
  expect(area('故事线索引')).toBe(1);
  expect(area('故事线详情')).toBe(0);
  expect(entries()).toHaveLength(1);
  await act(async () => entries()[0].props.onClick());
  expect(url.searchParams.get('line')).toBe('b');
  expect(area('故事线索引')).toBe(0);
  expect(area('故事线详情')).toBe(1);
  await act(async () => button('返回故事线目录').props.onClick());
  expect(url.searchParams.has('line')).toBe(false);
  expect(url.searchParams.get('scopeId')).toBe('scope');
  expect(input().props.value).toBe('工作室');
  expect(entries()).toHaveLength(1);
  expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 376 }));
});

it('窄屏浏览器后退恢复原索引位置，切换搜索或工作区后不套用旧位置', async () => {
  narrow = true;
  await render('/kb/storylines');
  await act(async () => entries()[0].props.onClick());
  await act(async () => back());
  const restored = vi.mocked(window.scrollTo);
  expect(restored).toHaveBeenCalledWith(expect.objectContaining({ top: 376 }));
  restored.mockClear();
  await act(async () => entries()[0].props.onClick());
  await search('工作室');
  expect(restored).not.toHaveBeenCalledWith(expect.objectContaining({ top: 376 }));
  await act(async () => entries()[0].props.onClick());
  workspaceId = 'other';
  await act(async () => button('返回故事线目录').props.onClick());
  expect(restored).not.toHaveBeenCalledWith(expect.objectContaining({ top: 376 }));
});

it.each(['meeting_question', 'meeting_signal', 'document', 'discussion'] as const)(
  '节点证据 %s 仅在真实会议来源提供回到会议的链接',
  async (kind) => {
    await act(async () => {
      root = create(<MemoryRouter initialEntries={['/kb/nodes/n?kind=' + kind + '&scopeId=s']}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <KbNodeEvidenceSection ctx={{ workspaceId: 'w' }} nodeId="n" kind={kind} />
      </MemoryRouter>);
    });
    const meeting = links().find((l) => l.pathname === '/meeting/m%201/a');
    expect(Boolean(meeting)).toBe(kind.startsWith('meeting_'));
    if (meeting) expect(meeting.searchParams.get('returnTo')).toBe('/kb/nodes/n?kind=' + kind + '&scopeId=s');
  },
);

it('切换分析、泳道和证据使用同一条线，刷新或后退时显示匹配的视图', async () => {
  await render('/kb/storylines?line=b&tab=obsolete');
  const view = (label: string) => root.root.findByProps({ 'aria-label': '故事线视图' })
    .findAllByType('button').find((b) => String(b.children[0]).startsWith(label))!;
  expect(view('脉络').props['aria-pressed']).toBe(true);
  await act(async () => view('分析').props.onClick());
  expect(url.searchParams.get('tab')).toBe('analysis');
  await act(async () => view('脉络').props.onClick());
  const controls = () => button('脉络视图').findAllByType('button');
  expect(controls().map(b => b.props['aria-label'])).toEqual(['时间线', '因果图', '泳道图']);
  expect(button('时间线').props['aria-pressed']).toBe(true);
  await act(async () => button('因果图').props.onClick());
  expect(url.searchParams.get('view')).toBe('causal');
  const lane = () => button('泳道图');
  await act(async () => lane().props.onClick());
  expect(url.searchParams.get('view')).toBe('lanes');
  expect(url.searchParams.get('line')).toBe('b');
  expect(area('泳道维度')).toBe(1);
  await act(async () => view('证据').props.onClick());
  expect(url.searchParams.get('tab')).toBe('evidence');
  expect(url.searchParams.has('view')).toBe(false);
  await act(async () => back());
  expect(lane().props['aria-pressed']).toBe(true);
  expect(calls.filter((u) => u.pathname.endsWith('/storylines/b/detail'))).toHaveLength(1);
});

it('未找到的原始链接不误开其他故事线，用户可以重新选择', async () => {
  await render('/kb/storylines?line=missing');
  expect(result()).toContain('找不到所选故事线');
  expect(area('故事线详情')).toBe(0);
  await act(async () => entries()[0].props.onClick());
  expect(url.searchParams.get('line')).toBe('a');
  expect(area('故事线详情')).toBe(1);
});

it('刷新失败时说明加载失败，选择重试后显示真实结果', async () => {
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(original).mockRejectedValueOnce(new Error('offline')));
  await render('/kb/storylines');
  expect(result()).toContain('故事线加载失败');
  expect(result()).not.toContain('暂无故事线');
  await act(async () => root.root.findByProps({ role: 'alert' }).findByType('button').props.onClick());
  expect(entries()).toHaveLength(2);
});

it('管理页的综述缺少统计时仅提示本卡片失败，可单独重读', async () => {
  const { KbStorylineSummaryCard } = await import('../src/apps/knowledge/KbStorylineEnhancements');
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: { label: '旧数据' } }))
    .mockResolvedValueOnce(Response.json({ data: {
      coverage: { members: 4, available: 3, sampled: 2, sampledMembers: 1 },
      status: 'evidence', sections: { judgments: [], conclusions: [], facts: [], fiveW2H: [], checks: [] },
      goal: { confirmed: false }, synthesis: null,
    } }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => {
    root = create(<MemoryRouter><KbStorylineSummaryCard ctx={{ workspaceId }} lineKey="a" basePath="/kb" /></MemoryRouter>);
  });
  expect(result()).toContain('暂时无法读取综述');
  await act(async () => root.root.findAllByType('button').find(b => b.children.includes('重试'))!.props.onClick());
  expect(result()).not.toContain('暂时无法读取综述');
  expect(result()).toContain('份证据');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('首批索引不等待下一页，翻页失败仍保留已选详情，重试只加载缺失页', async () => {
  const original = globalThis.fetch;
  const offsets: number[] = [];
  const first = Array.from({ length: 30 }, (_, i) => i ? { ...cards[1], key: 'k' + i } : cards[0]);
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const u = new URL(input, 'http://local');
    if (!u.pathname.endsWith('/storylines/perspectives')) return original(input, init);
    const offset = Number(u.searchParams.get('offset'));
    offsets.push(offset);
    if (offset > 0 && offsets.length === 2) throw new Error('offline');
    return Response.json({ data: { items: offset ? [cards[1]] : first, total: 31 } });
  });
  await render('/kb/storylines');
  expect(offsets).toEqual([0]);
  expect(entries()).toHaveLength(30);
  expect(url.searchParams.get('line')).toBe('a');
  await act(async () => button('加载更多故事线').props.onClick());
  expect(result()).toContain('更多故事线加载失败');
  expect(entries()).toHaveLength(30);
  expect(area('故事线详情')).toBe(1);
  await act(async () => button('重试加载更多故事线').props.onClick());
  expect(entries()).toHaveLength(31);
  expect(offsets).toEqual([0, 30, 30]);
  expect(calls.filter(c => c.pathname.endsWith('/a/detail'))).toHaveLength(1);
});

it('按当前条件请求全局索引并优先显示深链，正常详情仅计算一次', async () => {
  await render('/kb/storylines?line=b&q=设计');
  const index = calls.find(c => c.pathname.endsWith('/storylines'))!;
  expect(index.searchParams.get('q')).toBe('设计');
  expect(index.searchParams.get('order')).toBe('members');
  expect(index.searchParams.get('first')).toBe('b');
  expect(calls.some(c => c.pathname.endsWith('/storylines/b'))).toBe(false);
  expect(result()).toContain('产品评审');
  expect(result()).toContain('脉络 · ');
});

it('扩展详情暂不可用时保留同范围的基础详情', async () => {
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (new URL(input, 'http://local').pathname.endsWith('/a/detail')) return new Response('', { status: 503 });
    return original(input, init);
  });
  await render('/kb/storylines?line=a&scopeId=project&source=meeting_signal');
  expect(result()).toContain('部分分析或关联数据未能加载');
  expect(result()).toContain('北区开业');
  expect(result()).toContain('脉络 · ');
  const fallback = calls.find(c => c.pathname.endsWith('/storylines/a'))!;
  expect(fallback.searchParams.get('scopeId')).toBe('project');
  expect(fallback.searchParams.get('source')).toBe('meeting_signal');
});

it('分析复用本线证据显示责任、待决问题和可复用判断，不请求旧快照', async () => {
  await render('/kb/storylines?line=a&tab=analysis');
  expect(result()).not.toContain('三轴观察');
  expect(result()).toContain('分析未生成');
  expect(calls.some(c => c.pathname.includes('axis-view'))).toBe(false);
});

it('三轴按本线记录展示并回链，已解决的问题不列入待决', async () => {
  const {StorylineAxisPanel} = await import('../src/apps/knowledge/StorylineAxisPanel');
  await act(async () => {
    root = create(<MemoryRouter><StorylineAxisPanel href={(_,id) => '/evidence/' + id} members={[
      {kind:'meeting_question', id:'q', questionStatus:'open', ownerName:'张三', scopeNames:['一组'], title:'何时交付'},
      {kind:'meeting_question', id:'done', questionStatus:'resolved', title:'已关闭问题'},
      {kind:'meeting_signal', id:'j', signalType:'judgment', title:'试点判断'},
      {kind:'document', id:'d', parties:[{id:'p',name:'李四',role:'person'},{id:'org',name:'测试机构',role:'org'}], title:'确认函'},
    ]}/></MemoryRouter>);
  });
  expect(links()).toHaveLength(0);
  await act(async () => button('按类别查看证据').props.onClick());
  expect(result()).toContain('张三');
  expect(result()).toContain('李四');
  await act(async () => button('项目与相关方').props.onClick());
  expect(result()).toContain('一组');
  expect(result()).toContain('测试机构');
  await act(async () => button('可复用判断').props.onClick());
  expect(result()).toContain('试点判断');
  expect(result()).toContain('/evidence/j');
  expect(result()).not.toContain('已关闭问题');
});

it('5W2H 先于未决问题，长列表只能看到本页，切页后内容完整', async () => {
  const { StorylineAnalysisPanel } = await import('../src/apps/knowledge/StorylineAnalysisPanel');
  const analysis = [{ fiveW2H: { what:'测试概览' }, tensions:['一','二','三','最后一条张力'] }];
  await act(async () => {
    root = create(<StorylineAnalysisPanel memberCount={4} richDetail={{analysis} as any} />);
  });
  expect(result().indexOf('测试概览')).toBeGreaterThan(-1);
  expect(result().indexOf('测试概览')).toBeLessThan(result().indexOf('未决问题'));
  expect(result()).not.toContain('最后一条张力');
  await act(async () => button('未决问题下一页').props.onClick());
  expect(result()).toContain('最后一条张力');
});

it('320 条证据按页挂载，关闭时卸载链接', async () => {
  const {StorylineAxisPanel} = await import('../src/apps/knowledge/StorylineAxisPanel');
  const members = Array.from({length:320}, (_,i) => ({kind:'meeting_question' as const,id:String(i),questionStatus:'open'}));
  await act(async () => {
    root = create(<MemoryRouter><StorylineAxisPanel members={members} href={(_,id) => '/evidence/'+id}/></MemoryRouter>);
  });
  expect(links()).toHaveLength(0);
  await act(async () => button('按类别查看证据').props.onClick());
  expect(links()).toHaveLength(8);
  await act(async () => button('项目与相关方下一页').props.onClick());
  expect(links()[0].pathname).toBe('/evidence/8');
  await act(async () => button('按类别查看证据').props.onClick());
  expect(links()).toHaveLength(0);
});

it('首批索引已到时保留可操作的索引，右侧骨架随详情就绪消失', async () => {
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', (input: string) => {
    if (new URL(input, 'http://local').pathname.endsWith('/storylines/perspectives'))
      return Promise.resolve(Response.json({ data: { items: cards, total: cards.length } }));
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  await render('/kb/storylines?line=a');
  expect(entries()).toHaveLength(2);
  expect(result()).toContain('正在加载故事线详情');
  await act(async () => finish(Response.json({data:{...cards[0], members:[member],goal:{text:'交付'},analysis:[]}})));
  expect(result()).not.toContain('正在加载故事线详情');
  expect(root.root.findByProps({ className: 'kb-story-panel' }).findAllByType('div').at(-1)!.children.join('')).toBe('脉络 · 北区开业');
});

it('合并前的旧链接进入当前故事线并保留范围', async () => {
  await render('/kb/storylines/legacy?scopeId=p');
  expect(url.searchParams.get('line')).toBe('a');
  expect(url.searchParams.get('scopeId')).toBe('p');
});

it('旧故事线拆分后保留分支选择和原范围，不误报无权访问', async () => {
  await render('/kb/storylines/split?scopeId=p');
  expect(result()).toContain('原故事线已拆分');
  expect(result()).not.toContain('当前范围内找不到');
  const choice = root.root.findAllByType('button').find(b => b.children[0] === '产品评审');
  await act(async () => choice!.props.onClick());
  expect(url.searchParams.get('scopeId')).toBe('p');
  expect(url.searchParams.get('line')).toBe('b');
  expect(result()).not.toContain('原故事线已拆分');
});

it('页内导航独立于目录，收起目录后仍可带着当前线进入执行跟踪', async () => {
  await render('/kb/storylines?scopeId=p&line=b&tab=analysis&lens=discovery&basis=change');
  await act(async () => button('收起故事线索引').props.onClick());
  expect(url.pathname).toBe('/kb/graph');
  const nav = button('图谱页内导航');
  expect(nav.findAllByType('a').map(a => a.children.join(''))).toEqual(['发现', '视角', '索引管理']);
  expect(nav.findAllByType('a').every(a => a.props.href.includes('scopeId=p'))).toBe(true);
  expect(url.searchParams.get('basis')).toBe('change');
  expect(url.searchParams.get('tab')).toBe('analysis');
  const tabs = button('故事线视图').findAllByType('button');
  expect(tabs.map(t => t.children[0])).toEqual(['脉络', '分析', '执行跟踪', '证据 1']);
  await act(async () => tabs[2].props.onClick());
  expect(url.searchParams.get('tab')).toBe('execution');
  const req = calls.find(u => u.pathname.endsWith('/storylines/b/execution'))!;
  expect(req.searchParams.get('scopeId')).toBe('p');
  expect(calls.some(u => u.pathname.endsWith('/board'))).toBe(false);
});

it('旧执行地址指向该线的执行页，切线保留页签且清除旧引用', async () => {
  await render('/kb/storylines?view=execution&line=b&issue=old&scopeId=p');
  expect(url.searchParams.get('tab')).toBe('execution');
  expect(url.searchParams.has('view')).toBe(false);
  await act(async () => entries().find(n => n.props['data-story-key'] === 'a')!.props.onClick());
  expect(url.searchParams.get('line')).toBe('a');
  expect(url.searchParams.get('tab')).toBe('execution');
  expect(url.searchParams.has('issue')).toBe(false);
  expect(result()).toContain('本条执行');
});

it('旧重点入口带范围与定位跳图谱，发现高亮，入口切换清除旧定位', async () => {
  await render('/kb/storylines?view=focus&scopeId=p&thread=t&lens=discovery&basis=recurring');
  expect(url.pathname).toBe('/kb/graph');
  expect(url.searchParams.get('thread')).toBe('t');
  const nav = button('图谱页内导航');
  expect(nav.findAllByType('a').filter(a => a.props['aria-current']).map(a => a.children.join(''))).toEqual(['发现']);
  expect(calls.find(r => r.pathname.endsWith('/focus'))?.searchParams.get('scopeId')).toBe('p');
  await act(async () => button('筛选图谱发现').props.onChange({target:{value:'reading'}}));
  expect(Object.fromEntries(url.searchParams)).toMatchObject({scopeId:'p', lens:'reading'});
  expect(['thread','basis','view'].some(k => url.searchParams.has(k))).toBe(false);
});

it('带搜索的旧重点链接优先按原条件打开详情，故事线只有固定索引', async () => {
  narrow = true;
  await render('/kb/storylines?view=focus&line=b&q=设计');
  expect(area('故事线详情')).toBe(1);
  const nav = button('故事线页内导航');
  expect(nav.findAllByType('a').map(a => a.children.join(''))).toEqual(['索引']);
  expect(area('筛选图谱发现')).toBe(0);
});

it('故事线强制索引，图谱默认值得读，空索引不回退到发现', async () => {
  const previous = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string) => {
    const request = new URL(input, 'http://local');
    if (!request.pathname.endsWith('/perspectives')) return previous(input);
    calls.push(request);
    return Response.json({ data: { lens: request.searchParams.get('lens'), counts: { index: 0, discovery: 4, leads: 2 }, items: [], total: 0 } });
  });
  await render('/kb/storylines?scopeId=p');
  expect(result()).toContain('暂无索引');
  expect(links().some(l => l.pathname === '/kb/graph' && l.search === '?scopeId=p')).toBe(true);
  expect(calls.find(u => u.pathname.endsWith('/perspectives'))?.searchParams.get('lens')).toBe('index');
  expect(area('筛选图谱发现')).toBe(0);
  expect(area('故事线视角')).toBe(0);
  await act(async () => root.unmount());
  calls = [];
  await render('/kb/graph?scopeId=p');
  expect(calls.find(u => u.pathname.endsWith('/perspectives'))?.searchParams.get('lens')).toBe('reading');
  expect(calls.some(u => u.pathname.endsWith('/graph'))).toBe(false);
});

it('旧全局执行链接保留范围、日期和分页，转到执行账本', async () => {
  await render('/kb/storylines?view=execution&scopeId=p&since=2026-12-01&boardPage=2');
  expect(url.pathname).toBe('/ceo/external/library/execution');
  expect(Object.fromEntries(url.searchParams)).toEqual({ scopeId: 'p', since: '2026-12-01', boardPage: '2' });
});

it('空记录与不匹配的响应明确区分，重试后只展示当前线', async () => {
  executionFixture = { key: 'a', label: '意外的其他线' };
  await render('/kb/storylines?line=b&tab=execution&scopeId=p&since=2026-12-01&version=v&ledger=l');
  expect(result()).toContain('本线执行记录读取失败');
  expect(result()).not.toContain('意外的其他线');
  const cross = links().find(u => u.pathname === '/ceo/external/library/execution')!;
  expect(Object.fromEntries(cross.searchParams)).toEqual({ scopeId: 'p', since: '2026-12-01' });
  executionFixture = null;
  await act(async () => root.root.findAllByType('button').find(b => b.children[0] === '重试')!.props.onClick());
  expect(result()).toContain('本线暂无可见执行记录');
});

it('记住上次的脉络视图，显式泳道链接优先且切线不丢视图', async () => {
  const memory = new Map<string,string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k), setItem: (k: string,v: string) => memory.set(k,v) });
  await render('/kb/storylines?line=a');
  await act(async () => button('因果图').props.onClick());
  act(() => root.unmount());
  await render('/kb/storylines?line=b');
  expect(button('因果图').props['aria-pressed']).toBe(true);
  act(() => root.unmount());
  await render('/kb/storylines?line=b&view=lanes');
  expect(button('泳道图').props['aria-pressed']).toBe(true);
  await act(async () => entries().find(n => n.props['data-story-key'] === 'a')!.props.onClick());
  expect(button('泳道图').props['aria-pressed']).toBe(true);
});

it('试读和固定视角直接展示标准阅读器，关联依据单独折叠，目录使用完整线计数', async () => {
  const angle = 'c'.repeat(64);
  await render('/kb/storylines?scopeId=p&angle=' + angle);
  expect(url.searchParams.get('line')).toBe('a');
  expect(entries()[0].props['aria-label']).toContain('12 份证据');
  expect(button('故事线视图').findAllByType('button').map(t => t.children[0]))
    .toEqual(['脉络', '分析', '执行跟踪', '证据 1']);
  const why = root.root.findByProps({ className: 'kb-angle-why' });
  expect(why.type).toBe('details');
  expect(why.props.open).toBeFalsy();
  expect(why.findAllByProps({ className: 'kb-story-reader' })).toHaveLength(0);
  expect(result()).toContain('北区开业需要验收');
  await act(async () => entries()[1].props.onClick());
  expect(url.searchParams.get('angle')).toBe(angle);
  expect(result()).toContain('产品评审需要验收');
  expect(result()).not.toContain('北区开业需要验收');
  await act(async () => button('故事线视图').findAllByType('button')[2].props.onClick());
  expect(result()).toContain('本条执行');
});
it('手机试读直达有依据的故事线，返回目录仍保留视角和范围', async () => {
  narrow = true;
  const angle = 'c'.repeat(64);
  await render('/kb/storylines?scopeId=p&angle=' + angle + '&line=b');
  expect(area('故事线视图')).toBe(1);
  expect(result()).toContain('产品评审需要验收');
  await act(async () => button('返回故事线目录').props.onClick());
  expect(area('故事线索引')).toBe(1);
  expect(url.searchParams.get('scopeId')).toBe('p');
  expect(url.searchParams.get('angle')).toBe(angle);
});

it('G13 旧链接与手机试读直接展示独立聚合结果，各视图不再读取原线', async () => {
  narrow = true;
  const id = 'c'.repeat(64),
    key = 'angle:' + id;
  const card = {
    ...cards[0],
    key,
    label: '设备验收',
    memberCount: 1,
    angleMatches: [{ key: 'a', text: '验收记录', label: '原线' }],
  };
  const previous = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string) => {
    const request = new URL(input, 'http://local');
    if (request.pathname.includes('/storylines/angles/')) {
      calls.push(request);
      return Response.json({
        data: {
          angle: { id, kind: 'business', title: card.label, examples: [] },
          items: [card],
          total: 1,
          snapshot: 'v',
          resolvedKey: key,
          workbench: { revision: 'x', enabled: false, canIndex: false, facts: [], targets: [] },
        },
      });
    }
    if (decodeURIComponent(request.pathname).includes(key)) {
      calls.push(request);
      return Response.json({ data: { ...card, members: [member], goal: { text: '验收' }, analysis: [] } });
    }
    return previous(input);
  });
  await render('/kb/storylines?angle=' + id + '&line=a&scopeId=p');
  expect(url.searchParams.get('line')).toBe(key);
  expect(area('故事线视图')).toBe(1);
  expect(result()).toContain('设备验收');
  expect(result()).not.toContain('AI 访谈');
  const preview = links().find(l => l.pathname === '/kb/graph' && l.searchParams.get('angle') === id)!;
  expect(preview.searchParams.get('scopeId')).toBe('p');
  expect(preview.searchParams.get('line')).toBe(key);
  await act(async () => root.unmount());
  await render(preview.pathname + preview.search);
  expect(result()).toContain('AI 访谈');
  expect(area('图谱页内导航')).toBe(1);
  expect(
    links().some(
      (l) =>
        l.searchParams.get('line') === 'a' &&
        !l.searchParams.has('angle') &&
        l.searchParams.get('scopeId') === 'p',
    ),
  ).toBe(true);
  expect(calls.some((u) => u.pathname.endsWith('/a/detail'))).toBe(false);
  await act(async () => button('故事线视图').findAllByType('button')[1].props.onClick());
  expect(result()).toContain('测试会议决议');
  expect(calls.some((u) => decodeURIComponent(u.pathname).endsWith(key + '/detail'))).toBe(true);
});

it('旧值得读入口保留所选线和证据，固定或归并只将当前线交给同范围规划', async () => {
  await render('/kb/storylines?scopeId=p&lens=reading&line=b&tab=evidence');
  expect(url.pathname).toBe('/kb/graph');
  expect(url.searchParams.get('tab')).toBe('evidence');
  expect(links().find(l => l.searchParams.has('planLine'))?.search).toBe('?planLine=b&scopeId=p');
  expect(calls.some(u => u.pathname.endsWith('reading-review'))).toBe(false);
});

it('索引收起偏好不隐藏图谱发现，跨模块导航保留 Scope', async () => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'kb_index_collapsed' ? '1' : null });
  await render('/kb/graph?lens=discovery&scopeId=p&line=b');
  expect(area('收起故事线索引')).toBe(1);
  expect(links().some(l => l.pathname === '/kb/storylines' && l.search === '?scopeId=p')).toBe(true);
});
