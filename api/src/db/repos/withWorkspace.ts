// 兼容 re-export（ADR-006 P1.1：实现已迁至 api/src/kernel/workspace/withWorkspace.ts；一个迭代后移除）
export {
  NO_WORKSPACE_SENTINEL,
  currentWorkspaceId,
  requireWorkspaceId,
  resolveWriteWorkspaceId,
  assertRowInWorkspace,
  withWorkspaceTx,
} from '../../kernel/workspace/withWorkspace.js';
