import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { BoardContent, type BoardData, type Line } from '../src/apps/knowledge/StorylineBoard';

const line: Line = {
  label: '门店交付', lineId: 'line:1', key: 'first', version: 'v', current: [], attention: [],
  issues: [], changes: [], meetingCount: 3, sourceCount: 7, stalled: false,
};
const data: BoardData = {
  version: 'v1', total: 2, totals: { actions: 1, assigned: 14, sources: 15 },
  items: [line, { ...line, label: '试运营', lineId: 'line:2', key: 'second', stalled: true }],
  unassigned: [{ id: 'p', kind: 'question', text: '谁来验收' }],
};

it('执行跟踪目录分别定位故事线和未归线证据，正文全部保留', () => {
  const scroll = vi.fn();
  const root = create(
    <MemoryRouter initialEntries={['/kb/storylines?view=execution&line=second&scopeId=s']}>
      <BoardContent data={data} />
    </MemoryRouter>,
    { createNodeMock: node => ({ querySelector: () => null, scrollIntoView: () => scroll(node.props.id), focus() {} }) },
  );
  const nav = root.root.findByProps({ 'aria-label': '执行跟踪目录' });
  const buttons = nav.findAllByType('button');
  const cards = root.root.findAllByType('article');
  expect(cards).toHaveLength(2);
  expect(buttons.find(b => b.props['aria-current'])?.props.title).toBe('试运营');
  const first = buttons.find(b => b.props.title === '门店交付')!;
  expect(first.findByProps({ className: 'exec-count' }).children.join('')).toBe('0');
  expect(first.props['aria-controls']).toBe(cards[0].props.id);
  act(() => first.props.onClick());
  expect(scroll).toHaveBeenCalledWith(cards[0].props.id);
  expect(first.props['aria-current']).toBe('location');
  expect(buttons.some(b => b.props.title === '全部未归线证据')).toBe(true);
  root.unmount();
});

it('会议内嵌视图和没有故事线的空态不增加目录', () => {
  for (const view of ['meeting', 'knowledge'] as const) {
    const root = create(<MemoryRouter>
      <BoardContent data={view === 'meeting' ? data : { ...data, items: [], total: 0 }} view={view} />
    </MemoryRouter>);
    expect(root.root.findAllByProps({ 'aria-label': '执行跟踪目录' })).toHaveLength(0);
    expect(JSON.stringify(root.toJSON())).toContain('谁来验收');
    root.unmount();
  }
});

it('窄屏通过一行选择器定位，页尾定位和返回页首都更新当前项', () => {
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {}, scrollY: 0, scrollTo: vi.fn(),
  });
  try {
    const scroll = vi.fn();
    const root = create(
      <MemoryRouter><BoardContent data={data} /></MemoryRouter>,
      { createNodeMock: node => ({
        tagName: String(node.type).toUpperCase(), closest: () => null, querySelector: () => null,
        scrollIntoView: () => scroll(node.props.id), focus() {},
      }) },
    );
    const select = root.root.findByProps({ 'aria-label': '定位到本页内容' });
    act(() => select.props.onChange({ target: { value: 'unassigned' } }));
    expect(select.props.value).toBe('unassigned');
    expect(scroll).toHaveBeenCalledWith(expect.stringMatching(/-unassigned$/));
    act(() => select.props.onChange({ target: { value: 'top' } }));
    expect(select.props.value).toBe('line-line:1');
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
    act(() => root.unmount());
  } finally {
    vi.unstubAllGlobals();
  }
});

it('只有一个跳转目标时不重复显示目录', () => {
  const root = create(<MemoryRouter>
    <BoardContent data={{ ...data, total: 1, items: [line], unassigned: [] }} />
  </MemoryRouter>);
  expect(root.root.findAllByProps({ 'aria-label': '执行跟踪目录' })).toHaveLength(0);
  expect(root.root.findByType('article')).toBeDefined();
  root.unmount();
});
