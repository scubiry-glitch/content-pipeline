import React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { meetingNotesApi, type ScopeSuggestion } from '../src/api/meetingNotes';
import { SuggestionReview } from '../src/prototype/meeting/SuggestionReview';

afterEach(() => vi.restoreAllMocks());
const rows: ScopeSuggestion[] = Array.from({length: 53}, (_, index) => ({
  id: 's' + index, meetingId: index < 2 ? 'shared' : 'm' + index,
  scopeId: 'g' + index, scopeName: '分组' + index, meetingDate: null, meetingTitle: '会议',
  kind: index < 2 ? 'project' : 'client', rank: index === 0 ? 2 : 1, reasons: [],
}));
async function mountReview() {
  vi.spyOn(meetingNotesApi, 'pendingSuggestions').mockImplementation(async offset =>
    ({items: rows.slice(offset, offset + 25), suggestions: rows.length, meetings: 52}));
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<SuggestionReview onChange={() => {}} />); });
  return view;
}
it('全选本页、跨页保留、全选全部，并在用户选择首选项目后分批采纳', async () => {
  vi.spyOn(meetingNotesApi, 'pendingSuggestionSelection').mockResolvedValue({items: rows});
  const batch = vi.spyOn(meetingNotesApi, 'decideSuggestionBatch').mockImplementation(async ids => ({processed:ids.length, skipped:0}));
  const view = await mountReview();
  const button = (label: string) => view.root.findAllByType('button').find(b => b.children.join('').includes(label))!;
  const all = () => view.root.findByProps({className:'review-select-page'}).findByType('input');
  act(() => all().props.onChange({target:{checked:true}}));
  expect(view.root.findByProps({className:'review-selection'}).findByType('strong').children).toEqual(['25']);
  act(() => all().props.onChange({target:{checked:false}}));
  expect(button('采纳所选').props.disabled).toBe(true);
  act(() => all().props.onChange({target:{checked:true}}));
  await act(async () => { await button('选择全部').props.onClick(); });
  await act(async () => { button('下一页').props.onClick(); });
  expect(all().props.checked).toBe(true);
  expect(button('采纳所选').props.disabled).toBe(true);
  act(() => button('排名最高').props.onClick());
  await act(async () => { await button('采纳所选').props.onClick(); });
  expect(batch.mock.calls.map(([ids]) => ids.length)).toEqual([50,2]);
  expect(batch.mock.calls.flatMap(([ids]) => ids)).toEqual(rows.slice(1).map(r=>r.id));
  act(() => view.unmount());
});

it('按原类型打开分组下拉，只有确认后才绑定所选分组', async () => {
  const targets = vi.spyOn(meetingNotesApi,'replacementScopes').mockResolvedValue({
    items:[{id:'g0',name:'原分组',parentName:null},{id:'other',name:'新分组',parentName:'上级'}],
  });
  const replace = vi.spyOn(meetingNotesApi,'replaceSuggestion').mockResolvedValue({});
  const view = await mountReview();
  const open = () => view.root.findByProps({'aria-label':'更换分组：分组0'}).props.onClick();
  await act(async () => open());
  expect(targets).toHaveBeenCalledWith('project',expect.anything());
  const select = () => view.root.findByType('select');
  expect(select().findAllByType('option').map(o=>o.props.value)).toEqual(['','other']);
  act(() => select().props.onChange({target:{value:'other'}}));
  act(() => view.root.findAllByType('button').find(b=>b.children.includes('取消'))!.props.onClick());
  expect(replace).not.toHaveBeenCalled();
  await act(async () => open());
  act(() => select().props.onChange({target:{value:'other'}}));
  await act(async () => { await view.root.findAllByType('button').find(b=>b.children.includes('确认更换并绑定'))!.props.onClick(); });
  expect(replace).toHaveBeenCalledWith('s0','other');
  expect(view.root.findAllByType('select')).toHaveLength(0);
  act(() => view.unmount());
});
