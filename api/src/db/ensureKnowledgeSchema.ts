import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveRegistryMigrationDir } from './ensureRegistrySchema.js';
import { bootStep, runBootSteps, type Sql } from './migrate.js';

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
  '033-storyline-reorg.sql',
  '034-storyline-signals.sql',
  '035-archive-settings.sql',
  '036-archive-public-affairs.sql',
  '037-moments.sql',
  '038-moment-writing.sql',
  '039-dispatch.sql',
  '040-dispatch-retry-fallback.sql',
  '041-moment-pushes.sql',
  '042-dispatch-cloud-worker-14.sql',
  '043-moment-card-art.sql',
  '044-moment-art-scene.sql',
  '044-storyline-growth-journal.sql',
  '045-worker-redundancy.sql',
  '046-infographic-consumers.sql',
  '047-party-links.sql',
  '048-storyline-angles.sql',
  '049-angle-index.sql',
];
export async function ensureKnowledgeSchema(
  runSql: (sql: string) => Promise<unknown>,
  query: Sql['query'] = runSql as Sql['query'],
) {
  const dir = ['src/modules/content-library/migrations', 'api/src/modules/content-library/migrations', 'content-library-migrations']
    .find(path => existsSync(resolve(path, migrations[0])));
  if (!dir) throw new Error('Content library migrations directory missing');
  // G3.3：经账本。050 是核心文件，用核心 version；其余 `cl/<文件名>`。
  // 注意：目录里 001–009、024–030 共 17 个文件从来不在启动清单里，这里保持原样不纳入。
  const steps = [bootStep(null, resolveRegistryMigrationDir(), '050-kernel-registry.sql'), ...migrations.map((f) => bootStep('cl', resolve(dir), f))];
  await runBootSteps('content-library', steps, runSql, query);
}
