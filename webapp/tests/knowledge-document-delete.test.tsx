import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NodeDetailPage } from '../src/apps/knowledge/NodeDetailPage';
import { NodeDetailView, type KnowledgeNodeItem } from '../src/apps/knowledge/KnowledgeOpsViews';

const { node, remove } = vi.hoisted(() => ({ node: vi.fn(), remove: vi.fn() }));
vi.mock('../src/apps/knowledge/knowledgeApi', () => ({ knowledgeApi: { getNodeDetail: node, deleteDocument: remove } }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u' }, currentWorkspace: { id: 'ws' } }) }));
vi.mock('../src/apps/knowledge/KnowledgeShell', () => ({ useKnowledgeShell: () => ({ basePath: '/kb' }) }));
vi.mock('../src/apps/knowledge/KnowledgeNavBar', () => ({ KnowledgeNavBar: () => null }));
vi.mock('../src/apps/knowledge/KbNodeEvidencePanel', () => ({ KbNodeEvidenceSection: () => null, KbDiscussionDeepDive: () => null }));
vi.mock('../src/shared/moments/MomentDeck', () => ({ MomentDeck: () => null }));

const DOC = '158f4127-e973-4f4c-9527-a4d228e71ee7';
const doc: KnowledgeNodeItem = { id: DOC, kind: 'document', title: '采购指引', at: '2026-12-08', subjects: [], signalTier: null,
  pinned: false, facets: [], parties: [], groupId: null, confidentiality: 'public', lineKeys: [], reviewReason: null };

let tree: ReactTestRenderer;
const text = () => JSON.stringify(tree.toJSON());
const button = (label: string) => tree.root.findAllByType('button').find(b => b.children.includes(label));
async function click(label: string) {
  const b = button(label);
  if (!b) throw Error('找不到按钮 ' + label);
  await act(async () => { b.props.onClick(); });
}
async function mountDoc() {
  node.mockResolvedValue({ data: doc, meta: null });
  await act(async () => {
    tree = create(<MemoryRouter initialEntries={[`/kb/nodes/${DOC}?kind=document`]}><Routes>
      <Route path="/kb/nodes/:id" element={<NodeDetailPage />} />
      <Route path="/kb/documents" element={<p>documents-list</p>} />
    </Routes></MemoryRouter>);
  });
}
const confirmMock = vi.fn(() => true);
beforeEach(() => {
  vi.clearAllMocks();
  confirmMock.mockReturnValue(true);
  vi.stubGlobal('window', { confirm: confirmMock });
});
afterEach(() => { if (tree) act(() => tree.unmount()); vi.unstubAllGlobals(); });

it('文档节点详情提供删除入口，讨论节点不提供', async () => {
  const onDelete = vi.fn();
  await act(async () => { tree = create(<NodeDetailView node={doc} onDelete={onDelete} />); });
  await click('删除文档节点');
  expect(onDelete).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
  await act(async () => { tree = create(<NodeDetailView node={{ ...doc, kind: 'discussion' }} onDelete={onDelete} />); });
  expect(button('删除文档节点')).toBeUndefined();
});

it('确认后删除文档节点并回到文档列表', async () => {
  remove.mockResolvedValue({ data: { id: DOC, deleted: true } });
  await mountDoc();
  expect(text()).toContain('采购指引');
  await click('删除文档节点');
  expect(confirmMock).toHaveBeenCalledWith(expect.stringContaining('删除'));
  expect(remove).toHaveBeenCalledWith(DOC);
  expect(text()).toContain('documents-list');
});

it('取消确认时不删除', async () => {
  confirmMock.mockReturnValue(false);
  await mountDoc();
  await click('删除文档节点');
  expect(remove).not.toHaveBeenCalled();
  expect(text()).toContain('采购指引');
});

it('删除失败时留在页面并说明原因', async () => {
  remove.mockRejectedValue(new Error('无权删除'));
  await mountDoc();
  await click('删除文档节点');
  expect(text()).toContain('无权删除');
  expect(text()).toContain('采购指引');
});
