/**
 * 统一迁移 runner（ADR-007 G3.2）
 *
 * 只管 api/src/db/migrations/*.sql；模块目录（meeting-notes / content-library / ceo）在 G3.3 纳入。
 *
 * - 账本 kernel_migrations（054），version = 文件名去 .sql，所以历史重号文件不用改名。
 * - 按文件名排序；已登记且校验和一致的跳过；校验和不一致 → 抛 ChecksumMismatchError，什么都不执行。
 * - 首次：baseline() 逐个文件探测它建的对象是否已在库里，只登记"探测为已应用"的（不重跑）；
 *   探测不出或缺对象的交给人决定（--force 登记，或单独执行）。
 * - apply() 只执行排在账本最后一条之后的新文件；排在前面又没登记的是"历史缺口"，只报告不执行，
 *   因为它们里面有 DROP/DELETE，重跑不安全。
 * - 新迁移文件里不要写 BEGIN/COMMIT，runner 会给每个文件包一个事务。
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Sql {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export interface MigrationFile {
  version: string;
  name: string;
  checksum: string;
  sql: string;
}

export interface LedgerRow {
  version: string;
  checksum: string;
  method: 'applied' | 'baseline';
}

export const LEDGER_VERSION = '054-kernel-migrations';
const LOCK_KEY = 7_202_612; // pg_advisory_lock 键，仅本 runner 使用

export class ChecksumMismatchError extends Error {
  constructor(public readonly versions: string[]) {
    super(`迁移文件在登记后被改过，拒绝执行：${versions.join(', ')}。改迁移请新开文件，不要改已应用的。`);
    this.name = 'ChecksumMismatchError';
  }
}

// ── 文件 ─────────────────────────────────────────────

export function resolveMigrationsDir(): string {
  // 与 ensureCeoSchema 一致按 cwd 找：从 api/ 或仓库根启动都行
  const cwd = process.cwd();
  const candidates = [join(cwd, 'src/db/migrations'), join(cwd, 'api/src/db/migrations')];
  const dir = candidates.find((d) => existsSync(d));
  if (!dir) throw new Error(`找不到迁移目录，试过：${candidates.join(', ')}`);
  return dir;
}

export function checksumOf(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

export function loadMigrations(dir = resolveMigrationsDir()): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => {
      const sql = readFileSync(join(dir, name), 'utf8');
      return { version: name.slice(0, -4), name, checksum: checksumOf(sql), sql };
    });
}

// ── 账本对比（纯函数）─────────────────────────────────

export interface Plan {
  /** 排在账本最后一条之后、未登记：apply 会执行 */
  pending: MigrationFile[];
  /** 排在账本最后一条之前、未登记：只报告 */
  gaps: MigrationFile[];
  /** 账本里有、目录里没有 */
  orphans: string[];
  registered: number;
}

export function diffLedger(files: MigrationFile[], ledger: Map<string, LedgerRow>): Plan {
  const mismatched = files.filter((f) => ledger.has(f.version) && ledger.get(f.version)!.checksum !== f.checksum);
  if (mismatched.length) throw new ChecksumMismatchError(mismatched.map((f) => f.version));

  const last = [...ledger.keys()].sort().at(-1);
  const unregistered = files.filter((f) => !ledger.has(f.version));
  const names = new Set(files.map((f) => f.version));
  return {
    pending: unregistered.filter((f) => last === undefined || f.version > last),
    gaps: unregistered.filter((f) => last !== undefined && f.version < last),
    orphans: [...ledger.keys()].filter((v) => !names.has(v)),
    registered: files.length - unregistered.length,
  };
}

// ── 库操作 ───────────────────────────────────────────

/**
 * scope='core'：只看 db/migrations 的条目（version 不含 '/'）。模块条目是 `mn/…`、`cl/…`、`ceo/…`，
 * 字典序排在 054 之后，混进来会把所有未登记的核心文件误判成"历史缺口"。
 */
