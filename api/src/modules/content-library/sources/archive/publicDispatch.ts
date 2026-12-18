import { createHash } from 'node:crypto';
import { evaluateEgressGate } from '../../../../kernel/egress/index.js';
import type { MomentWriter } from '../../moments/claude.js';
import type { MomentTransaction } from '../../moments/worker.js';
import type { MomentDb } from '../../moments/types.js';
import { enrichPrompt, ENRICH_SYSTEM, extractEnrichment } from './enrich.js';
import { destinations, model, publicEnrichmentDigest, contentTaskId, type ContentCompute } from '../../remotePrompts.js';
export { publicEnrichmentDigest } from '../../remotePrompts.js';

type EnrichmentWriter = MomentWriter | { model: string; destination: string; remoteCompute: ContentCompute };

export function exchangeEnrichmentWriter(env: NodeJS.ProcessEnv, remoteCompute: ContentCompute): EnrichmentWriter {
  const base = env.ANTHROPIC_BASE_URL?.trim().replace(/\/+$/, '').replace(/:443(?=\/|$)/, '');
  const destination = base === 'https://bella-openapi.ke.com/api/anthropic' ? destinations[1] : destinations[0];
  return { model, destination, remoteCompute };
}

export function enrichmentAuthorized(env: NodeJS.ProcessEnv, writer: EnrichmentWriter | null): writer is EnrichmentWriter {
  return (
    !!writer &&
    writer.model === model &&
    destinations.includes(writer.destination) &&
    env.PUBLIC_ENRICH_APPROVAL === publicEnrichmentDigest &&
    !!env.PUBLIC_ENRICH_CONFIRMED_BY?.trim()
  );
}

// Only use the published asset, never return raw archive data to a worker.
const published = `content_archive_imports i
 JOIN archive_raw_records r ON r.id=i.raw_id AND r.sha256=i.file_sha256 AND r.text_sha256=i.text_sha256
 JOIN assets a ON a.workspace_id=i.workspace_id AND a.id=i.asset_id`;
const allowed = `i.workspace_id=$1 AND a.source_kind='document' AND a.confidentiality='public'
 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND coalesce(a.metadata->>'archived','false')<>'true'
 AND r.confidential IS FALSE AND r.extraction_status='success' AND r.document_enrichment IS NULL
 AND a.document_sha256=i.file_sha256 AND length(trim(a.content))>0
 AND NOT EXISTS (SELECT FROM v_mn_meeting m WHERE m.workspace_id=$1 AND m.id=a.id)`;
const revision = 'md5(jsonb_build_array(i.asset_id,i.text_sha256,a.title,a.content)::text)';

export async function queuePublic(db: MomentDb, ws: string, limit: number) {
  const r = await db.query(
    `INSERT INTO dispatch_enrichment AS q(workspace_id,raw_id,revision)
 SELECT $1,i.raw_id,${revision} FROM ${published} WHERE ${allowed}
 AND NOT EXISTS (SELECT FROM dispatch_enrichment e WHERE e.workspace_id=$1 AND e.raw_id=i.raw_id AND e.revision=${revision})
 ORDER BY r.first_seen_at,i.raw_id LIMIT $2
 ON CONFLICT(workspace_id,raw_id) DO UPDATE SET revision=excluded.revision,attempt=0,requested=now(),due=now(),completed=NULL
 WHERE q.workspace_id=$1 AND q.revision<>excluded.revision RETURNING raw_id`,
    [ws, limit],
  );
  return r.rows.length;
}

