import { randomUUID } from 'node:crypto';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import type { MomentWriter } from './claude.js';
import { draftMoment } from './draft.js';
import { momentWritingInput, momentWritingPrompts, parseMomentWriting } from './prompts.js';
import { meetingJoin, revision, sourceType, visible } from './sources.js';
import type { MomentKind } from './types.js';
import type { MomentTransaction } from './worker.js';
import { momentWritingDigest, momentWritingModel as model, writingTargetApproved, type WriterTarget } from './writingPolicy.js';

export { momentWritingDigest } from './writingPolicy.js';

const publicCard = `c.workspace_id=$1 AND a.workspace_id=c.workspace_id AND a.id=c.source_id
  AND a.confidentiality='public' AND c.kind IS NOT NULL AND ${visible}
  AND c.source_type=${sourceType} AND c.source_revision=${revision}
  AND strpos(a.content, c.quote)>0`;
const fresh = '(c.writing_revision IS DISTINCT FROM c.source_revision OR c.writing_catalog IS DISTINCT FROM $2)';
type Candidate = {
  id: string; kind: MomentKind; source_revision: string; confidentiality: string; quote: string; attempt: number;
};

export function writingApproved(env: NodeJS.ProcessEnv, writer: MomentWriter | null): writer is MomentWriter {
  return writingTargetApproved(env, writer);
}

export type WritingJob = { id: string; kind: MomentKind; instructions: string; quote: string; lease: string; attempt: number };
export type { WriterTarget } from './writingPolicy.js';

