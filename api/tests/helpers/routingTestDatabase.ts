import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { workspaceTestDatabase } from './workspaceTestDatabase.js';

const migration = (name: string) => readFileSync('src/modules/content-library/migrations/' + name, 'utf8');
export async function routingTestDatabase(ids: string[]) {
  const fixture = await workspaceTestDatabase(ids);
  try {
    const db = fixture.pool;
    await db.query('CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE false');
    await db.query(readFileSync('src/db/migrations/050-kernel-registry.sql', 'utf8'));
    for (const name of [
      '013-storylines.sql',
      '017-storyline-semantic.sql',
      '021-dashboard-config.sql',
      '022-storyline-topics.sql',
      '024-storyline-subject-hashes.sql',
      '024-storyline-subject-hashes.sql',
    ]) {
      await db.query(migration(name));
    }
    await db.query(`ALTER TABLE workspaces ADD COLUMN slug text UNIQUE;
     CREATE TABLE assets(workspace_id uuid, id text, title text, metadata jsonb, confidentiality text,
       is_deleted boolean, is_hidden boolean, source_kind text, signal_tier text, pinned boolean, is_pinned boolean, PRIMARY KEY (workspace_id,id));
     CREATE TABLE content_document_candidates(workspace_id uuid,asset_id text,facts_state text);
     CREATE TABLE content_document_facets(workspace_id uuid,asset_id text,kind text,value text);
     CREATE TABLE v_question_ledger(workspace_id uuid,id text,text text,first_meeting uuid,scope_ids uuid[]);
     -- 生产库 assets.id 是遗留的 character varying（迁移 001 用 IF NOT EXISTS 没有改掉），v_mn_meeting.id 随之为 varchar；
     -- 这里镜像该事实，防止再写出 varchar=uuid 这类只在测试库（uuid id）下侥幸通过的 SQL。
     CREATE TABLE v_mn_meeting(workspace_id uuid,id text,title text,meeting_date timestamptz)`);
  } catch (error) {
    await fixture.close();
    throw error;
  }
  async function runCli(slug: string, ...args: string[]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--import',
        './node_modules/tsx/dist/esm/index.mjs',
        'src/scripts/storyline-rule-rebuild.ts',
        '--workspace',
        slug,
        ...args,
      ],
      { env: fixture.cliEnv },
    );
    return JSON.parse(stdout.trim());
  }
  return { ...fixture, runCli };
}
