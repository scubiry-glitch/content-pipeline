import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, useNavigate, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Library } from '../src/prototype/meeting/Library';
import { NewMeeting } from '../src/prototype/meeting/NewMeeting';

const { listMeetings, listScopes, grepMeeting, getRun, uploadMeetingTask, importMeetingJson, archiveMeeting, unarchiveMeeting, env } = vi.hoisted(() => ({
  listMeetings: vi.fn(), listScopes: vi.fn(), grepMeeting: vi.fn(), getRun: vi.fn(),
  uploadMeetingTask: vi.fn(), importMeetingJson: vi.fn(), archiveMeeting: vi.fn(), unarchiveMeeting: vi.fn(), env: { mobile: false },
}));
vi.mock('../src/api/meetingNotes', () => ({
  meetingNotesApi: { listMeetings, listScopes, grepMeeting, getRun, uploadMeetingTask, importMeetingJson, archiveMeeting, unarchiveMeeting },
  streamRunProgress: () => () => {},
}));
vi.mock('../src/prototype/meeting/CandidateReview', () => ({ CandidateReview: () => null }));
vi.mock('../src/prototype/meeting/SuggestionReview', () => ({ SuggestionReview: () => null }));
vi.mock('../src/prototype/meeting/GenerationCenter', () => ({ StagedRunDetails: () => null }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ currentWorkspace: { id: 'test' } }) }));
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => env.mobile }));
vi.mock('../src/api/client', () => ({ bindingsApi: {}, expertLibraryApi: {} }));
vi.mock('../src/hooks/useExpertApi', () => ({ EXPERT_API_KEYS: { experts: () => 'experts' } }));
vi.mock('../src/hooks/useSWRConfig', () => ({ useCachedData: () => ({ data: [] }) }));

const id = '05baffb6-2597-4fe5-aa4c-ef687e059e6a';
const meeting = {
  id, title: '发布会', meeting_kind: '评审会', last_run: { state: 'succeeded' },
  scope_bindings: [{ scopeId: 'group-6', kind: 'project', name: '特殊分组' }],
};
function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return <>
    <output>{location.pathname + location.search}</output>
    <button onClick={() => navigate('/meeting/new')}>再次新建</button>
  </>;
}
let root: ReactTestRenderer;
const render = async (node: React.ReactNode, url = '/') => {
  await act(async () => { root = create(<MemoryRouter initialEntries={[url]}>{node}<LocationProbe /></MemoryRouter>); });
};
const text = () => root.root.findAll(node => typeof node.type === 'string')
  .flatMap(node => node.children.filter(c => typeof c === 'string')).join(' ');
const button = (name: string) => root.root.findAllByType('button').find(b => b.children.includes(name))!;
const input = () => root.root.findByProps({ 'aria-label': '搜索会议' });
const enter = async (value: string) => act(async () => { input().props.onChange({ target: { value } }); });
beforeEach(() => {
  env.mobile = false;
  vi.stubGlobal('window', { matchMedia: () => ({ matches: env.mobile, addEventListener() {}, removeEventListener() {} }) });
  listMeetings.mockResolvedValue({ items: [meeting] });
  listScopes.mockImplementation(({ kind }: { kind: string }) => Promise.resolve({ items: kind !== 'project' ? [] :
    Array.from({ length: 7 }, (_, i) => ({ id: 'group-' + i, kind, name: i === 6 ? '特殊分组' : '分组' + i })) }));
});
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('会议库仅保留可用的搜索，空摘要、假分组、占位导出和技术编号不占位', async () => {
  await render(<Library />);
  expect(text()).toContain('发布会');
  expect(text()).not.toMatch(/新建纪要|standard|张力|共识|分歧|ef687e059e6a|\/ library/);
  expect(button('搜索')).toBeUndefined();
  const card = root.root.findAllByProps({ role: 'button' }).find(c => c.props.draggable);
  await act(async () => card!.props.onClick());
  expect(text()).not.toMatch(/导出为 PDF|解析摘要|c-yuanling|t-ai-infra/);
  expect(text()).toContain('特殊分组');
  expect(text()).toContain('归档');
});

it('标题搜索也匹配分组与类型，正文检索不受标题筛选影响，换词后清空旧结果', async () => {
  grepMeeting.mockResolvedValue({ items: [{ axis: 'source', snippet: '正文命中' }] });
  await render(<Library />);
  for (const q of ['特殊分组', '评审会']) {
    await enter(q);
    expect(text()).toContain('发布会');
  }
  await enter('交接清单');
  await act(async () => button('全文搜索').props.onClick());
  expect(grepMeeting).toHaveBeenCalledWith(id, '交接清单', 8);
  expect(text()).toContain('正文命中');
  expect(text()).not.toContain('这个分组里还没有');
  await enter('不同关键词');
  expect(text()).not.toContain('正文命中');
});

