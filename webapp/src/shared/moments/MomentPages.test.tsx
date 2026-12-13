import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NodeDetailPage } from '../../apps/knowledge/NodeDetailPage';
import { VariantEditorial } from '../../prototype/meeting/VariantEditorial';

const { read, shell, node } = vi.hoisted(() => ({
  read: vi.fn(), shell: vi.fn(), node: vi.fn(),
}));
vi.mock('../../api/client', () => ({ default: { get: read } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u' }, currentWorkspace: { id: 'ws' } }) }));
vi.mock('../../api/meetingNotes', () => ({
  meetingNotesApi: { getParticipantsReview: async () => ({}), getMeetingPersonNames: async () => ({}) },
}));
vi.mock('../../prototype/meeting/MeetingDetailShell', () => ({ useMeetingShellTitle: () => '交流', useMeetingDetail: shell }));
vi.mock('../../apps/meeting/topics/TopicBriefsView', () => ({ TopicBriefsView: () => null }));
vi.mock('../../apps/knowledge/knowledgeApi', () => ({ knowledgeApi: { getNodeDetail: node } }));
vi.mock('../../apps/knowledge/KnowledgeShell', () => ({ useKnowledgeShell: () => ({ basePath: '/kb' }) }));
vi.mock('../../apps/knowledge/KnowledgeNavBar', () => ({ KnowledgeNavBar: () => null }));
vi.mock('../../apps/knowledge/KbNodeEvidencePanel', () => ({
  KbNodeEvidenceSection: () => null, KbDiscussionDeepDive: () => null,
}));

let tree: ReactTestRenderer;
async function mount(url: string) {
  await act(async () => {
    tree = create(<MemoryRouter initialEntries={[url]}><Routes>
      <Route path="/meeting/:id/a" element={<VariantEditorial />} />
      <Route path="/kb/nodes/:id" element={<NodeDetailPage />} />
    </Routes></MemoryRouter>);
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  read.mockResolvedValue({ items: [] });
});
afterEach(() => { if (tree) act(() => tree.unmount()); });

it.each([false, true])('会议阅读页仅成员视图读取这场会的时刻，分享状态 %s', async shared => {
  const detail = { analysis: { meetingId: 'm', title: '交流' }, shared };
  shell.mockReturnValue({ state: 'ok', detail });
  await mount('/meeting/m/a');
  if (shared) expect(read).not.toHaveBeenCalled();
  else expect(read.mock.calls[0]?.[1].params).toEqual({ workspaceId: 'ws', sourceType: 'meeting', sourceId: 'm' });
});

it.each(['document', 'discussion'])('知识节点仅在真实文档读取对应时刻，当前类型 %s', async kind => {
  node.mockResolvedValue({ data: { id: 'd', kind, title: '手记', subjects: [], parties: [], facets: [], lineKeys: [] } });
  await mount('/kb/nodes/d?kind=' + kind);
  if (kind !== 'document') expect(read).not.toHaveBeenCalled();
  else expect(read.mock.calls[0]?.[1].params).toEqual({ workspaceId: 'ws', sourceType: 'document', sourceId: 'd' });
});
