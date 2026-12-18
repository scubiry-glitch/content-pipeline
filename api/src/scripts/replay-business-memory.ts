import { auditRelations } from '../modules/meeting-notes/memory/relationReplay.js';
// Read-only replay. Only --g14-local enables offline MLX and private review files.
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { z } from 'zod';
import { auditContinuity } from '../modules/meeting-notes/memory/continuityReplay.js';
import { studyMemory } from '../modules/meeting-notes/memory/study.js';
import { replayBusinessMemory } from '../modules/meeting-notes/memory/replay.js';

async function main() {
  const args = z
    .tuple([z.string().min(1), z.string().uuid()])
    .rest(z.enum(['--g12', '--g13', '--g14', '--g14-local']))
    .parse(process.argv.slice(2));
  if (args.length > 3) throw Error('Invalid arguments');
  const cfg = z
    .object({
      DB_HOST: z.string().min(1),
      DB_PORT: z.coerce.number().int().positive(),
      DB_USER: z.string().min(1),
      DB_PASSWORD: z.string(),
      DB_NAME: z.string().min(1),
    })
    .parse(parse(readFileSync(args[0])));
  const client = new Client({
    host: cfg.DB_HOST,
    port: cfg.DB_PORT,
    user: cfg.DB_USER,
    password: cfg.DB_PASSWORD,
    database: cfg.DB_NAME,
    options: '-c default_transaction_read_only=on -c statement_timeout=9000 -c lock_timeout=1000',
    connectionTimeoutMillis: 4000,
  });
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const scope = await client.query("SELECT workspace_id FROM mn_scopes WHERE id=$1 AND status='active'", [
      args[1],
    ]);
    if (scope.rows.length !== 1) throw Error('scope');
    const ws = z.string().uuid().parse(scope.rows[0].workspace_id);
    await client.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    if (args[2] === '--g14-local') {
      const { runLocalStudy } = await import('./run-local-relation-study.js');
      console.log(JSON.stringify(await runLocalStudy(client, ws)));
      return;
    }
    const result =
      args[2] === '--g14'
        ? await auditRelations(client, ws)
        : args[2] === '--g13'
          ? await auditContinuity(client, ws)
          : args[2] === '--g12'
            ? await studyMemory(client, ws)
            : await replayBusinessMemory(client, ws);
    console.log(JSON.stringify(result));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
}
main().catch(() => {
  console.error('只读回放失败。请检查连接、配置、定位工作区的 Scope 及所选模式的本地依赖。');
  process.exitCode = 1;
});
