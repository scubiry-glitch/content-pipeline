// 兼容 re-export（ADR-006 P1.1：实现已迁至 api/src/kernel/workspace/workspaceLock.ts；一个迭代后移除）
export {
  WorkspaceLock,
  type WorkspaceLockOptions,
} from '../../../kernel/workspace/workspaceLock.js';
