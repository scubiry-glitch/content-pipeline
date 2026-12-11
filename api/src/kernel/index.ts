// api/src/kernel/index.ts — 共享内核统一入口（ADR-006 P1.1）
// 严禁 kernel/ 依赖任何业务 modules/。
export * from './workspace/index.js';
export * from './events/index.js';
export * from './contracts/index.js';
export * from './wiki/index.js';
export * from './egress/index.js';
export * from './registry/index.js';
export { readExternalSchedules } from './operations/externalSchedules.js';
