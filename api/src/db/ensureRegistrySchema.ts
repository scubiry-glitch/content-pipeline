import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export async function ensureRegistrySchema(query: (sql: string) => Promise<unknown>) {
  const file = ['src/db/migrations', 'api/src/db/migrations', 'kernel-migrations']
    .map(dir => resolve(dir, '050-kernel-registry.sql')).find(path => existsSync(path));
  if (!file) throw new Error('Missing kernel registry migration 050');
  await query(readFileSync(file,'utf8'));
}
