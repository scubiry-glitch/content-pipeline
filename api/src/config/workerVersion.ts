// Also bundled into the database-free executors. Never infer their version from the coordinator.
declare const __WORKER_GIT_COMMIT__: string;
export function asCommit(value: unknown): string {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) && !/^0+$/.test(value) ? value : 'unknown';
}
export const bundledCommit = asCommit(typeof __WORKER_GIT_COMMIT__ === 'string' ? __WORKER_GIT_COMMIT__ : null);
