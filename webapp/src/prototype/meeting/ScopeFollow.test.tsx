import { expect, it, vi } from 'vitest';
import { create, act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { ScopeFollow } from './ScopeFollow';
const mocks = vi.hoisted(() => ({ scopeFollowUp: vi.fn(), scopeImpact: vi.fn(), clarifyScope: vi.fn() }));
vi.mock('../../api/meetingNotes', () => ({ meetingNotesApi: mocks }));
it('按需加载，保留承诺和线版本，预览空结果不会触发保存', async () => {
  mocks.scopeFollowUp.mockResolvedValue({
    data: {
      decisions: [{ id: 'd', effective: true, name: '项目', kind: 'project', createdAt: '2026-01-01' }],
      items: [{ kind: 'commitment', id: 'c', text: '签收', state: 'on_track', anchors: [4] }],
      references: [{ ledger: 'commitment:c', version: 'v1', lineId: 'l', label: '履约' }],
      projects: [],
      people: [],
      organizations: [],
      notes: [],
      writable: true,
    },
  });
  mocks.scopeImpact.mockResolvedValue({ data: { state: 'empty', items: [] } });
  let root: any;
  await act(async () => {
    root = create(
      <MemoryRouter>
        <ScopeFollow id="m" />
      </MemoryRouter>,
    );
  });
  expect(mocks.scopeFollowUp).not.toHaveBeenCalled();
  const click = (label: string) =>
    act(async () => {
      root.root
        .findAllByType('button')
        .find((b: any) => b.children.join('') === label)
        .props.onClick();
    });
  await click('履历与跟进');
  expect(
    root.root.findAllByType('a').some((a: any) => a.props.href.includes('version=v1&ledger=commitment%3Ac')),
  ).toBe(true);
  await click('预览影响');
  expect(JSON.stringify(root.toJSON())).toContain('没有候选变化');
  expect(mocks.clarifyScope).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
