// api/src/kernel/workspace/index.ts
export {
  NO_WORKSPACE_SENTINEL,
  currentWorkspaceId,
  checkExpectedWorkspace,
  requireWorkspaceId,
  resolveWriteWorkspaceId,
  assertRowInWorkspace,
  withWorkspaceTx,
} from './withWorkspace.js';
export { WorkspaceLock, type WorkspaceLockOptions } from './workspaceLock.js';
export { createWorkspaceGuard, type WorkspaceGuardConfig } from './workspaceGuard.js';
export {
  registerWorkspaceAccessRoutes,
  RESOURCE_ACCESS_KINDS,
  type ResourceAccessKind,
  type WorkspaceAccessQueryable,
  type WorkspaceAccessRouteDeps,
  type WorkspaceTxRunner,
} from './accessLocate.js';
