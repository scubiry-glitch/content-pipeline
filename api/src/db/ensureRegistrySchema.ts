import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** 核心迁移 050 的位置（源码树或运行时镜像的 kernel-migrations/）。由 ensureKnowledgeSchema 经账本执行。 */
export function resolveRegistryMigrationDir(): string {
  const dir = ['src/db/migrations', 'api/src/db/migrations', 'kernel-migrations']
    .map((d) => resolve(d)).find((d) => existsSync(resolve(d, '050-kernel-registry.sql')));
  if (!dir) throw new Error('Missing kernel registry migration 050');
  return dir;
}
