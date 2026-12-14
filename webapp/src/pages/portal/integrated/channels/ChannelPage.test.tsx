import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ChannelPage from './ChannelPage';

const { auth, load, pulse } = vi.hoisted(() => ({
  auth: { user: { id: 'u' }, currentWorkspace: { id: 'one' as string | null } }, load: vi.fn(), pulse: vi.fn(),
}));
vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../../../components/WorkspacePill', () => ({ WorkspacePill: () => null }));
vi.mock('../../../../shared/moments/WorkspaceMoments', () => ({ WorkspaceMoments: () => <p>小笺目录</p> }));
vi.mock('../useDeskFeed', () => ({ useDeskFeed: load }));
vi.mock('./DirectoryFeeds', () => ({ StudioBody: () => <p>任务进度</p> }));
vi.mock('./ExpertDesk', () => ({ ExpertDesk: () => <p>顾问列表</p> }));
vi.mock('../../../../apps/ceo/shared/roomPulse', async orig => ({ ...await orig<object>(), fetchRoomsPulse: pulse }));

let tree: ReactTestRenderer;
function view(path: string) {
  return <MemoryRouter initialEntries={['/home-preview/' + path]}><Routes>
    <Route path="/home-preview/:channel" element={<ChannelPage />} />
    <Route path="/home-preview" element={<div>回到工作台</div>} />
  </Routes></MemoryRouter>;
}
async function mount(path: string) {
  await act(async () => { tree = create(view(path)); });
}
const text = () => JSON.stringify(tree.toJSON());
const links = () => tree.root.findAllByType('a').map(a => a.props.href);
beforeEach(() => {
  auth.currentWorkspace.id = 'one';
  load.mockReturnValue({ signals: [
    { key: 'meeting:a', source: 'meeting', title: '校对预算', href: '/meeting/a/a' },
    { key: 'document:b', source: 'document', title: '开店手册', href: '/kb/nodes/b?kind=document' },
  ], relations: [], stats: null, plan: null, loading: false, failed: [], reload: vi.fn() });
  pulse.mockResolvedValue({ rooms: {}, savedSourceKeys: [] });
});
afterEach(() => { if (tree) act(() => tree.unmount()); vi.clearAllMocks(); vi.unstubAllGlobals(); });
it.each([
  ['meetings', '/meeting/today', '/meeting/library', '校对预算'],
  ['knowledge', '/kb', '/kb/graph', '开店手册'],
  ['ceo', '/ceo/internal/ceo', '/ceo/internal/ceo/planning', '六棱镜'],
  ['experts', '/expert-library', '/expert-comparison', '顾问列表'],
  ['studio', '/tasks', '/assets', '任务进度'],
])('新版 %s 保留原频道入口、重点子页和当前导航', async (key, old, sub, content) => {
  await mount(key);
  expect(links()).toEqual(expect.arrayContaining([old, sub, '/home-preview', '/home-preview/moments']));
  expect(tree.root.findAllByType('a').filter(a=>a.props['aria-current']==='page').map(a=>a.props.href))
    .toEqual(['/home-preview/' + key]);
  expect(text()).toContain('原频道首页');
  expect(text()).toContain(content);
});
it.each([
  ['meetings', 'plum'], ['knowledge', 'bamboo'], ['ceo', 'sails'],
  ['experts', 'pavilion'], ['studio', 'study'], ['moments', 'letters'],
])('%s 先呈现专属画面 %s，再显示频道导航', async (page, scene) => {
  await mount(page);
  const art = tree.root.findByProps({ 'data-scene': scene });
  expect(art.props['aria-hidden']).toBe(true);
  expect(text().indexOf('data-scene')).toBeLessThan(text().indexOf('desk-header'));
  if (page === 'experts') {
    expect(art.findAllByProps({ transform: 'translate(313 128)' })).toHaveLength(1);
    expect(art.findAllByProps({ transform: 'translate(319 132)' })).toHaveLength(0);
  }
  if (page !== 'studio') expect(tree.root.findByType('nav').findAllByType('a')).toHaveLength(5);
});
it('进入新频道从头图开始，直接载入时保留浏览器记录的位置', async () => {
  const scrollTo = vi.fn();
  vi.stubGlobal('window', { scrollTo, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  await mount('knowledge');
  expect(scrollTo).not.toHaveBeenCalled();
  const link = tree.root.findAllByType('a').find(a => a.props.href === '/home-preview/experts')!;
  await act(async () => { link.props.onClick({ button: 0, preventDefault: vi.fn() }); });
  expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
});
it('频道切换后只保留当前来源',async()=>{
  await mount('knowledge');
  expect(text()).not.toContain('校对预算');
  expect(links()).toContain('/kb/nodes/b?kind=document');
  const link = tree.root.findAllByType('a').find(a=>a.props.href==='/home-preview/meetings')!;
  await act(async()=>{link.props.onClick({button:0,preventDefault:vi.fn()});});
  expect(text()).toContain('校对预算');
  expect(text()).not.toContain('开店手册');
  expect(text()).toContain('plum');
  expect(text()).not.toContain('bamboo');
});
it('没有工作区时不加载任何业务数据',async()=>{
  auth.currentWorkspace.id=null;
  await mount('ceo');
  expect(links()).toContain('/settings/workspaces');
  expect(pulse).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});
it('切换工作区时旧的六室摘要失效',async()=>{
  let finish!: (data:unknown)=>void;
  pulse.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  await mount('ceo');
  const signal = pulse.mock.calls[0][0];
  auth.currentWorkspace.id='two';
  await act(async()=>tree.update(view('ceo')));
  expect(signal.aborted).toBe(true);
  await act(async()=>finish({rooms:{compass:{room:'compass',headline:'旧工作区内容'}}, priorityRoom:'compass'}));
  expect(text()).not.toContain('旧工作区内容');
});
it('小笺有独立入口，无须额外读取其他频道',async()=>{
  await mount('moments');
  expect(text()).toContain('小笺目录');
  expect(load).toHaveBeenCalledWith(undefined, undefined);
});
it('无效频道安全返回工作台',async()=>{
  await mount('invalid');
  expect(text()).toContain('回到工作台');
});
