import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AxisRegeneratePanel, analysisResultLink } from '../src/prototype/meeting/AxisRegeneratePanel';

const state = vi.hoisted(() => ({
  scope: { kindId: 'project', label: '项目甲', effectiveScopeId: 'p-1', loading: false, unavailable: false, failed: false },
  config: vi.fn(), snapshot: vi.fn(), enqueue: vi.fn(), meetings: vi.fn(),
}));
vi.mock('../src/prototype/meeting/_scopeContext', () => ({ useMeetingScope: () => state.scope }));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: {
  getAxisRecomputeConfig: state.config, createVersion: state.snapshot, enqueueRun: state.enqueue, listMeetings: state.meetings,
} }));

let root: ReactTestRenderer;
const panel = () => <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
  <AxisRegeneratePanel initialAxis="projects" currentTab="risks" />
</MemoryRouter>;
const render = async () => { await act(async () => { root = create(panel()); }); };
const content = () => JSON.stringify(root.toJSON());
const button = (label: string) => root.root.findAllByType('button').find(b => b.children.includes(label))!;
const prepare = () => button('备份并确认重算');
const submit = () => button('确认重算');
const check = () => root.root.findByProps({ type: 'checkbox' });
async function confirm() {
  expect(submit().props.disabled).toBe(true);
  await act(async () => check().props.onChange({ target: { checked: true } }));
  expect(submit().props.disabled).toBe(true);
  await act(async () => root.root.findByProps({ placeholder: '重算' }).props.onChange({ target: { value: '重算' } }));
  expect(submit().props.disabled).toBe(false);
}
const version = { versionId: 'v-one', versionLabel: 'v1', meetingCount: 3 };
beforeEach(() => {
  vi.resetAllMocks();
  state.scope = { kindId: 'project', label: '项目甲', effectiveScopeId: 'p-1', loading: false, unavailable: false, failed: false };
  state.config.mockResolvedValue({ default_mode: 'multi-axis', modes: ['multi-axis', 'staged'] });
  state.meetings.mockResolvedValue({ items: [{ id: 'm-1', title: '团队例会' }] });
  state.snapshot.mockResolvedValue(version);
  state.enqueue.mockResolvedValue({ runId: 'run' });
});
afterEach(() => act(() => root?.unmount()));

it.each([
  ['all', '', '全库', 'library'], ['client', 'c-1', '相关方甲', 'client'],
  ['topic', 't-1', '主题甲', 'topic'], ['project', 'p-1', '项目甲', 'project'],
])('按 %s 范围显示、备份、确认和入队，打开面板不发起重算', async (kindId, effectiveScopeId, label, kind) => {
  Object.assign(state.scope, { kindId, effectiveScopeId, label });
  await render();
  expect(content()).toContain(label);
  expect(content()).not.toContain('自动增量');
  const target = root.root.findByType('a').props.href;
  const url = new URL(target, 'https://example.invalid');
  expect(url.pathname).toBe('/meeting/generation-center');
  expect(url.searchParams.get('scopeId')).toBe(effectiveScopeId || null);
  expect(state.snapshot).not.toHaveBeenCalled();
  expect(prepare().props.disabled).toBe(false);
  await act(async () => prepare().props.onClick());
  expect(state.snapshot).toHaveBeenCalledWith({ scopeKind: kind, scopeId: effectiveScopeId || null, axis: 'projects' });
  expect(state.enqueue).not.toHaveBeenCalled();
  expect(JSON.stringify(root.root.findByProps({ role: 'alertdialog' }).findAllByType('b').map(b => b.children))).toContain(label);
  await confirm();
  await act(async () => submit().props.onClick());
  expect(state.enqueue).toHaveBeenCalledWith(expect.objectContaining({
    scope: effectiveScopeId ? { kind, id: effectiveScopeId } : { kind }, axis: 'projects', subDims: ['risk_heat'],
  }));
});

it.each([{ loading: true }, { unavailable: true }, { failed: true }, { effectiveScopeId: '' }, { kindId: 'broken' }])(
  '尚未就绪或失效的范围 %j 不会回退全库', async patch => {
    Object.assign(state.scope, patch);
    await render();
    expect(prepare()?.props.disabled ?? true).toBe(true);
    expect(content()).toContain('无法重算');
    expect(state.snapshot).not.toHaveBeenCalled();
  },
);