// Only return a verified public excerpt to this worker, never a transcript, title, or speaker list.
// The prompt approval is distinct from the fixed art catalog. Failed requests leave the local card intact.
// leaseMinutes 只给收件箱模式用：结果要等搬运回来，租约需覆盖一轮往返。
export async function claimWritingJob(
  tx: MomentTransaction,
  ws: string,
  writer: WriterTarget,
  env: NodeJS.ProcessEnv,
  opts?: { leaseMinutes?: number },
): Promise<WritingJob | 'idle' | 'local' | 'disabled'> {
  if (!writingTargetApproved(env, writer)) return 'disabled';
  const actor = env.MOMENTS_WRITING_CONFIRMED_BY!.trim();
  const leaseMinutes = opts?.leaseMinutes ?? 15;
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
    // 角度按原句重算规则文案，不读库里的 title/body：重写时库里可能已是上一版模型稿。
    const rule = card.quote ? draftMoment([{ text: card.quote, turn: 0 }]) : null;
    const quote = momentWritingInput(card.quote, rule && rule.kind === card.kind ? rule : null);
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
         writing_due_at=CASE WHEN $4='leased' THEN now() + ($7::int * interval '1 minute') * power(2, $5::smallint - 1) END
       WHERE workspace_id=$1 AND id=$3`,
      [ws, momentWritingDigest, card.id, ready ? 'leased' : 'local', attempt, ready ? lease : null, leaseMinutes],
    );
    return { id: card.id, kind: card.kind, instructions: instructions ?? '', quote: quote ?? '', lease, attempt };
  });
  if (!job) return 'idle';
  if (!job.quote || !job.instructions) return 'local';
  return job;
}

// 输入是「摘句：…」加角度；成稿照搬原句里任意十个字以上就算复述。
// 照抄角度（规则模板的标题或正文里任意十个字）也不算写过：那只是把模板换了个状态存回去。
function copyReason(parsed: { title: string; body: string }, input: string) {
  const quote = /^摘句：(.*)$/mu.exec(input)?.[1] ?? input;
  const angle = /^写作角度：(.*?)——(.*)$/mu.exec(input);
  const text = parsed.title + '\n' + parsed.body;
  const runs = (src: string) => {
    if (text.includes(src)) return true;
    for (let i = 0; i + 10 <= src.length; i++) if (text.includes(src.slice(i, i + 10))) return true;
    return false;
  };
  if (runs(quote)) return 'quote_copy';
  if (angle && (parsed.title.trim() === angle[1].trim() || runs(angle[2]))) return 'angle_copy';
  return null;
}

export function assessWriting(raw:string|null,input:string,errored=false) {
  if (errored || !raw?.trim()) return {parsed:null,reason:errored?'model_error':'empty'};
  // Only strip one complete Markdown envelope. Never mine a JSON substring from prose.
  const fenced=raw.length<=2048 && /^```(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n```$/i.exec(raw.trim());
  let reason='format';
  const parsed=parseMomentWriting(fenced ? fenced[1] : raw, r=>{reason=r;});
  if (!parsed) return {parsed:null,reason};
  const copy=copyReason(parsed,input);
  return {parsed:copy?null:parsed,reason:copy};
}

/** raw=null 表示模型调用失败（errored=true）或无输出。返回值与 writeNextMoment 一致。 */
export async function settleWritingJob(
  tx: MomentTransaction,
  ws: string,
  job: Pick<WritingJob, 'id' | 'quote' | 'lease' | 'attempt'>,
  raw: string | null,
  opts?: { errored?: boolean; fastRetrySeconds?: number; rejected?: (reason:string)=>void },
): Promise<'written' | 'stale' | 'retry' | 'local'> {
  const {parsed,reason}=assessWriting(raw,job.quote,opts?.errored);
  if (!parsed) {
    opts?.rejected?.(reason ?? 'format');
    if (job.attempt !== 3) {
      if (opts?.fastRetrySeconds) {
        const delay=opts.errored ? opts.fastRetrySeconds : 90*job.attempt;
        const updated=await tx(ws, db => db.query(
          `UPDATE cl_moments SET writing_due_at = least(writing_due_at,now() + ($4::int * interval '1 second'))
           WHERE workspace_id=$1 AND id=$2 AND writing_lease=$3 AND writing_state='leased'
             AND writing_revision=source_revision AND writing_due_at>now() RETURNING id`,
          [ws, job.id, job.lease, delay],
        ));
        if (!updated.rows.length) return 'stale';
      }
      return 'retry';
    }
    const fallback=await tx(ws, db => db.query(
      `UPDATE cl_moments SET writing_state='local', writing_lease=NULL, writing_due_at=NULL
       WHERE workspace_id=$1 AND id=$2 AND writing_lease=$3 AND writing_revision=source_revision
         AND writing_state='leased' AND writing_due_at>now() RETURNING id`,
      [ws, job.id, job.lease],
    ));
    return fallback.rows.length ? 'local' : 'stale';
  }
  const { title, body, scene } = parsed;
  // A timeout, edit, revocation or second claimant during inference invalidates this response.
  const saved = await tx(ws, db => db.query(
    `UPDATE cl_moments c SET title=$4, body=$5, art_scene=$6, writing_state='written', writing_lease=NULL, writing_due_at=NULL
     FROM assets a ${meetingJoin}
     WHERE ${publicCard} AND c.id=$2 AND c.writing_lease=$3 AND c.writing_state='leased'
       AND c.writing_revision=c.source_revision AND c.writing_due_at>now() RETURNING c.id`,
    [ws, job.id, job.lease, title, body, scene ?? null],
  ));
  return saved.rows.length ? 'written' : 'stale';
}

export async function writeNextMoment(
  tx: MomentTransaction,
  ws: string,
  writer: MomentWriter,
  env: NodeJS.ProcessEnv,
  opts?: { fastRetrySeconds?: number; onError?: (err: unknown) => void },
) {
  if (!writingApproved(env, writer)) return 'disabled';
  const job = await claimWritingJob(tx, ws, writer, env);
  if (typeof job === 'string') return job;
  let raw: string | null = null;
  let errored = false;
  try {
    raw = await writer.write(job.instructions, job.quote);
  } catch (err) {
    errored = true;
    opts?.onError?.(err);
  }
  return settleWritingJob(tx, ws, job, raw, { errored, fastRetrySeconds: opts?.fastRetrySeconds });
}
