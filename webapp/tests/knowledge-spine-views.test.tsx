import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { CausalSpine } from '../src/apps/knowledge/CausalSpine';

const detail = { label: '验收', members: ['准备', '验收', '交付'].map((title,i) => ({
  id: String(i), kind: 'document' as const, title, at: '2026-11-0' + (i+1),
})) };
const edges = ['1','2'].map(to => ({ from: '0', to, days: 1, confidence: 'relation' as const, relLabel: '推动' }));
it('时间线独立显示并保留事件定位，因果图只显示关系，空图有解释', () => {
  const onSelect = vi.fn();
  const view = (mode: 'timeline' | 'causal', links = edges) => <MemoryRouter>
    <CausalSpine detail={detail} stages={[]} edges={links} mode={mode} selectedKey="document:0" onSelectEvent={onSelect} />
  </MemoryRouter>;
  const tree = create(view('timeline'));
  expect(tree.root.findAllByProps({className:'kb-spine-row'})).toHaveLength(3);
  expect(tree.root.findAllByProps({className:'kb-topo-node'})).toHaveLength(0);
  expect(tree.root.findByProps({'aria-label':'选中事件 准备'}).props['aria-pressed']).toBe(true);
  act(() => tree.update(view('causal')));
  expect(tree.root.findAllByProps({className:'kb-spine-row'})).toHaveLength(0);
  const nodes = tree.root.findAllByProps({className:'kb-topo-node'});
  expect(nodes).toHaveLength(3);
  act(() => nodes[1].props.onClick());
  expect(onSelect).toHaveBeenCalledWith('document:1');
  act(() => tree.update(view('causal', [])));
  expect(JSON.stringify(tree.toJSON())).toContain('暂无可展示的因果关系');
  act(() => tree.unmount());
});

it('仅按先后顺序推断时标明依据，避免把时序当成已证实的因果', () => {
  const temporal = edges.map(edge => ({ ...edge, confidence: 'temporal' as const, relLabel: null }));
  const tree = create(<MemoryRouter>
    <CausalSpine detail={detail} stages={[]} edges={temporal} mode="causal" />
  </MemoryRouter>);
  expect(JSON.stringify(tree.toJSON())).toContain('仅根据时间先后推断');
  act(() => tree.unmount());
});
