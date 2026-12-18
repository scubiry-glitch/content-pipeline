import { beijing, createDispatch, type Dispatch } from '../../../kernel/operations/dispatch.js';
import { startMomentCardArtBackfill, type MomentArtTx } from './cardArt.js';
import { artApproved, generateMomentArt, momentKinds } from './art.js';
import { startRemoteInfographicWorker } from '../infographics/remoteWorker.js';
import type { ContentCompute } from '../remotePrompts.js';
import { enrichNext, enrichmentAuthorized, exchangeEnrichmentWriter } from '../sources/archive/publicDispatch.js';
import { createMomentWriter } from './claude.js';
import { draftMoment } from './draft.js';
import { displayedMomentQuotes, momentQuoteKey, saveMoment } from './repository.js';
import { loadMomentSources } from './sources.js';
import type { MomentDb, MomentDraft, MomentSource } from './types.js';

export type MomentTransaction = <T>(workspaceId: string, fn: (db: MomentDb) => Promise<T>) => Promise<T>;
type WorkerOptions = {
  query: MomentDb['query'];
  withWorkspaceTx: MomentTransaction;
  env: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  keepAlive?: boolean;
  dispatch?: Dispatch;
};

export function runMomentBatch(
  tx: MomentTransaction,
  workspaceId: string,
  publicDocumentsOnly = false,
  meetingsOnly = false,
  remote?: (db:MomentDb, sources:MomentSource[])=>Promise<(MomentDraft|null)[]>,
) {
  return tx(workspaceId, async (db) => {
    const {
      rows: [row],
    } = await db.query(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('source-moments:' || $1, 0)) AS locked",
      [workspaceId],
    );
    if (!row?.locked) return 0;
    const sources = await loadMomentSources(
      db,
      workspaceId,
      publicDocumentsOnly ? 64 : 8,
      publicDocumentsOnly,
      meetingsOnly,
    );
    if (remote && (!publicDocumentsOnly || meetingsOnly)) throw Error('public-only');
    const drafts = remote ? await remote(db,sources) : undefined;
    let selected = 0;
    // The same sentence copied into several documents yields one card, whether they arrive in one round
    // or several, whatever their PDF glyphs or spacing. A holder that stops being displayed frees the sentence.
    const taken = new Set((await displayedMomentQuotes(db, workspaceId)).map(momentQuoteKey));
    for (const [i,source] of sources.entries()) {
      const found = drafts ? drafts[i] : draftMoment(source.passages);
      const key = found ? momentQuoteKey(found.quote) : null;
      const draft = found && key && !taken.has(key) ? found : null;
      if (draft && key) taken.add(key);
      await saveMoment(db, workspaceId, source, draft);
      if (draft) selected++;
    }
    return selected;
  });
}

// Only the API host migrates. Beijing never loads meeting transcripts or non-public documents.
export function startMomentWorker(options: WorkerOptions) {
  return startWorker(options);
}

// A Mini process owns the SQL transactions for Beijing. It never selects excerpts or writes letters.
export function startContentExchangeWorker(options: WorkerOptions & {
  dispatch: Dispatch;
  remoteCompute: ContentCompute;
  online?: () => boolean;
}) {
  if (options.env.WORKER_ID !== beijing || !options.remoteCompute || !options.dispatch) {
    throw Error('invalid content exchange worker');
  }
  return startWorker(options, options.remoteCompute, options.online);
}

