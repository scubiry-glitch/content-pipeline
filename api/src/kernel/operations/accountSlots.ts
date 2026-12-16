// Session locks return automatically on connection loss. No DB connection is held during backoff.
type Pool = {connect(): Promise<{query(sql: string, args: any[]): Promise<{rows: any[]}>; release(destroy?: boolean): void}>};
let shared: {pool: Pool; account: string; limit: number} | undefined;
export function registerAccountSlots(pool: Pool, account: string, limit: number) {
  if (!pool?.connect || !account || !Number.isSafeInteger(limit) || limit < 1) return;
  shared = {pool, account, limit};
}
export function withModelSlot<T>(call: () => Promise<T>) {
  return shared ? withAccountSlot(shared.pool,shared.account,shared.limit,call) : call();
}
export async function withAccountSlot<T>(pool: Pool, account: string, limit: number, call: () => Promise<T>): Promise<T> {
  const end = Date.now() + 180_000;
  do {
    const client = await pool.connect();
    let discard = true;
    try {
      for (let slot = 0; slot < limit; slot++) {
        const key = ['pipeline-model:' + account, slot];
        const lock = await client.query('SELECT pg_try_advisory_lock(hashtext($1),$2::int) AS ok',key);
        if (!lock.rows[0]?.ok) continue;
        try { return await call(); }
        finally {
          const r = await client.query('SELECT pg_advisory_unlock(hashtext($1),$2::int) AS ok',key);
          discard = !r.rows[0]?.ok;
        }
      }
      discard = false;
    } finally { client.release(discard); }
    await new Promise(resolve => setTimeout(resolve, 750 + Math.random()*500));
  } while (Date.now() < end);
  throw Error('model-slot-timeout');
}
