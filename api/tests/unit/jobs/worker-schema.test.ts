import { expect, it } from 'vitest';
import { databaseBootMode } from '../../../src/config/databaseBoot.js';

it('明确交由 API 管理 schema 的 worker 只检查连接，即使通用配置要求全量迁移', () => {
  const env = { DB_AUTO_MIGRATE:'true', MN_WORKER_SKIP_BOOT_DDL:'true' };
  expect(databaseBootMode(true,env)).toBe('connect');
  expect(databaseBootMode(false,env)).toBe('migrate');
  expect(databaseBootMode(true,{})).toBe('modules');
  expect(databaseBootMode(false,{MN_WORKER_SKIP_BOOT_DDL:'true'})).toBe('modules');
});
