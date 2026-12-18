import { evidenceSentence } from './stageFactWork.js';
import { stagedOwnerFilter } from './runOwner.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Stage0Result } from './stage0.js';
import type { Skeleton } from './stage1.js';
import type { PersistResult } from './stage15.js';
import type { DatabaseAdapter } from '../../types.js';

const normalized = (s?: string | null) => s?.normalize('NFKC').toLowerCase();
const label = z.string().trim().min(2).max(100);
const detail = z
  .object({ turn: z.number().int().positive(), quote: z.string().trim().min(6).max(300), value: label })
  .strict();
const keys = ['commissioner', 'objective', 'acceptance'] as const;
const contextSchema = z
  .object({ commissioner: detail, objective: detail, acceptance: detail })
  .strict()
  .refine(
    (c) =>
      new Set(keys.map((k) => c[k].value.normalize('NFKC').toLowerCase())).size === 3 &&
      c.objective.value.length >= 4 &&
      c.acceptance.value.length >= 4,
  );
export type WorkContext = z.infer<typeof contextSchema>;
export const mandateSchema = z
  .object({
    turn: z.number().int().positive(),
    quote: z.string().trim().min(6).max(300),
    deliverable: label,
    project: label.nullish(),
    provider: label.nullish(),
    recipient: label.nullish(),
    commissioner: label.optional(),
    commissionCue: label.optional(),
    context: contextSchema.optional(),
  })
  .strict()
  .refine(
    (m) =>
      (m.project || m.provider || m.recipient || m.context || m.commissioner) &&
      !!m.commissioner === !!m.commissionCue &&
      (!m.commissioner ||
        (!m.context && ![m.provider, m.project].some((v) => normalized(v) === normalized(m.commissioner)))) &&
      (!m.provider || m.provider !== m.recipient) &&
      (!m.context ||
        ![m.provider, m.project].some((v) => normalized(v) === normalized(m.context?.commissioner.value))),
  );
type Mention = z.infer<typeof mandateSchema>;
type Identity = { workspace: string; meeting: string };
type Stage = Pick<Stage0Result, 'turns'>;
const index = z.number().int().nonnegative();
const span = z.tuple([index, index]);
const mark = z.object({ turn: index, proof: span, value: span }).strict();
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
    commissioner: span.optional(),
    commissionCue: span.optional(),
    context: z.object({ commissioner: mark, objective: mark, acceptance: mark }).strict().optional(),
  })
  .strict();
const schema = z
  .object({
    version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    source: z.string().length(64),
    items: z.array(item),
  })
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

// Each fact needs a literal, non-overlapping link to the action's deliverable.
function contextOffsets(stage: Stage, c: WorkContext, deliverable: string) {
  const marks = {} as NonNullable<Draft['context']>;
  for (const k of keys) {
    const x = c[k],
      proof = locate(turn(stage, x.turn), x.quote),
      value = locate(x.quote, x.value),
      object = locate(x.quote, deliverable);
    if (!proof || !value || !object || (value[0] < object[1] && object[0] < value[1])) return;
    for (const other of Object.values(marks)) {
      if (other.turn !== x.turn) continue;
      const start = proof[0] + value[0],
        end = proof[0] + value[1];
      if (start < other.proof[0] + other.value[1] && other.proof[0] + other.value[0] < end) return;
    }
    marks[k] = { turn: x.turn, proof, value };
  }
  return marks;
}
function restoreContext(stage: Stage, marks: NonNullable<Draft['context']>, deliverable: string) {
  const c = {} as WorkContext;
  for (const k of keys) {
    const m = marks[k],
      quote = slice(turn(stage, m.turn), m.proof);
    const value = quote && slice(quote, m.value);
    if (!quote || !value) return;
    c[k] = { turn: m.turn, quote, value };
  }
  if (contextOffsets(stage, c, deliverable)) return c;
}
// Slots are UTF-16 offsets in the original action and its supporting turns.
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
  if (m.commissioner) {
    const sentence = evidenceSentence(turn(stage, m.turn), m.quote, true);
    const party = locate(m.quote, m.commissioner),
      cue = locate(m.quote, m.commissionCue);
    if (
      !sentence ||
      /举例|比如|例如|仅提及|备选|无关/u.test(sentence) ||
      /[，,；;]/u.test(m.quote) ||
      !party ||
      !cue ||
      party[1] > cue[0] ||
      cue[1] > deliverable[0]
    )
      return;
    // A model may select only “委托” inside “接受委托”. Check the whole
    // direction between the party and product, not just the chosen cue.
    if (
      !/\p{L}/u.test(m.commissionCue!) ||
      /受托|接受委托|受.{0,16}委托|收到|签收|承接|接到|获委托|被委托/u.test(
        m.quote.slice(party[1], deliverable[0]),
      )
    )
      return;
    result.commissioner = party;
    result.commissionCue = cue;
  }
  if (m.context) {
    const marks = contextOffsets(stage, m.context, m.deliverable);
    if (!marks) return;
    result.context = marks;
  }
  return result;
}

