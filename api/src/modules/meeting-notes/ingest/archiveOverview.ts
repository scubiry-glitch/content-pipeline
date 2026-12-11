import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildViewMeta } from '../../../kernel/contracts/index.js';

const exec = promisify(execFile);
const root = path.join(homedir(), 'feishu-workspace/Weekly/会议档案');
const stateDir = path.join(homedir(), 'Library/Application Support/content-pipeline/meeting-archive-watch');
export type LocalArchiveState = { available: false; error: string } | {
  available: true; files: number; pending: number; retrying: number;
  baseline: number; accepted: number; reused: number; meetingIds: string[]; updatedAt: string | null;
};

// Fixed paths, read-only connection. Never return filenames, raw text or logs.
const probe = `
import sqlite3,json,sys,datetime
from pathlib import Path
p=Path(sys.argv[1])/'watch.sqlite3'
c=sqlite3.connect(p.as_uri()+'?mode=ro',uri=True,timeout=2)
c.execute('PRAGMA query_only=ON')
config=c.execute('SELECT root FROM config').fetchone()
if not config or config[0]!=sys.argv[2]: raise ValueError('config mismatch')
f=c.execute('SELECT count(*),sum(case when done=0 then 1 else 0 end),sum(case when done=0 and attempts>0 then 1 else 0 end) FROM files').fetchone()
r=c.execute('SELECT sum(baseline),sum(case when baseline=0 and run_id is not null then 1 else 0 end),sum(case when baseline=0 and run_id is null then 1 else 0 end) FROM receipts').fetchone()
ids=[x[0] for x in c.execute('SELECT DISTINCT meeting_id FROM receipts WHERE meeting_id IS NOT NULL')]
print(json.dumps(dict(available=True,files=f[0],pending=f[1] or 0,retrying=f[2] or 0,baseline=r[0] or 0,accepted=r[1] or 0,reused=r[2] or 0,meetingIds=ids,updatedAt=datetime.datetime.fromtimestamp(p.stat().st_mtime,datetime.timezone.utc).isoformat())))
c.close()
`;

export async function readLocalArchive(slug = 'default'): Promise<LocalArchiveState> {
  try {
    const { stdout } = await exec('/usr/bin/python3', ['-c', probe, slug === '99wiki' ? stateDir + '-99wiki' : stateDir, slug === '99wiki' ? path.join(homedir(), 'feishu-workspace/Weekly/99wiki/会议档案') : root], { timeout: 8000, maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout) as LocalArchiveState;
  } catch {
    return { available: false, error: '无法读取本机监听清单，请检查目录、初始化状态和读取权限。' };
  }
}

export async function readArchiveWatcher(slug = 'default') {
  try {
    const { stdout } = await exec('launchctl', ['list', 'com.contentpipeline.meeting-archive-watch' + (slug === '99wiki' ? '-99wiki' : '')], { timeout: 5000 });
    const exit = stdout.match(/"LastExitStatus"\s*=\s*(-?\d+);/);
    return { loaded: true, running: /"PID"\s*=/.test(stdout), lastExitStatus: exit ? Number(exit[1]) : null };
  } catch {
    return { loaded: false, running: false, lastExitStatus: null };
  }
}

interface MeetingRow { id: string; title: string; state: string | null; finishedAt: string | null }
interface Queryable { query(sql: string, values: unknown[]): Promise<{ rows: MeetingRow[] }> }

export async function buildArchiveOverview(db: Queryable, workspaceId: string, local: LocalArchiveState, slug = 'default') {
  let meetings: MeetingRow[] = [];
  if (local.available && local.meetingIds.length) {
    meetings = (await db.query(`
      SELECT a.id, a.title, r.state, r.finished_at AS "finishedAt"
      FROM assets a
      LEFT JOIN LATERAL (
        SELECT state, finished_at FROM mn_runs
        WHERE workspace_id = $1 AND scope_kind = 'meeting' AND scope_id::text = a.id AND axis = 'all'
        ORDER BY created_at DESC LIMIT 1
      ) r ON true
      WHERE a.workspace_id = $1 AND a.id = ANY($2::text[]) AND a.is_deleted IS NOT TRUE
      ORDER BY a.created_at DESC`, [workspaceId, local.meetingIds])).rows;
  }
  const counts = Object.fromEntries(['queued', 'running', 'succeeded', 'failed', 'cancelled'].map(state => [state, meetings.filter(m => m.state === state).length]));
  const safeLocal = local.available ? {
    available: local.available, files: local.files, pending: local.pending, retrying: local.retrying,
    baseline: local.baseline, accepted: local.accepted, reused: local.reused, updatedAt: local.updatedAt,
  } : local;
  return {
    generatedAt: new Date().toISOString(), workspaceId,
    bridge: { state: 'unconfigured', message: '尚未配置归档镜像到 Weekly／会议档案的自动转存。', upstreamUrl: '/kb/runs' },
    directory: slug === '99wiki' ? path.join(homedir(), 'feishu-workspace/Weekly/99wiki/会议档案') : root,
    upstream: { server: 'vm46', sourceDirectory: '/root/.openclaw/workspace/' + (slug === '99wiki' ? '99wiki' : '98wiki') + '/feishu/', mirrorDirectory: path.join(homedir(), 'Archives/content-pipeline', slug === '99wiki' ? '99wiki' : '98wiki', 'feishu') },
    intervalSeconds: 60, local: safeLocal,
    counts, trackedMeetings: meetings.length, meetings: meetings.slice(0, 20),
    meta: buildViewMeta([], { forceDegraded: true }),
  };
}

export async function readMeetingBridge(slug: string) {
  try {
    const file = path.join(homedir(), 'Library/Application Support/content-pipeline/meeting-archive-bridge/last-run.json');
    const receipt = JSON.parse(await readFile(file, 'utf8'));
    if (receipt.apply !== true) throw new Error('not applied');
    const counts: Record<string, number> = receipt.counts?.[slug === '99wiki' ? '99wiki' : '98wiki'] ?? {};
    return { state: counts.read_error ? 'partial' : 'configured', message: (counts.read_error ? '部分原件读取失败，请检查转存回执。最近运行 ' : '已接通原件转存。最近运行 ') + receipt.at, upstreamUrl: '/kb/runs', at: receipt.at, counts };
  } catch {
    return { state: 'unconfigured', message: '尚无自动转存成功回执，请检查原件转存任务。', upstreamUrl: '/kb/runs' };
  }
}