export async function readLedger(db: Sql, scope: 'core' | 'all' = 'core'): Promise<Map<string, LedgerRow>> {
  const exists = await db.query(`SELECT to_regclass('kernel_migrations') IS NOT NULL AS ok`);
  if (!exists.rows[0]?.ok) return new Map();
  const { rows } = await db.query(
    `SELECT version, checksum, method FROM kernel_migrations${scope === 'core' ? " WHERE position('/' in version) = 0" : ''}`,
  );
  return new Map(rows.map((r: LedgerRow) => [r.version, r]));
}

async function ensureLedgerTable(db: Sql, files: MigrationFile[]) {
  const ledger = files.find((f) => f.version === LEDGER_VERSION);
  if (!ledger) throw new Error(`迁移目录里缺 ${LEDGER_VERSION}.sql`);
  await db.query(ledger.sql);
}

async function record(db: Sql, f: MigrationFile, method: LedgerRow['method']) {
  await db.query(
    'INSERT INTO kernel_migrations(version, name, checksum, method) VALUES ($1, $2, $3, $4)',
    [f.version, f.name, f.checksum, method],
  );
}

async function withLock<T>(db: Sql, fn: () => Promise<T>): Promise<T> {
  await db.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    return await fn();
  } finally {
    await db.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
}

/** 只读：账本对比结果。账本表不存在时视为空账本。 */
export async function status(db: Sql, files = loadMigrations()): Promise<Plan> {
  return diffLedger(files, await readLedger(db));
}

export interface ApplyResult extends Plan {
  executed: string[];
}

/** 执行 pending（账本之后的新文件），每个文件一个事务。db 必须是单连接（PoolClient）。 */
export async function apply(db: Sql, files = loadMigrations()): Promise<ApplyResult> {
  return withLock(db, async () => {
    const ledger = await readLedger(db);
    if (ledger.size === 0) throw new Error('账本为空：先跑 baseline 登记现有迁移，否则会把历史迁移全部重跑');
    const plan = diffLedger(files, ledger);
    const executed: string[] = [];
    for (const f of plan.pending) {
      await db.query('BEGIN');
      try {
        await db.query(f.sql);
        await record(db, f, 'applied');
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK');
        throw new Error(`迁移 ${f.name} 失败，已回滚：${(e as Error).message}`);
      }
      executed.push(f.version);
    }
    return { ...plan, executed };
  });
}

// ── 探测（baseline 用）──────────────────────────────────

export type ObjectKind = 'table' | 'index' | 'view' | 'column' | 'function' | 'trigger' | 'type' | 'extension';
export interface DbObject {
  kind: ObjectKind;
  name: string;
  table?: string;
}

const ID = String.raw`((?:"[^"]+"|[A-Za-z_][\w$]*)(?:\.(?:"[^"]+"|[A-Za-z_][\w$]*))?)`;
const NOT_COLUMN = new Set(['constraint', 'primary', 'unique', 'foreign', 'check', 'exclude']);

function norm(id: string): string {
  return id
    .split('.')
    .map((p) => (p.startsWith('"') ? p.slice(1, -1) : p.toLowerCase()))
    .join('.');
}

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

/**
 * 粗解析：按出现顺序找 CREATE / DROP / RENAME，算出"这个文件跑完后应该存在的对象"。
 * 不追求完整 SQL 语法，目的是区分"已在库里 / 没跑过 / 只跑了一半 / 看不出来"。
 */