type Action = Skeleton['decisions'][number] | Skeleton['commitments'][number];
// Similar wording is common for two orders in a single speech turn. Split
// only if both actions and both proofs have distinct original positions.
export function separateOrders(stage: Stage, a: Action, b: Action) {
  const x = a.mandate,
    y = b.mandate;
  if (!x || !y) return false;
  const roles = (m: Mention) =>
    [m.deliverable, m.commissioner ?? m.context?.commissioner.value, m.project, m.provider, m.recipient].map(
      normalized,
    );
  const second = roles(y);
  if (!roles(x).some((v, i) => v && second[i] && v !== second[i])) return false;
  const p = draft(stage, a, x),
    q = draft(stage, b, y);
  if (!p || !q) return false;
  return (
    (p.anchor !== q.anchor || p.action[1] <= q.action[0] || q.action[1] <= p.action[0]) &&
    (p.turn !== q.turn || p.proof[1] <= q.proof[0] || q.proof[1] <= p.proof[0])
  );
}

// Strip before Stage 4 repair and later LLM calls. Never move a mandate to a repaired quotation.
export function takeMandates(stage: Stage, sk: Skeleton) {
  const entries: Draft[] = [];
  const actions = [...sk.decisions, ...sk.commitments];
  for (const n of actions) {
    const m = n.mandate;
    delete n.mandate;
    if (!m) continue;
    const checked = mandateSchema.safeParse(m);
    if (!checked.success) continue;
    const result = draft(stage, n, checked.data);
    if (!result) continue;
    if (
      m.commissioner &&
      actions.some((other) => other !== n && other.quote?.includes(m.deliverable)) &&
      (result.anchor !== result.turn ||
        result.proof[0] < result.action[0] ||
        result.proof[1] > result.action[1])
    )
      continue;
    entries.push(result);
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
  const version = items.some((i) => i.commissioner) ? 3 : items.some((i) => i.context) ? 2 : 1;
  if (version === 1) return { version: 1, source: source(ctx, stage), items };
  // Parsing canonicalizes object keys before hashing, including after a jsonb round trip.
  const ordered = items.map((i) => item.parse(i));
  return { version, source: hash([source(ctx, stage), ordered]), items: ordered };
}
function verifiedItems(ctx: Identity, stage: Stage, raw: unknown) {
  const parsed = schema.safeParse(raw);
  if (!ctx.workspace || !ctx.meeting || !parsed.success) return;
  const items = parsed.data.items;
  const version = items.some((i) => i.commissioner || i.commissionCue)
    ? 3
    : items.some((i) => i.context)
      ? 2
      : 1;
  if (version !== parsed.data.version) return;
  const fingerprint = source(ctx, stage);
  if (parsed.data.source !== (version !== 1 ? hash([fingerprint, parsed.data.items]) : fingerprint)) return;
  return parsed.data.items;
}

// A withdrawn action cannot contribute facts. Its original item can only veto
// inference from a second, less complete account of the same work.
export function conditionalItems(ctx: Identity, stage: Stage, raw: unknown) {
  const result = new Set<string>();
  if (raw == null) return result;
  const items = verifiedItems(ctx, stage, raw);
  if (!items) return;
  for (const d of items) {
    if (!d.context && !d.commissioner) continue;
    const quote = slice(turn(stage, d.turn), d.proof);
    const name = quote && slice(quote, d.deliverable);
    if (!name) return;
    result.add(normalized(name)!);
  }
  return result;
}

export function restoreMandates(
  ctx: Identity,
  stage: Stage,
  raw: unknown,
  nodes: { key: string; originalAction?: boolean; quote?: string }[],
  visible?: ReadonlySet<number>,
) {
  const items = verifiedItems(ctx, stage, raw);
  if (!items) return [];
  const active = new Map(
    nodes.filter((n) => n.originalAction).map((n) => [hash([ctx.workspace, ctx.meeting, n.key]), n]),
  );
  return items.flatMap((d) => {
    if (
      visible &&
      (!visible.has(d.anchor) ||
        !visible.has(d.turn) ||
        (d.context && Object.values(d.context).some((mark) => !visible.has(mark.turn))))
    )
      return [];
    const node = active.get(d.node);
    if (!node?.quote || node.quote !== slice(turn(stage, d.anchor), d.action)) return [];
    const quote = slice(turn(stage, d.turn), d.proof);
    if (!quote) return [];
    const fields: Record<string, string> = {};
    for (const k of [
      'deliverable',
      'project',
      'provider',
      'recipient',
      'commissioner',
      'commissionCue',
    ] as const) {
      if (!d[k]) continue;
      const value = slice(quote, d[k]);
      if (!value) return [];
      fields[k] = value;
    }
    const context = d.context && restoreContext(stage, d.context, fields.deliverable);
    if (d.context && !context) return [];
    const m = mandateSchema.safeParse({ ...fields, turn: d.turn, quote, ...(context ? { context } : {}) });
    if (!m.success || !node.quote.includes(m.data.deliverable)) return [];
    return [{ key: node.key, anchor: d.anchor, itemStart: d.proof[0] + d.deliverable[0], ...m.data }];
  });
}

export async function storeMandates(
  db: DatabaseAdapter,
  ctx: Identity,
  runId: string,
  data: Snapshot,
  actionVersions?: string[],
) {
  if (!ctx.workspace || !ctx.meeting || !runId) return false;
  const owner = stagedOwnerFilter(6);
  const result = await db.query(
    `UPDATE mn_runs r SET metadata=coalesce(r.metadata,'{}'::jsonb)||jsonb_build_object('stageMandates',$4::jsonb,'stageActionVersions',$5::jsonb)
 WHERE r.workspace_id=$1 AND r.scope_id::text=$2 AND r.id::text=$3 AND r.module='mn' AND r.scope_kind='meeting'
 AND r.state='running' ${owner.sql} AND NOT(coalesce(r.metadata,'{}'::jsonb) ? 'stageMandates')
 AND NOT(coalesce(r.metadata,'{}'::jsonb) ? 'stageActionVersions')
 AND EXISTS(SELECT 1 FROM assets a WHERE a.id=r.scope_id::text AND a.workspace_id=$1
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true') RETURNING r.id`,
    [
      ctx.workspace,
      ctx.meeting,
      runId,
      JSON.stringify(schema.parse(data)),
      actionVersions
        ? JSON.stringify(z.array(z.string().regex(/^[0-9a-f]{64}$/)).parse(actionVersions))
        : null,
      ...owner.args,
    ],
  );
  return result.rows.length === 1;
}
