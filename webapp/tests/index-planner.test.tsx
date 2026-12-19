import { it, expect, vi } from 'vitest';
import { create, act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { IndexPlanner } from '../src/apps/knowledge/IndexPlanner';
import { knowledgeRequest } from '../src/apps/knowledge/knowledgeApi';
vi.mock('../src/apps/knowledge/knowledgeApi', () => ({ knowledgeRequest: vi.fn() }));
vi.mock('../src/apps/knowledge/StorylineReader', () => ({
  StorylineReader: ({ card }: any) => <b>试读内容{card.memberCount}</b>,
}));
const op = { mode: 'create', title: '交付跟踪', sources: [1, 2], reason: '同一交付物' };
const plan = {
  revision: 'r',
  question: '需要保留哪个方向？',
  operations: [op],
  check: 'verified',
  rows: [{ total: 3, duplicates: 1, added: 3, before: 0, card: { key: 'angle:1', memberCount: 3 } }],
};
async function setup(admin = true) {
  const mock = vi.mocked(knowledgeRequest).mockReset();
  mock.mockResolvedValueOnce({
    data: {
      revision: 'r',
      admin,
      enabled: true,
      items: [
        { id: 1, title: '设备验收', key: 'a', kind: 'angle', count: 2 },
        { id: 2, title: '交付计划', key: 'b', kind: 'line', count: 2, indexed: true },
      ],
    },
  });
  let tree!: ReturnType<typeof create>;
  const refresh = vi.fn();
  await act(async () => {
    tree = create(
      <MemoryRouter>
        <IndexPlanner ctx={{ workspaceId: 'w' }} refresh={refresh} />
      </MemoryRouter>,
    );
  });
  const button = (title: string) =>
    tree.root.findAllByType('button').find((n) => n.children.join('') === title)!;
  const field = (label: string) => tree.root.findByProps({ 'aria-label': label });
  const click = async (title: string) =>
    act(async () => {
      await button(title).props.onClick();
    });
  const tick = (label: string) => act(() => field(label).props.onChange({ target: { checked: true } }));
  await click('多选合并与 AI 索引规划');
  return { mock, tree, button, field, click, tick, refresh };
}
it('多选合并只预览，展示去重后内容并须再次确认', async () => {
  const { tree, click, field, mock, tick, refresh } = await setup();
  tick('选择设备验收');
  tick('选择交付计划');
  act(() => field('操作').props.onChange({ target: { value: 'create' } }));
  act(() => field('名称').props.onChange({ target: { value: '交付跟踪' } }));
  mock.mockResolvedValueOnce({ data: plan });
  await click('合并试读');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({
    revision: 'r',
    operations: [{ mode: 'create', sources: [1, 2], title: '交付跟踪' }],
  });
  expect(JSON.stringify(tree.toJSON())).toContain('试读内容');
  expect(refresh).not.toHaveBeenCalled();
  mock.mockResolvedValueOnce({ data: { results: [{ key: 'created' }] } });
  await click('确认应用所选方案');
  expect(mock.mock.calls.at(-1)?.[3]).toEqual({
    confirmed: true,
    revision: 'r',
    check: 'verified',
    operations: [op],
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
it('AI 需主动确认，反馈修订携带上一版方案，不自动写入', async () => {
  const { mock, tree, button, click, tick, refresh } = await setup();
  expect(button('AI 推荐索引方案').props.disabled).toBe(true);
  tick('同意发送规划材料');
  mock.mockResolvedValue({ data: plan });
  await click('AI 推荐索引方案');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({ confirmed: true, selected: [], previous: [] });
  await click('AI 访谈');
  act(() => tree.root.findByType('textarea').props.onChange({ target: { value: '单列尾款' } }));
  await click('发送');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({ feedback: '单列尾款', previous: [op] });
  expect(refresh).not.toHaveBeenCalled();
  act(() => tree.unmount());
});
it('普通成员只能固定个人页签', async () => {
  const { tree } = await setup(false);
  expect(JSON.stringify(tree.toJSON())).not.toContain('归并到已有索引');
  act(() => tree.unmount());
});
it('选取部分建议需重新预览并使用新凭据，不能带上未选的移出动作', async () => {
  const { mock, tree, click, tick, refresh } = await setup();
  tick('同意发送规划材料');
  mock.mockResolvedValueOnce({
    data: {
      ...plan,
      operations: [op, { mode: 'archive', sources: [2], reason: '归入新组' }],
      rows: [...plan.rows, ...plan.rows],
    },
  });
  await click('AI 推荐索引方案');
  act(() =>
    tree.root.findByProps({ 'aria-label': '采纳第2项' }).props.onChange({ target: { checked: false } }),
  );
  mock.mockResolvedValueOnce({ data: { ...plan, check: 'new-preview' } });
  await click('重新预览所选 1 项');
  expect(mock.mock.calls.at(-1)?.[3]).toEqual({ revision: 'r', operations: [op] });
  expect(refresh).not.toHaveBeenCalled();
  mock.mockResolvedValueOnce({ data: { results: [{ key: 'created' }] } });
  await click('确认应用所选方案');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({ check: 'new-preview', operations: [op] });
  act(() => tree.unmount());
});
