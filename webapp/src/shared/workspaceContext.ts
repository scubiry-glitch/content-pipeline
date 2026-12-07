// webapp/src/shared/workspaceContext.ts
// 统一工作区上下文封装（ADR-006 P2.1），供 webapp/src/apps/* 消费。

import { useAuth, type AuthWorkspace } from '../contexts/AuthContext';

export type WorkspaceSummary = AuthWorkspace;

export interface WorkspaceContextSnapshot {
  workspaceId: string | null;
  currentWorkspace: WorkspaceSummary | null;
  workspaces: WorkspaceSummary[];
  loading: boolean;
  switchWorkspace: (workspaceId: string) => Promise<void>;
}

export function useWorkspaceContext(): WorkspaceContextSnapshot {
  const { currentWorkspace, workspaces, loading, switchWorkspace } = useAuth();
  return {
    workspaceId: currentWorkspace?.id ?? null,
    currentWorkspace,
    workspaces,
    loading,
    switchWorkspace,
  };
}
