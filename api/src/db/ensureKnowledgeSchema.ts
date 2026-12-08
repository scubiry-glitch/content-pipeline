import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ensureRegistrySchema } from './ensureRegistrySchema.js';

const migrations = [
  '010-knowledge-taxonomy.sql',
  '011-knowledge-facets.sql',
  '012-document-l1.sql',
  '013-storylines.sql',
  '014-capability-links.sql',
  '015-storyline-explanations.sql',
  '016-qc-daily.sql',
  '017-storyline-semantic.sql',
  '018-archive-imports.sql',
  '019-document-candidates.sql',
  '020-registry-taxonomy.sql',
  '021-dashboard-config.sql',
  '022-storyline-topics.sql',
  '023-model-jobs.sql',
  '031-infographic-remote-queue.sql',
];
export async function ensureKnowledgeSchema(query: (sql: string) => Promise<unknown>) {
  await ensureRegistrySchema(query);
  const dir = ['src/modules/content-library/migrations', 'api/src/modules/content-library/migrations', 'content-library-migrations']
    .find(path => existsSync(resolve(path, migrations[0])));
  if (!dir) throw new Error('Content library migrations directory missing');
  for (const file of migrations) await query(readFileSync(resolve(dir, file), 'utf8'));
}
