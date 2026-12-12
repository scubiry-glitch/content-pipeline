import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Library } from '../src/prototype/meeting/Library';
import { ScopePicker } from '../src/prototype/meeting/ScopePicker';

const api = vi.hoisted(() => ({ listScopes: vi.fn(), listMeetings: vi.fn(), mobile: false }));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: api }));
vi.mock('../src/prototype/meeting/CandidateReview', () => ({ CandidateReview: () => null }));
vi.mock('../src/prototype/meeting/SuggestionReview', () => ({ SuggestionReview: () => null }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ currentWorkspace: { id: 'demo' } }) }));
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => api.mobile }));

const directories = {
  project: [{ id: 'p', name: '项目甲' }, { id: 'child', name: '子项目', parentScopeId: 'p' }],
  client: [{ id: 'c', name: '相关方甲' }, { id: 'other', name: '相关方乙' }],
  topic: [{ id: 't', name: '主题甲' }],
};
const meetings = [
  { id: '1', title: '第一场', scope_bindings: [{ kind: 'project', scopeId: 'child' }] },
  { id: '2', title: '第二场', scope_bindings: [{ kind: 'client', scopeId: 'other' }, { kind: 'client', scopeId: 'c' }] },
  { id: '3', title: '第三场', scope_bindings: [{ kind: 'topic', scopeId: 't' }] },
];
let root: ReactTestRenderer;
let navigate: ReturnType<typeof useNavigate>;
function Probe() {
  navigate = useNavigate();
  return <output>{useLocation().search}</output>;
}
async function render(query = '') {
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/meeting/library' + query]} future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
      <Library /><Probe />
    </MemoryRouter>);
  });
}
const params = () => new URLSearchParams(root.root.findByType('output').children.join(''));
const picker = () => root.root.findByType(ScopePicker).props;
const choose = async (label: string) => {
  await act(async () => root.root.findByProps({ 'aria-label': label }).props.onClick());
};
const names = () => root.root.findAllByProps({ className: 'ml-name' }).map(n => n.children.join(''));
const click = (text: string) => act(async () => {
  root.root.findAllByType('button').find(b => b.children.includes(text))!.props.onClick();
});
beforeEach(() => {
  api.mobile = false;
  api.listScopes.mockImplementation(async ({ kind }: { kind: keyof typeof directories }) => ({ items: directories[kind] }));
  api.listMeetings.mockResolvedValue({ items: meetings });
});
afterEach(() => {
  act(() => root?.unmount());
  vi.resetAllMocks();
});

it('从今天进入父项目，右上角切到相关方或全库，分组和前进后退同步且复用原请求', async () => {
  await render('?tab=keep&scopeKind=project&scopeId=p');
  expect(names()).toEqual(['第一场']);
  expect(root.root.findByProps({ className: 'ml-header' }).findByType(ScopePicker)).toBeTruthy();
  expect(picker().selectedId).toBe('p');
  expect(picker().groups.map((g: { id: string }) => g.id)).toEqual(['all', 'project', 'client', 'topic']);
  expect(picker().meta).toContain('1 场');
  await choose('会议范围，项目甲');
  await choose('相关方');
  await choose('相关方甲');
  expect(names()).toEqual(['第二场']);
  expect(params().get('scopeKind')).toBe('client');
  expect(params().get('scopeId')).toBe('c');
  await choose('会议范围，相关方甲');
  await choose('全库');
  expect(params().has('scopeId')).toBe(false);
  expect(params().get('tab')).toBe('keep');
  expect(names()).toHaveLength(3);
  expect(picker().meta).toContain('3 场');
  expect(root.root.findAllByType('button').find(b => b.children.includes('按相关方'))!.props['aria-pressed']).toBe(true);
  await act(async () => navigate(-1));
  expect(names()).toEqual(['第二场']);
  await act(async () => navigate(-1));
  expect(names()).toEqual(['第一场']);
  await act(async () => navigate(1));
  expect(picker().selectedId).toBe('c');
  expect(api.listMeetings).toHaveBeenCalledOnce();
  expect(api.listScopes).toHaveBeenCalledTimes(3);
});

