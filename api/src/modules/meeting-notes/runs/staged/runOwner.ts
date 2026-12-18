import { AsyncLocalStorage } from 'node:async_hooks';

const stagedOwner = new AsyncLocalStorage<string>();

export function withStagedOwner<T>(workerId: string, run: () => Promise<T>) {
  return stagedOwner.run(workerId, run);
}

// Standalone backfills and legacy execution do not own an exchange lease.
export function stagedOwnerFilter(param: number) {
  const owner = stagedOwner.getStore();
  return owner
    ? { sql: `AND state='running' AND worker_id=$${param}`, args: [owner] }
    : { sql: '', args: [] };
}
