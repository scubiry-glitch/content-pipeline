import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProfileEditor } from '../src/pages/portal/integrated/ProfileEditor';

const api = vi.hoisted(() => ({ updateProfile: vi.fn(), getMyPerson: vi.fn(), setMyPerson: vi.fn(), searchPeople: vi.fn() }));
vi.mock('../src/api/account', () => ({ accountApi: { updateProfile: api.updateProfile } }));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: api }));

let tree: ReactTestRenderer;
const onClose = vi.fn();
const onSaved = vi.fn();
const text = () => JSON.stringify(tree.toJSON());
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
async function mount() {
  await act(async () => { tree = create(<ProfileEditor name="Admin" onClose={onClose} onSaved={onSaved} />); });
  await flush();
}
async function type(label: string, value: string) {
  const input = tree.root.findAllByType('input').find(i => i.props['aria-label'] === label);
  if (!input) throw Error('找不到输入框 ' + label);
  await act(async () => { input.props.onChange({ target: { value } }); });
}
const nodeText = (n: unknown): string =>
  typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(nodeText).join('') : (n as { children?: unknown } | null)?.children ? nodeText((n as { children: unknown }).children) : '';
async function click(label: string) {
  const b = tree.root.findAllByType('button').find(x => nodeText(x.children).includes(label));
  if (!b) throw Error('找不到按钮 ' + label);
  await act(async () => { await b.props.onClick(); });
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getMyPerson.mockResolvedValue({ data: null });
});
afterEach(() => { if (tree) act(() => tree.unmount()); vi.useRealTimers(); });

it('显示当前昵称与花名册绑定；只改昵称时只调用资料接口，然后通知已保存并关闭', async () => {
  api.getMyPerson.mockResolvedValue({ data: { personId: 'p1', canonicalName: '张三', aliases: ['老张'] } });
  api.updateProfile.mockResolvedValue({ data: { id: 'u1', name: '老张' } });
  await mount();
  expect(text()).toContain('已绑定');
  expect(text()).toContain('张三');
  await type('昵称', '  老张 ');
  await click('保存');
  expect(api.updateProfile).toHaveBeenCalledWith('老张');
  expect(api.setMyPerson).not.toHaveBeenCalled();
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('搜索花名册并选中人物后保存，调用绑定接口', async () => {
  vi.useFakeTimers();
  api.searchPeople.mockResolvedValue({ items: [{ id: 'p2', canonicalName: '李四', aliases: [], role: null, org: '市场部' }] });
  api.setMyPerson.mockResolvedValue({ data: { personId: 'p2', canonicalName: '李四', aliases: [] } });
  await mount();
  await type('搜索花名册', '李');
  await act(async () => { vi.advanceTimersByTime(300); });
  await flush();
  expect(api.searchPeople).toHaveBeenCalledWith('李');
  await click('李四');
  await click('保存');
  expect(api.setMyPerson).toHaveBeenCalledWith('p2');
  expect(api.updateProfile).not.toHaveBeenCalled();
});

it('已绑定时可解除绑定', async () => {
  api.getMyPerson.mockResolvedValue({ data: { personId: 'p1', canonicalName: '张三', aliases: [] } });
  api.setMyPerson.mockResolvedValue({ data: null });
  await mount();
  await click('解除绑定');
  await click('保存');
  expect(api.setMyPerson).toHaveBeenCalledWith(null);
});

it('保存失败时显示原因并保持打开', async () => {
  api.updateProfile.mockRejectedValue(new Error('该人物不在当前工作区的花名册里'));
  await mount();
  await type('昵称', '新名字');
  await click('保存');
  expect(text()).toContain('该人物不在当前工作区的花名册里');
  expect(onClose).not.toHaveBeenCalled();
});
