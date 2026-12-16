import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Stage0Result } from './stage0.js';
import type { Skeleton } from './stage1.js';
import type { PersistResult } from './stage15.js';
import type { DatabaseAdapter } from '../../types.js';

const label = z.string().trim().min(2).max(100);
export const mandateSchema = z
  .object({
    turn: z.number().int().positive(),
    quote: z.string().trim().min(6).max(300),
    deliverable: label,
    project: label.nullish(),
    provider: label.nullish(),
    recipient: label.nullish(),
  })
  .strict()
  .refine((m) => (m.project || m.provider || m.recipient) && (!m.provider || m.provider !== m.recipient));
type Mention = z.infer<typeof mandateSchema>;
type Identity = { workspace: string; meeting: string };
type Stage = Pick<Stage0Result, 'turns'>;
const index = z.number().int().nonnegative();
const span = z.tuple([index, index]);
const item = z
  .object({
    node: z.string().length(64),
    anchor: index,
    action: span,
    turn: index,
    proof: span,
    deliverable: span,
    project: span.optional(),
    provider: span.optional(),
    recipient: span.optional(),
  })
  .strict();
const schema = z
  .object({ version: z.literal(1), source: z.string().length(64), items: z.array(item) })
  .strict();
type Snapshot = z.infer<typeof schema>;
type Draft = Omit<z.infer<typeof item>, 'node'> & { localId: string };
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const source = (ctx: Identity, stage: Stage) =>
  hash([ctx.workspace, ctx.meeting, stage.turns.map((t) => [t.n, t.text])]);
const locate = (body: string, text?: string | null): [number, number] | undefined => {
  if (!text) return;
  const pos = body.indexOf(text);
  if (pos < 0 || pos !== body.lastIndexOf(text)) return;
  return [pos, pos + text.length];
};
function slice(body: string, range?: [number, number]) {
  if (range && range[0] < range[1] && range[1] <= body.length) return body.slice(...range);
}
function turn(stage: Stage, n: number) {
  const t = stage.turns[n - 1];
  if (!t || t.n !== n || t.text.includes('<!--') || t.text.includes('-->')) return '';
  return t.text;
}

// Slots are UTF-16 offsets in the original action turn and in one independently located source turn.
// No local IDs, raw text, organization names or generated summaries are retained in run metadata.
function draft(
  stage: Stage,
  n: { localId: string; quote?: string | null; anchorTurns: number[] },
  m: Mention,
): Draft | undefined {
  if (!n.quote?.includes(m.deliverable)) return;
  const anchors = n.anchorTurns.filter((a) => locate(turn(stage, a), n.quote));
  if (anchors.length !== 1) return;
  const anchor = anchors[0],
    action = locate(turn(stage, anchor), n.quote)!;
  const proof = locate(turn(stage, m.turn), m.quote),
    deliverable = locate(m.quote, m.deliverable);
  if (!proof || !deliverable) return;
  const result: Draft = { localId: n.localId, anchor, action, turn: m.turn, proof, deliverable };
  for (const key of ['project', 'provider', 'recipient'] as const) {
    if (!m[key]) continue;
    const range = locate(m.quote, m[key]);
    if (!range) return;
    result[key] = range;
  }
  return result;
}

// Strip before Stage 4 repair and later LLM calls. Never move a mandate to a repaired quotation.
export function takeMandates(stage: Stage, sk: Skeleton) {
  const entries: Draft[] = [];
  for (const n of [...sk.decisions, ...sk.commitments]) {
    const m = n.mandate;
    delete n.mandate;
    if (!m) continue;
    const result = draft(stage, n, m);
    if (result) entries.push(result);
  }
  return entries;
}
export function snapshotMandates(
  ctx: Identity,
  stage: Stage,
  drafts: Draft[],
  sk: Skeleton,
  ids: PersistResult['ids'],
): Snapshot {
  const items: Snapshot['items'] = [];
  for (const { localId, ...d } of drafts) {
    const saved = ids[localId];
    if (!saved) continue;
    const nodes =
      saved.type === 'mn.commitment' ? sk.commitments : saved.type === 'mn.decision' ? sk.decisions : [];
    const n = nodes.find((t) => t.localId === localId);
    if (
      !n ||
      !n.quote ||
      n.origin ||
      n.summaryConflict ||
      !n.anchorTurns.includes(d.anchor) ||
      n.quote !== slice(turn(stage, d.anchor), d.action)
    )
      continue;
    items.push({ ...d, node: hash([ctx.workspace, ctx.meeting, saved.type + ':' + saved.id]) });
  }
  return { version: 1, source: source(ctx, stage), items };
}
export function restoreMandates(
  ctx: Identity,
  stage: Stage,
  raw: unknown,
  nodes: { key: string; originalAction?: boolean; quote?: string }[],
) {
  const parsed = schema.safeParse(raw);
  if (!ctx.workspace || !ctx.meeting || !parsed.success || parsed.data.source !== source(ctx, stage))
    return [];
  const active = new Map(
    nodes.filter((n) => n.originalAction).map((n) => [hash([ctx.workspace, ctx.meeting, n.key]), n]),
  );
  return parsed.data.items.flatMap((d) => {
    const node = active.get(d.node);
    if (!node?.quote || node.quote !== slice(turn(stage, d.anchor), d.action)) return [];
    const quote = slice(turn(stage, d.turn), d.proof);
    if (!quote) return [];
    const fields: Record<string, string> = {};
    for (const k of ['deliverable', 'project', 'provider', 'recipient'] as const) {
      if (!d[k]) continue;
      const value = slice(quote, d[k]);
      if (!value) return [];
      fields[k] = value;
    }
    const m = mandateSchema.safeParse({ ...fields, turn: d.turn, quote });
    if (!m.success || !node.quote.includes(m.data.deliverable)) return [];
    return [{ key: node.key, anchor: d.anchor, ...m.data }];
  });
}

export async function storeMandates(db: DatabaseAdapter, ctx: Identity, runId: string, data: Snapshot) {
  if (!ctx.workspace || !ctx.meeting || !runId) return false;
  const result = await db.query(
    `UPDATE mn_runs r SET metadata=coalesce(r.metadata,'{}'::jsonb)||jsonb_build_object('stageMandates',$4::jsonb)
 WHERE r.workspace_id=$1 AND r.scope_id::text=$2 AND r.id::text=$3 AND r.module='mn' AND r.scope_kind='meeting'
 AND r.state='running' AND NOT(coalesce(r.metadata,'{}'::jsonb) ? 'stageMandates')
 AND EXISTS(SELECT 1 FROM assets a WHERE a.id=r.scope_id::text AND a.workspace_id=$1
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true') RETURNING r.id`,
    [ctx.workspace, ctx.meeting, runId, JSON.stringify(schema.parse(data))],
  );
  return result.rows.length === 1;
}
