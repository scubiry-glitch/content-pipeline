import { AsyncLocalStorage } from 'node:async_hooks';
import { openBella } from './bellaVault.js';

// Session locks release on connection loss. No connection is held during backoff.
type Client = {
  query(sql: string, args: any[]): Promise<{ rows: any[] }>;
  release(destroy?: boolean): void;
};
type Pool = { connect(): Promise<Client> };
type Vault = { master: Buffer; baseUrl: string };
const skip = Symbol('account-no-longer-available');
type Credential = { token: string; baseUrl: string };
type Slot = { account: string; id?: string };

type SlotConfig = { pool: Pool; account: string; limit: number; vault?: Vault };
let shared: SlotConfig | undefined;
const workspace = new AsyncLocalStorage<string>();

export function withMeetingWorkspace<T>(workspaceId: string, run: () => Promise<T>): Promise<T> {
  return workspace.run(workspaceId, run);
}

export function assertMeetingWorkspace(assetWorkspace: string | null) {
  const ws = workspace.getStore();
  if (shared?.vault && ws !== undefined && (!ws || ws !== assetWorkspace)) throw Error('Bella meeting workspace mismatch');
}

export function registerAccountSlots(pool: Pool, account: string, limit: number, vault?: Vault) {
  if (!pool?.connect || !account || !Number.isSafeInteger(limit) || limit < 1) {
    throw Error('Invalid model account configuration');
  }
  shared = { pool, account, limit, vault };
}

export function withModelSlot<T>(call: () => Promise<T>) {
  return shared ? withAccountSlot(shared.pool, shared.account, shared.limit, call) : call();
}

export function withAccountSlot<T>(pool: Pool, account: string, limit: number, call: () => Promise<T>): Promise<T> {
  return withAvailableSlot(pool, limit, async () => [{ account }], call);
}

// Keep tenant context transaction-local. Never leave a transaction open while the CLI runs.
// If any SQL fails the caller discards the entire connection.
async function transaction<T>(client: Client, workspaceId: string, run: (db: Tx) => Promise<T>) {
  await client.query('BEGIN', []);
  try {
    await client.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
    const result = await run({ query: (sql, args = []) => client.query(sql, args) });
    await client.query('COMMIT', []);
    return result;
  } catch (error) {
    await client.query('ROLLBACK', []);
    throw error;
  }
}
async function scoped(client: Client, workspaceId: string, sql: string, args: string[] = []) {
  const result = await transaction(client, workspaceId, db => db.query(sql, [workspaceId, ...args]));
  return result.rows;
}

export async function withBellaModelSlot<T>(
  provider: string, model: string,
  call: (credential?: Credential) => Promise<T>,
  shouldCool: (out: T) => boolean,
): Promise<T> {
  const ws = workspace.getStore();
  const cfg = shared;
  const vault = cfg?.vault;
  if (!ws || !vault || cfg?.account !== 'bella' || provider !== 'bella' || model.toLowerCase() !== 'glm-5.3-flash') {
    return withModelSlot(() => call());
  }

  return withBellaSession(cfg, ws, true, (_client, selected) => {
    if (!selected) return call();
    const { uuid } = openBella(vault.master, ws, selected.id, selected.sealed);
    return call({ token: uuid, baseUrl: vault.baseUrl });
  }, shouldCool);
}

type Selected = { id: string; sealed: Buffer };
type Tx = { query(sql: string, args?: unknown[]): Promise<{ rows: any[] }> };
export type BellaExchangeLease = {
  account: { id: string; sealed: string } | null;
  scoped<T>(run: (tx: Tx) => Promise<T>): Promise<T>;
};

export function bellaPoolReady() {
  return shared?.account === 'bella' && !!shared.vault;
}

// Use the account lock's connection for the egress audit. Never queue for another pool
// connection while holding a slot, or a batch can starve its own approvals.
export async function withBellaExchangeSlot<T>(
  workspaceId: string, model: string,
  call: (lease: BellaExchangeLease) => Promise<T>,
  shouldCool: (out: T) => boolean,
) {
  const cfg = shared;
  if (!workspaceId || workspace.getStore() !== workspaceId || cfg?.account !== 'bella' || !cfg.vault ||
      !['glm-5.3-flash', 'deepseek-v4.1-flash'].includes(model)) throw Error('Bella exchange slot denied');
  const { master } = cfg.vault;
  return withBellaSession(cfg, workspaceId, model === 'glm-5.3-flash', (client, selected) => {
    // Authenticate the workspace binding before sending even the sealed record.
    if (selected) openBella(master, workspaceId, selected.id, selected.sealed);
    return call({
      account: selected ? { id: selected.id, sealed: selected.sealed.toString('base64') } : null,
      scoped: run => transaction(client, workspaceId, run),
    });
  }, shouldCool);
}

async function withBellaSession<T>(
  cfg: SlotConfig, ws: string, pooled: boolean,
  call: (client: Client, selected?: Selected) => Promise<T>,
  shouldCool: (out: T) => boolean,
): Promise<T> {
  const available = `FROM kernel_bella_accounts
    WHERE workspace_id=$1::uuid AND enabled AND (cooldown_until IS NULL OR cooldown_until <= now())`;
  return withAvailableSlot<T>(cfg.pool, cfg.limit, async client => {
    if (!pooled) return [{ account: cfg.account }];
    const rows = await scoped(client, ws, `SELECT account_id ${available} ORDER BY random()`);
    // Same token across workspaces/workers shares the same lock. Keep the original account as overflow.
    const slots: Slot[] = rows.map(row => ({ account: 'bella:' + row.account_id, id: row.account_id }));
    return slots.concat({ account: cfg.account });
  }, async (client, { id }) => {
    if (!id) return call(client);
    // Another worker may have cooled or disabled the account between selection and lock.
    const [entry] = await scoped(client, ws, `SELECT sealed ${available} AND account_id=$2`, [id]);
    if (!entry) return skip;
    const result = await call(client, { id, sealed: entry.sealed });
    if (shouldCool(result)) {
      await scoped(client, ws,
        `UPDATE kernel_bella_accounts SET cooldown_until=now()+interval '60 seconds'
         WHERE workspace_id=$1::uuid AND account_id=$2`, [id]);
    }
    return result;
  });
}

async function withAvailableSlot<T>(
  pool: Pool, limit: number,
  candidates: (client: Client) => Promise<Slot[]>,
  run: (client: Client, slot: Slot) => Promise<T | typeof skip>,
): Promise<T> {
  const end = Date.now() + 180_000;
  do {
    const client = await pool.connect();
    let discard = true;
    try {
      accounts: for (const candidate of await candidates(client)) {
        for (let slot = 0; slot < limit; slot++) {
          discard = true;
          const key = ['pipeline-model:' + candidate.account, slot];
          const lock = await client.query('SELECT pg_try_advisory_lock(hashtext($1),$2::int) AS ok', key);
          if (!lock.rows[0]?.ok) continue;
          try {
            const result = await run(client, candidate);
            if (result === skip) continue accounts;
            return result;
          }
          finally {
            const r = await client.query('SELECT pg_advisory_unlock(hashtext($1),$2::int) AS ok', key);
            discard = !r.rows[0]?.ok;
          }
        }
      }
      discard = false;
    } finally { client.release(discard); }
    await new Promise(resolve => setTimeout(resolve, 750 + Math.random() * 500));
  } while (Date.now() < end);
  throw Error('model-slot-timeout');
}
