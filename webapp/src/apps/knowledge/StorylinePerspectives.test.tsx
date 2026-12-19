import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { knowledgeRequest } from './knowledgeApi';
import { StorylineWorkspace } from './StorylineWorkspace';
import { StorylineIndexTree } from './StorylineIndexTree';
import { ReadingEvidence } from './ReadingList';
import { PerspectiveEvidence } from './StorylinePerspectives';

vi.mock('./knowledgeApi', () => ({ knowledgeRequest: vi.fn() }));
vi.mock('../../shared', () => ({
  useWorkspaceContext: () => ({ workspaceId: 'w' }),
  WorkspaceAccessNotice: () => null,
}));
vi.mock('../../shared/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('./StorylineBoard', () => ({ StorylineBoard: () => null, boardLink: () => '/execution' }));
vi.mock('./StorylineReader', () => ({ StorylineReader: ({ card }: any) => <strong>阅读{card.key}</strong> }));
const event = { meetingId: 'report', turn: 4, at: '2026-04-03', rel: 'progresses' };
const perspective = {
  indexed: true,
  quality: 'change' as const,
  phase: 'active' as const,
  lastChange: event.at,
  meetings: 4,
  examples: [],
  workMeetings: 2,
  event,
  related: [],
};
const card = {
  key: 'x',
  label: '路桥验收',
  status: 'active',
  memberCount: 12,
  subjectNames: ['组织甲'],
  conceptGroup: '工程交付',
  perspective,
};
it('图谱内切换发现筛选清除无关详情；数据请求保留范围，线索不混入发现', async () => {
  const mock = vi.mocked(knowledgeRequest);
  mock.mockImplementation(async (path) => {
    const lens = new URLSearchParams(String(path).split('?')[1]).get('lens') ?? 'index';
    return { data: { counts: { index: 1, discovery: 10, leads: 0 }, basisCounts: { change: 7, recurring: 3 }, lens, total: 1, items: [card] } } as never;
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter initialEntries={['/kb/graph?scopeId=s&line=x&lens=discovery']}>
        <StorylineWorkspace />
      </MemoryRouter>,
    );
  });
  const picker = () => tree.root.findByType('select');
  const choose = async (value: string) => {
    await act(async () => picker().props.onChange({ target: { value } }));
    expect(picker().props.value).toBe(value);
    expectTree();
    const url = new URL(String(mock.mock.calls.at(-1)![0]), 'http://local');
    expect(url.pathname).toContain('/storylines/perspectives');
    const query = Object.fromEntries(url.searchParams);
    expect(query.scopeId).toBe('s');
    expect(query).not.toHaveProperty('first');
    return query;
  };
  function expectTree() {
    const index = tree.root.findByProps({ className: 'kb-story-tree' });
    expect(index.findByType('h3').children).toEqual(['组织甲']);
    expect(index.findByType('h4').children).toEqual(['工程交付']);
    expect(index.findByProps({ className: 'kb-subject-tally' }).children.join('')).toBe('1 线 · 12');
    expect(index.findByProps({ className: 'kb-objective-tally' }).children.join('')).toBe('1 · 12');
    const row = index.findByProps({ 'data-story-key': 'x' });
    expect(row.props['aria-current']).toBe('true');
    expect(row.findByProps({ className: 'kb-story-count' }).children).toEqual(['12']);
    expect(row.findAllByType('small')).toHaveLength(0);
  }
  expect(picker().props.value).toBe('discovery');
  expectTree();

  expect(picker().findAllByType('option').map(o => o.props.value)).toEqual([
    'reading', 'discovery', 'change', 'recurring', 'focus', 'leads',
  ]);
  expect(picker().findAllByType('option').slice(2, 4).map(o => o.children.join(''))).toEqual([
    '跨会变化 · 7 条', '持续讨论 · 3 条',
  ]);
  expect(picker().findAllByType('option').at(-1)?.children.join('')).toBe('待核线索 · 0 条');
  expect(await choose('change')).toMatchObject({ lens: 'discovery', basis: 'change' });
  expect(await choose('recurring')).toMatchObject({ lens: 'discovery', basis: 'recurring' });
  const leads = await choose('leads');
  expect(leads.lens).toBe('leads');
  expect(leads).not.toHaveProperty('basis');
  const all = await choose('discovery');
  expect(all.lens).toBe('discovery');
  expect(all).not.toHaveProperty('basis');
  const head = tree.root.findByProps({ className: 'kb-story-index-head' });
  expect(head.findAllByProps({ role: 'group' })).toHaveLength(0);
  expect(head.findAllByType('select')).toHaveLength(0);
  expect(head.findAllByType('a')).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).toContain('汇报进展');
  expect(tree.root.findAllByType('strong').some((x) => x.children.join('') === '阅读x')).toBe(true);
  tree.unmount();
});
it('跨会变化可以直达原话，关系保留原线跳转', () => {
  const open = vi.fn();
  const tree = create(
    <MemoryRouter>
      <PerspectiveEvidence
        view={{
          ...perspective,
          related: [{ ...event, rel: 'based_on', key: 'before', label: '前序立项', direction: 'prior' }],
        }}
        onSelect={open}
      />
    </MemoryRouter>,
  );
  expect(
    tree.root.findAllByType('a').some((a) => a.props.href.includes('report') && a.props.href.includes('4')),
  ).toBe(true);
  tree.root.findByType('button').props.onClick();
  expect(open).toHaveBeenCalledWith('before');
  tree.unmount();
});

