/** ADR-007 G3.2：统一迁移 runner 的纯逻辑（账本对比、校验和、对象解析） */
import { describe, it, expect } from 'vitest';
import {
  ChecksumMismatchError,
  LEDGER_VERSION,
  apply,
  checksumOf,
  diffLedger,
  extractObjects,
  isDestructive,
  loadMigrations,
  type LedgerRow,
  type MigrationFile,
  type Sql,
} from '../../../src/db/migrate.js';

const file = (version: string, sql = `-- ${version}`): MigrationFile => ({
  version,
  name: `${version}.sql`,
  sql,
  checksum: checksumOf(sql),
});
const ledgerOf = (...fs: MigrationFile[]) =>
  new Map<string, LedgerRow>(fs.map((f) => [f.version, { version: f.version, checksum: f.checksum, method: 'baseline' }]));

describe('loadMigrations', () => {
  const files = loadMigrations();
  it('按文件名排序、version 唯一、包含账本迁移', () => {
    const versions = files.map((f) => f.version);
    expect(versions).toEqual([...versions].sort());
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toContain(LEDGER_VERSION);
  });
  it('重号文件用完整文件名区分（003 有三个）', () => {
    expect(files.filter((f) => f.version.startsWith('003')).length).toBe(3);
  });
  it('校验和不受换行风格影响', () => {
    expect(checksumOf('a\r\nb')).toBe(checksumOf('a\nb'));
  });
});

describe('diffLedger', () => {
  const a = file('001-a');
  const b = file('002-b');
  const c = file('003-c');

  it('全部登记后第二次：0 条待执行', () => {
    const plan = diffLedger([a, b, c], ledgerOf(a, b, c));
    expect(plan.pending).toEqual([]);
    expect(plan.gaps).toEqual([]);
    expect(plan.registered).toBe(3);
  });

  it('账本之后的新文件进 pending，之前没登记的进 gaps', () => {
    const plan = diffLedger([a, b, c], ledgerOf(b));
    expect(plan.gaps.map((f) => f.version)).toEqual(['001-a']);
    expect(plan.pending.map((f) => f.version)).toEqual(['003-c']);
  });

  it('已登记文件被改过 → 拒绝', () => {
    const tampered = { ...b, checksum: checksumOf('-- changed') };
    expect(() => diffLedger([a, tampered, c], ledgerOf(a, b, c))).toThrow(ChecksumMismatchError);
  });

  it('账本有、目录无 → orphans', () => {
    expect(diffLedger([a], ledgerOf(a, b)).orphans).toEqual(['002-b']);
  });
});

describe('apply 的保护', () => {
  it('账本为空时拒绝执行（防止把历史迁移全部重跑）', async () => {
    const calls: string[] = [];
    const db: Sql = {
      async query(text) {
        calls.push(text);
        if (text.includes('to_regclass')) return { rows: [{ ok: false }] };
        return { rows: [] };
      },
    };
    await expect(apply(db, [file('001-a')])).rejects.toThrow(/账本为空/);
    expect(calls.some((t) => t.includes('-- 001-a'))).toBe(false);
    expect(calls.at(-1)).toMatch(/pg_advisory_unlock/);
  });
});

describe('extractObjects', () => {
  const names = (sql: string) => extractObjects(sql).map((o) => (o.kind === 'column' ? `column ${o.table}.${o.name}` : `${o.kind} ${o.name}`));

  it('表、索引、视图、函数、触发器、补列', () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS Foo (id int);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_foo ON foo(id);
      CREATE OR REPLACE VIEW v_foo AS SELECT 1;
      CREATE OR REPLACE FUNCTION touch_foo() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER trg_foo BEFORE UPDATE ON foo FOR EACH ROW EXECUTE FUNCTION touch_foo();
      ALTER TABLE foo ADD COLUMN IF NOT EXISTS bar text, ADD CONSTRAINT foo_pk PRIMARY KEY (id), ADD baz int;
    `;
    expect(names(sql).sort()).toEqual(
      ['column foo.bar', 'column foo.baz', 'function touch_foo', 'index idx_foo', 'table foo', 'trigger trg_foo', 'view v_foo'].sort(),
    );
  });

  it('先建后删、改名、临时表、注释都不算', () => {
    const sql = `
      -- CREATE TABLE commented_out (id int);
      /* CREATE TABLE also_commented (id int); */
      CREATE TABLE tmp_old (id int);
      CREATE TEMP TABLE scratch (id int);
      ALTER TABLE tmp_old RENAME TO tmp_new;
      ALTER TABLE tmp_new RENAME COLUMN id TO uid;
      CREATE TABLE gone (id int);
      DROP TABLE IF EXISTS gone, other;
      ALTER TABLE tmp_new ALTER COLUMN uid DROP DEFAULT, ALTER COLUMN uid DROP NOT NULL;
    `;
    expect(names(sql).sort()).toEqual(['column tmp_new.uid', 'table tmp_new']);
  });

  it('引号标识符保留大小写，带 schema', () => {
    expect(names('CREATE TABLE public."MixedCase" (id int);')).toEqual(['table public.MixedCase']);
  });

  it('isDestructive', () => {
    expect(isDestructive('DELETE FROM foo WHERE 1=1;')).toBe(true);
    expect(isDestructive('UPDATE foo SET a = 1;')).toBe(true);
    expect(isDestructive('ALTER TABLE foo DROP COLUMN bar;')).toBe(true);
    expect(isDestructive('-- DROP TABLE foo\nCREATE TABLE IF NOT EXISTS foo(id int);')).toBe(false);
    expect(isDestructive('DROP TRIGGER IF EXISTS t ON foo; CREATE TRIGGER t ...')).toBe(false);
  });
});