it('确认中切换范围时撤销旧的确认，必须重新备份', async () => {
  await render();
  await act(async () => prepare().props.onClick());
  await confirm();
  state.scope = { ...state.scope, effectiveScopeId: 'p-2', label: '项目乙' };
  await act(async () => root.update(panel()));
  expect(submit()).toBeUndefined();
  expect(state.enqueue).not.toHaveBeenCalled();
  await act(async () => prepare().props.onClick());
  expect(state.snapshot).toHaveBeenLastCalledWith({ scopeKind: 'project', scopeId: 'p-2', axis: 'projects' });
  expect(submit().props.disabled).toBe(true);
});

it('已取消的备份即使晚返回也不能解锁失败的新确认', async () => {
  let resolve!: (value: typeof version) => void;
  state.snapshot.mockReturnValueOnce(new Promise(r => { resolve = r; })).mockRejectedValueOnce(new Error('备份失败'));
  await render();
  await act(async () => { void prepare().props.onClick(); });
  await act(async () => button('取消重算').props.onClick());
  await act(async () => prepare().props.onClick());
  await act(async () => resolve(version));
  expect(check().props.disabled).toBe(true);
  expect(submit().props.disabled).toBe(true);
  expect(state.enqueue).not.toHaveBeenCalled();
});

it('分层模式只对用户选择的单场会议备份和提交', async () => {
  state.config.mockResolvedValue({ modes: ['staged'], default_mode: 'staged' });
  await render();
  expect(prepare().props.disabled).toBe(true);
  await act(async () => root.root.findByType('select').props.onChange({ target: { value: 'm-1' } }));
  await act(async () => prepare().props.onClick());
  expect(state.snapshot).toHaveBeenCalledWith({ scopeKind: 'meeting', scopeId: 'm-1', axis: 'all' });
  await confirm();
  await act(async () => submit().props.onClick());
  expect(state.enqueue).toHaveBeenCalledWith(expect.objectContaining({
    scope: { kind: 'meeting', id: 'm-1' }, axis: 'all', mode: 'staged', subDims: undefined,
  }));
});

it('仅用户明确切换至全库后才扩大范围，主动选中的分析项也写入请求', async () => {
  await render();
  const library = root.root.findByProps({ 'aria-label': '全库' });
  expect(library.props['aria-pressed']).toBe(false);
  await act(async () => library.props.onClick());
  const extra = root.root.findByProps({ 'aria-label': '假设清单' });
  expect(extra.props['aria-pressed']).toBe(false);
  await act(async () => extra.props.onClick());
  expect(state.snapshot).not.toHaveBeenCalled();
  await act(async () => prepare().props.onClick());
  expect(state.snapshot).toHaveBeenCalledWith({ scopeKind: 'library', scopeId: null, axis: 'projects' });
  await confirm();
  await act(async () => submit().props.onClick());
  expect(state.enqueue).toHaveBeenCalledWith(expect.objectContaining({
    scope: { kind: 'library' }, subDims: ['risk_heat', 'assumptions'],
  }));
});

it('模式尚未加载完不允许创建备份，避免打开确认后默认范围变化', async () => {
  state.config.mockReturnValueOnce(new Promise(() => {}));
  await render();
  expect(prepare().props.disabled).toBe(true);
  await act(async () => prepare().props.onClick());
  expect(state.snapshot).not.toHaveBeenCalled();
});

it('知识轴假设清单只备份和重算当前分组的项目假设', async () => {
  await act(async () => {
    root = create(<MemoryRouter><AxisRegeneratePanel initialAxis="knowledge" currentTab="assumptions" /></MemoryRouter>);
  });
  await act(async () => prepare().props.onClick());
  expect(state.snapshot).toHaveBeenCalledWith({ scopeKind: 'project', scopeId: 'p-1', axis: 'projects' });
  await confirm();
  await act(async () => submit().props.onClick());
  expect(state.enqueue).toHaveBeenCalledWith(expect.objectContaining({
    scope: { kind: 'project', id: 'p-1' }, axis: 'projects', subDims: ['assumptions'],
  }));
});

it.each([
  ['assumptions', 'knowledge?tab=assumptions'], ['risk_heat', 'projects?tab=risks'],
  ['commitments', 'people?tab=commitments'], ['cognitive_biases', 'people?tab=blind_spots'],
  ['model_hitrate', 'knowledge?tab=mental_models'],
])('生成中心的 %s 结果回到具体页签和原分组', (sub, path) => {
  expect(analysisResultLink(sub, 's-1')).toBe('/meeting/axes/' + path + '&scopeId=s-1');
  expect(analysisResultLink(sub)).toBe('/meeting/axes/' + path);
});