it('主体汇总直属线和目标组，目标标签只统计本组，稳定线仍可选中', () => {
  const base = {
    ...card, status: 'stable' as const, topicId: null, topicLabel: null, lastAt: null,
    signal: { tier: 'high', score5: 4 }, content: { qualified: true, reasons: [] },
  };
  const onSelect = vi.fn();
  const tree = create(
    <StorylineIndexTree selectedKey="x" onSelect={onSelect} cards={[
      base, { ...base, key: 'y', label: '工程材料', memberCount: 4, conceptGroup: '工程交付' },
      { ...base, key: 'z', label: '本周安排', memberCount: 3, conceptGroup: null },
    ]} />,
  );
  const root = tree.root;
  expect(root.findByProps({ className: 'kb-subject-tally' }).children.join('')).toBe('3 线 · 19');
  expect(root.findByProps({ className: 'kb-objective-tally' }).children.join('')).toBe('2 · 16');
  const selected = root.findByProps({ 'aria-current': 'true' });
  expect(selected.props['data-status']).toBe('stable');
  expect(selected.props.title).toContain('路桥验收');
  selected.props.onClick();
  expect(onSelect).toHaveBeenCalledWith('x');
  tree.unmount();
});

it('值得读沿用服务端顺序，预览无需外发，确认只传可见事实的核对值', async () => {
  const mock = vi.mocked(knowledgeRequest);
  const reading = {
    basis: 'discussion',
    before: { text: '先完成东桥初验', at: '2026-03-01', kind: 'decision', meetingId: 'm1', turn: 1 },
    after: { text: '新增夜航测试', at: '2026-03-04', kind: 'commitment', meetingId: 'm2', turn: 2 },
    revision: 'v1',
  };
  const items = [
    { ...card, reading, memberCount: 2 },
    {
      ...card,
      key: 'z',
      reading: {
        ...reading,
        revision: 'v2',
        after: { ...reading.after, text: '', kind: 'report' },
        rel: 'progresses',
      },
      memberCount: 90,
    },
  ];
  items.reverse(); // 未送评的汇报必须保留原顺序
  mock
    .mockClear()
    .mockImplementation(async (_url, method) =>
      method === 'POST'
        ? ({ data: { items: [{ id: 1, verdict: 'read', reason: '有新增交付' }] } } as never)
        : ({
            data: {
              lens: 'reading',
              readingCount: 2,
              counts: { index: 0, discovery: 1, leads: 1 },
              total: 2,
              items,
              reviewEnabled: true,
            },
          } as never),
    );
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      <MemoryRouter initialEntries={['/kb/storylines?lens=reading&scopeId=s&line=x']}>
        <StorylineWorkspace />
      </MemoryRouter>,
    );
  });
  expect(String(mock.mock.calls[0][0])).toContain('lens=reading');
  expect(
    tree.root
      .findAll((n) => n.type === 'button' && n.props['data-story-key'])
      .map((n) => n.props['data-story-key']),
  ).toEqual(['z', 'x']);
  expect(
    tree.root
      .findByProps({ 'data-story-key': 'x' })
      .findByProps({ className: 'kb-reading-preview' })
      .children.join(''),
  ).toBe('新增夜航测试');
  const button = (s: string) =>
    tree.root.findAllByType('button').find((b) => b.children.join('').includes(s))!;
  await act(async () => button('AI 对读').props.onClick());
  expect(JSON.stringify(tree.toJSON())).toContain('新增夜航测试');
  expect(mock).toHaveBeenCalledTimes(1);
  await act(async () => button('确认发送').props.onClick());
  expect(mock.mock.calls[1][0]).toContain('reading-review?workspaceId=w&scopeId=s');
  expect(mock.mock.calls[1][3]).toEqual({ confirmed: true, items: [{ key: 'x', revision: 'v1' }] });
  expect(JSON.stringify(tree.toJSON())).toContain('有新增交付');
  expect(tree.root.findAllByType('button').filter(b => b.props['data-story-key']).map(b => b.props['data-story-key'])).toEqual(['z', 'x']);
  tree.unmount();
});

it('较早事实缺少原话位置时指向会议原文，汇报展示对应节选', () => {
  const reading = {
    basis: 'progress' as const,
    rel: 'progresses',
    revision: 'v',
    before: { text: '准备验收', meetingId: 'one', at: '2026-04-02', kind: 'commitment' },
    after: { text: '', meetingId: 'two', at: '2026-04-04', kind: 'report', turn: 4, excerpt: '已送交报告' },
  };
  const tree = create(
    <MemoryRouter>
      <ReadingEvidence reading={reading} />
    </MemoryRouter>,
  );
  expect(tree.root.findAllByType('a').map((a) => a.props.href)).toEqual([
    '/meeting/one/c?tab=transcript',
    '/meeting/two/c?tab=transcript&turn=4',
  ]);
  expect(JSON.stringify(tree.toJSON())).toContain('已送交报告');
  tree.unmount();
});
