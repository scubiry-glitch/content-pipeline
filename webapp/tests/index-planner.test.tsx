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
async function setup(admin = true, seed?: {kind: 'line'; id: string}) {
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
        <IndexPlanner ctx={{ workspaceId: 'w' }} refresh={refresh} seed={seed} />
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
  if (!seed) await click('多选合并与 AI 索引规划');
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
it('复核复用同一输入，不将首轮答案带给第二轮，分歧不预选', async () => {
  const { mock, click, tree, tick, button, field } = await setup();
  tick('同意发送规划材料');
  mock.mockResolvedValueOnce({ data: plan });
  await click('AI 推荐索引方案');
  const first = mock.mock.calls.at(-1)?.[3];
  mock.mockResolvedValueOnce({ data: { ...plan, comparison: ['different'] } });
  await click('独立复核一次');
  const second = mock.mock.calls.at(-1)?.[3] as any;
  expect(second.previous).toEqual([]);
  expect(second.feedback).toEqual((first as any).feedback);
  expect(field('采纳第1项').props.checked).toBe(false);
  expect(button('重新预览所选 0 项').props.disabled).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain('分歧');
  act(() => tree.unmount());
});
it('补读先在本地展示材料，重新确认前不可外发，风险项与待补读项不预选', async () => {
  const { mock, click, tree, tick, button, field } = await setup();
  tick('同意发送规划材料');
  mock.mockResolvedValueOnce({
    data: { ...plan, investigate: [1], rows: [{ ...plan.rows[0], missing: [1] }] },
  });
  await click('AI 推荐索引方案');
  expect(field('采纳第1项').props.disabled).toBe(true);
  mock.mockResolvedValueOnce({
    data: { check: 'studied', rows: [{ id: 1, evidence: [['2026-01-01', '中期验收']] }] },
  });
  await click('先核对补读材料');
  expect(button('AI 推荐索引方案').props.disabled).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain('中期验收');
  tick('同意发送规划材料');
  mock.mockResolvedValueOnce({ data: { ...plan, rows: [{ ...plan.rows[0], warnings: ['项目不相交'] }] } });
  await click('AI 推荐索引方案');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({ study: [1], studyCheck: 'studied' });
  expect(field('采纳第1项').props.checked).toBe(false);
  expect(JSON.stringify(tree.toJSON())).toContain('项目不相交');
  act(() => tree.unmount());
});
it('同名故事线只按范围内正式身份预选，选错范围不回落为全目录发送', async () => {
  const mock = vi.mocked(knowledgeRequest).mockReset();
  const line = 'line:' + 'a'.repeat(64);
  const ctx = { workspaceId: 'w', scopeId: 's' };
  mock.mockResolvedValue({
    data: {
      revision: 'r',
      admin: true,
      enabled: true,
      items: [
        { id: 1, lineId: line, key: 'a', kind: 'line', title: '验收', count: 9 },
        { id: 2, lineId: 'line:b', key: 'b', kind: 'line', title: '验收', count: 2 },
      ],
    },
  });
  for (const seed of [line, 'line:missing']) {
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <MemoryRouter>
          <IndexPlanner ctx={ctx} seed={{ id: seed }} refresh={() => {}} />
        </MemoryRouter>,
      );
    });
    if (seed === line) {
      expect(tree.root.findAllByProps({ 'aria-label': '选择验收' }).map((n) => n.props.checked)).toEqual([
        true,
        false,
      ]);
      expect(mock.mock.calls[0][0]).toContain('scopeId=s');
    } else {
      expect(JSON.stringify(tree.toJSON())).toContain('当前范围无法规划');
      expect(tree.root.findAllByProps({ 'aria-label': '同意发送规划材料' })).toHaveLength(0);
    }
    act(() => tree.unmount());
  }
});
it('调整目录偏好撤销发送许可，访谈可以同时比较两轮，复核不自动再发送', async () => {
  const { mock, tree, button, click, tick, field } = await setup();
  tick('同意发送规划材料');
  act(() => field('目录偏好').props.onChange({ target: { value: 'compact' } }));
  expect(button('AI 推荐索引方案').props.disabled).toBe(true);
  tick('同意发送规划材料');
  mock.mockResolvedValueOnce({ data: { ...plan, inputHash: 'hash' } });
  await click('AI 推荐索引方案');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({ strategy: 'compact' });
  const other = { ...op, title: '保留支线', sources: [1] };
  mock.mockResolvedValueOnce({
    data: { ...plan, operations: [other], comparison: ['different'], priorComparison: ['different'] },
  });
  await click('独立复核一次');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({ reference: [op], inputHash: 'hash', previous: [] });
  const n = mock.mock.calls.length;
  await click('切换到另一轮方案');
  expect(mock.mock.calls).toHaveLength(n);
  expect(field('采纳第1项').props.checked).toBe(false);
  await click('AI 访谈');
  act(() => tree.root.findByType('textarea').props.onChange({ target: { value: '保留现有分支' } }));
  mock.mockResolvedValueOnce({ data: plan });
  await click('发送');
  expect(mock.mock.calls.at(-1)?.[3]).toMatchObject({
    previous: [op],
    alternative: [other],
    feedback: '保留现有分支',
  });
  act(() => tree.unmount());
});

it('发现跳转按故事线键预选，不能误选同名视角，也不自动应用', async () => {
  const { tree, mock, field } = await setup(true, { kind: 'line', id: 'b' });
  expect(field('选择交付计划').props.checked).toBe(true);
  expect(field('操作').props.value).toBe('pin');
  expect(mock).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
  const missing = await setup(true, { kind: 'line', id: 'a' });
  expect(JSON.stringify(missing.tree.toJSON())).toContain('当前范围无法规划');
  expect(missing.mock).toHaveBeenCalledTimes(1);
  act(() => missing.tree.unmount());
});