it('分组树与右上角同步，同一场会议关联两个子分组时在父级只计一次', async () => {
  api.listScopes.mockImplementation(async ({ kind }: { kind: keyof typeof directories }) => ({
    items: kind === 'client' ? [
      { id: 'parent', name: '合作伙伴' },
      ...directories.client.map(scope => ({ ...scope, parent_scope_id: 'parent' })),
    ] : directories[kind],
  }));
  await render('?scopeKind=client');
  const parent = root.root.findAllByProps({ title: '双击改名' }).find(n => n.children.includes('合作伙伴'))!;
  await act(async () => parent.parent!.props.onClick());
  expect(params().get('scopeId')).toBe('parent');
  expect(names()).toEqual(['第二场']);
  await choose('会议范围，合作伙伴');
  expect(root.root.findByProps({ 'aria-label': '合作伙伴' }).findByType('small').children).toEqual(['1 场会议']);
  await choose('合作伙伴 / 相关方甲');
  expect(params().get('scopeId')).toBe('c');
  expect(api.listScopes).toHaveBeenCalledTimes(3);
});

it.each(['?scopeKind=client&scopeId=child', '?scopeKind=project&scopeId=missing', '?scopeKind=wrong&scopeId=child'])(
  '无效范围不展示其他分组的数据并允许回到全部 %s', async query => {
    await render(query);
    expect(names()).toEqual([]);
    expect(picker().unavailable).toBe(true);
    expect(root.root.findByType('h2').children).toEqual(['范围不可用']);
    await click('返回全部');
    expect(names()).toHaveLength(3);
    expect(params().has('scopeId')).toBe(false);
  });

it('分组接口失败时不误显会议，重试仅重读分组目录', async () => {
  api.listScopes.mockRejectedValueOnce(new Error('offline'));
  await render('?scopeKind=project&scopeId=child');
  expect(names()).toEqual([]);
  expect(picker().failed).toBe(true);
  await act(async () => picker().retry());
  expect(names()).toEqual(['第一场']);
  expect(api.listMeetings).toHaveBeenCalledOnce();
});

it('手机保留原生选择，归档和分组状态可由浏览器历史恢复', async () => {
  api.mobile = true;
  await render('?scopeKind=topic&scopeId=t');
  expect(root.root.findAllByType(ScopePicker)).toHaveLength(0);
  const select = () => root.root.findByProps({ 'aria-label': '筛选分组' });
  expect(select().props.value).toBe('t');
  expect(names()).toEqual(['第三场']);
  await click('按项目');
  await act(async () => select().props.onChange({ target: { value: 'child' } }));
  expect(params().get('scopeId')).toBe('child');
  expect(names()).toEqual(['第一场']);
  await click('查看归档');
  expect(params().get('scopeId')).toBe('child');
  await act(async () => navigate(-1));
  expect(api.listMeetings).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'active' }), expect.anything());
  expect(select().props.value).toBe('child');
  expect(api.listScopes).toHaveBeenCalledTimes(3);
});

it('今天的菜单与会议库共用当前工作区内的一次目录加载，保留层级', async () => {
  const { MeetingScopeProvider } = await import('../src/prototype/meeting/_scopeContext');
  const { LibraryScopeShortcut } = await import('../src/prototype/meeting/AxisScopeControls');
  function View() {
    return useLocation().pathname === '/meeting/today' ? <LibraryScopeShortcut /> : <Library />;
  }
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/meeting/today']} future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
      <MeetingScopeProvider><View /></MeetingScopeProvider>
    </MemoryRouter>);
  });
  expect(api.listScopes).not.toHaveBeenCalled();
  await choose('会议范围，全库');
  await choose('项目');
  await choose('项目甲');
  expect(names()).toEqual(['第一场']);
  expect(api.listScopes).toHaveBeenCalledTimes(3);
});
