// 兼容 re-export（ADR-006 P1.8：legacy 引擎已物理隔离至 runs/legacy/，禁止 staged 及新代码引用）
export * from './legacy/persistClaudeFacts.js';
