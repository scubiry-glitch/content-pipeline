import { expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { ScopeInbox } from './ScopeInbox';
import { SubjectDirectory } from './SubjectDirectory';
const api = vi.hoisted(() => ({
  scopeInbox: vi.fn(),
  pendingSuggestions: vi.fn(),
  scopeCandidates: vi.fn(),
  replacementScopes: vi.fn(),
  scopeReview: vi.fn(),
  scopeRecommendations: vi.fn(),
  scopeDecision: vi.fn(),
  subjects: vi.fn(),
  subjectHistory: vi.fn(),
}));
vi.mock('../../api/meetingNotes', () => ({ meetingNotesApi: api }));
async function render(node: React.ReactNode) {
  let root: any;
  await act(async () => {
    root = create(<MemoryRouter>{node}</MemoryRouter>);
  });
  return {
    click: (label: string) =>
      act(async () => {
        root.root
          .findAllByType('button')
          .find((b: any) => b.children.join('').startsWith(label))
          .props.onClick();
      }),
    text: () => JSON.stringify(root.toJSON()),
    close: () => act(async () => root.unmount()),
  };
}
it('一处审核，按需读取批量和建组队列，计数不累加', async () => {
  api.scopeInbox.mockResolvedValue({ data: { counts: { needs_review: 36 }, items: [], total: 0 } });
  api.pendingSuggestions.mockResolvedValue({ items: [], suggestions: 110, meetings: 36 });
  api.scopeCandidates.mockResolvedValue({ items: [] });
  api.replacementScopes.mockResolvedValue({ items: [] });
  const view = await render(<ScopeInbox />);
  await view.click('归属审核');
  expect(api.pendingSuggestions).not.toHaveBeenCalled();
  await view.click('批量处理');
  expect(view.text()).toContain('110');
  expect(api.scopeCandidates).not.toHaveBeenCalled();
  await view.click('新分组');
  expect(view.text()).toContain('目前没有新分组候选');
  await view.close();
});
it('打开单场自动补齐建议，只有点击确认才写入', async () => {
  api.scopeReview.mockResolvedValue({
    meta: { display_state: 'ok' },
    data: {
      meeting: { title: '周会' },
      analysis: { state: 'succeeded' },
      reviewVersion: 'v1',
      allowedActions: [{ kind: 'project', action: 'assign' }],
      suggestions: [],
      bindings: [],
      conflicts: [],
      deferredKinds: [],
    },
  });
  api.scopeRecommendations.mockResolvedValue({
    data: {
      reviewVersion: 'v1',
      state: 'ok',
      sourceTitles: { a: '试制进度会' },
      items: [
        {
          kind: 'project',
          scopeId: 'p',
          name: '试制',
          reasons: ['共同参会人'],
          sources: ['a'],
          rank: 1,
          score: 0.8,
        },
      ],
    },
  });
  api.scopeDecision.mockResolvedValue({ data: { bindings: [] } });
  const onChange = vi.fn();
  const view = await render(<ScopeInbox id="m" onChange={onChange} />);
  expect(view.text()).toContain('试制进度会');
  expect(view.text()).not.toContain('会议详情');
  expect(view.text()).not.toContain('周会');
  expect(view.text()).toContain('待核实');
  expect(view.text()).toContain('未归属');
  expect(api.scopeDecision).not.toHaveBeenCalled();
  await view.click('确认归属');
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(api.scopeDecision).toHaveBeenCalledWith(
    'm',
    expect.objectContaining({ action: 'assign', scopeId: 'p', reviewVersion: 'v1' }),
    expect.any(String),
  );
  await view.close();
});
it('独立主体入口可直接切换项目并查看履历', async () => {
  api.subjects.mockResolvedValue({ data: { items: [{ id: 'p', name: '试制', aliases: [] }], total: 1 } });
  api.subjectHistory.mockResolvedValue({ data: { name: '试制', events: [] } });
  const view = await render(<SubjectDirectory />);
  await view.click('项目');
  await view.click('试制');
  expect(api.subjectHistory).toHaveBeenCalledWith('p', 'project', '', expect.anything());
  await view.close();
});

it('单场同时展示已锁定的归属、待核实建议和暂缓状态', async () => {
  api.scopeReview.mockResolvedValue({
    meta: { display_state: 'ok' },
    data: {
      meeting: { title: '周会' },
      analysis: { state: 'succeeded' },
      reviewVersion: 'v2',
      allowedActions: [],
      bindings: [{ kind: 'project', scopeId: 'p', name: '试制', locked: true, origin: 'manual' }],
      suggestions: [{
        kind: 'project', id: 's', name: '研发', rank: 1, score: 0.75, reasons: [], evidenceIds: [],
      }],
      evidence: [],
      conflicts: [],
      deferredKinds: ['client'],
    },
  });
  const view = await render(<ScopeInbox id="m" />);
  for (const label of ['已归属', '已锁定', '试制', '待核实', '研发', '已暂缓', '查看原文']) {
    expect(view.text()).toContain(label);
  }
  await view.close();
});

it('共同参会人的来源按会议去重折叠，保留本场原文与有定位的引文', async () => {
  api.scopeReview.mockResolvedValue({
    meta: { display_state: 'ok' },
    data: {
      meeting: { title: '周会' }, analysis: { state: 'succeeded' }, reviewVersion: 'v3',
      allowedActions: [], bindings: [], conflicts: [], deferredKinds: ['client'],
      suggestions: [{
        kind: 'project', id: 's', name: '试制', rank: 1, score: 0.75,
        reasons: [{ signal: 'people', text: '共同参会人' }], evidenceIds: ['a','b','c','d','e'],
      }],
      sourceTitles: { other: '项目复盘会', second: '  ' },
      evidence: [
        { id: 'a', meetingId: 'other', anchors: [] },
        { id: 'b', meetingId: 'other', anchors: [] },
        { id: 'c', meetingId: 'second', anchors: [] },
        { id: 'd', meetingId: 'm', anchors: [] },
        { id: 'e', meetingId: 'm', anchors: [0], excerpt: '保留精确引文' },
      ],
    },
  });
  const view = await render(<ScopeInbox id="m" />);
  expect(view.text()).not.toContain('无精确引文');
  expect(view.text()).toContain('关联会议 · 2 场');
  expect(view.text()).toContain('项目复盘会');
  expect(view.text()).toContain('未命名会议');
  expect(view.text()).toContain('本场原文');
  expect(view.text()).toContain('保留精确引文');
  expect(view.text()).toContain('turn=0');
  expect(view.text().match(/\/meeting\/other\//g)).toHaveLength(1);
  await view.close();
});
