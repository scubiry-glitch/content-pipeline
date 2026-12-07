// api/src/kernel/wiki/index.ts
// 共享 Wiki 工具（ADR-006 P1.6：frontmatter + 原子写盘）
export * from './frontmatter.js';
export { writeFileAtomic, type AtomicWriteOptions } from './atomicWrite.js';
