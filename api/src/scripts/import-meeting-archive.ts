// 会议档案归档 → 会议纪要应用 逐份导入脚本
//
// 用法:
//   npx tsx src/scripts/import-meeting-archive.ts <file1> [file2 ...]   # 仅导入
//   加 --run-staged  导入后对每场会议入队 staged 分析 run
//   加 --source <id> 指定采集渠道 id（缺省取第一个 kind=manual 的 source）
//
// 行为:
//   1. 读取文件文本（.md/.txt 直接读；.docx 走 API upload 端点）
//   2. POST /api/v1/quality/meeting-note-sources/:id/ingest-text 导入（SHA256 去重）
//   3. 按文件名日期 (YYYYMMDD) 回写 assets.metadata.occurred_at，供 Stage 2 时序对齐
//
// Run: cd api && npx tsx src/scripts/import-meeting-archive.ts "../..具体路径"

import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import dotenv from 'dotenv';

// 脚本独立于 server 进程运行，需要自行加载 api/.env
for (const p of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../.env')]) {
  dotenv.config({ path: p, quiet: true });
}
import { ensureDbPoolConnected, query } from '../db/connection.js';

const API = process.env.API_BASE ?? 'http://localhost:3000';
const API_KEY = process.env.ADMIN_API_KEY ?? 'dev-api-key';

const args = process.argv.slice(2);
const runStaged = args.includes('--run-staged');
const sourceFlagIdx = args.indexOf('--source');
const sourceOverride = sourceFlagIdx >= 0 ? args[sourceFlagIdx + 1] : null;
const files = args.filter((a, i) =>
  !a.startsWith('--') && (sourceFlagIdx < 0 || i !== sourceFlagIdx + 1),
);

function hdr() {
  return { 'X-API-Key': API_KEY, 'Content-Type': 'application/json' };
}

async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: hdr(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return json as T;
}

/** 文件名前导日期 YYYYMMDD → ISO 日期；无则 null */
function dateFromName(name: string): string | null {
  const m = name.match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

async function resolveSourceId(): Promise<string> {
  if (sourceOverride) return sourceOverride;
  const { items } = await api<{ items: any[] }>('GET', '/quality/meeting-note-sources?kind=manual&active=true');
  if (items.length === 0) throw new Error('no manual source; create one first');
  return items[0].id;
}

async function importOne(sourceId: string, filePath: string): Promise<{ meetingId: string; dup: boolean }> {
  const name = basename(filePath);
  const title = name.replace(/\.(md|txt)$/i, '');
  const content = readFileSync(filePath, 'utf-8');
  if (!content.trim()) throw new Error('empty file');

  const r = await api<any>('POST', `/quality/meeting-note-sources/${sourceId}/ingest-text`, { title, content });
  const assetIds: string[] = r.assetIds ?? [];
  const dup = (r.duplicates ?? 0) > 0 && assetIds.length === 0;
  const meetingId = assetIds[0] ?? '';
  console.log(`  ↳ import ${r.status ?? '?'} imported=${r.itemsImported} dup=${r.duplicates} → meeting=${meetingId || '(dup)'}`);
  return { meetingId, dup };
}

/** 回写 occurred_at（文件名日期），仅当为空时写入 */
async function setOccurredAt(meetingId: string, name: string): Promise<void> {
  const d = dateFromName(name);
  if (!d) return;
  await query(
    `UPDATE assets
        SET metadata = jsonb_set(COALESCE(metadata,'{}'::jsonb), '{occurred_at}', to_jsonb($2::text), true),
            updated_at = NOW()
      WHERE id::text = $1
        AND (metadata->>'occurred_at') IS NULL`,
    [meetingId, d],
  );
}

/** 入队 staged 分析 run（scope=单场会议, axis=all） */
async function enqueueStaged(meetingId: string): Promise<string | undefined> {
  const r = await api<{ runId?: string }>('POST', '/meeting-notes/runs', {
    scope: { kind: 'meeting', id: meetingId },
    axis: 'all',
    mode: 'staged',
    triggeredBy: 'archive-import',
  });
  return r.runId;
}

async function main() {
  if (files.length === 0) {
    console.error('usage: npx tsx src/scripts/import-meeting-archive.ts <file...> [--run-staged] [--source <id>]');
    process.exit(1);
  }
  // 库表已由 API 启动迁移建好，这里只连池不跑 DDL
  await ensureDbPoolConnected();
  const sourceId = await resolveSourceId();
  console.log(`[import] source=${sourceId}, files=${files.length}, runStaged=${runStaged}`);

  const results: Array<{ file: string; meetingId: string; runId?: string }> = [];
  for (const f of files) {
    try {
      statSync(f); // 存在性检查
      console.log(`[import] ${basename(f)}`);
      const { meetingId, dup } = await importOne(sourceId, f);
      if (!dup && meetingId) {
        await setOccurredAt(meetingId, basename(f));
        let runId: string | undefined;
        if (runStaged) {
          runId = await enqueueStaged(meetingId);
          console.log(`  ↳ staged run: ${runId}`);
        }
        results.push({ file: f, meetingId, runId });
      } else {
        console.log('  ↳ skip (duplicate content)');
      }
    } catch (err) {
      console.error(`  ✗ ${basename(f)}: ${(err as Error).message}`);
    }
  }

  console.log('\n[import] summary:');
  for (const r of results) {
    console.log(`  ${r.meetingId}  ${r.runId ?? '-'}  ${basename(r.file)}`);
  }
  // 供上层脚本解析
  console.log('JSON:' + JSON.stringify(results));
  process.exit(0);
}

main();
