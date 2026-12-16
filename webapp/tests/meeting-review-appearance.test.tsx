import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PeopleRoster } from '../src/prototype/meeting/PeopleRoster';
import { PeopleDedupeReview } from '../src/prototype/meeting/PeopleDedupeReview';
import { EntityMergeReview } from '../src/prototype/meeting/EntityMergeReview';
import { UnresolvedReview } from '../src/prototype/meeting/UnresolvedReview';

const api = vi.hoisted(() => ({
  mergePeople: vi.fn(), listPeopleRoster: vi.fn(), listPeopleMergeCandidates: vi.fn(), listPeopleMergeLog: vi.fn(), undoPeopleMerge: vi.fn(),
  listUnresolvedMentions: vi.fn(), listMergeCandidates: vi.fn(), approveMergeCandidate: vi.fn(),
}));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: api }));
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => true }));
let root: ReactTestRenderer;
const text = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(text).join('');
const button = (label: string) => root.root.findAllByType('button').find(node => text(node) === label)!;
async function render(view: React.ReactNode, path = '/') {
  await act(async () => { root = create(<MemoryRouter initialEntries={[path]}>{view}</MemoryRouter>); });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('alert', vi.fn());
  vi.stubGlobal('confirm', vi.fn(() => true));
  for (const method of Object.values(api)) method.mockResolvedValue({ items: [], total: 0 });
});
afterEach(() => { act(() => root?.unmount()); vi.unstubAllGlobals(); });

it('空花名册隐藏零值区间、分页及内部分类术语', async () => {
  await render(<PeopleRoster />);
  expect(text(root.root)).not.toMatch(/共 0 人|0–0|上一页|下一页|junk/);
  expect(text(root.root.findByProps({ role: 'status' }))).toContain('暂无');
});

it('搜索来自去重页的名字，只有多页时显示分页', async () => {
  const person = { id: 'p1', canonicalName: '甲', aliases: [] };
  api.listPeopleRoster.mockResolvedValueOnce({ items: [person], total: 51 });
  await render(<PeopleRoster />, '/meeting/people-roster?q=甲');
  expect(api.listPeopleRoster).toHaveBeenCalledWith(expect.objectContaining({ q: '甲', includeJunk: true }));
  expect(text(root.root)).toContain('下一页');
});

it.each([
  ['花名册', <PeopleRoster />, api.listPeopleRoster], ['实体合并', <EntityMergeReview />, api.listMergeCandidates],
  ['人物去重', <PeopleDedupeReview />, api.listPeopleMergeCandidates], ['人名认领', <UnresolvedReview />, api.listUnresolvedMentions],
] as const)('%s 读取失败可重试，不能伪装成空记录', async (_, view, request) => {
  request.mockRejectedValueOnce(new Error('offline'));
  await render(view);
  expect(text(root.root.findByProps({ role: 'alert' }))).toContain('读取失败');
  await act(async () => button('重试').props.onClick());
  expect(request).toHaveBeenCalledTimes(2);
  expect(root.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  expect(alert).not.toHaveBeenCalled();
});

it('人物实体仅允许跳到人物去重，不允许直接合并', async () => {
  api.listMergeCandidates.mockResolvedValueOnce({ items: [{ id: '1', sourceName: '甲', targetName: '乙', entityType: 'person', status: 'pending', similarity: 0.99 }] });
  await render(<EntityMergeReview />);
  expect(text(root.root)).not.toMatch(/person|people merge|pending/);
  expect(root.root.findAllByProps({ href: '/meeting/review/people-dedupe' }).length).toBeGreaterThan(0);
  expect(button('合并')).toBeUndefined();
});

it('人物合并记录中的撤销操作仍需确认', async () => {
  api.listPeopleMergeLog.mockResolvedValueOnce({ items: [{ id: 'row', source_name: '小甲', target_name: '甲', created_at: '2026-01-01' }] });
  api.undoPeopleMerge.mockResolvedValueOnce({ restoredRefs: 2 });
  await render(<PeopleDedupeReview />);
  await act(async () => button('合并记录').props.onClick());
  await act(async () => button('撤销').props.onClick());
  expect(confirm).toHaveBeenCalledOnce();
  expect(api.undoPeopleMerge).toHaveBeenCalledWith('row');
  expect(text(root.root)).toContain('恢复 2 条引用');
});

it('手机花名册保留预览和二次确认，取消后不执行合并', async () => {
  api.listPeopleRoster.mockResolvedValueOnce({ items: [
    { id: 'p1', canonicalName: '甲', aliases: [] }, { id: 'p2', canonicalName: '小甲', aliases: [] },
  ], total: 2 });
  api.mergePeople.mockResolvedValueOnce({ previewMergedAliases: ['小甲'], refs: [{ t: 'alias', n: 3 }] });
  await render(<PeopleRoster />);
  for (const label of ['选择甲', '选择小甲']) {
    await act(async () => root.root.findByProps({ 'aria-label': label }).props.onChange());
  }
  expect(button('确认合并 1 人')).toBeUndefined();
  await act(async () => button('预览合并').props.onClick());
  expect(api.mergePeople).toHaveBeenCalledWith('p1', { fromId: 'p2', dryRun: true });
  expect(text(root.root)).toContain('影响 3 条引用');
  vi.mocked(confirm).mockReturnValueOnce(false);
  await act(async () => button('确认合并 1 人').props.onClick());
  expect(api.mergePeople).toHaveBeenCalledTimes(1);
  await act(async () => button('确认合并 1 人').props.onClick());
  expect(api.mergePeople).toHaveBeenLastCalledWith('p1', { fromId: 'p2' });
});

it('盘点候选显示独立会议数与复核原因，仍由用户按场次处理', async () => {
  api.listUnresolvedMentions.mockResolvedValueOnce({ items: [
    { id: '1', rawName: '王晓晴', normalizedName: '王晓晴', status: 'pending', occurrences: 22, rosterReview: { meetings: 2, reason: 'ambiguous' } },
    { id: '2', rawName: '王明', normalizedName: '王明', status: 'pending', occurrences: 12, rosterReview: { meetings: 1, reason: 'insufficient' } },
    { id: '3', rawName: '王伟', normalizedName: '王伟', status: 'pending', occurrences: 4, rosterReview: { meetings: 1, reason: 'channel' } },
  ] });
  await render(<UnresolvedReview />);
  expect(text(root.root)).toContain('2 场独立会议');
  expect(text(root.root)).toContain('身份有歧义');
  expect(text(root.root)).toContain('实名证据不足');
  expect(text(root.root)).toContain('疑似多人共用账号');
  expect(text(root.root)).not.toContain('22 场');
});
