/**
 * CEO 模块 DDL 在 initDatabase/setupMVPSchema 中执行，
 * 避免未手动 psql 迁移时 /api/v1/ceo/* 路由因缺表返回 500。
 *
 * 全部 migration 都是 idempotent (CREATE TABLE/INDEX IF NOT EXISTS) → 可重复执行。
 * G3.3 起经 kernel_migrations 账本（version `ceo/<文件名>`；048/049 用核心 version）。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { bootStep, runBootSteps, type Sql } from './migrate.js';

const FILES = [
  '001-prism-and-rooms.sql',
  '002-room-metrics.sql',
  '003-annotations-and-briefs.sql',
  '004-stakeholders.sql',
  '005-balcony-reflections.sql',
  '006-person-agent-links.sql',
  '007-war-room-sparks.sql',
  '008-sandbox-runs.sql',
  '009-ceo-annotations.sql',
  '010-stakeholder-escalation.sql',
  '011-l4-dirty.sql',
  '012-planning-items.sql',
  '013-say-do-audits.sql',
  '014-blindspot-radars.sql',
  '015-tower-delay-shapes.sql',
  '016-war-room-premortems.sql',
  '017-boardroom-consistency.sql',
  '018-balcony-three-questions.sql',
  '048-ceo-l4-incremental.sql',
  '049-confidentiality-and-egress-audit.sql',
  '019-reflection-workspace.sql',
  '020-concern-topic-key.sql',
  '021-finding-states.sql',
] as const;

const CORE_FILES = new Set<string>(['048-ceo-l4-incremental.sql', '049-confidentiality-and-egress-audit.sql']);

function firstExistingDir(candidates: string[]): string | null {
  for (const dir of candidates) {
    const probe = join(dir, FILES[0]);
    if (existsSync(probe)) return dir;
  }
  return null;
}

export function resolveCeoMigrationsDir(): string {
  const cwd = process.cwd();
  const dir = firstExistingDir([
    join(cwd, 'src/modules/ceo/migrations'),
    join(cwd, 'api/src/modules/ceo/migrations'),
    join(cwd, 'ceo-migrations'),
  ]);
  if (!dir) {
    throw new Error(
      '未找到 CEO SQL 迁移目录 (期望含 001-prism-and-rooms.sql)。请从 `api/` 启动服务，或将仓库根作为 cwd。',
    );
  }
  return dir;
}

export async function ensureCeoModuleSchema(
  runSql: (sql: string) => Promise<unknown>,
  query: Sql['query'] = runSql as Sql['query'],
): Promise<void> {
  const dir = resolveCeoMigrationsDir();
  // 048/049 是核心目录的文件（运行时镜像打包进 ceo-migrations）：用核心 version，与核心账本共用一行
  const coreDir = existsSync(join(dir, '048-ceo-l4-incremental.sql')) ? dir : join(dir, '../../../db/migrations');
  const steps = FILES.map((name) => (CORE_FILES.has(name) ? bootStep(null, coreDir, name) : bootStep('ceo', dir, name)));
  await runBootSteps('CEO', steps, runSql, query);
}
