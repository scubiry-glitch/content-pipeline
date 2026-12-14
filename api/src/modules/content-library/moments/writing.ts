import { createHash, randomUUID } from 'node:crypto';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import type { MomentWriter } from './claude.js';
import { momentWritingPrompts, parseMomentWriting, sanitizeMomentQuote } from './prompts.js';
import { meetingJoin, revision, sourceType, visible } from './sources.js';
import type { MomentKind } from './types.js';
import type { MomentTransaction } from './worker.js';

const model = 'glm-5.3-flash';
const destinations = ['https://bella-openapi.ke.com/v1/messages', 'https://bella-openapi.ke.com/api/anthropic/v1/messages'];
const policy = 'public-excerpt-v1';
export const momentWritingDigest = createHash('sha256')
  .update(JSON.stringify({ policy, model, destinations, prompts: momentWritingPrompts })).digest('hex');

const publicCard = `c.workspace_id=$1 AND a.workspace_id=c.workspace_id AND a.id=c.source_id
  AND a.confidentiality='public' AND c.kind IS NOT NULL AND ${visible}
  AND c.source_type=${sourceType} AND c.source_revision=${revision}
  AND strpos(a.content, c.quote)>0`;
const fresh = '(c.writing_revision IS DISTINCT FROM c.source_revision OR c.writing_catalog IS DISTINCT FROM $2)';
type Candidate = {
  id: string; kind: MomentKind; source_revision: string; confidentiality: string; quote: string; attempt: number;
};

export function writingApproved(env: NodeJS.ProcessEnv, writer: MomentWriter | null): writer is MomentWriter {
  return !!writer && writer.model === model && destinations.includes(writer.destination)
    && env.MOMENTS_WRITING_APPROVAL === momentWritingDigest && !!env.MOMENTS_WRITING_CONFIRMED_BY?.trim();
}

// Only return a verified public excerpt to this worker, never a transcript, title, or speaker list.
// The prompt approval is distinct from the fixed art catalog. Failed requests leave the local card intact.
export async function writeNextMoment(
  tx: MomentTransaction,
  ws: string,
  writer: MomentWriter,
  env: NodeJS.ProcessEnv,
  opts?: { fastRetrySeconds?: number; onError?: (err: unknown) => void },
) {
  if (!writingApproved(env, writer)) return 'disabled';
  const actor = env.MOMENTS_WRITING_CONFIRMED_BY!.trim();
  const job = await tx(ws, async db => {
    const { rows } = await db.query(
      `SELECT c.id, c.kind, c.source_revision, c.quote, a.confidentiality,
         CASE WHEN ${fresh} THEN 1 ELSE c.writing_attempts + 1 END AS attempt
       FROM cl_moments c JOIN assets a ON a.id=c.source_id AND a.workspace_id=c.workspace_id ${meetingJoin}
       WHERE ${publicCard} AND (${fresh} OR
         (c.writing_state='leased' AND c.writing_due_at <= now() AND c.writing_attempts < 3))
       ORDER BY c.created_at DESC, c.id LIMIT 1 FOR UPDATE OF c SKIP LOCKED`,
      [ws, momentWritingDigest],
    );
    const card = rows[0] as Candidate | undefined;
    if (!card || card.confidentiality !== 'public') return null;
    const quote = sanitizeMomentQuote(card.quote);
    const instructions = momentWritingPrompts[card.kind];
    const lease = randomUUID();
    const attempt = card.attempt;
    if (quote && instructions) {
      const gate = await evaluateEgressGate(db, {
        workspaceId: ws, channel: 'moment_writing', destination: writer.destination,
        items: [{ id: card.id, confidentiality: card.confidentiality }],
        payloadSummary: JSON.stringify({ model, instructions, quote }),
        actorId: actor, confirmedBy: actor, humanConfirmed: true,
      });
      if (!gate.allowed || !gate.auditId) throw Error('小笺外发未通过审计');
    }
    const ready = !!(quote && instructions);
    await db.query(
      `UPDATE cl_moments SET writing_revision=source_revision, writing_catalog=$2,
         writing_state=$4, writing_attempts=$5, writing_lease=$6,
         writing_due_at=CASE WHEN $4='leased' THEN now() + interval '15 minutes' * power(2, $5::smallint - 1) END
       WHERE workspace_id=$1 AND id=$3`,
      [ws, momentWritingDigest, card.id, ready ? 'leased' : 'local', attempt, ready ? lease : null],
    );
    return { id: card.id, instructions, quote, lease, attempt };
  });
  if (!job) return 'idle';
  if (!job.quote || !job.instructions) return 'local';

  let parsed;
  let writeErrored = false;
  try {
    parsed = parseMomentWriting(await writer.write(job.instructions, job.quote));
  } catch (err) {
    parsed = null;
    writeErrored = true;
    opts?.onError?.(err);
  }
  if (!parsed || parsed.title.includes(job.quote) || parsed.body.includes(job.quote)) {
    if (job.attempt !== 3) {
      if (writeErrored && opts?.fastRetrySeconds) {
        await tx(ws, db => db.query(
          `UPDATE cl_moments SET writing_due_at = now() + ($4::int * interval '1 second')
           WHERE workspace_id=$1 AND id=$2 AND writing_lease=$3 AND writing_state='leased'`,
          [ws, job.id, job.lease, opts.fastRetrySeconds],
        ));
      }
      return 'retry';
    }
    await tx(ws, db => db.query(
      `UPDATE cl_moments SET writing_state='local', writing_lease=NULL, writing_due_at=NULL
       WHERE workspace_id=$1 AND id=$2 AND writing_lease=$3 AND writing_revision=source_revision`,
      [ws, job.id, job.lease],
    ));
    return 'local';
  }
  const { title, body } = parsed;
  // A timeout, edit, revocation or second claimant during inference invalidates this response.
  const saved = await tx(ws, db => db.query(
    `UPDATE cl_moments c SET title=$4, body=$5, writing_state='written', writing_lease=NULL, writing_due_at=NULL
     FROM assets a ${meetingJoin}
     WHERE ${publicCard} AND c.id=$2 AND c.writing_lease=$3 AND c.writing_state='leased'
       AND c.writing_revision=c.source_revision AND c.writing_due_at>now() RETURNING c.id`,
    [ws, job.id, job.lease, title, body],
  ));
  return saved.rows.length ? 'written' : 'stale';
}