export function extractObjects(sqlText: string): DbObject[] {
  const sql = stripComments(sqlText);
  type Op = { at: number; obj: DbObject; present: boolean };
  const ops: Op[] = [];
  const add = (at: number, obj: DbObject, present: boolean) => ops.push({ at, obj, present });
  const each = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    for (const m of sql.matchAll(re)) fn(m as RegExpExecArray);
  };

  each(new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${ID}`, 'gi'), (m) =>
    add(m.index!, { kind: 'table', name: norm(m[1]) }, true));
  each(new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?${ID}`, 'gi'), (m) =>
    add(m.index!, { kind: 'view', name: norm(m[1]) }, true));
  each(new RegExp(String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${ID}\s+ON\b`, 'gi'), (m) =>
    add(m.index!, { kind: 'index', name: norm(m[1]) }, true));
  each(new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${ID}\s*\(`, 'gi'), (m) =>
    add(m.index!, { kind: 'function', name: norm(m[1]) }, true));
  each(new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+${ID}`, 'gi'), (m) =>
    add(m.index!, { kind: 'trigger', name: norm(m[1]) }, true));
  each(new RegExp(String.raw`\bCREATE\s+TYPE\s+${ID}`, 'gi'), (m) => add(m.index!, { kind: 'type', name: norm(m[1]) }, true));
  each(new RegExp(String.raw`\bCREATE\s+EXTENSION\s+(?:IF\s+NOT\s+EXISTS\s+)?${ID}`, 'gi'), (m) =>
    add(m.index!, { kind: 'extension', name: norm(m[1]) }, true));

  each(/\bDROP\s+(TABLE|VIEW|MATERIALIZED\s+VIEW|INDEX|FUNCTION|TRIGGER|TYPE)\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?([^;(]+)/gi, (m) => {
    const kind = m[1].toLowerCase().replace(/materialized\s+view/, 'view') as ObjectKind;
    const names = kind === 'trigger' ? [m[2].trim().split(/\s+/)[0]] : m[2].split(',').map((s) => s.trim().split(/\s+/)[0]);
    for (const n of names) if (n) add(m.index!, { kind, name: norm(n) }, false);
  });

  each(new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${ID}([^;]*)`, 'gi'), (m) => {
    const table = norm(m[1]);
    const body = m[2];
    const renameTable = body.match(new RegExp(String.raw`^\s*RENAME\s+TO\s+${ID}`, 'i'));
    if (renameTable) {
      add(m.index!, { kind: 'table', name: table }, false);
      add(m.index! + 1, { kind: 'table', name: norm(renameTable[1]) }, true);
      return;
    }
    for (const c of body.matchAll(new RegExp(String.raw`\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${ID}`, 'gi'))) {
      if (!NOT_COLUMN.has(c[1].toLowerCase())) add(m.index! + c.index!, { kind: 'column', table, name: norm(c[1]) }, true);
    }
    for (const c of body.matchAll(new RegExp(String.raw`\bDROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?${ID}`, 'gi'))) {
      if (!NOT_COLUMN.has(c[1].toLowerCase()) && c[1].toLowerCase() !== 'default' && c[1].toLowerCase() !== 'not')
        add(m.index! + c.index!, { kind: 'column', table, name: norm(c[1]) }, false);
    }
    for (const c of body.matchAll(new RegExp(String.raw`\bRENAME\s+(?:COLUMN\s+)?${ID}\s+TO\s+${ID}`, 'gi'))) {
      if (c[1].toLowerCase() === 'constraint') continue;
      add(m.index! + c.index!, { kind: 'column', table, name: norm(c[1]) }, false);
      add(m.index! + c.index! + 1, { kind: 'column', table, name: norm(c[2]) }, true);
    }
  });

  const finalState = new Map<string, Op>();
  for (const op of ops.sort((a, b) => a.at - b.at)) {
    finalState.set(`${op.obj.kind}:${op.obj.table ?? ''}:${op.obj.name}`, op);
  }
  // CREATE TEMP TABLE 不留在库里
  const temp = new Set([...sql.matchAll(new RegExp(String.raw`\bCREATE\s+TEMP(?:ORARY)?\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${ID}`, 'gi'))].map((m) => norm(m[1])));
  return [...finalState.values()].filter((op) => op.present && !(op.obj.kind === 'table' && temp.has(op.obj.name))).map((op) => op.obj);
}

