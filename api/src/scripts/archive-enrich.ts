// ADR-006 P6.4：本机文档分析（照搬 vm46 archive-document-enrich.mjs），每日由 T3 调度线程触发。
// 用法：
//   npx tsx src/scripts/archive-enrich.ts [--limit N]                 预演：分析但不写库，输出结果
//   npx tsx src/scripts/archive-enrich.ts --doc <document_id> ...      预演指定文档（可对照 vm46 已有分析）
//   npx tsx src/scripts/archive-enrich.ts --apply [--limit N]          写回 document_enrichment
//   npx tsx src/scripts/archive-enrich.ts --apply --scheduled          按设置：分析关闭就跳过，份数取 maxPerRun
// 并发 --concurrency（默认 5）。
// 模型：ARCHIVE_ENRICH_MODEL（默认 glm-5.3-flash，走智谱原生端点），失败再走 content_library 路由。
import 'dotenv/config';
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { closePool, getClient } from '../db/connection.js';
import { getLLMRouter, initLLMRouter } from '../providers/index.js';
import { runEnrichment, type EnrichCall } from '../modules/content-library/sources/archive/enrich.js';
import { queuePublic, enrichmentReport, summarizeEnrichment } from '../modules/content-library/sources/archive/publicDispatch.js';
import { withWorkspaceTx } from '../kernel/workspace/index.js';
import { readArchiveSettings } from '../modules/content-library/sources/archive/settings.js';

function initRouter() {
  const claudeApiKey = process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN?.trim();
  initLLMRouter({
    kimiApiKey: process.env.KIMI_API_KEY || (claudeApiKey?.startsWith('sk-kimi') ? claudeApiKey : undefined),
    claudeApiKey: claudeApiKey?.startsWith('sk-kimi') ? undefined : claudeApiKey,
    openaiApiKey: process.env.OPENAI_API_KEY,
  });
}

/** 路由只收单轮输入：修复轮把上次输出和修复要求拼进同一段提示 */
function channel(name: string, params: { provider?: string; model?: string }): { name: string; call: EnrichCall } {
  return {
    name,
    call: async (system, messages) => {
      const prompt =
        messages.length === 1
          ? messages[0].content
          : messages.map((m) => (m.role === 'assistant' ? `【你上次的输出】\n${m.content}` : m.content)).join('\n\n');
      const res = await getLLMRouter().generate(prompt, 'content_library', {
        systemPrompt: system,
        maxTokens: 8000,
        allowFallback: false,
        ...params,
      });
      return res.content;
    },
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean' },
      status: { type: 'boolean' },
      scheduled: { type: 'boolean' },
      limit: { type: 'string' },
      doc: { type: 'string', multiple: true },
      out: { type: 'string' },
      concurrency: { type: 'string' },
    },
  });
  if (values.apply && values.doc?.length) throw new Error('--doc 只用于预演，不会覆盖已有分析');
  const db = await getClient();
  try {
    const report = async (queued: number) => {
      const snapshots = [];
      for (const {id} of (await db.query('SELECT id::text FROM workspaces ORDER BY id')).rows) {
        snapshots.push(await withWorkspaceTx(id, client => enrichmentReport(client,id)));
      }
      const summary = summarizeEnrichment(snapshots);
      console.log(JSON.stringify({status: summary.alerts.length ? 'warning' : values.status ? 'status' : 'queued',
        queued, route:'published-public-document', ...summary}));
    };
    if (values.status) return await report(0);
    let limit = values.limit === undefined ? 2 : Number(values.limit);
    if (values.scheduled) {
      const { settings } = await readArchiveSettings(db);
      if (!settings.enrichment.enabled) {
        console.log(JSON.stringify({ status: 'skipped', reason: 'enrichment disabled' }));
        return;
      }
      if (values.limit === undefined) limit = settings.enrichment.maxPerRun;
    }
    if (!Number.isInteger(limit) || limit <= 0) throw new Error('--limit 须为正整数');
    // 同一时刻只跑一份
    const locked = (await db.query("SELECT pg_try_advisory_lock(hashtext('archive-enrich')) AS ok")).rows[0].ok;
    if (!locked) {
      console.log(JSON.stringify({ status: 'skipped', reason: 'already_running' }));
      return;
    }
    if (values.scheduled && values.apply) {
      if (!(await db.query("SELECT to_regclass('dispatch_enrichment') AS tasks")).rows[0]?.tasks) throw Error('公开文档调度表不可用');
      let queued=0;
      for (const {id} of (await db.query('SELECT id::text FROM workspaces ORDER BY id')).rows) {
        if(queued>=limit) break;
        queued+=await withWorkspaceTx(id, client=>queuePublic(client,id,limit-queued));
      }
      await report(queued);
      return;
    }
    initRouter();
    const model = process.env.ARCHIVE_ENRICH_MODEL?.trim() || 'glm-5.3-flash';
    const channels = [channel(`zhipu:${model}`, { provider: 'zhipu', model }), channel('content_library 路由', {})];
    const startedAt = new Date();
    const stats = await runEnrichment(db, channels, { limit, apply: !!values.apply, documentIds: values.doc, concurrency: Number(values.concurrency ?? 5) });
    if (values.apply)
      await db.query(
        `INSERT INTO archive_ingest_runs (started_at, completed_at, mode, status, scanned_count, extracted_count, failed_count, message)
         VALUES ($1, now(), 'enrich', $2, $3, $4, $5, $6)`,
        [startedAt, stats.failed && !stats.ok ? 'failed' : 'success', stats.selected, stats.ok, stats.failed,
          JSON.stringify({ host: 'mac-mini', model, channels: stats.channels, errors: stats.errors.slice(0, 20) })],
      );
    if (values.out) await writeFile(values.out, JSON.stringify(stats, null, 2) + '\n', { mode: 0o600 });
    const { previews: _p, ...summary } = stats;
    console.log(JSON.stringify({ apply: !!values.apply, model, ...summary }, null, 2));
  } finally {
    await db.query("SELECT pg_advisory_unlock(hashtext('archive-enrich'))").catch(() => {});
    db.release();
    await closePool();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