it('全文查询部分失败要说明覆盖范围，迟到的旧结果不能覆盖新搜索', async () => {
  let resolve!: (r: unknown) => void;
  grepMeeting.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise(r => { resolve = r; }));
  await render(<Library />);
  await enter('外部反馈');
  await act(async () => button('全文搜索').props.onClick());
  expect(text()).toContain('未能完成检索');
  expect(text()).not.toContain('没有找到');
  await act(async () => { void button('全文搜索').props.onClick(); });
  await enter('另一次');
  await act(async () => { resolve({ items: [{ axis: 'source', snippet: '旧查询结果' }] }); });
  expect(text()).not.toContain('旧查询结果');
});

it('手机可选第六个以后的分组，也可以查看归档', async () => {
  env.mobile = true;
  await render(<Library />);
  const selector = root.root.findByProps({ 'aria-label': '筛选分组' });
  expect(selector.findAllByType('option')).toHaveLength(8);
  await act(async () => button('查看归档').props.onClick());
  expect(listMeetings).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'archived' }), expect.anything());
  expect(text()).toContain('返回会议库');
});

it('真实上传保留可选分析与三种其他入口，没有假目录或示例文件，重复文件直达原会议', async () => {
  uploadMeetingTask.mockResolvedValue({ import: { assetIds: [id] }, duplicateOf: id, runs: [] });
  await render(<NewMeeting />);
  expect(text()).not.toMatch(/已识别项目目录|录制文件|zoom-recording|尽调包|step 1|SDK 直连/);
  expect(text()).toContain('绑定目录');
  expect(text()).toContain('从历史中选');
  expect(text()).toContain('JSON');
  expect(text()).toContain('重要会议');
  const file = { name: '真实文件.md' };
  await act(async () => { await root.root.findByProps({ type: 'file' }).props.onChange({ target: { files: [file] } }); });
  expect(uploadMeetingTask).toHaveBeenCalledWith(file, 'auto', expect.objectContaining({ important: false }));
  expect(root.root.findByType('output').children).toEqual(['/meeting/' + id + '/a']);
});

it('已完成任务无真实费用时不显示示例数字，使用真实会议跳转', async () => {
  getRun.mockResolvedValue({ state: 'succeeded', scope: { kind: 'meeting', id } });
  await render(<NewMeeting />, '/meeting/new?runId=task');
  expect(text()).toContain('解析完成');
  expect(text()).not.toMatch(/mock|41,382|8,240|49,622|6 维度产出|API · 轮询中|run-237|48 秒|at-risk/);
  await act(async () => button('打开会议').props.onClick());
  expect(root.root.findByType('output').children).toEqual(['/meeting/' + id + '/a']);
});

it('历史导入在没有真实专家时也能继续，不显示示例推荐分或内部调度说明', async () => {
  await render(<NewMeeting />);
  await act(async () => button('从历史中选').props.onClick());
  await act(async () => root.root.findByProps({ 'aria-label': '选择发布会' }).props.onClick());
  await act(async () => button('继续选择专家').props.onClick());
  expect(text()).toContain('暂无可选专家');
  expect(text()).not.toMatch(/match|80 %|DAG|scheduler|batch-ops|step 2|左晖/);
  expect(button('生成会议纪要')).toBeTruthy();
});

it('任务自动切换时跟随新任务，按后端给出的总数显示用量，不编造拆分', async () => {
  getRun.mockResolvedValueOnce({ state: 'failed', metadata: { fallback: { runId: 'replacement' } } })
    .mockResolvedValueOnce({ state: 'succeeded', scope: { kind: 'meeting', id }, costTokens: 700 });
  await render(<NewMeeting />, '/meeting/new?runId=task');
  expect(getRun).toHaveBeenLastCalledWith('replacement');
  expect(text()).toContain('700');
  expect(text()).not.toMatch(/560|140|失败/);
});

it('任务状态不可用时提供重新读取，不把查询错误视为解析失败或发起新任务', async () => {
  getRun.mockRejectedValue(new Error('→ 404'));
  await render(<NewMeeting />, '/meeting/new?runId=task');
  expect(text()).toContain('任务不存在');
  expect(button('重新读取')).toBeTruthy();
  expect(button('重试本次任务')).toBeUndefined();
});

