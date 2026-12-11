#!/usr/bin/env node
// Read-only checks; never import boot/migration or upload entrypoints.
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const { values } = parseArgs({ options: {
  workspace: { type: 'string' }, domain: { type: 'string' }, repo: { type: 'string' }, help: { type: 'boolean' },
  'allow-shared': { type: 'boolean' },
} });
if (values.help) {
  console.log('From api/: node --env-file=.env --import tsx ../skills/workspace-archive-setup/scripts/preflight.mjs --workspace UUID_OR_SLUG --domain SOURCE [--repo REPO] [--allow-shared only when global read is authorized]');
  process.exit(0);
}
if (!values.workspace || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values.domain ?? '')) {
  console.error('Provide --workspace and a lowercase --domain.');
  process.exit(2);
}
if (!process.env.DATABASE_URL && !process.env.DB_HOST) {
  console.error('Load the intended api/.env first; no database configuration was provided.');
  process.exit(2);
}
const repo = path.resolve(values.repo ?? fileURLToPath(new URL('../../../', import.meta.url)));
const require = createRequire(path.join(repo, 'api/package.json'));
const { Client } = require('pg');
const ssl = process.env.DB_SSL === 'true' || /sslmode=(require|verify-full|verify-ca)/i.test(process.env.DATABASE_URL ?? '');
const c = new Client({ ...(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USER,
  password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
}), ssl: ssl ? { rejectUnauthorized: false } : false, connectionTimeoutMillis: 5000 });
const report = { observedAt: new Date().toISOString(), domain: values.domain,
  remoteChecked: false, modelRunChecked: false, checks: [] };
const check = (name, ok, details) => report.checks.push({ name, ok: Boolean(ok), ...(details === undefined ? {} : { details }) });
const run = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'] });
try {
  await c.connect();
  await c.query('BEGIN READ ONLY');
  await c.query("SET LOCAL statement_timeout='5s'");
  const ws = (await c.query('SELECT id,name,slug,is_shared,settings FROM workspaces WHERE id::text=$1 OR slug=$1', [values.workspace])).rows[0];
  check('workspace_exists', ws);
  if (ws) {
    report.workspace = { id: ws.id, name: ws.name, slug: ws.slug };
    check('workspace_visibility', !ws.is_shared || values['allow-shared'], {
      isShared: ws.is_shared, readers: ws.is_shared ? 'all-authenticated-users-including-nonmembers' : 'workspace-members',
    });
    const load = relative => import(pathToFileURL(path.join(repo, 'api/src/modules', relative)).href);
    const { archiveSettingsSchema } = await load('content-library/sources/archive/settings.ts');
    const { archiveWorkspaces } = await load('content-library/sources/archive/document.ts');
    check('source_supported_by_code', Object.hasOwn(archiveWorkspaces, values.domain));
    const tables = (await c.query("SELECT to_regclass('archive_raw_records') AS raw,to_regclass('archive_raw_record_paths') AS paths,to_regclass('content_archive_settings') AS settings")).rows[0];
    check('raw_cache_tables', tables.raw && tables.paths);
    if (tables.raw) {
      const constraints = (await c.query("SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=to_regclass('archive_raw_records') AND conname='archive_raw_records_source_domain_check'")).rows;
      check('database_accepts_source', constraints.some(r => r.definition.includes("'" + values.domain + "'")));
    }
    if (tables.settings) {
      const row = (await c.query('SELECT settings,revision FROM content_archive_settings WHERE id=1')).rows[0];
      const parsed = archiveSettingsSchema.safeParse(row?.settings);
      check('settings_schema', parsed.success);
      if (parsed.success) {
        check('knowledge_workspace_mapping', parsed.data.workspaces[values.domain] === ws.slug);
        report.settings = { revision: row.revision, autoPublish: parsed.data.autoPublish,
          enrichment: parsed.data.enrichment, ingestIntervalMinutes: parsed.data.ingestIntervalMinutes };
        check('automatic_publish_enabled', parsed.data.autoPublish.enabled);
        check('document_enrichment_enabled', parsed.data.enrichment.enabled);
      }
    } else check('settings_schema', false);
    const { resolveArchiveProfile, archivePaths } = await load('meeting-notes/ingest/archiveProfiles.ts');
    const profile = resolveArchiveProfile(ws.slug, ws.settings);
    const profilePaths = profile && archivePaths(profile);
    check('meeting_source_profile', profilePaths?.domain === values.domain);
    let sourceId = ws.settings?.archivePipeline?.meetingSourceId;
    if (!sourceId && profilePaths) {
      try {
        const plist = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(os.homedir(), 'Library/LaunchAgents', profilePaths.label + '.plist')]));
        const index = plist.ProgramArguments.indexOf('--source');
        if (index >= 0) sourceId = plist.ProgramArguments[index + 1];
      } catch { /* Missing runtime definition is reported below. */ }
    }
    const source = sourceId && (await c.query("SELECT id,is_active,config->'defaults' AS defaults FROM meeting_note_sources WHERE id=$1 AND workspace_id=$2", [sourceId, ws.id])).rows[0];
    check('dedicated_upload_source', source?.is_active && source.defaults?.mode === 'staged' && source.defaults?.workerHint === 'laptop-worker');
    if (source) report.source = { id: source.id, active: source.is_active,
      mode: source.defaults?.mode, workerHint: source.defaults?.workerHint };
    report.paths = { mirror: path.join(os.homedir(), 'Archives/content-pipeline', values.domain),
      ...(profilePaths ? { meetings: profilePaths.directory, state: profilePaths.stateDirectory } : {}) };
    for (const channel of values.domain === '98wiki' ? ['feishu', 'projects'] : ['feishu', 'wechat', 'projects']) {
      let directory = false;
      try { directory = fs.statSync(path.join(report.paths.mirror, channel)).isDirectory(); } catch { /* Missing mirror. */ }
      check('mirror_' + channel, directory);
    }
    if (profilePaths) {
      const { readLocalArchive } = await load('meeting-notes/ingest/archiveOverview.ts');
      const local = await readLocalArchive(profile);
      check('meeting_inventory', local.available, local.available ? {
        files: local.files, pending: local.pending, retrying: local.retrying, accepted: local.accepted, reused: local.reused,
      } : local.error);
      for (const label of ['com.contentpipeline.feishu-archive.sync', 'com.contentpipeline.archive-ingest-local',
        'com.contentpipeline.archive-publish-auto', 'com.contentpipeline.meeting-archive-bridge', profilePaths.label]) {
        try {
          const out = run('launchctl', ['list', label]);
          const exit = out.match(/"LastExitStatus"\s*=\s*(-?\d+);/);
          check(label, exit && Number(exit[1]) === 0, { loaded: true, lastExitStatus: exit ? Number(exit[1]) : null });
        } catch { check(label, false, { loaded: false }); }
      }
    }
  }
  await c.query('ROLLBACK');
  report.ok = report.checks.every(item => item.ok);
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 2;
} catch (error) {
  // PostgreSQL detail can contain source text; print only a safe diagnostic code.
  console.error(JSON.stringify({ ok: false, code: error.code ?? error.name,
    message: 'Preflight failed; inspect environment, database access and code compatibility without printing query detail.' }));
  process.exitCode = 1;
} finally { await c.end().catch(() => {}); }