export async function enrichNext(tx: MomentTransaction, ws: string, writer: EnrichmentWriter, env: NodeJS.ProcessEnv) {
  if (!enrichmentAuthorized(env, writer)) return false;
  const job = await tx(ws, async (db) => {
    const {
      rows: [item],
    } = await db.query(
      `SELECT q.raw_id,q.revision,i.asset_id,a.title,left(a.content,12000) AS body
    FROM ${published} JOIN dispatch_enrichment q ON q.workspace_id=i.workspace_id AND q.raw_id=i.raw_id
    WHERE ${allowed} AND q.revision=${revision} AND q.attempt<3 AND q.completed IS NULL AND q.due<=now()
    ORDER BY q.requested,q.raw_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED`,
      [ws],
    );
    if (!item) return null;
    const prompt = enrichPrompt(item.title, item.body);
    const approval = await evaluateEgressGate(db, {
      workspaceId: ws,
      channel: 'document_enrichment',
      destination: writer.destination,
      items: [{ id: item.asset_id, confidentiality: 'public' }],
      humanConfirmed: true,
      confirmedBy: env.PUBLIC_ENRICH_CONFIRMED_BY,
      payloadSummary:
        'public-document:' + publicEnrichmentDigest + ':' + createHash('sha256').update(prompt).digest('hex'),
    });
    if (!approval.allowed || !approval.auditId) return null;
    const updated = await db.query(
      "UPDATE dispatch_enrichment SET attempt=attempt+1,due=now()+interval '15 minutes' WHERE workspace_id=$1 AND raw_id=$2 RETURNING attempt",
      [ws, item.raw_id],
    );
    return {
      id: item.raw_id,
      revision: item.revision,
      attempt: Number(updated.rows[0]?.attempt ?? 1),
      prompt,
    };
  });
  if (!job) return false;
  let result;
  try {
    const raw = 'remoteCompute' in writer
      ? await writer.remoteCompute('enrich', {
          workspaceId: ws, taskId: contentTaskId(ws, 'enrich', job.id, job.revision, job.attempt),
          digest: publicEnrichmentDigest, destination: writer.destination, prompt: job.prompt,
        })
      : await writer.write(ENRICH_SYSTEM, job.prompt);
    if (typeof raw !== 'string' || raw.length > 256 * 1024) throw Error('invalid enrichment result');
    result = extractEnrichment(raw);
  } catch (err) {
    if (job.attempt < 3) {
      await tx(ws, (db) =>
        db.query(
          "UPDATE dispatch_enrichment SET due=now()+interval '15 seconds' WHERE workspace_id=$1 AND raw_id=$2 AND revision=$3 AND attempt=$4 AND completed IS NULL",
          [ws, job.id, job.revision, job.attempt],
        ),
      );
    }
    if ('remoteCompute' in writer) throw Error('public-enrichment-failed');
    throw err;
  }
  return tx(ws, async (db) => {
    const saved = await db.query(
      `WITH eligible AS (SELECT r.id FROM ${published}
     JOIN dispatch_enrichment q ON q.workspace_id=i.workspace_id AND q.raw_id=i.raw_id
     WHERE ${allowed} AND i.raw_id=$2 AND ${revision}=$3
       AND q.revision=$3 AND q.attempt=$5 AND q.completed IS NULL AND q.due>now() FOR UPDATE OF q)
   UPDATE archive_raw_records SET document_enrichment=$4::jsonb,document_enriched_at=now(),updated_at=now()
   WHERE id IN (SELECT id FROM eligible) AND document_enrichment IS NULL RETURNING id`,
      [ws, job.id, job.revision, JSON.stringify(result), job.attempt],
    );
    if (!saved.rows.length) return false;
    await db.query(
      'UPDATE dispatch_enrichment SET completed=now() WHERE workspace_id=$1 AND raw_id=$2 AND revision=$3',
      [ws, job.id, job.revision],
    );
    return true;
  });
}

type Snapshot = { pending: number; overdue: number; failed: number; completed: number; workers: string[] };

export async function enrichmentReport(db: MomentDb, ws: string): Promise<Snapshot> {
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE q.attempt<3 OR q.due>now())::int AS pending,
       count(*) FILTER (WHERE q.attempt<3 AND q.due<=now() AND q.requested<now()-interval '30 minutes')::int AS overdue,
       count(*) FILTER (WHERE q.attempt>=3 AND q.due<=now())::int AS failed,
       (SELECT count(*)::int FROM dispatch_enrichment d JOIN archive_raw_records raw ON raw.id=d.raw_id
        WHERE d.workspace_id=$1 AND d.completed>=now()-interval '24 hours'
          AND raw.document_enrichment IS NOT NULL) AS completed,
       ARRAY(SELECT w.worker FROM dispatch_workers w WHERE w.workspace_id=$1
         AND w.worker IN ('volcano-beijing','local-mac') AND 'enrich'=ANY(w.features)
         AND NOT w.paused AND w.heartbeat>now()-interval '90 seconds') AS workers
     FROM ${published} JOIN dispatch_enrichment q ON q.workspace_id=i.workspace_id AND q.raw_id=i.raw_id
     WHERE q.workspace_id=$1 AND ${allowed} AND q.revision=${revision} AND q.completed IS NULL`, [ws]);
  return rows[0];
}

export function summarizeEnrichment(rows: Snapshot[]) {
  const alerts: string[] = [];
  if (rows.some(r => r.pending && !r.workers.length)) alerts.push('no_consumer');
  if (rows.some(r => r.overdue)) alerts.push('overdue');
  if (rows.some(r => r.failed)) alerts.push('attempts_exhausted');
  const sum = (key: Exclude<keyof Snapshot, 'workers'>) => rows.reduce((n,r) => n+r[key],0);
  return { alerts, pending: sum('pending'), overdue: sum('overdue'), failed: sum('failed'),
    completedLast24h: sum('completed'), workers: [...new Set(rows.flatMap(r=>r.workers))] };
}