export function isDestructive(sqlText: string): boolean {
  return /\b(DROP\s+(TABLE|COLUMN|VIEW|INDEX|TYPE|FUNCTION)|DELETE\s+FROM|TRUNCATE|UPDATE\s+[\w."]+\s+SET)\b/i.test(stripComments(sqlText));
}

function splitSchema(name: string): [string | null, string] {
  const i = name.indexOf('.');
  return i < 0 ? [null, name] : [name.slice(0, i), name.slice(i + 1)];
}

async function objectExists(db: Sql, o: DbObject): Promise<boolean> {
  const [schema, bare] = splitSchema(o.name);
  let r;
  switch (o.kind) {
    case 'table':
    case 'view':
    case 'index':
      r = await db.query(
        `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relname = $2 AND n.nspname = COALESCE($1, current_schema())`,
        [schema, bare],
      );
      break;
    case 'column': {
      const [ts, tn] = splitSchema(o.table!);
      r = await db.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = COALESCE($1, current_schema()) AND table_name = $2 AND column_name = $3`,
        [ts, tn, o.name],
      );
      break;
    }
    case 'function':
      r = await db.query('SELECT 1 FROM pg_proc WHERE proname = $1', [bare]);
      break;
    case 'trigger':
      r = await db.query('SELECT 1 FROM pg_trigger WHERE tgname = $1', [bare]);
      break;
    case 'type':
      r = await db.query('SELECT 1 FROM pg_type WHERE typname = $1', [bare]);
      break;
    case 'extension':
      r = await db.query('SELECT 1 FROM pg_extension WHERE extname = $1', [bare]);
      break;
  }
  return r.rows.length > 0;
}

export type ProbeStatus = 'applied' | 'missing' | 'partial' | 'unknown';
export interface ProbeResult {
  version: string;
  status: ProbeStatus;
  destructive: boolean;
  present: string[];
  absent: string[];
}

const label = (o: DbObject) => (o.kind === 'column' ? `column ${o.table}.${o.name}` : `${o.kind} ${o.name}`);

export async function probe(db: Sql, f: MigrationFile): Promise<ProbeResult> {
  const present: string[] = [];
  const absent: string[] = [];
  for (const o of extractObjects(f.sql)) ((await objectExists(db, o)) ? present : absent).push(label(o));
  const status: ProbeStatus =
    present.length + absent.length === 0 ? 'unknown' : absent.length === 0 ? 'applied' : present.length === 0 ? 'missing' : 'partial';
  return { version: f.version, status, destructive: isDestructive(f.sql), present, absent };
}

export interface BaselineResult {
  recorded: string[];
  skipped: ProbeResult[];
}

/**
 * 首次登记：对未登记的文件逐个探测，"applied" 的和 force 里点名的登记为 baseline（不执行）。
 * dryRun=true 时只探测不写。
 */
export async function baseline(
  db: Sql,
  files = loadMigrations(),
  opts: { force?: Iterable<string>; dryRun?: boolean } = {},
): Promise<BaselineResult & { probes: ProbeResult[] }> {
  const force = new Set(opts.force ?? []);
  const unknownForce = [...force].filter((v) => !files.some((f) => f.version === v));
  if (unknownForce.length) throw new Error(`--force 里的版本不存在：${unknownForce.join(', ')}`);

  const run = async () => {
    if (!opts.dryRun) await ensureLedgerTable(db, files);
    const ledger = await readLedger(db);
    diffLedger(files, ledger); // 校验和不一致时在这里抛
    const probes: ProbeResult[] = [];
    const recorded: string[] = [];
    const skipped: ProbeResult[] = [];
    for (const f of files.filter((x) => !ledger.has(x.version))) {
      const p = await probe(db, f);
      probes.push(p);
      if (p.status === 'applied' || force.has(f.version)) {
        if (!opts.dryRun) await record(db, f, 'baseline');
        recorded.push(f.version);
      } else skipped.push(p);
    }
    return { recorded, skipped, probes };
  };
  return opts.dryRun ? run() : withLock(db, run);
}

// ── 启动迁移（G3.3）──────────────────────────────────
//
// 模块（meeting-notes / content-library / ceo）的迁移按各自 ensure*Schema 里的清单顺序跑，
// 已登记且校验和一致的跳过 → 第二次启动 0 条执行，不再每次全量重跑。
// 与核心目录的差别：模块迁移约定幂等，历史上常有"改旧文件、靠下次启动重跑生效"的做法
// （如 4743dae2），所以校验和变了不拒绝启动，而是重跑一次并更新校验和、大声告警。
// 执行和登记不在一个事务里：执行成功、登记前崩溃，下次启动会再跑一次——幂等，无害。

export interface BootStep {
  /** 模块文件 `mn/001-…`；引用的核心文件用核心 version（如 `048-ceo-l4-incremental`），与核心账本共用一行 */
  version: string;
  path: string;
}

export interface BootResult {
  applied: string[];
  rerun: string[];
  skipped: string[];
  upToDate: number;
}

type Log = Pick<Console, 'log' | 'warn'>;

export function bootStep(namespace: string | null, dir: string, file: string): BootStep {
  const base = file.replace(/\.sql$/, '');
  return { version: namespace ? `${namespace}/${base}` : base, path: join(dir, file) };
}

export function resolveLedgerSqlPath(): string {
  const cwd = process.cwd();
  const candidates = ['src/db/migrations', 'api/src/db/migrations', 'kernel-migrations'].map((d) => join(cwd, d, `${LEDGER_VERSION}.sql`));
  const path = candidates.find((p) => existsSync(p));
  if (!path) throw new Error(`找不到账本迁移 ${LEDGER_VERSION}.sql，试过：${candidates.join(', ')}`);
  return path;
}

/**
 * @param exec  执行迁移 SQL，可以是 withBootLockTimeout 包装过的（返回 undefined = 因表锁跳过，不登记，下次启动再试）
 * @param query 读写账本用的普通查询
 */
export async function runBootSteps(
  label: string,
  steps: BootStep[],
  exec: (sql: string) => Promise<unknown>,
  query: Sql['query'],
  log: Log = console,
): Promise<BootResult> {
  const db: Sql = { query };
  await query(readFileSync(resolveLedgerSqlPath(), 'utf8'));
  const ledger = await readLedger(db, 'all');
  const result: BootResult = { applied: [], rerun: [], skipped: [], upToDate: 0 };

  for (const step of steps) {
    const sql = readFileSync(step.path, 'utf8');
    const checksum = checksumOf(sql);
    const row = ledger.get(step.version);
    if (row?.checksum === checksum) {
      result.upToDate += 1;
      continue;
    }
    let ran: unknown;
    try {
      ran = await exec(sql);
    } catch (e: any) {
      // 42501 insufficient_privilege：表已由 superuser 建好、当前角色不是 owner。不登记，降级告警（沿用旧行为）
      if (e?.code === '42501') {
        log.warn(`[DB] ${label} 迁移 ${step.version} 跳过（insufficient_privilege）：${e.message}`);
        result.skipped.push(step.version);
        continue;
      }
      throw e;
    }
    if (ran === undefined) {
      result.skipped.push(step.version);
      continue;
    }
    await query(
      `INSERT INTO kernel_migrations(version, name, checksum, method) VALUES ($1, $2, $3, 'applied')
       ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now(), method = 'applied'`,
      [step.version, step.path.split('/').pop(), checksum],
    );
    if (row) {
      log.warn(`[DB] ⚠️ ${label} 迁移 ${step.version} 登记后文件被改过，已按幂等迁移重跑一次。以后改结构请新开文件。`);
      result.rerun.push(step.version);
    } else result.applied.push(step.version);
  }

  const ran = result.applied.length + result.rerun.length;
  log.log(`[DB] ${label} 迁移：applied ${ran}, pending ${result.skipped.length}（共 ${steps.length}，已登记跳过 ${result.upToDate}）`);
  return result;
}
