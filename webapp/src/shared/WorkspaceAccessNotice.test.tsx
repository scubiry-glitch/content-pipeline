import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { WorkspaceAccessNotice } from './WorkspaceAccessNotice';
import { extractHttpStatus } from './workspaceAccessApi';

const { locateMock, authState } = vi.hoisted(() => ({
  locateMock: vi.fn(),
  authState: {
    currentWorkspace: { id: 'ws-a', name: '个人工作区', slug: 'personal', role: 'owner' as const },
    workspaces: [
      { id: 'ws-a', name: '个人工作区', slug: 'personal', role: 'owner' as const },
      { id: 'ws-b', name: '产品团队', slug: 'product', role: 'member' as const },
    ],
    switchWorkspace: vi.fn(),
  },
}));

vi.mock('./workspaceAccessApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./workspaceAccessApi')>();
  return {
    ...actual,
    locateResourceWorkspace: locateMock,
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => authState,
  useOptionalAuth: () => authState,
}));

let tree: ReactTestRenderer | undefined;
function collectText(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node === 'object' && 'children' in node) {
    return collectText((node as { children?: unknown }).children);
  }
  return '';
}
const text = () => collectText(tree?.toJSON());

async function mount(node: JSX.Element) {
  await act(async () => {
    const wrapped = <MemoryRouter>{node}</MemoryRouter>;
    if (tree) tree.update(wrapped);
    else tree = create(wrapped);
  });
}

beforeEach(() => {
  locateMock.mockReset();
  authState.switchWorkspace.mockReset();
  authState.currentWorkspace = { id: 'ws-a', name: '个人工作区', slug: 'personal', role: 'owner' };
  authState.workspaces = [
    { id: 'ws-a', name: '个人工作区', slug: 'personal', role: 'owner' },
    { id: 'ws-b', name: '产品团队', slug: 'product', role: 'member' },
  ];
});

afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = undefined;
});

describe('WorkspaceAccessNotice', () => {
  it('prompts user to switch workspace and invokes switchWorkspace + onSwitched when another workspace has access', async () => {
    locateMock.mockResolvedValueOnce({
      status: 'switch_workspace',
      currentWorkspace: authState.currentWorkspace,
      targetWorkspace: authState.workspaces[1],
      candidateWorkspaces: [authState.workspaces[1]],
      hasAnyWorkspace: true,
    });
    authState.switchWorkspace.mockResolvedValueOnce(undefined);
    const onSwitched = vi.fn();

    await mount(
      <WorkspaceAccessNotice
        kind="meeting"
        resourceId="11111111-1111-4111-8111-111111111111"
        resourceLabel="会议"
        httpStatus={404}
        backTo="/meeting/library"
        backLabel="会议库"
        onSwitched={onSwitched}
      />,
    );

    expect(locateMock).toHaveBeenCalledWith('meeting', '11111111-1111-4111-8111-111111111111', expect.any(Object));
    expect(text()).toContain('此会议属于「产品团队」工作区');
    expect(text()).toContain('切换到「产品团队」并查看');

    const switchBtn = tree!.root.findByType('button');
    await act(async () => {
      switchBtn.props.onClick();
    });

    expect(authState.switchWorkspace).toHaveBeenCalledWith('ws-b');
    expect(onSwitched).toHaveBeenCalledWith(authState.workspaces[1]);
  });

  it('clearly tells user they have no permission when no joined workspace has access', async () => {
    locateMock.mockResolvedValueOnce({
      status: 'no_access',
      currentWorkspace: authState.currentWorkspace,
      targetWorkspace: null,
      candidateWorkspaces: [],
      hasAnyWorkspace: true,
    });

    await mount(
      <WorkspaceAccessNotice
        kind="person"
        resourceId="22222222-2222-4222-8222-222222222222"
        resourceLabel="人物档案"
        httpStatus={404}
        backTo="/meeting/people-roster"
        backLabel="人物花名册"
      />,
    );

    expect(text()).toContain('没有此人物档案的访问权限');
    expect(text()).toContain('已检查当前工作区及你所在的其他 1 个工作区');
  });

  it('shows server error with retry button instead of permission error for 500 responses', async () => {
    const onRetry = vi.fn();
    await mount(
      <WorkspaceAccessNotice
        kind="meeting"
        resourceId="11111111-1111-4111-8111-111111111111"
        resourceLabel="会议"
        httpStatus={500}
        fallbackError="后端超时"
        onRetry={onRetry}
      />,
    );

    expect(locateMock).not.toHaveBeenCalled();
    expect(text()).toContain('暂时无法加载此会议');
    expect(text()).toContain('后端超时');

    const retryBtn = tree!.root.findByType('button');
    await act(async () => {
      retryBtn.props.onClick();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('supports directDenied mode without probing backend', async () => {
    await mount(
      <WorkspaceAccessNotice
        directDenied
        resourceLabel="工作区"
        directMessage="你不是该工作区的成员。"
        backTo="/settings/workspaces"
        backLabel="工作区列表"
      />,
    );

    expect(locateMock).not.toHaveBeenCalled();
    expect(text()).toContain('没有此工作区的访问权限');
    expect(text()).toContain('你不是该工作区的成员。');
  });

  it('extractHttpStatus reads direct status, axios response.status, and message status', () => {
    expect(extractHttpStatus({ status: 404 })).toBe(404);
    expect(extractHttpStatus({ response: { status: 403 } })).toBe(403);
    expect(extractHttpStatus(new Error('GET /meetings/1 → 404: Not Found'))).toBe(404);
    expect(extractHttpStatus(new Error('HTTP 502 Bad Gateway'))).toBe(502);
    expect(extractHttpStatus(new Error('network error'))).toBeNull();
  });
});
