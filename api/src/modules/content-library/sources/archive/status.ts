// ADR-006 P6.5：文档归档链路监控。一次读齐四段：原件同步 → 本机抽取 → 自动发布 → 文档分析，
// 再按设置给出告警。只读；同步段读 sync.py 的日志（每轮每个来源一行 JSON），定时任务状态读 launchctl。
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PoolClient } from 'pg';
import { configuredArchiveTargets, type ArchiveSettings } from './settings.js';

const run = promisify(execFile);

export const ARCHIVE_JOBS = [
  { label: 'com.contentpipeline.feishu-archive.sync', stage: 'sync', name: '原件同步（每 15 分钟）' },
  { label: 'com.contentpipeline.archive-ingest-local', stage: 'ingest', name: '本机抽取（每 15 分钟唤醒）' },
  { label: 'com.contentpipeline.archive-publish-auto', stage: 'publish', name: '自动发布（每 30 分钟）' },
] as const;

export interface JobState {
  label: string;
  stage: string;
  name: string;
  loaded: boolean;
  running: boolean;
  lastExitStatus: number | null;
}

/** 解析 `launchctl list <label>` 的输出（plist 风格文本） */
export function parseLaunchctl(out: string) {
  const num = (key: string) => {
    const m = out.match(new RegExp(`"${key}"\\s*=\\s*(-?\\d+);`));
    return m ? Number(m[1]) : null;
  };
  return { pid: num('PID'), lastExitStatus: num('LastExitStatus') };
}

export async function readJobs(exec: (label: string) => Promise<string> = defaultExec): Promise<JobState[]> {
  return Promise.all(
    ARCHIVE_JOBS.map(async (job) => {
      try {
        const { pid, lastExitStatus } = parseLaunchctl(await exec(job.label));
        return { ...job, loaded: true, running: pid !== null, lastExitStatus };
      } catch {
        return { ...job, loaded: false, running: false, lastExitStatus: null };
      }
    }),
  );
}

async function defaultExec(label: string) {
  return (await run('launchctl', ['list', label], { timeout: 5000 })).stdout;
}

export interface SyncState {
  logUpdatedAt: string | null;
  sources: { domain: string; channel: string; sourceFiles: number; published: number; downloaded: number }[];
}

/** sync.py 每轮对每个来源打一行 JSON；从日志尾部倒着取每个来源最近的一行 */
export function parseSyncLog(text: string): SyncState['sources'] {
  const seen = new Map<string, SyncState['sources'][number]>();
  const lines = text.trimEnd().split('\n').slice(-200).reverse();
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const j = JSON.parse(line);
      if (!j.domain) continue;
      const channel = j.channel ?? 'feishu';
      const key = `${j.domain}/${channel}`;
      if (!seen.has(key))
        seen.set(key, {
          domain: j.domain,
          channel,
          sourceFiles: Number(j.source_files ?? 0),
          published: Number(j.published ?? 0),
          downloaded: Number(j.downloaded_objects ?? 0),
        });
    } catch {
      /* 非 JSON 行跳过 */
    }
  }
  return [...seen.values()].sort((a, b) => (a.domain + a.channel).localeCompare(b.domain + b.channel));
}

export const DEFAULT_SYNC_LOG = path.join(homedir(), 'Library/Application Support/content-pipeline/feishu-archive/logs/sync.log');