function startWorker(options: WorkerOptions, remoteCompute?: ContentCompute, online?: () => boolean) {
  const { query, withWorkspaceTx: tx, env, log = console.log } = options;
  const minutes = Number(env.MOMENTS_INTERVAL_MINUTES ?? 15);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440)
    throw Error('MOMENTS_INTERVAL_MINUTES 须为 1 到 1440');
  let active = true;
  const cloud = env.WORKER_ID === 'volcano-beijing';
  const writer = !remoteCompute && (env.MOMENTS_WRITING_APPROVAL || env.PUBLIC_ENRICH_APPROVAL)
    ? createMomentWriter(env) : null;
  const enrichment = remoteCompute ? exchangeEnrichmentWriter(env, remoteCompute) : writer;
  const own =
    options.keepAlive && cloud && !options.dispatch
      ? createDispatch({
          query,
          tx,
          worker: beijing,
          features: ['document'],
          log,
        })
      : undefined;
  const dispatch = options.dispatch ?? own;
  if (!remoteCompute) dispatch?.enable('document');
  let enriching: Promise<void> | undefined;
  let enrichmentTimer: ReturnType<typeof setInterval> | undefined;
  if (dispatch && (cloud || env.WORKER_ID === 'local-mac') && enrichmentAuthorized(env, enrichment)) {
    dispatch.enable('enrich');
    // Independent of the 15-minute letter cycle. Acquire a fresh dispatch lease per document.
    const poll = async () => {
      const { rows } = await query(`
        SELECT w.id::text AS id FROM workspaces w
        WHERE EXISTS (SELECT FROM content_archive_settings WHERE id=1 AND settings#>>'{enrichment,enabled}'='true')
          AND (row_security_active('dispatch_enrichment') OR EXISTS (
            SELECT FROM dispatch_enrichment q JOIN archive_raw_records r ON r.id=q.raw_id
            WHERE q.workspace_id=w.id AND q.completed IS NULL AND q.attempt<3 AND q.due<=now()
              AND r.document_enrichment IS NULL))
        ORDER BY w.id`);
      for (const { id } of rows) {
        if (!active || online?.() === false) break;
        try {
          await dispatch.run(id, 'enrich', async () => { await enrichNext(tx, id, enrichment, env); });
        } catch { log('[source-moments] 公开文档分析失败，按调度退避'); }
      }
    };
    enrichmentTimer = setInterval(() => {
      if (active && !enriching && online?.() !== false) enriching = poll()
        .catch(() => log('[source-moments] 公开文档队列读取失败'))
        .finally(() => { enriching = undefined; });
    }, 30000);
    enrichmentTimer.unref();
  }
  if (!cloud) dispatch?.enable('excerpt');
  const catalogEnabled = dispatch && artApproved(env, remoteCompute);
  if (catalogEnabled) dispatch.enable('art');
  const infographicWorker =
    (options.keepAlive || options.dispatch) &&
    cloud &&
    env.CONTENT_INFOGRAPHIC_WORKER_ENABLED !== 'false'
      ? startRemoteInfographicWorker({ query, withWorkspaceTx: tx, workerId: beijing, env, dispatch, log, remoteCompute, online })
      : undefined;
  // 一笺一画：本机有库、连不上 Bella，只负责排队和收图，出图交给能连 Bella 的节点。
  const cardArt =
    options.dispatch && !cloud && env.MOMENTS_CARD_ART_BACKFILL !== 'false'
      ? startMomentCardArtBackfill({ query, tx: tx as unknown as MomentArtTx, log })
      : undefined;
  let running: Promise<void> | undefined;
  let waiting = false;
  async function cycle() {
    if (online?.() === false || (remoteCompute && !catalogEnabled)) return;
    try {
      const {
        rows: [schema],
      } = await query(
        `SELECT to_regclass('cl_moments') IS NOT NULL AND to_regclass('cl_moment_art') IS NOT NULL AS ready,
          EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('cl_moments')
            AND attname='writing_lease' AND NOT attisdropped) AS writing`,
      );
      if (!schema?.ready) {
        if (!waiting) log('[source-moments] 等待时刻表就绪');
        waiting = true;
        return;
      }
      if (waiting) log('[source-moments] 时刻表已就绪');
      waiting = false;
      const writing = writer && schema.writing ? await import('./writing.js') : null;
      if (!remoteCompute && env.MOMENTS_WRITING_APPROVAL && (!writing || !writing.writingApproved(env, writer))) {
        log('[source-moments] 写作配置或表未就绪，保留本地短笺');
      }
      if (dispatch && !(await dispatch.available())) {
        log('[source-moments] 等待统一调度表就绪');
        return;
      }
      if (dispatch && writer && writing?.writingApproved(env, writer)) dispatch.enable('writing');
      const { rows } = await query('SELECT id::text FROM workspaces ORDER BY id');
      for (const { id } of rows) {
        if (!active || online?.() === false) break;
        const select = async (documents: boolean, meetings = false) => {
          const selected = await runMomentBatch(tx, id, documents, meetings);
          if (selected) log('[source-moments] 本轮选出 ' + selected + ' 张小笺');
        };
        const runStep = async (step: string, fn: () => Promise<unknown>) => {
          try {
            await fn();
          } catch (error) {
            // 只记步骤与机器可读的错误码。PG 错误码为 5 位数字/大写字母；自定错误码为 ASCII 标识符。原始信息可能带材料，不入日志。
            const raw = (error as { code?: unknown; message?: unknown } | null)?.code
              ?? (error as { message?: unknown } | null)?.message;
            const code = typeof raw === 'string' && /^(?:[0-9A-Z]{5}|moments-[a-z-]+)$/u.test(raw) ? raw : 'unknown';
            log(`[source-moments] 单个工作区处理失败，下轮重试（${step} ${code}）`);
          }
        };
        if (dispatch && !remoteCompute) {
          if (!cloud) await runStep('excerpt', () => dispatch.run(id, 'excerpt', () => select(false, true)));
          await runStep('document', () => dispatch.run(id, 'document', () => select(true)));
        } else if (!remoteCompute) {
          await runStep('document', () => select(cloud));
        }
        const write = async () => {
          if (writer && writing?.writingApproved(env, writer)) {
            let written = 0;
            let writeErrored = false;
            for (let n = 0; active && n < 8; n++) {
              const state = await writing.writeNextMoment(
                tx,
                id,
                writer,
                env,
                dispatch ? { fastRetrySeconds: 15, onError: () => { writeErrored = true; } } : undefined,
              );
              if (state === 'idle' || state === 'disabled') break;
              if (state === 'written') written++;
              if (state !== 'local') log('[source-moments] GLM ' + state);
              if (state === 'retry') break;
            }
            if (dispatch && writeErrored && written === 0) {
              throw Error('moments-writing-failed');
            }
          }
        };
        if (!remoteCompute) await runStep('writing', () => (dispatch ? dispatch.run(id, 'writing', write) : write()));
        const art = async () => {
          // Order and artwork are independent of the private text, including its classification.
          const hasCards = await tx(
            id,
            async (db) =>
              (
                await db.query(
                  cloud
                    ? `SELECT 1 FROM cl_moments c JOIN assets a ON a.workspace_id=c.workspace_id AND a.id=c.source_id
                 WHERE c.workspace_id=$1 AND c.kind IS NOT NULL AND a.confidentiality='public'
                   AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE LIMIT 1`
                    : 'SELECT 1 FROM cl_moments WHERE workspace_id=$1 AND kind IS NOT NULL LIMIT 1',
                  [id],
                )
              ).rows.length > 0,
          );
          if (!hasCards) return;
          let artSucceeded = 0;
          let artFailed = 0;
          for (const kind of momentKinds) {
            if (!active || online?.() === false) break;
            try {
              const state = await generateMomentArt(
                tx,
                id,
                kind,
                env,
                dispatch ? { failoverDelaySeconds: 15, remoteCompute } : undefined,
              );
              if (state === 'disabled') {
                log('[source-moments] 缺少有效画意确认或 Bella 凭据，本轮只做文字小笺');
                break;
              }
              if (state === 'ready') artSucceeded++;
              if (state === 'blocked' || state === 'ready') log('[source-moments] ' + kind + ' ' + state);
            } catch {
              artFailed++;
              log('[source-moments] ' + kind + ' 配图失败，已保留文字和重试记录');
            }
          }
          if (dispatch && artFailed > 0 && artSucceeded === 0) {
            throw Error('moments-art-failed');
          }
        };
        await runStep('art', () => (dispatch ? dispatch.run(id, 'art', art) : art()));
      }
    } catch {
      log('[source-moments] 无法读取调度状态，下轮重试');
    }
  }
  function tick() {
    if (!active) return Promise.resolve();
    return (running ??= cycle().finally(() => {
      running = undefined;
    }));
  }
  const timer = setInterval(() => void tick(), minutes * 60_000);
  if (!options.keepAlive) timer.unref();
  void tick();
  // 重启后旧实例的心跳在 90 秒内仍有效，新实例这段时间领不到任务；补跑一轮，免得等满整个间隔。
  const warmup = dispatch && minutes > 2 ? setTimeout(() => void tick(), 100_000) : undefined;
  if (warmup && !options.keepAlive) warmup.unref();
  return {
    async stop() {
      active = false;
      clearInterval(timer);
      if (enrichmentTimer) clearInterval(enrichmentTimer);
      await enriching;
      if (warmup) clearTimeout(warmup);
      await running;
      await infographicWorker?.stop();
      await cardArt?.stop();
      await own?.stop();
    },
    runNow: tick,
  };
}
