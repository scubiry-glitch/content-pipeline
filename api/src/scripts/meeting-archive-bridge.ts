// Local mirror → workspace-specific meeting folders. No model calls; watcher submits analyses.
import { homedir } from 'node:os';
import path from 'node:path';
import { getClient, closePool } from '../db/connection.js';
import { auditMeetingOriginals, writeBridgeReceipt, type ExistingMeeting } from '../modules/meeting-notes/ingest/archiveBridge.js';

async function main() {
  const apply = process.argv.includes('--apply');
  const base = path.join(homedir(), 'Library/Application Support/content-pipeline/meeting-archive-bridge');
  const lock = await import('node:fs/promises');
  await lock.mkdir(base, { recursive: true, mode: 0o700 });
  // OS lock is supplied by the launchd wrapper, allowing safe recovery after termination.
  const client = await getClient();
  try {
    await client.query('BEGIN READ ONLY');
    const raw = (await client.query("SELECT sha256,body_full FROM archive_raw_records WHERE extraction_status='success'")).rows;
    const extracted = new Map<string, string>(raw.map(r => [r.sha256, r.body_full]));
    const entries = [];
    const mappings = [['98wiki', 'default', '会议档案'], ['99wiki', '99wiki', '99wiki/会议档案']];
    const extra = (await client.query("SELECT slug FROM workspaces WHERE settings#>>'{archivePipeline,domain}'='public-affairs'")).rows;
    if (extra.length > 1) throw new Error('Archive source has multiple workspace mappings');
    if (extra[0]) mappings.push(['public-affairs', extra[0].slug, 'public-affairs/会议档案']);
    for (const [domain, slug, folder] of mappings) {
      const ws = (await client.query('SELECT id FROM workspaces WHERE slug=$1', [slug])).rows[0];
      if (!ws) throw new Error('Missing target workspace');
      const meetings = (await client.query(`SELECT a.id,a.title,v.meeting_date AS "meetingDate",a.content,a.metadata->>'sha256' AS sha256,coalesce(a.metadata->>'filename',a.metadata->>'source_filename') AS filename FROM assets a
        JOIN v_mn_meeting v ON v.id::text=a.id WHERE a.workspace_id=$1 AND a.is_deleted IS NOT TRUE`, [ws.id])).rows as ExistingMeeting[];
      entries.push(...await auditMeetingOriginals({ domain, root: path.join(homedir(), 'Archives/content-pipeline', domain, 'feishu'), target: path.join(homedir(), 'feishu-workspace/Weekly', folder), meetings, extracted,
        extractor: path.join(homedir(), 'Library/Application Support/content-pipeline/meeting-archive-watch/extract-text'), apply }));
    }
    const counts: Record<string, Record<string, number>> = Object.fromEntries(mappings.map(([domain]) => [domain, {}]));
    for (const e of entries) { counts[e.domain] ??= {}; counts[e.domain][e.state] = (counts[e.domain][e.state] ?? 0) + 1; }
    await writeBridgeReceipt(path.join(base, apply ? 'last-run.json' : 'preview.json'), { at: new Date().toISOString(), apply, counts, entries });
    console.log(JSON.stringify({ apply, counts }));
  } finally { await client.query('ROLLBACK');client.release();await closePool(); }

}
main().catch((e) => { console.error("会议原件转存失败", e.message);process.exitCode=1; });