export async function readSync(logPath = DEFAULT_SYNC_LOG): Promise<SyncState> {
  try {
    const [text, info] = await Promise.all([readFile(logPath, 'utf8'), stat(logPath)]);
    return { logUpdatedAt: info.mtime.toISOString(), sources: parseSyncLog(text.slice(-64_000)) };
  } catch {
    return { logUpdatedAt: null, sources: [] };
  }
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export async function readArchiveDb(db: PoolClient, settings: ArchiveSettings) {
  const records = (
    await db.query(`
      SELECT source_domain AS domain,
        count(*)::int AS total,
        count(*) FILTER (WHERE extraction_status = 'success')::int AS extracted,
        count(*) FILTER (WHERE extraction_status <> 'success')::int AS "extractFailed",
        count(*) FILTER (WHERE first_seen_at > now() - interval '24 hours')::int AS "new24h",
        count(*) FILTER (WHERE first_seen_at > now() - interval '7 days')::int AS "new7d",
        count(*) FILTER (WHERE document_enrichment IS NOT NULL)::int AS enriched,
        count(*) FILTER (WHERE document_enrichment IS NULL AND extraction_status = 'success' AND coalesce(body_full, '') <> '')::int AS "enrichBacklog",
        max(first_seen_at) AS "latestSeen",
        max(document_enriched_at) AS "latestEnriched"
      FROM archive_raw_records GROUP BY source_domain ORDER BY source_domain`)
  ).rows.map((r) => ({ ...r, latestSeen: iso(r.latestSeen), latestEnriched: iso(r.latestEnriched) }));

  const runs = (
    await db.query(`
      SELECT DISTINCT ON (mode) mode, status, started_at, completed_at, scanned_count, inserted_count, extracted_count, failed_count, message
      FROM archive_ingest_runs WHERE mode IN ('local', 'enrich') ORDER BY mode, started_at DESC`)
  ).rows.map((r) => {
    let errors: unknown[] = [];
    try {
      errors = (JSON.parse(r.message ?? '{}').errors ?? []).slice(0, 5);
    } catch {
      /* 旧记录的 message 不是 JSON */
    }
    return {
      mode: r.mode as 'local' | 'enrich',
      status: r.status,
      startedAt: iso(r.started_at),
      completedAt: iso(r.completed_at),
      scanned: r.scanned_count,
      inserted: r.inserted_count,
      extracted: r.extracted_count,
      failed: r.failed_count,
      errors,
    };
  });
  const failures24h = (
    await db.query<{ mode: string; n: number }>(`
      SELECT mode, count(*)::int AS n FROM archive_ingest_runs
      WHERE mode IN ('local', 'enrich') AND started_at > now() - interval '24 hours' AND (status <> 'success' OR failed_count > 0)
      GROUP BY mode`)
  ).rows;

  // 发布：每个目的工作区最近一次 archive_import（表有 RLS，逐个工作区设上下文读）
  const publish = [];
  for (const [domain, slug] of configuredArchiveTargets(settings)) {
    const ws = (await db.query<{ id: string }>('SELECT id FROM workspaces WHERE slug = $1', [slug])).rows[0];
    if (!ws) {
      publish.push({ domain, workspace: slug, workspaceExists: false, lastRun: null, unpublished: null, pendingRefresh: null });
      continue;
    }
    await db.query("SELECT set_config('app.workspace_id', $1, true)", [ws.id]);
    const last = (
      await db.query(
        `SELECT status, started_at, finished_at, counts FROM content_pipeline_runs
         WHERE workspace_id = $1 AND task = 'archive_import' ORDER BY started_at DESC LIMIT 1`,
        [ws.id],
      )
    ).rows[0];
    const pending = (
      await db.query<{ unpublished: number; pending_refresh: number }>(
        `SELECT
           count(*) FILTER (WHERE i.raw_id IS NULL AND NOT (r.sha256 = ANY($3)))::int AS unpublished,
           count(*) FILTER (WHERE i.raw_id IS NOT NULL AND i.source_updated_at < r.updated_at)::int AS pending_refresh
         FROM archive_raw_records r
         LEFT JOIN content_archive_imports i ON i.workspace_id = $1 AND i.raw_id = r.id
         WHERE (r.source_domain = $2 OR ($2='public-affairs' AND EXISTS (SELECT 1 FROM archive_raw_record_paths p WHERE p.raw_record_id=r.id AND p.source_domain=$2))) AND r.extraction_status = 'success'`,
        [ws.id, domain, settings.holds.map((h) => h.sha256)],
      )
    ).rows[0];
    publish.push({
      domain,
      workspace: slug,
      workspaceExists: true,
      lastRun: last
        ? { status: last.status, startedAt: iso(last.started_at), finishedAt: iso(last.finished_at), counts: last.counts }
        : null,
      unpublished: pending.unpublished,
      pendingRefresh: pending.pending_refresh,
    });
  }
  return { records, runs, failures24h, publish };
}

export type ArchiveDbState = Awaited<ReturnType<typeof readArchiveDb>>;
export interface Alert {
  level: 'error' | 'warn';
  stage: 'sync' | 'ingest' | 'publish' | 'enrich';
  message: string;
}

const minutesSince = (isoTime: string | null, now: Date) =>
  isoTime ? (now.getTime() - new Date(isoTime).getTime()) / 60_000 : Infinity;

/** 告警口径：时间阈值留出两轮余量；未发布数不含人工暂缓，但含与会议重复的自动暂缓，所以只在超过阈值时提醒 */
export function archiveAlerts(
  input: { sync: SyncState; jobs: JobState[]; db: ArchiveDbState; settings: ArchiveSettings },
  now = new Date(),
): Alert[] {
  const alerts: Alert[] = [];
  const { sync, jobs, db, settings } = input;
  for (const job of jobs) {
    if (!job.loaded) alerts.push({ level: 'error', stage: job.stage as Alert['stage'], message: `定时任务未加载：${job.name}` });
    else if (job.lastExitStatus) alerts.push({ level: 'error', stage: job.stage as Alert['stage'], message: `${job.name}上次退出码 ${job.lastExitStatus}` });
  }
  if (minutesSince(sync.logUpdatedAt, now) > 45) alerts.push({ level: 'error', stage: 'sync', message: '原件同步超过 45 分钟没有运行' });
  const local = db.runs.find((r) => r.mode === 'local');
  if (minutesSince(local?.startedAt ?? null, now) > settings.ingestIntervalMinutes * 2 + 15)
    alerts.push({ level: 'error', stage: 'ingest', message: `本机抽取超过 ${settings.ingestIntervalMinutes * 2 + 15} 分钟没有运行` });
  if (local?.failed) alerts.push({ level: 'warn', stage: 'ingest', message: `最近一次抽取有 ${local.failed} 份失败（多为纯图片 PDF）` });
  if (settings.autoPublish.enabled) {
    for (const p of db.publish) {
      if (!p.workspaceExists) alerts.push({ level: 'error', stage: 'publish', message: `目的工作区不存在：${p.workspace}` });
      else if (minutesSince(p.lastRun?.startedAt ?? null, now) > 75)
        alerts.push({ level: 'error', stage: 'publish', message: `${p.domain} 超过 75 分钟没有自动发布` });
      else if (p.lastRun && p.lastRun.status !== 'succeeded')
        alerts.push({ level: 'error', stage: 'publish', message: `${p.domain} 最近一次发布状态 ${p.lastRun.status}` });
    }
  } else alerts.push({ level: 'warn', stage: 'publish', message: '自动发布已关闭，新文档不会进知识库' });
  const enrich = db.runs.find((r) => r.mode === 'enrich');
  const backlog = db.records.reduce((n, r) => n + r.enrichBacklog, 0);
  if (settings.enrichment.enabled) {
    if (minutesSince(enrich?.startedAt ?? null, now) > 26 * 60)
      alerts.push({ level: 'warn', stage: 'enrich', message: '文档分析超过 26 小时没有运行（每日任务可能没跑）' });
    if (backlog > settings.enrichment.maxPerRun * 2)
      alerts.push({ level: 'warn', stage: 'enrich', message: `待分析 ${backlog} 份，超过两天的处理量` });
  }
  return alerts;
}