it('普通上传和 JSON 入口均拒绝脚本文件，拖放也不能读取内容', async () => {
  await render(<NewMeeting />);
  const file = { name: '会议.tsx', size: 20, text: vi.fn() };
  const drop = async () => {
    const target = root.root.find(node => typeof node.props.onDrop === 'function');
    await act(async () => target.props.onDrop({ preventDefault() {}, dataTransfer: { files: [file] } }));
  };
  await drop();
  expect(text()).toContain('请先导出 JSON');
  await act(async () => button('JSON 导入').props.onClick());
  expect(root.root.findByProps({ type: 'file' }).props.accept).not.toContain('.ts');
  await drop();
  expect(text()).toContain('请先导出 JSON');
  expect(uploadMeetingTask).not.toHaveBeenCalled();
  expect(file.text).not.toHaveBeenCalled();
});

it.each([
  { title: '已导出会议', analysis: { summary: { tldr: '会议摘要' } } },
  { title: '已导出会议', summary: { tldr: '会议摘要' } },
])('导入合法 JSON 后可预览并保留原始数据形态 %o', async body => {
  await render(<NewMeeting />);
  await act(async () => button('JSON 导入').props.onClick());
  const file = { name: '会议.json', size: 100, text: async () => JSON.stringify(body) };
  await act(async () => root.root.findByProps({ type: 'file' }).props.onChange({ target: { files: [file] } }));
  expect(text()).toContain('已导出会议');
  expect(text()).not.toMatch(/风险|新认知|共识/);
  importMeetingJson.mockResolvedValue({ ok: true, id });
  await act(async () => button('导入并打开').props.onClick());
  expect(importMeetingJson).toHaveBeenCalledWith(body);
});

it('从任务进度再次新建时回到资料选择，不再展示上一场解析', async () => {
  getRun.mockResolvedValue({ state: 'succeeded', scope: { kind: 'meeting', id } });
  await render(<NewMeeting />, '/meeting/new?runId=task');
  await act(async () => button('再次新建').props.onClick());
  expect(text()).toContain('选择会议资料');
  expect(text()).not.toContain('打开会议');
});

it('移动端预览可以归档和恢复，不丢失归档入口', async () => {
  env.mobile = true;
  listMeetings.mockResolvedValueOnce({ items: [meeting] })
    .mockResolvedValueOnce({ items: [{ ...meeting, archived: true }] });
  const open = async () => {
    const card = root.root.findAllByProps({ role: 'button' }).find(c => c.props.className === 'ml-card');
    await act(async () => card!.props.onClick());
  };
  await render(<Library />);
  await open();
  await act(async () => button('归档会议').props.onClick());
  expect(archiveMeeting).toHaveBeenCalledWith(id);
  expect(text()).not.toContain('发布会');
  await act(async () => button('查看归档').props.onClick());
  await open();
  await act(async () => button('取消归档 · 恢复到列表').props.onClick());
  expect(unarchiveMeeting).toHaveBeenCalledWith(id);
  expect(text()).not.toContain('发布会');
});

it('会议库降级不冒充空库，重试可恢复', async () => {
  listMeetings.mockResolvedValueOnce({ items: [], meta: { display_state: 'degraded' } });
  await render(<Library />);
  expect(text()).toContain('会议列表暂时无法加载');
  expect(text()).not.toContain('暂无会议');
  await act(async () => button('重试').props.onClick());
  expect(text()).toContain('发布会');
});

it('从历史选择时识别降级并提供重试', async () => {
  listMeetings.mockResolvedValueOnce({ items: [], meta: { display_state: 'degraded' } });
  await render(<NewMeeting />);
  await act(async () => button('从历史中选').props.onClick());
  expect(text()).toContain('历史资料暂时无法加载');
  expect(text()).not.toContain('暂无历史导入记录');
  await act(async () => button('重试').props.onClick());
  expect(text()).toContain('发布会');
});

it('无法恢复原参数的旧任务可调整分析方式，不提供无效重试', async () => {
  getRun.mockResolvedValue({ state: 'failed', scope: { kind: 'meeting', id } });
  await render(<NewMeeting />, '/meeting/new?runId=task');
  expect(button('调整分析方式')).toBeTruthy();
  expect(button('重试本次任务')).toBeUndefined();
});

it('具备分析方式和预设的任务可从深链恢复重试', async () => {
  getRun.mockResolvedValue({ state: 'failed', scope: { kind: 'meeting', id }, preset: 'standard', metadata: { mode: 'staged' } });
  await render(<NewMeeting />, '/meeting/new?runId=task');
  expect(button('重试本次任务')).toBeTruthy();
});
